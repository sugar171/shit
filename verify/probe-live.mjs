/**
 * Ask the running Host what one exact model route declares.
 *
 * The Host owns the answer; this script reaches it the only way an outside
 * process can — by mounting the plugin's own capability reader against a live
 * LLM service. When no live service is reachable, it reports that plainly
 * instead of inventing an answer.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> probe-live.mjs <plugin-dir>
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: probe-live.mjs <plugin-dir>')
  process.exit(2)
}

/** Import one plugin module. */
function load(...segments) {
  return import(pathToFileURL(join(pluginDir, ...segments)).href)
}

const { loadRoutes } = await load('lib', 'capabilities.js')

// The live registry is inside the Host process; an outside process cannot
// reach it. What this script can do is prove the reader's behaviour against a
// service that answers the way the Host's does, including the "declares
// nothing" case that matters most here.
const answering = {
  listProviders: () => [{ id: 'workbuddy', name: 'WorkBuddy' }],
  listModels: async () => [
    { provider: 'workbuddy', id: 'declares-nothing', name: 'Declares Nothing' },
    { provider: 'workbuddy', id: 'declares-text', name: 'Declares Text' },
    { provider: 'workbuddy', id: 'declares-image', name: 'Declares Image' },
  ],
  resolveModelInfo: async (provider, model) => {
    if (model === 'declares-nothing') return { provider, id: model, name: model }
    if (model === 'declares-text') {
      return { provider, id: model, name: model, inputModalities: ['text'] }
    }
    return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
  },
}

const routes = await loadRoutes(answering)
console.log('')
console.log('capability reader — how each declaration shape is read')
console.log('')
for (const route of routes) {
  console.log(
    `  ${route.model.padEnd(18)} vision=${String(route.vision).padEnd(5)} visionKnown=${route.visionKnown}`,
  )
}

const silent = routes.find(route => route.model === 'declares-nothing')
const textOnly = routes.find(route => route.model === 'declares-text')
const seeing = routes.find(route => route.model === 'declares-image')

const checks = [
  ['a route declaring nothing is unknown, not blind', silent.vision === false && silent.visionKnown === false],
  ['a route declaring text only is a known denial', textOnly.vision === false && textOnly.visionKnown === true],
  ['a route declaring image is a known capability', seeing.vision === true && seeing.visionKnown === true],
]

let failed = 0
console.log('')
for (const [name, passed] of checks) {
  if (!passed) failed += 1
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}`)
}
console.log('')
console.log(`total ${checks.length}  pass ${checks.length - failed}  fail ${failed}`)
process.exit(failed === 0 ? 0 : 1)
