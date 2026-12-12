# 交接文档（给新会话 / 新接手者）

> 这份文档让任何人——包括未来的你自己、或一个刚建的新会话——能在不重看整个对话历史的前提下，搞清这个插件做到哪了、接下来该做什么、以及哪些坑不能踩。

最后更新：2026-12-12 16:30（10 项决策全部落地 + 3 个存量 bug 修复）

---

## 一、这是什么

**dsh-prompt-model-router**：一个 DeepSeek Harness（DSH）插件，读用户提示词，判断它需要哪个模型、哪档思考强度，默认「只推荐、不自动切换」。

代码位置：`E:\dsh\dsh-prompt-model-router-plugin`（唯一来源，工作区已无副本）

---

## 二、当前完成度

### 已经做出来、并且真机验证过的

| 功能 | 状态 | 验证方式 |
|---|---|---|
| 图文需求自动切换 | ✅ | 真机日志 `draft: switched` |
| 推理升档 / 寒暄降档 | ✅ | 真机日志 `effort=max/low` |
| 任务类型判定（code/writing/analysis/chat） | ✅ | 单测 + 真机 |
| 从 profile 读模型说明（`descriptionZh`） | ✅ | 启动日志 `desc=127` |
| 从 profile 读倍率（`creditMultiplier`） | ✅ | 启动日志 `cost=19` |
| 成本排序（能力 > 特长 > 档位 > 上下文 > 价格） | ✅ | 单测 |
| provider 冷却（失败后避开） | ✅ | 单测 + 真机 |
| 模型可用性记录（成功一次 = 已验证） | ✅ | 真机 `/_router/models` 的 `verified` 字段 |
| 调用失败后显示可点选切换列表 | ✅ | 单测 `verify-failover.mjs` |
| **推理标记计数分档（单→次高，双+→最高）** | ✅ | 单测 `decisions.test.js`（2026-12-12） |
| **超短回复全部继承上下文** | ✅ | 单测 `thread.test.js`（2026-12-12） |
| **QUOTA 30min / RATE_LIMIT 60s 分开冷却** | ✅ | 单测 `decisions.test.js`（2026-12-12） |
| **手工能力覆盖 `modelCapabilityOverrides`** | ✅ | 单测（大小写不敏感、空数组不误覆盖）（2026-12-12） |
| **急/不急识别 → 建议快模型（不自动切）** | ✅ | 单测 `decisions.test.js`（2026-12-12） |
| **`effortOverrideTolerance` 默认 3** | ✅ | 单测（2026-12-12） |

### 测试基线（2026-12-12）

- 单元测试：**241 项**（含新增 `decisions.test.js` 14 项决策回归）
- 离线验证脚本：**76 项**
- 死代码审计：**CLEAN**
- 真机验证（重装后）：见 `verify/REPORT.md` 追加节

---

## 三、目录结构

```
lib/
  signals.js        从消息块提取信号
  classify.js       有序规则表 → need（image/reasoning/light/long-context/routine）+ 产出动词标记
  task-type.js      任务类型判定（code/writing/analysis/chat）+ 上下文继承 + 换话题重置
  profiles.js       读 profile 的 descriptionZh → 模型特长打分
  cost.js           读 profile 的 creditMultiplier → 倍率
  ranking.js        排序：能力 → 特长 → 档位 → 上下文 → 价格
  capabilities.js   loadRoutes / rank / filter / toRoute / sameRoute / 路由缓存
  decide.js         决策核心：need + taskType + demanding → Decision
  cheaper.js        降本建议（一次性）+ CostHintLedger
  cooldown.js       provider/模型 冷却 + CooldownLedger + exhaustionOf
  availability.js   可用性记录 + FailoverLedger（失败后建议切换）
  respect.js        EffortLedger（尊重用户手动改的档位）
  profile-path.js   找 profile 目录（排除 .asar！）
  router.js         有状态编排
  values.js         Config 读取（零依赖）
  config.js         Config schema（唯一依赖 schemastery 的文件）
  index.js          Cordis 接线：事件、路由、命令
  http.js           7 条路由的处理器（零依赖）
client.js           前端：ImageGuard + FailoverGuard + RoutingRow
```

### 7 条 HTTP 路由

`/_router/status`、`/_router/models`、`/_router/apply`、`/_router/mode`、`/_router/draft`、`/_router/ping`、`/_router/switch`

---

## 四、关键技术决策（不要推翻，除非有明确理由）

1. **用位置不用绝对档名**：`efforts[length-1-offset]`，不要写死 `high`。因为 `low/high/max` 和 `low/medium/high/xhigh/max` 里「high」的位置不同。

2. **任务特长切换默认关闭**（`taskFitSwitching: false`）。曾经默认开，导致 `routine` 任务都被切模型。教训：特长来自营销文案（`descriptionZh`），不是实测能力；切到没验证的模型一旦失败，用户看到的是「模型坏了」。

3. **只有「能力缺口」自动切换**：图片给不能识图的模型、provider 被限流。其余（特长更高、更便宜）只建议，不自动切。

4. **免费额度 = 已充值的 token**（用户的核心思想）：所有模型都有非零可用额度，成本讨论的前提是「每次消耗多少」而非「有没有余额」。但免费额度是账号状态，插件读不到，只能靠 `modelCosts` 手工填或未来接余额监测插件。

5. **费用红线**：任何会产生费用的操作（真实 API 调用、开通付费服务），必须先说明并拿到用户确认。血的教训：未经确认批量开通百炼第三方模型并用真实 API 调用验证，导致账号欠费 29.91 元。**验证可用性优先用只读接口或 mock，不要真实调用。**

---

## 五、四个血泪教训（都是真踩过的坑）

1. **改了代码必须重装**（remove_bundle + install_bundle），否则真机跑的是旧代码。这个坑踩了三次。

2. **profile 路径解析不能匹配 `.asar`**：Electron 让 app.asar 看起来像目录，且里面恰好有 cordis.patch.yml，会误判为 profile。`profile-path.js` 已排除 `.asar`。

3. **JSON 文件别用 PowerShell 写**：会引入 BOM 或改编码。一律用 Node 脚本（`readFileSync`/`writeFileSync`）。

4. **用了函数必须 import**：加了诊断代码调 `loadProfileDescriptions` 但忘了 import，导致 `capability snapshot failed`。已加静态检查 `exports.test.js` 的第三个测试（calls without import）兜底。

---

## 六、已拍板的问题（2026-12-12，全部落地）

完整版见 `docs/OPEN-QUESTIONS.md` 文末决策表，摘要：

| # | 问题 | 决定 |
|---|---|---|
| 1 | 冷却时长 | **分开**：QUOTA=30min（整 provider），RATE_LIMIT=60s（单模型） |
| 2 | 推理标记档位 | **计数**：单个→次高档，两个以上→最高档 |
| 3 | 降本建议 | 保留，只同能力同档位时建议 |
| 4 | 超短回复继承 | **全部继承**（`NO_INHERIT_MAX_CHARS = 0`，注意不是 Infinity！） |
| 5 | `effortOverrideTolerance` | 默认 **3**，用户可改 |
| 6 | 手动冷却接口 | **不做** |
| 7 | 任务子类型细分 | **不做**，靠 `taskMarkers` |
| 8 | 手动改档反馈 | 不作负样本（维持只尊重不学习） |
| 9 | `taskMarkers` | 已有 |
| 10 | 急/不急 | **做**：`urgencyMarkers` 识别，建议快模型（speed 特长），不自动切 |
| 11 | 明确不做 | 身份/情感识别、LLM 二次判定、难度分、额度轮询 |
| 12 | bailian 能力数据 | **加手工覆盖** `modelCapabilityOverrides`（README 高级用法） |

---

## 七、怎么跑测试 / 重装

```powershell
# 测试（每个文件单独跑，因为 Electron 的 node --test 不能 spawn）
$env:ELECTRON_RUN_AS_NODE='1'
Get-ChildItem "E:\dsh\dsh-prompt-model-router-plugin\test\*.test.js" |
  ForEach-Object { & $env:DSH_NODE_EXECUTABLE $_.FullName }

# 死代码审计
& $env:DSH_NODE_EXECUTABLE "E:\dsh\dsh-prompt-model-router-plugin\verify\audit-dead-code.mjs" "E:\dsh\dsh-prompt-model-router-plugin"
```

重装用 `plugin_manager` 工具的 `remove_bundle` + `install_bundle`（本地目录 `E:\dsh\dsh-prompt-model-router-plugin`）。

**注意**：过滤测试输出的噪声用 `Where-Object { $_ -notmatch 'crashpad|CategoryInfo|FullyQualifiedErrorId|所在位置|^\s*\+|NativeCommandError|CreateFile' }`。

---

## 八、下一步最该做的（我的建议）

按优先级：

1. **回答 OPEN-QUESTIONS 里未定的问题**（尤其 #2、#8、#11），否则后续扩展没方向
2. **如果用户要继续拉新模型**：先把「可用性记录」用起来——新模型默认「未验证」，排在已验证后面，避免再出现「切过去失败被误删」的循环
3. **接入余额监测插件**（如果市场里有）：把「免费额度/剩余额度」读进来，才能落地「免费额度=已充值token」的成本方案
4. **上 GitHub**：用户之前提过要开源发布，`docs/PUBLISH.md` 里有仓库名、简介、Release 模板、上传步骤

---

## 九、一个诚实的边界

「任务特长」信号来自模型的 `descriptionZh`（营销文案），不是基准测试。所以：

- 它**能**回答「这个模型自称擅长编程」
- 它**不能**回答「这个模型编程真的比另一个强」

在拿到真实评测数据之前，特长只能用来**排序建议**，不该用来**自动切换**。这是当前设计的底线。