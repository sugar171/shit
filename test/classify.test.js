import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classify, LIGHT_MAX_CHARS, LIGHT_UTTERANCES, REASONING_MARKERS, REASONING_MIN_CHARS } from '../lib/classify.js'
import { readSignals } from '../lib/signals.js'

/**
 * Build the signals a plain text prompt produces.
 * @param {string} text - the prompt text.
 * @returns {object} the signals.
 */
function signalsOf(text) {
  return readSignals({ content: [{ type: 'text', text }] })
}

test('signals: reads text and ignores unknown blocks', () => {
  const signals = readSignals({
    content: [
      { type: 'text', text: 'hello' },
      { type: 'plugin-thing', payload: 1 },
      { type: 'text', text: 'world' },
    ],
  })
  assert.equal(signals.chars, 'hello\nworld'.length)
  assert.equal(signals.image, false)
  assert.equal(signals.file, false)
})

test('signals: detects an image block', () => {
  const signals = readSignals({ content: [{ type: 'image', attachment: {} }] })
  assert.equal(signals.image, true)
  assert.equal(signals.chars, 0)
})

test('signals: detects a file block', () => {
  const signals = readSignals({ content: [{ type: 'file', attachment: {} }] })
  assert.equal(signals.file, true)
})

test('signals: estimates wide characters as one token each', () => {
  assert.equal(readSignals({ content: [{ type: 'text', text: '你好世界' }] }).tokens, 4)
})

test('signals: normalize strips punctuation and spacing', () => {
  assert.equal(signalsOf('你好！！').normalized, '你好')
  assert.equal(signalsOf('  Hello,  World. ').normalized, 'helloworld')
})

test('classify: a 图文需求 outranks every other need', () => {
  const signals = readSignals({
    content: [
      { type: 'text', text: '请证明这个并发死锁的根因' },
      { type: 'image', attachment: {} },
    ],
  })
  assert.equal(classify(signals), 'image')
})

test('classify: a bare greeting is light, so a high effort does not think for long', () => {
  for (const text of ['你好', '你好！', 'Hello', '谢谢', '好的', 'continue']) {
    assert.equal(classify(signalsOf(text)), 'light', `${text} should be light`)
  }
})

test('classify: every shipped light utterance classifies as light', () => {
  for (const utterance of LIGHT_UTTERANCES) {
    assert.equal(classify(signalsOf(utterance)), 'light', `${utterance} should be light`)
  }
})

test('classify: a greeting with a real task attached is not light', () => {
  const text = '你好，请帮我分析这段并发代码为什么会死锁，并给出复现步骤和修复方案'
  assert.equal(classify(signalsOf(text)), 'reasoning')
})

test('classify: every shipped reasoning marker is recognised', () => {
  for (const marker of REASONING_MARKERS) {
    const text = `请帮我${marker}这件事情的来龙去脉并给出结论和建议方案`
    assert.equal(classify(signalsOf(text)), 'reasoning', `${marker} should mark reasoning`)
  }
})

test('classify: an ordinary task stays routine', () => {
  assert.equal(classify(signalsOf('把 README 里的安装命令改成 npm 版本')), 'routine')
})

test('classify: a long prompt over the window is long-context', () => {
  const text = 'a'.repeat(4000)
  assert.equal(classify(signalsOf(text), { contextWindow: 1000 }), 'long-context')
})

test('classify: the same prompt fits a larger window', () => {
  const text = 'a'.repeat(4000)
  assert.equal(classify(signalsOf(text), { contextWindow: 100_000 }), 'routine')
})

test('classify: a custom marker list replaces the shipped one', () => {
  assert.equal(classify(signalsOf('请推理一下'), { reasoningMarkers: ['zzz'] }), 'routine')
  assert.equal(classify(signalsOf('请 zzz 一下'), { reasoningMarkers: ['zzz'] }), 'reasoning')
})

test('classify: LIGHT_MAX_CHARS bounds the light window', () => {
  assert.ok(LIGHT_MAX_CHARS > 0)
  assert.equal(classify(signalsOf('你好'.padEnd(LIGHT_MAX_CHARS + 10, '好'))), 'routine')
})

// ---- Non-expert phrasing --------------------------------------------------
// The people who need this plugin are the ones who do not know which effort to
// pick. Their questions are short, plain, and carry no technical vocabulary, so
// the marker list has to recognise the way they actually ask.

test('classify: plain-language requests for help are recognised as reasoning', () => {
  const prompts = [
    '帮我看看这个代码为什么报错',
    '怎么解决这个内存泄漏问题',
    '这两个方案哪个更好',
    '如何优化这个查询性能',
    '重构一下这个函数',
    '这段代码为什么会死锁',
    '帮我分析下这个架构',
    '这个报错是什么意思',
    '哪个更适合生产环境',
    '这个设计有什么问题',
    '为什么我的程序变慢了',
    '怎么排查这个bug',
  ]
  for (const prompt of prompts) {
    assert.equal(classify(signalsOf(prompt)), 'reasoning', `${prompt} should mark reasoning`)
  }
})

test('classify: a question too short to name anything stays routine', () => {
  // Below the reasoning floor there is no subject at all, so a higher effort
  // would only mean a longer wait for the same answer.
  assert.equal(classify(signalsOf('怎么')), 'routine')
  assert.equal(classify(signalsOf('为什么')), 'routine')
})

test('classify: a short question that names something does raise effort', () => {
  // The floor is deliberately low. Getting the answer right matters more than
  // answering quickly, so a four-character question about a real uncertainty
  // still earns the deeper pass.
  assert.equal(classify(signalsOf('值得买吗')), 'reasoning')
  assert.equal(classify(signalsOf('哪个更划算')), 'reasoning')
  assert.equal(classify(signalsOf('这个方案有什么风险')), 'reasoning')
})

test('classify: everyday questions are not mistaken for reasoning', () => {
  // Asking a question with no output to produce needs no deeper pass.
  for (const prompt of ['今天天气如何', '现在几点', '中国的首都是哪里']) {
    assert.equal(classify(signalsOf(prompt)), 'routine', `${prompt} should stay routine`)
  }
})

test('classify: asking for work to be produced raises the effort', () => {
  // "翻译成英文" and "写个周报" ask for an artifact, not an answer. Producing a
  // good one benefits from more thought, so these raise the effort even though
  // they read as everyday chores.
  for (const prompt of ['把这句话翻译成英文', '帮我写个周报', '跑一下测试', '整理一下这个表格']) {
    assert.equal(classify(signalsOf(prompt)), 'reasoning', `${prompt} should raise the effort`)
  }
})

test('classify: REASONING_MIN_CHARS is the boundary a bare question falls under', () => {
  assert.ok(REASONING_MIN_CHARS > 0)
  assert.ok(REASONING_MIN_CHARS < LIGHT_MAX_CHARS, 'the reasoning floor must sit below the light ceiling')
  // Just over the floor with a subject present → reasoning.
  const overFloor = `为什么${'这'.repeat(REASONING_MIN_CHARS)}`
  assert.equal(classify(signalsOf(overFloor)), 'reasoning')
})
