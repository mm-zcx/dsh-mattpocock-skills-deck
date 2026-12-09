/**
 * src/antigravity/deck-app.tsx —— MattSkillsDeck 主面板 MCP App 入口
 *
 * 在单个 Antigravity MCP App 视图中整合原版三大核心界面：
 *   - 顶部紧凑控制条：工作区切换/路径选择、指令触发模式（直接发送 / 附为上下文）、语言与设置切换
 *   - 主体区域：完整原版 DeckSidebarTab（任务板 / 探索地图V2 / 单票详情 / 技能双语 / 环境检查 / Git版本管理）
 *               或 SettingsPage（设置与模板配置）
 *   - 底部可折叠状态栏：原版 StatusBar 胶囊（实时计数、WorkRoute 工作路线与快捷新建需求）
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import {
  createAntigravityUiBridge,
  type AntigravityUiBridge,
  type WorkspaceOption,
} from './ui-bridge.js'

export type MountDeckClientFn = (deps: {
  React: typeof React
  RDOM: any
  host: any
  styles: any
  timer: any
  ctx: any
  localStorage: Storage
  sessionStorage: Storage
}) => void

export const SHELL_CSS = `
:root {
  color-scheme: light dark;
  --dsw-font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  --dsw-alias-bg-base: var(--color-background-primary, #ffffff);
  --dsw-alias-bg-layer-1: var(--color-background-primary, #ffffff);
  --dsw-alias-bg-layer-2: var(--color-background-secondary, #f6f8fa);
  --dsw-alias-bg-layer-3: var(--color-background-tertiary, #eef1f5);
  --dsw-alias-border-l1: var(--color-border-primary, #e2e6ec);
  --dsw-alias-border-l2: var(--color-border-secondary, #cfd6e0);
  --dsw-alias-label-primary: var(--color-text-primary, #1f2328);
  --dsw-alias-label-secondary: var(--color-text-secondary, #59636e);
  --dsw-alias-label-caption: var(--color-text-tertiary, #768390);
  --dsw-alias-interactive-bg-hover: var(--color-background-tertiary, rgba(15, 23, 42, 0.05));
  --dsw-alias-interactive-bg-active: var(--color-background-tertiary, rgba(15, 23, 42, 0.09));
  --dsw-alias-interactive-bg-primary: var(--color-background-info, #2563eb);
  --dsw-alias-state-business-primary: var(--color-text-info, #2563eb);
  --dsw-alias-state-success-primary: var(--color-text-success, #16a34a);
  --dsw-alias-state-warning-primary: var(--color-text-warning, #d97706);
  --dsw-focus-ring-color: var(--color-ring-primary, #4f46e5);
}
:root[data-theme="dark"],
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: var(--color-background-primary, #151517);
  --dsw-alias-bg-layer-1: var(--color-background-primary, #181a20);
  --dsw-alias-bg-layer-2: var(--color-background-secondary, #1e2028);
  --dsw-alias-bg-layer-3: var(--color-background-tertiary, #12141a);
  --dsw-alias-border-l1: var(--color-border-primary, #2a2d35);
  --dsw-alias-border-l2: var(--color-border-secondary, #3a3f4a);
  --dsw-alias-label-primary: var(--color-text-primary, #e6edf3);
  --dsw-alias-label-secondary: var(--color-text-secondary, #a1a1aa);
  --dsw-alias-label-caption: var(--color-text-tertiary, #8b8b95);
  --dsw-alias-interactive-bg-hover: var(--color-background-tertiary, rgba(255, 255, 255, 0.06));
  --dsw-alias-interactive-bg-active: var(--color-background-tertiary, rgba(255, 255, 255, 0.14));
  --dsw-alias-interactive-bg-primary: var(--color-background-info, #3b82f6);
  --dsw-alias-state-business-primary: var(--color-text-info, #58a6ff);
  --dsw-alias-state-success-primary: var(--color-text-success, #4ade80);
  --dsw-alias-state-warning-primary: var(--color-text-warning, #f59e0b);
  --dsw-focus-ring-color: var(--color-ring-primary, #6366f1);
}
html, body, #root {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: 13px;
}
.ag-deck-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
.ag-deck-topbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  flex-shrink: 0;
  flex-wrap: wrap;
  order: 1;
}
.ag-deck-pathbar {
  order: 2;
}
.ag-deck-ws-select {
  flex: 1 1 130px;
  min-width: 100px;
  max-width: 280px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 11.5px;
}
.ag-deck-btn {
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.ag-deck-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.ag-deck-btn.active {
  border-color: var(--dsw-focus-ring-color);
  color: var(--dsw-alias-state-business-primary);
}
.ag-deck-btn.pinned {
  border-color: var(--dsw-alias-state-warning-primary);
  color: var(--dsw-alias-state-warning-primary);
}
.ag-deck-follow-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.ag-deck-follow-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.ag-deck-follow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary);
  flex: none;
}
.ag-deck-main {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
  order: 4;
}
.ag-deck-settings-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  background: var(--dsw-alias-bg-base);
}
.ag-deck-footer {
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  padding: 5px 8px 6px;
  flex-shrink: 0;
  order: 5;
}
.ag-deck-footer.is-top {
  border-top: none;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  order: 3;
}
/* 方案 A：适配窄侧栏（320~480px）的吸底紧凑胶囊快捷条，不截断、不误关整个插件 */
.ag-deck-footer .dsws-capsule {
  flex-wrap: wrap !important;
  justify-content: flex-start !important;
  white-space: normal !important;
  gap: 3px 5px !important;
  padding: 5px 8px !important;
  border-radius: 10px !important;
  background: var(--dsw-alias-bg-layer-1) !important;
  border: 1px solid var(--dsw-alias-border-l1) !important;
  color: var(--dsw-alias-label-secondary) !important;
  cursor: default !important;
}
.ag-deck-footer .dsws-capsule .dsws-capsule-word,
.ag-deck-footer .dsws-capsule [data-log="status.capsule.fold"],
.ag-deck-footer .dsws-capsule [data-log="status.capsule.deckclose"] {
  display: none !important;
}
.ag-deck-footer .dsws-capsule [data-fold-priority].dsws-folded {
  display: inline !important;
}
.ag-deck-footer .dsws-capsule .dsws-seg {
  padding: 2px 6px !important;
  font-size: 11.5px !important;
  line-height: 1.45 !important;
}
.ag-deck-footer .dsws-capsule .dsws-split .dsws-split-part {
  padding: 2px 6px !important;
  font-size: 11.5px !important;
  line-height: 1.45 !important;
}
.ag-deck-footer .dsws-capsule .dsws-timebtn {
  padding: 2px 6px !important;
  font-size: 11px !important;
  margin-left: auto;
}
.ag-deck-footer .dsws-capsule .dsws-num {
  min-width: auto !important;
  padding-left: 1px;
}
.ag-deck-empty {
  padding: 28px 20px;
  max-width: 480px;
  margin: 0 auto;
  line-height: 1.6;
}
.ag-deck-path-form {
  display: flex;
  gap: 6px;
  margin-top: 10px;
}
.ag-deck-path-input {
  flex: 1;
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.3));
  background: var(--color-background-primary, transparent);
  color: inherit;
  font-size: 12px;
}
.ag-deck-toast {
  position: fixed;
  right: 12px;
  bottom: 44px;
  z-index: 2147483600;
  padding: 6px 12px;
  border-radius: 8px;
  font-size: 12px;
  background: var(--color-background-inverse, #1f2937);
  color: var(--color-text-inverse, #f9fafb);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
}
`

type PaneBarPos = 'bottom' | 'top' | 'hidden'
const PANE_BAR_POS_KEY = 'matt-deck:pane-bar-pos'
const AUTO_INLINE_BAR_KEY = 'matt-deck:auto-inline-bar'

function readSavedPaneBarPos(): PaneBarPos {
  try {
    const v = window.localStorage.getItem(PANE_BAR_POS_KEY)
    if (v === 'bottom' || v === 'top' || v === 'hidden') return v
  } catch {}
  return 'bottom'
}

function readSavedAutoInlineBar(): boolean {
  try {
    return window.localStorage.getItem(AUTO_INLINE_BAR_KEY) !== 'off'
  } catch {}
  return true
}

export function DeckShell({ bridge }: { bridge: AntigravityUiBridge }) {
  const [, forceUpdate] = React.useReducer((x: number) => x + 1, 0)
  const [workspaces, setWorkspaces] = React.useState<WorkspaceOption[]>([])
  const [activeCwd, setActiveCwd] = React.useState<string>(bridge.getActiveCwd())
  const [wsMode, setWsMode] = React.useState<'follow' | 'pinned'>(bridge.getWorkspaceMode ? bridge.getWorkspaceMode() : 'follow')
  const [manualPath, setManualPath] = React.useState<string>('')
  const [showPathEditor, setShowPathEditor] = React.useState<boolean>(false)
  const [showSettings, setShowSettings] = React.useState<boolean>(false)
  const [paneBarPos, setPaneBarPos] = React.useState<PaneBarPos>(() => readSavedPaneBarPos())
  const [autoInlineBar, setAutoInlineBar] = React.useState<boolean>(() => readSavedAutoInlineBar())
  const [toast, setToast] = React.useState<string>('')
  const refreshListInFlightRef = React.useRef<boolean>(false)

  const flashToast = React.useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2800)
  }, [])

  const cyclePaneBarPos = () => {
    const next: PaneBarPos = paneBarPos === 'bottom' ? 'top' : paneBarPos === 'top' ? 'hidden' : 'bottom'
    setPaneBarPos(next)
    try { window.localStorage.setItem(PANE_BAR_POS_KEY, next) } catch {}
    flashToast(
      next === 'bottom'
        ? '右侧胶囊条：已固定在底部'
        : next === 'top'
          ? '右侧胶囊条：已固定在顶部'
          : '右侧胶囊条：已隐藏（中间对话状态条仍可用）',
    )
  }

  const toggleAutoInlineBar = () => {
    const next = !autoInlineBar
    setAutoInlineBar(next)
    try { window.localStorage.setItem(AUTO_INLINE_BAR_KEY, next ? 'on' : 'off') } catch {}
    flashToast(
      next
        ? '已开启中间自动状态条：每轮回复底部贴近输入框自动展示胶囊条'
        : '已关闭中间自动状态条：不再每轮自动附带（仍可输入 /deck-bar 随叫随到）',
    )
  }

  // 刷新下拉候选列表与当前工作区状态
  const refreshWorkspaceList = React.useCallback(async () => {
    if (refreshListInFlightRef.current) return
    refreshListInFlightRef.current = true
    try {
      const res = await bridge.listWorkspaces()
      setWorkspaces(res.workspaces)
      if (res.activeCwd) setActiveCwd(res.activeCwd)
      if (res.mode) setWsMode(res.mode)
    } catch {
      // 忽略瞬时异常
    } finally {
      refreshListInFlightRef.current = false
    }
  }, [bridge])

  React.useEffect(() => {
    const off1 = bridge.subscribe(() => {
      setActiveCwd(bridge.getActiveCwd())
      if (bridge.getWorkspaceMode) setWsMode(bridge.getWorkspaceMode())
      forceUpdate()
    })
    const off2 = bridge.onInitialPayload((payload) => {
      if (Array.isArray(payload.workspaces)) setWorkspaces(payload.workspaces)
      if (typeof payload.activeCwd === 'string' && payload.activeCwd) setActiveCwd(payload.activeCwd)
      if (payload.initialTab === 'settings') setShowSettings(true)
    })
    const off3 = bridge.onOpenPanel(() => {
      setShowSettings(false)
    })
    void refreshWorkspaceList()

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshWorkspaceList()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      off1()
      off2()
      off3()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [bridge, refreshWorkspaceList])

  const handleSelectWorkspace = async (cwd: string) => {
    const clean = cwd.trim()
    if (!clean) return
    try {
      const res = await bridge.selectWorkspace(clean)
      setWorkspaces(res.workspaces)
      setActiveCwd(res.activeCwd)
      if (res.mode) setWsMode(res.mode)
      setShowPathEditor(false)
      setManualPath('')
      if (res.mode === 'pinned') {
        flashToast('已临时固定该项目，点击「恢复跟随」即可重新随当前项目自动切换')
      }
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSyncToCurrentChat = async () => {
    try {
      const res = await bridge.syncToHostWorkspace()
      setWorkspaces(res.workspaces)
      setActiveCwd(res.activeCwd)
      if (res.mode) setWsMode(res.mode)
      flashToast(res.activeCwd ? `已跟随当前项目：${res.activeCwd}` : '尚未检测到当前工作区')
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handlePickDirectory = async () => {
    try {
      const res = await bridge.host.call('wf.pickDirectory', { cwd: activeCwd })
      const picked = res?.path || res?.dir || res?.directory
      if (typeof picked === 'string' && picked.trim()) {
        await handleSelectWorkspace(picked)
        return
      }
    } catch {}
    setShowPathEditor((v) => !v)
  }

  const sessionId = activeCwd ? `ag-ws:${activeCwd}` : 'ag-ws:default'

  const useSessions = React.useCallback(
    (selector: (state: any) => any) => {
      const snap = {
        current: sessionId,
        byId: activeCwd ? { [sessionId]: { id: sessionId, cwd: activeCwd } } : {},
      }
      return typeof selector === 'function' ? selector(snap) : snap
    },
    [sessionId, activeCwd],
  )

  const inputActions = React.useMemo(
    () => ({
      setDraft: (draft: string) => {
        void bridge.deliverPrompt(draft).then((res) => {
          if (res.via === 'message') flashToast('已发送到当前 Antigravity 对话')
          else if (res.via === 'context') flashToast('已附加为下条消息上下文')
          else if (res.via === 'clipboard') flashToast('当前为全局视图，已复制指令到剪贴板')
        })
      },
    }),
    [bridge, flashToast],
  )

  const { DeckSidebarTab, StatusBar, SettingsPage } = bridge.components
  const caps = bridge.getCapabilities()
  const viewMode = bridge.getViewMode()
  const sendMode = bridge.getSendMode()
  const locale = bridge.getLocale()

  return (
    <div className="ag-deck-root" data-theme={bridge.getTheme()}>
      <div className="ag-deck-topbar">
        <select
          className="ag-deck-ws-select"
          value={activeCwd}
          onChange={(e) => void handleSelectWorkspace(e.target.value)}
          title={activeCwd || '选择工作区'}
        >
          {workspaces.length === 0 && <option value="">未选择工作区…</option>}
          {workspaces.map((w) => (
            <option key={w.cwd} value={w.cwd}>
              {w.name} — {w.cwd}
            </option>
          ))}
        </select>

        {viewMode === 'aux_pane' ? (
          wsMode === 'pinned' ? (
            <button
              className="ag-deck-btn pinned"
              onClick={() => void handleSyncToCurrentChat()}
              title="当前为手动固定项目，点击恢复自动跟随当前聊天项目"
            >
              已固定 · 恢复跟随
            </button>
          ) : (
            <button
              className="ag-deck-follow-pill"
              onClick={() => void handleSyncToCurrentChat()}
              title="实时跟随当前聊天所属项目（切换项目或历史对话时自动刷新）"
            >
              <span className="ag-deck-follow-dot" />
              <span>跟随当前</span>
            </button>
          )
        ) : (
          <span className="ag-deck-follow-pill" style={{ cursor: 'default' }} title="独立全局视图：使用最近工作区或手动切换">
            全局视图
          </span>
        )}

        <button className="ag-deck-btn" onClick={() => void handlePickDirectory()} title="选择或输入工作区目录">
          切换目录
        </button>

        {(caps.canMessage || caps.canContext) && (
          <button
            className={`ag-deck-btn ${sendMode === 'context' ? 'active' : ''}`}
            onClick={() => {
              const next = sendMode === 'send' ? 'context' : 'send'
              bridge.setSendMode(next)
              flashToast(next === 'send' ? '按钮动作：直接发送到对话' : '按钮动作：附为待编辑上下文')
            }}
            title="切换点击任务按钮时的指令送达方式"
          >
            {sendMode === 'send' ? '直发对话' : '附上下文'}
          </button>
        )}

        <button
          className="ag-deck-btn"
          onClick={() => bridge.setLocale(locale === 'zh' ? 'en' : 'zh')}
          title="切换界面语言（中文/English）"
        >
          {locale === 'zh' ? '中' : 'EN'}
        </button>

        {SettingsPage && (
          <button
            className={`ag-deck-btn ${showSettings ? 'active' : ''}`}
            onClick={() => setShowSettings((v) => !v)}
            title="打开或返回插件设置页"
          >
            {showSettings ? '返回面板' : '设置'}
          </button>
        )}

        {viewMode === 'aux_pane' && (
          <button
            className={`ag-deck-btn ${autoInlineBar ? 'active' : ''}`}
            onClick={toggleAutoInlineBar}
            title={
              autoInlineBar
                ? '中间聊天区每轮回复底部自动展示超薄胶囊条（点击关闭）'
                : '中间聊天区自动状态条已关闭，点击开启（或随时发 /deck-bar 唤出）'
            }
          >
            {autoInlineBar ? '中间条:开' : '中间条:关'}
          </button>
        )}

        {StatusBar && (
          <button
            className={`ag-deck-btn ${paneBarPos !== 'hidden' ? 'active' : ''}`}
            onClick={cyclePaneBarPos}
            title="切换右侧面板胶囊条位置：底栏 → 顶栏 → 隐藏（开启中间条时可隐藏右侧条避免重复）"
          >
            {paneBarPos === 'bottom' ? '侧条:底' : paneBarPos === 'top' ? '侧条:顶' : '侧条:隐'}
          </button>
        )}
      </div>

      {showPathEditor && (
        <div className="ag-deck-topbar ag-deck-pathbar">
          <form
            className="ag-deck-path-form"
            style={{ width: '100%', marginTop: 0 }}
            onSubmit={(e) => {
              e.preventDefault()
              void handleSelectWorkspace(manualPath)
            }}
          >
            <input
              className="ag-deck-path-input"
              placeholder="输入项目目录绝对路径，例如 D:\Code\my-repo"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
            />
            <button type="submit" className="ag-deck-btn active">确定</button>
          </form>
        </div>
      )}

      <div className="ag-deck-main">
        {!activeCwd ? (
          <div className="ag-deck-empty">
            <h3 style={{ marginTop: 0 }}>MattSkillsDeck 已就绪</h3>
            <p>请先选择一个项目目录以加载任务板、探索地图、环境检查和 Git 版本管理：</p>
            <form
              className="ag-deck-path-form"
              onSubmit={(e) => {
                e.preventDefault()
                void handleSelectWorkspace(manualPath)
              }}
            >
              <input
                className="ag-deck-path-input"
                placeholder="输入工作区绝对路径，例如 D:\Code\my-project"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
              />
              <button type="submit" className="ag-deck-btn active">打开工作区</button>
            </form>
          </div>
        ) : showSettings && SettingsPage ? (
          <div className="ag-deck-settings-scroll">
            <SettingsPage sessionId={sessionId} cwd={activeCwd} />
          </div>
        ) : DeckSidebarTab ? (
          <DeckSidebarTab
            key={sessionId}
            sessionId={sessionId}
            cwd={activeCwd}
            useSessions={useSessions}
            inputActions={inputActions}
          />
        ) : (
          <div className="ag-deck-empty">面板组件未能完成注册，请重新构建插件产物。</div>
        )}
      </div>

      {StatusBar && activeCwd && (
        <div
          className={`ag-deck-footer ${paneBarPos === 'top' ? 'is-top' : ''}`}
          style={{ display: paneBarPos === 'hidden' ? 'none' : 'block' }}
        >
          <StatusBar
            key={`sb:${sessionId}`}
            sessionId={sessionId}
            cwd={activeCwd}
            useSessions={useSessions}
            inputActions={inputActions}
          />
        </div>
      )}

      {toast && <div className="ag-deck-toast">{toast}</div>}
    </div>
  )
}

export async function bootstrapDeckApp(mountClient: MountDeckClientFn) {
  const styleEl = document.createElement('style')
  styleEl.textContent = SHELL_CSS
  document.head.appendChild(styleEl)

  const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
  rootEl.id = 'root'
  const root = createRoot(rootEl)

  root.render(
    <div style={{ padding: 16, opacity: 0.75, fontFamily: 'system-ui, sans-serif', fontSize: 13 }}>
      正在连接 MattSkillsDeck MCP 服务…
    </div>,
  )

  try {
    const bridge = await createAntigravityUiBridge(mountClient)
    root.render(<DeckShell bridge={bridge} />)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    root.render(
      <div style={{ padding: 16, color: '#f87171', fontFamily: 'system-ui, sans-serif', fontSize: 13 }}>
        MattSkillsDeck 初始化失败：{message}
      </div>,
    )
  }
}
