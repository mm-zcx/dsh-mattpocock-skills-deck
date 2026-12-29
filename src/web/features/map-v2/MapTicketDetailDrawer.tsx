/**
 * src/web/features/map-v2/MapTicketDetailDrawer.tsx —— 全页子票 / 容器档案详情视图（DetailShell + SafeMarkdown + 完整编辑闭环）
 *
 * 按需调用 `POST /api/v1/tickets.detail` 加载完整正文与评论，支持 Markdown 安全渲染、
 * 7px 标签色点与增删、关闭/重开、按容器类型切换阶段/triage（`spec` 5 枚 triage，`map` 仅 wayfinder 类型与分诊回退、绝不叠加 `ready-for-agent`）、
 * 附上下文/直发/新会话送达、依赖胶囊展示及 `Ctrl/Cmd+Enter` 评论提交，写操作后即时通知刷新卡片墙。
 */

import * as React from 'react'

import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import { isStaleOrAbortedResult, type WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { DetailShell } from '../../shared/DetailShell.js'
import { SafeMarkdown } from '../../shared/safe-markdown.js'
import type { DeliverPromptOptions } from '../../shell/feature-props.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from '../../shell/sidecar-host.js'
import type { SyncController } from '../../state/sync-controller.js'
import {
  createDrawerSubmitGuard,
  resolveDrawerErrorMessage,
  shouldCloseDrawerOnKey,
  type DrawerMutationKind,
} from './map-v2-controller.js'
import type { ContainerKind } from './model/index.js'

interface DrawerComment {
  readonly author: string
  readonly body: string
  readonly createdAt: string
}

export interface DrawerBlockerRef {
  readonly key: string
  readonly title: string
  readonly state: string
}

export interface MapTicketDetailDrawerProps {
  readonly activeCwd: string
  readonly ticketKey: string
  readonly fallbackTitle: string
  readonly fallbackUrl: string
  readonly scope: { readonly effort?: string; readonly feature?: string }
  readonly containerKind?: ContainerKind
  readonly isContainerSelf?: boolean
  readonly archived?: boolean
  readonly colorOf?: Readonly<Record<string, string>>
  readonly initialBlockedBy?: readonly DrawerBlockerRef[]
  readonly api: WebApiClient
  readonly sync: SyncController
  readonly host: SidecarHostBridge
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly promptText: string
  readonly actionLabel: string
  readonly actionDisabled: boolean
  readonly onClose: () => void
  readonly onTicketMutated?: () => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly flashToast: (msg: string) => void
}

const SPEC_TRIAGE_LABELS = [
  'needs-triage',
  'needs-info',
  'ready-for-agent',
  'ready-for-human',
  'wontfix',
] as const

const MAP_WAYFINDER_LABELS = [
  'wayfinder:research',
  'wayfinder:prototype',
  'wayfinder:grilling',
  'wayfinder:task',
] as const

const MAP_TRIAGE_FALLBACK_LABELS = [
  'needs-triage',
  'needs-info',
  'ready-for-human',
] as const

function normalizeDrawerComments(raw: unknown): DrawerComment[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const out: DrawerComment[] = []
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    const authorObj = rec.author && typeof rec.author === 'object' ? (rec.author as Record<string, unknown>) : null
    const author = authorObj
      ? String(authorObj.login ?? authorObj.name ?? '')
      : (typeof rec.author === 'string' ? rec.author : '')
    out.push({
      author: author || 'user',
      body: typeof rec.body === 'string' ? rec.body : '',
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
    })
  }
  return out
}

interface DrawerLabelItem {
  readonly name: string
  readonly color: string
}

function normalizeDrawerLabels(
  raw: unknown,
  colorOf: Readonly<Record<string, string>> | undefined,
): DrawerLabelItem[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const lowerPalette: Record<string, string> = {}
  if (colorOf) {
    for (const [k, v] of Object.entries(colorOf)) {
      const hex = normalizeColor(v)
      if (hex) lowerPalette[k.toLowerCase()] = hex
    }
  }
  const out: DrawerLabelItem[] = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      const name = item.trim()
      out.push({ name, color: lowerPalette[name.toLowerCase()] ?? '' })
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const rec = item as { name: string; color?: string }
      const name = rec.name.trim()
      if (name) {
        const direct = normalizeColor(rec.color)
        out.push({ name, color: direct || lowerPalette[name.toLowerCase()] || '' })
      }
    }
  }
  return out
}

function normalizeDrawerBlockedBy(raw: unknown, fallback: readonly DrawerBlockerRef[]): DrawerBlockerRef[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...fallback]
  const out: DrawerBlockerRef[] = []
  for (const entry of raw) {
    if (typeof entry === 'string' || typeof entry === 'number') {
      const key = String(entry).trim()
      if (key) out.push({ key, title: '', state: 'open' })
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>
      const key = String(rec.key ?? rec.number ?? '').trim()
      if (!key) continue
      const title = typeof rec.title === 'string' ? rec.title.trim() : ''
      const stateRaw = typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : 'open'
      out.push({ key, title, state: stateRaw === 'closed' || stateRaw === 'merged' ? 'closed' : 'open' })
    }
  }
  return out.length > 0 ? out : [...fallback]
}

export function MapTicketDetailDrawer({
  activeCwd,
  ticketKey,
  fallbackTitle,
  fallbackUrl,
  scope,
  containerKind = 'map',
  isContainerSelf = false,
  archived = false,
  colorOf,
  initialBlockedBy = [],
  api,
  sync,
  host,
  locale,
  tr,
  promptText,
  actionLabel,
  actionDisabled,
  onClose,
  onTicketMutated,
  onDeliverPrompt,
  flashToast,
}: MapTicketDetailDrawerProps) {
  const [loading, setLoading] = React.useState(true)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [ticket, setTicket] = React.useState<Record<string, unknown> | null>(null)
  const [comments, setComments] = React.useState<DrawerComment[]>([])
  const [commentDraft, setCommentDraft] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [patching, setPatching] = React.useState(false)
  const [pendingPatchKind, setPendingPatchKind] = React.useState<DrawerMutationKind | null>(null)
  const [labelError, setLabelError] = React.useState('')
  const [commentError, setCommentError] = React.useState('')
  const [newLabelInput, setNewLabelInput] = React.useState('')
  const mountedRef = React.useRef(true)
  const submitGuardRef = React.useRef(createDrawerSubmitGuard())
  const titleRef = React.useRef<HTMLHeadingElement | null>(null)

  React.useEffect(() => {
    mountedRef.current = true
    const guard = submitGuardRef.current
    return () => {
      mountedRef.current = false
      guard.reset()
    }
  }, [])

  // 打开抽屉后将键盘焦点移入标题，方便读屏与键盘用户立即感知上下文切换。
  React.useEffect(() => {
    const el = titleRef.current
    if (el && typeof el.focus === 'function') {
      el.focus({ preventScroll: true })
    }
  }, [activeCwd, ticketKey])

  // 监听 Escape 关闭抽屉；输入法组合态或打开中的原生浮层内按键不误关抽屉。
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldCloseDrawerOnKey(event)) return
      const target = event.target as HTMLElement | null
      if (target && typeof target.closest === 'function' && target.closest('details[open]')) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handleKeyDown)
      return () => window.removeEventListener('keydown', handleKeyDown)
    }
    return undefined
  }, [onClose])

  const loadDetail = React.useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    setLabelError('')
    setCommentError('')
    const epoch = api.getSwitchEpoch()
    const res = await api.call(
      '/api/v1/tickets.detail',
      { cwd: activeCwd, key: ticketKey, ...scope, includeComments: true },
      { epoch, workspaceScoped: true, domain: 'map-v2-ticket-detail', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
    if (res.ok) {
      const rec = res.data && typeof res.data.ticket === 'object' ? res.data.ticket : null
      setTicket(rec)
      setComments(normalizeDrawerComments(rec?.comments))
    } else {
      setErrorMsg(resolveDrawerErrorMessage(res.error.message, 'load', locale))
    }
    setLoading(false)
  }, [activeCwd, api, locale, scope, ticketKey])

  React.useEffect(() => {
    submitGuardRef.current.reset()
    setTicket(null)
    setComments([])
    setCommentDraft('')
    setNewLabelInput('')
    setLabelError('')
    setCommentError('')
    setPendingPatchKind(null)
    void loadDetail()
  }, [loadDetail])

  const titleText = ticket && typeof ticket.title === 'string' && ticket.title.trim()
    ? ticket.title.trim()
    : fallbackTitle
  const bodyText = ticket && typeof ticket.body === 'string' ? ticket.body : ''
  const urlText = ticket && typeof ticket.url === 'string' && ticket.url.trim() ? ticket.url.trim() : fallbackUrl
  const labels = React.useMemo(() => normalizeDrawerLabels(ticket?.labels, colorOf), [colorOf, ticket])
  const labelLowers = React.useMemo(() => labels.map((l) => l.name.toLowerCase()), [labels])
  const blockedByList = React.useMemo(
    () => normalizeDrawerBlockedBy(ticket?.blockedBy, initialBlockedBy),
    [initialBlockedBy, ticket],
  )
  const stateRaw = ticket && typeof ticket.state === 'string' ? ticket.state.trim().toUpperCase() : ''
  const isClosed = stateRaw === 'CLOSED' || stateRaw === 'MERGED'
  const isRemoteUrl = /^https?:\/\//i.test(urlText)
  const semanticTitle = `[#${ticketKey}] ${titleText}`

  const handleOpenExternal = React.useCallback((url: string) => {
    host.openExternal(url)
  }, [host])

  // 写操作统一经同步防重锁保护，返回布尔值供表单决定是否清空输入草稿。
  const applyPatch = async (
    patch: Record<string, unknown>,
    okToast: string,
    kind: DrawerMutationKind = 'patch',
  ): Promise<boolean> => {
    if (archived || !submitGuardRef.current.tryEnter('patch')) return false
    setPatching(true)
    setPendingPatchKind(kind)
    setErrorMsg('')
    setLabelError('')
    setCommentError('')
    const epoch = api.getSwitchEpoch()
    try {
      const res = await api.call(
        '/api/v1/tickets.patch',
        { cwd: activeCwd, key: ticketKey, ...scope, patch },
        { epoch, workspaceScoped: true, domain: 'map-v2-ticket-patch' },
      )
      if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return false
      if (!res.ok) {
        const msg = resolveDrawerErrorMessage(res.error.message, kind, locale)
        // 标签失败仅渲染就近错误提示，其余变更仅渲染顶部错误条，避免同一失败出现双份 role="alert"。
        if (kind === 'label') setLabelError(msg)
        else setErrorMsg(msg)
        flashToast(msg)
        return false
      }
      const patchTicket = res.data?.ticket
      if (patchTicket && typeof patchTicket === 'object') {
        setTicket((prev) => ({ ...(prev ?? {}), ...patchTicket }))
      }
      await sync.applyWriteRev(activeCwd)
      onTicketMutated?.()
      flashToast(okToast)
      return true
    } catch (err) {
      if (!mountedRef.current || epoch !== api.getSwitchEpoch()) return false
      const msg = resolveDrawerErrorMessage(err instanceof Error ? err.message : '', kind, locale)
      if (kind === 'label') setLabelError(msg)
      else setErrorMsg(msg)
      flashToast(msg)
      return false
    } finally {
      submitGuardRef.current.leave('patch')
      if (mountedRef.current) {
        setPatching(false)
        setPendingPatchKind(null)
      }
    }
  }

  const handleSwitchMapWayfinder = (targetLabel: string) => {
    const removeLabels = labels
      .map((l) => l.name)
      .filter((name) => {
        const lower = name.toLowerCase()
        if (lower === targetLabel) return false
        return (
          (MAP_WAYFINDER_LABELS as readonly string[]).includes(lower)
          || (SPEC_TRIAGE_LABELS as readonly string[]).includes(lower)
        )
      })
    void applyPatch(
      { addLabels: [targetLabel], ...(removeLabels.length > 0 ? { removeLabels } : {}) },
      locale === 'zh' ? `阶段已切换为 ${targetLabel}` : `Stage set to ${targetLabel}`,
      'patch',
    )
  }

  const handleSwitchTriage = (triageLabel: string) => {
    void applyPatch(
      { addLabels: [triageLabel] },
      locale === 'zh' ? `状态标签已切换为 ${triageLabel}` : `Triage set to ${triageLabel}`,
      'patch',
    )
  }

  // 仅在服务端确认写入成功后清空标签输入框，避免请求失败导致草稿丢失。
  const handleAddCustomLabel = async () => {
    const clean = newLabelInput.trim()
    if (!clean || archived || patching) return
    const ok = await applyPatch(
      { addLabels: [clean] },
      locale === 'zh' ? `已添加标签：${clean}` : `Added label: ${clean}`,
      'label',
    )
    if (ok && mountedRef.current) {
      setNewLabelInput('')
    }
  }

  const handleSubmitComment = async () => {
    const clean = commentDraft.trim()
    if (!clean || !submitGuardRef.current.tryEnter('comment')) return
    setSubmitting(true)
    setErrorMsg('')
    setLabelError('')
    setCommentError('')
    const epoch = api.getSwitchEpoch()
    try {
      const res = await api.call(
        '/api/v1/tickets.comments',
        { cwd: activeCwd, key: ticketKey, ...scope, action: 'add', body: clean },
        { epoch, workspaceScoped: true, domain: 'map-v2-ticket-comment' },
      )
      if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
      if (!res.ok) {
        const msg = resolveDrawerErrorMessage(res.error.message, 'comment', locale)
        // 评论失败仅渲染评论区就近错误提示，避免与顶部 errorMsg 重复播报。
        setCommentError(msg)
        flashToast(msg)
        return
      }
      const next = normalizeDrawerComments(res.data?.comments)
      if (next.some((c) => c.body.includes(clean))) {
        setComments(next)
      } else {
        setComments((prev) => [...prev, { author: 'local', body: clean, createdAt: new Date().toISOString() }])
      }
      setCommentDraft('')
      flashToast(tr('panel.submitted'))
      void sync.applyWriteRev(activeCwd)
      onTicketMutated?.()
    } catch (err) {
      if (!mountedRef.current || epoch !== api.getSwitchEpoch()) return
      const msg = resolveDrawerErrorMessage(err instanceof Error ? err.message : '', 'comment', locale)
      setCommentError(msg)
      flashToast(msg)
    } finally {
      submitGuardRef.current.leave('comment')
      if (mountedRef.current) setSubmitting(false)
    }
  }

  return (
    <DetailShell
      as="aside"
      className="ms-map-detail-drawer"
      testId="map-v2-detail-drawer"
      ticketKey={ticketKey}
      containerKind={containerKind}
      ariaLabel={semanticTitle}
      backTestId="map-v2-detail-close-btn"
      backLabel={`← ${tr('list.back')}`}
      onBack={onClose}
      headerLeading={
        <>
          <span className={`ms-pixel-badge ${containerKind === 'spec' ? 'is-spec' : 'is-map'}`}>
            {`#${ticketKey}`}
          </span>
          {stateRaw && (
            <span className={`ms-pixel-badge ${isClosed ? '' : 'is-ready'}`}>
              {isClosed ? tr('card.closedSeal') : tr('card.openState')}
            </span>
          )}
        </>
      }
      headerTrailing={
        <>
          {!archived && (
            <button
              type="button"
              className="ms-btn"
              data-testid="map-v2-detail-toggle-state-btn"
              disabled={patching}
              aria-busy={patching && pendingPatchKind === 'patch' ? 'true' : undefined}
              onClick={() => void applyPatch(
                isClosed ? { status: 'open' } : { close: true },
                isClosed
                  ? (locale === 'zh' ? `已重开 #${ticketKey}` : `Reopened #${ticketKey}`)
                  : (locale === 'zh' ? `已关闭 #${ticketKey}` : `Closed #${ticketKey}`),
                'patch',
              )}
            >
              {patching && pendingPatchKind === 'patch'
                ? (locale === 'zh' ? '处理中…' : 'Saving…')
                : (isClosed ? tr('detail.reopenBtn') : tr('detail.closeBtn'))}
            </button>
          )}
          {urlText && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="map-v2-detail-open-source"
              onClick={() => {
                if (isRemoteUrl) host.openExternal(urlText)
                else host.openFile(urlText)
              }}
            >
              {tr('detail.viewOnTracker')}
            </button>
          )}
        </>
      }
    >
      <h3 ref={titleRef} tabIndex={-1} className="ms-detail-title" data-testid="map-v2-detail-title">
        {titleText}
      </h3>

      {errorMsg && (
        <div className="ms-error-card ms-map-profile-error" data-testid="map-v2-detail-error" role="alert">
          {errorMsg}
        </div>
      )}

      {blockedByList.length > 0 && (
        <div className="ms-detail-blocked-row" data-testid="map-v2-detail-blocked-by">
          <span className="ms-pixel-num">{tr('detail.blockedPrefix')}</span>
          {blockedByList.map((b) => (
            <span key={b.key} className={`ms-pixel-chip ${b.state === 'closed' ? '' : 'is-blocked'}`}>
              #{b.key}{b.title ? ` ${b.title}` : ''}{b.state ? ` (${b.state === 'closed' ? tr('card.closedSeal') : tr('card.openState')})` : ''}
            </span>
          ))}
        </div>
      )}

      <div className="ms-detail-body-card" data-testid="map-v2-detail-body">
        {loading && !ticket ? (
          <span className="ms-muted-text">{tr('list.loading')}</span>
        ) : bodyText.trim() ? (
          <SafeMarkdown md={bodyText} onOpenExternalUrl={handleOpenExternal} />
        ) : (
          <span className="ms-muted-text">{tr('detail.noBody')}</span>
        )}
      </div>

      <div className="ms-detail-actions-bar">
        <button
          type="button"
          className="ms-btn is-primary"
          data-testid="map-v2-detail-action-auto"
          disabled={actionDisabled || !promptText}
          onClick={() => void onDeliverPrompt(promptText, {
            mode: 'auto',
            label: `[#${ticketKey}] ${actionLabel}`,
            title: semanticTitle,
            cwd: activeCwd,
          })}
        >
          {actionLabel}
        </button>
        <button
          type="button"
          className="ms-btn"
          data-testid="map-v2-detail-action-context"
          disabled={actionDisabled || !promptText}
          onClick={() => void onDeliverPrompt(promptText, {
            mode: 'context',
            label: `[#${ticketKey}] ${actionLabel}`,
            title: semanticTitle,
            cwd: activeCwd,
          })}
        >
          {tr('card.context')}
        </button>
        <button
          type="button"
          className="ms-btn"
          data-testid="map-v2-detail-action-new"
          disabled={actionDisabled || !promptText}
          onClick={() => void onDeliverPrompt(promptText, {
            mode: 'new-session',
            label: `[#${ticketKey}] ${actionLabel}`,
            title: semanticTitle,
            cwd: activeCwd,
          })}
        >
          {tr('card.newSession')}
        </button>
      </div>

      {(labels.length > 0 || !archived) && (
        <div className="ms-detail-labels-panel">
          {labels.length > 0 && (
            <div className="ms-detail-label-chips">
              {labels.map((lbl) => (
                <span key={lbl.name} className="ms-pixel-chip" data-testid={`map-v2-detail-label-${lbl.name}`}>
                  <span
                    className="ms-label-dot"
                    aria-hidden="true"
                    style={{ background: lbl.color ? `#${lbl.color}` : 'var(--ms-primary)' }}
                  />
                  <span>{lbl.name}</span>
                  {!archived && (
                    <button
                      type="button"
                      className="ms-chip-remove-btn"
                      aria-label={tr('detail.labelRemoveAria', { name: lbl.name })}
                      data-testid={`map-v2-detail-remove-label-${lbl.name}`}
                      disabled={patching}
                      onClick={() => void applyPatch(
                        { removeLabels: [lbl.name] },
                        locale === 'zh' ? `已移除标签：${lbl.name}` : `Removed label: ${lbl.name}`,
                      )}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          {!archived && !isContainerSelf && (
            <div
              className="ms-detail-triage-switcher"
              role="group"
              aria-label={locale === 'zh' ? '阶段与分诊状态切换' : 'Stage and triage state'}
              data-testid="map-v2-detail-stage-switcher"
            >
              {containerKind === 'spec' ? (
                SPEC_TRIAGE_LABELS.map((triageLabel) => {
                  const active = labelLowers.includes(triageLabel)
                  return (
                    <button
                      key={triageLabel}
                      type="button"
                      className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                      data-testid={`map-v2-detail-stage-${triageLabel}`}
                      aria-pressed={active}
                      disabled={patching || active}
                      onClick={() => handleSwitchTriage(triageLabel)}
                    >
                      {triageLabel}
                    </button>
                  )
                })
              ) : (
                <>
                  {MAP_WAYFINDER_LABELS.map((wfLabel) => {
                    const active = labelLowers.includes(wfLabel)
                    return (
                      <button
                        key={wfLabel}
                        type="button"
                        className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                        data-testid={`map-v2-detail-stage-${wfLabel}`}
                        aria-pressed={active}
                        disabled={patching || active}
                        onClick={() => handleSwitchMapWayfinder(wfLabel)}
                      >
                        {wfLabel}
                      </button>
                    )
                  })}
                  {MAP_TRIAGE_FALLBACK_LABELS.map((triageLabel) => {
                    const active = labelLowers.includes(triageLabel)
                    return (
                      <button
                        key={triageLabel}
                        type="button"
                        className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                        data-testid={`map-v2-detail-stage-${triageLabel}`}
                        aria-pressed={active}
                        disabled={patching || active}
                        onClick={() => handleSwitchTriage(triageLabel)}
                      >
                        {triageLabel}
                      </button>
                    )
                  })}
                </>
              )}
            </div>
          )}

          {!archived && (
            <>
              <form
                className="ms-detail-add-label-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleAddCustomLabel()
                }}
              >
                <input
                  type="text"
                  className="ms-path-input"
                  data-testid="map-v2-detail-add-label-input"
                  aria-label={tr('detail.addLabelPlaceholder')}
                  value={newLabelInput}
                  readOnly={patching}
                  aria-invalid={labelError ? 'true' : undefined}
                  aria-describedby={labelError ? 'map-v2-detail-label-error' : undefined}
                  onChange={(e) => {
                    setNewLabelInput(e.target.value)
                    if (labelError) setLabelError('')
                  }}
                  placeholder={tr('detail.addLabelPlaceholder')}
                />
                <button
                  type="button"
                  className="ms-btn"
                  data-testid="map-v2-detail-add-label-btn"
                  disabled={patching || !newLabelInput.trim()}
                  aria-busy={patching && pendingPatchKind === 'label' ? 'true' : undefined}
                  onClick={() => void handleAddCustomLabel()}
                >
                  {patching && pendingPatchKind === 'label'
                    ? (locale === 'zh' ? '添加中…' : 'Adding…')
                    : `+ ${tr('detail.addLabelBtn')}`}
                </button>
              </form>
              {labelError && (
                <p id="map-v2-detail-label-error" className="ms-detail-inline-error" data-testid="map-v2-detail-label-error" role="alert">
                  {labelError}
                </p>
              )}
            </>
          )}
        </div>
      )}

      <div className="ms-detail-comments-section">
        <strong className="ms-detail-section-title">
          {tr('detail.commentsTitle', { n: comments.length })}
        </strong>

        <div className="ms-detail-comments-list" data-testid="map-v2-detail-comments">
          {comments.length === 0 ? (
            <span className="ms-muted-text">{tr('detail.noComments')}</span>
          ) : (
            comments.map((cmt, idx) => (
              <div key={`${idx}-${cmt.createdAt}`} className="ms-comment-card">
                <div className="ms-pixel-num ms-comment-meta">
                  {`@${cmt.author}${cmt.createdAt ? ` · ${cmt.createdAt.slice(0, 16)}` : ''}`}
                </div>
                <SafeMarkdown
                  md={cmt.body}
                  className="ms-comment-md"
                  onOpenExternalUrl={handleOpenExternal}
                />
              </div>
            ))
          )}
        </div>

        <form
          className="ms-comment-form"
          onSubmit={(e) => {
            e.preventDefault()
            void handleSubmitComment()
          }}
        >
          <textarea
            className="ms-textarea"
            data-testid="map-v2-detail-comment-input"
            aria-label={locale === 'zh' ? '评论内容' : 'Comment'}
            rows={2}
            value={commentDraft}
            readOnly={submitting}
            aria-invalid={commentError ? 'true' : undefined}
            aria-describedby={commentError ? 'map-v2-detail-comment-error' : undefined}
            onChange={(e) => {
              setCommentDraft(e.target.value)
              if (commentError) setCommentError('')
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent?.isComposing) {
                e.preventDefault()
                void handleSubmitComment()
              }
            }}
            placeholder={tr('detail.cmtPlaceholder')}
          />
          {commentError && (
            <p id="map-v2-detail-comment-error" className="ms-detail-inline-error" data-testid="map-v2-detail-comment-error" role="alert">
              {commentError}
            </p>
          )}
          <div className="ms-comment-form-actions">
            <button
              type="submit"
              className="ms-btn is-primary"
              data-testid="map-v2-detail-comment-submit"
              disabled={submitting || !commentDraft.trim()}
              aria-busy={submitting ? 'true' : undefined}
            >
              {submitting ? tr('detail.cmtSending') : tr('detail.cmtSend')}
            </button>
          </div>
        </form>
      </div>
    </DetailShell>
  )
}
