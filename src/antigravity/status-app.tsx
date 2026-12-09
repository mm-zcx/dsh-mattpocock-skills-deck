/**
 * src/antigravity/status-app.tsx —— deck_status_bar 对话内联快捷状态条 MCP App（方案 B）
 *
 * 在中间对话流最新回复下方渲染一条紧凑胶囊状态条（贴近输入框区域）：
 *   - 展示当前项目名、后端标识，以及 可接 / 故障 / 诊断 / 环境 实时计数
 *   - 支持一键触发 可接任务、故障排查、诊断分诊、沉淀记录、交接上下文、环境检查与打开右侧完整面板
 *   - 共享主面板的「直发对话 / 附上下文」发送模式偏好，并支持就地强制刷新计数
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
}

const SEND_MODE_STORAGE_KEY = 'matt-deck:antigravity-send-mode'

const CSS = `
:root {
  color-scheme: light dark;
}
html, body, #root {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--color-text-primary, #1f2328);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 12px;
}
:root[data-theme="dark"] html,
:root[data-theme="dark"] body,
:root[data-theme="dark"] #root {
  color: var(--color-text-primary, #e6edf3);
}
.ag-sb-wrap {
  padding: 4px 2px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ag-sb-capsule {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  padding: 5px 9px;
  border-radius: 12px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.28));
  background: var(--color-background-secondary, rgba(128, 128, 128, 0.08));
  box-sizing: border-box;
}
.ag-sb-brand {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  padding: 2px 6px 2px 2px;
  border-right: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.24));
  margin-right: 2px;
  white-space: nowrap;
}
.ag-sb-repo {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ag-sb-backend {
  font-size: 10.5px;
  font-weight: 500;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.3));
  opacity: 0.8;
}
.ag-sb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 12px;
  line-height: 1.45;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease;
}
.ag-sb-chip:hover {
  background: var(--color-background-tertiary, rgba(128, 128, 128, 0.14));
  border-color: var(--color-border-primary, rgba(128, 128, 128, 0.3));
}
.ag-sb-chip:disabled {
  opacity: 0.55;
  cursor: default;
}
.ag-sb-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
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
:root[data-theme="dark"] .ag-sb-green { color: #4ade80; }
:root[data-theme="dark"] .ag-sb-red { color: #f87171; }
:root[data-theme="dark"] .ag-sb-amber { color: #f59e0b; }
:root[data-theme="dark"] .ag-sb-purple { color: #c084fc; }
:root[data-theme="dark"] .ag-sb-blue { color: #58a6ff; }
.ag-sb-spacer {
  flex: 1 1 auto;
}
.ag-sb-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ag-sb-mode {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.32));
  background: var(--color-background-primary, transparent);
  color: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.ag-sb-mode.active {
  border-color: var(--color-ring-primary, #4f46e5);
}
.ag-sb-time {
  font-size: 11px;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ag-sb-toast {
  font-size: 11.5px;
  opacity: 0.82;
  padding-left: 6px;
}
`

function StatusBarView({ app }: { app: App }) {
  const [data, setData] = React.useState<StatusBarPayload>({})
  const [sendMode, setSendMode] = React.useState<SendMode>('send')
  const [refreshing, setRefreshing] = React.useState<boolean>(false)
  const [feedback, setFeedback] = React.useState<string>('')

  const flash = React.useCallback((msg: string) => {
    setFeedback(msg)
    window.setTimeout(() => setFeedback((cur) => (cur === msg ? '' : cur)), 2800)
  }, [])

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
      }
    }

    app.onhostcontextchanged = syncHost

    app.connect()
      .then(async () => {
        syncHost(app.getHostContext())
        try {
          const loaded = await app.callServerTool({
            name: 'deck_ui_storage',
            arguments: { op: 'load' },
          })
          const saved = (loaded?.structuredContent as any)?.entries?.[SEND_MODE_STORAGE_KEY]
          if (saved === 'send' || saved === 'context') {
            setSendMode(saved)
          }
        } catch {}
      })
      .catch(() => {})
  }, [app])

  const caps = (app.getHostCapabilities?.() || {}) as Record<string, unknown>
  const canMessage = Boolean(caps.message)
  const canContext = Boolean(caps.updateModelContext)

  const toggleSendMode = async () => {
    const next: SendMode = sendMode === 'send' ? 'context' : 'send'
    setSendMode(next)
    flash(next === 'send' ? '已切换：点击按钮直接发送到对话' : '已切换：点击按钮附为待编辑上下文')
    try {
      await app.callServerTool({
        name: 'deck_ui_storage',
        arguments: { op: 'set', key: SEND_MODE_STORAGE_KEY, value: next },
      })
    } catch {}
  }

  const deliverPrompt = async (prompt: string, label: string) => {
    const clean = prompt.trim()
    if (!clean) return
    if (sendMode === 'send' && canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
        })
        flash(`已发送「${label}」指令到当前对话`)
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
        flash(`已将「${label}」附为下条消息上下文`)
        return
      } catch {}
    }
    if (canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
        })
        flash(`已发送「${label}」指令到当前对话`)
        return
      } catch {}
    }
    flash('当前视图不支持直接发送指令')
  }

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const res = await app.callServerTool({
        name: 'deck_status_bar',
        arguments: { cwd: data.cwd || undefined, force: true },
      })
      const sc = res?.structuredContent as StatusBarPayload | undefined
      if (sc && typeof sc === 'object') {
        setData(sc)
        flash('已刷新项目实时状态')
      }
    } catch {
      flash('刷新失败，请稍后重试')
    } finally {
      setRefreshing(false)
    }
  }

  const handleOpenPanel = async (tab?: 'list' | 'checks') => {
    try {
      await app.callServerTool({
        name: 'open_matt_skills_deck',
        arguments: {
          ...(data.cwd ? { cwd: data.cwd } : {}),
          ...(tab ? { tab } : {}),
        },
      })
    } catch {}
    try {
      await (app as any).request?.(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { open: true },
        },
      )
    } catch {}
    flash(tab === 'checks' ? '已请求在右侧打开环境检查页' : '已请求在右侧打开 MattSkillsDeck 面板')
  }

  const cwdHint = data.cwd ? `（工作区：${data.cwd}）` : ''
  const takeable = Number(data.takeableCount || 0)
  const bugs = Number(data.bugCount || 0)
  const triage = Number(data.triageCount || 0)
  const envPassed = Number(data.envPassed || 0)
  const envTotal = Number(data.envTotal || 0)
  const envCls = envTotal === 0 ? '' : envPassed === envTotal ? 'ag-sb-green' : 'ag-sb-amber'

  return (
    <div className="ag-sb-wrap">
      <div className="ag-sb-capsule">
        <span className="ag-sb-brand" title={data.cwd || 'MattSkillsDeck'}>
          <span className="ag-sb-repo">{data.repoName || 'MattSkills'}</span>
          {data.backendId && <span className="ag-sb-backend">{data.backendId}</span>}
        </span>

        <button
          className="ag-sb-chip ag-sb-green"
          onClick={() =>
            void deliverPrompt(
              `请用 deck_issue_list 查看当前项目${cwdHint}的可接工单（open 且 ready-for-agent / 未阻塞），按优先级推荐下一张最适合立即推进的票。`,
              '查看可接任务',
            )
          }
          title="查看当前项目可接任务并推荐下一步"
        >
          <span className="ag-sb-dot" style={{ background: 'currentColor' }} />
          <span>可接</span>
          <span className="ag-sb-count">{takeable}</span>
        </button>

        <button
          className="ag-sb-chip ag-sb-red"
          onClick={() =>
            void deliverPrompt(
              `请用 deck_issue_list 查看当前项目${cwdHint}带 bug 标签的未关闭缺陷单，并结合 diagnosing-bugs 技能协助定位优先级最高的故障。`,
              '故障排查',
            )
          }
          title="查看未关闭故障单并进入故障排查"
        >
          <span>故障</span>
          <span className="ag-sb-count">{bugs}</span>
        </button>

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
          <span>交接</span>
        </button>

        <button
          className={`ag-sb-chip ${envCls}`}
          onClick={() => void handleOpenPanel('checks')}
          title="在右侧面板查看环境与后端自检结果"
        >
          <span>环境</span>
          <span className="ag-sb-count">{envTotal > 0 ? `${envPassed}/${envTotal}` : '--'}</span>
        </button>

        <span className="ag-sb-spacer" />

        <span className="ag-sb-meta">
          {data.updatedAt && <span className="ag-sb-time" title="快照最近更新时间">{data.updatedAt}</span>}
          <button
            className="ag-sb-chip"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            title="强制刷新当前项目任务与环境计数"
          >
            {refreshing ? '刷新中…' : '刷新'}
          </button>
          <button
            className="ag-sb-chip"
            onClick={() => void handleOpenPanel()}
            title="在右侧辅助面板打开完整 MattSkillsDeck 任务板"
          >
            打开面板
          </button>
          {(canMessage || canContext) && (
            <button
              className={`ag-sb-mode ${sendMode === 'context' ? 'active' : ''}`}
              onClick={() => void toggleSendMode()}
              title="切换快捷按钮动作：直接发送消息 或 附为下条消息上下文"
            >
              {sendMode === 'send' ? '直发' : '附上下文'}
            </button>
          )}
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
