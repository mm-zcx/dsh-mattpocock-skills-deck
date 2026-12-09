# ADR：Sidecar 作为唯一核心守护进程与薄 MCP 代理跨进程协议（关联：sidecar-refactor #00、#05）

> 生效日期：2026-12-09 定版（维护者逐条拍板 Q1–Q5）
> 效力规则：本仓库所有已落地的方案/讨论/契约，凡与本条目标注日期之后定版的内容冲突，以更新日期者为准；未来任何讨论或方案若改动当前定版内容，以未来版本为准。
> 地位：确立 MattSkillsDeck 在 Antigravity 2.0 下的唯一后端进程拓扑、跨进程 IPC 与容灾契约、MCP 工具边界、持久化落盘归口与多窗口并发口径；不改变既有领域层红线（房间物理隔离、26 条能力上限、SQLite 快照库读写锁、出站唯一闸与配额账本、日志脱敏白名单）。
> 关联：探索地图 `.scratch/sidecar-refactor/map.md`（#00）· 讨论票 `.scratch/sidecar-refactor/issues/05-讨论-sidecar-唯一核心进程拓扑与薄-mcp-代理协议定版.md`（#05）· 调研笔记 `research/20261209-sidecar-runtime-and-ipc.md`、`research/20261209-domain-decoupling-and-gates-audit.md` · `GLOSSARY.md`「Sidecar 单核进程拓扑词条」

---

## 1. 背景

在 2.0 初期迁移到 Antigravity 后，项目形成了「双进程双核」的过渡形态：

- `dist/mcp-server.mjs`（5.0 MiB）与 `sidecars/deck_pane/main.mjs`（4.5 MiB）各自独立启动了一整套宿主引擎（四后端房间、刷新调度、配额账本与 SQLite 快照连接），导致双份内存、双份后台轮询、状态分裂，且不得不维护 `dist/ui-deck.html`（`global`）与 `sidecars/deck_pane/index.html`（`aux_pane`）两套 3.2 MiB 前端壳。
- 旧 DSH 沙箱遗留的 `getCacheDir()` 把日志、通知、工作路线与 Git 长任务写向 `<进程 cwd>/.dsh-mattskillsdeck-cache/`，而 Antigravity 启动 Sidecar 时固定把安装目录 `sidecars/deck_pane/` 设为 `cwd`，导致缓存与日志直接污染插件安装目录与工作区根目录。
- 一手调研（`research/20261209-sidecar-runtime-and-ipc.md`）证实：Antigravity 的 `SidecarApp` 仅服务 Web UI 且不支持暴露内部协议头与流控制；Windows 桌面端 Sidecar 由 `Antigravity.exe`（Electron Node 运行时）托管为全局单实例、崩溃重启会动态更换端口，而 MCP Server 运行在系统 Node 24 下。

因此必须以架构级硬边界确立「唯一 Sidecar 守护进程 + 无状态薄 MCP 代理」的单核形态，并定义跨平台稳定、防重复写、防目录污染的跨进程协议。

---

## 2. 决策

### 2.1 双通道隔离与发现文件契约（内部 IPC 通道）

1. **同进程双监听隔离**：唯一 Sidecar 守护进程同时维护两条隔离通道——
   - **Sidecar Web 通道**：由 `SidecarApp` 托管在宿主分配端口，仅服务右侧辅助面板（`aux_pane`），绝不暴露内部工具转发接口。
   - **Sidecar 内部 IPC 通道**：由 Sidecar 额外启动独立 `node:http` 服务，仅绑定 `127.0.0.1:0`（绝不绑 `0.0.0.0`），专供同插件薄 MCP 代理调用。
2. **令牌与防重绑定**：每次 Sidecar 启动用 `crypto.randomBytes(32).toString('hex')` 生成新的 256 位随机 Bearer 令牌；服务端用 `crypto.timingSafeEqual` 校验 `Authorization: Bearer <token>`，并校验 `Host` 头仅限 `127.0.0.1` / `localhost`（防止 DNS Rebinding）；令牌原文永不进入任何日志。
3. **发现文件格式与原子写**：监听就绪后，Sidecar 将发现文件原子写入共享数据目录 **`${PLUGIN_DATA}/sidecar-ipc.json`**（POSIX 临时文件 `mode: 0o600`、父目录 `0o700`；采用同目录唯一临时文件 `sidecar-ipc.<pid>.<instanceId>.tmp` → `rename` 覆盖；Windows 遇读锁 `EPERM`/`EACCES` 做 3–5 次 20–50ms 短重试，绝不截断原文件）：
   ```json
   {
     "schemaVersion": 1,
     "pid": 35824,
     "instanceId": "<uuid-v4>",
     "startedAt": 1765270000000,
     "host": "127.0.0.1",
     "port": 12527,
     "token": "<64-hex-chars>",
     "pluginVersion": "2.0.0"
   }
   ```
4. **防 PID 复用与防误删校验**：
   - 薄 MCP 代理校验存活分两步：先 `process.kill(pid, 0)` 快速剪枝（`ESRCH` 判陈旧跳过建连），再携带 `token` 请求 `GET /ipc/health` 核验返回的 `instanceId` 与 `pid` 与发现文件一致。
   - Sidecar 优雅退出（`SIGTERM`/`SIGINT`）前，必须先重新读取磁盘上的 `sidecar-ipc.json`，确认其中的 `instanceId === 自身 instanceId` 才执行 `unlink`，防止旧进程晚退误删新拉起实例的发现文件。

### 2.2 启动竞争、重启容灾与写操作防重复铁律

1. **4 秒建连退避窗口**：薄 MCP 代理遇到发现文件缺失、健康检查不通过或 `ECONNREFUSED` 时，每次重新读取 `sidecar-ipc.json` 并执行指数退避重试（`150ms → 300ms → 600ms → 1200ms → 1750ms`，总等待上限 **4 秒**），覆盖 Sidecar 冷启动与 `restart_policy: "always"` 重启换端口窗口。
2. **执行超时对齐中央配置**：建连成功后的单次业务请求超时对齐中央配置 `TOOL_TIMEOUT_MS`（5 分钟），避免代理层误截断大地图或批量写操作。
3. **写操作仅建连前重试（防重复建票）**：对写类工具（`deck_issue_create`、`deck_map_plan_create`、`deck_issue_patch`、`deck_map_link`），仅在「尚未建立连接（`ECONNREFUSED` / 发现文件陈旧）」时允许自动重试；请求已发出后遭遇连接中断（`ECONNRESET` / 超时）严禁自动重发，直接诚实返回「请求发出后与 Sidecar 断开，请先查询确认落盘状态」。
4. **诚实报错、绝不退化回双核**：超过 4 秒仍无法连接时，返回结构化错误 `{ status: "unavailable", reason: "sidecar-unreachable" }` 与清晰排查指引（提示检查 Customizations 中 MattSkillsDeck 插件是否启用与 Sidecar 日志位置），坚决禁止在 MCP Server 内保留第二套宿主引擎。

### 2.3 薄 MCP 代理精确职责边界

1. **彻底移除**：下掉 `open_matt_skills_deck`（左侧 `global` 全页重复入口）、`dist/ui-deck.html`、`ui-bridge.ts`、`deck_ui_workspaces` 与 MCP 侧 `bootAntigravityHostRuntime()`；对话中唤起主面板统一改用 Antigravity 原生 `[MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/)` 链接。
2. **留在薄 MCP 代理本地直出**：仅保留 `suggest_next_steps`（纯内存输入校验 + 静态 `dist/ui-suggest.html` 内联气泡），零外部状态依赖，即便 Sidecar 重启中也能立即渲染。
3. **经内部 IPC 转发至唯一 Sidecar 核心**：
   - 全部 10 个 `deck_*` 工单工具：透传 `{ tool, args, cwd, sessionId }` 至 `POST /ipc/deck/exec`；
   - `deck_status_bar`：向 `POST /ipc/status-bar` 获取计数、环境链与偏好开关后，由 MCP 代理配装静态 `dist/ui-status.html` 返回；
   - 对话内联状态条按钮交互：仅保留 2 个极窄 app-only 转发口（`deck_status_refresh` / `deck_status_prefs`），彻底废除通用万能口 `deck_ui_rpc`。

### 2.4 持久化目录归口与存量兼容策略

1. **统一 `resolvePluginDataDir()` 与封杀相对 `cwd` 写盘**：
   - 解析顺序固定为：`process.env.PLUGIN_DATA` → `ANTIGRAVITY_SIDECAR_APP_DATA_DIR/plugin_data/mattpocock-skills-deck` → 从 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 向上回溯 `sidecar_data` 父级推导 `<appData>/plugin_data/mattpocock-skills-deck` → `~/.gemini/antigravity/plugin_data/mattpocock-skills-deck`。
   - 原 `getCacheDir()` 统一改指 **`${PLUGIN_DATA}/cache`**，宿主日志（`logs/`）、通知事件库、工作路线账本与 Git 长任务记录全部归口于此，永久禁止任何代码基于相对 `process.cwd()` 写盘，彻底消除 `sidecars/deck_pane/.dsh-mattskillsdeck-cache/` 污染。
2. **存量高风险路径保持兼容不动**：工作区 SQLite 快照库（`<工作区根>/.dsh-mattskillsdeck-cache/snapshot/<backend>.sqlite`）与整机级用户设置/后端记忆（`~/.dsh/mattskillsdeck/`）暂保持原路径不变，避免存量数据失忆与重写 24+ 份既有快照门禁。

### 2.5 双运行时护栏与多窗口并发语义

1. **启动期运行时自检**：Sidecar 启动入口顶部记录 `process.versions.node` 与 `process.versions.electron`，显式校验 `node:sqlite` 可正常加载；异常时在 `/ipc/health` 与面板首屏返回明确诊断码 `runtime-sqlite-unavailable`，不静默降级；同步补建 `src/antigravity/tsconfig.json` 纳入全仓类型检查。
2. **多窗口工作区不串台与单核视野模型**：
   - 右侧 Sidecar 面板以 `window.sidecar.getWorkspaceUris()` / `onWorkspaceChange()` 为第一真相，每个视图实例各自持前端本地 `tabCwd`，服务端绝不保存跨窗口共享 `activeCwd`。
   - 薄 MCP 代理按「显式 `cwd` → MCP `roots` → `${PLUGIN_DATA}/host-workspace.json`（由 `hooks/sync-workspace.mjs` 写入）」解析工作区。
   - 视野模型（attention model）只在唯一 Sidecar 进程中维护一份（活跃工作区硬上限 2 个），仅可见面板窗口上报所看工作区根，隐藏态（`0x0`）窗口自动停报。

---

## 3. 考虑过的方案

- **Windows Named Pipe / Unix Domain Socket 作为内部 IPC**：不采用。三平台实现割裂（macOS `sun_path` 103 字节上限、Unix 崩溃残留 `.sock` 致 `EADDRINUSE`、Node 24 原生 `fetch()` 不支持 `socketPath`），远不如 `127.0.0.1:0` + 256-bit Bearer Token 一套代码通吃三平台且崩溃秒回收端口。
- **复用 `SidecarApp` 端口承载 MCP 转发**：不采用。`SidecarApp` 强制 `JSON.parse(body)`、不传请求头、混用宿主 Web 令牌会扩大凭证暴露面与协议耦合。
- **在 MCP Server 中保留进程内宿主引擎作为回退**：不采用。会把 4.5 MiB 宿主代码重新带回 MCP Server，违背单核不变量，重新制造双份轮询与状态分裂。
- **同步迁移工作区 SQLite 快照库与 `~/.dsh/mattskillsdeck/` 路径**：暂不采用。两者有既有门禁与用户存量数据，本次优先根治真正造成安装目录污染的 `getCacheDir()`，避免扩大迁移爆炸半径。

---

## 4. 后果

- **包体与进程开销显著收敛**：`dist/mcp-server.mjs` 将从 `5.0 MiB` 瘦身至纯协议代理量级（百 KiB 级），`dist/ui-deck.html`（`3.2 MiB`）与 `ui-bridge.ts` 退场；全机仅常驻 1 份宿主引擎、1 份配额账本与 1 份视野模型。
- **测试与门禁跟进**：后续实施阶段须新增单核 IPC 协议端到端门禁（涵盖原子发现文件、令牌鉴权、`Host` 校验、防 PID 复用、4 秒退避与写操作断连不重发、启动 `node:sqlite` 自检），并更新 `rules/AGENTS.md` 移除对 `open_matt_skills_deck` 的引导，改为原生 `sidecar://` 链接说明。
- **下游解锁**：本文直接解除探索地图 `sidecar-refactor` 子票 `#04`（领域内核去 DSH 化装配与统一服务接口定版）的阻塞。
