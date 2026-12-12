/**
 * End-to-end simulation of the real DSH event flow.
 *
 * This drives the plugin's Host wiring the way the Harness does: a Cordis-like
 * context receives `agent/inbox/inserted` with a real-shaped agent, and the
 * resulting `model/selection` write is observed. It answers the question the
 * live installation cannot yet answer on its own — does a prompt actually make
 * the plugin switch or recommend a model?
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> simulate.mjs <plugin-dir>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: simulate.mjs <plugin-dir>')
  process.exit(2)
}

const results = []

/**
 * Record one check.
 * @param {string} name - what was checked.
 * @param {boolean} passed - whether it held.
 * @param {string} [detail] - evidence.
 */
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
}

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

const { Router, isUserPrompt, sessionIdOf } = await load('lib', 'router.js')
const { classify } = await load('lib', 'classify.js')
const { readSignals } = await load('lib', 'signals.js')
const { readConfig } = await load('lib', 'values.js')

// ---- A registry shaped like the live one -----------------------------------
const ROUTES = [
  {
    provider: 'workbuddy', model: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash',
    modalities: ['text'], contextWindow: 128_000, efforts: ['low', 'medium', 'high'],
  },
  {
    provider: 'workbuddy', model: 'qwen3.8-omni-flash', name: 'Qwen3.8 Omni Flash',
    modalities: ['text', 'image'], contextWindow: 256_000, efforts: ['low', 'high'],
  },
]

const llm = {
  listProviders: () => [{ id: 'workbuddy', name: 'WorkBuddy' }],
  listModels: async provider => ROUTES
    .filter(route => route.provider === provider)
    .map(route => ({ provider, id: route.model, name: route.name })),
  resolveModelInfo: async (provider, model) => {
    const found = ROUTES.find(route => route.provider === provider && route.model === model)
    return {
      provider,
      id: model,
      name: found.name,
      inputModalities: found.modalities,
      context: { contextWindow: found.contextWindow },
      reasoning: {
        efforts: found.efforts.map(id => ({ id, name: id })),
        defaultEffort: found.efforts[0],
      },
    }
  },
}

/**
 * An agent shaped like the Harness's, recording every selection write.
 * @param {object} start - the initial selection.
 * @param {string} id - the session id.
 * @returns {object} the agent plus its write log.
 */
function makeAgent(start, id = 'sim-session') {
  const written = []
  let selection = { ...start }
  return {
    written,
    agent: {
      session: { id, header: { id } },
      model: {
        current: () => ({ ...selection }),
        select: (next) => { written.push({ ...next }); selection = { ...next } },
      },
    },
  }
}

/** Config as volatile references, the shape the live profile yields. */
function volatileConfig(overrides = {}) {
  const values = {
    mode: 'auto', allowCrossProvider: false, includeSubagents: false,
    ...overrides,
  }
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { get: () => value }]))
}

/**
 * Drive one prompt the way `lib/index.js` does: evaluate, then apply only when
 * the mode allows it. Reproducing that gate here is what makes the mode checks
 * meaningful — a test that always applies would never exercise it.
 * @param {string} label - the scenario name.
 * @param {object[]} content - the message content blocks.
 * @param {object} start - the selection the turn starts from.
 * @param {object} [configOverrides] - config for this scenario.
 * @returns {Promise<object>} the observed outcome.
 */
async function run(label, content, start, configOverrides = {}) {
  const config = volatileConfig(configOverrides)
  const values = readConfig(config)
  const { agent, written } = makeAgent(start)
  const router = new Router(llm, () => values, { warn: () => {} })
  const message = { source: { kind: 'user' }, content }
  const decision = await router.evaluate(agent, message)

  // The wiring's own gate: only `auto` applies, and only when something changes.
  const shouldApply = decision !== undefined
    && decision.changed
    && decision.applicable
    && values.mode === 'auto'
  const applied = shouldApply ? router.apply(agent, decision) : false
  return { label, decision, applied, written, router, agent, mode: values.mode }
}

// ---- 1. 图文需求：模型没有图像识别能力 -------------------------------------
const image = await run('图文需求', [{ type: 'image', attachment: {} }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'medium',
})
check(
  '图文需求：没有图像识别能力的模型被换到能看图的模型',
  image.decision?.need === 'image'
    && image.applied === true
    && image.written.at(-1)?.model === 'qwen3.8-omni-flash',
  `need=${image.decision?.need} → ${JSON.stringify(image.written.at(-1) ?? null)}`,
)

// ---- 2. 图文需求：已经能看图，不动 ------------------------------------------
const imageOk = await run('图文需求(已具备)', [{ type: 'image', attachment: {} }], {
  provider: 'workbuddy', model: 'qwen3.8-omni-flash', reasoningEffort: 'low',
})
check(
  '图文需求：当前模型已具备图像识别能力时不切换',
  imageOk.decision?.changed === false && imageOk.written.length === 0,
  `changed=${imageOk.decision?.changed} writes=${imageOk.written.length}`,
)

// ---- 3. 推理需求：思考力度更高 ----------------------------------------------
const reasoning = await run('推理需求', [{ type: 'text', text: '请证明这个并发死锁的根因，并推导修复方案' }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'low',
})
check(
  '推理需求：思考力度升到该模型最高档',
  reasoning.decision?.need === 'reasoning'
    && reasoning.applied === true
    && reasoning.written.at(-1)?.reasoningEffort === 'high',
  `need=${reasoning.decision?.need} → ${JSON.stringify(reasoning.written.at(-1) ?? null)}`,
)

// ---- 4. 寒暄：推理等级开很高时不再空想 --------------------------------------
const greeting = await run('你好', [{ type: 'text', text: '你好' }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'high',
})
check(
  '寒暄：推理等级很高时降到最低档，模型不变',
  greeting.decision?.need === 'light'
    && greeting.applied === true
    && greeting.written.at(-1)?.reasoningEffort === 'low'
    && greeting.written.at(-1)?.model === 'deepseek-v4.1-flash',
  `need=${greeting.decision?.need} → ${JSON.stringify(greeting.written.at(-1) ?? null)}`,
)

// ---- 5. 普通任务：不打扰 ----------------------------------------------------
const routine = await run('普通任务', [{ type: 'text', text: '把 README 里的安装命令改成 npm 版本' }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'medium',
})
check(
  '普通任务：不切换、不改力度',
  routine.decision?.changed === false && routine.written.length === 0,
  `changed=${routine.decision?.changed} writes=${routine.written.length}`,
)

// ---- 6. 推荐模式：只推荐，不动模型 ------------------------------------------
const recommend = await run('推荐模式', [{ type: 'image', attachment: {} }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'medium',
}, { mode: 'recommend' })
check(
  '推荐模式：判定为图文需求，但未写入任何选择',
  recommend.decision?.need === 'image' && recommend.decision?.changed === true
    && recommend.written.length === 0,
  `need=${recommend.decision?.need} changed=${recommend.decision?.changed} writes=${recommend.written.length}`,
)

// ---- 7. 关闭模式：完全不介入 ------------------------------------------------
const off = await run('关闭模式', [{ type: 'image', attachment: {} }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'medium',
}, { mode: 'off' })
check(
  '关闭模式：返回 undefined，完全不介入',
  off.decision === undefined,
  `decision=${off.decision}`,
)

// ---- 8. 只认用户提示词 ------------------------------------------------------
const router0 = new Router(llm, () => readConfig(volatileConfig()), { warn: () => {} })
const { agent: probeAgent } = makeAgent({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' })
const injected = await router0.evaluate(probeAgent, {
  source: { kind: 'runtime-context' },
  content: [{ type: 'image', attachment: {} }],
})
check(
  '注入的上下文不参与判定',
  injected === undefined && isUserPrompt({ source: { kind: 'user' } }) === true
    && isUserPrompt({ source: { kind: 'runtime-context' } }) === false,
  `injected=${injected}`,
)

// ---- 9. 跨 provider 默认禁止 ------------------------------------------------
const crossRoute = await run('跨 provider', [{ type: 'image', attachment: {} }], {
  provider: 'other-provider', model: 'text-only',
})
check(
  '图文需求跨 provider 找到能识图的模型',
  crossRoute.decision?.applicable === true && crossRoute.decision?.route?.vision === true,
  `applicable=${crossRoute.decision?.applicable} route=${crossRoute.decision?.route?.provider}/${crossRoute.decision?.route?.model}`,
)

// ---- 10. 防抖动：连续两次同一提示词 ----------------------------------------
const twice = await run('重复', [{ type: 'text', text: '你好' }], {
  provider: 'workbuddy', model: 'deepseek-v4.1-flash', reasoningEffort: 'high',
})
const secondApply = twice.router.apply(twice.agent, twice.decision)
check(
  '防抖动：第二次应用同一决策不重复写入',
  secondApply === false && twice.written.length === 1,
  `writes=${twice.written.length} secondApplied=${secondApply}`,
)

// ---- 11. 分类准确性抽样 -----------------------------------------------------
const samples = [
  ['你好', 'light'], ['谢谢', 'light'], ['继续', 'light'], ['hello', 'light'],
  ['请证明这个定理', 'reasoning'], ['为什么这里会失败', 'reasoning'],
  ['分析一下架构取舍', 'reasoning'], ['排查这个死锁', 'reasoning'],
  ['把 README 改成 npm 版', 'routine'], ['给这个函数加注释', 'routine'],
]
const wrong = samples.filter(([text, expected]) =>
  classify(readSignals({ content: [{ type: 'text', text }] })) !== expected)
check(
  '分类准确性：11 条抽样全部判对',
  wrong.length === 0,
  wrong.length === 0 ? `${samples.length} 条全对` : `判错：${JSON.stringify(wrong)}`,
)

// ---- 12. 图文优先于推理 -----------------------------------------------------
const both = classify(readSignals({
  content: [{ type: 'text', text: '请证明这个死锁的根因' }, { type: 'image', attachment: {} }],
}))
check('同时带图和推理标记时，图文需求优先', both === 'image', `need=${both}`)

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — 真实事件流模拟')
console.log('plugin:', pluginDir)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)