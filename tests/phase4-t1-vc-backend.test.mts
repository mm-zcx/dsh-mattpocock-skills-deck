/**
 * tests/phase4-t1-vc-backend.test.mts —— 阶段四波次一 #01 端到端集成测试
 *
 * 验证范围：
 *   1. 69 条 VC_ROUTES 与 createVersionControl 返回的 69 条 handleGit* 方法形成精确 1:1 双射，
 *      全部合并进 WEB_ROUTES（POST、零通配符、零路径参数），绝不暴露 17 个内部票据表/runGitCommand；
 *   2. 进程内唯一懒初始化 getVersionControl() 单例性、HTTP 404/405/401/400 安全防线、非 Git 目录结构化透出；
 *   3. 只读链路：真实临时 git init 仓库下 vc.firstScreen / vc.status / vc.diff / vc.log / vc.branches.read / vc.commit.form；
 *   4. 三段式写安全契约：无票/伪票拦截、先预检签票再执行真实落盘（vc.write.check + vc.stage + vc.commit 与 vc.branch.check + vc.branch.write）；
 *   5. 长任务通道：vc.task.start / vc.task.query（透传 X-Sidecar-Background-Poll: 1）/ vc.task.cancel、
 *      本地 bare 仓库 vc.clone.check + vc.clone.write 完整闭环、任务记录只落 ${dataDir}/cache 且工作区与插件目录零污染。
 */

import * as assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'

import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { createWebRouteHandler, registerWebRoutes, type SidecarAppLike } from '../src/server/http/web-routes.js'
import { createSidecarServices } from '../src/server/services/index.js'
import {
  VC_ROUTE_HANDLERS,
  VC_ROUTES,
  WEB_ROUTES,
} from '../src/shared/api-contract/index.js'

const WEB_TOKEN = 'test-web-sidecar-token-phase4-t1'

function runGitCli(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  })
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败 (exit=${res.status}): ${res.stderr || res.stdout}`)
  }
  return (res.stdout || '').trim()
}

async function seedBundledSkills(pluginRoot: string): Promise<void> {
  const enDir = path.join(pluginRoot, 'skills', 'wayfinder')
  const zhDir = path.join(pluginRoot, 'skills-zh', 'wayfinder')
  await fsp.mkdir(enDir, { recursive: true })
  await fsp.mkdir(zhDir, { recursive: true })
  await fsp.writeFile(path.join(enDir, 'SKILL.md'), '# wayfinder\n', 'utf8')
  await fsp.writeFile(path.join(zhDir, 'SKILL.md'), '# wayfinder zh\n', 'utf8')
}

async function initGitRepo(repoDir: string): Promise<void> {
  await fsp.mkdir(repoDir, { recursive: true })
  runGitCli(repoDir, ['init'])
  runGitCli(repoDir, ['config', 'user.name', 'Phase4 Tester'])
  runGitCli(repoDir, ['config', 'user.email', 'phase4-tester@example.com'])
  await fsp.writeFile(path.join(repoDir, 'README.md'), '# Phase4 VC Repo\nline1\n', 'utf8')
  runGitCli(repoDir, ['add', 'README.md'])
  runGitCli(repoDir, ['commit', '-m', 'chore: initial commit for phase4'])
}

interface TestHarness {
  readonly baseUrl: string
  readonly rootDir: string
  readonly pluginRoot: string
  readonly dataDir: string
  readonly cacheDir: string
  readonly repoDir: string
  readonly bareRepoDir: string
  readonly nonGitDir: string
  readonly assembly: SidecarAssembly
  readonly services: ReturnType<typeof createSidecarServices>
  close(): Promise<void>
}

async function startHarness(): Promise<TestHarness> {
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p4-t1-vc-'))
  const pluginRoot = path.join(rootDir, 'plugin-root')
  const dataDir = path.join(rootDir, 'plugin-data')
  const homeDir = path.join(rootDir, 'home')
  const repoDir = path.join(rootDir, 'demo-repo')
  const bareRepoDir = path.join(rootDir, 'upstream-bare.git')
  const nonGitDir = path.join(rootDir, 'plain-dir')

  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await fsp.mkdir(nonGitDir, { recursive: true })
  await seedBundledSkills(pluginRoot)
  await initGitRepo(repoDir)
  runGitCli(rootDir, ['clone', '--bare', repoDir, bareRepoDir])

  const assembly = await createSidecarAssembly({
    pluginRoot,
    dataDir,
    homeDir,
    pluginVersion: '2.0.0-p4-t1',
    stderrWrite: () => {},
  })
  const services = createSidecarServices(assembly)
  const handleWeb = createWebRouteHandler(services, { webToken: WEB_TOKEN })

  const server = http.createServer(async (req, res) => {
    try {
      if (await handleWeb(req, res)) return
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: { code: 'workspace_not_found', message: 'Not Found' } }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: String(err) }))
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    rootDir,
    pluginRoot,
    dataDir,
    cacheDir: assembly.ports.env.cacheDir,
    repoDir,
    bareRepoDir,
    nonGitDir,
    assembly,
    services,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

async function httpJson<T = Record<string, unknown>>(
  baseUrl: string,
  routePath: string,
  init: {
    method?: string
    body?: unknown
    headers?: Record<string, string>
    token?: string | null
  } = {},
): Promise<{ status: number; headers: Headers; data: T }> {
  const method = init.method ?? 'POST'
  const headers: Record<string, string> = { ...(init.headers || {}) }
  if (init.token !== null) {
    headers['X-Sidecar-Token'] = init.token ?? WEB_TOKEN
  }

  let bodyStr: string | undefined
  if (init.body !== undefined) {
    bodyStr = JSON.stringify(init.body)
    headers['Content-Type'] = 'application/json'
  } else if (method === 'POST') {
    bodyStr = '{}'
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  })
  const data = (await response.json()) as T
  return { status: response.status, headers: response.headers, data }
}

describe('阶段四波次一 #01：Git 69 条 /api/v1/vc.* 契约、后端服务挂载与长任务通道端到端验证', async () => {
  const h = await startHarness()

  after(async () => {
    await h.close()
  })

  it('1. 69 条 VC_ROUTES 与 createVersionControl 的 69 条 handleGit* 形成 1:1 双射且零暴露 17 个内部键', async () => {
    // 单例懒初始化：多次获取返回同一进程内实例
    const rawA = h.assembly.getVersionControl()
    const rawB = h.services.versionControl.getRawInstance()
    assert.equal(rawA, rawB, 'getVersionControl() 与 getRawInstance() 必须返回进程内同一单例')

    const allRawKeys = Object.keys(rawA)
    const rawHandleKeys = allRawKeys.filter((k) => k.startsWith('handleGit')).sort()
    const rawInternalKeys = allRawKeys.filter((k) => !k.startsWith('handleGit')).sort()

    assert.equal(rawHandleKeys.length, 69, `createVersionControl 应精确包含 69 条 handleGit* 方法，实得 ${rawHandleKeys.length}`)
    assert.equal(rawInternalKeys.length, 17, `createVersionControl 内部非电话键应为 17 个，实得 ${rawInternalKeys.length}`)

    const vcRouteDescriptors = Object.values(VC_ROUTES)
    assert.equal(vcRouteDescriptors.length, 69, 'VC_ROUTES 必须精确声明 69 条路由')

    const handlerEntries = Object.entries(VC_ROUTE_HANDLERS)
    assert.equal(handlerEntries.length, 69, 'VC_ROUTE_HANDLERS 必须精确映射 69 条路由')

    const routePaths = vcRouteDescriptors.map((r) => r.path).sort()
    const mappedPaths = Object.keys(VC_ROUTE_HANDLERS).sort()
    assert.deepEqual(routePaths, mappedPaths, 'VC_ROUTES 与 VC_ROUTE_HANDLERS 路径集合必须完全一致')

    const mappedHandlers = Object.values(VC_ROUTE_HANDLERS).sort()
    assert.deepEqual(mappedHandlers, rawHandleKeys, 'VC_ROUTE_HANDLERS 必须与 69 条 handleGit* 形成 1:1 双射')
    assert.equal(new Set(mappedHandlers).size, 69, '禁止多个路径映射到同一 handleGit* 或存在重复')

    // 合并到 WEB_ROUTES 且全部为 POST + 精确路径
    const webPaths = new Set(Object.values(WEB_ROUTES).map((r) => r.path))
    for (const r of vcRouteDescriptors) {
      assert.match(r.path, /^\/api\/v1\/vc\.[a-zA-Z0-9.]+$/)
      assert.equal(r.method, 'POST')
      assert.equal(r.path.includes('*'), false)
      assert.equal(r.path.includes(':'), false)
      assert.equal(webPaths.has(r.path), true, `WEB_ROUTES 缺少 ${r.path}`)
    }

    // SidecarAppLike 注册数量对齐
    const appRoutes = new Map<string, string>()
    const mockApp: SidecarAppLike = {
      api(routePath, _handler, method) {
        appRoutes.set(routePath, method || 'GET')
      },
    }
    registerWebRoutes(mockApp, h.services, { webToken: WEB_TOKEN })
    assert.equal(appRoutes.size, Object.keys(WEB_ROUTES).length)

    // 17 个内部键绝不注册成 HTTP 路由（一律返回 404）
    for (const internalKey of rawInternalKeys) {
      assert.equal(webPaths.has(`/api/v1/vc.${internalKey}`), false, `禁止暴露内部键 ${internalKey}`)
    }
    for (const forbiddenPath of [
      '/api/v1/vc.writeTickets',
      '/api/v1/vc.runGitCommand',
      '/api/v1/vc.tickets',
      '/api/v1/vc.branchTickets',
      '/api/v1/vc.changesTickets',
      '/api/v1/vc.getRawInstance',
    ]) {
      const res = await httpJson(h.baseUrl, forbiddenPath, { body: { cwd: h.repoDir } })
      assert.equal(res.status, 404, `内部路由 ${forbiddenPath} 必须返回 404`)
    }

    // HTTP 护栏：GET 请求 405、无令牌 401、路径穿越 cwd 拦截 400、非 Git 目录结构化透出 200
    const method405 = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/vc.status',
      { method: 'GET' },
    )
    assert.equal(method405.status, 405)
    assert.equal(method405.data.error.code, 'invalid_input')

    const noToken401 = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/vc.status',
      { body: { cwd: h.repoDir }, token: null },
    )
    assert.equal(noToken401.status, 401)
    assert.equal(noToken401.data.error.code, 'auth_required')

    const badCwd = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/vc.status',
      { body: { cwd: `${h.repoDir}/../escape` } },
    )
    assert.equal(badCwd.status, 400)
    assert.equal(badCwd.data.error.code, 'invalid_input')

    const nonGitStatus = await httpJson<{
      ok: boolean
      data: { ok: boolean; error?: { kind?: string; message?: string } }
    }>(h.baseUrl, '/api/v1/vc.status', { body: { cwd: h.nonGitDir } })
    assert.equal(nonGitStatus.status, 200)
    assert.equal(nonGitStatus.data.ok, true)
    assert.equal(nonGitStatus.data.data.ok, false)
    assert.equal(nonGitStatus.data.data.error?.kind, 'not-repo')

    const missingDirFirstScreen = await httpJson<{
      ok: boolean
      data: {
        ok: boolean
        firstScreen: {
          slices: {
            workspace: { state: string; error?: { kind?: string } | null }
          }
        }
      }
    }>(h.baseUrl, '/api/v1/vc.firstScreen', {
      body: { cwd: path.join(h.rootDir, 'not-created-yet') },
    })
    assert.equal(missingDirFirstScreen.status, 200)
    assert.equal(missingDirFirstScreen.data.ok, true)
    assert.equal(missingDirFirstScreen.data.data.ok, true)
    assert.equal(missingDirFirstScreen.data.data.firstScreen.slices.workspace.state, 'err')
    assert.ok(missingDirFirstScreen.data.data.firstScreen.slices.workspace.error?.kind)
  })

  it('2. 只读链路：vc.firstScreen / vc.status / vc.diff / vc.log / vc.branches.read / vc.commit.form 返回真实仓库数据', async () => {
    // 制造一处已跟踪改动，确保 status 与 diff 均有真实内容
    await fsp.writeFile(path.join(h.repoDir, 'README.md'), '# Phase4 VC Repo\nline1\nline2-modified\n', 'utf8')

    const firstScreen = await httpJson<{
      ok: boolean
      data: {
        ok: boolean
        firstScreen: {
          contract: string
          slices: {
            workspace: {
              state: string
              data: { identity: { branch: string | null; worktreePath: string }; branches: Array<{ short: string }> }
            }
            changes: { state: string; data: { unstaged: Array<{ path: string }> } }
            history: { state: string; data: { commits: Array<{ subject: string }> } }
          }
        }
      }
    }>(h.baseUrl, '/api/v1/vc.firstScreen', { body: { cwd: h.repoDir } })
    assert.equal(firstScreen.status, 200)
    assert.equal(firstScreen.data.ok, true)
    assert.equal(firstScreen.data.data.ok, true)
    assert.equal(firstScreen.data.data.firstScreen.contract, 'version-control.first-screen')
    const { slices } = firstScreen.data.data.firstScreen
    assert.equal(slices.workspace.state, 'ok')
    assert.ok(slices.workspace.data.identity.branch)
    assert.equal(slices.history.state, 'ok')
    assert.ok(slices.history.data.commits.some((c) => c.subject.includes('initial commit for phase4')))
    assert.equal(slices.changes.state, 'ok')
    assert.ok(slices.changes.data.unstaged.some((f) => f.path === 'README.md'))

    const status = await httpJson<{
      ok: boolean
      data: { ok: boolean; screen: { unstagedCount: number } }
    }>(h.baseUrl, '/api/v1/vc.status', { body: { cwd: h.repoDir } })
    assert.equal(status.status, 200)
    assert.equal(status.data.ok, true)
    assert.equal(status.data.data.ok, true)
    assert.equal(status.data.data.screen.unstagedCount >= 1, true)

    const diff = await httpJson<{ ok: boolean; data: { ok: boolean } }>(
      h.baseUrl,
      '/api/v1/vc.diff',
      { body: { cwd: h.repoDir, path: 'README.md', staged: false } },
    )
    assert.equal(diff.status, 200)
    assert.equal(diff.data.ok, true)
    assert.equal(diff.data.data.ok, true)
    assert.match(JSON.stringify(diff.data.data), /line2-modified/)

    const logRes = await httpJson<{
      ok: boolean
      data: { ok: boolean; commits: Array<{ oid: string; subject: string }> }
    }>(h.baseUrl, '/api/v1/vc.log', { body: { cwd: h.repoDir, count: 10, skip: 0 } })
    assert.equal(logRes.status, 200)
    assert.equal(logRes.data.ok, true)
    assert.equal(logRes.data.data.ok, true)
    assert.equal(logRes.data.data.commits.length, 1)
    assert.equal(logRes.data.data.commits[0].subject, 'chore: initial commit for phase4')

    const branchesRes = await httpJson<{
      ok: boolean
      data: { ok: boolean; branches: Array<{ name: string; current: boolean }> }
    }>(h.baseUrl, '/api/v1/vc.branches.read', { body: { cwd: h.repoDir } })
    assert.equal(branchesRes.status, 200)
    assert.equal(branchesRes.data.ok, true)
    assert.equal(branchesRes.data.data.ok, true)
    assert.ok(branchesRes.data.data.branches.some((b) => Boolean(b.name) && b.current === true))

    const commitForm = await httpJson<{
      ok: boolean
      data: { ok: boolean; identity?: { name?: string; email?: string } }
    }>(h.baseUrl, '/api/v1/vc.commit.form', { body: { cwd: h.repoDir } })
    assert.equal(commitForm.status, 200)
    assert.equal(commitForm.data.ok, true)
    assert.equal(commitForm.data.data.ok, true)
    assert.equal(commitForm.data.data.identity?.name, 'Phase4 Tester')
    assert.equal(commitForm.data.data.identity?.email, 'phase4-tester@example.com')
  })

  it('3. 三段式写安全契约：无票/伪票拒绝；预检签票后 vc.stage / vc.commit / vc.branch.write 真实落盘', async () => {
    const newFile = 'phase4-note.txt'
    await fsp.writeFile(path.join(h.repoDir, newFile), 'hello phase 4\n', 'utf8')

    // 3a. 无票/伪造票据调 vc.commit 必须被明确拒绝，且 HEAD 不变
    const headBefore = runGitCli(h.repoDir, ['rev-parse', 'HEAD'])

    const commitNoTicket = await httpJson<{
      ok: boolean
      data: { ok: boolean; error?: { kind?: string; reason?: string } }
    }>(h.baseUrl, '/api/v1/vc.commit', {
      body: { cwd: h.repoDir, requestId: 'rq-no-ticket-1', message: 'should fail' },
    })
    assert.equal(commitNoTicket.status, 200)
    assert.equal(commitNoTicket.data.ok, true)
    assert.equal(commitNoTicket.data.data.ok, false)
    assert.ok(commitNoTicket.data.data.error?.reason)

    const commitForgedTicket = await httpJson<{
      ok: boolean
      data: { ok: boolean; error?: { kind?: string; reason?: string } }
    }>(h.baseUrl, '/api/v1/vc.commit', {
      body: { cwd: h.repoDir, ticketId: 'forged-ticket-999', requestId: 'rq-forged-1', message: 'should fail' },
    })
    assert.equal(commitForgedTicket.status, 200)
    assert.equal(commitForgedTicket.data.ok, true)
    assert.equal(commitForgedTicket.data.data.ok, false)
    assert.equal(commitForgedTicket.data.data.error?.reason, 'ticket-missing')
    assert.equal(runGitCli(h.repoDir, ['rev-parse', 'HEAD']), headBefore)

    // 3b. vc.stage 暂存文件 -> vc.write.check 拿票 -> vc.commit 真实落盘
    const stageRes = await httpJson<{
      ok: boolean
      data: { ok: boolean; staged?: string[] }
    }>(h.baseUrl, '/api/v1/vc.stage', {
      body: { cwd: h.repoDir, paths: [newFile, 'README.md'] },
    })
    assert.equal(stageRes.status, 200)
    assert.equal(stageRes.data.ok, true)
    assert.equal(stageRes.data.data.ok, true)

    const commitMessage = 'feat: verify phase4 vc stage and commit'
    const writeCheck = await httpJson<{
      ok: boolean
      data: { ok: boolean; ticket?: { id: string; op: string } }
    }>(h.baseUrl, '/api/v1/vc.write.check', {
      body: { cwd: h.repoDir, op: 'commit', message: commitMessage },
    })
    assert.equal(writeCheck.status, 200)
    assert.equal(writeCheck.data.ok, true)
    assert.equal(writeCheck.data.data.ok, true)
    const commitTicketId = writeCheck.data.data.ticket?.id
    assert.ok(commitTicketId, 'vc.write.check 必须返回真实 ticket.id')

    const commitRes = await httpJson<{
      ok: boolean
      data: { ok: boolean; committed?: boolean; headBefore?: string; headAfter?: string }
    }>(h.baseUrl, '/api/v1/vc.commit', {
      body: {
        cwd: h.repoDir,
        ticketId: commitTicketId,
        requestId: 'rq-commit-real-1',
        message: commitMessage,
      },
    })
    assert.equal(commitRes.status, 200)
    assert.equal(commitRes.data.ok, true)
    assert.equal(commitRes.data.data.ok, true)
    assert.equal(commitRes.data.data.committed, true)
    assert.equal(commitRes.data.data.headBefore, headBefore)
    assert.notEqual(commitRes.data.data.headAfter, headBefore)
    assert.equal(runGitCli(h.repoDir, ['log', '-1', '--pretty=%s']), 'feat: verify phase4 vc stage and commit')

    // 3c. 分支写安全契约：伪票拒绝 -> vc.branch.check 拿票 -> vc.branch.write 创建真实分支
    const branchForged = await httpJson<{
      ok: boolean
      data: { ok: boolean; error?: { reason?: string } }
    }>(h.baseUrl, '/api/v1/vc.branch.write', {
      body: {
        cwd: h.repoDir,
        op: 'create',
        name: 'feat/p4-branch',
        ticketId: 'forged-branch-ticket',
        requestId: 'rq-branch-forged-1',
      },
    })
    assert.equal(branchForged.status, 200)
    assert.equal(branchForged.data.ok, true)
    assert.equal(branchForged.data.data.ok, false)
    assert.equal(branchForged.data.data.error?.reason, 'ticket-missing')

    const branchCheck = await httpJson<{
      ok: boolean
      data: { ok: boolean; ticket?: { id: string } }
    }>(h.baseUrl, '/api/v1/vc.branch.check', {
      body: { cwd: h.repoDir, op: 'create', name: 'feat/p4-branch' },
    })
    assert.equal(branchCheck.status, 200)
    assert.equal(branchCheck.data.ok, true)
    assert.equal(branchCheck.data.data.ok, true)
    const branchTicketId = branchCheck.data.data.ticket?.id
    assert.ok(branchTicketId)

    const branchWrite = await httpJson<{
      ok: boolean
      data: { ok: boolean; branch?: string }
    }>(h.baseUrl, '/api/v1/vc.branch.write', {
      body: {
        cwd: h.repoDir,
        op: 'create',
        name: 'feat/p4-branch',
        ticketId: branchTicketId,
        requestId: 'rq-branch-create-1',
      },
    })
    assert.equal(branchWrite.status, 200)
    assert.equal(branchWrite.data.ok, true)
    assert.equal(branchWrite.data.data.ok, true)
    assert.equal(branchWrite.data.data.branch, 'feat/p4-branch')

    const branchesAfter = await httpJson<{
      ok: boolean
      data: { ok: boolean; branches: Array<{ name: string }> }
    }>(h.baseUrl, '/api/v1/vc.branches.read', { body: { cwd: h.repoDir } })
    assert.ok(branchesAfter.data.data.branches.some((b) => b.name === 'feat/p4-branch'))
  })

  it('4. 长任务通道：vc.task.start / vc.task.query（背景轮询头）/ vc.task.cancel 与本地克隆，任务落盘 ${dataDir}/cache 零污染', async () => {
    // 4a. 启动安全轻量只读长任务 fsck
    const fsckStart = await httpJson<{
      ok: boolean
      data: { ok: boolean; task?: { taskId: string; state: string } }
    }>(h.baseUrl, '/api/v1/vc.task.start', {
      body: {
        cwd: h.repoDir,
        op: 'fsck',
        args: { mode: 'default' },
        requestId: 'rq-task-fsck-1',
      },
    })
    assert.equal(fsckStart.status, 200)
    assert.equal(fsckStart.data.ok, true)
    assert.equal(fsckStart.data.data.ok, true)
    const fsckTaskId = fsckStart.data.data.task?.taskId
    assert.ok(fsckTaskId)

    // 轮询 vc.task.query（携带 X-Sidecar-Background-Poll: 1）直至终态
    let fsckDone: { state: string; conclusion: string | null } | undefined
    for (let i = 0; i < 40; i += 1) {
      const q = await httpJson<{
        ok: boolean
        data: { ok: boolean; tasks: Array<{ taskId: string; state: string; conclusion: string | null }> }
      }>(h.baseUrl, '/api/v1/vc.task.query', {
        headers: { 'X-Sidecar-Background-Poll': '1' },
        body: { cwd: h.repoDir },
      })
      assert.equal(q.status, 200)
      assert.equal(q.headers.get('x-sidecar-background-poll'), '1', 'vc.task.query 必须透传 X-Sidecar-Background-Poll: 1')
      assert.equal(q.data.ok, true)
      assert.equal(q.data.data.ok, true)
      const found = q.data.data.tasks.find((t) => t.taskId === fsckTaskId)
      if (found && found.state === 'done') {
        fsckDone = found
        break
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.ok(fsckDone, 'fsck 长任务应在轮询窗口内结束')
    assert.equal(fsckDone.conclusion, 'succeeded')

    // 4b. 本地临时 bare 仓库走 vc.clone.check 预检，再通过 vc.task.start 执行本地 clone 长任务（零网络）
    const cloneTargetDir = path.join(h.rootDir, 'cloned-local-target')
    const cloneCheck = await httpJson<{
      ok: boolean
      data: { ok: boolean; ticket?: { id: string }; confirmRequired?: boolean }
    }>(h.baseUrl, '/api/v1/vc.clone.check', {
      body: { cwd: h.repoDir, op: 'start', url: h.bareRepoDir, dir: cloneTargetDir, offline: true },
    })
    assert.equal(cloneCheck.status, 200)
    assert.equal(cloneCheck.data.ok, true)
    assert.equal(cloneCheck.data.data.ok, true)
    assert.ok(cloneCheck.data.data.ticket?.id)

    const cloneStart = await httpJson<{
      ok: boolean
      data: { ok: boolean; task?: { taskId: string } }
    }>(h.baseUrl, '/api/v1/vc.task.start', {
      body: {
        cwd: h.repoDir,
        op: 'clone',
        args: { url: h.bareRepoDir, dir: cloneTargetDir },
        requestId: 'rq-clone-local-1',
      },
    })
    assert.equal(cloneStart.status, 200)
    assert.equal(cloneStart.data.ok, true)
    assert.equal(cloneStart.data.data.ok, true)
    const cloneTaskId = cloneStart.data.data.task?.taskId
    assert.ok(cloneTaskId)

    let cloneDone: { state: string; conclusion: string | null } | undefined
    for (let i = 0; i < 60; i += 1) {
      const q = await httpJson<{
        ok: boolean
        data: { ok: boolean; tasks: Array<{ taskId: string; state: string; conclusion: string | null }> }
      }>(h.baseUrl, '/api/v1/vc.task.query', {
        headers: { 'X-Sidecar-Background-Poll': '1' },
        body: { cwd: h.repoDir },
      })
      const found = q.data.data.tasks.find((t) => t.taskId === cloneTaskId)
      if (found && found.state === 'done') {
        cloneDone = found
        break
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.ok(cloneDone, 'clone 长任务应在轮询窗口内结束')
    assert.equal(cloneDone.conclusion, 'succeeded')
    assert.equal(fsSync.existsSync(path.join(cloneTargetDir, '.git', 'HEAD')), true)

    // 4c. 验证 vc.task.cancel 接口契约（对不存在任务返回 not-found，对已结束任务返回 conflict）
    const cancelMissing = await httpJson<{
      ok: boolean
      data: { ok: boolean; error?: { kind?: string; reason?: string } }
    }>(h.baseUrl, '/api/v1/vc.task.cancel', {
      body: { cwd: h.repoDir, taskId: 'nonexistent-task-id' },
    })
    assert.equal(cancelMissing.status, 200)
    assert.equal(cancelMissing.data.ok, true)
    assert.equal(cancelMissing.data.data.ok, false)
    assert.equal(cancelMissing.data.data.error?.kind, 'not-found')
    assert.equal(cancelMissing.data.data.error?.reason, 'no-such-task')

    const cancelEnded = await httpJson<{
      ok: boolean
      data: { ok: boolean; error?: { kind?: string; reason?: string } }
    }>(h.baseUrl, '/api/v1/vc.task.cancel', {
      body: { cwd: h.repoDir, taskId: fsckTaskId },
    })
    assert.equal(cancelEnded.status, 200)
    assert.equal(cancelEnded.data.ok, true)
    assert.equal(cancelEnded.data.data.ok, false)
    assert.equal(cancelEnded.data.data.error?.kind, 'conflict')
    assert.equal(cancelEnded.data.data.error?.reason, 'task-ended')

    // 4d. 验证任务记录确实落在 ${dataDir}/cache，且 Git 仓库与插件目录零污染
    const cacheEntries = await fsp.readdir(h.cacheDir)
    const taskRecordFiles = cacheEntries.filter((f) => f.startsWith('vc-task-events__') && f.endsWith('.json'))
    assert.ok(taskRecordFiles.length >= 1, `任务记录必须落在 ${h.cacheDir}，实得 ${JSON.stringify(cacheEntries)}`)

    const taskFileText = await fsp.readFile(path.join(h.cacheDir, taskRecordFiles[0]), 'utf8')
    assert.equal(taskFileText.includes(fsckTaskId), true)
    assert.equal(taskFileText.includes(cloneTaskId), true)
    assert.equal(taskFileText.includes(h.bareRepoDir), false, '任务记录文件不得落盘原始路径或参数原文')

    assert.equal(fsSync.existsSync(path.join(h.repoDir, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(h.pluginRoot, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(cloneTargetDir, '.dsh-mattskillsdeck-cache')), false)
  })
})
