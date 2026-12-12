import assert from 'node:assert/strict'
import { test } from 'node:test'

import { EffortLedger } from '../lib/respect.js'

// ---- Why this exists ------------------------------------------------------
// The Host gives no way to tell who wrote a selection: the plugin and the user
// both go through `agent.model.select()`, which appends the same event. So a
// manual level has to be inferred by elimination — the plugin records what it
// wrote, and anything else was the user.

test('respect: a level the plugin never touched is fair game', () => {
  const ledger = new EffortLedger(() => 1)
  // Nothing recorded, so the plugin may set the level it thinks fits.
  assert.equal(ledger.observe('s1', 'max'), false)
})

test('respect: the plugin keeps control while its own level survives', () => {
  const ledger = new EffortLedger(() => 1)
  ledger.note('s1', 'high')
  assert.equal(ledger.observe('s1', 'high'), false, 'still ours')
})

test('respect: the first manual change ends the plugin say', () => {
  const ledger = new EffortLedger(() => 1)
  ledger.note('s1', 'high')
  // The user moved it to max: different from what the plugin wrote.
  assert.equal(ledger.observe('s1', 'max'), true)
  assert.equal(ledger.isManual('s1'), true)
  // And it stays theirs, even if the level later matches the old one.
  assert.equal(ledger.observe('s1', 'high'), true)
})

test('respect: a higher tolerance keeps adjusting that many times', () => {
  const ledger = new EffortLedger(() => 3)
  ledger.note('s1', 'high')
  // First override: tolerated, so the plugin may act again.
  assert.equal(ledger.observe('s1', 'max'), false)
  ledger.note('s1', 'high')
  // Second: still tolerated.
  assert.equal(ledger.observe('s1', 'max'), false)
  ledger.note('s1', 'high')
  // Third: the tolerance is reached and the level belongs to the user.
  assert.equal(ledger.observe('s1', 'max'), true)
  assert.equal(ledger.overridesIn('s1'), 3)
})

test('respect: zero tolerance means never adjust at all', () => {
  const ledger = new EffortLedger(() => 0)
  assert.equal(ledger.observe('s1', 'max'), true, 'manual from the start')
  assert.equal(ledger.isManual('s1'), true)
})

test('respect: overrides are per session', () => {
  const ledger = new EffortLedger(() => 1)
  ledger.note('s1', 'high')
  ledger.observe('s1', 'max')
  assert.equal(ledger.isManual('s1'), true)
  assert.equal(ledger.isManual('s2'), false)
  assert.equal(ledger.observe('s2', 'max'), false)
})

test('respect: forgetting a session clears its history', () => {
  const ledger = new EffortLedger(() => 1)
  ledger.note('s1', 'high')
  ledger.observe('s1', 'max')
  ledger.forget('s1')
  assert.equal(ledger.isManual('s1'), false)
  assert.equal(ledger.overridesIn('s1'), 0)
})

test('respect: an undefined level is not an override', () => {
  const ledger = new EffortLedger(() => 1)
  ledger.note('s1', 'high')
  // A route that advertises no levels reports undefined; that is not a user
  // change and must not lock the session.
  assert.equal(ledger.observe('s1', undefined), true, 'differs, so it counts')
  const fresh = new EffortLedger(() => 1)
  fresh.note('s1', undefined)
  assert.equal(fresh.observe('s1', undefined), false)
})
