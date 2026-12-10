/**
 * src/web/inline/suggest-bubble/index.tsx —— suggest_next_steps 对话内联建议气泡 MCP App
 *
 * 渲染模型在每轮回复末尾推荐的 2~4 条下一步建议：
 *   - 胶囊标题展示 intro 与推荐分
 *   - 点击或键盘焦点切换预览卡片，展示 理由（前因）/ 优点 / 缺点 三段完整信息（避免鼠标划过引起高度跳变）
 *   - 支持一键直发（app.sendMessage）或附为待编辑上下文（app.updateModelContext）
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles/tokens.css'
import './suggest-bubble.css'
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps'

interface SuggestItem {
  intro: string
  prompt: string
  reason: string
  gain: string
  cost: string
  priority: number
}

interface SuggestPayload {
  ok?: boolean
  items?: SuggestItem[]
}

function needsFill(prompt: string): boolean {
  return /【[^】]*】|\[在此填写|：\s*$|:\s*$/.test(prompt.trim())
}

function SuggestView({ app }: { app: App }) {
  const [items, setItems] = React.useState<SuggestItem[]>([])
  const [activeIdx, setActiveIdx] = React.useState<number>(0)
  const [status, setStatus] = React.useState<string>('')

  React.useEffect(() => {
    const syncHost = (ctx: McpUiHostContext | undefined) => {
      if (ctx?.theme) {
        try {
          applyDocumentTheme(ctx.theme)
        } catch {}
        document.documentElement.dataset.theme = ctx.theme
      }
      if (ctx?.styles?.variables) {
        try {
          applyHostStyleVariables(ctx.styles.variables)
        } catch {}
      }
    }

    app.ontoolinput = (ev) => {
      const raw = (ev?.arguments as { items?: unknown } | undefined)?.items
      if (Array.isArray(raw) && raw.length > 0) {
        setItems(raw as SuggestItem[])
        setActiveIdx(0)
      }
    }

    app.ontoolresult = (res) => {
      const sc = res?.structuredContent as SuggestPayload | undefined
      if (sc && Array.isArray(sc.items)) {
        setItems(sc.items)
        setActiveIdx(0)
      }
    }

    app.onhostcontextchanged = syncHost

    app
      .connect()
      .then(() => {
        syncHost(app.getHostContext())
      })
      .catch(() => {})
  }, [app])

  const caps = (app.getHostCapabilities?.() || {}) as Record<string, unknown>
  const canMessage = Boolean(caps.message)
  const canContext = Boolean(caps.updateModelContext)

  const sendItem = async (item: SuggestItem) => {
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: item.prompt }],
      })
      setStatus(`已发送：「${item.intro}」`)
    } catch {
      setStatus('当前视图不支持直接发送，可点击「附为上下文」或复制。')
    }
  }

  const attachItem = async (item: SuggestItem) => {
    try {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: item.prompt,
            _meta: { 'com.google.antigravity/ui': { label: item.intro } },
          } as unknown as NonNullable<Parameters<App['updateModelContext']>[0]['content']>[number],
        ],
      })
      setStatus(`已附为待编辑上下文：「${item.intro}」`)
    } catch {
      setStatus('附加失败，请手动复制提示词。')
    }
  }

  if (items.length === 0) {
    return (
      <div className="ag-sug-wrap">
        <span className="ag-sug-note">等待下一步建议…</span>
      </div>
    )
  }

  const active = items[Math.min(activeIdx, items.length - 1)]
  const hasPlaceholder = active ? needsFill(active.prompt) : false

  return (
    <div className="ag-sug-wrap">
      <div className="ag-sug-row">
        {items.map((item, idx) => (
          <button
            key={`${idx}-${item.intro}`}
            type="button"
            aria-pressed={idx === activeIdx}
            className={`ag-sug-chip ${idx === activeIdx ? 'active' : ''}`}
            onFocus={() => setActiveIdx(idx)}
            onClick={() => setActiveIdx(idx)}
          >
            <span>{item.intro}</span>
            <span className="ag-sug-score">{item.priority.toFixed(1)}</span>
          </button>
        ))}
      </div>

      {active && (
        <div className="ag-sug-card">
          <div className="ag-sug-line">
            <b>理由：</b>
            {active.reason}
          </div>
          <div className="ag-sug-line">
            <b>优点：</b>
            {active.gain}
          </div>
          <div className="ag-sug-line">
            <b>缺点：</b>
            {active.cost}
          </div>
          <div className="ag-sug-prompt">{active.prompt}</div>
          <div className="ag-sug-actions">
            {canMessage && !hasPlaceholder && (
              <button className="ag-sug-btn primary" onClick={() => void sendItem(active)}>
                直接发送
              </button>
            )}
            {canContext && (
              <button
                className={`ag-sug-btn ${hasPlaceholder || !canMessage ? 'primary' : ''}`}
                onClick={() => void attachItem(active)}
              >
                {hasPlaceholder ? '附为上下文（补全后发送）' : '附为上下文'}
              </button>
            )}
            {canMessage && hasPlaceholder && (
              <button className="ag-sug-btn" onClick={() => void sendItem(active)}>
                仍直接发送
              </button>
            )}
          </div>
          {status && <div className="ag-sug-note">{status}</div>}
        </div>
      )}
    </div>
  )
}

const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
rootEl.id = 'root'
const appInstance = new App({ name: 'MattSkillsDeck Suggest', version: '2.0.0' }, {})
createRoot(rootEl).render(<SuggestView app={appInstance} />)
