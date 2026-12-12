/**
 * Exhaustive routing proof over the deployment's real capability table.
 *
 * The live session cannot be moved to an arbitrary model from outside the
 * auth gate, so this runs the plugin's own policy over every model the Host
 * reports. It answers the question exhaustively: for EVERY model that cannot
 * read an image, where does the router send the prompt, and does it stay put
 * when the model already can?
 *
 * Usage:
 *   node verify-every-model.mjs <plugin-dir> <base-url> [--list]
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, baseUrl, ...flags] = process.argv.slice(2)
if (pluginDir === undefined || baseUrl === undefined) {
  console.error('usage: verify-every-model.mjs <plugin-dir> <base-url> [--list]')
  process.exit(2)
}
const showAll = flags.includes('--list')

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

/** Every blind model's routing outcome. */
const switched = []
const problems = []

for (const route of blind) {
  const decision = decide({
    need: 'image',
    current: { provider: route.provider, model: route.model },
    routes,
    policy: { allowCrossProvider: false },
  })
  const target = decision.route === undefined
    ? undefined
    : `${decision.route.provider}/${decision.route.model}`

  if (!decision.applicable) {
    problems.push(`${route.provider}/${route.model}: not applicable (${decision.reason})`)
    continue
  }
  if (decision.changed !== true) {
    problems.push(`${route.provider}/${route.model}: no change (${decision.reason})`)
    continue
  }
  if (decision.route === undefined || decision.route.vision !== true) {
    problems.push(`${route.provider}/${route.model}: target cannot see (${target ?? 'none'})`)
    continue
  }
  switched.push({ from: `${route.provider}/${route.model}`, to: target })
}

/** Every seeing model must stay where it is. */
const stayed = []
for (const route of seeing) {
  const decision = decide({
    need: 'image',
    current: { provider: route.provider, model: route.model },
    routes,
    policy: { allowCrossProvider: false },
  })
  if (decision.changed === true) {
    problems.push(`${route.provider}/${route.model}: moved to ${decision.route?.model ?? '?'}`)
    continue
  }
  stayed.push(`${route.provider}/${route.model}`)
}

console.log('')
console.log('dsh-prompt-model-router — exhaustive routing proof')
console.log('')
console.log(`registered models          : ${routes.length}`)
console.log(`can read images           : ${seeing.length}`)
console.log(`cannot read images        : ${blind.length}`)
console.log(`blind models switched     : ${switched.length}`)
console.log(`seeing models left alone  : ${stayed.length}`)
console.log('')

if (showAll) {
  console.log('--- every blind model and where it goes ---')
  for (const row of switched) console.log(`  ${row.from.padEnd(46)} → ${row.to}`)
  console.log('')
  console.log('--- every seeing model that stays put ---')
  for (const row of stayed) console.log(`  ${row}`)
  console.log('')
}

if (problems.length === 0) {
  console.log(`PASS  every one of the ${routes.length} models behaves correctly`)
  console.log('')
  process.exit(0)
}

console.log(`FAIL  ${problems.length} problems:`)
for (const problem of problems.slice(0, 25)) console.log(`  ${problem}`)
if (problems.length > 25) console.log(`  … and ${problems.length - 25} more`)
console.log('')
process.exit(1)
