/**
 * Drive the plugin's real HTTP route handlers without a listening socket.
 *
 * Ordinary browser access is disabled in this Desktop installation
 * (`browserAccess: false` in the shell preferences), so the routes cannot be
 * reached over the network from this harness. `lib/http.js` exports the handler
 * factories with no third-party imports, so they are exercised directly with
 * synthetic Node request/response pairs.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> verify-routes.mjs <plugin-dir>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: verify-routes.mjs <plugin-dir>')
  process.exit(2)
}

/** Import one plugin module by path segment. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

const results = []

/**
 * Record one check.
 * @param {string} name - what was checked.
 * @param {boolean} passed - whether it held.
 * @param {string} [detail] - evidence.
 */
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
}

/**
 * A readable request carrying an optional JSON body.
 * @param {{method?: string, url?: string, body?: unknown, headers?: object}} options - request shape.
 * @returns {object} the request stream.
 */
function makeRequest({ method = 'GET', url = '/', body, headers = {} } = {}) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  stream.method = method
  stream.url = url
  stream.headers = { host: '127.0.0.1:53588', ...headers }
  return stream
}

/**
 * A response capturing its status, headers, and body.
 * @returns {object} the response with its capture record.
 */
function makeResponse() {
  const captured = { status: 0, headers: {}, body: '' }
  return {
    captured,
    writeHead(status, headers) { captured.status = status; captured.headers = headers ?? {} },
    end(text) { captured.body = text ?? '' },
  }
}

/**
 * Invoke one handler and read its outcome.
 * @param {Function} handler - the route handler.
 * @param {object} options - request options.
 * @returns {Promise<{status: number, json: unknown}>} the outcome.
 */
async function call(handler, options) {
  const response = makeResponse()
  await handler(makeRequest(options), response)
  let json
  try { json = JSON.parse(response.captured.body) } catch { json = undefined }
  return { status: response.captured.status, json }
}

const { applyRoute, draftRoute, modeRoute, statusRoute, toWire } = await load('lib', 'http.js')
const { Router } = await load('lib', 'router.js')
const { readConfig } = await load('lib', 'values.js')

// ---- A simulated registry and agent ---------------------------------------
const llm = {
  listProviders: () => [{ id: 'workbuddy', name: 'WorkBuddy' }],
  listModels: async () => [
    { provider: 'workbuddy', id: 'hy4flash-free', name: 'hy4flash-free' },
    { provider: 'workbuddy', id: 'vision-pro', name: 'vision-pro' },
  ],
  resolveModelInfo: async (provider, model) => ({
    provider,
    id: model,
    name: model,
    inputModalities: model === 'vision-pro' ? ['text', 'image'] : ['text'],
    context: { contextWindow: 128_000 },
    reasoning: {
      efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }],
      defaultEffort: 'low',
    },
  }),
}

/**
 * A fake agent whose selection is readable and writable.
 * @param {object} start - the initial selection.
 * @returns {object} the agent plus its write log.
 */
function makeAgent(start) {
  const written = []
  let selection = { ...start }
  return {
    written,
    agent: {
      session: { id: 'route-session', header: { id: 'route-session' } },
      model: {
        current: () => ({ ...selection }),
        select: (next) => { written.push(next); selection = { ...next } },
      },
    },
  }
}

const { agent, written } = makeAgent({
  provider: 'workbuddy', model: 'hy4flash-free', reasoningEffort: 'high',
})

const configValues = {
  mode: 'recommend', allowCrossProvider: false, includeSubagents: false,
}
const readConfigNow = () => readConfig(configValues)

let savedMode
const deps = {
  router: new Router(llm, readConfigNow, { warn: () => {} }),
  readConfig: readConfigNow,
  findAgent: sessionId => (sessionId === 'route-session' ? agent : undefined),
  saveMode: async (mode) => {
    if (mode !== 'off' && mode !== 'recommend' && mode !== 'auto') {
      return { ok: false, error: `Unknown mode "${String(mode)}". Use off, recommend, or auto.` }
    }
    savedMode = mode
    return { ok: true, mode }
  },
}

// Seed a recommendation for the session.
const decision = await deps.router.evaluate(agent, {
  source: { kind: 'user' },
  content: [{ type: 'image', attachment: {} }],
})
deps.router.remember('route-session', decision)

// ---- Status route ----------------------------------------------------------
const status = statusRoute(deps)

const ok = await call(status, { url: '/_router/status?sessionId=route-session' })
check(
  'GET /_router/status answers the mode and the recommendation',
  ok.status === 200 && ok.json?.ok === true && ok.json?.mode === 'recommend'
    && ok.json?.recommendation?.need === 'image'
    && ok.json?.recommendation?.target?.model === 'vision-pro',
  JSON.stringify(ok.json?.recommendation ?? null),
)

const unknown = await call(status, { url: '/_router/status?sessionId=unknown' })
check(
  'GET /_router/status answers null for an unknown session',
  unknown.status === 200 && unknown.json?.recommendation === null,
  JSON.stringify(unknown.json),
)

const statusWrongMethod = await call(status, { method: 'POST', url: '/_router/status' })
check(
  'GET-only route refuses another method',
  statusWrongMethod.status === 405,
  `status=${statusWrongMethod.status}`,
)

// ---- Apply route -----------------------------------------------------------
const apply = applyRoute(deps)

const noSession = await call(apply, { method: 'POST', url: '/_router/apply', body: { sessionId: 'nope' } })
check(
  'POST /_router/apply without a live session answers 404',
  noSession.status === 404,
  JSON.stringify(noSession.json),
)

const crossSite = await call(apply, {
  method: 'POST', url: '/_router/apply', body: { sessionId: 'route-session' },
  headers: { origin: 'http://evil.example' },
})
check(
  'POST /_router/apply refuses a cross-site origin',
  crossSite.status === 403,
  JSON.stringify(crossSite.json),
)

const applied = await call(apply, {
  method: 'POST', url: '/_router/apply', body: { sessionId: 'route-session' },
})
check(
  'POST /_router/apply writes the recommended selection',
  applied.status === 200 && applied.json?.applied === true
    && written.at(-1)?.model === 'vision-pro',
  JSON.stringify(written.at(-1) ?? null),
)

const again = await call(apply, {
  method: 'POST', url: '/_router/apply', body: { sessionId: 'route-session' },
})
check(
  'POST /_router/apply is idempotent',
  again.status === 200 && again.json?.applied === false,
  JSON.stringify(again.json),
)

const applyWrongMethod = await call(apply, { method: 'GET', url: '/_router/apply' })
check(
  'POST-only route refuses another method',
  applyWrongMethod.status === 405,
  `status=${applyWrongMethod.status}`,
)

// ---- Mode route ------------------------------------------------------------
const mode = modeRoute(deps)

const invalid = await call(mode, { method: 'POST', url: '/_router/mode', body: { mode: 'aggressive' } })
check(
  'POST /_router/mode rejects an unknown mode',
  invalid.status === 400 && invalid.json?.ok === false && typeof invalid.json?.error === 'string',
  JSON.stringify(invalid.json),
)

const valid = await call(mode, { method: 'POST', url: '/_router/mode', body: { mode: 'auto' } })
check(
  'POST /_router/mode persists a valid mode and reports it back',
  valid.status === 200 && valid.json?.ok === true && valid.json?.mode === 'auto' && savedMode === 'auto',
  JSON.stringify(valid.json),
)

// ---- Draft route: the one that runs before Send ----------------------------
// This is the endpoint that prevents the Host's own image refusal. It must
// switch a blind model the moment an image reaches the draft.
const { agent: draftAgent, written: draftWrites } = makeAgent({
  provider: 'workbuddy', model: 'hy4flash-free', reasoningEffort: 'high',
})
const draftDeps = {
  ...deps,
  findAgent: sessionId => (sessionId === 'draft-session' ? draftAgent : undefined),
}
const draft = draftRoute(draftDeps)

const draftNoSession = await call(draft, { method: 'POST', url: '/_router/draft', body: { sessionId: 'nope' } })
check(
  'POST /_router/draft without a live session answers 404',
  draftNoSession.status === 404,
  JSON.stringify(draftNoSession.json),
)

const draftCrossSite = await call(draft, {
  method: 'POST', url: '/_router/draft', body: { sessionId: 'draft-session' },
  headers: { origin: 'http://evil.example' },
})
check(
  'POST /_router/draft refuses a cross-site origin',
  draftCrossSite.status === 403,
  JSON.stringify(draftCrossSite.json),
)

const draftApplied = await call(draft, {
  method: 'POST', url: '/_router/draft', body: { sessionId: 'draft-session' },
})
check(
  'POST /_router/draft switches a blind model to one that reads images',
  draftApplied.status === 200
    && draftApplied.json?.switched === true
    && draftWrites.at(-1)?.model === 'vision-pro',
  JSON.stringify(draftWrites.at(-1) ?? null),
)

const draftAgain = await call(draft, {
  method: 'POST', url: '/_router/draft', body: { sessionId: 'draft-session' },
})
check(
  'POST /_router/draft is a no-op once the model can see',
  draftAgain.status === 200 && draftAgain.json?.switched === false,
  JSON.stringify(draftAgain.json),
)

// ---- Wire shape ------------------------------------------------------------
const wire = toWire(decision, agent.model.current())
check(
  'the wire shape carries no route internals',
  wire.target !== null
    && Object.keys(wire.target).sort().join(',') === 'model,name,provider,reasoningEffort',
  JSON.stringify(wire.target),
)

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — HTTP route verification')
console.log('plugin:', pluginDir)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)