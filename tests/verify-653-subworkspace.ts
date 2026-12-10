#!/usr/bin/env node
/**
 * verify-653-subworkspace.ts — 子目录与工作区根键归一化门禁（#653 / Sidecar 原生适配）
 *
 * 覆盖：
 *   A. 工作区键归一化（keyOf / canonicalizeWorkspaceCwd / workspaceKeyOf）：
 *      Windows 盘符大小写折算、反斜杠统一、去尾斜杠、各自独立桶；
 *   B. 原生 ClientStore 按规范工作区键分桶：不同写法的同一路径命中同一个桶（不双写多桶）；
 *   C. 原生 Sidecar WorkspaceService / assembly 规范根键：
 *      workspace.list 去重归一化，assembly.canonicalKey 与 workspace-keys 对接一致；
 *   D. 互为祖先路径污染隔离与归属校验：不混淆嵌套/父子独立目录；
 *   E. 旧 src/client 与 src/refresh/rooms/client 壳已物理删除。
 */
import fs from 'node:fs'
import path from 'node:path'
import { keyOf } from '../src/shared/workspaceKey.ts'
import { canonicalizeWorkspaceCwd, createClientStore } from '../src/web/state/store.ts'
import { workspaceKeyOf } from '../src/refresh/contract/workspace-keys.ts'

const root = path.resolve(import.meta.dirname, '..')
let failed = false
let passed = 0
const ok = (msg: string): void => { passed++; console.log('  PASS ' + msg) }
const bad = (msg: string): void => { failed = true; console.log('  FAIL ' + msg) }

const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8')

console.log('=== #653 子目录工作区场景门禁（Sidecar 原生版）===')

console.log('\nA) 工作区键归一化与孤立目录隔离')
const ROOT_DIR = 'D:\\ilife'
const SUB_DIR = 'D:\\ilife\\packages\\skill-calorie'
const NESTED = 'D:\\ilife\\vendor\\other-repo'
const NOREPO = 'C:\\Users'

if (keyOf(SUB_DIR) !== keyOf(ROOT_DIR) && keyOf(NESTED) !== keyOf(ROOT_DIR)) {
  ok('未解析到同一根之前，各自保留独立工作区键，不盲目合并祖先与子目录')
} else {
  bad('keyOf 不应把不同目录混淆成同一把键')
}

if (keyOf('d:/ilife/packages/') === keyOf('D:\\ilife\\packages')
  && canonicalizeWorkspaceCwd('d:/ilife/packages/') === canonicalizeWorkspaceCwd('D:\\ilife\\packages')) {
  ok('同一目录的斜杠与大小写差异在 shared/web 两层都归到同一把键')
} else {
  bad('同一目录的不同写法在 shared 或 web 键归一化下未对齐')
}

if (workspaceKeyOf(canonicalizeWorkspaceCwd(ROOT_DIR)).length === 8 && workspaceKeyOf(canonicalizeWorkspaceCwd(ROOT_DIR)) === workspaceKeyOf(canonicalizeWorkspaceCwd('d:/ilife/'))) {
  ok('宿主契约 workspaceKeyOf 对不同写法产出一致的 8 位短指纹')
} else {
  bad('workspaceKeyOf 短指纹不一致')
}

console.log('\nB) 原生 ClientStore 按规范工作区键分同一桶（不重复开桶）')
const store = createClientStore()
store.applySnapshotRead('d:/ilife/packages/', {
  cwd: 'd:/ilife/packages/',
  rev: 3,
  backendId: 'github',
  snapshot: { issues: [{ key: '1', number: 1, title: '示例' }], maps: [] },
} as any)
const b1 = store.getWorkspaceBucket('D:\\ilife\\packages')
const b2 = store.getWorkspaceBucket('d:/ilife/packages/')
if (b1 && b2 && b1 === b2 && b1.rev === 3 && Object.keys(store.getState().byWorkspace).length === 1) {
  ok('斜杠与盘符大小写差异在 ClientStore 落进同一个桶（byWorkspace 键数=1）')
} else {
  bad('ClientStore 未将不同写法的同路径收进同一个桶')
}

store.applySnapshotRead(NESTED, {
  cwd: NESTED,
  rev: 1,
  backendId: 'markdown',
  snapshot: { issues: [], maps: [] },
} as any)
if (Object.keys(store.getState().byWorkspace).length === 2 && store.getWorkspaceBucket(ROOT_DIR) === null) {
  ok('互为祖先的嵌套仓库在 ClientStore 各自独立成桶，根与嵌套不互相吞并')
} else {
  bad('互为祖先的工作区在 ClientStore 中发生串桶')
}

if (canonicalizeWorkspaceCwd(NOREPO) === 'c:/Users' || canonicalizeWorkspaceCwd(NOREPO) === 'C:/Users' || canonicalizeWorkspaceCwd(NOREPO) === 'c:/users') {
  ok('普通无仓库目录规范化键稳定归属自身')
} else {
  bad('普通目录规范化失败：' + canonicalizeWorkspaceCwd(NOREPO))
}

console.log('\nC) Sidecar 服务端与同步控制器工作区键接线一致')
const assemblySrc = read('src/server/assembly.ts')
const wsSvcSrc = read('src/server/services/workspace-service.ts')
const syncCtrlSrc = read('src/web/state/sync-controller.ts')
const detectSvcSrc = read('src/host/workspaceCwd.ts')

if (assemblySrc.includes('canonicalWorkspaceKey') && assemblySrc.includes('canonicalKey')) {
  ok('src/server/assembly.ts 统一装配 canonicalKey / canonicalWorkspaceKey')
} else {
  bad('src/server/assembly.ts 缺失规范键装配')
}

if (wsSvcSrc.includes('sameFsPath') && wsSvcSrc.includes('assembly.canonicalKey')) {
  ok('src/server/services/workspace-service.ts 对列表工作区统一按 canonicalKey 去重归一化')
} else {
  bad('workspace-service.ts 缺少 canonicalKey / sameFsPath 归一化')
}

if (syncCtrlSrc.includes('canonicalizeWorkspaceCwd') && syncCtrlSrc.includes('resolveHostWorkspaces')) {
  ok('src/web/state/sync-controller.ts 切换与跟随工作区统一经 canonicalizeWorkspaceCwd 比对')
} else {
  bad('sync-controller.ts 缺少 canonicalizeWorkspaceCwd 对齐')
}

if (detectSvcSrc.includes('canonicalKey') && !fs.existsSync(path.join(root, 'src/client')) && !fs.existsSync(path.join(root, 'src/refresh/rooms/client'))) {
  ok('宿主 workspaceCwd 接入 canonicalKey，且旧 src/client 与 src/refresh/rooms/client 已物理删除')
} else {
  bad('旧客户端路径仍存在或 workspaceCwd 缺 canonicalKey')
}

console.log('\n=== 汇总 ===')
console.log(passed + ' 通过，' + (failed ? '存在失败' : '全部通过'))
if (failed) process.exit(1)
console.log('全部通过 ✅ — 原生工作区键分桶与祖先隔离契约生效')
