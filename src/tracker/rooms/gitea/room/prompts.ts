/**
 * src/tracker/rooms/gitea/room/prompts.ts —— Gitea 房间交给契约注入、修复指引与体检的提示文案。
 *
 * 与 GitLab / GitHub 房对齐词条键结构，其中 `teaInstallFix` 与 `cliInstall`、`teaLoginFix` 与
 * `cliLogin` 各自共享同一份单源文案，保证检查页修复按钮与首开引导链注入的文本完全一致。
 */

const teaInstallCopy = {
  zh: '请为 DSH 确认或安装官方 Gitea CLI（tea）：\n1. 先检查：在终端执行 `tea version`；若已输出版本号，直接汇报已装版本，不要重复安装（如 DSH 提示找不到，请把 `tea` 所在目录加入 PATH 后重启宿主，因为宿主只在启动时读 PATH）；\n2. 未安装时，请按 Gitea 官方 `tea` 文档（https://gitea.com/gitea/tea）对应你系统的指引安装；打不开页面时如实说明，不要凭记忆编造安装命令；\n3. 装完后请用户点「重查」。',
  en: 'Check or install the official Gitea CLI (tea) for DSH:\n1. Check first: run `tea version` in a terminal; if a version is printed, report it and do not reinstall (if DSH still reports it missing, add the `tea` directory to PATH and restart the host, as PATH is read only at startup);\n2. If not installed, follow the official `tea` guide (https://gitea.com/gitea/tea) for your OS; if the page cannot be opened, say so plainly and do not invent commands;\n3. After installing, ask the user to re-check.',
}

const teaLoginCopy = {
  zh: '请完成 Gitea（tea）登录认证，任选一种方式即可：\n1. 交互式登录（推荐）：在终端运行 `tea login add`，按提示填写 Gitea 实例地址（如 `https://gitea.com` 或自建实例 `http://192.168.2.31`）与个人访问令牌（Access Token）；\n2. 环境变量方式：配置 `TEA_HOST`（实例地址）与 `TEA_TOKEN`（Access Token）；\n完成后在终端运行 `tea logins list` 或 `tea api /user` 验证登录有效，然后请用户点「重查」。',
  en: 'Complete Gitea (tea) authentication using either option:\n1. Interactive login (recommended): run `tea login add` in a terminal and enter your Gitea instance URL (e.g. `https://gitea.com` or your self-hosted URL) and personal access token;\n2. Environment variables: set `TEA_HOST` (instance URL) and `TEA_TOKEN` (access token);\nVerify with `tea logins list` or `tea api /user`, then ask the user to re-check.',
}

/** Gitea 房间对外提供的双语提示文案词表。 */
export const prompts = {
  commandVocabulary: { cli: 'tea', cliBrand: 'Gitea (tea)' },
  teaInstallFix: { ...teaInstallCopy },
  teaLoginFix: { ...teaLoginCopy },
  cliInstall: { ...teaInstallCopy },
  cliLogin: { ...teaLoginCopy },
  teaRepoFix: {
    zh: '当前工作区未解析出可访问的 Gitea 仓库。请先向用户确认意图并按序排查：\nA. 本地项目（不需要远端 Gitea）→ 切换到「本地 Markdown」后端；\nB. 确实要用 Gitea → 先点面板上的「创建并发布」建仓推送；若仓库已存在，请核对 `git remote get-url origin` 指向、确认 `tea login add` 或 `TEA_HOST` / `TEA_TOKEN` 对应的实例与账号权限；\n完成后请用户点「重查」。',
    en: 'No accessible Gitea repository was resolved for the current workspace. Confirm intent and check in order:\nA. Local project only -> switch to the "Local Markdown" backend;\nB. Gitea intended -> click "Create & publish" to create and push the repo, or if it already exists, verify `git remote get-url origin` and check that your `tea login add` entry (or `TEA_HOST` / `TEA_TOKEN`) matches the instance and has repository access;\nThen ask the user to re-check.',
  },
  subIssue: {
    zh: '建边用 deck_map_link：父子边传 parentKey、阻塞边传 blockedBy。要注意 Gitea 后端的能力边界 —— Gitea 原生没有父子议题层级，父子边落在票面正文文件头的隐藏标记 <!-- DSH-PARENT: <地图> -->（写后读回核对语义）。阻塞边优先走 Gitea 原生 /dependencies 接口（有能力时逐条增删并读回核对）；若目标仓库或实例关闭了依赖功能，工具自动回落到正文顶部的成对降级写法（可见 `Blocked by:` 行 + 隐藏 `<!-- DSH-BLOCKED-BY: ... -->` 机器表）。建完后用 deck_map_snapshot 读回地图，核对子票张数与预期一致。',
    en: 'Wire edges with deck_map_link: pass parentKey for the parent-child edge and blockedBy for blocking edges. Mind Gitea\'s boundary — Gitea has no native parent-child issue hierarchy, so parent-child edges are stored as a hidden <!-- DSH-PARENT: <map> --> marker at the top of the issue body (verified by read-back). Blocking edges prefer Gitea\'s native /dependencies endpoint (added/removed incrementally with read-back verification); if issue dependencies are disabled on the repo or instance, the tool falls back to paired body markers (a visible `Blocked by:` line plus a hidden `<!-- DSH-BLOCKED-BY: ... -->` table). Read the map back with deck_map_snapshot to confirm the child count matches.',
  },
  healthCheck: {
    zh: '**游离的开放票**在 Gitea 后端上的判定口径：这张票**没有关闭**、**自己不是地图**、**不在任何地图的子票里**。\n\n**动手时只做两件结构动作**，都走工具：\n1. 建边，把票挂到合适的地图下：deck_map_link 的 parentKey；\n2. 为人点过头的票开一张新地图：deck_map_plan_create 先写最小的 Destination 草稿。\n\n**如实交代边界**：Gitea 无原生父子层级，父子归属写在票正文顶部的隐藏标记 `<!-- DSH-PARENT: <地图> -->`（旧 `Part of #N` 仅作过渡期回退读取）。阻塞关系优先走原生 `/dependencies`，不可用时回退正文成对标记。\n\n**不碰**：已关闭的票、任何票的标题与正文（除上述归属/阻塞头标记外）、标签与认领状态、别的仓库；不关票、不删评论、不改源码、不发版、不提交。\n\n报告按标签与建议类型分区，体检范围覆盖全部开放票、不跟随面板当前筛选。',
    en: '**How "orphaned open ticket" lands on Gitea**: the ticket is **not closed**, it is **not itself a map**, and it is **not inside any map as a sub-ticket**.\n\n**When acting, only two structural actions**, both through the tools:\n1. Wire the parent-child edge under a suitable map: deck_map_link with parentKey;\n2. Open a new map for a ticket the human approved: deck_map_plan_create with only a minimal Destination draft.\n\n**State the boundary plainly**: Gitea has no native parent-child hierarchy, so child ownership lives in the hidden header marker `<!-- DSH-PARENT: <map> -->` (legacy `Part of #N` is read during transition only). Blocking edges prefer native `/dependencies` and fall back to paired body markers when disabled.\n\n**Never touch**: closed tickets, unrelated ticket titles or bodies, labels and claim state, other repositories; do not close tickets, delete comments, change source code, publish, or commit.\n\nGroup the report by label and suggestion type, covering all open tickets regardless of current panel filters.',
  },
}
