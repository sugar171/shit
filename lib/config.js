/**
 * The plugin's Config schema.
 *
 * Only the schema lives here, so the one module that needs the deployment's
 * schema library is also the only one that cannot be loaded outside a DSH
 * installation. Reading validated values lives in `./values.js`, which imports
 * nothing.
 *
 * @module dsh-prompt-model-router/config
 */

import z from '@deepseek-ai/schemastery'

export { MODES } from './classify.js'
export { readConfig } from './values.js'

/** Every tunable lives here, so the user's patch layer survives upgrades. */
export const Config = z.object({
  /**
   * Whether the plugin acts at all, and how far.
   * `off` never runs, `recommend` only offers, `auto` applies the recommendation.
   */
  mode: z.union([
    z.const('off').description('Disabled: no classification, no recommendation, no switching.'),
    z.const('recommend').description('Recommend only: show the suggestion, never switch by itself.'),
    z.const('auto').description('Automatic: apply the recommendation before the turn starts.'),
  ]).default('recommend').description('How this plugin acts on its own recommendation.'),

  /** Whether a recommendation may name a model from another provider. */
  allowCrossProvider: z.boolean().default(false)
    .description('Allow recommending a model from a different provider. Off by default: another provider means another credential and another bill.'),

  /** Whether subagent sessions are routed too. */
  includeSubagents: z.boolean().default(false)
    .description('Route subagent sessions as well. Off by default: a child inherits its parent\'s budget.'),

  /**
   * Whether a better task fit may move the model on its own.
   *
   * OFF by default, and that default was chosen after a real failure. The fit
   * signal comes from each model's `descriptionZh` — the vendor's marketing line,
   * not a measured capability — and the plugin has no way to verify that a model
   * it has never called will actually connect. Moving a session onto one and
   * having it fail looks, from the user's chair, exactly like "this model
   * stopped working", which is a reasonable prompt to delete a working model.
   *
   * With this off the plugin still reports the better fit in the UI and in the
   * log, so the suggestion is visible without being imposed. Turn it on only
   * where every registered model is known to work.
   */
  taskFitSwitching: z.boolean().default(false)
    .description('Let a better task fit move the model on its own. Off by default: the fit is read from vendor copy, not measured, so it is reported rather than imposed.'),

  /** Extra substrings that mark a 推理需求, appended to the shipped list. */
  reasoningMarkers: z.array(z.string()).default([])
    .description('Extra substrings that mark a 推理需求, appended to the shipped list.'),

  /** Extra whole-prompt utterances treated as a bare greeting. */
  lightUtterances: z.array(z.string()).default([])
    .description('Extra prompts treated as a bare greeting or acknowledgement, compared after punctuation is stripped.'),

  /**
   * Extra words that mark each kind of work, appended to the shipped lists.
   *
   * The shipped lists are written for general use. A deployment with its own
   * vocabulary — a medical product, an internal tool, a second language — can
   * add its words here without patching the plugin.
   */
  taskMarkers: z.object({
    code: z.array(z.string()).default([]),
    writing: z.array(z.string()).default([]),
    analysis: z.array(z.string()).default([]),
  }).default({})
    .description('Extra words for each task type, appended to the built-in lists (code / writing / analysis).'),

  /**
   * Relative cost per model, as the person paying for it sees it.
   *
   * The Host does not report price, and providers differ on whether they expose
   * a multiplier at all. Leave this empty and every model counts the same, so
   * routing is purely about capability. Fill it in and the cheaper of two
   * equally capable models wins.
   */
  modelCosts: z.dict(z.number()).default({})
    .description('Relative cost per model id (e.g. { "minimax-m3.1-flash": 1, "kimi-k3-1": 20 }). Unset means every model costs the same.'),

  /**
   * How many times one session may be moved to a cheaper equal-capability model.
   *
   * `1` means a single attempt: if the user moves back to their own pick, the
   * plugin reads that as a decision and stops for the rest of the session.
   * `0` disables the suggestion entirely.
   */
  costHintAttempts: z.number().default(1)
    .description('How many times one session may be moved to a cheaper model of equal capability. 1 = try once and respect the answer; 0 = off.'),

  /**
   * How many times the plugin may overrule a manually chosen reasoning effort.
   *
   * `1` means the first manual change ends the plugin's say over the level for
   * that session — a manual level is read as a statement. A higher number keeps
   * adjusting that many times before standing down, for deployments where a user
   * may change the level experimentally. `0` disables effort routing entirely.
   */
  effortOverrideTolerance: z.number().default(3)
    .description('How many manual effort changes one session tolerates before the plugin stops adjusting the level. 3 = give user 3 tries; 0 = never adjust.'),

  /**
   * How long a provider is avoided after it reports rate-limit or quota failure.
   *
   * RATE_LIMIT uses 60s; QUOTA uses 30 minutes. The provider's own `Retry-After`
   * wins when it sends one.
   */
  providerCooldownMs: z.number().default(60_000)
    .description('Milliseconds to avoid a model after a RATE_LIMIT failure. Its own Retry-After wins when present.'),

  /**
   * How long a whole provider is avoided after QUOTA exhaustion.
   *
   * Quota recovery is hour-scale, not second-scale: retrying every minute just
   * fails again. Thirty minutes is the default; Retry-After still wins.
   */
  quotaCooldownMs: z.number().default(1_800_000)
    .description('Milliseconds to avoid a whole provider after QUOTA exhaustion (default 30 minutes).'),

  /**
   * Manual override for model capabilities when the adapter reports nothing.
   *
   * Use this when a provider (e.g. bailian) declares no reasoning levels or
   * vision capability, but you know the model actually supports them.
   *
   * Example:
   *   {
   *     "qwen3.8-omni-flash": { "efforts": ["low","medium","high","xhigh","max"], "vision": true }
   *   }
   */
  modelCapabilityOverrides: z.dict(z.object({
    efforts: z.array(z.string()),
    vision: z.boolean(),
  })).default({})
    .description('Manual overrides for model capabilities (efforts, vision) when the adapter is silent. A missing field means "do not override".'),

  /**
   * Keywords that signal urgency: "马上", "尽快", "急", "快".
   * When detected, the router prefers faster (smaller) models.
   */
  urgencyMarkers: z.array(z.string()).default([
    '马上', '尽快', '急', '快', 'urgent', 'asap', 'quickly', 'fast',
  ])
    .description('Keywords that signal urgency; matching prompts prefer faster models.'),
})
