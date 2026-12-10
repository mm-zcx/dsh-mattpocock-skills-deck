#!/usr/bin/env node
/**
 * verify-683-choice-rev.js —— F1 的「修订号那条线」退役终验（#1003 / Sidecar 原生适配）。
 *
 * 守护三条领域不变量：
 *   - A：用户选择只写工作区配置（Sidecar workspace.selectBackend -> workspace.handleBind），不带版本号/标记；
 *   - B：全仓扫描 src/ 下没有任何一处还提到 baseRev；
 *   - C/G：原生前端 buildCandidateViews 与 ClientStore 只认检测结果与后端真值，不从 localStorage 读旧镜像；
 *   - F：反证 —— 把实现做坏或临时副本塞回 baseRev 时，扫描与断言当场变红。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClientStore } from '../src/web/state/store.ts'
import { buildCandidateViews } from '../src/web/features/checks/checks-model.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
let passed = 0
let failed = 0
const check = (ok: unknown, msg: string): void => {
  if (ok) { console.log('  PASS ' + msg); passed++ }
  else { console.log('  FAIL ' + msg); failed++ }
}

const scanBaseRev = function (rootDir: string): string[] {
  const hits: string[] = []
  const walk = function (dir: string): void {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); return }
      if (!/\.(js|mjs|cjs|ts|tsx|mts)$/.test(e.name)) return
      fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach(function (line, i) {
        if (line.includes('baseRev')) hits.push(path.relative(ROOT, p) + ':' + (i + 1))
      })
    })
  }
  walk(rootDir)
  return hits
}

console.log('修订号那条线已退役门禁（#1003：无标记、无版本位；宿主读文件 + Sidecar 原生前端）')

check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 壳已物理删除')

// ── A 选择契约无 baseRev / userPicked ──
{
  const wsSvcSrc = fs.readFileSync(path.join(ROOT, 'src/server/services/workspace-service.ts'), 'utf8')
  const wsCwdSrc = fs.readFileSync(path.join(ROOT, 'src/host/workspaceCwd.ts'), 'utf8')
  check(wsSvcSrc.includes('assembly.workspace.handleBind') && !wsSvcSrc.includes('baseRev') && !wsSvcSrc.includes('userPicked'),
    'workspace-service.ts 通过 handleBind 写入工作区文件，不含 baseRev 或 userPicked')
  check(!wsCwdSrc.includes('baseRev') && !wsCwdSrc.includes('userPicked'),
    'workspaceCwd.ts 不再处理 baseRev / userPicked 修订号仲裁字段')
}

// ── B 全仓扫描：src/ 下没有任何一处还提到 baseRev（#1003 收尾）──
{
  const hits = scanBaseRev(path.join(ROOT, 'src'))
  check(hits.length === 0, 'src/ 下 0 处提到 baseRev（版本位那根管子已拔净）—— 实得 ' + (hits.length ? hits.join('、') : '0 处'))
}

// ── C/G 原生前端只认服务端探测与快照真值，不拿浏览器镜像垫底 ──
{
  const cands = buildCandidateViews(
    {
      cwd: 'D:\\x',
      backendId: 'gitlab',
      source: 'explicit',
      candidates: [{ id: 'github', available: true }, { id: 'gitlab', available: true }, { id: 'markdown', available: true }],
    },
    'github',
    'zh',
  )
  const active = cands.filter((c) => c.active).map((c) => c.id)
  check(JSON.stringify(active) === JSON.stringify(['gitlab']),
    'detect.backendId 优先于旧快照占位，照宿主的来：' + JSON.stringify(active))

  const fallbackCands = buildCandidateViews(null, null, 'zh')
  check(fallbackCands.every((c) => !c.active), '还没回话时任何后端都不算选中（无旧 localStorage 镜像垫底）')

  const store = createClientStore()
  store.applySnapshotRead('D:\\x', { cwd: 'D:\\x', rev: 5, backendId: 'markdown', snapshot: { issues: [], maps: [] } } as any)
  const b = store.getWorkspaceBucket('D:\\x')
  check(!!b && b.backendId === 'markdown' && !('userPicked' in b) && !('baseRev' in b),
    'ClientStore 只存服务端回传的 backendId，不存 userPicked / baseRev')

  const webDir = path.join(ROOT, 'src/web')
  const webStack = [webDir]
  const lsMirrorHits: string[] = []
  while (webStack.length) {
    const dir = webStack.pop() as string
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) { webStack.push(p); continue }
      if (!/\.(ts|tsx)$/.test(ent.name)) continue
      const t = fs.readFileSync(p, 'utf8')
      if (/getCachedSelection|selectionByCwd|dsws\.selection/.test(t)) lsMirrorHits.push(path.relative(ROOT, p))
    }
  }
  check(lsMirrorHits.length === 0, 'src/web 全目录无旧本地选择镜像残留', lsMirrorHits)
}

// ── F 反证 ──
{
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-683-rev-scan-'))
  fs.writeFileSync(path.join(probeDir, 'with-baserev.ts'), 'const x = { baseRev: 0 }\n', 'utf8')
  const hits = scanBaseRev(probeDir)
  check(hits.length === 1, '反证 F4 成立：塞回一处 baseRev 后扫描当场点名 —— 实得 ' + hits.length + ' 处')
  try { fs.rmSync(probeDir, { recursive: true, force: true }) } catch (e) {}
}

console.log('')
console.log(failed ? '存在失败 — verify-683-choice-rev 未通过（' + passed + ' 项通过、' + failed + ' 项失败）' : '全部通过 — 修订号那条线门禁生效（' + passed + ' 项断言）')
process.exit(failed ? 1 : 0)
