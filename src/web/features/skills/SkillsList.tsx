/**
 * src/web/features/skills/SkillsList.tsx —— 原生单列表技能目录视图
 *
 * 约定：
 *   - 只保留清爽单列表形态（无圆环视图），每行展示重要度色点（data-importance）、
 *     `/<name>` 技能名、来自中央词表 `tr('skilldesc.' + name)` 的一句话用途、
 *     「详情」按钮与「注入对话 / 触发」按钮；
 *   - 适配 300px–480px 窄侧栏：内容区 `minWidth: 0`，动作组可自然折行不撑出横向滚动条。
 */

import * as React from 'react'

import type { MattSkillImportance } from '../../../shared/matt-skills.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { getImportanceDotPresentation, type SkillCatalogItem } from './skills-model.js'

export interface SkillsListProps {
  readonly items: ReadonlyArray<SkillCatalogItem>
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly loading: boolean
  readonly error: string | null
  readonly onReload: () => void
  readonly onOpenDetail: (skillName: string) => void
  readonly onTrigger: (skillName: string) => void
}

const LEGEND_ITEMS: ReadonlyArray<{
  readonly key: MattSkillImportance
  readonly labelKey: string
  readonly tipKey: string
}> = [
  { key: 'core', labelKey: 'sd.imp.core', tipKey: 'sd.imp.coreTip' },
  { key: 'common', labelKey: 'sd.imp.common', tipKey: 'sd.imp.commonTip' },
  { key: 'rare', labelKey: 'sd.imp.rare', tipKey: 'sd.imp.rareTip' },
]

export function SkillsList({
  items,
  locale,
  tr,
  loading,
  error,
  onReload,
  onOpenDetail,
  onTrigger,
}: SkillsListProps) {
  return (
    <div
      className="ms-skills-list-wrap"
      data-testid="skills-list-view"
      style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}
    >
      <div
        className="ms-skills-list-header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '6px',
        }}
      >
        <span className="ms-skills-list-title" style={{ fontWeight: 600, fontSize: '12.5px' }}>
          {tr('sd.listTitle')}
        </span>

        <div
          className="ms-skills-legend"
          aria-label={locale === 'zh' ? '重要程度图例' : 'Importance legend'}
          style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', fontSize: '11px' }}
        >
          {LEGEND_ITEMS.map((entry) => {
            const dot = getImportanceDotPresentation(entry.key)
            return (
              <span
                key={entry.key}
                className="ms-skills-legend-item"
                title={tr(entry.tipKey)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--ms-muted-fg)' }}
              >
                <span
                  className="ms-skills-dot"
                  data-importance={entry.key}
                  aria-hidden="true"
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '2px',
                    display: 'inline-block',
                    flexShrink: 0,
                    backgroundColor: dot.backgroundColor,
                    border: `1.5px solid ${dot.borderColor}`,
                  }}
                />
                <span>{tr(entry.labelKey)}</span>
              </span>
            )
          })}
          <span
            className="ms-skills-legend-item"
            title={tr('sd.imp.starTip')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', color: 'var(--ms-muted-fg)' }}
          >
            <span aria-hidden="true" style={{ color: 'var(--ms-warning)' }}>★</span>
            <span>{tr('sd.imp.star')}</span>
          </span>
        </div>
      </div>

      {error && (
        <div
          className="ms-error-card ms-skills-list-error"
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '8px 10px',
          }}
        >
          <span className="ms-muted-text" style={{ margin: 0 }}>{error}</span>
          <button
            type="button"
            className="ms-btn"
            data-testid="skills-list-retry"
            disabled={loading}
            onClick={onReload}
          >
            {tr('sd.retry')}
          </button>
        </div>
      )}

      <div
        className="ms-skills-rows"
        role="list"
        data-testid="skills-list-rows"
        style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 }}
      >
        {items.map((item) => {
          const dot = getImportanceDotPresentation(item.importance)
          return (
            <div
              key={item.name}
              role="listitem"
              className={`ms-skills-row ${item.recommended ? 'is-recommended' : ''}`}
              data-testid={`skill-row-${item.name}`}
              data-skill-name={item.name}
              data-importance={item.importance}
              data-installed={item.installed ? 'true' : 'false'}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '8px',
                padding: '8px 10px',
                borderRadius: '8px',
                border: `1px solid ${item.recommended ? 'var(--ms-primary)' : 'var(--ms-card-border)'}`,
                background: 'var(--ms-card)',
                minWidth: 0,
              }}
            >
              <div
                className="ms-skills-row-main"
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '8px',
                  flex: '1 1 180px',
                  minWidth: 0,
                }}
              >
                <span
                  className="ms-skills-dot"
                  data-importance={item.importance}
                  aria-hidden="true"
                  style={{
                    width: '9px',
                    height: '9px',
                    marginTop: '4px',
                    borderRadius: '2px',
                    display: 'inline-block',
                    flexShrink: 0,
                    backgroundColor: dot.backgroundColor,
                    border: `1.5px solid ${dot.borderColor}`,
                  }}
                />
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  <div
                    className="ms-skills-row-name"
                    style={{
                      fontFamily: 'var(--ms-font-mono)',
                      fontSize: '12px',
                      fontWeight: 600,
                      wordBreak: 'break-word',
                    }}
                  >
                    <span>/{item.name}</span>
                    {item.recommended && (
                      <span aria-hidden="true" style={{ marginLeft: '4px', color: 'var(--ms-warning)' }}>★</span>
                    )}
                  </div>
                  <div
                    className="ms-skills-row-desc ms-muted-text"
                    style={{ margin: '2px 0 0', fontSize: '11.5px', lineHeight: 1.4 }}
                  >
                    {tr(`skilldesc.${item.name}`)}
                  </div>
                </div>
              </div>

              <div
                className="ms-skills-row-actions"
                style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}
              >
                <button
                  type="button"
                  className="ms-btn"
                  data-testid={`skill-detail-btn-${item.name}`}
                  onClick={() => onOpenDetail(item.name)}
                >
                  {tr('sd.detailBtn')}
                </button>
                <button
                  type="button"
                  className="ms-btn is-active"
                  data-testid={`skill-trigger-btn-${item.name}`}
                  onClick={() => onTrigger(item.name)}
                >
                  {tr('sd.injectChat')}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
