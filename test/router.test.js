import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MODES } from '../lib/classify.js'
import { LIGHT_UTTERANCES, REASONING_MARKERS } from '../lib/classify.js'
import { Router } from '../lib/router.js'

/** A fake LLM service exposing the three methods the plugin calls. */
function fakeLlm(routes) {
  return {
    listProviders: () => [...new Set(routes.map(route => route.provider))].map(id => ({ id, name: id })),
    listModels: async provider => routes
      .filter(route => route.provider === provider)
      .map(route => ({ provider, id: route.model, name: route.name ?? route.model })),
    resolveModelInfo: async (provider, model) => {
      const found = routes.find(route => route.provider === provider && route.model === model)
      return {
        provider,
        id: model,
        name: found?.name ?? model,
        ...found?.modalities === undefined ? {} : { inputModalities: found.modalities },
        ...found?.contextWindow === undefined ? {} : { context: { contextWindow: found.contextWindow } },
        ...found?.efforts === undefined
          ? {}
          : { reasoning: { efforts: found.efforts.map(id => ({ id, name: id })), defaultEffort: found.efforts[0] } },
      }
    },
  }
}

/** A fake agent recording every selection written into it. */
function fakeAgent({ provider = 'p', model = 'blind', reasoningEffort, origin } = {}) {
  const written = []
  let selection = { provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } }
  return {
    written,
    session: { id: 'session-1', header: { id: 'session-1', ...origin === undefined ? {} : { origin } } },
    model: {
      current: () => ({ ...selection }),
      select: (next) => {
        written.push(next)
        selection = { ...next }
      },
    },
  }
}

const ROUTES = [
  { provider: 'p', model: 'blind', modalities: ['text'], contextWindow: 128_000, efforts: ['low', 'high'] },
  { provider: 'p', model: 'seer', modalities: ['text', 'image'], contextWindow: 200_000, efforts: ['low', 'high'] },
]

/** The resolved config routing reads, as `readConfig` would produce it. */
function config(overrides = {}) {
  return {
    mode: 'auto',
    allowCrossProvider: false,
    includeSubagents: false,
    reasoningMarkers: REASONING_MARKERS,
    lightUtterances: LIGHT_UTTERANCES,
    ...overrides,
  }
}

/** A router over the fake registry. */
function router(overrides) {
  return new Router(fakeLlm(ROUTES), () => config(overrides), { warn: () => {} })
}

test('config: the shipped modes are exactly the three documented ones', () => {
  assert.deepEqual([...MODES], ['off', 'recommend', 'auto'])
})

test('evaluate: mode off returns no decision', async () => {
  const decision = await router({ mode: 'off' }).evaluate(fakeAgent(), {
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: {} }],
  })
  assert.equal(decision, undefined)
})

test('evaluate: injected context is never routed', async () => {
  const decision = await router().evaluate(fakeAgent(), {
    source: { kind: 'runtime-context' },
    content: [{ type: 'image', attachment: {} }],
  })
  assert.equal(decision, undefined)
})

test('evaluate: an empty prompt is ignored', async () => {
  const decision = await router().evaluate(fakeAgent(), { source: { kind: 'user' }, content: [] })
  assert.equal(decision, undefined)
})

test('evaluate: a subagent session is out of scope by default', async () => {
  const agent = fakeAgent({ origin: 'subagent' })
  const decision = await router().evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'text', text: '你好' }],
  })
  assert.equal(decision, undefined)
})

test('evaluate: a subagent session is routed when the scope includes it', async () => {
  const agent = fakeAgent({ origin: 'subagent' })
  const decision = await router({ includeSubagents: true }).evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'text', text: '你好' }],
  })
  assert.equal(decision.need, 'light')
})

test('end to end: 图文需求 on a blind model switches to a seeing model', async () => {
  const agent = fakeAgent({ model: 'blind' })
  const routing = router()
  const decision = await routing.evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: {} }],
  })
  assert.equal(decision.changed, true)
  routing.remember('session-1', decision)
  assert.equal(routing.apply(agent, decision), true)
  assert.deepEqual(agent.written, [{ provider: 'p', model: 'seer' }])
})

test('end to end: a greeting lowers the effort and keeps the model', async () => {
  const agent = fakeAgent({ model: 'blind', reasoningEffort: 'high' })
  const routing = router()
  const decision = await routing.evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'text', text: '你好' }],
  })
  assert.equal(decision.need, 'light')
  assert.equal(routing.apply(agent, decision), true)
  assert.deepEqual(agent.written, [{ provider: 'p', model: 'blind', reasoningEffort: 'low' }])
})

test('end to end: 推理需求 raises the effort on the same model', async () => {
  const agent = fakeAgent({ model: 'seer', reasoningEffort: 'low' })
  const routing = router()
  const decision = await routing.evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'text', text: '请分析这个并发死锁的根因' }],
  })
  assert.equal(decision.need, 'reasoning')
  assert.equal(routing.apply(agent, decision), true)
  assert.deepEqual(agent.written, [{ provider: 'p', model: 'seer', reasoningEffort: 'high' }])
})

test('apply: a decision that changes nothing writes nothing', async () => {
  const agent = fakeAgent({ model: 'seer' })
  const routing = router()
  const decision = await routing.evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: {} }],
  })
  assert.equal(decision.changed, false)
  assert.equal(routing.apply(agent, decision), false)
  assert.deepEqual(agent.written, [])
})

test('apply: a rejected selection is contained, not thrown', () => {
  const routing = router()
  const agent = fakeAgent({ model: 'blind' })
  agent.model.select = () => { throw new Error('session locked by another writer') }
  const decision = { changed: true, route: { provider: 'p', model: 'seer' }, effort: undefined }
  assert.equal(routing.apply(agent, decision), false)
})

test('apply: an effort-only decision keeps the current model', async () => {
  const agent = fakeAgent({ model: 'seer', reasoningEffort: 'high' })
  const routing = router()
  const decision = await routing.evaluate(agent, {
    source: { kind: 'user' },
    content: [{ type: 'text', text: '你好' }],
  })
  assert.equal(decision.changed, true)
  assert.equal(decision.route, undefined)
  assert.equal(routing.apply(agent, decision), true)
  assert.deepEqual(agent.written, [{ provider: 'p', model: 'seer', reasoningEffort: 'low' }])
})

test('remember/forget: the recommendation is per session', async () => {
  const routing = router()
  const decision = await routing.evaluate(fakeAgent(), {
    source: { kind: 'user' },
    content: [{ type: 'text', text: '你好' }],
  })
  routing.remember('session-1', decision)
  assert.equal(routing.recommendationOf('session-1'), decision)
  routing.forget('session-1')
  assert.equal(routing.recommendationOf('session-1'), undefined)
})

test('apply: a selection that silently fails to land reports false', () => {
  // `select()` can be accepted while the route stays unusable. For an image
  // prompt that difference is a refused turn, so the outcome is read back.
  const routing = router()
  const agent = fakeAgent({ model: 'blind' })
  const realSelect = agent.model.select
  agent.model.select = () => { /* accepted, but nothing changes */ }
  const decision = { changed: true, route: { provider: 'other', model: 'seer' }, effort: undefined }
  assert.equal(routing.apply(agent, decision), false)
  void realSelect
})

test('apply: a selection that lands reports true', async () => {
  const routing = router()
  const agent = fakeAgent({ model: 'blind' })
  const decision = { changed: true, route: { provider: 'p', model: 'seer' }, effort: undefined }
  assert.equal(routing.apply(agent, decision), true)
  assert.equal(agent.model.current().model, 'seer')
})

test('evaluate: an image prompt with no text still carries a need', async () => {
  const decision = await router().evaluate(fakeAgent(), {
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: {} }],
  })
  assert.equal(decision?.need, 'image')
})
