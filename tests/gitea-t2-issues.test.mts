import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  counts,
  createIssue,
  closeIssue,
  getIssue,
  listIssues,
  listMaps,
  listPage,
  listSubIssues,
  reopenIssue,
  updateIssue,
} from '../src/tracker/rooms/gitea/issues/index.js'
import { addComment } from '../src/tracker/rooms/gitea/comments/write.js'
import { ERROR_KIND, ISSUE_TYPE, STATE } from '../src/tracker/contract/vocabulary.js'
import { TRACKER_ERROR_STAGE } from '../src/tracker/contract/results.js'
import type { OpContext } from '../src/tracker/contract/contexts.js'
import type { RepositoryRef } from '../src/tracker/contract/entities.js'

const REPO: RepositoryRef = {
  backend: 'gitea',
  refId: 'mm-kzl/demo-app',
  name: 'demo-app',
  url: 'http://192.168.2.31/mm-kzl/demo-app',
}

interface MockExecCall {
  cmd: string
  args: string[]
}

interface LoggedEvent {
  level: string
  event: string
  fields: Record<string, unknown>
}

function makeMockCtx(
  onApi: (path: string, opts: { method?: string; body?: unknown; includeHeaders?: boolean }, allArgs: string[]) =>
    Promise<{ stdout: string; stderr: string; code: number }> | { stdout: string; stderr: string; code: number },
  extra: { teaBin?: string | null } = {},
): { ctx: OpContext; calls: MockExecCall[]; logs: LoggedEvent[] } {
  const calls: MockExecCall[] = []
  const logs: LoggedEvent[] = []
  const execFn = async (cmd: string, args: string[]) => {
    calls.push({ cmd, args: args.slice() })
    if (args[0] === 'logins') {
      return { stdout: 'mm-kzl http://192.168.2.31 192.168.2.31 mm-kzl false\n', stderr: '', code: 0 }
    }
    if (args[0] === 'api') {
      const path = args[1] || ''
      const methodIdx = args.indexOf('-X')
      const method = methodIdx >= 0 ? args[methodIdx + 1] : 'GET'
      const includeHeaders = args.includes('-i')
      const bodyIdx = args.indexOf('-d')
      const body = bodyIdx >= 0 ? JSON.parse(args[bodyIdx + 1]) : undefined
      return await onApi(path, { method, body, includeHeaders }, args)
    }
    return { stdout: '', stderr: '', code: 0 }
  }
  const fsMock = {
    resolve: async (rel: string, o?: { cwd?: string }) => `${o?.cwd || '/repo'}/${rel}`,
    readText: async () => {
      throw new Error('ENOENT')
    },
  }
  const ctx = {
    cwd: '/repo',
    opId: 'test-op',
    exec: execFn,
    fs: fsMock,
    logEvent: (level: string, event: string, fields: Record<string, unknown>) => {
      logs.push({ level, event, fields })
    },
    platform: {
      resolveExecutable: async (name: string) => {
        if (name === 'tea') return extra.teaBin === undefined ? 'tea' : extra.teaBin
        return null
      },
      exec: execFn,
      fs: fsMock,
    },
  } as unknown as OpContext
  return { ctx, calls, logs }
}

function makeRawIssue(num: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return Object.assign(
    {
      number: num,
      title: `议题 #${num}`,
      state: 'open',
      body: `正文内容 #${num}`,
      html_url: `http://192.168.2.31/mm-kzl/demo-app/issues/${num}`,
      created_at: '2026-12-09T08:00:00Z',
      updated_at: '2026-12-09T09:00:00Z',
      closed_at: null,
      comments: 0,
      labels: [],
      user: { login: 'mm-kzl', full_name: 'KZL' },
      assignees: [],
    },
    overrides,
  )
}

describe('Gitea T2：issues 与 comments 全路径', () => {
  it('listIssues 应携带 type=issues / state / labels / 分页参数，并过滤 PR 与截断提示', async () => {
    const seenPaths: string[] = []
    const { ctx, logs } = makeMockCtx((path) => {
      seenPaths.push(path)
      if (path.includes('page=1')) {
        const page1 = Array.from({ length: 50 }, (_, i) =>
          i === 3
            ? { number: 999, title: '我是 PR', pull_request: { merged: false } }
            : makeRawIssue(i + 1, { labels: [{ name: 'bug', color: 'ee0701' }] }),
        )
        return { stdout: JSON.stringify(page1), stderr: '', code: 0 }
      }
      return {
        stdout: JSON.stringify([makeRawIssue(51, { labels: [{ name: 'bug', color: 'ee0701' }] })]),
        stderr: '',
        code: 0,
      }
    })

    const res = await listIssues(ctx, REPO, { labels: ['bug'] }, ctx)
    assert.equal(res.ok, true)
    if (res.ok) {
      // 50 条里有 1 条 PR 被过滤，加上第 2 页 1 条 = 50 条
      assert.equal(res.data.length, 50)
      assert.equal(res.data.some((it) => it.key === '999'), false)
      assert.equal(res.truncated, undefined)
    }
    assert.equal(seenPaths.length, 2)
    assert.match(seenPaths[0], /type=issues/)
    assert.match(seenPaths[0], /state=all/)
    assert.match(seenPaths[0], /labels=bug/)
    assert.match(seenPaths[0], /limit=50/)

    // 10 页全满触发 truncated
    const { ctx: truncCtx, logs: truncLogs } = makeMockCtx(() => ({
      stdout: JSON.stringify(Array.from({ length: 50 }, (_, i) => makeRawIssue(i + 1))),
      stderr: '',
      code: 0,
    }))
    const truncRes = await listIssues(truncCtx, REPO, { state: 'open' }, truncCtx)
    assert.equal(truncRes.ok, true)
    assert.equal(truncRes.truncated, true)
    assert.ok(truncLogs.some((l) => l.event === 'read.degraded' && l.fields['reason'] === 'list:truncated'))
  })

  it('listIssues 在异常输入与错误回包时应诚实返回失败信封', async () => {
    const { ctx } = makeMockCtx(() => ({ stdout: 'not-json', stderr: '', code: 0 }))
    const badJson = await listIssues(ctx, REPO, undefined, ctx)
    assert.equal(badJson.ok, false)
    if (!badJson.ok) assert.equal(badJson.error.kind, ERROR_KIND.PARSE)

    const badRepo = await listIssues(ctx, { backend: 'gitea', refId: 'invalid', name: 'invalid', url: '' }, undefined, ctx)
    assert.equal(badRepo.ok, false)
    if (!badRepo.ok) assert.equal(badRepo.error.kind, ERROR_KIND.NOTFOUND)
  })

  it('getIssue 应正确读取详情与评论分页，支持 first=0 跳过正文并拒绝 PR', async () => {
    const commentQueries: string[] = []
    const { ctx } = makeMockCtx((path) => {
      if (path === 'repos/mm-kzl/demo-app/issues/12') {
        return {
          stdout: JSON.stringify(
            makeRawIssue(12, {
              body: '<!-- DSH-PARENT: 2 -->\n票面正文',
              comments: 60,
            }),
          ),
          stderr: '',
          code: 0,
        }
      }
      if (path.startsWith('repos/mm-kzl/demo-app/issues/12/comments')) {
        commentQueries.push(path)
        if (path.includes('page=1')) {
          return {
            stdout: JSON.stringify(
              Array.from({ length: 50 }, (_, i) => ({
                id: i + 1,
                body: `评论 ${i + 1}`,
                user: { login: 'alice' },
                created_at: '2026-12-09T10:00:00Z',
                updated_at: '2026-12-09T10:00:00Z',
              })),
            ),
            stderr: '',
            code: 0,
          }
        }
        return {
          stdout: JSON.stringify(
            Array.from({ length: 10 }, (_, i) => ({
              id: 51 + i,
              body: `评论 ${51 + i}`,
              user: { login: 'bob' },
              created_at: '2026-12-09T10:01:00Z',
              updated_at: '2026-12-09T10:01:00Z',
            })),
          ),
          stderr: '',
          code: 0,
        }
      }
      if (path === 'repos/mm-kzl/demo-app/issues/77') {
        return {
          stdout: JSON.stringify({ number: 77, title: 'PR', pull_request: { merged: false } }),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: '', stderr: 'HTTP 404 Not Found', code: 1 }
    })

    const detail = await getIssue(ctx, REPO, '12', { comments: { first: 60 } }, ctx)
    assert.equal(detail.ok, true)
    if (detail.ok) {
      assert.equal(detail.data.key, '12')
      assert.equal(detail.data.parentKey, '2')
      assert.equal(detail.data.commentCount, 60)
      assert.equal(detail.data.comments.length, 60)
      assert.equal(detail.data.comments[0].author.login, 'alice')
    }
    assert.equal(commentQueries.length, 2)
    assert.match(commentQueries[0], /page=1&limit=50/)
    assert.match(commentQueries[1], /page=2&limit=10/)

    // first=0 不请求 /comments，保留 commentCount
    const prevCount = commentQueries.length
    const onlyCount = await getIssue(ctx, REPO, '12', { comments: { first: 0 } }, ctx)
    assert.equal(onlyCount.ok, true)
    if (onlyCount.ok) {
      assert.equal(onlyCount.data.commentCount, 60)
      assert.equal(onlyCount.data.comments.length, 0)
    }
    assert.equal(commentQueries.length, prevCount)

    // 遇到 PR 返回 NOTFOUND
    const prRes = await getIssue(ctx, REPO, '77', undefined, ctx)
    assert.equal(prRes.ok, false)
    if (!prRes.ok) assert.equal(prRes.error.kind, ERROR_KIND.NOTFOUND)

    // 空 key 返回 INPUT_REFUSED
    const emptyKey = await getIssue(ctx, REPO, '   ', undefined, ctx)
    assert.equal(emptyKey.ok, false)
    if (!emptyKey.ok) assert.equal(emptyKey.error.stage, TRACKER_ERROR_STAGE.INPUT_REFUSED)
  })

  it('counts 应优先解析 X-Total-Count 头，缺失时回退列表并过滤 PR', async () => {
    const paths: string[] = []
    const { ctx } = makeMockCtx((path, opts) => {
      paths.push(`${path}#i=${Boolean(opts.includeHeaders)}`)
      if (path.includes('state=open') && opts.includeHeaders) {
        return {
          stdout: '[{"number":1}]',
          stderr: 'HTTP/1.1 200 OK\r\nX-Total-Count: 18\r\n',
          code: 0,
        }
      }
      if (path.includes('state=closed') && opts.includeHeaders) {
        return {
          stdout: '[{"number":2}]',
          stderr: 'HTTP/1.1 200 OK\r\nX-Total-Count: 7\r\n',
          code: 0,
        }
      }
      return { stdout: '[]', stderr: '', code: 0 }
    })

    const res = await counts(REPO, undefined, ctx)
    assert.deepEqual(res, { ok: true, data: { open: 18, closed: 7, total: 25 } })
    assert.equal(paths.length, 2)
    assert.match(paths[0], /type=issues&state=open&limit=1&page=1#i=true/)
    assert.match(paths[1], /type=issues&state=closed&limit=1&page=1#i=true/)

    // state 收窄 + 带 labels 时只发对应状态且带 labels 参数
    const labeledPaths: string[] = []
    const { ctx: labeledCtx } = makeMockCtx((path) => {
      labeledPaths.push(path)
      return { stdout: '[]', stderr: 'x-total-count: 4\r\n', code: 0 }
    })
    const openLabeled = await counts(REPO, { state: STATE.OPEN, labels: ['bug', 'urgent'] }, labeledCtx)
    assert.deepEqual(openLabeled, { ok: true, data: { open: 4, closed: 0, total: 4 } })
    assert.equal(labeledPaths.length, 1)
    assert.match(labeledPaths[0], /labels=bug%2Curgent/)

    // 缺少 X-Total-Count 时回退分页列表拉取并剔除 PR
    const fallbackCalls: string[] = []
    const { ctx: fbCtx } = makeMockCtx((path) => {
      fallbackCalls.push(path)
      if (path.includes('limit=1')) {
        return { stdout: '[{"number":1}]', stderr: 'HTTP/1.1 200 OK\r\n', code: 0 }
      }
      if (path.includes('state=open') && path.includes('limit=50')) {
        return {
          stdout: JSON.stringify([
            makeRawIssue(1),
            makeRawIssue(2),
            { number: 3, pull_request: { merged: false } },
          ]),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: JSON.stringify([makeRawIssue(4)]), stderr: '', code: 0 }
    })
    const fbRes = await counts(REPO, undefined, fbCtx)
    assert.deepEqual(fbRes, { ok: true, data: { open: 2, closed: 1, total: 3 } })
    assert.equal(fallbackCalls.length, 4)
  })

  it('listPage 应校验游标、按 50 封顶并读取 X-Total-Count 或回退 counts', async () => {
    const seen: string[] = []
    const { ctx } = makeMockCtx((path) => {
      seen.push(path)
      if (path.includes('page=1')) {
        return {
          stdout: JSON.stringify(Array.from({ length: 50 }, (_, i) => makeRawIssue(i + 1))),
          stderr: 'HTTP/1.1 200 OK\r\nX-Total-Count: 52\r\n',
          code: 0,
        }
      }
      return {
        stdout: JSON.stringify([makeRawIssue(51), makeRawIssue(52)]),
        stderr: 'HTTP/1.1 200 OK\r\nX-Total-Count: 52\r\n',
        code: 0,
      }
    })

    const p1 = await listPage(REPO, undefined, { limit: 200 }, ctx)
    assert.equal(p1.ok, true)
    if (p1.ok) {
      assert.equal(p1.data.items.length, 50)
      assert.equal(p1.data.nextCursor, '2')
      assert.equal(p1.data.total, 52)
    }
    assert.match(seen[0], /limit=50/)

    const p2 = await listPage(REPO, undefined, { cursor: '2', limit: 200 }, ctx)
    assert.equal(p2.ok, true)
    if (p2.ok) {
      assert.equal(p2.data.items.length, 2)
      assert.equal(p2.data.nextCursor, null)
      assert.equal(p2.data.total, 52)
    }

    const badCursor = await listPage(REPO, undefined, { cursor: 'bad' }, ctx)
    assert.equal(badCursor.ok, false)
    if (!badCursor.ok) {
      assert.equal(badCursor.error.kind, ERROR_KIND.NOTFOUND)
      assert.match(badCursor.error.message, /游标已失效/)
    }
  })

  it('listMaps 应传 type=issues&state=all&labels=wayfinder:map，内存复核并按 updatedAt 倒序', async () => {
    const seen: string[] = []
    const { ctx } = makeMockCtx((path) => {
      seen.push(path)
      return {
        stdout: JSON.stringify([
          makeRawIssue(10, {
            title: '较旧地图',
            updated_at: '2026-12-08T10:00:00Z',
            labels: [{ name: 'wayfinder:map', color: '5319e7' }],
          }),
          makeRawIssue(11, {
            title: '混入的普通票',
            updated_at: '2026-12-09T12:00:00Z',
            labels: [{ name: 'bug', color: 'ee0701' }],
          }),
          makeRawIssue(12, {
            title: '较新地图（大写标签）',
            state: 'closed',
            updated_at: '2026-12-09T11:00:00Z',
            labels: [{ name: 'Wayfinder:Map', color: '5319e7' }],
          }),
          {
            number: 13,
            title: 'PR 混入',
            pull_request: {},
            labels: [{ name: 'wayfinder:map' }],
          },
        ]),
        stderr: '',
        code: 0,
      }
    })

    const res = await listMaps(REPO, ctx)
    assert.equal(res.ok, true)
    if (res.ok) {
      assert.equal(res.data.truncated, false)
      assert.equal(res.data.total, 2)
      assert.deepEqual(
        res.data.rows.map((r) => ({ key: r.key, state: r.state })),
        [
          { key: '12', state: 'closed' },
          { key: '10', state: 'open' },
        ],
      )
    }
    assert.match(seen[0], /type=issues/)
    assert.match(seen[0], /state=all/)
    assert.match(seen[0], /labels=wayfinder%3Amap/)
  })

  it('listSubIssues 应跨页扫描并按 DSH-PARENT 过滤，支持单页重试与 1000 上限截断', async () => {
    let page1Attempts = 0
    const { ctx } = makeMockCtx((path) => {
      if (path.includes('page=1')) {
        page1Attempts += 1
        if (page1Attempts === 1) {
          return { stdout: '', stderr: 'transient error', code: 1 }
        }
        return {
          stdout: JSON.stringify(
            Array.from({ length: 50 }, (_, i) =>
              makeRawIssue(i + 1, {
                body: i < 2 ? '<!-- DSH-PARENT: 5 -->\n子票' : '普通票',
              }),
            ),
          ),
          stderr: '',
          code: 0,
        }
      }
      return {
        stdout: JSON.stringify([
          makeRawIssue(51, { state: 'closed', body: '<!-- DSH-PARENT: 5 -->\n已关子票' }),
          makeRawIssue(52, { body: 'Part of #5\n旧式子票' }),
          makeRawIssue(53, { body: '<!-- DSH-PARENT: 9 -->\n别的地图' }),
        ]),
        stderr: '',
        code: 0,
      }
    })

    const res = await listSubIssues(REPO, '5', undefined, ctx)
    assert.equal(res.ok, true)
    if (res.ok) {
      assert.equal(page1Attempts, 2)
      assert.deepEqual(
        res.data.items.map((it) => it.key),
        ['1', '2', '51', '52'],
      )
      assert.equal(res.data.fetched, 4)
      assert.equal(res.data.total, 4)
      assert.equal(res.data.capped, false)
      assert.equal(res.data.missing, 0)
      assert.equal(res.data.dropped, 0)
    }

    // 超过 1000 张子票时触发 capped=true 与 subIssues:truncated
    let seq = 1
    const { ctx: capCtx, logs: capLogs } = makeMockCtx(() => {
      const batch = Array.from({ length: 50 }, () =>
        makeRawIssue(seq++, { body: '<!-- DSH-PARENT: 8 -->\n批量子票' }),
      )
      return { stdout: JSON.stringify(batch), stderr: '', code: 0 }
    })
    const capRes = await listSubIssues(REPO, '8', undefined, capCtx)
    assert.equal(capRes.ok, true)
    if (capRes.ok) {
      assert.equal(capRes.data.fetched, 1000)
      assert.equal(capRes.data.capped, true)
    }
    assert.ok(capLogs.some((l) => l.event === 'read.degraded' && l.fields['reason'] === 'subIssues:truncated'))
  })

  it('createIssue 应支持幂等锚写入、parentKey、标签补建与指派人数组，并阻止重复写', async () => {
    const requests: Array<{ path: string; method?: string; body?: unknown }> = []
    const { ctx } = makeMockCtx((path, opts) => {
      requests.push({ path, method: opts.method, body: opts.body })
      if (opts.method === 'GET' && path.includes('/issues?')) {
        return { stdout: '[]', stderr: '', code: 0 }
      }
      if (opts.method === 'GET' && path.startsWith('repos/mm-kzl/demo-app/labels')) {
        return {
          stdout: JSON.stringify([{ id: 101, name: 'bug', color: 'ee0701' }]),
          stderr: '',
          code: 0,
        }
      }
      if (opts.method === 'POST' && path === 'repos/mm-kzl/demo-app/labels') {
        return {
          stdout: JSON.stringify({ id: 202, name: 'ready-for-agent', color: '0e8a16' }),
          stderr: '',
          code: 0,
        }
      }
      if (opts.method === 'POST' && path === 'repos/mm-kzl/demo-app/issues') {
        const b = opts.body as Record<string, unknown>
        return {
          stdout: JSON.stringify(
            makeRawIssue(33, {
              title: b['title'],
              body: b['body'],
              labels: [
                { id: 101, name: 'bug', color: 'ee0701' },
                { id: 202, name: 'ready-for-agent', color: '0e8a16' },
              ],
              assignees: [{ login: 'dev1' }],
            }),
          ),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: '', stderr: 'unexpected', code: 1 }
    })

    const created = await createIssue(
      ctx,
      REPO,
      {
        title: '新建议题',
        body: '详细说明',
        parentKey: '7',
        labels: ['bug', { name: 'ready-for-agent', color: '0e8a16' }],
        assignees: ['dev1', { login: 'dev1' }],
        idempotencyKey: 'idem-001',
      },
      ctx,
    )
    assert.equal(created.ok, true)
    if (created.ok) {
      assert.equal(created.data.key, '33')
      assert.equal(created.data.parentKey, '7')
      assert.equal(created.data.assignees[0].login, 'dev1')
    }
    const postIssueReq = requests.find((r) => r.method === 'POST' && r.path.endsWith('/issues'))
    assert.ok(postIssueReq)
    const sentBody = postIssueReq.body as Record<string, unknown>
    assert.deepEqual(sentBody['labels'], [101, 202])
    assert.deepEqual(sentBody['assignees'], ['dev1'])
    assert.match(String(sentBody['body']), /^<!-- DSH-IDEMPOTENCY-KEY: idem-001 -->\n<!-- DSH-PARENT: 7 -->\n详细说明$/)

    // 幂等锚近窗回查命中时，绝不发送 POST /issues
    let postCalled = 0
    const { ctx: hitCtx } = makeMockCtx((path, opts) => {
      if (opts.method === 'POST') postCalled += 1
      if (path.includes('q=idem-001')) {
        return {
          stdout: JSON.stringify([
            makeRawIssue(33, {
              body: '<!-- DSH-IDEMPOTENCY-KEY: idem-001 -->\n详细说明',
            }),
          ]),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: '[]', stderr: '', code: 0 }
    })
    const reused = await createIssue(
      hitCtx,
      REPO,
      { title: '新建议题', body: '详细说明', idempotencyKey: 'idem-001' },
      hitCtx,
    )
    assert.equal(reused.ok, true)
    if (reused.ok) assert.equal(reused.data.key, '33')
    assert.equal(postCalled, 0)

    // 非法幂等键当场拒绝（INPUT_REFUSED）
    const badIdem = await createIssue(
      hitCtx,
      REPO,
      { title: '坏键', idempotencyKey: 'bad key -->' },
      hitCtx,
    )
    assert.equal(badIdem.ok, false)
    if (!badIdem.ok) {
      assert.equal(badIdem.error.kind, ERROR_KIND.PARSE)
      assert.equal(badIdem.error.stage, TRACKER_ERROR_STAGE.INPUT_REFUSED)
    }

    // 回查慢路失败时必须报 ANCHOR_LOOKUP 且不发 POST
    let postOnLookupFail = 0
    const { ctx: lookupFailCtx } = makeMockCtx((path, opts) => {
      if (opts.method === 'POST') postOnLookupFail += 1
      if (path.includes('q=')) return { stdout: '[]', stderr: '', code: 0 }
      return { stdout: '', stderr: '502 Bad Gateway', code: 1 }
    })
    const anchorErr = await createIssue(
      lookupFailCtx,
      REPO,
      { title: '慢路失败', idempotencyKey: 'idem-err' },
      lookupFailCtx,
    )
    assert.equal(anchorErr.ok, false)
    if (!anchorErr.ok) assert.equal(anchorErr.error.stage, TRACKER_ERROR_STAGE.ANCHOR_LOOKUP)
    assert.equal(postOnLookupFail, 0)

    // 单写策略：500 不重试；127 重试一次
    let attempts500 = 0
    const { ctx: err500Ctx } = makeMockCtx((path, opts) => {
      if (opts.method === 'POST' && path.endsWith('/issues')) {
        attempts500 += 1
        return { stdout: '', stderr: 'HTTP 500 Internal Server Error', code: 1 }
      }
      return { stdout: '[]', stderr: '', code: 0 }
    })
    const res500 = await createIssue(err500Ctx, REPO, { title: '服务器错误' }, err500Ctx)
    assert.equal(res500.ok, false)
    assert.equal(attempts500, 1)

    let attempts127 = 0
    const { ctx: retry127Ctx } = makeMockCtx(
      (path, opts) => {
        if (opts.method === 'POST' && path.endsWith('/issues')) {
          attempts127 += 1
          if (attempts127 === 1) return { stdout: '', stderr: 'tea: command not found', code: 127 }
          return { stdout: JSON.stringify(makeRawIssue(40, { title: '重试建成' })), stderr: '', code: 0 }
        }
        return { stdout: '[]', stderr: '', code: 0 }
      },
    )
    const res127 = await createIssue(retry127Ctx, REPO, { title: '重试建成' }, retry127Ctx)
    assert.equal(res127.ok, true)
    assert.equal(attempts127, 2)
  })

  it('updateIssue 应校验 expectedUpdatedAt 并发冲突，closeIssue / reopenIssue 应透传 state', async () => {
    const patchCalls: Array<{ path: string; method?: string; body?: unknown }> = []
    const { ctx } = makeMockCtx((path, opts) => {
      patchCalls.push({ path, method: opts.method, body: opts.body })
      if (opts.method === 'GET' && path === 'repos/mm-kzl/demo-app/issues/15') {
        return {
          stdout: JSON.stringify(makeRawIssue(15, { updated_at: '2026-12-09T11:00:00Z' })),
          stderr: '',
          code: 0,
        }
      }
      if (opts.method === 'PATCH' && path === 'repos/mm-kzl/demo-app/issues/15') {
        const b = opts.body as Record<string, unknown>
        return {
          stdout: JSON.stringify(makeRawIssue(15, b)),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: '[]', stderr: '', code: 0 }
    })

    // 版本不匹配 → CONFLICT，且绝不发 PATCH
    const conflictRes = await updateIssue(
      ctx,
      REPO,
      '15',
      { title: '改标题', expectedUpdatedAt: '2026-12-09T09:00:00Z' },
      ctx,
    )
    assert.equal(conflictRes.ok, false)
    if (!conflictRes.ok) assert.equal(conflictRes.error.kind, ERROR_KIND.CONFLICT)
    assert.equal(patchCalls.some((c) => c.method === 'PATCH'), false)

    // 版本匹配 → 正常发 PATCH
    const okUpdate = await updateIssue(
      ctx,
      REPO,
      '15',
      { title: '新标题', milestone: null, expectedUpdatedAt: '2026-12-09T11:00:00Z' },
      ctx,
    )
    assert.equal(okUpdate.ok, true)
    if (okUpdate.ok) assert.equal(okUpdate.data.title, '新标题')
    const patchReq = patchCalls.find((c) => c.method === 'PATCH')
    assert.deepEqual(patchReq?.body, { title: '新标题', milestone: 0 })

    // close / reopen
    const closed = await closeIssue(ctx, REPO, '15', undefined, ctx)
    assert.equal(closed.ok, true)
    if (closed.ok) assert.equal(closed.data.state, STATE.CLOSED)
    assert.deepEqual(patchCalls[patchCalls.length - 1].body, { state: 'closed' })

    const reopened = await reopenIssue(ctx, REPO, '15', ctx)
    assert.equal(reopened.ok, true)
    if (reopened.ok) assert.equal(reopened.data.state, STATE.OPEN)
    assert.deepEqual(patchCalls[patchCalls.length - 1].body, { state: 'open' })

    // customFields → UNSUPPORTED
    const customUnsupported = await updateIssue(
      ctx,
      REPO,
      '15',
      { customFields: [{ name: 'Priority', type: 'text', value: 'P0' }] },
      ctx,
    )
    assert.equal(customUnsupported.ok, false)
    if (!customUnsupported.ok) assert.equal(customUnsupported.error.kind, ERROR_KIND.UNSUPPORTED)
  })

  it('addComment 应调用评论 POST 端点并归一 user 与时间戳，空入参拦截为 INPUT_REFUSED', async () => {
    const seen: Array<{ path: string; method?: string; body?: unknown }> = []
    const { ctx } = makeMockCtx((path, opts) => {
      seen.push({ path, method: opts.method, body: opts.body })
      if (opts.method === 'POST' && path === 'repos/mm-kzl/demo-app/issues/21/comments') {
        return {
          stdout: JSON.stringify({
            id: 88,
            body: (opts.body as { body: string }).body,
            user: { login: 'mm-kzl', full_name: 'KZL' },
            created_at: '2026-12-09T12:00:00Z',
            updated_at: '2026-12-09T12:01:00Z',
          }),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: '', stderr: 'HTTP 403 Forbidden', code: 1 }
    })

    const res = await addComment(ctx, REPO, '21', '验证评论写入', ctx)
    assert.equal(res.ok, true)
    if (res.ok) {
      assert.equal(res.data.id, '88')
      assert.equal(res.data.author.login, 'mm-kzl')
      assert.equal(res.data.body, '验证评论写入')
      assert.equal(res.data.createdAt, '2026-12-09T12:00:00Z')
    }
    assert.deepEqual(seen[0], {
      path: 'repos/mm-kzl/demo-app/issues/21/comments',
      method: 'POST',
      body: { body: '验证评论写入' },
    })

    const emptyBody = await addComment(ctx, REPO, '21', '   ', ctx)
    assert.equal(emptyBody.ok, false)
    if (!emptyBody.ok) {
      assert.equal(emptyBody.error.kind, ERROR_KIND.PARSE)
      assert.equal(emptyBody.error.stage, TRACKER_ERROR_STAGE.INPUT_REFUSED)
    }

    const forbidden = await addComment(ctx, REPO, '99', '无权限评论', ctx)
    assert.equal(forbidden.ok, false)
    if (!forbidden.ok) assert.equal(forbidden.error.kind, ERROR_KIND.AUTH)
  })
})
