import assert from 'node:assert/strict'
import { test } from 'node:test'

import { decide, REASON } from '../lib/decide.js'

/**
 * Build one route with traits and a level list.
 * @param {object} overrides - fields to override.
 * @returns {object} the route.
 */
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
    traits: undefined,
    ...overrides,
  }
}

// ---- The behaviour this file exists for ----------------------------------
// A model with no selectable reasoning levels cannot express the effort a task
// needs. The plugin used to answer that by moving the session to another model.
//
// That was wrong, and it caused real damage: the fit signal comes from a model's
// `descriptionZh` — vendor marketing copy, not a measured capability — and moving
// a session onto a model whose availability was never verified can leave the user
// on something that does not connect. From the user's chair that looks exactly
// like "this model stopped working", and the reasonable reaction is to delete a
// model that was fine.
//
// So a better fit is now REPORTED (`suggestedRoute`) rather than imposed, unless
// the deployment explicitly opts in with `taskFitSwitching`.

test('blocked effort: by default a better fit is suggested, never imposed', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'flat' },
    routes: [
      route({ model: 'flat', efforts: [], traits: { code: 0 } }),
      route({ model: 'coder', efforts: [], traits: { code: 20 } }),
    ],
    policy: {},
    taskType: 'code',
    demanding: true,
  })
  assert.equal(decision.changed, false, 'nothing may be written')
  assert.equal(decision.route, undefined, 'no route is imposed')
  assert.equal(decision.suggestedRoute?.model, 'coder', 'the better fit is still reported')
})

test('blocked effort: a single-level model also only gets a suggestion', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'one-level' },
    routes: [
      route({ model: 'one-level', efforts: ['high'], traits: { code: 0 } }),
      route({ model: 'coder', efforts: ['low', 'high'], traits: { code: 20 } }),
    ],
    policy: {},
    taskType: 'code',
    demanding: true,
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.route, undefined)
  assert.equal(decision.suggestedRoute?.model, 'coder')
})

test('blocked effort: opting in with taskFitSwitching does move', () => {
  // The deployment, not the plugin, decides to accept this trade.
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'flat' },
    routes: [
      route({ model: 'flat', efforts: [], traits: { code: 0 } }),
      route({ model: 'coder', efforts: [], traits: { code: 20 } }),
    ],
    policy: { taskFitSwitching: true },
    taskType: 'code',
    demanding: true,
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.route?.model, 'coder')
  assert.equal(decision.reason, REASON.betterFitForTask)
})

test('routine: an ordinary task never moves the model, even with a better fit', () => {
  // The user picked a model. A prompt that asks for nothing unusual is not a
  // reason to second-guess that choice.
  const decision = decide({
    need: 'routine',
    current: { provider: 'p', model: 'flat' },
    routes: [
      route({ model: 'flat', efforts: [], traits: { code: 0 } }),
      route({ model: 'coder', efforts: [], traits: { code: 20 } }),
    ],
    policy: {},
    taskType: 'code',
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.route, undefined)
})

test('routine: without a materially better fit there is no suggestion either', () => {
  const decision = decide({
    need: 'routine',
    current: { provider: 'p', model: 'flat' },
    routes: [
      route({ model: 'flat', efforts: [], traits: { code: 12 } }),
      route({ model: 'slightly-better', efforts: [], traits: { code: 14 } }),
    ],
    policy: {},
    taskType: 'code',
    demanding: true,
  })
  assert.equal(decision.changed, false)
  assert.equal(decision.suggestedRoute, undefined)
})

test('capability still switches, because the alternative is a refused request', () => {
  // An image prompt on a blind model is a hard gap, not a preference: the Host
  // refuses the turn outright. This path keeps switching by default.
  const decision = decide({
    need: 'image',
    current: { provider: 'p', model: 'blind-flat' },
    routes: [
      route({ model: 'blind-flat', vision: false, efforts: [], traits: { code: 20 } }),
      route({ model: 'sees', vision: true, efforts: [], traits: { code: 0 } }),
    ],
    policy: {},
    taskType: 'code',
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.route?.model, 'sees')
  assert.equal(decision.reason, REASON.imageNeedsVision)
})