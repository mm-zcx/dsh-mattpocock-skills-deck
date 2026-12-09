/**
 * src/server/http/index.ts —— Sidecar 双通道传输层边界入口（阶段一 #02 立边界，#04/#05/#07 接入导出）
 *
 * 架构红线（由 .dependency-cruiser.ts 的 server-http-no-deep-room-import 机器锁死）：
 * 本目录只允许调用 src/server/services/ 应用服务与共享契约，严禁越层直连后端房间实现或 SQLite 持久化层。
 * 临时兼容桥 legacy-rpc-compat 保持物理隔离，不在此统一聚合导出，仅由 sidecar-main 直接引用。
 */

export {
  IPC_ROUTES,
  WEB_ROUTES,
  type ApiResult,
  type IpcRouteMap,
  type WebRouteMap,
} from '../../shared/api-contract/index.js'

export {
  atomicWriteDiscoveryFile,
  isAllowedLoopbackHostHeader,
  startInternalIpcServer,
  verifyTimingSafeBearer,
  type AtomicWriteDiscoveryOptions,
  type InternalIpcHandlers,
  type InternalIpcServer,
  type InternalIpcServerOptions,
  type IpcDiagnosticEvent,
  type IpcHandlerReturn,
} from './ipc-server.js'

export {
  createWebRouteHandler,
  registerWebRoutes,
  type ExactWebRouteHandler,
  type SidecarAppLike,
  type WebRoutesOptions,
} from './web-routes.js'
