/**
 * Check that the Client artifact is loadable the way the browser loader loads it.
 *
 * A client plugin is delivered as one script that calls
 * `window.__ModuleLoader__.load({ id, factory })`. If that script throws at
 * evaluation time, or if the id does not equal the package name, the browser
 * silently registers nothing — which looks exactly like a plugin whose UI never
 * appears. This script reproduces both conditions.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> verify-client-load.mjs <plugin-dir>
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: verify-client-load.mjs <plugin-dir>')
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

const manifest = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))
const source = await readFile(join(pluginDir, 'client.js'), 'utf8')

// ---- 1. The manifest must point at a file that exists ----------------------
const clientExport = typeof manifest.exports?.['./client'] === 'string'
  ? manifest.exports['./client']
  : manifest.exports?.['./client']?.default

check(
  'exports["./client"] names a file',
  typeof clientExport === 'string' && clientExport.length > 0,
  String(clientExport),
)

const clientPath = join(pluginDir, String(clientExport ?? '').replace('./', ''))
const reachable = await readFile(clientPath, 'utf8').then(() => true, () => false)
check('that file exists on disk', reachable, clientPath)

// ---- 2. The script must run without throwing -------------------------------
const loaded = []
const windowStub = {
  __ModuleLoader__: {
    load(spec) { loaded.push(spec) },
  },
}

let threw
try {
  // The browser evaluates this artifact as a classic script in module scope.
  const evaluate = new Function('window', 'document', source)
  evaluate(windowStub, { documentElement: { lang: 'en' } })
} catch (error) {
  threw = error
}

check(
  'the artifact evaluates without throwing',
  threw === undefined,
  threw === undefined ? 'clean' : `${threw.name}: ${threw.message}`,
)

check(
  'it calls __ModuleLoader__.load exactly once',
  loaded.length === 1,
  `calls=${loaded.length}`,
)

// ---- 3. The id must equal the package name --------------------------------
const spec = loaded[0]
check(
  'the loader id equals the package name',
  spec?.id === manifest.name,
  `id=${String(spec?.id)} name=${manifest.name}`,
)

// ---- 4. The factory must build an app with the slots service --------------
let app
let factoryError
try {
  app = spec.factory((name) => {
    if (name === 'react') {
      const React = {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: value => [value, () => {}],
        useEffect: () => {},
        useRef: value => ({ current: value }),
        useCallback: fn => fn,
      }
      return React
    }
    throw new Error(`unexpected require("${name}")`)
  })
} catch (error) {
  factoryError = error
}

check(
  'the factory runs with only react available',
  factoryError === undefined,
  factoryError === undefined ? 'clean' : `${factoryError.name}: ${factoryError.message}`,
)

check(
  'the returned app declares its inject list',
  Array.isArray(app?.inject) && app.inject.length > 0,
  JSON.stringify(app?.inject),
)

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — Client artifact load check')
console.log('plugin:', pluginDir)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
