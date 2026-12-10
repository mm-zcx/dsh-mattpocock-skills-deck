// src/server/services/version-control-service.ts —— 域 8：Git 版本管理强类型应用服务（69 条 /api/v1/vc.* 入口）。
//
// 核心架构约定：
//   1. 唯一装配点纪律：本文件严禁直接 import `../../host/versionControl.js`，所有宿主实例一律通过
//      `assembly.getVersionControl()` 懒获取进程内唯一单例，确保长任务在途表与全部写票据表进程内唯一且不丢失；
//      同时提供仅限服务端测试使用的 `getRawInstance()`（绝不挂载到 HTTP 路由）。
//   2. `ApiResult` 信封透传契约：
//      - 当入参格式非法（请求体非普通对象、未知 vc 路由、非法 `cwd` 类型/空字节/相对路径穿越）或底层发生
//        未捕获异常时，返回标准 `ApiErr`（映射 HTTP 400 / 500）；
//      - 当参数通过基础防线并进入底层 `handleGit*` 执行后，由于版本控制领域具备丰富的结构化状态字段
//        （如 `kind`、`code`、`reason`、`ticket`、`decision`、`conflicts`、`summary`、`blocked`、`task`、`tasks`、`error` 等），
//        即使底层业务判定回包为 `{ ok: false, ... }`，本服务也将其完整平铺在 `apiOk({ ...res })`（HTTP 200）中无损透出，
//        使原生前端与 34 份 VC 领域门禁能够 100% 拿到全部预检拒绝、冲突明细与 failPhone 结构化字段。
//   3. `cwd` 路径安全边界：
//      - 拦截空字节与未归一的 `..` 路径穿越段，非空 `cwd` 要求为绝对路径并执行 `path.resolve` 规范化；
//      - 除 `vc.clone.check` / `vc.clone.write` 允许目标目录尚未初始化外，其余路由保留路径规范化而不提前阻断
//        非 Git 目录或不存在目录，由底层 `versionControl.ts` 按规范返回结构化领域回包。

import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  VC_ROUTE_HANDLERS,
  type ApiErr,
  type ApiResult,
  type VcRequestPayload,
  type VcResponsePayload,
  type VcRoutePath,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { isPlainObject, safeUnexpectedError } from './shared.js'

const CLONE_ROUTES: ReadonlySet<string> = new Set<string>([
  '/api/v1/vc.clone.check',
  '/api/v1/vc.clone.write',
])

export interface VersionControlService {
  call(routePath: VcRoutePath, rawReq?: VcRequestPayload): Promise<ApiResult<VcResponsePayload>>
  /** 仅限服务端内部/测试读取底层宿主实例（如校验 69 条方法集合与票据表状态），绝不注册为 HTTP 路由。 */
  getRawInstance(): Record<string, unknown>
}

function normalizeVcCwd(
  rawCwd: unknown,
  routePath: string,
): { ok: true; cwd?: string } | { ok: false; err: ApiErr } {
  if (rawCwd === undefined || rawCwd === null) {
    return { ok: true }
  }
  if (typeof rawCwd !== 'string') {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）必须是字符串') }
  }
  if (rawCwd.includes('\0')) {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）包含非法空字节') }
  }

  const trimmed = rawCwd.trim()
  if (!trimmed) {
    return { ok: true, cwd: '' }
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）不允许包含未归一的 .. 穿越段') }
  }

  if (!path.isAbsolute(trimmed)) {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）必须是绝对路径') }
  }

  // 克隆向导允许目标目录尚未创建；其余路由也允许非 Git / 不存在目录进入底层返回结构化领域错误。
  void CLONE_ROUTES.has(routePath)
  return { ok: true, cwd: path.resolve(trimmed) }
}

/** 构建域 8 Git 版本管理强类型应用服务。 */
export function createVersionControlService(assembly: SidecarAssembly): VersionControlService {
  return {
    getRawInstance(): Record<string, unknown> {
      return assembly.getVersionControl()
    },

    async call(routePath: VcRoutePath, rawReq?: VcRequestPayload): Promise<ApiResult<VcResponsePayload>> {
      if (!Object.prototype.hasOwnProperty.call(VC_ROUTE_HANDLERS, routePath)) {
        return apiErr('invalid_input', `未知的版本控制路由：${String(routePath)}`)
      }

      const payloadInput = rawReq === undefined ? {} : rawReq
      if (!isPlainObject(payloadInput)) {
        return apiErr('invalid_input', '版本控制请求体必须是 JSON 对象')
      }

      const cwdCheck = normalizeVcCwd(payloadInput.cwd, routePath)
      if (!cwdCheck.ok) {
        return cwdCheck.err
      }

      const normalizedReq: Record<string, unknown> = { ...payloadInput }
      if (cwdCheck.cwd !== undefined) {
        normalizedReq.cwd = cwdCheck.cwd
      }

      const handlerName = VC_ROUTE_HANDLERS[routePath]
      try {
        const vc = assembly.getVersionControl()
        const handler = vc[handlerName]
        if (typeof handler !== 'function') {
          return apiErr('runtime_unavailable', `版本控制宿主方法不可用：${handlerName}`)
        }
        const res = await (handler as (args: Record<string, unknown>) => Promise<unknown>)(normalizedReq)
        if (isPlainObject(res)) {
          return apiOk({ ...res } as VcResponsePayload)
        }
        return apiOk({ ok: false, result: res } as VcResponsePayload)
      } catch (err) {
        return safeUnexpectedError(err, `执行版本控制动作 ${handlerName} 失败`)
      }
    },
  }
}
