/**
 * src/web/features/board/TicketDetailLabels.tsx —— 单票详情标签展示、分诊状态切换与自定义标签添加
 *
 * 从 TicketDetail.tsx 拆出以保持单文件简洁可读（不超过 350 有效行），同时集中处理标签归一化与增删交互。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { TRIAGE_STATE_LABELS, type BoardLabelInfo } from './board-model.js'

/** 将详情接口返回的多形态标签数组归一化为带色值的展示项，缺少字段时回退到列表快照标签。 */
export function normalizeDetailLabels(
  raw: unknown,
  palette: Readonly<Record<string, string>>,
  fallback: readonly BoardLabelInfo[],
): readonly BoardLabelInfo[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : null)
  if (!list) return fallback
  const out: BoardLabelInfo[] = []
  for (const l of list) {
    if (typeof l === 'string' && l.trim()) {
      const name = l.trim()
      out.push({ name, color: palette[name.toLowerCase()] ?? '' })
    } else if (l && typeof l === 'object' && typeof (l as { name?: unknown }).name === 'string') {
      const rec = l as { name: string; color?: string }
      const name = rec.name.trim()
      if (name) {
        out.push({
          name,
          color: (rec.color && rec.color.replace(/^#/, '').toLowerCase()) || palette[name.toLowerCase()] || '',
        })
      }
    }
  }
  return out
}

export interface TicketDetailLabelsProps {
  readonly labels: readonly BoardLabelInfo[]
  readonly labelLowers: readonly string[]
  readonly patching: boolean
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly onApplyPatch: (patch: Record<string, unknown>, okToast: string) => void
}

export function TicketDetailLabels({
  labels,
  labelLowers,
  patching,
  locale,
  tr,
  onApplyPatch,
}: TicketDetailLabelsProps) {
  const [newLabelInput, setNewLabelInput] = React.useState('')

  const handleAddCustomLabel = () => {
    const clean = newLabelInput.trim()
    if (!clean || patching) return
    setNewLabelInput('')
    onApplyPatch(
      { addLabels: [clean] },
      locale === 'zh' ? `已添加标签：${clean}` : `Added label: ${clean}`,
    )
  }

  return (
    <div className="ms-detail-labels-panel">
      {labels.length > 0 && (
        <div className="ms-detail-label-chips">
          {labels.map((lbl) => (
            <span key={lbl.name} className="ms-pixel-chip" data-testid={`detail-label-${lbl.name}`}>
              {lbl.color && (
                <span
                  className="ms-label-dot"
                  aria-hidden="true"
                  style={{ background: `#${lbl.color}` }}
                />
              )}
              <span>{lbl.name}</span>
              <button
                type="button"
                className="ms-chip-remove-btn"
                aria-label={tr('detail.labelRemoveAria', { name: lbl.name })}
                data-testid={`detail-remove-label-${lbl.name}`}
                disabled={patching}
                onClick={() => onApplyPatch(
                  { removeLabels: [lbl.name] },
                  locale === 'zh' ? `已移除标签：${lbl.name}` : `Removed label: ${lbl.name}`,
                )}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div
        className="ms-detail-triage-switcher"
        role="group"
        aria-label={locale === 'zh' ? '分诊状态切换' : 'Triage state'}
        data-testid="detail-triage-switcher"
      >
        {TRIAGE_STATE_LABELS.map((triageLabel) => {
          const active = labelLowers.includes(triageLabel)
          return (
            <button
              key={triageLabel}
              type="button"
              className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
              data-testid={`detail-triage-${triageLabel}`}
              aria-pressed={active}
              disabled={patching || active}
              onClick={() => onApplyPatch(
                { addLabels: [triageLabel] },
                locale === 'zh' ? `状态标签已切换为 ${triageLabel}` : `Triage set to ${triageLabel}`,
              )}
            >
              {triageLabel}
            </button>
          )
        })}
      </div>

      <form
        className="ms-detail-add-label-form"
        onSubmit={(e) => {
          e.preventDefault()
          handleAddCustomLabel()
        }}
      >
        <input
          type="text"
          className="ms-path-input"
          data-testid="detail-add-label-input"
          aria-label={tr('detail.addLabelPlaceholder')}
          value={newLabelInput}
          disabled={patching}
          onChange={(e) => setNewLabelInput(e.target.value)}
          placeholder={tr('detail.addLabelPlaceholder')}
        />
        <button
          type="button"
          className="ms-btn"
          data-testid="detail-add-label-btn"
          disabled={patching || !newLabelInput.trim()}
          onClick={handleAddCustomLabel}
        >
          + {tr('detail.addLabelBtn')}
        </button>
      </form>
    </div>
  )
}
