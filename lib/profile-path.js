/**
 * Finding the profile directory from inside the Host process.
 *
 * The profile's `cordis.patch.yml` is where a deployment writes what each model
 * is for (`descriptionZh`) and what it costs (`creditMultiplier`). Reading it is
 * how routing learns that one model is built for coding and another is not.
 *
 * The awkward part is finding it. The Host exports `DSH_PROFILE_DIR` to the
 * child processes it spawns — tools, shells — but NOT to itself, so a plugin
 * running inside the Host sees no such variable. Reading only that variable
 * looked correct in a terminal and silently produced zero descriptions and zero
 * prices in the real process, which disabled task-fit routing entirely.
 *
 * The Host's own command line does carry the directory, as a positional
 * argument. So this module tries, in order:
 *
 * 1. `DSH_PROFILE_DIR`, for tools and tests;
 * 2. any `process.argv` entry that is a directory holding a `cordis.patch.yml`;
 * 3. `$DSH_HOME/profiles/$DSH_PROFILE`, then `$DSH_HOME/profiles/desktop`;
 * 4. the only profile under `$DSH_HOME/profiles` that has a patch.
 *
 * Every step is best-effort. When none succeeds the caller degrades to "no
 * descriptions, no prices", which is the behaviour before this module existed —
 * wrong for routing, but never a crash.
 *
 * @module dsh-prompt-model-router/profile-path
 */

import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The patch file a profile keeps its composed configuration in. */
export const PATCH_NAME = 'cordis.patch.yml'

/**
 * Whether a path is a directory containing a patch file.
 *
 * The name test matters as much as the file test. Electron patches `fs` so an
 * app bundle (`…/resources/app.asar`) reads as a DIRECTORY, and that bundle
 * ships its own `cordis.patch.yml`. Without excluding it, the first argv scan
 * matches the application bundle instead of the user's profile and every model
 * description silently resolves to nothing.
 *
 * A real profile also lives under a directory named `profiles`, or is named
 * after the running profile. Both are checked before the patch file itself.
 *
 * @param {string} dir - candidate directory.
 * @returns {boolean} whether it looks like a profile directory.
 */
function isProfileDir(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return false
  const normalized = dir.replaceAll('\\', '/')
  if (normalized.endsWith('.asar')) return false
  try {
    if (!statSync(dir).isDirectory()) return false
    accessSync(join(dir, PATCH_NAME), constants.R_OK)
    return true
  } catch {
    return false
  }
}

/**
 * How strongly one candidate looks like the running profile.
 *
 * Higher wins. A directory under `profiles/` is the layout DSH uses, so it
 * outranks a bare match; everything else ties and the later argument wins,
 * because the Host puts its profile after the application paths.
 *
 * @param {string} dir - candidate directory.
 * @returns {number} the score.
 */
function scoreCandidate(dir) {
  const normalized = dir.replaceAll('\\', '/').replace(/\/+$/, '')
  if (/\/profiles\/[^/]+$/.test(normalized)) return 2
  return 1
}

/**
 * Find the profile directory this Host is running under.
 *
 * Resolved once and remembered: the answer cannot change while the process
 * lives, and the lookup touches the filesystem.
 *
 * @returns {string | undefined} the absolute profile directory, or undefined.
 */
export function profileDir() {
  return cached === undefined ? (cached = resolveProfileDir()) : cached
}

/** @type {string | undefined} */
let cached

/**
 * The uncached lookup, exposed for tests that need to exercise each step.
 * @returns {string | undefined} the resolved directory.
 */
export function resolveProfileDir() {
  const fromEnv = process.env?.DSH_PROFILE_DIR
  if (isProfileDir(fromEnv)) return fromEnv

  // The Host passes its profile directory as a positional argument, e.g.
  //   DSH NEXT.exe ... host.js <app.asar> <profile-dir> <runtime>
  //
  // Several arguments can look like a profile — the app bundle ships a patch
  // file of its own — so the best-scoring candidate wins, and a later argument
  // breaks a tie because the profile follows the application paths.
  let best
  let bestScore = 0
  for (const arg of process.argv ?? []) {
    if (!isProfileDir(arg)) continue
    const score = scoreCandidate(arg)
    if (score >= bestScore) {
      best = arg
      bestScore = score
    }
  }
  if (best !== undefined) return best

  const home = process.env?.DSH_HOME ?? (typeof homedir === 'function' ? join(homedir(), '.dsh') : undefined)
  if (home !== undefined) {
    const named = process.env?.DSH_PROFILE
    if (typeof named === 'string' && named.length > 0) {
      const candidate = join(home, 'profiles', named)
      if (isProfileDir(candidate)) return candidate
    }
    const desktop = join(home, 'profiles', 'desktop')
    if (isProfileDir(desktop)) return desktop

    // Last resort: the only profile that has a patch. More than one means the
    // choice would be a guess, so it is skipped rather than guessed.
    try {
      const root = join(home, 'profiles')
      const matches = readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => join(root, entry.name))
        .filter(isProfileDir)
      if (matches.length === 1) return matches[0]
    } catch {
      // No profiles directory: nothing to find.
    }
  }
  return undefined
}

/**
 * The patch file path for the running profile.
 * @returns {string | undefined} the absolute path, or undefined when unknown.
 */
export function patchPath() {
  const dir = profileDir()
  return dir === undefined ? undefined : join(dir, PATCH_NAME)
}

/**
 * Forget the cached directory.
 *
 * Exists for tests, which run several resolutions in one process. Production
 * code never needs it: the Host's profile cannot change mid-run.
 */
export function forgetProfileDir() {
  cached = undefined
}