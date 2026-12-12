/**
 * Reading the credit multiplier a deployment already declares.
 *
 * The Host's adapter does not report price: `resolveModel` returns modalities,
 * context and reasoning levels only. But the deployment's own profile patch does
 * carry one — `creditMultiplier` per catalog entry — because that is how a
 * provider bills. WB publishes it (`minimax-m3.1-flash` ×0.08,
 * `deepseek-v4.1-flash` ×0.11, `kimi-k3-1` ×1.62); a plain Bailian account has
 * no equivalent and declares nothing.
 *
 * So the router reads the same declaration the user sees in their own UI. It
 * never reads an API key, a balance, or a token — only the relative multiplier
 * that is already written in a file on this machine.
 *
 * When a provider declares nothing, that model gets no cost, and
 * `compareCost` treats "no cost" as equal to everything. A deployment that
 * publishes no prices therefore routes on capability alone, which is the honest
 * answer: the best model for the prompt, with no guessed discount.
 *
 * @module dsh-prompt-model-router/cost
 */

import { readFileSync } from 'node:fs'
import { patchPath } from './profile-path.js'

/**
 * Normalize a user-supplied cost table.
 *
 * Entries must be positive finite numbers. A malformed entry is dropped rather
 * than coerced, because a silently-zeroed price would make that model look free
 * and win every tie.
 *
 * @param {unknown} table - costs as configured, keyed by model id.
 * @returns {Readonly<Record<string, number>>} the usable entries, lower-cased.
 */
export function normalizeCosts(table) {
  if (table === null || typeof table !== 'object') return Object.freeze({})
  const result = {}
  for (const [key, value] of Object.entries(table)) {
    if (typeof key !== 'string' || key.length === 0) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    result[key.toLowerCase()] = value
  }
  return Object.freeze(result)
}

/**
 * Read the `creditMultiplier` each catalog entry declares.
 *
 * The patch is a fixed-shape document written by the deployment's own tooling,
 * so a targeted line scan is enough and avoids a YAML dependency. An entry is
 * recognized by carrying an `id`; its multiplier may appear before or after
 * that line, so the scan collects both within one list item.
 *
 * Every failure path returns an empty table: an unreadable patch must degrade
 * to "prices unknown", never to a wrong price.
 *
 * @param {string} patchPath - absolute path to the profile's `cordis.patch.yml`.
 * @returns {Readonly<Record<string, number>>} declared multipliers, lower-cased.
 */
export function readDeclaredCosts(patchPath) {
  let text
  try {
    text = readFileSync(patchPath, 'utf8')
  } catch {
    return Object.freeze({})
  }

  // A catalog entry spans from one model list item to the next, and its fields
  // can sit dozens of lines apart: the real patch opens an entry with
  // `- creditMultiplier: 0.08` and only reaches `id:` near the end.
  //
  // The tricky part is telling a model entry from a nested value array. Both
  // look like `- something`; the difference is that a model entry opens a
  // MAPPING key (`- id:` or `- creditMultiplier:`), while a value array holds
  // scalars (`- max`). Only a mapping key starts a new entry, which is what
  // keeps a pricing entry from being cut in half by its own reasoning levels.
  const result = {}
  let openId
  let openCredit

  /** Commit the open entry into the result table. */
  const commit = () => {
    if (openId !== undefined && openCredit !== undefined
      && Number.isFinite(openCredit) && openCredit > 0) {
      result[openId] = openCredit
    }
    openId = undefined
    openCredit = undefined
  }

  for (const line of text.split(/\r?\n/)) {
    // Only a mapping-opening list item starts a new catalog entry.
    const item = /^(\s*)- (id|creditMultiplier|name|supportsImages|contextWindow|maxTokens|descriptionZh|descriptionEn|supportsToolCall|reasoning|promos):(.*)$/.exec(line)
    if (item !== null) {
      const depth = item[1].length
      // Deeply nested items belong to a promo block, not to a model entry.
      if (depth <= 12) {
        commit()
        const key = item[2]
        const rest = item[3].trim()
        if (key === 'id' && rest.length > 0) openId = rest.toLowerCase()
        if (key === 'creditMultiplier' && rest.length > 0) {
          const value = Number(rest)
          if (Number.isFinite(value)) openCredit = value
        }
        continue
      }
    }
    if (openId === undefined && openCredit === undefined) continue
    const field = /^\s+(id|creditMultiplier):\s*(\S+)\s*$/.exec(line)
    if (field === null) continue
    if (field[1] === 'id') openId = field[2].toLowerCase()
    else {
      const value = Number(field[2])
      if (Number.isFinite(value)) openCredit = value
    }
  }
  commit()

  return Object.freeze(result)
}
export function loadProfileCosts() {
  const path = patchPath()
  if (path === undefined) return Object.freeze({})
  return readDeclaredCosts(path)
}

/**
 * Look up the relative cost of one model.
 *
 * An exact id wins; otherwise the longest configured prefix the id starts with
 * is used, so a price declared for a family covers its dated variants. A model
 * that matches nothing returns undefined, which means "same as everything else"
 * downstream — never "expensive".
 *
 * @param {string} modelId - the provider-owned model id.
 * @param {Readonly<Record<string, number>>} costs - cost table.
 * @returns {number | undefined} the declared cost, or undefined when unset.
 */
export function relativeCost(modelId, costs) {
  if (typeof modelId !== 'string' || modelId.length === 0) return undefined
  if (costs === undefined || costs === null) return undefined
  const id = modelId.toLowerCase()

  const exact = costs[id]
  if (typeof exact === 'number') return exact

  let best
  let bestLength = 0
  for (const [key, value] of Object.entries(costs)) {
    if (id.startsWith(key) && key.length > bestLength) {
      best = value
      bestLength = key.length
    }
  }
  return best
}

/**
 * Compare two costs, treating any unknown as equal.
 *
 * This is the rule that makes the feature safe: an unpriced model neither wins
 * nor loses on price, so a provider that declares no multiplier still gets a
 * capability-only decision instead of a biased one.
 *
 * @param {number | undefined} left - first cost.
 * @param {number | undefined} right - second cost.
 * @returns {number} negative when the left is cheaper, 0 when not comparable.
 */
export function compareCost(left, right) {
  if (typeof left !== 'number' || typeof right !== 'number') return 0
  if (!Number.isFinite(left) || !Number.isFinite(right)) return 0
  return left - right
}