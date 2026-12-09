# Gitea 内置一等后端房间实施计划（基于官方 `tea` CLI）

> 对应设计规格：`docs/superpowers/specs/2026-12-09-gitea-backend-design.md`
> 对应地图：`Map: Gitea 内置一等后端房间（基于 tea CLI）`（`.scratch/gitea-backend/map.md`，编号 `#00`）
> 创建日期：2026-12-09
> 技术栈：TypeScript（`ES2020` / `strict` / `noEmit` + `esbuild`）、Node.js 24+ 原生 `node:test`、官方 `tea` CLI（`tea api` / `tea logins list`）

---

## 总体编排（并行与串行关系）

```text
Level 0（串行底座）
  #01 [T1] Gitea 底座：tea 客户端、请求边界、模型归一与自检探针
      │
      ├──► Level 1（三路并行，文件互不重叠）
      │      ├── #02 [T2] 票与评论全路径（issues/ + comments/）
      │      ├── #04 [T3] 标签管理与开仓发布（labels/ + project/）
      │      └── #05 [T4] 关系图谱与指派（graph/）
      │            │
      ▼            ▼
Level 2（串行合拢）
  #03 [T5] 房间入口组装、全仓单源注册与引导链/界面接入
      │
      ▼
Level 3（串行总验）
  #06 [T6] 自动化单测全覆盖、自建实例联调与构建发布验证
```

### 全局不可违反约束
1. **房间物理隔离**：`src/tracker/rooms/gitea/` 下文件只允许 import 相对路径、`src/tracker/contract/`、`src/tracker/kernel/`、`src/shared/`、`src/refresh/` 与 `node:*`，严禁跨房 import（`github/`、`gitlab/`、`markdown/`）。
2. **进程与文件边界**：严禁直接 `child_process` 或 `fs`，一律经 `ctx.platform.resolveExecutable('tea' | 'git')`、`ctx.exec(...)`、`ctx.fs.resolve` / `ctx.fs.readText`。
3. **请求边界收口**：所有 `tea api` 远端请求形状统一收在 `src/tracker/rooms/gitea/requests.ts`，业务文件不直接拼装 REST 路径与方法。
4. **安全红线**：绝不读取、打印或落盘 `~/.config/tea/config.yml` 中的明文令牌，仅通过 `tea` CLI 与登录名/主机名交互。
5. **可剥离 TypeScript**：不使用 `enum` 或构造函数参数属性，确保 `node --import ./scripts/ts-hook.mts` 直接加载源码通过，且 `tsc -p src/tracker/tsconfig.json` 零报错。

---

## 任务 #01（T1）：Gitea 底座 — `tea` 客户端、请求边界、模型归一与自检探针

- **依赖**：无（Level 0）
- **交付文件**：
  1. `src/tracker/rooms/gitea/client.ts`
     - `stripTeaStdoutNoise(stdout)`：剥离 `tea api` 在非匹配目录输出的 leading `NOTE: ...` 行；
     - `parseTeaLoginsSimple(stdout)`：解析 `tea logins list -o simple` 输出为 `TeaLoginEntry[]`（`name / url / host / user / isDefault`）；
     - `listTeaLogins(opCtx)`：带短期缓存（`STATUS_CACHE_MS`）列出本机已登录 Gitea 实例；
     - `resolveTeaLoginForCwd(opCtx, cwd)`：读取工作区 `.git/config` 远端主机并与 `tea logins` 精确比对（兼容 `host` 与 `host:port`），返回命中的登录名；
     - `teaClient(opCtx)`：`run(args, opts)` 与 `api(path, opts, runOpts)`（自动附带 `--login <name>`、支持 `-X`、`-d <json>`、`-i`、自动剥离 `stdout` 的 `NOTE:` 噪音、不抛异常统一回 `{ stdout, stderr, code }`）；
     - `attachTeaOpUsage(table)`：基于 `AsyncLocalStorage` 统计每次操作的 `usage: { requests, points: 0 }`。
  2. `src/tracker/rooms/gitea/queries.ts`
     - 纯 URL 拼装：`repoPath`、`issuesPath`、`issuePath`、`commentsPath`、`labelsPath`、`labelPath`、`issueLabelsPath`、`dependenciesPath`、`currentUserPath`、`versionPath`、`userReposPath`、`orgReposPath`。
  3. `src/tracker/rooms/gitea/requests.ts`
     - 房间唯一 REST 请求边界，提供 T1–T4 全部具名端点请求函数：
       - `requestCurrentUser`、`requestVersion`、`requestRepoInfo`
       - `requestIssuesList`、`requestIssuesHeadCount`（带 `-i` 取 `X-Total-Count`）、`requestIssue`、`requestIssueComments`
       - `requestCreateIssue`、`requestUpdateIssue`、`requestCreateComment`
       - `requestLabelsList`、`requestCreateLabel`、`requestUpdateLabel`、`requestReplaceIssueLabels`
       - `requestIssueDependencies`、`requestAddIssueDependency`、`requestRemoveIssueDependency`
       - `requestCreateUserRepo`、`requestCreateOrgRepo`
  4. `src/tracker/rooms/gitea/errors.ts`
     - `GITEA_ERROR_RULES`（`no login`、`login .* not found`、`token .* required` 等 `tea` 专属认证语句）、`classifyGiteaError`、`hintFor`、`failGitea`。
  5. `src/tracker/rooms/gitea/model/repo-identity.ts`
     - `repoRefId`、`repoRefOf`、`repoOwnerAndName`（解析 `owner/repo`）、`repoHandleId`。
  6. `src/tracker/rooms/gitea/model/description-markers.ts`
     - `parseHiddenParent`、`parseLegacyPartOf`、`rewriteDescriptionWithHiddenParent`、`parseHiddenBlockedBy`、`parseVisibleBlockedBy`、`parseBlockedByFallback`、`rewriteDescriptionWithBlockedPair`。
  7. `src/tracker/rooms/gitea/model/normalize.ts`
     - `normalizeLabel`、`normalizeLabels`、`normalizeActor`、`normalizeAssignees`、`normalizeMilestone`、`normalizeComments`、`normalizeIssue`（`key = String(raw.number)`、`body = raw.body`、`author = raw.user`、`pull_request != null` 识别辅助 `isPullRequestItem`、统一色值规整）。
  8. `src/tracker/rooms/gitea/support/read-log.ts`
     - `READ_DEGRADED_OPS`、`READ_DEGRADED_REASONS`、`PREFLIGHT_GATES`、`PREFLIGHT_GATE_REASONS`、`emitReadDegraded`、`emitPreflightGatePass`、`emitRepoTier`。
  9. `src/tracker/rooms/gitea/support/capability-register.ts`
     - `GITEA_CAPABILITY_REGISTER`（26 项 `provided` + `ensureLabelColorsFile: unsupported-by-design`）。
  10. `src/tracker/rooms/gitea/repo/identity.ts`
      - `parseGiteaRepo`、`parseGiteaOrigin`、`learnGiteaOrigin`、`giteaOriginOf`、`looksLikeRepoPath`、`getRepoKey`（三层兜底：`git remote get-url origin` → `.git/config` → `tea repos`）。
  11. `src/tracker/rooms/gitea/repo/current-user.ts`
      - `getCurrentUser`（`GET /user` → `Actor`）。
  12. `src/tracker/rooms/gitea/repo/permissions.ts`
      - `getRepoPermissions`（`GET /repos/{owner}/{repo}` → `permissions.admin/push/pull` 归一为 `{ push, triage }`）。
  13. `src/tracker/rooms/gitea/preflight.ts`
      - `teaPreflight`（三步探针：`resolveExecutable('tea')` → `GET /user` → `GET /repos/{owner}/{repo}`）。
  14. `src/tracker/rooms/gitea/budget.ts`
      - `readGiteaBudget`（`tea api version -i`，如实探测限额头，缺失时诚实回 `known: false, reason: 'unavailable'`；`code === 127` 回 `not-measured`）。
  15. `tests/gitea-t1-base.test.mts`
      - 覆盖上述全部底座纯函数与 mock 边界逻辑。
- **验证命令**：
  - `node node_modules/typescript/bin/tsc -p src/tracker/tsconfig.json`
  - `node --import ./scripts/ts-hook.mts --test tests/gitea-t1-base.test.mts`
- **验收与提交**：全绿后仅暂存本任务路径提交推送，评论并关闭 `#01`。

---

## 任务 #02（T2）：Gitea 票与评论全路径（与 T3、T4 并行）

- **依赖**：`#01`
- **交付文件**：
  - `src/tracker/rooms/gitea/issues/shared.ts`（分页上限、JSON 解析辅助、PR 过滤辅助）
  - `src/tracker/rooms/gitea/issues/idempotency.ts`（幂等锚写入与近窗回查）
  - `src/tracker/rooms/gitea/issues/read.ts`（`listIssues`、`getIssue`、`fetchRawIssue`）
  - `src/tracker/rooms/gitea/issues/write.ts`（`createIssue`、`updateIssue`、`closeIssue`、`reopenIssue`）
  - `src/tracker/rooms/gitea/issues/counts.ts`（`counts`：优先 `limit=1` + `X-Total-Count`，缺失时退回列表统计）
  - `src/tracker/rooms/gitea/issues/pages.ts`（`listPage` 分页与游标）
  - `src/tracker/rooms/gitea/issues/maps.ts`（`listMaps`：`labels=wayfinder:map` + 内存复核 + `updatedAt` 倒序）
  - `src/tracker/rooms/gitea/issues/sub-issues.ts`（`listSubIssues`：扫描正文 `<!-- DSH-PARENT: N -->`）
  - `src/tracker/rooms/gitea/issues/index.ts`（统一 re-export）
  - `src/tracker/rooms/gitea/comments/write.ts`（`addComment`）
- **验证**：`tsc -p src/tracker/tsconfig.json` + 对应单测通过。

---

## 任务 #04（T3）：Gitea 标签管理与开仓发布（与 T2、T4 并行）

- **依赖**：`#01`
- **交付文件**：
  - `src/tracker/rooms/gitea/labels/shared.ts`（色值规整 `#rrggbb` ⇄ `rrggbb`、名称去重）
  - `src/tracker/rooms/gitea/labels/list.ts`（`listLabels` 分页拉取）
  - `src/tracker/rooms/gitea/labels/assign.ts`（`setLabels`：名称→ID 映射、缺失自动 `POST /labels` 补建、`PUT /issues/{index}/labels` 整集覆盖）
  - `src/tracker/rooms/gitea/labels/colors.ts`（`setLabelColors`：更新已有标签色值、补建缺失标签）
  - `src/tracker/rooms/gitea/project/init-project.ts`（`initProject`：创建个人/组织仓库 + `git remote add origin` + 推送当前分支）
- **验证**：`tsc -p src/tracker/tsconfig.json` + 对应单测通过。

---

## 任务 #05（T4）：Gitea 关系图谱与指派（与 T2、T3 并行）

- **依赖**：`#01`
- **交付文件**：
  - `src/tracker/rooms/gitea/graph/read.ts`（`getDependencies`：原生 `/dependencies` 优先，三态分流 `native / nativeEmpty / probeFailed`，失败回退正文机器表/可见行 + 对端状态补全）
  - `src/tracker/rooms/gitea/graph/write.ts`（`setBlockedBy`：自环与传递环检返回 `CONFLICT`，原生增删差集 + 不可用时回退正文成对标记 + 回读核对）
  - `src/tracker/rooms/gitea/graph/membership.ts`（`setParent` 隐藏注释读写与自环拦截 + `setAssignees`）
- **验证**：`tsc -p src/tracker/tsconfig.json` + 对应单测通过。

---

## 任务 #03（T5）：房间入口组装、全仓单源注册与引导链/界面接入（串行合拢）

- **依赖**：`#02`、`#04`、`#05`
- **交付文件**：
  - `src/tracker/rooms/gitea/room/links.ts`、`prompts.ts`、`fixes.ts`
  - `src/tracker/rooms/gitea/index.ts`（`giteaModule`、`createGiteaBackend`、`matches` 自建主机自动匹配、`describe`、`issueAddress`、`repoSearchAddress`）
  - 全仓 6 处单源注册接入：
    1. `src/tracker/registry/builtins.ts`
    2. `src/tracker/detection/backendDecision.ts`
    3. `src/tracker/capability-assertions.ts`
    4. `src/client/kernel/builtin-backends.ts`
    5. `src/shared/tracker/guide-steps.ts`
    6. `config/copy/`、`config/prompts/`、`src/host/` 检查链（`tea:installed`、`tea:authed`、`tea:repoAccess`）及生成器同步
- **验证**：`tsc -p src/tracker/tsconfig.json`、`npm run build`、关键契约/注册表/房间边界门禁通过。

---

## 任务 #06（T6）：自动化单测、自建实例联调与构建发布验证（串行总验）

- **依赖**：`#03`
- **交付文件与动作**：
  - `tests/gitea-backend.test.mts`（26 项能力离线全路径 + 错误分档 + 回退路径）
  - 更新 `tests/antigravity-mcp.test.mts`（覆盖 Gitea 注册与环境检查链）
  - 针对本机 `http://192.168.2.31` 实测 `tea:installed`、`tea:authed`、`getCurrentUser` 与真实仓库读取路径
  - 执行 `npm run build`、`npm test`、`npm run install:local`
  - 提交推送并关闭 `#06` 与主地图 `#00`。
