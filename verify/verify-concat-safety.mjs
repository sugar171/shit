/**
 * Prove the Client artifact survives being concatenated twice.
 *
 * A combo bundle joins several plugin scripts into one shared scope, and the
 * browser can have a cached copy and a fresh copy in flight at once. A
 * top-level `const` in either copy then collides and the whole bundle dies with
 * "Identifier has already been declared" before any component mounts — which
 * looks exactly like a plugin that never loaded.
 *
 * Usage:
 *   node verify-concat-safety.mjs <plugin-dir>
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: verify-concat-safety.mjs <plugin-dir>')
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

const source = await readFile(join(pluginDir, 'client.js'), 'utf8')

// ---- 1. No top-level binding may exist ------------------------------------
// Any `const`/`let`/`var`/`function` at column zero lives in the shared scope.
const topLevel = source.split(/\r?\n/)
  .map((line, index) => ({ line, number: index + 1 }))
  .filter(entry => /^(const|let|var|function|class)\s/.test(entry.line))

check(
  'the artifact declares no top-level binding',
  topLevel.length === 0,
  topLevel.length === 0
    ? 'every statement is block-scoped or inside the factory'
    : `found: ${topLevel.map(entry => `${entry.number}:${entry.line.trim().slice(0, 40)}`).join(' | ')}`,
)

// ---- 2. The script must evaluate twice in one scope ----------------------
/**
 * Evaluate a script the way the browser evaluates a combo bundle.
 * @param {string} text - the concatenated script.
 * @returns {{loaded: string[], error: Error | undefined}} the outcome.
 */
function evaluateTwice(text) {
  const loaded = []
  const windowStub = { __ModuleLoader__: { load: spec => loaded.push(spec.id) } }
  const documentStub = { documentElement: { lang: 'en' } }
  const fetchStub = async () => ({ ok: false, json: async () => ({}) })
  try {
    // One shared scope, the same script text twice — exactly what a stale cache
    // plus a fresh fetch produces.
    new Function('window', 'document', 'fetch', `${text}\n;\n${text}`)(
      windowStub, documentStub, fetchStub,
    )
    return { loaded, error: undefined }
  } catch (error) {
    return { loaded, error }
  }
}

const doubled = evaluateTwice(source)
check(
  'the artifact evaluates twice in one shared scope',
  doubled.error === undefined,
  doubled.error === undefined
    ? `load() called ${doubled.loaded.length} times`
    : `${doubled.error.name}: ${doubled.error.message}`,
)

// ---- 3. Each evaluation still registers one factory ----------------------
check(
  'both evaluations register their own factory',
  doubled.error === undefined && doubled.loaded.length === 2,
  `calls=${doubled.loaded.length}`,
)

// ---- 4. Every registered id is this package ------------------------------
check(
  'every registration names this package',
  doubled.loaded.every(id => id === 'dsh-prompt-model-router'),
  JSON.stringify(doubled.loaded),
)

// ---- Report ---------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed
console.log('')
console.log('dsh-prompt-model-router — concatenation safety')
console.log('plugin:', pluginDir)
console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
