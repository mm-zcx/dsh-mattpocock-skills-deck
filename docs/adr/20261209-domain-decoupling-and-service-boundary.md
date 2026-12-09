# ADR：领域内核去 DSH 化装配、新三树目录边界与强类型服务接口契约（关联：sidecar-refactor #00、#04）

> 生效日期：2026-12-09 定版（维护者逐条拍板 Q1–Q5）
> 效力规则：本仓库所有已落地的方案/讨论/契约，凡与本条目标注日期之后定版的内容冲突，以更新日期者为准；未来任何讨论或方案若改动当前定版内容，以未来版本为准。
> 地位：确立拆除 `node-ctx.ts` 与 `src/host/index.ts` 之后的新目录边界、强类型 HTTP/IPC 动作路由与错误信封、显式依赖注入与全局槽清零方案、`.dependency-cruiser.ts` 新增架构铁律以及旧文件分批清退节奏。
> 关联：探索地图 `.scratch/sidecar-refactor/map.md`（#00）· 讨论票 `.scratch/sidecar-refactor/issues/04-讨论-领域内核去-dsh-化装配与统一服务接口定版.md`（#04）· 架构 ADR `docs/adr/20261209-single-core-sidecar-and-thin-mcp.md` · 调研笔记 `research/20261209-domain-decoupling-and-gates-audit.md` · `GLOSSARY.md`「Sidecar 单核进程拓扑词条」

---

## 1. 背景

在确立「唯一 Sidecar 守护进程 + 无状态薄 MCP 代理」（`docs/adr/20261209-single-core-sidecar-and-thin-mcp.md`）后，后端内部仍残留两层旧 DSH/Cordis 历史债：

- `src/antigravity/node-ctx.ts`（449 行）伪造 DSH `ctx.get/set/inject/effect`，喂给 `src/host/index.ts`（399 行），后者因旧门禁 D7 与 400 行上限被迫用 20+ 处动态 `import()` 拼装 125 条弱类型 `wf.*` 端点（其中 69 条 Git 版本管理、12 条失效 DSH 遗留、1 条旧 `wf.cwd`，仅 43 条存活核心业务）。
- 领域层本身非常干净（`src/workspace-snapshot/` 零壳依赖，其余三棵树仅需 4+1 个原生 Node 24 端口与去除 2 个 `globalThis` 单例槽），且仓内有 279 份保留门禁与 175 份可适配门禁紧密绑定在既有目录路径上。
- `SidecarApp` 仅支持精确路径匹配（不支持路径参数通配符），HTTP/IPC 接口契约必须顺应这一平台物理约束。

---

## 2. 决策

### 2.1 新三树目录结构与既有模块原地去壳

1. **新建三棵 Antigravity 原生顶层目录**：
   - **`src/server/`（唯一 Sidecar 后端层）**：
     - `src/server/ports/`：4+1 最小原生 Node 24 端口实现（`ProcessPort`、`FsPort`、`TimerPort`、`SkillLocatorPort`、`RuntimeEnv`），彻底取代 `src/antigravity/node-ctx.ts`。
     - `src/server/assembly.ts`：**Sidecar 装配点**——全仓唯一以标准 ESM 静态 `import` 组装端口、四棵领域内核树、核心业务服务与日志器的总入口，替代 `src/host/index.ts`。
     - `src/server/services/`：7 个强类型应用服务域（`workspace`、`snapshot`、`tickets`、`deck`、`skills-checks`、`settings-logs`、`shell`），阶段四再独立挂入 `version-control`。
     - `src/server/http/`：两套隔离传输适配器——`web-routes.ts`（挂在 `SidecarApp` Web 通道）与 `ipc-server.ts`（独立 `127.0.0.1:0` 内部 IPC 通道）。
   - **`src/mcp/`（无状态薄 MCP 代理层）**：仅含 MCP Stdio 协议入口、IPC 发现与重试客户端、`suggest_next_steps` 纯内存校验与静态内联 HTML 资源服务（`ui-suggest.html` / `ui-status.html`）。
   - **`src/web/`（阶段二启用，原生 Sidecar 前端层）**：模块化 React 前端与内联小视图，取代 `src/client/`。
2. **既有领域内核与 `src/host/` 原地演化（不做无谓大搬家）**：
   - 四棵领域内核树（`src/tracker/`、`src/workspace-snapshot/`、`src/refresh/` 宿主侧、`src/deck/`）与 `src/shared/` **原地不动**，完整保护 279+ 份领域门禁路径与 git 历史。
   - `src/host/` 中 A 组 35+2 份核心业务**原地去掉 `HostCtx` 依赖**，改为显式接收 `NativeHostPorts` 端口；B 组 74 份 Git 版本管理模块原地待命至阶段四独立挂载。

### 2.2 强类型 HTTP / IPC 精确路径动作路由与统一信封

1. **顺应 `sidecar_sdk` 精确路径的动作路由规范（零通配符、零路径参数）**：
   - **Sidecar Web 通道**：统一采用 `/api/v1/<域>.<动作>`（例如 `GET /api/v1/health`、`POST /api/v1/snapshot.read`、`POST /api/v1/snapshot.changes`、`POST /api/v1/tickets.detail`、`POST /api/v1/workspace.detect`、`POST /api/v1/settings.set`、`POST /api/v1/prefs.set`）。读接口按需支持 `GET`（query 参数）或 `POST`（JSON body），写接口一律 `POST` 强制校验 `X-Sidecar-Token`。旧 43 条存活核心端点整理收敛为约 32–38 条高内聚端点；阶段四 Git 模块独立占用 `/api/v1/vc.*`。
   - **Sidecar 内部 IPC 通道**：统一采用 `/ipc/v1/<域>.<动作>`，一期仅开放 **4 条窄路由**：`GET /ipc/v1/health`、`POST /ipc/v1/deck.exec`、`POST /ipc/v1/statusBar.read`、`POST /ipc/v1/prefs.mutate`。
2. **三方共享契约与统一响应/错误信封**：
   - 请求、响应与错误码类型定义单一真源置于 **`src/shared/api-contract/`**，供 `src/server/`、`src/mcp/`、`src/web/` 三方共同导入。
   - 成功信封：`{ ok: true, data: T, meta?: { rev?: number, latencyMs?: number, degraded?: boolean } }`。
   - 失败信封：`{ ok: false, error: { code: ApiErrorCode, message: string, retryable?: boolean, detail?: Record<string, unknown> } }`。
   - `ApiErrorCode` 冻结为 10 个有限枚举值：`invalid_input`、`workspace_not_found`、`backend_unselected`、`backend_unsupported`、`rate_limited`、`auth_required`、`conflict`、`timeout`、`runtime_unavailable`、`internal`。

### 2.3 显式依赖注入、全局槽清零与 Markdown 路径护栏

1. **移除全仓最后 2 个 `globalThis` 状态单例槽**：
   - `DECK_SETTINGS_BUS_SLOT`：唯一订阅方 `deckToolGate.ts` 随 C 组退役，设置变更在 `src/server/assembly.ts` 内改为轻量强类型内存事件订阅，彻底移除该全局槽。
   - `HOST_LOG_SLOT`：日志器实例由 `src/server/assembly.ts` 单点创建并作为 `LoggerPort` 显式注入各服务与 `deck` 工具（`src/shared/host-log-slot.ts` 于阶段四删除）。
2. **全面改用标准 ESM 静态装配**：`src/server/assembly.ts` 废除旧 D7 限制与动态 `import()` 懒加载胶水，改为静态 `import`（仅保留 `src/tracker/registry/builtins.ts` 内部的房间懒加载）。
3. **显式工作区越界护栏替代 `ctx.sandboxPolicy`**：Markdown 房移除在 Antigravity 中恒为 `undefined` 的 `sandboxPolicy` 读取，写入前改用 `path.resolve` 强制校验目标文件路径严格落在 `workspaceRoot` 之内，防止路径穿越。

### 2.4 `.dependency-cruiser.ts` 依赖图红线继承与升级

1. **原样保留 11 条既有领域红线**：房间隔离 3 条、deck 纯规则与不深引 3 条、刷新内核零 IO 与不深引 2 条、SQLite 快照三层规则 3 条，以及全局 `circular-dependency`，一条不松。
2. **唯一装配点豁免交棒**：`refresh-outside-only-contract` 中的装配点豁免由 `^src/host/index\.ts$` 交棒给 `^src/server/assembly\.ts$`（阶段一兼容期短暂并存，阶段四删 `src/host/index.ts` 时收回旧豁免）。
3. **新增 4 条原生架构静态铁律**：
   - **`mcp-no-domain-import`**：`src/mcp/` 禁止引用 `src/server/`、`src/host/`、`src/tracker/rooms/`、`src/workspace-snapshot/`、`src/refresh/rooms/`（仅允许引用 `src/shared/api-contract/` 与 `src/deck/tools/` 纯定义/校验），从依赖图上永久锁死薄 MCP 代理的单核不变量。
   - **`web-no-node-or-server-import`**：`src/web/` 禁止引用 Node 内置模块与后端目录，仅允许引用 `src/shared/` 契约与纯配置真源。
   - **`domain-no-server-or-mcp-import`**：四棵领域内核树禁止反向引用 `src/server/`、`src/mcp/`、`src/web/`。
   - **`server-http-no-deep-room-import`**：`src/server/http/` 传输层只调用 `src/server/services/`，不得越层直连房间实现或 SQLite。

### 2.5 遗留与退役文件两批清退节奏

1. **阶段一清退（单核底座切换完成后立即删除）**：
   - 全仓零引用死代码：`src/seam/`（8 份）、`src/host/skillProbeCache.ts`（1 份）。
   - 已失效后端 DSH 遗留（7 份）：`src/host/namingGuardian.ts`、`src/host/platform/namingSummary.ts`、`src/host/platform/namingSummaryText.ts`、`src/host/updateFromPackage.ts`、`src/host/rpcChannel.ts`、`src/host/dispatchMeta.ts`、`src/host/deckToolGate.ts`。
   - 旧双核/全页适配壳：`src/antigravity/node-ctx.ts`、`src/antigravity/host-runtime.ts`、`src/antigravity/ui-bridge.ts`、`src/antigravity/deck-app.tsx`。
2. **阶段四清退（原生前端与 Git 页签全面接管后彻底清零）**：
   - `src/client/`（310 份）、`src/refresh/rooms/client/`（12 份）、`src/host/index.ts`、阶段一临时 `/api/rpc` 兼容路由、`src/shared/host-log-slot.ts` 及 `scripts/generated/*.derived.js` 空桩。

---

## 3. 考虑过的方案

- **把 `src/host/` 35 份 A 组核心文件全部搬迁进 `src/server/`**：不采用。会造成 100+ 份可适配领域门禁全部断路径重写且丢失文件级 git 历史，收益远低于原地去 `HostCtx` 壳的渐进成本。
- **使用带路径参数的 REST 路由（如 `/api/v1/issues/:id`）**：不采用。`sidecar_sdk` 的 `app.api()` 为 `Map.has(url.pathname)` 精确匹配，不支持通配符路由，强行模拟会引入无意义的路由包装层。
- **等到阶段四再统一删除 C 组死代码与 `src/seam/`**：不采用。零引用与已失效 DSH 后端模块留到最后只会干扰阅读与类型检查，阶段一切完单核立即清理最清晰。

---

## 4. 后果

- **机器锁死单核架构**：`mcp-no-domain-import` 一旦写入 `.dependency-cruiser.ts`，任何试图在 `src/mcp/` 中偷偷重新引入宿主或房间的改动都会在依赖图门禁当场判红。
- **前后端契约单源**：`src/shared/api-contract/` 成为 Web 通道、内部 IPC 通道与前端之间的唯一类型合同，彻底终结旧版 `Record<string, any>` 弱类型 `wf.*` 转发。
- **下游关系**：本 ADR 完成全部后端架构定版；待 `#03`（原生前端架构与实时通信协议）定版后，即可同时解锁 `#07`（最小闭环原型）与 `#06`（四阶段迁移蓝图总成）。
