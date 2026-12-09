/**
 * src/web/features/map-v2/MapContainerSelector.tsx —— 顶部探索地图 / 规格容器选择器与手动刷新栏
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { MapContainerOption } from './map-v2-controller.js'

export interface MapContainerSelectorProps {
  readonly containers: readonly MapContainerOption[]
  readonly selectedId: string | null
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly refreshing: boolean
  readonly onSelectContainer: (id: string) => void
  readonly onRefresh: () => void
}

export function MapContainerSelector({
  containers,
  selectedId,
  locale,
  tr,
  refreshing,
  onSelectContainer,
  onRefresh,
}: MapContainerSelectorProps) {
  const activeContainer = containers.find((c) => c.id === selectedId) ?? containers[0] ?? null

  return (
    <div
      className="ms-map-selector-bar"
      data-testid="map-v2-selector-bar"
      style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}
    >
      <select
        className="ms-ws-select ms-map-selector"
        data-testid="map-v2-selector"
        aria-label={locale === 'zh' ? '选择探索地图或规格容器' : 'Select map or spec container'}
        value={activeContainer?.id ?? ''}
        disabled={containers.length === 0}
        onChange={(e) => onSelectContainer(e.target.value)}
      >
        {containers.map((c) => {
          const kindLabel = tr(c.kind === 'spec' ? 'type.spec' : 'type.map')
          const refTag = c.effortId ? `#${c.effortId}/${c.key}` : `#${c.key}`
          return (
            <option key={c.id} value={c.id} data-container-kind={c.kind}>
              {`[${kindLabel}] ${refTag} ${c.title}`}
            </option>
          )
        })}
      </select>

      <span className="ms-pixel-num" data-testid="map-v2-container-count">
        {locale === 'zh' ? `${containers.length} 个容器` : `${containers.length} containers`}
      </span>

      <button
        type="button"
        className="ms-btn ms-map-refresh-btn"
        data-testid="map-v2-refresh-btn"
        disabled={refreshing}
        onClick={onRefresh}
      >
        {refreshing ? tr('list.refreshing') : tr('list.refresh')}
      </button>
    </div>
  )
}
