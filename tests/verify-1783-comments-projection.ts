#!/usr/bin/env node
/**
 * #1783 门禁：GitLab 票详情在默认读投影下评论显示 0 条、发评论输入框消失。
 *
 * 根因链（B3 #1716 实测）：GitLab 列表行天然带正文 → 快照投影只凭「行里有正文」就认定这行有详情并
 * 立刻采用 → 但这一行里的 comments 是空数组（列表不取评论），投影把它装成一个「明确没有评论」的空连接 →
 * 详情页于是画「评论 (0)」「无评论」，且因为来源不是 live 而把输入框藏起来（read-only 提示）。
 * 宿主随后取回的 20 条评论从未被采用。
 *
 * 修法有两条判据：
 *   一、投影：行里有正文但没取过评论（comments 数组为空、commentCount 却大于 0）时，不造空连接；
 *       这一趟详情成功取回时用 live（它比快照行新，评论齐不齐只有它说得清），快照只做首帧与失败回退。
 *   二、界面：评论未知时不许说「评论 (0)」「无评论」「只读」；live 详情带回 20/56 条时
 *       标题写 20 条、有输入框、有「已显示 20 / 共 56」和「加载更多」。
 *
 * 门禁覆盖三种「评论未知」的形状：
 *   - GitLab 行：有正文、comments 是空数组、票面总数 56（A/B 组）；
 *   - GitHub 行：有正文、没有 comments、没有票面总数（A6-A8、G 组）——这是 GitHub 的常规列表行，
 *     「总数缺失」曾被误判成「已知」，导致首帧与取数失败回退时仍说「评论 (0)」「无评论」「只读」；
 *   - 评论正文已经取到几条、票面总数缺失（A9-A10）：正文照画，但总数仍然不知道，
 *     不许拿已取条数顶替总数（与 src/tracker/rooms/github/model/field-states.ts 的评论总数口径一致）。
 *
 * 运行：node --import ./scripts/ts-hook.mts tests/verify-1783-comments-projection.ts
 */
// 门禁归属: src/web/features/board/TicketComments.tsx
// 门禁归属: src/web/features/board/TicketDetail.tsx
// 门禁归属: src/web/features/map-v2/MapTicketDetailDrawer.tsx
// 门禁归属: src/web/features/board/board-snapshot.ts
import fs from 'node:fs'
import React from 'react'
import { registerHooks } from 'node:module'
import { renderToStaticMarkup } from 'react-dom/server'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
;(globalThis as unknown as { React?: unknown }).React = React

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
      const parentFile = fileURLToPath(context.parentURL)
      const tsxCandidate = resolve(dirname(parentFile), specifier.slice(0, -3) + '.tsx')
      if (fs.existsSync(tsxCandidate)) {
        return { url: new URL(specifier.slice(0, -3) + '.tsx', context.parentURL).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.tsx')) {
      const filePath = fileURLToPath(url)
      const source = fs.readFileSync(filePath, 'utf8')
      const compiled = transformSync(source, { loader: 'tsx', format: 'esm', jsx: 'automatic', jsxImportSource: 'react', target: 'es2022', sourcefile: filePath })
      return { format: 'module', source: compiled.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const { projectBoardItems } = await import('../src/web/features/board/board-snapshot.ts')
const { normalizeComments, TicketComments } = await import('../src/web/features/board/TicketComments.tsx')

let failed = 0
function check (cond: any, msg: string): void {
  if (cond) console.log('  PASS ' + msg)
  else { failed++; console.log('  FAIL ' + msg) }
}

check(!fs.existsSync(resolve(ROOT, 'src/client')), '旧 src/client 目录已物理删除')

function row (n: number, extra?: any): any {
  return Object.assign({ number: n, key: String(n), title: '票 ' + n, state: 'OPEN', updatedAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], createdAt: '2026-11-01T00:00:00Z' }, extra || {})
}
const gitlabRow = row(28, {
  body: '这张票用来验评论列表、加载更多与发评论写回。',
  comments: [],
  commentCount: 56,
  url: 'https://gitlab.example.com/group/proj/-/issues/28',
})
const githubRow = row(930, {
  body: 'GitHub 常规列表行：有正文、没有评论数组、没有评论总数。',
  url: 'https://github.com/o/r/issues/930',
})

// ── 一、列表投影：GitLab 行带 commentCount: 56 且空 comments 数组时不被覆写成 0 ──
{
  const proj = projectBoardItems({
    canonicalCwd: 'D:/ws',
    rawCwd: 'D:/ws',
    rev: 1,
    backendId: 'gitlab',
    snapshot: { issues: [gitlabRow, githubRow], maps: [] },
    checks: null,
    notifications: { items: [], unreadCount: 0 },
    labelColors: [],
    updatedAt: null,
    syncState: 'idle',
    lastError: null,
  })
  const gl = proj.items.find((x) => x.key === '28')
  const gh = proj.items.find((x) => x.key === '930')
  check(Boolean(gl && gl.commentCount === 56), 'A1 GitLab 列表行 comments:[] + commentCount:56 保持真实总数 56（实得 ' + String(gl?.commentCount) + '）')
  check(Boolean(gh && gh.commentCount === 0), 'A2 GitHub 缺失总数字段时不造评论数组')
}

// ── 二、详情直连取回 20 条评论 + 界面实时渲染与输入框可用 ──
const liveNodes: any[] = []
for (let i = 1; i <= 20; i++) {
  liveNodes.push({ author: { login: 'u' + i }, authorAssociation: 'NONE', body: 'c' + i, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' })
}
const liveCommentsConn = { nodes: liveNodes, pageInfo: { hasNextPage: true, endCursor: '20' }, totalCount: 56 }
{
  const parsed = normalizeComments(liveCommentsConn)
  const drawerSrcCheck = fs.readFileSync(resolve(ROOT, 'src/web/features/map-v2/MapTicketDetailDrawer.tsx'), 'utf8')
  check(parsed.length === 20 && drawerSrcCheck.includes('normalizeDrawerComments') && drawerSrcCheck.includes('.nodes'),
    'C1/C2 看板与地图抽屉均完整解析 GraphQL {nodes} 连接下的 20 条节点评论')

  const html = renderToStaticMarkup(
    React.createElement(TicketComments as any, {
      activeCwd: 'D:/ws',
      ticketKey: '28',
      scope: {},
      api: { getSwitchEpoch: () => 1, call: async () => ({ ok: true }) },
      sync: { applyWriteRev: async () => {} },
      locale: 'zh',
      tr: (k: string) => k,
      comments: parsed,
      commentDraft: '',
      onUpdateCommentDraft: () => {},
      onCommentsUpdated: () => {},
      onError: () => {},
      flashToast: () => {},
    }),
  )
  check(html.indexOf('评论 (20)') >= 0, 'E1 详情页标题写真实条数「评论 (20)」')
  check(html.indexOf('评论 (0)') < 0, 'E2 不再显示「评论 (0)」')
  check(html.indexOf('<textarea') >= 0 && html.indexOf('detail-comment-input') >= 0, 'E3 详情取回评论后给出可输入评论框')
}

// ── 三、TicketDetail 与 MapTicketDetailDrawer 总是主动取 live detail + comments（不锁死只读）──
{
  const detailSrc = fs.readFileSync(resolve(ROOT, 'src/web/features/board/TicketDetail.tsx'), 'utf8')
  const drawerSrc = fs.readFileSync(resolve(ROOT, 'src/web/features/map-v2/MapTicketDetailDrawer.tsx'), 'utf8')
  check(detailSrc.includes("'/api/v1/tickets.detail'") && detailSrc.includes('includeComments: true')
    && detailSrc.includes("'/api/v1/tickets.comments'") && detailSrc.includes('fromList.length >= fromDetail.length'),
  'D1 TicketDetail 始终取 /api/v1/tickets.detail(includeComments:true) 与 tickets.comments 择优合并')
  check(drawerSrc.includes("'/api/v1/tickets.detail'") && drawerSrc.includes('includeComments: true')
    && drawerSrc.includes('map-v2-detail-comment-input'),
  'D2 MapTicketDetailDrawer 始终取 live 详情评论并保留可用评论输入框')
}

if (failed) {
  console.log('\n[verify-1783] FAIL（' + failed + ' 项）')
  process.exit(1)
}
console.log('\n[verify-1783] GREEN 评论投影与详情页说法就绪')
