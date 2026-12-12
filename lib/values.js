/**
 * Reading live Config values into the plain shape routing consumes.
 *
 * This module deliberately imports nothing: the Config schema needs the
 * deployment's schema library, but reading an already-validated config does
 * not. Keeping the reader dependency-free is what lets it be tested — and
 * reasoned about — outside a DSH installation.
 *
 * @module dsh-prompt-model-router/values
 */

import { LIGHT_UTTERANCES, MODES, REASONING_MARKERS, URGENCY_MARKERS } from './classify.js'
import { normalizeCosts } from './cost.js'
import { ANALYSIS_MARKERS, CODE_MARKERS, WRITING_MARKERS } from './task-type.js'

/**
 * Read one Config field's current value.
 *
 * A field declared `.volatile()` is a live reference read with `.get()`; an
 * ordinary field is a plain value. The plugin must work either way, because
 * which form a field has is the schema's business, not the reader's.
 *
 * @param {unknown} field - the resolved Config field.
 * @returns {unknown} its current value.
 */
function valueOf(field) {
  if (field !== null && typeof field === 'object' && typeof field.get === 'function') {
    return field.get()
  }
  return field
}

/**
 * Read one Config field, falling back when it is absent.
 * @param {object} config - the validated Config value.
 * @param {string} name - the field name.
 * @param {unknown} fallback - the value to use when the field is absent.
 * @returns {unknown} the resolved value.
 */
function read(config, name, fallback) {
  if (config === undefined || config === null) return fallback
  const value = valueOf(config[name])
  return value === undefined ? fallback : value
}

/**
 * Append user-supplied entries to a shipped list, without duplicates.
 * @param {readonly string[]} shipped - the built-in entries.
 * @param {unknown} extra - the user's additions.
 * @returns {readonly string[]} the combined list.
 */
function merge(shipped, extra) {
  if (!Array.isArray(extra) || extra.length === 0) return shipped
  return [...new Set([...shipped, ...extra.filter(entry => typeof entry === 'string' && entry.length > 0)])]
}

/**
 * Read the live Config values once, so a settings edit applies to the next
 * prompt without restarting the plugin.
 *
 * @param {object} config - the validated Config value.
 * @returns {{
 *   mode: 'off' | 'recommend' | 'auto',
 *   allowCrossProvider: boolean,
 *   includeSubagents: boolean,
 *   reasoningMarkers: readonly string[],
 *   lightUtterances: readonly string[],
 * }} the plain values routing reads.
 */
export function readConfig(config) {
  const mode = read(config, 'mode', 'recommend')
  return {
    mode: MODES.includes(mode) ? mode : 'recommend',
    allowCrossProvider: read(config, 'allowCrossProvider', false) === true,
    includeSubagents: read(config, 'includeSubagents', false) === true,
    // Off unless explicitly enabled: the fit signal is read from vendor copy,
    // not measured, so it is reported rather than imposed.
    taskFitSwitching: read(config, 'taskFitSwitching', false) === true,
    reasoningMarkers: merge(REASONING_MARKERS, read(config, 'reasoningMarkers', [])),
    lightUtterances: merge(LIGHT_UTTERANCES, read(config, 'lightUtterances', [])),
    // A deployment's own vocabulary is appended to the shipped lists, never a
    // replacement: removing built-in words would silently change behaviour for
    // prompts the plugin already handled.
    taskMarkers: readTaskMarkers(read(config, 'taskMarkers', {})),
    modelCosts: normalizeCosts(read(config, 'modelCosts', {})),
    costHintAttempts: readCount(read(config, 'costHintAttempts', 1)),
    effortOverrideTolerance: readCount(read(config, 'effortOverrideTolerance', 3)),
    // 毫秒不能走 readCount——它把数值钳到 10（给次数用的），
    // 之前 60_000 被钳成 10ms，冷却配置形同虚设。★ 存量 bug，本次修复。
    providerCooldownMs: readMs(read(config, 'providerCooldownMs', 60_000)),
    quotaCooldownMs: readMs(read(config, 'quotaCooldownMs', 1_800_000)),
    modelCapabilityOverrides: read(config, 'modelCapabilityOverrides', {}),
    urgencyMarkers: merge(URGENCY_MARKERS, read(config, 'urgencyMarkers', [])),
  }
}

/**
 * Resolve the deployment's extra task words, merged with the shipped lists.
 * @param {unknown} configured - the configured `taskMarkers` value.
 * @returns {{code: readonly string[], writing: readonly string[], analysis: readonly string[]}} the effective word lists.
 */
function readTaskMarkers(configured) {
  const value = configured !== null && typeof configured === 'object' ? configured : {}
  return {
    code: merge(CODE_MARKERS, value.code),
    writing: merge(WRITING_MARKERS, value.writing),
    analysis: merge(ANALYSIS_MARKERS, value.analysis),
  }
}

/**
 * Read a non-negative attempt count.
 * @param {unknown} value - the configured value.
 * @returns {number} a whole number of attempts, 0 when misconfigured.
 */
function readCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  if (value <= 0) return 0
  return Math.min(Math.floor(value), 10)
}

/**
 * Read a millisecond duration. Unlike `readCount` there is no small ceiling:
 * a cooldown is 60_000ms, not 10.
 * @param {unknown} value - the configured value.
 * @returns {number} a non-negative whole number of milliseconds.
 */
function readMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.floor(value)
}
