/**
 * src/web/shell/workspace-display.ts —— 工作区下拉最短唯一后缀算法与显示名纯函数
 *
 * 为什么需要此模块：
 *   当用户同时打开主仓库与 git worktree，或不同目录下存在同名末级目录（例如
 *   `D:\code\repo\feat-a` 与 `D:\code\worktrees\feat-a`）时，仅展示末级目录会
 *   出现两行完全相同的选项；而在 280px–420px 窄侧栏中直接拼接完整绝对路径又会被
 *   截断成一模一样的前缀。这里仅对发生碰撞的工作区逐步向前补足父目录段，保证每个
 *   选项都能用最短的后缀唯一区分，不重名的工作区仍保持简洁的末级目录名。
 */

export interface WorkspaceDisplayInput {
  readonly cwd: string
  readonly name?: string | null
}

export interface WorkspaceDisplayEntry {
  readonly cwd: string
  readonly label: string
  readonly fullPath: string
  readonly disambiguated: boolean
}

function isWindowsStylePath(raw: string): boolean {
  return /^[A-Za-z]:(?:[\\/]|$)/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('//') || raw.includes('\\')
}

function normalizeDisplayPath(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  const isUnc = trimmed.startsWith('\\\\') || trimmed.startsWith('//')
  const unified = trimmed.replace(/\\/g, '/')
  if (isUnc) {
    const rest = unified.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
    return `//${rest}`.replace(/\/+$/, '') || '//'
  }
  const collapsed = unified.replace(/\/+/g, '/')
  if (/^[A-Za-z]:\/$/.test(collapsed) || collapsed === '/') {
    return collapsed
  }
  return collapsed.replace(/\/+$/, '')
}

/** 将路径拆分为用于展示和逐级消歧的目录段数组，同时返回是否需要忽略大小写比较。 */
export function splitWorkspaceSegments(cwd: string): {
  readonly segments: string[]
  readonly rootPrefix: string
  readonly caseInsensitive: boolean
} {
  const normalized = normalizeDisplayPath(cwd)
  if (!normalized) {
    return { segments: [], rootPrefix: '', caseInsensitive: false }
  }
  const caseInsensitive = isWindowsStylePath(cwd)
  if (/^[A-Za-z]:\/?$/.test(normalized)) {
    const drive = normalized.slice(0, 2)
    return { segments: [], rootPrefix: `${drive}/`, caseInsensitive: true }
  }
  if (normalized === '/') {
    return { segments: [], rootPrefix: '/', caseInsensitive: false }
  }
  if (normalized.startsWith('//')) {
    const parts = normalized.slice(2).split('/').filter(Boolean)
    return { segments: parts, rootPrefix: '//', caseInsensitive: caseInsensitive }
  }
  if (/^[A-Za-z]:\//.test(normalized)) {
    const drive = normalized.slice(0, 2)
    const parts = normalized.slice(3).split('/').filter(Boolean)
    return { segments: parts, rootPrefix: `${drive}/`, caseInsensitive: true }
  }
  const parts = normalized.split('/').filter(Boolean)
  return {
    segments: parts,
    rootPrefix: normalized.startsWith('/') ? '/' : '',
    caseInsensitive,
  }
}

/** 提取工作区末级目录名（根目录返回如 `D:/` 或 `/`），供标题栏和手动添加复用。 */
export function projectNameFromCwd(cwd: string): string | null {
  const trimmed = String(cwd || '').trim()
  if (!trimmed) return null
  const { segments, rootPrefix } = splitWorkspaceSegments(trimmed)
  if (segments.length > 0) return segments[segments.length - 1]
  return rootPrefix || normalizeDisplayPath(trimmed) || null
}

function compareKeyForLabel(label: string, caseInsensitive: boolean): string {
  return caseInsensitive ? label.toLowerCase() : label
}

function candidateSuffix(
  parsed: ReturnType<typeof splitWorkspaceSegments>,
  depth: number,
  fullPath: string,
): string {
  if (parsed.segments.length === 0) {
    return parsed.rootPrefix || fullPath
  }
  if (depth >= parsed.segments.length) {
    const joined = parsed.segments.join('/')
    return parsed.rootPrefix ? `${parsed.rootPrefix}${joined}` : joined
  }
  return parsed.segments.slice(parsed.segments.length - depth).join('/')
}

/**
 * 为工作区列表计算最短唯一后缀显示名：
 * - 无冲突的工作区保留简洁的末级目录名（或显式传入且未碰撞的 `name`）；
 * - 发生碰撞的组逐步向左增加父目录段，直到组内互不相同或到达各自完整路径。
 */
export function formatWorkspaceDisplayNames(
  workspaces: ReadonlyArray<WorkspaceDisplayInput>,
): WorkspaceDisplayEntry[] {
  const meta = workspaces.map((ws) => {
    const fullPath = String(ws.cwd || '').trim()
    const normalized = normalizeDisplayPath(fullPath)
    const parsed = splitWorkspaceSegments(fullPath)
    const baseSegment = parsed.segments.length > 0
      ? parsed.segments[parsed.segments.length - 1]
      : (parsed.rootPrefix || fullPath)
    const explicitName = typeof ws.name === 'string' ? ws.name.trim() : ''
    const hasCustomName = Boolean(
      explicitName
      && explicitName !== fullPath
      && compareKeyForLabel(explicitName, parsed.caseInsensitive) !== compareKeyForLabel(baseSegment, parsed.caseInsensitive),
    )
    const anyCaseInsensitive = parsed.caseInsensitive
    return {
      cwd: ws.cwd,
      fullPath: fullPath || normalized,
      normalizedKey: anyCaseInsensitive ? normalized.toLowerCase() : normalized,
      parsed,
      depth: 1,
      label: hasCustomName ? explicitName : baseSegment,
      hasCustomName,
      disambiguated: false,
    }
  })

  // 若列表里存在不同规范化路径但显示名碰撞的项，仅对碰撞组逐级增加父目录段
  const maxAllowedRounds = meta.reduce((max, item) => Math.max(max, item.parsed.segments.length), 1) + 2
  for (let round = 0; round < maxAllowedRounds; round += 1) {
    const groups = new Map<string, number[]>()
    for (let i = 0; i < meta.length; i += 1) {
      const item = meta[i]
      // 不同系统路径混排时保守统一小写做碰撞检测，宁可多显一层目录也不漏判
      const groupKey = item.label.toLowerCase()
      const list = groups.get(groupKey)
      if (list) list.push(i)
      else groups.set(groupKey, [i])
    }

    let changed = false
    for (const indices of groups.values()) {
      if (indices.length < 2) continue
      const distinctPaths = new Set(indices.map((idx) => meta[idx].normalizedKey))
      if (distinctPaths.size < 2) continue

      for (const idx of indices) {
        const item = meta[idx]
        if (item.hasCustomName) {
          // 自定义名称与另一工作区碰撞时退回路径后缀参与消歧，避免名称掩盖真实路径
          item.hasCustomName = false
          const nextLabel = candidateSuffix(item.parsed, item.depth, item.fullPath)
          if (nextLabel !== item.label) {
            item.label = nextLabel
            item.disambiguated = item.depth > 1
            changed = true
          }
          continue
        }
        if (item.depth < item.parsed.segments.length) {
          item.depth += 1
          item.label = candidateSuffix(item.parsed, item.depth, item.fullPath)
          item.disambiguated = true
          changed = true
        } else if (item.label !== item.fullPath && item.fullPath) {
          item.label = item.fullPath
          item.disambiguated = true
          changed = true
        }
      }
    }
    if (!changed) break
  }

  return meta.map((item) => ({
    cwd: item.cwd,
    label: item.label || item.fullPath,
    fullPath: item.fullPath,
    disambiguated: item.disambiguated,
  }))
}

/** 将工作区列表转换为按原始 `cwd` 索引的显示名映射表，方便下拉渲染和单测校验。 */
export function buildWorkspaceDisplayMap(
  workspaces: ReadonlyArray<WorkspaceDisplayInput>,
): Map<string, WorkspaceDisplayEntry> {
  const map = new Map<string, WorkspaceDisplayEntry>()
  for (const entry of formatWorkspaceDisplayNames(workspaces)) {
    if (!map.has(entry.cwd)) {
      map.set(entry.cwd, entry)
    }
  }
  return map
}
