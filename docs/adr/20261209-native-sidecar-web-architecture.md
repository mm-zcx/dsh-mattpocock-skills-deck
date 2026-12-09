# ADR：原生 Sidecar 前端工程架构、稳定分包与版本号增量同步协议（关联：sidecar-refactor #00、#03）

> 生效日期：2026-12-09 定版（维护者 `/goal` 授权按最优推荐方案定版）
> 效力规则：本仓库所有已落地的方案/讨论/契约，凡与本条目标注日期之后定版的内容冲突，以更新日期者为准；未来任何讨论或方案若改动当前定版内容，以未来版本为准。
> 地位：确立彻底废弃旧 DSH 350 模块拼接闭包后的原生 Sidecar 前端目录组织、构建分包方式、客户端双层状态与版本号增量同步协议、`window.sidecar.*` 交互规范以及平滑继承现有视觉的样式令牌架构。
> 关联：探索地图 `.scratch/sidecar-refactor/map.md`（#00）· 讨论票 `.scratch/sidecar-refactor/issues/03-讨论-原生-sidecar-前端工程架构与实时通信协议.md`（#03）· 调研笔记 `research/20261209-sidecar-runtime-and-ipc.md` · 架构 ADR `docs/adr/20261209-single-core-sidecar-and-thin-mcp.md`、`docs/adr/20261209-domain-decoupling-and-service-boundary.md`

---

## 1. 背景

旧客户端前端由 `scripts/build-antigravity.mts` 把 `src/client/` 下的 68 个 kernel、34 个 shared 切片与 248 个 leaf 文本拼接为旧 DSH Cordis 闭包，再由 `sidecar-bridge.ts` 伪造 `slots`、`sessions`、`workspaces`、`localStorage` 垫片塞进单文件 `3.2 MiB` 的 `sidecars/deck_pane/index.html`。这种形态带来三重痛点：隐式全局自由变量难以维护与类型检查、单文件体积臃肿无法按页签懒加载、`SHELL_CSS` 与旧 `STYLE_TEXT` 大量 `!important` 样式互撞。

同时，一手调研（`research/20261209-sidecar-runtime-and-ipc.md`）揭示了 Antigravity `sidecar_sdk` 的四项硬约束，前端架构必须正面顺应而非违背：

1. `SidecarApp` 仅支持精确路径匹配，原生不支持 SSE / WebSocket 流式推送与 `If-None-Match` 协商；
2. Windows 上运行中的 Sidecar 会锁定目录句柄导致热覆盖无法清理旧哈希文件名，且运行中内存里的精确路由表不会动态感知新哈希文件名；
3. 宿主隐藏或预热右侧面板时 iframe 缩为 `0x0`，但 `document.hidden` 仍为 `false`；
4. `preload.js` 会在 `DOMContentLoaded` 向 `<body>` 写内联样式，宿主注入 20 个 CSS 变量但不推 `light/dark` 枚举与状态色，沙箱内 `localStorage` 与 `<a download>` 不可靠。

---

## 2. 决策

### 2.1 模块化目录组织与稳定文件名分包（零新增打包工具）

1. **源码分层（`src/web/`，受 `.dependency-cruiser.ts` `web-no-node-or-server-import` 守护）**：
   - `src/web/shell/`：应用壳、顶栏控制条、主题亮度探针、`window.sidecar.*` 原生桥、错误边界与统一浮层/弹窗基础设施；
   - `src/web/state/`：基于 React 19 `useSyncExternalStore` 的轻量外部 Store（零新增重状态库），严格区分工作区共享投影与会话私有阅读态；
   - `src/web/api/`：消费 `src/shared/api-contract/` 的强类型 `sidecar.fetch` 客户端（内置 `AbortController`、单调 `switchEpoch` 防切仓竞态与重启退避重连）；
   - `src/web/features/`：按业务域拆分——`board/`（任务板、单票详情、评论、新建向导、标签配色）、`map-v2/`（阶段三，探索地图 V2 卡片墙与规格容器）、`skills/`（阶段三，双语技能浏览）、`checks/`（后端选择与环境检查链）、`settings/`（设置、动作模板与诊断日志）、`vc/`（阶段四独立迁入，Git 版本管理）；
   - `src/web/inline/`：两个对话流轻量 MCP App（`status-bar/`、`suggest-bubble/`，仍输出自包含 `dist/ui-status.html` 与 `dist/ui-suggest.html`）；
   - `src/web/styles/`：分层原生 CSS（`tokens.css`、`base.css`、`pixel-cards.css`、`narrow-pane.css`）。
2. **稳定语义文件名多文件分包（规避 Windows 热覆盖 404）**：
   - 沿用仓库现有 `esbuild`（`bundle: true, format: 'esm', splitting: true, metafile: true`），输出至 `sidecars/deck_pane/web/`；
   - **禁止使用内容哈希文件名**：固定使用稳定语义文件名（如 `/index.html`、`/assets/app.js`、`/assets/app.css` 及按页签动态 `import()` 懒加载的 `/assets/chunks/tab-map.js`、`/assets/chunks/tab-skills.js`、`/assets/chunks/tab-vc.js` 等）；
   - Sidecar 启动时自动扫描 `sidecars/deck_pane/web/` 注册精确 `GET` 路由并按文件 `mtime` 缓存读取，响应头附带 `Cache-Control: no-cache`（HTML 中静态链接附带 `?v=<buildId>`），确保 Windows `cpSync` 就地热覆盖后刷新面板即刻生效且永不 404。
3. **复用既有 YAML 中央配置真源**：
   - `config/copy/*.yaml`、`config/prompts/*.yaml`、`config/languages.yaml` 继续作为唯一真源；生成器在阶段二产出标准 ESM TypeScript 模块供 `src/web/` 直接静态导入，彻底告别闭包拼接。

### 2.2 双层客户端状态模型与版本号增量同步协议

1. **双层状态隔离（对齐 `GLOSSARY.md` 面板共享语义）**：
   - **工作区共享数据缓存**（按规整 `workspaceRoot` 分桶）：`rev`（快照库单调版本号）、`etag`、任务列表与容器投影、检查链快照、通知事件；
   - **视图/会话私有状态**（按当前面板实例与 `conversationId` 隔离）：`follow | pinned` 模式、本地 `tabCwd`、当前打开页签/工单/地图、标签筛选、展开态与评论草稿；切仓时毫秒级切换目标工作区投影且绝不污染其他标签页，切回原工作区保留阅读位置与草稿。
2. **版本号/ETag 增量同步协议（顺应 `sidecar_sdk` 无原生 SSE）**：
   - **首屏与切仓**：调用 `POST /api/v1/snapshot.read` 取当前 `rev` 与首屏投影；每次切仓立即递增 `switchEpoch` 并 `abort()` 上一仓未完成请求，旧仓晚到回包一律丢弃，彻底杜绝切仓闪旧数据；
   - **增量轮询**：活跃可见时调用 `POST /api/v1/snapshot.changes`（携带 `{ cwd, sinceRev, etag }` 及头 `X-Sidecar-Background-Poll: 1`），无变化仅回极小 `{ ok: true, data: { unchanged: true, rev, etag } }`；变化行 ≤ `SNAPSHOT_CHANGES_MAX_ROWS`（200）且未发生整库重建时增量合并，否则自动退回整份重读；
   - **`0x0` 隐藏态停询与唤醒即刷**：统一可见性谓词定义为 `isPaneVisible() = !document.hidden && window.innerWidth > 0 && window.innerHeight > 0`（监听 `visibilitychange` 与 `ResizeObserver`）。不可见时立即暂停增量轮询并停止发送视野心跳（`POST /api/v1/snapshot.focus`）；恢复可见瞬间立即补发一次增量同步；
   - **写回执即时合入与重启自愈**：面板内写操作成功后立刻按回执 `rev` 更新投影；若请求遇网络断开或 5xx，顶栏显示轻量重连提示并退避探测 `GET /api/v1/health`，恢复后自动按当前 `activeCwd` 重新同步。

### 2.3 Antigravity 宿主原生交互规范（`window.sidecar.*`）

1. **工作区跟随**：首屏以 `Promise.race([window.sidecar.getWorkspaceUris(), 900ms])` 初始化并持久订阅 `onWorkspaceChange(uris)`；未固定时自动随当前对话切仓，手动切仓进入 `pinned` 后若切回与宿主相同目录自动恢复 `follow`。
2. **四类交互动作统一送达**：
   - 直发当前对话：`agent.sendMessage(text, conversationId)`；
   - 附为待发上下文：`ui.addArtifactComment(...)`，并接入 `ui.replaceArtifactComment(id, ...)` 与 `ui.onArtifactCommentRemoved(id)` 精细维护待发胶囊，避免重复堆叠；
   - 新开并行会话：`agent.startConversation(text)`（因宿主当前忽略 `title` 参数，消息首行自带清晰语义标题）；
   - 打开本地文件 / 外链：本地文件走 `ui.toggleAuxPane({ tabType: 'fileView', uri })`，外链走 `window.open(..., '_blank', 'noopener,noreferrer')`。
3. **动态标签标题**：调用 `ui.setTabTitle()` 按当前活跃项目名更新右侧面板标签标题（无项目时传 `null` 还原）。
4. **偏好存储与导出避坑**：不信任沙箱 `window.localStorage`，所有持久化偏好（`sendMode`、`locale`、`paneBarPos`、`autoInlineBar`）统一经 `POST /api/v1/prefs.get` / `prefs.set` 落盘至 `${PLUGIN_DATA}/ui-prefs.json`（与 `deck_status_bar` 实时共享）；日志导出等操作走服务端写盘 + 宿主打开目录/复制路径，不依赖被沙箱禁用的 `<a download>`。

### 2.4 视觉平滑继承与三层样式令牌架构

1. **三层 CSS 令牌**：
   - 宿主层：直接消费 Antigravity 注入的 20 个 CSS 变量（`--background`、`--foreground`、`--card`、`--border`、`--primary`、`--muted`、`--error`、`--font-family` 等）；
   - 语义层：保留 `--background` 亮度探针 + `MutationObserver`（监听 `document.documentElement[style]`）派生 `data-theme="light" | "dark"`，补齐宿主缺失的 `--ms-success`、`--ms-warning` 以及探索地图紫（`#c084fc`）与规格蓝（`#1D4ED8`）等中央身份色；
   - 根容器覆盖层：在 `#root` 层显式声明主字体与局部像素字体作用域，干净覆盖 `preload.js` 在 `DOMContentLoaded` 写给 `<body>` 的内联样式，严禁沿用旧版全局 `!important` 样式覆盖。
2. **窄侧栏响应、零抖动与快捷键礼让**：组件默认面向 `300px–480px` 窄侧栏排版；遵循 `GLOSSARY.md`「布局零抖动」纪律（测量相与变更相分离）；不拦截 `preload.js` 转发给宿主的全局修饰快捷键，仅在文本编辑态与模态框内阻断冒泡。

---

## 3. 考虑过的方案

- **继续使用单文件 3.2 MiB 内联 HTML**：不采用。无法按页签懒加载、构建慢、且与 Sidecar 原生静态文件服务背道而驰。
- **采用带内容哈希的 chunk 文件名（如 `app.[hash].js`）**：不采用。Windows 运行中 Sidecar 持目录锁导致热覆盖无法删旧文件，且内存中的精确路由表不会动态感知新文件名，会直接 404。
- **前端直连 Sidecar 自建独立端口做 SSE**：不采用。会撞上远程宿主转发网关与 `SafeContentFrame` / CSP 限制，不如走 `window.sidecar.fetch` 同源通路 + 版本号增量同步稳定。
- **引入 Redux / Zustand / Vite 等新构建与状态依赖**：不采用。仓库已有 React 19 与 `esbuild`，原生 `useSyncExternalStore` + `esbuild splitting` 零新增依赖、构建秒级完成。

---

## 4. 后果

- **解锁下游**：本 ADR 同步解除探索地图 `sidecar-refactor` 子票 `#07`（原生 Sidecar 面板壳层最小闭环原型）与 `#06`（四阶段迁移蓝图总成）的前置阻塞；同时使雾区中的「探索地图 V2 卡片墙原生拆分」与「Git 版本管理阶段四迁入」具备明确的前端承载框架，可以正式毕业拆票定版。
- **开发态与热更新体验显著改善**：前端改动经 `esbuild` 增量打包覆盖 `sidecars/deck_pane/web/` 后，无需重启 Antigravity，刷新面板即刻看到最新静态分包。
