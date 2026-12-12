/**
 * Prove the switch decision against the deployment's REAL capability table,
 * for EVERY model that cannot read an image.
 *
 * The live session cannot be moved to a blind model from outside the auth gate,
 * so this check runs the plugin's own policy over the table the Host reports.
 * It answers the question exhaustively rather than by example: for each of the
 * deployment's blind models, does the router pick a seeing model, and which one?
 *
 * Usage:
 *   node verify-all-blind.mjs <plugin-dir> <base-url>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, baseUrl] = process.argv.slice(2)
if (pluginDir === undefined || baseUrl === undefined) {
  console.error('usage: verify-all-blind.mjs <plugin-dir> <base-url>')
  process.exit(2)
}

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

const { decide } = await load('lib', 'decide.js')

const report = await fetch(`${baseUrl}/_router/models`, { headers: { origin: baseUrl } })
  .then(response => response.json())
const rows = Array.isArray(report.models) ? report.models : []

/** Normalize one reported row into the route record the policy consumes. */
function toRoute(row) {
  return {
    provider: row.provider,
    model: row.model,
    name: row.name,
    vision: row.vision,
    visionKnown: row.visionKnown,
    visionSource: row.visionSource,
    contextWindow: row.contextWindow,
    efforts: row.efforts,
    defaultEffort: row.efforts[0],
  }
}

const routes = rows.map(toRoute)
const blind = routes.filter(route => route.vision === false)
const seeing = routes.filter(route => route.vision === true)

const problems = []
let switched = 0
let alreadyAble = 0

for (const route of blind) {
  const decision = decide({
    need: 'image',
    current: { provider: route.provider, model: route.model },
    routes,
    policy: { allowCrossProvider: false },
  })

  if (!decision.applicable) {
    problems.push(`${route.provider}/${route.model}: no seeing model chosen (${decision.reason})`)
    continue
  }
  if (decision.changed !== true) {
    problems.push(`${route.provider}/${route.model}: decided no change (${decision.reason})`)
    continue
  }
  if (decision.route === undefined || decision.route.vision !== true) {
    problems.push(`${route.provider}/${route.model}: target is not a seeing model (${decision.route?.model ?? 'none'})`)
    continue
  }
  if (decision.route.provider === route.provider && decision.route.model === route.model) {
    problems.push(`${route.provider}/${route.model}: target is itself`)
    continue
  }
  switched += 1
}

// A model that already sees must NOT be moved.
for (const route of seeing) {
  const decision = decide({
    need: 'image',
    current: { provider: route.provider, model: route.model },
    routes,
    policy: { allowCrossProvider: false },
  })
  if (decision.changed === true) {
    problems.push(`${route.provider}/${route.model}: seeing model was moved to ${decision.route?.model ?? '?'}`)
    continue
  }
  alreadyAble += 1
}

// ---- Where do blind models actually land? --------------------------------
const landing = new Map()
for (const route of blind) {
  const decision = decide({
    need: 'image',
    current: { provider: route.provider, model: route.model },
    routes,
    policy: { allowCrossProvider: false },
  })
  const key = decision.route === undefined
    ? '(none)'
    : `${decision.route.provider}/${decision.route.model}`
  landing.set(key, (landing.get(key) ?? 0) + 1)
}

console.log('')
console.log('dsh-prompt-model-router — exhaustive blind-model check')
console.log('')
console.log(`registered models : ${routes.length}`)
console.log(`can read images   : ${seeing.length}`)
console.log(`cannot read images: ${blind.length}`)
console.log('')
console.log(`blind models routed to a seeing model : ${switched}`)
console.log(`seeing models left alone              : ${alreadyAble}`)
console.log('')
console.log('where blind models land:')
for (const [target, count] of [...landing.entries()].sort((left, right) => right[1] - left[1])) {
  console.log(`  ${target.padEnd(42)} ${count}`)
}
console.log('')

if (problems.length === 0) {
  console.log(`PASS  all ${routes.length} models behave correctly`)
  console.log('')
  process.exit(0)
}

console.log(`FAIL  ${problems.length} problems:`)
for (const problem of problems.slice(0, 20)) console.log(`  ${problem}`)
if (problems.length > 20) console.log(`  … and ${problems.length - 20} more`)
console.log('')
process.exit(1)
