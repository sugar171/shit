/**
 * Live verification harness for dsh-prompt-model-router.
 *
 * Runs the plugin's real modules (not mocks of them) against a simulated DSH
 * registry and prints a pass/fail report. This is the script that produced
 * REPORT.md; re-run it after any change to the plugin.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> verify.mjs <plugin-dir>
 */

import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: verify.mjs <plugin-dir>')
  process.exit(2)
}

/** Import one plugin module from the given directory. */
function load(file) {
  return import(pathToFileURL(join(pluginDir, 'lib', file)).href)
}

const results = []

/**
 * Record one check.
 * @param {string} name - what was checked.
 * @param {boolean} passed - whether it held.
 * @param {string} [detail] - evidence for the report.
 */
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
}

/** A simulated DSH LLM registry with two routes. */
const llm = {
  listProviders: () => [{ id: 'workbuddy', name: 'WorkBuddy' }],
  listModels: async () => [
    { provider: 'workbuddy', id: 'hy4flash-free', name: 'hy4flash-free' },
    { provider: 'workbuddy', id: 'vision-pro', name: 'vision-pro' },
  ],
  resolveModelInfo: async (provider, model) => ({
    provider,
    id: model,
    name: model,
    inputModalities: model === 'vision-pro' ? ['text', 'image'] : ['text'],
    context: { contextWindow: 128_000 },
    reasoning: {
      efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }],
      defaultEffort: 'low',
    },
  }),
}

/**
 * A simulated agent recording every selection written into it.
 * @param {object} start - the initial selection.
 * @returns {object} the agent and its write log.
 */
function makeAgent(start) {
  const written = []
  let selection = { ...start }
  return {
    written,
    agent: {
      session: { id: 'live-1', header: { id: 'live-1' } },
      model: {
        current: () => ({ ...selection }),
        select: (next) => { written.push(next); selection = { ...next } },
      },
    },
  }
}

const { readConfig } = await load('values.js')
const { classify } = await load('classify.js')
const { readSignals } = await load('signals.js')
const { Router } = await load('router.js')

// ---- 1. Config shapes -------------------------------------------------------
const plainConfig = {
  mode: 'auto', allowCrossProvider: false, includeSubagents: false,
}
const volatileConfig = Object.fromEntries(
  Object.entries(plainConfig).map(([key, value]) => [key, { get: () => value }]),
)

const fromPlain = readConfig(plainConfig)
const fromVolatile = readConfig(volatileConfig)
check(
  'Config: plain values are read',
  fromPlain.mode === 'auto' && fromPlain.allowCrossProvider === false,
  `mode=${fromPlain.mode} allowCrossProvider=${fromPlain.allowCrossProvider}`,
)
check(
  'Config: volatile references are read',
  fromVolatile.mode === 'auto' && fromVolatile.allowCrossProvider === false,
  `mode=${fromVolatile.mode} allowCrossProvider=${fromVolatile.allowCrossProvider}`,
)
check(
  'Config: an unknown mode falls back to recommend',
  readConfig({ mode: 'aggressive' }).mode === 'recommend',
  `got ${readConfig({ mode: 'aggressive' }).mode}`,
)

// ---- 2. The three original scenarios ---------------------------------------
const router = new Router(llm, () => readConfig(plainConfig), { warn: () => {} })

/**
 * Evaluate and apply one prompt, reporting what happened.
 * @param {string} label - the scenario name.
 * @param {object[]} content - message content blocks.
 * @param {object} start - the selection the turn starts from.
 * @returns {Promise<{decision: object|undefined, applied: boolean, written: object[]}>} the outcome.
 */
async function scenario(label, content, start) {
  const { agent, written } = makeAgent(start)
  const decision = await router.evaluate(agent, { source: { kind: 'user' }, content })
  const applied = decision === undefined ? false : router.apply(agent, decision)
  return { label, decision, applied, written }
}

const greeting = await scenario('你好', [{ type: 'text', text: '你好' }], {
  provider: 'workbuddy', model: 'hy4flash-free', reasoningEffort: 'high',
})
check(
  '场景一 寒暄: 推理等级很高时不思考很久（降到最低档）',
  greeting.decision?.need === 'light' && greeting.applied === true
    && greeting.written[0]?.reasoningEffort === 'low',
  `need=${greeting.decision?.need} → ${JSON.stringify(greeting.written[0])}`,
)

const image = await scenario('图文需求', [{ type: 'image', attachment: {} }], {
  provider: 'workbuddy', model: 'hy4flash-free', reasoningEffort: 'low',
})
check(
  '场景二 图文需求: 没有图像识别能力的模型换到能看图的模型',
  image.decision?.need === 'image' && image.applied === true
    && image.written[0]?.model === 'vision-pro',
  `need=${image.decision?.need} → ${JSON.stringify(image.written[0])}`,
)

const reasoning = await scenario('推理需求', [{ type: 'text', text: '请分析这个并发死锁的根因' }], {
  provider: 'workbuddy', model: 'vision-pro', reasoningEffort: 'low',
})
check(
  '场景三 推理需求: 思考力度升到更高档',
  reasoning.decision?.need === 'reasoning' && reasoning.applied === true
    && reasoning.written[0]?.reasoningEffort === 'high',
  `need=${reasoning.decision?.need} → ${JSON.stringify(reasoning.written[0])}`,
)

// ---- 3. The user's own constraints -----------------------------------------
const offRouter = new Router(llm, () => readConfig({ ...plainConfig, mode: 'off' }), { warn: () => {} })
const offDecision = await offRouter.evaluate(makeAgent({ provider: 'workbuddy', model: 'hy4flash-free' }).agent, {
  source: { kind: 'user' }, content: [{ type: 'image', attachment: {} }],
})
check('约束: mode=off 时完全不介入', offDecision === undefined, `decision=${offDecision}`)

const injected = await router.evaluate(makeAgent({ provider: 'workbuddy', model: 'hy4flash-free' }).agent, {
  source: { kind: 'runtime-context' }, content: [{ type: 'image', attachment: {} }],
})
check('约束: 只看用户自己的提示词，注入上下文不参与', injected === undefined, `decision=${injected}`)

// A model that cannot see cannot serve an image prompt at all, so the image
// need crosses a provider boundary by design: the alternative is a refused
// request, not a preference.
const cross = await new Router(llm, () => readConfig(plainConfig), { warn: () => {} })
  .evaluate(makeAgent({ provider: 'other', model: 'x' }).agent, {
    source: { kind: 'user' }, content: [{ type: 'image', attachment: {} }],
  })
check(
  '约束: 图文需求跨 provider 找能识图的模型',
  cross !== undefined && cross.applicable === true && cross.route?.vision === true,
  `applicable=${cross?.applicable} route=${cross?.route?.provider}/${cross?.route?.model}`,
)

// A non-image need still stays inside the current provider by default.
const crossRoutine = await new Router(llm, () => readConfig(plainConfig), { warn: () => {} })
  .evaluate(makeAgent({ provider: 'other', model: 'x' }).agent, {
    source: { kind: 'user' }, content: [{ type: 'text', text: '把 README 的安装命令改成 npm 版' }],
  })
check(
  '约束: 非图文需求默认不跨 provider',
  crossRoutine !== undefined && crossRoutine.route === undefined,
  `need=${crossRoutine?.need} reason=${crossRoutine?.reason}`,
)

const noop = await scenario('普通任务', [{ type: 'text', text: '把 README 的安装命令改成 npm 版' }], {
  provider: 'workbuddy', model: 'hy4flash-free', reasoningEffort: 'low',
})
check(
  '约束: 无需切换时不写任何选择（防抖动）',
  noop.decision?.changed === false && noop.written.length === 0,
  `changed=${noop.decision?.changed} written=${noop.written.length}`,
)

// ---- 4. Classification coverage --------------------------------------------
const lightAll = ['你好', '谢谢', '继续', 'hello', '好的'].every(text =>
  classify(readSignals({ content: [{ type: 'text', text }] })) === 'light')
check('分类: 常见寒暄都判为 light', lightAll, '你好/谢谢/继续/hello/好的')

const reasonAll = ['请证明这个结论', '为什么这里会失败', '分析一下架构取舍'].every(text =>
  classify(readSignals({ content: [{ type: 'text', text }] })) === 'reasoning')
check('分类: 常见推理需求都判为 reasoning', reasonAll, '证明/为什么/架构取舍')

const imageWins = classify(readSignals({
  content: [{ type: 'text', text: '请证明这个死锁' }, { type: 'image', attachment: {} }],
})) === 'image'
check('分类: 图文需求优先级高于推理需求', imageWins, '同时带图和推理标记 → image')

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed

console.log('')
console.log('dsh-prompt-model-router — live verification')
console.log('plugin:', pluginDir)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)