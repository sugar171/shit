/**
 * Known model capabilities, used only when the adapter discloses nothing.
 *
 * The Host's adapter is authoritative: when it reports `inputModalities`, that
 * answer wins and this table is never consulted. But an adapter that declares
 * nothing leaves a real gap — a prompt with an image then has no way to know
 * whether the current route can read it.
 *
 * This table fills that gap for models whose published capability is known. It
 * is deliberately small and conservative: an entry exists only where a
 * published source states the answer, and an unknown model stays unknown rather
 * than being guessed either way.
 *
 * Sources (checked 2026-12-11):
 * - `deepseek-v4.1-flash` — native multimodal support, per NVIDIA NIM's model
 *   listing (`build.nvidia.com/deepseek-ai`).
 * - Hy4 (`hy4std`, `hy4flash`) — Tencent Hunyuan's first model with vision, per
 *   the Hy4 release notes (`cloud.tencent.com/developer/article/2775851`,
 *   `hy.tencent.com/research/hy4`).
 * - `minimax-m4` — native text, image, and video input, per launch coverage
 *   (`news.qq.com/rain/a/20261204A08NAQ00`).
 *
 * @module dsh-prompt-model-router/known-models
 */

/**
 * @typedef {object} KnownCapability
 * @property {boolean} vision - whether the model accepts image input.
 * @property {string} source - where this answer comes from.
 */

/**
 * Capabilities keyed by lowercase model id.
 *
 * Matching is on the model id alone, because a deployment may register the same
 * model under several providers. A substring match is used as a fallback so a
 * dated variant (`-1017`, `-0902`) resolves to its family entry.
 *
 * @type {Readonly<Record<string, KnownCapability>>}
 */
export const KNOWN_MODELS = Object.freeze({
  'deepseek-v4.1-flash': {
    vision: true,
    source: 'NVIDIA NIM: native multimodal support',
  },
  'deepseek-v4-flash': {
    vision: true,
    source: 'NVIDIA NIM: native multimodal support',
  },
  hy4std: {
    vision: true,
    source: 'Tencent Hunyuan Hy4 release: first Hunyuan model with vision',
  },
  hy4flash: {
    vision: true,
    source: 'Tencent Hunyuan Hy4 release: first Hunyuan model with vision',
  },
  'minimax-m4': {
    vision: true,
    source: 'MiniMax M4 launch: native text, image, and video input',
  },
  'qwen3.8-omni-flash': {
    vision: true,
    source: 'Qwen Omni family: multimodal input',
  },
  'qwen3.8-omni': {
    vision: true,
    source: 'Qwen Omni family: multimodal input',
  },
  'qwen3-omni': {
    vision: true,
    source: 'Qwen Omni family: multimodal input',
  },
})

/**
 * Look up a model id in the known-capability table.
 *
 * An exact id wins; otherwise the longest registered prefix that the id starts
 * with is used, so `deepseek-v4.1-flash-1017` resolves through
 * `deepseek-v4.1-flash`. A model that matches nothing returns undefined and
 * stays unknown.
 *
 * @param {string} modelId - the provider-owned model id.
 * @returns {KnownCapability | undefined} the published capability, when known.
 */
export function knownCapability(modelId) {
  if (typeof modelId !== 'string' || modelId.length === 0) return undefined
  const id = modelId.toLowerCase()
  const exact = KNOWN_MODELS[id]
  if (exact !== undefined) return exact
  let best
  let bestLength = 0
  for (const [key, capability] of Object.entries(KNOWN_MODELS)) {
    if (id.startsWith(key) && key.length > bestLength) {
      best = capability
      bestLength = key.length
    }
  }
  return best
}
