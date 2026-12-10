/**
 * src/web/index.ts —— 原生模块化 Sidecar 前端层公共契约与壳层出口
 *
 * 仅允许依赖纯前端模块与 src/shared/ 共享契约真源，严禁引入 Node 内置模块、后端实现或旧 src/client/；
 * 亦不在此导出含 CSS import 的 main.tsx，以便测试直载零配置运行。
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

export {
  DEFAULT_HEALTH_BACKOFF_MS,
  createWebApiClient,
  isStaleOrAbortedResult,
  type ConnectionChangeDetail,
  type ConnectionStatus,
  type FetchLike,
  type WebApiClient,
  type WebApiClientOptions,
  type WebApiRequestOptions,
} from './api/client.js'

export {
  DEFAULT_WORKSPACE_DRAFT,
  canonicalizeWorkspaceCwd,
  createClientStore,
  summarizeWorkspaceCounts,
  useClientStore,
  type AppTabId,
  type ClientStateModel,
  type QuickFilterKind,
  type SyncState,
  type ThemeMode,
  type TicketFilterState,
  type ViewPrivateState,
  type WebClientStore,
  type WebClientStoreOptions,
  type WorkspaceChecksState,
  type WorkspaceDraftState,
  type WorkspaceFollowMode,
  type WorkspaceNotificationsState,
  type WorkspaceProjectionState,
  type WorkspaceStatusCounts,
} from './state/store.js'

export {
  createSyncController,
  isPaneVisible,
  isWindowFocused,
  type SyncController,
  type SyncControllerOptions,
  type VisibilityDocumentLike,
  type VisibilityWindowLike,
} from './state/sync-controller.js'

export {
  WORKSPACE_INIT_TIMEOUT_MS,
  createSidecarHostBridge,
  decodeWorkspaceUri,
  decodeWorkspaceUriList,
  formatConversationPromptWithTitle,
  toFileUri,
  type ContextCommentOptions,
  type PromptDeliveryOutcome,
  type SidecarHostBridge,
  type SidecarHostBridgeOptions,
  type SidecarHostCapabilities,
  type SidecarWindowAgentApi,
  type SidecarWindowApi,
  type SidecarWindowUiApi,
} from './shell/sidecar-host.js'

export {
  classifyThemeFromBackground,
  computeRelativeLuminance,
  detectThemeFromDocument,
  parseCssColorToRgb,
  startThemeProbe,
  type ProbeThemeMode,
  type RgbTuple,
  type ThemeProbeHandle,
  type ThemeProbeOptions,
} from './shell/theme-probe.js'

export {
  buildLanguageFallbackChain,
  createTranslator,
  getPromptEntry,
  getPromptFragment,
  getSupportedLocales,
  renderPrompt,
  tr,
  type LocaleKey,
  type LocaleLang,
  type PromptTemplateEntry,
  type PromptTemplateId,
  type RenderPromptFn,
  type TemplateVars,
  type TranslateFn,
} from './shell/i18n.js'

export type {
  DeliverPromptMode,
  DeliverPromptOptions,
  FeatureTabProps,
} from './shell/feature-props.js'

export {
  AppShell,
  type AppShellFeatureOverrides,
  type AppShellProps,
} from './shell/AppShell.js'

export {
  PREF_KEY_AUTO_INLINE_BAR,
  PREF_KEY_LOCALE,
  PREF_KEY_PANE_BAR_POS,
  PREF_KEY_SEND_MODE,
  parseAutoInlineBar,
  parseLocale,
  parsePaneBarPos,
  parseSendMode,
  parseSharedPrefs,
  serializeAutoInlineBar,
  type LocaleCode,
  type PaneBarPos,
  type SendMode,
  type SharedPrefsSnapshot,
} from './inline/shared-prefs.js'
