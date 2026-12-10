/**
 * src/web/main.tsx —— 原生模块化 Sidecar 前端主入口（唯一允许直接导入 CSS 的入口模块）
 *
 * 构建产物契约（留给 #08 切换稳定语义多文件分包）：
 *   1. 本文件导入全部原生样式层，配合 esbuild splitting 将样式收口为单一 app.css、
 *      业务页签 features/{board,checks,settings}/index.tsx 自动拆为独立懒加载 chunk；
 *   2. 启动时初始化亮度探针、Web API 客户端、双层 Store、宿主原生桥与零宽高同步控制器，
 *      挂载 AppShell 至 #root。
 */

import './styles/tokens.css'
import './styles/base.css'
import './styles/pixel-cards.css'
import './styles/board.css'
import './styles/map-v2.css'
import './styles/skills.css'
import './styles/checks-settings.css'
import './styles/narrow-pane.css'

import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import { createRoot, type Root } from 'react-dom/client'

import { createWebApiClient, type WebApiClient } from './api/client.js'
import { AppShell } from './shell/AppShell.js'
import { createSidecarHostBridge, type SidecarHostBridge } from './shell/sidecar-host.js'
import { startThemeProbe, type ThemeProbeHandle } from './shell/theme-probe.js'
import { createClientStore, type WebClientStore } from './state/store.js'
import { createSyncController, type SyncController } from './state/sync-controller.js'

export interface MountedNativeWebApp {
  readonly root: Root
  readonly store: WebClientStore
  readonly api: WebApiClient
  readonly host: SidecarHostBridge
  readonly sync: SyncController
  readonly themeProbe: ThemeProbeHandle
  dispose(): void
}

interface RootErrorBoundaryState {
  readonly errorMessage: string | null
}

class RootErrorBoundary extends React.Component<
  { readonly children: React.ReactNode },
  RootErrorBoundaryState
> {
  constructor(props: { readonly children: React.ReactNode }) {
    super(props)
    this.state = { errorMessage: null }
  }

  static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
    return {
      errorMessage: error instanceof Error ? error.message : String(error),
    }
  }

  override render(): React.ReactNode {
    if (!this.state.errorMessage) return this.props.children
    return (
      <div className="ms-error-card" role="alert" style={{ margin: '12px' }}>
        <div style={{ fontWeight: 600, marginBottom: '6px' }}>MattSkillsDeck 渲染异常</div>
        <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11.5px', margin: '0 0 10px' }}>
          {this.state.errorMessage}
        </pre>
        <div className="ms-action-row">
          <button type="button" className="ms-btn is-active" onClick={() => this.setState({ errorMessage: null })}>
            重试渲染
          </button>
          <button type="button" className="ms-btn" onClick={() => { if (typeof window !== 'undefined') window.location.reload() }}>
            刷新页面
          </button>
        </div>
      </div>
    )
  }
}

if (typeof window !== 'undefined') {
  ;(window as Window & {
    __MSD_RUNTIME__?: {
      readonly react: typeof React
      readonly jsxRuntime: typeof ReactJsxRuntime
    }
  }).__MSD_RUNTIME__ = {
    react: React,
    jsxRuntime: ReactJsxRuntime,
  }
}

export function bootstrapNativeWebApp(container?: HTMLElement | null): MountedNativeWebApp {
  const target = container
    ?? document.getElementById('root')
    ?? document.body.appendChild(document.createElement('div'))
  target.id = 'root'

  if (typeof window !== 'undefined') {
    ;(window as Window & { __MSD_BOOTED__?: boolean }).__MSD_BOOTED__ = true
  }

  const store = createClientStore()
  const api = createWebApiClient()
  const host = createSidecarHostBridge()
  const themeProbe = startThemeProbe({
    onThemeChange: (theme) => store.setTheme(theme),
  })
  const sync = createSyncController({ api, store, host })

  const root = createRoot(target)
  root.render(
    <React.StrictMode>
      <RootErrorBoundary>
        <AppShell store={store} api={api} host={host} sync={sync} />
      </RootErrorBoundary>
    </React.StrictMode>,
  )

  void sync.start()

  return {
    root,
    store,
    api,
    host,
    sync,
    themeProbe,
    dispose() {
      sync.stop()
      themeProbe.dispose()
      host.dispose()
      api.dispose()
      root.unmount()
    },
  }
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const startApp = (): void => {
    bootstrapNativeWebApp()
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startApp, { once: true })
  } else {
    startApp()
  }
}
