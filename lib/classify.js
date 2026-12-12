/**
 * Prompt classification: which need does this prompt actually state?
 *
 * The vocabulary is fixed by the product request and stays literal:
 *
 * - `image` — a 图文需求: the prompt carries an image, so it needs a model
 *   that can see. The failure this prevents is a model with no image
 *   recognition capability answering a prompt that has one.
 * - `reasoning` — a 推理需求: the prompt asks for derivation, proof, or a
 *   hard diagnosis, so it wants the reasoning effort set 更高.
 * - `light` — a greeting or acknowledgement, where a 推理等级 opened very
 *   high only makes the agent think for a long time before saying hello.
 * - `long-context` — the prompt alone overflows the current route's window.
 * - `routine` — none of the above; keep the model, do not raise the effort.
 *
 * Rules are an ordered table. The first row whose `when` accepts the signals
 * decides the classification; there is no fall-through and no nesting.
 *
 * @module dsh-prompt-model-router/classify
 */

import { normalize } from './signals.js'

/**
 * @typedef {import('./signals.js').readSignals extends (m: never) => infer R ? R : never} Signals
 */

/** @typedef {'image' | 'reasoning' | 'light' | 'long-context' | 'routine'} Need */

/**
 * The three ways this plugin may act on its own recommendation.
 *
 * Defined here, beside the need vocabulary, because both the config schema and
 * the routing policy speak it and neither owns the other.
 */
export const MODES = Object.freeze(['off', 'recommend', 'auto'])

/**
 * Substrings that state a 推理需求. Kept as data so a deployment can extend
 * the list through Config instead of editing this module.
 *
 * The list is written for the way non-experts actually ask. A user who knows
 * which effort level to pick does not need this plugin; the people who do are
 * the ones who write "帮我看看这个为什么不对" and then wonder why the answer is
 * shallow. So beside the technical vocabulary it carries the plain-language
 * requests for a careful answer.
 */
export const REASONING_MARKERS = Object.freeze([
  // Chinese — explicit request for depth
  '推理', '推导', '证明', '论证', '反证', '深入', '仔细想', '认真想', '步骤推理',
  '详细分析', '深入分析', '仔细分析', '想清楚', '好好想想', '慢慢想',
  // Chinese — diagnostic work
  '为什么', '原因', '分析', '权衡', '取舍', '设计', '架构', '复杂度', '算法',
  '并发', '死锁', '竞态', '疑难', '排查', '诊断', '根因', '定位问题',
  '哪里错', '哪里出问题', '为什么不', '怎么会', '什么导致', '问题出在',
  '怎么解决', '如何解决', '怎么优化', '如何优化', '怎么实现', '如何实现',
  '怎么设计', '如何设计', '该怎么', '应该怎么',
  // Chinese — code and engineering judgement
  '重构', '调试', '报错', '异常', '性能', '瓶颈', '内存泄漏', '安全漏洞',
  '方案', '思路', '原理', '机制', '底层', '源码', '数学',
  // Chinese — decisions a person cannot resolve alone
  '选哪个', '哪个更好', '哪个更合适', '哪个更适合', '哪个更划算', '哪个更值得',
  '哪个好', '更划算', '更值得', '值得买', '值得入手', '值不值',
  '优缺点', '利弊', '区别', '差异',
  '对比一下', '对比下', '比较一下', '哪个更', '有什么不同',
  '评估', '值得吗', '靠谱吗', '可行吗', '风险', '适合生产', '适合什么场景',
  '是最好的', '最合适', '最优', '合适吗', '好不好',
  // English
  'reason', 'prove', 'proof', 'derive', 'derivation', 'why', 'analyze', 'analyse',
  'trade-off', 'tradeoff', 'architecture', 'complexity', 'algorithm', 'concurrency',
  'deadlock', 'race condition', 'diagnose', 'root cause', 'debug', 'math', 'theorem',
  'refactor', 'optimi', 'bottleneck', 'memory leak', 'vulnerab',
  'step by step', 'think carefully', 'think hard', 'in depth',
])

/**
 * Whole-prompt utterances that only greet, acknowledge, or continue. Compared
 * after {@link module:./signals.js normalize} strips punctuation and spacing.
 */
export const LIGHT_UTTERANCES = Object.freeze([
  '你好', '您好', 'hi', 'hello', 'hey', 'yo', '嗨', '哈喽', '在吗', '在么',
  '谢谢', '多谢', '感谢', 'thanks', 'thankyou', 'thx', 'ok', 'okay', '好的',
  '好', '嗯', '收到', '明白', '明白了', '知道了', '了解', '继续', 'goon',
  'continue', '是的', '对', '对的', '行', '可以', '测试', 'test', 'testtest',
])

/** A prompt shorter than this cannot carry a task, so it is not treated as one. */
export const LIGHT_MAX_CHARS = 24

/** Keywords that signal urgency; used to prefer faster models. */
export const URGENCY_MARKERS = Object.freeze([
  '马上', '尽快', '急', '快', 'urgent', 'asap', 'quickly', 'fast',
])

/**
 * The shortest prompt that may still raise the reasoning effort on a marker.
 *
 * Set low on purpose. The failure this plugin exists to prevent is a shallow
 * answer to a real question, and that failure is worse than a slower answer to
 * a small one: a wrong answer costs a re-ask, a wrong turn of thought costs a
 * moment. So the floor only excludes prompts that cannot carry a subject at
 * all — "怎么" (2), "为什么" (3) — and lets "值得买吗" (4) through, because the
 * user did name something they are uncertain about even if the words are few.
 */
// 推理标记计数：单个词给次高档，两个以上给最高档
// 保留 REASONING_MIN_CHARS 用于过滤纯噪声，但不再一刀切 max
export const REASONING_MIN_CHARS = 4

/**
 * Match one normalized prompt against a marker list.
 *
 * Markers are normalized the same way prompts are, so a multi-word or
 * hyphenated marker ("race condition", "trade-off") matches the punctuation-free
 * prompt form instead of silently never matching.
 *
 * @param {string} normalized - the matchable prompt text.
 * @param {readonly string[]} markers - markers as written in the config.
 * @returns {boolean} whether any marker occurs.
 */
function containsAny(normalized, markers) {
  return markers.some(marker => normalized.includes(normalize(marker)))
}

/**
 * Whether the prompt is a bare greeting or acknowledgement.
 * @param {import('./signals.js').readSignals extends (m: never) => infer R ? R : never} signals - prompt signals.
 * @param {readonly string[]} utterances - the accepted whole-prompt utterances.
 * @returns {boolean} whether the prompt says nothing to act on.
 */
function isLight(signals, utterances) {
  if (signals.chars === 0) return true
  if (signals.chars > LIGHT_MAX_CHARS) return false
  return utterances.includes(signals.normalized)
}

/**
 * Build the ordered rule table once, so callers never re-allocate it.
 * @param {{reasoningMarkers: readonly string[], lightUtterances: readonly string[], contextWindow?: number}} options - resolved rule data.
 * @returns {readonly {need: Need, when: (s: Signals) => boolean}[]} the ordered table.
 */
function buildRules(options) {
  const { reasoningMarkers, lightUtterances, contextWindow } = options
  return Object.freeze([
    // A 图文需求 outranks everything: no amount of reasoning compensates for a
    // model that cannot see the image.
    { need: 'image', when: signals => signals.image },
    // The over-eager reasoning scenario: a greeting should not think hard.
    { need: 'light', when: signals => isLight(signals, lightUtterances) },
    // An attached file the route cannot read is a context problem, not a
    // reasoning problem, so it is classified before reasoning markers.
    {
      need: 'long-context',
      when: signals => contextWindow !== undefined && signals.tokens > contextWindow * 0.8,
    },
    {
      need: 'reasoning',
      when: signals =>
        signals.chars >= REASONING_MIN_CHARS
        && containsAny(signals.normalized, reasoningMarkers),
    },
    // Producing work — code, a document, a piece of analysis — benefits from
    // more thought even when the prompt names no reasoning word. "帮我写一个
    // 读取 Excel 并汇总的脚本" is a real task with nothing to get right by
    // thinking fast, and the hard part of such a request is the design, not the
    // typing. This row exists because measuring against a difficulty benchmark
    // showed exactly that gap: moderate producing-tasks were landing in
    // `routine` and getting the shallowest pass.
    //
    // It sits last, so every capability and greeting rule above still wins, and
    // a producing-task with no text beyond a bare verb still falls through.
    {
      need: 'reasoning',
      when: signals =>
        signals.chars >= PRODUCING_MIN_CHARS
        && isProducingTask(signals),
    },
  ])
}

/**
 * Shortest prompt that can plausibly ask for real output.
 *
 * Four characters: "跑一下测试" is five and is unambiguously a request to do
 * work. The floor only excludes a bare verb with no object ("执行" alone), which
 * gives nothing to act on.
 */
export const PRODUCING_MIN_CHARS = 4

/**
 * Whether the prompt asks for produced work rather than a quick answer.
 *
 * Deliberately coarse: it looks for the words that request an artifact. A
 * question about code ("列表和元组的区别") is not a request to produce code, so
 * the verbs matter more than the nouns here.
 *
 * @param {import('./signals.js').readSignals extends (m: never) => infer R ? R : never} signals - prompt signals.
 * @returns {boolean} whether the prompt asks for produced work.
 */
function isProducingTask(signals) {
  return containsAny(signals.normalized, PRODUCING_MARKERS)
}

/**
 * Verbs and framings that request output rather than an answer.
 *
 * Kept separate from the task-type marker lists on purpose: those classify what
 * the prompt is about, these decide whether it asks for something to be made.
 */
export const PRODUCING_MARKERS = Object.freeze([
  // Chinese — asking for an artifact to be made
  '帮我写', '帮我写一个', '帮我写个', '写一个', '写个', '写一份', '写一篇',
  '生成', '创建', '搭建', '实现', '开发', '重构', '设计一个', '设计个',
  '翻译成', '改写成', '润色',
  '起草', '撰写', '编写', '输出一份',
  // Chinese — asking for work to be carried out rather than answered.
  // "跑一下测试" is a request to do a job of work, and it belongs here: the
  // deployment reported the gap after a real prompt of exactly this shape was
  // classified `routine` and got the shallowest pass.
  '跑一下', '跑个', '跑一遍', '执行', '验证一下', '测一下', '测试一下',
  '检查一下', '排查一下', '调一下', '修一下', '改一下', '加一下',
  '整理一下', '整理成', '汇总一下', '汇总成', '转换一下', '转换一下成',
  '部署', '安装好', '配置好', '提交', '发布',
  // English
  'write', 'draft', 'generate', 'create', 'implement', 'build', 'refactor',
  'design a', 'translate', 'summarize', 'run the test', 'run tests',
  'execute', 'verify', 'check it', 'fix it', 'deploy', 'ship it',
])

/**
 * Whether the prompt signals urgency ("马上", "尽快", "急", "urgent"...).
 *
 * An urgency signal does not change WHAT is asked, only how fast it should be
 * answered, so it never switches a model on its own. It is reported as a
 * preference toward a speed-declaring model — the same "suggest, do not impose"
 * rule every other preference follows here.
 *
 * @param {Signals} signals - the prompt signals.
 * @param {{urgencyMarkers?: readonly string[]}} [options] - deployment overrides.
 * @returns {boolean} whether the prompt asks for speed.
 */
export function isUrgent(signals, options = {}) {
  const markers = options.urgencyMarkers ?? URGENCY_MARKERS
  if (signals.chars === 0) return false
  return containsAny(signals.normalized, markers)
}

/**
 * Classify one prompt.
 *
 * @param {Signals} signals - the prompt signals from `readSignals`.
 * @param {{
 *   reasoningMarkers?: readonly string[],
 *   lightUtterances?: readonly string[],
 *   contextWindow?: number,
 * }} [options] - deployment overrides; absent fields use the shipped lists.
 * @returns {Need} the single need this prompt states.
 */
export function classify(signals, options = {}) {
  const rules = buildRules({
    reasoningMarkers: options.reasoningMarkers ?? REASONING_MARKERS,
    lightUtterances: options.lightUtterances ?? LIGHT_UTTERANCES,
    contextWindow: options.contextWindow,
  })
  for (const rule of rules) {
    if (rule.when(signals)) return rule.need
  }
  return 'routine'
}

/**
 * Count how many reasoning markers matched.
 *
 * Used by `decide` to choose between "次高档" (single marker) and "最高档" (two+).
 *
 * @param {Signals} signals - the prompt signals.
 * @param {{reasoningMarkers?: readonly string[]}} [options] - deployment overrides.
 * @returns {number} count of distinct markers found.
 */
export function countReasoningMarkers(signals, options = {}) {
  const markers = options.reasoningMarkers ?? REASONING_MARKERS
  if (signals.chars < REASONING_MIN_CHARS) return 0
  let count = 0
  const seen = new Set()
  for (const marker of markers) {
    const needle = String(marker).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
    if (needle.length === 0 || seen.has(needle)) continue
    seen.add(needle)
    if (signals.normalized.includes(needle)) count += 1
  }
  return count
}

/**
 * Whether the prompt asked for depth in its own words.
 *
 * Kept for backward compatibility; callers should prefer `countReasoningMarkers`.
 *
 * @param {Signals} signals - the prompt signals.
 * @param {{reasoningMarkers?: readonly string[]}} [options] - deployment overrides.
 * @returns {boolean} whether at least one reasoning marker matched.
 */
export function demandsDepth(signals, options = {}) {
  return countReasoningMarkers(signals, options) > 0
}
