/**
 * src/shared/api-contract/vc-routes.ts —— Git 版本管理领域 69 条精确 HTTP 路由契约真源
 *
 * 为什么单独收敛在此文件中：
 *   1. 1:1 精确双射：与 src/host/versionControl.ts 中 createVersionControl 返回的 69 条 handleGit* 方法
 *      严格一一对应，绝不暴露 writeTickets / runGitCommand 等 17 个宿主内部票据表与进程入口。
 *   2. 顺应平台物理约束：全部 69 条路由均冻结为 `POST /api/v1/vc.<域>.<动作>` 精确路径（零通配符、
 *      零路径参数），全部纳入 WEB_ROUTES 与 WebRouteMap 统一受宿主 Web 令牌与 HTTP 方法校验保护。
 *   3. 严格零外部与同层运行时依赖：本文件仅包含纯 ES2020 常量与 TypeScript 类型声明，不引用 Node 内置模块
 *      或其它同层文件，确保浏览器前端与 Sidecar 服务端均可安全静态导入。
 */

export interface VcRouteDescriptor {
  readonly path: string
  readonly method: 'POST'
}

/** Git 版本管理 69 条精确路由总表（与 createVersionControl 的 69 条 handleGit* 一一对应）。 */
export const VC_ROUTES = Object.freeze({
  // 1. 只读基础概览、差异、提交历史与高级查询
  vcStatus: Object.freeze({ path: '/api/v1/vc.status', method: 'POST' as const }),
  vcDiff: Object.freeze({ path: '/api/v1/vc.diff', method: 'POST' as const }),
  vcLog: Object.freeze({ path: '/api/v1/vc.log', method: 'POST' as const }),
  vcFirstScreen: Object.freeze({ path: '/api/v1/vc.firstScreen', method: 'POST' as const }),
  vcHistoryQuery: Object.freeze({ path: '/api/v1/vc.history.query', method: 'POST' as const }),

  // 2. 核心写操作预检与执行（暂存/撤回/提交/拉取/抓取/推送）与提交表单
  vcWriteCheck: Object.freeze({ path: '/api/v1/vc.write.check', method: 'POST' as const }),
  vcStage: Object.freeze({ path: '/api/v1/vc.stage', method: 'POST' as const }),
  vcUnstage: Object.freeze({ path: '/api/v1/vc.unstage', method: 'POST' as const }),
  vcCommit: Object.freeze({ path: '/api/v1/vc.commit', method: 'POST' as const }),
  vcPull: Object.freeze({ path: '/api/v1/vc.pull', method: 'POST' as const }),
  vcFetch: Object.freeze({ path: '/api/v1/vc.fetch', method: 'POST' as const }),
  vcPush: Object.freeze({ path: '/api/v1/vc.push', method: 'POST' as const }),
  vcCommitForm: Object.freeze({ path: '/api/v1/vc.commit.form', method: 'POST' as const }),

  // 3. 长任务后台执行通道（启动、轮询查询、取消）
  vcTaskStart: Object.freeze({ path: '/api/v1/vc.task.start', method: 'POST' as const }),
  vcTaskQuery: Object.freeze({ path: '/api/v1/vc.task.query', method: 'POST' as const }),
  vcTaskCancel: Object.freeze({ path: '/api/v1/vc.task.cancel', method: 'POST' as const }),

  // 4. 工作区改动域（块级暂存/放弃/清理/忽略）
  vcChangesCheck: Object.freeze({ path: '/api/v1/vc.changes.check', method: 'POST' as const }),
  vcChangesWrite: Object.freeze({ path: '/api/v1/vc.changes.write', method: 'POST' as const }),

  // 5. 分支与标签域
  vcBranchesRead: Object.freeze({ path: '/api/v1/vc.branches.read', method: 'POST' as const }),
  vcBranchCheck: Object.freeze({ path: '/api/v1/vc.branch.check', method: 'POST' as const }),
  vcBranchWrite: Object.freeze({ path: '/api/v1/vc.branch.write', method: 'POST' as const }),

  // 6. 工作树管理域
  vcWorktreeCheck: Object.freeze({ path: '/api/v1/vc.worktree.check', method: 'POST' as const }),
  vcWorktreeRun: Object.freeze({ path: '/api/v1/vc.worktree.run', method: 'POST' as const }),

  // 7. 贮藏域
  vcStashCheck: Object.freeze({ path: '/api/v1/vc.stash.check', method: 'POST' as const }),
  vcStashWrite: Object.freeze({ path: '/api/v1/vc.stash.write', method: 'POST' as const }),

  // 8. 远端仓库管理域
  vcRemoteList: Object.freeze({ path: '/api/v1/vc.remote.list', method: 'POST' as const }),
  vcRemoteCheck: Object.freeze({ path: '/api/v1/vc.remote.check', method: 'POST' as const }),
  vcRemoteAdd: Object.freeze({ path: '/api/v1/vc.remote.add', method: 'POST' as const }),
  vcRemoteRemove: Object.freeze({ path: '/api/v1/vc.remote.remove', method: 'POST' as const }),
  vcRemoteRename: Object.freeze({ path: '/api/v1/vc.remote.rename', method: 'POST' as const }),
  vcRemoteSetUrl: Object.freeze({ path: '/api/v1/vc.remote.setUrl', method: 'POST' as const }),
  vcRemoteOnline: Object.freeze({ path: '/api/v1/vc.remote.online', method: 'POST' as const }),

  // 9. 同步动作域
  vcSyncCheck: Object.freeze({ path: '/api/v1/vc.sync.check', method: 'POST' as const }),
  vcSyncWrite: Object.freeze({ path: '/api/v1/vc.sync.write', method: 'POST' as const }),

  // 10. 子模块域
  vcSubmodulesRead: Object.freeze({ path: '/api/v1/vc.submodules.read', method: 'POST' as const }),
  vcSubmoduleCheck: Object.freeze({ path: '/api/v1/vc.submodule.check', method: 'POST' as const }),
  vcSubmoduleWrite: Object.freeze({ path: '/api/v1/vc.submodule.write', method: 'POST' as const }),
  vcSubmoduleTask: Object.freeze({ path: '/api/v1/vc.submodule.task', method: 'POST' as const }),

  // 11. 合并与冲突解决向导域
  vcConflictsRead: Object.freeze({ path: '/api/v1/vc.conflicts.read', method: 'POST' as const }),
  vcConflictCheck: Object.freeze({ path: '/api/v1/vc.conflict.check', method: 'POST' as const }),
  vcConflictWrite: Object.freeze({ path: '/api/v1/vc.conflict.write', method: 'POST' as const }),

  // 12. 交互式变基与换基座域
  vcRebaseRead: Object.freeze({ path: '/api/v1/vc.rebase.read', method: 'POST' as const }),
  vcRebaseCheck: Object.freeze({ path: '/api/v1/vc.rebase.check', method: 'POST' as const }),
  vcRebaseWrite: Object.freeze({ path: '/api/v1/vc.rebase.write', method: 'POST' as const }),

  // 13. 撤销、重置与拣选域
  vcUndoCheck: Object.freeze({ path: '/api/v1/vc.undo.check', method: 'POST' as const }),
  vcUndoWrite: Object.freeze({ path: '/api/v1/vc.undo.write', method: 'POST' as const }),

  // 14. 提交备注（git notes）域
  vcNoteCheck: Object.freeze({ path: '/api/v1/vc.note.check', method: 'POST' as const }),
  vcNoteWrite: Object.freeze({ path: '/api/v1/vc.note.write', method: 'POST' as const }),

  // 15. 全库重写与强制备份域
  vcRewritePreview: Object.freeze({ path: '/api/v1/vc.rewrite.preview', method: 'POST' as const }),
  vcRewriteCheck: Object.freeze({ path: '/api/v1/vc.rewrite.check', method: 'POST' as const }),
  vcRewriteRun: Object.freeze({ path: '/api/v1/vc.rewrite.run', method: 'POST' as const }),

  // 16. 克隆向导域
  vcCloneCheck: Object.freeze({ path: '/api/v1/vc.clone.check', method: 'POST' as const }),
  vcCloneWrite: Object.freeze({ path: '/api/v1/vc.clone.write', method: 'POST' as const }),

  // 17. 迁移与离线包备份域
  vcMigrateCheck: Object.freeze({ path: '/api/v1/vc.migrate.check', method: 'POST' as const }),
  vcMigrateWrite: Object.freeze({ path: '/api/v1/vc.migrate.write', method: 'POST' as const }),

  // 18. Git 配置与钩子域
  vcConfigRead: Object.freeze({ path: '/api/v1/vc.config.read', method: 'POST' as const }),
  vcConfigCheck: Object.freeze({ path: '/api/v1/vc.config.check', method: 'POST' as const }),
  vcConfigWrite: Object.freeze({ path: '/api/v1/vc.config.write', method: 'POST' as const }),

  // 19. 诊断与对象替换域
  vcDiagnosticsRead: Object.freeze({ path: '/api/v1/vc.diagnostics.read', method: 'POST' as const }),
  vcDiagnosticsCheck: Object.freeze({ path: '/api/v1/vc.diagnostics.check', method: 'POST' as const }),
  vcDiagnosticsWrite: Object.freeze({ path: '/api/v1/vc.diagnostics.write', method: 'POST' as const }),

  // 20. 平台集成与补丁输出域
  vcPlatformRead: Object.freeze({ path: '/api/v1/vc.platform.read', method: 'POST' as const }),
  vcPlatformCheck: Object.freeze({ path: '/api/v1/vc.platform.check', method: 'POST' as const }),
  vcPlatformRun: Object.freeze({ path: '/api/v1/vc.platform.run', method: 'POST' as const }),
  vcPlatformRequestPull: Object.freeze({ path: '/api/v1/vc.platform.requestPull', method: 'POST' as const }),
  vcPlatformPatchFiles: Object.freeze({ path: '/api/v1/vc.platform.patchFiles', method: 'POST' as const }),

  // 21. 仓库维护与清理域
  vcMaintenanceRead: Object.freeze({ path: '/api/v1/vc.maintenance.read', method: 'POST' as const }),
  vcMaintenanceCheck: Object.freeze({ path: '/api/v1/vc.maintenance.check', method: 'POST' as const }),
  vcMaintenanceWrite: Object.freeze({ path: '/api/v1/vc.maintenance.write', method: 'POST' as const }),
} as const satisfies Record<string, VcRouteDescriptor>)

export type VcRouteKey = keyof typeof VC_ROUTES
export type VcRoutePath = (typeof VC_ROUTES)[VcRouteKey]['path']

/**
 * 纯字符串路由 → 宿主版本管理方法名映射表。
 * 约定：只保存纯字符串方法名，不携带任何宿主闭包或函数引用，保证共享契约层完全可序列化且零宿主依赖。
 */
export const VC_ROUTE_HANDLERS = Object.freeze({
  '/api/v1/vc.status': 'handleGitStatus',
  '/api/v1/vc.diff': 'handleGitDiff',
  '/api/v1/vc.log': 'handleGitLog',
  '/api/v1/vc.firstScreen': 'handleGitFirstScreen',
  '/api/v1/vc.history.query': 'handleGitHistoryQuery',
  '/api/v1/vc.write.check': 'handleGitWriteCheck',
  '/api/v1/vc.stage': 'handleGitStage',
  '/api/v1/vc.unstage': 'handleGitUnstage',
  '/api/v1/vc.commit': 'handleGitCommit',
  '/api/v1/vc.pull': 'handleGitPull',
  '/api/v1/vc.fetch': 'handleGitFetch',
  '/api/v1/vc.push': 'handleGitPush',
  '/api/v1/vc.commit.form': 'handleGitCommitForm',
  '/api/v1/vc.task.start': 'handleGitTaskStart',
  '/api/v1/vc.task.query': 'handleGitTaskQuery',
  '/api/v1/vc.task.cancel': 'handleGitTaskCancel',
  '/api/v1/vc.changes.check': 'handleGitChangesCheck',
  '/api/v1/vc.changes.write': 'handleGitChangesWrite',
  '/api/v1/vc.branches.read': 'handleGitBranches',
  '/api/v1/vc.branch.check': 'handleGitBranchCheck',
  '/api/v1/vc.branch.write': 'handleGitBranchWrite',
  '/api/v1/vc.worktree.check': 'handleGitWorktreeCheck',
  '/api/v1/vc.worktree.run': 'handleGitWorktreeRun',
  '/api/v1/vc.stash.check': 'handleGitStashCheck',
  '/api/v1/vc.stash.write': 'handleGitStash',
  '/api/v1/vc.remote.list': 'handleGitRemoteList',
  '/api/v1/vc.remote.check': 'handleGitRemoteCheck',
  '/api/v1/vc.remote.add': 'handleGitRemoteAdd',
  '/api/v1/vc.remote.remove': 'handleGitRemoteRemove',
  '/api/v1/vc.remote.rename': 'handleGitRemoteRename',
  '/api/v1/vc.remote.setUrl': 'handleGitRemoteSetUrl',
  '/api/v1/vc.remote.online': 'handleGitRemoteOnline',
  '/api/v1/vc.sync.check': 'handleGitSyncCheck',
  '/api/v1/vc.sync.write': 'handleGitSyncWrite',
  '/api/v1/vc.submodules.read': 'handleGitSubmodules',
  '/api/v1/vc.submodule.check': 'handleGitSubmoduleCheck',
  '/api/v1/vc.submodule.write': 'handleGitSubmoduleWrite',
  '/api/v1/vc.submodule.task': 'handleGitSubmoduleTask',
  '/api/v1/vc.conflicts.read': 'handleGitConflicts',
  '/api/v1/vc.conflict.check': 'handleGitConflictCheck',
  '/api/v1/vc.conflict.write': 'handleGitConflictWrite',
  '/api/v1/vc.rebase.read': 'handleGitRebaseRead',
  '/api/v1/vc.rebase.check': 'handleGitRebaseCheck',
  '/api/v1/vc.rebase.write': 'handleGitRebaseWrite',
  '/api/v1/vc.undo.check': 'handleGitUndoCheck',
  '/api/v1/vc.undo.write': 'handleGitUndoWrite',
  '/api/v1/vc.note.check': 'handleGitNoteCheck',
  '/api/v1/vc.note.write': 'handleGitNoteWrite',
  '/api/v1/vc.rewrite.preview': 'handleGitRewritePreview',
  '/api/v1/vc.rewrite.check': 'handleGitRewriteCheck',
  '/api/v1/vc.rewrite.run': 'handleGitRewriteRun',
  '/api/v1/vc.clone.check': 'handleGitCloneCheck',
  '/api/v1/vc.clone.write': 'handleGitCloneWrite',
  '/api/v1/vc.migrate.check': 'handleGitMigrateCheck',
  '/api/v1/vc.migrate.write': 'handleGitMigrateWrite',
  '/api/v1/vc.config.read': 'handleGitConfigRead',
  '/api/v1/vc.config.check': 'handleGitConfigCheck',
  '/api/v1/vc.config.write': 'handleGitConfigWrite',
  '/api/v1/vc.diagnostics.read': 'handleGitDiagnosticsRead',
  '/api/v1/vc.diagnostics.check': 'handleGitDiagnosticsCheck',
  '/api/v1/vc.diagnostics.write': 'handleGitDiagnosticsWrite',
  '/api/v1/vc.platform.read': 'handleGitPlatformRead',
  '/api/v1/vc.platform.check': 'handleGitPlatformCheck',
  '/api/v1/vc.platform.run': 'handleGitPlatformRun',
  '/api/v1/vc.platform.requestPull': 'handleGitRequestPull',
  '/api/v1/vc.platform.patchFiles': 'handleGitPatchFiles',
  '/api/v1/vc.maintenance.read': 'handleGitMaintenanceRead',
  '/api/v1/vc.maintenance.check': 'handleGitMaintenanceCheck',
  '/api/v1/vc.maintenance.write': 'handleGitMaintenanceWrite',
} as const satisfies Record<VcRoutePath, `handleGit${string}`>)

export type VcHandlerName = (typeof VC_ROUTE_HANDLERS)[VcRoutePath]

/** Git 版本控制接口统一请求载荷基准形状。 */
export interface VcRequestPayload {
  cwd?: string
  [key: string]: unknown
}

/** Git 写预检请求常用入参结构。 */
export interface VcWriteCheckRequest extends VcRequestPayload {
  op?: string
  remote?: string
  plan?: Record<string, unknown>
}

/** Git 暂存/取消暂存请求常用入参结构。 */
export interface VcStageRequest extends VcRequestPayload {
  paths?: string[]
}

/** Git 提交请求常用入参结构。 */
export interface VcCommitRequest extends VcRequestPayload {
  ticketId?: string
  requestId?: string
  message?: string
  plan?: Record<string, unknown>
}

/** Git 分支预检与写请求常用入参结构。 */
export interface VcBranchRequest extends VcRequestPayload {
  op?: string
  name?: string
  from?: string
  to?: string
  rev?: string
  target?: string
  mode?: string
  message?: string
  upstream?: string
  branch?: string
  text?: string
  force?: boolean
  unset?: boolean
  ticketId?: string
  requestId?: string
  confirmed?: boolean
}

/** Git 长任务启动、查询与取消请求结构。 */
export interface VcTaskStartRequest extends VcRequestPayload {
  op?: string
  args?: Record<string, unknown>
  requestId?: string
  confirm?: boolean
  stdinFile?: { path: string; sizeBytes: number; sha256: string }
}

export interface VcTaskQueryRequest extends VcRequestPayload {
  taskId?: string
}

export interface VcTaskCancelRequest extends VcRequestPayload {
  taskId?: string
}

/** Git 克隆预检与写请求结构。 */
export interface VcCloneRequest extends VcRequestPayload {
  op?: 'start' | 'cleanup' | string
  url?: string
  dir?: string
  depth?: number
  branch?: string
  recurseSubmodules?: boolean
  shallowSubmodules?: boolean
  offline?: boolean
  ticketId?: string
  requestId?: string
  confirmed?: boolean
}

/**
 * Git 版本控制底层领域回包完整形状。
 *
 * 约定：Git 域拥有丰富的结构化业务字段（如 `kind`、`reason`、`ticket`、`decision`、
 * `conflicts`、`summary`、`blocked`、`task`、`tasks`、`screen`、`error` 等），
 * 服务端 `VersionControlService` 将底层 `handleGit*` 的返回对象原样封装在 `ApiOk` 中透出，
 * 以确保原生前端与全部领域门禁能够 100% 无损读取各类业务状态与预检/冲突明细。
 */
export interface VcResponsePayload {
  ok?: boolean
  kind?: string
  code?: string
  reason?: string
  error?: unknown
  ticket?: Record<string, unknown>
  decision?: Record<string, unknown>
  screen?: Record<string, unknown>
  conflicts?: unknown[]
  summary?: Record<string, unknown>
  blocked?: boolean
  task?: Record<string, unknown>
  tasks?: Array<Record<string, unknown>>
  [key: string]: unknown
}

/** 69 条 Git 版本管理路由路径到强类型请求/响应载荷的映射表（用于并入 WebRouteMap）。 */
export type VcRouteMap = {
  [P in VcRoutePath]: {
    req: P extends '/api/v1/vc.write.check'
      ? VcWriteCheckRequest
      : P extends '/api/v1/vc.stage' | '/api/v1/vc.unstage'
        ? VcStageRequest
        : P extends '/api/v1/vc.commit'
          ? VcCommitRequest
          : P extends '/api/v1/vc.branch.check' | '/api/v1/vc.branch.write'
            ? VcBranchRequest
            : P extends '/api/v1/vc.task.start'
              ? VcTaskStartRequest
              : P extends '/api/v1/vc.task.query'
                ? VcTaskQueryRequest
                : P extends '/api/v1/vc.task.cancel'
                  ? VcTaskCancelRequest
                  : P extends '/api/v1/vc.clone.check' | '/api/v1/vc.clone.write'
                    ? VcCloneRequest
                    : VcRequestPayload
    res: VcResponsePayload
  }
}
