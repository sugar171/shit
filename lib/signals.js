/**
 * Pure extraction of the routing signals one user prompt carries.
 *
 * This module knows nothing about models, agents, or Cordis. It turns a
 * `UserMessage.content` block array into a small plain object that
 * {@link module:./classify.js} can judge.
 *
 * @module dsh-prompt-model-router/signals
 */

/** Characters that cost roughly one token each (CJK, Kana, Hangul). */
const WIDE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/u

/** Whitespace, punctuation, and symbols stripped before keyword matching. */
const NOISE = /[\s\p{P}\p{S}]+/gu

/**
 * Concatenate the plain-text blocks of one message, ignoring every other
 * block type. Unknown block types contribute nothing rather than throwing.
 *
 * @param {readonly {type?: string, text?: string}[]} content - message content blocks.
 * @returns {string} the message's visible text.
 */
export function textOf(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * Whether the content carries at least one image block. This is the durable
 * signal behind a 图文需求: the request needs a model with image input.
 *
 * @param {readonly {type?: string}[]} content - message content blocks.
 * @returns {boolean} whether any image block is present.
 */
export function hasImage(content) {
  if (!Array.isArray(content)) return false
  return content.some(block => block?.type === 'image')
}

/**
 * Whether the content carries at least one attached file block.
 *
 * @param {readonly {type?: string}[]} content - message content blocks.
 * @returns {boolean} whether any file block is present.
 */
export function hasFile(content) {
  if (!Array.isArray(content)) return false
  return content.some(block => block?.type === 'file')
}

/**
 * Approximate the token cost of a prompt without a tokenizer.
 * Wide characters count as one token, everything else as a quarter token.
 *
 * @param {string} text - the prompt text.
 * @returns {number} a conservative token estimate.
 */
export function estimateTokens(text) {
  let wide = 0
  let narrow = 0
  for (const character of text) {
    if (WIDE.test(character)) wide += 1
    else narrow += 1
  }
  return Math.ceil(wide + narrow / 4)
}

/**
 * Lowercase and strip punctuation so short greetings match regardless of
 * spacing or trailing punctuation.
 *
 * @param {string} text - the prompt text.
 * @returns {string} the matchable form.
 */
export function normalize(text) {
  return text.toLowerCase().replace(NOISE, '')
}

/**
 * Read every signal the classifier needs from one message.
 *
 * @param {{content?: readonly unknown[]}} message - one user-role message.
 * @returns {{
 *   text: string,
 *   normalized: string,
 *   tokens: number,
 *   chars: number,
 *   image: boolean,
 *   file: boolean,
 * }} the detached signal record.
 */
export function readSignals(message) {
  const content = message?.content ?? []
  const text = textOf(content)
  return {
    text,
    normalized: normalize(text),
    tokens: estimateTokens(text),
    chars: text.length,
    image: hasImage(content),
    file: hasFile(content),
  }
}

/**
 * Read a short prompt together with the recent turns it follows.
 *
 * A conversation rarely restates its own subject. After "帮我写个 Python 脚本",
 * the next message is "再加个异常处理" — eleven characters, no code words, and
 * classified as chat if read alone. In context it is plainly the same coding
 * task, and a model switch there would be wrong.
 *
 * The carried text is only ever used to classify the task type, never to route
 * on its own: the user's own prompt is still the subject. Keeping the merged
 * text separate from `text` is what preserves that distinction.
 *
 * @param {{content?: readonly unknown[]}} message - the new user message.
 * @param {readonly string[]} [recent] - text of the last few user turns, oldest first.
 * @returns {{
 *   text: string,
 *   normalized: string,
 *   tokens: number,
 *   chars: number,
 *   image: boolean,
 *   file: boolean,
 *   carried: string,
 *   carriedNormalized: string,
 * }} the signal record plus carried context.
 */
export function readSignalsWithContext(message, recent) {
  const own = readSignals(message)
  const turns = Array.isArray(recent) ? recent.filter(text => typeof text === 'string' && text.length > 0) : []
  const carried = turns.join('\n')
  return {
    ...own,
    carried,
    carriedNormalized: normalize(`${carried}\n${own.text}`),
  }
}
