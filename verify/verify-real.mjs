/**
 * Verify routing against the models this deployment actually registers.
 *
 * Reads the live profile patch, extracts every model entry with its declared
 * image support and reasoning levels, then runs the plugin's real classifier
 * and policy over that table. This answers "does the plugin do the right thing
 * on *this* installation" without guessing at a synthetic registry.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> verify-real.mjs <plugin-dir> <profile-patch.yml>
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { readCatalog } from './catalog.mjs'

const [pluginDir, patchPath] = process.argv.slice(2)
if (pluginDir === undefined || patchPath === undefined) {
  console.error('usage: verify-real.mjs <plugin-dir> <profile-patch.yml>')
  process.exit(2)
}

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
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

const patch = await readFile(patchPath, 'utf8')
const declared = readCatalog(patch)

check(
  'the deployment declares models in its profile patch',
  declared.length > 0,
  `${declared.length} models`,
)

const withImages = declared.filter(model => model.images)
const withEfforts = declared.filter(model => model.efforts.length > 0)

check(
  'some declared models accept image input',
  withImages.length > 0,
  `${withImages.length} of ${declared.length}: ${withImages.slice(0, 4).map(model => model.model).join(', ')}`,
)

check(
  'some declared models expose reasoning levels',
  withEfforts.length > 0,
  `${withEfforts.length} of ${declared.length}`,
)

// ---- Turn the declared table into route records the policy understands ------
const routes = declared.map(model => ({
  provider: model.provider,
  model: model.model,
  name: model.name,
  vision: model.images,
  visionKnown: true,
  contextWindow: model.contextWindow,
  efforts: model.efforts,
  defaultEffort: model.efforts[0],
}))

const { decide, REASON } = await load('lib', 'decide.js')
const { classify, demandsDepth } = await load('lib', 'classify.js')
const { readSignals } = await load('lib', 'signals.js')

// ---- Pick models that can actually demonstrate each behaviour --------------
// The blind-model case only needs a route that cannot see; reasoning levels are
// irrelevant to it, so they are not part of the filter.
const textOnly = routes.find(route => !route.vision)
const imageModel = routes.find(route => route.vision && route.efforts.length > 0)
// A route with at least two levels is the only kind that can demonstrate a
// directional effort change; a single-level route is a real limitation, tested
// separately below.
const adjustable = routes.find(route => route.efforts.length > 1)
const singleLevel = routes.find(route => route.efforts.length === 1)

check(
  'a text-only model exists for the blind-model case',
  textOnly !== undefined,
  textOnly === undefined
    ? 'none in this deployment — every model can read an image'
    : `${textOnly.provider}/${textOnly.model} efforts=[${textOnly.efforts.join(',')}]`,
)

check(
  'an image-capable model with reasoning levels exists for the vision case',
  imageModel !== undefined,
  imageModel === undefined ? 'none' : `${imageModel.provider}/${imageModel.model} efforts=${imageModel.efforts.join(',')}`,
)

check(
  'a model with several reasoning levels exists for the effort cases',
  adjustable !== undefined,
  adjustable === undefined
    ? 'none — this deployment cannot demonstrate an effort change'
    : `${adjustable.provider}/${adjustable.model} efforts=${adjustable.efforts.join(',')}`,
)

if (textOnly !== undefined) {
  // 场景：图文需求 + 没有图像识别能力的模型
  const imageSignals = readSignals({ content: [{ type: 'image', attachment: {} }] })
  const imageNeed = classify(imageSignals)
  const imageDecision = decide({
    need: imageNeed,
    current: { provider: textOnly.provider, model: textOnly.model, reasoningEffort: textOnly.efforts[0] },
    routes,
    policy: { allowCrossProvider: false },
  })
  check(
    '真实模型表：图文需求下，无图像能力的模型被换到能看图的模型',
    imageNeed === 'image'
      && imageDecision.changed === true
      && imageDecision.route !== undefined
      && imageDecision.route.vision === true,
    `→ ${imageDecision.route?.provider}/${imageDecision.route?.model} (${imageDecision.reason})`,
  )

  // 场景：普通任务
  const routineSignals = readSignals({ content: [{ type: 'text', text: '把 README 的安装命令改成 npm 版本' }] })
  const routineNeed = classify(routineSignals)
  const routineDecision = decide({
    need: routineNeed,
    current: { provider: textOnly.provider, model: textOnly.model, reasoningEffort: textOnly.efforts[0] },
    routes,
    policy: { allowCrossProvider: false },
  })
  check(
    '真实模型表：普通任务不切换、不改力度',
    routineNeed === 'routine' && routineDecision.changed === false,
    `need=${routineNeed} changed=${routineDecision.changed} reason=${routineDecision.reason}`,
  )
}

if (adjustable !== undefined) {
  const lowest = adjustable.efforts[0]
  const highest = adjustable.efforts.at(-1)

  // 场景：推理需求
  const reasoningSignals = readSignals({
    content: [{ type: 'text', text: '请分析这个并发死锁的根因并推导修复方案' }],
  })
  const reasoningNeed = classify(reasoningSignals)
  const reasoningDecision = decide({
    need: reasoningNeed,
    current: { provider: adjustable.provider, model: adjustable.model, reasoningEffort: lowest },
    routes,
    policy: { allowCrossProvider: false },
    // The router classifies the prompt itself; a derivation that states its own
    // demand (根因, 推导) earns the ceiling. Passing the flag mirrors what the
    // live path does, so this check exercises the real branch rather than the
    // producing-task fallback.
    demanding: demandsDepth(reasoningSignals),
  })
  check(
    '真实模型表：推理需求把思考力度升到最高档',
    reasoningNeed === 'reasoning'
      && reasoningDecision.changed === true
      && reasoningDecision.effort === highest,
    `${adjustable.provider}/${adjustable.model} ${lowest} → ${reasoningDecision.effort} (最高档=${highest}, ${reasoningDecision.reason})`,
  )

  // 场景：寒暄 + 推理等级很高
  const greetingNeed = classify(readSignals({ content: [{ type: 'text', text: '你好' }] }))
  const greetingDecision = decide({
    need: greetingNeed,
    current: { provider: adjustable.provider, model: adjustable.model, reasoningEffort: highest },
    routes,
    policy: { allowCrossProvider: false },
  })
  check(
    '真实模型表：寒暄时推理等级很高，降到最低档且不换模型',
    greetingNeed === 'light'
      && greetingDecision.changed === true
      && greetingDecision.effort === lowest
      && greetingDecision.route === undefined,
    `${adjustable.provider}/${adjustable.model} ${highest} → ${greetingDecision.effort} (最低档=${lowest}, ${greetingDecision.reason})`,
  )
}

if (singleLevel !== undefined) {
  // A single-level route is a real deployment limit, and the plugin must say so
  // rather than claim the effort is "already" where it wanted to be.
  const decision = decide({
    need: 'light',
    current: { provider: singleLevel.provider, model: singleLevel.model, reasoningEffort: singleLevel.efforts[0] },
    routes,
    policy: { allowCrossProvider: false },
  })
  check(
    '真实模型表：只有单一档位的模型，寒暄如实报告为无法再降',
    decision.changed === false && decision.reason === REASON.lightSingleLevel,
    `${singleLevel.provider}/${singleLevel.model} efforts=[${singleLevel.efforts.join(',')}] reason=${decision.reason}`,
  )
}

if (imageModel !== undefined) {
  // 场景：图文需求，但当前模型已经能看图
  const decision = decide({
    need: 'image',
    current: { provider: imageModel.provider, model: imageModel.model },
    routes,
    policy: { allowCrossProvider: false },
  })
  check(
    '真实模型表：当前模型已能看图时，图文需求不切换',
    decision.changed === false && decision.reason === REASON.imageAlreadyVision,
    `changed=${decision.changed} reason=${decision.reason}`,
  )
}

// ---- The 你好 + image combination the user actually sent -------------------
const combined = readSignals({
  content: [
    { type: 'text', text: '你好' },
    { type: 'image', attachment: {} },
  ],
})
const combinedNeed = classify(combined)
check(
  '图文+文字同时出现时，图文需求优先（不被寒暄规则抢先）',
  combinedNeed === 'image',
  `need=${combinedNeed}`,
)

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — 真实模型表验证')
console.log('patch:', patchPath)
console.log('declared models:', declared.length)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
