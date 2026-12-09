/**
 * src/web/shell/feature-props.ts —— 阶段二波次三业务页签统一懒加载插槽契约
 *
 * 约定（供 #05 任务板、#06 环境检查、#07 设置与日志零冲突并行接入）：
 *   1. 三个业务入口 src/web/features/{board,checks,settings}/index.tsx 均默认导出接收 FeatureTabProps 的组件；
 *   2. 本文件仅通过 import type 依赖壳层与状态层类型，确保各业务分包与 AppShell 保持单向无环依赖图。
 */

import type { WebApiClient } from '../api/client.js'
import type { LocaleCode } from '../inline/shared-prefs.js'
import type { AppTabId, WebClientStore } from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import type { RenderPromptFn, TranslateFn } from './i18n.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from './sidecar-host.js'

export type DeliverPromptMode = 'auto' | 'send' | 'context' | 'new-session'

export interface DeliverPromptOptions {
  /** 送达模式：auto 遵循当前共享偏好 sendMode；也可显式指定 send / context / new-session。 */
  readonly mode?: DeliverPromptMode
  /** 上下文胶囊标题或新开会话首行语义标题。 */
  readonly label?: string
  readonly title?: string
  readonly cwd?: string
  readonly commentId?: string
}

export interface FeatureTabProps {
  readonly store: WebClientStore
  readonly api: WebApiClient
  readonly host: SidecarHostBridge
  readonly sync: SyncController
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly activeCwd: string
  readonly flashToast: (message: string) => void
  readonly deliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly navigateTab: (tab: AppTabId) => void
}
