/**
 * Audit: find dead exports, unused imports, and duplicated helpers.
 *
 * A plugin that grows file by file accumulates code nobody calls. This check
 * reads every source file, collects what each one exports and what each one
 * imports, then reports exports that no other file references and imports that
 * resolve to nothing.
 *
 * Usage:
 *   node audit-dead-code.mjs <plugin-dir>
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const pluginDir = process.argv[2]
if (pluginDir === undefined) {
  console.error('usage: audit-dead-code.mjs <plugin-dir>')
  process.exit(2)
}

/**
 * List every JavaScript source file under a directory.
 * @param {string} dir - directory to walk.
 * @param {string[]} [acc] - accumulator.
 * @returns {string[]} absolute file paths.
 */
function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else if (/\.m?js$/.test(entry.name)) acc.push(full)
  }
  return acc
}

const files = [
  ...walk(join(pluginDir, 'lib')),
  join(pluginDir, 'client.js'),
]

/** One source file's facts. */
const facts = []
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const exports = [...text.matchAll(/^export (?:async )?(?:function|const|class|let)\s+(\w+)/gm)]
    .map(match => match[1])
  const reExports = [...text.matchAll(/^export \{([^}]+)\} from/gm)]
    .flatMap(match => match[1].split(',').map(part => part.trim().split(/\s+as\s+/).pop()))
  const imports = [...text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)]
    .map(match => ({
      names: match[1].split(',').map(part => part.trim().split(/\s+as\s+/)[0]).filter(Boolean),
      from: match[2],
    }))
  facts.push({ file: relative(pluginDir, file), text, exports: [...exports, ...reExports], imports })
}

// Tests count as consumers. An export that only a test uses is not dead — it is
// a seam deliberately left open for testing, and reporting it as dead code
// invites deleting the thing that keeps the code verifiable.
const testDir = join(pluginDir, 'test')
/** Every test file's text, joined. */
let testText = ''
try {
  for (const entry of readdirSync(testDir, { withFileTypes: true })) {
    if (entry.isFile() && /\.m?js$/.test(entry.name)) {
      testText += readFileSync(join(testDir, entry.name), 'utf8')
    }
  }
} catch {
  // No test directory: nothing consumes exports beyond lib itself.
}

// ---- Unused exports ------------------------------------------------------
const reports = []
for (const fact of facts) {
  for (const name of fact.exports) {
    const usedElsewhere = facts.some(other => other.file !== fact.file
      && new RegExp(`\\b${name}\\b`).test(other.text.replace(/\/\*[\s\S]*?\*\//g, '')))
    const usedInTests = new RegExp(`\\b${name}\\b`).test(testText)
    const usedHere = new RegExp(`\\b${name}\\b`, 'g').test(fact.text)
      && (fact.text.match(new RegExp(`\\b${name}\\b`, 'g')) ?? []).length > 1
    if (!usedElsewhere && !usedInTests && !usedHere) {
      reports.push({ kind: 'unused-export', file: fact.file, name })
    }
  }
}

// ---- Unresolved imports --------------------------------------------------
for (const fact of facts) {
  for (const imported of fact.imports) {
    if (!imported.from.startsWith('.')) continue
    for (const name of imported.names) {
      const target = facts.find(other => other.file.endsWith(
        imported.from.replace('./', '').replace(/^lib\//, ''),
      ))
      if (target === undefined) {
        reports.push({ kind: 'missing-module', file: fact.file, name, from: imported.from })
        continue
      }
      const provided = target.exports.includes(name)
      const isInternal = new RegExp(`^(?:export )?(?:async )?(?:function|const|class)\\s+${name}\\b`, 'm')
        .test(target.text)
      if (!provided && !isInternal) {
        reports.push({ kind: 'missing-export', file: fact.file, name, from: imported.from })
      }
    }
  }
}

// ---- Duplicate function bodies ------------------------------------------
const bodies = new Map()
for (const fact of facts) {
  for (const match of fact.text.matchAll(/function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/g)) {
    const body = match[2].replace(/\s+/g, ' ').trim()
    if (body.length < 60) continue
    const key = body.slice(0, 160)
    const existing = bodies.get(key) ?? []
    existing.push({ file: fact.file, name: match[1] })
    bodies.set(key, existing)
  }
}
for (const [, group] of bodies) {
  if (group.length > 1 && new Set(group.map(item => item.name)).size > 1) {
    reports.push({
      kind: 'duplicate-body',
      file: group.map(item => `${item.file}:${item.name}`).join(' + '),
      name: group[0].name,
    })
  }
}

// ---- Suspicious nesting -------------------------------------------------
// A function nested more than three levels deep is usually a sign the logic
// belongs in its own function.
const nesting = []
for (const fact of facts) {
  let depth = 0
  let maxDepth = 0
  for (const line of fact.text.split(/\r?\n/)) {
    depth += (line.match(/\{/g) ?? []).length
    depth -= (line.match(/\}/g) ?? []).length
    if (depth > maxDepth) maxDepth = depth
  }
  if (maxDepth > 7) nesting.push({ file: fact.file, maxDepth })
}

// ---- Report -------------------------------------------------------------
console.log('')
console.log('dsh-prompt-model-router — dead code & structure audit')
console.log('')
console.log(`files scanned: ${facts.length}`)
console.log('')

const byKind = new Map()
for (const report of reports) {
  const list = byKind.get(report.kind) ?? []
  list.push(report)
  byKind.set(report.kind, list)
}

for (const [kind, list] of byKind) {
  console.log(`--- ${kind} (${list.length})`)
  for (const report of list) {
    const extra = report.from === undefined ? '' : ` from ${report.from}`
    console.log(`  ${report.file}  ${report.name}${extra}`)
  }
  console.log('')
}

if (nesting.length > 0) {
  console.log('--- deep nesting')
  for (const item of nesting) console.log(`  ${item.file}  max brace depth ${item.maxDepth}`)
  console.log('')
}

if (reports.length === 0 && nesting.length === 0) {
  console.log('CLEAN  no dead code, no unresolved imports, no duplicated bodies')
  console.log('')
}

process.exit(0)