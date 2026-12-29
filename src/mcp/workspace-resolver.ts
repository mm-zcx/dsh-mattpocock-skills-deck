/**
 * src/mcp/workspace-resolver.ts —— 无状态薄 MCP 代理专用多窗口工作区解析器
 *
 * 严格遵守 ADR 20261209 §2.5 多窗口不串台语义：
 *   1. 薄 MCP 代理进程被所有对话共享，绝不持久化任何跨窗口共享的 `activeCwd` 或 `workspaces.json`；
 *   2. 严格按固定三级顺序解析当前调用的目标工作区：
 *      ① 显式传入的 `cwd` 参数
 *      ② MCP 客户端实时通告的 `roots`（`file://` URI 转本地绝对路径）
 *      ③ `${PLUGIN_DATA}/host-workspace.json`（由 `hooks/sync-workspace.mjs` 写入）
 *   3. 严格遵守 `mcp-no-domain-import` 铁律：仅依赖 Node 内置模块与 `src/shared/plugin-data-dir.js`。
 */

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  resolveHostWorkspaceFilePath,
  resolvePluginDataDir,
  type EnvLookup,
} from '../shared/plugin-data-dir.js'

interface HookWorkspaceConversationEntry {
  cwd?: string
  workspacePaths?: string[]
  updatedAt?: number
}

interface HookWorkspaceFile {
  cwd?: string
  workspacePaths?: string[]
  conversationId?: string
  updatedAt?: number
  byConversation?: Record<string, HookWorkspaceConversationEntry>
}

export interface ThinWorkspaceResolverOptions {
  /** 显式指定插件持久化数据根目录（`${PLUGIN_DATA}`）。 */
  dataDir?: string
  /** 显式指定 `host-workspace.json` 绝对路径（测试覆盖用）。 */
  hostWorkspaceFilePath?: string
  /** 环境变量查表（用于推导 `${PLUGIN_DATA}`）。 */
  env?: EnvLookup | null
  /** 用户主目录覆盖。 */
  homeDir?: string | null
}

export interface ThinWorkspaceResolver {
  readonly hostWorkspacePath: string
  setMcpRoots(roots: ReadonlyArray<{ uri: string; name?: string }>): void
  getMcpRoots(): readonly string[]
  resolveCwd(explicitCwd?: unknown, opts?: { conversationId?: string }): Promise<string>
  resolveSessionId(cwd?: string, opts?: { conversationId?: string }): Promise<string>
}

function readEnvValue(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return ''
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key)
    return typeof val === 'string' ? val.trim() : ''
  }
  const raw = (env as Record<string, string | undefined>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

function normalizePath(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return ''
  try {
    return path.resolve(trimmed)
  } catch {
    return ''
  }
}

/**
 * 判断目录是否属于 Antigravity 内部 `brain/` 会话产物目录。
 * 先做路径解析（折叠 `..` / `.` 与重复斜杠），防止 `worktrees/x/../../brain/abc` 绕过过滤；
 * 同时使用 `(?:\/|$)` 边界避免误伤 `brain-notes`、`worktrees/` 等合法目录。
 */
function isInternalBrainDir(dirPath: string): boolean {
  const raw = String(dirPath || '').trim()
  if (!raw) return false
  const resolved = normalizePath(raw)
  const normalized = resolved.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
  return /(?:^|\/)\.gemini\/antigravity\/brain(?:\/|$)/.test(normalized)
}

/**
 * 生成用于精确相等比较的路径归一化键：
 *   - 统一折叠 `..` / `.`、重复斜杠与末尾斜杠（保留根目录与盘符根）；
 *   - Windows 非 UNC 盘符路径（如 `D:\Code\Repo` 与 `d:/Code/Repo/`）折叠小写；
 *   - 严禁用于前缀匹配，避免 `D:\Code\Repo` 与 `D:\Code\Repo-wt` 或嵌套子目录串桶。
 */
function pathComparisonKey(raw: string): string {
  const resolved = normalizePath(raw)
  if (!resolved) return ''
  let fwd = resolved.replace(/\\/g, '/')
  const isUnc = fwd.startsWith('//')
  if (isUnc) {
    fwd = '//' + fwd.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
  } else {
    fwd = fwd.replace(/\/+/g, '/')
  }
  while (fwd.length > 1 && fwd.endsWith('/')) {
    if (fwd === '//' || /^[A-Za-z]:\/$/.test(fwd)) break
    fwd = fwd.slice(0, -1)
  }
  if (!isUnc && (process.platform === 'win32' || /^[A-Za-z]:(?:\/|$)/.test(fwd))) {
    return fwd.toLowerCase()
  }
  return fwd
}

function samePath(a: string, b: string): boolean {
  if (!a || !b) return false
  const ka = pathComparisonKey(a)
  const kb = pathComparisonKey(b)
  return Boolean(ka) && ka === kb
}

function isExistingDir(dirPath: string): boolean {
  if (!dirPath) return false
  try {
    return fsSync.statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function safeTimestamp(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * 评估会话条目与目标工作区的精确匹配层级：
 *   - `2`：条目主 `cwd` 精确匹配（多工作区并发时权重最高，避免多根会话次目录抢占单根主会话）；
 *   - `1`：条目 `workspacePaths` 中某一项精确匹配；
 *   - `0`：不匹配（或仅命中内部 `brain/` 目录）。
 */
function entryMatchScore(entry: HookWorkspaceConversationEntry | undefined, targetCwd: string): 0 | 1 | 2 {
  if (!entry || typeof entry !== 'object' || !targetCwd) return 0
  if (typeof entry.cwd === 'string' && entry.cwd.trim() && !isInternalBrainDir(entry.cwd) && samePath(entry.cwd, targetCwd)) {
    return 2
  }
  if (Array.isArray(entry.workspacePaths)) {
    for (const candidate of entry.workspacePaths) {
      if (typeof candidate === 'string' && candidate.trim() && !isInternalBrainDir(candidate) && samePath(candidate, targetCwd)) {
        return 1
      }
    }
  }
  return 0
}

function pickValidEntryDir(entry: HookWorkspaceConversationEntry | undefined): string {
  if (!entry || typeof entry !== 'object') return ''
  if (typeof entry.cwd === 'string') {
    const convDir = normalizePath(entry.cwd)
    if (convDir && !isInternalBrainDir(convDir) && isExistingDir(convDir)) return convDir
  }
  if (Array.isArray(entry.workspacePaths)) {
    for (const candidate of entry.workspacePaths) {
      if (typeof candidate !== 'string') continue
      const norm = normalizePath(candidate)
      if (norm && !isInternalBrainDir(norm) && isExistingDir(norm)) return norm
    }
  }
  return ''
}

/** 将 MCP `roots` 中的 `file://` URI 安全转换为规范化本地绝对路径。 */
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

/**
 * 创建无状态薄 MCP 代理工作区解析器。
 */
export function createThinWorkspaceResolver(
  options: ThinWorkspaceResolverOptions = {},
): ThinWorkspaceResolver {
  const explicitHookPath = options.hostWorkspaceFilePath?.trim() || ''
  const resolvedDataDir =
    options.dataDir?.trim() ||
    (explicitHookPath ? path.dirname(explicitHookPath) : '') ||
    resolvePluginDataDir({
      env: options.env ?? process.env,
      homeDir: options.homeDir ?? os.homedir(),
    })

  const env = options.env ?? process.env
  const hostWorkspacePath = explicitHookPath || resolveHostWorkspaceFilePath(resolvedDataDir)

  let mcpRoots: string[] = []
  let cachedHookState: HookWorkspaceFile | null = null
  let cachedMtimeMs = -1
  let cachedSize = -1
  let cachedIno = -1

  const loadHookState = async (): Promise<HookWorkspaceFile | null> => {
    if (!hostWorkspacePath) return null
    try {
      const st = await fsp.stat(hostWorkspacePath)
      // 同时核对 mtimeMs、size 与 inode，防止同毫秒原子替换导致读到陈旧工作区映射。
      if (st.mtimeMs !== cachedMtimeMs || st.size !== cachedSize || st.ino !== cachedIno || !cachedHookState) {
        const raw = await fsp.readFile(hostWorkspacePath, 'utf8')
        const parsed = JSON.parse(raw) as unknown
        cachedHookState =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as HookWorkspaceFile)
            : null
        cachedMtimeMs = st.mtimeMs
        cachedSize = st.size
        cachedIno = st.ino
      }
    } catch {
      cachedHookState = null
      cachedMtimeMs = -1
      cachedSize = -1
      cachedIno = -1
      return null
    }
    return cachedHookState
  }

  const readHookWorkspace = async (conversationId?: string): Promise<string> => {
    const state = await loadHookState()
    if (!state) return ''

    if (
      conversationId &&
      state.byConversation &&
      typeof state.byConversation === 'object' &&
      !Array.isArray(state.byConversation) &&
      Object.hasOwn(state.byConversation, conversationId)
    ) {
      const convDir = pickValidEntryDir(state.byConversation[conversationId])
      if (convDir) return convDir
    }

    return pickValidEntryDir(state)
  }

  return {
    hostWorkspacePath,

    setMcpRoots(roots: ReadonlyArray<{ uri: string; name?: string }>): void {
      const next: string[] = []
      for (const r of roots || []) {
        const local = fileUriToLocalPath(r?.uri ?? '')
        if (local && isExistingDir(local) && !next.some((existing) => samePath(existing, local))) {
          next.push(local)
        }
      }
      mcpRoots = next
    },

    getMcpRoots(): readonly string[] {
      return [...mcpRoots]
    },

    async resolveCwd(explicitCwd?: unknown, opts?: { conversationId?: string }): Promise<string> {
      // 1. 显式传入的 cwd 参数优先级最高；若显式传入了非法控制字符路径，直接返回空串拒绝，绝不静默串仓到别的根目录。
      if (typeof explicitCwd === 'string' && explicitCwd.trim().length > 0) {
        return normalizePath(explicitCwd)
      }

      // 2. MCP 客户端通告的实时 roots[0]。
      for (const rootDir of mcpRoots) {
        if (isExistingDir(rootDir)) return rootDir
      }

      // 3. Antigravity hooks 同步写入的 ${PLUGIN_DATA}/host-workspace.json。
      const envConvId = opts?.conversationId?.trim() || readEnvValue(env, 'ANTIGRAVITY_CONVERSATION_ID')
      const hookCwd = await readHookWorkspace(envConvId || undefined)
      if (hookCwd) return hookCwd

      return ''
    },

    /**
     * 解析当前工具调用所属的真实对话 ID（sessionId）。
     * 优先使用显式参数或环境变量 `ANTIGRAVITY_CONVERSATION_ID`；
     * 否则从 `host-workspace.json` 的 `byConversation` 中按「主 `cwd` 精确匹配 > `workspacePaths` 精确匹配 > 最新 `updatedAt`」挑选；
     * 仅在未指定 `cwd` 或顶层条目与目标工作区精确一致时才回落到顶层 `conversationId`，严防跨 worktree 串桶。
     */
    async resolveSessionId(cwd?: string, opts?: { conversationId?: string }): Promise<string> {
      const explicitConvId = opts?.conversationId?.trim() || ''
      if (explicitConvId) return explicitConvId

      const envConvId = readEnvValue(env, 'ANTIGRAVITY_CONVERSATION_ID')
      if (envConvId) return envConvId

      const state = await loadHookState()
      if (!state) return ''

      const targetCwd = typeof cwd === 'string' && cwd.trim() ? normalizePath(cwd) : ''
      if (targetCwd && state.byConversation && typeof state.byConversation === 'object' && !Array.isArray(state.byConversation)) {
        let bestId = ''
        let bestScore: 0 | 1 | 2 = 0
        let bestUpdatedAt = -Infinity
        for (const [convId, entry] of Object.entries(state.byConversation)) {
          const cleanId = convId.trim()
          if (!cleanId || !entry || typeof entry !== 'object') continue
          const score = entryMatchScore(entry, targetCwd)
          if (score === 0) continue
          const ts = safeTimestamp(entry.updatedAt)
          if (
            score > bestScore ||
            (score === bestScore && (ts > bestUpdatedAt || (ts === bestUpdatedAt && !bestId)))
          ) {
            bestScore = score
            bestUpdatedAt = ts
            bestId = cleanId
          }
        }
        if (bestId) return bestId
      }

      const topConvId = typeof state.conversationId === 'string' ? state.conversationId.trim() : ''
      if (!topConvId) return ''
      if (!targetCwd) return topConvId
      return entryMatchScore(state, targetCwd) > 0 ? topConvId : ''
    },
  }
}
