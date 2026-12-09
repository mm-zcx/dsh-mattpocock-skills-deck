// src/server/index.ts —— Sidecar 服务端核心子模块统一出口。
// 注意：此处仅转出端口契约、启动期运行时校验与唯一静态装配入口，不反向深引任何 refresh / snapshot 实现细节。

export {
  createNativeHostPorts,
  createProcessPort,
  createFsPort,
  createTimerPort,
  createSkillLocatorPort,
  createRuntimeEnv,
} from './ports/index.js'

export type {
  ProcessPort,
  FsPort,
  TimerPort,
  SkillLocatorPort,
  RuntimeEnv,
  NativeHostPorts,
  CreateNativeHostPortsOptions,
  LocatedSkill,
  SpawnHandle,
  SpawnOptions,
  SpawnOutcome,
} from './ports/types.js'

export { runStartupRuntimeCheck } from './runtime-check.js'
export type { RuntimeCheckOptions, SqliteProbeFn } from './runtime-check.js'

export { createSidecarAssembly } from './assembly.js'
export type {
  CreateSidecarAssemblyOptions,
  SettingsBus,
  SettingsListener,
  SidecarAssembly,
  SidecarAttention,
  SidecarDeckToolsService,
  SidecarLogCtx,
  SidecarLogger,
  SidecarSkillsService,
  SidecarSnapshotLibrary,
} from './assembly.js'
