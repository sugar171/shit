/**
 * Prove the failover path end to end.
 *
 * Simulates what happens after a model call fails: the Host records the failure,
 * prepares a list of alternatives, and the status route hands that list to the
 * UI. The UI then offers it above the composer; nothing is switched until the
 * user clicks one of the options.
 *
 * Usage:
 *   node verify-failover.mjs <plugin-dir> <base-url> <sessionId>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, baseUrl, sessionId] = process.argv.slice(2)
if (pluginDir === undefined || baseUrl === undefined || sessionId === undefined) {
  console.error('usage: verify-failover.mjs <plugin-dir> <base-url> <sessionId>')
  process.exit(2)
}

const results = []
/** Record a check. */
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
}

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

const { AvailabilityLedger, FailoverLedger, rankByAvailability, annotateAvailability } = await load('lib', 'availability.js')

// ---- The ledger -----------------------------------------------------------
const availability = new AvailabilityLedger()
availability.succeeded('workbuddy', 'good-model')

const failover = new FailoverLedger()
const suggestion = failover.suggest(
  sessionId,
  { provider: 'bailian', model: 'bad-model' },
  '400 api key invalid',
  annotateAvailability(
    rankByAvailability([
      { provider: 'bailian', model: 'bad-model', name: 'Bad' },
      { provider: 'workbuddy', model: 'good-model', name: 'Good' },
      { provider: 'bailian', model: 'unseen-model', name: 'Unseen' },
    ], availability),
    availability,
  ),
  availability,
)

check(
  'a failed call produces a suggestion instead of an automatic switch',
  suggestion !== undefined && suggestion.alternatives.length > 0,
  `${suggestion?.alternatives.length ?? 0} alternatives`,
)

check(
  'the failed model is excluded from the alternatives',
  suggestion?.alternatives.every(option => option.model !== 'bad-model') === true,
  suggestion?.alternatives.map(option => option.model).join(', '),
)

check(
  'a previously successful model is marked verified',
  suggestion?.alternatives.find(option => option.model === 'good-model')?.verified === true,
  'verified=true',
)

check(
  'a never-called model is marked unverified, but still offered',
  suggestion?.alternatives.find(option => option.model === 'unseen-model')?.verified === false,
  'offered with verified=false',
)

// ---- The HTTP surface -----------------------------------------------------
const status = await fetch(`${baseUrl}/_router/status?sessionId=${encodeURIComponent(sessionId)}`, {
  headers: { origin: baseUrl },
}).then(response => response.json())

check(
  'the status route carries the failover field',
  Object.prototype.hasOwnProperty.call(status, 'failover'),
  `keys: ${Object.keys(status).join(', ')}`,
)

// The switch route must exist, but a missing session must not be treated as a
// successful switch — that would be a silent no-op wearing a success response.
const switchResponse = await fetch(`${baseUrl}/_router/switch`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: baseUrl },
  body: JSON.stringify({ sessionId: 'no-such-session', provider: 'p', model: 'm' }),
})
const switchBody = await switchResponse.json()
check(
  'the switch route exists and refuses an unknown session',
  switchBody?.ok === false && /no live agent/.test(switchBody?.error ?? ''),
  `${switchResponse.status} ${JSON.stringify(switchBody)}`,
)

// ---- Report ---------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — failover verification')
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
