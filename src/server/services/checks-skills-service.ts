// src/server/services/checks-skills-service.ts —— 域 5：环境检查链与双语技能查询服务。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiResult,
  type ChecksData,
  type ChecksRequest,
  type ChecksSnapshotStats,
  type SkillsListData,
  type SkillsListRequest,
  type SkillsReadDocData,
  type SkillsReadDocRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { redactReplayableSecrets } from './error-sanitize.js'
import {
  assertPathInsideRoot,
  isExistingDirSync,
  isPlainObject,
  mapHostErrorToApiErr,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
  validateSafeSegment,
} from './shared.js'

export interface ChecksSkillsService {
  listChecks(req: ChecksRequest): Promise<ApiResult<ChecksData>>
  runChecks(req: ChecksRequest): Promise<ApiResult<ChecksData>>
  listSkills(req: SkillsListRequest): Promise<ApiResult<SkillsListData>>
  readSkillDoc(req: SkillsReadDocRequest): Promise<ApiResult<SkillsReadDocData>>
}

function stripYamlFrontmatter(raw: string): string {
  const s = raw.replace(/^\uFEFF/, '')
  const match = s.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/)
  return match ? match[1] : s
}

function mapChainReplyToChecksData(
  canonicalRoot: string,
  reply: Record<string, unknown>,
): ChecksData {
  const fullSnapshot = isPlainObject(reply.fullSnapshot)
    ? reply.fullSnapshot
    : (isPlainObject(reply.snapshot) ? reply.snapshot : null)
  const rawSteps = fullSnapshot && Array.isArray(fullSnapshot.steps) ? fullSnapshot.steps : []

  const items: Array<Record<string, unknown>> = []
  let passed = 0

  for (const rawStep of rawSteps) {
    if (!isPlainObject(rawStep)) continue
    const status = String(rawStep.status ?? 'pending')
    if (status === 'done' || status === 'pass') {
      passed += 1
    }
    items.push({
      id: String(rawStep.id ?? ''),
      title: String(rawStep.title ?? rawStep.label ?? rawStep.name ?? rawStep.id ?? ''),
      status,
      ...(typeof rawStep.detail === 'string' && rawStep.detail
        ? { detail: redactReplayableSecrets(rawStep.detail) }
        : {}),
      ...(typeof rawStep.hint === 'string' && rawStep.hint
        ? { hint: redactReplayableSecrets(rawStep.hint) }
        : {}),
    })
  }

  return {
    cwd: canonicalRoot,
    backendId: typeof reply.backendId === 'string' && reply.backendId ? reply.backendId : null,
    items,
    passed,
    total: items.length,
  }
}

/**
 * 经既有只读端口读取快照库诊断读数（库文件字节数、票行数、读写模式与存储类别）。
 * 读取失败、句柄未接入或返回非有限数值时静默返回 undefined，绝不拖垮环境检查主流程。
 */
async function readOptionalSnapshotStats(
  assembly: SidecarAssembly,
  canonicalRoot: string,
): Promise<ChecksSnapshotStats | undefined> {
  if (typeof assembly.snapshotOps?.handleSnapshotStoreStats !== 'function') {
    return undefined
  }
  try {
    const raw = (await assembly.snapshotOps.handleSnapshotStoreStats({
      cwd: canonicalRoot,
    })) as Record<string, unknown> | null
    if (!isPlainObject(raw) || raw.ok === false) return undefined

    const stats: ChecksSnapshotStats = {}
    if (typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) && raw.bytes >= 0) {
      stats.bytes = Math.floor(raw.bytes)
    }
    const rowCount = typeof raw.rows === 'number' ? raw.rows : raw.issueRows
    if (typeof rowCount === 'number' && Number.isFinite(rowCount) && rowCount >= 0) {
      stats.issueRows = Math.floor(rowCount)
    }
    if (raw.mode === 'writable' || raw.mode === 'readonly') {
      stats.mode = raw.mode
    }
    if (typeof raw.storageKind === 'string' && raw.storageKind.trim() && raw.storageKind !== 'unknown') {
      stats.storageKind = raw.storageKind.trim()
    }
    return Object.keys(stats).length > 0 ? stats : undefined
  } catch {
    return undefined
  }
}

export function createChecksSkillsService(assembly: SidecarAssembly): ChecksSkillsService {
  async function evaluateChecks(
    req: ChecksRequest,
    isUserRun: boolean,
  ): Promise<ApiResult<ChecksData>> {
    if (!isPlainObject(req)) {
      return apiErr('invalid_input', '请求体必须是 JSON 对象')
    }
    const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
    if (!cwdRes.ok) return cwdRes.err

    try {
      const reply = await assembly.checks.handleChain({
        cwd: cwdRes.canonicalRoot,
        lang: req.lang === 'en' ? 'en' : 'zh',
        force: isUserRun ? req.force !== false : req.force === true,
        ...(isUserRun ? { trigger: 'user-recheck' } : {}),
      }) as Record<string, unknown> | null

      if (!reply || reply.ok !== true) {
        return mapHostErrorToApiErr(reply, '环境检查执行失败')
      }

      const checksData = mapChainReplyToChecksData(cwdRes.canonicalRoot, reply)
      const snapshotStats = await readOptionalSnapshotStats(assembly, cwdRes.canonicalRoot)
      return apiOk(snapshotStats ? { ...checksData, snapshotStats } : checksData)
    } catch (err) {
      return safeUnexpectedError(err, '环境检查执行失败')
    }
  }

  return {
    async listChecks(req: ChecksRequest): Promise<ApiResult<ChecksData>> {
      return evaluateChecks(req, false)
    },

    async runChecks(req: ChecksRequest): Promise<ApiResult<ChecksData>> {
      return evaluateChecks(req, true)
    },

    async listSkills(req: SkillsListRequest): Promise<ApiResult<SkillsListData>> {
      if (req !== undefined && !isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }

      let scopedCwd: string | undefined
      if (typeof req?.cwd === 'string' && req.cwd.trim().length > 0) {
        const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdRes.ok) return cwdRes.err
        scopedCwd = cwdRes.canonicalRoot
      }

      try {
        const names = await assembly.skills.getMattSkillProbeNames()
        const skills = await Promise.all(
          names.map(async (name) => {
            const located = await assembly.skills.locate(
              name,
              scopedCwd ? { cwd: scopedCwd } : undefined,
            )
            if (located !== null) {
              return {
                name,
                installed: true,
                source: located.source,
                path: located.path,
              }
            }
            const docRes = await assembly.skills.readDoc({ name }).catch(() => null)
            if (docRes && docRes.ok === true) {
              return {
                name,
                installed: true,
                source: 'plugin-bundled' as const,
                path: typeof docRes.path === 'string' ? docRes.path : null,
              }
            }
            return {
              name,
              installed: false,
              source: null,
              path: null,
            }
          }),
        )
        return apiOk({ skills })
      } catch (err) {
        return safeUnexpectedError(err, '列举技能列表失败')
      }
    },

    async readSkillDoc(req: SkillsReadDocRequest): Promise<ApiResult<SkillsReadDocData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }

      const nameCheck = validateSafeSegment(req.skillName, 'skillName')
      if (!nameCheck.ok) return nameCheck.err
      const skillName = nameCheck.value
      if (!/^[a-zA-Z0-9_-]+$/.test(skillName)) {
        return apiErr('invalid_input', '非法 skillName：仅允许字母、数字、连字符和下划线')
      }

      let scopedCwd: string | undefined
      if (typeof req.cwd === 'string' && req.cwd.trim().length > 0) {
        const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdRes.ok) return cwdRes.err
        scopedCwd = cwdRes.canonicalRoot
      }

      const lang = req.lang === 'en' || req.lang === 'zh' || req.lang === 'both' ? req.lang : 'both'

      try {
        let enText: string | undefined
        let zhText: string | undefined
        let docPath: string | undefined
        let docPathZh: string | undefined

        // 当指定工作区且工作区覆盖目录存在对应技能时，优先读取工作区覆盖版本
        if (scopedCwd) {
          const located = await assembly.skills.locate(skillName, { cwd: scopedCwd })
          if (
            located
            && (located.source === 'workspace-agents' || located.source === 'workspace-agent')
            && isExistingDirSync(located.dir)
          ) {
            const insideCheck = assertPathInsideRoot(scopedCwd, located.path)
            if (insideCheck.ok) {
              try {
                const raw = await fsp.readFile(insideCheck.resolved, 'utf8')
                const body = stripYamlFrontmatter(raw).trim()
                if (body) {
                  enText = body
                  docPath = insideCheck.resolved
                }
              } catch {
                // 工作区覆盖读取失败时回落随包原文
              }
            }
          }
        }

        const docRes = await assembly.skills.readDoc({ name: skillName })
        if (docRes && docRes.ok === true) {
          if (!enText && typeof docRes.md === 'string' && docRes.md.trim()) {
            enText = docRes.md
          }
          if (!docPath && typeof docRes.path === 'string' && docRes.path.trim()) {
            docPath = docRes.path
          }
          if (typeof docRes.mdZh === 'string' && docRes.mdZh.trim()) {
            zhText = docRes.mdZh
          }
          if (typeof docRes.pathZh === 'string' && docRes.pathZh.trim()) {
            docPathZh = docRes.pathZh.trim()
          }
        } else if (!enText) {
          // 兜底经端口定位读取插件或用户全局技能目录
          const located = await assembly.skills.locate(
            skillName,
            scopedCwd ? { cwd: scopedCwd } : undefined,
          )
          if (located && path.basename(located.path) === 'SKILL.md') {
            try {
              const raw = await fsp.readFile(located.path, 'utf8')
              const body = stripYamlFrontmatter(raw).trim()
              if (body) {
                enText = body
                docPath = located.path
              }
            } catch {
              // 忽略读失败
            }
          }
        }

        // 若宿主 readDoc 已读到中文译文但未返回 pathZh，则校验插件随包 skills-zh 目录并补齐中文路径
        if (!docPathZh && zhText) {
          const pluginRoot = assembly.ports?.env?.pluginRoot
          if (typeof pluginRoot === 'string' && pluginRoot.trim()) {
            const zhRoot = path.join(pluginRoot, 'skills-zh')
            const candidateZhPath = path.join(zhRoot, skillName, 'SKILL.md')
            const zhInsideCheck = assertPathInsideRoot(zhRoot, candidateZhPath)
            if (zhInsideCheck.ok) {
              try {
                const stat = await fsp.stat(zhInsideCheck.resolved)
                if (stat.isFile()) {
                  docPathZh = zhInsideCheck.resolved
                }
              } catch {
                // 中文译文文件不存在或不可读时保持未设置
              }
            }
          }
        }

        if (!enText && !zhText) {
          return apiErr('workspace_not_found', `未找到技能文档：${skillName}`)
        }

        const result: SkillsReadDocData = { skillName }
        if (lang === 'en') {
          if (enText) result.en = enText
          if (docPath) result.path = docPath
        } else if (lang === 'zh') {
          if (zhText) result.zh = zhText
          else if (enText) result.en = enText
          if (docPath) result.path = docPath
          if (docPathZh) result.pathZh = docPathZh
        } else {
          if (enText) result.en = enText
          if (zhText) result.zh = zhText
          if (docPath) result.path = docPath
          if (docPathZh) result.pathZh = docPathZh
        }
        return apiOk(result)
      } catch (err) {
        return safeUnexpectedError(err, '读取双语技能文档失败')
      }
    },
  }
}
