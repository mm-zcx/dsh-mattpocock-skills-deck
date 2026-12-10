/**
 * src/tracker/rooms/gitea/project/init-project.ts —— Gitea 房「开仓发布」：在 Gitea 新建仓库并推送当前工作区。
 *
 * 执行链路：
 *   0. 校验仓库名与可选组织名格式（不合法直接按 `PARSE` + `INPUT_REFUSED` 拒绝，不改工作区）；
 *   1. 前置检查：`ctx.platform.resolveExecutable('git')` 检查 git 可用性，
 *      `requestCurrentUser` 验证 `tea` 登录状态并拿到当前登录用户名；
 *   2. 本地初始化：按需执行 `git init`、`git add .`、`git commit -m "initial commit" --allow-empty`
 *      （若本机未配置 git user.name / user.email，仅在当前仓库补设局部身份后重试）；
 *   3. 创建远端仓库：根据输入中是否指定组织（`org` / `owner` / `namespace`，且不等于当前登录用户）
 *      分别调用 `requestCreateOrgRepo` 或 `requestCreateUserRepo`（带 `private` 与 `auto_init: false`）；
 *   4. 解析 `clone_url` / `html_url` / `full_name`，调用 `learnGiteaOrigin` 记住实例网页 origin；
 *   5. 经 `ctx.exec('git', ...)` 配置 `origin`（已有则 `set-url`，无则 `add`）并执行 `git push -u origin HEAD`。
 *
 * 安全红线：绝不读取或写入 `~/.config/tea/config.yml` 中的明文令牌，也不在 remote URL 中拼接凭证。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { OpContext, RepoHandle } from '../../../contract/contexts.js'
import type { RepositoryRef } from '../../../contract/entities.js'
import type { InitProjectInput } from '../../../contract/inputs.js'
import { TRACKER_ERROR_STAGE, type OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { normalizeActor } from '../model/normalize.js'
import { learnGiteaOrigin, looksLikeRepoPath, parseGiteaRepo } from '../repo/identity.js'
import { requestCreateOrgRepo, requestCreateUserRepo, requestCurrentUser } from '../requests.js'
import {
  GIT_COMMIT_TIMEOUT_MS,
  GIT_PROBE_TIMEOUT_MS,
  GIT_PUSH_TIMEOUT_MS,
  OUTBOUND_READ_TIMEOUT_MS,
  OUTBOUND_WRITE_TIMEOUT_MS,
  PER_OP_TIMEOUT_MS,
} from '../../../../shared/time-config/src/values.js'

interface ProcResult {
  code: number
  stdout: string
  stderr: string
}

type ExtendedInitInput = InitProjectInput & {
  org?: unknown
  owner?: unknown
  namespace?: unknown
  description?: unknown
}

function errText(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'message' in (err as Record<string, unknown>)) {
    const m = (err as Record<string, unknown>)['message']
    if (typeof m === 'string' && m) return m
  }
  return String(err)
}

function parseJsonObject(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

function toProc(raw: unknown): ProcResult {
  const bag = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const stdout =
    typeof bag['stdout'] === 'string'
      ? bag['stdout']
      : typeof bag['text'] === 'string'
        ? bag['text']
        : typeof bag['out'] === 'string'
          ? bag['out']
          : ''
  const stderr =
    typeof bag['stderr'] === 'string' ? bag['stderr'] : typeof bag['error'] === 'string' ? bag['error'] : ''
  const code =
    typeof bag['code'] === 'number' ? bag['code'] : typeof bag['ok'] === 'boolean' ? (bag['ok'] ? 0 : 1) : 0
  return { code, stdout, stderr }
}

function extractOrgName(input: ExtendedInitInput | null | undefined): string {
  if (!input || typeof input !== 'object') return ''
  for (const field of [input.org, input.owner, input.namespace]) {
    if (typeof field === 'string' && field.trim()) return field.trim()
  }
  return ''
}

/**
 * 初始化当前工作区并发布到新建 Gitea 仓库（契约操作 `initProject`）。
 *
 * @param handle 工作区识别句柄（主要读取 `cwd`）
 * @param input 建仓输入（必填 `name`，可选 `visibility`，扩展支持 `org` / `owner` / `namespace` 指定组织）
 * @param ctx 调用上下文（git 经 `platform.resolveExecutable('git')` + `exec('git', ...)`，REST 走 `requests.ts`）
 */
export async function initProject(
  handle: RepoHandle,
  input: InitProjectInput,
  ctx: OpContext,
): Promise<OpResult<RepositoryRef>> {
  const cwd = (handle && typeof handle.cwd === 'string' && handle.cwd) || (ctx && ctx.cwd) || ''
  const extInput = (input || {}) as ExtendedInitInput
  const name = typeof extInput.name === 'string' ? extInput.name.trim() : ''

  if (!name) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'initProject: 仓库名不能为空', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.length > 100) {
    return fail(
      ERROR_KIND.PARSE as ErrorKind,
      'initProject: 仓库名只支持字母、数字、点、下划线、连字符，最长 100 个字符',
      String(extInput.name),
      TRACKER_ERROR_STAGE.INPUT_REFUSED,
    )
  }

  const orgInput = extractOrgName(extInput)
  if (orgInput && (!/^[A-Za-z0-9._-]+$/.test(orgInput) || orgInput.length > 100)) {
    return fail(
      ERROR_KIND.PARSE as ErrorKind,
      'initProject: 组织名只支持字母、数字、点、下划线、连字符，最长 100 个字符',
      orgInput,
      TRACKER_ERROR_STAGE.INPUT_REFUSED,
    )
  }

  const visibility = extInput.visibility === 'public' ? 'public' : 'private'
  const description = typeof extInput.description === 'string' ? extInput.description.trim() : ''

  const platform = ctx && ctx.platform ? ctx.platform : null
  const execFn =
    ctx && typeof ctx.exec === 'function'
      ? ctx.exec.bind(ctx)
      : platform && typeof platform.exec === 'function'
        ? platform.exec.bind(platform)
        : null

  // ── 1）前置检查：git 可执行文件与 tea 登录态（不动工作区） ──────────────────────
  if (!platform || typeof platform.resolveExecutable !== 'function') {
    return fail(ERROR_KIND.ENV as ErrorKind, 'initProject: 平台能力不可用，无法解析 git 可执行文件', '')
  }
  let gitExe: string | null = null
  try {
    gitExe = await platform.resolveExecutable('git')
  } catch {
    gitExe = null
  }
  if (!gitExe) {
    return fail(
      ERROR_KIND.ENV as ErrorKind,
      'initProject: 未找到 git（开仓发布要先在当前工作区建一个本地仓库，请先安装 https://git-scm.com/）',
      '',
    )
  }
  if (!execFn) {
    return fail(ERROR_KIND.ENV as ErrorKind, 'initProject: 执行器不可用，无法运行 git 命令', '')
  }

  const apiCtx: OpContext = cwd && ctx?.cwd !== cwd ? Object.assign({}, ctx, { cwd }) : ctx

  async function git(args: string[], timeout: number): Promise<ProcResult> {
    try {
      const res = await execFn!('git', args, {
        cwd: cwd || undefined,
        signal: ctx?.signal || undefined,
        timeout,
      })
      return toProc(res)
    } catch (e: unknown) {
      return { code: -1, stdout: '', stderr: errText(e) }
    }
  }

  const userRes = await requestCurrentUser(apiCtx, OUTBOUND_READ_TIMEOUT_MS)
  if (userRes.code !== 0) {
    return failGitea(
      userRes,
      userRes.stderr || userRes.stdout || 'initProject: tea 未返回当前登录用户，请先运行 tea login add',
      userRes,
      apiCtx,
    )
  }
  const meBag = parseJsonObject(userRes.stdout)
  const actor = normalizeActor(meBag)
  const login = actor ? actor.login : ''
  if (!login) {
    return fail(
      ERROR_KIND.PARSE as ErrorKind,
      'initProject: tea 登录人回包缺少 login / username，无法确定归属账号',
      userRes.stdout,
    )
  }

  // ── 2）本地 git 初始化与提交 ──────────────────────────────────────────────────
  const probe = await git(['rev-parse', '--is-inside-work-tree'], GIT_PROBE_TIMEOUT_MS)
  if (probe.code !== 0) {
    const initRes = await git(['init'], OUTBOUND_WRITE_TIMEOUT_MS)
    if (initRes.code !== 0) {
      return failGitea(initRes, 'initProject: git init 执行失败', initRes, apiCtx)
    }
  }

  const addRes = await git(['add', '.'], OUTBOUND_WRITE_TIMEOUT_MS)
  if (addRes.code !== 0) {
    return failGitea(addRes, 'initProject: git add 执行失败', addRes, apiCtx)
  }

  let commitRes = await git(['commit', '-m', 'initial commit', '--allow-empty'], GIT_COMMIT_TIMEOUT_MS)
  if (commitRes.code !== 0) {
    const low = (commitRes.stderr + '\n' + commitRes.stdout).toLowerCase()
    if (/please tell me who you are|user\.name|user\.email|author identity unknown|unable to auto-detect email/.test(low)) {
      // 仅在当前仓库写入局部身份，绝不改写用户全局 git 配置。
      await git(['config', 'user.email', 'dsh@local'], GIT_PROBE_TIMEOUT_MS)
      await git(['config', 'user.name', 'DSH User'], GIT_PROBE_TIMEOUT_MS)
      commitRes = await git(['commit', '-m', 'initial commit', '--allow-empty'], GIT_COMMIT_TIMEOUT_MS)
    }
    if (commitRes.code !== 0) {
      return failGitea(commitRes, 'initProject: git commit 执行失败', commitRes, apiCtx)
    }
  }

  // ── 3）在个人或组织名下创建远端 Gitea 仓库 ──────────────────────────────────────
  const targetOrg = orgInput && orgInput.toLowerCase() !== login.toLowerCase() ? orgInput : ''
  const createBody: Record<string, unknown> = {
    name,
    private: visibility !== 'public',
    auto_init: false,
  }
  if (description) createBody['description'] = description

  const createRes = targetOrg
    ? await requestCreateOrgRepo(apiCtx, targetOrg, createBody, PER_OP_TIMEOUT_MS)
    : await requestCreateUserRepo(apiCtx, createBody, PER_OP_TIMEOUT_MS)

  if (createRes.code !== 0) {
    return failGitea(
      createRes,
      createRes.stderr || createRes.stdout || 'initProject: 创建远端 Gitea 仓库失败',
      createRes,
      apiCtx,
    )
  }

  const createdBag = parseJsonObject(createRes.stdout)
  if (!createdBag) {
    return fail(
      ERROR_KIND.PARSE as ErrorKind,
      'initProject: 远端仓库已创建，但回包不是合法 JSON 对象，已停下且未配置 remote',
      createRes.stdout,
    )
  }

  const cloneUrl = typeof createdBag['clone_url'] === 'string' ? createdBag['clone_url'].trim() : ''
  const htmlUrl = typeof createdBag['html_url'] === 'string' ? createdBag['html_url'].trim() : ''
  const fullName = typeof createdBag['full_name'] === 'string' ? createdBag['full_name'].trim() : ''

  if (!cloneUrl && !htmlUrl) {
    return fail(
      ERROR_KIND.PARSE as ErrorKind,
      'initProject: 远端仓库已创建，但回包缺少 clone_url 与 html_url，无法配置 origin',
      createRes.stdout,
    )
  }

  // 记住实例网页 origin，后续同步定位方法 `describe` / `issueAddress` 可立即产出正确链接。
  learnGiteaOrigin(cwd, htmlUrl || cloneUrl)

  const remoteUrl = cloneUrl || htmlUrl.replace(/\.git$/i, '').replace(/\/+$/, '') + '.git'
  const repoUrl = (htmlUrl || cloneUrl).replace(/\.git$/i, '').replace(/\/+$/, '')
  const parsedFromUrl = parseGiteaRepo(htmlUrl || cloneUrl)
  const derivedFromUrl = parsedFromUrl ? `${parsedFromUrl.owner}/${parsedFromUrl.name}` : ''
  const fallbackRefId = `${targetOrg || login}/${name}`
  const refId = looksLikeRepoPath(fullName)
    ? fullName
    : looksLikeRepoPath(derivedFromUrl)
      ? derivedFromUrl
      : fallbackRefId

  // ── 4）配置 origin 并推送当前分支 ──────────────────────────────────────────────
  const hasOrigin = (await git(['remote', 'get-url', 'origin'], GIT_PROBE_TIMEOUT_MS)).code === 0
  const wireRes = hasOrigin
    ? await git(['remote', 'set-url', 'origin', remoteUrl], GIT_PROBE_TIMEOUT_MS)
    : await git(['remote', 'add', 'origin', remoteUrl], GIT_PROBE_TIMEOUT_MS)
  if (wireRes.code !== 0) {
    return failGitea(
      wireRes,
      `initProject: 远端仓库已建好，但配置 origin 失败（${hasOrigin ? 'git remote set-url' : 'git remote add'}），本地提交仍在`,
      wireRes,
      apiCtx,
    )
  }

  const pushRes = await git(['push', '-u', 'origin', 'HEAD'], GIT_PUSH_TIMEOUT_MS)
  if (pushRes.code !== 0) {
    return failGitea(
      pushRes,
      'initProject: 远端仓库已建好，但 git push 没推上去，本地提交仍在，修好后重推即可',
      pushRes,
      apiCtx,
    )
  }

  return {
    ok: true,
    data: { backend: 'gitea', refId, name: refId, url: repoUrl },
  }
}

export default initProject
