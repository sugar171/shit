/**
 * Verify the Client half against the slot contract it is written for.
 *
 * The browser GUI cannot be reached from here (ordinary browser access is off
 * in this Desktop installation), so the component is rendered directly with the
 * owner values `conversation.input.dock` really passes. That is what proves the
 * guard reads the draft from the right place — the failure this catches is a
 * component that renders but never sees an attachment.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> verify-client.mjs <plugin-dir>
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: verify-client.mjs <plugin-dir>')
  process.exit(2)
}

const results = []

/**
 * Record one check.
 * @param {string} name - what was checked.
 * @param {boolean} passed - whether it held.
 * @param {string} [detail] - evidence.
 */
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
}

// ---- A minimal browser the factory can run against --------------------------
const slots = []
const moduleRegistry = new Map()

/** Capture one loaded module definition. */
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      moduleRegistry.set(spec.id, spec)
    },
  },
}

globalThis.document = { documentElement: { lang: 'en' } }
globalThis.fetch = async () => ({ ok: false, json: async () => ({}) })

/** The React stand-in: enough to drive effects and read element trees. */
function reactStandIn() {
  const effects = []
  const states = []
  const refs = []
  let cursor = 0

  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
    }),
    useState: (initial) => {
      const index = cursor++
      if (states[index] === undefined) states[index] = { value: initial }
      const cell = states[index]
      return [cell.value, (next) => {
        cell.value = typeof next === 'function' ? next(cell.value) : next
      }]
    },
    useEffect: (fn, deps) => {
      effects.push({ fn, deps })
    },
    useRef: (initial) => {
      const index = cursor++
      if (refs[index] === undefined) refs[index] = { current: initial }
      return refs[index]
    },
    useCallback: fn => fn,
  }

  return {
    React,
    reset() {
      effects.length = 0
      states.length = 0
      refs.length = 0
      cursor = 0
    },
    runEffects() {
      const pending = [...effects]
      effects.length = 0
      for (const effect of pending) {
        const cleanup = effect.fn()
        if (typeof cleanup === 'function') effect.cleanup = cleanup
      }
      cursor = 0
    },
  }
}

const harness = reactStandIn()
moduleRegistry.set('react', { default: harness.React, ...harness.React })

// ---- Load the Client module ------------------------------------------------
const source = await readFile(join(pluginDir, 'client.js'), 'utf8')
const windowStub = globalThis.window
let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      loaded = spec
    },
  },
}

// The factory calls `require`, which the browser module table provides; this
// stand-in answers it the same way.
const requireStandIn = (name) => {
  if (name === 'react') return harness.React
  throw new Error(`unexpected require: ${name}`)
}

// Evaluate the module the way the loader would: as a script that calls load().
const runScript = new Function('window', 'require', source)
runScript(globalThis.window, requireStandIn)

check(
  'client.js registers one module factory',
  loaded !== undefined && typeof loaded.factory === 'function',
  loaded === undefined ? 'no load() call' : `id=${loaded.id}`,
)

const app = loaded === undefined ? undefined : loaded.factory(requireStandIn)

check(
  'the factory injects the slots service',
  Array.isArray(app?.inject) && app.inject.includes('slots'),
  JSON.stringify(app?.inject),
)

// ---- Capture the registrations it makes ------------------------------------
const registrations = []
const ctx = {
  slots: {
    inject(key, install) {
      registrations.push({ key, install })
      install()
    },
    register(options, component) {
      registrations.push({ name: options.name, id: options.id, order: options.order, component })
      return () => {}
    },
  },
}

app.apply(ctx)

const imageGuard = registrations.find(entry => entry.id === 'prompt-model-router-guard')
const failoverGuard = registrations.find(entry => entry.id === 'prompt-model-router-failover')
const menu = registrations.find(entry => entry.name === 'conversation.input.model.options')

check(
  'the draft guard registers into conversation.input.dock',
  imageGuard !== undefined && typeof imageGuard.component === 'function',
  imageGuard === undefined ? 'not registered' : `id=${imageGuard.id}`,
)

check(
  'the failover prompt registers into conversation.input.dock',
  failoverGuard !== undefined && typeof failoverGuard.component === 'function',
  failoverGuard === undefined ? 'not registered' : `id=${failoverGuard.id}`,
)

check(
  'the routing row registers into conversation.input.model.options',
  menu !== undefined && typeof menu.component === 'function',
  menu === undefined ? 'not registered' : `id=${menu.id}`,
)

// ---- Drive the guard with the owner values the slot actually passes ---------
if (imageGuard !== undefined) {
  const Guard = imageGuard.component

  // No attachments: the guard renders nothing and calls no endpoint.
  harness.reset()
  let tree = Guard({ session: { sessionId: 's1' }, input: { attachmentIds: [] } })
  check('the guard renders nothing for an empty draft', tree === null, String(tree))

  // With an attachment: the guard asks the Host, exactly as the real flow does.
  // The mount ping is a separate call, so only draft calls are counted here.
  let draftCalls = 0
  let lastBody
  globalThis.fetch = async (url, options) => {
    const path = String(url)
    if (path.includes('/_router/ping')) return { ok: true, json: async () => ({ ok: true }) }
    if (path.includes('/_router/status')) {
      // The failover guard polls this endpoint; it is not a draft call.
      return { ok: true, json: async () => ({ ok: true, failover: null }) }
    }
    draftCalls += 1
    lastBody = options?.body
    return {
      ok: true,
      json: async () => ({ ok: true, switched: true, model: 'vision-pro', reason: 'image-needs-vision' }),
    }
  }

  harness.reset()
  tree = Guard({
    session: { sessionId: 's1' },
    input: { attachmentIds: ['a1'] },
  })
  harness.runEffects()
  await new Promise(resolve => setTimeout(resolve, 10))

  check(
    'the guard calls /_router/draft once an attachment exists',
    draftCalls === 1,
    `draftCalls=${draftCalls} body=${lastBody}`,
  )

  check(
    'the guard sends the session identity the slot provided',
    typeof lastBody === 'string' && JSON.parse(lastBody).sessionId === 's1',
    String(lastBody),
  )
}

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — Client slot verification')
console.log('plugin:', pluginDir)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
