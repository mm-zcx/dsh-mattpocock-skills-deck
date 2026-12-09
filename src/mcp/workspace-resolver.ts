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
}

function normalizePath(raw: string): string {
  const trimmed = String(raw || '').trim()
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

function isExistingDir(dirPath: string): boolean {
  if (!dirPath) return false
  try {
    return fsSync.statSync(dirPath).isDirectory()
  } catch {
    return false
  }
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

  const hostWorkspacePath = explicitHookPath || resolveHostWorkspaceFilePath(resolvedDataDir)

  let mcpRoots: string[] = []
  let cachedHookState: HookWorkspaceFile | null = null
  let cachedMtimeMs = -1

  const readHookWorkspace = async (conversationId?: string): Promise<string> => {
    if (!hostWorkspacePath) return ''
    try {
      const st = await fsp.stat(hostWorkspacePath)
      if (st.mtimeMs !== cachedMtimeMs || !cachedHookState) {
        const raw = await fsp.readFile(hostWorkspacePath, 'utf8')
        const parsed = JSON.parse(raw) as unknown
        cachedHookState =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as HookWorkspaceFile)
            : null
        cachedMtimeMs = st.mtimeMs
      }
    } catch {
      cachedHookState = null
      cachedMtimeMs = -1
      return ''
    }

    const state = cachedHookState
    if (!state) return ''

    if (conversationId && state.byConversation && typeof state.byConversation === 'object') {
      const entry = state.byConversation[conversationId]
      if (entry && typeof entry.cwd === 'string') {
        const convDir = normalizePath(entry.cwd)
        if (convDir && isExistingDir(convDir)) return convDir
      }
    }

    if (typeof state.cwd === 'string') {
      const primary = normalizePath(state.cwd)
      if (primary && isExistingDir(primary)) return primary
    }

    if (Array.isArray(state.workspacePaths)) {
      for (const candidate of state.workspacePaths) {
        if (typeof candidate !== 'string') continue
        const norm = normalizePath(candidate)
        if (norm && isExistingDir(norm)) return norm
      }
    }

    return ''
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
      // 1. 显式传入的 cwd 参数优先级最高
      if (typeof explicitCwd === 'string' && explicitCwd.trim().length > 0) {
        const norm = normalizePath(explicitCwd)
        if (norm) return norm
      }

      // 2. MCP 客户端通告的实时 roots[0]
      for (const rootDir of mcpRoots) {
        if (isExistingDir(rootDir)) return rootDir
      }

      // 3. Antigravity hooks 同步写入的 ${PLUGIN_DATA}/host-workspace.json
      const hookCwd = await readHookWorkspace(opts?.conversationId)
      if (hookCwd) return hookCwd

      return ''
    },
  }
}
