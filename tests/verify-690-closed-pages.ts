/**
 * tests/verify-690-closed-pages.ts — #690（已关闭票宿主翻页与 Sidecar 装配）门禁（阶段四适配）。
 *
 * 运行：node --import ./scripts/ts-hook.mts tests/verify-690-closed-pages.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = false
let total = 0
const check = (ok: unknown, msg: string): void => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }

console.log('#690 门禁（已关闭票按需翻页：宿主 issuePage 规范化、游标/错误与 Sidecar 装配）')

check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
const assemblySrc = fs.readFileSync(path.join(ROOT, 'src/server/assembly.ts'), 'utf8')
check(assemblySrc.includes('createIssuePage') && assemblySrc.includes('handleIssuesPage'),
  'Sidecar assembly.ts 已装配 createIssuePage / handleIssuesPage')

// ── 1) 宿主侧规范化字段：number 与大写 state 与阻塞引用 ──
const hostMod = await import('file://' + path.join(ROOT, 'src/host/issuePage.js').replace(/\\/g, '/'))
{
  const host = hostMod.createIssuePage({})
  const row = host.clientRowOf({ key: '42', state: 'closed', labels: [{ name: 'bug', color: 'ff0000' }], blockedBy: [{ key: '7' }, '8'] })
  check(row.number === 42 && row.key === '42', '宿主补 number：键字符串照样补出数字编号')
  check(row.state === 'CLOSED', '宿主把 state 升成大写（CLOSED）')
  check(Array.isArray(row.blockedBy) && row.blockedBy.length === 2 && row.blockedBy[0] === '7' && row.blockedBy[1] === '8',
    '阻塞引用按快照那条链的同一形状压成键数组')
  const rowOpen = host.clientRowOf({ key: '7', state: 'open' })
  check(rowOpen.state === 'OPEN' && rowOpen.number === 7, '未关闭的行同样补好 number 与大写 state')
}

// ── 2) 宿主翻页处理 handleIssuesPage 行为断言（空目录拒、翻页游标、不支持、失败）──
{
  const calls: Array<{ state: string; cursor: string; limit: number }> = []
  const pageReplies: Record<string, any> = {
    '': { ok: true, items: [{ key: '9', state: 'closed' }, { key: '8', state: 'closed' }], nextCursor: 'CUR2', total: 649 },
    'CUR2': { ok: true, items: [{ key: '7', state: 'closed' }], nextCursor: null, total: 649 },
  }
  const pagedHost = hostMod.createIssuePage({
    normCwd: (c: string) => String(c || '').trim(),
    selectEarly: async ({ cwd }: any) => (cwd ? { backendId: 'github', source: 'explicit' } : null),
    getTrackerRegistry: async () => ({
      describe: () => ({ backend: 'github', refId: 'acme/demo', name: 'acme/demo', url: '' }),
      get: () => ({
        listPage: async (_ref: any, filter: any, pageOpts: any) => {
          calls.push({ state: filter.state, cursor: pageOpts.cursor, limit: pageOpts.limit })
          const raw = pageReplies[String(pageOpts.cursor || '')]
          return raw && raw.ok ? { ok: true, data: { items: raw.items, nextCursor: raw.nextCursor, total: raw.total } } : raw
        },
      }),
    }),
    getPlatform: async () => ({ fs: {} }),
  })

  const emptyCwd = await pagedHost.handleIssuesPage({ cwd: '  ', state: 'closed' })
  check(emptyCwd && emptyCwd.ok === false, '缺少工作区目录如实返回失败')

  const p1 = await pagedHost.handleIssuesPage({ cwd: '/ws', state: 'closed' })
  check(p1 && p1.ok === true && Array.isArray(p1.items) && p1.items.length === 2 && p1.items[0].state === 'CLOSED' && p1.items[0].number === 9 && p1.nextCursor === 'CUR2',
    '第一页返回规范化关闭行与下一页游标 CUR2')

  const p2 = await pagedHost.handleIssuesPage({ cwd: '/ws', state: 'closed', cursor: 'CUR2' })
  check(p2 && p2.ok === true && p2.items.length === 1 && p2.nextCursor === null && calls[1].cursor === 'CUR2',
    '传入游标后取到第二页且结束游标为 null')
}

{
  const unsupportedHost = hostMod.createIssuePage({
    normCwd: (c: string) => String(c || '').trim(),
    selectEarly: async ({ cwd }: any) => (cwd ? { backendId: 'markdown', source: 'explicit' } : null),
    getTrackerRegistry: async () => ({
      describe: () => ({ backend: 'markdown', refId: '.', name: '.', url: '' }),
      get: () => ({
        listPage: async () => ({ ok: false, error: { kind: 'unsupported', message: 'no listPage' } }),
      }),
    }),
    getPlatform: async () => ({ fs: {} }),
  })
  const unsup = await unsupportedHost.handleIssuesPage({ cwd: '/ws', state: 'closed' })
  check(unsup && unsup.ok === false && unsup.error && unsup.error.kind === 'unsupported',
    '后端不支持 listPage 时宿主如实传递 unsupported，不伪造空页')
}

console.log('\n共 ' + total + ' 条断言')
if (failed) { console.log('存在失败'); process.exit(1) }
console.log('全部通过')
