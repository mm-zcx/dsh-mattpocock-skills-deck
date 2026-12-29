/**
 * src/web/features/map-v2/index.tsx —— 原生探索地图 V2 卡片墙页签入口
 *
 * 组装：
 *   1. 容器选择器（MapContainerSelector）：提取全部探索地图与规格容器，支持无容器空态与草稿直跳；
 *   2. 两阶段取数流水线：打开/切换容器先发 `mode: 'projection'` 立即可绘，再发 `mode: 'live'` 补齐最新子票；
 *      全链路携带 `workspaceScoped: true`、`domain: 'map-v2-detail'`、`abortPreviousInDomain: true`，
 *      严格丢弃 `isStaleOrAbortedResult` 响应，防止切仓或快速切换容器串台；
 *   3. 100% 复用 `mapDetailPageModelOf()`，驱动档案头（`MapProfileHeader`）、
 *      纯 CSS Grid 零抖动卡片墙（`TicketCardWall`）及全页替换式详情视图（`MapTicketDetailDrawer`），
 *      保活选择器 DOM 并记忆 `.ms-main.scrollTop` 位置。
 */

import * as React from 'react'

import type { TicketsMapDetailData } from '../../../shared/api-contract/index.js'
import { isStaleOrAbortedResult } from '../../api/client.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { canonicalizeWorkspaceCwd, useClientStore } from '../../state/store.js'
import { MapContainerSelector } from './MapContainerSelector.js'
import { MapProfileHeader } from './MapProfileHeader.js'
import { MapTicketDetailDrawer, type DrawerBlockerRef } from './MapTicketDetailDrawer.js'
import { TicketCardWall } from './TicketCardWall.js'
import {
  buildColorMapForModel,
  buildContainerPromptPayload,
  buildMapDetailPageModel,
  buildTicketPromptPayload,
  cardRowKeyOfRow,
  extractContainersFromBucket,
  findContainerByDraftKey,
  isClosedContainerState,
  partitionContainersByArchiveState,
  readDraftContainerKey,
  resolveCardFocusFallbackSelector,
  resolveSelectedContainerId,
  rowUrlOf,
  scopeForContainer,
  type MapArchiveViewMode,
  type MapContainerOption,
  type MapFeedErrorInfo,
  type MapFeedLoadStatus,
} from './map-v2-controller.js'
import type { ContainerKind, MapTicketRow, TicketCardFacts } from './model/index.js'

interface MapDetailFetchState {
  readonly cwd: string
  readonly containerId: string
  readonly detailData: TicketsMapDetailData | null
  readonly loadStatus: MapFeedLoadStatus
  readonly liveSyncing: boolean
  readonly errorInfo: MapFeedErrorInfo | null
}

interface DrawerTarget {
  readonly cwd: string
  readonly ticketKey: string
  readonly fallbackTitle: string
  readonly fallbackUrl: string
  readonly promptText: string
  readonly actionLabel: string
  readonly actionDisabled: boolean
  readonly scope: { readonly effort?: string; readonly feature?: string }
  readonly containerKind: ContainerKind
  readonly isContainerSelf: boolean
  readonly initialBlockedBy: readonly DrawerBlockerRef[]
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 回落 execCommand 复制通道
  }
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
      document.body.removeChild(ta)
      return Boolean(ok)
    }
  } catch {
    return false
  }
  return false
}

function extractInitialBlockers(facts: TicketCardFacts, row: MapTicketRow | undefined): DrawerBlockerRef[] {
  const out: DrawerBlockerRef[] = []
  const seen = new Set<string>()
  if (facts.blockedBy && facts.blockedBy.no) {
    const key = String(facts.blockedBy.no).trim()
    if (key) {
      seen.add(key)
      out.push({ key, title: facts.blockedBy.title || '', state: 'open' })
    }
  }
  const rawBlocked = (row as (MapTicketRow & { blockedBy?: unknown }) | undefined)?.blockedBy
  if (Array.isArray(rawBlocked)) {
    for (const b of rawBlocked) {
      if (typeof b === 'string' || typeof b === 'number') {
        const key = String(b).trim()
        if (key && !seen.has(key)) {
          seen.add(key)
          out.push({ key, title: '', state: 'open' })
        }
      } else if (b && typeof b === 'object') {
        const rec = b as Record<string, unknown>
        const key = String(rec.key ?? rec.number ?? '').trim()
        if (key && !seen.has(key)) {
          seen.add(key)
          const title = typeof rec.title === 'string' ? rec.title.trim() : ''
          const stateRaw = typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : 'open'
          out.push({ key, title, state: stateRaw === 'closed' || stateRaw === 'merged' ? 'closed' : 'open' })
        }
      }
    }
  }
  return out
}

export function MapV2Feature({
  store,
  api,
  host,
  sync,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  flashToast,
  deliverPrompt,
}: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))
  const draft = useClientStore(store, (s) => store.getWorkspaceDraft(activeCwd))

  const rootRef = React.useRef<HTMLElement | null>(null)
  const savedScrollTopRef = React.useRef<number>(0)
  const prevDetailOpenRef = React.useRef<boolean>(false)
  const lastTriggerRef = React.useRef<HTMLElement | null>(null)
  const lastTriggerSelectorRef = React.useRef<string>('')

  const containers = React.useMemo(() => extractContainersFromBucket(bucket), [bucket])
  const partitioned = React.useMemo(
    () => partitionContainersByArchiveState(containers),
    [containers],
  )
  const colorOf = React.useMemo(() => buildColorMapForModel(bucket), [bucket])

  const canonCwd = canonicalizeWorkspaceCwd(activeCwd) || activeCwd
  const [archiveModeByCwd, setArchiveModeByCwd] = React.useState<Record<string, MapArchiveViewMode>>({})
  const [selectedByCwdAndMode, setSelectedByCwdAndMode] = React.useState<Record<string, string>>({})
  const [refreshNonce, setRefreshNonce] = React.useState(0)
  const [drawerTarget, setDrawerTarget] = React.useState<DrawerTarget | null>(null)
  const [fetchState, setFetchState] = React.useState<MapDetailFetchState | null>(null)

  const loadSeqRef = React.useRef(0)
  const mountedRef = React.useRef(true)
  const syncedClosedRef = React.useRef<Set<string>>(new Set())
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadSeqRef.current += 1
      api.abortDomain('map-v2-detail')
    }
  }, [api])
  const draftContainerKey = readDraftContainerKey(draft)
  const draftMatchedContainer = React.useMemo(
    () => findContainerByDraftKey(containers, draftContainerKey),
    [containers, draftContainerKey],
  )

  const archiveMode: MapArchiveViewMode = draftMatchedContainer
    ? (draftMatchedContainer.state === 'closed' ? 'archived' : 'active')
    : (archiveModeByCwd[canonCwd] ?? 'active')

  const visibleContainers = archiveMode === 'archived' ? partitioned.archived : partitioned.active
  const selectionScopeKey = `${canonCwd}:${archiveMode}`
  const localSelectedId = selectedByCwdAndMode[selectionScopeKey] ?? null

  const selectedContainerId = React.useMemo(() => {
    if (draftMatchedContainer && visibleContainers.some((c) => c.id === draftMatchedContainer.id)) {
      return draftMatchedContainer.id
    }
    return resolveSelectedContainerId(visibleContainers, localSelectedId, draftContainerKey)
  }, [draftContainerKey, draftMatchedContainer, localSelectedId, visibleContainers])

  const selectedContainer: MapContainerOption | null = React.useMemo(
    () => visibleContainers.find((c) => c.id === selectedContainerId) ?? null,
    [selectedContainerId, visibleContainers],
  )

  const activeDetail = drawerTarget && drawerTarget.cwd === activeCwd ? drawerTarget : null

  const getMainScrollContainer = React.useCallback((): HTMLElement | null => {
    const root = rootRef.current
    if (!root || typeof root.closest !== 'function') return null
    return root.closest('.ms-main') as HTMLElement | null
  }, [])

  const captureWallScroll = React.useCallback((fallbackSelector?: string) => {
    const mainEl = getMainScrollContainer()
    if (mainEl && typeof mainEl.scrollTop === 'number') {
      savedScrollTopRef.current = mainEl.scrollTop
    }
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      lastTriggerRef.current = document.activeElement
    } else {
      lastTriggerRef.current = null
    }
    lastTriggerSelectorRef.current = fallbackSelector || ''
  }, [getMainScrollContainer])

  React.useEffect(() => {
    const isOpen = Boolean(activeDetail)
    const mainEl = getMainScrollContainer()
    if (isOpen && !prevDetailOpenRef.current) {
      if (mainEl) mainEl.scrollTop = 0
    } else if (!isOpen && prevDetailOpenRef.current) {
      if (mainEl) mainEl.scrollTop = savedScrollTopRef.current
      // 关闭抽屉时优先将焦点还给原触发按钮；若卡片因刷新重排已卸载则按选择器兜底恢复。
      const triggerEl = lastTriggerRef.current
      const fallbackSelector = lastTriggerSelectorRef.current
      let targetEl: HTMLElement | null = null
      if (triggerEl && triggerEl.isConnected) {
        targetEl = triggerEl
      } else if (fallbackSelector && rootRef.current && typeof rootRef.current.querySelector === 'function') {
        targetEl = rootRef.current.querySelector(fallbackSelector) as HTMLElement | null
      }
      if (targetEl && typeof targetEl.focus === 'function') {
        targetEl.focus({ preventScroll: true })
      }
      lastTriggerRef.current = null
      lastTriggerSelectorRef.current = ''
    }
    prevDetailOpenRef.current = isOpen
  }, [activeDetail, getMainScrollContainer])

  // 从任务板等外部入口通过 draft.selectedContainerKey 直跳时，自动切入对应归档/进行中视图并消费草稿键
  React.useEffect(() => {
    if (!activeCwd || !draftMatchedContainer) return
    const targetMode: MapArchiveViewMode = draftMatchedContainer.state === 'closed' ? 'archived' : 'active'
    const nextScopeKey = `${canonCwd}:${targetMode}`
    setArchiveModeByCwd((prev) => (prev[canonCwd] === targetMode ? prev : { ...prev, [canonCwd]: targetMode }))
    setSelectedByCwdAndMode((prev) => (
      prev[nextScopeKey] === draftMatchedContainer.id ? prev : { ...prev, [nextScopeKey]: draftMatchedContainer.id }
    ))
    if (typeof store.updateWorkspaceDraft === 'function' && readDraftContainerKey(store.getWorkspaceDraft(activeCwd))) {
      store.updateWorkspaceDraft(activeCwd, { selectedContainerKey: '' })
    }
  }, [activeCwd, canonCwd, draftMatchedContainer, store])

  // 切仓或切换容器时关闭上一容器打开的详情视图
  React.useEffect(() => {
    setDrawerTarget(null)
  }, [activeCwd, selectedContainerId])

  const runTwoPhaseLoad = React.useCallback(async (
    targetCwd: string,
    container: MapContainerOption,
    skipProjection: boolean,
  ) => {
    const seq = ++loadSeqRef.current
    const epoch = api.getSwitchEpoch()
    const scope = scopeForContainer(container)

    const isStillCurrent = (): boolean => (
      mountedRef.current
      && loadSeqRef.current === seq
      && epoch === api.getSwitchEpoch()
    )

    setFetchState((prev) => {
      const sameTarget = prev && prev.cwd === targetCwd && prev.containerId === container.id
      return {
        cwd: targetCwd,
        containerId: container.id,
        detailData: sameTarget ? prev.detailData : null,
        loadStatus: sameTarget && prev.detailData ? 'ready' : 'loading',
        liveSyncing: true,
        errorInfo: null,
      }
    })

    let hasProjection = false

    if (!skipProjection) {
      const projRes = await api.call(
        '/api/v1/tickets.mapDetail',
        { cwd: targetCwd, key: container.key, ...scope, mode: 'projection' },
        { epoch, workspaceScoped: true, domain: 'map-v2-detail', abortPreviousInDomain: true },
      )
      if (!isStillCurrent() || isStaleOrAbortedResult(projRes)) return

      if (projRes.ok) {
        hasProjection = true
        setFetchState({
          cwd: targetCwd,
          containerId: container.id,
          detailData: projRes.data,
          loadStatus: 'ready',
          liveSyncing: true,
          errorInfo: null,
        })
      }
    }

    const liveRes = await api.call(
      '/api/v1/tickets.mapDetail',
      { cwd: targetCwd, key: container.key, ...scope, mode: 'live' },
      { epoch, workspaceScoped: true, domain: 'map-v2-detail', abortPreviousInDomain: true },
    )
    if (!isStillCurrent() || isStaleOrAbortedResult(liveRes)) return

    if (liveRes.ok) {
      setFetchState({
        cwd: targetCwd,
        containerId: container.id,
        detailData: liveRes.data,
        loadStatus: 'ready',
        liveSyncing: false,
        errorInfo: null,
      })
      const liveMapState = liveRes.data?.map?.state ?? liveRes.data?.map?.status
      const syncKey = `${targetCwd}:${container.id}`
      if (container.state === 'open' && isClosedContainerState(liveMapState)) {
        if (!syncedClosedRef.current.has(syncKey)) {
          syncedClosedRef.current.add(syncKey)
          void sync.applyWriteRev(targetCwd)
        }
      } else {
        syncedClosedRef.current.delete(syncKey)
      }
      return
    }

    setFetchState((prev) => {
      const sameTarget = prev && prev.cwd === targetCwd && prev.containerId === container.id
      const preservedData = sameTarget ? prev.detailData : null
      return {
        cwd: targetCwd,
        containerId: container.id,
        detailData: preservedData,
        loadStatus: hasProjection || preservedData ? 'ready' : 'error',
        liveSyncing: false,
        errorInfo: { code: liveRes.error.code, message: liveRes.error.message },
      }
    })
  }, [api, sync])

  React.useEffect(() => {
    if (!activeCwd || !selectedContainer) {
      loadSeqRef.current += 1
      setFetchState(null)
      return
    }
    const skipProjection = refreshNonce > 0
      && fetchState !== null
      && fetchState.cwd === activeCwd
      && fetchState.containerId === selectedContainer.id
      && fetchState.detailData !== null
    void runTwoPhaseLoad(activeCwd, selectedContainer, skipProjection)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在工作区、选中容器或显式刷新计数变更时发起请求
  }, [activeCwd, selectedContainer?.id, refreshNonce, runTwoPhaseLoad])

  const activeFetchState = (
    fetchState
    && selectedContainer
    && fetchState.cwd === activeCwd
    && fetchState.containerId === selectedContainer.id
  )
    ? fetchState
    : null

  const openTicketDrawer = React.useCallback((
    facts: TicketCardFacts,
    rowByKey: ReadonlyMap<string, MapTicketRow>,
    container: MapContainerOption,
  ) => {
    const row = rowByKey.get(facts.rowKey)
      ?? (facts.number !== null ? rowByKey.get(String(facts.number)) : undefined)
    const payload = buildTicketPromptPayload({
      facts,
      row,
      effortId: container.effortId,
      tr,
      renderPrompt,
    })
    const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
    if (!key) return
    captureWallScroll(resolveCardFocusFallbackSelector(key, false))
    setDrawerTarget({
      cwd: activeCwd,
      ticketKey: key,
      fallbackTitle: facts.title || facts.noText,
      fallbackUrl: payload.url,
      promptText: payload.prompt,
      actionLabel: payload.actionLabel,
      actionDisabled: !facts.actionGate.clickable,
      scope: scopeForContainer(container),
      containerKind: container.kind,
      isContainerSelf: false,
      initialBlockedBy: extractInitialBlockers(facts, row),
    })
  }, [activeCwd, captureWallScroll, renderPrompt, tr])

  const adapted = React.useMemo(() => {
    if (!selectedContainer) return null
    return buildMapDetailPageModel({
      cwd: activeCwd,
      container: selectedContainer,
      detailData: activeFetchState?.detailData ?? null,
      loadStatus: activeFetchState?.loadStatus ?? 'loading',
      errorInfo: activeFetchState?.errorInfo ?? null,
      colorOf,
      tr,
      handlersFactory: (rows) => {
        const rowMap = new Map<string, MapTicketRow>()
        for (const r of rows) {
          const k = cardRowKeyOfRow(r)
          if (k && !rowMap.has(k)) rowMap.set(k, r)
          if (typeof r.number === 'number' && Number.isFinite(r.number)) {
            const nk = String(r.number)
            if (!rowMap.has(nk)) rowMap.set(nk, r)
          }
        }
        const findRow = (facts: TicketCardFacts): MapTicketRow | undefined => (
          rowMap.get(facts.rowKey)
          ?? (facts.number !== null ? rowMap.get(String(facts.number)) : undefined)
        )
        return {
          onMain: (facts) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            void deliverPrompt(p.prompt, {
              mode: 'auto',
              label: p.shortLabel,
              title: p.semanticTitle,
              cwd: activeCwd,
            })
          },
          onNew: (facts) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            void deliverPrompt(p.prompt, {
              mode: 'new-session',
              label: p.shortLabel,
              title: p.semanticTitle,
              cwd: activeCwd,
            })
          },
          onCopy: (facts) => {
            const row = findRow(facts)
            const target = rowUrlOf(row) || `${facts.noText || `#${facts.rowKey}`}`
            void copyTextSafe(target).then((ok) => {
              flashToast(ok ? tr('toast.copied') : target)
            })
          },
          onOpen: (facts) => {
            const targetUrl = rowUrlOf(findRow(facts))
            if (!targetUrl) {
              flashToast(locale === 'zh' ? '该工单暂无来源路径' : 'No source path for this ticket')
              return
            }
            if (/^https?:\/\//i.test(targetUrl)) {
              host.openExternal(targetUrl)
            } else {
              host.openFile(targetUrl)
            }
          },
          onCard: (facts) => {
            openTicketDrawer(facts, rowMap, selectedContainer)
          },
        }
      },
    })
  }, [activeCwd, activeFetchState, colorOf, deliverPrompt, flashToast, host, locale, openTicketDrawer, renderPrompt, selectedContainer, tr])

  const containerAction = React.useMemo(() => {
    if (!selectedContainer || !adapted) return null
    return buildContainerPromptPayload({
      container: selectedContainer,
      total: adapted.model.counts.total,
      closed: adapted.model.counts.closed,
      locale,
      renderPrompt,
    })
  }, [adapted, locale, renderPrompt, selectedContainer])

  const handleChangeArchiveMode = React.useCallback((nextMode: MapArchiveViewMode) => {
    setArchiveModeByCwd((prev) => ({ ...prev, [canonCwd]: nextMode }))
  }, [canonCwd])

  const handleSelectContainer = React.useCallback((nextId: string) => {
    if (!nextId) return
    setSelectedByCwdAndMode((prev) => ({ ...prev, [selectionScopeKey]: nextId }))
  }, [selectionScopeKey])

  const handleRefresh = React.useCallback(() => {
    if (!activeCwd) return
    void sync.refreshCurrent(true)
    setRefreshNonce((n) => n + 1)
  }, [activeCwd, sync])

  const handleRetry = React.useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [])

  const handleTicketMutated = React.useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [])

  const handleCloseDrawer = React.useCallback(() => {
    setDrawerTarget(null)
  }, [])

  const isSnapshotLoading = bucket?.syncState === 'loading'
  const isRefreshing = Boolean(isSnapshotLoading || activeFetchState?.liveSyncing)
  const isSelectedArchived = Boolean(
    selectedContainer?.state === 'closed'
    || isClosedContainerState(activeFetchState?.detailData?.map?.state ?? activeFetchState?.detailData?.map?.status),
  )

  return (
    <section
      ref={rootRef}
      className={`ms-map-v2-root${activeDetail ? ' is-detail-open' : ''}`}
      data-feature-tab="map-v2"
      data-testid="map-v2-root"
    >
      <div className="ms-map-wall-pane" hidden={Boolean(activeDetail)}>
        <MapContainerSelector
          containers={visibleContainers}
          activeCount={partitioned.active.length}
          archivedCount={partitioned.archived.length}
          archiveMode={archiveMode}
          selectedId={selectedContainerId}
          locale={locale}
          tr={tr}
          refreshing={isRefreshing}
          onChangeArchiveMode={handleChangeArchiveMode}
          onSelectContainer={handleSelectContainer}
          onRefresh={handleRefresh}
        />

        {!bucket || (!bucket.snapshot && isSnapshotLoading) ? (
          <div className="ms-loading" data-testid="map-v2-loading-snapshot">
            {tr('list.loading')}
          </div>
        ) : containers.length === 0 ? (
          <div className="ms-empty-state ms-map-no-containers" data-testid="map-v2-empty-containers">
            <p className="ms-muted-text ms-map-empty-text">
              {locale === 'zh'
                ? '当前工作区暂无探索地图或规格容器。可在任务板创建探索地图或通过 /wayfinder / /to-spec 生成。'
                : 'No exploration maps or spec containers in this workspace yet. Create one from the board or via /wayfinder / /to-spec.'}
            </p>
          </div>
        ) : visibleContainers.length === 0 ? (
          archiveMode === 'active' ? (
            <div className="ms-empty-state ms-map-empty-active" data-testid="map-v2-empty-active" role="status">
              <p className="ms-muted-text ms-map-empty-text">
                {locale === 'zh'
                  ? (partitioned.archived.length > 0
                      ? `当前工作区暂无进行中的探索地图或规格容器，但有 ${partitioned.archived.length} 个已完成归档的容器可供查阅。`
                      : '当前工作区暂无进行中的探索地图或规格容器。')
                  : (partitioned.archived.length > 0
                      ? `No active maps or specs right now. ${partitioned.archived.length} archived container(s) are available.`
                      : 'No active exploration maps or spec containers in this workspace.')}
              </p>
              {partitioned.archived.length > 0 && (
                <div className="ms-map-empty-action">
                  <button
                    type="button"
                    className="ms-btn is-primary"
                    data-testid="map-v2-goto-archived-btn"
                    onClick={() => handleChangeArchiveMode('archived')}
                  >
                    {locale === 'zh'
                      ? `查看已完成归档 (${partitioned.archived.length})`
                      : `View Archived (${partitioned.archived.length})`}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="ms-empty-state ms-map-empty-archived" data-testid="map-v2-empty-archived" role="status">
              <p className="ms-muted-text ms-map-empty-text">
                {locale === 'zh'
                  ? (partitioned.active.length > 0
                      ? `当前工作区暂无已完成归档的容器，当前仍有 ${partitioned.active.length} 个进行中的地图或规格容器。`
                      : '当前工作区暂无已完成归档的探索地图或规格容器。')
                  : (partitioned.active.length > 0
                      ? `No archived containers yet. ${partitioned.active.length} active container(s) are in progress.`
                      : 'No archived exploration maps or spec containers in this workspace yet.')}
              </p>
              {partitioned.active.length > 0 && (
                <div className="ms-map-empty-action">
                  <button
                    type="button"
                    className="ms-btn is-primary"
                    data-testid="map-v2-goto-active-btn"
                    onClick={() => handleChangeArchiveMode('active')}
                  >
                    {locale === 'zh'
                      ? `返回进行中 (${partitioned.active.length})`
                      : `Back to In Progress (${partitioned.active.length})`}
                  </button>
                </div>
              )}
            </div>
          )
        ) : (
          selectedContainer && adapted && (
            <>
              <MapProfileHeader
                profile={adapted.model.profile}
                counts={adapted.model.counts}
                feed={adapted.model.feed}
                locale={locale}
                tr={tr}
                liveSyncing={Boolean(activeFetchState?.liveSyncing)}
                feedErrorMessage={activeFetchState?.errorInfo?.message || adapted.model.feed.failedMessage}
                feedPartial={adapted.partial}
                feedSource={adapted.feedSource}
                containerActionLabel={containerAction?.label || tr('card.execute')}
                hasSourceUrl={Boolean(selectedContainer.url)}
                archived={isSelectedArchived}
                onRetry={handleRetry}
                onOpenContainerArchive={() => {
                  captureWallScroll(resolveCardFocusFallbackSelector(selectedContainer.key, true))
                  setDrawerTarget({
                    cwd: activeCwd,
                    ticketKey: selectedContainer.key,
                    fallbackTitle: selectedContainer.title,
                    fallbackUrl: selectedContainer.url,
                    promptText: isSelectedArchived ? '' : (containerAction?.prompt || ''),
                    actionLabel: containerAction?.label || tr('card.execute'),
                    actionDisabled: isSelectedArchived,
                    scope: scopeForContainer(selectedContainer),
                    containerKind: selectedContainer.kind,
                    isContainerSelf: true,
                    initialBlockedBy: [],
                  })
                }}
                onOpenContainerSource={() => {
                  if (!selectedContainer.url) return
                  if (/^https?:\/\//i.test(selectedContainer.url)) host.openExternal(selectedContainer.url)
                  else host.openFile(selectedContainer.url)
                }}
                onTriggerContainerAction={() => {
                  if (!containerAction) return
                  void deliverPrompt(containerAction.prompt, {
                    mode: 'auto',
                    label: `[#${selectedContainer.key}] ${containerAction.label}`,
                    title: containerAction.title,
                    cwd: activeCwd,
                  })
                }}
              />

              <TicketCardWall
                model={adapted.model}
                locale={locale}
                tr={tr}
                drawerOpen={Boolean(activeDetail)}
              />
            </>
          )
        )}
      </div>

      {activeDetail && (
        <MapTicketDetailDrawer
          activeCwd={activeCwd}
          ticketKey={activeDetail.ticketKey}
          fallbackTitle={activeDetail.fallbackTitle}
          fallbackUrl={activeDetail.fallbackUrl}
          scope={activeDetail.scope}
          containerKind={activeDetail.containerKind}
          isContainerSelf={activeDetail.isContainerSelf}
          archived={isSelectedArchived}
          colorOf={colorOf}
          initialBlockedBy={activeDetail.initialBlockedBy}
          api={api}
          sync={sync}
          host={host}
          locale={locale}
          tr={tr}
          promptText={activeDetail.promptText}
          actionLabel={activeDetail.actionLabel}
          actionDisabled={activeDetail.actionDisabled}
          onClose={handleCloseDrawer}
          onTicketMutated={handleTicketMutated}
          onDeliverPrompt={deliverPrompt}
          flashToast={flashToast}
        />
      )}
    </section>
  )
}

export default MapV2Feature
