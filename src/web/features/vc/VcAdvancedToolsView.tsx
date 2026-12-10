/**
 * 「进阶工具」子视图。
 * 统一收纳冲突向导、变基待办、子模块、Git 配置、诊断命令与仓库维护，按需加载以控制首次渲染体量。
 */

import { useState, type FormEvent } from 'react'

import { vcText } from './vc-helpers.js'
import type { LocaleCode, VcToolsState } from './vc-types.js'

export interface VcAdvancedToolsViewProps {
  readonly locale: LocaleCode
  readonly tools: VcToolsState
  readonly busy: boolean
  readonly onLoadConflicts: () => void
  readonly onInspectConflict: (path: string) => void
  readonly onPrecheckConflictOp: (opts: {
    readonly op: 'take-side' | 'mark-resolved' | 'op-continue' | 'op-abort'
    readonly path?: string
    readonly side?: 'ours' | 'theirs'
  }) => void
  readonly onLoadRebase: () => void
  readonly onLoadSubmodules: () => void
  readonly onLoadConfig: () => void
  readonly onPrecheckConfigSet: (opts: {
    readonly key: string
    readonly value: string
    readonly scope: 'local' | 'global'
  }) => void
  readonly onRunDiagnostic: (
    kind: 'bisect-status' | 'for-each-ref' | 'grep' | 'replace-list' | 'rev-parse',
    params?: Readonly<Record<string, unknown>>,
  ) => void
  readonly onLoadMaintenance: (
    op?:
      | 'overview'
      | 'objects'
      | 'unreachable'
      | 'repack'
      | 'commit-graph'
      | 'multi-pack-index'
      | 'pack-refs'
      | 'maintenance-status',
  ) => void
  readonly onPrecheckGc: () => void
  readonly onStartFsck: () => void
}

type ToolPanelKey = 'conflicts' | 'rebase' | 'submodules' | 'config' | 'diagnostics' | 'maintenance'

export function VcAdvancedToolsView(props: VcAdvancedToolsViewProps) {
  const {
    locale,
    tools,
    busy,
    onLoadConflicts,
    onInspectConflict,
    onPrecheckConflictOp,
    onLoadRebase,
    onLoadSubmodules,
    onLoadConfig,
    onPrecheckConfigSet,
    onRunDiagnostic,
    onLoadMaintenance,
    onPrecheckGc,
    onStartFsck,
  } = props

  const [panel, setPanel] = useState<ToolPanelKey>('conflicts')
  const [cfgKey, setCfgKey] = useState<string>('')
  const [cfgValue, setCfgValue] = useState<string>('')
  const [cfgScope, setCfgScope] = useState<'local' | 'global'>('local')
  const [revInput, setRevInput] = useState<string>('HEAD')

  const selectPanel = (next: ToolPanelKey) => {
    setPanel(next)
    if (next === 'conflicts') onLoadConflicts()
    else if (next === 'rebase') onLoadRebase()
    else if (next === 'submodules') onLoadSubmodules()
    else if (next === 'config') onLoadConfig()
    else if (next === 'maintenance') onLoadMaintenance('overview')
  }

  const handleSaveConfig = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!cfgKey.trim()) return
    onPrecheckConfigSet({ key: cfgKey.trim(), value: cfgValue, scope: cfgScope })
  }

  const tabs: ReadonlyArray<{ readonly key: ToolPanelKey; readonly label: string }> = [
    { key: 'conflicts', label: vcText(locale, '冲突', 'Conflicts') },
    { key: 'rebase', label: vcText(locale, '变基', 'Rebase') },
    { key: 'submodules', label: vcText(locale, '子模块', 'Submodules') },
    { key: 'config', label: vcText(locale, '配置', 'Config') },
    { key: 'diagnostics', label: vcText(locale, '诊断', 'Diagnostics') },
    { key: 'maintenance', label: vcText(locale, '维护', 'Maintenance') },
  ]

  return (
    <div
      className="ms-vc-tools-view"
      data-testid="vc-view-tools"
      style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
    >
      <div className="ms-chip-row" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`ms-btn ${panel === item.key ? 'ms-tab--active' : ''}`}
            data-testid={`vc-tool-tab-${item.key}`}
            onClick={() => selectPanel(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {panel === 'conflicts' ? (
        <section className="ms-pixel-card" data-testid="vc-tool-panel-conflicts" style={{ padding: '8px', border: '1px solid var(--ms-border, #334155)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '12px' }}>{vcText(locale, '冲突解决向导', 'Conflict Resolution Wizard')}</strong>
            <button type="button" className="ms-btn" onClick={onLoadConflicts} disabled={tools.conflictsLoading}>
              {vcText(locale, '扫描冲突', 'Scan')}
            </button>
          </div>
          {tools.conflictsError ? <div className="ms-error-card" style={{ fontSize: '12px' }}>{tools.conflictsError}</div> : null}
          {tools.conflicts.length === 0 ? (
            <div className="ms-muted-text" style={{ fontSize: '12px' }}>
              {vcText(locale, '当前没有未解决的合并/变基冲突。', 'No active merge or rebase conflicts.')}
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {tools.conflicts.map((item) => (
                <li key={item.path} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>{item.path}</span>
                  <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                    <button type="button" className="ms-btn" onClick={() => onInspectConflict(item.path)}>
                      {vcText(locale, '查看标记', 'Inspect')}
                    </button>
                    <button type="button" className="ms-btn" disabled={busy} onClick={() => onPrecheckConflictOp({ op: 'take-side', path: item.path, side: 'ours' })}>
                      {vcText(locale, '采用 Ours', 'Use Ours')}
                    </button>
                    <button type="button" className="ms-btn" disabled={busy} onClick={() => onPrecheckConflictOp({ op: 'take-side', path: item.path, side: 'theirs' })}>
                      {vcText(locale, '采用 Theirs', 'Use Theirs')}
                    </button>
                    <button type="button" className="ms-btn" disabled={busy} onClick={() => onPrecheckConflictOp({ op: 'mark-resolved', path: item.path })}>
                      {vcText(locale, '标记已解决', 'Mark Resolved')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button type="button" className="ms-btn" disabled={busy} onClick={() => onPrecheckConflictOp({ op: 'op-continue' })}>
              {vcText(locale, '继续操作', 'Continue')}
            </button>
            <button type="button" className="ms-btn" disabled={busy} onClick={() => onPrecheckConflictOp({ op: 'op-abort' })}>
              {vcText(locale, '中止并还原', 'Abort')}
            </button>
          </div>
          {tools.conflictMarkerText ? (
            <pre style={{ margin: 0, fontSize: '11px', whiteSpace: 'pre-wrap' }}>{tools.conflictMarkerText}</pre>
          ) : null}
        </section>
      ) : null}

      {panel === 'rebase' ? (
        <section className="ms-pixel-card" data-testid="vc-tool-panel-rebase" style={{ padding: '8px', border: '1px solid var(--ms-border, #334155)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '12px' }}>{vcText(locale, '变基状态与待办', 'Rebase Status & Todo')}</strong>
            <button type="button" className="ms-btn" onClick={onLoadRebase} disabled={tools.rebaseLoading}>
              {vcText(locale, '读取', 'Read')}
            </button>
          </div>
          {tools.rebaseError ? <div className="ms-error-card" style={{ fontSize: '12px' }}>{tools.rebaseError}</div> : null}
          <div className="ms-muted-text" style={{ fontSize: '12px' }}>{tools.rebaseSummary || vcText(locale, '点击读取变基状态。', 'Click Read to inspect rebase status.')}</div>
          {tools.rebaseTodos.length > 0 ? (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '12px' }}>
              {tools.rebaseTodos.map((todo) => (
                <li key={`${todo.index}:${todo.oid}`}>
                  <code>{todo.action}</code> {todo.oid.slice(0, 7)} {todo.subject}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {panel === 'submodules' ? (
        <section className="ms-pixel-card" data-testid="vc-tool-panel-submodules" style={{ padding: '8px', border: '1px solid var(--ms-border, #334155)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '12px' }}>{vcText(locale, '子模块 (Submodules)', 'Submodules')}</strong>
            <button type="button" className="ms-btn" onClick={onLoadSubmodules} disabled={tools.submodulesLoading}>
              {vcText(locale, '读取', 'Read')}
            </button>
          </div>
          {tools.submodulesError ? <div className="ms-error-card" style={{ fontSize: '12px' }}>{tools.submodulesError}</div> : null}
          {tools.submodules.length === 0 ? (
            <div className="ms-muted-text" style={{ fontSize: '12px' }}>
              {vcText(locale, '当前仓库未配置子模块。', 'No submodules found.')}
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '12px' }}>
              {tools.submodules.map((sub) => (
                <li key={sub.path}>
                  {sub.path} {sub.oid ? `(${sub.oid.slice(0, 7)})` : ''} {sub.status ?? ''}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {panel === 'config' ? (
        <section className="ms-pixel-card" data-testid="vc-tool-panel-config" style={{ padding: '8px', border: '1px solid var(--ms-border, #334155)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '12px' }}>{vcText(locale, '配置与钩子', 'Config & Hooks')}</strong>
            <button type="button" className="ms-btn" onClick={onLoadConfig} disabled={tools.configLoading}>
              {vcText(locale, '读取配置', 'Load Config')}
            </button>
          </div>
          {tools.configError ? <div className="ms-error-card" style={{ fontSize: '12px' }}>{tools.configError}</div> : null}
          <form onSubmit={handleSaveConfig} style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <select value={cfgScope} onChange={(e) => setCfgScope(e.target.value === 'global' ? 'global' : 'local')}>
              <option value="local">local</option>
              <option value="global">global</option>
            </select>
            <input type="text" value={cfgKey} placeholder="user.name" onChange={(e) => setCfgKey(e.target.value)} style={{ flex: '1 1 100px', fontSize: '12px' }} />
            <input type="text" value={cfgValue} placeholder="value" onChange={(e) => setCfgValue(e.target.value)} style={{ flex: '1 1 100px', fontSize: '12px' }} />
            <button type="submit" className="ms-btn" disabled={busy}>
              {vcText(locale, '预检写入', 'Check & Set')}
            </button>
          </form>
          {tools.configEntries.length > 0 ? (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {tools.configEntries.slice(0, 25).map((entry, idx) => (
                <li key={`${entry.key}:${idx}`} style={{ overflowWrap: 'anywhere' }}>
                  <code>{entry.key}</code> = {entry.value}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {panel === 'diagnostics' ? (
        <section className="ms-pixel-card" data-testid="vc-tool-panel-diagnostics" style={{ padding: '8px', border: '1px solid var(--ms-border, #334155)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <strong style={{ fontSize: '12px' }}>{vcText(locale, '只读诊断检查', 'Repository Diagnostics')}</strong>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <input type="text" value={revInput} onChange={(e) => setRevInput(e.target.value)} style={{ flex: '1 1 100px', fontSize: '12px' }} />
            <button type="button" className="ms-btn" disabled={tools.diagnosticsLoading} onClick={() => onRunDiagnostic('rev-parse', { rev: revInput })}>
              rev-parse
            </button>
            <button type="button" className="ms-btn" disabled={tools.diagnosticsLoading} onClick={() => onRunDiagnostic('bisect-status')}>
              bisect-status
            </button>
            <button type="button" className="ms-btn" disabled={tools.diagnosticsLoading} onClick={() => onRunDiagnostic('for-each-ref', { count: 20 })}>
              for-each-ref
            </button>
          </div>
          {tools.diagnosticsError ? <div className="ms-error-card" style={{ fontSize: '12px' }}>{tools.diagnosticsError}</div> : null}
          {tools.diagnosticsResult ? (
            <pre style={{ margin: 0, fontSize: '11px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{tools.diagnosticsResult}</pre>
          ) : null}
        </section>
      ) : null}

      {panel === 'maintenance' ? (
        <section className="ms-pixel-card" data-testid="vc-tool-panel-maintenance" style={{ padding: '8px', border: '1px solid var(--ms-border, #334155)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <strong style={{ fontSize: '12px' }}>{vcText(locale, '仓库维护与完整性检查', 'Maintenance & Integrity')}</strong>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button type="button" className="ms-btn" disabled={tools.maintenanceLoading} onClick={() => onLoadMaintenance('overview')}>
              {vcText(locale, '读取概览', 'Overview')}
            </button>
            <button type="button" className="ms-btn" disabled={tools.maintenanceLoading} onClick={() => onLoadMaintenance('objects')}>
              {vcText(locale, '对象统计', 'Objects')}
            </button>
            <button type="button" className="ms-btn" disabled={busy} onClick={onStartFsck}>
              {vcText(locale, '启动 Fsck', 'Run Fsck')}
            </button>
            <button type="button" className="ms-btn" disabled={busy} onClick={onPrecheckGc}>
              {vcText(locale, '预检 GC', 'Precheck GC')}
            </button>
          </div>
          {tools.maintenanceError ? <div className="ms-error-card" style={{ fontSize: '12px' }}>{tools.maintenanceError}</div> : null}
          {tools.maintenanceSummary ? (
            <pre style={{ margin: 0, fontSize: '11px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{tools.maintenanceSummary}</pre>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
