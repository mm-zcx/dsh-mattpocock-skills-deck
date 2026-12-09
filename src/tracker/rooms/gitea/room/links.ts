/**
 * src/tracker/rooms/gitea/room/links.ts —— Gitea 房间交给界面与注册表的链接、地址与识别正则。
 *
 * 拼链接时优先使用自建实例 origin（顺序：`ref.host` → `giteaOriginOf(cwd)` → `ref.url` 的 origin），
 * 都没有才退回官方站点 `https://gitea.com`。
 */

import type { RepositoryRef } from '../../../contract/entities.js'
import { giteaOriginOf } from '../repo/identity.js'

/** Gitea 官方站点的网页端默认地址：只有未识别到自建实例主机时才使用它兜底。 */
export const DEFAULT_GITEA_WEB_ORIGIN = 'https://gitea.com'

function refOrigin(ref: Partial<RepositoryRef> | null | undefined): string {
  const declared = ref && typeof ref.host === 'string' ? ref.host.trim().replace(/\/+$/, '') : ''
  if (declared) return declared

  const maybeCwd = (ref as { cwd?: unknown } | null | undefined)?.cwd
  const cwd = typeof maybeCwd === 'string' ? maybeCwd : ''
  const learned = cwd ? giteaOriginOf(cwd) : ''
  if (learned) return learned

  const url = ref && typeof ref.url === 'string' ? ref.url.trim() : ''
  const matched = url.match(/^([a-z][a-z0-9+.-]*):\/\/([^/\s]+)(?:\/|$)/i)
  if (matched) {
    const scheme = matched[1].toLowerCase()
    const hostPort = matched[2].replace(/^[^@]*@/, '')
    if (hostPort) {
      return (scheme === 'ssh' || scheme === 'git' ? 'https' : scheme) + '://' + hostPort
    }
  }

  return DEFAULT_GITEA_WEB_ORIGIN
}

/**
 * 拼接单张 Gitea 议题的网页地址（`${origin}/${ref.refId}/issues/${key}`）。
 * 缺少 `ref.refId` 时诚实返回空串，绝不编造地址。
 */
export function issueAddress(ref: Partial<RepositoryRef> | null | undefined, key: string | number): string {
  const refId = ref && typeof ref.refId === 'string' ? ref.refId.trim() : ''
  if (!refId) return ''
  return `${refOrigin(ref)}/${refId}/issues/${String(key)}`
}

/**
 * 按关键字拼接 Gitea 仓库搜索页地址；可选传入仓库引用以命中自建实例。
 */
export function repoSearchAddress(
  name: string | null | undefined,
  ref?: Partial<RepositoryRef> | null,
): string {
  return `${refOrigin(ref)}/explore/repos?q=${encodeURIComponent(String(name || ''))}`
}

/** 识别官方 Gitea 议题网页引用的正则。 */
export const issueRefPattern = /gitea\.com\/[^/\s]+\/[^/\s]+\/issues\/(\d+)/g

/** 客户端只读兜底链接模板（快照已有权威 `url` 时客户端优先用权威值）。 */
export const links = {
  issueUrlTemplate: 'https://gitea.com/{refId}/issues/{key}',
  repoUrlTemplate: 'https://gitea.com/{refId}',
  searchUrlTemplate: 'https://gitea.com/explore/repos?q={q}',
  linkPatternSource: 'gitea\\.com\\/[^\\/\\s]+\\/[^\\/\\s]+\\/issues\\/(\\d+)',
}
