/**
 * src/web/features/board/LabelColorsDrawer.tsx —— 工作区标签配色管理抽屉（复用 shared/label-color）
 */

import * as React from 'react'

import type { LabelColorEntry } from '../../../shared/api-contract/index.js'
import {
  colorsDiffer,
  isColor,
  normalizeColor,
  pickChangedRows,
} from '../../../shared/label-color/src/colors.js'
import type { WebApiClient } from '../../api/client.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { WebClientStore } from '../../state/store.js'
import { contrastTextForHex, isStaleOrAbortedBoardResult } from './board-model.js'

export interface LabelColorsDrawerProps {
  readonly activeCwd: string
  readonly api: WebApiClient
  readonly store: WebClientStore
  readonly tr: TranslateFn
  readonly onClose: () => void
  readonly flashToast: (msg: string) => void
}

export function LabelColorsDrawer({
  activeCwd,
  api,
  store,
  tr,
  onClose,
  flashToast,
}: LabelColorsDrawerProps) {
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [statusMsg, setStatusMsg] = React.useState('')
  const [rows, setRows] = React.useState<LabelColorEntry[]>([])
  const [draftColors, setDraftColors] = React.useState<Record<string, string>>({})

  const loadRows = React.useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    const res = await api.call(
      '/api/v1/workspace.labelColors.list',
      { cwd: activeCwd },
      { epoch, workspaceScoped: true, domain: 'label-colors-drawer', abortPreviousInDomain: true },
    )
    if (epoch !== api.getSwitchEpoch()) return
    if (res.ok) {
      const nextRows = Array.isArray(res.data?.rows) ? res.data.rows : []
      setRows(nextRows)
      store.applyLabelColors(activeCwd, nextRows)
    } else if (!isStaleOrAbortedBoardResult(res)) {
      setErrorMsg(res.error.message)
    }
    setLoading(false)
  }, [activeCwd, api, store])

  React.useEffect(() => {
    setDraftColors({})
    setStatusMsg('')
    void loadRows()
  }, [loadRows])

  const handleDraftChange = (name: string, value: string) => {
    setDraftColors((prev) => ({ ...prev, [name]: value }))
    setStatusMsg('')
    setErrorMsg('')
  }

  const pendingChanges = React.useMemo(
    () => pickChangedRows(rows, draftColors),
    [rows, draftColors],
  )

  const hasInvalidDraft = React.useMemo(
    () => pendingChanges.some((c) => !isColor(c.color)),
    [pendingChanges],
  )

  const handleSave = async () => {
    if (saving) return
    if (pendingChanges.length === 0) {
      setStatusMsg(tr('lc.saveNone'))
      flashToast(tr('lc.saveNone'))
      return
    }
    if (hasInvalidDraft) {
      setErrorMsg(tr('lc.hexFormat'))
      return
    }
    setSaving(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const epoch = api.getSwitchEpoch()
      const res = await api.call(
        '/api/v1/workspace.labelColors.save',
        { cwd: activeCwd, changes: pendingChanges },
        { epoch, workspaceScoped: true, domain: 'label-colors-save' },
      )
      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          setErrorMsg(res.error.message)
          flashToast(res.error.message)
        }
        return
      }
      const updated = typeof res.data?.updated === 'number' ? res.data.updated : 0
      const skipped = typeof res.data?.skipped === 'number' ? res.data.skipped : 0
      const summary = skipped === 0
        ? tr('lc.savedAll', { a: updated })
        : updated > 0
          ? tr('lc.savedSome', { a: updated, f: skipped })
          : tr('lc.savedNone', { f: skipped })
      setStatusMsg(summary)
      flashToast(summary)
      setDraftColors({})
      await loadRows()
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="ms-pixel-card" data-testid="label-colors-drawer" style={{ gap: '8px' }}>
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span className="ms-pixel-badge is-map">{tr('lc.title')}</span>
          {pendingChanges.length > 0 && (
            <span className="ms-pixel-chip is-triage">{tr('lc.draftHint')}</span>
          )}
        </div>
        <div style={{ display: 'inline-flex', gap: '4px' }}>
          <button type="button" className="ms-btn" onClick={() => void loadRows()} disabled={loading}>
            {tr('lc.retry')}
          </button>
          <button type="button" className="ms-btn" data-testid="label-colors-close-btn" onClick={onClose}>
            {tr('lc.close')}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="ms-error-card" role="alert" style={{ padding: '6px 8px' }}>
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="ms-muted-text" data-testid="label-colors-status" style={{ margin: 0 }}>
          {statusMsg}
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="ms-loading">{tr('lc.loading')}</div>
      ) : rows.length === 0 ? (
        <div className="ms-empty-state">
          <strong>{tr('lc.emptyTitle')}</strong>
          <p className="ms-muted-text">{tr('lc.emptyDesc')}</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '320px', overflowY: 'auto' }}>
          {rows.map((row) => {
            const rawVal = Object.prototype.hasOwnProperty.call(draftColors, row.name)
              ? draftColors[row.name]
              : row.color
            const validHex = normalizeColor(rawVal)
            const dirty = colorsDiffer(row.color, rawVal)
            const invalid = dirty && !isColor(rawVal)

            return (
              <div
                key={row.name}
                data-testid={`label-color-row-${row.name}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  flexWrap: 'wrap',
                  padding: '5px 8px',
                  borderRadius: '6px',
                  border: `1px solid ${invalid ? 'var(--ms-danger)' : dirty ? 'var(--ms-primary)' : 'var(--ms-border)'}`,
                  background: 'var(--ms-bg)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '100px', flex: '1 1 120px' }}>
                  <span
                    className="ms-pixel-chip"
                    style={validHex ? {
                      alignSelf: 'flex-start',
                      background: `#${validHex}`,
                      borderColor: `#${validHex}`,
                      color: contrastTextForHex(validHex),
                    } : { alignSelf: 'flex-start' }}
                  >
                    {row.name}
                  </span>
                  {row.description && (
                    <span className="ms-pixel-num" style={{ fontSize: '10.5px' }}>
                      {row.description}
                    </span>
                  )}
                </div>

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <input
                    type="color"
                    aria-label={`${row.name} ${tr('lc.colorValue')}`}
                    title={tr('lc.swatchTip')}
                    value={validHex ? `#${validHex}` : '#808080'}
                    onChange={(e) => handleDraftChange(row.name, e.target.value)}
                    style={{ width: '28px', height: '24px', padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    type="text"
                    className="ms-path-input"
                    data-testid={`label-color-input-${row.name}`}
                    aria-label={`${row.name} hex`}
                    value={rawVal}
                    placeholder={tr('lc.uncolored')}
                    onChange={(e) => handleDraftChange(row.name, e.target.value)}
                    style={{ width: '92px', flex: 'none', fontFamily: 'var(--ms-font-mono)' }}
                  />
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="ms-action-row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="ms-btn" onClick={onClose}>
          {tr('lc.exit')}
        </button>
        <button
          type="button"
          className="ms-btn is-active"
          data-testid="label-colors-save-btn"
          disabled={saving || pendingChanges.length === 0 || hasInvalidDraft}
          onClick={() => void handleSave()}
        >
          {saving ? tr('lc.saving') : `${tr('lc.save')}${pendingChanges.length > 0 ? ` (${pendingChanges.length})` : ''}`}
        </button>
      </div>
    </section>
  )
}
