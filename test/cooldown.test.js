import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CooldownLedger, DEFAULT_COOLDOWN_MS, MIN_COOLDOWN_MS, exhaustionOf, withoutCooling } from '../lib/cooldown.js'

/**
 * Build an error shaped like the Host's `LlmError`.
 * @param {string} code - the failure code.
 * @param {object} [extra] - extra failure fields.
 * @returns {Error} the error.
 */
function llmError(code, extra = {}) {
  const error = new Error(`failure ${code}`)
  error.name = 'LlmError'
  error.failure = { message: `failure ${code}`, code, ...extra }
  return error
}

/** A route record for filtering tests. */
function route(provider, model) {
  return { provider, model, vision: true, efforts: ['low'], contextWindow: 1000, cost: undefined, traits: undefined }
}

// ---- Reading the evidence ------------------------------------------------
test('cooldown: the Host own rate-limit and quota codes are exhaustion', () => {
  assert.notEqual(exhaustionOf(llmError('RATE_LIMIT')), undefined)
  assert.notEqual(exhaustionOf(llmError('QUOTA')), undefined)
})

test('cooldown: an ordinary failure is not exhaustion', () => {
  for (const code of ['SERVER', 'TIMEOUT', 'INVALID_REQUEST', 'UNKNOWN', 'AUTH']) {
    assert.equal(exhaustionOf(llmError(code)), undefined, `${code} is not exhaustion`)
  }
})

test('cooldown: a bare 429 status is exhaustion even without a code', () => {
  const error = new Error('too many requests')
  error.status = 429
  assert.notEqual(exhaustionOf(error), undefined)
})

test('cooldown: a non-error value is ignored', () => {
  for (const value of [undefined, null, 'boom', 42, {}]) {
    assert.equal(exhaustionOf(value), undefined)
  }
})

// ---- Scope: model vs provider -------------------------------------------
// RATE_LIMIT is a per-model cap (TPM on one model says nothing about its
// siblings). QUOTA is a per-account cap (one balance behind every model).

test('cooldown: RATE_LIMIT cools only the exact model, not its siblings', () => {
  let clock = 1_000
  const ledger = new CooldownLedger(() => 60_000, () => clock)
  assert.equal(ledger.isCooling('wb', 'model-a'), false)

  assert.equal(ledger.record('wb', 'model-a', llmError('RATE_LIMIT')), true)
  assert.equal(ledger.isCooling('wb', 'model-a'), true, 'the failed model cools')
  assert.equal(ledger.isCooling('wb', 'model-b'), false, 'a sibling still works')
})

test('cooldown: QUOTA cools every model behind the provider', () => {
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  ledger.record('wb', 'model-a', llmError('QUOTA'))
  assert.equal(ledger.isCooling('wb', 'model-a'), true)
  assert.equal(ledger.isCooling('wb', 'model-b'), true, 'the whole account cools')
  assert.equal(ledger.isCooling('bailian', 'model-c'), false)
})

test('cooldown: a short Retry-After is floored, not taken literally', () => {
  // A provider saying "wait 2s" is describing its backoff, not a safe window
  // for the next prompt. The floor keeps the next message off the same wall.
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  ledger.record('wb', 'm', llmError('RATE_LIMIT', { providerRetryAfterMs: 2_000 }))
  assert.ok(ledger.remainingMs('wb', 'm') >= MIN_COOLDOWN_MS)
})

test('cooldown: a longer Retry-After is still respected', () => {
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  ledger.record('wb', 'm', llmError('RATE_LIMIT', { providerRetryAfterMs: 30_000 }))
  assert.equal(ledger.remainingMs('wb', 'm') <= 30_000, true)
})

test('cooldown: the longest of two reports wins', () => {
  let clock = 1_000
  const ledger = new CooldownLedger(() => 60_000, () => clock)
  ledger.record('wb', 'm', llmError('RATE_LIMIT', { providerRetryAfterMs: 30_000 }))
  const first = ledger.remainingMs('wb', 'm')

  ledger.record('wb', 'm', llmError('RATE_LIMIT', { providerRetryAfterMs: 12_000 }))
  assert.ok(ledger.remainingMs('wb', 'm') >= first - 1, 'a shorter report does not cut it short')

  ledger.record('wb', 'm', llmError('QUOTA', { providerRetryAfterMs: 120_000 }))
  assert.ok(ledger.remainingMs('wb', 'm') > first, 'a longer report extends it')
})

test('cooldown: a route recovers on its own after the window', () => {
  let clock = 1_000
  const ledger = new CooldownLedger(() => 60_000, () => clock)
  ledger.record('wb', 'm', llmError('RATE_LIMIT'))
  assert.equal(ledger.isCooling('wb', 'm'), true)

  clock += 61_000
  assert.equal(ledger.isCooling('wb', 'm'), false, 'no restart needed')
  assert.equal(ledger.remainingMs('wb', 'm'), 0)
})

test('cooldown: clear drops every record', () => {
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  ledger.record('wb', 'm', llmError('RATE_LIMIT'))
  ledger.record('bailian', 'n', llmError('QUOTA'))
  assert.equal(ledger.cooling().length, 2)
  ledger.clear()
  assert.equal(ledger.cooling().length, 0)
})

// ---- Filtering -----------------------------------------------------------
test('cooldown: routes from a cooling model are dropped, siblings stay', () => {
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  ledger.record('wb', 'a', llmError('RATE_LIMIT'))
  const routes = [route('wb', 'a'), route('wb', 'b'), route('bailian', 'c')]
  const usable = withoutCooling(routes, ledger)
  assert.deepEqual(usable.map(r => `${r.provider}/${r.model}`), ['wb/b', 'bailian/c'])
})

test('cooldown: when every route is cooling the list is unchanged', () => {
  // An empty candidate list would make routing give up; a failed route can at
  // least surface the real error, so it remains as the fallback.
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  ledger.record('wb', 'a', llmError('QUOTA'))
  const routes = [route('wb', 'a'), route('wb', 'b')]
  assert.equal(withoutCooling(routes, ledger).length, 2)
})

test('cooldown: with nothing cooling the list passes through', () => {
  const ledger = new CooldownLedger(() => 60_000, () => 1_000)
  const routes = [route('wb', 'a'), route('bailian', 'b')]
  assert.equal(withoutCooling(routes, ledger).length, 2)
})

test('cooldown: an empty input stays empty', () => {
  const ledger = new CooldownLedger()
  assert.deepEqual(withoutCooling([], ledger), [])
})

test('cooldown: the default window is longer than the floor', () => {
  assert.ok(DEFAULT_COOLDOWN_MS >= MIN_COOLDOWN_MS)
})
