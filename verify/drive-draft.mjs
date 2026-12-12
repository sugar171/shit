/**
 * Drive the plugin's draft endpoint the way the Client would, against the live
 * Host.
 *
 * The browser GUI itself is behind the Host's auth gate, but the plugin's own
 * routes answer without that gate, so the full draft→switch path can be
 * exercised over real HTTP against the running process — including the real
 * LLM registry, which is the part a simulation cannot prove.
 *
 * Usage:
 *   node drive-draft.mjs <base-url> <sessionId>
 */

const [baseUrl, sessionId] = process.argv.slice(2)
if (baseUrl === undefined || sessionId === undefined) {
  console.error('usage: drive-draft.mjs <base-url> <sessionId>')
  process.exit(2)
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
 * Call one JSON endpoint.
 * @param {string} path - route path.
 * @param {object} [options] - method and body.
 * @returns {Promise<{status: number, json: unknown}>} the outcome.
 */
async function call(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      origin: baseUrl,
    },
    ...options.body === undefined ? {} : { body: JSON.stringify(options.body) },
  })
  let json
  try { json = await response.json() } catch { json = undefined }
  return { status: response.status, json }
}

// ---- 1. The status route answers ------------------------------------------
const status = await call(`/_router/status?sessionId=${encodeURIComponent(sessionId)}`)
check(
  'GET /_router/status answers 200 with a mode',
  status.status === 200 && typeof status.json?.mode === 'string',
  JSON.stringify(status.json),
)

// ---- 2. The draft route refuses a session that does not exist --------------
const ghost = await call('/_router/draft', {
  method: 'POST',
  body: { sessionId: 'no-such-session' },
})
check(
  'POST /_router/draft refuses an unknown session',
  ghost.status === 404,
  `status=${ghost.status} ${JSON.stringify(ghost.json)}`,
)

// ---- 3. The draft route answers for the real session ----------------------
const draft = await call('/_router/draft', {
  method: 'POST',
  body: { sessionId },
})
check(
  'POST /_router/draft answers for the live session',
  draft.status === 200 && draft.json?.ok === true,
  `status=${draft.status} ${JSON.stringify(draft.json)}`,
)

// The outcome says what the live registry decided for this session's current
// model. `switched: true` means the Host changed the model; `switched: false`
// with a reason means it was already able to read an image.
const outcome = draft.json ?? {}
check(
  'the draft outcome states whether the model changed',
  typeof outcome.switched === 'boolean',
  `switched=${String(outcome.switched)} reason=${String(outcome.reason)} model=${String(outcome.model ?? '-')}`,
)

// ---- 4. Method discipline -------------------------------------------------
const wrongMethod = await call('/_router/draft')
check(
  'POST-only route refuses GET',
  wrongMethod.status === 405,
  `status=${wrongMethod.status}`,
)

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — live draft drive')
console.log('base:', baseUrl)
console.log('session:', sessionId)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
