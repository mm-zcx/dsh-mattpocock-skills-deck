// src/deck/tools/md-scope.ts —— 本地 Markdown 后端的「工作单元目录」参数（#1480 T2）
//
// 为什么要两个参数：Matt 原文里两套技能用两个词叫同一个物理位置——
//   · 规格、实施票、普通票住在 `.scratch/<feature-slug>/`（issue-tracker-local.md:7-9）；
//   · 探索地图与它的子票住在 `.scratch/<effort>/`（同文件 :25-28）。
// 工具面对 AI 时按场景给词：建/碰规格体系用 feature，碰探索地图用 effort。落到契约里仍然是同一个
// 寻址范围 `RepositoryRef.effortId`（本地后端 = `.scratch/` 下的目录名）；GitHub / GitLab 只有一个
// 隐含工作单元，照旧忽略这两个参数。内部字段名 effortId 不动：契约、快照键与工作路线都靠它。
//
// 不能改的约定：
//   1. 两个参数互斥。两个都填说明调用方没分清这次在哪套技能里，直接拒绝，不替它猜。
//   2. 目录名只能是单段：不许路径分隔符、不许 `.` / `..`、末尾不许点或空格。这个值要直接拼进
//      `<cwd>/.scratch/<目录>/`，放行 `../x` 就会把票写到工作区外面去。
//   3. 改了文案要同步改 tests/verify-1106-deck-surface.ts 的冻表：那份表盯着模型看到的字。
//   4. 参数说明按「建票类」与「查改类」两套给（区别只在「不填时怎么办」），别再复制第三份。

/** 收口后的结果：成功时 effortId 是 `.scratch/` 下的目录名（空串 = 不限定），scene 记调用方用哪个词。 */
export type MdScope = { ok: true; effortId: string; scene: '' | 'effort' | 'feature' } | { ok: false; message: string }

type StringParam = { type: 'string'; description: string }

/** 建票类工具的两个参数：目录不填时由父票或标题决定。 */
export const MD_SCOPE_CREATE: Record<'effort' | 'feature', StringParam> = {
  effort: {
    type: 'string',
    description: '本地 Markdown 后端专用：探索地图（wayfinder）所在的 `.scratch/` 目录名，原文叫 `<effort>`。不填时按父票或标题决定目录；远端后端忽略它。',
  },
  feature: {
    type: 'string',
    description: '本地 Markdown 后端专用：规格、实施票、普通票所在的 `.scratch/` 目录名，原文叫 `<feature-slug>`。不填时按父票或标题决定目录；远端后端忽略它。',
  },
}

/** 查/改类工具的两个参数：目录不填就查整个仓库。 */
export const MD_SCOPE_LOCATE: Record<'effort' | 'feature', StringParam> = {
  effort: {
    type: 'string',
    description: '本地 Markdown 后端专用：探索地图（wayfinder）所在的 `.scratch/` 目录名，原文叫 `<effort>`。不填就全仓库找；远端后端忽略它。',
  },
  feature: {
    type: 'string',
    description: '本地 Markdown 后端专用：规格、实施票、普通票所在的 `.scratch/` 目录名，原文叫 `<feature-slug>`。不填就全仓库找；远端后端忽略它。',
  },
}

const MAX_SCOPE_DIR_LEN = 120

/** 目录名里不能出现的东西：返回一句人话原因，能用就返回空串。 */
function badDirName(name: string): string {
  if (name === '.' || name === '..') return '它表示当前目录或上一级目录'
  if (name.length > MAX_SCOPE_DIR_LEN) return '目录名长度超过上限（最多 ' + MAX_SCOPE_DIR_LEN + ' 字符）'
  // 路径分隔符与 Windows 保留字符及 DEL 控制字符：拼进路径后会变成另一条路，或者写不出来。
  if (/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name)) return '含有路径分隔符或文件名里不允许的字符'
  // Windows 会把结尾的点和空格吞掉，导致「以为写了 A、实际落在 A」。
  if (/[. ]$/.test(name)) return '末尾是点或空格（Windows 上会被吞掉）'
  return ''
}

/**
 * 把模型给的两个参数收成一份寻址范围：两个都填 → 拒绝；目录名不安全 → 拒绝；
 * 都没填 → 不限定（返回 ok，effortId 为空串）。选择困难时不猜，把话说明白让它重填。
 */
export function readMdScope(a: Record<string, unknown>): MdScope {
  if ((a.effort !== undefined && a.effort !== null && typeof a.effort !== 'string')
    || (a.feature !== undefined && a.feature !== null && typeof a.feature !== 'string')) {
    return {
      ok: false,
      message: 'effort 与 feature 必须是字符串目录名：请不要传入数字、数组或对象。',
    }
  }
  const effort = typeof a.effort === 'string' ? a.effort.trim() : ''
  const feature = typeof a.feature === 'string' ? a.feature.trim() : ''
  if (effort && feature) {
    return {
      ok: false,
      message: 'effort 与 feature 只能填一个：它们都指本地后端 `.scratch/` 下的同一个目录名，只是原文两套技能叫法不同（探索地图叫 `<effort>`，规格体系叫 `<feature-slug>`）。这次在办哪套就留哪个，两个都填会让人猜你要听哪个。',
    }
  }
  const name = effort || feature
  if (name) {
    const bad = badDirName(name)
    if (bad) {
      return {
        ok: false,
        message: '目录名不能用「' + name + '」：' + bad + '。这个值会直接拼成 `.scratch/<目录>/`，只接受单段普通目录名（例如 buy-coffee、买咖啡积分）。',
      }
    }
  }
  return { ok: true, effortId: name, scene: effort ? 'effort' : (feature ? 'feature' : '') }
}

/**
 * 工具入口统一用这一份：收参数、校验、把目录名落到 repo.effortId 上，一次做完。
 * 八份工具各抄一遍这段会很快走散；参数含义、拒绝话与回执 note 都只在这里改。
 */
// repo 的类型写成 effortId?: unknown：工具壳里的 DeckRepo 把 effortId 声明成 unknown（它还要被
// 各种后端读，不在这里收窄），这里只负责把它填成校验过的字符串，所以入参要比 DeckRepo 宽。
export function applyMdScope(repo: { effortId?: unknown; mdScene?: unknown }, a: Record<string, unknown>): MdScope {
  const got = readMdScope(a)
  if (!got.ok) return got
  if (got.effortId) repo.effortId = got.effortId
  // #1486：后端读 00 号时要分清这次说的是 feature（找 spec.md）还是 effort（找 map.md）；
  // 只把目录名传下去不够，两套原文用同一个 00 指两种容器。
  repo.mdScene = got.scene
  return got
}

/** 回执里那句人话：说清这次用的是哪个词、本地后端把范围收在哪，免得以为远端也会跟着变。 */
export function mdScopeNote(scene: string, effortId: string): string {
  const word = scene === 'effort' ? 'effort（探索地图目录）' : (scene === 'feature' ? 'feature（规格体系目录）' : '工作单元目录')
  return '这次带了 ' + word + '「' + effortId.slice(0, 60) + '」：本地后端只在那一个 `.scratch/` 目录里找，远端后端忽略它。'
}

/**
 * 归一化工具入参里的票号或父票号：去掉首尾空白与前导 `#`。
 *
 * 只有本地 Markdown 后端会把纯数字归一为至少两位（例如 `"1"` / `"#1"` → `"01"`，`"0"` / `"#00"` → `"00"`），
 * 与 `resolveIssueFile` 的目录内编号口径对齐；远端后端保持原数字（如 `"#713"` → `"713"`）。
 * 含 `/` 的退化身份键（例如 `"目录/01-文件名"` 或 `"目录/无编号票"`）只去空白与前导 `#`，绝不破坏原串。
 */
export function normalizeDeckTicketKey(raw: unknown, isLocalMarkdown: boolean): string {
  const trimmed = String(raw === undefined || raw === null ? '' : raw).trim()
  if (!trimmed) return ''
  const stripped = trimmed.replace(/^#/, '').trim()
  if (!stripped) return ''
  if (isLocalMarkdown && /^\d+$/.test(stripped)) return stripped.padStart(2, '0')
  return stripped
}

/** 计算两个短字符串的 Levenshtein 编辑距离，用于把传错的目录名排在候选清单前面。 */
function editDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i += 1) {
    const curr: number[] = [i]
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    prev = curr
  }
  return prev[n]
}

/** 按「子串包含 → 共同前缀 → 编辑距离」给候选目录排序，最多回前 8 个。 */
function rankCandidateDirs(dirs: string[], want: string): string[] {
  const q = want.toLowerCase()
  const scored = dirs.map((d) => {
    const dl = d.toLowerCase()
    let score = 100
    if (dl.includes(q) || q.includes(dl)) score = 0
    else {
      let prefix = 0
      while (prefix < dl.length && prefix < q.length && dl[prefix] === q[prefix]) prefix += 1
      const dist = editDistance(dl, q)
      score = dist * 2 - prefix
    }
    return { dir: d, score }
  })
  scored.sort((x, y) => x.score - y.score || x.dir.localeCompare(y.dir))
  return scored.slice(0, 8).map((x) => x.dir)
}

/**
 * 在本地 Markdown 多工作单元下，从后端失败回包的 `error.raw` 零额外请求生成中文纠偏指引。
 *
 * 为什么不另发一次 `list`：存量门禁（`verify-1610-parallel-read.ts`）钉死 `deck_issue_get` 失败时
 * 请求记账为 2 条 6 点；而 `resolveIssueFile` / `resolveMapFile` / `conflict` 已经在 `error.raw`
 * 里带回了工作单元目录列表，直接解析即可给出精准候选目录、无需多花一次后端调用。
 */
export function formatMdLocateHint(opts: {
  key: string
  error: unknown
  effortId: string
  scene: string
  isLocalMarkdown: boolean
}): string {
  if (!opts.isLocalMarkdown) return ''
  const outer = (opts.error && typeof opts.error === 'object') ? opts.error as { error?: unknown; kind?: unknown; raw?: unknown } : {}
  const inner = (outer.error && typeof outer.error === 'object') ? outer.error as { kind?: unknown; raw?: unknown } : outer
  const kind = String(inner.kind || '')
  if (kind !== 'not-found' && kind !== 'conflict') return ''
  const rawStr = typeof inner.raw === 'string' ? inner.raw : ''
  if (!rawStr) return ''
  let parsed: unknown = null
  try { parsed = JSON.parse(rawStr) } catch { return '' }

  // 多工作单元同号冲突：raw 是命中数组，直接列出冲突目录名让调用方二选一。
  if (kind === 'conflict' && Array.isArray(parsed)) {
    const dirs: string[] = []
    for (const hit of parsed) {
      if (!hit || typeof hit !== 'object') continue
      const eff = String((hit as { effortId?: unknown }).effortId || '').trim() || '（根目录）'
      if (!dirs.includes(eff)) dirs.push(eff)
    }
    if (!dirs.length) return ''
    return '本地 Markdown 纠偏：编号 ' + opts.key + ' 同时存在于多个目录（' + dirs.slice(0, 8).join('、') + '）。请补传 effort 或 feature 指定其中一个，或先调 deck_issue_list 核对。'
  }

  if (kind !== 'not-found' || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
  const rawEfforts = (parsed as { efforts?: unknown }).efforts
  const dirs: string[] = []
  if (Array.isArray(rawEfforts)) {
    for (const item of rawEfforts) {
      const name = String(item || '').replace(/\(legacy\)$/, '').trim()
      if (name && !dirs.includes(name)) dirs.push(name)
    }
  }
  const paramName = opts.scene === 'feature' ? 'feature' : 'effort'
  const want = String(opts.effortId || '').trim()
  if (want) {
    if (dirs.length && !dirs.includes(want)) {
      const ranked = rankCandidateDirs(dirs, want)
      return '本地 Markdown 纠偏：未找到工作单元目录「' + want + '」，最相近的目录有：' + ranked.join('、') + (dirs.length > ranked.length ? ' 等 ' + dirs.length + ' 个' : '') + '。请改正 ' + paramName + ' 参数（或去掉它全仓查找），再重读或先调 deck_issue_list。'
    }
    return '本地 Markdown 纠偏：目录「' + want + '」里没有票 ' + opts.key + '。请先调 deck_issue_list（带 ' + paramName + '="' + want + '"）确认实际票号（重复编号或无编号票需传「目录/编号-文件名」）。'
  }
  if (!dirs.length) return ''
  const sample = dirs.slice(0, 8).join('、') + (dirs.length > 8 ? ' 等 ' + dirs.length + ' 个' : '')
  return '本地 Markdown 纠偏：当前工作区有多个工作单元目录（' + sample + '）。若目标在某个目录下，请补传 effort（探索地图）或 feature（规格体系），或先调 deck_issue_list 确认实际票号（重复编号或无编号票需传「目录/编号-文件名」）。'
}
