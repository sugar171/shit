import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createRouteCache, readVision, toRoute } from '../lib/capabilities.js'
import { knownCapability, KNOWN_MODELS } from '../lib/known-models.js'

test('known models: an exact id resolves', () => {
  const capability = knownCapability('deepseek-v4.1-flash')
  assert.equal(capability?.vision, true)
  assert.match(capability?.source ?? '', /NVIDIA NIM/)
})

test('known models: a dated variant resolves through its family entry', () => {
  assert.equal(knownCapability('deepseek-v4.1-flash-1017')?.vision, true)
  assert.equal(knownCapability('hy4flash-0902')?.vision, true)
})

test('known models: an unlisted model stays unknown rather than guessed', () => {
  assert.equal(knownCapability('kimi-k3-1'), undefined)
  assert.equal(knownCapability('step-5'), undefined)
  assert.equal(knownCapability(''), undefined)
  assert.equal(knownCapability(undefined), undefined)
})

test('known models: every entry states a source', () => {
  for (const [id, capability] of Object.entries(KNOWN_MODELS)) {
    assert.ok(capability.source.length > 0, `${id} must state where its capability comes from`)
    assert.equal(typeof capability.vision, 'boolean')
  }
})

test('readVision: the adapter answer wins over the published table', () => {
  // The adapter says text-only; the published table says multimodal. The
  // adapter is authoritative because it speaks for this exact deployment.
  const answer = readVision({ inputModalities: ['text'], id: 'deepseek-v4.1-flash' }, 'deepseek-v4.1-flash')
  assert.equal(answer.vision, false)
  assert.equal(answer.visionKnown, true)
  assert.equal(answer.source, 'adapter')
})

test('readVision: an undisclosed adapter falls back to the published table', () => {
  const answer = readVision({}, 'deepseek-v4.1-flash')
  assert.equal(answer.vision, true)
  assert.equal(answer.visionKnown, true)
  assert.match(answer.source, /NVIDIA NIM/)
})

test('readVision: an unlisted model with no adapter answer stays unknown', () => {
  const answer = readVision({}, 'some-unlisted-model')
  assert.equal(answer.vision, false)
  assert.equal(answer.visionKnown, false)
  assert.equal(answer.source, 'unknown')
})

test('readVision: an explicit image list is a positive answer', () => {
  const answer = readVision({ inputModalities: ['text', 'image'] })
  assert.equal(answer.vision, true)
  assert.equal(answer.visionKnown, true)
})

test('toRoute: carries the capability source for diagnostics', () => {
  const route = toRoute('p', { id: 'deepseek-v4.1-flash', name: 'Flash' }, {})
  assert.equal(route.vision, true)
  assert.match(route.visionSource, /NVIDIA NIM/)
})

test('toRoute: an unlisted model records an unknown source', () => {
  const route = toRoute('p', { id: 'mystery', name: 'Mystery' }, {})
  assert.equal(route.visionKnown, false)
  assert.equal(route.visionSource, 'unknown')
})

test('route cache: an empty answer is not cached, so a startup race heals', async () => {
  // At process start the plugin mounts before the adapters register; the first
  // read legitimately sees nothing. Caching that empty answer would blind
  // routing for a whole TTL after the registry became usable.
  let calls = 0
  const cache = createRouteCache(async () => {
    calls += 1
    return calls === 1 ? [] : [toRoute('p', { id: 'm' }, {})]
  })

  const first = await cache.current()
  assert.equal(first.length, 0, 'the first read sees an empty registry')

  const second = await cache.current()
  assert.equal(second.length, 1, 'the next read retries instead of trusting the empty answer')
  assert.equal(calls, 2)
})

test('route cache: a non-empty answer is reused within its TTL', async () => {
  let calls = 0
  const cache = createRouteCache(async () => {
    calls += 1
    return [toRoute('p', { id: 'm' }, {})]
  })

  await cache.current()
  await cache.current()
  assert.equal(calls, 1, 'the second read must not rebuild the table')
})

test('route cache: invalidate forces a rebuild', async () => {
  let calls = 0
  const cache = createRouteCache(async () => {
    calls += 1
    return [toRoute('p', { id: 'm' }, {})]
  })

  await cache.current()
  cache.invalidate()
  await cache.current()
  assert.equal(calls, 2)
})
