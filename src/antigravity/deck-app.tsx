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

const SHELL_CSS = `
:root {
  color-scheme: light dark;
}
html, body, #root {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--color-background-primary, #0f1117);
  color: var(--color-text-primary, #e6edf3);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 13px;
}
[data-theme="light"] body,
[data-theme="light"] #root {
  background: var(--color-background-primary, #ffffff);
  color: var(--color-text-primary, #1f2328);
}
.ag-deck-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.ag-deck-topbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.22));
  background: var(--color-background-secondary, rgba(128, 128, 128, 0.06));
  flex-shrink: 0;
  flex-wrap: wrap;
}
.ag-deck-ws-select {
  flex: 1 1 160px;
  min-width: 120px;
  max-width: 340px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.28));
  background: var(--color-background-primary, transparent);
  color: inherit;
  font-size: 12px;
}
.ag-deck-btn {
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.28));
  background: var(--color-background-primary, transparent);
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.ag-deck-btn:hover {
  background: var(--color-background-tertiary, rgba(128, 128, 128, 0.14));
}
.ag-deck-btn.active {
  border-color: var(--color-ring-primary, #6366f1);
  color: var(--color-text-info, #818cf8);
}
.ag-deck-main {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  position: relative;
}
.ag-deck-footer {
  border-top: 1px solid var(--color-border-primary, rgba(128, 128, 128, 0.22));
  background: var(--color-background-secondary, rgba(128, 128, 128, 0.05));
  padding: 4px 8px;
  flex-shrink: 0;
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

function DeckShell({ bridge }: { bridge: AntigravityUiBridge }) {
  const [, forceUpdate] = React.useReducer((x: number) => x + 1, 0)
  const [workspaces, setWorkspaces] = React.useState<WorkspaceOption[]>([])
  const [activeCwd, setActiveCwd] = React.useState<string>(bridge.getActiveCwd())
  const [manualPath, setManualPath] = React.useState<string>('')
  const [showPathEditor, setShowPathEditor] = React.useState<boolean>(false)
  const [showSettings, setShowSettings] = React.useState<boolean>(false)
  const [showStatusBar, setShowStatusBar] = React.useState<boolean>(true)
  const [toast, setToast] = React.useState<string>('')

  const flashToast = React.useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2600)
  }, [])

  React.useEffect(() => {
    const off1 = bridge.subscribe(() => {
      setActiveCwd(bridge.getActiveCwd())
      forceUpdate()
    })
    const off2 = bridge.onInitialPayload((payload) => {
      if (Array.isArray(payload.workspaces)) setWorkspaces(payload.workspaces)
      if (payload.activeCwd) setActiveCwd(payload.activeCwd)
      if (payload.initialTab === 'settings') setShowSettings(true)
    })
    bridge.listWorkspaces().then((res) => {
      setWorkspaces(res.workspaces)
      if (res.activeCwd) setActiveCwd(res.activeCwd)
    }).catch(() => {})
    return () => { off1(); off2() }
  }, [bridge])

  const handleSelectWorkspace = async (cwd: string) => {
    const clean = cwd.trim()
    if (!clean) return
    try {
      const res = await bridge.selectWorkspace(clean)
      setWorkspaces(res.workspaces)
      setActiveCwd(res.activeCwd)
      setShowPathEditor(false)
      setManualPath('')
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

        {StatusBar && (
          <button
            className={`ag-deck-btn ${showStatusBar ? 'active' : ''}`}
            onClick={() => setShowStatusBar((v) => !v)}
            title="显示或隐藏底部胶囊状态栏"
          >
            状态栏
          </button>
        )}
      </div>

      {showPathEditor && (
        <div className="ag-deck-topbar">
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
          <div style={{ padding: '12px' }}>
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
        <div className="ag-deck-footer" style={{ display: showStatusBar ? 'block' : 'none' }}>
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
