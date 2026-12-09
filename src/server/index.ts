// src/server/index.ts —— Sidecar 服务端核心子模块统一出口。
// 注意：此处仅转出端口契约、启动期运行时校验、唯一静态装配入口、7 大应用服务与主入口类型，不反向深引任何房间细节或兼容桥。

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

export { createSidecarServices } from './services/index.js'
export type {
  ChecksSkillsService,
  HealthService,
  SettingsLogsService,
  SettingsLogsServiceOptions,
  ShellService,
  ShellServiceOptions,
  SidecarServices,
  SidecarServicesOptions,
  SnapshotService,
  TicketsService,
  WorkspaceService,
} from './services/index.js'

export {
  parseSidecarMainArgs,
  resolveSidecarPluginRoot,
  resolveSidecarPluginVersion,
  startSidecarDaemon,
  type RunningSidecarDaemon,
  type SidecarMainOptions,
} from './sidecar-main.js'
