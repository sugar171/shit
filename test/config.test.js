import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LIGHT_UTTERANCES, MODES, REASONING_MARKERS } from '../lib/classify.js'
import { readConfig } from '../lib/values.js'

/** A Config whose fields are plain values, as an ordinary schema yields. */
function plainConfig(overrides = {}) {
  return {
    mode: 'auto',
    allowCrossProvider: true,
    includeSubagents: true,
    reasoningMarkers: [],
    lightUtterances: [],
    ...overrides,
  }
}

/** A Config whose fields are live `.volatile()` references. */
function volatileConfig(overrides = {}) {
  const wrap = value => ({ get: () => value })
  return {
    mode: wrap('auto'),
    allowCrossProvider: wrap(true),
    includeSubagents: wrap(true),
    reasoningMarkers: wrap([]),
    lightUtterances: wrap([]),
    ...overrides,
  }
}

test('readConfig accepts plain field values', () => {
  const values = readConfig(plainConfig())
  assert.equal(values.mode, 'auto')
  assert.equal(values.allowCrossProvider, true)
  assert.equal(values.includeSubagents, true)
})

test('readConfig accepts volatile field references', () => {
  const values = readConfig(volatileConfig())
  assert.equal(values.mode, 'auto')
  assert.equal(values.allowCrossProvider, true)
  assert.equal(values.includeSubagents, true)
})

test('readConfig falls back to the shipped defaults for an empty config', () => {
  const values = readConfig({})
  assert.equal(values.mode, 'recommend')
  assert.equal(values.allowCrossProvider, false)
  assert.equal(values.includeSubagents, false)
})

test('readConfig survives an absent config object', () => {
  const values = readConfig(undefined)
  assert.equal(values.mode, 'recommend')
  assert.equal(values.allowCrossProvider, false)
})

test('readConfig rejects an unknown mode instead of acting on it', () => {
  assert.equal(readConfig({ mode: 'aggressive' }).mode, 'recommend')
  assert.equal(readConfig({ mode: '' }).mode, 'recommend')
  assert.equal(readConfig({ mode: 42 }).mode, 'recommend')
})

test('readConfig keeps the shipped marker lists when the user adds nothing', () => {
  const values = readConfig(plainConfig())
  assert.deepEqual(values.reasoningMarkers, REASONING_MARKERS)
  assert.deepEqual(values.lightUtterances, LIGHT_UTTERANCES)
})

test('readConfig appends user entries without duplicating them', () => {
  const values = readConfig({
    ...plainConfig(),
    reasoningMarkers: ['zzz', '证明', ''],
    lightUtterances: ['呵呵'],
  })
  assert.ok(values.reasoningMarkers.includes('zzz'))
  assert.equal(
    values.reasoningMarkers.filter(entry => entry === '证明').length,
    1,
    'a user entry already in the shipped list must not duplicate',
  )
  assert.ok(values.lightUtterances.includes('呵呵'))
})

test('readConfig ignores a non-array marker list', () => {
  const values = readConfig({ ...plainConfig(), reasoningMarkers: 'not-an-array' })
  assert.deepEqual(values.reasoningMarkers, REASONING_MARKERS)
})

test('every shipped mode is accepted verbatim', () => {
  for (const mode of MODES) {
    assert.equal(readConfig({ mode }).mode, mode)
  }
})
