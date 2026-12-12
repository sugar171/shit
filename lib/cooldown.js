/**
 * Standing down from a provider that just refused to serve.
 *
 * When a provider runs out of quota or is rate-limiting, every further request
 * to it fails the same way. The Host retries a few times and then gives up on
 * the turn; the user sees an error. What the user actually wants is for the next
 * prompt to go somewhere that still works.
 *
 * This module remembers which providers recently refused, for how long, and
 * answers one question for the router: **may this route be used right now?**
 *
 * Three rules keep that safe:
 *
 * 1. **Only a failure the Host itself classified counts.** `LlmError.failure.code`
 *    is provider-neutral vocabulary (`RATE_LIMIT`, `QUOTA`), and `status` is the
 *    raw HTTP code. A generic error is not evidence of exhaustion and never
 *    triggers a cooldown — guessing here would take a working provider offline.
 *
 * 2. **Cooldowns expire.** A provider that recovers must come back without a
 *    restart. The window comes from the provider's own `Retry-After` when it sent
 *    one, otherwise from a configurable default.
 *
 * 3. **If everything is cooling, nothing is filtered.** Routing must never end up
 *    with an empty candidate list because of this mechanism; the fallback is the
 *    provider that failed, which can at least report the real error.
 *
 * @module dsh-prompt-model-router/cooldown
 */

/**
 * Failure codes that mean "this provider will not serve right now".
 *
 * These are the Host's own provider-neutral codes, taken from
 * `dsh-llm/error.ts`. Both are marked retryable there, which is exactly why a
 * cooldown is the right response rather than a permanent ban.
 */
export const EXHAUSTION_CODES = Object.freeze(['RATE_LIMIT', 'QUOTA'])

/** HTTP status that also means the same thing, when only a status is present. */
export const EXHAUSTION_STATUSES = Object.freeze([429, 402, 403])

/**
 * Default cooldown, used when the provider sent no `Retry-After`.
 *
 * Sixty seconds: long enough that the immediate next prompt avoids the dead
 * provider, short enough that a brief rate-limit does not look permanent.
 */
export const RATE_LIMIT_COOLDOWN_MS = 60_000  // 临时限流 1 分钟
export const QUOTA_COOLDOWN_MS = 30 * 60 * 1000  // 额度耗尽 30 分钟
export const DEFAULT_COOLDOWN_MS = RATE_LIMIT_COOLDOWN_MS

/**
 * Floor for a provider-supplied Retry-After.
 *
 * A rate-limit often carries a one- or two-second hint. That is the wait for
 * the *current* attempt's backoff, not a usable cooldown for the next prompt —
 * the next message would arrive after the hint expired and hit the same cap.
 * Ten seconds is short enough not to strand the user and long enough that the
 * burst that caused the limit has passed.
 */
export const MIN_COOLDOWN_MS = 10_000

/**
 * Read the exhaustion evidence out of one thrown error.
 *
 * Every read is defensive: an error from another provider may carry any shape,
 * and a malformed one must be ignored rather than interpreted as exhaustion.
 *
 * @param {unknown} error - the failure reported by the Host.
 * @returns {{code: string, status: number | undefined, retryAfterMs: number | undefined} | undefined} the evidence, when the failure means exhaustion.
 */
export function exhaustionOf(error) {
  if (error === null || typeof error !== 'object') return undefined

  const failure = error.failure
  const code = typeof failure?.code === 'string'
    ? failure.code
    : typeof error.code === 'string' ? error.code : undefined
  const status = typeof failure?.status === 'number'
    ? failure.status
    : typeof error.status === 'number' ? error.status : undefined
  const retryAfterMs = typeof failure?.providerRetryAfterMs === 'number'
    ? failure.providerRetryAfterMs
    : undefined

  // A stated code is the Host's own classification and outranks the raw status.
  if (code !== undefined) {
    return EXHAUSTION_CODES.includes(code)
      ? { code, status, retryAfterMs }
      : undefined
  }
  if (status !== undefined && EXHAUSTION_STATUSES.includes(status)) {
    return { code: `HTTP_${status}`, status, retryAfterMs }
  }
  return undefined
}

/**
 * Which providers are refusing right now, and until when.
 *
 * Deliberately small: a map of provider to the instant its cooldown ends. No
 * history, no counters — the only question anyone asks is "is this provider usable
 * yet?", and a timestamp answers it.
 */
export class CooldownLedger {
  /** Provider → epoch milliseconds when it becomes usable again. */
  #until = new Map()
  #readDefaultMs
  #readQuotaMs
  #now

  /**
   * @param {() => number} [readDefaultMs] - reads the RATE_LIMIT cooldown window.
   * @param {() => number} [now] - the clock, injectable for tests.
   * @param {() => number} [readQuotaMs] - reads the QUOTA cooldown window (30min default).
   */
  constructor(readDefaultMs = () => DEFAULT_COOLDOWN_MS, now = () => Date.now(), readQuotaMs = () => QUOTA_COOLDOWN_MS) {
    this.#readDefaultMs = readDefaultMs
    this.#now = now
    this.#readQuotaMs = readQuotaMs
  }

  /**
   * Record that one route refused a request.
   *
   * RATE_LIMIT is scoped to the exact model: a TPM cap on one model says nothing
   * about its siblings. QUOTA is scoped to the whole provider: an exhausted
   * account balance affects every model behind that credential.
   *
   * A provider-supplied `Retry-After` is respected but floored — a 1-second
   * hint on a rate-limit is not a usable cooldown, because the next prompt would
   * simply hit the same wall.
   *
   * @param {string} provider - the provider that failed.
   * @param {string | undefined} model - the model that failed, when the code is model-scoped.
   * @param {unknown} error - the failure the Host reported.
   * @returns {boolean} whether a cooldown was recorded.
   */
  record(provider, model, error) {
    if (typeof provider !== 'string' || provider.length === 0) return false
    const evidence = exhaustionOf(error)
    if (evidence === undefined) return false

    const wholeProvider = evidence.code === 'QUOTA'
    const key = wholeProvider
      ? `provider:${provider}`
      : `model:${provider}/${model ?? ''}`

    // 用户决定：QUOTA 30 分钟（额度恢复是小时级），RATE_LIMIT 60 秒（临时限流）。
    const configured = evidence.code === 'QUOTA' ? this.#readQuotaMs() : this.#readDefaultMs()
    const fallback = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_COOLDOWN_MS
    const floor = Math.min(fallback, MIN_COOLDOWN_MS)
    const hinted = evidence.retryAfterMs ?? fallback
    const window = Math.min(Math.max(hinted, floor), 60 * 60 * 1000)
    const until = this.#now() + window

    const existing = this.#until.get(key)
    if (existing === undefined || until > existing) this.#until.set(key, until)
    return true
  }

  /**
   * Whether one route is currently refusing.
   *
   * Checks both scopes: a whole-provider cooldown (QUOTA) blocks every model of
   * that provider, while a model cooldown (RATE_LIMIT) blocks only that model.
   *
   * @param {string} provider - the provider to test.
   * @param {string | undefined} model - the model to test, when known.
   * @returns {boolean} whether the route is cooling.
   */
  isCooling(provider, model) {
    if (typeof provider !== 'string' || provider.length === 0) return false
    const keys = [`provider:${provider}`]
    if (typeof model === 'string' && model.length > 0) keys.push(`model:${provider}/${model}`)
    let cooling = false
    for (const key of keys) {
      const until = this.#until.get(key)
      if (until === undefined) continue
      if (this.#now() >= until) {
        this.#until.delete(key)
        continue
      }
      cooling = true
    }
    return cooling
  }

  /**
   * Which scope is blocking one route, and for how much longer.
   * @param {string} provider - the provider to inspect.
   * @param {string | undefined} model - the model to inspect, when known.
   * @returns {{provider: string, remainingMs: number} | undefined} the cooldown, if any.
   */
  detail(provider, model) {
    if (typeof provider !== 'string' || provider.length === 0) return undefined
    const candidates = [
      `provider:${provider}`,
      ...(typeof model === 'string' && model.length > 0 ? [`model:${provider}/${model}`] : []),
    ]
    let best
    for (const key of candidates) {
      const until = this.#until.get(key)
      if (until === undefined) continue
      const remaining = until - this.#now()
      if (remaining <= 0) { this.#until.delete(key); continue }
      if (best === undefined || remaining > best.remainingMs) {
        best = { provider, remainingMs: remaining }
      }
    }
    return best
  }

  /**
   * Milliseconds left on one route's cooldown.
   * @param {string} provider - the provider to inspect.
   * @param {string | undefined} model - the model to inspect, when known.
   * @returns {number} remaining time, 0 when usable.
   */
  remainingMs(provider, model) {
    return this.detail(provider, model)?.remainingMs ?? 0
  }

  /**
   * Every route currently cooling.
   * @returns {{provider: string, model: string | undefined, remainingMs: number}[]} the cooling set.
   */
  cooling() {
    const rows = []
    for (const key of [...this.#until.keys()]) {
      const until = this.#until.get(key)
      if (until === undefined || this.#now() >= until) continue
      const slash = key.indexOf(':')
      const scope = key.slice(0, slash)
      const rest = key.slice(slash + 1)
      const split = rest.indexOf('/')
      rows.push({
        provider: scope === 'provider' ? rest : rest.slice(0, split),
        model: scope === 'model' ? rest.slice(split + 1) : undefined,
        remainingMs: Math.max(0, until - this.#now()),
      })
    }
    return rows
  }

  /** Drop every record. */
  clear() {
    this.#until.clear()
  }
}

/**
 * Drop the routes whose provider is currently refusing.
 *
 * Returns the input unchanged when every candidate would be dropped: an empty
 * candidate list would make routing give up, and the failed provider can at least
 * surface the real error to the user.
 *
 * @param {readonly object[]} routes - candidate routes.
 * @param {CooldownLedger} ledger - the cooldown record.
 * @returns {object[]} the usable routes, or the input when none would remain.
 */
export function withoutCooling(routes, ledger) {
  if (!Array.isArray(routes) || routes.length === 0) return []
  const usable = routes.filter(route => !ledger.isCooling(route.provider, route.model))
  return usable.length === 0 ? [...routes] : usable
}