// src/server/services/index.ts —— Sidecar 7 大强类型应用服务域聚合导出。

import type { SidecarAssembly } from '../assembly.js'
import { createChecksSkillsService, type ChecksSkillsService } from './checks-skills-service.js'
import { createHealthService, type HealthService } from './health-service.js'
import {
  createSettingsLogsService,
  type SettingsLogsService,
  type SettingsLogsServiceOptions,
} from './settings-logs-service.js'
import { createShellService, type ShellService, type ShellServiceOptions } from './shell-service.js'
import { createSnapshotService, type SnapshotChangesContext, type SnapshotService } from './snapshot-service.js'
import { createTicketsService, type TicketsService } from './tickets-service.js'
import { createVersionControlService, type VersionControlService } from './version-control-service.js'
import { createWorkspaceService, type WorkspaceService } from './workspace-service.js'

export interface SidecarServicesOptions {
  shell?: ShellServiceOptions
  settingsLogs?: SettingsLogsServiceOptions
}

export interface SidecarServices {
  readonly assembly: SidecarAssembly
  readonly health: HealthService
  readonly workspace: WorkspaceService
  readonly snapshot: SnapshotService
  readonly tickets: TicketsService
  readonly checksSkills: ChecksSkillsService
  readonly settingsLogs: SettingsLogsService
  readonly shell: ShellService
  readonly versionControl: VersionControlService
}

/** 基于唯一 Sidecar 静态装配点构建全部 8 大应用服务域实例。 */
export function createSidecarServices(
  assembly: SidecarAssembly,
  options: SidecarServicesOptions = {},
): SidecarServices {
  return {
    assembly,
    health: createHealthService(assembly),
    workspace: createWorkspaceService(assembly),
    snapshot: createSnapshotService(assembly),
    tickets: createTicketsService(assembly),
    checksSkills: createChecksSkillsService(assembly),
    settingsLogs: createSettingsLogsService(assembly, options.settingsLogs),
    shell: createShellService(assembly, options.shell),
    versionControl: createVersionControlService(assembly),
  }
}

export type {
  HealthService,
  WorkspaceService,
  SnapshotService,
  SnapshotChangesContext,
  TicketsService,
  ChecksSkillsService,
  SettingsLogsService,
  SettingsLogsServiceOptions,
  ShellService,
  ShellServiceOptions,
  VersionControlService,
}
