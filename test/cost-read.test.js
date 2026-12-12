import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { compareCost, loadProfileCosts, readDeclaredCosts, relativeCost } from '../lib/cost.js'
import { forgetProfileDir } from '../lib/profile-path.js'

/**
 * Write a throwaway patch file and return its path.
 * @param {string} body - the YAML text.
 * @returns {string} the absolute path.
 */
function writePatch(body) {
  const dir = mkdtempSync(join(tmpdir(), 'router-cost-'))
  const file = join(dir, 'cordis.patch.yml')
  writeFileSync(file, body, 'utf8')
  return file
}

// A patch shaped like the real one: each catalog entry is a list item indented
// ten or more spaces under its provider, and `creditMultiplier` may appear
// before or after `id`.
const PATCH = `providers:
  workbuddy:
    models:
          - creditMultiplier: 0.08
            supportsImages: true
            id: minimax-m3.1-flash
            name: MiniMax-M3.1-Flash
          - id: space-bunny
            name: Space Bunny
            creditMultiplier: 0.08
          - creditMultiplier: 1.62
            id: kimi-k3-1
            name: Kimi-K3
          - id: no-price-model
            name: Unpriced
  bailian:
    models:
          - id: qwen3.8-omni-flash
            name: Qwen Omni
`

test('cost: declared multipliers are read, whichever order the fields appear', () => {
  const costs = readDeclaredCosts(writePatch(PATCH))
  assert.equal(costs['minimax-m3.1-flash'], 0.08)
  assert.equal(costs['space-bunny'], 0.08)
  assert.equal(costs['kimi-k3-1'], 1.62)
})

test('cost: a model that declares no multiplier gets no cost', () => {
  const costs = readDeclaredCosts(writePatch(PATCH))
  assert.equal(costs['no-price-model'], undefined)
  assert.equal(costs['qwen3.8-omni-flash'], undefined)
})

test('cost: an unreadable patch yields no costs rather than an error', () => {
  assert.deepEqual(readDeclaredCosts(join(tmpdir(), 'definitely-not-here', 'cordis.patch.yml')), {})
})

test('cost: a patch with no catalog yields no costs', () => {
  assert.deepEqual(readDeclaredCosts(writePatch('providers: {}\n')), {})
})

test('cost: the running profile is read from DSH_PROFILE_DIR', () => {
  const previous = process.env.DSH_PROFILE_DIR
  const file = writePatch(PATCH)
  try {
    process.env.DSH_PROFILE_DIR = file.slice(0, file.lastIndexOf('\\'))
    const costs = loadProfileCosts()
    assert.equal(costs['kimi-k3-1'], 1.62)
  } finally {
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previous
  }
})

test('cost: when no profile can be found nothing is priced', () => {
  // Deleting the environment variable alone no longer means "no profile": the
  // resolver also reads the Host's command line and DSH_HOME, which is the whole
  // point of the fallback. To exercise the empty case, every source has to be
  // unavailable.
  const savedEnv = {
    DSH_PROFILE_DIR: process.env.DSH_PROFILE_DIR,
    DSH_HOME: process.env.DSH_HOME,
    DSH_PROFILE: process.env.DSH_PROFILE,
  }
  const savedArgv = [...process.argv]
  try {
    delete process.env.DSH_PROFILE_DIR
    process.env.DSH_HOME = 'C:\\definitely-no-such-home'
    delete process.env.DSH_PROFILE
    process.argv = ['node']
    forgetProfileDir()
    assert.deepEqual(loadProfileCosts(), {})
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    process.argv = savedArgv
    forgetProfileDir()
  }
})

test('cost: relativeCost resolves a dated variant through its family', () => {
  const costs = readDeclaredCosts(writePatch(PATCH))
  assert.equal(relativeCost('minimax-m3.1-flash-1017', costs), 0.08)
})

test('cost: an unpriced model compares equal to everything', () => {
  // A provider that declares no multiplier must not lose every tie.
  const costs = readDeclaredCosts(writePatch(PATCH))
  const unpriced = relativeCost('qwen3.8-omni-flash', costs)
  const priced = relativeCost('kimi-k3-1', costs)
  assert.equal(unpriced, undefined)
  assert.equal(compareCost(unpriced, priced), 0)
  assert.equal(compareCost(priced, unpriced), 0)
})

test('cost: two priced models compare by their declared multiplier', () => {
  const costs = readDeclaredCosts(writePatch(PATCH))
  const cheap = relativeCost('minimax-m3.1-flash', costs)
  const pricey = relativeCost('kimi-k3-1', costs)
  assert.ok(compareCost(cheap, pricey) < 0)
  assert.ok(compareCost(pricey, cheap) > 0)
})

// ---- Against the real deployment -----------------------------------------
// This asserts the shape the plugin relies on, not a specific price: if the
// profile stops declaring multipliers, the plugin must fall back to capability
// routing rather than to a wrong number.
test('cost: the live profile either declares multipliers or declares none', () => {
  const costs = loadProfileCosts()
  const values = Object.values(costs)
  assert.ok(values.every(value => typeof value === 'number' && value > 0),
    'every declared multiplier must be a positive number')
  if (values.length === 0) {
    // No catalog here: routing must be capability-only, and that is fine.
    assert.equal(compareCost(undefined, undefined), 0)
  }
})
