# MattSkillsDeck 原生 Antigravity 插件改造设计规格

> 生效日期：2026-12-09  
> 目标仓库：`https://github.com/mm-zcx/dsh-mattpocock-skills-deck`（基于 `FeatherHunter/dsh-mattpocock-skills-deck` 改造）

## 1. 背景与目标

原项目 `dsh-mattpocock-skills-deck` 是面向 DSH（DeepSeek Harness）构建的工程效率插件，围绕 `mattpocock/skills` v1.3.2 提供了 27 个技能、多后端工单追踪（GitHub / GitLab / 本地 Markdown）、本地 SQLite 快照库、环境检查链、Git 版本管理以及完整的 React 交互面板。

本次改造的目标是将仓库彻底重构为**原生 Google Antigravity 插件工程**，让 Antigravity 完整支持整套工作流与对应的交互界面：

1. **双语技能架构**：插件根 `skills/` 注册英文原版 27 个技能供 Antigravity 智能体直接调用（保持与上游 `mattpocock/skills` 同步便利）；同级 `skills-zh/` 保留完整中文译文供面板“技能页”展示与中英对照阅读。
2. **原生 MCP 工具链**：通过单进程 Node 24 Stdio MCP 服务，暴露全部 10 个 `deck_*` 工具、`suggest_next_steps` 以及界面入口工具，底层与界面共享同一份 SQLite 快照库、配额账本与多后端引擎。
3. **原生 MCP App 交互界面**：复用原版完整 React 面板与状态栏组件，通过 Antigravity MCP App（`ui://` 资源）直接嵌入右侧辅助面板（`aux_pane`）与左侧边栏全页视图（`global`），并为 `suggest_next_steps` 提供聊天内联可点击建议气泡。
4. **纯 Antigravity 工程化**：清理 DSH 专属运行时壳层与打包配置（Cordis 补丁、DSH 更新器、根目录临时调试文件等），提供简洁的构建脚本与一键本机安装脚本。
5. **后端可扩展性保留**：完整保留 `src/tracker/rooms/` 后端房间隔离架构与注册表，本次重点验证 **GitHub** 与 **本地 Markdown** 后端，同时保持契约与房间边界清晰，便于后续无缝新增 **Gitea** 与 **云效（Yunxiao）** 后端房间。

---

## 2. 目录与插件结构

改造后仓库本身即为可构建的 Antigravity 插件源码工程，构建后直接包含全部 Antigravity 运行所需文件，并可通过安装脚本链接或部署到 `~/.gemini/config/plugins/mattpocock-skills-deck/`：

```text
.
├── plugin.json                     # Antigravity 插件清单（name/displayName/logo/suggestedPrompts 等）
├── mcp_config.json                 # MCP Stdio 配置（node ${PLUGIN_ROOT}/dist/mcp-server.mjs）
├── rules/
│   └── AGENTS.md                   # 常驻插件规则：使用 deck_* 工具、标签状态机、工作流指引
├── assets/
│   └── logo.svg                    # 插件图标（128x128 透明底高对比度 SVG）
├── skills/                         # 27 个英文原版技能（Antigravity 直接加载执行，便于同步上游）
│   └── <skill-name>/SKILL.md
├── skills-zh/                      # 27 个中文译文技能（仅由 skill.readDoc 读取供 UI 展示与阅读）
│   └── <skill-name>/SKILL.md
├── config/                         # 保留中央配置（语言、提示词模板、超时与 TTL）
├── src/
│   ├── antigravity/                # 新增：Antigravity 适配层（职责清晰、单向依赖核心模块）
│   │   ├── node-ctx.ts             # 纯 Node 24 宿主上下文（subprocess/timer/fs/logger/handlerMap）
│   │   ├── workspace-resolver.ts   # MCP roots + 环境变量 + 记忆工作区路径解析
│   │   ├── host-runtime.ts         # 引导原有 src/host 业务与 wf.* 处理器表、deck 工具执行器
│   │   ├── mcp-server.ts           # MCP Stdio Server 入口（工具、UI 资源、app-only RPC 与存储）
│   │   ├── ui-bridge.ts            # 客户端 @modelcontextprotocol/ext-apps 桥接与 host/storage/slots 垫片
│   │   ├── deck-app.tsx            # 主面板容器（挂载 Dock、可折叠 StatusBar、SettingsPage 与工作区切换器）
│   │   └── suggest-app.tsx         # suggest_next_steps 聊天内联建议气泡 MCP App
│   ├── host/                       # 复用：原有宿主业务模块（仅适配路径发现与去 DSH 更新壳）
│   ├── tracker/                    # 复用：契约、探测、内核、注册表与 rooms/{github,gitlab,markdown}
│   ├── workspace-snapshot/         # 复用：Node 24 内置 node:sqlite 本地快照库与投影引擎
│   ├── refresh/                    # 复用：出站闸、配额账本、视野模型、增量刷新与工作路线
│   ├── deck/                       # 复用：10 个 deck_* 工具 + suggest_next_steps 核心逻辑
│   ├── shared/                     # 复用：配置、标签配色、时间参数、UI 契约与版本管理模型
│   └── client/                     # 复用：原版 React 19 面板、卡片、详情、技能、检查与 Git 版本管理视图
├── scripts/
│   ├── build-antigravity.mts       # 统一构建：配置生成 + esbuild 打包服务端与单文件 MCP App HTML
│   ├── install-plugin.mts          # 一键将构建产物安装/同步到 ~/.gemini/config/plugins/mattpocock-skills-deck
│   ├── generate-*.mts              # 复用：config/ YAML 派生脚本
│   └── sync-matt-skills.mts        # 复用并更新目标目录为根目录 skills/
├── tests/
│   └── antigravity-mcp.test.mts    # 新增：Antigravity MCP Server 与 UI 资源端到端集成测试
└── dist/                           # 构建产物（gitignore 或按需随构建产出）
    ├── mcp-server.mjs              # Node 24 ESM 服务端产物
    ├── ui-deck.html                # 自包含单文件主面板 HTML（MIME: text/html;profile=mcp-app）
    └── ui-suggest.html             # 自包含单文件建议气泡 HTML（MIME: text/html;profile=mcp-app）
```

### 清理清单（纯 Antigravity 改造）
移除以下仅服务 DSH 平台或历史调试遗留的文件：
- `package/cordis.patch.yml`、`package/package.json`、`package/package-lock.json`（技能目录迁移至根目录 `skills/` 与 `skills-zh/` 后删除 `package/` 外壳）
- 根目录临时遗留文件（`.scratch-*`、`tmp-*.py`、`tmp-*.png`、`notion-intro.html`）
- `package.json` 中 DSH 专属字段（`dsh`、`dsh-plugin-update`、`@deepseek-ai/dsh-tools`、`dsh-featherhunter-plugin-base`）替换为 Antigravity MCP SDK 依赖（`@modelcontextprotocol/sdk`、`@modelcontextprotocol/ext-apps`、`zod`）
- 界面中 DSH 专属升级卡片（`dsh-plugin-update` / `dsh-featherhunter-plugin-base`）在客户端适配层提供干净空实现，不再加载外部 DSH 依赖。

---

## 3. 核心架构与数据流

### 3.1 服务端：纯 Node 24 宿主 + 单进程 MCP Server

1. **纯 Node 宿主上下文（`src/antigravity/node-ctx.ts`）**：
   - `subprocess.spawn(cmd, args, opts)`：基于 `node:child_process.spawn` 实现，提供 `terminate()`、`done` Promise 与 `collected.{stdout,stderr}.readFrom(offset)`，精确匹配原 `src/host/platformChannel.ts` 与 `src/host/versionControl.ts` 所消费的接口。
   - `timer`：封装 `setTimeout` / `setInterval` 并返回可调用的撤销函数（符合 `HostTimerService` 契约）。
   - `fs`：封装 `node:fs/promises` 与 `node:fs` 读写方法。
   - `connection`：不再注册 HTTP 路由，而是直接把 `src/host/index.ts` 注册的全部 65+ 个 `wf.*` / `skill.readDoc` 处理器收集到内存 `Map<string, Handler>` 中，由 MCP Server 同进程直接分发。
   - 数据目录：优先使用启动参数 `--data-dir=${PLUGIN_DATA}`（缺省回退 `~/.mattpocock-skills-deck`），用于存放本地 SQLite 快照库、偏好配置与日志文件。
   - **Stdio 安全硬约束**：MCP Stdio 协议独占 `process.stdout`，服务端初始化时将宿主内的 `console.log` / 诊断输出重定向至 `process.stderr` 或日志文件，确保绝不向 `stdout` 写入非 JSON-RPC 字节。

2. **MCP 工具面（`src/antigravity/mcp-server.ts`）**：
   - **模型可见工单工具（10 个 `deck_*`）**：
     `deck_context`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_list`、`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`、`deck_issue_report`、`deck_work_route`。
     - 每个工具的参数 Schema 复用 `src/deck/tools/*.ts` 原定义，并补充可选字段 `cwd?: string`（工作区路径）。
     - 执行时按顺序解析工作区路径：`args.cwd` → 当前活动工作区（由 UI 或 MCP `roots/list` 同步）→ MCP `roots/list` 首项 → 进程工作目录。
     - 调用原生 `wf.deckExec`（走同一套 SQLite 快照库、刷新闸与后端房间），返回清晰文本结果与结构化状态。
   - **下一步建议工具（`suggest_next_steps`）**：
     - 复用 `src/deck/tools/suggest-next-steps.ts` 的校验与钳制逻辑。
     - 工具 `_meta` 声明 `{ ui: { resourceUri: "ui://matt-skills-deck/suggest.html" } }`。
     - 返回 `content`（给模型确认回执）与 `structuredContent`（包含通过校验的 `items` 列表），由 Antigravity 在对话中自动内联渲染为可点击建议气泡。
   - **主面板入口工具（`open_matt_skills_deck`）**：
     - 全部参数可选（满足 Antigravity entrypoint 以 `{}` 调用的硬规则），可传 `{ cwd?, tab?, issueNumber? }` 允许智能体主动打开或切到指定页签/工单。
     - 工具 `_meta` 声明：
       ```json
       {
         "ui": { "resourceUri": "ui://matt-skills-deck/app.html" },
         "com.google.antigravity/ui": {
           "entrypoints": [
             { "type": "aux_pane", "title": "MattSkillsDeck" },
             { "type": "global", "title": "MattSkillsDeck" }
           ]
         }
       }
       ```
     - 返回初始工作区信息、MCP roots 列表、插件版本与当前上下文摘要（体积远小于 1 MiB 上限）。
   - **仅界面可见工具（`_meta: { ui: { visibility: ["app"] } }`）**：
     - `deck_ui_rpc`：接收 `{ method: string, args?: Record<string, unknown> }`，直接调用宿主 `handlers.get(method)`（支持全部 65+ `wf.*` 与 `skill.readDoc` 方法），返回原始业务 JSON。
     - `deck_ui_storage`：接收 `{ op: "load" | "set" | "remove", key?: string, value?: string }`，将面板前端偏好（语言、筛选条件、默认折叠态、面板发送模式等）持久化到 `${PLUGIN_DATA}/ui-prefs.json`。
     - `deck_ui_workspaces`：列举/切换当前工作区（合并 Antigravity MCP `roots/list`、历史最近工作区与用户通过目录选择器添加的工作区）。

3. **MCP UI 资源**：
   - `ui://matt-skills-deck/app.html`（MIME：`text/html;profile=mcp-app`，`_meta.ui.prefersBorder: false`）：读取 `dist/ui-deck.html`（支持通过环境变量 `DECK_UI_HTML_PATH` 覆盖以加速本地开发迭代）。
   - `ui://matt-skills-deck/suggest.html`（MIME：`text/html;profile=mcp-app`，`_meta.ui.prefersBorder: false`）：读取 `dist/ui-suggest.html`。

### 3.2 客户端：Antigravity MCP App 桥接与原版面板复原

1. **客户端宿主垫片（`src/antigravity/ui-bridge.ts`）**：
   - 使用官方 `@modelcontextprotocol/ext-apps` 的 `App` 类完成 `ui/initialize` 握手，在 `connect()` 之前注册 `ontoolinput`、`ontoolresult`、`onhostcontextchanged`。
   - **RPC 桥**：提供 `host.call(method, args)`，去掉 `wf.` 前缀后经 `app.callServerTool({ name: 'deck_ui_rpc', arguments: { method, args } })` 调用服务端，自动解包 `structuredContent` 返回给原 React 组件。
   - **样式与主题同步**：使用 `applyDocumentTheme` 与 `applyHostStyleVariables` 实时跟随 Antigravity 浅色/深色主题与 `--color-*` / `--font-sans` 变量，并把原版 `styles.insert(cssText)` 统一挂载进 `<style>` 标签，保证像素卡片墙、标签色、Git 版本管理页的视觉风格完整保留。
   - **指令发送与多会话并发**：
     - 注入到当前对话（`inputActions.setDraft` / `inject`）：检查 `app.getHostCapabilities()`：
       - 若支持 `message`（侧栏 `aux_pane` 或对话内联视图）：根据用户偏好（默认**直接发送到当前对话** `app.sendMessage`，可在顶部或设置切换为**附为上下文胶囊** `app.updateModelContext`，便于先修改再发送）执行；
       - 若无会话能力（`global` 全页视图）：自动复制到剪贴板并弹出清晰提示，或在支持新建会话时提示切换。
     - 在新会话打开（`openTextInNewSession`，用于多 Issue 并发执行）：调用 `app.sendMessage` 并附带 `_meta: { "com.google.antigravity/message": { target: "new" } }`，在同项目下启动新的并行 Antigravity 会话。
   - **链接与本地文件打开**：
     - `http://` / `https://` 链接通过 `app.openLink({ url })` 打开；
     - 本地 Markdown 工单和工作区文件通过 `app.request({ method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri } })` 直接在 Antigravity 侧栏打开文件（遇到 `-32601` 或 `isError` 时友好降级提示路径）。
   - **本地存储垫片**：在挂载 React 前先用 `deck_ui_storage(op: "load")` 预加载持久化键值到内存代理，拦截 `localStorage` 读写并异步写回服务端，确保视图重载后偏好不丢失。
   - **虚拟槽位与会话上下文**：提供轻量 `slots`、`sidebarRightTabs`、`sessions`、`workspaces` 垫片，捕获原 `panelAssembly.ts` 注册的三大组件：`DeckSidebarTab`、`StatusBar`、`SettingsPage`。

2. **主面板容器（`src/antigravity/deck-app.tsx`）**：
   - 顶部紧凑工作区栏：展示当前工作区（自动绑定 Antigravity 当前项目，也支持多项目下拉切换或添加目录）、**动作触发模式切换**（直发 / 附为上下文）、**设置入口按钮**（切入/退出 `SettingsPage`）。
   - 中央主区域：完整渲染 `DeckSidebarTab`（任务板列表、探索地图 V2 像素卡片墙、单票详情、新建需求、技能列表与双语详情弹窗、环境检查与多后端切换、Git 版本管理、标签调色板、通知中心）。
   - 底部可折叠栏：渲染原版 `StatusBar` 胶囊（可接任务/Bug/待分流计数、WorkRoute 工作路线、快捷刷新与新建需求）。

3. **内联建议气泡（`src/antigravity/suggest-app.tsx`）**：
   - 接收 `suggest_next_steps` 的 `structuredContent.items`（按推荐分 `priority` 降序）。
   - 展示简洁胶囊按钮（`intro`），悬停或展开展示三段卡片（理由 / 优点 / 缺点 + 推荐分）。
   - 点击主按钮通过 `app.sendMessage` 发送该条 `prompt`；点击次按钮通过 `app.updateModelContext` 将其附为待编辑上下文（当提示词包含待填占位如 `【在此填写…】` 时默认优先推荐附为上下文或复制）。

### 3.3 双语技能与文档读取约定

- 根目录 `skills/` 存放英文原版 27 个技能（来自原 `package/bundled-skills/`），Antigravity 按原生插件规范自动发现并供智能体调用。
- 根目录 `skills-zh/` 存放中文译文 27 个技能（来自原 `package/bundled-skills-zh/`），Antigravity 插件加载器只扫描 `skills/`，不会重复注册中文技能。
- 更新 `src/host/skillDoc.ts` 与 `src/host/skillProbe.ts` 的候选路径解析：优先定位 `${PLUGIN_ROOT}/skills`（并自动配对同级 `${PLUGIN_ROOT}/skills-zh`），使面板里的“环境检查 -> 技能探测”与“技能详情 -> 中英文原文阅读”全部命中本插件自带目录，且与后续同步上游脚本 `scripts/sync-matt-skills.mts` 保持一致。

### 3.4 后续扩展 Gitea 与云效后端的架构保障

- 完整保留 `src/tracker/contract/`、`src/tracker/registry/` 与 `src/tracker/rooms/` 的“房间”物理隔离边界，不把任何 Antigravity 逻辑混入 `tracker/`。
- 后续接入 Gitea 与云效时，只需按 `src/tracker/rooms/` 规范新增 `src/tracker/rooms/gitea/` 与 `src/tracker/rooms/yunxiao/` 并在 `src/tracker/registry/builtins.ts` 注册即可，MCP 工具层、SQLite 快照库与 MCP App 前端界面均自动生效，无需修改 Antigravity 适配层。

---

## 4. 错误处理与安全约束

1. **结构化不崩溃**：所有 MCP 工具与 `deck_ui_rpc` 调用均以 `try/catch` 兜底，返回清晰的中文错误信息，永不导致 MCP Server 进程未捕获异常退出。
2. **CSP 合规与体积控制**：主面板与建议气泡均编译为单文件内联 HTML，零外网脚本/字体依赖；构建脚本自动检查产出文件大小，超过 8 MiB 即告警、超过 9.5 MiB 即失败（留足 Antigravity 10 MiB 上限余量）。
3. **敏感信息保护**：日志沿用原白名单脱敏纪律，不记录 GitHub/GitLab Token 或凭证原文。
4. **能力降级**：UI 严格依据 `app.getHostCapabilities()` 控制交互能力，在不支持对话消息的全局视图中显式降级并给用户明确反馈。

---

## 5. 验证与验收计划

1. **构建验证**：`npm run build` 零错误产出 `dist/mcp-server.mjs`、`dist/ui-deck.html`、`dist/ui-suggest.html`，且单文件 HTML 体积与 `SKILL.md` 清单校验通过。
2. **MCP 协议与双后端自动化测试（`tests/antigravity-mcp.test.mts`）**：
   - 通过真实子进程 Stdio 连接 `dist/mcp-server.mjs`，验证 `initialize`、`tools/list`（含全部 10 个 `deck_*`、`suggest_next_steps`、`open_matt_skills_deck`、`deck_ui_rpc`、`deck_ui_storage`、`deck_ui_workspaces`）与 `resources/read`（MIME 与内容非空）。
   - **本地 Markdown 后端端到端**：在临时工作区初始化 Markdown 后端，测试建探索地图、建子票、列表查询、`wf.snapshot`、`wf.chain`、`deck_issue_get`、`deck_issue_patch`。
   - **GitHub 后端与 Git 版本管理端到端**：在当前仓库验证 `deck_context`、`wf.chain`、`wf.gitFirstScreen` / `wf.gitStatus`、`skill.readDoc`（验证中英双语同时返回）。
   - **`suggest_next_steps` 测试**：验证 2–4 条建议校验、排序、截断与 `structuredContent` 输出。
3. **Antigravity 真机插件装载验证**：
   - 运行一键安装脚本安装到 `~/.gemini/config/plugins/mattpocock-skills-deck`。
   - 查询 Antigravity Language Server `GetAllPlugins` 确认插件处于启用状态、27 个英文技能、规则文件 `rules/AGENTS.md` 与 MCP 服务全部被发现。
   - 核验无同名插件冲突、MCP 服务连接成功且 `open_matt_skills_deck` 出现在侧栏 `+` 菜单与左侧边栏。
