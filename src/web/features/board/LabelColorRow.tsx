/**
 * src/web/features/board/LabelColorRow.tsx —— 标签配色抽屉单行编辑项（色块预览、取色器、还原与格式校验）
 */

import type { LabelColorEntry } from '../../../shared/api-contract/index.js'
import { colorsDiffer, isColor, normalizeColor } from '../../../shared/label-color/src/colors.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { contrastTextForHex } from './board-model.js'

export interface LabelColorRowProps {
  readonly row: LabelColorEntry
  readonly rawVal: string
  readonly saving: boolean
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly onChange: (name: string, value: string) => void
  readonly onReset: (name: string) => void
}

export function LabelColorRow({
  row,
  rawVal,
  saving,
  locale,
  tr,
  onChange,
  onReset,
}: LabelColorRowProps) {
  const validHex = normalizeColor(rawVal)
  const dirty = colorsDiffer(row.color, rawVal)
  const invalid = dirty && !isColor(rawVal)
  const errorId = `label-color-error-${row.name}`

  return (
    <div
      className={`ms-label-color-row${invalid ? ' is-invalid' : dirty ? ' is-dirty' : ''}`}
      data-testid={`label-color-row-${row.name}`}
    >
      <div className="ms-label-color-info">
        <span
          className="ms-pixel-chip ms-label-color-preview"
          style={validHex ? {
            background: `#${validHex}`,
            borderColor: `#${validHex}`,
            color: contrastTextForHex(validHex),
          } : undefined}
        >
          {row.name}
        </span>
        {row.description && (
          <span className="ms-pixel-num">{row.description}</span>
        )}
        {invalid && (
          <span id={errorId} className="ms-label-color-error" role="alert" data-testid={`label-color-error-${row.name}`}>
            {tr('lc.hexFormat')}
          </span>
        )}
      </div>

      <div className="ms-label-color-controls">
        {dirty && (
          <button
            type="button"
            className="ms-btn is-ghost"
            data-testid={`label-color-reset-${row.name}`}
            disabled={saving}
            onClick={() => onReset(row.name)}
          >
            {locale === 'zh' ? '还原' : 'Reset'}
          </button>
        )}
        <input
          type="color"
          className="ms-color-swatch"
          aria-label={`${row.name} ${tr('lc.colorValue')}`}
          title={tr('lc.swatchTip')}
          disabled={saving}
          value={validHex ? `#${validHex}` : '#808080'}
          onChange={(e) => onChange(row.name, e.target.value)}
        />
        <input
          type="text"
          className={`ms-path-input ms-color-hex-input${invalid ? ' is-invalid' : ''}`}
          data-testid={`label-color-input-${row.name}`}
          aria-label={locale === 'zh' ? `${row.name} 十六进制色值` : `${row.name} hex color value`}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          disabled={saving}
          value={rawVal}
          placeholder={tr('lc.uncolored')}
          onChange={(e) => onChange(row.name, e.target.value)}
        />
      </div>
    </div>
  )
}
