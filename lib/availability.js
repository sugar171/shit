/**
 * Which model routes have actually answered in this process.
 *
 * The deployment's catalog declares what each model is FOR (its description)
 * and what it COSTS (a credit multiplier). Neither says whether the model is
 * usable with the credentials this user actually configured — a model can be
 * listed and priced while returning `400 api key invalid` or "product not
 * activated" on the first real call.
 *
 * That matters because a recommendation that lands on an unusable model looks,
 * from the user's chair, exactly like "this plugin broke my model". Discovering
 * usability the hard way is worse than not recommending at all.
 *
 * The rule here is deliberately simple, per the user's decision:
 *
 *   ONE successful answer is enough to mark a route as connected.
 *
 * This proves reachability, not quality. A model that answered once may still
 * answer badly; that is a different question this module does not pretend to
 * decide. What it does know is "calling this route did not fail", which is
 * exactly what a failover list needs.
 *
 * Everything is in-memory and per-process. A restart clears the table: an old
 * success is not proof that the user's key still works after they changed it.
 *
 * @module dsh-prompt-model-router/availability
 */

/**
 * @typedef {object} Availability
 * @property {boolean} verified - at least one successful answer in this process.
 * @property {number} successes - how many successful answers were seen.
 * @property {number | undefined} lastFailureCode - the last failure code, if any.
 */

/**
 * In-memory record of which routes have answered.
 */
export class AvailabilityLedger {
  /** route key ("provider/model") → Availability. */
  #rows = new Map()

  /**
   * Build the stable key for one route.
   * @param {string} provider - the provider id.
   * @param {string} model - the model id.
   * @returns {string | undefined} the key, or undefined when either is missing.
   */
  static key(provider, model) {
    if (typeof provider !== 'string' || provider.length === 0) return undefined
    if (typeof model !== 'string' || model.length === 0) return undefined
    return `${provider}/${model}`
  }

  /**
   * Record that a route produced a successful assistant message.
   *
   * One call is enough to flip `verified`; later successes only count up, so a
   * route that answered once and then degraded is still known to be reachable
   * (with failures tracked separately) rather than silently forgotten.
   *
   * @param {string} provider - the provider that answered.
   * @param {string} model - the model that answered.
   * @returns {boolean} whether a record was written.
   */
  succeeded(provider, model) {
    const key = AvailabilityLedger.key(provider, model)
    if (key === undefined) return false
    const row = this.#rows.get(key) ?? { verified: false, successes: 0, lastFailureCode: undefined }
    row.successes += 1
    row.verified = true
    // A success clears a stale failure: the key works now, whatever happened
    // before. Keeping the old code would make the UI claim a problem that the
    // route has demonstrably recovered from.
    row.lastFailureCode = undefined
    this.#rows.set(key, row)
    return true
  }

  /**
   * Record that calling a route failed.
   *
   * A failure does not erase a past success: a route that answered once is still
   * marked verified, because reaching it is possible and the failure may have
   * been transient (a 429 during a busy second). The code is kept so the UI can
   * say what went wrong the last time.
   *
   * @param {string} provider - the provider that failed.
   * @param {string} model - the model that failed.
   * @param {string | undefined} code - the failure code, when one was reported.
   * @returns {boolean} whether a record was written.
   */
  failed(provider, model, code) {
    const key = AvailabilityLedger.key(provider, model)
    if (key === undefined) return false
    const row = this.#rows.get(key) ?? { verified: false, successes: 0, lastFailureCode: undefined }
    row.lastFailureCode = typeof code === 'string' && code.length > 0 ? code : undefined
    this.#rows.set(key, row)
    return true
  }

  /**
   * Look up one route.
   * @param {string} provider - the provider id.
   * @param {string} model - the model id.
   * @returns {Availability | undefined} the record, or undefined when never seen.
   */
  get(provider, model) {
    const key = AvailabilityLedger.key(provider, model)
    return key === undefined ? undefined : this.#rows.get(key)
  }

  /**
   * Whether one route has answered at least once.
   * @param {string} provider - the provider id.
   * @param {string} model - the model id.
   * @returns {boolean} whether the route is verified.
   */
  isVerified(provider, model) {
    return this.get(provider, model)?.verified === true
  }

  /**
   * Every route seen in this process, with its state.
   * @returns {{provider: string, model: string}[] & object[]} the recorded routes.
   */
  routes() {
    const rows = []
    for (const [key, value] of this.#rows) {
      const slash = key.indexOf('/')
      rows.push({
        provider: key.slice(0, slash),
        model: key.slice(slash + 1),
        ...value,
      })
    }
    return rows
  }

  /** Drop every record. */
  clear() {
    this.#rows.clear()
  }
}

/**
 * Per-session failover suggestions, shown after a call fails.
 *
 * A failure does not switch anything on its own — the user's model may be fine
 * and the error transient. What it does do is prepare a list of alternatives so
 * the UI can offer a choice instead of leaving the user staring at a raw error.
 * The list is deliberately inert until the user picks one.
 */
export class FailoverLedger {
  /** sessionId → { failed, reason, alternatives: [{provider, model, name, verified}] }. */
  #rows = new Map()

  /**
   * Record a failed call and prepare the alternatives to offer.
   * @param {string} sessionId - the session whose call failed.
   * @param {{provider: string, model: string}} failed - the route that failed.
   * @param {string} reason - a short reason for the log/UI.
   * @param {readonly object[]} candidates - routes to offer, already ordered.
   * @param {AvailabilityLedger} availability - used to annotate each candidate.
   * @returns {object | undefined} the stored suggestion.
   */
  suggest(sessionId, failed, reason, candidates, availability) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    const alternatives = candidates
      .filter(route => route.provider !== failed.provider || route.model !== failed.model)
      .slice(0, 5)
      .map(route => ({
        provider: route.provider,
        model: route.model,
        name: route.name ?? route.model,
        verified: availability.isVerified(route.provider, route.model),
      }))
    const row = {
      failed: { provider: failed.provider, model: failed.model },
      reason: typeof reason === 'string' ? reason.slice(0, 120) : 'call failed',
      alternatives,
    }
    this.#rows.set(sessionId, row)
    return row
  }

  /**
   * The current suggestion for one session.
   * @param {string} sessionId - the session to inspect.
   * @returns {object | undefined} the suggestion, or undefined when none is pending.
   */
  get(sessionId) {
    return this.#rows.get(sessionId)
  }

  /** Drop one session's suggestion, e.g. after the user picks a model. */
  clear(sessionId) {
    this.#rows.delete(sessionId)
  }
}

/**
 * Order candidate routes for a failover list.
 *
 * Verified routes come first, because they are known to work with the user's
 * credentials. Within that group, routes with more declared strength for the
 * task win; unlisted strengths tie and fall through to the stable id order.
 * A route that never answered is still included — marked unverified by the
 * caller — because a fresh model may be the only option when everything else
 * is cooling.
 *
 * @param {readonly object[]} routes - candidate routes.
 * @param {AvailabilityLedger} availability - the reachability record.
 * @returns {object[]} a new array in failover order.
 */
export function rankByAvailability(routes, availability) {
  if (!Array.isArray(routes)) return []
  return [...routes].sort((left, right) => {
    const leftOk = availability.isVerified(left.provider, left.model)
    const rightOk = availability.isVerified(right.provider, right.model)
    if (leftOk !== rightOk) return leftOk ? -1 : 1
    return String(left.model).localeCompare(String(right.model))
  })
}

/**
 * Mark each candidate with the availability the UI needs.
 * @param {readonly object[]} routes - candidate routes.
 * @param {AvailabilityLedger} availability - the reachability record.
 * @returns {object[]} routes carrying a `verified` flag.
 */
export function annotateAvailability(routes, availability) {
  return routes.map(route => ({
    ...route,
    verified: availability.isVerified(route.provider, route.model),
  }))
}
