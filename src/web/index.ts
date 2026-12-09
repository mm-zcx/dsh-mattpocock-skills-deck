/**
 * src/web/index.ts —— 原生模块化 Sidecar 前端层契约边界入口（阶段一 #02 预留，阶段二起承载模块化 React 面板）
 *
 * 仅允许依赖纯前端模块与 src/shared/ 共享契约真源，严禁引入 Node 内置模块或后端实现。
 */

export {
  API_ERROR_CODES,
  WEB_ROUTES,
  isApiErrorCode,
  type ApiError,
  type ApiErrorCode,
  type ApiResult,
  type WebRouteKey,
  type WebRouteMap,
  type WebRoutePath,
} from '../shared/api-contract/index.js'
