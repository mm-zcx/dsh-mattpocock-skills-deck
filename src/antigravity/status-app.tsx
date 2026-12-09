/**
 * src/antigravity/status-app.tsx —— deck_status_bar 超薄单行对话内联快捷状态条（方案 3）
 *
 * 紧贴中间聊天区最新回复底部（视觉上位于输入框正上方），复刻 DSH 输入区胶囊条的极简观感：
 *   - 单行超薄胶囊（~36px 高，自动向宿主上报紧凑高度，不占聊天区视野）
 *   - 完整保留核心快捷项：项目标识 / 可接(+新建需求) / 故障(+新建缺陷) / 诊断 / 沉淀 / 交接 / 环境 / 刷新与时间
 *   - 右端提供「直发 / 附上下文」模式切换与「自动:开/关」一键开关（与右侧面板共享 ui-prefs.json）
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps'

type SendMode = 'send' | 'context'

interface StatusBarPayload {
  ok?: boolean
  cwd?: string
  repoName?: string
  backendId?: string
  takeableCount?: number
  bugCount?: number
  triageCount?: number
  openTotal?: number
  envPassed?: number
  envTotal?: number
  updatedAt?: string
  note?: string
  prefs?: Record<string, string>
  reason?: string
}

const SEND_MODE_STORAGE_KEY = 'matt-deck:antigravity-send-mode'
const AUTO_INLINE_BAR_KEY = 'matt-deck:auto-inline-bar'

const CSS = `
:root {
  color-scheme: light dark;
}
html, body, #root {
  margin: 0;
  padding: 0;
  height: auto;
  background: transparent;
  color: var(--color-text-primary, #1f2328);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 12px;
  line-height: 1.3;
  overflow: hidden;
}
:root[data-theme="dark"] html,
:root[data-theme="dark"] body,
:root[data-theme="dark"] #root {
  color: var(--color-text-primary, #e6edf3);
}
.ag-sb-wrap {
  padding: 2px 1px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ag-sb-capsule {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
  padding: 3px 8px;
  min-height: 30px;
  border-radius: 14px;
  border: 1px solid var(--color-border-primary, #e2e6ec);
  background: var(--color-background-primary, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  box-sizing: border-box;
}
:root[data-theme="dark"] .ag-sb-capsule {
  border-color: var(--color-border-primary, #2a2d35);
  background: var(--color-background-secondary, #16181d);
  box-shadow: none;
}
.ag-sb-brand {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  font-size: 11.5px;
  padding: 1px 7px 1px 2px;
  border-right: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.25));
  margin-right: 2px;
  white-space: nowrap;
  color: var(--color-text-primary, inherit);
}
.ag-sb-repo {
  max-width: 128px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ag-sb-group {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
}
.ag-sb-group:hover {
  background: var(--color-background-tertiary, rgba(128, 128, 128, 0.08));
}
.ag-sb-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 11.5px;
  line-height: 1.35;
  white-space: nowrap;
  transition: background 110ms ease, border-color 110ms ease;
}
.ag-sb-chip:hover {
  background: var(--color-background-tertiary, rgba(128, 128, 128, 0.14));
  border-color: var(--color-border-primary, rgba(128, 128, 128, 0.25));
}
.ag-sb-chip:disabled {
  opacity: 0.55;
  cursor: default;
}
.ag-sb-plus {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  opacity: 0.62;
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}
.ag-sb-plus:hover {
  opacity: 1;
  background: var(--color-background-tertiary, rgba(128, 128, 128, 0.18));
}
.ag-sb-count {
  font-variant-numeric: tabular-nums;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
}
.ag-sb-green { color: #16a34a; }
.ag-sb-red { color: #dc2626; }
.ag-sb-amber { color: #d97706; }
.ag-sb-purple { color: #7c3aed; }
.ag-sb-blue { color: #2563eb; }
.ag-sb-muted { color: var(--color-text-secondary, #59636e); }
:root[data-theme="dark"] .ag-sb-green { color: #4ade80; }
:root[data-theme="dark"] .ag-sb-red { color: #f87171; }
:root[data-theme="dark"] .ag-sb-amber { color: #f59e0b; }
:root[data-theme="dark"] .ag-sb-purple { color: #c084fc; }
:root[data-theme="dark"] .ag-sb-blue { color: #58a6ff; }
:root[data-theme="dark"] .ag-sb-muted { color: var(--color-text-secondary, #a1a1aa); }
.ag-sb-spacer {
  flex: 1 1 auto;
}
.ag-sb-meta {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.ag-sb-pill-btn {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.3));
  background: transparent;
  color: var(--color-text-secondary, inherit);
  font-size: 10.5px;
  line-height: 1.45;
  cursor: pointer;
  white-space: nowrap;
}
.ag-sb-pill-btn:hover {
  background: var(--color-background-tertiary, rgba(128, 128, 128, 0.14));
  color: var(--color-text-primary, inherit);
}
.ag-sb-pill-btn.active {
  border-color: var(--color-ring-primary, #4f46e5);
  color: var(--color-text-info, #2563eb);
}
:root[data-theme="dark"] .ag-sb-pill-btn.active {
  color: #58a6ff;
}
.ag-sb-toast {
  font-size: 11px;
  opacity: 0.78;
  padding: 0 8px;
}
.ag-sb-ico {
  width: 12px;
  height: 12px;
  flex: none;
  display: inline-block;
}
@keyframes ag-sb-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.ag-sb-spin {
  animation: ag-sb-spin 900ms linear infinite;
}
`

function SvgIcon({ kind, spin }: { kind: string; spin?: boolean }) {
  const cls = `ag-sb-ico${spin ? ' ag-sb-spin' : ''}`
  if (kind === 'compass') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="8" cy="8" r="6.2" />
        <polygon points="10.8,5.2 9.1,9.1 5.2,10.8 6.9,6.9" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'target') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="8" cy="8" r="5.5" />
        <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'alert') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M8 2.2L14 13H2L8 2.2Z" />
        <line x1="8" y1="6.2" x2="8" y2="9.6" />
        <circle cx="8" cy="11.4" r="0.7" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'search') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="7" cy="7" r="4.3" />
        <line x1="10.4" y1="10.4" x2="13.8" y2="13.8" strokeLinecap="round" />
      </svg>
    )
  }
  if (kind === 'note') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
        <rect x="3" y="2.2" width="10" height="11.6" rx="1.6" />
        <line x1="5.5" y1="5.6" x2="10.5" y2="5.6" />
        <line x1="5.5" y1="8.4" x2="10.5" y2="8.4" />
        <line x1="5.5" y1="11.1" x2="8.8" y2="11.1" />
      </svg>
    )
  }
  if (kind === 'handoff') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 5.5H12.5M10 3L12.5 5.5L10 8" />
        <path d="M13.5 10.5H3.5M6 8L3.5 10.5L6 13" />
      </svg>
    )
  }
  if (kind === 'check') {
    return (
      <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8" cy="8" r="6" />
        <path d="M5.3 8.2L7.1 10L10.9 6.2" />
      </svg>
    )
  }
  return (
    <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3" />
      <polyline points="11.8,2.2 12.1,4.6 9.6,4.9" strokeLinejoin="round" />
    </svg>
  )
}

function StatusBarView({ app }: { app: App }) {
  const [data, setData] = React.useState<StatusBarPayload>({})
  const [sendMode, setSendMode] = React.useState<SendMode>('send')
  const [autoInlineBar, setAutoInlineBar] = React.useState<boolean>(true)
  const [refreshing, setRefreshing] = React.useState<boolean>(false)
  const [feedback, setFeedback] = React.useState<string>('')

  const flash = React.useCallback((msg: string) => {
    setFeedback(msg)
    window.setTimeout(() => setFeedback((cur) => (cur === msg ? '' : cur)), 2600)
  }, [])

  const applyPrefsEntries = React.useCallback((entries: Record<string, unknown> | undefined) => {
    if (!entries || typeof entries !== 'object') return
    if (entries[SEND_MODE_STORAGE_KEY] === 'send' || entries[SEND_MODE_STORAGE_KEY] === 'context') {
      setSendMode(entries[SEND_MODE_STORAGE_KEY] as SendMode)
    }
    if (entries[AUTO_INLINE_BAR_KEY] === 'off') {
      setAutoInlineBar(false)
    } else if (entries[AUTO_INLINE_BAR_KEY] === 'on') {
      setAutoInlineBar(true)
    }
  }, [])

  const callPrefsNarrow = React.useCallback(
    async (action: 'get' | 'set' | 'remove', key?: string, value?: string): Promise<Record<string, unknown> | null> => {
      try {
        const res = await app.callServerTool({
          name: 'deck_status_prefs',
          arguments: action === 'get' ? { action: 'get' } : { action, key, value },
        })
        if (!res?.isError) {
          const sc = res?.structuredContent as { prefs?: Record<string, unknown>; entries?: Record<string, unknown> } | undefined
          return sc?.prefs || sc?.entries || {}
        }
        // 若 Sidecar 本身不可达，不回退旧入口，直接结束
        const errSc = res?.structuredContent as { reason?: string } | undefined
        if (errSc?.reason === 'sidecar-unreachable') {
          return null
        }
      } catch {
        // 过渡期旧版 mcp-server 尚未下线 deck_ui_storage 时自动兼容兜底
      }
      try {
        const legacyOp = action === 'get' ? 'load' : action
        const legacy = await app.callServerTool({
          name: 'deck_ui_storage',
          arguments: legacyOp === 'load' ? { op: 'load' } : { op: legacyOp, key, value },
        })
        const sc = legacy?.structuredContent as { entries?: Record<string, unknown>; prefs?: Record<string, unknown> } | undefined
        return sc?.entries || sc?.prefs || {}
      } catch {
        return null
      }
    },
    [app],
  )

  React.useEffect(() => {
    const syncHost = (ctx: any) => {
      if (ctx?.theme) {
        try { applyDocumentTheme(ctx.theme) } catch {}
        document.documentElement.dataset.theme = ctx.theme
      }
      if (ctx?.styles?.variables) {
        try { applyHostStyleVariables(ctx.styles.variables) } catch {}
      }
    }

    app.ontoolresult = (res: any) => {
      const sc = res?.structuredContent as StatusBarPayload | undefined
      if (sc && typeof sc === 'object') {
        setData(sc)
        if (sc.prefs && typeof sc.prefs === 'object') {
          applyPrefsEntries(sc.prefs)
        }
      }
    }

    app.onhostcontextchanged = syncHost

    app.connect()
      .then(async () => {
        syncHost(app.getHostContext())
        const entries = await callPrefsNarrow('get')
        if (entries) applyPrefsEntries(entries)
      })
      .catch(() => {})
  }, [app, applyPrefsEntries, callPrefsNarrow])

  const caps = (app.getHostCapabilities?.() || {}) as Record<string, unknown>
  const canMessage = Boolean(caps.message)
  const canContext = Boolean(caps.updateModelContext)

  const toggleSendMode = async () => {
    const next: SendMode = sendMode === 'send' ? 'context' : 'send'
    setSendMode(next)
    flash(next === 'send' ? '按钮动作：直接发送到对话' : '按钮动作：附为下条消息上下文')
    await callPrefsNarrow('set', SEND_MODE_STORAGE_KEY, next)
  }

  const toggleAutoInline = async () => {
    const next = !autoInlineBar
    setAutoInlineBar(next)
    flash(next ? '已开启：每轮回复末尾自动在中间展示状态条' : '已关闭：不再自动附带中间状态条（仍可随时说 /deck-bar 唤出）')
    await callPrefsNarrow('set', AUTO_INLINE_BAR_KEY, next ? 'on' : 'off')
  }

  const deliverPrompt = async (prompt: string, label: string, opts?: { newSession?: boolean }) => {
    const clean = prompt.trim()
    if (!clean) return
    if (opts?.newSession && canMessage) {
      try {
        await (app as any).sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
          _meta: { 'com.google.antigravity/message': { target: 'new' } },
        })
        flash(`已在新会话发起「${label}」`)
        return
      } catch {}
    }
    if (sendMode === 'send' && canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
        })
        flash(`已发送「${label}」到当前对话`)
        return
      } catch {}
    }
    if (canContext) {
      try {
        await (app as any).updateModelContext({
          content: [
            {
              type: 'text',
              text: clean,
              _meta: { 'com.google.antigravity/ui': { label } },
            },
          ],
        })
        flash(`已将「${label}」附为待编辑上下文`)
        return
      } catch {}
    }
    if (canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
        })
        flash(`已发送「${label}」到当前对话`)
        return
      } catch {}
    }
    flash('当前视图不支持发送指令')
  }

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      let res: any = null
      let shouldFallbackLegacy = false
      try {
        res = await app.callServerTool({
          name: 'deck_status_refresh',
          arguments: { cwd: data.cwd || undefined, force: true },
        })
        const scErr = res?.structuredContent as StatusBarPayload | undefined
        if (res?.isError && scErr?.reason === 'sidecar-unreachable') {
          flash('Sidecar 未运行，请检查右侧面板状态')
          return
        }
        if (res?.isError) {
          shouldFallbackLegacy = true
        }
      } catch {
        shouldFallbackLegacy = true
      }

      if (shouldFallbackLegacy) {
        res = await app.callServerTool({
          name: 'deck_status_bar',
          arguments: { cwd: data.cwd || undefined, force: true },
        })
      }

      const sc = res?.structuredContent as StatusBarPayload | undefined
      if (sc && typeof sc === 'object' && !res?.isError) {
        setData(sc)
        if (sc.prefs && typeof sc.prefs === 'object') {
          applyPrefsEntries(sc.prefs)
        }
        flash('已刷新项目实时状态')
      } else {
        flash('刷新失败，请稍后重试')
      }
    } catch {
      flash('刷新失败，请稍后重试')
    } finally {
      setRefreshing(false)
    }
  }

  const cwdHint = data.cwd ? `（工作区：${data.cwd}）` : ''
  const takeable = Number(data.takeableCount || 0)
  const bugs = Number(data.bugCount || 0)
  const triage = Number(data.triageCount || 0)
  const envPassed = Number(data.envPassed || 0)
  const envTotal = Number(data.envTotal || 0)
  const envCls = envTotal === 0 ? 'ag-sb-muted' : envPassed === envTotal ? 'ag-sb-green' : 'ag-sb-amber'
  const shortTime = data.updatedAt ? data.updatedAt.split(' ').pop() || data.updatedAt : ''

  return (
    <div className="ag-sb-wrap">
      <div className="ag-sb-capsule">
        <span
          className="ag-sb-brand"
          title={`${data.repoName || 'MattSkills'}${data.backendId ? ` [${data.backendId}]` : ''}${data.cwd ? `\n${data.cwd}` : ''}`}
        >
          <SvgIcon kind="compass" />
          <span className="ag-sb-repo">{data.repoName || 'MattSkills'}</span>
        </span>

        <span className="ag-sb-group ag-sb-green">
          <button
            className="ag-sb-chip"
            onClick={() =>
              void deliverPrompt(
                `请用 deck_issue_list 查看当前项目${cwdHint}的可接工单（open 且 ready-for-agent / 未阻塞），按优先级推荐下一张最适合立即推进的票。`,
                '查看可接任务',
              )
            }
            title="查看当前项目可接任务并推荐下一步"
          >
            <SvgIcon kind="target" />
            <span>可接</span>
            <span className="ag-sb-count">{takeable}</span>
          </button>
          <button
            className="ag-sb-plus"
            onClick={() =>
              void deliverPrompt(
                `/wayfinder\n请结合当前项目${cwdHint}开启一张新的需求探索地图，先向我了解需求目标与边界。`,
                '新建需求',
                { newSession: false },
              )
            }
            title="发起新需求探索（/wayfinder）"
          >
            +
          </button>
        </span>

        <span className="ag-sb-group ag-sb-red">
          <button
            className="ag-sb-chip"
            onClick={() =>
              void deliverPrompt(
                `请用 deck_issue_list 查看当前项目${cwdHint}带 bug 标签的未关闭缺陷单，并结合 diagnosing-bugs 技能协助定位优先级最高的故障。`,
                '故障排查',
              )
            }
            title="查看未关闭故障单并进入故障排查"
          >
            <SvgIcon kind="alert" />
            <span>故障</span>
            <span className="ag-sb-count">{bugs}</span>
          </button>
          <button
            className="ag-sb-plus"
            onClick={() =>
              void deliverPrompt(
                `请帮我在当前项目${cwdHint}记录一张新的缺陷工单（bug + needs-triage），先问我复现现象、预期行为和影响范围，确认后用 deck_issue_create 建票。`,
                '新建缺陷',
              )
            }
            title="快速记录新缺陷单（+bug）"
          >
            +
          </button>
        </span>

        <button
          className="ag-sb-chip ag-sb-amber"
          onClick={() =>
            void deliverPrompt(
              `请用 deck_issue_list 查看当前项目${cwdHint}带 needs-triage 标签的待诊断工单，逐条评估状态并给出分诊建议。`,
              '工单诊断',
            )
          }
          title="分诊待诊断（needs-triage）工单"
        >
          <SvgIcon kind="search" />
          <span>诊断</span>
          <span className="ag-sb-count">{triage}</span>
        </button>

        <button
          className="ag-sb-chip ag-sb-purple"
          onClick={() =>
            void deliverPrompt(
              `请整理本轮对话中已经确认的领域术语、架构决策或避坑约定${cwdHint}，给出可沉淀到 GLOSSARY.md、docs/adr/ 或项目规则文档的改动建议。`,
              '知识沉淀',
            )
          }
          title="沉淀本轮重要结论与领域约定"
        >
          <SvgIcon kind="note" />
          <span>沉淀</span>
        </button>

        <button
          className="ag-sb-chip ag-sb-blue"
          onClick={() =>
            void deliverPrompt(
              `请为当前对话生成一份结构化交接摘要${cwdHint}（已完成项、当前卡点、未提交改动、下一步行动与验证命令），方便在新会话中无缝接手。`,
              '生成交接',
            )
          }
          title="生成结构化会话交接摘要"
        >
          <SvgIcon kind="handoff" />
          <span>交接</span>
        </button>

        <button
          className={`ag-sb-chip ${envCls}`}
          onClick={() =>
            void deliverPrompt(
              `请用 deck_context 检查当前项目${cwdHint}的追踪器后端与运行环境是否全部就绪，列出任何缺失项和修复方式。`,
              '环境检查',
            )
          }
          title="检查当前项目追踪器后端与依赖环境"
        >
          <SvgIcon kind="check" />
          <span>环境</span>
          <span className="ag-sb-count">{envTotal > 0 ? `${envPassed}/${envTotal}` : '--'}</span>
        </button>

        <span className="ag-sb-spacer" />

        <span className="ag-sb-meta">
          <button
            className="ag-sb-chip ag-sb-muted"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            title={data.updatedAt ? `最近快照：${data.updatedAt}，点击强制刷新` : '强制刷新实时计数'}
          >
            <SvgIcon kind="refresh" spin={refreshing} />
            {shortTime && <span className="ag-sb-count">{shortTime}</span>}
          </button>

          {(canMessage || canContext) && (
            <button
              className={`ag-sb-pill-btn ${sendMode === 'context' ? 'active' : ''}`}
              onClick={() => void toggleSendMode()}
              title="切换按钮动作：直发当前对话 / 附为待编辑上下文"
            >
              {sendMode === 'send' ? '直发' : '附上下文'}
            </button>
          )}

          <button
            className={`ag-sb-pill-btn ${autoInlineBar ? 'active' : ''}`}
            onClick={() => void toggleAutoInline()}
            title={autoInlineBar ? '已开启每轮自动附带中间状态条，点击可关闭' : '已关闭每轮自动附带，点击可重新开启'}
          >
            {autoInlineBar ? '自动:开' : '自动:关'}
          </button>
        </span>
      </div>

      {(feedback || data.note) && <div className="ag-sb-toast">{feedback || data.note}</div>}
    </div>
  )
}

const styleEl = document.createElement('style')
styleEl.textContent = CSS
document.head.appendChild(styleEl)

const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
rootEl.id = 'root'
const appInstance = new App({ name: 'MattSkillsDeck StatusBar', version: '2.0.0' }, {})
createRoot(rootEl).render(<StatusBarView app={appInstance} />)
