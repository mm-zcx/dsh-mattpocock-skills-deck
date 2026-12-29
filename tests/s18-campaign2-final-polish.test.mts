/**
 * tests/s18-campaign2-final-polish.test.mts
 *
 * 第二期 Wave E S18 终局精修回归门禁（覆盖 S19 Gate 4 阻塞与 S17 实证缺陷 #1/#2）：
 *   1. 检查页错误态无障碍播报收敛：`BackendSelectorSection` 切换失败与 `CheckStepCard`
 *      两处复制失败（原文/诊断）仅保留 `role="alert"`、不再附加 `aria-live="polite"`；
 *      成功/信息态仍保留 `role="status"` + `aria-live="polite"`。
 *   2. `src/host/workspaceCwd.ts` `phoneLog` 对对象型 `res.error` 与抛错对象不再误转
 *      `[object Object]`（避开 DJB2 碰撞散列 `27597cab`），兜底提取 `errorKind`（含 `error.kind`），
 *      且严格只输出白名单字段、绝不泄露错误原文或凭证。
 *   3. `src/tracker/rooms/github/routing/fallback-reason.ts` 补判 `timedOut: true`（含顶层与
 *      内层 `error.timedOut`）及中文超时文案「没有回话」，同时保持 `unexpected EOF` 返回 `graphql-error`。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// 注册 .tsx 即时转译钩子，使 Node 24 可直接 SSR 渲染真实 React 19 组件
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js')
      && (specifier.startsWith('./') || specifier.startsWith('../'))
      && context.parentURL
    ) {
      try {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        const tsxCandidate = path.resolve(parentDir, specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(tsxCandidate)) {
          return { url: pathToFileURL(tsxCandidate).href, shortCircuit: true }
        }
      } catch {
        // 回落默认解析
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const source = fsSync.readFileSync(fileURLToPath(url), 'utf8')
      const transformed = esbuild.transformSync(source, {
        loader: 'tsx',
        jsx: 'automatic',
        format: 'esm',
        target: 'es2020',
        sourcefile: fileURLToPath(url),
      })
      return { format: 'module', source: transformed.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const { BackendSelectorSection } = await import('../src/web/features/checks/BackendSelectorSection.js')
const { CheckStepCard } = await import('../src/web/features/checks/CheckStepCard.js')
const { createWorkspaceCwd } = await import('../src/host/workspaceCwd.js')
const { pickFallbackReason } = await import('../src/tracker/rooms/github/routing/fallback-reason.js')

function hash8(s: unknown): string {
  const t = String(s || '')
  let h = 5381
  for (let i = 0; i < t.length; i++) h = (((h << 5) + h + t.charCodeAt(i)) >>> 0)
  return ('0000000' + h.toString(16)).slice(-8)
}

function extractTagByTestId(html: string, testId: string): string {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = html.match(new RegExp(`<[^>]+data-testid="${escaped}"[^>]*>`))
  assert.ok(match, `应渲染包含 data-testid="${testId}" 的元素`)
  return match[0]
}

const noopTr = (key: string) => key
const noop = () => {}

describe('S18 终局精修门禁', () => {
  it('BackendSelectorSection：失败反馈仅 role="alert" 且无 aria-live="polite"，成功反馈保留 role="status" 与 aria-live="polite"', () => {
    const baseProps = {
      locale: 'zh' as const,
      tr: noopTr,
      activeBackendId: 'github',
      detectSource: 'workspace-file',
      candidates: [],
      guideSteps: [],
      detecting: false,
      switchingBackendId: null,
      detectError: null,
      onRedetect: noop,
      onSelectBackend: noop,
    }

    const failHtml = renderToStaticMarkup(
      createElement(BackendSelectorSection, {
        ...baseProps,
        feedback: { tone: 'fail', text: '切换后端失败，请稍后重试' },
      }),
    )
    const failTag = extractTagByTestId(failHtml, 'backend-feedback-banner')
    assert.match(failTag, /role="alert"/)
    assert.doesNotMatch(failTag, /aria-live=/)

    const passHtml = renderToStaticMarkup(
      createElement(BackendSelectorSection, {
        ...baseProps,
        feedback: { tone: 'pass', text: '已切换到 GitHub' },
      }),
    )
    const passTag = extractTagByTestId(passHtml, 'backend-feedback-banner')
    assert.match(passTag, /role="status"/)
    assert.match(passTag, /aria-live="polite"/)
  })

  it('CheckStepCard：原文与诊断两处复制反馈在失败态仅 role="alert" 且无 aria-live，成功态保留 polite', () => {
    const step = {
      id: 'gh:auth',
      title: 'GitHub 登录态',
      tone: 'fail' as const,
      summary: '未登录',
      detail: 'gh auth status failed',
      hint: '请先执行登录',
    }
    const baseProps = {
      step,
      locale: 'zh' as const,
      tr: noopTr,
      busyRecheck: false,
      recheckingStepId: null,
      assisting: false,
      fixingTarget: null,
      copyBusyKey: null,
      onRecheckStep: noop,
      onCopyStep: noop,
      onCopyRawError: noop,
      onAssistStepFix: noop,
    }

    const rawFailHtml = renderToStaticMarkup(
      createElement(CheckStepCard, {
        ...baseProps,
        copyFeedback: { stepId: step.id, kind: 'raw', ok: false },
      }),
    )
    const rawFailTag = extractTagByTestId(rawFailHtml, `check-step-raw-copy-status-${step.id}`)
    assert.match(rawFailTag, /role="alert"/)
    assert.doesNotMatch(rawFailTag, /aria-live=/)

    const rawOkHtml = renderToStaticMarkup(
      createElement(CheckStepCard, {
        ...baseProps,
        copyFeedback: { stepId: step.id, kind: 'raw', ok: true },
      }),
    )
    const rawOkTag = extractTagByTestId(rawOkHtml, `check-step-raw-copy-status-${step.id}`)
    assert.match(rawOkTag, /role="status"/)
    assert.match(rawOkTag, /aria-live="polite"/)

    const diagFailHtml = renderToStaticMarkup(
      createElement(CheckStepCard, {
        ...baseProps,
        copyFeedback: { stepId: step.id, kind: 'diag', ok: false },
      }),
    )
    const diagFailTag = extractTagByTestId(diagFailHtml, `check-step-copy-status-${step.id}`)
    assert.match(diagFailTag, /role="alert"/)
    assert.doesNotMatch(diagFailTag, /aria-live=/)

    const diagOkHtml = renderToStaticMarkup(
      createElement(CheckStepCard, {
        ...baseProps,
        copyFeedback: { stepId: step.id, kind: 'diag', ok: true },
      }),
    )
    const diagOkTag = extractTagByTestId(diagOkHtml, `check-step-copy-status-${step.id}`)
    assert.match(diagOkTag, /role="status"/)
    assert.match(diagOkTag, /aria-live="polite"/)
  })

  it('workspaceCwd phoneLog：对象型错误不再撞 27597cab、兜底提取 errorKind 且不泄露原文/凭证', async () => {
    assert.equal(hash8('[object Object]'), '27597cab')

    const logs: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
    const allowedKeys = new Set(['method', 'kind', 'errorHash', 'pluginId', 'errorKind', 'opId', 'cwdHash'])

    function makeCwd(opts: {
      registryNull?: boolean
      sessionError?: unknown
      throwOnCall?: unknown
    }) {
      return createWorkspaceCwd({
        DEFAULT_CWD: 'D:/demo/repo',
        getPlatform: async () => null,
        getTrackerRegistry: async () => (opts.registryNull ? null : { has: () => true, get: () => ({ id: 'github' }), describe: () => ({ refId: 'o/r' }) } as any),
        getWorkspaceStore: async () => ({ invalidate: () => undefined }),
        getChoiceStore: async () => null,
        getDecisionFn: async () => ({ decideBackend: async () => ({ backendId: 'github' }) }),
        getDetectionService: async () => ({ detect: async () => ({ outlet: { backendId: 'github', canWrite: true } }) }),
        canonicalKey: async (raw: string) => {
          if (opts.throwOnCall !== undefined) throw opts.throwOnCall
          return raw
        },
        setCache: () => undefined,
        logCtx: {
          fire: (level: string, event: string, fields?: unknown) => {
            logs.push({ level, event, fields: (fields || {}) as Record<string, unknown> })
          },
          isEnabled: () => true,
        },
        detectionExec: async () => ({ code: 0, stdout: '', stderr: '' }),
        openSession: async () => ({
          ok: true,
          backendId: 'github',
          repoRef: { refId: 'o/r' },
          call: async () => ({ ok: false, error: opts.sessionError }),
        }),
      })
    }

    // 1. 注册表未就绪：{ kind: 'env', message: '...' }（真实复现 wf.listLabels 现场）
    logs.length = 0
    const cwd1 = makeCwd({ registryNull: true })
    const res1 = await cwd1.handleListLabels({ cwd: 'D:/demo/repo' })
    assert.equal(res1.ok, false)
    assert.equal(logs.length, 1)
    assert.equal(logs[0].event, 'host.call.fail')
    assert.equal(logs[0].fields.errorKind, 'env')
    assert.notEqual(logs[0].fields.errorHash, '27597cab')
    assert.equal(logs[0].fields.errorHash, hash8(res1.error.message))
    for (const k of Object.keys(logs[0].fields)) assert.ok(allowedKeys.has(k), `非白名单字段: ${k}`)

    // 2. 只有 kind 的对象错误（无 message）
    logs.length = 0
    const cwd2 = makeCwd({ sessionError: { kind: 'timeout' } })
    await cwd2.handleListLabels({ cwd: 'D:/demo/repo' })
    assert.equal(logs.length, 1)
    assert.equal(logs[0].fields.errorKind, 'timeout')
    assert.equal(logs[0].fields.errorHash, hash8('timeout'))
    assert.notEqual(logs[0].fields.errorHash, '27597cab')

    // 3. reason 优先于 kind 作为 errorKind，但 errorHash 优先取 message || kind || reason
    logs.length = 0
    const fakeToken = 'ghp_fakeTokenForTestOnly0000000000'
    const cwd3 = makeCwd({ sessionError: { kind: 'network', reason: 'rate-limit', message: `fail ${fakeToken}` } })
    await cwd3.handleListLabels({ cwd: 'D:/demo/repo' })
    assert.equal(logs.length, 1)
    assert.equal(logs[0].fields.errorKind, 'rate-limit')
    assert.equal(logs[0].fields.errorHash, hash8(`fail ${fakeToken}`))
    assert.doesNotMatch(JSON.stringify(logs[0].fields), /ghp_fakeToken/)
    assert.doesNotMatch(JSON.stringify(logs[0].fields), /fail /)

    // 4. 空对象错误不撞 27597cab，回落 workspace-not-ok
    logs.length = 0
    const cwd4 = makeCwd({ sessionError: {} })
    await cwd4.handleListLabels({ cwd: 'D:/demo/repo' })
    assert.equal(logs.length, 1)
    assert.equal(logs[0].fields.errorHash, hash8('workspace-not-ok'))
    assert.notEqual(logs[0].fields.errorHash, '27597cab')
    assert.equal(logs[0].fields.errorKind, undefined)

    // 5. 抛出的纯对象错误（无 message）也不撞 27597cab
    logs.length = 0
    const cwd5 = makeCwd({ throwOnCall: { kind: 'conflict' } })
    await assert.rejects(() => cwd5.handleBind({ cwd: 'D:/demo/repo', backendId: 'github' }))
    assert.equal(logs.length, 1)
    assert.equal(logs[0].fields.errorHash, hash8('conflict'))
    assert.notEqual(logs[0].fields.errorHash, '27597cab')
  })

  it('fallback-reason：识别 timedOut: true（含内层 error）与中文「没有回话」，保持 unexpected EOF 为 graphql-error', () => {
    const emptyCtx = { platform: { env: { get: () => '' } } } as any

    assert.equal(pickFallbackReason({ timedOut: true, message: 'aborted by room tier' }, emptyCtx), 'timeout')
    assert.equal(
      pickFallbackReason({ ok: false, error: { kind: 'network', timedOut: true, message: 'aborted' } }, emptyCtx),
      'timeout',
    )
    assert.equal(
      pickFallbackReason({ message: 'gh 在 25000 毫秒内没有回话（命令 auth:status）' }, emptyCtx),
      'timeout',
    )
    assert.equal(
      pickFallbackReason(
        { ok: false, error: { kind: 'network', message: 'gh 在 25000 毫秒内没有回话', timedOut: false } },
        emptyCtx,
      ),
      'timeout',
    )
    assert.equal(
      pickFallbackReason({ message: 'Post "https://api.github.com/graphql": unexpected EOF' }, emptyCtx),
      'graphql-error',
    )
  })
})
