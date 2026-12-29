// src/server/services/tickets-handover.ts —— 工单交接文档安全读写逻辑。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiResult,
  type TicketsHandoverData,
  type TicketsHandoverRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import {
  assertPathInsideRoot,
  isPlainObject,
  mapHostErrorToApiErr,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
  validateSafeSegment,
} from './shared.js'
import { validateOptionalScope } from './tickets-helpers.js'

/** 读取最新交接文档或将交接笔记安全写入工作区 `.scratch/handoff` 目录内。 */
export async function executeTicketsHandover(
  assembly: SidecarAssembly,
  req: TicketsHandoverRequest,
): Promise<ApiResult<TicketsHandoverData>> {
  if (!isPlainObject(req)) {
    return apiErr('invalid_input', '请求体必须是 JSON 对象')
  }
  const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
  if (!cwdRes.ok) return cwdRes.err

  const keyCheck = validateSafeSegment(req.key, 'key')
  if (!keyCheck.ok) return keyCheck.err

  const scopeCheck = validateOptionalScope(req)
  if (!scopeCheck.ok) return scopeCheck.err

  if (req.action !== 'read' && req.action !== 'write') {
    return apiErr('invalid_input', 'handover.action 必须是 read 或 write')
  }

  const handoffDirCheck = assertPathInsideRoot(
    cwdRes.canonicalRoot,
    path.join(cwdRes.canonicalRoot, '.scratch', 'handoff'),
  )
  if (!handoffDirCheck.ok) return handoffDirCheck.err

  try {
    if (req.action === 'read') {
      const latest = (await assembly.ticketOps.handleHandoffLatest({
        cwd: cwdRes.canonicalRoot,
      })) as { ok?: boolean; file?: { name?: string; mtime?: number } | string | null } | null

      if (!latest || latest.ok !== true) {
        return mapHostErrorToApiErr(latest, '读取交接文档失败')
      }

      if (!latest.file) {
        return apiOk({ handover: null })
      }

      const fileName = typeof latest.file === 'string'
        ? latest.file
        : String(latest.file.name || '')
      const safeFile = validateSafeSegment(fileName, 'handoffFile', { allowDotInName: false })
      if (!safeFile.ok) {
        return apiOk({ handover: { key: keyCheck.value, name: fileName } })
      }

      const absFileCheck = assertPathInsideRoot(
        handoffDirCheck.resolved,
        path.join(handoffDirCheck.resolved, safeFile.value),
      )
      if (!absFileCheck.ok) return absFileCheck.err

      let content = ''
      try {
        content = await fsp.readFile(absFileCheck.resolved, 'utf8')
      } catch {
        content = ''
      }

      return apiOk({
        handover: {
          key: keyCheck.value,
          name: safeFile.value,
          mtime: typeof latest.file === 'object' ? latest.file.mtime ?? null : null,
          content,
        },
      })
    }

    if (typeof req.note !== 'string' || req.note.trim().length === 0) {
      return apiErr('invalid_input', '写入交接记录时 note 不能为空')
    }

    const safeSlug = keyCheck.value.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'ticket'
    const fileName = `${Date.now()}-${safeSlug}.md`
    const targetCheck = assertPathInsideRoot(
      handoffDirCheck.resolved,
      path.join(handoffDirCheck.resolved, fileName),
    )
    if (!targetCheck.ok) return targetCheck.err

    await fsp.mkdir(handoffDirCheck.resolved, { recursive: true })
    await fsp.writeFile(targetCheck.resolved, req.note, 'utf8')

    return apiOk({
      handover: {
        key: keyCheck.value,
        name: fileName,
        mtime: Date.now(),
        content: req.note,
      },
    })
  } catch (err) {
    return safeUnexpectedError(err, '处理工单交接记录失败')
  }
}
