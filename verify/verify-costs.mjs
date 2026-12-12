/**
 * Show the cost table the plugin will actually use on this deployment.
 *
 * The point is to prove two things at once: that a provider publishing a
 * multiplier is priced, and that a provider publishing nothing is NOT priced —
 * so it keeps competing on capability instead of silently losing every tie.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> verify-costs.mjs <plugin-dir>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: verify-costs.mjs <plugin-dir>')
  process.exit(2)
}

const { loadProfileCosts, relativeCost, compareCost } = await import(
  pathToFileURL(join(pluginDir, 'lib', 'cost.js')).href
)

const base = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:58170'
const report = await fetch(`${base}/_router/models`, { headers: { origin: base } })
  .then(response => response.json())
  .catch(() => undefined)

const costs = loadProfileCosts()
const declared = Object.keys(costs)

console.log('')
console.log('dsh-prompt-model-router — cost table check')
console.log('')
console.log(`DSH_PROFILE_DIR : ${process.env.DSH_PROFILE_DIR ?? '(unset)'}`)
console.log(`priced models   : ${declared.length}`)
console.log('')

if (declared.length > 0) {
  console.log('--- declared multipliers ---')
  for (const [model, multiplier] of Object.entries(costs).sort((left, right) => left[1] - right[1])) {
    console.log(`  ${model.padEnd(28)} ×${multiplier}`)
  }
  console.log('')
}

const rows = Array.isArray(report?.models) ? report.models : []
if (rows.length > 0) {
  const priced = rows.filter(row => relativeCost(row.model, costs) !== undefined)
  const unpriced = rows.filter(row => relativeCost(row.model, costs) === undefined)
  console.log(`registered models : ${rows.length}`)
  console.log(`  priced          : ${priced.length}`)
  console.log(`  unpriced        : ${unpriced.length}`)
  console.log('')

  // Group by provider so a provider that publishes nothing is visible.
  const byProvider = new Map()
  for (const row of rows) {
    const entry = byProvider.get(row.provider) ?? { priced: 0, unpriced: 0 }
    if (relativeCost(row.model, costs) !== undefined) entry.priced += 1
    else entry.unpriced += 1
    byProvider.set(row.provider, entry)
  }
  console.log('--- per provider ---')
  for (const [provider, entry] of byProvider) {
    const note = entry.priced === 0 ? '  ← declares nothing, prices count as equal' : ''
    console.log(`  ${provider.padEnd(20)} priced=${String(entry.priced).padStart(3)} unpriced=${String(entry.unpriced).padStart(3)}${note}`)
  }
  console.log('')

  // The behaviour that matters: an unpriced model must not lose on price alone.
  const sample = unpriced[0]
  if (sample !== undefined && priced.length > 0) {
    const left = relativeCost(sample.model, costs)
    const right = relativeCost(priced[0].model, costs)
    const verdict = compareCost(left, right) === 0
      ? 'PASS  an unpriced model ties with a priced one (price decides nothing)'
      : 'FAIL  an unpriced model was ranked on a guessed price'
    console.log(`  ${verdict}`)
    console.log(`        ${sample.provider}/${sample.model} (unpriced) vs ${priced[0].provider}/${priced[0].model} (×${right})`)
    console.log('')
  }
}

process.exit(0)
