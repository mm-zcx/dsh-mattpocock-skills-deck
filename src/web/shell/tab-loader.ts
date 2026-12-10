/**
 * src/web/shell/tab-loader.ts —— 兼容 Antigravity `plugin://` 自定义协议的经典脚本分包懒加载器
 *
 * 为什么不能在浏览器侧直接使用 `<script type="module">` 与 ESM `import()`：
 *   Antigravity 桌面端将 Sidecar 面板托管在 Electron 自定义协议 `plugin://<plugin>--<sidecar>-<port>/` 下。
 *   Chromium 对 `<script type="module">` 及静态/动态 ESM `import` 强制启用 CORS 模块抓取流程，
 *   在 `plugin://` 协议下会静默挂起导致白屏；而经典 `<script src="...">`（与官方 `swarm_board` 一致）
 *   走 `no-cors` 经典脚本通道，可稳定加载并执行。
 *
 * 双模式运行策略：
 *   - 浏览器分包构建（esbuild 注入 `__MSD_CLASSIC_CHUNKS__ = true`）：编译期裁剪掉 ESM `import()` 分支，
 *     运行时按需注入 `<script src="/assets/chunks/tab-<id>.js?v=...">`，从 `window.__MSD_TABS__` 取出组件；
 *   - Node 24 单元测试（`__MSD_CLASSIC_CHUNKS__` 未定义）：直接走标准动态 `import('../features/.../index.js')`，
 *     无需任何 DOM 脚本注入即可完整测试各业务页签。
 */

import * as React from 'react'

import type { FeatureTabProps } from './feature-props.js'

declare const __MSD_CLASSIC_CHUNKS__: boolean | undefined
declare const __MSD_BUILD_ID__: string | undefined

export type LazyTabId = 'board' | 'map-v2' | 'skills' | 'checks' | 'settings' | 'vc'

type TabModule = { readonly default: React.ComponentType<FeatureTabProps> }

interface MsdTabRegistryWindow extends Window {
  __MSD_TABS__?: Partial<Record<LazyTabId, React.ComponentType<FeatureTabProps>>>
}

const inFlightTabLoads = new Map<LazyTabId, Promise<TabModule>>()

function loadClassicTabChunk(tabId: LazyTabId): Promise<TabModule> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error(`当前环境不支持经典脚本加载页签：${tabId}`))
  }

  const win = window as MsdTabRegistryWindow
  const existing = win.__MSD_TABS__?.[tabId]
  if (existing) {
    return Promise.resolve({ default: existing })
  }

  const pending = inFlightTabLoads.get(tabId)
  if (pending) {
    return pending
  }

  const buildId = typeof __MSD_BUILD_ID__ === 'string' && __MSD_BUILD_ID__ ? __MSD_BUILD_ID__ : ''
  const suffix = buildId ? `?v=${encodeURIComponent(buildId)}` : ''
  const scriptSrc = `/assets/chunks/tab-${tabId}.js${suffix}`

  const promise = new Promise<TabModule>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = scriptSrc
    script.async = true

    const cleanup = (): void => {
      script.onload = null
      script.onerror = null
    }

    script.onload = () => {
      cleanup()
      const loaded = win.__MSD_TABS__?.[tabId]
      if (loaded) {
        resolve({ default: loaded })
        return
      }
      inFlightTabLoads.delete(tabId)
      script.remove()
      reject(new Error(`页签分包 ${scriptSrc} 已执行但未注册组件：${tabId}`))
    }

    script.onerror = () => {
      cleanup()
      inFlightTabLoads.delete(tabId)
      script.remove()
      reject(new Error(`加载页签分包失败：${scriptSrc}`))
    }

    ;(document.head || document.body || document.documentElement).appendChild(script)
  })

  inFlightTabLoads.set(tabId, promise)
  return promise
}

export const LazyBoardFeature = React.lazy(() =>
  typeof __MSD_CLASSIC_CHUNKS__ !== 'undefined' && __MSD_CLASSIC_CHUNKS__
    ? loadClassicTabChunk('board')
    : import('../features/board/index.js'),
)

export const LazyMapV2Feature = React.lazy(() =>
  typeof __MSD_CLASSIC_CHUNKS__ !== 'undefined' && __MSD_CLASSIC_CHUNKS__
    ? loadClassicTabChunk('map-v2')
    : import('../features/map-v2/index.js'),
)

export const LazySkillsFeature = React.lazy(() =>
  typeof __MSD_CLASSIC_CHUNKS__ !== 'undefined' && __MSD_CLASSIC_CHUNKS__
    ? loadClassicTabChunk('skills')
    : import('../features/skills/index.js'),
)

export const LazyChecksFeature = React.lazy(() =>
  typeof __MSD_CLASSIC_CHUNKS__ !== 'undefined' && __MSD_CLASSIC_CHUNKS__
    ? loadClassicTabChunk('checks')
    : import('../features/checks/index.js'),
)

export const LazySettingsFeature = React.lazy(() =>
  typeof __MSD_CLASSIC_CHUNKS__ !== 'undefined' && __MSD_CLASSIC_CHUNKS__
    ? loadClassicTabChunk('settings')
    : import('../features/settings/index.js'),
)

export const LazyVcFeature = React.lazy(() =>
  typeof __MSD_CLASSIC_CHUNKS__ !== 'undefined' && __MSD_CLASSIC_CHUNKS__
    ? loadClassicTabChunk('vc')
    : import('../features/vc/index.js'),
)
