# MattSkillsDeck · Sidecar 全面重构总架构规格与四阶段迁移蓝图

> **生效日期**：2026-12-09 定版（探索地图 `sidecar-refactor` 收口交付物）
> **效力规则**：本仓库所有已落地的方案/讨论/契约，凡与本条目标注日期之后定版的内容冲突，以更新日期者为准；未来任何讨论或方案若改动当前定版内容，以未来版本为准。
> **文档定位**：本蓝图是探索地图 `.scratch/sidecar-refactor/map.md`（`#00`）全部 9 张决策/调研/原型子票（`#01`–`#09`）的总成收口规格，供后续实施阶段直接经 `/to-spec` → `/to-tickets` → `/implement` 分批编码落地。

---

## 1. 决策与证据索引（单一真源链接）

| 类别 | 编号 / 路径 | 一句话摘要 |
|---|---|---|
| 调研报告 | `research/20261209-sidecar-runtime-and-ipc.md`（`#01`） | 查证 `sidecar_sdk` 精确路径与无原生 SSE 边界、Electron Node 运行时实证、`window.sidecar.*` 完整能力面、`0x0` 隐藏态陷阱及 `127.0.0.1:0` 内部 IPC 跨平台优胜结论 |
| 调研报告 | `research/20261209-domain-decoupling-and-gates-audit.md`（`#02`） | 盘点四棵领域内核树 4+1 最小原生 Node 24 端口、`src/host/` 122 份文件四分组、以及 675 份测试代码与 97 份构建脚本三级清点 |
| 架构 ADR | `docs/adr/20261209-single-core-sidecar-and-thin-mcp.md`（`#05`） | 确立唯一 Sidecar 守护进程 + 薄 MCP 代理跨进程协议、4 秒退避与写操作防重发铁律、`${PLUGIN_DATA}/cache` 归口及 `node:sqlite` 启动自检 |
| 架构 ADR | `docs/adr/20261209-domain-decoupling-and-service-boundary.md`（`#04`） | 确立 `src/server/`、`src/mcp/`、`src/web/` 新三树与原地去壳、`/api/v1/<域>.<动作>` 与 4 条 `/ipc/v1/*` 契约、2 个全局槽清零及 4 条新依赖图铁律 |
| 架构 ADR | `docs/adr/20261209-native-sidecar-web-architecture.md`（`#03`） | 确立原生 Sidecar 模块化 React 前端、esbuild 稳定语义文件名多文件分包、版本号/ETag 增量同步与 `0x0` 降频、三层 CSS 令牌架构 |
| 原型实测 | `docs/prototype/sidecar-shell/`（`#07`） | Node 24 实测 4/4 全绿：稳定分包热覆盖零 404、并发切仓零串台与 `0x0` 停询、IPC 安全校验与换端口 4 秒重连/写断连不重发、双格式主题亮度探针 |
| 专项定版 | 地图子票 `#08`、`#09` | 探索地图 V2 纯模型 7 份文件零重写复用与零抖动卡片墙（阶段三）；Git 版本管理 74+51 份后端零重写挂 `/api/v1/vc.*` 与长任务轮询（阶段四） |
| 术语表 | `GLOSSARY.md`「Sidecar 单核进程拓扑词条」 | 登记 6 条规范边界术语：Sidecar Web 通道、Sidecar 内部 IPC 通道、发现文件、薄 MCP 代理、原生宿主端口、Sidecar 装配点 |

---

## 2. 终态目标架构全景

### 2.1 进程与通道拓扑

```mermaid
flowchart LR
  subgraph AGY["Antigravity 宿主桌面端"]
    AuxPane["右侧辅助面板 (aux_pane)<br/>window.sidecar.* 原生推送"]
    ChatUI["对话流内联气泡<br/>suggest / status_bar"]
    Model["大模型工具调用<br/>10 deck_* + suggest + status"]
    Hooks["hooks/sync-workspace.mjs<br/>SessionStart / PreInvocation"]
  end

  subgraph MCP["薄 MCP 代理进程 (dist/mcp-server.mjs, <350 KiB)"]
    McpProto["Stdio MCP 协议层<br/>suggest_next_steps 本地直出"]
    IpcClient["IPC 发现与容灾客户端<br/>4秒建连退避 / 写断连不重发"]
  end

  subgraph SC["唯一 Sidecar 守护进程 (sidecars/deck_pane/main.mjs)"]
    WebCh["Sidecar Web 通道 (SidecarApp)<br/>静态分包 + /api/v1/*"]
    IpcCh["Sidecar 内部 IPC 通道<br/>127.0.0.1:0 + 256-bit Bearer<br/>4 条 /ipc/v1/* 窄路由"]
    Assembly["Sidecar 装配点 (src/server/assembly.ts)<br/>4+1 原生端口 + 7 应用服务 + 阶段四 VC"]
    Domain["四棵领域内核树<br/>tracker(4房) / workspace-snapshot / refresh / deck"]
  end

  DataDir["${PLUGIN_DATA}<br/>sidecar-ipc.json / ui-prefs.json<br/>host-workspace.json / cache/"]
  WsDb["<工作区根>/.dsh-mattskillsdeck-cache/<br/>snapshot/<backend>.sqlite"]

  AuxPane -- "window.sidecar.fetch (X-Sidecar-Token)" --> WebCh
  Model --> McpProto
  ChatUI --> McpProto
  McpProto --> IpcClient
  IpcClient -- "Bearer Token + Host 校验" --> IpcCh
  WebCh --> Assembly
  IpcCh --> Assembly
  Assembly --> Domain
  SC -- "原子写发现文件 / 日志与缓存" --> DataDir
  IpcClient -- "读取发现文件" --> DataDir
  Hooks -- "写 host-workspace.json / 读 ui-prefs.json" --> DataDir
  Domain -- "WAL 读写锁" --> WsDb
```

### 2.2 源码新三树与依赖图铁律（`.dependency-cruiser.ts`）

| 顶层目录 | 职责定位 | 演化策略 | 核心依赖红线 |
|---|---|---|---|
| `src/server/` | 唯一 Sidecar 后端层（`ports/`、`assembly.ts`、`services/`、`http/`） | 新建（阶段一） | 仅 `assembly.ts` 持有唯一装配点豁免；`http/` 只调 `services/`，禁深引房间与 SQLite |
| `src/mcp/` | 无状态薄 MCP 代理层 | 新建（阶段一） | **`mcp-no-domain-import`**：严禁引入 `src/server/`、`src/host/`、`src/tracker/rooms/`、`src/workspace-snapshot/`、`src/refresh/rooms/` |
| `src/web/` | 原生模块化 Sidecar 前端 + 对话内联视图 | 新建（阶段二–四） | **`web-no-node-or-server-import`**：严禁引入 Node 内置模块与后端目录，仅引 `src/shared/` 契约与纯配置真源 |
| `src/shared/api-contract/` | Web/IPC 路由、请求响应、10 枚举错误码唯一类型真源 | 新建（阶段一） | 纯类型与零 IO 常量，供 `server`/`mcp`/`web` 三方共享 |
| `src/tracker/`、`src/workspace-snapshot/`、`src/refresh/`（宿主侧）、`src/deck/`、`src/shared/` | 四棵领域内核树与共享纯计算 | **原地保留不动** | 保留全部 11 条既有领域红线与零循环依赖，叠加 **`domain-no-server-or-mcp-import`** |
| `src/host/` | A 组 35+2 份核心业务 + B 组 74 份 Git 模块 | A 组原地去 `HostCtx` 壳；B 组阶段四挂载；C/D 组清退 | 阶段四删 `src/host/index.ts` 后收回其旧装配点豁免 |

### 2.3 持久化目录落盘总表（永久封杀相对 `process.cwd()` 写盘）

| 数据类别 | 统一落盘路径 | 读写方 | 变更说明 |
|---|---|---|---|
| Sidecar IPC 发现文件 | `${PLUGIN_DATA}/sidecar-ipc.json` | Sidecar 原子写、薄 MCP 代理读 | POSIX `0600`，`tmp → rename` + Windows 读锁重试；退出前校验 `instanceId` 再删 |
| 偏好设置 | `${PLUGIN_DATA}/ui-prefs.json` | Sidecar `/api/v1/prefs.*` 与 `/ipc/v1/prefs.mutate` 写；Hooks 读 | 面板与 `deck_status_bar` 共享唯一真源（不再信任 iframe `localStorage`） |
| 活跃工作区提示 | `${PLUGIN_DATA}/host-workspace.json` | `hooks/sync-workspace.mjs` 写；Sidecar 与薄 MCP 读 | MCP 工具缺省 `cwd` 时的兜底依据 |
| 宿主日志、通知、工作路线、Git 长任务 | `${PLUGIN_DATA}/cache/` | 仅唯一 Sidecar 进程 | **替代原 `<process.cwd()>/.dsh-mattskillsdeck-cache/`**，根治插件安装目录污染 |
| 工作区 SQLite 快照库 | `<工作区根>/.dsh-mattskillsdeck-cache/snapshot/<backend>.sqlite` | 仅唯一 Sidecar 进程 | 保持原路径兼容不动，继续遵守 WAL 读写锁与重建互斥 ADR |
| 整机本机设置与用户后端记忆 | `~/.dsh/mattskillsdeck/` | 仅唯一 Sidecar 进程 | 保持原路径兼容不动，防存量用户失忆 |

> 统一路径推导函数 `resolvePluginDataDir()` 优先级：`process.env.PLUGIN_DATA` → `ANTIGRAVITY_SIDECAR_APP_DATA_DIR/plugin_data/mattpocock-skills-deck` → 从 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 向上回溯 `sidecar_data` 父级推导 → `~/.gemini/antigravity/plugin_data/mattpocock-skills-deck`。

---

## 3. 接口契约与前端构建协议总览

### 3.1 统一信封与 10 枚举错误码（`src/shared/api-contract/`）
- **成功**：`{ ok: true, data: T, meta?: { rev?: number, latencyMs?: number, degraded?: boolean } }`
- **失败**：`{ ok: false, error: { code: ApiErrorCode, message: string, retryable?: boolean, detail?: Record<string, unknown> } }`
- **`ApiErrorCode`**：`invalid_input` | `workspace_not_found` | `backend_unselected` | `backend_unsupported` | `rate_limited` | `auth_required` | `conflict` | `timeout` | `runtime_unavailable` | `internal`

### 3.2 通道路由总览（精确路径匹配，零通配符）
- **Sidecar 内部 IPC 通道（一期仅 4 条）**：
  1. `GET /ipc/v1/health`（返回 `pid`、`instanceId`、`pluginVersion`、`runtime`、`sqliteOk`）
  2. `POST /ipc/v1/deck.exec`（承载全部 10 个 `deck_*` 工具执行）
  3. `POST /ipc/v1/statusBar.read`（返回 `deck_status_bar` 所需计数、环境链结果与偏好）
  4. `POST /ipc/v1/prefs.mutate`（供对话内联状态条切换直发/自动附带开关）
- **Sidecar Web 通道（`/api/v1/<域>.<动作>`，一期约 32–38 条，阶段四追加 `/api/v1/vc.*`）**：
  - `health`（`GET /api/v1/health`）
  - `workspace.*`（`list` / `resolve` / `detect` / `bind` / `setupLayout` / `initPublish` / `contractOp` / `retryPush` / `labels.list` / `labels.setColors`）
  - `snapshot.*`（`read` / `version` / `changes` / `stats` / `probe` / `refresh` / `focus` / `gateStats` / `notifications`）
  - `tickets.*`（`detail` / `comments` / `comment` / `page` / `mapTickets` / `containerProjection` / `handoff.latest` / `handoff.resolve` / `workRoute`）
  - `checks.*` & `skills.*`（`checks.chain` / `skills.readDoc`）
  - `settings.*` / `logs.*` / `prefs.*`（`settings.get` / `settings.set` / `logs.batch` / `logs.export` / `logs.clear` / `logs.switch.get` / `logs.switch.set` / `prefs.get` / `prefs.set`）
  - `shell.*`（`openFolder` / `openPath` / `pickDirectory` / `pickFile`）
  - `vc.*`（阶段四独立挂载 69 条 Git 声明式映射，保持只读/预检签票/凭票执行三段式安全契约）

### 3.3 原生前端稳定语义分包清单（`sidecars/deck_pane/web/`）
- 打包器：沿用 `esbuild`（`bundle: true, format: 'esm', splitting: true, entryNames: '[name]', chunkNames: 'chunks/[name]', assetNames: '[name]'`），**严禁哈希文件名**。
- 输出结构：`index.html`（< 5 KiB，带 `?v=<buildId>`）、`assets/app.js`、`assets/app.css` 及按页签动态 `import()` 懒加载的 `assets/chunks/tab-map-v2.js`、`assets/chunks/tab-skills.js`、`assets/chunks/tab-checks.js`、`assets/chunks/tab-settings.js`、`assets/chunks/tab-vc.js`。
- 同步与隐藏保护：`POST /api/v1/snapshot.changes`（`sinceRev` + `etag` + `X-Sidecar-Background-Poll: 1`）+ `switchEpoch`/`AbortController` 防切仓串台 + `isPaneVisible() = !document.hidden && innerWidth > 0 && innerHeight > 0`（`0x0` 隐藏态停询、展开即刷）。

---

## 4. 四阶段渐进式原地迁移蓝图

### 阶段一：单核底座、领域原地去壳与薄 MCP 代理

- **核心交付**：
  1. 新建 `src/shared/api-contract/`、`src/server/ports/`（4+1 原生 Node 24 端口 + `resolvePluginDataDir()`）、`src/server/assembly.ts`（静态装配 + 启动 `node:sqlite` 自检 + 消除 `DECK_SETTINGS_BUS_SLOT` 与显式注入 `LoggerPort`）、`src/server/services/`（7 个核心服务域）、`src/server/http/{web-routes.ts,ipc-server.ts}`。
  2. 新建 `src/mcp/`（无状态薄代理：本地直出 `suggest_next_steps`；经 `sidecar-ipc.json` + 4 秒退避 + 写操作断连不重发转发 10 个 `deck_*`、`deck_status_bar` 与 `deck_status_refresh`/`deck_status_prefs`）；彻底下掉 `open_matt_skills_deck`、`dist/ui-deck.html`、`ui-bridge.ts`、`deck-app.tsx`、`deck_ui_rpc`、`deck_ui_workspaces`。
  3. 原地去壳 `src/host/` A 组 35+2 份文件（接收 `NativeHostPorts`），把 `getCacheDir()` 切到 `${PLUGIN_DATA}/cache`，给 Markdown 房补上 `path.resolve` 越界护栏。
  4. **临时兼容桥（严格隔离）**：新增 `src/server/http/legacy-rpc-compat.ts` 挂在 Sidecar `POST /api/rpc`，把旧面板的 `wf.*` 翻译转发到新 `services/`（Git 暂经 `versionControl.ts` 兼容转接），确保旧面板在阶段一至三持续可用。**硬规则**：禁止任何 `src/web/` 或 `src/mcp/` 代码引用该文件，阶段四由门禁确认物理删除。
  5. **阶段一立即清理**：删除 `src/seam/`（8 份）、`src/host/skillProbeCache.ts`、C 组 7 份失效后端 DSH 模块（`namingGuardian`、`namingSummary*`、`updateFromPackage`、`rpcChannel`、`dispatchMeta`、`deckToolGate`）、`src/antigravity/{node-ctx,host-runtime,ui-bridge,deck-app}`。
  6. **验证链与类型配置升级**：补建 `src/server/`、`src/mcp/`、`src/shared/api-contract/` 的 `tsconfig`；更新 `.dependency-cruiser.ts` 加入 4 条新铁律（含 `mcp-no-domain-import`）；立刻把 `#02` 清点的 **279 份保留领域门禁** 接入 `npm run verify:domain`，并新增单核 IPC 协议端到端测试至 `npm test`。
- **可交付验收判据**：
  - `dist/mcp-server.mjs` 体积由 `5.0 MiB` 降至 `< 350 KiB`，`dist/ui-deck.html` 不再产出；
  - `npm test` + `npm run verify:domain` + `verify-dependency-rules.ts` 全绿；
  - 本机安装重启后仅存在 1 个宿主引擎进程，`sidecars/deck_pane/.dsh-mattskillsdeck-cache` 不再生成；杀掉 Sidecar 进程后 4 秒内薄 MCP 代理自动重连新端口成功；旧面板所有页签真机可用。
- **回滚边界**：单核重构前先打基线标签，阶段一全部合并前不破坏 `sidecars/deck_pane/index.html` 旧前端入口，异常可一键回退构建基线。

### 阶段二：原生 Sidecar 前端底座与核心主干上线

- **核心交付**：
  1. 改造 `scripts/generate-locale-config.mts` 与 `generate-prompt-config.mts` 输出标准 ESM 模块供 `src/web/` 静态导入（保留 `config/copy/`、`config/prompts/`、`config/languages.yaml` 唯一真源）。
  2. 新建 `src/web/{shell,state,api,styles}` 与核心业务页签 `src/web/features/{board,checks,settings}`（任务板列表/筛选/单票详情/评论/新建向导/标签配色、多后端选择与环境检查链、设置/动作模板/诊断日志），以及重构后的轻量内联入口 `src/web/inline/{status-bar,suggest-bubble}`。
  3. 改造 `scripts/build-antigravity.mts` 输出稳定语义文件名多文件分包至 `sidecars/deck_pane/web/`，`web-routes.ts` 启动扫目录精确注册 `GET` 路由并按 `mtime` 缓存；同步更新 `scripts/install-plugin.mts` 拷贝 `sidecars/deck_pane/web/`。
  4. 面板入口正式切向原生 `src/web/`（阶段二未迁完的「探索地图 V2」「双语技能」「Git 版本管理」三页签先提供清晰的阶段过渡视图或一键回退入口，不阻塞核心任务板上线）。
- **可交付验收判据**：
  - `sidecars/deck_pane/web/index.html` < `5 KiB`，按页签懒加载 chunk 生效；
  - Windows 运行中执行 `npm run build && npm run install:local` 就地覆盖后，刷新面板零 404 即刻生效；
  - 并发切仓零串台、`0x0` 隐藏态停询与唤醒即刷、浅/深色主题同步与 `#root` 字体覆盖、偏好与 `deck_status_bar` 双向同步全部真机通过；
  - `web-no-node-or-server-import` 与文案/提示词单一真源门禁全绿。

### 阶段三：探索地图 V2 卡片墙与双语技能页原生闭环

- **核心交付**：
  1. 将 `src/client/views/mapDetailV2/model/` 全部 7 份纯函数模型去闭包搬入 `src/web/features/map-v2/model/`（仅将 `declare` 改为标准 ESM `import`），补齐原生卡片墙与规格容器详情视图，输出独立懒加载 chunk `/assets/chunks/tab-map-v2.js`。
  2. 新建 `src/web/features/skills/`（对接 `/api/v1/skills.readDoc`，保留 `skills/` 执行与 `skills-zh/` 阅读双语对照与一键触发），输出独立懒加载 chunk `/assets/chunks/tab-skills.js`。
  3. 将 `#02` 清点的 **141 份非 VC 适配领域门禁** 全部切换至新装配器与新前端扫描路径并合入 `npm run verify:domain`。
- **可交付验收判据**：
  - 60+ 子票大探索地图渲染零重排抖动（无量改交替循环），`boardCountsOf` 与画面卡片张数 100% 一致；
  - 任务板 + 探索地图 V2 + 双语技能 + 环境检查 + 设置日志五大主干中的前四大全部脱离旧闭包独立运行；
  - 279 保留 + 141 非 VC 适配门禁全部通过。

### 阶段四：Git 版本管理独立迁入与旧 DSH 壳层彻底清零

- **核心交付**：
  1. 新建 `src/server/services/version-control.ts` 零重写包装 B 组 74 份 `src/host/versionControl*.ts` 与 51 份 `src/shared/version-control/`，声明式映射 69 条端点至 `/api/v1/vc.*`（保留只读/预检签票/凭票执行三段式契约），长任务落 `${PLUGIN_DATA}/cache`。
  2. 新建 `src/web/features/vc/` 完整迁入 Git 版本管理界面（改动/提交/历史/分支/工作树/贮藏/远端/冲突/维护与长任务 400ms 轮询），输出独立懒加载 chunk `/assets/chunks/tab-vc.js`。
  3. 将 `#02` 清点的 **34 份阶段四 VC 门禁** 迁入 `npm run verify:domain`。
  4. **旧壳彻底清零（由收口门禁强制验收归零）**：
     - 源码清理：删除 `src/client/`（310 份）、`src/refresh/rooms/client/`（12 份）、`src/host/index.ts`、`src/server/http/legacy-rpc-compat.ts`、`src/shared/host-log-slot.ts`、3 份 `scripts/generated/*.derived.js`、`scripts/lib/client-splice-manifest.mts`、`src/antigravity/` 残余空壳；
     - 配置与脚本清理：删除 3 份退役 `tsconfig`（`tsconfig.client.json`、`src/seam/tsconfig.json`、`docs/prototype/vc-redesign/tsconfig.json`）、66 份退役 `scripts/` 脚本；收回 `.dependency-cruiser.ts` 中 `src/host/index.ts` 与 `src/client/` 的旧规则/豁免；
     - 测试清理：删除 221 份退役测试代码 + 48 份退役非代码夹具，更新 `scripts/verify-stages.json`。
- **可交付验收判据**：
  - 全仓零 `src/client/`、零 `src/seam/`、零 `legacy-rpc-compat`、零 `globalThis` 状态槽、零 DSH 拼接脚本；
  - 两级验证链全部绿灯：`npm test`（< 10 秒快速开发档）与 `npm run verify:domain`（全部 454 份保留+适配领域门禁 + 新 Sidecar/MCP 端到端门禁）；
  - 五大功能面（含 Git 全部操作与长任务）与双端状态条真机全流程验收通过。

---

## 5. 两级验证链与文档/规则收口更新清单

### 5.1 重构后的两级验证链（替代旧 600 门禁单链）
1. **快速开发档（`npm test`，10 秒级）**：运行 `antigravity-mcp`（瘦身薄代理版）、单核 IPC 协议与重启容灾测试、Sidecar Web 路由与分包热更新测试、Gitea/Markdown/GitHub 核心快速单测。
2. **核心领域全量档（`npm run verify:domain`，提交与发布前必跑）**：并发运行 `.dependency-cruiser.ts`（含 `mcp-no-domain-import` 等 15 条架构铁律）、中央配置与词表生成校验、全部保留与适配领域门禁（阶段一 279 份 → 阶段三 420 份 → 阶段四 454 份）及全仓 `tsc --noEmit`。

### 5.2 仓库规则与文档收口更新清单（随各阶段同步更新）
- **`rules/AGENTS.md`**（阶段一）：移除 `open_matt_skills_deck` 全页入口说明，改用原生 `[MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/)` 链接规范，明确薄 MCP 代理遇到 Sidecar 未就绪时的诚实报错处理指引。
- **根目录 `AGENTS.md`**（阶段四收口）：删除过时的 `src/client/views/**` 94 组同名 `.js`、旧 `scripts/build.mts` 拼接与旧 `npm run verify:parallel` 600 门禁描述，改为记录新三树（`src/server/`、`src/mcp/`、`src/web/`）、两级验证链与 `sidecars/deck_pane/web/` 构建/安装流程。
- **`README.md` 与 `docs/agents/`**（阶段二、四）：更新项目目录结构图、开发热更新说明（`npm run build && npm run install:local` 后直接刷新右侧面板即可生效）及新测试命令说明。
