# MattSkillsDeck 插件工作流规则

本插件为当前 Antigravity 环境提供了 27 个工程效率技能（`mattpocock/skills` v1.3.2）、多后端工单追踪工具（`deck_*`）以及可视化任务面板（`open_matt_skills_deck`）。

## 1. 工单读写一律走 `deck_*` 工具

- 读取工作区与后端状态、查看地图/工单列表、查看单票详情、建探索地图、建单票、改标签或状态、写评论或交接记录时，优先使用 `deck_*` 系列 MCP 工具（`deck_context`、`deck_issue_list`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`、`deck_issue_report`、`deck_work_route`），而不是手写 `gh` / `glab` 或手工改本地工单文件。
- 调用 `deck_*` 工具时，如当前有明确工作区路径，请传入 `cwd` 参数以确保准确命中对应仓库的后端配置（GitHub / GitLab / 本地 Markdown）。

## 2. 标签与状态机约定

- 五种 triage 角色标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。同一张工单任何时刻最多保留一枚 triage 状态标签；切换状态是替换而非叠加。
- 五种 wayfinder 探索标签：`wayfinder:map`、`wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling`、`wayfinder:task`。探索地图与决策子票带 wayfinder 标签，不叠加 `ready-for-agent` 等实施 triage 标签。

## 3. 面板入口、快捷状态条与下一步建议

- 右侧 `MattSkillsDeck` 辅助面板由插件内置的原生 Sidecar 提供，会自动跟随当前聊天项目；当用户需要在左侧全局全页打开或切换视图时，可调用 `open_matt_skills_deck`。
- 当用户输入 `/deck-bar`、「状态条」或「显示状态条」，或者本轮收到 `[MattSkillsDeck]` 自动附带提示时，请调用 `deck_status_bar`（务必传入当前对话工作区 `cwd`）在回复末尾渲染超薄胶囊快捷状态条，便于用户在中间聊天框紧贴输入框上方直接点击可接 / 故障 / 诊断 / 沉淀 / 交接 / 环境。
- 在复杂多步协作中，当一轮回复结束且能明确判断用户最可能采取的 2–4 个下一步动作时，可调用 `suggest_next_steps` 在对话内渲染可点击的建议气泡；若当前仍在执行未完成的步骤，则不要调用。
