# Gitea 内置一等后端房间设计规格（基于官方 `tea` CLI）

> 日期：2026-12-09
> 对应地图：`Map: Gitea 内置一等后端房间（基于 tea CLI）`（`.scratch/gitea-backend/map.md`，编号 `#00`）
> 参考规范：`docs/adr/20261014-tracker-room-boundary.md`、`docs/adr/20261105-gitlab-room-request-boundary.md`、`src/tracker/contract/backend-module.ts`、`src/tracker/rooms/gitlab/`

---

## 1. 目标与边界

### 1.1 目标
在 `mattpocock-skills-deck` 中交付内置一等 Gitea 后端房间（`src/tracker/rooms/gitea/`），使 Antigravity 插件与任务板像支持 GitHub（`gh`）和 GitLab（`glab`）一样原生支持官方与自建 Gitea 实例：

- 基于官方 **`tea` CLI**（要求支持 `tea api` 与 `tea logins list`，实测 `tea v0.15.1` + 自建 Gitea `v28.2.0`）；
- 完整实现 Tracker 契约的 **26 项能力**（`ensureLabelColorsFile` 与 GitHub/GitLab 保持一致标记为 `unsupported-by-design`）；
- 支持**自建 Gitea 私有域名 / 内网 IP 自动识别**（通过比对 `.git/config` 远端主机与 `tea logins list` 已登录主机自动认领并绑定 `--login`）；
- 完整接入后端注册表、后端选择器、首开引导链（`tea:installed`、`tea:authed`、`tea:repoAccess`）、环境检查页与 `deck_*` 全套工具。

### 1.2 非目标（Out of Scope）
- 不修改或影响既有 `github`、`gitlab`、`markdown` 三个房间的运行时行为；
- 不绕过 `tea` 直接手管明文 Token 或引入第三方非官方 Gitea SDK；
- 云效（Yunxiao）后端另行规划独立地图，不在本规格范围内。

---

## 2. 架构与目录竖切

严格遵循 `docs/adr/20261105-gitlab-room-request-boundary.md` 的「根目录请求边界 + 按概念竖切」与 `docs/adr/20261014-tracker-room-boundary.md` 的房间物理隔离约束（禁止跨房 import）：

```text
src/tracker/rooms/gitea/
├── index.ts                 # 薄入口：giteaModule（BackendModule）、createGiteaBackend、matches、describe
├── client.ts                # tea CLI 执行器、NOTE: 首行剥离、tea logins 主机匹配缓存、AsyncLocalStorage 用量计数
├── queries.ts               # Gitea /api/v1/ 端点路径与查询串拼装（纯函数）
├── requests.ts              # 房间根目录唯一 REST 请求边界：每个 Gitea 端点一个具名函数
├── errors.ts                # tea 退出码 / stderr / HTTP 状态码 → ERROR_KIND 统一分档
├── preflight.ts             # tea:installed / tea:authed / tea:repoAccess 三步环境与权限探针
├── budget.ts                # 请求计数预算模型（不假造 GitHub 双桶）
├── model/
│   ├── normalize.ts         # Gitea Issue / Comment / Label / User → 契约标准实体归一
│   ├── description-markers.ts # <!-- DSH-PARENT: N --> 与正文阻塞表回退读写（纯函数）
│   └── repo-identity.ts     # owner/repo 与 origin 解析提取
├── issues/
│   ├── read.ts              # listIssues / getIssue / fetchRawIssue（过滤 PR、合并评论与翻页）
│   ├── write.ts             # createIssue（含幂等锚）/ updateIssue（含乐观并发）/ closeIssue / reopenIssue
│   ├── counts.ts            # counts（优先读取 limit=1 响应头 X-Total-Count，缺失时回退列表计数）
│   ├── pages.ts             # listPage 分页查询
│   ├── maps.ts              # listMaps（按 wayfinder:map 筛选并按 updatedAt 倒序）
│   └── sub-issues.ts        # listSubIssues（扫描正文 <!-- DSH-PARENT: N --> 聚合子票）
├── comments/
│   └── write.ts             # addComment（POST /repos/{owner}/{repo}/issues/{index}/comments）
├── labels/
│   ├── list.ts              # listLabels（分页拉取仓库全部标签与色值）
│   ├── assign.ts            # setLabels（标签名 → label ID 映射、缺失自动补建、PUT 整集覆盖）
│   └── colors.ts            # setLabelColors（PATCH 更新已有标签色值、POST 新建缺失标签，统一 #rrggbb）
├── graph/
│   ├── read.ts              # getDependencies（原生 /dependencies 优先 + 正文机器表回退 + 对端状态落实）
│   ├── write.ts             # setBlockedBy（自环/传递环检 + 原生 POST/DELETE /dependencies + 正文回退）
│   └── membership.ts        # setParent（<!-- DSH-PARENT: N --> 读写核对）与 setAssignees
├── repo/
│   ├── identity.ts          # getRepoKey / giteaOriginOf
│   ├── current-user.ts      # getCurrentUser（GET /user）
│   └── permissions.ts       # getRepoPermissions（GET /repos/{owner}/{repo} 读取 permissions 字段）
├── project/
│   └── init-project.ts      # initProject（REST 创建个人/组织仓库 + 配置 git origin + 推送初始分支）
├── support/
│   ├── capability-register.ts # GITEA_CAPABILITY_REGISTER（26 项 provided + 1 项 unsupported-by-design）
│   └── read-log.ts          # 降级/告警诊断日志辅助
└── room/
    ├── links.ts             # issueAddress / repoSearchAddress / issueRefPattern / links
    ├── prompts.ts           # cliInstall / cliLogin / setupRun 等中英双语提示词
    └── fixes.ts             # 检查失败修复指引与动作声明
```

---

## 3. 核心协议与关键细节设计

### 3.1 `tea` 客户端封装与多登录隔离（`client.ts`）
1. **可执行文件与执行入口**：一律经 `ctx.platform.resolveExecutable('tea')` 与 `ctx.exec('tea', args, { cwd, signal, timeout })`，严禁直接调用 `child_process`。
2. **`tea logins list` 解析与主机匹配缓存**：
   - 执行 `tea logins list -o simple`（带短期进程内缓存，默认 30s），解析每条登录记录的 `{ name, url, host, user, isDefault }`；
   - 根据当前工作区 `.git/config` 的 `origin`（或首个 remote）提取远端主机（含端口，如 `192.168.2.31` 或 `git.company.com:3000`），与已登录主机比对，命中时自动为每次 `tea api` 追加 `--login <name>`；
   - 多 Gitea 实例并存时彻底杜绝串号。
3. **`NOTE:` 首行噪音剥离**：
   - 实测 `tea v0.15.1` 在非匹配工作区执行 `tea api` 时会在 stdout 首行输出 `NOTE: no login matched this repository, falling back to login '...' in non-interactive mode.`，紧接才是 JSON 正文；
   - 提供纯函数 `stripTeaStdoutNoise(stdout: string): string`：剥离前导 `NOTE:` 行（及可选 HTTP 状态头，当启用 `-i` 时分离响应头与正文），再交由调用方 `JSON.parse`。
4. **写请求 JSON 载体传递**：
   - `tea api` 支持 `-X <METHOD>` 与 `-d <jsonString>`（以及 `-f key=value` / `-F key=typed`）；
   - 通过 `ctx.exec('tea', args)` 直接传参（无 shell 解释层），使用 `-d JSON.stringify(payload)` 可安全传递含中文、换行与特殊符号的正文；若超长正文需避免命令行长度限制，可按需通过临时文件 `-d @<tmpfile>` 并在 `finally` 中清理。
5. **响应头提取（`X-Total-Count`）**：
   - `tea api -i` 会将 HTTP 状态码与响应头写到 `stderr`、响应体写到 `stdout`；
   - `counts.ts` 解析 `stderr` 中的 `X-Total-Count: <N>`，使 `counts()` 仅需 2 次 `limit=1` 轻量请求即可拿到精确开/关总数。

### 3.2 自建 Gitea 工作区自动识别（`matches`）
按以下顺序判定，不确定一律返回 `false`：
1. `handle.refId` 显式带 `gitea` 标识 → `true`；
2. `docs/agents/issue-tracker.md` 经共享 `parseIssueTracker` 解析出高置信声明为 `gitea` → `true`；
3. 读取 `.git/config` 远端 URL（经共享 `remoteUrlsOfGitConfig`）：
   - 主机名含 `gitea`（如 `gitea.com`、`gitea.internal`）→ `true`；
   - 主机名命中本机 `tea logins list` 中已登录的任一 Gitea 实例主机（如 `192.168.2.31`）→ `true`；
4. 兜底执行一次 `git remote get-url origin`（2 秒超时）按第 3 条规则复核。

### 3.3 实体归一与 Gitea API 映射要点
| 契约操作 | Gitea `/api/v1/` 端点 | 关键适配点 |
|---|---|---|
| `list` / `listPage` | `GET /repos/{owner}/{repo}/issues?type=issues&state=...&page=...&limit=...` | 显式传 `type=issues` 排除 Pull Request；兜底再过滤 `pull_request != null`；票号取 `number` |
| `get` | `GET /repos/{owner}/{repo}/issues/{index}` + `GET .../comments` | 合并评论并解析正文 `<!-- DSH-PARENT: N -->` 填充 `parentKey` |
| `counts` | `GET /repos/{owner}/{repo}/issues?type=issues&state=open&limit=1`（加 `-i`）与 `state=closed` | 读 `X-Total-Count` 头；缺失时退回常规分页统计 |
| `create` | `POST /repos/{owner}/{repo}/issues` | 写入 `title`、`body`（含可选父票注释与幂等锚）、`assignees`、`labels`（label ID 数组） |
| `update` / `close` / `reopen` | `PATCH /repos/{owner}/{repo}/issues/{index}` | `state: "closed" | "open"`；写前校验 `expectedUpdatedAt` 防覆盖 |
| `comment` | `POST /repos/{owner}/{repo}/issues/{index}/comments` | body 字段 `{ body }` |
| `listLabels` | `GET /repos/{owner}/{repo}/labels?page=...&limit=...` | 统一将色值规整为 6 位无 `#` 或契约标准色值 |
| `setLabels` | `PUT /repos/{owner}/{repo}/issues/{index}/labels` | Gitea 要求 `{ labels: number[] }`（label ID 数组）：先查仓库标签表做名称→ID 映射，缺失标签自动 `POST /labels` 创建后再整集覆盖 |
| `setLabelColors` | `PATCH /repos/{owner}/{repo}/labels/{id}` / `POST /repos/{owner}/{repo}/labels` | Gitea 接受 `#rrggbb`；对已有标签更新色值，缺失标签补建 |
| `getDependencies` | `GET /repos/{owner}/{repo}/issues/{index}/dependencies` | 区分 `native` / `nativeEmpty` / `probeFailed` 三态；不可用时回退正文机器表标记，对端缺失状态按保守 `open` 计 |
| `setBlockedBy` | `POST / DELETE /repos/{owner}/{repo}/issues/{index}/dependencies` | 先做自环与传递环检（成环回 `CONFLICT`）；计算增删差集并回读核对；仓库关闭依赖能力时透明回退正文标记 |
| `setParent` / `listSubIssues` | `PATCH /repos/{owner}/{repo}/issues/{index}` + 列表扫描 | 正文头部维护唯一隐藏注释 `<!-- DSH-PARENT: <父票号> -->`，含自环校验与写后回读核对 |
| `setAssignees` | `PATCH /repos/{owner}/{repo}/issues/{index}` | 传入 `{ assignees: string[] }`（Gitea 原生接受用户名数组） |
| `getCurrentUser` | `GET /user` | 返回登录名 `login` 与显示名 `full_name` |
| `getRepoPermissions` | `GET /repos/{owner}/{repo}` | 读取 `permissions.{admin, push, pull}` 归一为 `push` / `triage` |
| `initProject` | `POST /user/repos` 或 `POST /orgs/{org}/repos` | 创建远端仓库、写入 `git remote add origin` 并推送当前分支 |

### 3.4 房外单源接入清单（全仓仅 6 处受控改动）
1. `src/tracker/registry/builtins.ts`：`BuiltinRoomId` 与 `BUILTIN_ROOM_IDS` 新增 `'gitea'`（序：`github → markdown → gitlab → gitea`），动态 `import('../rooms/gitea/index.js')` 并导出 `GiteaBackendMembers / GiteaBackendShape / createGiteaBackend`。
2. `src/tracker/detection/backendDecision.ts`：`MULTI_CLAIM_ORDER` 与 `BUILTIN_ROOM_IDS` 逐位对齐。
3. `src/tracker/capability-assertions.ts`：加入 Gitea 房 27 项能力编译期断言。
4. `src/client/kernel/builtin-backends.ts`：`BUILTIN_BACKENDS` 新增 `{ id: 'gitea', label: 'Gitea' }`（品牌色采用 Gitea 标志绿色 `#609926` / 深色 `#84cc16`）。
5. `src/shared/tracker/guide-steps.ts`：新增 `tea:installed`、`tea:authed`、`tea:repoAccess` 三步引导项，并将 `'gitea'` 加入通用步骤（`selection:backendSelected`、`tracker:initialized`、技能步）。
6. `config/copy/`、`config/prompts/` 与 `src/host/` 检查链注册：补齐 Gitea 检查项与中英文文案并重跑生成器；若需要房外共享导入，核对 `tests/tracker-room-imports.json` 确保房间边界门禁全绿。

---

## 4. 错误处理与安全约束
- 所有外部执行失败一律返回 `OpResult` 失败信封（不抛未捕获异常），并附带原始错误文本用于诊断；
- **严禁记录或落盘明文凭证**：只使用 `tea` 已托管的登录名与主机名，不读取或打印 `~/.config/tea/config.yml` 里的 token 原文；
- 超时统一从中央时间配置读取，不写魔法数字。

---

## 5. 测试与验收方案
1. **离线单元测试（`tests/gitea-backend.test.mts`）**：
   - Mock `platform` + `exec` + `fs`，覆盖 `NOTE:` 剥离、`tea logins` 多主机自动匹配、全部 26 项能力主路径与错误分档（未安装、未登录、404、冲突、成环、原生依赖关闭自动回退正文）。
2. **MCP + Sidecar 端到端回归（`tests/antigravity-mcp.test.mts`）**：
   - 校验 Gitea 后端已注册进 `wf.registry`、可在 `deck_context` 与环境检查链中正常识别；
   - 校验 `npm run build`、`npm test`、`npm run install:local` 全部通过。
3. **本机自建 Gitea 真机验证**：
   - 针对本机已登录的 `http://192.168.2.31` 实测 `tea:installed`、`tea:authed`、`getCurrentUser` 与真实仓库读取路径，确保在真实 Antigravity 右侧 Sidecar 面板中可直接识别并展示 Gitea 任务板。
