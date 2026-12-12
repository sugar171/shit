/**
 * The routing service: one prompt in, one decision out, plus the side effects
 * the user's mode allows.
 *
 * Responsibilities are deliberately narrow. Classification and policy live in
 * the pure modules; this class owns only what must be stateful — the cached
 * route table, per-session recommendations, and the single place allowed to
 * write `model/selection` into a session log.
 *
 * @module dsh-prompt-model-router/router
 */

import { classify, countReasoningMarkers, demandsDepth, isUrgent } from './classify.js'
import { createRouteCache, loadRoutes } from './capabilities.js'
import { CostHintLedger, cheaperAlternative } from './cheaper.js'
import { loadProfileCosts } from './cost.js'
import { loadProfileDescriptions, traitsFor } from './profiles.js'
import { CooldownLedger, withoutCooling } from './cooldown.js'
import { EffortLedger } from './respect.js'
import { classifyTaskType } from './task-type.js'
import { decide } from './decide.js'
import { readSignalsWithContext } from './signals.js'

/**
 * @typedef {import('./capabilities.js').Route} Route
 * @typedef {import('./decide.js').Decision} Decision
 */

/** The source kind that marks a message as the user's own prompt. */
const USER_SOURCE = 'user'

/**
 * Whether one message is the user's own prompt.
 *
 * This is the constraint the feature rests on: only the user's own prompt may
 * drive a switch — never injected context, tool output, or a plugin notice.
 *
 * @param {{source?: {kind?: string}}} message - one inbox message.
 * @returns {boolean} whether the message is the user's own prompt.
 */
export function isUserPrompt(message) {
  return message?.source?.kind === USER_SOURCE
}

/**
 * The session identity of one agent, as a plain string.
 * @param {{session?: {id?: unknown}}} agent - one live agent.
 * @returns {string | undefined} the session id, or undefined when absent.
 */
export function sessionIdOf(agent) {
  const id = agent?.session?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/**
 * Whether one agent's prompts are in routing scope.
 * @param {{session?: {header?: {origin?: string}}}} agent - one live agent.
 * @param {{includeSubagents: boolean}} config - the routing scope.
 * @returns {boolean} whether this agent's prompts are routed.
 */
function isRoutable(agent, config) {
  if (sessionIdOf(agent) === undefined) return false
  if (config.includeSubagents) return true
  return agent?.session?.header?.origin !== 'subagent'
}

/**
 * The cost table routing should use: what the deployment declares, then what
 * the user typed on top of it.
 *
 * A declared `creditMultiplier` is the number the provider actually bills by, so
 * it seeds the table. A value in Config overrides it, because the person paying
 * may know something the catalog does not — a promotional rate, a negotiated
 * price, or a provider that declares nothing at all.
 *
 * @param {object} config - the resolved config values.
 * @returns {Readonly<Record<string, number>>} the effective cost table.
 */
function mergedCosts(config) {
  const declared = loadProfileCosts()
  const configured = config?.modelCosts ?? {}
  if (Object.keys(configured).length === 0) return declared
  return Object.freeze({ ...declared, ...configured })
}

/**
 * Attach each route's declared traits, read from the deployment's own
 * description lines.
 *
 * A route the catalog never described keeps `traits: undefined`, which makes it
 * neutral in task ranking rather than penalised.
 *
 * @param {readonly object[]} routes - the route table.
 * @param {Readonly<Record<string, object>>} traits - traits keyed by model id.
 * @returns {object[]} the routes with `traits` attached.
 */
function withTraits(routes, traits) {
  return routes.map(route => ({ ...route, traits: traitsFor(route.model, traits) }))
}

/**
 * The last few user turns of one session, oldest first.
 *
 * Only user prompts are read: injecting assistant text would let the model's own
 * wording steer the next classification, and injected context or tool output
 * would let something other than the user decide the route.
 *
 * Everything here is defensive. A session whose history shape differs returns an
 * empty list, which makes classification fall back to the prompt alone — the
 * behaviour before context support existed.
 *
 * @param {object} agent - the live agent.
 * @returns {string[]} recent user prompt texts, oldest first.
 */
function recentUserTurns(agent) {
  try {
    const events = agent?.session?.events
    if (!Array.isArray(events)) return []
    const texts = []
    for (const event of events) {
      if (event?.type !== 'user/message') continue
      const source = event.data?.source
      if (source?.kind !== 'user') continue
      const content = event.data?.content
      if (!Array.isArray(content)) continue
      const parts = []
      for (const block of content) {
        if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      }
      const text = parts.join('\n').trim()
      if (text.length > 0) texts.push(text)
    }
    return texts.slice(-CONTEXT_TURNS)
  } catch {
    return []
  }
}

/**
 * How many past user turns may influence one classification.
 *
 * Three is enough to establish subject continuity and short enough that an old
 * topic cannot leak into a new one unnoticed.
 */
export const CONTEXT_TURNS = 3

/**
 * The context window the live selection declares, when the registry knows it.
 * @param {readonly Route[]} routes - the route table.
 * @param {{provider?: string, model?: string}} current - the live selection.
 * @returns {number | undefined} the declared window, or undefined when unknown.
 */
function contextWindowOf(routes, current) {
  const route = routes.find(entry => entry.provider === current.provider && entry.model === current.model)
  return route === undefined || route.contextWindow === 0 ? undefined : route.contextWindow
}

/**
 * Whether a prompt carries anything worth judging.
 * @param {{chars: number, image: boolean, file: boolean}} signals - prompt signals.
 * @returns {boolean} whether the prompt has content.
 */
function hasContent(signals) {
  return signals.chars > 0 || signals.image || signals.file
}

/** Routes one prompt at a time for the prompts the deployment is allowed to route. */
export class Router {
  #routes
  #recommendations = new Map()
  #costHints
  #hintedModel = new Map()
  #effortLedger
  #cooldown
  #readConfig
  #log

  /**
   * @param {object} llm - the Host LLM service (`ctx.llm`).
   * @param {() => object} readConfig - reads the live Config values.
   * @param {{warn: Function}} log - the plugin logger.
   */
  constructor(llm, readConfig, log) {
    this.#readConfig = readConfig
    this.#log = log
    this.#routes = createRouteCache(async () => {
      const cfg = readConfig()
      const overrides = cfg.modelCapabilityOverrides ?? {}
      const loaded = await loadRoutes(llm, undefined, mergedCosts(readConfig), overrides)
      return withTraits(loaded, loadProfileDescriptions())
    })
    this.#costHints = new CostHintLedger(() => this.#readConfig().costHintAttempts ?? 1)
    this.#effortLedger = new EffortLedger(() => this.#readConfig().effortOverrideTolerance ?? 3)
    this.#cooldown = new CooldownLedger(
      () => this.#readConfig().providerCooldownMs ?? 60_000,
      () => Date.now(),
      () => this.#readConfig().quotaCooldownMs ?? 1_800_000,
    )
  }

  /** Drop the cached route table so the next prompt sees registry changes. */
  invalidateRoutes() {
    this.#routes.invalidate()
  }

  /**
   * Read the route table as the deployment currently declares it.
   *
   * Exposed for diagnostics: an operator who cannot see what the registry
   * offers cannot tell a quiet plugin from a broken one.
   * @returns {Promise<readonly Route[]>} the routable routes.
   */
  async inspectRoutes() {
    return this.#routes.current()
  }

  /**
   * Evaluate one prompt without mutating the agent. Never throws.
   *
   * @param {object} agent - the live agent that received the prompt.
   * @param {object} message - the user message.
   * @returns {Promise<Decision | undefined>} the decision, or undefined when out of scope.
   */
  async evaluate(agent, message) {
    const config = this.#readConfig()
    if (config.mode === 'off') return undefined
    if (!isRoutable(agent, config)) return undefined
    if (!isUserPrompt(message)) return undefined

    // Read the prompt together with the turns it follows, so a terse follow-up
    // ("再加个异常处理") is understood as continuing the previous task rather
    // than as a fresh chat. The context is used only to classify the task type.
    const signals = readSignalsWithContext(message, recentUserTurns(agent))
    // An image prompt with no text still carries a need; an empty message
    // carries none.
    if (!hasContent(signals)) return undefined
    return this.#decideFor(agent, signals, config)
  }

  /**
   * Evaluate an image the user has attached but not yet sent.
   *
   * The Host refuses an image prompt on a model that declares no image input
   * before the message reaches the inbox, so this is the only moment a switch
   * can still prevent that refusal. It applies in every mode except `off`:
   * a refused send is not a preference, it is a broken turn.
   *
   * @param {object} agent - the live agent whose draft changed.
   * @returns {Promise<Decision | undefined>} the decision, or undefined when out of scope.
   */
  async forImageDraft(agent) {
    const config = this.#readConfig()
    if (config.mode === 'off') return undefined
    if (!isRoutable(agent, config)) return undefined
    // An image draft carries no text of its own, so its task type is inherited
    // from the turns it follows: a user who was writing code and then attaches a
    // screenshot is still working on that code.
    return this.#decideFor(
      agent,
      readSignalsWithContext({ content: [{ type: 'image' }] }, recentUserTurns(agent)),
      config,
    )
  }

  /**
   * The shared decision path for a prompt and for an image draft.
   * @param {object} agent - the live agent.
   * @param {object} signals - the prompt signals.
   * @param {object} config - the resolved config values.
   * @returns {Promise<Decision | undefined>} the decision.
   */
  async #decideFor(agent, signals, config) {
    const current = agent.model.current()
    if (current === undefined) return undefined

    // Before deciding anything about the level, check whether the user has taken
    // it over. A manual level is a statement that the rules do not apply to this
    // session; the plugin then only reports what it would have chosen.
    const sessionId = sessionIdOf(agent)
    const manualEffort = sessionId !== undefined
      && this.#effortLedger.observe(sessionId, current.reasoningEffort)

    const allRoutes = await this.#routes.current()
    // A provider that just refused to serve is not a candidate. When every
    // provider is cooling the list is returned unchanged, so routing still has
    // somewhere to point and the user sees the real error.
    const routes = withoutCooling(allRoutes, this.#cooldown)
    const movedOffDeadProvider = routes.length !== allRoutes.length
      && current !== undefined
      && this.#cooldown.isCooling(current.provider, current.model)

    const need = classify(signals, {
      reasoningMarkers: config.reasoningMarkers,
      lightUtterances: config.lightUtterances,
      contextWindow: contextWindowOf(allRoutes, current),
    })
    // What kind of work is this? Cheap to compute, and it decides which model
    // the deployment itself declared good at that work.
    const taskType = classifyTaskType(signals, config.taskMarkers === undefined
      ? undefined
      : {
          codeMarkers: config.taskMarkers.code,
          writingMarkers: config.taskMarkers.writing,
          analysisMarkers: config.taskMarkers.analysis,
        })
    // Whether the prompt itself asked for depth, versus merely being work that
    // needs doing. This decides the ceiling-or-one-below choice for effort.
    const demanding = demandsDepth(signals, { reasoningMarkers: config.reasoningMarkers })
    // 单个推理标记→次高档，两个以上→最高档：计数在这里做，decide 只消费数字。
    const markerCount = countReasoningMarkers(signals, { reasoningMarkers: config.reasoningMarkers })
    const urgent = isUrgent(signals, { urgencyMarkers: config.urgencyMarkers })
    return decide({
      need,
      current,
      routes,
      policy: {
        allowCrossProvider: config.allowCrossProvider,
        // A dead provider is not a preference: the prompt cannot be served there
        // at all, so crossing to another provider is allowed for this turn.
        forceCrossProvider: movedOffDeadProvider,
        taskFitSwitching: config.taskFitSwitching,
      },
      taskType,
      demanding,
      markerCount,
      urgent,
      respectManualEffort: manualEffort,
    })
  }

  /**
   * Remember a recommendation so the UI can offer it.
   * @param {string} sessionId - the session the prompt belongs to.
   * @param {Decision} decision - the decision to remember.
   */
  remember(sessionId, decision) {
    this.#recommendations.set(sessionId, decision)
  }

  /**
   * The recommendation in force for one session.
   * @param {string} sessionId - the session to inspect.
   * @returns {Decision | undefined} the remembered decision.
   */
  recommendationOf(sessionId) {
    return this.#recommendations.get(sessionId)
  }

  /**
   * Note that a request to one provider failed, when the failure means it is
   * refusing to serve.
   *
   * Wired to the Host's error notification. Only a failure the Host itself
   * classified as rate-limit or quota counts; everything else is ignored, because
   * treating an arbitrary error as exhaustion would take a working provider
   * offline.
   *
   * @param {object} agent - the agent whose turn failed.
   * @param {unknown} error - the failure the Host reported.
   * @returns {{provider: string, remainingMs: number} | undefined} the cooldown recorded, when one was.
   */
  noteFailure(agent, error) {
    const current = agent?.model?.current?.()
    if (current === undefined || typeof current.provider !== 'string') return undefined
    const recorded = this.#cooldown.record(current.provider, current.model, error)
    if (!recorded) return undefined
    const detail = this.#cooldown.detail(current.provider, current.model)
    return detail === undefined
      ? { provider: current.provider, remainingMs: 0 }
      : { ...detail, model: current.model }
  }

  /**
   * Providers currently refusing to serve.
   * @returns {{provider: string, remainingMs: number}[]} the cooling set.
   */
  coolingProviders() {
    return this.#cooldown.cooling()
  }

  /**
   * Forget one session's recommendation.
   * @param {string} sessionId - the session whose recommendation is stale.
   */
  forget(sessionId) {
    this.#recommendations.delete(sessionId)
    this.#costHints.forget(sessionId)
    this.#hintedModel.delete(sessionId)
    this.#effortLedger.forget(sessionId)
  }

  /**
   * The one-time cheaper-model suggestion for a session, if one is due.
   *
   * Fires at most once per session, and never again after the user moved back to
   * the model the hint moved them off — that return is a deliberate choice, not
   * an oversight.
   *
   * @param {object} agent - the live agent.
   * @param {string} [taskType] - the classified task type of the current prompt.
   * @returns {Promise<{hint: import('./cheaper.js').CostHint, current: object} | undefined>} the suggestion.
   */
  async cheaperHint(agent, taskType) {
    const sessionId = sessionIdOf(agent)
    if (sessionId === undefined) return undefined
    if (!this.#costHints.allowed(sessionId)) return undefined

    const config = this.#readConfig()
    if (config.mode === 'off') return undefined

    const routes = await this.#routes.current()
    const current = agent.model.current()
    if (current === undefined) return undefined

    const inPlace = routes.find(route => route.provider === current.provider && route.model === current.model)
    if (inPlace === undefined) return undefined

    // A manual return to the model a previous hint moved off is a verdict.
    const hinted = this.#hintedModel.get(sessionId)
    if (hinted !== undefined && hinted.provider === current.provider && hinted.model === current.model) {
      this.#costHints.refuse(sessionId)
      return undefined
    }

    const hint = cheaperAlternative(inPlace, routes, taskType)
    if (hint === undefined) return undefined
    return { hint, current: inPlace }
  }

  /**
   * Mark the hint as spent for a session, remembering which model it moved off.
   * @param {string} sessionId - the session that received the hint.
   * @param {{provider: string, model: string}} from - the route the hint replaced.
   */
  noteHintSpent(sessionId, from) {
    this.#costHints.attempt(sessionId)
    this.#hintedModel.set(sessionId, { provider: from.provider, model: from.model })
  }

  /**
   * Apply a decision to one agent. The only writer of `model/selection` here.
   *
   * A decision that changes nothing writes nothing; a partial decision keeps
   * whichever half it does not name, so an effort-only recommendation never
   * silently re-routes the model.
   *
   * @param {object} agent - the live agent.
   * @param {Decision} decision - the decision to apply.
   * @returns {boolean} whether a selection was written.
   */
  apply(agent, decision) {
    if (decision?.changed !== true) return false
    const current = agent.model.current()
    if (current === undefined) return false

    const provider = decision.route?.provider ?? current.provider
    const model = decision.route?.model ?? current.model
    // An effort-only decision names no route and carries no effort, which would
    // leave the selection unchanged; treat that as nothing to do.
    const reasoningEffort = decision.effort ?? current.reasoningEffort
    if (decision.route === undefined && decision.effort === undefined) return false
    if (provider === current.provider && model === current.model && reasoningEffort === current.reasoningEffort) {
      return false
    }

    try {
      agent.model.select({
        provider,
        model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      })
      // Record the level this plugin set, so the next decision can tell its own
      // write apart from a manual one. Only the effort is recorded: the ledger
      // exists to protect a user-chosen level, and a model change is already
      // protected by the cost-hint rule.
      const session = sessionIdOf(agent)
      if (session !== undefined) this.#effortLedger.note(session, reasoningEffort)
      // The selection is a request, not a result: the append can be accepted
      // while the route is unusable. For an image prompt that difference means
      // a refused turn, so the outcome is read back and reported.
      const settled = agent.model.current()
      if (settled === undefined) return true
      const landed = settled.provider === provider && settled.model === model
      if (!landed) {
        this.#log.warn(
          'model selection did not take effect: asked for %s/%s, now on %s/%s',
          provider, model, settled.provider, settled.model,
        )
      }
      return landed
    } catch (error) {
      this.#log.warn(
        'model selection rejected: %s',
        error instanceof Error ? error.message : String(error),
      )
      return false
    }
  }
}
