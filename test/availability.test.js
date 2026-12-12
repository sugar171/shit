import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AvailabilityLedger, FailoverLedger, annotateAvailability, rankByAvailability } from '../lib/availability.js'

// ---- Why this exists ------------------------------------------------------
// A model can be listed, priced, and described while still being unusable with
// the user's credentials — `400 api key invalid` is a real example. Discovering
// that on the user's turn is worse than not recommending the model at all. One
// successful token is enough to prove reachability; quality is a different
// question this module does not claim to answer.

test('availability: a route is unverified until it produces a token', () => {
  const ledger = new AvailabilityLedger()
  assert.equal(ledger.isVerified('wb', 'm'), false)
  assert.equal(ledger.succeeded('wb', 'm'), true)
  assert.equal(ledger.isVerified('wb', 'm'), true)
  assert.equal(ledger.get('wb', 'm').successes, 1)
})

test('availability: one success is enough; more only count up', () => {
  const ledger = new AvailabilityLedger()
  ledger.succeeded('wb', 'm')
  ledger.succeeded('wb', 'm')
  assert.equal(ledger.get('wb', 'm').successes, 2)
  assert.equal(ledger.isVerified('wb', 'm'), true)
})

test('availability: a failure alone never verifies a route', () => {
  const ledger = new AvailabilityLedger()
  ledger.failed('wb', 'm', 'AUTH')
  assert.equal(ledger.isVerified('wb', 'm'), false)
  assert.equal(ledger.get('wb', 'm').lastFailureCode, 'AUTH')
})

test('availability: a success clears a stale failure code', () => {
  const ledger = new AvailabilityLedger()
  ledger.failed('wb', 'm', 'RATE_LIMIT')
  ledger.succeeded('wb', 'm')
  assert.equal(ledger.get('wb', 'm').lastFailureCode, undefined,
    'a working route must not keep a stale complaint')
})

test('availability: a failure after a success keeps the verified flag', () => {
  // A transient 429 after a good answer does not make the route unreachable.
  const ledger = new AvailabilityLedger()
  ledger.succeeded('wb', 'm')
  ledger.failed('wb', 'm', 'RATE_LIMIT')
  assert.equal(ledger.isVerified('wb', 'm'), true)
  assert.equal(ledger.get('wb', 'm').lastFailureCode, 'RATE_LIMIT')
})

test('availability: routes are tracked independently', () => {
  const ledger = new AvailabilityLedger()
  ledger.succeeded('wb', 'm')
  assert.equal(ledger.isVerified('bailian', 'm'), false)
  assert.equal(ledger.isVerified('wb', 'other'), false)
})

test('availability: an incomplete key is ignored', () => {
  const ledger = new AvailabilityLedger()
  assert.equal(ledger.succeeded('', 'm'), false)
  assert.equal(ledger.succeeded('wb', ''), false)
  assert.equal(ledger.get('wb', undefined), undefined)
})

test('availability: clear drops all records', () => {
  const ledger = new AvailabilityLedger()
  ledger.succeeded('wb', 'm')
  ledger.clear()
  assert.equal(ledger.isVerified('wb', 'm'), false)
})

// ---- Ordering for the user-facing list ----------------------------------
test('ranking: verified routes come before unverified ones', () => {
  const ledger = new AvailabilityLedger()
  ledger.succeeded('wb', 'bbb')
  const routes = [
    { provider: 'wb', model: 'aaa' },
    { provider: 'wb', model: 'bbb' },
  ]
  assert.equal(rankByAvailability(routes, ledger)[0].model, 'bbb')
})

test('ranking: within one verification group order stays stable', () => {
  const ledger = new AvailabilityLedger()
  const routes = [
    { provider: 'wb', model: 'zzz' },
    { provider: 'wb', model: 'aaa' },
  ]
  assert.deepEqual(rankByAvailability(routes, ledger).map(r => r.model), ['aaa', 'zzz'])
})

test('annotation: every route carries a verified flag for the UI', () => {
  const ledger = new AvailabilityLedger()
  ledger.succeeded('wb', 'm')
  const rows = annotateAvailability([
    { provider: 'wb', model: 'm', name: 'M' },
    { provider: 'wb', model: 'n', name: 'N' },
  ], ledger)
  assert.equal(rows[0].verified, true)
  assert.equal(rows[1].verified, false)
})

// ---- Failover suggestion -------------------------------------------------
test('failover: a failed call prepares a list, excluding the failed route', () => {
  const availability = new AvailabilityLedger()
  availability.succeeded('bailian', 'good')
  const ledger = new FailoverLedger()
  const row = ledger.suggest(
    'session-1',
    { provider: 'bailian', model: 'bad' },
    '400 api key invalid',
    [
      { provider: 'bailian', model: 'bad', name: 'Bad' },
      { provider: 'bailian', model: 'good', name: 'Good' },
    ],
    availability,
  )
  assert.equal(row.alternatives.length, 1)
  assert.equal(row.alternatives[0].model, 'good')
  assert.equal(row.alternatives[0].verified, true)
  assert.equal(ledger.get('session-1'), row)
})

test('failover: the suggestion is capped at five options', () => {
  const availability = new AvailabilityLedger()
  const ledger = new FailoverLedger()
  const many = Array.from({ length: 9 }, (_, index) => ({
    provider: 'wb', model: `m${index}`,
  }))
  const row = ledger.suggest('s', { provider: 'other', model: 'x' }, 'boom', many, availability)
  assert.equal(row.alternatives.length, 5)
})

test('failover: clearing removes the prompt after the user picks', () => {
  const ledger = new FailoverLedger()
  ledger.suggest('s', { provider: 'wb', model: 'bad' }, 'boom', [
    { provider: 'wb', model: 'good' },
  ], new AvailabilityLedger())
  assert.notEqual(ledger.get('s'), undefined)
  ledger.clear('s')
  assert.equal(ledger.get('s'), undefined)
})

test('failover: an empty session id is ignored', () => {
  const ledger = new FailoverLedger()
  assert.equal(ledger.suggest('', { provider: 'wb', model: 'm' }, 'boom', [], new AvailabilityLedger()), undefined)
})
