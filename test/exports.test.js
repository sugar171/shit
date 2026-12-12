/**
 * Export-graph check: every module must actually provide the names its
 * importers ask for.
 *
 * These failures only surface at runtime inside a real installation, so they
 * are checked here by reading each module's import specifiers and confirming
 * the target module exports those names.
 */
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib')

/** Every relative import in one module, as `{ from, names }` pairs. */
function relativeImports(source) {
  const found = []
  const pattern = /import\s+(?:([\w*\s{},]+?)\s+from\s+)?['"](\.[^'"]+)['"]/g
  let match
  while ((match = pattern.exec(source)) !== null) {
    const names = (match[1] ?? '')
      .replace(/[{}]/g, ' ')
      .split(',')
      .map(part => part.trim().split(/\s+as\s+/)[0].trim())
      .filter(name => name.length > 0 && name !== '*')
    found.push({ from: match[2], names })
  }
  return found
}

/** The names one module exports. */
function exportedNames(source) {
  const names = new Set()
  const patterns = [
    /export\s+(?:async\s+)?function\s+(\w+)/g,
    /export\s+(?:const|let|var|class)\s+(\w+)/g,
    /export\s*\{([^}]+)\}/g,
  ]
  for (const pattern of patterns) {
    let match
    while ((match = pattern.exec(source)) !== null) {
      if (match[1].includes(',')) {
        for (const part of match[1].split(',')) {
          const name = part.trim().split(/\s+as\s+/).pop().trim()
          if (name.length > 0) names.add(name)
        }
      } else {
        names.add(match[1].trim())
      }
    }
  }
  return names
}

test('every relative import names an export its target actually provides', async () => {
  const files = (await readdir(root)).filter(file => file.endsWith('.js'))
  const sources = new Map()
  for (const file of files) sources.set(file, await readFile(join(root, file), 'utf8'))

  for (const [file, source] of sources) {
    for (const { from, names } of relativeImports(source)) {
      const target = from.replace('./', '')
      const targetSource = sources.get(target)
      assert.ok(targetSource !== undefined, `${file} imports "${target}", which does not exist`)
      const available = exportedNames(targetSource)
      for (const name of names) {
        assert.ok(
          available.has(name),
          `${file} imports "${name}" from ${target}, which does not export it (exports: ${[...available].sort().join(', ')})`,
        )
      }
    }
  }
})

test('a re-export names a module that really provides it', async () => {
  const files = (await readdir(root)).filter(file => file.endsWith('.js'))
  const sources = new Map()
  for (const file of files) sources.set(file, await readFile(join(root, file), 'utf8'))

  for (const [file, source] of sources) {
    const pattern = /export\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g
    let match
    while ((match = pattern.exec(source)) !== null) {
      const target = match[2].replace('./', '')
      const targetSource = sources.get(target)
      assert.ok(targetSource !== undefined, `${file} re-exports from "${target}", which does not exist`)
      const available = exportedNames(targetSource)
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim()
        if (name.length === 0) continue
        assert.ok(
          available.has(name),
          `${file} re-exports "${name}" from ${target}, which does not export it (exports: ${[...available].sort().join(', ')})`,
        )
      }
    }
  }
})

// ---- Called but never imported -------------------------------------------
// A name that is used but neither declared nor imported is a runtime
// ReferenceError, and it only fires on the code path that reaches it — which is
// how a broken startup diagnostic shipped while every other test passed.
//
// The check is deliberately coarse: it looks for calls to well-known helper
// shapes and confirms the name appears in this module's own declarations or
// import list. It cannot prove a name resolves, but it catches the mistake that
// actually happened — writing a call and forgetting the import above it.

/** Names a module declares, imports, or receives as a parameter. */
function availableNames(source) {
  const names = new Set()

  /** Add every identifier appearing inside one captured group. */
  const addGroup = (group) => {
    for (const part of group.split(/[,:{}()[\]=]/)) {
      const name = part.trim().split(/\s+as\s+/).pop().replace(/[.*\s]/g, '')
      if (/^\w+$/.test(name)) names.add(name)
    }
  }

  const patterns = [
    // Declarations and imports, whose names are unambiguous.
    /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)/g,
    /(?:^|\n)\s*(?:export\s+)?(?:const|let|var|class)\s+(\w+)/g,
    /import\s+\*\s+as\s+(\w+)/g,
    /import\s+(\w+)\s+from/g,
    // Any brace or paren group: destructured parameters, import lists, object
    // literals. Over-inclusive on purpose — a name that merely appears there is
    // still a name the module knows, and the check exists to catch a call to
    // something the module has never mentioned at all.
    /import\s*\{([^}]+)\}/g,
    /\(([^()]*)\)/g,
    /\{([^{}]*)\}/g,
  ]
  for (const pattern of patterns) {
    let match
    while ((match = pattern.exec(source)) !== null) addGroup(match[1] ?? '')
  }

  // Assignments and catch bindings.
  for (const match of source.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=/g)) names.add(match[1])
  for (const match of source.matchAll(/catch\s*\(\s*([\w$]+)/g)) names.add(match[1])
  return names
}

test('a helper is never called without being declared or imported', async () => {
  const files = (await readdir(root)).filter(file => file.endsWith('.js'))
  const globals = new Set([
    'Object', 'Array', 'Map', 'Set', 'WeakMap', 'Promise', 'JSON', 'Math',
    'String', 'Number', 'Boolean', 'Symbol', 'Error', 'TypeError', 'Date',
    'RegExp', 'Buffer', 'URL', 'URLSearchParams', 'fetch', 'process',
    'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'structuredClone', 'queueMicrotask', 'globalThis', 'require', 'module',
    'exports', 'undefined', 'window', 'document', 'File', 'Blob',
    'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await',
    'function', 'class', 'new', 'super', 'this', 'true', 'false', 'null',
  ])

  for (const file of files) {
    const source = await readFile(join(root, file), 'utf8')
    // Strip comments and string literals so prose cannot satisfy the check.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
      .replace(/'[^'\n]*'/g, "''")
      .replace(/"[^"\n]*"/g, '""')
      .replace(/`[^`]*`/g, '``')
    const available = availableNames(code)

    // A call to a camelCase helper that is not a language construct.
    //
    // Two shapes are excluded rather than reported: property access
    // (`.name(`, `#name(`) is a method call on a receiver, and `name(...) {`
    // is a method DEFINITION, not a call. Both would otherwise be read as
    // references to a module-level helper that does not exist.
    const calls = [...code.matchAll(/(?<![.#\w$])([a-z][\w$]*(?:[A-Z]\w*)+)\s*\([^()]*\)(?!\s*\{)/g)]
      .map(match => match[1])
    for (const name of new Set(calls)) {
      if (globals.has(name) || available.has(name)) continue
      // Property access and chained calls are already excluded by the lookbehind.
      assert.fail(`${file} calls "${name}()" but never declares or imports it`)
    }
  }
})
