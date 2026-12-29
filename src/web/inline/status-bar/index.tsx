/**
 * src/web/inline/status-bar/index.tsx —— 对话内联快捷状态条 MCP App
 *
 * 紧贴聊天区最新回复底部，严守既有轻量功能边界（不新增扩展胶囊）：
 *   - 展示项目标识、可接(+新建需求)、故障(+新建缺陷)、诊断、沉淀、交接、环境、刷新
 *   - 右端提供「直发 / 附上下文」切换与「自动:开/关」一键开关，共享 ui-prefs.json
 *   - 仅调用窄转发口 deck_status_refresh 与 deck_status_prefs
 *   - 键盘支持水平方向键切换焦点，异步操作加防连点锁、忙态语义与固定单行无障碍反馈槽位
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles/tokens.css'
import './status-bar.css'
import { App } from '@modelcontextprotocol/ext-apps'
import { createHostThemeSync } from '../host-theme.js'
import {
  PREF_KEY_AUTO_INLINE_BAR,
  PREF_KEY_SEND_MODE,
  parseAutoInlineBar,
  parseSendMode,
  serializeAutoInlineBar,
  type SendMode,
} from '../shared-prefs.js'
import { SvgIcon } from './StatusIcons.js'
import {
  buildStatusPrompts,
  deliverPromptViaApp,
  formatBackendLabel,
  handleToolbarKeyDown,
  requestPrefsNarrow,
  type StatusBarPayload,
} from './status-bar-actions.js'

type PrefSavingKey = 'sendMode' | 'autoInline' | null

function StatusBarView({ app }: { app: App }) {
  const [data, setData] = React.useState<StatusBarPayload>({})
  const [sendMode, setSendMode] = React.useState<SendMode>('send')
  const [autoInlineBar, setAutoInlineBar] = React.useState<boolean>(true)
  const [refreshing, setRefreshing] = React.useState<boolean>(false)
  const [savingPref, setSavingPref] = React.useState<PrefSavingKey>(null)
  const [pendingAction, setPendingAction] = React.useState<string>('')
  const [feedback, setFeedback] = React.useState<string>('')

  const refreshBusyRef = React.useRef(false)
  const prefBusyRef = React.useRef<PrefSavingKey>(null)
  const promptBusyRef = React.useRef(false)

  const flash = React.useCallback((msg: string) => {
    setFeedback(msg)
    window.setTimeout(() => setFeedback((cur) => (cur === msg ? '' : cur)), 2600)
  }, [])

  const applyPrefsEntries = React.useCallback((entries: Record<string, unknown> | undefined) => {
    if (!entries || typeof entries !== 'object') return
    setSendMode((cur) => parseSendMode(entries[PREF_KEY_SEND_MODE], cur))
    setAutoInlineBar((cur) => parseAutoInlineBar(entries[PREF_KEY_AUTO_INLINE_BAR], cur))
  }, [])

  React.useEffect(() => {
    const themeSync = createHostThemeSync(app)
    app.ontoolresult = (res) => {
      const sc = res?.structuredContent as StatusBarPayload | undefined
      if (sc && typeof sc === 'object') {
        setData(sc)
        if (sc.prefs && typeof sc.prefs === 'object') applyPrefsEntries(sc.prefs)
      }
    }
    app
      .connect()
      .then(async () => {
        themeSync.syncHost(app.getHostContext())
        const res = await requestPrefsNarrow(app, 'get')
        if (res.ok) applyPrefsEntries(res.prefs)
        else if (res.unreachable) flash('面板服务未运行，请检查右侧面板状态')
      })
      .catch(() => {})
    return () => themeSync.dispose()
  }, [app, applyPrefsEntries, flash])

  const caps = (app.getHostCapabilities?.() || {}) as Record<string, unknown>
  const canMessage = Boolean(caps.message)
  const canContext = Boolean(caps.updateModelContext)

  const togglePref = async (kind: 'sendMode' | 'autoInline') => {
    if (prefBusyRef.current) return
    prefBusyRef.current = kind
    setSavingPref(kind)
    const prevSend = sendMode
    const prevAuto = autoInlineBar
    const isSend = kind === 'sendMode'
    const nextSend: SendMode = prevSend === 'send' ? 'context' : 'send'
    const nextAuto = !prevAuto
    if (isSend) setSendMode(nextSend)
    else setAutoInlineBar(nextAuto)
    try {
      const res = await requestPrefsNarrow(
        app,
        'set',
        isSend ? PREF_KEY_SEND_MODE : PREF_KEY_AUTO_INLINE_BAR,
        isSend ? nextSend : serializeAutoInlineBar(nextAuto),
      )
      if (res.ok) {
        applyPrefsEntries(res.prefs)
        flash(
          isSend
            ? nextSend === 'send' ? '已切换：按钮改为直接发送' : '已切换：按钮改为附为上下文'
            : nextAuto ? '已开启：每轮回复末尾自动展示状态条' : '已关闭：不再自动附带状态条',
        )
      } else {
        if (isSend) setSendMode(prevSend)
        else setAutoInlineBar(prevAuto)
        flash(res.unreachable ? '面板服务未运行，偏好未保存' : '保存偏好失败，已恢复原设置')
      }
    } finally {
      prefBusyRef.current = null
      setSavingPref(null)
    }
  }

  const deliverPrompt = async (actionKey: string, prompt: string, label: string) => {
    const clean = prompt.trim()
    if (!clean || promptBusyRef.current) return
    promptBusyRef.current = true
    setPendingAction(actionKey)
    try {
      const outcome = await deliverPromptViaApp({
        app,
        prompt: clean,
        label,
        sendMode,
        canMessage,
        canContext,
      })
      flash(outcome.message)
    } finally {
      promptBusyRef.current = false
      setPendingAction('')
    }
  }

  const handleRefresh = async () => {
    if (refreshBusyRef.current) return
    refreshBusyRef.current = true
    setRefreshing(true)
    try {
      const res = await app.callServerTool({
        name: 'deck_status_refresh',
        arguments: { ...(data.cwd ? { cwd: data.cwd } : {}), force: true },
      })
      const sc = res?.structuredContent as StatusBarPayload | undefined
      if (res?.isError && sc?.reason === 'sidecar-unreachable') {
        flash('面板服务未运行，请检查右侧面板状态')
        return
      }
      if (sc && typeof sc === 'object' && !res?.isError) {
        setData(sc)
        if (sc.prefs && typeof sc.prefs === 'object') applyPrefsEntries(sc.prefs)
        flash('已刷新项目实时状态')
      } else {
        flash('刷新失败，请检查右侧面板状态或稍后重试')
      }
    } catch {
      flash('刷新失败，请检查右侧面板状态或稍后重试')
    } finally {
      refreshBusyRef.current = false
      setRefreshing(false)
    }
  }

  const cwdHint = data.cwd ? `（工作区：${data.cwd}）` : ''
  const prompts = buildStatusPrompts(cwdHint)
  const takeable = Number(data.takeableCount || 0)
  const bugs = Number(data.bugCount || 0)
  const triage = Number(data.triageCount || 0)
  const envPassed = Number(data.envPassed || 0)
  const envTotal = Number(data.envTotal || 0)
  const envCls = envTotal === 0 ? 'ag-sb-muted' : envPassed === envTotal ? 'ag-sb-green' : 'ag-sb-amber'
  const shortTime = data.updatedAt ? data.updatedAt.split(' ').pop() || data.updatedAt : ''
  const backendLabel = formatBackendLabel(data.backendId)
  const toastText = feedback || data.note || ''
  const actionBusy = pendingAction !== ''

  return (
    <div className="ag-sb-wrap">
      <div className="ag-sb-capsule" role="toolbar" aria-label="项目快捷状态条" onKeyDown={handleToolbarKeyDown}>
        <span
          className="ag-sb-brand"
          title={`${data.repoName || 'MattSkills'}${backendLabel ? `（${backendLabel}）` : ''}${data.cwd ? `\n${data.cwd}` : ''}`}
        >
          <SvgIcon kind="compass" />
          <span className="ag-sb-repo">{data.repoName || 'MattSkills'}</span>
        </span>

        <span className="ag-sb-group ag-sb-green">
          <button
            type="button"
            className="ag-sb-chip"
            aria-label={`查看可接任务（当前 ${takeable} 项）`}
            aria-busy={pendingAction === 'takeable'}
            disabled={actionBusy}
            onClick={() => void deliverPrompt('takeable', prompts.takeable, '查看可接任务')}
            title="查看当前项目可接任务并推荐下一步"
          >
            <SvgIcon kind="target" />
            <span>可接</span>
            <span className="ag-sb-count">{takeable}</span>
          </button>
          <button
            type="button"
            className="ag-sb-plus"
            aria-label="发起新需求探索"
            aria-busy={pendingAction === 'new-req'}
            disabled={actionBusy}
            onClick={() => void deliverPrompt('new-req', prompts.newReq, '新建需求')}
            title="发起新需求探索"
          >
            +
          </button>
        </span>

        <span className="ag-sb-group ag-sb-red">
          <button
            type="button"
            className="ag-sb-chip"
            aria-label={`查看未关闭故障（当前 ${bugs} 项）`}
            aria-busy={pendingAction === 'bugs'}
            disabled={actionBusy}
            onClick={() => void deliverPrompt('bugs', prompts.bugs, '故障排查')}
            title="查看未关闭故障单并进入故障排查"
          >
            <SvgIcon kind="alert" />
            <span>故障</span>
            <span className="ag-sb-count">{bugs}</span>
          </button>
          <button
            type="button"
            className="ag-sb-plus"
            aria-label="快速记录新缺陷单"
            aria-busy={pendingAction === 'new-bug'}
            disabled={actionBusy}
            onClick={() => void deliverPrompt('new-bug', prompts.newBug, '新建缺陷')}
            title="快速记录新缺陷单"
          >
            +
          </button>
        </span>

        <button
          type="button"
          className="ag-sb-chip ag-sb-amber"
          aria-label={`查看待诊断工单（当前 ${triage} 项）`}
          aria-busy={pendingAction === 'triage'}
          disabled={actionBusy}
          onClick={() => void deliverPrompt('triage', prompts.triage, '工单诊断')}
          title="查看并整理待诊断工单"
        >
          <SvgIcon kind="search" />
          <span>诊断</span>
          <span className="ag-sb-count">{triage}</span>
        </button>

        <button
          type="button"
          className="ag-sb-chip ag-sb-purple"
          aria-label="沉淀本轮重要结论与约定"
          aria-busy={pendingAction === 'note'}
          disabled={actionBusy}
          onClick={() => void deliverPrompt('note', prompts.note, '知识沉淀')}
          title="沉淀本轮重要结论与约定"
        >
          <SvgIcon kind="note" />
          <span>沉淀</span>
        </button>

        <button
          type="button"
          className="ag-sb-chip ag-sb-blue"
          aria-label="生成会话交接摘要"
          aria-busy={pendingAction === 'handoff'}
          disabled={actionBusy}
          onClick={() => void deliverPrompt('handoff', prompts.handoff, '生成交接')}
          title="生成结构化会话交接摘要"
        >
          <SvgIcon kind="handoff" />
          <span>交接</span>
        </button>

        <button
          type="button"
          className={`ag-sb-chip ${envCls}`}
          aria-label={envTotal > 0 ? `检查运行环境（当前通过 ${envPassed} / ${envTotal} 项）` : '检查运行环境（尚未检测）'}
          aria-busy={pendingAction === 'env'}
          disabled={actionBusy}
          onClick={() => void deliverPrompt('env', prompts.env, '环境检查')}
          title="检查当前项目运行环境是否就绪"
        >
          <SvgIcon kind="check" />
          <span>环境</span>
          <span className="ag-sb-count">{envTotal > 0 ? `${envPassed}/${envTotal}` : '--'}</span>
        </button>

        <span className="ag-sb-spacer" aria-hidden="true" />

        <span className="ag-sb-meta">
          <button
            type="button"
            className="ag-sb-chip ag-sb-muted"
            aria-label={data.updatedAt ? `强制刷新实时计数（最近快照：${data.updatedAt}）` : '强制刷新实时计数'}
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            title={data.updatedAt ? `最近快照：${data.updatedAt}，点击强制刷新` : '强制刷新实时计数'}
          >
            <SvgIcon kind="refresh" spin={refreshing} />
            {shortTime && <span className="ag-sb-count">{shortTime}</span>}
          </button>

          {(canMessage || canContext) && (
            <button
              type="button"
              className={`ag-sb-pill-btn ${sendMode === 'context' ? 'active' : ''}`}
              aria-label={sendMode === 'send' ? '切换按钮发送方式，当前为直接发送' : '切换按钮发送方式，当前为附为上下文'}
              aria-pressed={sendMode === 'context'}
              aria-busy={savingPref === 'sendMode'}
              disabled={savingPref !== null}
              onClick={() => void togglePref('sendMode')}
              title="切换按钮动作：直发当前对话 / 附为待编辑上下文"
            >
              {sendMode === 'send' ? '直发' : '附上下文'}
            </button>
          )}

          <button
            type="button"
            className={`ag-sb-pill-btn ${autoInlineBar ? 'active' : ''}`}
            aria-label={autoInlineBar ? '关闭每轮自动展示状态条' : '开启每轮自动展示状态条'}
            aria-pressed={autoInlineBar}
            aria-busy={savingPref === 'autoInline'}
            disabled={savingPref !== null}
            onClick={() => void togglePref('autoInline')}
            title={autoInlineBar ? '已开启每轮自动展示状态条，点击可关闭' : '已关闭每轮自动展示状态条，点击可重新开启'}
          >
            {autoInlineBar ? '自动:开' : '自动:关'}
          </button>
        </span>
      </div>

      {/* 固定单行无障碍播报槽位：空态保留占位高度，避免悬停/加载/操作反馈切换引起高度跳变 */}
      <div className="ag-sb-toast" role="status" aria-live="polite" aria-atomic="true" title={toastText || undefined}>
        {toastText}
      </div>
    </div>
  )
}

const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
rootEl.id = 'root'
const appInstance = new App({ name: 'MattSkillsDeck StatusBar', version: '2.0.0' }, {})
createRoot(rootEl).render(<StatusBarView app={appInstance} />)
