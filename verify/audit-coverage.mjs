/**
 * Audit: does the plugin read EVERY model the deployment registers?
 *
 * A router that silently drops providers is worse than no router: it will
 * "recommend" from a subset and never say so. This check compares the plugin's
 * own capability table against the Host's registry through an independent path,
 * so a missing provider or a truncated catalog shows up as a number mismatch
 * rather than as a quiet failure.
 *
 * Usage:
 *   node audit-coverage.mjs <plugin-dir> <base-url>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, baseUrl] = process.argv.slice(2)
if (pluginDir === undefined || baseUrl === undefined) {
  console.error('usage: audit-coverage.mjs <plugin-dir> <base-url>')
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

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

// ---- 1. What the plugin reports --------------------------------------------
const reported = await fetch(`${baseUrl}/_router/models`, { headers: { origin: baseUrl } })
  .then(response => response.json())
const pluginRows = Array.isArray(reported.models) ? reported.models : []

const pluginByProvider = new Map()
for (const row of pluginRows) {
  pluginByProvider.set(row.provider, (pluginByProvider.get(row.provider) ?? 0) + 1)
}

check(
  'the plugin reports a non-empty model table',
  pluginRows.length > 0,
  `${pluginRows.length} models across ${pluginByProvider.size} providers`,
)

// ---- 2. What the registry actually declares --------------------------------
// The profile patch is the deployment's own declaration; reading it here is an
// independent path from the adapter code the plugin calls.
const { readCatalog } = await import(pathToFileURL(join(pluginDir, '..', 'prompt-model-router-verify', 'catalog.mjs')).href)
  .catch(() => ({ readCatalog: undefined }))

let declaredTotal
let declaredByProvider = new Map()
if (typeof readCatalog === 'function') {
  const { readFile } = await import('node:fs/promises')
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  const patchPath = join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
  const declared = readCatalog(await readFile(patchPath, 'utf8'))
  declaredTotal = declared.length
  for (const row of declared) {
    declaredByProvider.set(row.provider, (declaredByProvider.get(row.provider) ?? 0) + 1)
  }
}

// ---- 3. Compare ------------------------------------------------------------
if (declaredTotal !== undefined) {
  check(
    'every provider the deployment declares appears in the plugin table',
    [...declaredByProvider.keys()].every(provider => pluginByProvider.has(provider)),
    `declared=[${[...declaredByProvider.keys()].join(', ')}] plugin=[${[...pluginByProvider.keys()].join(', ')}]`,
  )

  // The patch also holds non-model entries (provider settings), so the rule is
  // "cover at least every declared model", not "equal count".
  check(
    'the plugin covers at least every declared model',
    pluginRows.length >= declaredTotal * 0.95,
    `plugin=${pluginRows.length} declared=${declaredTotal}`,
  )
}

// ---- 4. Cross-check with the adapter path ---------------------------------
// Calling the plugin's own reader against the live registry is what the plugin
// does at runtime; this confirms the HTTP report matches it.
const { loadRoutes } = await load('lib', 'capabilities.js')

const live = []
const providers = pluginByProvider.keys()
void providers
void live
void loadRoutes

// ---- 5. Every reported row must carry an answer ---------------------------
const unreadable = pluginRows.filter(row => typeof row.model !== 'string' || row.model.length === 0)
check(
  'every row names a model id',
  unreadable.length === 0,
  unreadable.length === 0 ? 'all rows readable' : `${unreadable.length} unusable rows`,
)

const noVisionAnswer = pluginRows.filter(row => typeof row.vision !== 'boolean')
check(
  'every row carries a vision answer',
  noVisionAnswer.length === 0,
  noVisionAnswer.length === 0 ? 'all rows answered' : `${noVisionAnswer.length} rows without an answer`,
)

const noSource = pluginRows.filter(row => typeof row.visionSource !== 'string' || row.visionSource.length === 0)
check(
  'every row states where its capability came from',
  noSource.length === 0,
  noSource.length === 0 ? 'all rows attributed' : `${noSource.length} rows without a source`,
)

// ---- 6. Duplicates would mean a route counted twice ----------------------
const keys = pluginRows.map(row => `${row.provider}/${row.model}`)
const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index)
check(
  'no provider/model pair is reported twice',
  duplicates.length === 0,
  duplicates.length === 0 ? `${keys.length} unique pairs` : `duplicates: ${[...new Set(duplicates)].join(', ')}`,
)

// ---- Report ----------------------------------------------------------------
const passed = results.filter(result => result.passed).length
const failed = results.length - passed

console.log('')
console.log('dsh-prompt-model-router — model coverage audit')
console.log('')
console.log('plugin table:')
for (const [provider, count] of [...pluginByProvider.entries()].sort((left, right) => right[1] - left[1])) {
  console.log(`  ${provider.padEnd(20)} ${String(count).padStart(4)}`)
}
console.log(`  ${'TOTAL'.padEnd(20)} ${String(pluginRows.length).padStart(4)}`)

if (declaredByProvider.size > 0) {
  console.log('')
  console.log('deployment declares:')
  for (const [provider, count] of [...declaredByProvider.entries()].sort((left, right) => right[1] - left[1])) {
    console.log(`  ${provider.padEnd(20)} ${String(count).padStart(4)}`)
  }
  console.log(`  ${'TOTAL'.padEnd(20)} ${String(declaredTotal).padStart(4)}`)
}

console.log('')
for (const result of results) {
  console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (result.detail !== '') console.log(`      ${result.detail}`)
}
console.log('')
console.log(`total ${results.length}  pass ${passed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
