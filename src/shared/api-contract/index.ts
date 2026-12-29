/**
 * src/shared/api-contract/index.ts —— Sidecar 服务端、薄 MCP 代理与原生前端三方共享的接口契约真源
 *
 * 为什么所有跨进程与前后端接口契约都收敛在这个单一自包含文件中：
 *   1. 单一类型真源：Sidecar Web 通道（/api/v1/*）、Sidecar 内部 IPC 通道（/ipc/v1/*）、
 *      发现文件结构与十种统一业务/运行时错误码只在此定义一次，三端通过编译器直接校验对齐，
 *      彻底杜绝旧版弱类型 Record<string, any> 与手抄字段漂移。
 *   2. 顺应平台物理约束：Antigravity 的 SidecarApp 路由表仅支持 Map.has(pathname) 精确匹配，
 *      不支持 REST 路径参数或通配符，因此全量路由统一冻结为精确路径动作风格（/api/v1/<域>.<动作>
 *      与 /ipc/v1/<域>.<动作>），写操作一律采用 POST。
 *   3. 严格零外部与同层依赖：不引入任何 Node 内置模块、第三方包或其它 src/shared/* 文件，
 *      既保证浏览器侧与服务端两侧均可直接静态导入，又 100% 遵守 same-layer-import-shared 铁律。
 *
 * 关联定版：
 *   - docs/adr/20261209-single-core-sidecar-and-thin-mcp.md
 *   - docs/adr/20261209-domain-decoupling-and-service-boundary.md
 */

// ---------------------------------------------------------------------------
// 一、十种冻结错误码与统一响应信封
// ---------------------------------------------------------------------------

/**
 * 全站冻结的十种稳定业务与运行时错误码。
 *
 * 约定：禁止在服务端或前端随意拼接未登记的错误码字符串；新增错误分类必须先修订领域解耦 ADR，
 * 再同步更新本常量与联合类型。
 */
export const API_ERROR_CODES = Object.freeze([
  'invalid_input',
  'workspace_not_found',
  'backend_unselected',
  'backend_unsupported',
  'rate_limited',
  'auth_required',
  'conflict',
  'timeout',
  'runtime_unavailable',
  'internal',
] as const)

export type ApiErrorCode = (typeof API_ERROR_CODES)[number]

const API_ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(API_ERROR_CODES)

/** 运行时判定任意值是否属于十种冻结错误码之一（用于跨进程反序列化防线）。 */
export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && API_ERROR_CODE_SET.has(value)
}

/** 成功响应的可选元信息：快照修订号、服务端耗时以及是否处于降级态。 */
export interface ApiMeta {
  rev?: number
  latencyMs?: number
  degraded?: boolean
}

/** 失败响应的结构化错误体：携带稳定错误码、人类可直接阅读的说明、是否允许重试及补充上下文。 */
export interface ApiError {
  code: ApiErrorCode
  message: string
  retryable?: boolean
  detail?: Record<string, unknown>
}

export interface ApiOk<T> {
  ok: true
  data: T
  meta?: ApiMeta
}

export interface ApiErr {
  ok: false
  error: ApiError
}

/** Sidecar Web 通道与内部 IPC 通道统一的响应信封。 */
export type ApiResult<T> = ApiOk<T> | ApiErr

/** 构造统一成功信封，meta 缺省时不挂载空属性以保持传输负载精简。 */
export function apiOk<T>(data: T, meta?: ApiMeta): ApiOk<T> {
  return meta !== undefined ? { ok: true, data, meta } : { ok: true, data }
}

/** 构造统一失败信封，保证错误码必为十种合法枚举之一。 */
export function apiErr(
  code: ApiErrorCode,
  message: string,
  opts?: { retryable?: boolean; detail?: Record<string, unknown> },
): ApiErr {
  const error: ApiError = { code, message }
  if (opts?.retryable !== undefined) error.retryable = opts.retryable
  if (opts?.detail !== undefined) error.detail = opts.detail
  return { ok: false, error }
}

/** 启动自检检测到内置 SQLite 不可用时对外返回的固定诊断码。 */
export const DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE = 'runtime-sqlite-unavailable' as const

// ---------------------------------------------------------------------------
// 二、发现文件契约与单核不可达结构化错误
// ---------------------------------------------------------------------------

/** 发现文件协议版本号；结构发生破坏性变更时递增，供新旧进程安全识别。 */
export const DISCOVERY_SCHEMA_VERSION = 1 as const

/** 发现文件固定文件名，位于共享插件持久化数据目录根下（${PLUGIN_DATA}/sidecar-ipc.json）。 */
export const DISCOVERY_FILE_NAME = 'sidecar-ipc.json' as const

/**
 * 唯一 Sidecar 守护进程就绪后原子写入磁盘的发现文件内容。
 *
 * host 强制固定为本机回环地址 127.0.0.1（严禁绑定 0.0.0.0）；
 * token 为每次启动随机生成的 256 位十六进制串（64 个小写十六进制字符），永不落诊断日志。
 */
export interface DiscoveryFile {
  schemaVersion: 1
  pid: number
  instanceId: string
  startedAt: number
  host: '127.0.0.1'
  port: number
  token: string
  pluginVersion: string
}

const TOKEN_HEX_64_RE = /^[0-9a-f]{64}$/i

/**
 * 严格校验从磁盘读取的发现文件 JSON 是否结构完整且合法。
 *
 * 反例防护：端口为 0 或超过 65535、host 不是 127.0.0.1、token 长度不足 64 位十六进制、
 * pid 非正整数或 schemaVersion 不匹配，均判为非法，触发薄 MCP 代理重新等待/退避。
 */
export function isDiscoveryFile(value: unknown): value is DiscoveryFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.schemaVersion !== DISCOVERY_SCHEMA_VERSION) return false
  if (typeof rec.pid !== 'number' || !Number.isInteger(rec.pid) || rec.pid <= 0) return false
  if (typeof rec.instanceId !== 'string' || rec.instanceId.trim().length === 0) return false
  if (typeof rec.startedAt !== 'number' || !Number.isFinite(rec.startedAt) || rec.startedAt <= 0) return false
  if (rec.host !== '127.0.0.1') return false
  if (typeof rec.port !== 'number' || !Number.isInteger(rec.port) || rec.port < 1 || rec.port > 65535) return false
  if (typeof rec.token !== 'string' || !TOKEN_HEX_64_RE.test(rec.token)) return false
  if (typeof rec.pluginVersion !== 'string' || rec.pluginVersion.trim().length === 0) return false
  return true
}

/** 薄 MCP 代理在 4 秒退避窗口内仍无法连接唯一 Sidecar 时诚实返回的结构化负载（绝不回退双核）。 */
export interface SidecarUnreachablePayload {
  status: 'unavailable'
  reason: 'sidecar-unreachable'
  message: string
  hints: string[]
}

// ---------------------------------------------------------------------------
// 三、精确路径路由描述与运行时自检摘要
// ---------------------------------------------------------------------------

export type HttpRouteMethod = 'GET' | 'POST'

export interface RouteDescriptor {
  readonly path: string
  readonly method: HttpRouteMethod
}

/** 运行时版本与内置 SQLite 自检结论（供内部 IPC 健康检查与 Web 通道健康接口共用）。 */
export interface RuntimeHealthInfo {
  nodeVersion: string
  electronVersion: string | null
  sqliteAvailable: boolean
  sqliteError?: string
  diagnosticCode?: typeof DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE
}

// ---------------------------------------------------------------------------
// 四、Sidecar 内部 IPC 通道精确路径路由契约（/ipc/v1/*，一期冻结 4 条）
// ---------------------------------------------------------------------------

/** 全部 10 个通过薄 MCP 代理转发至唯一 Sidecar 执行的工单工具名称。 */
export const IPC_DECK_TOOLS = Object.freeze([
  'deck_context',
  'deck_issue_get',
  'deck_map_snapshot',
  'deck_issue_list',
  'deck_issue_create',
  'deck_map_plan_create',
  'deck_map_link',
  'deck_issue_patch',
  'deck_issue_report',
  'deck_work_route',
] as const)

export type DeckToolName = (typeof IPC_DECK_TOOLS)[number]

/**
 * 写类工单工具名单：建连前失败允许按 4 秒退避重试，但请求一旦发给 Sidecar 后遭遇连接中断，
 * 薄 MCP 代理严禁自动重发，必须诚实提示先查询确认落盘状态，彻底杜绝重复建票或写脏数据。
 */
export const IPC_WRITE_DECK_TOOLS = Object.freeze([
  'deck_issue_create',
  'deck_map_plan_create',
  'deck_issue_patch',
  'deck_map_link',
] as const)

export type WriteDeckToolName = (typeof IPC_WRITE_DECK_TOOLS)[number]

const WRITE_DECK_TOOL_SET: ReadonlySet<string> = new Set<string>(IPC_WRITE_DECK_TOOLS)

/** 判断指定工单工具是否属于不可自动重发的写类工具。 */
export function isWriteDeckTool(toolName: string): toolName is WriteDeckToolName {
  return WRITE_DECK_TOOL_SET.has(toolName)
}

/** Sidecar 内部 IPC 通道 4 条冻结路由表（零路径参数、零通配符）。 */
export const IPC_ROUTES = Object.freeze({
  health: Object.freeze({ path: '/ipc/v1/health', method: 'GET' as const }),
  deckExec: Object.freeze({ path: '/ipc/v1/deck.exec', method: 'POST' as const }),
  statusBarRead: Object.freeze({ path: '/ipc/v1/statusBar.read', method: 'POST' as const }),
  prefsMutate: Object.freeze({ path: '/ipc/v1/prefs.mutate', method: 'POST' as const }),
} as const satisfies Record<string, RouteDescriptor>)

export type IpcRouteKey = keyof typeof IPC_ROUTES
export type IpcRoutePath = (typeof IPC_ROUTES)[IpcRouteKey]['path']

export interface IpcHealthData {
  pid: number
  instanceId: string
  startedAt: number
  pluginVersion: string
  runtime: RuntimeHealthInfo
}

export interface IpcDeckExecRequest {
  tool: DeckToolName
  args?: Record<string, unknown>
  cwd?: string
  sessionId?: string
  conversationId?: string
}

export interface IpcDeckExecData {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

export interface IpcStatusBarReadRequest {
  cwd?: string
  conversationId?: string
  forceRefresh?: boolean
}

export interface StatusBarCounts {
  ready: number
  bugs: number
  diagnostics: number
  checksPassed: number
  checksTotal: number
}

export interface IpcStatusBarReadData {
  cwd: string
  workspaceName: string
  backendId: string | null
  counts: StatusBarCounts
  prefs: Record<string, string>
  updatedAt: number
  degraded?: boolean
}

export type IpcPrefsMutateRequest =
  | { action: 'get' }
  | { action: 'set'; key: string; value: string }
  | { action: 'remove'; key: string }

export interface IpcPrefsMutateData {
  prefs: Record<string, string>
}

/** 内部 IPC 路由名到强类型请求/响应载荷的编译期映射表。 */
export interface IpcRouteMap {
  '/ipc/v1/health': { req: undefined; res: IpcHealthData }
  '/ipc/v1/deck.exec': { req: IpcDeckExecRequest; res: IpcDeckExecData }
  '/ipc/v1/statusBar.read': { req: IpcStatusBarReadRequest; res: IpcStatusBarReadData }
  '/ipc/v1/prefs.mutate': { req: IpcPrefsMutateRequest; res: IpcPrefsMutateData }
}

// ---------------------------------------------------------------------------
// 五、Sidecar Web 通道精确路径路由契约（/api/v1/<域>.<动作>，覆盖 7 大服务域）
// ---------------------------------------------------------------------------

/**
 * Sidecar Web 通道精确路径路由总表。
 *
 * 约定：
 *   - 所有路径均以 `/api/v1/` 开头，禁止包含冒号参数（`:id`）或通配符（`*`）；
 *   - 除纯只读健康检查外，其余动作均采用 POST 携带强类型 JSON 载荷并经宿主 Web 令牌校验。
 */
export const WEB_ROUTES = Object.freeze({
  // 域 1：健康检查与运行时诊断
  health: Object.freeze({ path: '/api/v1/health', method: 'GET' as const }),

  // 域 2：工作区、后端选择与标签配色
  workspaceList: Object.freeze({ path: '/api/v1/workspace.list', method: 'POST' as const }),
  workspaceDetect: Object.freeze({ path: '/api/v1/workspace.detect', method: 'POST' as const }),
  workspaceSelectBackend: Object.freeze({ path: '/api/v1/workspace.selectBackend', method: 'POST' as const }),
  workspaceLabelColorsList: Object.freeze({ path: '/api/v1/workspace.labelColors.list', method: 'POST' as const }),
  workspaceLabelColorsSave: Object.freeze({ path: '/api/v1/workspace.labelColors.save', method: 'POST' as const }),
  workspaceAttention: Object.freeze({ path: '/api/v1/workspace.attention', method: 'POST' as const }),

  // 域 3：快照、增量变更、手动刷新与通知
  snapshotRead: Object.freeze({ path: '/api/v1/snapshot.read', method: 'POST' as const }),
  snapshotChanges: Object.freeze({ path: '/api/v1/snapshot.changes', method: 'POST' as const }),
  snapshotRefresh: Object.freeze({ path: '/api/v1/snapshot.refresh', method: 'POST' as const }),
  notificationsList: Object.freeze({ path: '/api/v1/notifications.list', method: 'POST' as const }),
  notificationsAck: Object.freeze({ path: '/api/v1/notifications.ack', method: 'POST' as const }),

  // 域 4：工单详情、写操作、地图投影、交接与工作路线
  ticketsDetail: Object.freeze({ path: '/api/v1/tickets.detail', method: 'POST' as const }),
  ticketsCreate: Object.freeze({ path: '/api/v1/tickets.create', method: 'POST' as const }),
  ticketsPatch: Object.freeze({ path: '/api/v1/tickets.patch', method: 'POST' as const }),
  ticketsComments: Object.freeze({ path: '/api/v1/tickets.comments', method: 'POST' as const }),
  ticketsMapDetail: Object.freeze({ path: '/api/v1/tickets.mapDetail', method: 'POST' as const }),
  ticketsHandover: Object.freeze({ path: '/api/v1/tickets.handover', method: 'POST' as const }),
  ticketsWorkRoute: Object.freeze({ path: '/api/v1/tickets.workRoute', method: 'POST' as const }),

  // 域 5：环境检查链与双语技能
  checksList: Object.freeze({ path: '/api/v1/checks.list', method: 'POST' as const }),
  checksRun: Object.freeze({ path: '/api/v1/checks.run', method: 'POST' as const }),
  skillsList: Object.freeze({ path: '/api/v1/skills.list', method: 'POST' as const }),
  skillsReadDoc: Object.freeze({ path: '/api/v1/skills.readDoc', method: 'POST' as const }),

  // 域 6：本机设置、偏好与诊断日志
  settingsGet: Object.freeze({ path: '/api/v1/settings.get', method: 'POST' as const }),
  settingsSet: Object.freeze({ path: '/api/v1/settings.set', method: 'POST' as const }),
  prefsGet: Object.freeze({ path: '/api/v1/prefs.get', method: 'POST' as const }),
  prefsSet: Object.freeze({ path: '/api/v1/prefs.set', method: 'POST' as const }),
  prefsRemove: Object.freeze({ path: '/api/v1/prefs.remove', method: 'POST' as const }),
  logsStatus: Object.freeze({ path: '/api/v1/logs.status', method: 'POST' as const }),
  logsExport: Object.freeze({ path: '/api/v1/logs.export', method: 'POST' as const }),
  logsOpenDir: Object.freeze({ path: '/api/v1/logs.openDir', method: 'POST' as const }),
  logsSwitchSet: Object.freeze({ path: '/api/v1/logs.switch.set', method: 'POST' as const }),
  logsClear: Object.freeze({ path: '/api/v1/logs.clear', method: 'POST' as const }),
  logsBatch: Object.freeze({ path: '/api/v1/logs.batch', method: 'POST' as const }),

  // 域 7：本机目录打开、路径选择器与按目标工作区开启新会话
  shellOpenPath: Object.freeze({ path: '/api/v1/shell.openPath', method: 'POST' as const }),
  shellPickDirectory: Object.freeze({ path: '/api/v1/shell.pickDirectory', method: 'POST' as const }),
  shellOpenExternal: Object.freeze({ path: '/api/v1/shell.openExternal', method: 'POST' as const }),
  shellStartConversation: Object.freeze({ path: '/api/v1/shell.startConversation', method: 'POST' as const }),
} as const satisfies Record<string, RouteDescriptor>)

export type WebRouteKey = keyof typeof WEB_ROUTES
export type WebRoutePath = (typeof WEB_ROUTES)[WebRouteKey]['path']

/** 所有绑定工作区的 Web 请求共享的基准字段。 */
export interface WorkspaceScopedRequest {
  cwd: string
}

export interface WebHealthData {
  pluginVersion: string
  instanceId: string
  startedAt: number
  runtime: RuntimeHealthInfo
}

export interface WorkspaceSummaryItem {
  cwd: string
  name: string
  backendId: string | null
  active: boolean
}

export interface WorkspaceListRequest {
  conversationId?: string
  workspaceUris?: string[]
}

export interface WorkspaceListData {
  workspaces: WorkspaceSummaryItem[]
  resolvedCwd: string | null
}

export interface WorkspaceDetectRequest extends WorkspaceScopedRequest {
  force?: boolean
}

export interface WorkspaceDetectData {
  cwd: string
  backendId: string | null
  source: string
  candidates: Array<{ id: string; available: boolean; reason?: string }>
}

export interface WorkspaceSelectBackendRequest extends WorkspaceScopedRequest {
  backendId: string | null
}

export interface WorkspaceSelectBackendData {
  cwd: string
  backendId: string | null
}

export interface LabelColorEntry {
  name: string
  color: string
  description?: string
}

export interface WorkspaceLabelColorsListData {
  cwd: string
  backendId: string | null
  rows: LabelColorEntry[]
}

export interface WorkspaceLabelColorsSaveRequest extends WorkspaceScopedRequest {
  changes: Array<{ name: string; color: string }>
}

export interface WorkspaceLabelColorsSaveData {
  cwd: string
  updated: number
  skipped: number
}

export interface WorkspaceAttentionRequest {
  windowId: string
  cwd: string | null
  visible: boolean
}

export interface WorkspaceAttentionData {
  activeRoots: string[]
  maxActiveRoots: number
}

export interface SnapshotReadRequest extends WorkspaceScopedRequest {
  view?: 'board' | 'maps' | 'summary'
}

export interface SnapshotReadData {
  cwd: string
  backendId: string | null
  rev: number
  snapshot: Record<string, unknown> | null
  updatedAt: number | null
}

export interface SnapshotChangesRequest extends WorkspaceScopedRequest {
  sinceRev: number
  etag?: string
}

export interface SnapshotChangesData {
  cwd: string
  rev: number
  changed: boolean
  etag?: string
  unchanged?: boolean
  full?: boolean
  snapshot?: Record<string, unknown> | null
}

export interface SnapshotRefreshRequest extends WorkspaceScopedRequest {
  reason?: 'manual' | 'focus' | 'write'
  force?: boolean
}

export interface SnapshotRefreshData {
  cwd: string
  accepted: boolean
  rev: number
}

export interface NotificationsListRequest {
  cwd?: string
  limit?: number
}

export interface NotificationsListData {
  items: Array<Record<string, unknown>>
  unreadCount: number
}

export interface NotificationsAckRequest {
  ids?: string[]
  all?: boolean
  cwd?: string
}

export interface NotificationsAckData {
  acknowledged: number
}

export interface TicketsDetailRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  includeComments?: boolean
}

export interface TicketsDetailData {
  ticket: Record<string, unknown>
}

export interface TicketsCreateRequest extends WorkspaceScopedRequest {
  kind: 'map' | 'map-ticket' | 'spec' | 'spec-ticket' | 'bug' | 'issue'
  title: string
  body?: string
  parentKey?: string
  effort?: string
  feature?: string
  label?: string
  labels?: string[]
  blockedBy?: string[]
}

export interface TicketsCreateData {
  key: string
  ticket: Record<string, unknown>
}

export interface TicketsPatchRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  patch: Record<string, unknown>
}

export interface TicketsPatchData {
  key: string
  ticket: Record<string, unknown>
}

export interface TicketsCommentsRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  action: 'list' | 'add'
  body?: string
}

export interface TicketsCommentsData {
  comments: Array<Record<string, unknown>>
}

export type TicketsMapDetailMode = 'projection' | 'live' | 'auto'

export type TicketsMapFeedSource = 'projection' | 'live' | 'snapshot-fallback'

/** 地图子票数据源与分页/降级元信息（供前端分层视图判断即时投影、实时刷新或快照兜底）。 */
export interface TicketsMapFeedMeta {
  source: TicketsMapFeedSource
  partial?: boolean
  truncated?: boolean
  totalCount?: number
  loadedCount?: number
  stats?: Record<string, unknown>
  stale?: boolean
  fetchedAt?: number
  reason?: string
}

export interface TicketsMapDetailRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  mode?: TicketsMapDetailMode
}

export interface TicketsMapDetailData {
  map: Record<string, unknown>
  children: Array<Record<string, unknown>>
  feedMeta?: TicketsMapFeedMeta
}

export interface TicketsHandoverRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  action: 'read' | 'write'
  note?: string
}

export interface TicketsHandoverData {
  handover: Record<string, unknown> | null
}

export interface TicketsWorkRouteRequest {
  cwd?: string
  includeStale?: boolean
}

export interface TicketsWorkRouteData {
  routes: Array<Record<string, unknown>>
}

export interface ChecksRequest extends WorkspaceScopedRequest {
  lang?: 'zh' | 'en'
  force?: boolean
}

/** 环境检查页透出的只读快照库诊断读数（字节数、票行数、读写模式与存储类别）。 */
export interface ChecksSnapshotStats {
  bytes?: number
  issueRows?: number
  mode?: 'writable' | 'readonly'
  storageKind?: string
}

export interface ChecksData {
  cwd: string
  backendId: string | null
  items: Array<Record<string, unknown>>
  passed: number
  total: number
  snapshotStats?: ChecksSnapshotStats
}

export interface SkillsListRequest {
  cwd?: string
  lang?: 'zh' | 'en'
}

export interface SkillsListData {
  skills: Array<Record<string, unknown>>
}

export interface SkillsReadDocRequest {
  skillName: string
  cwd?: string
  lang?: 'zh' | 'en' | 'both'
}

export interface SkillsReadDocData {
  skillName: string
  en?: string
  zh?: string
  path?: string
  pathZh?: string
}

export interface SettingsGetData {
  settings: Record<string, unknown>
}

export interface SettingsSetRequest {
  patch: Record<string, unknown>
}

export interface SettingsSetData {
  settings: Record<string, unknown>
}

export interface PrefsGetData {
  prefs: Record<string, string>
}

export interface PrefsSetRequest {
  key: string
  value: string
}

export interface PrefsRemoveRequest {
  key: string
}

/** 当日诊断日志的有界脱敏健康摘要（仅含计数、白名单清洗后的高频事件名与告警/错误时间戳）。 */
export interface LogHealthSummary {
  date: string
  totalLines: number
  counts: {
    info: number
    warn: number
    error: number
  }
  topEvents: Array<{ event: string; count: number }>
  latestWarnTs?: number
  latestErrorTs?: number
  truncated?: boolean
}

export interface LogsStatusData {
  enabled: boolean
  level: string
  logDir: string
  fileCount: number
  logSummary?: LogHealthSummary
}

export interface LogsExportRequest {
  cwd?: string
  days?: number
}

export interface LogsExportData {
  exportPath: string
  sizeBytes: number
}

export interface LogsOpenDirData {
  opened: boolean
  dirPath: string
}

export interface LogsSwitchSetRequest {
  enabled: boolean
}

export interface LogsSwitchSetData {
  ok: boolean
  enabled: boolean
}

export interface LogsClearRequest {
  date?: string
}

export interface LogsClearData {
  ok: boolean
  removed: number
}

export interface LogsBatchRequest {
  entries: Array<Record<string, unknown>>
  droppedCount?: number
}

export interface LogsBatchData {
  ok: boolean
  accepted: number
}

export interface ShellOpenPathRequest {
  targetPath: string
  cwd?: string
}

export interface ShellOpenPathData {
  opened: boolean
}

export interface ShellPickDirectoryRequest {
  initialDir?: string
  title?: string
}

export interface ShellPickDirectoryData {
  cancelled: boolean
  selectedPath: string | null
}

export interface ShellOpenExternalRequest {
  url: string
}

export interface ShellOpenExternalData {
  opened: boolean
}

export interface ShellStartConversationRequest extends WorkspaceScopedRequest {
  message: string
  title?: string
  model?: string
  fallbackConversationId?: string
}

export interface ShellStartConversationData {
  conversationId: string
  projectId: string
  cwd: string
  title?: string
}

/** Sidecar Web 通道路由路径到强类型请求/响应载荷的编译期映射表。 */
export interface WebRouteMap {
  '/api/v1/health': { req: undefined; res: WebHealthData }
  '/api/v1/workspace.list': { req: WorkspaceListRequest; res: WorkspaceListData }
  '/api/v1/workspace.detect': { req: WorkspaceDetectRequest; res: WorkspaceDetectData }
  '/api/v1/workspace.selectBackend': { req: WorkspaceSelectBackendRequest; res: WorkspaceSelectBackendData }
  '/api/v1/workspace.labelColors.list': { req: WorkspaceScopedRequest; res: WorkspaceLabelColorsListData }
  '/api/v1/workspace.labelColors.save': { req: WorkspaceLabelColorsSaveRequest; res: WorkspaceLabelColorsSaveData }
  '/api/v1/workspace.attention': { req: WorkspaceAttentionRequest; res: WorkspaceAttentionData }
  '/api/v1/snapshot.read': { req: SnapshotReadRequest; res: SnapshotReadData }
  '/api/v1/snapshot.changes': { req: SnapshotChangesRequest; res: SnapshotChangesData }
  '/api/v1/snapshot.refresh': { req: SnapshotRefreshRequest; res: SnapshotRefreshData }
  '/api/v1/notifications.list': { req: NotificationsListRequest; res: NotificationsListData }
  '/api/v1/notifications.ack': { req: NotificationsAckRequest; res: NotificationsAckData }
  '/api/v1/tickets.detail': { req: TicketsDetailRequest; res: TicketsDetailData }
  '/api/v1/tickets.create': { req: TicketsCreateRequest; res: TicketsCreateData }
  '/api/v1/tickets.patch': { req: TicketsPatchRequest; res: TicketsPatchData }
  '/api/v1/tickets.comments': { req: TicketsCommentsRequest; res: TicketsCommentsData }
  '/api/v1/tickets.mapDetail': { req: TicketsMapDetailRequest; res: TicketsMapDetailData }
  '/api/v1/tickets.handover': { req: TicketsHandoverRequest; res: TicketsHandoverData }
  '/api/v1/tickets.workRoute': { req: TicketsWorkRouteRequest; res: TicketsWorkRouteData }
  '/api/v1/checks.list': { req: ChecksRequest; res: ChecksData }
  '/api/v1/checks.run': { req: ChecksRequest; res: ChecksData }
  '/api/v1/skills.list': { req: SkillsListRequest; res: SkillsListData }
  '/api/v1/skills.readDoc': { req: SkillsReadDocRequest; res: SkillsReadDocData }
  '/api/v1/settings.get': { req: undefined; res: SettingsGetData }
  '/api/v1/settings.set': { req: SettingsSetRequest; res: SettingsSetData }
  '/api/v1/prefs.get': { req: undefined; res: PrefsGetData }
  '/api/v1/prefs.set': { req: PrefsSetRequest; res: PrefsGetData }
  '/api/v1/prefs.remove': { req: PrefsRemoveRequest; res: PrefsGetData }
  '/api/v1/logs.status': { req: undefined; res: LogsStatusData }
  '/api/v1/logs.export': { req: LogsExportRequest; res: LogsExportData }
  '/api/v1/logs.openDir': { req: undefined; res: LogsOpenDirData }
  '/api/v1/logs.switch.set': { req: LogsSwitchSetRequest; res: LogsSwitchSetData }
  '/api/v1/logs.clear': { req: LogsClearRequest; res: LogsClearData }
  '/api/v1/logs.batch': { req: LogsBatchRequest; res: LogsBatchData }
  '/api/v1/shell.openPath': { req: ShellOpenPathRequest; res: ShellOpenPathData }
  '/api/v1/shell.pickDirectory': { req: ShellPickDirectoryRequest; res: ShellPickDirectoryData }
  '/api/v1/shell.openExternal': { req: ShellOpenExternalRequest; res: ShellOpenExternalData }
  '/api/v1/shell.startConversation': { req: ShellStartConversationRequest; res: ShellStartConversationData }
}
