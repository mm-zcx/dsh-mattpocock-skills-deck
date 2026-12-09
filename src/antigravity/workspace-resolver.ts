/**
 * src/antigravity/workspace-resolver.ts —— Antigravity 工作区自动跟随与最近目录管理
 *
 * 将「宿主当前对话工作区」「用户手动固定」「历史最近目录」三层彻底分离：
 *   1. 右侧辅助面板（aux_pane）默认处于「跟随当前对话（follow）」模式：
 *      显式传入 cwd → 手动固定（仅当用户主动切换其他仓）→ 宿主实时信号
 *      （MCP roots[0] → hooks.json 上报的 host-workspace.json / 最近 deck_* 调用 cwd）→ 环境变量 → 最近目录兜底
 *   2. 左侧全局全页（global）无绑定对话，默认使用全局记忆目录 / 最近目录，且切换不影响 aux_pane 的跟随态。
 *   3. 持久化文件 workspaces.json 只保存最近目录列表与 global 视图偏好，绝不再锁死 aux_pane 对当前对话的自动跟随。
 */

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

export type WorkspaceView = 'aux_pane' | 'global'
export type WorkspaceMode = 'follow' | 'pinned'

export interface WorkspaceEntryInfo {
  cwd: string
  name: string
  source: 'host' | 'mcp-root' | 'pinned' | 'recent' | 'active'
}

export interface WorkspaceListResult {
  activeCwd: string
  hostCwd: string
  pinnedCwd: string
  mode: WorkspaceMode
  view: WorkspaceView
  workspaces: WorkspaceEntryInfo[]
}

interface PersistedWorkspaces {
  globalCwd?: string
  activeCwd?: string
  recentCwds?: string[]
}

interface HookWorkspaceState {
  cwd: string
  workspacePaths: string[]
  conversationId: string
  hookEventName: string
  updatedAt: number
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

function samePath(a: string, b: string): boolean {
  if (!a || !b) return false
  const na = normalizePath(a)
  const nb = normalizePath(b)
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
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
  private readonly hookStatePath: string
  private globalCwd = ''
  private pinnedCwd = ''
  private mcpRoots: string[] = []
  private recentCwds: string[] = []
  private hookState: HookWorkspaceState | null = null
  private hookStateMtimeMs = -1
  private toolHint: { cwd: string; updatedAt: number } | null = null
  private loaded = false

  constructor(dataDir: string) {
    this.storePath = path.join(dataDir, 'workspaces.json')
    this.hookStatePath = path.join(dataDir, 'host-workspace.json')
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = await fsp.readFile(this.storePath, 'utf8')
      const parsed = JSON.parse(raw) as PersistedWorkspaces
      const savedGlobal = parsed.globalCwd || parsed.activeCwd || ''
      if (typeof savedGlobal === 'string' && isExistingDir(savedGlobal)) {
        this.globalCwd = normalizePath(savedGlobal)
      }
      if (Array.isArray(parsed.recentCwds)) {
        this.recentCwds = this.dedupeDirs(parsed.recentCwds)
      }
    } catch {
      // 首次启动尚无历史文件，静默初始化
    }
  }

  private dedupeDirs(dirs: string[]): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (const raw of dirs) {
      const norm = normalizePath(String(raw || ''))
      if (!norm || !isExistingDir(norm)) continue
      const key = process.platform === 'win32' ? norm.toLowerCase() : norm
      if (seen.has(key)) continue
      seen.add(key)
      out.push(norm)
      if (out.length >= 25) break
    }
    return out
  }

  private addRecent(cwd: string): boolean {
    const norm = normalizePath(cwd)
    if (!norm || !isExistingDir(norm)) return false
    const existedFirst = this.recentCwds.length > 0 && samePath(this.recentCwds[0], norm)
    if (existedFirst) return false
    this.recentCwds = [
      norm,
      ...this.recentCwds.filter((x) => !samePath(x, norm)),
    ].slice(0, 25)
    return true
  }

  private async persist(): Promise<void> {
    try {
      await fsp.mkdir(path.dirname(this.storePath), { recursive: true })
      const payload: PersistedWorkspaces = {
        globalCwd: this.globalCwd,
        activeCwd: this.globalCwd,
        recentCwds: this.recentCwds.slice(0, 25),
      }
      await fsp.writeFile(this.storePath, JSON.stringify(payload, null, 2), 'utf8')
    } catch {}
  }

  /** 读取 Antigravity hooks.json 写出的当前活跃对话工作区（按 mtime 缓存避免多余解析）。 */
  private async syncHookState(): Promise<void> {
    try {
      const st = await fsp.stat(this.hookStatePath)
      if (st.mtimeMs === this.hookStateMtimeMs && this.hookState) return
      const raw = await fsp.readFile(this.hookStatePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<HookWorkspaceState>
      const primary = typeof parsed.cwd === 'string' ? normalizePath(parsed.cwd) : ''
      const wsList = Array.isArray(parsed.workspacePaths)
        ? this.dedupeDirs(parsed.workspacePaths.map((x) => String(x || '')))
        : []
      const validPrimary = primary && isExistingDir(primary) ? primary : wsList[0] || ''
      this.hookStateMtimeMs = st.mtimeMs
      if (validPrimary) {
        this.hookState = {
          cwd: validPrimary,
          workspacePaths: wsList.length > 0 ? wsList : [validPrimary],
          conversationId: String(parsed.conversationId || ''),
          hookEventName: String(parsed.hookEventName || ''),
          updatedAt: typeof parsed.updatedAt === 'number' && parsed.updatedAt > 0 ? parsed.updatedAt : st.mtimeMs,
        }
        let changed = this.addRecent(validPrimary)
        for (const p of this.hookState.workspacePaths) {
          if (this.addRecent(p)) changed = true
        }
        if (changed) void this.persist()
      } else {
        this.hookState = null
      }
    } catch {
      // 尚未生成 host-workspace.json 时静默跳过
    }
  }

  /** 接收 MCP 客户端通告的 roots 列表（实时覆盖，不锁死到手动固定态）。 */
  setMcpRoots(roots: Array<{ uri: string; name?: string }>): void {
    const next: string[] = []
    for (const r of roots || []) {
      const local = fileUriToLocalPath(r.uri)
      if (local && isExistingDir(local) && !next.some((x) => samePath(x, local))) {
        next.push(local)
      }
    }
    this.mcpRoots = next
    let changed = false
    for (const dir of next) {
      if (this.addRecent(dir)) changed = true
    }
    if (changed) void this.persist()
  }

  /** 记录最近一次模型调用 deck_* / open_matt_skills_deck 携带的当前对话工作区提示（不触发手动固定）。 */
  async recordToolCwd(cwd: string): Promise<void> {
    await this.ensureLoaded()
    const norm = normalizePath(cwd)
    if (!norm || !isExistingDir(norm)) return
    this.toolHint = { cwd: norm, updatedAt: Date.now() }
    const changed = this.addRecent(norm)
    if (changed) await this.persist()
  }

  /** 返回宿主当前最可信的活动工作区（不混入全局历史记录）。 */
  async getHostCwd(): Promise<string> {
    await this.ensureLoaded()
    await this.syncHookState()

    // 1. 优先采纳 MCP 协议层实时通告的 roots[0]
    if (this.mcpRoots.length > 0 && isExistingDir(this.mcpRoots[0])) {
      return this.mcpRoots[0]
    }

    // 2. 在 hooks.json 上报与最近工具调用提示之间，取时间戳更新的有效目录
    const hookValid = this.hookState && isExistingDir(this.hookState.cwd) ? this.hookState : null
    const toolValid = this.toolHint && isExistingDir(this.toolHint.cwd) ? this.toolHint : null
    if (hookValid && toolValid) {
      return hookValid.updatedAt >= toolValid.updatedAt ? hookValid.cwd : toolValid.cwd
    }
    if (hookValid) return hookValid.cwd
    if (toolValid) return toolValid.cwd

    // 3. 环境变量显式配置的工作区
    const envWs = process.env.ANTIGRAVITY_WORKSPACE || process.env.MATT_DECK_DEFAULT_CWD || ''
    if (envWs && isExistingDir(envWs)) {
      return normalizePath(envWs)
    }

    return ''
  }

  /** 右侧栏用户主动切换到某个项目：若切到与宿主相同的目录则自动保持跟随态，否则进入临时固定态。 */
  async pinCwd(cwd: string): Promise<string> {
    await this.ensureLoaded()
    const normalized = normalizePath(cwd)
    if (!normalized || !isExistingDir(normalized)) {
      throw new Error(`工作区目录不存在或不可访问：${cwd}`)
    }
    const hostCwd = await this.getHostCwd()
    if (hostCwd && samePath(normalized, hostCwd)) {
      this.pinnedCwd = ''
    } else {
      this.pinnedCwd = normalized
    }
    this.globalCwd = normalized
    this.addRecent(normalized)
    await this.persist()
    return normalized
  }

  /** 取消右侧栏的手动固定，立刻恢复自动跟随宿主当前对话工作区。 */
  async unpinCwd(): Promise<string> {
    await this.ensureLoaded()
    this.pinnedCwd = ''
    return this.resolveCwd(undefined, { view: 'aux_pane' })
  }

  /** 独立全局页（global）切换工作区：仅更新全局记忆与最近列表，不锁定右侧 aux_pane。 */
  async selectGlobalCwd(cwd: string): Promise<string> {
    await this.ensureLoaded()
    const normalized = normalizePath(cwd)
    if (!normalized || !isExistingDir(normalized)) {
      throw new Error(`工作区目录不存在或不可访问：${cwd}`)
    }
    this.globalCwd = normalized
    this.addRecent(normalized)
    await this.persist()
    return normalized
  }

  /** 向后兼容别名：等同于 pinCwd。 */
  async setActiveCwd(cwd: string): Promise<string> {
    return this.pinCwd(cwd)
  }

  async resolveCwd(explicitCwd?: unknown, opts?: { view?: WorkspaceView }): Promise<string> {
    await this.ensureLoaded()
    if (typeof explicitCwd === 'string' && explicitCwd.trim()) {
      const norm = normalizePath(explicitCwd)
      if (norm) return norm
    }

    const view: WorkspaceView = opts?.view === 'global' ? 'global' : 'aux_pane'
    const hostCwd = await this.getHostCwd()

    if (view === 'global') {
      if (this.globalCwd && isExistingDir(this.globalCwd)) return this.globalCwd
      if (this.recentCwds.length > 0 && isExistingDir(this.recentCwds[0])) return this.recentCwds[0]
      if (hostCwd) return hostCwd
      return ''
    }

    // aux_pane：手动固定优先于自动跟随；未固定时始终优先跟随宿主当前对话工作区
    if (this.pinnedCwd && isExistingDir(this.pinnedCwd)) {
      return this.pinnedCwd
    }
    if (hostCwd) {
      return hostCwd
    }
    if (this.globalCwd && isExistingDir(this.globalCwd)) {
      return this.globalCwd
    }
    if (this.recentCwds.length > 0 && isExistingDir(this.recentCwds[0])) {
      return this.recentCwds[0]
    }
    return ''
  }

  async listWorkspaces(opts?: { view?: WorkspaceView }): Promise<WorkspaceListResult> {
    await this.ensureLoaded()
    const view: WorkspaceView = opts?.view === 'global' ? 'global' : 'aux_pane'
    const hostCwd = await this.getHostCwd()
    const pinnedValid = this.pinnedCwd && isExistingDir(this.pinnedCwd) ? this.pinnedCwd : ''
    const mode: WorkspaceMode = view === 'aux_pane' && pinnedValid ? 'pinned' : 'follow'
    const activeCwd = await this.resolveCwd(undefined, { view })

    const seen = new Set<string>()
    const list: WorkspaceEntryInfo[] = []
    const push = (cwd: string, source: WorkspaceEntryInfo['source']) => {
      const norm = normalizePath(cwd)
      if (!norm || !isExistingDir(norm)) return
      const key = process.platform === 'win32' ? norm.toLowerCase() : norm
      if (seen.has(key)) return
      seen.add(key)
      list.push({ cwd: norm, name: path.basename(norm) || norm, source })
    }

    if (view === 'aux_pane') {
      if (pinnedValid) push(pinnedValid, 'pinned')
      if (hostCwd) push(hostCwd, 'host')
    } else {
      if (activeCwd) push(activeCwd, 'active')
      if (hostCwd) push(hostCwd, 'host')
    }

    for (const r of this.mcpRoots) push(r, 'mcp-root')
    if (this.hookState) {
      for (const p of this.hookState.workspacePaths) push(p, 'host')
    }
    for (const r of this.recentCwds) push(r, 'recent')

    return {
      activeCwd,
      hostCwd,
      pinnedCwd: pinnedValid,
      mode,
      view,
      workspaces: list,
    }
  }
}
