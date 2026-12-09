import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  attachTeaOpUsage,
  extractHostFromUrl,
  parseTeaLoginsSimple,
  resolveTeaLoginForCwd,
  stripTeaStdoutNoise,
  teaClient,
} from '../src/tracker/rooms/gitea/client.js'
import {
  commentsPath,
  currentUserPath,
  dependenciesPath,
  issueLabelsPath,
  issuePath,
  issuesPath,
  labelPath,
  labelsPath,
  orgReposPath,
  repoPath,
  userReposPath,
  versionPath,
} from '../src/tracker/rooms/gitea/queries.js'
import {
  repoHandleId,
  repoOwnerAndName,
  repoRefId,
  repoRefOf,
} from '../src/tracker/rooms/gitea/model/repo-identity.js'
import {
  parseBlockedByFallback,
  parseHiddenBlockedBy,
  parseHiddenParent,
  parseLegacyPartOf,
  parseVisibleBlockedBy,
  rewriteDescriptionWithBlockedPair,
  rewriteDescriptionWithHiddenParent,
} from '../src/tracker/rooms/gitea/model/description-markers.js'
import {
  isPullRequestItem,
  normalizeActor,
  normalizeComment,
  normalizeIssue,
  normalizeLabel,
} from '../src/tracker/rooms/gitea/model/normalize.js'
import {
  GITEA_ERROR_RULES,
  classifyGiteaError,
  failGitea,
} from '../src/tracker/rooms/gitea/errors.js'
import {
  getRepoKey,
  giteaOriginOf,
  learnGiteaOrigin,
  looksLikeRepoPath,
  parseGiteaOrigin,
  parseGiteaRepo,
} from '../src/tracker/rooms/gitea/repo/identity.js'
import { getCurrentUser } from '../src/tracker/rooms/gitea/repo/current-user.js'
import { getRepoPermissions } from '../src/tracker/rooms/gitea/repo/permissions.js'
import { teaPreflight } from '../src/tracker/rooms/gitea/preflight.js'
import { parseGiteaRateLimit, readGiteaBudget } from '../src/tracker/rooms/gitea/budget.js'
import { GITEA_CAPABILITY_REGISTER } from '../src/tracker/rooms/gitea/support/capability-register.js'
import { ERROR_KIND, ISSUE_TYPE, STATE } from '../src/tracker/contract/vocabulary.js'
import type { OpContext } from '../src/tracker/contract/contexts.js'
import type { RepositoryRef } from '../src/tracker/contract/entities.js'

const REPO: RepositoryRef = {
  backend: 'gitea',
  refId: 'mm-kzl/demo-app',
  name: 'demo-app',
  url: 'http://192.168.2.31/mm-kzl/demo-app',
}

function makeMockCtx(opts: {
  teaBin?: string | null
  gitBin?: string | null
  gitConfig?: string | null
  onExec?: (cmd: string, args: string[], runOpts?: unknown) => Promise<{ stdout: string; stderr: string; code: number }>
  cwd?: string
} = {}): OpContext {
  const gitConfig = opts.gitConfig === undefined ? null : opts.gitConfig
  const execFn = opts.onExec || (async () => ({ stdout: '', stderr: '', code: 0 }))
  const fsMock = {
    resolve: async (rel: string, o?: { cwd?: string }) => `${o?.cwd || opts.cwd || '/repo'}/${rel}`,
    readText: async (target: string) => {
      if (target.endsWith('.git/config') && gitConfig !== null) return gitConfig
      throw new Error(`ENOENT: ${target}`)
    },
  }
  return {
    cwd: opts.cwd || '/repo',
    exec: execFn,
    fs: fsMock,
    platform: {
      resolveExecutable: async (name: string) => {
        if (name === 'tea') return opts.teaBin === undefined ? 'D:\\AppPath\\gitea\\tea.exe' : opts.teaBin
        if (name === 'git') return opts.gitBin === undefined ? 'git' : opts.gitBin
        return null
      },
      exec: execFn,
      fs: fsMock,
    },
  } as unknown as OpContext
}

describe('Gitea T1 底座：client / queries / model / errors / repo / preflight / budget', () => {
  it('stripTeaStdoutNoise 应剥离 tea api 前导 NOTE 行并保留 JSON', () => {
    const raw = [
      "NOTE: no login matched this repository, falling back to login 'mm-kzl' in non-interactive mode.",
      '{"version":"28.2.0"}',
    ].join('\n')
    assert.equal(stripTeaStdoutNoise(raw), '{"version":"28.2.0"}')
    assert.equal(stripTeaStdoutNoise('\n  note: another hint\n[1,2]\n'), '[1,2]\n')
    assert.equal(stripTeaStdoutNoise(''), '')
  })

  it('parseTeaLoginsSimple 与 extractHostFromUrl 应正确解析自建与带端口实例', () => {
    const simpleOut = [
      'NAME URL SSH-HOST USER DEFAULT',
      'mm-kzl http://192.168.2.31 192.168.2.31 mm-kzl false',
      'corp https://git.corp.local:3000 git.corp.local alice true',
    ].join('\n')
    const entries = parseTeaLoginsSimple(simpleOut)
    assert.equal(entries.length, 2)
    assert.deepEqual(entries[0], {
      name: 'mm-kzl',
      url: 'http://192.168.2.31',
      host: '192.168.2.31',
      hostPort: '192.168.2.31',
      user: 'mm-kzl',
      isDefault: false,
    })
    assert.equal(entries[1].hostPort, 'git.corp.local:3000')
    assert.equal(entries[1].isDefault, true)

    assert.deepEqual(extractHostFromUrl('http://192.168.2.31/mm-kzl/demo.git'), {
      host: '192.168.2.31',
      hostPort: '192.168.2.31',
    })
    assert.deepEqual(extractHostFromUrl('git@192.168.2.31:mm-kzl/demo.git'), {
      host: '192.168.2.31',
      hostPort: '192.168.2.31',
    })
    assert.deepEqual(extractHostFromUrl('ssh://git@git.corp.local:2222/team/app.git'), {
      host: 'git.corp.local',
      hostPort: 'git.corp.local',
    })
  })

  it('teaClient.api 应自动匹配 .git/config 对应登录名、附带 JSON 头并统计 usage', async () => {
    const calls: string[][] = []
    const ctx = makeMockCtx({
      gitConfig: '[remote "origin"]\n\turl = http://192.168.2.31/mm-kzl/demo-app.git\n',
      onExec: async (_cmd, args) => {
        calls.push(args)
        if (args[0] === 'logins') {
          return { stdout: 'mm-kzl http://192.168.2.31 192.168.2.31 mm-kzl false\n', stderr: '', code: 0 }
        }
        return {
          stdout: "NOTE: fallback hint\n{\"number\":7,\"title\":\"hello\"}",
          stderr: '',
          code: 0,
        }
      },
    })

    const matched = await resolveTeaLoginForCwd(ctx, '/repo')
    assert.equal(matched, 'mm-kzl')

    const wrapped = attachTeaOpUsage({
      syncVal: () => 'ok',
      createSomething: async () => {
        const res = await teaClient(ctx).api('repos/mm-kzl/demo-app/issues', {
          method: 'POST',
          body: { title: '你好' },
        })
        assert.equal(res.code, 0)
        assert.equal(res.stdout, '{"number":7,"title":"hello"}')
        return { ok: true as const, data: JSON.parse(res.stdout) }
      },
    })

    assert.equal(wrapped.syncVal(), 'ok')
    const out = await wrapped.createSomething()
    assert.equal(out.ok, true)
    assert.deepEqual((out as unknown as { usage: { requests: number; points: number } }).usage, {
      requests: 1,
      points: 0,
    })

    const apiArgs = calls[calls.length - 1]
    assert.deepEqual(apiArgs, [
      'api',
      'repos/mm-kzl/demo-app/issues',
      '--login',
      'mm-kzl',
      '-X',
      'POST',
      '-H',
      'Content-Type: application/json',
      '-d',
      '{"title":"你好"}',
    ])
  })

  it('未安装 tea 时 teaClient.run 应返回退出码 127 且不抛异常', async () => {
    const ctx = makeMockCtx({ teaBin: null })
    const res = await teaClient(ctx).run(['--version'])
    assert.equal(res.code, 127)
    assert.match(res.stderr, /tea: command not found/)
  })

  it('queries.ts 与 model/repo-identity.ts 应按 Gitea owner/repo 语义拼装与校验', () => {
    assert.equal(repoPath('mm-kzl/demo-app'), 'repos/mm-kzl/demo-app')
    assert.equal(issuesPath('mm-kzl/demo-app', 'type=issues&state=open'), 'repos/mm-kzl/demo-app/issues?type=issues&state=open')
    assert.equal(issuePath('mm-kzl/demo-app', 12), 'repos/mm-kzl/demo-app/issues/12')
    assert.equal(commentsPath('mm-kzl/demo-app', 12), 'repos/mm-kzl/demo-app/issues/12/comments')
    assert.equal(labelsPath('mm-kzl/demo-app'), 'repos/mm-kzl/demo-app/labels')
    assert.equal(labelPath('mm-kzl/demo-app', 5), 'repos/mm-kzl/demo-app/labels/5')
    assert.equal(issueLabelsPath('mm-kzl/demo-app', 12), 'repos/mm-kzl/demo-app/issues/12/labels')
    assert.equal(dependenciesPath('mm-kzl/demo-app', 12), 'repos/mm-kzl/demo-app/issues/12/dependencies')
    assert.equal(currentUserPath(), 'user')
    assert.equal(versionPath(), 'version')
    assert.equal(userReposPath(), 'user/repos')
    assert.equal(orgReposPath('acme'), 'orgs/acme/repos')

    assert.equal(repoRefId(REPO), 'mm-kzl/demo-app')
    assert.equal(repoRefOf({ refId: '  mm-kzl/demo  ' }), 'mm-kzl/demo')
    assert.equal(repoRefOf({ refId: 'bad repo/name' }), '')
    assert.deepEqual(repoOwnerAndName('mm-kzl/demo-app'), { owner: 'mm-kzl', repo: 'demo-app' })
    assert.equal(repoOwnerAndName('single-segment'), null)
    assert.equal(repoOwnerAndName('a/b/c'), null)
    assert.equal(repoHandleId({ cwd: '/tmp/x' }), '/tmp/x')
  })

  it('description-markers.ts 应正确往返读写父票隐藏注释与成对阻塞标记', () => {
    const withAnchor = '<!-- DSH-IDEMPOTENCY-KEY: abc -->\nPart of #9\n# 正文标题\n内容'
    const rewritten = rewriteDescriptionWithHiddenParent(withAnchor, '42')
    assert.equal(parseHiddenParent(rewritten), '42')
    assert.equal(parseLegacyPartOf(rewritten), null)
    assert.ok(rewritten.startsWith('<!-- DSH-IDEMPOTENCY-KEY: abc -->\n<!-- DSH-PARENT: 42 -->'))

    const clearedParent = rewriteDescriptionWithHiddenParent(rewritten, null)
    assert.equal(parseHiddenParent(clearedParent), null)

    const withBlocked = rewriteDescriptionWithBlockedPair(rewritten, ['10', '11'])
    assert.deepEqual(parseHiddenBlockedBy(withBlocked), ['10', '11'])
    assert.deepEqual(parseBlockedByFallback(withBlocked), ['10', '11'])

    const visibleOnly = 'Blocked by: #3, mm-kzl/demo#4, http://192.168.2.31/mm-kzl/demo/issues/5\n正文字'
    assert.deepEqual(
      parseVisibleBlockedBy(visibleOnly)?.map((r) => r.key),
      ['3', '4', '5'],
    )
    assert.deepEqual(parseBlockedByFallback(visibleOnly), ['3', '4', '5'])

    const clearedBlocked = rewriteDescriptionWithBlockedPair(withBlocked, [])
    assert.equal(parseHiddenBlockedBy(clearedBlocked), null)
    assert.equal(parseVisibleBlockedBy(clearedBlocked), null)
  })

  it('normalize.ts 应正确归一 Gitea Issue / Comment / Label / Actor 并识别 PR', () => {
    assert.equal(isPullRequestItem({ number: 1, pull_request: { merged: false } }), true)
    assert.equal(isPullRequestItem({ number: 2, pull_request: null }), false)

    assert.deepEqual(normalizeLabel({ name: 'bug', color: '#EE0701', description: '缺陷' }), {
      name: 'bug',
      color: 'ee0701',
      description: '缺陷',
    })

    assert.deepEqual(normalizeActor({ login: 'mm-kzl', full_name: 'KZL', avatar_url: 'http://192.168.2.31/a.png' }), {
      login: 'mm-kzl',
      name: 'KZL',
      avatarUrl: 'http://192.168.2.31/a.png',
    })

    const comment = normalizeComment({
      id: 99,
      body: '已处理',
      user: { login: 'mm-kzl' },
      created_at: '2026-12-09T10:00:00Z',
      updated_at: '2026-12-09T10:05:00Z',
    })
    assert.equal(comment?.id, '99')
    assert.equal(comment?.author.login, 'mm-kzl')

    const issue = normalizeIssue({
      number: 15,
      title: '实现 Gitea 底座',
      state: 'open',
      body: '<!-- DSH-PARENT: 1 -->\n<!-- DSH-BLOCKED-BY: 2, 3 -->\n正文内容',
      html_url: 'http://192.168.2.31/mm-kzl/demo-app/issues/15',
      created_at: '2026-12-09T09:00:00Z',
      updated_at: '2026-12-09T09:30:00Z',
      closed_at: null,
      comments: 4,
      labels: [{ name: 'ready-for-agent', color: '#0e8a16' }],
      user: { login: 'mm-kzl', full_name: 'KZL' },
      assignees: [{ login: 'dev1' }],
      milestone: { title: 'v1.0', state: 'open', due_on: '2026-12-31T00:00:00Z' },
    })

    assert.equal(issue.key, '15')
    assert.equal(issue.state, STATE.OPEN)
    assert.equal(issue.type, ISSUE_TYPE.ISSUE)
    assert.equal(issue.parentKey, '1')
    assert.deepEqual(issue.blockedBy.map((b) => b.key), ['2', '3'])
    assert.equal(issue.commentCount, 4)
    assert.equal(issue.author?.login, 'mm-kzl')
    assert.equal(issue.assignees[0].login, 'dev1')
    assert.equal(issue.milestone?.name, 'v1.0')
    assert.equal(issue.labels[0].color, '0e8a16')

    const mapIssue = normalizeIssue({
      number: 1,
      title: 'Map',
      labels: [{ name: 'wayfinder:map', color: '5319e7' }],
    })
    assert.equal(mapIssue.type, ISSUE_TYPE.MAP)
  })

  it('errors.ts 规则表自带样本应全部精确命中并正确分档', () => {
    for (const rule of GITEA_ERROR_RULES) {
      const verdict = classifyGiteaError(rule.example)
      assert.equal(verdict.kind, rule.kind)
      assert.equal(verdict.fallback, false)
    }

    assert.equal(classifyGiteaError({ status: 401, text: 'Unauthorized' }).kind, ERROR_KIND.AUTH)
    assert.equal(classifyGiteaError({ status: 404, text: 'Not Found' }).kind, ERROR_KIND.NOTFOUND)
    assert.equal(classifyGiteaError({ stderr: 'tea: command not found', code: 127 }).kind, ERROR_KIND.ENV)

    const fallbackFail = failGitea({ stderr: 'weird opaque glitch', code: 1 }, '自定义提示')
    assert.equal(fallbackFail.ok, false)
    assert.equal(fallbackFail.error.kind, ERROR_KIND.NETWORK)
  })

  it('repo/identity.ts 应支持三层识别并记住自建 Gitea origin', async () => {
    assert.deepEqual(parseGiteaRepo('http://192.168.2.31:3000/mm-kzl/demo.git'), { owner: 'mm-kzl', name: 'demo' })
    assert.deepEqual(parseGiteaRepo('git@192.168.2.31:mm-kzl/demo.git'), { owner: 'mm-kzl', name: 'demo' })
    assert.equal(parseGiteaOrigin('http://192.168.2.31:3000/mm-kzl/demo.git'), 'http://192.168.2.31:3000')
    assert.equal(parseGiteaOrigin('git@192.168.2.31:mm-kzl/demo.git'), 'https://192.168.2.31')
    assert.equal(looksLikeRepoPath('mm-kzl/demo'), true)
    assert.equal(looksLikeRepoPath('only-one'), false)

    learnGiteaOrigin('D:\\work\\demo\\', 'http://192.168.2.31:3000/mm-kzl/demo.git')
    assert.equal(giteaOriginOf('d:/work/demo'), 'http://192.168.2.31:3000')

    // 第 1 层：git remote get-url origin
    const ctx1 = makeMockCtx({
      cwd: 'D:\\work\\t1',
      onExec: async (cmd, args) => {
        if (cmd === 'git' && args.includes('get-url')) {
          return { stdout: 'http://192.168.2.31/mm-kzl/t1.git\n', stderr: '', code: 0 }
        }
        return { stdout: '', stderr: '', code: 1 }
      },
    })
    assert.deepEqual(await getRepoKey('D:\\work\\t1', ctx1), { owner: 'mm-kzl', name: 't1' })
    assert.equal(giteaOriginOf('D:\\work\\t1'), 'http://192.168.2.31')

    // 第 2 层：.git/config
    const ctx2 = makeMockCtx({
      cwd: 'D:\\work\\t2',
      gitBin: null,
      gitConfig: '[remote "origin"]\n\turl = http://192.168.2.31:8080/org/t2.git\n',
    })
    assert.deepEqual(await getRepoKey('D:\\work\\t2', ctx2), { owner: 'org', name: 't2' })
    assert.equal(giteaOriginOf('D:\\work\\t2'), 'http://192.168.2.31:8080')
  })

  it('repo/current-user.ts 与 repo/permissions.ts 应准确映射并拒绝猜测缺失字段', async () => {
    const userCtx = makeMockCtx({
      onExec: async (_cmd, args) => {
        if (args[0] === 'api' && args[1] === 'user') {
          return {
            stdout: JSON.stringify({ login: 'mm-kzl', full_name: 'KZL', avatar_url: 'http://192.168.2.31/u.png' }),
            stderr: '',
            code: 0,
          }
        }
        return { stdout: '', stderr: '', code: 1 }
      },
    })
    const u = await getCurrentUser(REPO, userCtx)
    assert.equal(u.ok, true)
    if (u.ok) {
      assert.equal(u.data.login, 'mm-kzl')
      assert.equal(u.data.name, 'KZL')
    }

    const badRef = await getCurrentUser({ backend: 'gitea', refId: 'invalid', name: 'invalid', url: '' }, userCtx)
    assert.equal(badRef.ok, false)

    const permCtx = makeMockCtx({
      onExec: async (_cmd, args) => {
        if (args[0] === 'api' && args[1] === 'repos/mm-kzl/demo-app') {
          return {
            stdout: JSON.stringify({ permissions: { admin: false, push: true, pull: true } }),
            stderr: '',
            code: 0,
          }
        }
        return { stdout: '', stderr: '', code: 1 }
      },
    })
    const p = await getRepoPermissions(REPO, permCtx)
    assert.equal(p.ok, true)
    if (p.ok) {
      assert.deepEqual(p.data, { push: true, triage: true })
    }

    const noPermCtx = makeMockCtx({
      onExec: async () => ({ stdout: JSON.stringify({ full_name: 'mm-kzl/demo-app' }), stderr: '', code: 0 }),
    })
    const pMissing = await getRepoPermissions(REPO, noPermCtx)
    assert.equal(pMissing.ok, false)
    if (!pMissing.ok) {
      assert.equal(pMissing.error.kind, ERROR_KIND.PARSE)
    }
  })

  it('preflight.ts 三关探测与 budget.ts 限额探测应诚实反映状态', async () => {
    // 缺 tea → ENV
    const noTea = await teaPreflight({ refId: 'mm-kzl/demo-app' }, makeMockCtx({ teaBin: null }))
    assert.equal(noTea.ok, false)
    if (!noTea.ok) assert.equal(noTea.error.kind, ERROR_KIND.ENV)

    // /user 返回未登录 → AUTH
    const authFail = await teaPreflight(
      { refId: 'mm-kzl/demo-app' },
      makeMockCtx({
        onExec: async () => ({ stdout: '', stderr: 'Error: no gitea login configured', code: 1 }),
      }),
    )
    assert.equal(authFail.ok, false)
    if (!authFail.ok) assert.equal(authFail.error.kind, ERROR_KIND.AUTH)

    // /user 返回 404 → 收敛成 ENV
    const user404 = await teaPreflight(
      { refId: 'mm-kzl/demo-app' },
      makeMockCtx({
        onExec: async () => ({ stdout: '', stderr: 'HTTP 404: Not Found', code: 1 }),
      }),
    )
    assert.equal(user404.ok, false)
    if (!user404.ok) assert.equal(user404.error.kind, ERROR_KIND.ENV)

    // 全通过 → ok: true
    const okCtx = makeMockCtx({
      onExec: async (_cmd, args) => {
        if (args[1] === 'user') return { stdout: '{"login":"mm-kzl"}', stderr: '', code: 0 }
        if (args[1] === 'repos/mm-kzl/demo-app') return { stdout: '{"id":1}', stderr: '', code: 0 }
        return { stdout: '', stderr: '', code: 0 }
      },
    })
    assert.deepEqual(await teaPreflight({ refId: 'mm-kzl/demo-app' }, okCtx), { ok: true })

    // budget：无 tea → not-measured
    const bNoTea = await readGiteaBudget(makeMockCtx({ teaBin: null }))
    assert.deepEqual(bNoTea, { ok: true, data: { known: false, reason: 'not-measured' } })

    // budget：无响应头 → unavailable
    const bNoHeader = await readGiteaBudget(
      makeMockCtx({
        onExec: async () => ({ stdout: '{"version":"28.2.0"}', stderr: 'HTTP/1.1 200 OK\r\n', code: 0 }),
      }),
    )
    assert.deepEqual(bNoHeader, { ok: true, data: { known: false, reason: 'unavailable' } })

    // budget：带 X-RateLimit-* 头 → requests-only
    const bMeasured = await readGiteaBudget(
      makeMockCtx({
        onExec: async () => ({
          stdout: '{"version":"28.2.0"}',
          stderr: 'HTTP/1.1 200 OK\r\nX-RateLimit-Limit: 5000\r\nX-RateLimit-Remaining: 4980\r\n',
          code: 0,
        }),
      }),
    )
    assert.deepEqual(bMeasured, {
      ok: true,
      data: { known: true, kind: 'requests-only', requests: { limit: 5000, remaining: 4980 } },
    })
    assert.deepEqual(parseGiteaRateLimit('', 'RateLimit-Limit: 100\nRateLimit-Remaining: 50'), {
      limit: 100,
      remaining: 50,
    })

    // 能力登记表核对：26 provided + 1 unsupported-by-design
    const entries = Object.values(GITEA_CAPABILITY_REGISTER)
    assert.equal(entries.length, 27)
    assert.equal(entries.filter((e) => e.tier === 'provided').length, 26)
    assert.equal(GITEA_CAPABILITY_REGISTER.ensureLabelColorsFile.tier, 'unsupported-by-design')
  })
})
