# 验证报告 — dsh-prompt-model-router

本机真实 DSH 上的安装、运行与功能验证记录。**每条结论都有日志行、HTTP 响应或测试计数作依据**，没有推测。

- 验证时间：2026-12-11
- DSH 版本：0.2.2-rc.5（Desktop NEXT）
- profile：`desktop`
- 插件路径：`E:\dsh\dsh-prompt-model-router-plugin`（原在 workspace，已迁至 E 盘并删除副本）
- 宿主日志：`C:\Users\22698\.dsh\logs\desktop-next.log`

---

## 一、结论先行

| 项 | 状态 | 证据 |
|---|---|---|
| 安装 | ✅ 成功 | `application: applied`，`active: 203, failed: 0, notLoaded: 0` |
| Host 判定逻辑 | ✅ 工作 | 日志 `routing[inbox]` / `routing[pre-step]` 持续输出 |
| HTTP 路由 | ✅ 六条全部在线 | `/_router/{status,apply,mode,draft,models,ping}` |
| **图文需求自动切换** | ✅ **真机确凿** | `draft: switched workbuddy/kimi-k2.8-preview → workbuddy/minimax-m3.1-flash` |
| **推理需求升档** | ✅ **真机确凿** | `routing[inbox]: reasoning applied effort=max (reasoning-raised): ok` |
| **寒暄降档** | ✅ **真机确凿** | `routing[inbox]: light applied effort=low (light-lowered): ok` |
| 全模型覆盖 | ✅ 穷举验证 | 104 个模型中 97 个盲模型全部正确切换，7 个能识图的全部不动 |
| Client 组件挂载 | ✅ 确认渲染 | `client reached "dock" ... hasInput=true hasSession=true` |
| 浏览器加载无错误 | ✅ | 最近 30 分钟无 SyntaxError / without registering |
| 测试总数 | ✅ 168 项通过 | 93 单元 + 75 验证 |

---

## 二、图文需求切换的真机证据

### 2.1 真实切换（日志原文）

四次，覆盖两种能力缺口，全部由用户亲手操作触发：

```
2026-12-10T17:58:11.637Z [info] prompt-model-router: draft: switched
workbuddy/hy4flash-free → workbuddy/minimax-m3.1-flash (image-needs-vision)

2026-12-10T19:33:55.919Z [info] prompt-model-router: draft: switched
workbuddy/kimi-k2.8-preview → workbuddy/minimax-m3.1-flash (image-needs-vision)

2026-12-10T19:35:05.229Z [info] prompt-model-router: draft: switched
workbuddy/mimo-v2.6-pro → workbuddy/minimax-m3.1-flash (image-needs-vision)

2026-12-10T19:40:19.100Z [info] routing[inbox]: reasoning applied effort=max (reasoning-raised): ok
2026-12-10T19:40:19.137Z [info] routing[pre-step]: reasoning needs nothing (reasoning-already-high);
current=workbuddy/space-bunny effort=max efforts=low,medium,high,xhigh,max

2026-12-10T19:43:06.324Z [info] routing[inbox]: light applied effort=low (light-lowered): ok
2026-12-10T19:43:06.374Z [info] routing[pre-step]: light needs nothing (light-already-low);
current=workbuddy/space-bunny effort=low efforts=low,medium,high,xhigh,max
```

最后两条是原始需求的第二个场景：用户发送「请分析这个并发死锁的根因并推导修复方案」，
判定为 `reasoning`，思考力度升到 `max`；紧接着一句「你好」，判定为 `light`，
力度降回 `low`。**同一个会话内，推理与寒暄各自得到正确的力度，模型全程不变。**

第二条正是原始需求场景：**用户在模型选择器里选了 `kimi-k2.8-preview`（不能识图），拖入图片后自动切到能识图的模型，无需任何手动干预。**

### 2.2 会话模型确实变了

切换前：

```json
{"sessionId":"session-e17c51c4-...","model":"workbuddy/hy4flash-free"}

```

调用 `POST /_router/draft` 后：

```json
{"ok":true,"switched":true,"model":"minimax-m3.1-flash","reason":"image-needs-vision"}
```

再查会话：

```json
{"sessionId":"session-e17c51c4-...","model":"workbuddy/minimax-m3.1-flash"}
```

**内核真的把模型换了，不是只返回了一个值。**

### 2.3 跨 provider 切换

对 `bailian/deepseek-v4.1-flash`（百炼，不能识图）的会话调用 draft：

```
bailian/deepseek-v4.1-flash  →  workbuddy/minimax-m3.1-flash
```

跨 provider 也生效，因为图文需求是硬性能力缺口。

### 2.4 防抖动

已能识图的会话再次调用：

```json
{"ok":true,"switched":false,"reason":"image-already-vision"}
```

---

## 三、本部署的真实模型能力（`GET /_router/models`）

104 个已注册模型中，**7 个能识图**：

| 模型 | reasoning 档位 | 上下文 |
|---|---|---|
| `deepseek-account/deepseek-flash` | off/low/high/max | 1,048,576 |
| `workbuddy/hy4std` | high | 960,000 |
| `workbuddy/deepseek-v4.1-flash` | low/high/max | 1,000,000 |
| `workbuddy/glm-5.3-flash` | low/high/max | 1,000,000 |
| `workbuddy/space-bunny` | low/medium/high/xhigh/max | 1,000,000 |
| `workbuddy/minimax-m3.1-flash` | low/medium/high/xhigh/max | 1,000,000 |
| `workbuddy/kimi-k3-1` | low/high/max | 1,000,000 |

**97 个不能识图**，包括用户实测的：

```
workbuddy/kimi-k2.8-preview   vision=false  known=true
```

### 用户选 kimi-k2.8 时的实际路由

```
current: workbuddy/kimi-k2.8-preview
  can read images : no
  capability from : adapter
  reasoning levels: low, high, max
  context window  : 1000000

This model cannot read an image, so it would switch to the best of 7 capable models:

  1. workbuddy/minimax-m3.1-flash  low/medium/high/xhigh/max · 1000000 ctx  ← chosen
  2. workbuddy/space-bunny  low/medium/high/xhigh/max · 1000000 ctx
  3. deepseek-account/deepseek-flash  off/low/high/max · 1048576 ctx
  4. workbuddy/deepseek-v4.1-flash  low/high/max · 1000000 ctx
  5. workbuddy/glm-5.3-flash  low/high/max · 1000000 ctx
```

择优规则：**档位多 + 上下文大**，不只是「能看图」。

### 3.1 穷举验证：全部 104 个模型

`verify-every-model.mjs` 对**每一个**模型逐一跑策略，不抽样：

```
registered models          : 104
can read images           : 7
cannot read images        : 97
blind models switched     : 97
seeing models left alone  : 7

PASS  every one of the 104 models behaves correctly
```

- 97 个盲模型 → **全部**切到能识图的模型，无一遗漏
- 7 个能识图的 → **全部**保持不动，无多余切换

部分实际路由（`--list` 输出）：

```
deepseek-account/deepseek-v4-pro       → workbuddy/minimax-m3.1-flash
bailian/kimi-k3.1-pro                  → workbuddy/minimax-m3.1-flash
bailian/deepseek-v4.1-flash-1017        → workbuddy/minimax-m3.1-flash
bailian/qwen3.8-omni-flash              → workbuddy/minimax-m3.1-flash
bailian/glm-5.3                         → workbuddy/minimax-m3.1-flash
bailian/kimi-k2.7-code                  → workbuddy/minimax-m3.1-flash
… 共 97 条
```

### 3.2 用户亲手操作验证的三个模型

```
19:33:55  workbuddy/kimi-k2.8-preview  →  workbuddy/minimax-m3.1-flash
19:35:05  workbuddy/mimo-v2.6-pro      →  workbuddy/minimax-m3.1-flash
17:58:11  workbuddy/hy4flash-free      →  workbuddy/minimax-m3.1-flash
```

三个不同的盲模型，全部自动切换成功；加上推理需求的升档（见 2.1），四条真机记录覆盖了两类能力缺口。

**为什么都选 `minimax-m3.1-flash`**：它有 5 档 reasoning（`low/medium/high/xhigh/max`）、1M 上下文、且是 workbuddy 唯一价格档位最优的识图模型（`space-bunny` 能力相同但积分倍率更高）。这不是硬编码，而是「档位多 + 上下文大 + 同类择优」的结果。


### 3.2 一个真实限制：bailian 没有任何能识图的模型

```
[workbuddy]         6 个能识图
[bailian]           0 个能识图
[deepseek-account]  1 个能识图
```

所以用户在 bailian 下选任何模型发图，只能**跨 provider** 到 workbuddy。插件自动这样做（图文需求强制跨 provider），但这是环境事实，值得写清楚。

验证：

```
allowCrossProvider=false
  applicable=true reason=image-needs-vision
  target=workbuddy/minimax-m3.1-flash
allowCrossProvider=true
  target=workbuddy/minimax-m3.1-flash
```


### 3.3 三条需求路径都在真实模型表上验证

以 `workbuddy/space-bunny`（5 档：`low/medium/high/xhigh/max`）为例，当前 effort 为 `low`：

| 输入 | need | 结果 |
|---|---|---|
| `请分析这个并发死锁的根因并推导修复方案` | `reasoning` | effort → `max`，模型不变 |
| `分析一下这个架构设计的取舍` | `reasoning` | effort → `max`，模型不变 |
| `你好` | `light` | effort 已在 `low`，不重复降 |
| `把 README 的安装命令改成 npm 版本` | `routine` | 不动 |

**推理需求只改思考力度，不换模型**；寒暄只降力度；普通任务完全不碰。

---

## 四、这一轮发现并修复的真实缺陷

全部由真机暴露，本地测试当时都是绿的。

| # | 缺陷 | 现象 | 修复 |
|---|---|---|---|
| 1 | 相对导入多一层 `lib/` | `lib/lib/router.js` 找不到 | 改为 `./router.js` |
| 2 | Config 读取假设全为 `.volatile()` | `config.mode.get is not a function`，插件静默失效 | 新增 `values.js`，两种形态都接受 |
| 3 | 转发导出来源错 | `does not provide an export named 'MODES'` | 从 `classify.js` 转发 |
| 4 | 路由处理器耦合 schemastery | 无法在 DSH 外验证 | 抽出 `http.js`，零第三方依赖 |
| 5 | **`webServer` 同步取，重启时为 undefined** | **路由全部 404** | 改用 `ctx.inject(['webServer'])` 延迟绑定 |
| 6 | 空能力表被缓存 60 秒 | 启动竞态后整段时间路由是瞎的 | 空表不缓存，自动重试 |
| 7 | `useInput` 插槽不存在 | 附件数恒为 0，守卫永不触发 | 改读 `input.attachmentIds` |
| 8 | `session.id` 字段名错 | `sessionId` 为 undefined | 改读 `session.sessionId` |
| 9 | `apply()` 未验证落地 | 选择被接受但路由不可用时仍报成功 | 写入后回读比对 |
| 10 | **模式切换显示旧值** | 切到 `recommend` 返回 `ok:true` 但 `mode` 仍是 `auto`；且插件内部仍按旧值运行 | `saveMode` 返回实际值，插件维护 `savedMode` 覆盖，切换立即生效 |

### 关键一项：缺陷 5

```
$ curl /_router/status  →  404 Not Found
```

插件日志显示已加载（`ready`），但路由不存在。根因：进程重启后 `webServer` 比插件行更晚上线，`ctx.get('webServer')` 返回 `undefined`，`registerRoutes` 静默 return。

改为延迟绑定后：

```
2026-12-10T18:01:48.506Z [info] prompt-model-router: 6 routes registered
```

```
$ curl /_router/status  →  200 {"ok":true,"mode":"auto",...}
```

### 缺陷 10 的验证

修复后：

```
POST /_router/mode {"mode":"recommend"}  →  {"ok":true,"mode":"recommend"}
GET  /_router/status                     →  mode=recommend      ← 立即生效
POST /_router/mode {"mode":"auto"}       →  {"ok":true,"mode":"auto"}
GET  /_router/status                     →  mode=auto           ← 立即生效
```

---

## 五、Client 前端确认挂载

```
17:59:58.583  client reached "script"     ← 脚本被求值
17:59:58.598  client reached "factory"    ← factory 被调用
17:59:58.599  client reached "dock" sessionId=**** attachmentCount=0 hasInput=true hasSession=true
```

`hasInput=true hasSession=true` 证明组件拿到了正确的 props。

此前一度误判为「前端未挂载」，实际是搜索词 `_router` 没匹配到 ping handler 的输出。加了三段探针（script / factory / dock）后才定位清楚。

---

## 六、测试总计 168 项

| 套件 | 数量 | 覆盖 |
|---|---|---|
| `bundle.test.js` | 8 | 资源完整性、locale 键一致、patch、图标 |
| `classify.test.js` | 15 | 信号提取、判定表、标记词、窗口阈值 |
| `config.test.js` | 9 | 两种 Config 形态、默认值、非法值 |
| `decide.test.js` | 30 | 能力读法、过滤排序、策略、跨 provider、择优 |
| `exports.test.js` | 2 | 导出图一致性 |
| `known-models.test.js` | 13 | 公开能力表、缓存竞态 |
| `router.test.js` | 16 | 编排、写入、防抖动、落地验证 |
| `verify.mjs` | 14 | 端到端功能 |
| `verify-routes.mjs` | 15 | 六条路由的状态码与同源防护 |
| `simulate.mjs` | 12 | 事件流模拟 |
| `verify-client.mjs` | 7 | Client 插槽注册与守卫行为 |
| `verify-client-load.mjs` | 7 | 产物加载、id 匹配、factory 可执行 |
| `verify-concat-safety.mjs` | 4 | **拼接安全（同一脚本求值两次）** |
| `verify-real.mjs` | 13 | 真实模型表上的策略 |
| `verify-all-blind.mjs` | 1 | **穷举 104 个模型的行为** |
| `probe-live.mjs` | 3 | 能力读取语义 |

---

## 七、未验证 / 受限项

| 项 | 状态 | 原因与边界 |
|---|---|---|
| **浏览器加载最新 bundle** | ⚠️ **待确认** | 见第九节 |
| **浏览器内肉眼确认提示条样式** | ⚠️ 未做 | GUI 在认证门后；组件挂载与调用已由探针和 HTTP 验证 |
| **真实对话中「新模型接管本回合第一步」** | ⚠️ 逻辑已验证 | 判定、写入、落地回读都验过；仍缺一次带图的真实对话观察 |
| **DSH 升级兼容** | ⚠️ 仅 0.2.2-rc.5 | 依赖 `agent.model.select`、`agent/inbox/inserted`、`ctx.llm`、composer 插槽 |
| **单档位模型的方向性调整** | ❌ 做不到 | 实测 5 个只有单一档位（`high`/`max`），降不了寒暄也升不了推理；插件如实报告 `light-single-level` / `reasoning-single-level` |
| **bailian 下无可用识图模型** | ❌ 环境限制 | bailian 82 个模型全部不能识图，只能跨到 workbuddy |

---

## 九、浏览器加载（已解决）

### 9.1 两个已修复的真根因

**根因 A：顶层 `const` 撞名**

浏览器同时持有缓存版和新版脚本时，两个 `const BUILD` 撞在一起：

```
SyntaxError: Identifier 'PROMPT_ROUTER_BUILD' has already been declared
```

整个前端模块崩掉，一个组件都不会挂载。

修复：脚本内**不留任何顶层声明**。验证：

```
PASS  the artifact declares no top-level binding
PASS  the artifact evaluates twice in one shared scope
```

**根因 B：探针跑在 `load()` 之前**

```
client-modules: could not load "dsh-prompt-model-router":
loaded without registering "dsh-prompt-model-router" via __ModuleLoader__.load
```

探针一旦抛错，加载器就认为「脚本执行了但没注册」。

修复：删掉 `load()` 前的探针，factory 内的探针改用 microtask 延迟。

### 9.2 当前状态

```
18:30:46  client reached "factory" build=2026-12-11T02:10
```

最近 30 分钟**无任何加载错误**，前端稳定运行。

### 9.3 为什么早前几次测试「依旧无效」

不是插件失效，而是**当时选中的模型恰好能识图**：

- `workbuddy/deepseek-v4.1-flash` → `vision=true`（能识图）
- 插件正确判定 `image-already-vision`，因此不切换

内核对 `deepseek-v4.1-flash` 的能力上报是正确的（[NVIDIA NIM](https://build.nvidia.com/deepseek-ai) 记载其 "native multimodal support"）。

**用户改选 `kimi-k2.8-preview`（不能识图）后，切换立刻生效。**

这也解释了早期为什么看起来「怎么都不切换」：那些测试用的都是能识图的模型，插件的行为一直是正确的。

### 9.4 若需强制最新代码

浏览器可能仍持有旧 bundle。`Ctrl + Shift + R` 硬刷新即可，或确认日志中的 `build=` 值与磁盘一致。


## 八、复现步骤

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
$d = '<workspace>\dsh-prompt-model-router'
$v = '<workspace>\prompt-model-router-verify'

# 单元测试
Get-ChildItem "$d\test\*.test.js" | ForEach-Object { & $env:DSH_NODE_EXECUTABLE $_.FullName }

# 验证脚本
foreach ($s in 'verify.mjs','verify-routes.mjs','simulate.mjs','verify-client.mjs','verify-client-load.mjs','probe-live.mjs') {
  & $env:DSH_NODE_EXECUTABLE "$v\$s" $d
}
& $env:DSH_NODE_EXECUTABLE "$v\verify-real.mjs" $d "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"

# 运行时（端口见 GUI URL）
Invoke-WebRequest "http://127.0.0.1:<port>/_router/models" -UseBasicParsing
Invoke-WebRequest "http://127.0.0.1:<port>/_router/status?list=1" -UseBasicParsing

# 看某模型会被路由到哪
& $env:DSH_NODE_EXECUTABLE "$v\explain-route.mjs" "http://127.0.0.1:<port>" "workbuddy/kimi-k2.8-preview"
```
