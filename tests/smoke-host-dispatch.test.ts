// smoke-host-dispatch.test.ts — Sidecar HTTP Web 通道与服务装配端到端冒烟（阶段四单核无兼容旧壳适配）
// 验证 createSidecarAssembly + createSidecarServices + createWebRouteHandler 的 HTTP 路由与信封契约：
//   1. POST /api/v1/logs.status → 200 { ok: true, data: { enabled, ... } }；未知端点返回 404 false；
//   2. /api/v1/workspace.selectBackend + /api/v1/workspace.labelColors.list + /api/v1/workspace.labelColors.save
//      在隔离临时工作区（os.tmpdir()）上完成真实分派，非法入参拦截在 invalid_input / 400 档；
//   3. 已退役旧 /rpc 与 DSH 命名守护端点不再存在于分发表中（404）。
// 用法: node --import ./scripts/ts-hook.mts tests/smoke-host-dispatch.test.ts
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createSidecarAssembly } from '../src/server/assembly.js'
import { createSidecarServices } from '../src/server/services/index.js'
import { createWebRouteHandler } from '../src/server/http/web-routes.js'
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
const webHandler = createWebRouteHandler(services)
const server = http.createServer(async (req, res) => {
  const handled = await webHandler(req, res)
  if (!handled) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }))
  }
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
const addr = server.address() as { port: number }
const baseUrl = `http://127.0.0.1:${addr.port}`

const requestApi = async (
  method: 'GET' | 'POST',
  routePath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> => {
  const res = await fetch(baseUrl + routePath, {
    method,
    headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  })
  const json = (await res.json()) as Record<string, unknown>
  return { status: res.status, json }
}

try {
  // 1. 开关读与未知端点 404
  {
    const res = await requestApi('POST', '/api/v1/logs.status', {})
    console.log('  logs.status 结果:', JSON.stringify(res.json))
    const data = (res.json.data as Record<string, unknown>) || {}
    check(res.status === 200 && res.json.ok === true && typeof data.enabled === 'boolean', 'POST /api/v1/logs.status ok=true')

    const bad = await requestApi('POST', '/api/v1/nonexistent', {})
    check(bad.status === 404 && bad.json.ok === false, '未知 /api/v1 端点返回 404 ok=false')
  }

  // 2. #627 标签配色与工作区绑定路径（隔离临时目录，绝不读写仓库根目录）
  {
    const bind = await requestApi('POST', '/api/v1/workspace.selectBackend', { cwd: wsDir, backendId: 'markdown' })
    check(bind.status === 200 && bind.json.ok === true, '前置：通过 /api/v1/workspace.selectBackend 显式绑到 markdown 后端')

    const rl = await requestApi('POST', '/api/v1/workspace.labelColors.list', { cwd: wsDir })
    console.log('  labelColors.list 结果:', JSON.stringify(rl.json))
    check(typeof rl.json.ok === 'boolean', '/api/v1/workspace.labelColors.list 回了一个信封（ok 是布尔值）')
    check(
      rl.json.ok === true
        ? Array.isArray((rl.json.data as Record<string, unknown>)?.rows)
        : (!!rl.json.error && typeof (rl.json.error as Record<string, unknown>).code === 'string'),
      'labelColors.list 信封与 ok 自洽：成功带 rows 数组，失败带 error.code',
    )

    const rs = await requestApi('POST', '/api/v1/workspace.labelColors.save', {
      cwd: wsDir,
      changes: [{ name: 'bug', color: '9d7cd8' }],
    })
    console.log('  labelColors.save 结果:', JSON.stringify(rs.json))
    check(typeof rs.json.ok === 'boolean', '/api/v1/workspace.labelColors.save 回了一个信封（ok 是布尔值）')
    check(
      rs.json.ok === true
        ? (typeof (rs.json.data as Record<string, unknown>)?.updated === 'number' &&
          typeof (rs.json.data as Record<string, unknown>)?.skipped === 'number')
        : (!!rs.json.error && typeof (rs.json.error as Record<string, unknown>).code === 'string'),
      'labelColors.save 信封与 ok 自洽：成功带 updated/skipped，失败带 error.code',
    )

    const rsBad = await requestApi('POST', '/api/v1/workspace.labelColors.save', {
      cwd: wsDir,
      changes: '不是一批改动',
    })
    const rsBadErr = (rsBad.json.error as Record<string, unknown>) || {}
    check(rsBad.status === 400 && rsBad.json.ok === false && rsBadErr.code === 'invalid_input', '非法 changes 入参 → 400 invalid_input')
  }

  // 3. 已退役旧 RPC 路径与命名守护端点确认不再暴露
  {
    const retiredRpc = await requestApi('POST', '/rpc', { method: 'wf.namingPlan', args: {} })
    const retiredPlan = await requestApi('POST', '/api/v1/wf.namingPlan', {})
    check(retiredRpc.status === 404 && retiredPlan.status === 404, '已退役 /rpc 与 DSH 命名守护端点不再暴露（均 404）')
  }
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await assembly.dispose()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(failures ? `\ndispatch 冒烟失败 ${failures} 项` : '\ndispatch 冒烟全部通过')
printGateResult('smoke-host-dispatch', total, failures ? 1 : 0)
process.exit(failures ? 1 : 0)
