/**
 * src/web/inline/suggest-bubble/index.tsx —— suggest_next_steps 对话内联建议气泡 MCP App
 *
 * 渲染模型在每轮回复末尾推荐的 2~4 条下一步建议：
 *   - 胶囊标题展示 intro 与推荐分
 *   - 悬停或点击详情展示 理由（前因）/ 优点 / 缺点 三段完整信息
 *   - 支持一键直发（app.sendMessage）或附为待编辑上下文（app.updateModelContext）
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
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

const CSS = `
html, body, #root {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--color-text-primary, #e6edf3);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 13px;
}
.ag-sug-wrap {
  padding: 6px 2px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ag-sug-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ag-sug-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.35));
  background: var(--color-background-secondary, rgba(128, 128, 128, 0.1));
  color: inherit;
  cursor: pointer;
  font-size: 12px;
  transition: border-color 120ms ease, background 120ms ease;
}
.ag-sug-chip:hover,
.ag-sug-chip.active {
  border-color: var(--color-ring-primary, #6366f1);
  background: var(--color-background-tertiary, rgba(99, 102, 241, 0.14));
}
.ag-sug-score {
  font-size: 11px;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}
.ag-sug-card {
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.28));
  background: var(--color-background-secondary, rgba(128, 128, 128, 0.08));
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  line-height: 1.5;
}
.ag-sug-line b {
  opacity: 0.78;
  margin-right: 4px;
}
.ag-sug-prompt {
  margin-top: 2px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--color-background-primary, rgba(0, 0, 0, 0.12));
  border: 1px dashed var(--color-border-primary, rgba(128, 128, 128, 0.25));
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
}
.ag-sug-actions {
  display: flex;
  gap: 6px;
  margin-top: 4px;
}
.ag-sug-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.35));
  background: var(--color-background-primary, transparent);
  color: inherit;
  cursor: pointer;
  font-size: 12px;
}
.ag-sug-btn.primary {
  border-color: var(--color-ring-primary, #6366f1);
  background: rgba(99, 102, 241, 0.18);
}
.ag-sug-note {
  font-size: 12px;
  opacity: 0.78;
}
`

function needsFill(prompt: string): boolean {
  return /【[^】]*】|\[在此填写|：\s*$|:\s*$/.test(prompt.trim())
}

function SuggestView({ app }: { app: App }) {
  const [items, setItems] = React.useState<SuggestItem[]>([])
  const [activeIdx, setActiveIdx] = React.useState<number>(0)
  const [status, setStatus] = React.useState<string>('')

  React.useEffect(() => {
    const syncHost = (ctx: McpUiHostContext | undefined) => {
      if (ctx?.theme) applyDocumentTheme(ctx.theme)
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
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
            className={`ag-sug-chip ${idx === activeIdx ? 'active' : ''}`}
            onMouseEnter={() => setActiveIdx(idx)}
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

const styleEl = document.createElement('style')
styleEl.textContent = CSS
document.head.appendChild(styleEl)

const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
rootEl.id = 'root'
const appInstance = new App({ name: 'MattSkillsDeck Suggest', version: '2.0.0' }, {})
createRoot(rootEl).render(<SuggestView app={appInstance} />)
