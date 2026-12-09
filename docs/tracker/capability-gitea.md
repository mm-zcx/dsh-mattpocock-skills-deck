# Gitea 后端能力登记表

Gitea 房间的契约能力登记表（2026-12-09），与 `src/tracker/rooms/gitea/support/capability-register.ts`（`GITEA_CAPABILITY_REGISTER`）单源对齐。登记口径同 GitHub / GitLab 两份登记表：**明确提供功能**——今天就能干活；**明确不支持**——形态不合、永远不会有；**当前不支持、未来会开发**——说得通、今天没做。

实现真源：`src/tracker/rooms/gitea/index.ts`（工厂 26 个成员 + `id: 'gitea'`）+ 各子目录实现文件。名录上的 27 条 = 24 条操作 + 3 条定位口，其中 26 条**明确提供功能**、1 条（`ensureLabelColorsFile`）按设计**明确不支持**，没有任何一条靠注册表补桩的未实现欠账。

## 操作（24 条中：23 条明确提供功能、1 条明确不支持）

| 能力 | 登记 | 依据 |
|---|---|---|
| preflight | 明确提供功能 | `preflight.ts`，三步探针：`resolveExecutable('tea')` → `GET /user` → `GET /repos/{owner}/{repo}` |
| list | 明确提供功能 | `issues/read.ts`，`GET /repos/{owner}/{repo}/issues?type=issues`，过滤 PR、自动翻页（上限 10 页置 `truncated`） |
| get | 明确提供功能 | `issues/read.ts`，单票详情 + 翻页拉取 `/comments` + 解析正文头隐藏标记 |
| getDependencies | 明确提供功能 | `graph/read.ts`，优先三态探测原生 `/dependencies`（区分 `native` / `nativeEmpty` / `probeFailed`），不可用时回退正文成对阻塞标记，缺失对端保守记 `open` |
| create | 明确提供功能 | `issues/write.ts` + `issues/idempotency.ts`，支持幂等锚近窗回查、`parentKey` 文件头隐藏注释、标签名→数字 ID 映射与补建、指派人数组 |
| close | 明确提供功能 | `issues/write.ts`，`PATCH /repos/{owner}/{repo}/issues/{index}` 传 `{ state: 'closed' }` |
| reopen | 明确提供功能 | `issues/write.ts`，`PATCH /repos/{owner}/{repo}/issues/{index}` 传 `{ state: 'open' }` |
| comment | 明确提供功能 | `comments/write.ts`，`POST /repos/{owner}/{repo}/issues/{index}/comments` 写评论并归一 `Comment` |
| update | 明确提供功能 | `issues/write.ts`，`PATCH /repos/{owner}/{repo}/issues/{index}`，支持 `expectedUpdatedAt` 乐观并发校验，空补丁不发写请求 |
| setLabels | 明确提供功能 | `labels/assign.ts`，标签名→数字 ID 映射、缺失自动 `POST /labels` 补建、`PUT /issues/{index}/labels` 整集覆盖，支持 `expectedUpdatedAt` |
| setAssignees | 明确提供功能 | `graph/membership.ts`，`PATCH /repos/{owner}/{repo}/issues/{index}` 原生传 `{ assignees: string[] }`，支持 `expectedUpdatedAt` |
| setParent | 明确提供功能 | `graph/membership.ts`，**落在票正文文件头隐藏标记 `<!-- DSH-PARENT: <地图> -->`**，自环拦截 `CONFLICT`，写后经 `requestIssue` 回读语义核对（过渡期兼容读 `Part of #N` 并在写入时置换） |
| setBlockedBy | 明确提供功能 | `graph/write.ts`，先做自环与传递环检（成环回 `CONFLICT` 且不发写），再探测原生 `/dependencies` 增删差集并回读核对；端点禁用（403/404/501）时安全回滚并透明回退正文成对写法（`Blocked by:` 可见行 + `<!-- DSH-BLOCKED-BY: ... -->` 机器表） |
| counts | 明确提供功能 | `issues/counts.ts`，优先 `limit=1` 带 `-i` 读响应头 `X-Total-Count`，缺失时自动回退分页统计并过滤 PR |
| listPage | 明确提供功能 | `issues/pages.ts`，十进制页码游标分页，优先读 `-i` 响应头 `X-Total-Count` 作为 `total`，缺失时回退 `counts` |
| listLabels | 明确提供功能 | `labels/list.ts`，分页拉全仓库标签（`page` / `limit=50`），任一页失败或超限即整体失败，色值统一规整为 6 位小写十六进制 |
| setLabelColors | 明确提供功能 | `labels/colors.ts`，按小写标签名映射数字 ID，已有且色值一致幂等跳过、不一致走 `PATCH /labels/{id}`、缺失走 `POST /labels` 补建，逐条记账到 `applied` / `failed` |
| getCurrentUser | 明确提供功能 | `repo/current-user.ts`，`GET /user` 归一为契约 `Actor` |
| getRepoPermissions | 明确提供功能 | `repo/permissions.ts`，`GET /repos/{owner}/{repo}` 读取 `permissions.{admin, push, pull, triage}` 折算 `push` / `triage` |
| listSubIssues | 明确提供功能 | `issues/sub-issues.ts`，全仓翻页过滤 PR，按文件头 `<!-- DSH-PARENT: <地图> -->`（及过渡期 `Part of #N`）筛选子票，单页失败重试一次仍失败则整趟报错，1000 张封顶置 `capped` |
| initProject | 明确提供功能 | `project/init-project.ts`，`POST /user/repos` 或 `POST /orgs/{org}/repos` 建仓 + 本地 `git init/commit` + 配置 `origin` 并推送 |
| ensureLabelColorsFile | 明确不支持 | Gitea 的标签颜色真源在远端仓库标签表，工作区里没有本地配置文件的读者，手改也不会生效；与 GitHub / GitLab 保持同一设计判定（读颜色走 `listLabels`，改颜色走 `setLabelColors`） |
| listMaps | 明确提供功能 | `issues/maps.ts`，服务端请求 `type=issues&state=all&labels=wayfinder:map`，过滤 PR 后在内存按小写 `wayfinder:map` 二次复核，按 `updatedAt` 倒序返回，最多 10 页撞限置 `truncated` |
| readBudget | 明确提供功能 | `budget.ts`，经 `tea api version -i` 探测 `X-RateLimit-Limit` / `X-RateLimit-Remaining` 或 `RateLimit-*`；未装 `tea` 回 `not-measured`，自建实例未启用限流头或请求失败时诚实回 `unavailable`，绝不伪造 0 |

## 定位口（3 条全部提供）

| 能力 | 登记 | 依据 |
|---|---|---|
| getRepoKey | 明确提供功能 | `repo/identity.ts`，三层兜底：`git remote get-url origin` → `.git/config` → `tea repos --output json`，顺手调用 `learnGiteaOrigin` 记忆实例网页 origin |
| describe | 明确提供功能 | `index.ts`，`refId` 含 `/` 时优先用显式 `host` 或 `giteaOriginOf(cwd)` 拼接自建/官方网页地址，缺省回落 `https://gitea.com` |
| issueAddress | 明确提供功能 | `room/links.ts`，优先 `ref.host` / `giteaOriginOf(cwd)` / `ref.url` 的 origin 拼 `${origin}/${refId}/issues/${key}` |

## 两条不能忘的实话

- Gitea 没有原生父子议题层级，所以 `setParent` 与 `listSubIssues` 的唯一真源是子票正文文件头隐藏注释 `<!-- DSH-PARENT: <地图> -->`（过渡期兼容读取 `Part of #N`），不把普通引用误认作父子归属。
- 自建 Gitea 实例默认通常不启用 HTTP 限流响应头，此时 `readBudget` 如实返回 `{ known: false, reason: 'unavailable' }`，不会伪造剩余额度。
