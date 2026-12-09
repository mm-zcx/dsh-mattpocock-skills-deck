/**
 * src/shared/plugin-data-dir.ts —— 跨 MCP 代理、Hooks 与 Sidecar 一致的插件持久化数据目录推导
 *
 * 为什么这份推导逻辑必须作为纯共享真源单独收在一处：
 *   1. Antigravity 启动 Sidecar 时会把当前工作目录固定在插件安装目录 `sidecars/deck_pane/`，
 *      旧逻辑按 `process.cwd()` 写缓存与日志会直接污染安装目录和项目根目录；
 *   2. Sidecar、薄 MCP 代理、宿主刷新层与生命周期钩子运行在不同进程里，必须按完全一致的
 *      四级优先级推导出同一个持久化根目录，才能读写同一份发现文件、活跃工作区记录、
 *      偏好文件与统一缓存子目录（`${PLUGIN_DATA}/cache`）；
 *   3. 保持纯 ES2020 无 Node 内置模块依赖，使 `src/refresh/rooms/host/`、`src/server/ports/`
 *      与 `src/mcp/` 均可直接静态导入且零 `same-layer-import-shared` 违规。
 *
 * 固定四级优先级（docs/adr/20261209-single-core-sidecar-and-thin-mcp.md 第 2.4 节，不得擅改顺序）：
 *   1. `PLUGIN_DATA`
 *   2. `ANTIGRAVITY_SIDECAR_APP_DATA_DIR` → `<appData>/plugin_data/mattpocock-skills-deck`
 *   3. `ANTIGRAVITY_EXECUTABLE_DATA_DIR` → 向上回溯 `sidecar_data` 目录段的父级 `<appData>`，
 *      再拼接 `plugin_data/mattpocock-skills-deck`（若路径中不存在 `sidecar_data` 段则跳过本级）
 *   4. `homeDir` → `<homeDir>/.gemini/antigravity/plugin_data/mattpocock-skills-deck`
 */

/** 本插件在 Antigravity `plugin_data` 下的固定目录名。 */
export const PLUGIN_DATA_ID = 'mattpocock-skills-deck' as const

/** 环境变量读取抽象：兼容 `process.env` 普通对象与平台层的 `env.get(name)` 适配器。 */
export type EnvLookup =
  | Record<string, string | undefined>
  | { get(name: string): string | undefined | null }

export interface ResolvePluginDataDirOptions {
  env?: EnvLookup | null
  homeDir?: string | null
  /** 显式指定路径风格（测试跨平台用例用）；省略时按输入路径形态自动判断。 */
  platform?: 'win32' | 'posix'
}

function readEnv(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return ''
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key)
    return typeof val === 'string' ? val.trim() : ''
  }
  const raw = (env as Record<string, string | undefined>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

function isWindowsPathStyle(sample: string, platform?: 'win32' | 'posix'): boolean {
  if (platform === 'win32') return true
  if (platform === 'posix') return false
  return /^[a-zA-Z]:[\\/]/.test(sample) || sample.startsWith('\\\\') || sample.includes('\\')
}

function stripTrailingSeparators(input: string, isWin: boolean): string {
  if (!input) return ''
  if (isWin) {
    // 保留盘符根（如 `C:\`）与 UNC 根，不把根斜杠裁掉
    if (/^[a-zA-Z]:[\\/]+$/.test(input)) return input.slice(0, 2) + '\\'
    return input.replace(/[\\/]+$/, '')
  }
  if (/^\/+$/.test(input)) return '/'
  return input.replace(/\/+$/, '')
}

function normalizePath(input: string, isWin: boolean): string {
  const sep = isWin ? '\\' : '/'
  const unified = isWin ? input.replace(/\//g, '\\') : input.replace(/\\/g, '/')
  let prefix = ''
  let rest = unified

  if (isWin) {
    const driveMatch = unified.match(/^([a-zA-Z]:)(\\?)(.*)$/)
    if (driveMatch) {
      prefix = driveMatch[1] + (driveMatch[2] ? '\\' : '')
      rest = driveMatch[3]
    } else if (unified.startsWith('\\\\')) {
      prefix = '\\\\'
      rest = unified.slice(2)
    }
  } else if (unified.startsWith('/')) {
    prefix = '/'
    rest = unified.slice(1)
  }

  const stack: string[] = []
  for (const part of rest.split(sep)) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!prefix) {
        stack.push('..')
      }
      continue
    }
    stack.push(part)
  }

  const joined = prefix + stack.join(sep)
  return stripTrailingSeparators(joined || (prefix || '.'), isWin)
}

function joinParts(base: string, segments: readonly string[], isWin: boolean): string {
  const sep = isWin ? '\\' : '/'
  const cleanBase = stripTrailingSeparators(base, isWin)
  const suffix = segments.filter(Boolean).join(sep)
  if (!cleanBase) return normalizePath(suffix, isWin)
  const combined = cleanBase.endsWith(sep) ? cleanBase + suffix : cleanBase + sep + suffix
  return normalizePath(combined, isWin)
}

/**
 * 从 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 向上回溯 `sidecar_data` 目录段，返回其共享父目录 `<appData>`。
 *
 * 例：`C:\Users\alice\.gemini\antigravity\sidecar_data\mattpocock-skills-deck\deck_pane`
 *   → `C:\Users\alice\.gemini\antigravity`
 * 反例：路径中不包含名为 `sidecar_data` 的目录段时返回空串，由调用方安全回落下一级。
 */
export function deriveAppDataFromExecutableDataDir(
  executableDataDir: string,
  platform?: 'win32' | 'posix',
): string {
  const raw = String(executableDataDir || '').trim()
  if (!raw) return ''
  const isWin = isWindowsPathStyle(raw, platform)
  const normalized = normalizePath(raw, isWin)
  const sep = isWin ? '\\' : '/'

  // 拆出前缀与路径段，按段名精确匹配 sidecar_data（Windows 忽略大小写）
  let prefix = ''
  let body = normalized
  if (isWin) {
    const m = normalized.match(/^([a-zA-Z]:\\|\\\\)(.*)$/)
    if (m) {
      prefix = m[1]
      body = m[2]
    }
  } else if (normalized.startsWith('/')) {
    prefix = '/'
    body = normalized.slice(1)
  }

  const parts = body.split(sep).filter(Boolean)
  let targetIndex = -1
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = isWin ? parts[i].toLowerCase() : parts[i]
    if (seg === 'sidecar_data') {
      targetIndex = i
      break
    }
  }

  if (targetIndex < 0) return ''
  const parentParts = parts.slice(0, targetIndex)
  if (parentParts.length === 0) return prefix ? stripTrailingSeparators(prefix, isWin) : ''
  return normalizePath(prefix + parentParts.join(sep), isWin)
}

/**
 * 按固定四级优先级解析插件持久化数据根目录（`${PLUGIN_DATA}`）。
 *
 * 当四级信息全部缺席（例如测试未提供任何环境变量与主目录）时返回空串，绝不退回 `process.cwd()`。
 */
export function resolvePluginDataDir(options?: ResolvePluginDataDirOptions): string {
  const env = options?.env
  const platform = options?.platform

  // 第 1 级：显式 PLUGIN_DATA
  const explicit = readEnv(env, 'PLUGIN_DATA')
  if (explicit) {
    return normalizePath(explicit, isWindowsPathStyle(explicit, platform))
  }

  // 第 2 级：ANTIGRAVITY_SIDECAR_APP_DATA_DIR/plugin_data/mattpocock-skills-deck
  const sidecarAppData = readEnv(env, 'ANTIGRAVITY_SIDECAR_APP_DATA_DIR')
  if (sidecarAppData) {
    const isWin = isWindowsPathStyle(sidecarAppData, platform)
    return joinParts(sidecarAppData, ['plugin_data', PLUGIN_DATA_ID], isWin)
  }

  // 第 3 级：从 ANTIGRAVITY_EXECUTABLE_DATA_DIR 向上回溯 sidecar_data 的父级
  const execDataDir = readEnv(env, 'ANTIGRAVITY_EXECUTABLE_DATA_DIR')
  if (execDataDir) {
    const derivedAppData = deriveAppDataFromExecutableDataDir(execDataDir, platform)
    if (derivedAppData) {
      const isWin = isWindowsPathStyle(derivedAppData, platform)
      return joinParts(derivedAppData, ['plugin_data', PLUGIN_DATA_ID], isWin)
    }
  }

  // 第 4 级：<homeDir>/.gemini/antigravity/plugin_data/mattpocock-skills-deck
  const home = typeof options?.homeDir === 'string' ? options.homeDir.trim() : ''
  if (home) {
    const isWin = isWindowsPathStyle(home, platform)
    return joinParts(home, ['.gemini', 'antigravity', 'plugin_data', PLUGIN_DATA_ID], isWin)
  }

  return ''
}

/** 解析统一宿主缓存目录（`${PLUGIN_DATA}/cache`），永久替代旧相对工作目录缓存落点。 */
export function resolvePluginCacheDir(options?: ResolvePluginDataDirOptions): string {
  const dataDir = resolvePluginDataDir(options)
  if (!dataDir) return ''
  return joinParts(dataDir, ['cache'], isWindowsPathStyle(dataDir, options?.platform))
}

/** 解析 Sidecar 内部 IPC 发现文件绝对路径（`${PLUGIN_DATA}/sidecar-ipc.json`）。 */
export function resolveDiscoveryFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['sidecar-ipc.json'], isWindowsPathStyle(clean, platform))
}

/** 解析活跃工作区同步文件绝对路径（`${PLUGIN_DATA}/host-workspace.json`）。 */
export function resolveHostWorkspaceFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['host-workspace.json'], isWindowsPathStyle(clean, platform))
}

/** 解析面板与内联状态条共享的偏好文件绝对路径（`${PLUGIN_DATA}/ui-prefs.json`）。 */
export function resolveUiPrefsFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['ui-prefs.json'], isWindowsPathStyle(clean, platform))
}
