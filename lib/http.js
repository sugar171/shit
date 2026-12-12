/**
 * The plugin's HTTP routes, as plain handler factories.
 *
 * Nothing here imports the schema library, so these handlers can be exercised
 * without a DSH installation. Each factory receives exactly the collaborators
 * it uses; `./index.js` supplies them from the live plugin context.
 *
 * @module dsh-prompt-model-router/http
 */

/**
 * @typedef {object} RouteDeps
 * @property {object} router - the routing service (`Router`).
 * @property {() => object} readConfig - reads the live config values.
 * @property {(sessionId: string) => object | undefined} findAgent - resolves a live agent.
 * @property {(mode: unknown) => Promise<{ok: boolean, error?: string}>} saveMode - persists a mode change.
 */

/**
 * Serialize a decision for the Client without leaking route internals.
 * @param {object} decision - the decision.
 * @param {{provider?: string, model?: string, reasoningEffort?: string}} current - the live selection.
 * @returns {object} the wire shape.
 */
export function toWire(decision, current) {
  const suggested = decision.suggestedRoute
  return {
    need: decision.need,
    reason: decision.reason,
    changed: decision.changed,
    applicable: decision.applicable,
    current: {
      provider: current.provider ?? '',
      model: current.model ?? '',
      reasoningEffort: current.reasoningEffort ?? null,
    },
    // A route the decision names because it cannot proceed WITHOUT it — a blind
    // model on an image, a dead provider. Applying this is not a preference.
    target: decision.route === undefined
      ? null
      : {
        provider: decision.route.provider,
        model: decision.route.model,
        name: decision.route.name,
        reasoningEffort: decision.effort ?? current.reasoningEffort ?? null,
      },
    // A route the decision thinks would serve the task BETTER, but has not
    // moved to on its own. Shown for the user to accept or ignore; nothing was
    // written. Absent when there is no such suggestion, so the two cases —
    // "no better model" and "better model, you decide" — stay distinguishable.
    suggested: suggested === undefined ? null : {
      provider: suggested.provider,
      model: suggested.model,
      name: suggested.name,
    },
  }
}

/**
 * Build the ping handler: proof that the Client half mounted.
 *
 * A plugin whose browser code never runs leaves every endpoint here unused, and
 * the Host cannot tell that apart from "the user did nothing". This endpoint
 * closes that gap by reporting where the Client got to.
 *
 * @param {RouteDeps} deps - the collaborators, including the log sink.
 * @returns {Function} the Node request handler.
 */
export function pingRoute({ log }) {
  return async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' })
    const body = await readJson(req)
    const where = typeof body?.where === 'string' ? body.where : 'unknown'
    const detail = body?.detail
    let rendered = ''
    if (detail !== undefined && detail !== null && typeof detail === 'object') {
      const parts = []
      for (const [key, value] of Object.entries(detail)) {
        parts.push(`${key}=${value === null ? 'null' : String(value)}`)
      }
      rendered = parts.length === 0 ? '' : ` ${parts.join(' ')}`
    }
    log(`client reached "${where}"${rendered}`)
    sendJson(res, 200, { ok: true })
  }
}

/**
 * Build the models handler: every route the Host declares, with the capability
 * answer routing actually uses.
 *
 * This is what makes the plugin's judgement inspectable. A user who cannot see
 * why a model was or was not switched has no way to trust it, and an operator
 * checking a deployment needs the same table the router read.
 *
 * @param {RouteDeps} deps - the collaborators.
 * @returns {Function} the Node request handler.
 */
export function modelsRoute({ router, availability }) {
  return async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'GET only' })
    const routes = await router.inspectRoutes()
    sendJson(res, 200, {
      ok: true,
      models: routes.map(route => ({
        provider: route.provider,
        model: route.model,
        name: route.name,
        vision: route.vision,
        visionKnown: route.visionKnown,
        visionSource: route.visionSource,
        contextWindow: route.contextWindow,
        efforts: route.efforts,
        // Whether this route has produced a token in the current process. This
        // is reachability, not quality — the exact flag the failover list uses.
        verified: availability?.isVerified(route.provider, route.model) === true,
      })),
    })
  }
}

// ---- The status route ------------------------------------------------------
export function statusRoute({ router, readConfig, findAgent, listAgents, failover }) {
  return async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'GET only' })
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')

    // A deployment check needs to know which sessions are routable at all.
    if (url.searchParams.get('list') === '1') {
      return sendJson(res, 200, {
        ok: true,
        mode: readConfig().mode,
        sessions: listAgents().map(agent => ({
          sessionId: agent.sessionId,
          model: agent.model,
          vision: agent.vision,
        })),
      })
    }

    const sessionId = url.searchParams.get('sessionId') ?? ''
    const agent = findAgent(sessionId)
    const decision = sessionId === '' ? undefined : router.recommendationOf(sessionId)
    const current = agent?.model.current()
    sendJson(res, 200, {
      ok: true,
      mode: readConfig().mode,
      recommendation: decision === undefined || current === undefined
        ? null
        : toWire(decision, current),
      // The alternatives prepared after a failed call. The UI shows these above
      // the composer; nothing is switched until the user clicks one.
      failover: sessionId === '' ? null : (failover?.get(sessionId) ?? null),
    })
  }
}

/**
 * Switch one session to a model the user picked from the failover list.
 *
 * This only ever writes what the user explicitly selected — the plugin never
 * calls it on its own. The failover suggestion is cleared once applied, so the
 * prompt disappears instead of nagging after it was answered.
 *
 * @param {RouteDeps} deps - the collaborators.
 * @returns {Function} the Node request handler.
 */
export function switchRoute({ findAgent, router, failover }) {
  return postRoute(async (body, res) => {
    const resolved = resolveAgent(findAgent, body, res)
    if (resolved === undefined) return
    const { agent, sessionId } = resolved

    const provider = typeof body?.provider === 'string' ? body.provider : ''
    const model = typeof body?.model === 'string' ? body.model : ''
    if (provider.length === 0 || model.length === 0) {
      return sendJson(res, 400, { ok: false, error: 'provider and model are required' })
    }

    const applied = router.apply(agent, {
      need: 'routine',
      reason: 'user-selected',
      route: { provider, model },
      effort: undefined,
      changed: true,
      applicable: true,
    })
    if (applied) failover?.clear(sessionId)
    sendJson(res, applied ? 200 : 409, {
      ok: applied,
      provider,
      model,
      ...applied ? {} : { error: 'model selection did not take effect' },
    })
  })
}

/**
 * Wrap a JSON POST handler with the checks every mutating route shares.
 *
 * Method, same-origin and body parsing are identical for all of them; repeating
 * that in each handler meant three copies of the same lines, and a new route
 * could easily forget one. The handler receives the parsed body and the response.
 *
 * @param {(body: unknown, res: object) => Promise<void>} handler - the route's own work.
 * @returns {Function} the Node request handler.
 */
function postRoute(handler) {
  return async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' })
    if (isCrossSite(req)) return sendJson(res, 403, { ok: false, error: 'same-origin only' })
    return handler(await readJson(req), res)
  }
}

/**
 * Resolve the live agent a request body names, answering 404 when there is none.
 *
 * Returns the session id alongside the agent because every caller needs both:
 * the agent to act on, and the identity its recommendation is filed under.
 *
 * @param {(sessionId: string) => object | undefined} findAgent - the session resolver.
 * @param {unknown} body - the parsed request body.
 * @param {object} res - the Node response, already answering on failure.
 * @returns {{agent: object, sessionId: string} | undefined} the resolved pair.
 */
function resolveAgent(findAgent, body, res) {
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
  const agent = findAgent(sessionId)
  if (agent === undefined) {
    sendJson(res, 404, { ok: false, error: 'no live agent for this session' })
    return undefined
  }
  return { agent, sessionId }
}

/**
 * Build the apply handler: write the recommendation held for one session.
 * @param {RouteDeps} deps - the collaborators.
 * @returns {Function} the Node request handler.
 */
export function applyRoute({ router, findAgent }) {
  return postRoute(async (body, res) => {
    const resolved = resolveAgent(findAgent, body, res)
    if (resolved === undefined) return

    const decision = router.recommendationOf(resolved.sessionId)
    if (decision === undefined) {
      return sendJson(res, 409, { ok: false, error: 'no recommendation to apply' })
    }
    sendJson(res, 200, { ok: true, applied: router.apply(resolved.agent, decision) })
  })
}

/**
 * Build the mode handler: persist the user's off / recommend / auto choice.
 * @param {RouteDeps} deps - the collaborators.
 * @returns {Function} the Node request handler.
 */
export function modeRoute({ readConfig, saveMode }) {
  return postRoute(async (body, res) => {
    const result = await saveMode(body?.mode)

    // The editor writes the profile file; the live Config reference this
    // process holds is only refreshed by a later settings notification. Reading
    // it back immediately would report the OLD value after a successful save,
    // so the accepted mode is reported instead of a stale read.
    sendJson(res, result.ok ? 200 : 400, {
      ok: result.ok,
      mode: result.ok ? result.mode : readConfig().mode,
      ...result.ok ? {} : { error: result.error },
    })
  })
}

/**
 * Build the draft handler: make the model able to read an image the user just
 * attached, before Send can be refused.
 *
 * The Host rejects an image prompt on a model that declares no image input
 * during admission (`MODEL_DOES_NOT_SUPPORT_IMAGES`), and that check runs
 * before the message reaches the inbox. Reacting to the admitted message is
 * therefore always too late; this endpoint is what the Client calls while the
 * image is still a draft.
 *
 * @param {RouteDeps} deps - the collaborators.
 * @returns {Function} the Node request handler.
 */
export function draftRoute({ router, findAgent, log }) {
  return postRoute(async (body, res) => {
    const resolved = resolveAgent(findAgent, body, res)
    if (resolved === undefined) return
    const { agent } = resolved

    const decision = await router.forImageDraft(agent)
    if (decision === undefined) {
      log?.('draft: no decision (mode may be off)')
      return sendJson(res, 200, { ok: true, switched: false, reason: 'no-change' })
    }
    if (!decision.applicable) {
      log?.(`draft: image needs a seeing model but none is available (${decision.reason})`)
      return sendJson(res, 200, { ok: true, switched: false, reason: decision.reason })
    }
    const before = agent.model.current()
    const switched = router.apply(agent, decision)
    const after = agent.model.current()
    if (switched) {
      log?.(`draft: switched ${before?.provider}/${before?.model} → ${String(after?.provider)}/${String(after?.model)} (${decision.reason})`)
    }
    sendJson(res, 200, {
      ok: true,
      switched,
      ...switched ? { model: decision.route?.model ?? '' } : {},
      reason: decision.reason,
    })
  })
}
function isCrossSite(req) {
  const origin = req.headers?.origin
  if (typeof origin !== 'string' || origin.length === 0) return false
  try {
    return new URL(origin).host !== req.headers?.host
  } catch {
    return true
  }
}

/**
 * Read and parse a small JSON request body.
 * @param {object} req - the Node request.
 * @returns {Promise<unknown>} the parsed body, or undefined.
 */
async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (chunks.length === 0) return undefined
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * Write a JSON response.
 * @param {object} res - the Node response.
 * @param {number} status - the HTTP status.
 * @param {unknown} body - the JSON body.
 */
function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}