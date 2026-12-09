# MattSkillsDeck for Antigravity

将 [mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2 的 **27 个工程与效率技能**、**多后端工单追踪引擎（GitHub / GitLab / 本地 Markdown）** 与 **可视化任务面板** 完整整合为 **Google Antigravity 原生插件**。

> 本仓库基于 [FeatherHunter/dsh-mattpocock-skills-deck](https://github.com/FeatherHunter/dsh-mattpocock-skills-deck) 彻底改造为纯 Antigravity 插件工程。

---

## 核心能力

1. **双语技能体系（执行与阅读分离）**
   - `skills/`：27 个英文原版 `mattpocock/skills` v1.3.2，由 Antigravity 原生加载并供智能体直接执行，便于通过 `npm run sync:matt` 与上游保持同步。
   - `skills-zh/`：完整中文译文，专供面板「技能」页浏览与中英文对照学习（不会向智能体重复注册）。
2. **完整 `deck_*` 工具链 + 下一步建议气泡（单进程 MCP Server）**
   - 提供全部 10 个工单追踪工具：`deck_context`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_list`、`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`、`deck_issue_report`、`deck_work_route`。
   - 提供 `suggest_next_steps` 工具及对话内联建议气泡（`ui://matt-skills-deck/suggest.html`），每轮收尾自动渲染 2–4 条带理由/优缺点/推荐分的快捷建议。
   - 底层与界面共用同一份基于 Node 24 内置 `node:sqlite` 的本地快照库、出站配额闸与多后端房间引擎。
3. **Antigravity 原生 MCP App 任务面板（侧栏 + 全页）**
   - 通过 `open_matt_skills_deck` 同时注册右侧辅助面板（`aux_pane`）与左侧边栏全页视图（`global`）。
   - 完整保留任务板列表、探索地图 V2 像素卡片墙、单票详情与评论、新建需求向导、双语技能面板、多后端切换与环境自检、Git 版本管理（改动/历史/分支/工作树/贮藏/冲突）、标签调色板、底部胶囊状态栏与工作路线。
   - 点击任务按钮支持**直发当前对话**、**附为待编辑上下文胶囊**、以及**新开并行 Antigravity 会话并发处理多张 Issue**。
4. **可扩展的多后端“房间”架构**
   - 已内置 `github`、`markdown`（本地 Markdown）、`gitlab` 三个独立房间（`src/tracker/rooms/`）。
   - 保留严格的契约与房间隔离边界，后续扩展 **Gitea**、**云效** 等后端只需新增对应房间并注册即可自动接通全部 MCP 工具、SQLite 快照库与面板界面。

---

## 环境要求

- **Node.js >= 24.15**（使用内置 `node:sqlite` 与原生 TypeScript 支持）
- 使用 GitHub 后端时需本机安装并登录 `gh` CLI（`gh auth login`）
- 使用本地 Markdown 后端时零外部依赖，开箱即用

---

## 快速构建与安装到本机 Antigravity

```bash
# 1. 安装依赖
npm install

# 2. 构建 MCP Server 与单文件 MCP App 界面产物（dist/）
npm run build

# 3. 一键安装到本机 ~/.gemini/config/plugins/mattpocock-skills-deck
npm run install:local
```

安装完成后无需重启 Antigravity：
- 在 Antigravity **Customizations（自定义）** 中即可看到 `MattSkillsDeck` 插件与 27 个内置技能；
- 在对话右侧辅助面板点击 `+` 选择 **MattSkillsDeck**，或从左侧边栏直接打开全页视图，也可以在对话里直接让智能体「打开 MattSkillsDeck 任务面板」。

---

## 开发与验证命令

```bash
# 重新生成中央配置并构建全部产物（dist/mcp-server.mjs, dist/ui-deck.html, dist/ui-suggest.html）
npm run build

# 运行 Antigravity MCP 端到端集成测试（涵盖本地 Markdown 全周期、GitHub/Git 仓库查询、双语技能读取与建议气泡）
npm test

# 同步上游 mattpocock/skills 英文技能（写入 skills/，不影响 skills-zh/）
npm run sync:matt
```

---

## 目录结构

```text
├── plugin.json                    # Antigravity 插件清单
├── mcp_config.json                # MCP Stdio 服务配置
├── rules/AGENTS.md                # 插件常驻规则（引导使用 deck_* 工具与标签状态机）
├── skills/                        # 27 个英文原版技能（Antigravity 执行）
├── skills-zh/                     # 27 个中文译文技能（面板阅读与对照）
├── src/
│   ├── antigravity/               # 纯 Antigravity 适配层（Node 宿主、MCP Server、MCP App 桥接与壳）
│   ├── host/                      # 宿主业务与 Git 版本管理模块
│   ├── tracker/                   # 多后端契约、探测、注册表与 rooms/{github,gitlab,markdown}
│   ├── workspace-snapshot/        # Node 24 node:sqlite 本地优先快照库
│   ├── refresh/                   # 出站闸、配额账本、视野模型与增量刷新
│   ├── deck/                      # 10 个 deck_* 工具与 suggest_next_steps 核心实现
│   └── client/                    # 完整 React 19 任务面板与样式
└── dist/                          # 构建产物（mcp-server.mjs / ui-deck.html / ui-suggest.html）
```
