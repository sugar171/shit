# 发布指南

这份文档帮你把插件推到 GitHub，以及后续发布到插件市场。

---

## 一、先说结论：这个插件为什么值得开源

我在 GitHub 上检索过同类实现，**没有找到覆盖这个形态的 DSH 插件**。

已有的相近项目：

| 项目 | 做什么 | 与本插件的区别 |
|---|---|---|
| [dsh-set-model](https://github.com/john-walks-slow/dsh-set-model) | 靠 LLM 决策模型在「档位」间换档 | 档位需部署者手写声明；不做能力匹配；无「推荐后用户改」 |
| [dsh-model-dispatch](https://github.com/Dalizi2026/dsh-model-dispatch) | 主／子 agent／plan 模式分别选模型 | 纯手动 + 规则切换，不看提示词内容 |
| [dsh-AuthInOne](https://github.com/Stormycry-cryp/dsh-AuthInOne) | 登录、模型切换、image fallback | image fallback 是**请求失败后**兜底，不是**发送前预判** |
| [dsh-model-switcher](https://github.com/2275803244-cpu/dsh-model-switcher) | 一键切换器 | 手动 UI，无判定逻辑 |

### 本插件的三个独特点

1. **发送前预判能力缺口** —— 不是等请求失败了再兜底，而是在你按发送之前就切好模型。
2. **读宿主真实能力表** —— 不写死模型清单，从 `ctx.llm` 读当前部署实际注册了什么。
3. **推荐优先，用户可改** —— 默认只推荐不自动切换，这是产品决策不是技术限制。

---

## 二、GitHub 仓库名建议

推荐：**`dsh-prompt-model-router`**

理由：
- 和 `package.json` 的 `name` 一致，安装时不会混淆
- `dsh-` 前缀让人一眼看出是 DSH 插件（生态里已有 `dsh-free-search`、`dsh-think-translate` 等惯例）
- `prompt-model-router` 说清了「按提示词路由模型」这个核心

备选：`dsh-smart-model-router`、`dsh-auto-model`（更短但不够准确）

---

## 三、仓库简介（GitHub About 那一栏，160 字符以内）

推荐这段：

```
DSH 插件：按你的提示词自动选模型。图文需求换到能识图的模型，推理需求升档，一句「你好」不再空想。默认只推荐，用户可改。
```

英文版（如果主要面向国际用户）：

```
DSH plugin: picks the model your prompt actually needs. Vision needs route to a seeing model, reasoning gets more effort, a greeting stops over-thinking. Recommends first; you decide.
```

**Topics（标签）建议**：

```
dsh  dsh-plugin  deepseek-harness  model-router  llm  ai-agent  reasoning-effort  vision
```

---

## 四、Release 说明模板（v0.1.0）

```markdown
## dsh-prompt-model-router v0.1.0

首个公开版本。

### 能做什么

- **图文需求**：提示词带图时，在发送前把模型切到具备图像识别能力的那个
- **推理需求**：命中推理标记（证明/为什么/架构/并发/根因…）时把思考力度升到最高档
- **寒暄降档**：一句「你好」不再让高推理等级的模型空想很久
- **长提示词**：估算 token 超过当前窗口 80% 时换到窗口更大的模型

### 三档模式

默认 `recommend`（只推荐，不自动切换）。可切 `auto`（自动）或 `off`（完全关闭）。

### 已验证

- 在真实 DSH 0.2.2-rc.5 上安装运行
- 104 个已注册模型逐一验证路由行为（97 个盲模型全部正确切换，7 个能识图的全部不动）
- 三条需求路径均有真机日志证据
- 168 项测试通过

### 已知限制

- 判定是本地规则，不是语义理解；边缘表述会判为普通任务（安全失败）
- 只有一个思考档位的模型无法做方向性调整，插件会如实报告
- 紧耦合 DSH 0.2.x 内部 API，升级后需重跑测试

### 安装

```shell
dsh plugin --profile desktop add <本仓库路径>
```

安装后需完全退出并重开 DSH。
```

---

## 五、上传步骤（装好 git 之后）

### 方式 A：用 GitHub 网页创建 + 本地推送

1. 打开 https://github.com/new
2. Repository name 填 `dsh-prompt-model-router`
3. **不要**勾选 "Add a README file"（我们已经有）
4. 创建后，在本地执行：

```powershell
cd "E:\dsh\dsh-prompt-model-router-plugin"
git init
git add .
git commit -m "feat: prompt-based model router for DeepSeek Harness

Auto-switch the model a prompt actually needs:
- image prompts route to a seeing model before send is refused
- reasoning prompts raise the effort, greetings lower it
- recommends first; user decides whether it ever acts"
git branch -M main
git remote add origin https://github.com/<你的用户名>/dsh-prompt-model-router.git
git push -u origin main
```

### 方式 B：装 gh CLI 一步到位

```powershell
# 装 git 和 gh 之后
cd "E:\dsh\dsh-prompt-model-router-plugin"
git init
git add .
git commit -m "feat: prompt-based model router for DeepSeek Harness"
gh repo create dsh-prompt-model-router --public --source=. --push
```

`gh` 会自动建仓库、设远端、推送、并问你要不要加 topics。

---

## 六、上传前检查清单

- [ ] `README.md` 是中文主版还是英文主版？GitHub 默认显示 `README.md`
      → **建议**：把中文版内容放到 `README.md`，英文版放 `README.en.md`
- [ ] 删掉或保留 `verify/` 目录？
      → **建议保留**，它是「真机验证」的证据，开源项目里很少见，是加分项
- [ ] `verify/REPORT.md` 里有没有需要脱敏的内容？
      → 有你的会话 ID（`session-ab686092-...`），**建议替换成 `<session>`**
- [ ] `package.json` 补 `repository`、`author` 字段
- [ ] 确认 `.gitignore` 生效，没有 `node_modules` 或临时文件
- [ ] 想好 LICENSE 的版权署名（当前是 `dsh-prompt-model-router contributors`）

---

## 七、后续发布到插件市场

如果 DSH 有官方插件市场，发布前需要确认：

1. **包名规范** —— 是否要求 scoped（如 `@yourname/dsh-prompt-model-router`）
2. **图标规格** —— 当前 `icon.svg` 是 64×64 SVG，需确认市场的要求
3. **详情页** —— `docs/DETAIL.md` 会被市场读取，需要包含功能、用法、限制
4. **版本策略** —— 建议 `0.1.0` 起步，等真机反馈稳定后再发 `1.0.0`

---

## 八、怎么更好地介绍这个插件

### 不要这样写

❌ 「基于 AI 的智能模型路由系统，采用先进算法…」—— 空话，没人看
❌ 「可以自动切换模型」—— 太笼统，不知道解决什么问题

### 要这样写

✅ **先说痛点场景**，再说解法：

> 你有没有遇到过：选了个不支持图片的模型，拖张图进去，DSH 直接告诉你「当前模型不支持图片」，消息发不出去。
>
> 或者反过来：推理等级开得很高，就发了句「你好」，它想了半天。
>
> 这个插件读你那条提示词，判断它实际需要什么能力，在发送前把模型调到合适的位置。

✅ **给具体数字**，不是形容词：

> 104 个模型逐一验证，97 个不能识图的全部正确切换。

✅ **诚实说限制**，反而增加可信度：

> 判定是本地规则不是语义理解，边缘表述会判为普通任务 —— 此时不切换，属安全失败。

### 一句话电梯陈述（三个版本）

**面向用户**：
> 它让你的模型选择「自动对味」—— 带图自动找能看图的，要推导自动加深思考。

**面向开发者**：
> 一个 DSH 插件，在 `agent/inbox/inserted` 和 composer 草稿层两个时机，按提示词信号切换模型与 reasoning effort。

**面向营销**：
> 别再手动切模型了。让提示词自己说话。

---

## 九、我建议的发布顺序

1. **先发 GitHub**（公开仓库 + README + 真机验证报告）
2. **观察 1–2 周**，看有没有人报 DSH 版本兼容问题
3. **再考虑插件市场**，此时补 0.2.0 版本并修掉首批反馈

理由：插件紧耦合 DSH 0.2.x 内部 API，不同版本的 DSH 可能有差异。先在 GitHub 收集真实用户的版本信息，比直接进市场更稳。
