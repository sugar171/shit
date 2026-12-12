/**
 * Model capability discovery over the Host's own LLM registry.
 *
 * This module never invents a model list. It reads what the deployment has
 * actually registered — `ctx.llm.listProviders()`, `listModels()`, and
 * `resolveModelInfo()` — and normalizes it into plain route records. A model
 * the deployment does not register never participates in routing.
 *
 * @module dsh-prompt-model-router/capabilities
 */

import { compareCost, relativeCost } from './cost.js'
import { knownCapability } from './known-models.js'

/**
 * @typedef {object} Route
 * @property {string} provider - registered provider route key.
 * @property {string} model - provider-owned model id.
 * @property {string} name - display name for the recommendation card.
 * @property {boolean} vision - whether the route accepts image input.
 * @property {boolean} visionKnown - whether the adapter disclosed modalities at all.
 * @property {number} contextWindow - declared context window, or 0 when unknown.
 * @property {readonly string[]} efforts - selectable reasoning efforts, least first.
 * @property {string | undefined} defaultEffort - the adapter's own default effort.
 */

/**
 * Look up one model's manual capability override, case-insensitively.
 *
 * The registry and the config can disagree on letter case, and a capability the
 * user typed by hand must not be silently missed over a capital. Matching is on
 * the lower-cased id, the same rule `relativeCost` and `traitsFor` use.
 *
 * @param {object | undefined} overrides - the configured override table.
 * @param {string} modelId - the provider-owned model id.
 * @returns {{efforts?: readonly string[], vision?: boolean} | undefined} the override, when present.
 */
function overrideFor(overrides, modelId) {
  if (overrides === undefined || overrides === null || typeof overrides !== 'object') return undefined
  const id = String(modelId ?? '').toLowerCase()
  if (id.length === 0) return undefined
  for (const [key, value] of Object.entries(overrides)) {
    if (String(key).toLowerCase() === id) return value
  }
  return undefined
}

/**
 * Read the image capability of one route.
 *
 * Precedence, strongest first:
 *
 * 1. Manual override (user knows better than adapter).
 * 2. The adapter's own `inputModalities`.
 * 3. The published-capability table in `./known-models.js`.
 * 4. Unknown.
 *
 * @param {{inputModalities?: readonly string[], id?: string}} info - resolved model metadata.
 * @param {string} [modelId] - the model id, for overrides lookup.
 * @param {object} [overrides] - user-supplied manual capabilities.
 * @returns {{vision: boolean, visionKnown: boolean, source: string}} the capability answer.
 */
export function readVision(info, modelId, overrides) {
  // 用户决定：手工覆盖优先
  const override = overrideFor(overrides, modelId ?? info?.id ?? '')
  if (override !== undefined && typeof override.vision === 'boolean') {
    return { vision: override.vision, visionKnown: true, source: 'override' }
  }
  const modalities = info?.inputModalities
  if (Array.isArray(modalities)) {
    return { vision: modalities.includes('image'), visionKnown: true, source: 'adapter' }
  }
  const known = knownCapability(modelId ?? info?.id ?? '')
  if (known !== undefined) {
    return { vision: known.vision, visionKnown: true, source: known.source }
  }
  return { vision: false, visionKnown: false, source: 'unknown' }
}

/**
 * Normalize one adapter-returned route into the plain record routing uses.
 *
 * @param {string} provider - provider route key.
 * @param {{id: string, name?: string}} model - catalog entry.
 * @param {{
 *   inputModalities?: readonly string[],
 *   context?: {contextWindow?: number},
 *   reasoning?: {efforts?: readonly {id: string}[], defaultEffort?: string},
 * }} resolved - exact-route metadata.
 * @returns {Route} the detached route record.
 */
export function toRoute(provider, model, resolved, costTable, overrides) {
  const { vision, visionKnown, source } = readVision(resolved, model.id, overrides)
  let efforts = Array.isArray(resolved?.reasoning?.efforts)
    ? resolved.reasoning.efforts.map(effort => effort.id)
    : []
  // 用户决定：手工覆盖 efforts（适配器沉默时补全，如 bailian 无档位声明）
  const override = overrideFor(overrides, model.id)
  if (override !== undefined && Array.isArray(override.efforts) && override.efforts.length > 0) {
    efforts = override.efforts.filter(e => typeof e === 'string' && e.length > 0)
  }
  return {
    provider,
    model: model.id,
    name: model.name ?? model.id,
    vision,
    visionKnown,
    visionSource: source,
    contextWindow: resolved?.context?.contextWindow ?? 0,
    efforts,
    defaultEffort: resolved?.reasoning?.defaultEffort,
    cost: relativeCost(model.id, costTable),
  }
}

/**
 * Whether two route records name the same provider/model pair.
 * @param {Route | undefined} left - first route.
 * @param {Route | undefined} right - second route.
 * @returns {boolean} whether both name the same route.
 */
export function sameRoute(left, right) {
  if (left === undefined || right === undefined) return false
  return left.provider === right.provider && left.model === right.model
}

/**
 * Order routes for a need. The comparators are data, so a new need adds one
 * row instead of another branch.
 *
 * Lower sorts first. `vision` needs an explicit `true`, so an undisclosed
 * capability never wins an image request.
 *
 * @type {Readonly<Record<string, (route: Route) => number>>}
 */
const PREFERENCE = Object.freeze({
  // Among routes that can see, prefer the one that also reasons better and
  // holds more context: a model chosen for an image still has to answer well.
  image: route => (route.vision === true ? 0 : 1),
  // Reasoning prefers a route that actually exposes selectable efforts.
  reasoning: route => (route.efforts.length > 0 ? 0 : 1),
  light: route => (route.efforts.length > 0 ? 0 : 1),
  'long-context': route => -route.contextWindow,
  routine: () => 0,
})

/** Secondary preference used to break ties within the same capability class. */
const TIEBREAK = Object.freeze({
  // More reasoning levels, then more context. Cost is NOT folded in here: an
  // unknown cost has to stay neutral, and an array comparator can only express
  // "better or worse". `rank` applies cost as a separate, neutral-aware step.
  image: route => [-route.efforts.length, -route.contextWindow],
  reasoning: route => [-route.efforts.length, -route.contextWindow],
  light: route => [-route.efforts.length, -route.contextWindow],
  'long-context': route => [0, -route.contextWindow],
  routine: () => [0, 0],
})

/**
 * Sort candidate routes for one need without mutating the input.
 *
 * Capability class decides first; within one class the route with more
 * reasoning levels and a wider context wins. Cost breaks the LAST tie, and only
 * between routes whose cost is actually known — an unmeasured price must not
 * decide anything, or an unlisted model would silently lose every comparison.
 *
 * @param {readonly Route[]} routes - candidate routes.
 * @param {string} need - the classified need.
 * @returns {Route[]} a new array in preference order.
 */
export function rank(routes, need) {
  const compare = PREFERENCE[need] ?? PREFERENCE.routine
  const tiebreak = TIEBREAK[need] ?? TIEBREAK.routine
  return [...routes].sort((left, right) => {
    const byPreference = compare(left) - compare(right)
    if (byPreference !== 0) return byPreference
    const leftTie = tiebreak(left)
    const rightTie = tiebreak(right)
    for (let index = 0; index < leftTie.length; index += 1) {
      const delta = leftTie[index] - rightTie[index]
      if (delta !== 0) return delta
    }
    // Cost decides only after every capability criterion agreed, and only when
    // both prices are known: `compareCost` returns 0 otherwise, so an unlisted
    // model neither wins nor loses on price.
    const byCost = compareCost(left.cost, right.cost)
    if (byCost !== 0) return byCost
    return left.model.localeCompare(right.model)
  })
}

/**
 * Drop routes a need cannot accept at all.
 *
 * @param {readonly Route[]} routes - candidate routes.
 * @param {string} need - the classified need.
 * @returns {Route[]} the acceptable routes.
 */
export function filter(routes, need) {
  if (need === 'image') return routes.filter(route => route.vision === true)
  return [...routes]
}

/**
 * Build the full route table from the live registry.
 *
 * A provider whose catalog or per-model lookup fails contributes no routes
 * rather than failing the whole table: routing degrades, it never blocks a
 * prompt.
 *
 * @param {{
 *   listProviders: () => {id: string}[],
 *   listModels: (provider: string) => Promise<readonly {id: string, name?: string}[]>,
 *   resolveModelInfo: (provider: string, model: string) => Promise<object>,
 * }} llm - the Host LLM service.
 * @param {AbortSignal} [signal] - optional cancellation.
 * @param {Readonly<Record<string, number>>} [costTable] - deployment-supplied relative costs.
 * @param {object} [overrides] - manual capability overrides keyed by model id.
 * @returns {Promise<Route[]>} every routable route, in registry order.
 */
export async function loadRoutes(llm, signal, costTable, overrides) {
  const routes = []
  for (const provider of llm.listProviders()) {
    let models = []
    try {
      models = await llm.listModels(provider.id)
    } catch {
      continue
    }
    for (const model of models) {
      if (signal?.aborted === true) return routes
      try {
        const resolved = await llm.resolveModelInfo(provider.id, model.id, signal)
        routes.push(toRoute(provider.id, model, resolved, costTable, overrides))
      } catch {
        // A route whose exact metadata cannot be resolved is not routable.
      }
    }
  }
  return routes
}

/**
 * Keep a route table fresh without rebuilding it on every prompt.
 *
 * The cache is a derived value: it holds no truth the registry does not, and a
 * failed refresh keeps the last good table so routing never stalls.
 *
 * An EMPTY table is deliberately not cached. At process start the plugin
 * mounts before the adapters register, so the first read legitimately sees
 * nothing; caching that answer would blind routing for a whole TTL after the
 * registry became usable.
 *
 * @param {() => Promise<Route[]>} load - rebuilds the table.
 * @param {number} [ttlMs] - how long a non-empty table stays fresh.
 * @returns {{current: () => Promise<Route[]>, invalidate: () => void}} the cache handle.
 */
export function createRouteCache(load, ttlMs = 60_000) {
  let value
  let loadedAt = 0
  let pending
  return {
    async current() {
      const fresh = value !== undefined && value.length > 0 && Date.now() - loadedAt < ttlMs
      if (fresh) return value
      if (pending !== undefined) return pending
      pending = load()
        .then((next) => {
          // Only a non-empty answer is worth remembering: an empty one is
          // either a startup race or a transient lookup failure, and both
          // clear on their own.
          if (next.length > 0) {
            value = next
            loadedAt = Date.now()
            return next
          }
          return value ?? next
        })
        .catch(() => value ?? [])
        .finally(() => { pending = undefined })
      return pending
    },
    invalidate() {
      value = undefined
      loadedAt = 0
    },
  }
}
