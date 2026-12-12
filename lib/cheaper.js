/**
 * The one-time cost hint: suggest a cheaper equal-capability model exactly once.
 *
 * The rule this module encodes, in the user's words:
 *
 *   "作推荐，如果用户开了自动切换的情况下，自动切换一次（用户自行决定为几次，
 *    一次为我暂定）以后并进行提示，如果用户重新切换回手动选择的模型，那么不做
 *    处理，说明用户目前不在乎成本只在乎结果，或者那个模型有他看重的东西。"
 *
 * Two things make this more than a price comparison:
 *
 * 1. **Once per session.** A suggestion that keeps returning is nagging. After
 *    one attempt the session is marked, and the same comparison never fires
 *    again — whether the user accepted it or not.
 *
 * 2. **A manual pick is a verdict.** If the user moves back to the model the
 *    switch left, that is a statement: they want that model. The session then
 *    stops trying entirely, because continuing would override a decision the
 *    user already made deliberately.
 *
 * A "better" model means: same or more reasoning levels, same or wider context,
 * and a strictly lower declared cost. Anything less is a downgrade dressed up
 * as a saving.
 *
 * @module dsh-prompt-model-router/cheaper
 */

/**
 * @typedef {object} CostHint
 * @property {string} model - the cheaper model's id.
 * @property {string} provider - its provider.
 * @property {number} fromCost - what the current route costs.
 * @property {number} toCost - what the suggested route costs.
 * @property {number} saved - the ratio, e.g. 20 for a 20× difference.
 */

/**
 * Decide whether a cheaper, no-worse model is worth one suggestion.
 *
 * "No worse" is judged on what the deployment says each model is for, not on
 * name recognition. A model is only eligible when its declared strength for
 * this task type is at least the current one's — otherwise the "saving" would
 * swap a model built for coding for one built for quick chat, and a worse
 * answer is not a saving at any price.
 *
 * When a task type has no declared strengths on this deployment, the strength
 * check passes trivially and the comparison falls back to capability and
 * context, exactly as it would without task awareness.
 *
 * @param {object} current - the route in force.
 * @param {readonly object[]} routes - the candidate route table.
 * @param {string} [taskType] - the classified task type.
 * @returns {CostHint | undefined} the suggestion, when one exists.
 */
export function cheaperAlternative(current, routes, taskType) {
  if (current === undefined || current === null) return undefined
  const here = current.cost
  if (typeof here !== 'number' || !Number.isFinite(here)) return undefined

  const hereStrength = strengthOf(current, taskType)

  const eligible = []
  for (const route of routes) {
    if (route.model === current.model && route.provider === current.provider) continue
    const there = route.cost
    if (typeof there !== 'number' || !Number.isFinite(there)) continue
    if (there >= here) continue
    // Capability must not drop. A cheaper model that cannot do what the current
    // one does is a downgrade, not a saving.
    if (route.efforts.length < current.efforts.length) continue
    if (route.contextWindow < current.contextWindow) continue
    if (route.vision !== current.vision) continue
    // Nor may the fit for this kind of work drop. This is the check that keeps
    // a coding session on a coding model.
    if (strengthOf(route, taskType) < hereStrength) continue
    eligible.push(route)
  }

  if (eligible.length === 0) return undefined

  eligible.sort((left, right) => {
    // A stronger fit wins before price does.
    const leftStrength = strengthOf(left, taskType)
    const rightStrength = strengthOf(right, taskType)
    if (leftStrength !== rightStrength) return rightStrength - leftStrength
    if (left.cost !== right.cost) return left.cost - right.cost
    if (right.efforts.length !== left.efforts.length) return right.efforts.length - left.efforts.length
    if (right.contextWindow !== left.contextWindow) return right.contextWindow - left.contextWindow
    return String(left.model).localeCompare(String(right.model))
  })

  const best = eligible[0]
  return {
    model: best.model,
    provider: best.provider,
    fromCost: here,
    toCost: best.cost,
    saved: Math.round((here / best.cost) * 10) / 10,
  }
}

/**
 * The strength one route declares for one task type, 0 when it declares none.
 * @param {object} route - the route record, carrying `traits`.
 * @param {string | undefined} taskType - the classified task type.
 * @returns {number} the declared strength.
 */
function strengthOf(route, taskType) {
  if (route?.traits === undefined || taskType === undefined) return 0
  const value = route.traits[taskType]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Per-session memory of the cost hint.
 *
 * Kept in the Host, not in the Session log: this is a nudge, not a fact about
 * the conversation, and it must not survive a restart as a permanent mark —
 * a fresh process may follow an upgrade where the prices changed.
 *
 * The attempt budget is per session and supplied by config, so a deployment can
 * choose "once and respect the answer" (the default) or a few attempts, or turn
 * it off entirely.
 */
export class CostHintLedger {
  #attempts = new Map()
  #refused = new Set()
  #budget

  /**
   * @param {() => number} [readBudget] - reads the current attempt budget.
   */
  constructor(readBudget = () => 1) {
    this.#budget = readBudget
  }

  /**
   * Whether this session may still receive the hint.
   * @param {string} sessionId - the session to check.
   * @returns {boolean} whether the hint may fire.
   */
  allowed(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false
    if (this.#refused.has(sessionId)) return false
    const budget = this.#budget()
    if (!Number.isFinite(budget) || budget <= 0) return false
    return (this.#attempts.get(sessionId) ?? 0) < budget
  }

  /**
   * Record that the hint was offered. Call this when the suggestion is shown or
   * applied, so the budget is consumed.
   * @param {string} sessionId - the session that saw it.
   */
  attempt(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    this.#attempts.set(sessionId, (this.#attempts.get(sessionId) ?? 0) + 1)
  }

  /**
   * Record that the user moved back to the model the hint moved them off.
   *
   * That is a deliberate choice, so the session is marked refused and the hint
   * never returns for it — regardless of the remaining budget.
   * @param {string} sessionId - the session the user overrode.
   */
  refuse(sessionId) {
    if (typeof sessionId === 'string' && sessionId.length > 0) this.#refused.add(sessionId)
  }

  /**
   * Whether one session has permanently opted out.
   * @param {string} sessionId - the session to check.
   * @returns {boolean} whether the user refused the hint.
   */
  refusedBy(sessionId) {
    return this.#refused.has(sessionId)
  }

  /**
   * How many attempts one session has used.
   * @param {string} sessionId - the session to inspect.
   * @returns {number} the used attempt count.
   */
  usedBy(sessionId) {
    return this.#attempts.get(sessionId) ?? 0
  }

  /** Drop one session's records. */
  forget(sessionId) {
    this.#attempts.delete(sessionId)
    this.#refused.delete(sessionId)
  }
}
