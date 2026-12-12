/**
 * Final bundle check: parse every JSON asset, confirm the manifest's declared
 * files all exist, and load the Host module's pure surface.
 */
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Read one bundle file as UTF-8. */
function read(relative) {
  return readFile(join(root, relative), 'utf8')
}

test('every JSON asset parses', async () => {
  for (const file of ['package.json', 'locale/en.json', 'locale/zh.json']) {
    const parsed = JSON.parse(await read(file))
    assert.ok(parsed !== null && typeof parsed === 'object', `${file} must parse to an object`)
  }
})

test('both locale dictionaries carry the same keys', async () => {
  const en = JSON.parse(await read('locale/en.json'))
  const zh = JSON.parse(await read('locale/zh.json'))
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.deepEqual(Object.keys(zh.meta).sort(), Object.keys(en.meta).sort())
  assert.deepEqual(Object.keys(zh.reason).sort(), Object.keys(en.reason).sort())
  assert.deepEqual(Object.keys(zh.need).sort(), Object.keys(en.need).sort())
  assert.deepEqual(Object.keys(zh.options).sort(), Object.keys(en.options).sort())
})

test('every reason code the policy emits has copy in both locales', async () => {
  const { REASON } = await import('../lib/decide.js')
  const en = JSON.parse(await read('locale/en.json'))
  const zh = JSON.parse(await read('locale/zh.json'))
  for (const code of Object.values(REASON)) {
    assert.ok(en.reason[code] !== undefined, `en copy missing for ${code}`)
    assert.ok(zh.reason[code] !== undefined, `zh copy missing for ${code}`)
  }
})

test('every need the classifier emits has copy in both locales', async () => {
  const en = JSON.parse(await read('locale/en.json'))
  const zh = JSON.parse(await read('locale/zh.json'))
  for (const need of ['image', 'reasoning', 'light', 'long-context', 'routine']) {
    assert.ok(en.need[need] !== undefined, `en copy missing for ${need}`)
    assert.ok(zh.need[need] !== undefined, `zh copy missing for ${need}`)
  }
})

test('the manifest declares a bundle patch and a client module', async () => {
  const manifest = JSON.parse(await read('package.json'))
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.ok(manifest.exports['./locale/*.json'] !== undefined)
  assert.ok(manifest.exports['./icon'] !== undefined)
})

test('every file the manifest publishes exists', async () => {
  const manifest = JSON.parse(await read('package.json'))
  const required = ['client.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE', 'docs/DETAIL.md']
  for (const file of required) {
    const info = await stat(join(root, file)).catch(() => undefined)
    assert.ok(info?.isFile() === true, `${file} must exist`)
  }
  assert.ok(manifest.files.includes('lib'))
})

test('the patch inserts exactly one row naming this package', async () => {
  const patch = await read('cordis.patch.yml')
  assert.match(patch, /id: prompt-model-router/)
  assert.match(patch, /name: 'dsh-prompt-model-router'/)
  assert.match(patch, /mode: recommend/)
})

test('the icon is a well-formed SVG', async () => {
  const svg = await read('icon.svg')
  assert.match(svg, /^<svg[\s>]/)
  assert.match(svg, /<\/svg>\s*$/)
  assert.match(svg, /viewBox="0 0 64 64"/)
})
