// smoke-host-dispatch.test.ts — Sidecar 宿主分发端到端冒烟（阶段三去 DSH 壳适配）
// 验证 createSidecarAssembly + createSidecarServices + createLegacyRpcCompatController 的 RPC 路由与处理器信封契约：
//   1. wf.logGetSwitch → { ok: true, enabled, ... }；未知端点返回错误信封（或抛错被 handleRpc 捕获为 ok:false）；
//   2. wf.bind + wf.listLabels + wf.setLabelColors 在隔离临时工作区（os.tmpdir()）上完成真实分派，
//      成功带 labels / applied+failed，失败带 error.kind，非法入参拦截在 parse 档；
//   3. 已退役的 DSH 命名守护端点（namingPlan / registerNewSessionWatcher）不再存在于分发表中。
// 用法: node --import ./scripts/ts-hook.mts tests/smoke-host-dispatch.test.ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSidecarAssembly } from '../src/server/assembly.js'
import { createSidecarServices } from '../src/server/services/index.js'
import { createLegacyRpcCompatController } from '../src/server/http/legacy-rpc-compat.js'
import { printGateResult } from './lib/gate-result.ts'

let total = 0
let failures = 0
const check = (ok: unknown, msg: string): void => {
  total++
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failures++
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-host-dispatch-'))
const wsDir = path.join(tmpRoot, 'ws')
fs.mkdirSync(path.join(wsDir, '.scratch'), { recursive: true })
fs.mkdirSync(path.join(wsDir, 'docs', 'agents'), { recursive: true })

const assembly = await createSidecarAssembly({
  dataDir: path.join(tmpRoot, 'data'),
  homeDir: path.join(tmpRoot, 'home'),
  stderrWrite: () => {},
})
const services = createSidecarServices(assembly)
const controller = createLegacyRpcCompatController(services)

const dispatchOnce = async (method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  return controller.handleRpc({ method, args })
}

const callHandler = async (method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const env = await dispatchOnce(method, args)
  const val = env && typeof env.value === 'object' && env.value !== null ? (env.value as Record<string, unknown>) : env
  return val
}

try {
  // 1. 开关读与未知端点错误信封
  {
    const res = await dispatchOnce('wf.logGetSwitch', {})
    console.log('  logGetSwitch 结果:', JSON.stringify(res))
    const val = (res.value as Record<string, unknown>) || {}
    check(res.ok === true && val.ok === true, 'wf.logGetSwitch dispatch ok=true')

    const bad = await callHandler('wf.nonexistent', {})
    check(bad.ok === false && typeof bad.error === 'string' && bad.error.length > 0, '未知端点 ok=false（错误信封）')
  }

  // 2. #627 标签配色与工作区绑定路径（隔离临时目录，绝不读写仓库根目录）
  {
    const bind = await callHandler('wf.bind', { cwd: wsDir, backendId: 'markdown' })
    check(!!bind && bind.ok === true, '前置：把临时工作区显式绑到 markdown 后端')

    const listEnv = await dispatchOnce('wf.listLabels', { cwd: wsDir })
    check(listEnv.ok === true, 'wf.listLabels 经兼容控制器命中处理器')
    const rl = await callHandler('wf.listLabels', { cwd: wsDir })
    console.log('  listLabels 结果:', JSON.stringify(rl))
    check(typeof rl.ok === 'boolean', 'wf.listLabels 回了一个信封（ok 是布尔值）')
    check(
      rl.ok === true
        ? Array.isArray(rl.labels)
        : (!!rl.error && typeof (rl.error as Record<string, unknown>).kind === 'string'),
      'wf.listLabels 的信封与 ok 自洽：成功带 labels 数组，失败带 error.kind',
    )

    const writeEnv = await dispatchOnce('wf.setLabelColors', {
      cwd: wsDir,
      changes: [{ name: 'bug', color: '9d7cd8' }],
    })
    check(writeEnv.ok === true, 'wf.setLabelColors 经兼容控制器命中处理器')
    const rs = await callHandler('wf.setLabelColors', {
      cwd: wsDir,
      changes: [{ name: 'bug', color: '9d7cd8' }],
    })
    console.log('  setLabelColors 结果:', JSON.stringify(rs))
    check(typeof rs.ok === 'boolean', 'wf.setLabelColors 回了一个信封（ok 是布尔值）')
    check(
      rs.ok === true
        ? (Array.isArray(rs.applied) && Array.isArray(rs.failed))
        : (!!rs.error && typeof (rs.error as Record<string, unknown>).kind === 'string'),
      'wf.setLabelColors 的信封与 ok 自洽：成功带 applied/failed，失败带 error.kind',
    )

    const rsBad = await callHandler('wf.setLabelColors', {
      cwd: wsDir,
      changes: '不是一批改动',
    })
    const rsBadErr = (rsBad.error as Record<string, unknown>) || {}
    check(rsBad.ok === false && rsBadErr.kind === 'parse', 'wf.setLabelColors 收到不是一批改动 → parse 档')
  }

  // 3. 已退役命名守护端点确认不再暴露
  {
    const retiredPlan = await callHandler('wf.namingPlan', {})
    const retiredWatch = await callHandler('wf.registerNewSessionWatcher', {})
    check(retiredPlan.ok === false, '已退役 DSH namingPlan 不再响应')
    check(retiredWatch.ok === false, '已退役 DSH registerNewSessionWatcher 不再响应')
  }
} finally {
  await assembly.dispose()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(failures ? `\ndispatch 冒烟失败 ${failures} 项` : '\ndispatch 冒烟全部通过')
printGateResult('smoke-host-dispatch', total, failures ? 1 : 0)
process.exit(failures ? 1 : 0)
