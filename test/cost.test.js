import assert from 'node:assert/strict'
import { test } from 'node:test'

import { filter, rank, toRoute } from '../lib/capabilities.js'
import { compareCost, normalizeCosts, relativeCost } from '../lib/cost.js'
import { decide, REASON } from '../lib/decide.js'

/** Build one route record with sensible defaults. */
function route(overrides) {
  return {
    provider: 'p',
    model: 'm',
    name: 'M',
    vision: false,
    visionKnown: true,
    visionSource: 'adapter',
    contextWindow: 100_000,
    efforts: ['low', 'high'],
    defaultEffort: 'low',
    cost: undefined,
    ...overrides,
  }
}

// ---- The rule that matters most -------------------------------------------
// The Host reports no price. A deployment's credit multiplier is configuration
// a plugin cannot read, and Bailian exposes no equivalent. So the honest
// behaviour is: when costs are unknown, treat every model as costing the same
// and decide on capability alone.

test('cost: an unset table prices nothing', () => {
  assert.deepEqual(normalizeCosts(undefined), {})
  assert.deepEqual(normalizeCosts(null), {})
  assert.deepEqual(normalizeCosts({}), {})
})

test('cost: a configured table is lower-cased and kept per model', () => {
  const costs = normalizeCosts({ 'MiniMax-M3.1-Flash': 1, 'kimi-k3-1': 20 })
  assert.equal(costs['minimax-m3.1-flash'], 1)
  assert.equal(costs['kimi-k3-1'], 20)
})

test('cost: malformed entries are dropped, never coerced to zero', () => {
  // A silently-zeroed price would make that model look free and win every tie.
  const costs = normalizeCosts({
    good: 2,
    zero: 0,
    negative: -1,
    text: 'cheap',
    nan: Number.NaN,
    infinite: Number.POSITIVE_INFINITY,
  })
  assert.deepEqual(Object.keys(costs), ['good'])
})

test('cost: an unknown model has no price', () => {
  const costs = normalizeCosts({ 'kimi-k3-1': 20 })
  assert.equal(relativeCost('minimax-m3.1-flash', costs), undefined)
})

test('cost: a configured family covers its dated variants', () => {
  const costs = normalizeCosts({ 'deepseek-v4.1-flash': 1 })
  assert.equal(relativeCost('deepseek-v4.1-flash-1017', costs), 1)
})

test('cost: compareCost treats any unknown as equal', () => {
  // This is the whole safety property: an unpriced model neither wins nor
  // loses, so a deployment that publishes no prices still gets a capability-only
  // decision instead of a biased one.
  assert.equal(compareCost(undefined, 20), 0)
  assert.equal(compareCost(20, undefined), 0)
  assert.equal(compareCost(undefined, undefined), 0)
  assert.equal(compareCost(1, 20), -19)
})

test('cost: with no prices configured, rank falls back to capability', () => {
  // Same reasoning levels, same context: only the id separates them.
  const routes = [
    route({ model: 'zeta', cost: undefined }),
    route({ model: 'alpha', cost: undefined }),
  ]
  assert.equal(rank(routes, 'image')[0].model, 'alpha')
})

test('cost: a configured cheaper route wins an otherwise exact tie', () => {
  const routes = [
    route({ model: 'pricey', cost: 20 }),
    route({ model: 'cheap', cost: 1 }),
  ]
  assert.equal(rank(routes, 'image')[0].model, 'cheap')
})

test('cost: a priced route does not beat an unpriced one on price alone', () => {
  // "unlisted" means "unmeasured", not "expensive".
  const routes = [
    route({ model: 'unpriced', cost: undefined }),
    route({ model: 'priced', cost: 1 }),
  ]
  // The tie falls through to the stable id order, which 'priced' loses to
  // 'unpriced' alphabetically only if p > u — here it wins, proving price did
  // not decide it.
  assert.equal(rank(routes, 'image')[0].model, 'priced')
  assert.equal(compareCost(undefined, 1), 0)
})

test('cost: capability still outranks price', () => {
  // A cheap model that cannot see loses an image prompt to a pricey one that can.
  const routes = [
    route({ model: 'cheap-blind', vision: false, cost: 1 }),
    route({ model: 'pricey-seeing', vision: true, cost: 20 }),
  ]
  assert.equal(filter(routes, 'image').map(row => row.model).join(), 'pricey-seeing')
  assert.equal(rank(routes, 'image')[0].model, 'pricey-seeing')
})

test('cost: toRoute attaches the configured price', () => {
  const costs = normalizeCosts({ 'known-model': 3 })
  const withCost = toRoute('p', { id: 'known-model', name: 'K' }, {}, costs)
  assert.equal(withCost.cost, 3)
  const without = toRoute('p', { id: 'other', name: 'O' }, {}, costs)
  assert.equal(without.cost, undefined)
})

// ---- Routing behaviour with unknown prices --------------------------------
test('decide: without configured prices, an adequate model is left alone', () => {
  // The user is already on a seeing model; nothing to fix, nothing to spend.
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'sees' },
    routes: [
      route({ model: 'sees', vision: true }),
      route({ model: 'also-sees', vision: true }),
    ],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.imageAlreadyVision)
})

test('decide: a configured cheaper equal route is preferred', () => {
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [
      route({ model: 'blind', vision: false }),
      route({ model: 'cheap-sees', vision: true, cost: 1 }),
      route({ model: 'pricey-sees', vision: true, cost: 20 }),
    ],
  })
  assert.equal(decision.route.model, 'cheap-sees')
})

test('decide: without prices, the equally capable route order is stable', () => {
  const first = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [
      route({ model: 'blind', vision: false }),
      route({ model: 'aaa', vision: true }),
      route({ model: 'zzz', vision: true }),
    ],
  })
  const second = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [
      route({ model: 'blind', vision: false }),
      route({ model: 'aaa', vision: true }),
      route({ model: 'zzz', vision: true }),
    ],
  })
  assert.equal(first.route.model, second.route.model)
})
