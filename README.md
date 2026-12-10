# MattSkillsDeck for Antigravity

将 [mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2 的 **27 个工程与效率技能**、**多后端工单追踪引擎（GitHub / GitLab / Gitea / 本地 Markdown）**、**Git 版本管理工作台** 与 **原生模块化 Sidecar 可视化面板** 完整整合为 **Google Antigravity 原生插件**。

> 本仓库基于 [FeatherHunter/dsh-mattpocock-skills-deck](https://github.com/FeatherHunter/dsh-mattpocock-skills-deck) 完成全部四阶段 Sidecar 单核架构重构，彻底清零旧 DSH 壳层与客户端闭包。

---

## 核心能力

1. **双语技能体系（执行与阅读分离）**
   - `skills/`：27 个英文原版 `mattpocock/skills` v1.3.2，由 Antigravity 原生加载并供智能体直接执行，可通过 `npm run sync:matt` 与上游校验同步。
   - `skills-zh/`：完整中文译文，供面板「技能」页浏览、中英双语切换、H2/H3 目录跳转与 3 层 `/技能名` 交叉阅读栈查阅（不会向智能体重复注册）。
2. **唯一 Sidecar 守护进程 + 无状态薄 MCP 代理**
   - **唯一 Sidecar 守护进程（`sidecars/deck_pane/main.mjs`）**：通过 **Sidecar 装配点（`src/server/assembly.ts`）** 与 **原生宿主端口（`src/server/ports/`）** 统一承载基于 Node 24 内置 `node:sqlite` 的本地快照库、出站配额闸、四后端房间引擎（`github`、`gitlab`、`gitea`、`markdown`）以及 69 条强类型 `/api/v1/vc.*` Git 版本管理接口（含三段式预检签票写保护与 `${PLUGIN_DATA}/cache` 长任务通道）。
   - **薄 MCP 代理（`dist/mcp-server.mjs`，`< 350 KiB`）**：无状态声明 10 个工单工具（`deck_context`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_list`、`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`、`deck_issue_report`、`deck_work_route`）、本地直出 `suggest_next_steps`（`dist/ui-suggest.html`）以及对话内联快捷状态条 `deck_status_bar`（`dist/ui-status.html`），经 **Sidecar 内部 IPC 通道（`/ipc/v1/*`）** 与唯一 Sidecar 守护进程通信（4 秒退避自愈、写操作断连不盲目重发）。
3. **全 6 页签 100% 原生模块化 Sidecar 前端（兼容桌面端 `plugin://` 自定义协议）**
   - 右侧辅助面板（[MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/)）由 `sidecars/deck_pane/web/` 提供轻量入口页（`< 5 KiB`）与零内容哈希、零 `type="module"` 的经典 IIFE 多文件按需分包（`assets/app.js`、`assets/app.css` 及 6 个业务页签分包 `assets/chunks/tab-{board,map-v2,skills,checks,settings,vc}.js`）。
   - **六大原生页签全闭环**：
     - **任务板（`board`）**：列表与多维筛选、切仓草稿保留、详情评论改态、新建向导、标签配色抽屉，以及地图/规格卡片一键直跳卡片墙；
     - **探索地图 V2（`map-v2`）**：复用 7 份纯函数模型保障计数与画面张数 100% 一致、地图紫/规格蓝中央身份色、纯 CSS Grid 零抖动 60+ 子票大地图渲染；
     - **双语技能（`skills`）**：消费单一真源展示 27 项技能与重要度色点、固定 `/ask-matt` 推荐药丸、全高安全阅读器、中英双语切换、3 层 `/技能名` 交叉阅读栈与一键送达；
     - **环境检查（`checks`）**：四后端探测切换与检查链自检修复；
     - **配置与日志（`settings`）**：`${PLUGIN_DATA}/ui-prefs.json` 双端共享偏好、整机设置与动作模板编辑、诊断日志脱敏与导出；
     - **Git 版本管理（`vc`）**：首屏状态与非仓库克隆向导、改动暂存/Diff/提交、历史查询/备注/撤销、分支与远端同步、工作树与贮藏、冲突/变基/子模块/配置/诊断/维护，以及 400ms 后台轮询与 `0x0` 隐藏态停询长任务条。
4. **可扩展的多后端“房间”架构**
   - 已内置 `github`、`gitlab`、`gitea`、`markdown`（本地 Markdown）四个独立房间（`src/tracker/rooms/`），遵守严格的静态依赖图铁律（22 条全 `error` 规则）与房间物理隔离边界。

---

## 环境要求

- **Node.js >= 24.15**（使用内置 `node:sqlite`、同步 `module.registerHooks()` 与原生 TypeScript 类型剥离支持）
- 使用 GitHub / GitLab / Gitea 后端时需按各自引导配置对应 CLI（如 `gh`、`glab`、`tea`）
- 使用本地 Markdown 后端时零外部依赖，开箱即用

---

## 快速构建、安装与本地热更新

```bash
# 1. 安装依赖
npm install

# 2. 生成中央配置并执行纯 5 步 esbuild 构建（dist/ + sidecars/deck_pane/）
npm run build

# 3. 安装到本机 ~/.gemini/config/plugins/mattpocock-skills-deck
npm run install:local
```

### 本地开发热更新方式

修改 `src/web/` 源码后，直接执行：

```bash
npm run build && npm run install:local
```

随后**直接刷新 Antigravity 右侧 MattSkillsDeck 面板即可立即生效，无需重启 Antigravity**（若改动了后台 `src/server/` / `sidecars/deck_pane/main.mjs` 或增删了静态路由，则需重新启用插件或重启 Antigravity 一次）：
- 原生前端产物采用零内容哈希的稳定语义文件名，Sidecar 静态资源服务以文件修改时间与字节数（`mtimeMs + size`）缓存在内存，并统一附带 `Cache-Control: no-cache` 响应头；
- 在 Windows 下即使运行中的 Sidecar 进程持有目录句柄，`install:local` 也会就地安全覆写 `sidecars/deck_pane/web/` 静态分包文件并自动清理过时遗留文件，刷新面板即刻读取最新代码且零 `404`。

---

## 开发与两级验证命令

```bash
# 重新生成中央配置并构建全部产物（5 步纯 esbuild 管线，约 5 秒）
npm run build

# 全仓 19 份 tsconfig TypeScript 严格类型检查与覆盖率对账
npm run typecheck

# 静态依赖图与房间边界门禁（dependency-cruiser 22 条铁律）
npm run verify:deps

# 快链开发档（MCP 双进程、Gitea、阶段一至四端到端与零旧壳永久审计）
npm test

# 核心领域全量档（8 路并发运行 430 扇核心领域门禁 + 38 份支撑模块）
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
│   ├── shared/                         # 共享纯计算、api-contract 路由契约、time-config、version-control
│   ├── server/                         # 唯一 Sidecar 守护进程（ports / assembly / services / http）
│   ├── mcp/                            # 无状态薄 MCP 代理实现
│   ├── web/                            # 全 6 页签原生模块化前端（shell / state / api / features / inline / styles）
│   ├── tracker/                        # 多后端契约、探测、注册表与 rooms/{github,gitlab,gitea,markdown}
│   ├── workspace-snapshot/             # Node 24 node:sqlite 本地优先快照库
│   ├── refresh/                        # 出站闸、配额账本、视野模型与增量刷新
│   ├── deck/                           # 10 个 deck_* 工具与纯规则层
│   └── host/                           # 原生宿主端口去壳后的核心业务与 71 份 Git 版本控制执行层
├── dist/
│   ├── mcp-server.mjs                  # 无状态薄 MCP 代理打包产物（< 350 KiB）
│   ├── ui-status.html                  # 单文件自包含「快捷状态条」对话内联 MCP App
│   └── ui-suggest.html                 # 单文件自包含「下一步建议」对话内联 MCP App
└── sidecars/deck_pane/
    ├── sidecar.json                    # Antigravity Sidecar 清单
    ├── main.mjs                        # 唯一 Sidecar 守护进程打包产物
    └── web/                            # 原生模块化前端零哈希经典 IIFE 多文件分包（构建产物，不入库）
        ├── index.html                  # 轻量入口页（< 5 KiB，经典 <script src>，零 type="module"）
        └── assets/
            ├── app.js & app.css        # 主壳 IIFE（暴露 window.__MSD_RUNTIME__）与三层原生样式表
            └── chunks/                 # 6 个零哈希经典 IIFE 懒加载页签分包（tab-{board,map-v2,skills,checks,settings,vc}.js）
```
