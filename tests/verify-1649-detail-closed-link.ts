// tests/verify-1649-detail-closed-link.ts —— #1649 门禁：详情回包为无 url 的已关闭瘦身票补上路径并隔离多工作单元
// 用法：node --import ./scripts/ts-hook.mts tests/verify-1649-detail-closed-link.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { projectBoardItems } from '../src/web/features/board/board-snapshot.ts'
import { scopeForItem } from '../src/web/features/board/board-model.ts'
import { createCommentThreads } from '../src/refresh/rooms/host/comment-thread-fetch.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
let total = 0
const check = (ok: unknown, msg: string): void => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failures++ }

const MD_SPEC = 'D:\\ws\\spec.md'
const MD_TICKET = 'D:\\ws\\issues\\03-门禁回归与验收-双页对齐-既有门禁全绿.md'
const DETAIL = { key: '03', number: 3, title: '03', state: 'closed', url: MD_TICKET, body: '详情正文', labels: [], assignees: [], comments: [], blockedBy: [] }

check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')

// C1：快照里 thinTickets 已关闭子票无 url 时，projectBoardItems 不伪造路径；宿主 handleIssueDetail 如实带回详情 url
const baseBucket = (issues: unknown[] = [], thinTickets: unknown[] = []) => ({
  canonicalCwd: 'D:\\ws',
  rawCwd: 'D:\\ws',
  rev: 1,
  backendId: 'markdown',
  snapshot: {
    issues,
    maps: [{ key: '00', number: 0, type: 'spec', state: 'CLOSED', title: 'spec', url: MD_SPEC, tickets: [] }],
    thinTickets,
  },
  checks: null,
  notifications: { items: [], unreadCount: 0 },
  labelColors: [],
  updatedAt: null,
  syncState: 'idle' as const,
  lastError: null,
})

const projEmpty = projectBoardItems(baseBucket(
  [{ key: '03', number: 3, effortId: '', type: 'spec-ticket', state: 'CLOSED', title: '03' }],
  [{ key: '03', number: 3, effortId: '', type: 'spec-ticket', state: 'CLOSED', title: '03' }],
))
const thinItem = projEmpty.items.find((x) => x.key === '03')
check(Boolean(thinItem && thinItem.url === ''), '快照瘦身票缺少 url 时投影保持空串，不编造路径')

const threads = createCommentThreads({
  openSession: async () => ({
    ok: true,
    backendId: 'markdown',
    repoRef: { backend: 'markdown', refId: '.', name: 'ws', url: '' },
    call: async (fn: any) => fn({ get: async () => ({ ok: true, data: DETAIL }) }, { cwd: 'D:\\ws', caller: 'refresh' }),
  }),
  normCwd: async (x: string) => x,
  errText: (e: any) => String((e && e.message) || e),
  execProc: async () => { throw new Error('no exec') },
  setCache: () => {},
  getTrackerRegistry: async () => ({ describe: () => null }),
  getPlatform: async () => ({}),
  ctx: { get: () => undefined },
  timer: { timeout: () => () => {} },
  DEFAULT_CWD: '',
  isRateLimitError: () => false,
  getRepoKey: async () => null,
  fetchIssueDetail: async () => { throw new Error('no legacy detail') },
  fetchIssueIndex: async () => { throw new Error('no legacy index') },
  issueIndexFromSnapshot: () => ({ ok: false }),
  logCtx: { fire: () => {} },
})
const hostDetail = await threads.handleIssueDetail({ number: 3, cwd: 'D:\\ws' })
check(Boolean(hostDetail && hostDetail.ok && hostDetail.issue && hostDetail.issue.url === MD_TICKET),
  '已关闭瘦身票经宿主 handleIssueDetail 取回完整票文件路径')

// C2/C3：原生 TicketDetail 与 MapTicketDetailDrawer 优先使用 detailTicket.url / ticket.url 兜底列表空 url
const detailSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/board/TicketDetail.tsx'), 'utf8')
const drawerSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/map-v2/MapTicketDetailDrawer.tsx'), 'utf8')
check(detailSrc.includes("typeof detailTicket.url === 'string' && detailTicket.url.trim() ? detailTicket.url.trim() : item.url"),
  'TicketDetail.tsx 优先用拉回的 detailTicket.url 覆盖列表空 url')
check(drawerSrc.includes("typeof ticket.url === 'string' && ticket.url.trim() ? ticket.url.trim() : fallbackUrl"),
  'MapTicketDetailDrawer.tsx 优先用拉回的 ticket.url 覆盖快照兜底 url')

// C4：不同 effortId 不串号（投影主键含 effortId 且 scopeForItem 严格按 effortId 隔离请求）
const projMulti = projectBoardItems(baseBucket([
  { key: '03', number: 3, effortId: 'effort-a', state: 'CLOSED', title: 'A', url: 'D:\\ws\\a\\03.md' },
  { key: '03', number: 3, effortId: 'effort-b', state: 'CLOSED', title: 'B', url: '' },
]))
const itemA = projMulti.items.find((x) => x.effortId === 'effort-a' && x.key === '03')
const itemB = projMulti.items.find((x) => x.effortId === 'effort-b' && x.key === '03')
check(Boolean(itemA && itemA.url === 'D:\\ws\\a\\03.md' && itemB && itemB.url === ''),
  '同编号不同 effort 的票在看板投影中严格隔离、url 不串号')
check(scopeForItem('effort-b', 'issue').effort === 'effort-b' && scopeForItem('effort-a', 'issue').effort === 'effort-a',
  'scopeForItem 严格携带各自 effortId 发起详情请求')

console.log(failures ? `\n#1649 门禁失败 ${failures} 项（共 ${total} 条）` : `\n#1649 门禁全部通过（共 ${total} 条）`)
if (failures) process.exit(1)
