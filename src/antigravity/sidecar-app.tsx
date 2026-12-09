/**
 * src/antigravity/sidecar-app.tsx —— MattSkillsDeck Sidecar 面板入口
 *
 * 与 deck-app.tsx 复用完全同一套 DeckShell 视图、样式与拼接后的原版 React 面板闭包，
 * 仅将底层桥接替换为原生 Sidecar 桥（createSidecarUiBridge），
 * 获得宿主实时推送的 window.sidecar.getWorkspaceUris() / onWorkspaceChange() 能力。
 */

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { DeckShell, SHELL_CSS, type MountDeckClientFn } from './deck-app.js'
import { createSidecarUiBridge } from './sidecar-bridge.js'

const SIDECAR_TOKEN_BRIDGE_CSS = `
:root {
  --dsw-alias-bg-base: var(--background, #ffffff);
  --dsw-alias-bg-layer-1: var(--background, #ffffff);
  --dsw-alias-bg-layer-2: var(--card, var(--muted, #f6f8fa));
  --dsw-alias-bg-layer-3: var(--muted, #eef1f5);
  --dsw-alias-border-l1: var(--border, #e2e6ec);
  --dsw-alias-border-l2: var(--border, #cfd6e0);
  --dsw-alias-label-primary: var(--foreground, #1f2328);
  --dsw-alias-label-secondary: var(--muted-foreground, #59636e);
  --dsw-alias-label-caption: var(--muted-foreground, #768390);
}
:root[data-theme="dark"],
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: var(--background, #151517);
  --dsw-alias-bg-layer-1: var(--background, #181a20);
  --dsw-alias-bg-layer-2: var(--card, #1e2028);
  --dsw-alias-bg-layer-3: var(--muted, #12141a);
  --dsw-alias-border-l1: var(--border, #2a2d35);
  --dsw-alias-border-l2: var(--border, #3a3f4a);
  --dsw-alias-label-primary: var(--foreground, #e6edf3);
  --dsw-alias-label-secondary: var(--muted-foreground, #a1a1aa);
  --dsw-alias-label-caption: var(--muted-foreground, #8b8b95);
}
`

export async function bootstrapSidecarDeckApp(mountClient: MountDeckClientFn) {
  const styleEl = document.createElement('style')
  styleEl.textContent = SHELL_CSS + '\n' + SIDECAR_TOKEN_BRIDGE_CSS
  document.head.appendChild(styleEl)

  const rootEl = document.getElementById('root') || document.body.appendChild(document.createElement('div'))
  rootEl.id = 'root'
  const root = createRoot(rootEl)

  root.render(
    <div style={{ padding: 16, opacity: 0.75, fontFamily: 'system-ui, sans-serif', fontSize: 13 }}>
      正在连接 MattSkillsDeck Sidecar 服务…
    </div>,
  )

  try {
    const bridge = await createSidecarUiBridge(mountClient)
    root.render(<DeckShell bridge={bridge} />)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    root.render(
      <div style={{ padding: 16, color: '#f87171', fontFamily: 'system-ui, sans-serif', fontSize: 13 }}>
        MattSkillsDeck Sidecar 初始化失败：{message}
      </div>,
    )
  }
}
