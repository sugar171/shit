/**
 * Sorting candidates: what the task needs, then what it costs.
 *
 * The order of the criteria is the whole design, and it is deliberate:
 *
 * 1. **Capability class** — a route that cannot see an image cannot serve an
 *    image prompt at any price.
 * 2. **Declared strength for this task** — the deployment's own description
 *    line says which model it built for coding or for writing. When two routes
 *    both claim the task, the stronger claim wins.
 * 3. **Reasoning levels, then context** — at equal strength, the model that can
 *    think harder and hold more is better.
 * 4. **Cost** — last, and only between routes whose prices are both known.
 *
 * Strength above cost is the rule that answers the user's requirement exactly:
 * a cheaper model that is not declared good at the task must not win, because
 * "cheap" only matters once the answer is right. A model with no declared
 * strength is never penalised — it simply competes on the remaining criteria,
 * which is what happens on a deployment that publishes no descriptions.
 *
 * @module dsh-prompt-model-router/ranking
 */

/**
 * The strength score one route declares for one task type.
 * @param {object} route - the route record, carrying `traits`.
 * @param {string} taskType - the classified task type.
 * @returns {number} the score, 0 when the route declares nothing.
 */
function strengthOf(route, taskType) {
  if (route?.traits === undefined || route.traits === null) return 0
  const value = route.traits[taskType]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Compare two routes for one task type. Negative means the left one wins.
 *
 * Every criterion is neutral-aware: an unknown cost does not decide anything,
 * and a missing strength score does not penalise. That keeps a model the
 * deployment never described exactly as competitive as it would be without task
 * awareness.
 *
 * @param {object} left - first route.
 * @param {object} right - second route.
 * @param {string} taskType - the classified task type.
 * @returns {number} the sort order.
 */
export function compareForTask(left, right, taskType) {
  // 1. Declared strength for THIS task: more is better.
  const leftStrength = strengthOf(left, taskType)
  const rightStrength = strengthOf(right, taskType)
  if (leftStrength !== rightStrength) return rightStrength - leftStrength

  // 2. Reasoning levels: more is better.
  if (left.efforts.length !== right.efforts.length) {
    return right.efforts.length - left.efforts.length
  }

  // 3. Context: wider is better.
  if (left.contextWindow !== right.contextWindow) {
    return right.contextWindow - left.contextWindow
  }

  // 4. Cost: cheaper is better, but only when both are known.
  const leftCost = typeof left.cost === 'number' && Number.isFinite(left.cost) ? left.cost : undefined
  const rightCost = typeof right.cost === 'number' && Number.isFinite(right.cost) ? right.cost : undefined
  if (leftCost !== undefined && rightCost !== undefined && leftCost !== rightCost) {
    return leftCost - rightCost
  }

  // 5. Stable tiebreak so repeated calls agree.
  return String(left.model).localeCompare(String(right.model))
}

/**
 * Sort routes for one task type without mutating the input.
 * @param {readonly object[]} routes - candidate routes.
 * @param {string} taskType - the classified task type.
 * @returns {object[]} a new array in preference order.
 */
export function rankForTask(routes, taskType) {
  return [...routes].sort((left, right) => compareForTask(left, right, taskType))
}
