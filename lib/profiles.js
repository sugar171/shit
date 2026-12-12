/**
 * What each model is good at, read from the deployment's own catalog.
 *
 * The Host's runtime API publishes no strengths — `LlmModelInfo` carries id,
 * name, modalities and context only. But the deployment's catalog does carry a
 * human-written line per model: `descriptionZh` / `descriptionEn`. That is the
 * provider's own statement of what the model is for, written by whoever set up
 * the route, and it is far better evidence than anything this plugin could
 * infer from a model id.
 *
 * Examples of what that field actually says on one real deployment:
 *
 *   space-bunny          「推理速度极快，编码能力强劲，并支持原生多模态输入」
 *   minimax-m3.1-flash   「擅长 office、agentic、编程任务，推理速度优异」
 *   glm-5.3              「旗舰模型，擅长复杂软件工程与长程 Agent 任务」
 *   kimi-k3-1            「前端开发能力突出，同时在知识工作与科研推理上表现出色」
 *   deep-model           「优先深度与准确性，适合复杂分析和高要求任务」
 *   balanced-model       「兼顾速度与质量，适合大多数日常工作」
 *   fast-model           「优先响应速度，适合简单任务与快速问答」
 *
 * So this module does not guess from model names. It reads the line the
 * deployment wrote and looks for the words that line uses to describe work.
 * A model whose line says nothing about a task type is left unranked for it,
 * which means it competes on capability and price rather than being penalised.
 *
 * @module dsh-prompt-model-router/profiles
 */

import { readFileSync } from 'node:fs'
import { patchPath } from './profile-path.js'

/**
 * @typedef {object} ModelTraits
 * @property {string} id - model id, lower-cased.
 * @property {string} description - the vendor line, as written.
 * @property {number} code - how strongly the line claims coding ability.
 * @property {number} writing - how strongly it claims writing ability.
 * @property {number} analysis - how strongly it claims analysis ability.
 */

/**
 * Words that state coding ability, with the weight each carries.
 *
 * Weight means specificity, not enthusiasm. "复杂软件工程" is a narrower claim
 * than "编程任务": the first says the model was built for engineering work, the
 * second says it can write code. A deployment that describes one model as an
 * engineering specialist and another as generally capable has told us which one
 * to prefer for a hard coding task, and the weights have to reflect that or the
 * ranking silently flattens the distinction.
 */
const CODE_WORDS = Object.freeze([
  // Deep, specific claims.
  ['复杂软件工程', 8], ['软件工程', 8], ['长程agent', 6], ['agent任务', 5],
  ['编码能力强劲', 8], ['编码', 6], ['前端开发', 7], ['后端开发', 7],
  ['前端', 6], ['后端', 6], ['代码', 5], ['编程', 5],
  ['software engineering', 8], ['frontend', 6], ['backend', 6],
  ['coding', 6], ['code', 5], ['programming', 5],
  // Broad claims.
  ['开发', 3], ['implement', 3], ['developer', 3],
  ['工程', 3], ['算法', 3], ['algorithm', 3], ['调试', 3], ['debug', 3],
  ['agentic', 2], ['agent', 1], ['工具调用', 1], ['tool', 1],
])

/** Words that state long-form writing ability. */
const WRITING_WORDS = Object.freeze([
  ['写作', 3], ['撰写', 3], ['文案', 3], ['创意写作', 3], ['创意', 2],
  ['长文', 3], ['文章', 2], ['创作', 3], ['设计', 1], ['办公', 2],
  ['writing', 3], ['writer', 3], ['creative', 2], ['copywriting', 3],
  ['office', 2], ['document', 2], ['content', 2],
])

/** Words that state analysis / research ability. */
const ANALYSIS_WORDS = Object.freeze([
  ['推理', 3], ['分析', 3], ['科研', 3], ['科学研究', 3], ['研究', 2],
  ['准确', 2], ['深度', 2], ['复杂', 2], ['高阶', 2], ['知识工作', 2],
  ['reasoning', 3], ['reason', 2], ['analysis', 3], ['research', 3],
  ['scientific', 3], ['accuracy', 2], ['complex', 2], ['deep', 2],
])

/** Words that state low latency, which disqualifies a model from deep work. */
const SPEED_WORDS = Object.freeze([
  ['响应速度', 2], ['速度极快', 3], ['轻量', 2], ['高效', 1], ['快速', 2],
  ['fast', 2], ['speed', 2], ['latency', 2], ['quick', 2], ['lightweight', 2],
])

/** Words that state multimodal strength beyond plain image input. */
const VISION_WORDS = Object.freeze([
  ['多模态', 2], ['视觉', 3], ['视觉理解', 3], ['图像', 2],
  ['multimodal', 2], ['vision', 3], ['visual', 3],
])

/**
 * Score one description against one word list.
 * @param {string} text - lower-cased description.
 * @param {readonly (readonly [string, number])[]} words - weighted words.
 * @returns {number} the summed weight.
 */
function scoreWords(text, words) {
  let total = 0
  for (const [word, weight] of words) {
    if (text.includes(word.toLowerCase())) total += weight
  }
  return total
}

/**
 * Turn one description line into trait scores.
 * @param {string} id - the model id.
 * @param {string} description - the vendor line.
 * @returns {ModelTraits} the scored traits.
 */
export function scoreDescription(id, description) {
  const text = String(description ?? '').toLowerCase()
  const speed = scoreWords(text, SPEED_WORDS)
  return {
    id: String(id ?? '').toLowerCase(),
    description: String(description ?? ''),
    // Speed words still discount a coding claim (a "fast" model is not sold as a
    // deep engineering one), and are ALSO exposed as their own `speed` trait so
    // an urgent prompt can prefer a model the deployment itself calls fast.
    code: scoreWords(text, CODE_WORDS) - Math.max(0, speed - 2),
    writing: scoreWords(text, WRITING_WORDS),
    analysis: scoreWords(text, ANALYSIS_WORDS),
    vision: scoreWords(text, VISION_WORDS),
    speed,
  }
}

/**
 * Read every model's description line from a profile patch.
 *
 * Every failure path returns an empty table: an unreadable patch must degrade to
 * "no declared strengths", never to invented ones.
 *
 * @param {string} patchPath - absolute path to the profile's `cordis.patch.yml`.
 * @returns {Readonly<Record<string, ModelTraits>>} traits keyed by lower-cased model id.
 */
/** Indentation of a model catalog entry's list item, one level under its provider. */
const ENTRY_INDENT = 10

export function readDescriptions(patchPath) {
  let text
  try {
    text = readFileSync(patchPath, 'utf8')
  } catch {
    return Object.freeze({})
  }

  // On a real bilingual catalog the levels are fixed:
  //
  //   10 | - creditMultiplier: 0.08        ← a model entry opens HERE
  //   12 |   descriptionZh: ...
  //   12 |   promos:                       ← nested block, not a new entry
  //   14 |   - id: some-promo-id             (deeper: a promo, not a model)
  //   16 |     - low                        (deeper still: an effort value)
  //   12 |   id: space-bunny               ← the model's own id, near the end
  //
  // Only the shallow depth opens a model, and only fields at the entry's own
  // field depth belong to it. Anything deeper is content of the entry already
  // open, so a promo id can never be mistaken for the model's identity.
  const result = {}
  let openId
  let openDescription

  /** Commit the open entry into the result table. */
  const commit = () => {
    if (openId !== undefined) {
      result[openId] = scoreDescription(openId, openDescription)
    }
    openId = undefined
    openDescription = undefined
  }

  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue
    const indent = line.length - line.trimStart().length
    const trimmed = line.trimStart()

    if (indent === ENTRY_INDENT && trimmed.startsWith('- ')) {
      commit()
      const inlineId = /^-\s+id:\s*(\S+)\s*$/.exec(trimmed)
      if (inlineId !== null) openId = inlineId[1].toLowerCase()
      continue
    }
    // Fields of the open entry sit one level in (12); deeper lines are nested
    // block content and carry no model-level identity.
    if (indent !== ENTRY_INDENT + 2) continue
    const field = /^(id|descriptionZh|descriptionEn):\s*(.+?)\s*$/.exec(trimmed)
    if (field === null) continue
    if (field[1] === 'id') {
      openId = field[2].toLowerCase()
      continue
    }
    if (openDescription === undefined) {
      openDescription = field[2].replace(/^["']|["']$/g, '')
    }
  }
  commit()

  return Object.freeze(result)
}

export function loadProfileDescriptions() {
  const path = patchPath()
  if (path === undefined) return Object.freeze({})
  return readDescriptions(path)
}

/**
 * Look up one model's traits, allowing a dated variant to resolve through its
 * family entry.
 * @param {string} modelId - the provider-owned model id.
 * @param {Readonly<Record<string, ModelTraits>>} traits - the trait table.
 * @returns {ModelTraits | undefined} the traits, or undefined when unlisted.
 */
export function traitsFor(modelId, traits) {
  if (typeof modelId !== 'string' || modelId.length === 0) return undefined
  if (traits === undefined || traits === null) return undefined
  const id = modelId.toLowerCase()
  const exact = traits[id]
  if (exact !== undefined) return exact
  let best
  let bestLength = 0
  for (const [key, value] of Object.entries(traits)) {
    if (id.startsWith(key) && key.length > bestLength) {
      best = value
      bestLength = key.length
    }
  }
  return best
}