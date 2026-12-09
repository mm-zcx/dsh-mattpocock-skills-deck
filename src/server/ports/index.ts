/**
 * src/server/ports/index.ts —— 唯一 Sidecar 后端 4+1 原生宿主端口统一出口
 */

import * as os from 'node:os'

import {
  resolveDiscoveryFilePath,
  resolveHostWorkspaceFilePath,
  resolvePluginCacheDir,
  resolvePluginDataDir,
  resolveUiPrefsFilePath,
  type EnvLookup,
} from '../../shared/plugin-data-dir.js'
import { createRuntimeEnv } from './env-port.js'
import { createFsPort } from './fs-port.js'
import { createProcessPort } from './process-port.js'
import { createSkillLocatorPort } from './skills-port.js'
import { createTimerPort } from './timer-port.js'
import type { CreateNativeHostPortsOptions, NativeHostPorts } from './types.js'

export * from './types.js'
export { createProcessPort } from './process-port.js'
export { createFsPort } from './fs-port.js'
export { createTimerPort } from './timer-port.js'
export { createSkillLocatorPort } from './skills-port.js'
export { createRuntimeEnv } from './env-port.js'
export {
  deriveAppDataFromExecutableDataDir,
  PLUGIN_DATA_ID,
  resolveDiscoveryFilePath,
  resolveHostWorkspaceFilePath,
  resolvePluginCacheDir,
  resolvePluginDataDir,
  resolveUiPrefsFilePath,
} from '../../shared/plugin-data-dir.js'

/** 使用当前 Node 运行时环境变量与用户主目录解析插件持久化数据根目录。 */
export function resolveRuntimePluginDataDir(
  env: EnvLookup = process.env,
  homeDir: string = os.homedir(),
): string {
  return resolvePluginDataDir({
    env,
    homeDir,
    platform: process.platform === 'win32' ? 'win32' : 'posix',
  })
}

/** 使用当前 Node 运行时环境变量与用户主目录解析统一宿主缓存目录（`${PLUGIN_DATA}/cache`）。 */
export function resolveRuntimePluginCacheDir(
  env: EnvLookup = process.env,
  homeDir: string = os.homedir(),
): string {
  return resolvePluginCacheDir({
    env,
    homeDir,
    platform: process.platform === 'win32' ? 'win32' : 'posix',
  })
}

/** 构造一套完整的 4+1 原生宿主端口集合，供 Sidecar 装配点与隔离测试使用。 */
export function createNativeHostPorts(options?: CreateNativeHostPortsOptions): NativeHostPorts {
  const env = createRuntimeEnv(options)
  const baseEnv = options?.env ?? process.env
  return Object.freeze({
    process: createProcessPort(baseEnv),
    fs: createFsPort(),
    timer: createTimerPort(),
    skills: createSkillLocatorPort({
      pluginRoot: env.pluginRoot,
      homeDir: options?.homeDir,
    }),
    env,
  })
}
