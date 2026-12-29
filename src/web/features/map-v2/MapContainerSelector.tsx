/**
 * src/web/features/map-v2/MapContainerSelector.tsx —— 紧凑两行探索地图 / 规格容器选择器与刷新栏
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { MapArchiveViewMode, MapContainerOption } from './map-v2-controller.js'

export interface MapContainerSelectorProps {
  readonly containers: readonly MapContainerOption[]
  readonly activeCount: number
  readonly archivedCount: number
  readonly archiveMode: MapArchiveViewMode
  readonly selectedId: string | null
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly refreshing: boolean
  readonly onChangeArchiveMode: (mode: MapArchiveViewMode) => void
  readonly onSelectContainer: (id: string) => void
  readonly onRefresh: () => void
}

export function MapContainerSelector({
  containers,
  activeCount,
  archivedCount,
  archiveMode,
  selectedId,
  locale,
  tr,
  refreshing,
  onChangeArchiveMode,
  onSelectContainer,
  onRefresh,
}: MapContainerSelectorProps) {
  const activeContainer = containers.find((c) => c.id === selectedId) ?? containers[0] ?? null
  const formatOptionLabel = (c: MapContainerOption): string => {
    const kindLabel = tr(c.kind === 'spec' ? 'type.spec' : 'type.map')
    const refTag = c.effortId ? `#${c.effortId}/${c.key}` : `#${c.key}`
    return `[${kindLabel}] ${refTag} ${c.title}`
  }
  const activeOptionLabel = activeContainer ? formatOptionLabel(activeContainer) : ''
  const emptyOptionText = archiveMode === 'archived'
    ? (locale === 'zh'
        ? (activeCount > 0 ? `暂无已归档的地图/规格（有 ${activeCount} 个进行中）` : '暂无已归档的地图/规格')
        : (activeCount > 0 ? `No archived items (${activeCount} active)` : 'No archived maps or specs'))
    : (locale === 'zh'
        ? (archivedCount > 0 ? `暂无进行中的地图/规格（有 ${archivedCount} 个已归档）` : '暂无进行中的地图/规格')
        : (archivedCount > 0 ? `No active items (${archivedCount} archived)` : 'No active maps or specs'))

  return (
    <div
      className="ms-map-selector-bar"
      data-testid="map-v2-selector-bar"
      data-archive-mode={archiveMode}
      data-has-selection={activeContainer ? '1' : '0'}
    >
      <div className="ms-map-selector-row1">
        <div
          className="ms-segmented-group ms-map-archive-tabs"
          data-testid="map-v2-archive-tabs"
          role="group"
          aria-label={locale === 'zh' ? '容器归档视图切换' : 'Container archive view'}
        >
          <button
            type="button"
            className={`ms-seg-btn ${archiveMode === 'active' ? 'is-active' : ''}`}
            data-testid="map-v2-tab-active"
            aria-pressed={archiveMode === 'active'}
            onClick={() => onChangeArchiveMode('active')}
          >
            {locale === 'zh' ? `进行中 (${activeCount})` : `In Progress (${activeCount})`}
          </button>
          <button
            type="button"
            className={`ms-seg-btn ${archiveMode === 'archived' ? 'is-active' : ''}`}
            data-testid="map-v2-tab-archived"
            aria-pressed={archiveMode === 'archived'}
            onClick={() => onChangeArchiveMode('archived')}
          >
            {locale === 'zh' ? `已完成归档 (${archivedCount})` : `Archived (${archivedCount})`}
          </button>
        </div>

        <span className="ms-sr-only" data-testid="map-v2-container-count">
          {locale === 'zh' ? `${containers.length} 个容器` : `${containers.length} containers`}
        </span>

        <button
          type="button"
          className="ms-btn ms-map-refresh-btn"
          data-testid="map-v2-refresh-btn"
          disabled={refreshing}
          aria-busy={refreshing ? 'true' : undefined}
          onClick={onRefresh}
        >
          {refreshing ? tr('list.refreshing') : tr('list.refresh')}
        </button>
      </div>

      <div className="ms-map-selector-row2">
        <select
          className="ms-ws-select ms-map-selector"
          data-testid="map-v2-selector"
          data-container-kind={activeContainer?.kind}
          aria-label={locale === 'zh' ? '选择探索地图或规格容器' : 'Select map or spec container'}
          title={activeOptionLabel || emptyOptionText}
          value={activeContainer?.id ?? ''}
          disabled={containers.length === 0}
          onChange={(e) => onSelectContainer(e.target.value)}
        >
          {containers.length === 0 ? (
            <option value="">{emptyOptionText}</option>
          ) : (
            containers.map((c) => (
              <option
                key={c.id}
                value={c.id}
                data-container-kind={c.kind}
                data-container-state={c.state}
              >
                {formatOptionLabel(c)}
              </option>
            ))
          )}
        </select>
      </div>
    </div>
  )
}
