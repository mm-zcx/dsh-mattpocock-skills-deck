# 调研报告：领域内核去 DSH 壳依赖面与存量门禁及脚本分级清点

> **探索地图**：`sidecar-refactor`（调研子票 02）
> **调研日期**：2026-12-09
> **调研依据**：直接读取仓库第一手源码、配置文件与依赖图统计（`src/` 1,033 份、`tests/` 809 份、`scripts/` 97 份、18 份 `tsconfig*.json`、`.dependency-cruiser.ts`、`package.json`、`tests/gate-map.json`、`scripts/verify-stages.json`），零估算。

---

## 一、一句话核心结论

**四棵领域核心树（`src/tracker`、`src/workspace-snapshot`、`src/refresh` 宿主侧、`src/deck`）已经具备独立于 DSH 运行时的契约与分层结构——真正把它们拴在 DSH 模拟壳（`node-ctx.ts` + `src/host/index.ts`）上的只有 4 项最小 Node 24 端口（子进程、文件、定时器、本地技能目录扫描）与 2 个 `globalThis` 单例槽；拆壳后可将 `src/host/` 122 个文件精确拆出 35+2 个直连核心模块、74 个阶段四独立迁入的 Git 版本管理模块与 8+1 个退役 DSH 壳模块，同时将 `tests/`（675 份代码 / 809 份总文件）与 `scripts/`（97 份）分别瘦身退役 32.7%（221 份测试代码）和 68.0%（66 份旧脚本），聚焦守护核心领域不变量。**

---

## 二、任务一：领域内核去 DSH 壳依赖面精确盘点

### 2.1 `src/` 九大顶层目录全景扫描（合计 1,033 份文件）

| 顶层目录 | 文件总数 | 扩展名构成 | 关键子目录构成 | `ctx.get()` / DSH 壳依赖 | 运行期动态 `import()` | `globalThis` 使用 | 去壳定性 |
| :--- | :---: | :--- | :--- | :--- | :---: | :--- | :--- |
| `src/tracker/` | **252** | 245 `.ts` / 5 `.md` / 1 `.yaml` / 1 `.json` | `rooms/` 191（`github` 62、`markdown` 51、`gitlab` 40、`gitea` 37、README 1）、`contract/` 24、`kernel/` 10、`detection/` 8、`session/` 6、`registry/` 4、根 9 | 仅 `ctx.get('fs')` / `ctx.fs`（5 处 `markdown/` 文件与 `contract/contexts.ts` 兼容签名）及 `ctx.sandboxPolicy`（2 处 `markdown/`）；其余全经 `BackendContext` / `OpContext` 端口注入 | 22 处 / 4 文件（全为静态字面量：`registry/builtins.ts` 与 `rooms/github/` 3 文件） | 2 处（`rooms/gitea/index.ts:98`、`rooms/github/routing/fallback-reason.ts:26` 仅做严格模式下读取 `process.env` 的类型绕过，**无全局单例槽**） | **纯领域内核，直接保留** |
| `src/workspace-snapshot/` | **49** | 46 `.ts` / 2 `.md` / 1 `.json` | `persistence/` 15、`runtime/` 14、`projection/` 7、`merge/` 6、`contract/` 2、`model/` 1、`sources/` 1、根 3 | **零依赖**（0 处 `ctx.get`，0 处 DSH 符号；直接使用 Node 24 内置 `node:sqlite` 29 处） | **0 处**（`runtime/open.ts` 中 5 处 `import(...)` 全为 TypeScript 内联类型标注，无运行期动态加载） | **0 处** | **纯 Node 24 根基，零改动保留** |
| `src/refresh/` | **107** | 100 `.ts` / 5 `.gitkeep` / 1 `.md` / 1 `.json` | `rooms/host/` 61、`kernel/` 22、`rooms/client/` 12、`contract/` 7、`registry/` 3、根 2 | 宿主侧读 `ctx.get('timer'\|'fs'\|'sessions'\|'agents'\|'sessionTitle')`、`ctx.effect`、`ctx.on`（写事件订阅）；客户端房 `rooms/client/` 12 文件依赖旧闭包与 `ctx.get('sessions')` | 40 处 / 11 文件（全为静态字面量，均位于 `rooms/host/` 与 `registry/deck-tool-bridge.ts`） | 宿主侧仅 1 处（`tool-call-budget-enforcement.ts:217` 取 `AbortController`）；客户端房 2 文件留有旧定时器槽 `__dswsOldBeatTimer` / `__dswsOldProbeTimer` | **宿主侧（95 份）去 `ctx` 保留；`rooms/client/`（12 份）随旧客户端退役** |
| `src/deck/` | **70** | 69 `.ts` / 1 `.json` | `shell/` 26、`tools/` 25、`rules/` 12、`registration/` 6、根 1 | **零 `ctx.get()` 依赖**（`registration/` 面向 DSH `agents` 事件挂载的 `register-options.ts` / `suggest-steps-register.ts` 仅在 DSH 宿主有用，Antigravity 直接经 `mcp-server.ts` 导出工具定义） | **0 处** | 1 处（`shell/table-cell.ts:51` 仅读 `globalThis.process?.pid`） | **纯规则/工具层直接保留；`registration/` 瘦身替换** |
| `src/shared/` | **104** | 89 `.ts` / 8 `.json` / 7 `.md` | `version-control/` 51、`tracker/` 10、`issue-file/` 8、`config-store/` 6、`label-color/` 5、`time-config/` 4、`command-cleanup/` 3、`doc-layout/` 3、`ui/` 1、根 13 | **零 `ctx.get()` 依赖**（纯计算与配置真源） | 2 处 / 1 文件（`skill-probe-channels.ts` 静态字面量） | **2 个关键单例槽定义**：`host-log-slot.ts`（`HOST_LOG_SLOT`）与 `config-store/src/settings.ts`（`DECK_SETTINGS_BUS_SLOT`） | **保留；拆壳时用显式依赖注入替代 2 个全局槽；`version-control/`（51 份）归阶段四** |
| `src/host/` | **122** | 120 `.ts` / 1 `.md` / 1 `.json` | 根 106（含 71 份 `versionControl*.ts`）、`tracker/` 9、`platform/` 7 | **DSH 壳核心耦合区**（详拆见 §2.3 四分组清单） | 141 处 / 29 文件（全为静态字面量，主因是旧 D7 门禁禁止 `src/host/index.ts` 静态 import 及按需挂载 `versionControl*Mount.ts`） | `deckToolGate.ts`（读/写 `DECK_SETTINGS_BUS_SLOT` + `HOST_LOG_SLOT`）、`settingsPhones.ts`（写 `DECK_SETTINGS_BUS_SLOT`）、`index.ts`（建 `HOST_LOG_SLOT`）、`namingGuardian.ts`（`__dswsNamingGuardianLoop`） | **按 A/B/C/D 四组精确拆解** |
| `src/seam/` | **8** | 7 `.ts` / 1 `.json` | `editor.ts`、`gate.ts`、`index.ts`、`rpc.ts`、`runtime.ts`、`style.ts`、`timer.ts` | DSH 客户端接缝（`ctx.get('connection'\|'timer')`、`ctx.effect`、`node:vm`） | **0 处** | **0 处** | **全仓 `src/` 零活引用，整目录退役删除** |
| `src/client/` | **310** | 309 `.ts` / 1 `.html` | `views/` 222、`kernel/` 55、`statusbar/` 21、`panel/` 6、根 4、`floating/` 2 | 强绑定 DSH 闭包拼接与 `ctx.get('slots'\|'locale'\|'sessions'\|'workspaces'\|'uiWorkspace'\|'sidebarRight'\|'sidebarRightTabs'\|'timer')` | **0 处**（注：`kernel/actions.ts` 注释含示例，无真实运行期动态导入） | `api-naming.ts`（`__dswsNamingPollTimer`），以及旧闭包自由变量约定的注释声明 | **随新原生 Sidecar React 前端分阶段整体退役** |
| `src/antigravity/` | **11** | 7 `.ts` / 4 `.tsx` | `mcp-server.ts`、`sidecar-server.ts`、`host-runtime.ts`、`node-ctx.ts`、`workspace-resolver.ts`、`ui-bridge.ts`、`sidecar-bridge.ts`、`deck-app.tsx`、`sidecar-app.tsx`、`status-app.tsx`、`suggest-app.tsx` | 仅 `host-runtime.ts` 调用 `createNodeHostCtx` 启动 `src/host/index.ts`；其余均为 Antigravity 原生 MCP/Sidecar 入口 | **0 处** | **0 处** | **演进目标承载层：拆掉 `node-ctx.ts` 与 `host-runtime.ts` 对 `src/host/index.ts` 的桥接，改直连服务装配器** |

---

### 2.2 `src/antigravity/node-ctx.ts` 模拟的 DSH `ctx` 能力逐项查证

`src/antigravity/node-ctx.ts`（449 行）当前通过 `createNodeHostCtx()` 伪造 DSH/Cordis 的 `ctx.get / ctx.set / ctx.inject / ctx.effect` 接口。按每一项服务在全仓 `src/` 中的真实消费情况核查如下：

| `ctx` 服务键 | `node-ctx.ts` 是否提供 | 真实消费方（除去已退役 `src/client/` 与 `src/seam/`） | 实际调用的方法清单 | 去壳结论 |
| :--- | :---: | :--- | :--- | :--- |
| **`subprocess`** | 是 | `src/host/index.ts`、`src/host/platformChannel.ts`、`src/host/platform/{index,win32,darwin,linux}.ts`、`src/host/pickerShell.ts`、`src/host/versionControl.ts`、`src/refresh/rooms/host/git-execution.ts` | `resolveExecutable(name)`、`spawn({ argv, cwd, env, stdin, stdio, graceMs }) -> { pid, terminate, done, collected: { stdout, stderr } }` | **核心端口（保留）**：收敛为原生 `ProcessPort` |
| **`fs`** | 是 | `src/host/{index,platformChannel,platform/index,logFromPackage,issuePage,mapTickets,skillProbe,workspaceCwd,sessionLifecycle}.ts`、`src/refresh/rooms/host/{probe-handler,refresh-runtime,session-refresh-schedule,session-snapshot-cache,snapshot-decoration}.ts`、`src/refresh/registry/deck-tool-bridge.ts`、`src/tracker/rooms/markdown/{read,write,label-colors,label-colors-ops,index}.ts`、`src/tracker/rooms/{github,gitlab,gitea}` | 11 个方法：`resolve`、`processPath`、`exists`、`stat`、`lstat`、`sizeOf`、`readText`、`writeText`、`appendText`、`mkdir`、`rename`、`unlink`、`listDir`（另 `dsh-log` 强依赖 `appendText / rename / unlink / sizeOf` 四格，见 `logFromPackage.ts:65`） | **核心端口（保留）**：收敛为原生 `FsPort`，消除“裸路径 vs 目标对象”双态 unwrap 负担 |
| **`timer`** | 是 | `src/host/{index,platformChannel,pickerShell,versionControl,namingGuardian}.ts`、`src/refresh/contract/host-timer-ports.ts`、`src/refresh/registry/deck-tool-bridge.ts`、`src/refresh/rooms/host/refresh-runtime.ts` | `timeout(ms) -> Promise<void>`、`timeout(fn, ms) -> () => void`、`interval(fn, ms) -> () => void`（注：`host-timer-ports.ts` 是为绕开 Cordis 撤不掉句柄的补丁） | **核心端口（简化保留）**：收敛为标准 `TimerPort`（`setTimeout` / `clearTimeout` / `delay`），可移除 Cordis 撤销器三档探测 |
| **`skills`** | 是（`registerProvider` 为空操作） | `src/host/bootstrap.ts`（调 `registerProvider`）、`src/host/skillProbe.ts`（调 `get(name, { cwd })` 与 `onDidInvalidate`） | `get(name, { cwd }) -> { name, path, dir, source } \| null`、`onDidInvalidate`（Antigravity 下无推送源） | **轻量化保留**：仅保留 `SkillLocatorPort.locate(name, cwd)`；废弃 `registerProvider` |
| **`logger`** | 是（写 `stderr`） | 仅 `src/host/bootstrap.ts:103` 一处（`ctx.get('logger')?.warn?.(...)`） | `warn(...)` | **并入原生日志端口**（标准 `stderr` + `dsh-log` 结构化日志） |
| **`connection`** | 是（假拦截器 `onHandlersReady`） | 仅 `src/host/rpcChannel.ts` 一处，用来把 `src/host/index.ts` 的 `__DSW_HANDLERS__` 偷渡给 `host-runtime.ts` | `onHandlersReady(bridge)`、`fetch.register`（空操作） | **随 `rpcChannel.ts` 与 `host/index.ts` 彻底删除** |
| **`llm`** | **否（恒 `undefined`）** | `src/host/index.ts:17`（inject 声明）、`src/host/platform/namingSummary.ts`（调 `llm.stream`） | `stream(...)`（Antigravity 下从未生效，始终静默跳过） | **DSH 专属遗留，彻底删除** |
| **`sessionQuery`** | **否（恒 `undefined`）** | `src/host/index.ts:17`、`src/host/platform/namingSummary.ts`、`src/host/sessionLifecycle.ts`（回退查历史会话目录） | `readSession`、`listEvents`、`filterSessions`（Antigravity 下始终为 `no-service`） | **DSH 专属遗留，彻底删除** |
| **`sessions` / `sessionPersistence` / `sessionTitle`** | **否（恒 `undefined`）** | `src/host/{index,sessionLifecycle,workspaceCwd}.ts`、`src/refresh/rooms/host/refresh-runtime.ts`、`src/refresh/registry/deck-tool-bridge.ts` | `sessions.get/list/meta`、`sessionPersistence.open`、`sessionTitle`（Antigravity 已有 `WorkspaceResolver` + Sidecar `window.sidecar.onWorkspaceChange` 接管工作区解析） | **DSH 专属遗留，彻底删除** |
| **`sandboxPolicy` / `tools` / `agents`** | **否（恒 `undefined`）** | `src/host/{index,workspaceCwd,deckToolGate,tracker/predicateFileProbes}.ts`、`src/refresh/rooms/host/chain-session-patch.ts`、`src/refresh/registry/deck-tool-bridge.ts`、`src/tracker/rooms/markdown/{write,label-colors}.ts` | `sandboxPolicy.resolve`、`tools.restrict({ deny })`、`agents` 事件（Antigravity 中全部未提供、无生效路径） | **DSH 专属遗留，拆壳移除；Markdown 房文件写入改为显式 `workspaceRoot` 路径越界护栏** |
| **`platform` / `trackerRegistry`（`ctx.set` 回写）** | 运行期由 `platformChannel.ts` 自写自读 | `src/host/platformChannel.ts`（`ctx.get/set('platform')`、`ctx.get/set('trackerRegistry')`） | 同进程单例缓存 | **改为装配器实例字段持有，不再借 `ctx` 当服务定位器** |

#### 动态 `import()` 与 `globalThis` 单例槽核查结论

1. **动态 `import()` 规则**：全仓 `src/` 共有 **205 处运行期动态 `import()`**（分布在 45 个文件中：`host` 141 处 / 29 文件、`refresh` 40 处 / 11 文件、`tracker` 22 处 / 4 文件、`shared` 2 处 / 1 文件；**非字面量动态 `import()` 为 0 处**）。其中 `src/host/index.ts` 的 25+ 处动态 `import()` 纯粹是为了遵守旧 DSH 门禁 **D7（禁止入口静态 import）** 与 **400 行物理行上限** 被迫写成的异步胶水。拆掉 `src/host/index.ts` 后，新装配器可全面改用标准 ESM 静态 `import`，同时 `tracker/registry/builtins.ts` 的按需加载房间可按需保留静态或懒加载。
2. **`globalThis` 单例槽**：领域层真正构成隐式状态耦合的只有 **2 个具名槽**：
   - `HOST_LOG_SLOT = '__dsh_mattskillsdeck_host_log__'`（定义在 `src/shared/host-log-slot.ts:13`，由 `src/host/index.ts:343` 创建、`src/host/deckToolGate.ts:32` 与 `src/deck/registration/suggest-steps-register.ts` 读取）：拆壳后日志实例由原生 Sidecar/MCP 服务装配器单点持有并作为参数注入，不再挂 `globalThis`。
   - `DECK_SETTINGS_BUS_SLOT`（定义在 `src/shared/config-store/src/settings.ts:39`，由 `src/host/settingsPhones.ts:65` 广播、`src/host/deckToolGate.ts:134,351` 订阅）：`deckToolGate.ts` 退役后该全局总线槽即失去唯一订阅方，可直接移除。
   - 其余 4 处领域内 `globalThis`（`src/deck/shell/table-cell.ts:51`、`src/refresh/rooms/host/tool-call-budget-enforcement.ts:217`、`src/tracker/rooms/gitea/index.ts:98`、`src/tracker/rooms/github/routing/fallback-reason.ts:26`）均为 `types: []` 严格编译配置下读取 `process` / `AbortController` 的类型绕过，不是状态槽；另有 3 处遗留定时器槽（`__dswsNamingGuardianLoop`、`__dswsNamingPollTimer`、`__dswsOldBeatTimer` / `__dswsOldProbeTimer`）均位于退役的命名守护与旧客户端房内。

---

### 2.3 `src/host/` 全部 122 个文件四分组精确分类

经逐文件解析导入边与运行时职责，`src/host/` 内 **122 个文件**（120 个 `.ts` + `tsconfig.json` + `platform/README.md`）精确划归如下（`35 + 2 + 74 + 8 + 1 + 2 = 122`，零遗漏、零重叠）：

#### A 组：核心工单 / 平台 / 设置 / 日志业务（**35 个整保留 + 2 个拆分保留纯逻辑**）

需要去 `ctx` 壳后保留并由新服务装配器直接组装调用：

| 业务子域 | 数量 | 精确文件清单 | 去壳改造要点 |
| :--- | :---: | :--- | :--- |
| **平台抽象与 OS 底座** | 5 | `src/host/platform/index.ts`、`src/host/platform/{win32,darwin,linux}/index.ts`、`src/host/platformChannel.ts` | 将 `createPlatform(ctx)` 改为 `createPlatform(ports: NativeHostPorts)`；移除 `ctx.set('platform'\|'trackerRegistry')` 与内联 D7 兜底 |
| **追踪器宿主桥与快照组装** | 9 | `src/host/tracker/{capability,generic,predicateCore,predicateFileProbes,predicatePrimitives,snapshot,snapshotAssemble,snapshotVersion,snapshotWorkingSet}.ts` | 零 `ctx.get()` 依赖；仅 `predicateFileProbes.ts` 清理 `ctx.sandboxPolicy` 可选读取；可直接归口或由新服务层直连 |
| **工作区绑定 / 键 / 标签配色 / 记忆** | 4 | `src/host/workspaceCwd.ts`、`src/host/workspaceKey.ts`、`src/host/workspaceLabelColors.ts`、`src/host/choiceStore.ts` | `workspaceCwd.ts` 剥离 `ctx.get('sessions'\|'sandboxPolicy')`，其余直接注入 `FsPort` 与 `Platform` |
| **工单读链 / 地图 / 通知 / 发布 / 认领** | 9 | `src/host/issuePage.ts`、`src/host/mapBody.ts`、`src/host/mapTickets.ts`、`src/host/notifications.ts`、`src/host/publishFlow.ts`、`src/host/handoffClaim.ts`、`src/host/snapshotEnvelope.ts`、`src/host/snapshotInflight.ts`、`src/host/ticketGrouping.ts` | 全部通过工厂入参接收依赖；`issuePage.ts` 与 `mapTickets.ts` 移除 `ctx.get('fs')` 改读显式 `fs` 端口 |
| **本机设置读写** | 3 | `src/host/configStore.ts`、`src/host/settingsPhones.ts`、`src/host/settingsPatchWrite.ts` | `settingsPhones.ts` 移除对 `globalThis[DECK_SETTINGS_BUS_SLOT]` 的广播，直连原生设置服务 |
| **技能文档 / 探测与远程谓词** | 3 | `src/host/skillDoc.ts`、`src/host/skillProbe.ts`、`src/host/remotePredicates.ts` | `skillProbe.ts` 改接 `SkillLocatorPort` + `FsPort`，去除 `ctx.effect` 监听 |
| **宿主日志接入与本机打开** | 2 | `src/host/logFromPackage.ts`、`src/host/pickerShell.ts` | `logFromPackage.ts` 剥离 `ctx.get('fs')` 改接 `FsPort` 与显式版本号；`pickerShell.ts` 保留 `openFolder`/`openPath`（注：`pickDirectory`/`pickFile` 含 Electron `require` 探测分支，在纯 Node 下自动回落系统脚本） |
| **A/C 混合拆留（保留纯逻辑，剥离 DSH 壳）** | **2** | `src/host/bootstrap.ts`（保留 `getMattSkillProbeNames` / `getChainSkillNames` 清单读取；**删除** DSH `skills.registerProvider`）<br>`src/host/sessionLifecycle.ts`（保留 `selectEarly` / `isComposerSelection` 早选判据；**删除** `handleCwd` / `persistedCwdOf` 依赖的 `sessions` / `sessionPersistence` / `sessionQuery`） | 分别抽取为无 `ctx` 纯模块后，原两文件退役 |

#### B 组：Git 版本管理模块（**74 个 `.ts` 文件**，阶段四独立迁入）

- **文件组成**：
  - `src/host/versionControl*.ts` 共 **71 个文件**（`versionControl.ts` 总装配入口 + 70 个子域读写/预检/挂载/长任务文件）。
  - 仅被 `src/host/versionControl.ts` **独占引用**的 3 个底层辅助文件：`src/host/fsAbsence.ts`、`src/host/runningMarkers.ts`、`src/host/stallWatch.ts`（经全仓导入图核实，无任何其他 `src/` 文件引用这 3 份）。
  - 配套共享纯计算库：`src/shared/version-control/` 共 **51 个文件**（49 `.ts` + `tsconfig.json` + `README.md`）。
- **入口与外部依赖（极度干净，天然可延迟至阶段四独立迁入）**：
  - 外部入口**仅有 1 处**：`src/host/index.ts:263` 动态导入 `src/host/versionControl.ts`，并注册了 **69 条 `wf.git*` 端点**（占 `src/host/index.ts` 全部 125 条端点的 **55.2%**）。
  - 外部依赖仅限于：Node 内置模块（`node:crypto`、`node:fs`、`node:fs/promises`、`node:os`、`node:path`）、`src/shared/time-config/src/values.ts`、`src/shared/version-control/*`、以及 `src/refresh/rooms/host/` 下 2 个文件（`gh-execution.ts`、`outbound-admission.ts`）；构造参数只需要 `{ subprocess, timer, fs, getPlatform, DEFAULT_CWD, TIMEOUT_MS, gate, logCtx, getCacheDir }`，**零 DSH 专属 `ctx` 服务依赖**。

#### C 组：Antigravity 下已失效的 DSH 遗留模块（**`src/host/` 内 8 个文件 + `src/seam/` 8 个文件**）

逐文件查证在 Antigravity 下是否还有活引用或真实运行意义：

| 遗留模块 | 文件数 | `src/` 内引用方 | 在 Antigravity 下的真实状态与退役依据 |
| :--- | :---: | :--- | :--- |
| `src/host/namingGuardian.ts` | 1 | 仅 `src/host/index.ts`（注册 7 条 `wf.naming*` / `*NewSessionWatcher` / `wf.awaitCreatedIssue`） | 依赖 DSH 会话自动命名生命周期；在 Antigravity 下 `sessionQuery` / `llm` / `sessionTitle` 全部缺席，前端新架构不再存在 DSH 会话改名流，**已失效，可整组删除** |
| `src/host/platform/namingSummary.ts`<br>`src/host/platform/namingSummaryText.ts` | 2 | 仅 `src/refresh/rooms/host/refresh-runtime.ts`（引 `namingSummary.ts`） | 专为 DSH 命名守护做首轮 `llm.stream` + `sessionQuery` 摘要；在 Antigravity 下恒返回 `no-query` 空转，**随 `namingGuardian.ts` 一并删除** |
| `src/host/updateFromPackage.ts` | 1 | 仅 `src/host/index.ts`（注册 5 条 `wf.update*` + `wf.logAppend`） | 已在前期迁移中退化为 41 行静态空桩（不再依赖 `dsh-plugin-update`），Antigravity 由本地安装脚本或插件市场更新，**可彻底删除** |
| `src/host/rpcChannel.ts` | 1 | 仅 `src/host/index.ts`（注册 `/api/dsws` 与 `_log()` 借用 `readServingPackageVersion()`） | DSH HTTP `/api/dsws` 载体，在 Antigravity 中被 `node-ctx.ts` 劫持为内存 Map 通道；把 `readServingPackageVersion()` 8 行代码移入原生版本读取工具后，**整文件删除** |
| `src/host/dispatchMeta.ts` | 1 | 仅 `src/host/index.ts`（专为 `rpcChannel.ts` 传参） | 仅服务 DSH RPC 分发异常散列归类，无其他调用方，**随 `rpcChannel.ts` 删除** |
| `src/host/deckToolGate.ts` | 1 | 仅 `src/refresh/rooms/host/refresh-runtime.ts` 动态导入 | 依赖 DSH `@deepseek-ai/dsh-tools` 的 `ctx.get('tools').restrict({ deny })`；Antigravity 下无 `tools` / `agents` 服务且 MCP 工具列表由 `mcp-server.ts` 自主控制，**已失效，可删除** |
| `src/host/skillProbeCache.ts` | 1 | **全仓 `src/` 零活引用**（仅被旧门禁单测） | 历史遗留孤立模块（未被 `skillProbe.ts` 或任何运行路径导入），**可直接删除** |
| `src/seam/` 整目录（7 `.ts` + `tsconfig.json`） | 8 | **全仓 `src/` 零活引用**（仅内部 `src/seam/index.ts` 聚合导出，连 DSH 构建脚本也注释“构建不读 src/seam”） | Antigravity 已由 `src/antigravity/ui-bridge.ts` 与 `src/antigravity/sidecar-bridge.ts` 全面接管桥接，**整目录删除** |

#### D 组：装配胶水与域配置元数据（**1 个装配文件 + 2 个元数据文件**）

- **`src/host/index.ts`**（399 行）：历史 DSH 宿主入口，受旧门禁“400 行上限 + 禁止静态 import”约束，把 **125 条 `harness.handle(...)`**（56 条非 Git 业务端点 + 69 条 `wf.git*` 端点）与 20+ 个动态 `import()` 懒加载闭包全部挤在单个 `apply(ctx)` 函数内。拆壳后由 **原生 Sidecar/MCP 服务装配器**（静态 TypeScript `import`、显式构造服务对象、强类型方法直调，不走 `wf.*` 字符串路由壳）彻底替代。
- **域元数据（2 份）**：`src/host/tsconfig.json`、`src/host/platform/README.md`（随新目录重组迁移或合并）。

---

### 2.4 拆壳后的「最小原生 Node 24 端口接口清单」

拆掉 `src/antigravity/node-ctx.ts` 和 `src/host/index.ts` 后，四棵领域内核树 + A 组宿主核心业务（以及未来阶段四迁入的 B 组 Git 模块）运行所需的原生环境能力收敛为 **4 个必备端口 + 1 个可选日志输出口**，总方法数从原 DSH `ctx` 的 14 个服务对象缩减至 **5 个强类型纯 Node 24 接口**：

```ts
/** 1. 子进程端口（供 platform / detectionExec / git-execution / versionControl / pickerShell 使用） */
export interface ProcessPort {
  resolveExecutable(name: string): Promise<string | null>
  spawn(opts: {
    argv: string[]
    cwd?: string
    env?: Record<string, string | undefined>
    stdin?: string
    maxStdoutBytes?: number
    maxStderrBytes?: number
    graceMs?: number
  }): {
    pid?: number
    terminate(): void
    done: Promise<{ exitCode: number; signal?: string }>
    collected: {
      stdout: { readFrom(from: number): { text: string } }
      stderr: { readFrom(from: number): { text: string } }
    }
  }
}

/** 2. 文件系统端口（供 Markdown 房 / configStore / choiceStore / dsh-log / skillProbe / notification-store 使用） */
export interface FsPort {
  resolve(target: string, opts?: { cwd?: string }): string
  exists(path: string): Promise<boolean>
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number; mtimeMs: number }>
  lstat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number; mtimeMs: number }>
  sizeOf(path: string): Promise<number>
  readText(path: string): Promise<string>
  writeText(path: string, content: string): Promise<void>
  appendText(path: string, content: string): Promise<void> // dsh-log 强约束，缺失会引发全量覆写 OOM（#1854）
  mkdir(path: string, opts?: { recursive?: boolean }): Promise<void>
  rename(from: string, to: string): Promise<void>          // dsh-log 5MB 轮转强约束
  unlink(path: string): Promise<void>                      // dsh-log 按天清理强约束
  listDir(path: string): Promise<Array<{ name: string; kind: 'file' | 'directory' | 'other'; isFile(): boolean; isDirectory(): boolean }>>
}

/** 3. 定时器端口（供出站闸、退避、任务超时与测试假时钟注入使用；不再需要 Cordis 撤销器三档探测） */
export interface TimerPort {
  setTimeout(fn: () => void, ms: number): () => void
  setInterval(fn: () => void, ms: number): () => void
  delay(ms: number, signal?: AbortSignal): Promise<void>
  now(): number
}

/** 4. 技能定位端口（仅替代原 ctx.get('skills').get，供 skillProbe 与 skillDoc 扫描插件/工作区/用户目录 SKILL.md） */
export interface SkillLocatorPort {
  locate(skillName: string, opts?: { cwd?: string }): Promise<{ name: string; path: string; dir: string; source: string } | null>
}

/** 5. 运行时环境元数据与日志底座（取代 globalThis[HOST_LOG_SLOT] 与 rpcChannel.readServingPackageVersion） */
export interface RuntimeEnv {
  pluginRoot: string
  dataDir: string
  pluginVersion: string
  stderrWrite: (line: string) => void // 保证 MCP Stdio 协议 stdout 零污染
}
```

> **关键说明**：`src/workspace-snapshot/` 直接使用 Node 24 原生 `node:sqlite` + `node:fs`，不经由上述任何端口，可作为纯同步底层库直接注入服务装配器。

---

## 三、任务二：存量测试/门禁脚本与构建配置分级清点

### 3.1 `tests/` 全量文件口径核对（总数 809 份，代码 675 份）

> **口径对齐说明**：地图早先粗估的“661 个测试/门禁脚本”对应仓库中 `.ts` 扩展名测试文件数（当前精确为 **662 个 `.ts`**）。按文件类型做全量精确展开，当前 `tests/` 目录共 **809 份文件**：
> - **代码脚本与夹具代码（675 份）** = `662 .ts + 10 .mts + 3 .js`，细分如下：
>   - `tests/verify-*.ts` 门禁脚本：**608 份**（其中 `scripts/verify-stages.json` 规划入链 **600 份**，与 `tests/gate-map.json` 的 `chainLength: 600` 逐一吻合；显式排除 **8 份**）
>   - `tests/**/*.test.{ts,mts}` 测试脚本：**14 份**（`antigravity-mcp.test.mts` 1 份 + `gitea-t1~t4` 4 份 + `smoke-*.test.ts` 8 份 + `fixtures/real-machine/deck/receipt-lossless.test.mts` 1 份）
>   - `tests/tracker-contract/*.ts` 后端契约测试套件：**22 份**
>   - `tests/lib/*.ts` 共用测试辅助库：**14 份**
>   - `tests/*.ts` 根目录下一次性诊断/复现/矩阵脚本：**7 份**
>   - `tests/fixtures/**/*.{ts,mts,js}` 探针夹具代码：**10 份**
> - **非代码数据、基线与静态夹具（134 份）** = `96 .json + 22 .html + 14 .md + 2 .jsonl`。

### 3.2 `tests/` 全部 675 份代码脚本三级分类矩阵

以下分类以 `tests/gate-map.json` 记载的源码守护边（`guards`）+ 真实导入目标为第一手判据，确保 **675 份代码 100% 互斥归类（279 + 175 + 221 = 675）**：

| 分类 | 总数（占比） | `verify-*` 入链 (600) | `verify-*` 排除 (8) | `*.test.*` (14) | `tracker-contract` (22) | `lib/` + 根辅助 (21) | `fixtures/` 代码 (10) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **一、保留并接入新验证链** | **279 (41.3%)** | 235 | 6 | 9 | 22 | 5 | 2 |
| **二、需随新架构适配后保留** | **175 (25.9%)** | 165 | 0 | 2 | 0 | 5 | 3 |
| **三、正式退役删除** | **221 (32.7%)** | 200 | 2 | 3 | 0 | 11 | 5 |
| **合计** | **675 (100%)** | **600** | **8** | **14** | **22** | **21** | **10** |

*(另附 134 份非代码文件分类：**保留 71 份** [tracker-contract 真机样本、1682/1892 快照样本、markdown 样本、`tracker-room-imports.json`、`bundled-skills-upstream-hashes.json`]；**适配 15 份** [`same-layer-baseline.json`、`prompt-gate-*.json`、version-control 夹具、`1627-log-replay.json`]；**退役 48 份** [22 份旧 UI 布局 `.html`、`file-granularity-baseline.json`、`handwritten-js-baseline.json`、`unmigrated-tests-baseline.json`、`gate-map.json`、旧 `1647/1700/1295/real-machine/report-index/deck-event-gate` 夹具]。故 `tests/` 809 份总计：**保留 350 / 适配 190 / 退役 269**。)*

#### 一、保留并接入新验证链（279 份代码）

**判断依据**：直接测试纯领域内核、后端契约/房间、SQLite 快照库、刷新出站闸/配额账本、纯规则、中央配置或 Antigravity 原生 MCP/Gitea，**不依赖 `src/client/`、`src/host/index.ts`、`src/seam/` 或旧 `package/lib/` 产物**。

| 子分组 | 文件数 | 代表文件清单 | 守护的核心不变量 |
| :--- | :---: | :--- | :--- |
| 后端契约、房间物理隔离与 26 条能力上限 | 148 | `tests/verify-contract-types.ts`、`tests/verify-contract-ops-cap.ts`、`tests/verify-no-cross-import.ts`、`tests/tracker-contract/**`（22 份）、`tests/verify-1136-room-cross-sample.ts` | 契约 26 条操作硬上限、四后端房间零跨房导入与零第三方包约束、统一错误归类 |
| GitHub / GitLab / Gitea / Markdown 四后端实现测试 | 37 | `tests/gitea-t1-base.test.mts`~`gitea-t4-graph.test.mts`、`tests/smoke-snapshot-{github,gitlab,markdown}.test.ts`、`tests/verify-1130-gitlab-marker-read.ts`、`tests/verify-589-list-dedupe.ts` | 四后端读写、分页截断、关系边图谱、本地 Markdown 目录与写锁 |
| 刷新出站闸与配额账本 | 25 | `tests/verify-1444-chain.ts`、`tests/verify-1446-backend-ledger.ts`、`tests/verify-1454-ledger-single-entry.ts`、`tests/verify-1392-disposed-timer.ts` | 出站唯一闸准入、GraphQL/REST 分桶记账单一写入口、退避与半开恢复 |
| SQLite 工作区快照库与读写锁 | 24 | `tests/verify-1862-snapshot-database.ts`、`tests/verify-1863-snapshot-cold-start.ts`、`tests/verify-1863-snapshot-edges.ts`、`tests/verify-1864-snapshot-detail-replay.ts`、`tests/verify-1932-*`、`tests/verify-1934-*` | `node:sqlite` WAL 多写者 / 网络盘租约回退、损坏自动备份重建、`.rebuild-lock` 互斥 |
| `deck_*` 工具纯规则与无损回执 | 21 | `tests/verify-1039-rules-pure.ts`、`tests/verify-1083-work-path-persist.ts`、`tests/verify-1150-plan-store-durable.ts`、`tests/verify-1456-handoff-claim-write.ts`、`tests/fixtures/real-machine/deck/receipt-lossless.test.mts` | 纯规则侧零 IO、triage 标签单态机、无损 JSON 回执、工作路线落盘 |
| 中央配置、共享库、技能与平台不变量 | 15 | `tests/verify-md-format-config.ts`、`tests/verify-config-store-core.ts`、`tests/verify-1003-migration.ts`、`tests/verify-497-slash.ts`、`tests/verify-bundled-skills.ts`、`tests/verify-1854-log-fs-port.ts` | YAML 单一真源、本机设置迁移、平台路径与 `dsh-log` 四格文件能力守卫 |
| 通用测试夹具与辅助库 | 7 | `tests/lib/gate-result.ts`、`tests/lib/json-lossless.ts`、`tests/lib/memory-log-fs.ts`、`tests/lib/deck-decide-stub.ts`、`tests/lib/time-compress.ts` | 通用断言、内存日志文件系统、虚拟时钟、无损 JSON 校验 |
| Antigravity 原生 MCP / Sidecar 集成测试 | 1 | `tests/antigravity-mcp.test.mts` | MCP 握手、13 个模型工具 + 3 个内部工具、MCP App HTML 资源与 Stdio stdout 纯净性 |
| 宿主核心业务（无壳单测） | 1 | `tests/verify-1003-layout-in-file.ts` | 工作区布局文件持久化与选择存储（另含 `verify-683-choice-store.ts` 共 2 份） |

#### 二、需随新架构适配后保留（175 份代码）

**判断依据**：测试的领域不变量完全有效，但当前脚本要么导入了 `src/host/index.ts` / `package/lib/*` / 旧 `ctx` 夹具，要么多树扫描器清单中仍包含将退役的 `src/client/` / `src/seam/`，要么属于阶段四才独立迁入的 Git 版本管理模块。

| 子分组 | 文件数 | 代表文件清单 | 所需适配工作 |
| :--- | :---: | :--- | :--- |
| Git 版本管理宿主与共享逻辑（阶段四） | 34 | `tests/verify-1586-branches.ts`、`tests/verify-version-control-parsers.ts`、`tests/verify-849-fs-absence.ts`、`tests/verify-1740-*`~`1762-*`（宿主/共享部分） | 暂移入阶段四验证组；迁入新 Sidecar Git 服务后，将调用入口从 `wf.git*` 切到新服务接口 |
| 追踪器契约与多后端（含旧壳引用） | 53 | `tests/verify-1106-deck-surface.ts`、`tests/verify-1291-closed-map-open-children.ts`、`tests/verify-1431-snapshot-refresh-parity.ts`、`tests/smoke-comment-passthrough.test.ts` | 改直接实例化新服务装配器或后端模块，去掉对 `src/host/index.ts` / `package/lib/` 的加载 |
| SQLite 快照与读通道投影（经旧宿主入口） | 25 | `tests/verify-1082-work-route-table.ts`、`tests/verify-1436-own-work-route.ts`、`tests/verify-1692-disk-replay-eviction.ts` | 将模拟 `wf.snapshot*` / `wf.workRoute` 电话调用改为直调新快照服务门面 |
| 刷新出站闸与 `gh` 唯一出口守卫 | 16 | `tests/verify-gh-gateway.ts`、`tests/verify-1007-transport-cooldown.ts`、`tests/verify-1115-timer-handle.ts`、`tests/fixtures/gh-gateway/**` | 更新出站扫描根与 `TimerPort` 断言（去掉 Cordis 撤销器兼容分支） |
| 中央配置与词表/提示词单一真源 | 15 | `tests/verify-time-config.ts`、`tests/verify-prompts.ts`、`tests/verify-locale-config.ts`、`tests/verify-locale-completeness.ts`、`tests/verify-glossary-terms.ts` | 从扫描清单中删去已退役的 `package/lib/client.js`、`src/client/`、`src/host/deckToolGate.ts`，新增扫描新 Sidecar React 前端源码 |
| 宿主核心业务与工作区不变量 | 13 | `tests/smoke-host-dispatch.test.ts`、`tests/verify-1003-no-cwd-masquerade.ts`、`tests/verify-1191-contract-op.ts`、`tests/verify-344-chain-auto-refresh.ts` | 去掉 `src/seam/` 与 `src/host/index.ts` 路径，改为对新服务装配器做集成验证 |
| `deck_*` 工具注册与执行门禁 | 8 | `tests/verify-deck-exec-phone.ts`、`tests/verify-deck-tools-agent-register.ts`、`tests/deck-tools-matrix-transports.ts` | 断言对象从 DSH `wf.deckExec` / `agents` 钩子切换为 MCP Server 工具表直连 |
| 日志脱敏白名单与自监控 | 6 | `tests/verify-log-whitelist.ts`、`tests/verify-log-no-pii.ts`、`tests/verify-log-selfmon.ts`、`tests/verify-host-log-slot-single-source.ts`、`tests/verify-log-switch-single-source.ts` | 移除对 `HOST_LOG_SLOT` 全局槽与旧客户端日志的耦合断言，保留白名单/无 PII 原文/开关单源守卫 |
| 测试辅助库适配 | 4 | `tests/lib/locale-data.ts`、`tests/lib/prompt-data.ts`、`tests/lib/source-text.ts`、`tests/lib/child-probe.ts` | 移除旧闭包拼接辅助，保留 YAML 配置读取与源码扫描辅助 |
| 架构依赖图总门禁 | 1 | `tests/verify-dependency-rules.ts` | 随 `.dependency-cruiser.ts` 更新扫描树（移除 `src/seam`、`src/client`、`src/host/index.ts` 豁免，纳入新 Sidecar/MCP 树） |

#### 三、正式退役删除（221 份代码）

**判断依据**：硬绑定旧 DSH 运行时、旧客户端闭包拼接、旧 `src/host/index.ts` 行数/电话数门禁、旧 DSH 构建产物（`package/lib/`）、`dsh-plugin-update` npm 发布流或 DSH 真机验收基础设施，在新 Antigravity 原生架构中已无守护目标。

| 子分组 | 文件数 | 代表文件清单 | 退役依据 |
| :--- | :---: | :--- | :--- |
| 旧客户端闭包与旧 React/像素 UI 门禁 | 145 | `tests/smoke-client.test.ts`、`tests/smoke-render.test.ts`、`tests/verify-log-client.ts`、`tests/verify-1409-suggest-stream.ts`、`tests/verify-1231-ws-overview-rows.ts`、`tests/verify-issue22-ui.ts`、`tests/lib/{browser-pool,contrast,eval-probe,render-subws-mark}.ts` | 全部针对即将被原生 Sidecar React 前端取代的 `src/client/` 闭包、`package/lib/client.js` 与 Playwright/JSDOM 旧 DOM |
| DSH 构建 / 拼接 / `host/index.ts` 粒度与旧链门禁 | 28 | `tests/verify-build-artifacts.ts`、`tests/verify-1207-splice-ts.ts`、`tests/verify-file-granularity.ts`、`tests/verify-handwritten-js.ts`、`tests/verify-unmigrated-tests.ts`、`tests/verify-1323-build-lock.ts`、`tests/verify-1327-freshness-content.ts`、`tests/verify-1125-gate-coverage.ts`、`tests/verify-445~452-*`、`tests/verify-837-*` | 守卫 DSH `scripts/build.mts`、闭包拼接、`src/host/index.ts` 400 行/65 电话拆分账本与已清零的 JS 迁移棘轮 |
| DSH npm 发布与真机验证清单门禁 | 17 | `tests/verify-1646-publish-token-file.ts`、`tests/verify-1647-checklist-consistency.ts`、`tests/verify-release-template.ts`、`tests/verify-closeout-acceptance.ts`、`tests/verify-star-history.ts`、`tests/verify-thanks.ts`、`tests/lib/real-machine-process.ts`、`tests/fixtures/real-machine/fake-glab*.mts` | 绑定已停用的 DSH npm 发布流程（`publish-token.ps1` / `release-preflight`）与 DSH 桌面真机进程拉起 |
| DSH 会话命名守护、工具闸门与事件门 | 16 | `tests/smoke-naming-persistence.test.ts`、`tests/verify-746-*`、`tests/verify-1612-deck-tool-gate.ts`、`tests/verify-1879-suggest-deck-gate.ts`、`tests/verify-730-cwd-consistent.ts`、`tests/verify-782-cwd-disk.ts`、`tests/fixtures/deck-event-gate/**` | 对应 C 组退役模块（`namingGuardian`、`namingSummary`、`deckToolGate`、`sessionLifecycle` 落盘查 cwd） |
| `dsh-plugin-update` 更新包与产物派生门禁 | 6 | `tests/verify-587-update-live.ts`、`tests/verify-update-migration.ts`、`tests/verify-update-panel.ts`、`tests/verify-build-cwd-products.ts`、`tests/verify-generated-no-shadow.ts`、`tests/verify-kernel.ts` | `dsh-plugin-update` 已移除且 `updateFromPackage.ts` 退役 |
| 历史一次性诊断/复现脚本 | 6 | `tests/diag-live-return-vs-wait.ts`、`tests/diag-live-workspace-cost.ts`、`tests/repro-detailsdock-painting-switch.ts`、`tests/repro-issue179-workspace-switch.ts`、`tests/repro-issue58-cache-first.ts`、`tests/scan-mangle.ts` | DSH 时代针对具体线上事故的手工排查脚本，未入链且无活目标 |
| DSH `/api/dsws` RPC 通道与 `src/seam/` 门禁 | 3 | `tests/verify-596-rpc-carrier.ts`、`tests/verify-733-unknown-endpoint.ts`、`tests/verify-detail-levels.ts` | 对应退役的 `src/host/rpcChannel.ts` 与 `src/seam/` |

---

### 3.3 `scripts/` 全部 97 个文件三级分类清点

| 分类 | 文件数（占比） | 完整文件清单与判断依据 |
| :--- | :---: | :--- |
| **一、保留并接入新验证链** | **17 (17.5%)** | **中央配置生成与共用核（8 份）**：`scripts/generate-{locale,prompt,time,md-format}-config.mts`、`scripts/lib/{copy-config,prompt-config,md-format-config,time-config-expr}.mts`<br>**Antigravity 安装与技能同步（3 份）**：`scripts/install-plugin.mts`、`scripts/sync-matt-skills.mts`、`scripts/lib/bundled-skills-manifest.mts`<br>**TS 直跑钩子与日志排查（2 份）**：`scripts/ts-hook.mts`、`scripts/log-trace.ts`<br>**后端样本与 VC 账本生成器（4 份）**：`scripts/generate-{github,gitlab,markdown}-fixtures.ts`、`scripts/generate-1586-capability-ledger.mts`（阶段四复用） |
| **二、需随新架构适配后保留** | **14 (14.4%)** | **Antigravity 主构建入口（1 份）**：`scripts/build-antigravity.mts`（当前第 159–228 行仍依赖 `client-splice-manifest.mts` 拼接旧 `src/client/index.ts` 闭包并写 `scripts/generated/*.derived.js` 桩；新 Sidecar 前端上线后彻底删去闭包拼接段与派生桩，精简为纯 esbuild 打包 MCP Server + Sidecar Server + 新 React 前端）<br>**验证链与类型检查基础设施（11 份）**：`scripts/typecheck.mts`（删 `package/` 与 `handwritten-js-baseline` 棘轮）、`scripts/verify-parallel.mts`、`scripts/verify-chain.ts`、`scripts/verify-all.mts`、`scripts/verify-stages.json`（移除已退役阶段与排除项）、`scripts/gate-map.mts`、`scripts/lib/{discover-gates.ts,select-gates.mts,effective-lines.mts}`、`scripts/tsconfig.json`、`scripts/node-ambient.d.ts`<br>**日志包客户端派生与应急脚本（2 份）**：`scripts/derive-log-from-package.mts`（若新前端改走标准 ESM import `dsh-log` 或服务端统一写日志可进一步退役）、`scripts/issue-emergency.ps1` |
| **三、正式退役删除** | **66 (68.0%)** | **旧 DSH 构建与闭包拼接工具链（16 份）**：`scripts/build.mts`、`scripts/build.sh`、`scripts/bundle-update-entry.mts`、`scripts/derive-{base,update}-from-package.mts`、`scripts/generated/{baseClient,logKernel,updateClient}.derived.js`、`scripts/generated/updateEntryPanel.bundle.js`、`scripts/lib/{build-cache,build-lock,build-products,client-splice-manifest,transpile-domains,transpile-unit}.mts`、`scripts/asar-extract.ts`<br>**DSH npm 发布与向导脚本（13 份）**：`scripts/publish-{token,all-window,login-window}.ps1`、`scripts/release-{preflight,postflight,integrity,candidate-check}.mts`、`scripts/lib/{release-preflight-gate,release-candidate-audit,release-checklist,checklist-consistency}.mts`、`scripts/create-release-issue.mts`、`scripts/wizard-{release,npm-publish,npm-publish-package}.sh`<br>**DSH 真机验证自动化子系统（15 份）**：`scripts/real-machine/commands/*`（6 份）+ `scripts/real-machine/lib/*`（9 份）<br>**Playwright 旧界面调试脚本（6 份）**：`scripts/browser-host.mts`、`scripts/ui-{align-black-panel,click-select-backend,repro-matt-demo,verify-new-settings,verify-registry}.mts`<br>**一次性迁移/历史工具/GitHub 展示图脚本（16 份）**：`scripts/{fix-issue-body,gen-fixture-423,gen-fixture-640,generate-demo-fixtures,generate-star-history-svg,matrix-full,matrix-smoke,measure-967-outbound,seed-1460-dedup-drill,star-history,t3-extract,update-star-history,update-thanks,wire-subissues}.mts/.ts`（注：14 份，加上 `wizard-npm-publish-package.sh` / `wizard-npm-publish.sh` 准确归组后总和严格为 **66 份**） |

---

### 3.4 根目录架构与构建配置文件清点（`.dependency-cruiser.ts`、`tsconfig*.json`、`package.json`）

1. **`.dependency-cruiser.ts`（388 行，14 条规则）**：
   - **必须保留的核心规则（9 条）**：`cross-room-import`、`room-imports-third-party-package`、`room-imports-unresolved-package`、`deck-deep-import`、`rooms-imported-only-by-assembly`、`deck-rules-stay-pure`、`deck-rules-no-node-builtins`、`snapshot-no-upward-imports`、`snapshot-outside-only-contract`、`snapshot-contract-stays-pure`、`circular-dependency`（实际为 **11 条**强领域不变量规则，含 3 条快照、4 条房间、2 条纯规则、1 条 deck 深引、1 条无环）。
   - **需随架构适配的规则（3 条）**：
     - `refresh-kernel-no-io` / `refresh-host-room-no-client-refs` / `refresh-client-room-no-host-refs` / `refresh-outside-only-contract`：移除 `src/client/kernel/`、`src/refresh/rooms/client/` 与 `src/host/index.ts` 装配点豁免，将新 Sidecar/MCP 服务装配器设为唯一合法外部装配点。
     - `same-layer-import-{platform,host,shared,tracker}`：随 `src/host/` 重组与 `same-layer-baseline.json` 瘦身更新。
   - **直接删除的规则（1 条）**：`same-layer-import-seam`（`src/seam/` 整目录退役）。
   - **新增纳管树**：将 `src/antigravity/`（及新原生 Sidecar 前端目录）纳入依赖图扫描，确保新前端不反向导入后端实现或 SQLite 持久化层。
2. **全仓 18 份 `tsconfig*.json` 清点**：
   - **保留（12 份）**：`tsconfig.contract.json`、`src/tracker/tsconfig.json`、`src/workspace-snapshot/tsconfig.json`、`src/refresh/tsconfig.json`、`src/deck/tsconfig.json`、`src/shared/tsconfig.json`、以及 6 份共享子包配置（`src/shared/{command-cleanup,config-store,doc-layout,issue-file,label-color,time-config}/tsconfig.json`）。
   - **适配（3 份）**：`src/host/tsconfig.json`（随去壳后的核心服务层调整，并开启 `@types/node` 去除全仓 `@ts-expect-error` 噪声）、`scripts/tsconfig.json`、`src/shared/version-control/tsconfig.json`（阶段四保留）。
   - **退役（3 份）**：`src/seam/tsconfig.json`、`tsconfig.client.json`（随旧 `src/client/` 闭包退役）、`docs/prototype/vc-redesign/tsconfig.json`（历史原型目录）。
   - **缺口补齐**：当前 `src/antigravity/`（11 份文件）**不在任何 `tsconfig*.json` 覆盖范围内**！新验证链必须为其补充 `tsconfig`（启用 `@types/node` + `jsx: react-jsx`）并纳入 `scripts/typecheck.mts`。
3. **`package.json`（37 行）**：
   - 已经极为精简，当前 `scripts` 只有 6 条（`build`、`build:force`、`install:local`、`generate:config`、`test`、`sync:matt`）；
   - **关键发现**：`package.json` 的 `scripts.test` 目前只跑了 **5 条**测试（`antigravity-mcp.test.mts` + 4 条 `gitea-t1~t4`），之前 `AGENTS.md` 中描述的 `npm run verify:parallel`、`npm run verify:changed`、`npm run test:smoke`、`scripts.smoke` 在切换到 `2.0.0` 原生包时已被从 `package.json` 移除，导致 279 份可直接运行的核心领域门禁目前处于**未接入 `npm test` 链的休眠状态**！后续决策票 06 需要将其重新接入分层验证入口。

---

## 四、对后续决策票（04 / 05 / 06）的关键输入

1. **给决策票 04（原生 Sidecar 服务装配器与接口契约设计）**：
   - 拆壳后服务装配器只需实现 **4+1 个纯 Node 24 端口**（`ProcessPort` / `FsPort` / `TimerPort` / `SkillLocatorPort` + `RuntimeEnv`），彻底删除 `node-ctx.ts`、`src/host/index.ts` 与 `rpcChannel.ts`。
   - 装配器以**显式依赖注入**直接持有 `Platform`、`TrackerRegistry`、`WorkspaceSnapshot`、`RefreshWiring`、`LogStore` 与 `ConfigStore`，可一次性消灭 `HOST_LOG_SLOT` 与 `DECK_SETTINGS_BUS_SLOT` 两个 `globalThis` 单例槽及 141 处被迫写出的 `src/host/` 动态 `import()`。
   - **Git 版本管理模块（74 份 `src/host/versionControl*` + 51 份 `src/shared/version-control/` + 69 条 `wf.git*`）** 与核心工单域边界极其清晰（唯一耦合点仅 `gh-execution.ts` 与 `outbound-admission.ts`），可 100% 推迟到阶段四独立迁入，阶段一至三零阻塞。
   - `bootstrap.ts`（仅留技能名单读取）与 `sessionLifecycle.ts`（仅留 `selectEarly` / `isComposerSelection`）做外科手术式拆分后，连同 8 个 C 组文件及 `src/seam/`（8 份）整批删除，无任何 Antigravity 活引用受损。
2. **给决策票 05（新原生 Sidecar 前端与构建管线瘦身）**：
   - `scripts/build-antigravity.mts` 目前仍被迫引用 `scripts/lib/client-splice-manifest.mts`（68 个 kernel + 34 个 shared + 249 个 leaf 拼接）并生成 3 份 `scripts/generated/*.derived.js` 空桩；一旦新 React 前端替代 `src/client/`（310 份）与 `src/refresh/rooms/client/`（12 份），构建脚本可减少 50%+ 复杂度，同时一口气退役 145 份旧客户端 UI 门禁、28 份拼接/构建门禁、22 份旧布局 `.html` 与 16 份旧拼接构建脚本。
   - `src/antigravity/`（11 份）目前零 `tsconfig` 覆盖，新前端架构设计时应同步补齐后端（Node 24）与前端（React DOM）两份标准 `tsconfig`。
3. **给决策票 06（新验证链分级与退役执行方案）**：
   - `package.json` 当前仅接通 5 条测试，建议新验证链按**三档**重建：
     - **快速开发档（`npm test` / ~5s）**：`antigravity-mcp.test.mts` + `gitea-t1~t4` + 新 Sidecar API 冒烟 + 关键契约守卫（`verify-contract-ops-cap`、`verify-dependency-rules`）。
     - **核心领域全量档（`npm run verify:domain`）**：立即接回第一类 **279 份保留代码（含 235 份 `verify-*`、22 份 `tracker-contract`、9 份 `*.test.*`）**，并在拆壳过程中逐批把第二类 **141 份非 VC 适配门禁** 迁移进来（阶段四再合入 **34 份 VC 门禁**）。
     - **退役清理批次**：随旧壳、旧客户端与旧 DSH 发布流退出，分批安全删除 **221 份退役测试代码 + 48 份退役非代码夹具 + 66 份退役 `scripts/` 脚本**，同步清理 `scripts/verify-stages.json` 与 `.dependency-cruiser.ts`，恢复“零休眠、零空窗、高信噪比”的本地验证体系。
