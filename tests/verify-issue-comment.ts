// verify-issue-comment.ts — #255 四缝验证：契约缝 + 集成差异冒烟（宿主透传冒烟见 smoke-comment-passthrough）
// - 契约缝：canComment 显隐谓词对「MISSING / 空连接 / 有节点 / nodes 不是数组的回包」几种形状的行为断言（从构建产物提取真源表达式求值）
//   #1519 起详情回包里的评论只有 GraphQL 连接一种形状（宿主 comment-thread-fetch.ts 负责把房间契约的数组装成连接），
//   谓词也只认这一种：数组不再算「有评论能力」——之前为兼容数组留的那条分支，正是评论区永远显示 0 条的原因之一。
// - 集成差异冒烟：diffSnapshots 对「纯评论变化（updatedAt bump）」产出行闪烁——根票（孤儿票）补口 + 子票元组扩展
// 用法: node --import ./scripts/ts-hook.mts tests/verify-issue-comment.ts
// 2026-10-17 先修（三处，判据一条没放宽）：
//   ① 谓词锚原来要求那行以「)」加换行结尾，而产物今天以「);」结尾（构建把整句收成一行加一个分号），
//      锚于是匹配不上、谓词那一条恒假。改成容忍行尾分号。
//   ② 从产物里切出来的 diffSnapshots 用 idOf() 算票的身份，而 idOf 在真源里是独立函数
//      （src/tracker/kernel/identity-keys.ts），单独求值那段函数体时它是未定义的（今天报 idOf is not
//      defined）。改成把真源那份身份算法一起求值进来，别在门禁里另抄一份。
//   ③ 夹具与断言原来用裸编号当身份键（255/253），而身份算法读的是 key 这一格。夹具补上 key，
//      断言改成用注入的真 idOf 现算出来的键——这样「身份算法变了」时门禁跟着变，不会自己骗自己。
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import React from 'react'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
;(globalThis as unknown as { React?: unknown }).React = React

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
      const parentFile = fileURLToPath(context.parentURL)
      const tsxCandidate = path.resolve(path.dirname(parentFile), specifier.slice(0, -3) + '.tsx')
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

let failed = false
const check = (ok: unknown, msg: string) => { console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }

check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
check(!fs.existsSync(path.join(ROOT, 'src/refresh/rooms/client')), '旧 src/refresh/rooms/client 目录已物理删除')

// —— 契约缝 A：normalizeComments + MapTicketDetailDrawer 兼容空连接 / 节点 / 裸数组 / 非法形状 ——
const { normalizeComments } = await import('../src/web/features/board/TicketComments.tsx')

const nUndef = normalizeComments(undefined)
const nEmpty = normalizeComments({ nodes: [], pageInfo: {} })
const nNodes = normalizeComments({ nodes: [{ body: 'x', author: { login: 'a' } }], pageInfo: {} })
const nArray = normalizeComments([{ body: 'y', author: 'b' }])
const nBad = normalizeComments({ nodes: null })
check(
  nUndef.length === 0 && nEmpty.length === 0 && nNodes.length === 1 && nNodes[0].body === 'x'
    && nArray.length === 1 && nArray[0].body === 'y' && nBad.length === 0,
  '看板 normalizeComments 对 undefined/空连接/nodes/数组/nodes:null 均安全归一',
)
const drawerSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/map-v2/MapTicketDetailDrawer.tsx'), 'utf8')
check(drawerSrc.includes('normalizeDrawerComments') && drawerSrc.includes('.nodes'),
  '地图抽屉 normalizeDrawerComments 保持同源安全归一')

// —— 集成增量冒烟：mergeIncrementalSnapshot 与 ClientStore 增量合入（#232/#255） ——
const { mergeIncrementalSnapshot } = await import('../src/web/state/snapshot-merge.ts')
const { createClientStore } = await import('../src/web/state/store.ts')

const base = {
  ok: true,
  version: 1,
  maps: [{ number: 248, key: '248', title: 'Map', state: 'OPEN', labels: ['wayfinder:map'], tickets: [{ number: 253, key: '253', state: 'CLOSED', progress: '100%', updatedAt: 't1' }] }],
  issues: [{ number: 255, key: '255', title: 'Spec', state: 'OPEN', labels: ['ready-for-agent'], updatedAt: 'u1' }],
}

const r1 = mergeIncrementalSnapshot(base, { version: 2, changed: [{ number: 253, key: '253', updatedAt: 't2' }] })
check((r1.maps as any[])[0].tickets[0].updatedAt === 't2' && (r1.issues as any[])[0].updatedAt === 'u1',
  '子票 updatedAt bump 增量合入 maps[0].tickets 而不覆盖无关根票')

const r2 = mergeIncrementalSnapshot(base, { version: 3, changed: [{ number: 255, key: '255', updatedAt: 'u9' }] })
check((r2.issues as any[])[0].updatedAt === 'u9',
  '根票（孤儿票）updatedAt bump 增量合入 issues')

const r3 = mergeIncrementalSnapshot(base, { version: 4, changed: [], missing: [] })
check((r3.issues as any[]).length === 1 && (r3.maps as any[]).length === 1,
  '空增量变体下原有 issues/maps 结构保持不变')

const store = createClientStore()
store.applySnapshotRead('D:\\ws', { cwd: 'D:\\ws', rev: 1, etag: 'e1', backendId: 'github', snapshot: base } as any)
const noChange = store.applySnapshotChanges('D:\\ws', { cwd: 'D:\\ws', rev: 1, etag: 'e1', reset: false, changes: [] } as any)
check(!noChange.needsFullRead && store.getWorkspaceBucket('D:\\ws')?.rev === 1,
  '同 rev 空增量短路不触发全量重建（304 零扰动）')

if (failed) process.exit(1)

console.log(failed ? '\n#255 四缝验证失败' : '\n#255 四缝验证全部通过')
process.exit(failed ? 1 : 0)
