/**
 * src/web/inline/suggest-bubble/index.tsx —— 对话内联下一步建议气泡 MCP App
 *
 * 渲染模型在每轮回复末尾推荐的 2~4 条下一步建议：
 *   - 胶囊标题展示建议摘要与推荐分，统一字重消除切换抖动
 *   - 仅通过点击或键盘焦点/方向键切换预览卡片，不绑定鼠标划过以免高度跳变
 *   - 支持一键直发或附为待编辑上下文，异步提交期间加同步防连点保护与无障碍忙态播报
 *   - 反馈行固定单行占位，确保操作反馈出现时零高度跳变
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

type SuggestBusyAction = 'send' | 'attach' | null

function needsFill(prompt: string): boolean {
  return /【[^】]*】|\[在此填写|：\s*$|:\s*$/.test(prompt.trim())
}

function SuggestView({ app }: { app: App }) {
  const [items, setItems] = React.useState<SuggestItem[]>([])
  const [activeIdx, setActiveIdx] = React.useState<number>(0)
  const [status, setStatus] = React.useState<string>('')
  const [busyAction, setBusyAction] = React.useState<SuggestBusyAction>(null)
  const busyRef = React.useRef(false)
  const chipRefs = React.useRef<Array<HTMLButtonElement | null>>([])

  React.useEffect(() => {
    const themeSync = createHostThemeSync(app)

    app.ontoolinput = (ev) => {
      const raw = (ev?.arguments as { items?: unknown } | undefined)?.items
      if (Array.isArray(raw) && raw.length > 0) {
        setItems(raw as SuggestItem[])
        setActiveIdx(0)
        setStatus('')
      }
    }

    app.ontoolresult = (res) => {
      const sc = res?.structuredContent as SuggestPayload | undefined
      if (sc && Array.isArray(sc.items)) {
        setItems(sc.items)
        setActiveIdx(0)
        setStatus('')
      }
    }

    app
      .connect()
      .then(() => {
        themeSync.syncHost(app.getHostContext())
      })
      .catch(() => {})

    return () => {
      themeSync.dispose()
    }
  }, [app])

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

  /** 支持在建议胶囊之间用方向键与 Home/End 快速切换，跳过修饰键与输入法组词态以免误劫持。 */
  const handleChipKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (items.length <= 1) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent?.isComposing) return
    const isNavKey =
      event.key === 'ArrowRight' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    if (!isNavKey) return
    const nextIdx = resolveSuggestNextIndex(event.key, idx, items.length)
    if (nextIdx === null) return
    event.preventDefault()
    selectIndex(nextIdx, true)
  }

  const sendItem = async (item: SuggestItem) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusyAction('send')
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: item.prompt }],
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

  const attachItem = async (item: SuggestItem) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusyAction('attach')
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
  const hasPlaceholder = active ? needsFill(active.prompt) : false
  const isBusy = busyAction !== null

  return (
    <div className="ag-sug-wrap">
      <div className="ag-sug-row" role="group" aria-label="下一步建议选项">
        {items.map((item, idx) => {
          const score = clampPriorityScore(item.priority)
          const percent = clampPriorityPercent(item.priority)
          const tone = resolvePriorityTone(item.priority)
          return (
            <button
              key={`${idx}-${item.intro}`}
              ref={(el) => {
                chipRefs.current[idx] = el
              }}
              type="button"
              aria-label={`建议 ${idx + 1}：${item.intro}，推荐分 ${score.toFixed(1)}`}
              aria-pressed={idx === safeIdx}
              className={`ag-sug-chip ${idx === safeIdx ? 'active' : ''}`}
              onFocus={() => selectIndex(idx)}
              onClick={() => selectIndex(idx)}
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
          )
        })}
      </div>

      {active && (
        <div className="ag-sug-card" role="region" aria-label={`建议详情：${active.intro}`}>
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
              <button
                type="button"
                className="ag-sug-btn primary"
                aria-label={`将「${active.intro}」直接发送到对话`}
                aria-busy={busyAction === 'send'}
                disabled={isBusy}
                onClick={() => void sendItem(active)}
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
                disabled={isBusy}
                onClick={() => void attachItem(active)}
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
                disabled={isBusy}
                onClick={() => void sendItem(active)}
              >
                {busyAction === 'send' ? '发送中…' : '仍直接发送'}
              </button>
            )}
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
