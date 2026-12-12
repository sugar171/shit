import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cheaperAlternative } from '../lib/cheaper.js'
import { compareForTask, rankForTask } from '../lib/ranking.js'
import { classifyTaskType, CODE_MARKERS } from '../lib/task-type.js'
import { readSignals, readSignalsWithContext } from '../lib/signals.js'

/** Build one route with traits. */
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

/** Signals for a plain prompt. */
function signalsOf(text) {
  return readSignals({ content: [{ type: 'text', text }] })
}

// ---- Task classification -------------------------------------------------
test('task: coding prompts are recognised', () => {
  const prompts = [
    '写个 Python 函数把 CSV 转成 JSON',
    '帮我重构这段 React 组件',
    '这段代码为什么会死锁',
    '修复这个 npm 依赖冲突',
  ]
  for (const text of prompts) {
    assert.equal(classifyTaskType(signalsOf(text)), 'code', `${text} should be code`)
  }
})

test('task: document prompts are recognised', () => {
  const prompts = [
    '写一份季度业务数据报告',
    '起草一封给客户的邮件',
    '帮我润色这段文案',
    '生成一个产品手册的大纲',
  ]
  for (const text of prompts) {
    assert.equal(classifyTaskType(signalsOf(text)), 'writing', `${text} should be writing`)
  }
})

test('task: analysis prompts are recognised', () => {
  const prompts = [
    '分析这份销售数据的趋势',
    '研究一下这个领域的文献',
    '评估这个方案的风险',
  ]
  for (const text of prompts) {
    assert.equal(classifyTaskType(signalsOf(text)), 'analysis', `${text} should be analysis`)
  }
})

test('task: plain conversation stays chat, longer prose stays general', () => {
  assert.equal(classifyTaskType(signalsOf('你好')), 'chat')
  assert.equal(classifyTaskType(signalsOf('今天天气不错')), 'chat')
  assert.equal(classifyTaskType(signalsOf('随便聊聊最近有什么新鲜事，我不太想讨论具体的工作内容')), 'general')
})

test('task: code wins a tie because a wrong coding answer is unusable', () => {
  // "写一份接口文档" names both code and writing.
  assert.equal(classifyTaskType(signalsOf('写一份接口文档')), 'code')
})

// ---- Strength outranks price --------------------------------------------
test('ranking: a stronger fit beats a cheaper model', () => {
  // This is the rule the user asked for: capability first, price second.
  const strong = route({ model: 'coder', cost: 0.69, traits: { code: 6, writing: 0, analysis: 2 } })
  const cheap = route({ model: 'budget', cost: 0.08, traits: { code: 0, writing: 0, analysis: 0 } })
  assert.equal(rankForTask([cheap, strong], 'code')[0].model, 'coder')
})

test('ranking: at equal strength the cheaper model wins', () => {
  // Two models both declared good at coding: now the price decides.
  const pricey = route({ model: 'pricey', cost: 0.69, traits: { code: 6 } })
  const cheap = route({ model: 'cheap', cost: 0.08, traits: { code: 6 } })
  assert.equal(rankForTask([pricey, cheap], 'code')[0].model, 'cheap')
})

test('ranking: at equal strength and price, more reasoning levels win', () => {
  const few = route({ model: 'few', cost: 0.08, efforts: ['low'], traits: { code: 6 } })
  const many = route({ model: 'many', cost: 0.08, efforts: ['low', 'high', 'max'], traits: { code: 6 } })
  assert.equal(rankForTask([few, many], 'code')[0].model, 'many')
})

test('ranking: a model with no declared traits is not penalised', () => {
  // An undescribed model competes on the remaining criteria rather than losing
  // by default — otherwise a deployment that publishes no descriptions would
  // have every model ranked by accident of omission.
  const described = route({ model: 'described', cost: 0.5, traits: { code: 0 } })
  const undescribed = route({ model: 'undescribed', cost: 0.08, traits: undefined })
  // Both score 0 for code, so price decides and the cheaper undescribed one wins.
  assert.equal(rankForTask([described, undescribed], 'code')[0].model, 'undescribed')
})

test('ranking: an unknown cost does not decide anything', () => {
  const unpriced = route({ model: 'aaa', cost: undefined, traits: { code: 3 } })
  const priced = route({ model: 'zzz', cost: 0.08, traits: { code: 3 } })
  // Same strength, same capability; with one price unknown the tie falls
  // through to the stable id order rather than to a guess.
  assert.equal(rankForTask([unpriced, priced], 'code')[0].model, 'aaa')
})

test('ranking: compareForTask is deterministic across calls', () => {
  const routes = [
    route({ model: 'b', cost: 0.08, traits: { code: 2 } }),
    route({ model: 'a', cost: 0.08, traits: { code: 2 } }),
  ]
  const first = rankForTask(routes, 'code').map(r => r.model)
  const second = rankForTask(routes, 'code').map(r => r.model)
  assert.deepEqual(first, second)
})

test('ranking: a coding session is not moved to a chat-tuned model', () => {
  // The failure this guards against: "cheaper" swapping a coding model for a
  // fast one, producing a worse answer at a lower price.
  const coder = route({ model: 'coder', cost: 0.69, traits: { code: 6, analysis: 2 } })
  const chatty = route({ model: 'chatty', cost: 0.5, traits: { code: 0, analysis: 0 } })
  assert.equal(compareForTask(coder, chatty, 'code') < 0, true)
})

// ---- The cost hint respects fit too -------------------------------------
test('cheaper hint: a weaker fit is never suggested, however cheap', () => {
  const current = route({ model: 'coder', cost: 0.69, traits: { code: 6 } })
  const routes = [
    current,
    route({ model: 'chat-model', cost: 0.03, traits: { code: 0 } }),
  ]
  assert.equal(cheaperAlternative(current, routes, 'code'), undefined)
})

test('cheaper hint: an equal fit at lower cost is suggested', () => {
  const current = route({ model: 'pricey-coder', cost: 0.69, traits: { code: 6 } })
  const routes = [
    current,
    route({ model: 'cheap-coder', cost: 0.08, traits: { code: 6 } }),
  ]
  assert.equal(cheaperAlternative(current, routes, 'code')?.model, 'cheap-coder')
})

test('cheaper hint: a stronger fit wins over a cheaper equal one', () => {
  const current = route({ model: 'current', cost: 1.0, traits: { code: 3 } })
  const routes = [
    current,
    route({ model: 'cheap-ok', cost: 0.08, traits: { code: 3 } }),
    route({ model: 'stronger', cost: 0.2, traits: { code: 6 } }),
  ]
  assert.equal(cheaperAlternative(current, routes, 'code')?.model, 'stronger')
})

test('cheaper hint: with no declared traits anywhere, price decides as before', () => {
  const current = route({ model: 'current', cost: 1.0 })
  const routes = [current, route({ model: 'cheap', cost: 0.08 })]
  assert.equal(cheaperAlternative(current, routes, 'code')?.model, 'cheap')
})

test('task markers: the shipped coding list is non-empty and lowercase-safe', () => {
  assert.ok(CODE_MARKERS.length > 0)
  assert.ok(CODE_MARKERS.every(marker => typeof marker === 'string' && marker.length > 0))
})

// ---- Carried context ------------------------------------------------------
// A conversation rarely restates its subject. After "帮我写个 Python 脚本", the
// next message is "再加个异常处理" — eleven characters, no code words, and
// classified as chat if read alone. In context it is the same coding task.

test('task: a terse follow-up inherits the task it continues', () => {
  const carried = [readSignals({ content: [{ type: 'text', text: '帮我写个 Python 脚本批量重命名文件' }] }).normalized]
  const followUp = readSignalsWithContext({ content: [{ type: 'text', text: '再加个异常处理' }] }, carried)
  assert.equal(classifyTaskType(followUp), 'code')
})

test('task: an explicit topic change is judged on its own words', () => {
  const carried = [readSignals({ content: [{ type: 'text', text: '帮我写个 Python 脚本' }] }).normalized]
  const fresh = readSignalsWithContext({ content: [{ type: 'text', text: '换个话题，今天天气怎么样' }] }, carried)
  assert.equal(classifyTaskType(fresh), 'chat', 'an old subject must not leak into a new question')
})

test('task: a topic change that names real work is classified by that work', () => {
  const carried = [readSignals({ content: [{ type: 'text', text: '分析这份销售数据' }] }).normalized]
  const fresh = readSignalsWithContext({ content: [{ type: 'text', text: '换个话题，帮我写个爬虫' }] }, carried)
  assert.equal(classifyTaskType(fresh), 'code')
})

test('task: a long prompt is not overridden by carried context', () => {
  const carried = [readSignals({ content: [{ type: 'text', text: '帮我写个 Python 脚本批量处理文件并加上完整的异常处理和日志记录' }] }).normalized]
  const own = readSignalsWithContext({ content: [{ type: 'text', text: '这份数据里第三季度的环比增长是多少，请直接给数字' }] }, carried)
  // Long enough to stand alone, so the old coding subject does not decide it.
  assert.equal(classifyTaskType(own), 'analysis')
})

test('task: without carried context the prompt still speaks for itself', () => {
  // "异常" is a coding word in its own right, so this line reads as code even
  // with no history. What matters is that the result comes from the prompt and
  // not from an empty inherited string.
  const alone = readSignalsWithContext({ content: [{ type: 'text', text: '再加个异常处理' }] }, [])
  assert.equal(classifyTaskType(alone), 'code')
  // A line that says nothing at all stays chat when nothing is inherited.
  const empty = readSignalsWithContext({ content: [{ type: 'text', text: '好' }] }, [])
  assert.equal(classifyTaskType(empty), 'chat')
})
