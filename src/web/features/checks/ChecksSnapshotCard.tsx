/**
 * src/web/features/checks/ChecksSnapshotCard.tsx —— 本地快照库状态读数卡片
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { SnapshotStatChip } from './checks-diagnostics-summary.js'

export interface ChecksSnapshotCardProps {
  readonly chips: ReadonlyArray<SnapshotStatChip>
  readonly locale: LocaleCode
}

export function ChecksSnapshotCard({ chips, locale }: ChecksSnapshotCardProps) {
  if (chips.length === 0) return null
  const label = locale === 'zh' ? '本地快照状态' : 'Local snapshot status'
  return (
    <section
      className="ms-pixel-card"
      data-testid="checks-snapshot-stats"
      aria-label={label}
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge">{label}</span>
      </div>
      <div className="ms-chip-row ms-settings-chips">
        {chips.map((chip) => (
          <span
            key={chip.testId}
            className={`ms-pixel-chip${chip.toneClass ? ` ${chip.toneClass}` : ''}`}
            data-testid={chip.testId}
          >
            {chip.text}
          </span>
        ))}
      </div>
    </section>
  )
}
