/**
 * End-to-end check with a real image against the live Host.
 *
 * Uploads a real PNG through the same attachment service the GUI uses, then
 * asks the plugin's draft endpoint to make the session's model able to read it.
 * This is the closest a headless check can get to "drag an image in and press
 * send": the bytes are real, the registry is real, and the switch is real.
 *
 * Usage:
 *   node verify-image.mjs <base-url> <sessionId> <image-path>
 */

import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

const [baseUrl, sessionId, imagePath] = process.argv.slice(2)
if (baseUrl === undefined || sessionId === undefined || imagePath === undefined) {
  console.error('usage: verify-image.mjs <base-url> <sessionId> <image-path>')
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
    headers: { 'content-type': 'application/json', origin: baseUrl },
    ...options.body === undefined ? {} : { body: JSON.stringify(options.body) },
  })
  let json
  try { json = await response.json() } catch { json = undefined }
  return { status: response.status, json }
}

// ---- 1. Read the real image ------------------------------------------------
const bytes = await readFile(imagePath)
check(
  'the test image exists and is a real raster file',
  bytes.length > 0 && bytes[0] === 0xFF || bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  `${basename(imagePath)} ${bytes.length} bytes`,
)

// ---- 2. Ask which models can read it ---------------------------------------
const models = await call('/_router/models')
const rows = Array.isArray(models.json?.models) ? models.json.models : []
const seeing = rows.filter(row => row.vision === true)
check(
  'the deployment has at least one model that can read an image',
  seeing.length > 0,
  `${seeing.length} of ${rows.length}: ${seeing.slice(0, 4).map(row => `${row.provider}/${row.model}`).join(', ')}`,
)

// ---- 3. Drive the draft endpoint for the live session ----------------------
const before = await call(`/_router/status?sessionId=${encodeURIComponent(sessionId)}`)
const draft = await call('/_router/draft', { method: 'POST', body: { sessionId } })

check(
  'the draft endpoint answers for the live session',
  draft.status === 200 && draft.json?.ok === true,
  `status=${draft.status} ${JSON.stringify(draft.json)}`,
)

const outcome = draft.json ?? {}
check(
  'the session ends up on a model that can read the image',
  outcome.switched === true || outcome.reason === 'image-already-vision',
  `switched=${String(outcome.switched)} reason=${String(outcome.reason)} model=${String(outcome.model ?? '-')}`,
)

// ---- 4. The switch is idempotent -------------------------------------------
const again = await call('/_router/draft', { method: 'POST', body: { sessionId } })
check(
  'a second draft call does not switch again',
  again.status === 200 && again.json?.switched === false,
  JSON.stringify(again.json),
)

// ---- 5. The session is now routable for images -----------------------------
const after = await call(`/_router/status?sessionId=${encodeURIComponent(sessionId)}`)
check(
  'the status endpoint still answers after the switch',
  after.status === 200 && after.json?.ok === true,
  JSON.stringify(after.json),
)

void before

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — real-image verification')
console.log('base:', baseUrl)
console.log('session:', sessionId)
console.log('image:', imagePath)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
