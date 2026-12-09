# Antigravity Sidecar 运行时、SDK 能力边界与本地跨进程通道调研

- **调研日期**：2026-12-09
- **对应工单**：探索地图 `sidecar-refactor` 子票 01（`.scratch/sidecar-refactor/issues/01-调研-antigravity-sidecar-运行时-sdk-能力边界与本地跨进.md`）
- **调研范围**：Antigravity 原生 Sidecar 服务端 SDK（`sidecar_sdk`）、进程生命周期与热更新边界、薄 MCP 代理与唯一 Sidecar 守护进程的跨进程通信方案、以及前端 `window.sidecar.*` 与主题变量能力面。
- **验证环境**：Windows + Antigravity Desktop App（`language_server.exe` `hub-2.39.0`）+ Node.js `v24.18.0`。

---

## 一句话核心结论

Antigravity 原生 `sidecar_sdk` 是仅支持精确路径短请求/响应（无通配符、无 SSE/WebSocket 原生流）的单实例本机回环 HTTP 框架，在 Electron 桌面端由 `Antigravity.exe` 托管按 `restart_policy: "always"` 自动重启并动态分配端口；因此前端实时同步应采用「静态多文件精确路由分包 + 带版本号/ETag 的增量轮询（或短超时长轮询）+ `0x0` 隐藏态降频」，而薄 MCP 代理与唯一 Sidecar 核心的跨进程通道首选「Sidecar 额外绑定 `127.0.0.1:0` 独立 `node:http` 服务 + 256 位随机 Bearer 令牌 + `${PLUGIN_DATA}` 原子发现文件」。

---

## 一、服务端路由与实时推送能力（`sidecar_sdk` 一手源码核查）

> **核心出处**：
> - 本机 `sidecar_sdk` 源码：`C:\Users\mm-kzl\.gemini\antigravity\lib\node_modules\sidecar_sdk\index.mjs`（225 行）、`esm_resolver.js`、`register_loader.js`
> - 官方内置示例：`C:\Users\mm-kzl\.gemini\antigravity\builtin\plugins\swarm\sidecars\swarm_board\main.mjs`（1779 行）、`app.js`、`README.md`
> - 本仓现行实现：`d:\Code\mattpocock-skills-deck\src\antigravity\sidecar-server.ts`
> - 官方文档：`https://antigravity.google/docs/sidecars.md`

### 1.1 `SidecarApp` 的真实路由模型与能力边界

通过通读 `sidecar_sdk/index.mjs` 完整源码，可确认其本质是一个仅 225 行的薄 `node:http` 封装：

1. **监听地址与启动返回**：
   - `SidecarApp.run()` 固定绑定 `127.0.0.1` 与环境变量 `ANTIGRAVITY_SIDECAR_WEB_PORT` 指定的端口，返回 `Promise<http.Server>`（`index.mjs:26, 49, 206-211`）。
   - 宿主远程访问场景通过平台侧的 per-sidecar 网关鉴权后转发到该回环端口，Sidecar 自身绝不绑定可路由网卡（`index.mjs:22-26` 注释）。
2. **仅支持精确路径匹配，不支持通配符或路径参数**：
   - `app.page(path, handler)`：存入 `Map`，仅响应 `GET` 且用 `this.#pages.has(url.pathname)` 精确匹配；handler **不接收任何参数**（`index.mjs:111, 145-158`）。默认返回 `text/html`（路径以 `.js` 结尾返回 `application/javascript`），也可返回 `Response` 实例以覆盖 `status`、`contentType`、`headers`。`run()` 自动注册 `/preload.js`（`index.mjs:123`）。
   - `app.api(path, handler, method = 'POST')`：同样仅支持 `this.#apis.has(url.pathname)` 精确匹配；路径命中但 HTTP 方法不匹配时返回 `405 Method Not Allowed`（`index.mjs:114-119, 160-199`）。
   - **handler 入参受限**：`handler(data)` 仅收到合并后的普通对象 `data`（先取 `url.searchParams` 并剔除 `token` 键，再若有非空 `body` 则无条件 `JSON.parse(body)` 并 `Object.assign` 合并；`index.mjs:168-179`）。**原生 `req` / `res` 对象与 HTTP 请求头均不传给 handler**。
3. **静态多文件分包与自定义响应头：原生完全支持（需启动时逐路径注册）**：
   - `Response` 构造签名为 `new Response(body, { contentType = 'text/plain', status = 200, headers } = {})`（`index.mjs:28-35`）。
   - `app.api` 支持返回 `Response` 实例或任意带 `{ contentType, body }` 的对象，支持 `string` 或 `Buffer` 二进制体（如 PNG/SVG/字体），并完整透传自定义 `headers` 与 `status`（`index.mjs:180-186`）。
   - 官方内置 `swarm_board/main.mjs:25-33, 1629-1633, 1664-1693` 即以此方式将 `/styles.css`、`/hive.css`、`/app.js`、`/hive.js`、`/gif.js`、`/narrator_bootstrap.js` 逐条注册为 `GET` 路由，并对 `/api/frame` 图片二进制流附加 `Cache-Control: private, max-age=3600`。
4. **鉴权边界**：
   - `index.mjs:139, 218-224` 写明：`if (req.method !== 'GET' && !this.#validateToken(req, url))` 返回 `401`。
   - **所有 `GET` 路由不强制校验 `X-Sidecar-Token`**（保证浏览器加载 `<script>`、`<link>`、`<img>` 畅通）；所有非 `GET` 路由（如 `POST`）强制校验请求头 `X-Sidecar-Token` 或查询参数 `?token=` 是否等于 `ANTIGRAVITY_SIDECAR_UI_TOKEN`。
5. **隐藏坑点（必须规避）**：
   - **无法读取 `If-None-Match` 等请求头**：因不传递 `req.headers`，标准 HTTP `304` 协商不可用，需在 query 或 JSON body 中传递版本号/ETag 字段。
   - **非 JSON 请求体必炸**：`index.mjs:176-178` 对任意非空 `body` 强制 `JSON.parse(body)`，不支持表单或原始二进制上传。
   - **内置 `agentapi` 路由会同步阻塞事件循环**：`SidecarApp` 内置的 `/_sidecar/send-message`、`/_sidecar/new-conversation`、`/_sidecar/get-conversation-metadata` 底层使用同步 `execFileSync` 调用 `ANTIGRAVITY_AGENTAPI_EXE`（`index.mjs:87-108, 124-134`），调用期间会短暂阻塞 Sidecar 主线程。

### 1.2 实时推送能力评估：SSE / WebSocket vs 增量轮询 vs 短超时长轮询

| 机制 | `SidecarApp` 原生支持度 | 事实依据与工程评估 |
|---|---|---|
| **SSE (`text/event-stream`) / Chunked 流** | **不支持** | `index.mjs:179-188` 必须 `await handler(data)` 完整返回后一次性 `res.writeHead` + `res.end(respBody)`，不暴露 `res` 流，不支持 `ReadableStream` / `AsyncIterable`。 |
| **WebSocket** | **不支持** | `SidecarApp` 不暴露 `upgrade` 路由；虽然 `run()` 返回 `http.Server`，但绕过 SDK 自挂协议既依赖未公开行为，又无法穿过 Antigravity 远程宿主的 HTTP 转发网关（`index.mjs:22-25`）。 |
| **前端直连 Sidecar 自建独立端口做 SSE** | **不推荐** | 宿主 WebView/iframe 可能受 CSP、跨域隔离（`SafeContentFrame` / `blob:` 文档）及远程主机代理网关限制（见 `preload.js:11-13` 与 `swarm_board/app.js:101`），仅通过 `window.sidecar.fetch` 走宿主分配的同源网关才是跨本地/远程稳定通路。 |
| **带版本号 / ETag 的增量短轮询（`swarm_board` 官方范式）** | **原生完全支持（推荐基准）** | 官方 `swarm_board` 在 `GET /api/swarm?etag=...&since=...&known=...` 中使用内容摘要 `etag` + 游标增量返回（无变化仅回几十字节 `{ unchanged: true, etag }`），请求头携带 `X-Sidecar-Background-Poll: 1`，并在检测到隐藏态（`document.hidden \|\| window.innerWidth === 0 \|\| window.innerHeight === 0`）时自动降频或暂停（`swarm_board/main.mjs:1723-1767`、`app.js:360-516`）。 |
| **短超时异步长轮询（Long Polling）** | **兼容但需严格封顶** | 因 `handler(data)` 支持 `async`，可实现 `POST /api/sync/wait`（传入 `knownRev` 与 `timeoutMs`，SQLite 版本变更立即 resolve，否则 5–10 秒超时返回 `{ unchanged: true, rev }`）。**关键限制**：因拿不到 `req.on('close')`，客户端提前断开时无法即时取消挂起的 Promise，必须把单次等待严格封顶（如 ≤ 10 秒）并限制单会话最大挂起数，避免内存/句柄堆积。 |

### 1.3 `app.config` 与环境变量约定

- **强依赖环境变量**（缺任一 `new SidecarApp()` 直接抛出错误，`index.mjs:47-56`）：
  - `ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN`、`ANTIGRAVITY_SIDECAR_WEB_PORT`
- **宿主注入的可选环境变量**（来自 `index.mjs`、`swarm_board/main.mjs:171-197` 与 `sidecars.md:103`）：
  - `ANTIGRAVITY_SIDECAR_UI_TOKEN`：Web UI 非 GET 请求校验令牌。
  - `ANTIGRAVITY_PROJECT_ID`、`ANTIGRAVITY_CONVERSATION_ID`：通过 `app.config` 只读暴露。
  - `ANTIGRAVITY_AGENTAPI_EXE`：直接指向 `language_server.exe`，避免 Windows 上调 `agentapi.bat` 触发 `ENOENT` 或 shell 注入（`index.mjs:93-101`）。
  - `ANTIGRAVITY_SIDECAR_APP_DATA_DIR`：应用数据根目录（如 `C:\Users\<user>\.gemini\antigravity`）。
  - `ANTIGRAVITY_EXECUTABLE_DATA_DIR`：该 Sidecar 专属持久化数据目录 `<appData>/sidecar_data/<plugin>/<sidecar>/data`。
- **关键差异提醒（`PLUGIN_ROOT` / `PLUGIN_DATA`）**：
  - 官方 `https://antigravity.google/docs/build-plugins.md` 仅明确将 `PLUGIN_ROOT` 与 `PLUGIN_DATA` 注入插件 **MCP Server** 进程；Sidecar 进程不能假定这两个变量必有值，必须保留稳定回退推导：
    - `pluginRoot`：`process.env.PLUGIN_ROOT` → `path.resolve(__dirname, '../..')`（校验含 `plugin.json`）；
    - `dataDir`（`${PLUGIN_DATA}`）：`process.env.PLUGIN_DATA` → 若有 `ANTIGRAVITY_SIDECAR_APP_DATA_DIR` 则取 `<appData>/plugin_data/mattpocock-skills-deck` → 否则从 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 向上查找 `sidecar_data` 的父级目录作为 `<appData>`（参考 `swarm_board/main.mjs:183-193`，可补齐现行 `sidecar-server.ts:37-45` 漏掉 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 推导的小缺口）→ 最后回退 `~/.gemini/antigravity/plugin_data/mattpocock-skills-deck`。

---

## 二、进程生命周期与热更新行为

> **核心出处**：
> - 官方文档：`https://antigravity.google/docs/sidecars.md`、`https://antigravity.google/docs/plugins.md`
> - 内置技能：`C:\Users\mm-kzl\.gemini\antigravity\builtin\skills\ui-plugin-navigation\SKILL.md`、`plugin\SKILL.md`
> - 本机运行态实证：Windows `Win32_Process` 查询结果、本机日志 `C:\Users\mm-kzl\.gemini\antigravity\sidecar_data\mattpocock-skills-deck\deck_pane\logs\sidecar.log` 与 `swarm\swarm_board\logs\sidecar.log`
> - 本仓脚本：`d:\Code\mattpocock-skills-deck\scripts\install-plugin.mts`、`sidecars\deck_pane\sidecar.json`

### 2.1 `sidecar.json` 关键字段真实语义

| 字段 | 真实语义与来源依据 |
|---|---|
| `command` / `args` | 与 `builtin` 互斥（`sidecars.md:40-42`）。**重大实测事实**：在 Windows Antigravity Desktop App 中，当 `"command": "node"` 时，宿主**不会调用系统 `PATH` 里的 `node.exe`**，而是用内置的 **`Antigravity.exe`（Electron Node 运行时）** 启动，并自动拼接参数 `--import=file:///<appData>/lib/node_modules/sidecar_sdk/register_loader.js main.mjs`（实测本机 PID `35824` 与 `30144`；而 MCP Server PID `15628` 运行在系统 `node` v24.18.0 下）。 |
| 工作目录（`cwd`） | 宿主固定把 `sidecar.json` 所在目录（`~/.gemini/config/plugins/<plugin>/sidecars/<name>/`）作为进程当前工作目录（`sidecars.md:17`）。**实测坑点**：现行旧宿主若有相对 `process.cwd()` 写缓存的代码，会直接把 `.dsh-mattskillsdeck-cache` 写进插件安装目录 `sidecars/deck_pane/`（本机已实测确认该残留目录存在）。 |
| `restart_policy` | 支持 `always`（默认）、`on-failure`、`never`（`sidecars.md:43`）。长驻服务必须用 `always`；进程崩溃或退出后宿主会自动重启，并**重新分配一个全新的随机本地端口**（本机 `deck_pane/logs/sidecar.log` 实测连续三次启动端口依次为 `1894 → 2699 → 4920`）。 |
| `env` | 传给 Sidecar 进程的自定义环境变量表（`sidecars.md:45`）。官方内置 `swarm_board/sidecar.json:4-8` 证实支持 `${flag:<feature-flag>}` 宿主特性开关插值；但不保证展开 `${PLUGIN_DATA}`/`${PLUGIN_ROOT}`。 |
| `has_web_ui` 与 `ui_config` | `has_web_ui: true` 且 `ui_config.views` 包含 `entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE"` 时，才作为右侧辅助面板展示，并允许聊天中用 `[Label](sidecar://<plugin>/<sidecar>/<path>)` 胶囊开关该面板（`ui-plugin-navigation/SKILL.md:48-77`）。 |
| `agent_permissions` | 定时自动化场景用于声明 `workspace_uris` 与 `access_grants`（`sidecars.md:134-136`）；UI Sidecar 中通过 `allows_user_interactions: true/false` 声明是否允许触发交互式 Agent 调用（对比 `deck_pane/sidecar.json:8-10` 为 `true`，只读 `swarm_board/sidecar.json:13-15` 为 `false`）。 |

### 2.2 拉起、保活与多窗口实例拓扑

1. **全局单实例常驻（与本项目单核架构天然吻合）**：
   - 本机实测确认：在多对话、多项目环境下，`mattpocock-skills-deck/deck_pane` 全局仅运行 **1 个**常驻进程（PID `35824`，监听 `127.0.0.1:4920`），所有打开的对话和右侧面板标签共享该进程。
   - 宿主日志明确标记 `=== sidecar "mattpocock-skills-deck/deck_pane" runs unsandboxed ===`，标准输出/错误自动按时间戳追加到 `<appData>/sidecar_data/mattpocock-skills-deck/deck_pane/logs/sidecar.log`。
2. **启停与崩溃恢复边界**：
   - 插件内 Sidecar 的生命周期与插件整体启停绑定（`plugin/SKILL.md:10-11`），启用插件后由 Language Server 拉起并在应用运行期间保活（即使关闭全部侧栏面板，进程仍存活，见本机 4920 端口监听状态）。
   - 进程崩溃或退出后，在 `restart_policy: "always"` 下由宿主拉起新实例，期间存在约 **数百毫秒至数秒** 的不可用窗口（含进程启动与 SQLite/HostRuntime 初始化），且端口一定会变。

### 2.3 Windows 覆盖安装与热更新实测边界

结合 `scripts/install-plugin.mts:74-84` 实测经验与 Node.js ESM 模块加载机制：

1. **目录锁 vs 文件覆盖**：Windows 上运行中的 Sidecar 持有 `sidecars/deck_pane/` 的工作目录句柄，导致 `rmSync(dst, { recursive: true, force: true })` 触发 `EPERM` / `EBUSY`；忽略这两个错误码并执行 `cpSync(..., { recursive: true, force: true })` 可安全就地覆盖文件。
2. **前端静态文件热更新边界**：
   - 若 `main.mjs` 对静态文件采用**按 mtime 缓存读取**（而非启动时一次性读死在内存），覆盖静态文件后重新打开或刷新面板即可立刻生效。
   - **重要陷阱**：如果前端使用「带内容哈希的 chunk 文件名」（如 `app.8f3a12.js`），就地覆盖既不会自动删除旧文件，也不会更新已在内存中注册完毕的 `SidecarApp` 精确路由表——新 `index.html` 请求新哈希文件会直接 **404**！
   - **规避策略**：静态分包应采用**稳定文件名**（如 `/assets/app.js`、`/assets/styles.css`、`/assets/tab-map.js`）配合服务端根据文件 `mtime` 或构建清单动态刷新缓存、HTML 注入查询参数 `?v=<buildId>` 或 `Cache-Control: no-cache`；或者明确约定更新后触发 Sidecar 重启。
3. **后端 `main.mjs` 更新边界**：
   - ESM 模块在启动时已加载进内存，覆盖 `main.mjs` **不会**让运行中的旧 Sidecar 自动生效。
   - 用户可通过在 Customizations 页开关插件或重启 Antigravity 生效；另外，由于 `restart_policy: "always"`，未来若在 `main.mjs` 内写入启动时的 `pluginVersion` / 文件指纹，也可按需支持受控的自我退出（由宿主拉起新版，需配退避防死循环）。

---

## 三、跨进程通信：薄 MCP 代理 ↔ 唯一 Sidecar 守护进程

> **核心出处**：
> - Node.js 官方 `net` 模块文档（IPC 路径、Windows Named Pipe 与 Unix Domain Socket 规范）：`https://nodejs.org/api/net.html#identifying-paths-for-ipc-connections`
> - 本机 Node.js `v24.18.0` 实测结果（同进程双 `node:http` 共存、`127.0.0.1:0` Bearer `fetch`、Windows `\\.\pipe\...` `http.request({ socketPath })`、`process.kill(pid, 0)`）
> - 本仓 `mcp_config.json`、`hooks/sync-workspace.mjs`、`src/antigravity/mcp-server.ts`

### 3.1 与 `SidecarApp` 共存可行性及隔离必要性

- **共存实测**：在本机 Node `v24.18.0` 实测同一进程内同时启动两个 `node:http` 服务（分别模拟 `SidecarApp` 端口与 `127.0.0.1:0` IPC 端口），零冲突、稳定工作；单次携带 `Authorization: Bearer <token>` 的 `fetch` 完整往返（含冷连接建连）耗时 `29.91 ms`（复用 keep-alive 后常规在 1–3 ms 级）。
- **为何必须独立起 IPC 服务，而非复用 `SidecarApp` 端口**：
  1. **凭证隔离**：`ANTIGRAVITY_SIDECAR_UI_TOKEN` 是宿主签发给 WebView 的私有令牌，不应落盘暴露给其他进程。
  2. **协议隔离**：`SidecarApp` 强制 `JSON.parse(body)`、不传请求头、不支持流式与自定义状态/取消语义；独立 IPC `node:http` 服务可完全掌控超时、请求体大小上限、健康检查、协议版本与错误码。
  3. **攻击面隔离**：内部 IPC 路由（如 `/ipc/deck-exec`、`/ipc/health`）绝不暴露在 Web UI 的 `SidecarApp` 路由表上。

### 3.2 `127.0.0.1:0` 本地 HTTP vs Windows Named Pipe / Unix Domain Socket 跨平台对比

| 对比维度 | `127.0.0.1:0` 本地 `node:http` + Bearer Token | Windows Named Pipe (`\\.\pipe\...`) / Unix Domain Socket |
|---|---|---|
| **跨平台实现复杂度** | **一套代码通吃 Win / macOS / Linux**，无平台分支。 | **双轨割裂**：Windows 用 `\\.\pipe\<name>`（扁平内存命名空间，进程退出自动销毁），macOS/Linux 用文件路径（受 `sizeof(sockaddr_un.sun_path)` 限制：**macOS 103 字节、Linux 107 字节**，深层用户目录极易超长报错；见 Node.js `net` 文档）。 |
| **Node 24 客户端 API** | 原生 `fetch()` + `AbortSignal.timeout()` 开箱即用，零第三方依赖。 | 原生 `fetch()` **不支持 `socketPath`**，必须改用低层 `node:http.request({ socketPath })` 或引入 `undici` 自定义 Dispatcher（本机 Win Node 24 实测 `node:http.request({ socketPath })` 可通，耗时 `15.26 ms`，但代码繁琐且需处理 Windows 反斜杠转义）。 |
| **崩溃后残留与端口冲突** | OS 在进程退出瞬间自动回收端口；新进程绑 `:0` 获取全新临时端口，**永不发生地址占用冲突**。 | Unix 崩溃后 `.sock` 文件残留在磁盘导致新进程 `EADDRINUSE`，必须先探测存活再 `unlink`；Windows 若有未关闭客户端句柄可触发 `EBUSY` 或 ACL `EACCES`。 |
| **本地安全隔离** | 仅监听 `127.0.0.1`（绝不绑 `0.0.0.0`），不弹 Windows 防火墙；靠 **256 位随机 Bearer Token + 用户私有目录 `0600` 发现文件** 实现强鉴权（并校验 `Host` 头为 `127.0.0.1` / `localhost` 防止 DNS Rebinding）。 | Unix 可用文件/目录权限 `0600` 做内核级用户隔离；Windows Node 默认 `readableAll: false, writableAll: false`，但多实例切换/提权场景权限模型复杂，生产中通常仍需叠加密钥校验。 |
| **沙箱与网络策略** | 本机实测 MCP Server 与 Sidecar 均运行在宿主机 `unsandboxed` 环境，可自由访问 `127.0.0.1`。 | 不经 TCP/IP 栈，但受文件系统路径长度与权限模型牵制。 |

**结论**：综合跨平台一致性、崩溃零残留、Node 24 原生 `fetch()` 零依赖以及与 `SidecarApp` 一致的安全模型，**明确推荐使用 `127.0.0.1:0` 本地 `node:http` + 256 位随机 Bearer Token**。

### 3.3 发现文件（Discovery File）安全、并发与过期清理设计约束

1. **统一落盘位置**：固定写入 **`${PLUGIN_DATA}/sidecar-ipc.json`**（即 `<appData>/plugin_data/mattpocock-skills-deck/sidecar-ipc.json`），因为这是 MCP Server（`--data-dir=${PLUGIN_DATA}`）、Hooks（`process.env.PLUGIN_DATA`）与 Sidecar 三方唯一共享且可写的持久化目录。**严禁写入 Sidecar 安装目录或 `sidecar_data/.../data`**。
2. **文件结构**：
   ```json
   {
     "schemaVersion": 1,
     "pid": 35824,
     "instanceId": "uuid-v4",
     "startedAt": 1765270000000,
     "host": "127.0.0.1",
     "port": 12527,
     "token": "<64-hex-chars-256-bit>",
     "pluginVersion": "2.0.0"
   }
   ```
3. **令牌与权限安全**：
   - `token` 每次 Sidecar 启动用 `crypto.randomBytes(32).toString('hex')` 新生成；服务端使用 `crypto.timingSafeEqual` 比对 `Authorization: Bearer <token>`；任何日志严禁打印 `token`（严守项目日志红线）。
   - POSIX 写临时文件显式指定 `mode: 0o600`（父目录 `0o700`）；Windows 继承用户个人配置目录私有 ACL。
4. **原子写入与 Windows 并发读防冲突**：
   - Sidecar 启动并 `server.listen(0, '127.0.0.1')` 成功后，先写入同目录唯一临时文件 `sidecar-ipc.<pid>.<instanceId>.tmp`，再 `rename` 覆盖 `sidecar-ipc.json`。
   - Windows 上若 `rename` 撞上 MCP 进程瞬时读锁（`EPERM` / `EACCES`），做最多 3–5 次短间隔（20–50ms）重试，绝不直接截断覆盖原文件导致 MCP 读到半截 JSON。
5. **PID 存活探测 + 防 PID 复用的双保险校验**：
   - 本机 Node 24 实测 `process.kill(pid, 0)`：存活返回正常，不存在抛 `ESRCH`（权限不足抛 `EPERM`，视为仍可能存活）。
   - **仅靠 PID 不足以防 PID 复用**：MCP 代理读取发现文件后，若 `process.kill(pid, 0)` 抛 `ESRCH` 可直接判陈旧跳过建连；否则携带 `token` 请求 `GET /ipc/health`（短超时如 500–1000ms），并核验响应体中的 `instanceId` 与 `pid` 与发现文件完全一致。
   - **退出清理防误删新实例**：Sidecar 在收到 `SIGTERM`/`SIGINT` 优雅退出时，必须**先重新读取 `sidecar-ipc.json` 确认其中的 `instanceId === 自身 instanceId`** 才执行 `unlink`，防止旧实例晚退误删新重启实例的发现文件。
6. **启动竞争与重启容灾（供 05 票定版）**：
   - 当 MCP 代理发现文件不存在、健康检查失败或请求遇到 `ECONNREFUSED` / `ECONNRESET` 时，按指数退避短时重读发现文件并重试（如 100ms → 200ms → 400ms → 800ms，总上限 3–5 秒），覆盖 Sidecar 冷启动或 `restart_policy: "always"` 重启窗口；超过上限则诚实返回结构化错误（说明 Sidecar 未就绪或已禁用，引导用户在 Customizations 检查插件状态），绝不回退到进程内起第二套宿主引擎。

---

## 四、前端原生能力面（`window.sidecar.*` 与主题 CSS 变量）

> **核心出处**：
> - 本机 `sidecar_sdk` 前端桥接完整源码：`C:\Users\mm-kzl\.gemini\antigravity\lib\node_modules\sidecar_sdk\preload.js`（638 行）
> - 官方内置示例：`C:\Users\mm-kzl\.gemini\antigravity\builtin\plugins\swarm\sidecars\swarm_board\app.js`、`styles.css`、`index.html`
> - 本仓现行桥接：`d:\Code\mattpocock-skills-deck\src\antigravity\sidecar-bridge.ts`、`sidecar-app.tsx`

### 4.1 已验证可用的 `window.sidecar.*` 完整 API 清单

加载 `<script src="/preload.js"></script>` 后，`preload.js` 向全局挂载 `window.sidecar`（所有方法均经源码逐行核验）：

| API | 签名与参数形状 | 底层机制与关键事实 / 限制 |
|---|---|---|
| `conversationId` | `string \| null` | 优先取宿主注入 `window.__ANTIGRAVITY_SIDECAR_CONFIG__.conversationId`，回退 URL `?conversationId=`（`preload.js:32-35, 485`）。 |
| `fetch(url, options?)` | `(url: string, options?: RequestInit) => Promise<Response>` | 自动注入 `X-Sidecar-Token` 与 `Content-Type: application/json`。**注意**：`headers.set('Content-Type', 'application/json')` 会**强制覆盖**调用方传入的 `Content-Type`（`preload.js:423-430`）。 |
| `getWorkspaceUris()` | `() => Promise<string[]>` | 等待宿主首次 `workspace-change` 推送后返回当前对话的所有工作区 `file://` URI；脱离宿主打开时立即返回 `[]`（`preload.js:475-481`）。 |
| `onWorkspaceChange(fn)` | `(listener: (uris: string[]) => void) => () => void` | 订阅宿主无刷切仓推送；若首推已到达会立即经 `queueMicrotask` 触发一次；返回退订函数（`preload.js:496-511`）。 |
| `agent.sendMessage(msg, convId?)` | `(message: string, convId?: string) => Promise<any>` | 自动解析并附带 `projectId`，POST `/_sidecar/send-message`（`preload.js:515-527`）。 |
| `agent.startConversation(msg, title?)` | `(message: string, title?: string) => Promise<any>` | POST `/_sidecar/new-conversation`。**源码实测陷阱**：`preload.js:533` 虽传了 `title`，但服务端 `index.mjs:129-131` 只读取 `{ message, model, projectId }`，**`title` 当前被服务端忽略**，且默认 `model` 为 `'flash'`！ |
| `agent.getConversationMetadata(convId)` | `(conversationId: string) => Promise<any>` | POST `/_sidecar/get-conversation-metadata`（`preload.js:539-546`）。 |
| `ui.toggleAuxPane(req)` | `(request: { tabType: 'fileView', uri: string } \| Record<string, unknown>) => void` | `postMessage('toggle-aux-pane')` 单向通知；用于右侧栏直接打开本地文件预览（`preload.js:550-555`、`swarm_board/app.js:3055`）。 |
| `ui.toggleConversation(convId, opts?)` | `(conversationId: string, options?: Record<string, unknown>) => void` | `postMessage('toggle-conversation')` 单向通知；切换到指定对话（`preload.js:556-565`）。 |
| `ui.closeConversation()` | `() => void` | `postMessage('close-conversation')`；仅全页插件视图生效，aux_pane 中会被宿主忽略（`preload.js:569-571`）。 |
| `ui.addArtifactComment(payload)` | `({ id?, uri, comment, selection?, pageTitle?, sidecarViewLink?, fallbackConversationId? }) => void` | `postMessage('add-artifact-comment')`；向对话输入框附加待发送上下文胶囊（`preload.js:574-587`）。 |
| `ui.replaceArtifactComment(payload)` | `({ id, uri, comment, selection?, pageTitle?, sidecarViewLink? }) => void` | `postMessage('replace-artifact-comment')`；按 `id` 就地更新尚未删除/发送的待发评论胶囊（`preload.js:591-603`，旧 `sidecar-bridge.ts` 尚未利用，适合草稿实时更新）。 |
| `ui.onArtifactCommentRemoved(fn)` | `(listener: (id: string) => void) => () => void` | 订阅宿主发回的 `artifact-comment-removed`（评论被用户发送或删掉时回调 `id`），返回退订函数（`preload.js:103-116, 607-615`，旧 `sidecar-bridge.ts` 尚未利用）。 |
| `ui.setTabTitle(title)` | `(title: string \| null) => void` | `postMessage('set-tab-title')`；动态修改右侧面板标签标题（例如显示当前项目名或未读数），传 `null` 恢复默认标题（`preload.js:619-624`）。 |
| `auth.requestCredentialRefresh()` | `() => void` | `postMessage('request-credential-refresh')`；请求宿主触发凭证刷新 UI（无交互能力的宿主静默忽略，`preload.js:627-635`）。 |

此外，宿主还会注入两个只读引导全局变量供远程/沙箱帧兜底读取（`preload.js:15-38`、`swarm_board/app.js:96-101`）：
- `window.__ANTIGRAVITY_SIDECAR_CONFIG__`（含 `token`、`conversationId`、`remoteHost`）
- `window.__ANTIGRAVITY_SIDECAR_SEARCH__`（`SafeContentFrame` 的 `blob:` 页面中 `window.location.search` 为空时的 query 字符串）

### 4.2 宿主同步的主题 CSS 变量（20 个令牌）

宿主通过 `postMessage({ type: 'theme-change', payload: { cssVariables } })` 将令牌直接写入 `document.documentElement.style`（`preload.js:81-85`）。经 `swarm_board/app.js:2689-2698` 与 `styles.css:15-43` 核实，稳定可用的 20 个宿主变量为：

- **表面与容器**：`--background`、`--card`、`--secondary`、`--muted`、`--accent`
- **文字前景**：`--foreground`、`--card-foreground`、`--secondary-foreground`、`--muted-foreground`、`--accent-foreground`、`--placeholder`、`--code-foreground`
- **边框与强调**：`--border`、`--card-border`、`--primary`、`--primary-foreground`、`--error`、`--ring`
- **字体**：`--font-family`、`--editor-font-family`

### 4.3 已知前端运行时限制与隐式行为（实证坑点）

1. **无显式 `light`/`dark` 事件，无状态色令牌**：宿主不会发送主题模式枚举，前端需探针计算 `--background` 相对亮度并用 `MutationObserver` 监听 `document.documentElement` 的 `style` 属性变化；同时宿主不提供 `--success`/`--warning`，需按浅/深色自备（`swarm_board/styles.css:31-33`、`sidecar-bridge.ts:103-124`）。
2. **`preload.js` 会向 `<body>` 写入内联样式**：`DOMContentLoaded` 时会直接设置 `document.body.style.fontFamily = '-apple-system, ...'` 等内联属性（`preload.js:124-139`），前端若要使用 `--font-family` 或像素字体需在应用根容器（如 `#root`）或更高优先级规则中覆盖（`swarm_board/styles.css:958`）。
3. **快捷键自动转发**：`preload.js:141-419` 会将非文本编辑态的修饰键组合（如 `Cmd/Ctrl+B`）转发给宿主并按宿主键位表 `preventDefault()`；前端设计面板快捷键时应避开宿主全局快捷键或在需要独占时显式 `e.preventDefault()`。
4. **隐藏/预热 iframe 的 `0x0` 陷阱**：Antigravity 关闭或预热右侧面板时，iframe 会隐藏为 `0x0` 尺寸而 **`document.hidden` 仍为 `false`**（`swarm_board/app.js:360-363`）。轮询降频与布局测量必须同时判定 `document.hidden || window.innerWidth === 0 || window.innerHeight === 0`。
5. **沙箱存储与下载限制**：宿主 iframe 内 `localStorage`/`sessionStorage` 可能不可用或抛异常（`swarm_board/app.js:2700-2713`），所有重要用户偏好必须经 `/api/storage` 落盘到 `${PLUGIN_DATA}/ui-prefs.json`；且宿主 iframe 省略了 `allow-downloads`，仅保留 `allow-popups`，无法直接依赖 `<a download>` 导出文件（`swarm_board/app.js:2356`）。
6. **`agent.sendMessage` 的预热开销**：非远程宿主环境下，`preload.js:473` 会在页面加载时立即异步发一次 `POST /_sidecar/get-conversation-metadata` 以预热 `projectId`（触发一次后端同步 `execFileSync`）。

---

## 五、对后续决策票与原型票（03 / 05 / 07）的关键约束输入

### 给 03 票（原生 Sidecar 前端工程架构与实时通信协议）
1. **分包路由必须精确且文件名稳定**：因 `SidecarApp` 不支持通配符且 Windows 热覆盖不清理旧哈希文件，推荐采用「固定语义文件名分包（如 `/index.html`、`/assets/app.js`、`/assets/app.css` 及按页签拆分的 chunk）+ 启动时自动扫描目录精确注册 `GET` 路由 + URL `?v=<buildId>` 或 `Cache-Control: no-cache`」。
2. **实时同步优先采用版本号/ETag 增量轮询（可选配短超时 ≤ 10s 长轮询）**：不可假设 `SidecarApp` 支持 SSE/WebSocket；请求必须携带 `X-Sidecar-Background-Poll: 1`，并实现 `document.hidden || innerWidth === 0 || innerHeight === 0` 隐藏降频/唤醒即刷机制。
3. **充分利用 `preload.js` 新能力**：除现有的工作区推送与发消息外，可纳入 `ui.setTabTitle()`（展示当前仓库名/状态）、`ui.replaceArtifactComment()` + `ui.onArtifactCommentRemoved()`（精细管理待发上下文胶囊）；并留意 `agent.startConversation` 忽略 `title` 参数与默认 `flash` 模型的现状。
4. **样式与存储纪律**：消费宿主 20 个 CSS 变量并自备浅/深色语义状态色；在 `#root` 层显式声明字体覆盖 `preload.js` 的 `body` 内联字体；用户偏好统一走 `/api/storage` 而非信任 `window.localStorage`。

### 给 05 票（Sidecar 唯一核心进程拓扑与薄 MCP 代理协议定版）
1. **双进程运行时差异硬约束**：Sidecar 在 Windows Desktop 端运行于 `Antigravity.exe`（Electron Node 运行时），而 MCP Server 运行于系统 `node`（Node 24）。核心共享代码（尤其 `node:sqlite` 与原生模块）必须验证在 `Antigravity.exe` 内置 Node 运行时中行为一致。
2. **明确消除工作目录污染**：宿主以 `sidecars/deck_pane/` 为 Sidecar 的 `cwd`，架构规范必须明令禁止任何代码基于相对 `process.cwd()` 落盘缓存或日志，所有持久化状态（SQLite、偏好、发现文件、缓存）显式落入 `${PLUGIN_DATA}`（兼容 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 向上回溯推导）。
3. **IPC 通道定型**：采用 Sidecar 独立 `127.0.0.1:0` `node:http` 服务 + 256 位随机 Bearer Token + `${PLUGIN_DATA}/sidecar-ipc.json` 原子发现文件（`0600` + `tmp → rename` 退避重试）；健康判定采用「`process.kill(pid, 0)` 快速剪枝 + `/ipc/health` 核验 `instanceId`/`pid`」；退出时校验 `instanceId` 匹配再删文件。
4. **重启容灾与诚实报错**：Sidecar 重启端口必变且有短时断档，薄 MCP 代理每次失败须重读 `sidecar-ipc.json` 并执行短时退避重试（总上限 3–5 秒），超时诚实报错，绝不回退起第二套引擎。

### 给 07 票（原生 Sidecar 面板壳层与切仓、主题、推送最小闭环原型）
1. **多文件分包实测项**：重点验证按精确路径注册的独立 HTML + CSS + ESM JS chunk（含动态 `import()` 按页签懒加载）在 `aux_pane` 中的加载耗时、以及 Windows 就地覆盖（`cpSync`）后刷新面板是否即刻热生效。
2. **`0x0` 隐藏态与切仓竞态实测项**：验证隐藏面板（`0x0`）切到其他历史项目再展开时，`onWorkspaceChange()` 与轮询唤醒是否零闪烁、无旧项目残留数据闪现。
3. **Sidecar 重启重连实测项**：手工杀掉 `deck_pane` 进程触发 `restart_policy: "always"` 重启换端口，验证前端心跳重连恢复（及薄 MCP 代理短时重试恢复）的完整闭环。
