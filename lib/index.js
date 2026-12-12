/**
 * Host-side wiring: turn the routing policy into a plugin the Loader mounts.
 *
 * Everything here is adaptation. Classification, capability discovery, policy,
 * the config schema, and the HTTP handlers live in their own modules; this file
 * only connects them to Cordis — the inbox listener, the route and command
 * registrations, and the teardown.
 *
 * @module dsh-prompt-model-router/index
 */

import { applyRoute, draftRoute, modeRoute, modelsRoute, pingRoute, statusRoute, switchRoute } from './http.js'
import { AvailabilityLedger, FailoverLedger, annotateAvailability, rankByAvailability } from './availability.js'
import { REASON } from './decide.js'
import { Router, sessionIdOf } from './router.js'
import { loadProfileCosts } from './cost.js'
import { loadProfileDescriptions } from './profiles.js'
import { profileDir } from './profile-path.js'
import { readConfig } from './values.js'

/** Services this plugin needs; without any of them it stays inactive. */
export const inject = ['llm', 'agents']

/** Re-exported so the Loader validates this plugin's config from one place. */
export { Config, MODES } from './config.js'

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {object} config - the validated Config value.
 */
export function apply(ctx, config) {
  // A model is "connected" once it has produced a token in this process. This
  // is reachability, not quality: it is exactly what a failover list needs to
  // avoid pointing the user at a model that cannot be called with their key.
  const availability = new AvailabilityLedger()
  const failover = new FailoverLedger()

  // A mode the user just saved is in force immediately, even though the live
  // Config reference keeps its activation value until the settings
  // notification arrives. Without this the switch would appear to do nothing
  // for the rest of the session.
  let savedMode
  const read = () => {
    const values = readConfig(config)
    return savedMode === undefined || savedMode === values.mode
      ? values
      : { ...values, mode: savedMode }
  }
  const router = new Router(ctx.llm, read, ctx.logger)
  const findAgent = sessionId => findAgentOf(ctx, sessionId)
  const save = async (mode) => {
    const result = await saveMode(ctx, mode)
    if (result.ok) savedMode = result.mode
    return result
  }

  // One line at mount time: without it, an operator cannot tell "the plugin is
  // loaded and silent" from "the plugin never loaded".
  ctx.logger.info('prompt-model-router ready (mode=%s)', read().mode)

  // A capability snapshot at mount time. Routing can only recommend what this
  // registry actually declares, so an empty or text-only table explains a
  // silent plugin without another round of guessing.
  router.inspectRoutes().then((routes) => {
    if (routes.length === 0) {
      ctx.logger.warn('prompt-model-router: no routable models in this deployment')
      return
    }
    const seeing = routes.filter(route => route.vision).length
    // Task fit is what lets routing prefer a model the deployment built for the
    // work, so a table with no traits silently disables that whole path. Report
    // the count here: without it, "no traits" and "no better model" look the
    // same in the log.
    const described = routes.filter(route => route.traits !== undefined).length
    const priced = routes.filter(route => route.cost !== undefined).length
    // Where the profile was looked for, and what the process actually saw. Task
    // fit and cost both come from that file, so when the counts are zero this
    // line says whether the file was found at all — otherwise a missing path
    // looks exactly like a deployment that declares nothing.
    //
    // Every value is logged with a distinct prefix so DSH's repeat-collapsing
    // can never hide a changed count behind an identical message.
    ctx.logger.info(
      'prompt-model-router: profile=%s env=%s argv=%d desc=%d cost=%d',
      profileDir() ?? 'not-found',
      typeof process.env?.DSH_PROFILE_DIR === 'string' ? process.env.DSH_PROFILE_DIR : 'unset',
      (process.argv ?? []).length,
      // Read the file once more here, so a reader that works in a terminal but
      // not in the Host is visible as a number rather than inferred from zero.
      Object.keys(loadProfileDescriptions()).length,
      Object.keys(loadProfileCosts()).length,
    )
    ctx.logger.info(
      'prompt-model-router: %d routes, %d with image input, %d declaring reasoning levels, %d described, %d priced',
      routes.length,
      seeing,
      routes.filter(route => route.efforts.length > 0).length,
      described,
      priced,
    )
  }).catch((error) => {
    ctx.logger.warn('prompt-model-router: capability snapshot failed: %s', error instanceof Error ? error.message : String(error))
  })

  // A registry change invalidates the cached capability table; the next prompt
  // rebuilds it. Listening keeps the cache honest without polling.
  ctx.on('llm/adapters-updated', () => { router.invalidateRoutes() })
  ctx.on('llm/models-updated', () => { router.invalidateRoutes() })

  // Two hooks, because they answer different questions.
  //
  // `agent/inbox/inserted` fires while the prompt is still queued, which is the
  // only moment a selection can still govern the turn's *first* step — but the
  // event does not fire for every admission path.
  //
  // `agent/pre-step` fires for every step without exception, so it is the
  // backstop: it cannot change the step already prepared, but it does make the
  // next one right. A prompt that arrived through an unseen path still gets its
  // model corrected before it runs again.
  const route = (agent, message, phase) => router.evaluate(agent, message).then((decision) => {
    if (decision === undefined) {
      ctx.logger.info('routing[%s]: no decision (source=%s)', phase, message?.source?.kind ?? 'unknown')
      return
    }
    const sessionId = sessionIdOf(agent)
    if (sessionId === undefined) {
      ctx.logger.info('routing[%s]: no session identity on this agent', phase)
      return
    }
    router.remember(sessionId, decision)
    const mode = read().mode
    if (!decision.applicable) {
      ctx.logger.info('routing[%s]: %s unsatisfiable (%s)', phase, decision.need, decision.reason)
      return
    }
    if (!decision.changed) {
      ctx.logger.info(
        'routing[%s]: %s needs nothing (%s); task=%s current=%s vision=%s via=%s efforts=%s fit=%s',
        phase,
        decision.need,
        decision.reason,
        decision.taskType ?? 'unknown',
        describeCurrent(agent),
        decision.inspected?.vision ?? 'unknown',
        decision.inspected?.visionSource ?? 'unknown',
        decision.inspected?.efforts?.join(',') ?? 'none',
        // The current route's declared strength for this task, so a "nothing to
        // do" answer can be read against what the deployment actually said about
        // the model. Without it, a missing description looks like a correct no-op.
        decision.inspected?.traits?.[decision.taskType ?? ''] ?? 'none',
      )
      // Nothing to fix, but the session may be sitting on a needlessly expensive
      // model. That gets exactly one suggestion per session — see cheaperHint.
      void offerCheaper(agent, phase, decision.taskType)
      return
    }
    // An image prompt that the current model cannot read is not a preference:
    // the Host refuses the turn. It is applied in every mode except `off`.
    const mustFix = decision.need === 'image' && mode !== 'off'
    if (mode !== 'auto' && !mustFix) {
      ctx.logger.info('routing[%s]: %s recommends %s (%s); mode=%s', phase, decision.need, describe(decision), decision.reason, mode)
      return
    }
    const applied = router.apply(agent, decision)
    ctx.logger.info('routing[%s]: %s applied %s (%s): %s', phase, decision.need, describe(decision), decision.reason, applied ? 'ok' : 'no-op')
  }).catch((error) => {
    // A routing failure must never block or fail the user's prompt.
    ctx.logger.warn('routing[%s] skipped: %s', phase, error instanceof Error ? error.message : String(error))
  })

  /**
   * Suggest a cheaper, no-worse model, once per session.
   *
   * In `auto` the suggestion is applied straight away and announced, because the
   * user already delegated the decision. In `recommend` it is only logged, and
   * the Client shows it — the user decides.
   *
   * Either way the hint is spent on first use. If the user then moves back to
   * the model the hint replaced, that return is remembered as a refusal and the
   * hint never fires again for that session.
   *
   * @param {object} agent - the live agent.
   * @param {string} phase - the hook that noticed, for the log line.
   * @returns {Promise<void>} resolution after the hint is handled.
   */
  const offerCheaper = async (agent, phase, taskType) => {
    const found = await router.cheaperHint(agent, taskType)
    if (found === undefined) return
    const { hint, current } = found
    const sessionId = sessionIdOf(agent)
    if (sessionId === undefined) return

    ctx.logger.info(
      'cost[%s]: %s/%s ×%s → %s/%s ×%s (%s× cheaper, same capability)',
      phase,
      current.provider, current.model, hint.fromCost,
      hint.provider, hint.model, hint.toCost, hint.saved,
    )

    // Saving money is not worth the risk of landing on a model that does not
    // connect. The cheaper route passed every declared check — same capability,
    // no fewer levels, no narrower window — but those are proxies read from
    // configuration, not proof the route works. So the hint is reported and
    // spent either way, and only a deployment that opted into task-fit switching
    // (where every registered model is known to work) actually moves.
    if (read().mode !== 'auto' || read().taskFitSwitching !== true) {
      router.noteHintSpent(sessionId, current)
      return
    }

    router.noteHintSpent(sessionId, current)
    const applied = router.apply(agent, {
      need: 'routine',
      reason: REASON.routineKeep,
      route: { provider: hint.provider, model: hint.model },
      effort: undefined,
      changed: true,
      applicable: true,
      inspected: current,
    })
    ctx.logger.info('cost[%s]: applied cheaper model: %s', phase, applied ? 'ok' : 'no-op')
  }

  // A chunk means the model actually produced output, so its credentials and
  // endpoint work. One is enough to mark the route connected.
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame?.type !== 'chunk') return
    const current = agent?.model?.current?.()
    if (current === undefined) return
    availability.succeeded(current.provider, current.model)
  })

  // A provider that refused the request is recorded here, so the next prompt
  // routes around it instead of failing the same way. The Host classifies the
  // failure itself — `RATE_LIMIT` and `QUOTA` are its own provider-neutral codes
  // — and only those two produce a cooldown.
  ctx.on('agent/error', ({ agent, error }) => {
    const current = agent?.model?.current?.()
    if (current !== undefined) {
      // Record the failure even when it does not produce a cooldown (e.g. a
      // 400 api-key-invalid) — that is exactly the case where the user needs an
      // alternative offered rather than a raw error.
      const failure = error?.failure
      const code = typeof failure?.code === 'string'
        ? failure.code
        : error instanceof Error && typeof error.code === 'string' ? error.code : undefined
      availability.failed(current.provider, current.model, code)
    }

    const cooled = router.noteFailure(agent, error)
    const sessionId = sessionIdOf(agent)
    if (sessionId !== undefined && current !== undefined) {
      // Prepare a failover list for the UI to show. Nothing is switched: the
      // user decides from the options in the composer.
      router.inspectRoutes().then((routes) => {
        const ordered = rankByAvailability(routes, availability)
        const annotated = annotateAvailability(ordered, availability)
        const reason = error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120)
        failover.suggest(sessionId, current, reason, annotated, availability)
      }).catch(() => { /* a failover hint must never mask the original error */ })
    }

    if (cooled === undefined) return
    ctx.logger.warn(
      'route[%s/%s]: refusing for %ss (%s); the next prompt will avoid it',
      cooled.provider,
      cooled.model ?? '*',
      Math.ceil(cooled.remainingMs / 1000),
      error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
    )
  })

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    route(agent, message, 'inbox')
  })
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    // Only the prompt that opens a step is worth judging; a step continuing a
    // tool loop carries no new user text. The decision is awaited so the log
    // and the selection both land before the step proceeds, and the returned
    // decision is the one `next()` produced, unmodified.
    const prompt = messages.find(message => message.source?.kind === 'user')
    if (prompt !== undefined) await route(agent, prompt, 'pre-step')
    return decision
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = sessionIdOf(agent)
    if (sessionId !== undefined) router.forget(sessionId)
  })

  const deps = {
    router,
    readConfig: read,
    findAgent,
    listAgents: () => listAgentsOf(ctx, router),
    saveMode: save,
    log: (message) => { ctx.logger.info('prompt-model-router: %s', message) },
    failover,
    availability,
    setModel: (sessionId, provider, model) => {
      const agent = findAgent(sessionId)
      if (agent === undefined) return false
      const applied = router.apply(agent, {
        need: 'routine',
        reason: REASON.userSelected,
        route: { provider, model },
        effort: undefined,
        changed: true,
        applicable: true,
      })
      if (applied) failover.clear(sessionId)
      return applied
    },
  }

  // Late-bound services. `webServer` and `commands` are not necessarily
  // registered when this plugin activates — after a process restart they come
  // up later than the plugin row — so a synchronous `ctx.get()` would silently
  // skip registration and leave the Client with no endpoint to call.
  ctx.inject(['webServer'], (child) => {
    child.effect(() => registerRoutes(child.webServer, deps), 'dsh-prompt-model-router: routes')
  })

  // The browser half is delivered through the client module table. When that
  // table does not know this package, the Client silently registers nothing and
  // every endpoint here stays unused — so the table is read and reported here
  // rather than guessed at.
  ctx.inject(['clientModules'], (child) => {
    child.effect(() => {
      const report = inspectClientTable(child.clientModules)
      child.logger.info('prompt-model-router: client table %s', report)
      return () => {}
    }, 'dsh-prompt-model-router: client table probe')
  })
  ctx.inject(['commands'], (child) => {
    child.effect(() => registerCommand(child.commands, deps), 'dsh-prompt-model-router: command')
  })
}

/**
 * Register the four same-origin routes the Client uses.
 * @param {object} webServer - the resolved web server service.
 * @param {object} deps - the route collaborators.
 * @returns {() => void} the disposer removing every route.
 */
function registerRoutes(webServer, deps) {  const routes = [
    ['/_router/status', statusRoute(deps)],
    ['/_router/apply', applyRoute(deps)],
    ['/_router/mode', modeRoute(deps)],
    ['/_router/draft', draftRoute(deps)],
    ['/_router/models', modelsRoute(deps)],
    ['/_router/ping', pingRoute(deps)],
    ['/_router/switch', switchRoute(deps)],
  ]
  const disposers = routes.map(([path, handler]) => webServer.register({ kind: 'exact', path, handler }))
  // ✂ 清理：原来日志写死「6 routes」而实际注册 7 条，硬编码数字必然腐烂。
  // 计数移到这里，永远和路由表一致；用 deps.log 而不是 webServer.logger，
  // 后者是否存在不是插件契约。
  deps.log?.(`${routes.length} routes registered`)
  return () => { for (const dispose of disposers) dispose() }
}

/**
 * Register `/auto-model` so the mode can change without editing config.
 * @param {object} commands - the resolved command registry.
 * @param {object} deps - the command collaborators.
 * @returns {() => void} the disposer removing the command.
 */
function registerCommand(commands, deps) {
  return commands.register({
    name: 'auto-model',
    description: 'Show or change how prompt-based model routing acts (off / recommend / auto)',
    input: { hint: 'off | recommend | auto | status' },
    recordInput: false,
    handler: async ({ rawInput }) => {
      const argument = rawInput.trim().toLowerCase()
      if (argument === '' || argument === 'status') {
        return { kind: 'success', text: `Prompt model routing is "${deps.readConfig().mode}".` }
      }
      const result = await deps.saveMode(argument)
      return result.ok
        ? { kind: 'success', text: `Prompt model routing set to "${result.mode}".` }
        : { kind: 'error', text: result.error }
    },
  })
}

/**
 * Persist a mode change through the config editor.
 *
 * The single write path for both the slash command and the Client switch. The
 * plugin never rewrites the profile patch itself: the editor owns that file,
 * validates the candidate, and serializes concurrent writes.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {unknown} requested - the requested mode, unvalidated.
 * @returns {Promise<{ok: true} | {ok: false, error: string}>} the outcome.
 */
async function saveMode(ctx, requested) {
  const mode = typeof requested === 'string' ? requested.trim().toLowerCase() : ''
  if (mode !== 'off' && mode !== 'recommend' && mode !== 'auto') {
    return { ok: false, error: `Unknown mode "${String(requested)}". Use off, recommend, or auto.` }
  }
  const entry = ctx.fiber?.entry
  const editor = ctx.get('configEditor')
  if (entry === undefined || editor === undefined) {
    return { ok: false, error: 'This profile cannot save configuration; edit the plugin config instead.' }
  }
  try {
    await editor.edit(entry, current => ({ ...current, mode }))
    // The accepted value is returned rather than re-read: the profile write is
    // durable, but this process keeps the Config reference it activated with
    // until the settings notification arrives.
    return { ok: true, mode }
  } catch (error) {
    return {
      ok: false,
      error: `Could not save the mode: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * A one-line description of what a decision would change.
 * @param {object} decision - the decision.
 * @returns {string} the change in words.
 */
function describe(decision) {
  const parts = []
  if (decision.route !== undefined) parts.push(`${decision.route.provider}/${decision.route.model}`)
  if (decision.effort !== undefined) parts.push(`effort=${decision.effort}`)
  return parts.length === 0 ? 'nothing' : parts.join(' ')
}

/**
 * The live selection of one agent, in words.
 * @param {object} agent - the live agent.
 * @returns {string} the current route and effort.
 */
function describeCurrent(agent) {
  const current = agent.model.current()
  if (current === undefined) return 'none'
  const effort = current.reasoningEffort === undefined ? '' : ` effort=${current.reasoningEffort}`
  return `${current.provider}/${current.model}${effort}`
}

/**
 * Report whether the browser module table knows this package.
 *
 * The registry's own shape is not part of the plugin's contract, so every read
 * here is defensive: an unexpected shape reports itself instead of throwing.
 *
 * @param {object} registry - the `clientModules` service.
 * @returns {string} a one-line report for the log.
 */
function inspectClientTable(registry) {
  if (registry === undefined || registry === null) return 'service absent'
  const fields = Object.keys(registry).filter(key => typeof registry[key] !== 'function')
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(registry) ?? {})
    .filter(name => name !== 'constructor')
  let table = 'unknown'
  try {
    const entries = registry.table
    if (entries instanceof Map) {
      const names = [...entries.keys()]
      table = names.length === 0 ? 'empty' : `${names.length} [${names.join(' ')}]`
    } else if (entries !== undefined) {
      table = `type=${typeof entries}`
    }
  } catch {
    table = 'unreadable'
  }
  return `fields=[${fields.join(',')}] methods=[${methods.join(',')}] table=${table}`
}

/**
 * Every live agent, with the model it is currently using.
 *
 * This is what makes a deployment check possible without the GUI: it names the
 * sessions a user would otherwise have to find by hand.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {object} router - the routing service.
 * @returns {{sessionId: string, model: string, vision: string}[]} one row per live agent.
 */
function listAgentsOf(ctx, router) {
  const rows = []
  for (const agent of ctx.agents.list()) {
    const sessionId = sessionIdOf(agent)
    if (sessionId === undefined) continue
    const current = agent.model.current()
    rows.push({
      sessionId,
      model: current === undefined ? 'none' : `${current.provider}/${current.model}`,
      vision: String(router.recommendationOf(sessionId)?.inspected?.vision ?? 'unknown'),
    })
  }
  return rows
}

/**
 * Find the live agent owning one session.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {string} sessionId - the session to resolve.
 * @returns {object | undefined} the live agent, or undefined.
 */
function findAgentOf(ctx, sessionId) {
  if (sessionId === '') return undefined
  return ctx.agents.list().find(agent => sessionIdOf(agent) === sessionId)
}
