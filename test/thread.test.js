import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifyTaskType } from '../lib/task-type.js'
import { readSignalsWithContext } from '../lib/signals.js'

/** Read a prompt following the given user turns. */
function following(text, recent) {
  const carried = recent.map(t => readSignalsWithContext({ content: [{ type: 'text', text: t }] }, []).normalized)
  return readSignalsWithContext({ content: [{ type: 'text', text }] }, carried)
}

const CODING = ['帮我写个 Python 脚本批量重命名文件']

test('thread: a short follow-up inherits the task it continues', () => {
  assert.equal(classifyTaskType(following('再加个异常处理', CODING)), 'code')
})

test('thread: a bare acknowledgement inherits the task too (user decision 2026-12-12)', () => {
  // 「好/嗯」只是确认，但用户明确决定：超短回复也继承上下文。
  // 注意区分两层：taskType 继承为 code 只影响「特长建议」；
  // need 仍由 classify 判为 light，思考档位照样降到 low，不会白烧额度。
  for (const short of ['好', '嗯', 'OK']) {
    const s = following(short, CODING)
    assert.equal(classifyTaskType(s), 'code', `"${short}" should inherit the coding task`)
  }
})

test('thread: a follow-up past the boundary may inherit again', () => {
  // "继续加异常处理" is long enough to be a continuation rather than a bare
  // acknowledgement, so the coding task it follows is inherited.
  assert.equal(classifyTaskType(following('继续加异常处理', CODING)), 'code')
})

test('thread: a topic change still resets the inherited task', () => {
  const s = following('换个话题，今天天气如何', CODING)
  assert.equal(classifyTaskType(s), 'chat')
})
