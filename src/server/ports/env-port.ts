/**
 * src/server/ports/env-port.ts —— 原生运行时环境边界与持久化数据/缓存目录装配
 *
 * 严格复用 `src/shared/plugin-data-dir.ts` 中的四级优先级推导规则，确保 Sidecar、
 * 薄 MCP 代理、宿主刷新层与生命周期钩子共享完全一致的 `${PLUGIN_DATA}` 与 `${PLUGIN_DATA}/cache`。
 */

import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  resolvePluginCacheDir,
  resolvePluginDataDir,
} from '../../shared/plugin-data-dir.js'
import type { CreateNativeHostPortsOptions, RuntimeEnv } from './types.js'

function detectPluginRoot(explicitRoot: string | undefined, env: Record<string, string | undefined>): string {
  if (explicitRoot && explicitRoot.trim()) return path.resolve(explicitRoot.trim())
  const fromEnv = env.PLUGIN_ROOT && env.PLUGIN_ROOT.trim()
  if (fromEnv && fsSync.existsSync(fromEnv)) return path.resolve(fromEnv)
  return process.cwd()
}

function readPluginVersionFromRoot(pluginRoot: string): string {
  for (const fileName of ['plugin.json', 'package.json']) {
    try {
      const raw = fsSync.readFileSync(path.join(pluginRoot, fileName), 'utf8')
      const parsed = JSON.parse(raw) as { version?: unknown }
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {}
  }
  return '2.0.0'
}

/** 创建只读运行时环境边界对象。 */
export function createRuntimeEnv(options?: CreateNativeHostPortsOptions): RuntimeEnv {
  const envMap = options?.env ?? process.env
  const homeDir = options?.homeDir ?? os.homedir()
  const platform: 'win32' | 'posix' = process.platform === 'win32' ? 'win32' : 'posix'

  const pluginRoot = detectPluginRoot(options?.pluginRoot, envMap)
  const dataDir = options?.dataDir && options.dataDir.trim()
    ? path.resolve(options.dataDir.trim())
    : resolvePluginDataDir({ env: envMap, homeDir, platform })
  const cacheDir = options?.dataDir && options.dataDir.trim()
    ? path.join(dataDir, 'cache')
    : resolvePluginCacheDir({ env: envMap, homeDir, platform })
  const pluginVersion = options?.pluginVersion && options.pluginVersion.trim()
    ? options.pluginVersion.trim()
    : readPluginVersionFromRoot(pluginRoot)

  const stderrWrite = options?.stderrWrite ?? ((line: string) => {
    try {
      const text = String(line ?? '')
      process.stderr.write(text.endsWith('\n') ? text : text + '\n')
    } catch {}
  })

  return Object.freeze({
    pluginRoot,
    dataDir,
    cacheDir,
    pluginVersion,
    stderrWrite,
  })
}
