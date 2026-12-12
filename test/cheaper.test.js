import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CostHintLedger, cheaperAlternative } from '../lib/cheaper.js'

/** Build one route record. */
function route(overrides) {
  return {
    provider: 'p',
    model: 'm',
    name: 'M',
    vision: true,
    visionKnown: true,
    visionSource: 'adapter',
    contextWindow: 1_000_000,
    efforts: ['low', 'high'],
    defaultEffort: 'low',
    cost: undefined,
    ...overrides,
  }
}

// ---- Which alternative qualifies -----------------------------------------
test('cheaper: a strictly cheaper, no-worse model is suggested', () => {
  const hint = cheaperAlternative(
    route({ model: 'kimi-k3-1', cost: 1.62 }),
    [
      route({ model: 'kimi-k3-1', cost: 1.62 }),
      route({ model: 'minimax', cost: 0.08 }),
    ],
  )
  assert.equal(hint?.model, 'minimax')
  assert.equal(hint?.saved, 20.3)
})

test('cheaper: an unpriced current model produces no suggestion', () => {
  // Nothing to compare against, so nothing to say.
  const hint = cheaperAlternative(
    route({ model: 'current', cost: undefined }),
    [route({ model: 'other', cost: 0.08 })],
  )
  assert.equal(hint, undefined)
})

test('cheaper: a model with fewer reasoning levels is not a saving', () => {
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 1.0, efforts: ['low', 'high', 'max'] }),
    [route({ model: 'weak', cost: 0.08, efforts: ['low'] })],
  )
  assert.equal(hint, undefined, 'a capability drop is a downgrade, not a saving')
})

test('cheaper: a model with a smaller context is not a saving', () => {
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 1.0, contextWindow: 1_000_000 }),
    [route({ model: 'narrow', cost: 0.08, contextWindow: 128_000 })],
  )
  assert.equal(hint, undefined)
})

test('cheaper: a model without vision is not a saving', () => {
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 1.0, vision: true }),
    [route({ model: 'blind', cost: 0.08, vision: false })],
  )
  assert.equal(hint, undefined)
})

test('cheaper: a pricier model is never suggested', () => {
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 0.08 }),
    [route({ model: 'pricey', cost: 1.62 })],
  )
  assert.equal(hint, undefined)
})

test('cheaper: the cheapest qualifying model wins', () => {
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 1.0 }),
    [
      route({ model: 'mid', cost: 0.5 }),
      route({ model: 'cheap', cost: 0.08 }),
      route({ model: 'cheaper', cost: 0.03 }),
    ],
  )
  assert.equal(hint?.model, 'cheaper')
})

test('cheaper: at equal price the model with more reasoning levels wins', () => {
  // Saving money is the point, but not at the cost of a weaker model: among
  // equally cheap options the stronger one is simply better.
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 1.62, efforts: ['low', 'high'] }),
    [
      route({ model: 'three-levels', cost: 0.08, efforts: ['low', 'high', 'max'] }),
      route({ model: 'five-levels', cost: 0.08, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }),
    ],
  )
  assert.equal(hint?.model, 'five-levels')
})

test('cheaper: at equal price and levels the wider context wins', () => {
  const hint = cheaperAlternative(
    route({ model: 'current', cost: 1.0 }),
    [
      route({ model: 'narrow', cost: 0.08, contextWindow: 200_000 }),
      route({ model: 'wide', cost: 0.08, contextWindow: 1_000_000 }),
    ],
  )
  assert.equal(hint?.model, 'wide')
})

// ---- The ledger: try once, respect the answer ----------------------------
test('ledger: the default budget allows exactly one attempt', () => {
  const ledger = new CostHintLedger(() => 1)
  assert.equal(ledger.allowed('s1'), true)
  ledger.attempt('s1')
  assert.equal(ledger.allowed('s1'), false, 'a second suggestion would be nagging')
})

test('ledger: a budget of zero disables the hint', () => {
  const ledger = new CostHintLedger(() => 0)
  assert.equal(ledger.allowed('s1'), false)
})

test('ledger: a larger budget allows that many attempts', () => {
  const ledger = new CostHintLedger(() => 3)
  ledger.attempt('s1')
  ledger.attempt('s1')
  assert.equal(ledger.allowed('s1'), true)
  ledger.attempt('s1')
  assert.equal(ledger.allowed('s1'), false)
  assert.equal(ledger.usedBy('s1'), 3)
})

test('ledger: moving back to the hinted-off model refuses for good', () => {
  // This is the user's verdict, not an oversight: stop for the session even
  // though budget remains.
  const ledger = new CostHintLedger(() => 5)
  ledger.attempt('s1')
  ledger.refuse('s1')
  assert.equal(ledger.allowed('s1'), false)
  assert.equal(ledger.refusedBy('s1'), true)
})

test('ledger: refusal is per session', () => {
  const ledger = new CostHintLedger(() => 1)
  ledger.refuse('s1')
  assert.equal(ledger.allowed('s2'), true)
})

test('ledger: forgetting a session clears both records', () => {
  const ledger = new CostHintLedger(() => 1)
  ledger.attempt('s1')
  ledger.refuse('s1')
  ledger.forget('s1')
  assert.equal(ledger.allowed('s1'), true)
  assert.equal(ledger.usedBy('s1'), 0)
})

test('ledger: an empty session id is never eligible', () => {
  const ledger = new CostHintLedger(() => 1)
  assert.equal(ledger.allowed(''), false)
  assert.equal(ledger.allowed(undefined), false)
})
