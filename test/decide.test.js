import assert from 'node:assert/strict'
import { test } from 'node:test'

import { filter, rank, readVision, sameRoute, toRoute } from '../lib/capabilities.js'
import { decide, REASON } from '../lib/decide.js'

/**
 * Build one route record.
 * @param {object} overrides - fields to override.
 * @returns {object} the route.
 */
function route(overrides) {
  return {
    provider: 'p',
    model: 'm',
    name: 'M',
    vision: false,
    visionKnown: true,
    contextWindow: 100_000,
    efforts: ['low', 'high'],
    defaultEffort: 'low',
    ...overrides,
  }
}

test('capabilities: an explicit modality list without image is a negative answer', () => {
  const answer = readVision({ inputModalities: ['text'] })
  assert.equal(answer.vision, false)
  assert.equal(answer.visionKnown, true)
  assert.equal(answer.source, 'adapter')
})

test('capabilities: an absent modality list defers to the published table, else stays unknown', () => {
  // A model the table does not list is unknown, not denied.
  const unknown = readVision({}, 'a-model-nobody-published')
  assert.equal(unknown.vision, false)
  assert.equal(unknown.visionKnown, false)
  assert.equal(unknown.source, 'unknown')
})

test('capabilities: image in the list is a positive answer', () => {
  const answer = readVision({ inputModalities: ['text', 'image'] })
  assert.equal(answer.vision, true)
  assert.equal(answer.visionKnown, true)
  assert.equal(answer.source, 'adapter')
})

test('capabilities: toRoute normalizes adapter metadata', () => {
  const built = toRoute('prov', { id: 'mid', name: 'Model' }, {
    inputModalities: ['text', 'image'],
    context: { contextWindow: 200_000 },
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' },
  })
  assert.equal(built.vision, true)
  assert.equal(built.contextWindow, 200_000)
  assert.deepEqual(built.efforts, ['low', 'high'])
  assert.equal(built.defaultEffort, 'low')
})

test('capabilities: a route with no reasoning metadata advertises no efforts', () => {
  assert.deepEqual(toRoute('p', { id: 'm' }, {}).efforts, [])
})

test('capabilities: sameRoute compares provider and model only', () => {
  assert.equal(sameRoute(route({}), route({})), true)
  assert.equal(sameRoute(route({}), route({ model: 'other' })), false)
  assert.equal(sameRoute(undefined, route({})), false)
})

test('capabilities: an image need drops routes that cannot see', () => {
  const routes = [route({ model: 'blind', vision: false }), route({ model: 'seer', vision: true })]
  assert.deepEqual(filter(routes, 'image').map(r => r.model), ['seer'])
})

test('capabilities: rank prefers a seeing route for an image need', () => {
  const routes = [route({ model: 'blind' }), route({ model: 'seer', vision: true })]
  assert.equal(rank(routes, 'image')[0].model, 'seer')
})

test('capabilities: rank prefers the widest window for a long prompt', () => {
  const routes = [route({ model: 'small', contextWindow: 8_000 }), route({ model: 'big', contextWindow: 900_000 })]
  assert.equal(rank(routes, 'long-context')[0].model, 'big')
})

test('capabilities: rank does not mutate its input', () => {
  const routes = [route({ model: 'b' }), route({ model: 'a' })]
  rank(routes, 'routine')
  assert.deepEqual(routes.map(r => r.model), ['b', 'a'])
})

test('decide: 图文需求 on a blind model routes to a seeing one', () => {
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [route({ model: 'blind' }), route({ model: 'seer', vision: true })],
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.reason, REASON.imageNeedsVision)
  assert.equal(decision.route.model, 'seer')
})

test('decide: 图文需求 on an already-seeing model changes nothing', () => {
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'seer' },
    routes: [route({ model: 'seer', vision: true })],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.imageAlreadyVision)
})

test('decide: 图文需求 with no seeing route is inapplicable, not silently ignored', () => {
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [route({ model: 'blind' })],
  })
  assert.equal(decision.applicable, false)
  assert.equal(decision.reason, REASON.imageNoVisionRoute)
  assert.equal(decision.route, undefined)
})

test('decide: 推理需求 raises the effort to the highest advertised level', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route({})],
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.effort, 'high')
  assert.equal(decision.reason, REASON.reasoningRaised)
})

test('decide: 推理需求 already at the highest effort changes nothing', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    routes: [route({})],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.reasoningAlreadyHigh)
})

test('decide: a bare greeting lowers the effort so it stops thinking for long', () => {
  const decision = decide({
    need: 'light',
    current: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    routes: [route({})],
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.effort, 'low')
  assert.equal(decision.reason, REASON.lightLowered)
})

test('decide: a greeting on a route without efforts keeps the effort in force', () => {
  const decision = decide({
    need: 'light',
    current: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    routes: [route({ efforts: [] })],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.lightNoEfforts)
})

test('decide: a single-level route cannot lower a greeting, and says so', () => {
  const decision = decide({
    need: 'light',
    current: { provider: 'p', model: 'm', reasoningEffort: 'max' },
    routes: [route({ efforts: ['max'] })],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.lightSingleLevel)
})

test('decide: a single-level route cannot raise a derivation, and says so', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    routes: [route({ efforts: ['high'] })],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.reasoningSingleLevel)
})

test('decide: a two-level route raises from the lowest to the highest', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route({ efforts: ['low', 'max'] })],
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.effort, 'max')
})

test('decide: a three-level route lowers a greeting to the floor', () => {
  const decision = decide({
    need: 'light',
    current: { provider: 'p', model: 'm', reasoningEffort: 'max' },
    routes: [route({ efforts: ['low', 'high', 'max'] })],
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.effort, 'low')
})

test('decide: routine never raises the effort', () => {
  const decision = decide({
    need: 'routine',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route({})],
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.reason, REASON.routineKeep)
  assert.equal(decision.effort, undefined)
})

test('decide: 图文需求 crosses a provider boundary even when the policy forbids it', () => {
  // A model that cannot see cannot serve an image prompt at all, so the
  // alternative to crossing is a refused request — not a preference.
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [route({ provider: 'other', model: 'seer', vision: true })],
  })
  assert.equal(decision.applicable, true)
  assert.equal(decision.route.provider, 'other')
})

test('decide: a non-image need still refuses a cross-provider route by default', () => {
  const decision = decide({
    need: 'long-context',
    current: { provider: 'p', model: 'small' },
    routes: [route({ provider: 'other', model: 'huge', contextWindow: 900_000 })],
  })
  assert.equal(decision.applicable, false)
})

test('decide: cross-provider is allowed for any need when the policy permits it', () => {
  const decision = decide({
    need: 'long-context',
    current: { provider: 'p', model: 'small' },
    routes: [route({ provider: 'other', model: 'huge', contextWindow: 900_000 })],
    policy: { allowCrossProvider: true },
  })
  assert.equal(decision.applicable, true)
  assert.equal(decision.route.provider, 'other')
})

test('decide: cross-provider is allowed when the policy permits it', () => {
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [route({ provider: 'other', model: 'seer', vision: true })],
    policy: { allowCrossProvider: true },
  })
  assert.equal(decision.applicable, true)
  assert.equal(decision.route.provider, 'other')
})

test('decide: an effort-only change leaves the model alone', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route({})],
  })
  assert.equal(decision.route, undefined, 'an effort-only decision must not name a route')
  assert.equal(decision.effort, 'high')
})

test('rank: among seeing routes, the one with more reasoning levels wins', () => {
  const routes = [
    route({ model: 'basic-seer', vision: true, efforts: [], contextWindow: 200_000 }),
    route({ model: 'smart-seer', vision: true, efforts: ['low', 'high', 'max'], contextWindow: 200_000 }),
  ]
  assert.equal(rank(routes, 'image')[0].model, 'smart-seer')
})

test('rank: equal reasoning levels fall back to the wider context', () => {
  const routes = [
    route({ model: 'narrow', vision: true, efforts: ['low', 'high'], contextWindow: 100_000 }),
    route({ model: 'wide', vision: true, efforts: ['low', 'high'], contextWindow: 900_000 }),
  ]
  assert.equal(rank(routes, 'image')[0].model, 'wide')
})

test('decide: 图文需求 lands on the best available seeing route', () => {
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind' },
    routes: [
      route({ provider: 'p', model: 'blind' }),
      route({ provider: 'other', model: 'weak-seer', vision: true, efforts: [] }),
      route({ provider: 'other', model: 'best-seer', vision: true, efforts: ['low', 'high', 'max'] }),
    ],
  })
  assert.equal(decision.route.model, 'best-seer')
})
