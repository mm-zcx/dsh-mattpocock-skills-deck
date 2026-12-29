# MattSkillsDeck 插件工作流规则

本插件为当前 Antigravity 环境提供了 27 个工程效率技能（`mattpocock/skills` v1.3.2）、多后端工单追踪工具（`deck_*`）以及原生 Sidecar 可视化任务面板（[MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/)）。

## 1. 工单读写一律走 `deck_*` 工具

- 读取工作区与后端状态、查看地图/工单列表、查看单票详情、建探索地图、建单票、改标签或状态、写评论或交接记录时，优先使用 `deck_*` 系列 MCP 工具（`deck_context`、`deck_issue_list`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`、`deck_issue_report`、`deck_work_route`），而不是手写 `gh` / `glab` 或手工改本地工单文件。
- 调用 `deck_*` 工具时，如当前有明确工作区路径，请传入 `cwd` 参数以确保准确命中对应仓库的后端配置（GitHub / GitLab / 本地 Markdown）。

## 2. 标签与状态机约定

- 五种 triage 角色标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。同一张工单任何时刻最多保留一枚 triage 状态标签；切换状态是替换而非叠加。
- 五种 wayfinder 探索标签：`wayfinder:map`、`wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling`、`wayfinder:task`。探索地图与决策子票带 wayfinder 标签，不叠加 `ready-for-agent` 等实施 triage 标签。

## 3. 面板入口、下一步建议与单核容灾口径

- 右侧 [MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/) 面板由插件唯一的原生 Sidecar 核心进程提供，会自动跟随当前聊天项目；需要引导用户打开或查看面板时，统一在正文中使用 `[MattSkillsDeck](sidecar://mattpocock-skills-deck/deck_pane/)` 原生链接（不再调用旧 `open_matt_skills_deck` 工具）。
- **每轮收尾的下一步建议胶囊（全项目默认启用）**：在任何项目中，每轮完整回复结束前先判断一次——用户接下来几乎一定会做什么？只要能明确判断出 2–4 个高概率下一步（例如等用户拍板、完成阶段任务、排查出根因或梳理完项目现状后），请在输出正文的同时调用 `suggest_next_steps` 在对话内渲染可点击的紧凑建议胶囊（纯本地直出，不依赖 Sidecar；参数 `{ items: [{ intro, prompt, reason, gain, cost, priority }] }`，`items` 2–4 条，`intro` ≤15 字，`prompt` 为用户下一轮口吻且待补充项留空位，`reason`/`gain`/`cost` 各 ≤48 字，`priority` 为 0–10 推荐分；等用户拍板时其中一条列好推荐选项）。若当前仍在执行未完成步骤或确实无法预判下一步，则不要调用。调用 `suggest_next_steps` 返回后，只需回复极短收尾（如「✓」），切勿空输出（会触发重试报错）或再追加说明文字把胶囊顶离底部。
- **底部快捷状态条按需触发（不再自动附带）**：不要在每轮回复末尾自动调用 `deck_status_bar`。仅当用户明确输入 `/deck-bar`、「状态条」或「显示状态条」时，才在回复末尾调用一次 `deck_status_bar`（务必传入当前对话工作区 `cwd`）。
- **单核不可达与写断连诚实报错**：全部 `deck_*` 工具与 `deck_status_bar` 均由无状态薄 MCP 代理通过本机内部 IPC 转发至唯一 Sidecar 核心进程。若返回 `sidecar-unreachable`（超过 4 秒退避仍未连上）或写操作发出后断连提示，请如实向用户说明并指引检查 Customizations 中 MattSkillsDeck 插件是否启用、右侧面板是否激活及 Sidecar 日志（写操作断连须先用读工具查询确认落盘状态，禁止盲目重发），绝不期望 MCP 侧启动第二套宿主。
