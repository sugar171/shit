/**
 * Decide what a prompt wants, given what the deployment can actually offer.
 *
 * This module is the whole policy: pure, synchronous, and returning one
 * complete decision object. It never calls `agent.model.select()` — the caller
 * owns that side effect, so the same decision can be shown as a recommendation
 * without ever being applied.
 *
 * Candidate selection delegates to {@link module:./capabilities.js}: filtering
 * and ranking live there once, and this module only interprets the result.
 *
 * @module dsh-prompt-model-router/decide
 */

import { filter, sameRoute } from './capabilities.js'
import { rankForTask } from './ranking.js'

/**
 * @typedef {import('./capabilities.js').Route} Route
 * @typedef {import('./classify.js').Need} Need
 */

/**
 * @typedef {object} Decision
 * @property {Need} need - the classified need.
 * @property {string} reason - a stable machine reason the Client localizes.
 * @property {Route | undefined} route - the route to use, or undefined to keep the current one.
 * @property {string | undefined} effort - the effort to apply, or undefined to keep the current one.
 * @property {boolean} changed - whether route or effort differs from the live selection.
 * @property {boolean} applicable - whether the deployment can satisfy this need at all.
 * @property {Route | undefined} inspected - the route that represents the live selection, for diagnostics.
 */

/**
 * How much better a route's declared fit must be before a switch is worth it.
 *
 * Same rule as everywhere else in this plugin: nudging between near-identical
 * claims is noise, while a real gap is a real improvement. Six points on the
 * weight scale is roughly "build for this work" versus "can also do it".
 */
export const FIT_GAP_THRESHOLD = 6

/** Stable reason codes; the Client maps these to localized copy. */
export const REASON = Object.freeze({
  imageNeedsVision: 'image-needs-vision',
  imageAlreadyVision: 'image-already-vision',
  imageNoVisionRoute: 'image-no-vision-route',
  reasoningRaised: 'reasoning-raised',
  reasoningAlreadyHigh: 'reasoning-already-high',
  reasoningNoEfforts: 'reasoning-no-efforts',
  reasoningSingleLevel: 'reasoning-single-level',
  effortLowered: 'effort-lowered-for-task',
  effortAlreadySuited: 'effort-already-suited',
  effortRespectsManual: 'effort-respects-manual',
  userSelected: 'user-selected',
  lightLowered: 'light-lowered',
  lightAlreadyLow: 'light-already-low',
  lightNoEfforts: 'light-no-efforts',
  lightSingleLevel: 'light-single-level',
  longContextLarger: 'long-context-larger',
  longContextFits: 'long-context-fits',
  routineKeep: 'routine-keep',
  betterFitForTask: 'better-fit-for-task',
  providerUnavailable: 'provider-unavailable',
  noCandidates: 'no-candidates',
})

/**
 * The live selection as a comparable triple.
 * @param {{provider?: string, model?: string, reasoningEffort?: string}} selection - live selection.
 * @returns {{provider: string, model: string, effort: string | undefined}} the triple.
 */
function currentOf(selection) {
  return {
    provider: selection?.provider ?? '',
    model: selection?.model ?? '',
    effort: selection?.reasoningEffort,
  }
}

/**
 * The effort an ordinary task of one kind actually wants.
 *
 * Two directions were never enough. The router used to raise to the ceiling for
 * anything resembling reasoning and drop to the floor for a greeting, which left
 * a whole class of ordinary work paying for depth it does not use: running a
 * test suite, renaming files, formatting output. Those benefit from *some*
 * thought and gain nothing from the maximum.
 *
 * The mapping is expressed as a fraction of the route's own level list rather
 * than as absolute level names, because a route may offer `low/high/max` while
 * another offers `low/medium/high/xhigh/max` — "the second-highest" means the
 * same thing on both, while "xhigh" exists on only one.
 *
 * @param {readonly string[]} efforts - the route's levels, least first.
 * @param {string} taskType - the classified task type.
 * @param {boolean} demanding - whether the prompt also hit a reasoning marker.
 * @returns {string | undefined} the level to use, or undefined to leave it alone.
 */
function wantedEffort(efforts, taskType, demanding, markerCount) {
  if (efforts.length === 0) return undefined
  // 用户决策：单个推理标记→次高档，两个以上→最高档
  if (markerCount >= 2) return efforts[efforts.length - 1]
  if (markerCount === 1) {
    const ceiling = efforts.length - 1
    return efforts[Math.max(0, ceiling - 1)]
  }
  if (demanding) return efforts[efforts.length - 1]

  // Mechanical work: enough deliberation to do it right, not the deepest pass.
  // `code` and `writing` are producing tasks whose hard part is design, so they
  // sit one step under the ceiling; `chat` and `general` sit in the middle.
  const ceiling = efforts.length - 1
  const target = taskType === 'code' || taskType === 'writing' || taskType === 'analysis'
    ? Math.max(0, ceiling - 1)
    : Math.min(ceiling, Math.floor(efforts.length / 2))
  return efforts[target]
}

/**
 * Choose the effort a need wants against one route's own advertised levels.
 *
 * A route advertising no levels keeps the effort in force: there is nothing
 * selectable to set, and inventing one would fail the request. A route with a
 * single level cannot satisfy a directional need at all — lowering a greeting
 * below `max` or raising a derivation above `high` is impossible — and that is
 * reported as `single-level` rather than as "already there", because the two
 * call for different answers.
 *
 * Ordinary tasks are now directional too: a producing task wants a high level
 * and a mechanical one wants a middling level, so an over-set session is brought
 * back down instead of staying at maximum for no reason.
 *
 * @param {Route} route - the route that will run the prompt.
 * @param {Need} need - the classified need.
 * @param {string | undefined} effort - the effort in force.
 * @param {string} [taskType] - the classified task type.
 * @returns {{effort: string | undefined, changed: boolean, code: string}} the outcome.
 */
function chooseEffort(route, need, effort, taskType, demanding, markerCount) {
  if (need === 'light') {
    return chooseBounded(route, effort, REASON.lightLowered, REASON.lightAlreadyLow,
      REASON.lightNoEfforts, REASON.lightSingleLevel, route.efforts[0], route.efforts.length > 1)
  }

  const target = wantedEffort(route.efforts, taskType ?? 'general', need === 'reasoning' && demanding, markerCount ?? 0)
  if (target === undefined) return { effort, changed: false, code: REASON.reasoningNoEfforts }
  if (route.efforts.length === 1) {
    return { effort: route.efforts[0], changed: false, code: REASON.reasoningSingleLevel }
  }
  if (effort === target) {
    // Already where this task wants to be. Report the direction that was
    // satisfied so the log says which one applied.
    const atCeiling = target === route.efforts[route.efforts.length - 1]
    return { effort, changed: false, code: atCeiling ? REASON.reasoningAlreadyHigh : REASON.effortAlreadySuited }
  }
  const raised = route.efforts.indexOf(target) > route.efforts.indexOf(effort ?? route.efforts[0])
  return { effort: target, changed: true, code: raised ? REASON.reasoningRaised : REASON.effortLowered }
}

/**
 * Apply one fixed level, with the reason codes for the unreachable cases.
 *
 * @param {object} route - the route to adjust.
 * @param {string | undefined} effort - the effort in force.
 * @param {string} lowered - code when a change happens.
 * @param {string} already - code when already at the target.
 * @param {string} noEfforts - code when the route advertises nothing.
 * @param {string} single - code when the route advertises one level.
 * @param {string | undefined} target - the level wanted.
 * @param {boolean} selectable - whether more than one level exists.
 * @returns {{effort: string | undefined, changed: boolean, code: string}} the outcome.
 */
function chooseBounded(route, effort, lowered, already, noEfforts, single, target, selectable) {
  if (route.efforts.length === 0) return { effort, changed: false, code: noEfforts }
  if (!selectable) return { effort: route.efforts[0], changed: false, code: single }
  if (effort === target) return { effort, changed: false, code: already }
  return { effort: target, changed: true, code: lowered }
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
 * The route that should run this prompt, given ranked candidates.
 *
 * Staying put is the default: a switch invalidates KV cache and can change what
 * the user pays, so it has to buy something. `rank` already put the best route
 * first, so "the best route is the one already in force" is the normal outcome.
 *
 * @param {readonly Route[]} candidates - acceptable routes, best first.
 * @param {{provider: string, model: string}} current - the live selection.
 * @returns {Route | undefined} the chosen route.
 */
function pick(candidates, current) {
  return candidates.find(route => sameRoute(route, current)) ?? candidates[0]
}

/**
 * A decision that changes nothing.
 * @param {Need} need - the classified need.
 * @param {string} reason - the reason code.
 * @param {boolean} applicable - whether the need could be satisfied.
 * @returns {Decision} the no-op decision.
 */
function keep(need, reason, applicable) {
  return { need, reason, route: undefined, effort: undefined, changed: false, applicable }
}

/**
 * The route record that represents the live selection, when the table has one.
 * @param {readonly Route[]} routes - the full route table.
 * @param {{provider: string, model: string}} current - the live selection.
 * @returns {Route | undefined} the matching route, or undefined when unregistered.
 */
function inspectedOf(routes, current) {
  return routes.find(route => route.provider === current.provider && route.model === current.model)
}

/**
 * Decide what one prompt wants.
 *
 * @param {{
 *   need: Need,
 *   current: {provider?: string, model?: string, reasoningEffort?: string},
 *   routes: readonly Route[],
 *   policy?: {allowCrossProvider?: boolean},
 * }} input - the classified need, live selection, route table, and policy.
 * @returns {Decision} the complete decision.
 */
export function decide({ need, current, routes, policy, taskType, demanding, markerCount, urgent, respectManualEffort }) {
  const now = currentOf(current)
  const inspected = inspectedOf(routes, now)
  const allowCrossProvider = policy?.allowCrossProvider === true

  // A prompt carrying an image has a HARD capability gap, not a preference:
  // a model that cannot see cannot serve it at all. Crossing a provider is
  // therefore allowed for this need even when the deployment otherwise keeps
  // routing inside one provider, because the alternative is a refused request.
  const mustCross = need === 'image' || policy?.forceCrossProvider === true
  const inScope = allowCrossProvider || mustCross
    ? routes
    : routes.filter(route => route.provider === now.provider)

  // One ordering for every need. `rankForTask` puts declared strength for this
  // kind of work above price, and capability class above both, so a route that
  // cannot serve the prompt never wins on price and a route the deployment did
  // not build for this work never wins on a discount.
  const decided = rankForTask(filter(inScope, need), taskType ?? 'general')

  if (decided.length === 0) {
    return {
      ...keep(need, need === 'image' ? REASON.imageNoVisionRoute : REASON.noCandidates, false),
      inspected,
    }
  }

  // Staying put is the default: a switch invalidates KV cache and can change
  // what the user pays. It has to buy something, and there are exactly two
  // things worth buying: a capability the current route lacks, or a materially
  // better fit for this kind of work.
  //
  // "Materially better fit" is the task-type signal doing its job. A user who
  // picks a fast general model and then asks for a coding task has not made an
  // error they can see; the deployment's own descriptions say which model it
  // built for that work, and moving there is the whole point of classifying.
  const best = decided[0]
  const fitGap = strengthOf(best, taskType) - strengthOf(inspected, taskType)
  const betterFit = taskType !== undefined
    && strengthOf(best, taskType) > 0
    && fitGap >= FIT_GAP_THRESHOLD
  // A route whose provider is refusing cannot serve the prompt at all, so it is
  // not a preference to move off it — it is the only way the turn can run.
  const strandedNow = policy?.forceCrossProvider === true
    && best.provider !== now.provider

  // Task-fit switching is OFF unless the deployment asks for it, and it is off
  // by default for a hard-won reason. The "fit" signal comes from a model's
  // `descriptionZh` — marketing copy, not a capability guarantee — and moving a
  // session onto a model whose real availability was never verified can leave
  // the user on something that does not connect. That looks exactly like "the
  // model broke", and the reasonable reaction is to delete a working model.
  //
  // So a better fit is reported, never imposed, unless `taskFitSwitching` says
  // otherwise. Capability gaps (an image on a blind model) still switch, because
  // there the alternative is a refused request rather than a possibly-worse one.
  const fitSwitching = policy?.taskFitSwitching === true
  const route = strandedNow || (fitSwitching && betterFit) ? best : pick(decided, now)

  // 急/不急：命中「马上/尽快/急」时，建议一个部署说明里自称「快」的模型。
  // 和任务特长同一条纪律——只建议，不自动切。speed 分同样来自 descriptionZh，
  // 是声明不是实测，所以它能排序建议，不能替用户做决定。
  const speedSuggestion = urgent === true
    ? decided
        .filter(candidate => strengthOf(candidate, 'speed') > strengthOf(inspected, 'speed'))
        .sort((a, b) => strengthOf(b, 'speed') - strengthOf(a, 'speed'))[0]
    : undefined
  const routeChanged = !sameRoute(route, now)

  if (strandedNow && routeChanged) {
    return {
      need,
      reason: REASON.providerUnavailable,
      route,
      effort: undefined,
      changed: true,
      applicable: true,
      inspected,
      taskType,
      // Reported even when not applied, so the UI can say "another model suits
      // this better" without the plugin having moved anything.
      suggestedRoute: betterFit ? best : undefined,
    }
  }

  // An ordinary task never moves the model. The user picked a model; a prompt
  // that asks for nothing unusual is not a reason to second-guess that choice.
  if (need === 'routine') {
    return {
      ...keep(need, REASON.routineKeep, true),
      inspected,
      taskType,
      suggestedRoute: betterFit ? best : speedSuggestion,
    }
  }
  if (need === 'image') {
    return routeChanged
      ? { need, reason: REASON.imageNeedsVision, route, effort: undefined, changed: true, applicable: true, inspected, taskType }
      : { ...keep(need, REASON.imageAlreadyVision, true), inspected, taskType }
  }
  if (need === 'long-context') {
    return routeChanged
      ? { need, reason: REASON.longContextLarger, route, effort: undefined, changed: true, applicable: true, inspected, taskType }
      : { ...keep(need, REASON.longContextFits, true), inspected, taskType }
  }

  // The user set this level by hand. The rules do not get to overrule that: the
  // decision names the level it would have chosen so the difference can be
  // reported, but `changed` stays false and nothing is written.
  if (respectManualEffort === true && need !== 'image' && need !== 'long-context') {
    const suggested = chooseEffort(route, need, now.effort, taskType, demanding === true, markerCount ?? 0)
    if (suggested.changed) {
      return {
        need,
        reason: REASON.effortRespectsManual,
        route: routeChanged ? route : undefined,
        effort: undefined,
        suggestedEffort: suggested.effort,
        changed: routeChanged,
        applicable: true,
        inspected,
        taskType,
      }
    }
    return { ...keep(need, REASON.effortRespectsManual, true), inspected, taskType }
  }

  const effort = chooseEffort(route, need, now.effort, taskType, demanding === true, markerCount ?? 0)

  // A single-level model cannot express the effort this task wants. That is a
  // real limitation, but not a reason to move: the model still answers, just
  // without the deeper pass. Trading a model the user chose and has verified
  // works for one whose availability is unproven risks leaving them on something
  // that does not connect — a worse outcome than a slightly shallower answer.
  // So this is reported as a suggestion unless the deployment opted in.
  const effortBlocked = need === 'reasoning' && !effort.changed
    && (effort.code === REASON.reasoningSingleLevel || effort.code === REASON.reasoningNoEfforts)
  const moveForFit = fitSwitching && effortBlocked && betterFit && !sameRoute(route, now)

  if (!routeChanged && !effort.changed && !moveForFit) {
    return {
      ...keep(need, effort.code, true),
      inspected,
      taskType,
      suggestedRoute: effortBlocked && betterFit ? best : speedSuggestion,
    }
  }
  return {
    need,
    reason: (routeChanged || moveForFit) && betterFit ? REASON.betterFitForTask : effort.code,
    route: (routeChanged || moveForFit) ? route : undefined,
    effort: effort.changed ? effort.effort : undefined,
    changed: true,
    applicable: true,
    inspected,
    taskType,
  }
}