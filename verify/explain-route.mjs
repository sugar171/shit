/**
 * Show where a blind model would be routed for an image, using the live table.
 *
 * This answers the question a user actually asks: "I picked a model that cannot
 * read my image — which one will you pick for me, and why that one?" It reads
 * the deployment's own capability table and runs the real policy over it.
 *
 * Usage:
 *   node explain-route.mjs <base-url> <provider/model>
 */

const [baseUrl, target] = process.argv.slice(2)
if (baseUrl === undefined || target === undefined) {
  console.error('usage: explain-route.mjs <base-url> <provider/model>')
  process.exit(2)
}

const slash = target.indexOf('/')
if (slash === -1) {
  console.error('target must be <provider>/<model>')
  process.exit(2)
}
const provider = target.slice(0, slash)
const model = target.slice(slash + 1)

const response = await fetch(`${baseUrl}/_router/models`, { headers: { origin: baseUrl } })
const payload = await response.json()
const rows = Array.isArray(payload.models) ? payload.models : []

const current = rows.find(row => row.provider === provider && row.model === model)
if (current === undefined) {
  console.error(`model ${target} is not registered in this deployment`)
  process.exit(1)
}

console.log('')
console.log(`current: ${provider}/${model}`)
console.log(`  can read images : ${current.vision === true ? 'yes' : 'no'}`)
console.log(`  capability from : ${current.visionSource}`)
console.log(`  reasoning levels: ${current.efforts.length === 0 ? 'none' : current.efforts.join(', ')}`)
console.log(`  context window  : ${current.contextWindow === 0 ? 'unknown' : current.contextWindow}`)
console.log('')

if (current.vision === true) {
  console.log('This model can already read an image, so an image prompt needs no switch.')
  process.exit(0)
}

// Reproduce the ranking the plugin uses: capability class first, then more
// reasoning levels, then a wider window.
const candidates = rows
  .filter(row => row.vision === true)
  .map(row => ({ ...row, score: row.efforts.length * 2 + (row.contextWindow > 0 ? 1 : 0) }))
  .sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    if (right.contextWindow !== left.contextWindow) return right.contextWindow - left.contextWindow
    return left.model.localeCompare(right.model)
  })

if (candidates.length === 0) {
  console.log('No registered model can read an image; the prompt cannot be served.')
  process.exit(0)
}

console.log(`This model cannot read an image, so it would switch to the best of ${candidates.length} capable models:`)
console.log('')
for (const [index, row] of candidates.slice(0, 5).entries()) {
  const levels = row.efforts.length === 0 ? 'no reasoning levels' : row.efforts.join('/')
  const window = row.contextWindow === 0 ? 'window unknown' : `${row.contextWindow} ctx`
  const marker = index === 0 ? '  ← chosen' : ''
  console.log(`  ${index + 1}. ${row.provider}/${row.model}  ${levels} · ${window}${marker}`)
}
if (candidates.length > 5) console.log(`  … and ${candidates.length - 5} more`)
console.log('')
