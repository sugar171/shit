import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classify, countReasoningMarkers, demandsDepth } from '../lib/classify.js'
import { decide, REASON } from '../lib/decide.js'
import { classifyTaskType } from '../lib/task-type.js'
import { readSignalsWithContext } from '../lib/signals.js'

/** Build one route with a given level list. */
function route(efforts) {
  return {
    provider: 'p',
    model: 'm',
    name: 'M',
    vision: true,
    visionKnown: true,
    visionSource: 'adapter',
    contextWindow: 1_000_000,
    efforts,
    defaultEffort: efforts[0],
    cost: undefined,
    traits: undefined,
  }
}

/** Signals for a plain prompt. */
function signalsOf(text) {
  return readSignalsWithContext({ content: [{ type: 'text', text }] }, [])
}

/**
 * Decide one prompt against one route.
 * @param {string} text - the prompt.
 * @param {Object<string, string>} efforts - levels offered.
 * @param {string} effort - the level in force.
 * @returns {object} the decision.
 */
function run(text, efforts, effort) {
  const signals = signalsOf(text)
  return decide({
    need: classify(signals),
    current: { provider: 'p', model: 'm', reasoningEffort: effort },
    routes: [route(Object.values(efforts))],
    policy: {},
    taskType: classifyTaskType(signals),
    demanding: demandsDepth(signals),
    markerCount: countReasoningMarkers(signals),
  })
}

// ---- Two directions were never enough ------------------------------------
// The router used to raise to the ceiling for anything resembling reasoning and
// drop to the floor for a greeting, so a whole class of ordinary work paid for
// depth it does not use: running tests, renaming files, formatting output.

const THREE = { low: 'low', high: 'high', max: 'max' }

test('effort: a mechanical task is brought down from the ceiling', () => {
  // "跑一下测试" is work, and a high level is enough for it. Leaving the session
  // at max for a test run is paid for and not used.
  const decision = run('跑一下测试', THREE, 'max')
  assert.equal(decision.effort, 'high')
  assert.equal(decision.reason, REASON.effortLowered)
})

test('effort: a producing task sits one level under the ceiling', () => {
  const decision = run('帮我写个读取 Excel 的脚本', THREE, 'max')
  assert.equal(decision.effort, 'high')
})

test('effort: a prompt that demands depth still gets the ceiling', () => {
  // "证明" is a request for derivation, not merely work to be done.
  const decision = run('请证明这个算法的时间复杂度下界', THREE, 'low')
  assert.equal(decision.effort, 'max')
  assert.equal(decision.reason, REASON.reasoningRaised)
})

test('effort: a diagnosis still gets the ceiling', () => {
  const decision = run('分析这个并发死锁的根因并推导修复方案', THREE, 'high')
  assert.equal(decision.effort, 'max')
})

test('effort: a greeting still drops to the floor', () => {
  const decision = run('你好', THREE, 'max')
  assert.equal(decision.effort, 'low')
  assert.equal(decision.reason, REASON.lightLowered)
})

test('effort: a five-level route uses its own scale, not absolute names', () => {
  // xhigh exists here and not on a three-level route, so the target has to be
  // expressed as a position in the list rather than as a fixed name.
  const five = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
  const decision = run('跑一下测试', five, 'max')
  assert.equal(decision.effort, 'xhigh', 'one below the ceiling on this route')
})

test('effort: an already-suitable level is reported without a write', () => {
  const decision = run('跑一下测试', THREE, 'high')
  assert.equal(decision.changed, false)
  assert.equal(decision.effort, undefined, 'no redundant write')
  assert.equal(decision.reason, REASON.effortAlreadySuited)
})

test('effort: demandsDepth separates derivation from mere work', () => {
  assert.equal(demandsDepth(signalsOf('请证明这个定理')), true)
  assert.equal(demandsDepth(signalsOf('跑一下测试')), false, 'work to do is not a demand for depth')
  assert.equal(demandsDepth(signalsOf('帮我写个脚本')), false)
})
