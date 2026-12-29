/**
 * src/web/shell/AppShell.tsx —— 原生模块化 Sidecar 前端应用壳层
 *
 * 严禁在此文件直接 import *.css（样式统一由 src/web/main.tsx 引入），保障 Node 24 测试直载零阻力。
 */

import * as React from 'react'

import type { WebApiClient } from '../api/client.js'
import {
  PREF_KEY_AUTO_INLINE_BAR,
  PREF_KEY_LOCALE,
  PREF_KEY_PANE_BAR_POS,
  PREF_KEY_SEND_MODE,
  serializeAutoInlineBar,
  type LocaleCode,
  type PaneBarPos,
  type SendMode,
} from '../inline/shared-prefs.js'
import {
  canonicalizeWorkspaceCwd,
  summarizeWorkspaceCounts,
  useClientStore,
  type AppTabId,
  type WebClientStore,
} from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import type { DeliverPromptOptions, FeatureTabProps } from './feature-props.js'
import { renderPrompt, tr } from './i18n.js'
import { executePromptDelivery } from './prompt-delivery.js'
import { StatusCapsule, TabErrorBoundary, isEditableElement, isImeComposingKeyEvent } from './shell-parts.js'
import { ShellTopbar } from './ShellTopbar.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from './sidecar-host.js'
import {
  LazyBoardFeature,
  LazyChecksFeature,
  LazyMapV2Feature,
  LazySettingsFeature,
  LazySkillsFeature,
} from './tab-loader.js'

export interface AppShellFeatureOverrides {
  readonly board?: React.ComponentType<FeatureTabProps>
  readonly mapV2?: React.ComponentType<FeatureTabProps>
  readonly skills?: React.ComponentType<FeatureTabProps>
  readonly checks?: React.ComponentType<FeatureTabProps>
  readonly settings?: React.ComponentType<FeatureTabProps>
}

export interface AppShellProps {
  readonly store: WebClientStore
  readonly api: WebApiClient
  readonly host: SidecarHostBridge
  readonly sync: SyncController
  readonly featureOverrides?: AppShellFeatureOverrides
}

type ActivePopoverKind = 'none' | 'prefs' | 'notif'

export function AppShell({
  store,
  api,
  host,
  sync,
  featureOverrides,
}: AppShellProps) {
  const view = useClientStore(store, (s) => s.view)
  const activeBucket = useClientStore(
    store,
    (s) => s.byWorkspace[canonicalizeWorkspaceCwd(s.view.activeCwd)] ?? null,
  )
  const locale = view.prefs.locale
  const activeCwd = view.activeCwd

  const [toast, setToast] = React.useState<string>('')
  const [showPathEditor, setShowPathEditor] = React.useState<boolean>(false)
  const [manualPath, setManualPath] = React.useState<string>('')
  const [activePopover, setActivePopover] = React.useState<ActivePopoverKind>('none')
  const [notifLoading, setNotifLoading] = React.useState<boolean>(false)
  const [notifLoadError, setNotifLoadError] = React.useState<string | null>(null)

  const shellRootRef = React.useRef<HTMLDivElement | null>(null)
  const prefsAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const prefsTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const notifAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const notifTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const tabBtnRefs = React.useRef<Partial<Record<AppTabId, HTMLButtonElement | null>>>({})
  const activePopoverRef = React.useRef<ActivePopoverKind>('none')
  activePopoverRef.current = activePopover

  const prefsOpen = activePopover === 'prefs'
  const notifOpen = activePopover === 'notif'

  React.useEffect(() => {
    sync.setContainerElement(shellRootRef.current)
  }, [sync])

  const closeActivePopover = React.useCallback((restoreFocus: boolean) => {
    const prev = activePopoverRef.current
    if (prev === 'none') return
    activePopoverRef.current = 'none'
    setActivePopover('none')
    if (restoreFocus) {
      const trigger = prev === 'prefs' ? prefsTriggerRef.current : notifTriggerRef.current
      if (trigger && typeof trigger.focus === 'function') trigger.focus()
    }
  }, [])

  React.useEffect(() => {
    if (activePopover === 'none' || typeof document === 'undefined') return
    const handlePointerDown = (ev: Event) => {
      const target = ev.target as Node | null
      const anchor = activePopover === 'prefs' ? prefsAnchorRef.current : notifAnchorRef.current
      if (anchor && target && anchor.contains(target)) return
      closeActivePopover(false)
    }
    const handleDocKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !isImeComposingKeyEvent(ev) && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        ev.preventDefault()
        ev.stopPropagation()
        closeActivePopover(true)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleDocKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleDocKeyDown)
    }
  }, [activePopover, closeActivePopover])

  React.useEffect(() => () => {
    if (toastTimerRef.current !== null) globalThis.clearTimeout(toastTimerRef.current)
  }, [])

  const flashToast = React.useCallback((message: string) => {
    setToast(message)
    if (toastTimerRef.current !== null) globalThis.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = globalThis.setTimeout(() => {
      setToast((cur) => (cur === message ? '' : cur))
    }, 2600)
  }, [])

  const dismissToast = React.useCallback(() => {
    if (toastTimerRef.current !== null) {
      globalThis.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setToast('')
  }, [])

  const loadNotifications = React.useCallback(async () => {
    if (!activeCwd) return
    setNotifLoading(true)
    setNotifLoadError(null)
    try {
      const res = await sync.refreshNotifications()
      if (!res.ok && res.error) setNotifLoadError(res.error)
    } finally {
      setNotifLoading(false)
    }
  }, [activeCwd, sync])

  const handleToggleNotif = React.useCallback(() => {
    if (notifOpen) {
      closeActivePopover(false)
      return
    }
    setActivePopover('notif')
    void loadNotifications()
  }, [closeActivePopover, loadNotifications, notifOpen])

  const handleTogglePrefs = React.useCallback(() => {
    setActivePopover((prev) => (prev === 'prefs' ? 'none' : 'prefs'))
  }, [])

  const trFn = React.useCallback(
    (key: Parameters<typeof tr>[1], vars?: Parameters<typeof tr>[2]) => tr(locale, key, vars),
    [locale],
  )
  const renderPromptFn = React.useCallback(
    (id: Parameters<typeof renderPrompt>[1], vars?: Parameters<typeof renderPrompt>[2]) => renderPrompt(locale, id, vars),
    [locale],
  )

  const deliverPrompt = React.useCallback(
    (text: string, opts: DeliverPromptOptions = {}): Promise<PromptDeliveryOutcome> =>
      executePromptDelivery(
        { api, host, locale, activeCwd, hostCwd: view.hostCwd, defaultSendMode: view.prefs.sendMode, flashToast },
        text,
        opts,
      ),
    [activeCwd, api, flashToast, host, locale, view.hostCwd, view.prefs.sendMode],
  )

  const handleToggleSendMode = async () => {
    const next: SendMode = view.prefs.sendMode === 'send' ? 'context' : 'send'
    await sync.updatePref(PREF_KEY_SEND_MODE, next)
    flashToast(
      locale === 'zh'
        ? (next === 'send' ? '发送方式：直发对话' : '发送方式：附为待编辑上下文')
        : (next === 'send' ? 'Delivery: Send directly' : 'Delivery: Attach as context'),
    )
  }

  const handleToggleLocale = async () => {
    const next: LocaleCode = locale === 'zh' ? 'en' : 'zh'
    await sync.updatePref(PREF_KEY_LOCALE, next)
  }

  const handleCyclePaneBarPos = async () => {
    const cur = view.prefs.paneBarPos
    const next: PaneBarPos = cur === 'bottom' ? 'top' : cur === 'top' ? 'hidden' : 'bottom'
    await sync.updatePref(PREF_KEY_PANE_BAR_POS, next)
  }

  const handleToggleAutoInlineBar = async () => {
    await sync.updatePref(PREF_KEY_AUTO_INLINE_BAR, serializeAutoInlineBar(!view.prefs.autoInlineBar))
  }

  const handlePickDirectory = async () => {
    const picked = await api.call('/api/v1/shell.pickDirectory', { initialDir: activeCwd || undefined }, { workspaceScoped: false, domain: 'shell-pick' })
    if (picked.ok && !picked.data.cancelled && picked.data.selectedPath) {
      await sync.addManualWorkspace(picked.data.selectedPath)
      setShowPathEditor(false)
      return
    }
    setShowPathEditor((prev) => !prev)
  }

  const handleSubmitManualPath = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = manualPath.trim()
    if (!clean) return
    await sync.addManualWorkspace(clean)
    setManualPath('')
    setShowPathEditor(false)
  }

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey || e.altKey) && !isEditableElement(e.target)) return
    if (activePopover !== 'none' && e.key === 'Escape' && !isImeComposingKeyEvent(e) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      closeActivePopover(true)
    }
  }

  const counts = summarizeWorkspaceCounts(activeBucket)
  const paneBarPos = view.prefs.paneBarPos
  const activeCanon = canonicalizeWorkspaceCwd(activeCwd)
  const matchingActiveWorkspace = activeCanon
    ? view.workspaces.find((w) => canonicalizeWorkspaceCwd(w.cwd) === activeCanon)
    : undefined
  const hasActiveInList = Boolean(matchingActiveWorkspace)
  const selectedWorkspaceValue = matchingActiveWorkspace ? matchingActiveWorkspace.cwd : activeCwd

  const featureProps: FeatureTabProps = {
    store, api, host, sync, locale,
    tr: trFn,
    renderPrompt: renderPromptFn,
    activeCwd,
    flashToast,
    deliverPrompt,
    navigateTab: (tab) => store.setActiveTab(tab),
  }

  const BoardComp = featureOverrides?.board ?? LazyBoardFeature
  const MapV2Comp = featureOverrides?.mapV2 ?? LazyMapV2Feature
  const SkillsComp = featureOverrides?.skills ?? LazySkillsFeature
  const ChecksComp = featureOverrides?.checks ?? LazyChecksFeature
  const SettingsComp = featureOverrides?.settings ?? LazySettingsFeature

  const tabs: ReadonlyArray<{ readonly id: AppTabId; readonly label: string }> = [
    { id: 'board', label: tr(locale, 'panel.tabList') },
    { id: 'map-v2', label: `${tr(locale, 'type.map')} V2` },
    { id: 'skills', label: tr(locale, 'panel.tabSkills') },
    { id: 'checks', label: tr(locale, 'panel.tabChecks') },
    { id: 'settings', label: tr(locale, 'cfg.status') },
  ]

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (isImeComposingKeyEvent(e) || e.ctrlKey || e.metaKey || e.altKey) return
    let nextIndex = -1
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length
    else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') nextIndex = 0
    else if (e.key === 'End') nextIndex = tabs.length - 1
    if (nextIndex < 0) return
    e.preventDefault()
    const nextTab = tabs[nextIndex]
    store.setActiveTab(nextTab.id)
    const nextBtn = tabBtnRefs.current[nextTab.id]
    if (nextBtn && typeof nextBtn.focus === 'function') nextBtn.focus()
  }

  const renderCapsule = (tag: 'top' | 'bottom') => {
    const capProps = {
      counts,
      locale,
      onNavigate: (tab: AppTabId, qf?: 'ready' | 'bug' | 'triage') => {
        if (qf && activeCwd) store.updateWorkspaceDraft(activeCwd, { quickFilter: qf })
        store.setActiveTab(tab)
      },
      onRefresh: () => void sync.refreshCurrent(true),
    }
    return tag === 'top'
      ? <aside className="ms-pane-bar is-top" data-testid="sidebar-status-capsule"><StatusCapsule {...capProps} /></aside>
      : <footer className="ms-pane-bar is-bottom" data-testid="sidebar-status-capsule"><StatusCapsule {...capProps} /></footer>
  }

  return (
    <div
      ref={shellRootRef}
      className="ms-shell-root"
      data-pane-bar-pos={paneBarPos}
      data-connection-status={view.connectionStatus}
      data-switch-epoch={view.switchEpoch}
      onKeyDown={handleRootKeyDown}
    >
      <ShellTopbar
        locale={locale} mode={view.mode} activeCwd={activeCwd}
        selectedWorkspaceValue={selectedWorkspaceValue} hasActiveInList={hasActiveInList}
        workspaces={view.workspaces} connectionStatus={view.connectionStatus}
        syncState={activeBucket?.syncState ?? 'idle'} lastError={activeBucket?.lastError ?? null}
        notifications={activeBucket?.notifications ?? { items: [], unreadCount: 0 }}
        notifLoading={notifLoading} notifLoadError={notifLoadError}
        sendMode={view.prefs.sendMode} paneBarPos={paneBarPos} autoInlineBar={view.prefs.autoInlineBar}
        notifOpen={notifOpen} prefsOpen={prefsOpen}
        notifAnchorRef={notifAnchorRef} notifTriggerRef={notifTriggerRef}
        prefsAnchorRef={prefsAnchorRef} prefsTriggerRef={prefsTriggerRef}
        onSelectWorkspace={(cwd) => void sync.switchWorkspace(cwd)}
        onFollowHost={() => void sync.syncToHostWorkspace()}
        onPickDir={() => void handlePickDirectory()}
        onRefresh={() => void sync.refreshCurrent(true)}
        onToggleNotif={handleToggleNotif} onTogglePrefs={handleTogglePrefs}
        onClosePopover={closeActivePopover}
        onRefreshNotifList={() => void loadNotifications()}
        onAckAllNotifs={() => void sync.ackNotifications({ all: true })}
        onAckOneNotif={(id) => void sync.ackNotifications({ ids: [id] })}
        onToggleSendMode={() => void handleToggleSendMode()}
        onToggleLocale={() => void handleToggleLocale()}
        onCyclePaneBarPos={() => void handleCyclePaneBarPos()}
        onToggleAutoInlineBar={() => void handleToggleAutoInlineBar()}
        onOpenSettings={() => { store.setActiveTab('settings'); closeActivePopover(false) }}
      />

      {showPathEditor && (
        <form className="ms-pathbar" onSubmit={(e) => void handleSubmitManualPath(e)}>
          <input className="ms-path-input" aria-label={locale === 'zh' ? '输入工作区绝对路径' : 'Enter workspace absolute path'} value={manualPath} onChange={(e) => setManualPath(e.target.value)} placeholder={locale === 'zh' ? '输入工作区绝对路径…' : 'Enter workspace absolute path…'} />
          <button type="submit" className="ms-btn is-active">{tr(locale, 'switch.confirm')}</button>
        </form>
      )}

      <nav className="ms-tabbar" role="tablist" aria-label={locale === 'zh' ? '主导航页签' : 'Primary navigation'}>
        {tabs.map((tab, idx) => {
          const isActive = view.activeTab === tab.id
          return (
            <button key={tab.id} ref={(el) => { tabBtnRefs.current[tab.id] = el }} id={`ms-tab-${tab.id}`} type="button" role="tab" aria-selected={isActive} aria-controls={`ms-tabpanel-${tab.id}`} tabIndex={isActive ? 0 : -1} className={`ms-tab ${isActive ? 'is-active' : ''}`} data-tab-id={tab.id} onClick={() => store.setActiveTab(tab.id)} onKeyDown={(e) => handleTabKeyDown(e, idx)}>
              {tab.label}
            </button>
          )
        })}
      </nav>

      {paneBarPos === 'top' && activeCwd && renderCapsule('top')}

      <main id={`ms-tabpanel-${view.activeTab}`} role="tabpanel" aria-labelledby={`ms-tab-${view.activeTab}`} className="ms-main">
        {!activeCwd ? (
          <div className="ms-empty-state" data-testid="empty-workspace">
            <h3>{locale === 'zh' ? 'MattSkillsDeck 已就绪' : 'MattSkillsDeck Ready'}</h3>
            <p className="ms-muted-text">{locale === 'zh' ? '请选择或打开一个工作区目录以加载任务板与环境检查。' : 'Select or open a workspace folder to load the board and environment checks.'}</p>
          </div>
        ) : (
          <TabErrorBoundary resetKey={`${activeCwd}:${view.activeTab}`} title={tr(locale, 'panel.snapErr')} retryLabel={tr(locale, 'pr.retry')}>
            <React.Suspense fallback={<div className="ms-loading">{tr(locale, 'panel.loading')}</div>}>
              {view.activeTab === 'board' && <BoardComp {...featureProps} />}
              {view.activeTab === 'map-v2' && <MapV2Comp {...featureProps} />}
              {view.activeTab === 'skills' && <SkillsComp {...featureProps} />}
              {view.activeTab === 'checks' && <ChecksComp {...featureProps} />}
              {view.activeTab === 'settings' && <SettingsComp {...featureProps} />}
            </React.Suspense>
          </TabErrorBoundary>
        )}
      </main>

      {paneBarPos === 'bottom' && activeCwd && renderCapsule('bottom')}

      {toast && (
        <div className="ms-toast" role="status" aria-live="polite" aria-atomic="true" data-testid="shell-toast">
          <span className="ms-toast-text">{toast}</span>
          <button
            type="button"
            className="ms-toast-close"
            data-testid="shell-toast-close"
            aria-label={locale === 'zh' ? '关闭提示' : 'Dismiss notification'}
            onClick={dismissToast}
          >
            ×
          </button>
        </div>
      )}
    </div>
  )
}
