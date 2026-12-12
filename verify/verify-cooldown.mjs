/**
 * Prove the cooldown path routes around a provider that refused.
 *
 * The scenario this covers is the one a user actually hits: their WB quota runs
 * out mid-session, every further request to it fails, and they want the next
 * prompt to go somewhere that still works — without restarting DSH.
 *
 * The Host reports the failure as an `LlmError` carrying its own provider-neutral
 * code, so this check feeds exactly that shape into the plugin's ledger and then
 * asks the router what it would choose.
 *
 * Usage:
 *   node verify-cooldown.mjs <plugin-dir> <base-url>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, baseUrl] = process.argv.slice(2)
if (pluginDir === undefined || baseUrl === undefined) {
  console.error('usage: verify-cooldown.mjs <plugin-dir> <base-url>')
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

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

const { CooldownLedger, withoutCooling, exhaustionOf } = await load('lib', 'cooldown.js')
const { decide, REASON } = await load('lib', 'decide.js')

// ---- The deployment's real table ----------------------------------------
const report = await fetch(`${baseUrl}/_router/models`, { headers: { origin: baseUrl } })
  .then(response => response.json())
const routes = (report.models ?? []).map(row => ({
  provider: row.provider,
  model: row.model,
  name: row.name,
  vision: row.vision,
  visionKnown: row.visionKnown,
  visionSource: row.visionSource,
  contextWindow: row.contextWindow,
  efforts: row.efforts,
  defaultEffort: row.efforts[0],
  cost: undefined,
  traits: undefined,
}))

const providers = [...new Set(routes.map(route => route.provider))]
check(
  'the deployment has more than one provider to fail over between',
  providers.length > 1,
  providers.join(', '),
)

// ---- Feed it a real-shaped failure --------------------------------------
/**
 * Build an error shaped like the Host's LlmError.
 * @param {string} code - the failure code.
 * @returns {Error} the error.
 */
function llmError(code) {
  const error = new Error(`429: upstream refused (${code})`)
  error.name = 'LlmError'
  error.failure = { message: error.message, code, status: 429 }
  return error
}

check(
  'a RATE_LIMIT failure is recognised as exhaustion',
  exhaustionOf(llmError('RATE_LIMIT')) !== undefined,
  'code=RATE_LIMIT',
)
check(
  'a QUOTA failure is recognised as exhaustion',
  exhaustionOf(llmError('QUOTA')) !== undefined,
  'code=QUOTA',
)
check(
  'an ordinary failure is not exhaustion',
  exhaustionOf(llmError('SERVER')) === undefined,
  'code=SERVER must not cool a provider',
)

// ---- Cool one provider and check routing moves --------------------------
let clock = 1_000
const ledger = new CooldownLedger(() => 60_000, () => clock)
const dead = providers[0]
const deadModel = report.models.find(route => route.provider === dead)?.model ?? 'm'
ledger.record(dead, deadModel, llmError('RATE_LIMIT'))

check(
  'the refused provider is marked cooling',
  ledger.isCooling(dead, deadModel),
  `${dead}/${deadModel}, ${Math.ceil(ledger.remainingMs(dead, deadModel) / 1000)}s left`,
)

const usable = withoutCooling(routes, ledger)
check(
  'routes from the refused model are dropped',
  usable.length > 0 && usable.every(route => route.provider !== dead || route.model !== deadModel),
  `${routes.length} → ${usable.length} routes`,
)

// The decision: a plain prompt on a dead provider should move to a live one.
const stranding = routes.find(route => route.provider === dead)
const decision = decide({
  need: 'routine',
  current: { provider: dead, model: stranding.model },
  routes: usable,
  policy: { allowCrossProvider: true, forceCrossProvider: true },
  taskType: 'general',
})

check(
  'a routine prompt on a dead provider moves to a working one',
  decision.changed === true
    && decision.route !== undefined
    && decision.route.provider !== dead,
  `→ ${decision.route?.provider ?? '(none)'}/${decision.route?.model ?? '-'} (${decision.reason})`,
)

check(
  'the move is reported as provider unavailable, not as a preference',
  decision.reason === REASON.providerUnavailable,
  decision.reason,
)

// ---- Recovery -----------------------------------------------------------
clock += 61_000
check(
  'the provider comes back on its own when the window passes',
  ledger.isCooling(dead, deadModel) === false,
  'no restart needed',
)

const restored = withoutCooling(routes, ledger)
check(
  'after recovery every route is a candidate again',
  restored.length === routes.length,
  `${restored.length} routes`,
)

// ---- All dead -----------------------------------------------------------
const allDead = new CooldownLedger(() => 60_000, () => 1_000)
for (const provider of providers) allDead.record(provider, llmError('QUOTA'))
check(
  'when every provider is cooling the candidate list is not emptied',
  withoutCooling(routes, allDead).length === routes.length,
  'routing still has a fallback',
)

// ---- Report -------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — cooldown failover')
console.log('')
console.log(`providers: ${providers.join(', ')}`)
console.log(`routes   : ${routes.length}`)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)