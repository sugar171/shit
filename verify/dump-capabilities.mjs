/**
 * Ask the live Host what every registered model declares.
 *
 * The plugin already knows the answer (it built the table to route), so this
 * reads the same table the router uses instead of guessing at capabilities.
 * It exists to answer one question precisely: which models can actually read an
 * image in this deployment, and which cannot.
 *
 * Usage:
 *   node dump-capabilities.mjs <base-url>
 */

const baseUrl = process.argv[2]
if (baseUrl === undefined) {
  console.error('usage: dump-capabilities.mjs <base-url>')
  process.exit(2)
}

const response = await fetch(`${baseUrl}/_router/models`, { headers: { origin: baseUrl } })
if (!response.ok) {
  console.error(`endpoint answered ${response.status}`)
  process.exit(1)
}

const payload = await response.json()
const rows = Array.isArray(payload.models) ? payload.models : []

const seeing = rows.filter(row => row.vision === true)
const blind = rows.filter(row => row.vision === false && row.visionKnown === true)
const unknown = rows.filter(row => row.visionKnown !== true)

console.log('')
console.log('registered models:', rows.length)
console.log('  can read images :', seeing.length)
console.log('  declared text-only:', blind.length)
console.log('  capability unknown:', unknown.length)
console.log('')

console.log('--- CAN READ IMAGES ---')
for (const row of seeing) {
  console.log(`  ${row.provider}/${row.model}  via=${row.visionSource}`)
}

if (blind.length > 0) {
  console.log('')
  console.log('--- DECLARED TEXT-ONLY (first 20) ---')
  for (const row of blind.slice(0, 20)) {
    console.log(`  ${row.provider}/${row.model}  via=${row.visionSource}`)
  }
  if (blind.length > 20) console.log(`  … and ${blind.length - 20} more`)
}

if (unknown.length > 0) {
  console.log('')
  console.log('--- UNKNOWN (first 20) ---')
  for (const row of unknown.slice(0, 20)) {
    console.log(`  ${row.provider}/${row.model}`)
  }
  if (unknown.length > 20) console.log(`  … and ${unknown.length - 20} more`)
}
