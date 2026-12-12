/**
 * Task type: what kind of work does this prompt ask for?
 *
 * This is deliberately separate from `need` (which answers "does the current
 * model lack a capability?"). A prompt can need nothing and still be a coding
 * task, and knowing the task type lets the router prefer a model that is
 * documented to be good at it.
 *
 * The critical constraint: **the Host does not publish per-model strengths.**
 * `LlmModelInfo` carries id, name, description, modalities and context — no
 * "good at coding" flag. So this module classifies the PROMPT, and the model
 * side is supplied by the deployment through Config (`modelStrengths`) or by a
 * published table. Guessing that a model is good at coding because its name
 * contains "coder" would be fabrication, and a wrong guess here produces a
 * worse answer, not a cheaper one.
 *
 * When no model declares a strength for a task type, task type changes nothing:
 * routing stays exactly as it would be without it.
 *
 * @module dsh-prompt-model-router/task-type
 */

/**
 * @typedef {'code' | 'writing' | 'analysis' | 'chat' | 'general'} TaskType
 */

/**
 * Substrings that mark a coding task, in the phrasing people actually use.
 *
 * Kept as data so a deployment can extend it through Config, exactly like the
 * reasoning markers.
 */
export const CODE_MARKERS = Object.freeze([
  // Chinese — acting on code
  '代码', '函数', '方法', '类', '接口', '脚本', '程序', '源码',
  '写个', '写一个', '实现', '开发', '编码', '编程', '重构', '调试', 'debug',
  '报错', '异常', '堆栈', '编译', '构建', '部署', '测试', '单元测试',
  '数据库', '查询', 'sql', 'api', '后端', '前端', '页面', '组件',
  '算法', '数据结构', '正则', '语法', '类型', '依赖', '版本',
  // Chinese — languages and tooling
  'python', 'javascript', 'typescript', 'java', 'golang', 'rust', 'c++', 'c#',
  'react', 'vue', 'node', 'npm', 'git', 'docker', 'linux', 'shell', 'bash',
  // English
  'code', 'function', 'method', 'class', 'interface', 'script', 'program',
  'implement', 'develop', 'refactor', 'debug', 'compile', 'build', 'deploy',
  'unit test', 'database', 'query', 'backend', 'frontend', 'component',
  'algorithm', 'data structure', 'regex', 'syntax', 'dependency', 'bug',
])

/** Substrings that mark a long-form writing task. */
export const WRITING_MARKERS = Object.freeze([
  // Chinese — documents people actually ask for
  '报告', '文档', '白皮书', '总结', '汇报', '纪要',
  '文章', '文案', '稿', '撰写', '起草', '润色', '改写', '扩写', '缩写',
  '小说', '故事', '剧本', '诗', '散文', '周报', '日报', '月报',
  '邮件', '通知', '公告', '说明书', '手册', '指南', '教程', '策划',
  '长文', '长篇', '章节', '大纲', '目录', '排版',
  // English
  'report', 'document', 'whitepaper', 'summary', 'memo', 'article', 'essay',
  'draft', 'rewrite', 'polish', 'novel', 'story', 'script', 'poem',
  'email', 'manual', 'guide', 'tutorial', 'proposal', 'outline',
])

/** Substrings that mark analysis of data or evidence rather than code. */
export const ANALYSIS_MARKERS = Object.freeze([
  '数据', '统计', '趋势', '指标', '报表', '图表', '对比', '相关性',
  '洞察', '结论', '评估', '调研', '研究', '文献', '综述',
  '方案', '风险', '取舍', '利弊', '可行性', '优劣',
  'dataset', 'statistics', 'trend', 'metric', 'chart', 'correlation',
  'insight', 'evaluation', 'survey', 'research', 'literature', 'review',
  'risk', 'tradeoff', 'feasibility',
])

/**
 * Longest prompt that is still treated as plain conversation.
 *
 * A short prompt with no code, no document and no analysis markers is someone
 * talking, not producing work — and a chat deserves the cheapest adequate
 * model, not a specialist. Kept tight because a 30-character question is
 * usually a real question.
 */
export const CHAT_MAX_CHARS = 20

/**
 * At or below this length a prompt is an acknowledgement, not a task.
 *
 * "好" / "嗯" / "OK" carry no subject of their own. Inheriting the previous
 * turn's task type for them would hand a bare confirmation the model chosen for
 * real work — and, worse, change its effort. Short enough to be an answer rather
 * than a request, so it is read on its own.
 *
 * Kept separate from `CHAT_MAX_CHARS`: that one controls how a prompt is
 * classified, this one controls whether history may be consulted at all.
 */
// 用户决定：超短回复（好/嗯/OK）也继承上下文。
// 注意：判定式是 chars > NO_INHERIT_MAX_CHARS，所以 0 = 任何非空提示词都继承；
// 千万别改成 Infinity——那会让条件永假，变成「永远不继承」，恰好相反。
export const NO_INHERIT_MAX_CHARS = 0

/**
 * Count how many markers from one list occur in a normalized prompt.
 * @param {string} normalized - the matchable prompt text.
 * @param {readonly string[]} markers - markers as written in the config.
 * @returns {number} the number of distinct markers found.
 */
function countMatches(normalized, markers) {
  let total = 0
  const seen = new Set()
  for (const marker of markers) {
    const needle = String(marker).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
    if (needle.length === 0 || seen.has(needle)) continue
    seen.add(needle)
    if (normalized.includes(needle)) total += 1
  }
  return total
}

/**
 * Phrases that explicitly end the previous subject.
 *
 * Carrying context across a boundary is worse than not carrying it: the router
 * would answer a fresh question with the model it chose for the old one. So an
 * explicit topic change wins over any inherited signal.
 */
export const TOPIC_RESET_MARKERS = Object.freeze([
  '换个话题', '换一个话题', '另外', '顺便问', '不相关', '无关',
  '切换话题', '说点别的', '问别的', '新的问题', '另一个问题',
  'change topic', 'another question', 'unrelated', 'different question',
  'off topic', 'separately',
])

/**
 * Whether the prompt explicitly ends the previous subject.
 * @param {string} normalized - the normalized prompt text.
 * @returns {boolean} whether the topic changed.
 */
function resetsTopic(normalized) {
  return TOPIC_RESET_MARKERS.some(marker => normalized.includes(
    marker.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, ''),
  ))
}

/**
 * Classify the kind of work one prompt asks for.
 *
 * Scoring rather than first-match, because a prompt often names several things
 * at once ("写一份接口文档" is both code and writing). The count decides, and ties
 * resolve toward the earlier type in this order: code, writing, analysis, chat.
 * Code wins ties because a coding answer that is wrong is unusable, while a
 * document that is slightly less polished is still a document.
 *
 * @param {{text: string, normalized: string, chars: number, carriedNormalized?: string}} signals - prompt signals.
 * @param {{
 *   codeMarkers?: readonly string[],
 *   writingMarkers?: readonly string[],
 *   analysisMarkers?: readonly string[],
 * }} [options] - deployment overrides.
 * @returns {TaskType} the task type.
 */
export function classifyTaskType(signals, options = {}) {
  // The current prompt decides unless it is too thin to say anything. A follow-up
  // like "再加个异常处理" carries no noun of its own, so the turn it continues
  // supplies the subject; a full sentence is read on its own so a topic change
  // is noticed immediately. An explicit "换个话题" beats inheritance, but the
  // new prompt is still classified on its own merits.
  const carried = typeof signals.carriedNormalized === 'string' ? signals.carriedNormalized : ''
  const useCarried = signals.chars > NO_INHERIT_MAX_CHARS
    && signals.chars < CHAT_MAX_CHARS
    && carried.length > 0
    && !resetsTopic(signals.normalized)

  // Score the prompt itself, and the carried context only when it is inherited.
  // A topic change after "另外" must be judged by what it says, not by what came
  // before it — but it must also not be rounded down to `chat` just for being
  // short.
  // ✂ 清理：原来 own/merged/scores 三个中间变量里 merged 是死冗余，一步到位。
  const scores = useCarried ? countScores(carried, options) : countScores(signals.normalized, options)

  if (scores.code === 0 && scores.writing === 0 && scores.analysis === 0) {
    return signals.chars <= CHAT_MAX_CHARS ? 'chat' : 'general'
  }
  if (scores.code >= scores.writing && scores.code >= scores.analysis) return 'code'
  if (scores.writing >= scores.analysis) return 'writing'
  return 'analysis'
}

/**
 * Count marker matches for each task family.
 * @param {string} text - normalized text to score.
 * @param {object} options - deployment marker overrides.
 * @returns {{code: number, writing: number, analysis: number}} the counts.
 */
function countScores(text, options) {
  return {
    code: countMatches(text, options.codeMarkers ?? CODE_MARKERS),
    writing: countMatches(text, options.writingMarkers ?? WRITING_MARKERS),
    analysis: countMatches(text, options.analysisMarkers ?? ANALYSIS_MARKERS),
  }
}
