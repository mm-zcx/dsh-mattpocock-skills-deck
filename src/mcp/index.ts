/**
 * src/mcp/index.ts —— 无状态薄 MCP 代理层契约边界入口（阶段一 #02 立边界，#04/#06 增量接入实现）
 *
 * 本模块仅引用共享 API 契约与持久化目录纯推导模块，严禁引入任何服务端或领域实现。
 */

export {
  DISCOVERY_FILE_NAME,
  DISCOVERY_SCHEMA_VERSION,
  IPC_DECK_TOOLS,
  IPC_ROUTES,
  IPC_WRITE_DECK_TOOLS,
  isDiscoveryFile,
  isWriteDeckTool,
  type ApiResult,
  type DeckToolName,
  type DiscoveryFile,
  type IpcRouteMap,
  type SidecarUnreachablePayload,
} from '../shared/api-contract/index.js'

export {
  resolveDiscoveryFilePath,
  resolveHostWorkspaceFilePath,
  resolvePluginDataDir,
  resolveUiPrefsFilePath,
} from '../shared/plugin-data-dir.js'

export {
  createThinMcpIpcClient,
  DEFAULT_HEALTH_CHECK_TIMEOUT_MS,
  DEFAULT_IPC_BACKOFF_SCHEDULE_MS,
  DEFAULT_IPC_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_CONNECT_WAIT_MS,
  isSidecarUnreachablePayload,
  SidecarIpcProtocolError,
  SidecarWriteDisconnectedError,
  type IpcClientDiagnosticEvent,
  type ThinMcpIpcClient,
  type ThinMcpIpcClientOptions,
  type ThinMcpResult,
} from './ipc-client.js'

export {
  createThinWorkspaceResolver,
  fileUriToLocalPath,
  type ThinWorkspaceResolver,
  type ThinWorkspaceResolverOptions,
} from './workspace-resolver.js'

export {
  createThinMcpServer,
  MCP_APP_MIME,
  parseThinMcpCliArgs,
  redirectConsoleToStderr,
  runThinMcpCli,
  STATUS_APP_URI,
  SUGGEST_APP_URI,
  type ThinMcpCliConfig,
  type ThinMcpServer,
  type ThinMcpServerOptions,
} from './server.js'
