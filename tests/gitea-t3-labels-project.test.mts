import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { fetchRepoLabels } from '../src/tracker/rooms/gitea/labels/shared.js'
import { listLabels } from '../src/tracker/rooms/gitea/labels/list.js'
import { setLabels } from '../src/tracker/rooms/gitea/labels/assign.js'
import { setLabelColors } from '../src/tracker/rooms/gitea/labels/colors.js'
import { initProject } from '../src/tracker/rooms/gitea/project/init-project.js'
import { giteaOriginOf } from '../src/tracker/rooms/gitea/repo/identity.js'
import { ERROR_KIND } from '../src/tracker/contract/vocabulary.js'
import { TRACKER_ERROR_STAGE } from '../src/tracker/contract/results.js'
import type { OpContext } from '../src/tracker/contract/contexts.js'
import type { RepositoryRef } from '../src/tracker/contract/entities.js'

const REPO: RepositoryRef = {
  backend: 'gitea',
  refId: 'mm-kzl/demo-app',
  name: 'demo-app',
  url: 'http://192.168.2.31/mm-kzl/demo-app',
}

interface ExecCall {
  cmd: string
  args: string[]
  cwd?: string
}

function extractApiRequest(args: string[]): { method: string; path: string; body?: unknown } {
  const path = args[1] || ''
  const xIdx = args.indexOf('-X')
  const method = xIdx >= 0 && args[xIdx + 1] ? args[xIdx + 1] : 'GET'
  const dIdx = args.indexOf('-d')
  const body = dIdx >= 0 && args[dIdx + 1] ? (JSON.parse(args[dIdx + 1]) as unknown) : undefined
  return { method, path, body }
}

function makeMockCtx(opts: {
  cwd?: string
  teaBin?: string | null
  gitBin?: string | null
  gitConfig?: string | null
  loginsOut?: string
  onExec?: (cmd: string, args: string[], runOpts?: unknown) => Promise<{ stdout: string; stderr: string; code: number }>
  onLog?: (level: string, event: string, data: Record<string, unknown>) => void
} = {}): { ctx: OpContext; calls: ExecCall[]; logs: Array<{ level: string; event: string; data: Record<string, unknown> }> } {
  const calls: ExecCall[] = []
  const logs: Array<{ level: string; event: string; data: Record<string, unknown> }> = []
  const gitConfig = opts.gitConfig === undefined ? null : opts.gitConfig
  const loginsOut =
    opts.loginsOut === undefined
      ? 'mm-kzl http://192.168.2.31 192.168.2.31 mm-kzl true\n'
      : opts.loginsOut

  const execFn = async (cmd: string, args: string[], runOpts?: unknown) => {
    const bag = (runOpts && typeof runOpts === 'object' ? runOpts : {}) as Record<string, unknown>
    calls.push({ cmd, args: args.slice(), cwd: typeof bag['cwd'] === 'string' ? bag['cwd'] : undefined })
    if (cmd === 'tea' && args[0] === 'logins') {
      return { stdout: loginsOut, stderr: '', code: 0 }
    }
    if (opts.onExec) {
      return opts.onExec(cmd, args, runOpts)
    }
    return { stdout: '', stderr: '', code: 0 }
  }

  const fsMock = {
    resolve: async (rel: string, o?: { cwd?: string }) => `${o?.cwd || opts.cwd || '/repo'}/${rel}`,
    readText: async (target: string) => {
      if (target.endsWith('.git/config') && gitConfig !== null) return gitConfig
      throw new Error(`ENOENT: ${target}`)
    },
  }

  const ctx = {
    cwd: opts.cwd || '/repo',
    opId: 'test-op-t3',
    exec: execFn,
    fs: fsMock,
    logEvent: (level: string, event: string, data: Record<string, unknown>) => {
      logs.push({ level, event, data })
      if (opts.onLog) opts.onLog(level, event, data)
    },
    platform: {
      resolveExecutable: async (name: string) => {
        if (name === 'tea') return opts.teaBin === undefined ? 'tea' : opts.teaBin
        if (name === 'git') return opts.gitBin === undefined ? 'git' : opts.gitBin
        return null
      },
      exec: execFn,
      fs: fsMock,
    },
  } as unknown as OpContext

  return { ctx, calls, logs }
}

describe('Gitea T3：labels 与 project/init-project', () => {
  it('listLabels 应按 limit=50 分页拉取并归一六位小写 hex 色值，不泄露 id', async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      name: `lbl-${i + 1}`,
      color: i === 0 ? '#D73A4A' : '0E8A16',
      description: i === 0 ? '第一页标签' : '',
    }))
    const page2 = [
      { id: 51, name: 'wayfinder:grilling', color: '#9D7CD8', description: '讨论中' },
      { id: 52, name: 'no-color', color: 'invalid' },
    ]
    const apiPaths: string[] = []
    const { ctx } = makeMockCtx({
      onExec: async (_cmd, args) => {
        const req = extractApiRequest(args)
        apiPaths.push(req.path)
        if (req.path === 'repos/mm-kzl/demo-app/labels?page=1&limit=50') {
          return { stdout: JSON.stringify(page1), stderr: '', code: 0 }
        }
        if (req.path === 'repos/mm-kzl/demo-app/labels?page=2&limit=50') {
          return { stdout: JSON.stringify(page2), stderr: '', code: 0 }
        }
        return { stdout: '[]', stderr: '', code: 0 }
      },
    })

    const res = await listLabels(REPO, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(apiPaths, [
      'repos/mm-kzl/demo-app/labels?page=1&limit=50',
      'repos/mm-kzl/demo-app/labels?page=2&limit=50',
    ])
    assert.equal(res.data.length, 52)
    assert.deepEqual(res.data[0], { name: 'lbl-1', color: 'd73a4a', description: '第一页标签' })
    assert.deepEqual(res.data[1], { name: 'lbl-2', color: '0e8a16' })
    assert.deepEqual(res.data[50], { name: 'wayfinder:grilling', color: '9d7cd8', description: '讨论中' })
    assert.deepEqual(res.data[51], { name: 'no-color', color: '' })
    assert.equal('id' in res.data[0], false)

    // shared.ts 的 fetchRepoLabels 应保留数字 id 供写路径复用
    const sharedRes = await fetchRepoLabels(REPO, ctx)
    assert.equal(sharedRes.ok, true)
    if (!sharedRes.ok) return
    assert.equal(sharedRes.data[0].id, 1)
    assert.equal(sharedRes.data[50].id, 51)
  })

  it('listLabels 翻页中途失败时必须整体失败并记 read.degraded，不返回残缺列表', async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `lbl-${i + 1}`, color: 'ededed' }))
    const { ctx, logs } = makeMockCtx({
      onExec: async (_cmd, args) => {
        const req = extractApiRequest(args)
        if (req.path.includes('page=1')) {
          return { stdout: JSON.stringify(page1), stderr: '', code: 0 }
        }
        return { stdout: '', stderr: 'connect ETIMEDOUT', code: 1 }
      },
    })

    const res = await listLabels(REPO, ctx)
    assert.equal(res.ok, false)
    if (res.ok) return
    assert.equal(res.error.kind, ERROR_KIND.NETWORK)
    assert.match(res.error.message, /未能获取全部标签/)
    assert.ok(logs.some((l) => l.event === 'read.degraded' && l.data['reason'] === 'labels:transport'))
  })

  it('setLabels 应大小写不敏感匹配已有 ID、自动补建缺失标签并按 number[] 覆盖', async () => {
    const createdPayloads: unknown[] = []
    let putLabelsBody: unknown = null

    const { ctx } = makeMockCtx({
      onExec: async (_cmd, args) => {
        const req = extractApiRequest(args)
        if (req.method === 'GET' && req.path === 'repos/mm-kzl/demo-app/labels?page=1&limit=50') {
          return {
            stdout: JSON.stringify([
              { id: 101, name: 'Bug', color: 'd73a4a', description: 'Defect' },
            ]),
            stderr: '',
            code: 0,
          }
        }
        if (req.method === 'POST' && req.path === 'repos/mm-kzl/demo-app/labels') {
          createdPayloads.push(req.body)
          const b = req.body as { name: string; color: string }
          const nextId = b.name === 'ready-for-agent' ? 102 : 103
          return {
            stdout: JSON.stringify({ id: nextId, name: b.name, color: b.color.replace(/^#/, '') }),
            stderr: '',
            code: 0,
          }
        }
        if (req.method === 'PUT' && req.path === 'repos/mm-kzl/demo-app/issues/12/labels') {
          putLabelsBody = req.body
          return {
            stdout: JSON.stringify([
              { id: 101, name: 'Bug', color: '#D73A4A' },
              { id: 102, name: 'ready-for-agent', color: '#0E8A16' },
              { id: 103, name: 'custom-tag', color: '#EDEDED' },
            ]),
            stderr: '',
            code: 0,
          }
        }
        throw new Error(`unexpected call: ${req.method} ${req.path}`)
      },
    })

    const res = await setLabels(
      REPO,
      '12',
      ['bug', 'ready-for-agent', { name: 'custom-tag' }, 'BUG'],
      undefined,
      ctx,
    )

    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(createdPayloads, [
      { name: 'ready-for-agent', color: '#0e8a16' },
      { name: 'custom-tag', color: '#ededed' },
    ])
    assert.deepEqual(putLabelsBody, { labels: [101, 102, 103] })
    assert.equal(res.data.key, '12')
    assert.deepEqual(res.data.labels, [
      { name: 'Bug', color: 'd73a4a' },
      { name: 'ready-for-agent', color: '0e8a16' },
      { name: 'custom-tag', color: 'ededed' },
    ])
  })

  it('setLabels 支持空数组清空标签，且 expectedUpdatedAt 冲突时返回 conflict', async () => {
    let putBody: unknown = null
    const { ctx } = makeMockCtx({
      onExec: async (_cmd, args) => {
        const req = extractApiRequest(args)
        if (req.method === 'GET' && req.path === 'repos/mm-kzl/demo-app/issues/7') {
          return {
            stdout: JSON.stringify({ number: 7, title: 'T', updated_at: '2026-12-09T10:00:00Z' }),
            stderr: '',
            code: 0,
          }
        }
        if (req.method === 'PUT' && req.path === 'repos/mm-kzl/demo-app/issues/7/labels') {
          putBody = req.body
          return { stdout: '[]', stderr: '', code: 0 }
        }
        throw new Error(`unexpected call: ${req.method} ${req.path}`)
      },
    })

    const conflictRes = await setLabels(REPO, '7', ['bug'], { expectedUpdatedAt: '2026-12-09T09:00:00Z' }, ctx)
    assert.equal(conflictRes.ok, false)
    if (!conflictRes.ok) {
      assert.equal(conflictRes.error.kind, ERROR_KIND.CONFLICT)
    }

    const clearRes = await setLabels(REPO, '7', [], { expectedUpdatedAt: '2026-12-09T10:00:00Z' }, ctx)
    assert.equal(clearRes.ok, true)
    if (!clearRes.ok) return
    assert.deepEqual(putBody, { labels: [] })
    assert.equal(clearRes.data.title, 'T')
    assert.deepEqual(clearRes.data.labels, [])
  })

  it('setLabelColors 应支持更新、补建、幂等跳过及部分失败逐条记账', async () => {
    const patchCalls: Array<{ path: string; body: unknown }> = []
    const createCalls: Array<{ path: string; body: unknown }> = []

    const { ctx } = makeMockCtx({
      onExec: async (_cmd, args) => {
        const req = extractApiRequest(args)
        if (req.method === 'GET' && req.path === 'repos/mm-kzl/demo-app/labels?page=1&limit=50') {
          return {
            stdout: JSON.stringify([
              { id: 1, name: 'bug', color: '#D73A4A' },
              { id: 2, name: 'needs-triage', color: 'aaaaaa' },
              { id: 3, name: 'locked', color: '111111' },
            ]),
            stderr: '',
            code: 0,
          }
        }
        if (req.method === 'PATCH') {
          patchCalls.push({ path: req.path, body: req.body })
          if (req.path.endsWith('/labels/3')) {
            return { stdout: '', stderr: 'HTTP 403 Forbidden', code: 1 }
          }
          return { stdout: JSON.stringify({ id: 2, name: 'needs-triage', color: 'fbca04' }), stderr: '', code: 0 }
        }
        if (req.method === 'POST' && req.path === 'repos/mm-kzl/demo-app/labels') {
          createCalls.push({ path: req.path, body: req.body })
          return { stdout: JSON.stringify({ id: 4, name: 'wayfinder:map', color: '8b5cf6' }), stderr: '', code: 0 }
        }
        throw new Error(`unexpected call: ${req.method} ${req.path}`)
      },
    })

    const res = await setLabelColors(
      REPO,
      [
        { name: 'bug', color: '#d73a4a' }, // 幂等跳过
        { name: 'needs-triage', color: 'FBCA04' }, // 更新已有
        { name: 'wayfinder:map', color: '#8B5CF6' }, // 补建缺失
        { name: 'locked', color: '222222' }, // 写入失败
        { name: 'bad-hex', color: 'zzzzzz' }, // 解析失败
      ],
      ctx,
    )

    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(patchCalls, [
      { path: 'repos/mm-kzl/demo-app/labels/2', body: { color: '#fbca04' } },
      { path: 'repos/mm-kzl/demo-app/labels/3', body: { color: '#222222' } },
    ])
    assert.deepEqual(createCalls, [
      { path: 'repos/mm-kzl/demo-app/labels', body: { name: 'wayfinder:map', color: '#8b5cf6' } },
    ])
    assert.deepEqual(res.data.applied, [
      { name: 'bug', color: 'd73a4a' },
      { name: 'needs-triage', color: 'fbca04' },
      { name: 'wayfinder:map', color: '8b5cf6' },
    ])
    assert.equal(res.data.failed.length, 2)
    assert.equal(res.data.failed[0].name, 'locked')
    assert.equal(res.data.failed[0].reason.kind, ERROR_KIND.AUTH)
    assert.equal(res.data.failed[1].name, 'bad-hex')
    assert.equal(res.data.failed[1].reason.kind, ERROR_KIND.PARSE)
  })

  it('setLabelColors 应拒绝重复标签名或非法入参', async () => {
    const { ctx } = makeMockCtx()
    const dupRes = await setLabelColors(
      REPO,
      [
        { name: 'Bug', color: 'd73a4a' },
        { name: ' bug ', color: '000000' },
      ],
      ctx,
    )
    assert.equal(dupRes.ok, false)
    if (!dupRes.ok) {
      assert.equal(dupRes.error.kind, ERROR_KIND.PARSE)
      assert.equal(dupRes.error.stage, TRACKER_ERROR_STAGE.INPUT_REFUSED)
    }
  })

  it('initProject 应在个人名下建仓、记忆 origin、配置 remote 并推送', async () => {
    const gitCalls: string[][] = []
    let createPayload: unknown = null

    const { ctx } = makeMockCtx({
      cwd: 'D:\\work\\new-personal-app',
      onExec: async (cmd, args) => {
        if (cmd === 'git') {
          gitCalls.push(args)
          if (args[0] === 'rev-parse') return { stdout: '', stderr: 'not a git repository', code: 128 }
          if (args[0] === 'remote' && args[1] === 'get-url') return { stdout: '', stderr: 'No such remote', code: 2 }
          return { stdout: '', stderr: '', code: 0 }
        }
        if (cmd === 'tea') {
          const req = extractApiRequest(args)
          if (req.method === 'GET' && req.path === 'user') {
            return { stdout: JSON.stringify({ login: 'mm-kzl' }), stderr: '', code: 0 }
          }
          if (req.method === 'POST' && req.path === 'user/repos') {
            createPayload = req.body
            return {
              stdout: JSON.stringify({
                full_name: 'mm-kzl/my-app',
                html_url: 'http://192.168.2.31:3000/mm-kzl/my-app',
                clone_url: 'http://192.168.2.31:3000/mm-kzl/my-app.git',
              }),
              stderr: '',
              code: 0,
            }
          }
        }
        throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`)
      },
    })

    const res = await initProject({ cwd: 'D:\\work\\new-personal-app' }, { name: 'my-app' }, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(createPayload, { name: 'my-app', private: true, auto_init: false })
    assert.deepEqual(res.data, {
      backend: 'gitea',
      refId: 'mm-kzl/my-app',
      name: 'mm-kzl/my-app',
      url: 'http://192.168.2.31:3000/mm-kzl/my-app',
    })
    assert.equal(giteaOriginOf('D:\\work\\new-personal-app'), 'http://192.168.2.31:3000')
    assert.deepEqual(gitCalls, [
      ['rev-parse', '--is-inside-work-tree'],
      ['init'],
      ['add', '.'],
      ['commit', '-m', 'initial commit', '--allow-empty'],
      ['remote', 'get-url', 'origin'],
      ['remote', 'add', 'origin', 'http://192.168.2.31:3000/mm-kzl/my-app.git'],
      ['push', '-u', 'origin', 'HEAD'],
    ])
  })

  it('initProject 应在组织名下建仓、支持 identity 自愈与 set-url 覆盖已有 origin', async () => {
    const gitCalls: string[][] = []
    let commitCount = 0
    let orgPath = ''
    let orgPayload: unknown = null

    const { ctx } = makeMockCtx({
      cwd: 'D:\\work\\org-app',
      onExec: async (cmd, args) => {
        if (cmd === 'git') {
          gitCalls.push(args)
          if (args[0] === 'rev-parse') return { stdout: 'true', stderr: '', code: 0 }
          if (args[0] === 'commit') {
            commitCount += 1
            if (commitCount === 1) {
              return { stdout: '', stderr: 'Author identity unknown\nPlease tell me who you are.', code: 128 }
            }
            return { stdout: '', stderr: '', code: 0 }
          }
          if (args[0] === 'remote' && args[1] === 'get-url') {
            return { stdout: 'http://old.local/a/b.git', stderr: '', code: 0 }
          }
          return { stdout: '', stderr: '', code: 0 }
        }
        if (cmd === 'tea') {
          const req = extractApiRequest(args)
          if (req.method === 'GET' && req.path === 'user') {
            return { stdout: JSON.stringify({ username: 'alice' }), stderr: '', code: 0 }
          }
          if (req.method === 'POST' && req.path.startsWith('orgs/')) {
            orgPath = req.path
            orgPayload = req.body
            return {
              stdout: JSON.stringify({
                full_name: 'acme-team/portal',
                html_url: 'https://git.acme.local/acme-team/portal',
                clone_url: 'https://git.acme.local/acme-team/portal.git',
              }),
              stderr: '',
              code: 0,
            }
          }
        }
        throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`)
      },
    })

    const res = await initProject(
      { cwd: 'D:\\work\\org-app' },
      { name: 'portal', visibility: 'public', org: 'acme-team' } as { name: string; visibility: 'public'; org: string },
      ctx,
    )
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.equal(orgPath, 'orgs/acme-team/repos')
    assert.deepEqual(orgPayload, { name: 'portal', private: false, auto_init: false })
    assert.equal(giteaOriginOf('D:\\work\\org-app'), 'https://git.acme.local')
    assert.deepEqual(gitCalls, [
      ['rev-parse', '--is-inside-work-tree'],
      ['add', '.'],
      ['commit', '-m', 'initial commit', '--allow-empty'],
      ['config', 'user.email', 'dsh@local'],
      ['config', 'user.name', 'DSH User'],
      ['commit', '-m', 'initial commit', '--allow-empty'],
      ['remote', 'get-url', 'origin'],
      ['remote', 'set-url', 'origin', 'https://git.acme.local/acme-team/portal.git'],
      ['push', '-u', 'origin', 'HEAD'],
    ])
  })

  it('initProject 应正确处理非法仓库名、缺少 git、未登录与 push 失败', async () => {
    // 1. 非法仓库名
    const { ctx: baseCtx } = makeMockCtx()
    const badName = await initProject({ cwd: '/repo' }, { name: 'bad/name' }, baseCtx)
    assert.equal(badName.ok, false)
    if (!badName.ok) {
      assert.equal(badName.error.kind, ERROR_KIND.PARSE)
      assert.equal(badName.error.stage, TRACKER_ERROR_STAGE.INPUT_REFUSED)
    }

    // 2. 缺少 git 可执行文件
    const { ctx: noGitCtx } = makeMockCtx({ gitBin: null })
    const noGit = await initProject({ cwd: '/repo' }, { name: 'demo' }, noGitCtx)
    assert.equal(noGit.ok, false)
    if (!noGit.ok) {
      assert.equal(noGit.error.kind, ERROR_KIND.ENV)
    }

    // 3. tea 未登录
    const { ctx: noAuthCtx } = makeMockCtx({
      onExec: async () => ({ stdout: '', stderr: 'Error: no gitea login configured', code: 1 }),
    })
    const noAuth = await initProject({ cwd: '/repo' }, { name: 'demo' }, noAuthCtx)
    assert.equal(noAuth.ok, false)
    if (!noAuth.ok) {
      assert.equal(noAuth.error.kind, ERROR_KIND.AUTH)
    }

    // 4. git push 失败
    const { ctx: pushFailCtx } = makeMockCtx({
      onExec: async (cmd, args) => {
        if (cmd === 'git') {
          if (args[0] === 'push') return { stdout: '', stderr: 'fatal: unable to access remote: ECONNREFUSED', code: 128 }
          if (args[0] === 'remote' && args[1] === 'get-url') return { stdout: '', stderr: 'No such remote', code: 2 }
          return { stdout: 'true', stderr: '', code: 0 }
        }
        const req = extractApiRequest(args)
        if (req.path === 'user') return { stdout: JSON.stringify({ login: 'mm-kzl' }), stderr: '', code: 0 }
        if (req.path === 'user/repos') {
          return {
            stdout: JSON.stringify({
              full_name: 'mm-kzl/demo',
              html_url: 'http://192.168.2.31/mm-kzl/demo',
              clone_url: 'http://192.168.2.31/mm-kzl/demo.git',
            }),
            stderr: '',
            code: 0,
          }
        }
        return { stdout: '', stderr: '', code: 0 }
      },
    })
    const pushFail = await initProject({ cwd: '/repo' }, { name: 'demo' }, pushFailCtx)
    assert.equal(pushFail.ok, false)
    if (!pushFail.ok) {
      assert.equal(pushFail.error.kind, ERROR_KIND.NETWORK)
      assert.match(pushFail.error.message, /远端仓库已建好/)
    }
  })
})
