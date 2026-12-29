/**
 * src/web/inline/status-bar/StatusIcons.tsx —— 对话内联快捷状态条矢量图标集
 *
 * 将纯展示图标从主视图拆分出来，避免主视图超过单文件行数上限；
 * 所有图标均为装饰性图形，显式标记 aria-hidden 与 focusable="false"，
 * 确保屏幕阅读器与键盘遍历只聚焦到带语义标签的按钮本身。
 */

export type StatusIconKind =
  | 'compass'
  | 'target'
  | 'alert'
  | 'search'
  | 'note'
  | 'handoff'
  | 'check'
  | 'refresh'

export function SvgIcon({ kind, spin }: { kind: StatusIconKind; spin?: boolean }) {
  const cls = `ag-sb-ico${spin ? ' ag-sb-spin' : ''}`
  if (kind === 'compass') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="8" cy="8" r="6.2" />
        <polygon points="10.8,5.2 9.1,9.1 5.2,10.8 6.9,6.9" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'target') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="8" cy="8" r="5.5" />
        <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'alert') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M8 2.2L14 13H2L8 2.2Z" />
        <line x1="8" y1="6.2" x2="8" y2="9.6" />
        <circle cx="8" cy="11.4" r="0.7" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'search') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="7" cy="7" r="4.3" />
        <line x1="10.4" y1="10.4" x2="13.8" y2="13.8" strokeLinecap="round" />
      </svg>
    )
  }
  if (kind === 'note') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
        <rect x="3" y="2.2" width="10" height="11.6" rx="1.6" />
        <line x1="5.5" y1="5.6" x2="10.5" y2="5.6" />
        <line x1="5.5" y1="8.4" x2="10.5" y2="8.4" />
        <line x1="5.5" y1="11.1" x2="8.8" y2="11.1" />
      </svg>
    )
  }
  if (kind === 'handoff') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 5.5H12.5M10 3L12.5 5.5L10 8" />
        <path d="M13.5 10.5H3.5M6 8L3.5 10.5L6 13" />
      </svg>
    )
  }
  if (kind === 'check') {
    return (
      <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8" cy="8" r="6" />
        <path d="M5.3 8.2L7.1 10L10.9 6.2" />
      </svg>
    )
  }
  return (
    <svg className={cls} aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3" />
      <polyline points="11.8,2.2 12.1,4.6 9.6,4.9" strokeLinejoin="round" />
    </svg>
  )
}
