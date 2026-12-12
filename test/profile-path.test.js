import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { forgetProfileDir, patchPath, profileDir } from '../lib/profile-path.js'

/**
 * Create a directory that looks like a profile.
 * @param {string} name - leaf directory name.
 * @returns {string} the absolute path.
 */
function makeProfile(name) {
  const root = mkdtempSync(join(tmpdir(), 'router-profile-'))
  const dir = join(root, 'profiles', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'cordis.patch.yml'), 'providers: {}\n', 'utf8')
  return dir
}

/**
 * Run a lookup with a specific environment and argv.
 * @param {object} env - environment overrides; a key set to undefined is removed.
 * @param {string[]} argv - extra process arguments.
 * @returns {{dir: string | undefined, path: string | undefined}} the result.
 */
function resolveWith(env, argv) {
  const savedEnv = {}
  const savedArgv = [...process.argv]
  for (const [key, value] of Object.entries(env)) {
    savedEnv[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  process.argv = [...savedArgv, ...argv]
  forgetProfileDir()
  try {
    return { dir: profileDir(), path: patchPath() }
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    process.argv = savedArgv
    forgetProfileDir()
  }
}

// ---- Why this file exists ------------------------------------------------
// The Host exports DSH_PROFILE_DIR to the children it spawns but NOT to itself.
// A plugin running inside the Host therefore sees no such variable, and reading
// only that variable produced zero descriptions and zero prices in the real
// process — which silently disabled task-fit routing while every terminal test
// passed.

test('profile: the environment variable is used when present', () => {
  const dir = makeProfile('desktop')
  const result = resolveWith({ DSH_PROFILE_DIR: dir }, [])
  assert.equal(result.dir, dir)
  assert.equal(result.path, join(dir, 'cordis.patch.yml'))
})

test('profile: the Host command line is used when the variable is absent', () => {
  // This is the real Host case: no env var, the directory is a positional arg.
  const dir = makeProfile('desktop')
  const result = resolveWith({ DSH_PROFILE_DIR: undefined, DSH_HOME: undefined }, [dir])
  assert.equal(result.dir, dir)
})

test('profile: DSH_HOME plus the profile name is used as a fallback', () => {
  const dir = makeProfile('work')
  const home = dir.slice(0, dir.lastIndexOf('\\profiles\\'))
  const result = resolveWith(
    { DSH_PROFILE_DIR: undefined, DSH_HOME: home, DSH_PROFILE: 'work' },
    [],
  )
  assert.equal(result.dir, dir)
})

test('profile: an argument that is not a profile directory is ignored', () => {
  const dir = makeProfile('desktop')
  const result = resolveWith(
    { DSH_PROFILE_DIR: undefined, DSH_HOME: undefined },
    ['C:\\not-a-profile', '/also/not', dir],
  )
  assert.equal(result.dir, dir, 'the real one is still found')
})

test('profile: an app bundle that ships a patch file is not mistaken for a profile', () => {
  // Electron makes `.asar` read as a directory, and the bundle contains its own
  // cordis.patch.yml. Matching it silently disabled every description lookup.
  const root = mkdtempSync(join(tmpdir(), 'router-asar-'))
  const bundle = join(root, 'resources', 'app.asar')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(bundle, 'cordis.patch.yml'), 'providers: {}\n', 'utf8')
  const dir = makeProfile('desktop')

  const result = resolveWith(
    { DSH_PROFILE_DIR: undefined, DSH_HOME: undefined },
    [bundle, dir],
  )
  assert.equal(result.dir, dir, 'the profile wins over the bundle')
})

test('profile: a directory under profiles outranks a bare match', () => {
  const real = makeProfile('desktop')
  const decoyRoot = mkdtempSync(join(tmpdir(), 'router-decoy-'))
  const decoy = join(decoyRoot, 'somewhere')
  mkdirSync(decoy, { recursive: true })
  writeFileSync(join(decoy, 'cordis.patch.yml'), 'providers: {}\n', 'utf8')

  // The decoy comes last, so a plain "later wins" rule would pick it.
  const result = resolveWith(
    { DSH_PROFILE_DIR: undefined, DSH_HOME: undefined },
    [real, decoy],
  )
  assert.equal(result.dir, real)
})

test('profile: nothing found yields no paths rather than throwing', () => {
  const result = resolveWith(
    { DSH_PROFILE_DIR: undefined, DSH_HOME: 'C:\\definitely-no-such-home' },
    [],
  )
  assert.equal(result.dir, undefined)
  assert.equal(result.path, undefined)
})

test('profile: the result is cached, so the filesystem is read once', () => {
  const dir = makeProfile('desktop')
  const saved = process.env.DSH_PROFILE_DIR
  try {
    process.env.DSH_PROFILE_DIR = dir
    forgetProfileDir()
    assert.equal(profileDir(), dir)

    // The Host's profile cannot move mid-run, so a second lookup must reuse the
    // answer instead of re-reading the filesystem — even if the environment
    // changes underneath it.
    delete process.env.DSH_PROFILE_DIR
    assert.equal(profileDir(), dir, 'cached answer survives a changed environment')
  } finally {
    if (saved === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = saved
    forgetProfileDir()
  }
})