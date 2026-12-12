/**
 * 2026-12-12 用户拍板的 10 项决策的回归测试。
 *
 * 每项决策至少一条：
 *   1. 超短回复全部继承上下文        → thread.test.js（已改）
 *   2. 任务特长只建议不自动切        → blocked-effort.test.js（已有）
 *   3. 推理标记单个→次高档，两个→最高档 → 本文件
 *   4. 同能力同档位才建议更便宜       → cheaper.test.js（已有）
 *   5. effortOverrideTolerance 默认 3 → 本文件
 *   6. 手工能力覆盖（vision/efforts） → 本文件
 *   7. QUOTA 30min / RATE_LIMIT 60s  → 本文件
 *   8. 不做手动冷却接口              → 无代码，无需测试
 *   9. taskMarkers 自定义词          → task.test.js（已有）
 *  10. 急/不急 → 建议快模型（不自动切）→ 本文件
 *
 * 另含一个存量 bug 的回归：readCount 把 60_000ms 钳成 10ms。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { countReasoningMarkers, isUrgent, URGENCY_MARKERS } from '../lib/classify.js'
import { decide } from '../lib/decide.js'
import { readVision, toRoute } from '../lib/capabilities.js'
import { CooldownLedger, QUOTA_COOLDOWN_MS, RATE_LIMIT_COOLDOWN_MS } from '../lib/cooldown.js'
import { readConfig } from '../lib/values.js'
import { readSignalsWithContext } from '../lib/signals.js'

function signalsOf(text) {
  return readSignalsWithContext({ content: [{ type: 'text', text }] }, [])
}

function route(overrides = {}) {
  return {
    provider: 'p',
    model: 'm',
    name: 'M',
    vision: true,
    visionKnown: true,
    visionSource: 'adapter',
    contextWindow: 1_000_000,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'low',
    cost: undefined,
    traits: undefined,
    ...overrides,
  }
}

function llmError(code) {
  const error = new Error(`failure ${code}`)
  error.failure = { message: `failure ${code}`, code }
  return error
}

// ---- 3. 推理标记计数 → 档位 ------------------------------------------------

test('decision3: countReasoningMarkers counts distinct markers', () => {
  assert.equal(countReasoningMarkers(signalsOf('请证明这个定理')), 1)
  assert.ok(countReasoningMarkers(signalsOf('分析这个并发死锁的根因并推导修复方案')) >= 2)
  assert.equal(countReasoningMarkers(signalsOf('跑一下测试')), 0)
})

test('decision3: a single reasoning marker lands one below the ceiling', () => {
  // 「帮我写个并发测试脚本」只命中「并发」一个词——写脚本不是深度推理。
  const s = signalsOf('请证明这个定理')
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route()],
    policy: {},
    taskType: 'general',
    demanding: true,
    markerCount: countReasoningMarkers(s),
  })
  assert.equal(decision.effort, 'xhigh', 'one marker = second-highest, not max')
})

test('decision3: two or more markers earn the ceiling', () => {
  const s = signalsOf('请证明这个算法的复杂度')
  const count = countReasoningMarkers(s)
  assert.ok(count >= 2, `expected >=2 markers, got ${count}`)
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route()],
    policy: {},
    taskType: 'general',
    demanding: true,
    markerCount: count,
  })
  assert.equal(decision.effort, 'max')
})

test('decision3: a three-level route uses positions, not absolute names', () => {
  const decision = decide({
    need: 'reasoning',
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    routes: [route({ efforts: ['low', 'high', 'max'] })],
    policy: {},
    taskType: 'general',
    demanding: true,
    markerCount: 1,
  })
  assert.equal(decision.effort, 'high', 'second-highest of three is high')
})

// ---- 5. effortOverrideTolerance 默认 3 -------------------------------------

test('decision5: the default tolerance is 3 overrides', () => {
  assert.equal(readConfig({}).effortOverrideTolerance, 3)
  assert.equal(readConfig({ effortOverrideTolerance: 1 }).effortOverrideTolerance, 1)
})

// ---- 6. 手工能力覆盖 --------------------------------------------------------

test('decision6: a vision override wins over a silent adapter, case-insensitively', () => {
  const overrides = { 'Qwen3.8-Omni-Flash': { vision: true } }
  const read = readVision({}, 'qwen3.8-omni-flash', overrides)
  assert.equal(read.vision, true)
  assert.equal(read.source, 'override')
})

test('decision6: an efforts override fills in when the adapter declares none', () => {
  const built = toRoute('bailian', { id: 'qwen3.8-omni-flash' }, {}, {}, {
    'qwen3.8-omni-flash': { efforts: ['low', 'high', 'max'], vision: true },
  })
  assert.deepEqual(built.efforts, ['low', 'high', 'max'])
  assert.equal(built.vision, true)
})

test('decision6: no override means the adapter answer is untouched', () => {
  const built = toRoute('wb', { id: 'm' }, {
    inputModalities: ['text'],
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] },
  }, {}, {})
  assert.deepEqual(built.efforts, ['low', 'high'])
  assert.equal(built.vision, false)
  // 覆盖表里的空 efforts（schemastery 对缺失字段给 []）不得误覆盖适配器
  const overridden = toRoute('wb', { id: 'm' }, {
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] },
  }, {}, { m: { efforts: [], vision: true } })
  assert.deepEqual(overridden.efforts, ['low', 'high'], 'empty override array is not an override')
})

// ---- 7. QUOTA / RATE_LIMIT 分开冷却 ----------------------------------------

test('decision7: RATE_LIMIT cools for 60s by default', () => {
  const ledger = new CooldownLedger()
  ledger.record('wb', 'm', llmError('RATE_LIMIT'))
  const remaining = ledger.remainingMs('wb', 'm')
  assert.ok(remaining > RATE_LIMIT_COOLDOWN_MS - 1000 && remaining <= RATE_LIMIT_COOLDOWN_MS,
    `expected ~60s, got ${remaining}ms`)
})

test('decision7: QUOTA cools the whole provider for 30min by default', () => {
  const ledger = new CooldownLedger()
  ledger.record('wb', 'm', llmError('QUOTA'))
  const remaining = ledger.remainingMs('wb', 'other-model')
  assert.ok(remaining > QUOTA_COOLDOWN_MS - 1000 && remaining <= QUOTA_COOLDOWN_MS,
    `expected ~30min, got ${remaining}ms`)
})

// ---- 存量 bug：毫秒被钳成 10 ------------------------------------------------

test('bugfix: providerCooldownMs is no longer clamped to 10ms', () => {
  const values = readConfig({})
  assert.equal(values.providerCooldownMs, 60_000)
  assert.equal(values.quotaCooldownMs, 1_800_000)
  assert.equal(readConfig({ providerCooldownMs: 120_000 }).providerCooldownMs, 120_000)
})

// ---- 10. 急/不急 → 建议快模型 ----------------------------------------------

test('decision10: urgency is detected from the shipped markers', () => {
  assert.equal(isUrgent(signalsOf('马上帮我看下这个')), true)
  assert.equal(isUrgent(signalsOf('这个尽快处理')), true)
  assert.equal(isUrgent(signalsOf('今天天气怎么样')), false)
  assert.ok(URGENCY_MARKERS.length > 0)
})

test('decision10: an urgent routine prompt suggests a faster model, never switches', () => {
  const decision = decide({
    need: 'routine',
    current: { provider: 'p', model: 'slow' },
    routes: [
      route({ model: 'slow', traits: { speed: 0 } }),
      route({ model: 'fast', traits: { speed: 5 } }),
    ],
    policy: {},
    taskType: 'general',
    urgent: true,
  })
  assert.equal(decision.changed, false, 'urgency never auto-switches')
  assert.equal(decision.route, undefined)
  assert.equal(decision.suggestedRoute?.model, 'fast')
})

test('decision10: without urgency there is no speed suggestion', () => {
  const decision = decide({
    need: 'routine',
    current: { provider: 'p', model: 'slow' },
    routes: [
      route({ model: 'slow', traits: { speed: 0 } }),
      route({ model: 'fast', traits: { speed: 5 } }),
    ],
    policy: {},
    taskType: 'general',
    urgent: false,
  })
  assert.equal(decision.suggestedRoute, undefined)
})
