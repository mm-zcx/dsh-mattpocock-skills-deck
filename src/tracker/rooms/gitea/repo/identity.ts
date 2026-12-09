/**
 * src/tracker/rooms/gitea/repo/identity.ts —— Gitea 房仓库坐标识别与网页端 origin 记忆。
 *
 * 三层兜底顺序与 GitHub/GitLab 房对齐：
 *   第 1 层：`git -C <cwd> remote get-url origin`；
 *   第 2 层：直读工作区 `.git/config` 的 `origin`（无则取首个 remote）url；
 *   第 3 层：调用 `tea repos --output json` 或根据当前目录兜底识别。
 *
 * 自建实例支持：认出远端 URL 时顺手通过 `learnGiteaOrigin(cwd, url)` 记住实例网页 origin
 * （含自定义端口，例如 `http://192.168.2.31` 或 `http://git.company.com:3000`），
 * 供同步纯函数 `describe` / `issueAddress` 拼出正确的浏览器跳转链接。
 */

import type { OpContext } from '../../../contract/contexts.js'
import { teaClient, stripTeaStdoutNoise } from '../client.js'
import { emitRepoTier } from '../support/read-log.js'
import { GIT_PROBE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

/** 认出的 Gitea 仓库两段式坐标。 */
export interface RepoKey {
  owner: string
  name: string
}

/**
 * 从远端 Git URL 解析出 Gitea 两段式 `{ owner, name }`；不合法返回 `null`。
 *
 * 支持 `https://host/owner/repo.git`、`http://192.168.2.31:3000/owner/repo.git`、
 * `git@host:owner/repo.git`、`ssh://git@host:22/owner/repo.git`。
 */
export function parseGiteaRepo(url: unknown): RepoKey | null {
  if (typeof url !== 'string') return null
  const text = url.trim().split(/\r?\n/)[0].trim()
  if (!text) return null

  let host = ''
  let rest = ''

  const withScheme = text.match(/^[a-z][a-z0-9+.-]*:\/\/([^/\s]+)\/(.+)$/i)
  const scpLike = text.match(/^[^\s/@]+@([^/\s:]+):(.+)$/)
  if (withScheme) {
    const rawHostPort = withScheme[1].replace(/^[^@]*@/, '')
    host = rawHostPort.split(':')[0]
    rest = withScheme[2]
  } else if (scpLike) {
    host = scpLike[1]
    rest = scpLike[2]
  } else {
    return null
  }

  if (!host || (host.indexOf('.') < 0 && host !== 'localhost')) return null

  const cleanPath = rest
    .split(/[?#]/)[0]
    .replace(/\.git$/i, '')
    .trim()
  const segs = cleanPath.split('/').filter((s) => s.length > 0)
  // Gitea 仓库固定两段（owner/repo），遇到子路径前缀（如 `/gitea/owner/repo`）取末尾两段。
  if (segs.length < 2) return null

  const name = segs[segs.length - 1]
  const owner = segs[segs.length - 2]
  if (!owner || !name) return null
  return { owner, name }
}

/**
 * 从远端 Git URL 提取 Gitea 网页端 origin（`scheme://host[:port]`）。
 * - `http(s)://host[:port]/...` 保留原始协议与端口（自建内网常走 HTTP 或自定义端口）；
 * - `ssh://` / `git://` / SCP 写法默认按 `https://host` 推断。
 */
export function parseGiteaOrigin(url: unknown): string {
  if (typeof url !== 'string') return ''
  const text = url.trim().split(/\r?\n/)[0].trim()
  if (!text) return ''

  const withScheme = text.match(/^([a-z][a-z0-9+.-]*):\/\/([^/\s]+)(?:\/|$)/i)
  if (withScheme) {
    const scheme = withScheme[1].toLowerCase()
    const hostPort = withScheme[2].replace(/^[^@]*@/, '')
    const host = hostPort.split(':')[0]
    if (!host || (host.indexOf('.') < 0 && host !== 'localhost')) return ''
    if (scheme === 'ssh' || scheme === 'git') return 'https://' + host
    return scheme + '://' + hostPort
  }

  const scpLike = text.match(/^[^\s/@]+@([^/\s:]+):/)
  if (scpLike) {
    const host = scpLike[1]
    if (!host || (host.indexOf('.') < 0 && host !== 'localhost')) return ''
    return 'https://' + host
  }

  return ''
}

const LEARNED_ORIGIN_CAPACITY = 200
const learnedOrigins = new Map<string, string>()

function originCacheKey(cwd: unknown): string {
  if (typeof cwd !== 'string') return ''
  return cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 记住当前工作区对应的自建或官方 Gitea 网页 origin。 */
export function learnGiteaOrigin(cwd: unknown, url: unknown): void {
  const key = originCacheKey(cwd)
  const origin = parseGiteaOrigin(url)
  if (!key || !origin) return
  if (learnedOrigins.has(key)) learnedOrigins.delete(key)
  learnedOrigins.set(key, origin)
  while (learnedOrigins.size > LEARNED_ORIGIN_CAPACITY) {
    const oldest = learnedOrigins.keys().next()
    if (oldest.done) break
    learnedOrigins.delete(oldest.value)
  }
}

/** 读取已记住的工作区网页 origin；未学过返回空串。 */
export function giteaOriginOf(cwd: unknown): string {
  const key = originCacheKey(cwd)
  if (!key) return ''
  return learnedOrigins.get(key) || ''
}

/** 校验 `refId` 是否符合 Gitea 两段式 `owner/repo` 形状（不含空白，恰好两段非空）。 */
export function looksLikeRepoPath(id: string): boolean {
  if (!id || /\s/.test(id)) return false
  const segs = id.split('/')
  if (segs.length !== 2) return false
  return Boolean(segs[0] && segs[1])
}

function parseJsonUnknown(text: unknown): unknown {
  if (typeof text !== 'string') return null
  const t = stripTeaStdoutNoise(text).trim()
  if (!t) return null
  try {
    return JSON.parse(t)
  } catch {
    return null
  }
}

/**
 * 从工作区目录识别 Gitea 仓库坐标（契约定位口 `getRepoKey`）。
 * 识别失败时返回 `null`，绝不抛异常。
 */
export async function getRepoKey(cwd: string, ctx: OpContext): Promise<RepoKey | null> {
  const t0 = Date.now()
  const execCwd = cwd || ''
  const platform = ctx && ctx.platform ? ctx.platform : null
  const fs = (platform && platform.fs) || (ctx && ctx.fs) || null

  // 第 1 层：调用 git remote get-url origin
  try {
    if (platform && typeof platform.resolveExecutable === 'function') {
      const git = await platform.resolveExecutable('git')
      const execFn = (ctx && ctx.exec) || (platform && platform.exec)
      if (git && typeof execFn === 'function') {
        try {
          const r = await execFn('git', ['-C', execCwd, 'remote', 'get-url', 'origin'], {
            cwd: execCwd,
            timeout: GIT_PROBE_TIMEOUT_MS,
          })
          const bag = r as unknown as Record<string, unknown>
          const out = String((bag && (bag['stdout'] || bag['text'])) || '')
          const k = parseGiteaRepo(out)
          if (k) {
            learnGiteaOrigin(execCwd, out)
            emitRepoTier(ctx, 1, true, t0)
            return k
          }
        } catch {
          // 当前目录可能不是 git 仓库或未配置 origin，继续走下一层。
        }
      }
    }
  } catch {
    // 忽略平台探测异常，继续走下一层。
  }

  // 第 2 层：直读 .git/config
  if (fs && typeof fs.resolve === 'function' && typeof fs.readText === 'function') {
    try {
      const target = await fs.resolve('.git/config', { cwd: execCwd })
      const txt = String((await fs.readText(target)) || '')
      const originBlock = txt.match(/\[remote\s+"origin"\][^[]*url\s*=\s*([^\r\n]+)/)
      const anyUrl = txt.match(/url\s*=\s*(.+)/)
      const candidate = originBlock ? originBlock[1] : anyUrl ? anyUrl[1] : ''
      const k = parseGiteaRepo(candidate)
      if (k) {
        learnGiteaOrigin(execCwd, candidate)
        emitRepoTier(ctx, 2, true, t0)
        return k
      }
    } catch {
      // 读不到 .git/config，继续走第 3 层。
    }
  }

  // 第 3 层：问 `tea repos --output json`（尝试从返回对象或上下文中识别当前仓库）
  try {
    const res = await teaClient(ctx).run(['repos', '--output', 'json'], {
      cwd: execCwd || undefined,
      timeout: GIT_PROBE_TIMEOUT_MS,
    })
    if (res && res.code === 0) {
      const parsed = parseJsonUnknown(res.stdout)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const bag = parsed as Record<string, unknown>
        const htmlUrl = typeof bag['html_url'] === 'string' ? (bag['html_url'] as string) : ''
        const fullName = typeof bag['full_name'] === 'string' ? (bag['full_name'] as string) : ''
        if (htmlUrl) learnGiteaOrigin(execCwd, htmlUrl)
        const k = htmlUrl ? parseGiteaRepo(htmlUrl) : fullName ? parseGiteaRepo('https://gitea.local/' + fullName) : null
        if (k) {
          emitRepoTier(ctx, 3, true, t0)
          return k
        }
      }
    }
  } catch {
    // 兜底失败回 null。
  }

  emitRepoTier(ctx, 3, false, t0)
  return null
}

export default {
  parseGiteaRepo,
  parseGiteaOrigin,
  learnGiteaOrigin,
  giteaOriginOf,
  looksLikeRepoPath,
  getRepoKey,
}
