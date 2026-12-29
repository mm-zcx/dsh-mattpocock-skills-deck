/**
 * src/web/shell/prompt-delivery.ts —— 壳层统一提示词送达策略（含跨项目新会话防串台保护）
 *
 * 约定：
 *   1. `new-session` 模式优先走 `/api/v1/shell.startConversation` 精确路由到目标工作区项目；
 *   2. 若目标工作区无会话映射（`project_id_not_found`）或与宿主工作区不同且失败，
 *      改走复制提示词并提示用户，严禁回退 `host.startConversation` 串台到其他项目；
 *   3. `context` / `send` 模式沿用原生宿主桥接与剪贴板回退。
 */

import type { WebApiClient } from '../api/client.js'
import type { LocaleCode, SendMode } from '../inline/shared-prefs.js'
import { canonicalizeWorkspaceCwd } from '../state/store.js'
import type { DeliverPromptOptions } from './feature-props.js'
import { tr } from './i18n.js'
import {
  formatConversationPromptWithTitle,
  type PromptDeliveryOutcome,
  type SidecarHostBridge,
} from './sidecar-host.js'

export interface PromptDeliveryDeps {
  readonly api: WebApiClient
  readonly host: SidecarHostBridge
  readonly locale: LocaleCode
  readonly activeCwd: string
  readonly hostCwd: string
  readonly defaultSendMode: SendMode
  readonly flashToast: (message: string) => void
}

/** 按目标模式送达提示词到宿主对话或新会话，并统一弹出中文/英文反馈提示。 */
export async function executePromptDelivery(
  deps: PromptDeliveryDeps,
  text: string,
  opts: DeliverPromptOptions = {},
): Promise<PromptDeliveryOutcome> {
  const { api, host, locale, activeCwd, hostCwd, defaultSendMode, flashToast } = deps
  const targetMode = opts.mode && opts.mode !== 'auto' ? opts.mode : defaultSendMode

  if (targetMode === 'new-session') {
    const cleanText = String(text || '').trim()
    if (!cleanText) return { ok: false, via: 'empty' }
    const targetCwd = (opts.cwd || activeCwd || '').trim()
    const cleanTitle = (opts.title || opts.label || '').trim() || 'MattSkillsDeck'

    if (targetCwd) {
      const res = await api.call(
        '/api/v1/shell.startConversation',
        { cwd: targetCwd, message: cleanText, title: cleanTitle },
        { workspaceScoped: false, domain: 'start-conversation', skipReconnectProbe: true },
      )
      if (res.ok) {
        if (res.data.conversationId) host.openConversation?.(res.data.conversationId)
        flashToast(tr(locale, 'toast.newSessionOpened'))
        return { ok: true, via: 'new-session', id: res.data.conversationId }
      }

      const hostCanon = hostCwd ? canonicalizeWorkspaceCwd(hostCwd) : ''
      const targetCanon = canonicalizeWorkspaceCwd(targetCwd)
      const isCrossProjectBlocked =
        res.error.detail?.reason === 'project_id_not_found'
        || (Boolean(hostCanon) && hostCanon !== targetCanon)

      if (isCrossProjectBlocked) {
        const payload = formatConversationPromptWithTitle(cleanText, cleanTitle)
        const copied = host.copyText ? await host.copyText(payload) : false
        flashToast(
          locale === 'zh'
            ? (copied
                ? '未找到目标项目的会话映射，已复制提示词，避免串台到其他项目'
                : '未找到目标项目的会话映射，且复制提示词失败，避免串台到其他项目')
            : (copied
                ? 'Target project conversation mapping not found; prompt copied to avoid cross-project mix-up'
                : 'Target project conversation mapping not found; failed to copy prompt'),
        )
        return { ok: copied, via: copied ? 'clipboard' : 'failed', error: res.error.message }
      }
    }

    const fallback = await host.startConversation(cleanText, cleanTitle)
    if (fallback.ok) flashToast(tr(locale, 'toast.newSessionOpened'))
    return fallback
  }

  if (targetMode === 'context') {
    const res = await host.replaceOrAddContext(text, {
      label: opts.label,
      cwd: opts.cwd || activeCwd,
      commentId: opts.commentId,
    })
    if (res.ok) flashToast(tr(locale, 'toast.injected'))
    return res
  }

  const res = await host.sendMessage(text)
  if (res.ok) {
    flashToast(res.via === 'clipboard' ? tr(locale, 'toast.copiedFallback') : tr(locale, 'toast.injected'))
  }
  return res
}
