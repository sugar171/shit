/**
 * Remembering which effort level this plugin set, so a manual override sticks.
 *
 * The Host gives no way to tell who wrote a selection: `agent.model.select()`
 * appends the same `model/selection` event whether the plugin or the user made
 * the call. So "the user changed the level" has to be inferred, and the only
 * honest inference is by elimination:
 *
 *   - the plugin records every level it sets, per session;
 *   - before its next decision it compares the level in force against that
 *     record;
 *   - if they differ, something else wrote it — the user — and the session is
 *     marked manual for the rest of its life.
 *
 * A manual level is a statement, not an oversight. The user may know something
 * the rules do not: a task is harder than it looks, or they simply want the
 * deeper pass. Once they say so, the plugin stops moving the level and only
 * mentions what it would have chosen.
 *
 * @module dsh-prompt-model-router/respect
 */

/**
 * Per-session record of plugin-set efforts and manual overrides.
 *
 * Kept in the Host, not in the session log: it describes what this process did,
 * not what the conversation contains, and it must not survive a restart as a
 * claim about the user.
 *
 * The tolerance is configurable. With `overrides: 1` a single manual change ends
 * the plugin's say over the level for that session. A deployment that wants to
 * keep trying can raise it: the user's change is then treated as "not yet" rather
 * than "never", and the plugin re-asserts its choice that many times before
 * giving up. Zero means the plugin never adjusts a level at all.
 */
export class EffortLedger {
  /** What the plugin last set, keyed by session. */
  #ours = new Map()
  /** How many times the user has overridden the level, per session. */
  #overrides = new Map()
  #readTolerance

  /**
   * @param {() => number} [readTolerance] - reads how many overrides are tolerated.
   */
  constructor(readTolerance = () => 1) {
    this.#readTolerance = readTolerance
  }

  /**
   * Note the level this plugin is about to set.
   * @param {string} sessionId - the session being adjusted.
   * @param {string | undefined} effort - the level written, or undefined to forget.
   */
  note(sessionId, effort) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    if (effort === undefined) this.#ours.delete(sessionId)
    else this.#ours.set(sessionId, effort)
  }

  /**
   * Check whether the level in force has been taken over by the user.
   *
   * Call this before deciding. A level that differs from what the plugin wrote
   * means someone else wrote it — the plugin only ever writes what it recorded,
   * so that someone is the user. Each such observation counts as one override;
   * once the count passes the tolerance, the level belongs to the user.
   *
   * @param {string} sessionId - the session to check.
   * @param {string | undefined} inForce - the level currently selected.
   * @returns {boolean} whether the level is under manual control.
   */
  observe(sessionId, inForce) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false

    const tolerance = this.#tolerance()
    if (tolerance <= 0) return true
    if (this.#overrides.get(sessionId) !== undefined
      && this.#overrides.get(sessionId) >= tolerance) {
      return true
    }

    const remembered = this.#ours.get(sessionId)
    // Nothing recorded yet: either the plugin never touched this session, or the
    // level was already set before the plugin mounted. Neither is an override,
    // so the plugin may act.
    if (remembered === undefined) return false

    // A different level means someone else wrote it.
    if (remembered !== inForce) {
      const count = (this.#overrides.get(sessionId) ?? 0) + 1
      this.#overrides.set(sessionId, count)
      // Forget what was written: from here the level in force is the baseline.
      this.#ours.set(sessionId, inForce)
      return count >= tolerance
    }
    return false
  }

  /**
   * Whether one session's level is under manual control.
   * @param {string} sessionId - the session to check.
   * @returns {boolean} whether the user owns the level.
   */
  isManual(sessionId) {
    const tolerance = this.#tolerance()
    if (tolerance <= 0) return true
    return (this.#overrides.get(sessionId) ?? 0) >= tolerance
  }

  /**
   * How many times the user has overridden the level in one session.
   * @param {string} sessionId - the session to inspect.
   * @returns {number} the override count.
   */
  overridesIn(sessionId) {
    return this.#overrides.get(sessionId) ?? 0
  }

  /** Drop one session's records. */
  forget(sessionId) {
    this.#ours.delete(sessionId)
    this.#overrides.delete(sessionId)
  }

  /** Read the configured tolerance, clamped to a sane range. */
  #tolerance() {
    const raw = this.#readTolerance()
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1
    if (raw <= 0) return 0
    return Math.min(Math.floor(raw), 10)
  }
}
