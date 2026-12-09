/**
 * src/antigravity/workspace-resolver.ts —— Antigravity 工作区解析与最近目录持久化
 *
 * 解决 MCP Server 与 MCP App 的工作区定位问题：
 *   1. 优先取显式传入的 cwd（模型或界面指定）
 *   2. 其次取界面当前选中的活动工作区
 *   3. 再其次取 Antigravity MCP 客户端通告的 roots 列表首项（file:// URI 转本地路径）
 *   4. 最后回落到服务端当前工作目录（若为有效目录）
 */

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface WorkspaceEntryInfo {
  cwd: string
  name: string
  source: 'mcp-root' | 'recent' | 'active'
}

export interface WorkspacesState {
  activeCwd: string
  mcpRoots: string[]
  recentCwds: string[]
}

function normalizePath(p: string): string {
  const trimmed = String(p || '').trim()
  if (!trimmed) return ''
  try {
    return path.resolve(trimmed)
  } catch {
    return trimmed
  }
}

export function fileUriToLocalPath(uri: string): string {
  const raw = String(uri || '').trim()
  if (!raw) return ''
  if (/^file:\/\//i.test(raw)) {
    try {
      return normalizePath(fileURLToPath(raw))
    } catch {
      return ''
    }
  }
  return normalizePath(raw)
}

function isExistingDir(p: string): boolean {
  if (!p) return false
  try {
    return fsSync.statSync(p).isDirectory()
  } catch {
    return false
  }
}

export class WorkspaceResolver {
  private readonly storePath: string
  private activeCwd = ''
  private mcpRoots: string[] = []
  private recentCwds: string[] = []
  private loaded = false

  constructor(dataDir: string) {
    this.storePath = path.join(dataDir, 'workspaces.json')
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = await fsp.readFile(this.storePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<WorkspacesState>
      if (typeof parsed.activeCwd === 'string' && isExistingDir(parsed.activeCwd)) {
        this.activeCwd = normalizePath(parsed.activeCwd)
      }
      if (Array.isArray(parsed.recentCwds)) {
        this.recentCwds = parsed.recentCwds
          .map((x) => normalizePath(String(x || '')))
          .filter((x) => x && isExistingDir(x))
          .slice(0, 20)
      }
    } catch {
      // 首次启动尚无历史文件，静默初始化
    }
  }

  private async persist(): Promise<void> {
    try {
      await fsp.mkdir(path.dirname(this.storePath), { recursive: true })
      const payload = {
        activeCwd: this.activeCwd,
        recentCwds: this.recentCwds.slice(0, 20),
      }
      await fsp.writeFile(this.storePath, JSON.stringify(payload, null, 2), 'utf8')
    } catch {}
  }

  setMcpRoots(roots: Array<{ uri: string; name?: string }>): void {
    const next: string[] = []
    for (const r of roots || []) {
      const local = fileUriToLocalPath(r.uri)
      if (local && isExistingDir(local) && !next.includes(local)) {
        next.push(local)
      }
    }
    this.mcpRoots = next
    if (!this.activeCwd && next.length > 0) {
      this.activeCwd = next[0]
    }
  }

  async setActiveCwd(cwd: string): Promise<string> {
    await this.ensureLoaded()
    const normalized = normalizePath(cwd)
    if (!normalized || !isExistingDir(normalized)) {
      throw new Error(`工作区目录不存在或不可访问：${cwd}`)
    }
    this.activeCwd = normalized
    this.recentCwds = [normalized, ...this.recentCwds.filter((x) => x.toLowerCase() !== normalized.toLowerCase())].slice(0, 20)
    await this.persist()
    return normalized
  }

  async resolveCwd(explicitCwd?: unknown): Promise<string> {
    await this.ensureLoaded()
    if (typeof explicitCwd === 'string' && explicitCwd.trim()) {
      const norm = normalizePath(explicitCwd)
      if (norm) return norm
    }
    if (this.activeCwd && isExistingDir(this.activeCwd)) {
      return this.activeCwd
    }
    if (this.mcpRoots.length > 0) {
      return this.mcpRoots[0]
    }
    const envWs = process.env.ANTIGRAVITY_WORKSPACE || process.env.MATT_DECK_DEFAULT_CWD || ''
    if (envWs && isExistingDir(envWs)) {
      return normalizePath(envWs)
    }
    return ''
  }

  async listWorkspaces(): Promise<{ activeCwd: string; workspaces: WorkspaceEntryInfo[] }> {
    await this.ensureLoaded()
    const active = await this.resolveCwd()
    const seen = new Set<string>()
    const list: WorkspaceEntryInfo[] = []

    const push = (cwd: string, source: WorkspaceEntryInfo['source']) => {
      const norm = normalizePath(cwd)
      if (!norm) return
      const key = process.platform === 'win32' ? norm.toLowerCase() : norm
      if (seen.has(key)) return
      seen.add(key)
      list.push({ cwd: norm, name: path.basename(norm) || norm, source })
    }

    if (active) push(active, 'active')
    for (const r of this.mcpRoots) push(r, 'mcp-root')
    for (const r of this.recentCwds) push(r, 'recent')

    return { activeCwd: active, workspaces: list }
  }
}
