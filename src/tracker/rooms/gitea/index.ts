/**
 * src/tracker/rooms/gitea/index.ts —— Gitea 后端适配器房间入口（基于官方 `tea` CLI）。
 *
 * 严格遵循房间物理隔离（仅引用 `./`、`../../contract/`、`../../kernel/` 与 `../../../shared/`）
 * 与能力诚实口径：成员集合由 `GITEA_CAPABILITY_REGISTER` 单源派生，26 条真实能力 + `id: 'gitea'`，
 * `ensureLabelColorsFile` 按设计由注册表补 `unsupported` 桩。
 */

import type { Tracker } from '../../contract/operations.js'
import type { BackendModule, RoomCheckEntry } from '../../contract/backend-module.js'
import type { BackendId } from '../../contract/identity.js'
import type { RepositoryRef } from '../../contract/entities.js'
import type { BackendContext, OpContext, RepoHandle } from '../../contract/contexts.js'
import type { PartiallyProvidedCapability, ProvidedCapability } from '../../contract/capability-answer.js'
import { remoteUrlsOfGitConfig } from '../../kernel/git-remote.js'
import { normalizeTrackerText, parseIssueTracker } from '../../kernel/issue-tracker-declaration.js'
import { GIT_PROBE_TIMEOUT_MS } from '../../../shared/time-config/src/values.js'
import { attachTeaOpUsage, extractHostFromUrl, listTeaLogins } from './client.js'
import { teaPreflight } from './preflight.js'
import { readGiteaBudget } from './budget.js'
import {
  listIssues,
  getIssue,
  createIssue,
  closeIssue,
  reopenIssue,
  updateIssue,
  counts,
  listPage,
  listMaps,
  listSubIssues,
} from './issues/index.js'
import { addComment } from './comments/write.js'
import { listLabels } from './labels/list.js'
import { setLabels } from './labels/assign.js'
import { setLabelColors } from './labels/colors.js'
import { getDependencies } from './graph/read.js'
import { setBlockedBy } from './graph/write.js'
import { setParent, setAssignees } from './graph/membership.js'
import { getRepoKey, giteaOriginOf, learnGiteaOrigin } from './repo/identity.js'
import { getCurrentUser } from './repo/current-user.js'
import { getRepoPermissions } from './repo/permissions.js'
import { initProject } from './project/init-project.js'
import { emitReadDegraded } from './support/read-log.js'
import type { GITEA_CAPABILITY_REGISTER } from './support/capability-register.js'
import {
  DEFAULT_GITEA_WEB_ORIGIN,
  issueAddress,
  repoSearchAddress,
  issueRefPattern,
  links,
} from './room/links.js'
import { prompts } from './room/prompts.js'
import { fixes } from './room/fixes.js'

export { issueAddress, repoSearchAddress, issueRefPattern, links, prompts, fixes }

/** Gitea 工厂实际交出的成员键集合：由登记表真提供/部分提供能力 + 身份字段 `id` 派生。 */
export type GiteaBackendMembers =
  | 'id'
  | (ProvidedCapability<typeof GITEA_CAPABILITY_REGISTER> | PartiallyProvidedCapability<typeof GITEA_CAPABILITY_REGISTER>)

/** 编译期字面量形状约束：缺一项或多一项均在 `tsc` 阶段报错。 */
export type GiteaBackendShape = { [K in GiteaBackendMembers]: Tracker[K] }

type MarkerFs = OpContext['fs']

const openRepository: 'url' | 'folder' = 'url'

const GITEA_CHECKS: readonly RoomCheckEntry[] = Object.freeze([
  {
    id: 'tea:installed',
    label: 'Gitea CLI (tea) 已安装',
    scope: 'backend',
    backends: ['gitea'],
    check: { kind: 'primitive', primitive: 'commandExists', command: 'tea' },
    origin: 'rooms/gitea/preflight.ts:1',
  },
  {
    id: 'tea:authed',
    label: 'tea 已登录',
    scope: 'backend',
    backends: ['gitea'],
    check: { kind: 'preflight', id: 'teaAuth' },
    origin: 'rooms/gitea/preflight.ts:2',
  },
  {
    id: 'tea:repoAccess',
    label: 'Gitea 仓库可达',
    scope: 'backend',
    backends: ['gitea'],
    check: { kind: 'backend', id: 'repoAccess', backendId: 'gitea' },
    origin: 'rooms/gitea/preflight.ts:3',
  },
])

function readTeaHostEnv(): { host: string; hostPort: string } | null {
  const raw = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env?.TEA_HOST
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return extractHostFromUrl(trimmed) || extractHostFromUrl(`https://${trimmed}`)
}

type MarkerReadResult =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error' }

/** 区分文件不存在（正常探测缺席）与权限/IO 等真实读错，避免无仓库标记时刷出噪音告警。 */
function isFileMissingError(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const bag = err as { code?: unknown; cause?: { code?: unknown }; message?: unknown }
    const code = typeof bag.code === 'string' ? bag.code : ''
    const causeCode = bag.cause && typeof bag.cause.code === 'string' ? bag.cause.code : ''
    if (code === 'ENOENT' || code === 'FS_NOT_FOUND' || causeCode === 'ENOENT' || causeCode === 'FS_NOT_FOUND') {
      return true
    }
    const msg = typeof bag.message === 'string' ? bag.message : ''
    return /\bENOENT\b|\bFS_NOT_FOUND\b/i.test(msg)
  }
  return typeof err === 'string' && /\bENOENT\b|\bFS_NOT_FOUND\b/i.test(err)
}

async function readWorkspaceFile(fs: MarkerFs, cwd: string, rel: string): Promise<MarkerReadResult> {
  try {
    const target = await fs.resolve(rel, { cwd })
    const text = await fs.readText(target)
    return typeof text === 'string' ? { kind: 'ok', text } : { kind: 'missing' }
  } catch (err) {
    return isFileMissingError(err) ? { kind: 'missing' } : { kind: 'error' }
  }
}

function hostMatches(
  candidate: { host: string; hostPort: string },
  target: { host: string; hostPort: string },
): boolean {
  return candidate.hostPort === target.hostPort || candidate.host === target.host
}

/**
 * 核对一组远端 URL 是否指向官方或自建 Gitea 实例；命中时顺手记录网页端 origin。
 */
async function matchRemoteUrls(
  urls: readonly string[],
  cwd: string,
  ctx: OpContext | null | undefined,
  startedAt: number,
): Promise<boolean> {
  if (urls.length === 0) return false
  const teaEnvHost = readTeaHostEnv()

  // 先用零出站成本的主机特征与 TEA_HOST 环境变量判定，命中即返回，避免不必要的子进程调用。
  for (const url of urls) {
    const parsed = extractHostFromUrl(url)
    if (!parsed) continue
    if (parsed.host.includes('gitea') || (teaEnvHost && hostMatches(parsed, teaEnvHost))) {
      learnGiteaOrigin(cwd, url)
      return true
    }
  }

  let logins = [] as Awaited<ReturnType<typeof listTeaLogins>>
  try {
    const loginCtx = ctx && ctx.cwd ? ctx : Object.assign({}, ctx || {}, { cwd })
    logins = await listTeaLogins(loginCtx)
  } catch {
    emitReadDegraded(ctx, 'matches', 'matches:tea-logins', Date.now() - startedAt)
    return false
  }
  if (logins.length === 0) return false

  for (const url of urls) {
    const parsed = extractHostFromUrl(url)
    if (!parsed) continue
    if (logins.some((entry) => hostMatches(parsed, entry))) {
      learnGiteaOrigin(cwd, url)
      return true
    }
  }
  return false
}

/**
 * 启发式识别当前工作区是否为 Gitea 仓库（含自建内网实例）。
 *
 * 判定顺序：
 *   1. `handle.refId` 含 `gitea`；
 *   2. `docs/agents/issue-tracker.md` 显式高置信声明为 `gitea`；
 *   3. `.git/config` 远端 URL 主机含 `gitea`、命中 `listTeaLogins(ctx)` 或 `TEA_HOST`；
 *   4. 兜底执行 `git remote get-url origin` 按第 3 条复核。
 */
export async function matches(
  handle: RepoHandle | null | undefined,
  ctx: OpContext | null | undefined,
): Promise<boolean> {
  const startedAt = Date.now()
  try {
    if (!handle || typeof handle !== 'object') return false
    if (typeof handle.refId === 'string' && /gitea/i.test(handle.refId)) return true

    const cwd = (typeof handle.cwd === 'string' && handle.cwd) || (ctx && typeof ctx.cwd === 'string' ? ctx.cwd : '')
    if (!cwd) return false

    const platform = ctx && ctx.platform
    const fs = (ctx && ctx.fs) || (platform && platform.fs)
    const canRead =
      !!fs &&
      typeof (fs as { resolve?: unknown }).resolve === 'function' &&
      typeof (fs as { readText?: unknown }).readText === 'function'

    if (!canRead) {
      emitReadDegraded(ctx, 'matches', 'matches:fs-unavailable', Date.now() - startedAt)
    } else {
      const doc = await readWorkspaceFile(fs, cwd, 'docs/agents/issue-tracker.md')
      if (doc.kind === 'error') {
        emitReadDegraded(ctx, 'matches', 'matches:tracker-doc', Date.now() - startedAt)
      } else if (doc.kind === 'ok') {
        const parsed = parseIssueTracker(normalizeTrackerText(doc.text))
        if (parsed && parsed.confidence === 'high' && parsed.explicitBackendId === 'gitea') return true
      }

      const cfg = await readWorkspaceFile(fs, cwd, '.git/config')
      if (cfg.kind === 'error') {
        emitReadDegraded(ctx, 'matches', 'matches:git-config', Date.now() - startedAt)
      } else if (cfg.kind === 'ok' && (await matchRemoteUrls(remoteUrlsOfGitConfig(cfg.text), cwd, ctx, startedAt))) {
        return true
      }
    }

    const execFn = (ctx && ctx.exec) || (platform && platform.exec)
    if (typeof execFn === 'function') {
      const res = await execFn('git', ['remote', 'get-url', 'origin'], {
        cwd,
        timeout: GIT_PROBE_TIMEOUT_MS,
      })
      const bag = res as unknown as Record<string, unknown> | null | undefined
      const rawOut = bag ? String(bag['stdout'] ?? bag['text'] ?? bag['out'] ?? '') : ''
      const firstLine = rawOut.trim().split(/\r?\n/)[0]?.trim() || ''
      if (firstLine && (await matchRemoteUrls([firstLine], cwd, ctx, startedAt))) return true
    }

    return false
  } catch {
    emitReadDegraded(ctx, 'matches', 'matches:unknown', Date.now() - startedAt)
    return false
  }
}

/**
 * 产出 Gitea 仓库身份引用；优先采用调用方提供的 `host` 或已学到的自建实例 origin。
 */
export function describe(
  handle: RepoHandle | Partial<RepositoryRef> | null | undefined,
  backendId: BackendId = 'gitea',
): RepositoryRef {
  const rawRef = handle && typeof handle.refId === 'string' && handle.refId ? String(handle.refId).trim() : ''
  const maybeCwd = (handle as RepoHandle | null | undefined)?.cwd
  const cwd = typeof maybeCwd === 'string' ? String(maybeCwd) : ''
  const declaredHost =
    handle && typeof (handle as Partial<RepositoryRef>).host === 'string'
      ? String((handle as Partial<RepositoryRef>).host).trim().replace(/\/+$/, '')
      : ''
  const learnedHost = !declaredHost && cwd ? giteaOriginOf(cwd) : ''
  const host = declaredHost || learnedHost
  const name = rawRef || (cwd ? cwd.split(/[\\/]/).pop() || cwd : backendId) || backendId
  const url = rawRef && rawRef.includes('/') ? `${host || DEFAULT_GITEA_WEB_ORIGIN}/${rawRef}` : ''
  const ref: RepositoryRef = { backend: backendId, refId: rawRef, name, url }
  if (host && host !== DEFAULT_GITEA_WEB_ORIGIN) ref.host = host
  return ref
}

/**
 * 创建 Gitea 后端适配器实例，并通过 `attachTeaOpUsage` 统一挂载请求用量统计。
 */
export function createGiteaBackend(ctx: BackendContext) {
  const backend = {
    id: 'gitea',
    describe: (handle) => describe(handle, 'gitea'),
    issueAddress: (ref, key) => issueAddress(ref, key),
    getRepoKey: (cwd, opCtx) => getRepoKey(cwd, opCtx || ctx),
    preflight: (handle, opCtx) => teaPreflight(handle, opCtx || ctx),
    list: (repo, filter, opCtx) => listIssues(ctx, repo, filter, opCtx || ctx),
    get: (repo, key, opts, opCtx) => getIssue(ctx, repo, key, opts, opCtx || ctx),
    getDependencies: (repo, key, opts, opCtx) => getDependencies(repo, key, opts, opCtx || ctx),
    create: (repo, input, opCtx) => createIssue(ctx, repo, input, opCtx || ctx),
    close: (repo, key, opts, opCtx) => closeIssue(ctx, repo, key, opts, opCtx || ctx),
    reopen: (repo, key, opCtx) => reopenIssue(ctx, repo, key, opCtx || ctx),
    comment: (repo, key, body, opCtx) => addComment(ctx, repo, key, body, opCtx || ctx),
    update: (repo, key, patch, opCtx) => updateIssue(ctx, repo, key, patch, opCtx || ctx),
    setLabels: (repo, key, labels, opts, opCtx) => setLabels(repo, key, labels, opts, opCtx || ctx),
    setAssignees: (repo, key, assignees, opts, opCtx) => setAssignees(repo, key, assignees, opts, opCtx || ctx),
    setParent: (repo, key, parentKey, opts, opCtx) => setParent(repo, key, parentKey, opts, opCtx || ctx),
    setBlockedBy: (repo, key, blockers, opts, opCtx) => setBlockedBy(repo, key, blockers, opts, opCtx || ctx),
    counts: (repo, filter, opCtx) => counts(repo, filter, opCtx || ctx),
    listPage: (repo, filter, opts, opCtx) => listPage(repo, filter, opts, opCtx || ctx),
    listLabels: (repo, opCtx) => listLabels(repo, opCtx || ctx),
    setLabelColors: (repo, changes, opCtx) => setLabelColors(repo, changes, opCtx || ctx),
    getCurrentUser: (repo, opCtx) => getCurrentUser(repo, opCtx || ctx),
    getRepoPermissions: (repo, opCtx) => getRepoPermissions(repo, opCtx || ctx),
    listSubIssues: (repo, mapKey, opts, opCtx) => listSubIssues(repo, mapKey, opts, opCtx || ctx),
    initProject: (handle, input, opCtx) => initProject(handle, input, opCtx || ctx),
    listMaps: (repo, opCtx) => listMaps(repo, opCtx || ctx),
    readBudget: (opCtx) => readGiteaBudget(opCtx || ctx),
  } satisfies GiteaBackendShape
  return attachTeaOpUsage(backend)
}

/** Gitea 后端模块定义（供注册表装配）。 */
export const giteaModule = {
  id: 'gitea',
  label: 'Gitea',
  presentation: {
    color: '#609926',
    darkColor: '#84cc16',
    bg: 'light-dark(rgba(96,153,38,0.12), rgba(132,204,22,0.16))',
    border: 'light-dark(rgba(96,153,38,0.35), rgba(132,204,22,0.35))',
  },
  setupPrompt: {
    trackerLine: 'setup.gitea.trackerLine',
    trackerChoice: 'setup.gitea.trackerChoice',
    backendNote: 'setup.gitea.backendNote',
    labelReqs: 'setup.gitea.labelReqs',
  },
  capabilities: { labelsGuide: true, repoCreateChain: true, pullRequests: false },
  openRepository,
  openIssue: 'url',
  openContainer: 'url',
  budget: {
    kind: 'requests-only',
    countsRequests: true,
    countsPoints: false,
    independentBuckets: false,
  },
  checks: GITEA_CHECKS,
  fixes,
  prompts,
  links,
  describe,
  issueAddress,
  repoSearchAddress,
  issueRefPattern,
  matches,
  create: createGiteaBackend,
} satisfies BackendModule

export default createGiteaBackend
