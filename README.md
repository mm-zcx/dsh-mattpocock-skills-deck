# MattSkillsDeck for Antigravity

将 [mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2 的 **27 个工程与效率技能**、**多后端工单追踪引擎（GitHub / GitLab / Gitea / 本地 Markdown）** 与 **原生 Sidecar 可视化任务面板** 完整整合为 **Google Antigravity 原生插件**。

> 本仓库基于 [FeatherHunter/dsh-mattpocock-skills-deck](https://github.com/FeatherHunter/dsh-mattpocock-skills-deck) 演进为单核架构的 Antigravity 原生插件工程。

---

## 核心能力

1. **双语技能体系（执行与阅读分离）**
   - `skills/`：27 个英文原版 `mattpocock/skills` v1.3.2，由 Antigravity 原生加载并供智能体直接执行，便于通过 `npm run sync:matt` 与上游保持同步。
   - `skills-zh/`：完整中文译文，供面板「技能」页浏览与中英文对照学习（不会向智能体重复注册）。
2. **唯一 Sidecar 守护进程 + 无状态薄 MCP 代理**
   - **唯一 Sidecar 守护进程（`sidecars/deck_pane/main.mjs`）**：通过 **Sidecar 装配点（`src/server/assembly.ts`）** 与 **原生宿主端口（`src/server/ports/`）** 统一承载基于 Node 24 内置 `node:sqlite` 的本地快照库、出站配额闸与四后端房间引擎（`github`、`gitlab`、`gitea`、`markdown`）。
   - **薄 MCP 代理（`dist/mcp-server.mjs`）**：无状态声明 10 个工单工具（`deck_context`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_list`、`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`、`deck_issue_report`、`deck_work_route`）、本地直出 `suggest_next_steps`（`dist/ui-suggest.html`）以及对话内联快捷状态条 `deck_status_bar`（`dist/ui-status.html`），经 **Sidecar 内部 IPC 通道（`/ipc/v1/*`）** 与 Sidecar 通信。
3. **原生模块化 Sidecar 前端（阶段二上线，含 `/legacy` 过渡入口）**
   - 右侧辅助面板（[MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/)）默认由 `sidecars/deck_pane/web/` 提供轻量入口页（`< 5 KiB`）与零内容哈希的确定性多文件分包（`assets/app.js`、`assets/app.css` 与按页签懒加载分包 `assets/chunks/tab-{board,checks,settings}.js`）。
   - 阶段二原生落地核心三大主干（任务板与标签配色、多后端选择与环境检查、共享偏好/动作模板/诊断日志），支持切仓防串台、零宽高隐藏态停询、三层 CSS 主题令牌，并与对话流内联快捷状态条实时共享 `${PLUGIN_DATA}/ui-prefs.json`。
   - 尚未迁入原生模块化的「探索地图 V2」「双语技能」「Git 版本管理」页签在过渡期提供清晰的引导视图，并保留 **`/legacy`** 路由（服务经典单文件页 `sidecars/deck_pane/index.html`）一键往返使用全部既有功能，直至阶段三、四完成清零。
4. **可扩展的多后端“房间”架构**
   - 已内置 `github`、`gitlab`、`gitea`、`markdown`（本地 Markdown）四个独立房间（`src/tracker/rooms/`），遵守严格的静态依赖图铁律与房间物理隔离边界。

---

## 环境要求

- **Node.js >= 24.15**（使用内置 `node:sqlite` 与原生 TypeScript 类型剥离支持）
- 使用 GitHub / GitLab / Gitea 后端时需按各自引导配置对应 CLI（如 `gh`、`glab`、`tea`）
- 使用本地 Markdown 后端时零外部依赖，开箱即用

---

## 快速构建、安装与本地热更新

```bash
# 1. 安装依赖
npm install

# 2. 生成中央配置并构建全量单核产物与原生前端分包
npm run build

# 3. 安装到本机 ~/.gemini/config/plugins/mattpocock-skills-deck
npm run install:local
```

### 本地开发热更新方式

修改 `src/web/` 或任意后端源码后，直接执行：

```bash
npm run build && npm run install:local
```

随后**直接刷新 Antigravity 右侧 MattSkillsDeck 面板即可立即生效，无需重启 Antigravity**：
- 原生前端产物采用零内容哈希的稳定语义文件名，Sidecar 静态资源服务以文件修改时间与字节数（`mtimeMs + size`）缓存在内存，并统一附带 `Cache-Control: no-cache` 响应头；
- 在 Windows 下即使运行中的 Sidecar 进程持有目录句柄，`install:local` 也会就地安全覆写 `sidecars/deck_pane/web/` 静态分包文件，下次刷新面板即刻读取最新代码且零 `404`。

---

## 开发与验证命令

```bash
# 重新生成双轨配置并构建全部产物（dist/ + sidecars/deck_pane/）
npm run build

# 全仓 TypeScript 严格类型检查与配置真源一致性对账
npm run typecheck

# 静态依赖图与房间边界门禁（dependency-cruiser）
npm run verify:deps

# 运行快链测试（MCP 双进程、Gitea、阶段一单核与阶段二前端全量三接缝门禁）
npm test

# 运行全量核心领域保留门禁
npm run verify:domain

# 校验上游 mattpocock/skills 英文技能一致性
npm run sync:matt
```

---

## 目录结构

```text
├── plugin.json                         # Antigravity 插件清单
├── mcp_config.json                     # 薄 MCP Stdio 服务配置
├── hooks.json & hooks/                 # Antigravity 会话与工作区同步钩子
├── rules/AGENTS.md                     # 插件常驻规则（引导使用 deck_* 工具与标签状态机）
├── config/                             # 中央配置 YAML 真源（copy / prompts / languages / 时间参数）
├── skills/                             # 27 个英文原版技能（Antigravity 执行）
├── skills-zh/                          # 27 个中文译文技能（面板阅读与对照）
├── src/
│   ├── shared/api-contract/            # Web/IPC 精确路由、响应信封与错误码唯一契约真源
│   ├── server/                         # 唯一 Sidecar 守护进程（ports / assembly / services / http）
│   ├── mcp/                            # 无状态薄 MCP 代理实现
│   ├── web/                            # 阶段二原生模块化 Sidecar 前端（shell / state / api / features / inline / styles）
│   ├── tracker/                        # 多后端契约、探测、注册表与 rooms/{github,gitlab,gitea,markdown}
│   ├── workspace-snapshot/             # Node 24 node:sqlite 本地优先快照库
│   ├── refresh/                        # 出站闸、配额账本、视野模型与增量刷新
│   ├── deck/                           # 10 个 deck_* 工具与纯规则层
│   ├── host/                           # 原生宿主端口去壳后的核心业务与阶段四待迁 Git 模块
│   └── client/ & src/antigravity/      # 阶段二 /legacy 经典旧壳过渡支撑（阶段四清零）
├── dist/
│   ├── mcp-server.mjs                  # 无状态薄 MCP 代理打包产物（< 350 KiB）
│   ├── ui-status.html                  # 单文件自包含「快捷状态条」对话内联 MCP App
│   └── ui-suggest.html                 # 单文件自包含「下一步建议」对话内联 MCP App
└── sidecars/deck_pane/
    ├── sidecar.json                    # Antigravity Sidecar 清单
    ├── main.mjs                        # 唯一 Sidecar 守护进程打包产物
    ├── index.html                      # 阶段二 /legacy 经典旧壳过渡回退页（构建产物，不入库）
    └── web/                            # 原生模块化前端稳定语义多文件分包（构建产物，不入库）
        ├── index.html                  # 轻量入口页（< 5 KiB，引用 ?v=<buildId>）
        └── assets/
            ├── app.js & app.css        # 主应用分包与三层原生样式表
            └── chunks/                 # 零哈希懒加载页签分包（tab-*.js）与确定性共享分包（shared-*.js）
```
