# MattSkillsDeck Antigravity 插件改造实施计划

> **For agentic workers:** 按任务逐项落地，每完成一个可独立验证的模块后运行对应验证并提交中文 commit。

**Goal:** 将仓库彻底重构为原生 Google Antigravity 插件（含 27 个英文执行技能 + 27 个中文阅读译文、单进程 Node 24 MCP Server 暴露全部 `deck_*` 与 `suggest_next_steps` 工具、原生 MCP App 侧栏/全页主面板与对话内联建议气泡），并重点打通 GitHub 与本地 Markdown 双后端（保持 `src/tracker/rooms/` 可扩展以支持后续接入 Gitea 与云效）。

**Architecture:** 复用原有 `src/host`、`src/tracker`、`src/workspace-snapshot`、`src/refresh`、`src/deck`、`src/shared` 与 `src/client` 业务和视图代码；新增 `src/antigravity/` 适配层提供纯 Node 24 宿主上下文、MCP Stdio 服务、以及基于 `@modelcontextprotocol/ext-apps` 的单文件 HTML MCP App 宿主桥接。

**Tech Stack:** Node.js >= 24.15（内置 `node:sqlite`）、TypeScript、esbuild、React 19、`@modelcontextprotocol/sdk`、`@modelcontextprotocol/ext-apps`、`zod`、`yaml`、`dsh-log`。

## Global Constraints

- MCP Stdio 通信独占 `stdout`，服务端所有日志与告警必须输出到 `stderr` 或日志文件。
- 根目录 `skills/` 仅放英文原版 27 个技能供 Antigravity 执行；`skills-zh/` 放中文译文供面板读取，不重复注册给智能体。
- 单文件 MCP App HTML 必须完全内联（无外部 CDN），满足 `default-src 'none'` CSP 且严格小于 10 MiB。
- 保持 `src/tracker/rooms/` 房间物理隔离，不引入 Antigravity 耦合，便于后续扩展 Gitea 与云效后端。
- 所有 `git commit` 使用中文完整句说明改动与原因，每次提交前检查 `git status`。

---

### Task 1: 清理 DSH 外壳、迁移双语技能并配置 Antigravity 插件清单与依赖

**Files:**
- Move: `package/bundled-skills/` → `skills/`, `package/bundled-skills-zh/` → `skills-zh/`
- Remove: `package/`, root `.scratch-*`, `tmp-*.py`, `tmp-*.png`, `notion-intro.html`
- Create: `plugin.json`, `mcp_config.json`, `assets/logo.svg`, `rules/AGENTS.md`
- Modify: `package.json`, `src/host/skillDoc.ts`, `src/host/skillProbe.ts`, `src/host/updateFromPackage.ts`, `src/host/rpcChannel.ts`, `scripts/sync-matt-skills.mts`

- [ ] **Step 1:** 迁移 `package/bundled-skills` → `skills`、`package/bundled-skills-zh` → `skills-zh`，清理 `package/` DSH 外壳和根目录临时文件。
- [ ] **Step 2:** 创建 `plugin.json`、`mcp_config.json`、`assets/logo.svg`、`rules/AGENTS.md`。
- [ ] **Step 3:** 更新 `package.json`（移除 DSH 专属包与配置，加入 `@modelcontextprotocol/sdk`、`@modelcontextprotocol/ext-apps`、`zod`、更新 scripts），运行 `npm install` 验证安装成功。
- [ ] **Step 4:** 更新 `src/host/skillDoc.ts`（优先识别 `${PLUGIN_ROOT}/skills` 并配对同级 `skills-zh`）、`src/host/skillProbe.ts`（增加插件自带 `skills/` 探测路径）、`src/host/updateFromPackage.ts`（改为无 DSH 依赖的纯本地状态实现）、`src/host/rpcChannel.ts`（支持把 `handlers` 暴露给同进程 Antigravity 宿主且读取根 `plugin.json` 版本号）、`scripts/sync-matt-skills.mts`（同步目标改指 `skills/`）。
- [ ] **Step 5:** 提交 Task 1 改动。

### Task 2: 实现纯 Node 24 宿主运行时与工作区解析器

**Files:**
- Create: `src/antigravity/node-ctx.ts`
- Create: `src/antigravity/workspace-resolver.ts`
- Create: `src/antigravity/host-runtime.ts`

- [ ] **Step 1:** 实现 `src/antigravity/node-ctx.ts`：纯 Node 24 的 `subprocess`（`spawn` + `resolveExecutable` + `collected.stdout/stderr.readFrom`）、`timer`（返回取消函数）、`fs`（全量 `readText`/`writeText`/`appendText`/`rename`/`unlink`/`sizeOf`/`stat`/`lstat`/`listDir`/`mkdir`/`exists`/`resolve`/`processPath`）、`logger`（定向到 `stderr`）、`connection`（截获 `handlers` 表）。
- [ ] **Step 2:** 实现 `src/antigravity/workspace-resolver.ts`：管理 MCP `roots/list`、当前活动工作区、历史工作区持久化（`${PLUGIN_DATA}/workspaces.json`）与 `resolveCwd(explicitCwd?)`。
- [ ] **Step 3:** 实现 `src/antigravity/host-runtime.ts`：引导 `src/host/index.ts`，等待 `handlers` 就绪，暴露 `callHost(method, args)` 与 `execDeckTool(tool, args, session)`。

### Task 3: 实现单进程 Antigravity MCP Server

**Files:**
- Create: `src/antigravity/mcp-server.ts`

- [ ] **Step 1:** 实现 `src/antigravity/mcp-server.ts`：初始化 `stdout` 保护、解析 `--data-dir` / `--plugin-root`，创建 `@modelcontextprotocol/sdk` `Server`（声明 `tools` + `resources` 能力，监听 `roots/list_changed`）。
- [ ] **Step 2:** 注册 10 个 `deck_*` 模型工具（直接复用 `src/deck/tools/*.ts` 定义并注入可选 `cwd`）+ `suggest_next_steps`（绑定 `ui://matt-skills-deck/suggest.html`）+ `open_matt_skills_deck`（绑定 `ui://matt-skills-deck/app.html` 及 `aux_pane` + `global` entrypoints）。
- [ ] **Step 3:** 注册仅界面可见（`visibility: ["app"]`）的 `deck_ui_rpc`、`deck_ui_storage`、`deck_ui_workspaces` 三个工具。
- [ ] **Step 4:** 注册两个 MCP App 资源（`ui://matt-skills-deck/app.html`、`ui://matt-skills-deck/suggest.html`，MIME `text/html;profile=mcp-app`，支持环境变量热加载路径覆盖）。

### Task 4: 实现 Antigravity MCP App 客户端桥接、主面板壳与内联建议气泡

**Files:**
- Create: `src/antigravity/ui-bridge.ts`
- Create: `src/antigravity/deck-app.tsx`
- Create: `src/antigravity/suggest-app.tsx`

- [ ] **Step 1:** 实现 `src/antigravity/ui-bridge.ts`：初始化 `@modelcontextprotocol/ext-apps` `App`、同步 Antigravity 主题与 CSS 变量、封装 `host.call` → `deck_ui_rpc`、`localStorage` 内存+服务端持久化垫片、发送消息/附上下文/并发新会话/打开链接与侧栏文件视图，以及虚拟 `slots`/`sessions`/`workspaces` 捕获原三大组件。
- [ ] **Step 2:** 实现 `src/antigravity/deck-app.tsx`：挂载顶部工作区切换与发送模式栏、主区域 `DeckSidebarTab` / `SettingsPage` 切换以及底部可折叠 `StatusBar` 胶囊。
- [ ] **Step 3:** 实现 `src/antigravity/suggest-app.tsx`：渲染内联下一步建议胶囊列表，支持悬停/展开查看理由/优缺点/推荐分、一键发送或附为上下文。

### Task 5: 构建管线、安装脚本与文档更新

**Files:**
- Create: `scripts/build-antigravity.mts`
- Create: `scripts/install-plugin.mts`
- Modify: `README.md`

- [ ] **Step 1:** 编写 `scripts/build-antigravity.mts`：运行配置生成器、用 esbuild（带 `.js`→`.ts` 解析插件）打包 `dist/mcp-server.mjs`，复用 `src/client/index.ts` 的叶子拼接顺序与轻量 Antigravity 桩打包单文件 `dist/ui-deck.html` 和 `dist/ui-suggest.html`，并校验体积 < 10 MiB。
- [ ] **Step 2:** 编写 `scripts/install-plugin.mts`：把插件完整安装到 `~/.gemini/config/plugins/mattpocock-skills-deck`。
- [ ] **Step 3:** 更新 `README.md` 介绍 Antigravity 插件的安装、能力与双语技能机制。

### Task 6: 端到端自动化验证与 Antigravity 真机装载验收

**Files:**
- Create: `tests/antigravity-mcp.test.mts`

- [ ] **Step 1:** 编写 `tests/antigravity-mcp.test.mts`，通过真实 Stdio 客户端拉起 `dist/mcp-server.mjs`，逐项验证协议握手、工具清单、UI 资源 MIME 与体积、本地 Markdown 后端完整工单周期、GitHub/Git 仓库查询、`skill.readDoc` 中英双语返回与 `suggest_next_steps`。
- [ ] **Step 2:** 运行 `npm run build` 与 `npm test`，确保全部绿灯通过。
- [ ] **Step 3:** 运行 `npm run install:local` 安装到本地 `~/.gemini/config/plugins/mattpocock-skills-deck`，调用 Antigravity Language Server `GetAllPlugins` 核验插件、27 个英文技能、规则和 MCP 服务加载就绪。
- [ ] **Step 4:** 提交并推送全部改动到 `origin`（`mm-zcx/dsh-mattpocock-skills-deck`）。
