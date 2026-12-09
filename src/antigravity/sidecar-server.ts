/**
 * src/antigravity/sidecar-server.ts —— MattSkillsDeck 原生 Antigravity Sidecar 后端
 *
 * 打包产物位置：sidecars/deck_pane/main.mjs
 *
 * 为什么右侧辅助面板（aux_pane）使用原生 Sidecar 而非 MCP App：
 *   - Antigravity 会向 Sidecar 前端注入 window.sidecar.getWorkspaceUris()、
 *     window.sidecar.onWorkspaceChange() 与 window.sidecar.conversationId；
 *   - 无论用户点击哪个项目、哪条空闲的历史对话（哪怕不发消息），宿主都会立刻推送该对话的真实
 *     workspaceUris，右侧面板毫秒级自动切到对应项目，彻底杜绝串台或停留在旧项目的问题。
 */

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SidecarApp, Response } from 'sidecar_sdk'

import { bootAntigravityHostRuntime, type HostRuntime } from './host-runtime.js'
import { WorkspaceResolver, fileUriToLocalPath } from './workspace-resolver.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function resolvePluginRoot(): string {
  if (process.env.PLUGIN_ROOT && fsSync.existsSync(process.env.PLUGIN_ROOT)) {
    return path.resolve(process.env.PLUGIN_ROOT)
  }
  // 安装后路径：<pluginRoot>/sidecars/deck_pane/main.mjs
  const candidate = path.resolve(__dirname, '../..')
  if (fsSync.existsSync(path.join(candidate, 'plugin.json'))) {
    return candidate
  }
  return process.cwd()
}

function resolveDataDir(): string {
  if (process.env.PLUGIN_DATA) {
    return path.resolve(process.env.PLUGIN_DATA)
  }
  const appData =
    process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity')
  return path.join(appData, 'plugin_data', 'mattpocock-skills-deck')
}

function isExistingDir(p: string): boolean {
  if (!p) return false
  try {
    return fsSync.statSync(p).isDirectory()
  } catch {
    return false
  }
}

class UiPrefsStore {
  private readonly filePath: string
  private data: Record<string, string> | null = null

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'ui-prefs.json')
  }

  async load(): Promise<Record<string, string>> {
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string') clean[k] = v
        }
        this.data = clean
        return { ...clean }
      }
    } catch {}
    if (!this.data) this.data = {}
    return { ...this.data }
  }

  private async save(): Promise<void> {
    if (!this.data) return
    try {
      await fsp.mkdir(path.dirname(this.filePath), { recursive: true })
      await fsp.writeFile(this.filePath, JSON.stringify(this.data, null, 2), 'utf8')
    } catch {}
  }

  async set(key: string, value: string): Promise<void> {
    await this.load()
    if (!this.data) this.data = {}
    this.data[String(key)] = String(value)
    await this.save()
  }

  async remove(key: string): Promise<void> {
    await this.load()
    if (!this.data) return
    delete this.data[String(key)]
    await this.save()
  }
}

/** 按 conversationId 从 hooks 写入的 host-workspace.json 查精确映射（兜底用）。 */
async function lookupCwdByConversation(dataDir: string, conversationId: string): Promise<string> {
  if (!conversationId) return ''
  try {
    const raw = await fsp.readFile(path.join(dataDir, 'host-workspace.json'), 'utf8')
    const parsed = JSON.parse(raw) as {
      byConversation?: Record<string, { cwd?: string; workspacePaths?: string[] }>
    }
    const entry = parsed?.byConversation?.[conversationId]
    if (!entry) return ''
    if (typeof entry.cwd === 'string' && isExistingDir(entry.cwd)) {
      return path.resolve(entry.cwd)
    }
    if (Array.isArray(entry.workspacePaths)) {
      for (const p of entry.workspacePaths) {
        if (typeof p === 'string' && isExistingDir(p)) return path.resolve(p)
      }
    }
  } catch {}
  return ''
}

function readIndexHtml(): string {
  const candidates = [
    path.join(__dirname, 'index.html'),
    path.resolve(__dirname, '../../dist/sidecar-deck.html'),
  ]
  for (const p of candidates) {
    try {
      if (fsSync.statSync(p).isFile()) {
        return fsSync.readFileSync(p, 'utf8')
      }
    } catch {}
  }
  throw new Error('找不到 Sidecar 面板页面 index.html，请先执行 npm run build。')
}

async function main(): Promise<void> {
  const pluginRoot = resolvePluginRoot()
  const dataDir = resolveDataDir()
  await fsp.mkdir(dataDir, { recursive: true })

  const workspaces = new WorkspaceResolver(dataDir)
  const uiPrefs = new UiPrefsStore(dataDir)

  let hostRuntimePromise: Promise<HostRuntime> | null = null
  const getHostRuntime = (): Promise<HostRuntime> => {
    if (!hostRuntimePromise) {
      hostRuntimePromise = bootAntigravityHostRuntime({ pluginRoot, dataDir })
    }
    return hostRuntimePromise
  }

  // 提前预热宿主后端，打开右侧面板即可秒出数据
  getHostRuntime().catch((err) => {
    console.error('[matt-deck:sidecar] host preload error:', err)
  })

  const app = new SidecarApp()

  app.page('/', () => new Response(readIndexHtml(), { contentType: 'text/html; charset=utf-8' }))

  app.api('/api/health', () => ({ ok: true, pluginRoot, dataDir }), 'GET')

  // 宿主 RPC 代理（复用完整的 wf.*、skill.readDoc、Git 版本管理与三后端房间）
  app.api(
    '/api/rpc',
    async (data: Record<string, unknown>) => {
      const method = String(data.method || '')
      const rpcArgs =
        data.args && typeof data.args === 'object' && !Array.isArray(data.args)
          ? { ...(data.args as Record<string, unknown>) }
          : {}

      if (method === 'wf.cwd' || method === 'cwd') {
        const cwd = await workspaces.resolveCwd(rpcArgs.cwd)
        return {
          ok: true,
          value: cwd ? { ok: true, cwd } : { ok: false, error: 'no-workspace' },
        }
      }

      if (!rpcArgs.cwd) {
        const fallback = await workspaces.resolveCwd()
        if (fallback) rpcArgs.cwd = fallback
      }

      const host = await getHostRuntime()
      const value = await host.callHost(method, rpcArgs)
      return { ok: true, value }
    },
    'POST',
  )

  // 前端持久化偏好（与 MCP App 共用 ui-prefs.json）
  app.api(
    '/api/storage',
    async (data: Record<string, unknown>) => {
      const op = String(data.op || '')
      if (op === 'load') {
        const entries = await uiPrefs.load()
        return { ok: true, entries }
      }
      if (op === 'set' && typeof data.key === 'string') {
        await uiPrefs.set(data.key, String(data.value ?? ''))
        return { ok: true }
      }
      if (op === 'remove' && typeof data.key === 'string') {
        await uiPrefs.remove(data.key)
        return { ok: true }
      }
      return { ok: false, error: 'invalid storage op' }
    },
    'POST',
  )

  // 工作区实时解析：优先信任 Antigravity 宿主通过 window.sidecar.getWorkspaceUris() / onWorkspaceChange() 推送的 URIs
  app.api(
    '/api/workspaces',
    async (data: Record<string, unknown>) => {
      const op = String(data.op || 'resolve')
      const rawUris = Array.isArray(data.workspaceUris) ? data.workspaceUris : []
      const conversationId = typeof data.conversationId === 'string' ? data.conversationId.trim() : ''

      const hostDirs: string[] = []
      const seenHost = new Set<string>()
      for (const raw of rawUris) {
        if (typeof raw !== 'string') continue
        const local = fileUriToLocalPath(raw)
        if (!local || !isExistingDir(local)) continue
        const key = process.platform === 'win32' ? local.toLowerCase() : local
        if (seenHost.has(key)) continue
        seenHost.add(key)
        hostDirs.push(local)
        try { await workspaces.touchWorkspace(local) } catch {}
      }

      // 1. 宿主原生推送的 workspaceUris 优先级最高；为空时按 conversationId 查精准映射；最后兜底 resolver
      let hostCwd = hostDirs[0] || ''
      if (!hostCwd && conversationId) {
        hostCwd = await lookupCwdByConversation(dataDir, conversationId)
      }
      if (!hostCwd) {
        hostCwd = await workspaces.getHostCwd()
      }

      let selectedCwd = ''
      if (op === 'select' && typeof data.cwd === 'string' && data.cwd.trim()) {
        selectedCwd = await workspaces.touchWorkspace(data.cwd)
      } else if (typeof data.cwd === 'string' && data.cwd.trim() && isExistingDir(data.cwd)) {
        selectedCwd = path.resolve(data.cwd)
      }

      const activeCwd =
        op === 'syncHost'
          ? hostCwd || selectedCwd || (await workspaces.resolveCwd(undefined, { view: 'aux_pane' }))
          : selectedCwd || hostCwd || (await workspaces.resolveCwd(undefined, { view: 'aux_pane' }))

      const listed = await workspaces.listWorkspaces({
        view: 'aux_pane',
        currentCwd: activeCwd || undefined,
      })

      // 将宿主本次推送的全部多根工作区排在最前，便于用户一键切换
      const mergedList = [...listed.workspaces]
      const existingKeys = new Set(
        mergedList.map((w) => (process.platform === 'win32' ? w.cwd.toLowerCase() : w.cwd)),
      )
      for (const dir of hostDirs) {
        const key = process.platform === 'win32' ? dir.toLowerCase() : dir
        if (!existingKeys.has(key)) {
          existingKeys.add(key)
          mergedList.unshift({ cwd: dir, name: path.basename(dir) || dir, source: 'host' })
        }
      }

      return {
        ok: true,
        activeCwd,
        hostCwd,
        conversationId,
        view: 'aux_pane',
        workspaces: mergedList,
      }
    },
    'POST',
  )

  await app.run()
}

main().catch((err) => {
  console.error('[matt-deck:sidecar] fatal error:', err)
  process.exit(1)
})
