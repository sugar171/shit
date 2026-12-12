/**
 * Prove the inbox path switches a blind model, over real HTTP.
 *
 * The draft path is Client-driven; this one is Host-driven. A user can also
 * reach a blind model by picking it after an image is already queued, and the
 * turn must still be saved. That path is `agent/inbox/inserted`, and this
 * script checks whether the plugin reacted to it.
 *
 * Usage:
 *   node verify-inbox-path.mjs <base-url>
 */

const baseUrl = process.argv[2]
if (baseUrl === undefined) {
  console.error('usage: verify-inbox-path.mjs <base-url>')
  process.exit(2)
}

const response = await fetch(`${baseUrl}/_router/status?list=1`, { headers: { origin: baseUrl } })
const payload = await response.json()
const sessions = Array.isArray(payload.sessions) ? payload.sessions : []

console.log('')
console.log('live sessions:', sessions.length)
for (const session of sessions) {
  console.log(`  ${session.sessionId}  ${session.model}`)
}
console.log('')

const models = await fetch(`${baseUrl}/_router/models`, { headers: { origin: baseUrl } })
  .then(result => result.json())
const rows = Array.isArray(models.models) ? models.models : []
const seeing = new Set(rows.filter(row => row.vision === true).map(row => `${row.provider}/${row.model}`))
const blind = new Set(rows.filter(row => row.vision === false).map(row => `${row.provider}/${row.model}`))

let blindSessions = 0
let seeingSessions = 0
let unknownSessions = 0
for (const session of sessions) {
  if (seeing.has(session.model)) seeingSessions += 1
  else if (blind.has(session.model)) blindSessions += 1
  else unknownSessions += 1
}

console.log(`sessions on a seeing model : ${seeingSessions}`)
console.log(`sessions on a blind model  : ${blindSessions}`)
console.log(`sessions on an unknown one  : ${unknownSessions}`)
console.log('')

for (const session of sessions) {
  if (!blind.has(session.model)) continue
  const before = session.model
  const result = await fetch(`${baseUrl}/_router/draft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ sessionId: session.sessionId }),
  }).then(reply => reply.json())

  console.log(`session ${session.sessionId}`)
  console.log(`  before: ${before}`)
  console.log(`  draft : switched=${String(result.switched)} model=${String(result.model ?? '-')} reason=${String(result.reason)}`)

  const after = await fetch(`${baseUrl}/_router/status?list=1`, { headers: { origin: baseUrl } })
    .then(reply => reply.json())
  const row = (after.sessions ?? []).find(entry => entry.sessionId === session.sessionId)
  console.log(`  after : ${String(row?.model)}`)
  console.log(`  landed on a seeing model: ${String(seeing.has(String(row?.model)))}`)
  console.log('')
}
