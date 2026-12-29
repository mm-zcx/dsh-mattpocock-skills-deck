/**
 * src/web/features/board/LabelColorsDrawer.tsx —— 全页工作区标签配色子视图
 *
 * 重点保障：
 *   1. 未保存改动清晰标记，关闭或按 Escape 时弹出就地确认条（再按一次 Escape 也可直接放弃并收起）；
 *   2. 行级色值格式错误贴身提示，单行支持一键还原，底部同步汇总错误项数；
 *   3. 批量保存采用同步锁防重复提交，成功/部分失败/失败均有语义反馈条，且部分失败时保留未落盘草稿。
 */

import * as React from 'react'

import type { LabelColorEntry } from '../../../shared/api-contract/index.js'
import {
  colorsDiffer,
  isColor,
  pickChangedRows,
} from '../../../shared/label-color/src/colors.js'
import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { DetailShell } from '../../shared/DetailShell.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { WebClientStore } from '../../state/store.js'
import { useUnsavedBeforeUnload } from './board-drafts.js'
import { isStaleOrAbortedBoardResult } from './board-model.js'
import { LabelColorRow } from './LabelColorRow.js'
import { UnsavedConfirmStrip } from './UnsavedConfirmStrip.js'

export interface LabelColorsDrawerProps {
  readonly activeCwd: string
  readonly api: WebApiClient
  readonly store: WebClientStore
  readonly locale?: LocaleCode
  readonly tr: TranslateFn
  readonly onClose: () => void
  readonly flashToast: (msg: string) => void
}

type SaveBannerState = { readonly kind: 'success' | 'warning' | 'error'; readonly message: string } | null

export function LabelColorsDrawer({
  activeCwd,
  api,
  store,
  locale = 'zh',
  tr,
  onClose,
  flashToast,
}: LabelColorsDrawerProps) {
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [saveBanner, setSaveBanner] = React.useState<SaveBannerState>(null)
  const [rows, setRows] = React.useState<LabelColorEntry[]>([])
  const [draftColors, setDraftColors] = React.useState<Record<string, string>>({})
  const [confirmDiscard, setConfirmDiscard] = React.useState(false)

  const savingRef = React.useRef(false)
  const rootWrapRef = React.useRef<HTMLDivElement | null>(null)

  const loadRows = React.useCallback(async (): Promise<LabelColorEntry[] | null> => {
    setLoading(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    const res = await api.call(
      '/api/v1/workspace.labelColors.list',
      { cwd: activeCwd },
      { epoch, workspaceScoped: true, domain: 'label-colors-drawer', abortPreviousInDomain: true },
    )
    if (epoch !== api.getSwitchEpoch()) return null
    if (res.ok) {
      const nextRows = Array.isArray(res.data?.rows) ? res.data.rows : []
      setRows(nextRows)
      store.applyLabelColors(activeCwd, nextRows)
      setLoading(false)
      return nextRows
    }
    if (!isStaleOrAbortedBoardResult(res)) {
      setErrorMsg(res.error.message)
    }
    setLoading(false)
    return null
  }, [activeCwd, api, store])

  React.useEffect(() => {
    setDraftColors({})
    setSaveBanner(null)
    setConfirmDiscard(false)
    void loadRows()
  }, [loadRows])

  React.useEffect(() => {
    const el = rootWrapRef.current
    if (el && typeof el.focus === 'function') el.focus()
  }, [])

  const pendingChanges = React.useMemo(
    () => pickChangedRows(rows, draftColors),
    [rows, draftColors],
  )
  const invalidCount = React.useMemo(
    () => pendingChanges.filter((c) => !isColor(c.color)).length,
    [pendingChanges],
  )
  const hasInvalidDraft = invalidCount > 0
  const isDirty = pendingChanges.length > 0

  useUnsavedBeforeUnload(isDirty && !saving)

  const requestClose = React.useCallback(() => {
    if (savingRef.current) return
    if (!isDirty || confirmDiscard) {
      onClose()
      return
    }
    setConfirmDiscard(true)
  }, [confirmDiscard, isDirty, onClose])

  const handleDraftChange = (name: string, value: string) => {
    setDraftColors((prev) => ({ ...prev, [name]: value }))
    setSaveBanner(null)
    setErrorMsg('')
    if (confirmDiscard) setConfirmDiscard(false)
  }

  const handleResetRow = (name: string) => {
    setDraftColors((prev) => {
      const next = { ...prev }
      delete next[name]
      return next
    })
    setSaveBanner(null)
    setConfirmDiscard(false)
  }

  const handleSave = React.useCallback(async () => {
    if (savingRef.current || saving) return
    if (pendingChanges.length === 0) {
      setSaveBanner({ kind: 'warning', message: tr('lc.saveNone') })
      return
    }
    if (hasInvalidDraft) {
      setErrorMsg(tr('lc.hexFormat'))
      return
    }
    savingRef.current = true
    setSaving(true)
    setErrorMsg('')
    setSaveBanner(null)
    setConfirmDiscard(false)
    try {
      const epoch = api.getSwitchEpoch()
      const res = await api.call(
        '/api/v1/workspace.labelColors.save',
        { cwd: activeCwd, changes: pendingChanges },
        { epoch, workspaceScoped: true, domain: 'label-colors-save' },
      )
      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          // 页内 saveBanner 已按 role="alert" 播报错误，不再重复发 Toast。
          setSaveBanner({ kind: 'error', message: res.error.message })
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
      const bannerKind = skipped === 0 ? 'success' : (updated > 0 ? 'warning' : 'error')
      setSaveBanner({
        kind: bannerKind,
        message: summary,
      })
      if (bannerKind !== 'error') {
        flashToast(summary)
      }

      if (skipped === 0) {
        setDraftColors({})
        await loadRows()
      } else {
        // 部分失败时只移除已成功落盘的草稿项，保留失败项色值方便用户继续重试。
        const refreshed = await loadRows()
        if (refreshed) {
          setDraftColors((prev) => {
            const byName = new Map(refreshed.map((r) => [r.name, r.color]))
            const next: Record<string, string> = {}
            for (const [k, v] of Object.entries(prev)) {
              const serverColor = byName.get(k)
              if (serverColor === undefined || colorsDiffer(serverColor, v)) {
                next[k] = v
              }
            }
            return next
          })
        }
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [activeCwd, api, flashToast, hasInvalidDraft, loadRows, pendingChanges, saving, tr])

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        requestClose()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (isDirty && !hasInvalidDraft) void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSave, hasInvalidDraft, isDirty, requestClose])

  return (
    <div ref={rootWrapRef} tabIndex={-1} className="ms-board-focus-wrap">
      <DetailShell
        as="section"
        className="ms-board-subview"
        testId="label-colors-drawer"
        backTestId="label-colors-close-btn"
        backLabel={`← ${tr('list.back')}`}
        onBack={requestClose}
        headerLeading={
          <>
            <span className="ms-pixel-badge is-map">{tr('lc.title')}</span>
            {isDirty && (
              <span className="ms-pixel-chip is-triage" data-testid="label-colors-dirty-badge">
                {locale === 'zh'
                  ? `${pendingChanges.length} 项未保存改动`
                  : `${pendingChanges.length} unsaved`}
              </span>
            )}
          </>
        }
        headerTrailing={
          <button
            type="button"
            className="ms-btn"
            onClick={() => void loadRows()}
            disabled={loading || saving}
          >
            {tr('lc.retry')}
          </button>
        }
        footer={
          <>
            <span className="ms-label-colors-footer-note" data-testid={hasInvalidDraft ? 'label-colors-invalid-summary' : undefined}>
              {hasInvalidDraft
                ? (locale === 'zh'
                    ? `有 ${invalidCount} 项颜色格式不正确，请修正后再保存`
                    : `${invalidCount} invalid color value(s)`)
                : isDirty
                  ? (locale === 'zh'
                      ? `${pendingChanges.length} 项待保存（Ctrl+S 保存，Esc 返回）`
                      : `${pendingChanges.length} pending (Ctrl+S save, Esc close)`)
                  : (locale === 'zh' ? '按 Esc 快速返回列表' : 'Press Esc to return')}
            </span>
            <button
              type="button"
              className="ms-btn"
              data-testid="label-colors-exit-btn"
              disabled={saving}
              onClick={requestClose}
            >
              {tr('lc.exit')}
            </button>
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="label-colors-save-btn"
              aria-busy={saving}
              disabled={saving || !isDirty || hasInvalidDraft}
              onClick={() => void handleSave()}
            >
              {saving ? tr('lc.saving') : `${tr('lc.save')}${isDirty ? ` (${pendingChanges.length})` : ''}`}
            </button>
          </>
        }
      >
        {confirmDiscard && (
          <UnsavedConfirmStrip
            testId="label-colors-unsaved-confirm"
            keepTestId="label-colors-keep-editing-btn"
            discardTestId="label-colors-discard-btn"
            message={locale === 'zh'
              ? `有 ${pendingChanges.length} 项标签配色尚未保存，离开后会丢失。再按一次 Esc 或点击「放弃并离开」即可退出。`
              : `${pendingChanges.length} unsaved label color change(s) will be lost. Press Esc again or click Discard.`}
            keepLabel={locale === 'zh' ? '继续编辑' : 'Keep editing'}
            discardLabel={locale === 'zh' ? '放弃并离开' : 'Discard'}
            onKeep={() => setConfirmDiscard(false)}
            onDiscard={onClose}
          />
        )}

        {errorMsg && (
          <div className="ms-board-feedback-banner is-error" role="alert" data-testid="label-colors-error">
            {errorMsg}
          </div>
        )}
        {saveBanner && (
          <div
            className={`ms-board-feedback-banner is-${saveBanner.kind}`}
            role={saveBanner.kind === 'error' ? 'alert' : 'status'}
            data-testid="label-colors-status"
          >
            {saveBanner.message}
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
          <div className="ms-label-colors-list">
            {rows.map((row) => (
              <LabelColorRow
                key={row.name}
                row={row}
                rawVal={Object.prototype.hasOwnProperty.call(draftColors, row.name) ? draftColors[row.name] : row.color}
                saving={saving}
                locale={locale}
                tr={tr}
                onChange={handleDraftChange}
                onReset={handleResetRow}
              />
            ))}
          </div>
        )}
      </DetailShell>
    </div>
  )
}
