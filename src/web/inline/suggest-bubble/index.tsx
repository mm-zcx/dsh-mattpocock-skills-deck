/**
 * src/web/inline/suggest-bubble/index.tsx —— 对话内联下一步建议胶囊 MCP App
 *
 * 渲染模型在每轮回复末尾推荐的 2~4 条下一步建议：
 *   - 默认收起为紧凑单行胶囊，避免常驻展开详情卡挤占聊天区高度
 *   - 点击胶囊展开/收起详情卡片；无空位建议提供独立一键直发图标钮（↗）
 *   - 详情卡内支持原地编辑提示词（补全 ____ 空位后自动切换为主推直接发送）与一键复制
 *   - 键盘支持方向键/Home/End 切换、Escape 收起回焦、Ctrl/Cmd+Enter 发送，全面兼容组词态与同步防连点
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles/tokens.css'
import './suggest-bubble.css'
import { App } from '@modelcontextprotocol/ext-apps'
import { createHostThemeSync } from '../host-theme.js'
import {
  clampPriorityPercent,
  clampPriorityScore,
  copyPromptSafely,
  needsPromptFill,
  resolvePriorityTone,
  resolveSuggestNextIndex,
} from './suggest-bubble-helpers.js'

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

type SuggestBusyAction = 'send' | 'attach' | 'copy' | null

const isComposingEvent = (e: { nativeEvent?: { isComposing?: boolean; keyCode?: number } }): boolean =>
  Boolean(e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229)

const NAV_KEYS = new Set(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'])

function SuggestView({ app }: { app: App }) {
  const [items, setItems] = React.useState<SuggestItem[]>([])
  const [activeIdx, setActiveIdx] = React.useState<number>(0)
  const [expanded, setExpanded] = React.useState<boolean>(false)
  const [drafts, setDrafts] = React.useState<Record<number, string>>({})
  const [status, setStatus] = React.useState<string>('')
  const [busyAction, setBusyAction] = React.useState<SuggestBusyAction>(null)
  const busyRef = React.useRef(false)
  const chipRefs = React.useRef<Array<HTMLButtonElement | null>>([])
  const itemsKeyRef = React.useRef('')

  const applyItems = React.useCallback((next: SuggestItem[], preserveIfSame = false) => {
    const nextKey = next.map((x) => x.intro).join('\u0000')
    const same = preserveIfSame && nextKey !== '' && nextKey === itemsKeyRef.current
    itemsKeyRef.current = nextKey
    setItems(next)
    if (same) return
    setActiveIdx(0); setExpanded(false); setDrafts({}); setStatus('')
  }, [])

  React.useEffect(() => {
    const themeSync = createHostThemeSync(app)
    app.ontoolinput = (ev) => {
      const raw = (ev?.arguments as { items?: unknown } | undefined)?.items
      if (Array.isArray(raw) && raw.length > 0) applyItems(raw as SuggestItem[])
    }
    app.ontoolresult = (res) => {
      const sc = res?.structuredContent as SuggestPayload | undefined
      if (sc && Array.isArray(sc.items)) applyItems(sc.items, true)
    }
    app.connect().then(() => themeSync.syncHost(app.getHostContext())).catch(() => {})
    return () => themeSync.dispose()
  }, [app, applyItems])

  const caps = (app.getHostCapabilities?.() || {}) as Record<string, unknown>
  const canMessage = Boolean(caps.message)
  const canContext = Boolean(caps.updateModelContext)

  const selectIndex = (nextIdx: number, moveFocus?: boolean) => {
    const currentIdx = items.length > 0 ? Math.min(activeIdx, items.length - 1) : 0
    if (currentIdx !== nextIdx && !busyRef.current) {
      setStatus('')
    }
    setActiveIdx(nextIdx)
    if (moveFocus) {
      chipRefs.current[nextIdx]?.focus()
    }
  }

  const handleChipClick = (idx: number) => {
    const currentIdx = items.length > 0 ? Math.min(activeIdx, items.length - 1) : 0
    if (expanded && currentIdx === idx) {
      setExpanded(false)
      return
    }
    selectIndex(idx)
    setExpanded(true)
  }

  /** 支持在建议胶囊之间用方向键与 Home/End 快速切换，跳过修饰键与输入法组词态以免误劫持。 */
  const handleChipKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (event.key === 'Escape' && expanded && !isComposingEvent(event)) {
      event.preventDefault()
      setExpanded(false)
      return
    }
    if (items.length <= 1 || event.ctrlKey || event.metaKey || event.altKey || isComposingEvent(event) || !NAV_KEYS.has(event.key)) return
    const nextIdx = resolveSuggestNextIndex(event.key, idx, items.length)
    if (nextIdx === null) return
    event.preventDefault()
    selectIndex(nextIdx, true)
  }

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !isComposingEvent(event)) {
      event.preventDefault()
      setExpanded(false)
      const safe = items.length > 0 ? Math.min(activeIdx, items.length - 1) : 0
      chipRefs.current[safe]?.focus()
    }
  }

  const sendItem = async (item: SuggestItem, promptText: string) => {
    const clean = promptText.trim()
    if (!clean || busyRef.current) return
    busyRef.current = true
    setBusyAction('send')
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: clean }],
      })
      setStatus(`已发送：「${item.intro}」`)
    } catch {
      setStatus(
        canContext
          ? '当前视图不支持直接发送，可点击「附为上下文」或手动选中上方提示词复制。'
          : '当前视图不支持直接发送，请手动选中上方提示词复制。',
      )
    } finally {
      busyRef.current = false
      setBusyAction(null)
    }
  }

  const attachItem = async (item: SuggestItem, promptText: string) => {
    const clean = promptText.trim()
    if (!clean || busyRef.current) return
    busyRef.current = true
    setBusyAction('attach')
    try {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: clean,
            _meta: { 'com.google.antigravity/ui': { label: item.intro } },
          } as unknown as NonNullable<Parameters<App['updateModelContext']>[0]['content']>[number],
        ],
      })
      setStatus(`已附为待编辑上下文：「${item.intro}」`)
    } catch {
      setStatus('附加失败，请手动复制提示词。')
    } finally {
      busyRef.current = false
      setBusyAction(null)
    }
  }

  const copyItem = async (promptText: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusyAction('copy')
    try {
      const ok = await copyPromptSafely(promptText)
      setStatus(ok ? '已复制提示词' : '复制失败，请手动选中上方提示词复制。')
    } finally {
      busyRef.current = false
      setBusyAction(null)
    }
  }

  if (items.length === 0) {
    return (
      <div className="ag-sug-wrap">
        <span className="ag-sug-note" role="status" aria-live="polite">
          等待下一步建议…
        </span>
      </div>
    )
  }

  const safeIdx = Math.min(activeIdx, items.length - 1)
  const active = items[safeIdx]
  const effectivePrompt = active ? (drafts[safeIdx] ?? active.prompt) : ''
  const hasPlaceholder = active ? needsPromptFill(effectivePrompt) : false
  const isBusy = busyAction !== null

  return (
    <div className="ag-sug-wrap">
      <div className="ag-sug-row" role="group" aria-label="下一步建议选项">
        {items.map((item, idx) => {
          const score = clampPriorityScore(item.priority)
          const percent = clampPriorityPercent(item.priority)
          const tone = resolvePriorityTone(item.priority)
          const itemPrompt = drafts[idx] ?? item.prompt
          const showQuickSend = canMessage && !needsPromptFill(itemPrompt)
          const isCurrent = idx === safeIdx
          return (
            <span
              key={`${idx}-${item.intro}`}
              className={`ag-sug-pill-wrap ${isCurrent && expanded ? 'active' : ''}`}
            >
              <button
                ref={(el) => { chipRefs.current[idx] = el }}
                type="button"
                aria-label={`建议 ${idx + 1}：${item.intro}，推荐分 ${score.toFixed(1)}`}
                aria-pressed={idx === safeIdx}
                aria-expanded={expanded && idx === safeIdx}
                className={`ag-sug-chip ${idx === safeIdx ? 'active' : ''}`}
                onFocus={() => selectIndex(idx)}
                onClick={() => handleChipClick(idx)}
                onKeyDown={(event) => handleChipKeyDown(event, idx)}
              >
                <span className="ag-sug-chip-title">{item.intro}</span>
                <span className="ag-sug-score-group">
                  <span className="ag-sug-prio-track" aria-hidden="true">
                    <span className={`ag-sug-prio-fill is-${tone}`} style={{ width: `${percent}%` }} />
                  </span>
                  <span className="ag-sug-score">{score.toFixed(1)}</span>
                </span>
              </button>
              {showQuickSend && (
                <button
                  type="button"
                  className="ag-sug-quick-send"
                  aria-label={`一键直接发送「${item.intro}」`}
                  aria-busy={busyAction === 'send' && isCurrent}
                  disabled={isBusy}
                  title="直接发送"
                  onClick={() => {
                    selectIndex(idx)
                    void sendItem(item, itemPrompt)
                  }}
                >
                  ↗
                </button>
              )}
            </span>
          )
        })}
      </div>

      {!expanded && status && (
        <div className="ag-sug-note ag-sug-note-compact" role="status" aria-live="polite" aria-atomic="true" title={status}>
          {status}
        </div>
      )}

      {expanded && active && (
        <div className="ag-sug-card" role="region" aria-label={`建议详情：${active.intro}`} onKeyDown={handleCardKeyDown}>
          <div className="ag-sug-card-head">
            <span className="ag-sug-card-title">{active.intro}</span>
            <button type="button" className="ag-sug-collapse-btn" aria-label="收起建议详情" title="收起（Esc）"
              onClick={() => { setExpanded(false); chipRefs.current[safeIdx]?.focus() }}>
              收起 ×
            </button>
          </div>
          <div className="ag-sug-meta">
            <div className="ag-sug-line"><b>理由：</b>{active.reason}</div>
            <div className="ag-sug-line"><b>优点：</b>{active.gain}</div>
            <div className="ag-sug-line"><b>缺点：</b>{active.cost}</div>
          </div>
          <textarea
            className="ag-sug-prompt"
            rows={2}
            aria-label="可编辑提示词"
            value={effectivePrompt}
            onChange={(ev) => {
              const nextVal = ev.target.value
              setDrafts((cur) => ({ ...cur, [safeIdx]: nextVal }))
            }}
            onKeyDown={(ev) => {
              if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && !isComposingEvent(ev) && canMessage) {
                ev.preventDefault()
                void sendItem(active, effectivePrompt)
              }
            }}
          />
          <div className="ag-sug-actions">
            {canMessage && !hasPlaceholder && (
              <button
                type="button"
                className="ag-sug-btn primary"
                aria-label={`将「${active.intro}」直接发送到对话`}
                aria-busy={busyAction === 'send'}
                disabled={isBusy || !effectivePrompt.trim()}
                onClick={() => void sendItem(active, effectivePrompt)}
              >
                {busyAction === 'send' ? '发送中…' : '直接发送'}
              </button>
            )}
            {canContext && (
              <button
                type="button"
                className={`ag-sug-btn ${hasPlaceholder || !canMessage ? 'primary' : ''}`}
                aria-label={hasPlaceholder ? `将「${active.intro}」附为上下文以便补全后发送` : `将「${active.intro}」附为上下文`}
                aria-busy={busyAction === 'attach'}
                disabled={isBusy || !effectivePrompt.trim()}
                onClick={() => void attachItem(active, effectivePrompt)}
              >
                {busyAction === 'attach'
                  ? '附加中…'
                  : hasPlaceholder
                    ? '附为上下文（补全后发送）'
                    : '附为上下文'}
              </button>
            )}
            {canMessage && hasPlaceholder && (
              <button
                type="button"
                className="ag-sug-btn"
                aria-label={`忽略占位符，仍将「${active.intro}」直接发送到对话`}
                aria-busy={busyAction === 'send'}
                disabled={isBusy || !effectivePrompt.trim()}
                onClick={() => void sendItem(active, effectivePrompt)}
              >
                {busyAction === 'send' ? '发送中…' : '仍直接发送'}
              </button>
            )}
            <button
              type="button" className="ag-sug-btn"
              aria-label={`复制「${active.intro}」的提示词`}
              aria-busy={busyAction === 'copy'}
              disabled={isBusy || !effectivePrompt.trim()}
              onClick={() => void copyItem(effectivePrompt)}
            >
              {busyAction === 'copy' ? '复制中…' : '复制'}
            </button>
          </div>
          {/* 固定单行无障碍反馈槽位，避免发送或附加结果出现时把卡片撑高 */}
          <div className="ag-sug-note" role="status" aria-live="polite" aria-atomic="true" title={status || undefined}>
            {status}
          </div>
        </div>
      )}
    </div>
  )
}

const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
rootEl.id = 'root'
const appInstance = new App({ name: 'MattSkillsDeck Suggest', version: '2.0.0' }, {})
createRoot(rootEl).render(<SuggestView app={appInstance} />)
