// src/server/services/health-service.ts —— 域 1：Sidecar 健康检查与运行时诊断服务。

import {
  apiErr,
  apiOk,
  DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
  type ApiResult,
  type WebHealthData,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { humanizeErrorMessage } from './error-sanitize.js'

export interface HealthService {
  getHealth(): Promise<ApiResult<WebHealthData>>
}

export function createHealthService(assembly: SidecarAssembly): HealthService {
  return {
    async getHealth(): Promise<ApiResult<WebHealthData>> {
      const { runtime, ports, instanceId, startedAt } = assembly
      if (!runtime.sqliteAvailable) {
        const safeReason = runtime.sqliteError
          ? humanizeErrorMessage(runtime.sqliteError, '当前运行环境缺少内置 SQLite 组件')
          : ''
        const reasonTail = safeReason ? `（${safeReason}）` : ''
        return apiErr(
          'runtime_unavailable',
          `内置 SQLite（node:sqlite）运行时不可用，无法建立工作区本地快照库。请确认以 Node.js 22.18+ / 24.15+ 或兼容 Electron 版本启动 Sidecar${reasonTail}。`,
          {
            retryable: false,
            detail: {
              diagnosticCode: DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
              pluginVersion: ports.env.pluginVersion,
              instanceId,
              startedAt,
              runtime,
            },
          },
        )
      }

      return apiOk({
        pluginVersion: ports.env.pluginVersion,
        instanceId,
        startedAt,
        runtime,
      })
    },
  }
}
