/**
 * src/web/features/board/UnsavedConfirmStrip.tsx —— 未保存修改离开确认条
 *
 * 供 CreateTicketForm 与 LabelColorsDrawer 复用，保持文案、语义角色与窄屏排版一致。
 */

export interface UnsavedConfirmStripProps {
  readonly message: string
  readonly keepLabel: string
  readonly discardLabel: string
  readonly testId: string
  readonly keepTestId: string
  readonly discardTestId: string
  readonly onKeep: () => void
  readonly onDiscard: () => void
}

export function UnsavedConfirmStrip({
  message,
  keepLabel,
  discardLabel,
  testId,
  keepTestId,
  discardTestId,
  onKeep,
  onDiscard,
}: UnsavedConfirmStripProps) {
  return (
    <div className="ms-board-confirm-strip" role="alert" data-testid={testId}>
      <span>{message}</span>
      <div className="ms-board-confirm-actions">
        <button type="button" className="ms-btn" data-testid={keepTestId} onClick={onKeep}>
          {keepLabel}
        </button>
        <button type="button" className="ms-btn is-primary" data-testid={discardTestId} onClick={onDiscard}>
          {discardLabel}
        </button>
      </div>
    </div>
  )
}
