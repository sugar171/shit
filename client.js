/**
 * Client half of the prompt model router.
 *
 * Two contributions, because a model has to be right in two different moments:
 *
 * 1. `conversation.input.dock` watches the draft. The Host refuses an image
 *    prompt outright when the current model declares no image input
 *    (`MODEL_DOES_NOT_SUPPORT_IMAGES`), and that refusal happens before the
 *    message ever reaches the inbox — so no Host-side hook can react to it. The
 *    only place to fix it is here, while the image is still a draft: attach an
 *    image to a blind model and the model is switched before Send is pressed.
 *
 * 2. `conversation.input.model.options` carries the routing row: the detected
 *    need, the recommendation, and the three-way mode switch.
 *
 * Nothing is added to the page root and no host control is replaced.
 */

// The whole artifact is one expression with no top-level binding.
//
// A combo bundle concatenates plugin scripts into one shared scope, and the
// browser can have a cached and a fresh copy of a script in flight at once;
// either way a top-level `const` collides and the bundle dies with
// "Identifier has already been declared" before any component mounts.
//
// Nothing may run before `load()` either: the loader checks that the script it
// just evaluated registered a factory, and an exception thrown by a probe ahead
// of it makes the module look "loaded without registering".
window.__ModuleLoader__.load({
  id: 'dsh-prompt-model-router',
  factory(require) {
    // Delivery probe: the loader invoked the factory, so the module registered
    // and is being materialized. Deferred to a microtask so it cannot delay or
    // break factory construction — a probe that throws here would blank the
    // plugin entirely.
    try {
      Promise.resolve().then(() => fetch('/_router/ping', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ where: 'factory', detail: { build: '2026-12-11T02:16' } }),
      })).catch(() => {})
    } catch {
      // Same rule as above.
    }

    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    /** Copy for every shipped locale, kept inline so no JSON module is needed. */
    const COPY = {
      en: {
        title: 'Prompt routing',
        modes: { off: 'Off', recommend: 'Recommend', auto: 'Automatic' },
        modeHint: {
          off: 'Off: this plugin never runs.',
          recommend: 'Recommend: the suggestion appears here and waits for you.',
          auto: 'Automatic: the suggestion applies before the turn starts.',
        },
        apply: 'Use this',
        dismiss: 'Not now',
        failed: 'Could not switch the model.',
        unavailable: 'No registered model can satisfy this prompt.',
        target: 'Recommended',
        switched: 'Switched to {model} so this image can be read.',
        cannotSwitch: 'This image needs a model with image input, and none is available in this provider.',
        need: {
          image: '图文需求 — this prompt has an image',
          reasoning: '推理需求 — this prompt asks for derivation or diagnosis',
          light: 'Greeting — no task to reason about',
          'long-context': 'Long prompt — needs a larger context',
          routine: 'Ordinary task — keep the current model',
        },
        reason: {
          'image-needs-vision': 'The current model has no image recognition capability, so it cannot read the image in this prompt.',
          'image-already-vision': 'The current model can already read images.',
          'image-no-vision-route': 'No registered model has image recognition capability.',
          'reasoning-raised': 'The reasoning effort was raised for this prompt.',
          'reasoning-already-high': 'The reasoning effort is already at its highest level.',
          'reasoning-no-efforts': 'This model advertises no selectable reasoning levels.',
          'reasoning-single-level': 'This model advertises only one reasoning level, so the effort cannot be raised further.',
          'light-lowered': 'Lowered the reasoning effort so a greeting does not think for a long time.',
          'light-already-low': 'The reasoning effort is already at its lowest level.',
          'light-no-efforts': 'This model advertises no selectable reasoning levels.',
          'light-single-level': 'This model advertises only one reasoning level, so a greeting cannot think less.',
          'long-context-larger': 'This prompt alone needs a larger context window.',
          'long-context-fits': 'The current model already fits this prompt.',
          'routine-keep': 'No capability gap detected; the current model stays.',
          'no-candidates': 'No registered model fits this prompt.',
        },
      },
      zh: {
        title: '提示词路由',
        modes: { off: '关闭', recommend: '只推荐', auto: '自动切换' },
        modeHint: {
          off: '关闭：本插件完全不介入。',
          recommend: '只推荐：建议显示在这里，等你决定。',
          auto: '自动切换：回合开始前直接生效。',
        },
        apply: '用这个',
        dismiss: '暂不',
        failed: '切换模型失败。',
        unavailable: '已注册的模型里没有能满足这条提示词的。',
        target: '推荐',
        switched: '已切换到 {model}，这样这张图才能被读取。',
        cannotSwitch: '这张图需要能读图的模型，但当前 provider 下没有可用的。',
        need: {
          image: '图文需求 —— 这条提示词带图',
          reasoning: '推理需求 —— 这条提示词要求推导或诊断',
          light: '寒暄 —— 没有可推理的任务',
          'long-context': '长提示词 —— 需要更大的上下文',
          routine: '普通任务 —— 保持当前模型',
        },
        reason: {
          'image-needs-vision': '当前模型没有图像识别能力，读不了这条提示词里的图。',
          'image-already-vision': '当前模型已经能读图。',
          'image-no-vision-route': '已注册的模型里没有具备图像识别能力的。',
          'reasoning-raised': '已为这条提示词把思考力度调高。',
          'reasoning-already-high': '思考力度已经在最高档。',
          'reasoning-no-efforts': '这个模型没有声明可选的思考档位。',
          'reasoning-single-level': '这个模型只声明了一个思考档位，无法再往上调。',
          'light-lowered': '已降低思考力度，免得一句寒暄也思考很久。',
          'light-already-low': '思考力度已经在最低档。',
          'light-no-efforts': '这个模型没有声明可选的思考档位。',
          'light-single-level': '这个模型只声明了一个思考档位，寒暄无法再少想。',
          'long-context-larger': '这条提示词本身就需要更大的上下文窗口。',
          'long-context-fits': '当前模型的窗口已经装得下这条提示词。',
          'routine-keep': '没有发现能力缺口，保持当前模型。',
          'no-candidates': '已注册的模型里没有适合这条提示词的。',
        },
      },
    }

    /** Pick the dictionary for the active document language. */
    function dictionary() {
      const language = String(document?.documentElement?.lang ?? 'en').toLowerCase()
      return COPY[language] ?? COPY[language.split('-')[0]] ?? COPY.en
    }

    /**
     * Translate one dotted key, falling back to English and then to the key.
     * @param {string} path - dotted key path.
     * @param {object} [values] - placeholders to substitute.
     * @returns {string} the localized string.
     */
    function t(path, values) {
      const read = source => path.split('.').reduce(
        (value, part) => (value === undefined ? undefined : value[part]),
        source,
      )
      const text = read(dictionary()) ?? read(COPY.en) ?? path
      if (values === undefined) return text
      return Object.entries(values).reduce(
        (result, [key, value]) => result.replaceAll(`{${key}}`, String(value)),
        text,
      )
    }

    /** Styles scoped to this contribution, expressed with host theme tokens. */
    const styles = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px 8px 4px',
        marginTop: '2px',
        borderTop: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,0.24))',
        fontSize: '12px',
        lineHeight: 1.5,
        color: 'var(--dsw-alias-text-secondary, inherit)',
      },
      modes: { display: 'flex', gap: '4px', flexWrap: 'wrap' },
      need: { color: 'var(--dsw-alias-text-primary, inherit)', fontWeight: 500 },
      target: { color: 'var(--dsw-alias-text-primary, inherit)', wordBreak: 'break-word' },
      note: { opacity: 0.85 },
      row: { display: 'flex', gap: '6px' },
      chip: {
        font: 'inherit',
        padding: '2px 9px',
        borderRadius: '999px',
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,0.32))',
        background: 'transparent',
        color: 'inherit',
      },
      chipActive: {
        font: 'inherit',
        padding: '2px 9px',
        borderRadius: '999px',
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-accent, currentColor)',
        background: 'var(--dsw-alias-accent, transparent)',
        color: 'var(--dsw-alias-accent-text, inherit)',
      },
      primary: {
        font: 'inherit',
        padding: '3px 10px',
        borderRadius: '6px',
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-accent, currentColor)',
        background: 'var(--dsw-alias-accent, transparent)',
        color: 'var(--dsw-alias-accent-text, inherit)',
      },
      button: {
        font: 'inherit',
        padding: '3px 10px',
        borderRadius: '6px',
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,0.32))',
        background: 'transparent',
        color: 'inherit',
      },
      banner: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        margin: '0 0 6px',
        padding: '6px 10px',
        borderRadius: '8px',
        fontSize: '12px',
        lineHeight: 1.4,
        border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,0.32))',
        background: 'var(--dsw-alias-surface-raised, transparent)',
        color: 'var(--dsw-alias-text-primary, inherit)',
      },
    }

    /** Every mode the switch offers, in display order. */
    const MODES = ['off', 'recommend', 'auto']

    /**
     * Read the routing status for one session.
     * @param {string} sessionId - the session to inspect.
     * @returns {Promise<object | undefined>} the status payload.
     */
    async function fetchStatus(sessionId) {
      const response = await fetch(`/_router/status?sessionId=${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      if (!response.ok) return undefined
      return response.json()
    }

    /**
     * Apply the recommendation held for one session.
     * @param {string} sessionId - the session to act on.
     * @returns {Promise<{ok: boolean, error?: string}>} the outcome.
     */
    async function applyRecommendation(sessionId) {
      const response = await fetch('/_router/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sessionId }),
      })
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}))
        return { ok: false, error: payload?.error ?? t('failed') }
      }
      return { ok: true }
    }

    /**
     * Persist one mode change.
     * @param {'off' | 'recommend' | 'auto'} mode - the requested mode.
     * @returns {Promise<{ok: boolean, error?: string}>} the outcome.
     */
    async function saveMode(mode) {
      const response = await fetch('/_router/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ mode }),
      })
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}))
        return { ok: false, error: payload?.error ?? t('failed') }
      }
      return { ok: true }
    }

    /**
     * Report what the Client half sees, so the Host log can prove whether a
     * silent plugin is missing, blind, or merely quiet.
     *
     * @param {string} where - stage marker for the log line.
     * @param {object} [detail] - extra facts to carry.
     * @returns {Promise<void>} resolution after the Host answers.
     */
    async function pingClient(where, detail) {
      await fetch('/_router/ping', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ where, ...detail === undefined ? {} : { detail } }),
      })
    }

    /**
     * Ask the Host to switch the model for a draft that already carries an
     * image, so Send is not refused before this plugin can see the prompt.
     *
     * @param {string} sessionId - the session whose draft changed.
     * @returns {Promise<{switched: boolean, model?: string, reason?: string}>} the outcome.
     */
    async function ensureImageCapable(sessionId) {
      const response = await fetch('/_router/draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sessionId }),
      })
      if (!response.ok) return { switched: false, reason: 'request-failed' }
      return response.json()
    }

    /**
     * Watch the draft for an attachment and make the model able to read it.
     *
     * `conversation.input.dock` hands the occupant a plain `InputZone`
     * (`{ session, input }`), not a selector hook — so the draft is read from
     * `input.attachmentIds` directly. Only the count is needed here: the Host
     * knows what the attachment is and decides whether the model must change.
     *
     * Runs before Send, which is the only moment that matters: the Host refuses
     * an image prompt on a blind model during admission, so reacting to the
     * admitted message would always be too late.
     *
     * @param {object} props - the slot's owner values.
     * @returns {object | null} a notice when a switch happened, else null.
     */
    /**
     * Offer a choice of models after a call fails.
     *
     * A failed call is the Host's own event; the plugin never switches on it.
     * What it can do is prepare a list of alternatives and show them above the
     * composer, so the user sees "these models work" instead of a raw error.
     *
     * @param {object} props - the slot's owner values.
     * @returns {object | null} the failover prompt, or null.
     */
    function FailoverGuard({ session }) {
      const sessionId = session?.sessionId
      const [suggestion, setSuggestion] = useState(null)
      const [pending, setPending] = useState('')
      const dismissed = useRef(null)

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        let live = true

        const refresh = () => {
          fetch(`/_router/status?sessionId=${encodeURIComponent(sessionId)}`, {
            headers: { accept: 'application/json' },
          })
            .then(response => response.ok ? response.json() : null)
            .then(payload => {
              if (!live) return
              const next = payload?.failover ?? null
              const key = next === null ? '' : `${next.failed?.provider}/${next.failed?.model}`
              setSuggestion(key !== '' && key !== dismissed.current ? next : null)
            })
            .catch(() => { /* a hint must never break the composer */ })
        }

        refresh()
        const timer = setInterval(refresh, 2000)
        return () => { live = false; clearInterval(timer) }
      }, [sessionId])

      const pick = (provider, model) => {
        if (pending !== '') return
        setPending(`${provider}/${model}`)
        fetch('/_router/switch', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ sessionId, provider, model }),
        })
          .then(response => response.ok)
          .then(() => {
            dismissed.current = `${suggestion?.failed?.provider}/${suggestion?.failed?.model}`
            setSuggestion(null)
          })
          .catch(() => { /* leave the list visible if the switch failed */ })
          .finally(() => setPending(''))
      }

      if (suggestion === null || !Array.isArray(suggestion.alternatives) || suggestion.alternatives.length === 0) {
        return null
      }

      return h('div', { style: styles.banner, role: 'status' }, [
        h('div', { key: 'text', style: styles.need }, t('failoverTitle')),
        h('div', { key: 'reason', style: styles.note }, suggestion.reason ?? ''),
        h('div', { key: 'list', style: styles.modes },
          suggestion.alternatives.map(option => h('button', {
            key: `${option.provider}/${option.model}`,
            type: 'button',
            style: styles.chip,
            disabled: pending !== '',
            onClick: () => pick(option.provider, option.model),
          }, `${option.name}${option.verified ? '' : ` ${t('unverified')}`}`))),
        h('button', {
          key: 'close',
          type: 'button',
          style: styles.button,
          onClick: () => {
            dismissed.current = `${suggestion.failed?.provider}/${suggestion.failed?.model}`
            setSuggestion(null)
          },
        }, t('dismiss')),
      ])
    }

    function ImageGuard({ session, input }) {
      const sessionId = session?.sessionId
      const attachmentCount = input?.attachmentIds?.length ?? 0
      const [notice, setNotice] = useState(null)
      const lastHandled = useRef(-1)
      const announced = useRef(false)

      // One mount ping carrying the values the component actually received.
      // "Mounted but saw nothing" and "never mounted" need different fixes, and
      // the log is the only place this difference is visible.
      useEffect(() => {
        if (announced.current) return undefined
        announced.current = true
        void pingClient('dock', {
          build: '2026-12-11T02:16',
          sessionId: typeof sessionId === 'string' ? sessionId : null,
          attachmentCount,
          hasInput: input !== undefined && input !== null,
          hasSession: session !== undefined && session !== null,
        }).catch(() => {})
        return undefined
      }, [sessionId, attachmentCount, input, session])

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        if (attachmentCount === 0) {
          lastHandled.current = -1
          setNotice(null)
          return undefined
        }
        if (lastHandled.current === attachmentCount) return undefined
        lastHandled.current = attachmentCount

        let live = true
        ensureImageCapable(sessionId)
          .then((outcome) => {
            if (!live || outcome?.switched !== true) return
            setNotice(t('switched', { model: outcome.model ?? '' }))
          })
          .catch(() => { /* a guard must never break the composer */ })
        return () => { live = false }
      }, [attachmentCount, sessionId])

      if (notice === null) return null
      return h('div', { style: styles.banner, role: 'status' }, [
        h('span', { key: 'text' }, notice),
        h('button', {
          key: 'close',
          type: 'button',
          style: styles.button,
          onClick: () => setNotice(null),
        }, t('dismiss')),
      ])
    }

    /**
     * Render the routing row inside the model menu.
     * @param {object} props - slot props: session kit plus the menu owner face.
     * @returns {object | null} the row.
     */
    function RoutingRow({ sessionId, locked, dismiss, reportFailure }) {
      const [status, setStatus] = useState(undefined)
      const [mode, setMode] = useState('recommend')
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        let live = true
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        fetchStatus(sessionId)
          .then((next) => {
            if (!live || next === undefined) return
            setStatus(next)
            if (typeof next.mode === 'string') setMode(next.mode)
          })
          .catch(() => { if (live) setStatus(undefined) })
        return () => { live = false }
      }, [sessionId])

      const onApply = useCallback(() => {
        if (busy) return
        setBusy(true)
        applyRecommendation(sessionId)
          .then((outcome) => {
            setBusy(false)
            if (!outcome.ok) {
              reportFailure?.(outcome.error ?? t('failed'))
              return
            }
            dismiss?.()
          })
          .catch(() => {
            setBusy(false)
            reportFailure?.(t('failed'))
          })
      }, [busy, dismiss, reportFailure, sessionId])

      const onMode = useCallback((next) => {
        if (busy || next === mode) return
        setBusy(true)
        saveMode(next)
          .then((outcome) => {
            setBusy(false)
            if (!outcome.ok) {
              reportFailure?.(outcome.error ?? t('failed'))
              return
            }
            setMode(next)
          })
          .catch(() => {
            setBusy(false)
            reportFailure?.(t('failed'))
          })
      }, [busy, mode, reportFailure])

      const recommendation = status?.recommendation
      const target = recommendation?.target ?? null
      const showsTarget = recommendation?.changed === true && target !== null

      return h('div', { style: styles.root, 'aria-live': 'polite' }, [
        h('div', { key: 'modes', style: styles.modes, role: 'group', 'aria-label': t('title') },
          MODES.map(option => h('button', {
            key: option,
            type: 'button',
            style: option === mode ? styles.chipActive : styles.chip,
            'aria-pressed': option === mode,
            disabled: busy,
            onClick: () => onMode(option),
          }, t(`modes.${option}`)))),
        h('div', { key: 'hint', style: styles.note }, t(`modeHint.${mode}`)),
        recommendation !== null && recommendation !== undefined && h('div', {
          key: 'need',
          style: styles.need,
        }, t(`need.${recommendation.need}`)),
        showsTarget && h('div', { key: 'target', style: styles.target },
          `${t('target')}：${target.name}${target.reasoningEffort === null ? '' : ` · ${target.reasoningEffort}`}`),
        recommendation !== null && recommendation !== undefined && h('div', { key: 'note', style: styles.note },
          recommendation.applicable === false ? t('unavailable') : t(`reason.${recommendation.reason}`)),
        showsTarget && h('div', { key: 'row', style: styles.row }, [
          h('button', {
            key: 'apply',
            type: 'button',
            style: styles.primary,
            disabled: locked || busy,
            onClick: onApply,
          }, t('apply')),
          h('button', {
            key: 'dismiss',
            type: 'button',
            style: styles.button,
            disabled: busy,
            onClick: () => dismiss?.(),
          }, t('dismiss')),
        ]),
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // The draft guard runs before Send, which is the only moment a switch
        // can still prevent the Host's own image refusal.
        ctx.slots.inject('conversation.input.dock', () => {
          ctx.slots.register(
            { name: 'conversation.input.dock', id: 'prompt-model-router-failover', order: 30 },
            FailoverGuard,
          )
          ctx.slots.register(
            { name: 'conversation.input.dock', id: 'prompt-model-router-guard', order: 40 },
            ImageGuard,
          )
        })

        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register(
          { name: 'conversation.input.model.options', id: 'prompt-model-router', order: 5 },
          RoutingRow,
        ))
      },
    }
  },
})
