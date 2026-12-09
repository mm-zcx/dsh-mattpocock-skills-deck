import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { getDependencies } from '../src/tracker/rooms/gitea/graph/read.js'
import { setBlockedBy } from '../src/tracker/rooms/gitea/graph/write.js'
import { setAssignees, setParent } from '../src/tracker/rooms/gitea/graph/membership.js'
import { ERROR_KIND, STATE } from '../src/tracker/contract/vocabulary.js'
import type { OpContext } from '../src/tracker/contract/contexts.js'
import type { RepositoryRef } from '../src/tracker/contract/entities.js'
import type { Tracker } from '../src/tracker/contract/operations.js'

const REPO: RepositoryRef = {
  backend: 'gitea',
  refId: 'mm-kzl/demo-app',
  name: 'demo-app',
  url: 'http://192.168.2.31/mm-kzl/demo-app',
}

interface RecordedTeaCall {
  path: string
  method: string
  body: unknown
  args: string[]
}

function parseApiArgs(args: string[]): RecordedTeaCall {
  const path = args[1] || ''
  let method = 'GET'
  let body: unknown = undefined
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '-X' && i + 1 < args.length) {
      method = args[i + 1]
      i += 1
    } else if (args[i] === '-d' && i + 1 < args.length) {
      try {
        body = JSON.parse(args[i + 1]) as unknown
      } catch {
        body = args[i + 1]
      }
      i += 1
    }
  }
  return { path, method, body, args }
}

function makeTeaCtx(
  handler: (call: RecordedTeaCall) => Promise<{ stdout: string; stderr: string; code: number }> | { stdout: string; stderr: string; code: number },
): { ctx: OpContext; calls: RecordedTeaCall[] } {
  const calls: RecordedTeaCall[] = []
  const execFn = async (_cmd: string, args: string[]) => {
    if (args[0] === 'logins') {
      return { stdout: '', stderr: '', code: 0 }
    }
    const call = parseApiArgs(args)
    calls.push(call)
    return await handler(call)
  }
  const ctx = {
    cwd: '/repo',
    exec: execFn,
    platform: {
      resolveExecutable: async (name: string) => (name === 'tea' ? 'tea' : null),
      exec: execFn,
    },
  } as unknown as OpContext
  return { ctx, calls }
}

describe('Gitea T4 关系图谱与指派：graph/{read,write,membership}', () => {
  it('函数签名应与契约 Tracker 对应操作严格对齐', () => {
    const _checkGetDependencies: Tracker['getDependencies'] = getDependencies
    const _checkSetBlockedBy: Tracker['setBlockedBy'] = setBlockedBy
    const _checkSetParent: Tracker['setParent'] = setParent
    const _checkSetAssignees: Tracker['setAssignees'] = setAssignees
    assert.ok(_checkGetDependencies)
    assert.ok(_checkSetBlockedBy)
    assert.ok(_checkSetParent)
    assert.ok(_checkSetAssignees)
  })

  it('getDependencies 原生依赖读取（native）应直接使用原生列表并按需补全缺失状态', async () => {
    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/10/dependencies') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify([
            { number: 2, title: '先建底座', state: 'closed' },
            { number: 3, title: '缺状态条目' },
          ]),
        }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/3') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ number: 3, title: '补齐标题', state: 'open' }),
        }
      }
      return { code: 404, stderr: 'unexpected call', stdout: '' }
    })

    const res = await getDependencies(REPO, '10', undefined, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(res.data.blocking, [])
    assert.deepEqual(res.data.blockedBy, [
      { key: '2', title: '先建底座', state: STATE.CLOSED, type: 'issue' },
      { key: '3', title: '补齐标题', state: STATE.OPEN, type: 'issue' },
    ])
    // 已有 state 的 #2 不应额外发单票 GET，仅 #3 发一次。
    assert.equal(calls.filter((c) => c.path === 'repos/mm-kzl/demo-app/issues/2').length, 0)
    assert.equal(calls.filter((c) => c.path === 'repos/mm-kzl/demo-app/issues/3').length, 1)
  })

  it('getDependencies 遇到 nativeEmpty（[]）时应直接返回空阻塞集且不误读正文回退', async () => {
    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/10/dependencies') {
        return { code: 0, stderr: '', stdout: '[]' }
      }
      // 若误回退读取单票正文则会看到虚假标记
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/10') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ number: 10, body: '<!-- DSH-BLOCKED-BY: 99 -->' }),
        }
      }
      return { code: 404, stderr: 'unexpected', stdout: '' }
    })

    const res = await getDependencies(REPO, '10', undefined, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(res.data, { blockedBy: [], blocking: [] })
    assert.equal(calls.length, 1)
  })

  it('getDependencies 在原生接口关闭（403/404/501）时应自动回退正文并保守落实对端 state', async () => {
    for (const statusCode of ['403', '404', '501']) {
      const { ctx } = makeTeaCtx((call) => {
        if (call.path === 'repos/mm-kzl/demo-app/issues/10/dependencies') {
          return { code: 1, stderr: `HTTP ${statusCode} dependencies disabled`, stdout: '' }
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/10') {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              number: 10,
              title: '当前票',
              state: 'open',
              body: 'Blocked by: #99\n<!-- DSH-BLOCKED-BY: 5, 6 -->\n正文内容',
            }),
          }
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/5') {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({ number: 5, title: '已完成上游', state: 'closed' }),
          }
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/6') {
          return { code: 1, stderr: 'HTTP 404 Not Found', stdout: '' }
        }
        return { code: 404, stderr: 'not found', stdout: '' }
      })

      const res = await getDependencies(REPO, '10', undefined, ctx)
      assert.equal(res.ok, true)
      if (!res.ok) return
      assert.deepEqual(res.data.blockedBy, [
        { key: '5', title: '已完成上游', state: STATE.CLOSED, type: 'issue' },
        // #6 查不到时保守记为 open
        { key: '6', title: '#6', state: STATE.OPEN, type: 'issue' },
      ])
    }
  })

  it('setBlockedBy 自环与传递环检（原生边与正文回退）均应返回 CONFLICT 且不发写请求', async () => {
    // 1. 自环直接拦截，零出站请求
    {
      const { ctx, calls } = makeTeaCtx(() => ({ code: 0, stderr: '', stdout: '{}' }))
      const res = await setBlockedBy(REPO, '1', ['2', '1'], undefined, ctx)
      assert.equal(res.ok, false)
      if (!res.ok) {
        assert.equal(res.error.kind, ERROR_KIND.CONFLICT)
      }
      assert.equal(calls.length, 0)
    }

    // 2. 原生边传递环：1 -> [2], 2 -> [3], 3 -> [1]
    {
      const { ctx, calls } = makeTeaCtx((call) => {
        if (call.method !== 'GET') {
          throw new Error(`环检拦截前不应发出写请求: ${call.method} ${call.path}`)
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/1') {
          return { code: 0, stderr: '', stdout: JSON.stringify({ number: 1, body: '', updated_at: 't1' }) }
        }
        if (call.path.startsWith('repos/mm-kzl/demo-app/issues?')) {
          return { code: 0, stderr: '', stdout: '[]' }
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/2/dependencies') {
          return { code: 0, stderr: '', stdout: JSON.stringify([{ number: 3, state: 'open' }]) }
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/3/dependencies') {
          return { code: 0, stderr: '', stdout: JSON.stringify([{ number: 1, state: 'open' }]) }
        }
        return { code: 0, stderr: '', stdout: '[]' }
      })

      const res = await setBlockedBy(REPO, '1', ['2'], undefined, ctx)
      assert.equal(res.ok, false)
      if (!res.ok) {
        assert.equal(res.error.kind, ERROR_KIND.CONFLICT)
      }
      assert.ok(calls.every((c) => c.method === 'GET'))
    }

    // 3. 正文回退传递环：原生 /dependencies 返回 404，正文存在 2 -> #3 -> #1
    {
      const { ctx, calls } = makeTeaCtx((call) => {
        if (call.method !== 'GET') {
          throw new Error(`正文环检拦截前不应发出写请求: ${call.method} ${call.path}`)
        }
        if (call.path === 'repos/mm-kzl/demo-app/issues/1') {
          return { code: 0, stderr: '', stdout: JSON.stringify({ number: 1, body: '' }) }
        }
        if (call.path.startsWith('repos/mm-kzl/demo-app/issues?')) {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              { number: 2, body: 'Blocked by: #3\n<!-- DSH-BLOCKED-BY: 3 -->' },
              { number: 3, body: '<!-- DSH-BLOCKED-BY: 1 -->' },
            ]),
          }
        }
        if (call.path.endsWith('/dependencies')) {
          return { code: 1, stderr: 'HTTP 404 Not Found', stdout: '' }
        }
        return { code: 0, stderr: '', stdout: '{}' }
      })

      const res = await setBlockedBy(REPO, '1', ['2'], undefined, ctx)
      assert.equal(res.ok, false)
      if (!res.ok) {
        assert.equal(res.error.kind, ERROR_KIND.CONFLICT)
      }
      assert.ok(calls.every((c) => c.method === 'GET'))
    }
  })

  it('setBlockedBy 原生增删差集应发精确 IssueMeta 请求体并做写后回读核对', async () => {
    let currentDeps = [
      { number: 2, title: '保留项', state: 'open' },
      { number: 4, title: '待移除项', state: 'open' },
    ]
    const issueMap: Record<string, { number: number; title: string; state: string; body: string }> = {
      '1': { number: 1, title: '目标票', state: 'open', body: '' },
      '2': { number: 2, title: '保留项', state: 'open', body: '' },
      '3': { number: 3, title: '新增项', state: 'closed', body: '' },
      '4': { number: 4, title: '待移除项', state: 'open', body: '' },
    }

    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path.startsWith('repos/mm-kzl/demo-app/issues?')) {
        return { code: 0, stderr: '', stdout: JSON.stringify(Object.values(issueMap)) }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/1/dependencies') {
        return { code: 0, stderr: '', stdout: JSON.stringify(currentDeps) }
      }
      if (call.method === 'GET' && call.path.endsWith('/dependencies')) {
        return { code: 0, stderr: '', stdout: '[]' }
      }
      if (call.method === 'POST' && call.path === 'repos/mm-kzl/demo-app/issues/1/dependencies') {
        const b = call.body as { owner: string; repo: string; index: number }
        const added = issueMap[String(b.index)]
        currentDeps = [...currentDeps, added]
        return { code: 0, stderr: '', stdout: JSON.stringify(added) }
      }
      if (call.method === 'DELETE' && call.path === 'repos/mm-kzl/demo-app/issues/1/dependencies') {
        const b = call.body as { owner: string; repo: string; index: number }
        currentDeps = currentDeps.filter((d) => d.number !== b.index)
        return { code: 0, stderr: '', stdout: JSON.stringify({}) }
      }
      const m = call.path.match(/^repos\/mm-kzl\/demo-app\/issues\/(\d+)$/)
      if (call.method === 'GET' && m) {
        return { code: 0, stderr: '', stdout: JSON.stringify(issueMap[m[1]]) }
      }
      return { code: 404, stderr: 'unexpected', stdout: '' }
    })

    const res = await setBlockedBy(REPO, '1', ['2', '3'], undefined, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return

    const posts = calls.filter((c) => c.method === 'POST')
    const deletes = calls.filter((c) => c.method === 'DELETE')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].body, { owner: 'mm-kzl', repo: 'demo-app', index: 3 })
    assert.equal(deletes.length, 1)
    assert.deepEqual(deletes[0].body, { owner: 'mm-kzl', repo: 'demo-app', index: 4 })

    assert.deepEqual(res.data.blockedBy, [
      { key: '2', title: '保留项', state: STATE.OPEN, type: 'issue' },
      { key: '3', title: '新增项', state: STATE.CLOSED, type: 'issue' },
    ])
  })

  it('setBlockedBy 原生写后回读不一致时应返回 CONFLICT', async () => {
    const { ctx } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path.startsWith('repos/mm-kzl/demo-app/issues?')) {
        return { code: 0, stderr: '', stdout: '[]' }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/1') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 1, title: '目标', state: 'open', body: '' }) }
      }
      if (call.method === 'GET' && call.path.endsWith('/dependencies')) {
        // 写后回读依然返回空数组，模拟远端未落盘
        return { code: 0, stderr: '', stdout: '[]' }
      }
      if (call.method === 'POST' && call.path === 'repos/mm-kzl/demo-app/issues/1/dependencies') {
        return { code: 0, stderr: '', stdout: '{}' }
      }
      return { code: 0, stderr: '', stdout: JSON.stringify({ number: 2, title: 'B', state: 'open', body: '' }) }
    })

    const res = await setBlockedBy(REPO, '1', ['2'], undefined, ctx)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.error.kind, ERROR_KIND.CONFLICT)
      assert.match(res.error.message, /readback mismatch/)
    }
  })

  it('setBlockedBy 原生不可用时应透明回退 rewriteDescriptionWithBlockedPair + requestUpdateIssue', async () => {
    let storedBody = '<!-- DSH-PARENT: 9 -->\n原始正文'
    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path.endsWith('/dependencies')) {
        return { code: 1, stderr: 'HTTP 501 Not Implemented', stdout: '' }
      }
      if (call.method === 'GET' && call.path.startsWith('repos/mm-kzl/demo-app/issues?')) {
        return { code: 0, stderr: '', stdout: '[]' }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/1') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ number: 1, title: 'T1', state: 'open', body: storedBody, updated_at: '2026-12-01T00:00:00Z' }),
        }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/2') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 2, title: '前置任务', state: 'closed', body: '' }) }
      }
      if (call.method === 'PATCH' && call.path === 'repos/mm-kzl/demo-app/issues/1') {
        const b = call.body as { body: string }
        storedBody = b.body
        return {
          code: 0,
          stderr: '',
          // 故意附带空 dependencies: [] 检验不会被误当成正文回退结果
          stdout: JSON.stringify({ number: 1, title: 'T1', state: 'open', body: storedBody, dependencies: [] }),
        }
      }
      return { code: 404, stderr: 'not found', stdout: '' }
    })

    const res = await setBlockedBy(REPO, '1', ['2'], { expectedUpdatedAt: '2026-12-01T00:00:00Z' }, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return

    const patches = calls.filter((c) => c.method === 'PATCH')
    assert.equal(patches.length, 1)
    assert.ok(storedBody.includes('<!-- DSH-PARENT: 9 -->'))
    assert.ok(storedBody.includes('Blocked by: #2'))
    assert.ok(storedBody.includes('<!-- DSH-BLOCKED-BY: 2 -->'))
    assert.equal(res.data.parentKey, '9')
    assert.deepEqual(res.data.blockedBy, [
      { key: '2', title: '前置任务', state: STATE.CLOSED, type: 'issue' },
    ])

    // expectedUpdatedAt 不一致应返回 CONFLICT
    const mismatch = await setBlockedBy(REPO, '1', [], { expectedUpdatedAt: 'stale-ts' }, ctx)
    assert.equal(mismatch.ok, false)
    if (!mismatch.ok) {
      assert.equal(mismatch.error.kind, ERROR_KIND.CONFLICT)
    }
  })

  it('setBlockedBy 当 GET /dependencies 返回 [] 但 POST 返回 403 时应干净回滚并滑入正文回退', async () => {
    let bodyStore = '原始描述'
    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path.startsWith('repos/mm-kzl/demo-app/issues?')) {
        return { code: 0, stderr: '', stdout: '[]' }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/1') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 1, title: 'T1', state: 'open', body: bodyStore }) }
      }
      if (call.method === 'GET' && call.path.endsWith('/dependencies')) {
        return { code: 0, stderr: '', stdout: '[]' }
      }
      if (call.method === 'POST' && call.path === 'repos/mm-kzl/demo-app/issues/1/dependencies') {
        return { code: 1, stderr: 'HTTP 403 Forbidden: dependencies disabled', stdout: '' }
      }
      if (call.method === 'PATCH' && call.path === 'repos/mm-kzl/demo-app/issues/1') {
        bodyStore = (call.body as { body: string }).body
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 1, title: 'T1', state: 'open', body: bodyStore }) }
      }
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/2') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 2, title: '前置', state: 'open', body: '' }) }
      }
      return { code: 404, stderr: 'not found', stdout: '' }
    })

    const res = await setBlockedBy(REPO, '1', ['2'], undefined, ctx)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 1)
    assert.ok(bodyStore.includes('<!-- DSH-BLOCKED-BY: 2 -->'))
    assert.deepEqual(res.data.blockedBy, [{ key: '2', title: '前置', state: STATE.OPEN, type: 'issue' }])
  })

  it('setParent 应支持设父、拆父、自环拦截及写后回读核对', async () => {
    // 1. 自环返回 CONFLICT 且零请求
    {
      const { ctx, calls } = makeTeaCtx(() => ({ code: 0, stderr: '', stdout: '{}' }))
      const selfRes = await setParent(REPO, '7', '7', undefined, ctx)
      assert.equal(selfRes.ok, false)
      if (!selfRes.ok) {
        assert.equal(selfRes.error.kind, ERROR_KIND.CONFLICT)
      }
      assert.equal(calls.length, 0)
    }

    // 2. 设父（替换旧 Part of #3 → <!-- DSH-PARENT: 12 -->）与拆父（null）
    let currentBody = '<!-- DSH-IDEMPOTENCY-KEY: k-1 -->\nPart of #3\n正文保留'
    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/7') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ number: 7, title: '子票', state: 'open', body: currentBody }),
        }
      }
      if (call.method === 'PATCH' && call.path === 'repos/mm-kzl/demo-app/issues/7') {
        currentBody = (call.body as { body: string }).body
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ number: 7, title: '子票', state: 'open', body: currentBody }),
        }
      }
      return { code: 404, stderr: 'unexpected', stdout: '' }
    })

    const attachRes = await setParent(REPO, '7', '12', undefined, ctx)
    assert.equal(attachRes.ok, true)
    if (!attachRes.ok) return
    assert.equal(attachRes.data.parentKey, '12')
    assert.ok(currentBody.includes('<!-- DSH-IDEMPOTENCY-KEY: k-1 -->\n<!-- DSH-PARENT: 12 -->'))
    assert.equal(currentBody.includes('Part of #3'), false)

    // 幂等再设一次相同父票：不应发 PATCH
    const patchCountBeforeIdempotent = calls.filter((c) => c.method === 'PATCH').length
    const idempotentRes = await setParent(REPO, '7', '12', undefined, ctx)
    assert.equal(idempotentRes.ok, true)
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, patchCountBeforeIdempotent)

    // 拆父（null）
    const detachRes = await setParent(REPO, '7', null, undefined, ctx)
    assert.equal(detachRes.ok, true)
    if (!detachRes.ok) return
    assert.equal(detachRes.data.parentKey, null)
    assert.equal(currentBody.includes('DSH-PARENT'), false)
    assert.ok(currentBody.includes('正文保留'))

    // 3. 回读不一致返回 CONFLICT
    const { ctx: mismatchCtx } = makeTeaCtx((call) => {
      if (call.method === 'GET') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 7, body: '旧内容未更新' }) }
      }
      if (call.method === 'PATCH') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ number: 7, body: '<!-- DSH-PARENT: 12 -->' }) }
      }
      return { code: 404, stderr: '', stdout: '' }
    })
    const mismatchRes = await setParent(REPO, '7', '12', undefined, mismatchCtx)
    assert.equal(mismatchRes.ok, false)
    if (!mismatchRes.ok) {
      assert.equal(mismatchRes.error.kind, ERROR_KIND.CONFLICT)
      assert.match(mismatchRes.error.message, /readback mismatch/)
    }
  })

  it('setAssignees 应经 requestUpdateIssue 写入 { assignees: string[] } 并返回标准 Issue', async () => {
    const { ctx, calls } = makeTeaCtx((call) => {
      if (call.method === 'GET' && call.path === 'repos/mm-kzl/demo-app/issues/8') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ number: 8, title: '指派票', state: 'open', updated_at: 'v1', assignees: [] }),
        }
      }
      if (call.method === 'PATCH' && call.path === 'repos/mm-kzl/demo-app/issues/8') {
        const payload = call.body as { assignees: string[] }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            number: 8,
            title: '指派票',
            state: 'open',
            body: '',
            assignees: payload.assignees.map((login) => ({ login, full_name: login.toUpperCase() })),
          }),
        }
      }
      return { code: 404, stderr: 'unexpected', stdout: '' }
    })

    const res = await setAssignees(
      REPO,
      '8',
      ['alice', { login: 'bob' }, 'alice', '  '],
      { expectedUpdatedAt: 'v1' },
      ctx,
    )
    assert.equal(res.ok, true)
    if (!res.ok) return

    const patches = calls.filter((c) => c.method === 'PATCH')
    assert.equal(patches.length, 1)
    assert.deepEqual(patches[0].body, { assignees: ['alice', 'bob'] })
    assert.equal(res.data.key, '8')
    assert.deepEqual(res.data.assignees, [
      { login: 'alice', name: 'ALICE' },
      { login: 'bob', name: 'BOB' },
    ])

    // 清空指派人
    const clearRes = await setAssignees(REPO, '8', [], undefined, ctx)
    assert.equal(clearRes.ok, true)
    if (!clearRes.ok) return
    assert.deepEqual(clearRes.data.assignees, [])

    // expectedUpdatedAt 不一致应返回 CONFLICT
    const conflictRes = await setAssignees(REPO, '8', ['alice'], { expectedUpdatedAt: 'v0' }, ctx)
    assert.equal(conflictRes.ok, false)
    if (!conflictRes.ok) {
      assert.equal(conflictRes.error.kind, ERROR_KIND.CONFLICT)
    }
  })
})
