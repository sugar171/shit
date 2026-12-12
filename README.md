# dsh-prompt-model-router

> **作者的话**（往下滑是正经技术文档）
>
> 起因很蠢：大半夜神志不清，想着"要是有个插件能自动帮我切模型就好了"，然后就动手了。
>
> **做完了才发现一个尴尬的事**：模型在思考（reasoning）的时候，切换已经太晚了——那时候 token 已经烧出去了，换个模型也追不回来。也就是说，这插件能省的，其实比我想的要少。
>
> 还有个更尴尬的：我本来想做个**给小白用的**插件。结果做到一半想明白，真小白根本用不上它——因为用得上这插件的人，得先能自己判断"我这条需求到底需要什么"。能判断这个，你就不是在用插件的小白，而是已经有点数了。**所以这插件真正的用户，是不算小白的那批人。** 定位从一开始就有点歪。
>
> 那为什么还是做完了？做了一半了，扔了可惜，就继续做完吧。所以端了一坨上来给大伙看看。
>
> 它能干的事：根据你输入的提示词自动识别任务类型（编程 / 写作 / 分析 / 闲聊），据此推荐——或在你允许时自动切换——更适合的模型，顺带调思考推理档位。不神，但确实能省一点手动切换的力气。
>
> **希望这东西有用。**
>
> **后续我应该不会继续拓展了。** 如果有大佬愿意解决"细粒度"的问题（比如把 `code` 再细分成调试 / 写脚本 / 架构设计，给不同档位），这里直接改动就行，MIT 许可证，随便改、随便 fork，不用问我。
>
> *写给未来的自己：下次大半夜别乱做决定。*
>
> 同样的内容也单独存了一份在 [NOTES.md](NOTES.md)。

---

**Prompt model router** — reads the prompt you actually typed, works out which model and reasoning effort it needs, and **recommends first instead of switching behind your back**.

A DeepSeek Harness (DSH) plugin. Targets DSH 0.2.x.

---

## What it fixes

Two original scenarios:

| Scenario | Today | With this plugin |
|---|---|---|
| **图文需求 (a prompt with an image)** | You answer an image-bearing prompt with a model that has **no image recognition capability**, and the request fails or the image is dropped | An `image` block in the prompt routes to a model that can actually see |
| **推理需求 set 更高 (reasoning cranked up)** | The reasoning effort is set very high, so typing `你好` makes the agent think for a long time before answering | A greeting is recognised as a greeting and the effort drops to that model's lowest level; a real derivation raises it to the highest |

---

## Design rules

1. **The user chooses whether.** Three modes: `off` / `recommend` / `auto`. The default is `recommend` — suggestions only, never silently changing your model or your bill. The switch lives in the composer's model menu.
2. **Only your own prompt counts.** The classifier reads the message whose `source.kind` is `user`. Injected context, tool output, and plugin notices never participate.
3. **No invented model list.** Capabilities come from the deployment's real registry (`ctx.llm.listProviders` / `listModels` / `resolveModelInfo`). An unregistered model never participates.
4. **You can always override.** The card offers **Use this** and **Not now**; even after an automatic switch you can change the model by hand, and this turn will not override you.

---

## Routing rules

Rules are an **ordered table**: the first matching row decides, with no nesting.

| Priority | Condition | Need | Action |
|---|---|---|---|
| 1 | the message carries an `image` block | **图文需求** | route to a model with image input; no change if the current model already has it |
| 2 | the whole prompt is a greeting (`你好` / `谢谢` / `继续`, ≤24 chars) | Greeting | drop the effort to that model's lowest level |
| 3 | estimated tokens > current window × 0.8 | Long prompt | route to a wider window |
| 4 | a reasoning marker matches (`证明` / `为什么` / `架构` / `并发` / `根因` …) | **推理需求** | raise the effort to that model's highest level |
| 5 | anything else | Ordinary task | keep the current model and effort |

**Anti-flicker:** nothing is written when the target already matches; one decision per turn; an effort-only change never re-routes the model.

---

## Install

```shell
dsh plugin --profile desktop add /path/to/dsh-prompt-model-router
```

Or choose the directory under **Plugins → Add plugin**.

**Fully quit and reopen DSH** afterwards — the Host half needs a recomposition.

---

## Configuration

Put this in the profile's `cordis.patch.yml`; it survives upgrades:

```yaml
- id: prompt-model-router
  name: 'dsh-prompt-model-router'
  config:
    mode: recommend          # off | recommend | auto
    allowCrossProvider: false
    includeSubagents: false
    reasoningMarkers: [...]  # appended to the shipped list
    lightUtterances: [...]   # appended to the shipped list
```

| Field | Default | Meaning |
|---|---|---|
| `mode` | `recommend` | whether it acts, and how far |
| `allowCrossProvider` | `false` | allow recommending a model from **another provider** (another credential, another bill) |
| `includeSubagents` | `false` | route subagent sessions too |
| `reasoningMarkers` | built-in | extra substrings that mark a 推理需求 |
| `lightUtterances` | built-in | extra whole-prompt greetings |

Or switch directly:

```text
/auto-model status
/auto-model recommend
/auto-model auto
/auto-model off
```

---

## Where the UI is

Inside the composer's **model menu**, right below the model and reasoning rows:

- the three-way mode switch (off / recommend / automatic)
- the detected need
- the recommended target and the reason
- **Use this** and **Not now**

No new page, no replaced host control.

---

## Known limitations

- **Local rules, not semantic understanding.** The marker lists cover common phrasing; an unusual wording falls back to "ordinary task", which changes nothing — a safe failure.
- **A switch during `agent/pre-step` only affects the next step**, which is why this plugin hooks `agent/inbox/inserted` (before the turn opens) so the turn's first step already uses the new model.
- **Unknown capability is not a denial.** When an adapter discloses no `inputModalities`, that model is neither treated as able to see nor as proven unable.
- **A switch invalidates KV cache.** Hence: only write when the target truly differs, and decide once per turn.
- **A model with a single reasoning level cannot be adjusted directionally.** On the machine this was verified against, 7 of 124 models declared reasoning levels and 5 of those declared exactly one (`high` or `max`). Such a model can neither lower a greeting nor raise a derivation; the plugin reports `light-single-level` / `reasoning-single-level` rather than claiming the effort was already right.
- **Tied to DSH 0.2.x internals** (`agent.model.select`, `agent/inbox/inserted`, `ctx.llm`, the composer slot). Re-run the tests after a DSH upgrade.

---

## Development

```shell
node --test test/
```

The pure modules need no host to test:

| File | Responsibility |
|---|---|
| `lib/signals.js` | extract signals from message blocks (text, token estimate, image/file presence) |
| `lib/classify.js` | ordered rule table → need |
| `lib/capabilities.js` | read the host capability table, filter and rank |
| `lib/decide.js` | policy: need + candidates → one complete decision |
| `lib/router.js` | stateful orchestration: cache, per-session memory, the only write path |
| `lib/index.js` | Cordis wiring: Config, events, HTTP, command |

---

## License

MIT
