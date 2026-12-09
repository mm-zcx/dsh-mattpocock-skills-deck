/**
 * tests/phase2-t3-inline-apps.test.mts
 *
 * 阶段二票 #03 对话内联轻量 MCP App 归位与双端偏好互通端到端验收测试：
 *   1. 验证构建产物 dist/ui-status.html 与 dist/ui-suggest.html 存在且体积健康；
 *   2. 验证 dist/ui-status.html 包含窄转发口 deck_status_refresh 与 deck_status_prefs，
 *      且彻底移除已淘汰的 deck_ui_storage 与旧 deck_status_bar 刷新回退；
 *   3. 启动真实打包后的独立 Sidecar（sidecars/deck_pane/main.mjs --standalone）与
 *      真实打包后的薄 MCP 代理（dist/mcp-server.mjs）双进程：
 *      - Sidecar Web POST /api/v1/prefs.set 写入 matt-deck:antigravity-send-mode = 'context'
 *        与 matt-deck:auto-inline-bar = 'off'，薄 MCP 代理调用 deck_status_prefs(get) 与
 *        deck_status_bar 立即读回相同偏好；
 *      - 反向经薄 MCP 代理调用 deck_status_prefs(set, key='matt-deck:auto-inline-bar', value='on')，
 *        Sidecar Web POST /api/v1/prefs.get 立即读回 'on'，证明双端实时共享同一份 ${PLUGIN_DATA}/ui-prefs.json。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import {
  PREF_KEY_AUTO_INLINE_BAR,
  PREF_KEY_LOCALE,
  PREF_KEY_PANE_BAR_POS,
  PREF_KEY_SEND_MODE,
  parseAutoInlineBar,
  parseLocale,
  parsePaneBarPos,
  parseSendMode,
  parseSharedPrefs,
  serializeAutoInlineBar,
} from '../src/web/inline/shared-prefs.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_HTML_BYTES = Math.floor(9.5 * 1024 * 1024)
const MIN_INLINE_HTML_BYTES = 10 * 1024

test('1. shared-prefs 纯解析契约与构建产物净化校验', async () => {
  assert.equal(PREF_KEY_SEND_MODE, 'matt-deck:antigravity-send-mode')
  assert.equal(PREF_KEY_AUTO_INLINE_BAR, 'matt-deck:auto-inline-bar')
  assert.equal(PREF_KEY_PANE_BAR_POS, 'matt-deck:pane-bar-pos')
  assert.equal(PREF_KEY_LOCALE, 'matt-deck:locale')

  assert.equal(parseSendMode('context'), 'context')
  assert.equal(parseSendMode('unknown', 'send'), 'send')
  assert.equal(parseAutoInlineBar('off'), false)
  assert.equal(parseAutoInlineBar('on'), true)
  assert.equal(serializeAutoInlineBar(false), 'off')
  assert.equal(serializeAutoInlineBar(true), 'on')
  assert.equal(parsePaneBarPos('top'), 'top')
  assert.equal(parsePaneBarPos('bad', 'hidden'), 'hidden')
  assert.equal(parseLocale('en'), 'en')

  assert.deepEqual(
    parseSharedPrefs({
      [PREF_KEY_SEND_MODE]: 'context',
      [PREF_KEY_AUTO_INLINE_BAR]: 'off',
      [PREF_KEY_PANE_BAR_POS]: 'top',
      [PREF_KEY_LOCALE]: 'en',
    }),
    {
      sendMode: 'context',
      autoInlineBar: false,
      paneBarPos: 'top',
      locale: 'en',
    },
  )

  const uiStatusPath = path.join(REPO_ROOT, 'dist', 'ui-status.html')
  const uiSuggestPath = path.join(REPO_ROOT, 'dist', 'ui-suggest.html')
  const sidecarMainPath = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'main.mjs')
  const mcpServerPath = path.join(REPO_ROOT, 'dist', 'mcp-server.mjs')

  assert.equal(fsSync.existsSync(uiStatusPath), true, '缺少构建产物 dist/ui-status.html')
  assert.equal(fsSync.existsSync(uiSuggestPath), true, '缺少构建产物 dist/ui-suggest.html')
  assert.equal(fsSync.existsSync(sidecarMainPath), true, '缺少构建产物 sidecars/deck_pane/main.mjs')
  assert.equal(fsSync.existsSync(mcpServerPath), true, '缺少构建产物 dist/mcp-server.mjs')

  const statusStat = await fsp.stat(uiStatusPath)
  const suggestStat = await fsp.stat(uiSuggestPath)
  assert.ok(
    statusStat.size >= MIN_INLINE_HTML_BYTES && statusStat.size <= MAX_HTML_BYTES,
    `dist/ui-status.html 体积异常：${statusStat.size} B`,
  )
  assert.ok(
    suggestStat.size >= MIN_INLINE_HTML_BYTES && suggestStat.size <= MAX_HTML_BYTES,
    `dist/ui-suggest.html 体积异常：${suggestStat.size} B`,
  )

  const statusHtml = await fsp.readFile(uiStatusPath, 'utf8')
  const suggestHtml = await fsp.readFile(uiSuggestPath, 'utf8')

  assert.ok(statusHtml.includes('<!doctype html>'), 'dist/ui-status.html 必须是完整 HTML 文档')
  assert.ok(statusHtml.includes('deck_status_refresh'), 'dist/ui-status.html 必须包含窄转发口 deck_status_refresh')
  assert.ok(statusHtml.includes('deck_status_prefs'), 'dist/ui-status.html 必须包含窄转发口 deck_status_prefs')
  assert.ok(statusHtml.includes(PREF_KEY_SEND_MODE), 'dist/ui-status.html 必须包含共享发送模式偏好键')
  assert.ok(statusHtml.includes(PREF_KEY_AUTO_INLINE_BAR), 'dist/ui-status.html 必须包含共享自动状态条偏好键')
  assert.equal(statusHtml.includes('deck_ui_storage'), false, 'dist/ui-status.html 不得包含已淘汰的 deck_ui_storage')
  assert.equal(statusHtml.includes('deck_status_bar'), false, 'dist/ui-status.html 不得包含旧 deck_status_bar 刷新回退')

  assert.ok(suggestHtml.includes('<!doctype html>'), 'dist/ui-suggest.html 必须是完整 HTML 文档')
  assert.ok(suggestHtml.includes('ag-sug-wrap'), 'dist/ui-suggest.html 必须包含建议气泡根样式类')
})

test('2. 真实打包双进程端到端：Sidecar Web /api/v1/prefs.* 与薄 MCP 代理实时共享 ui-prefs.json', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t3-inline-'))
  const dataDir = path.join(tempRoot, 'plugin-data')
  const homeDir = path.join(tempRoot, 'fake-home')
  const mdWorkspace = path.join(tempRoot, 'md-workspace')
  const mcpCwd = path.join(tempRoot, 'mcp-cwd')

  let sidecarChild: ReturnType<typeof spawn> | null = null
  let client: Client | null = null

  t.after(async () => {
    if (client) await client.close().catch(() => {})
    if (sidecarChild && sidecarChild.exitCode === null && sidecarChild.signalCode === null) {
      try {
        if (process.platform === 'win32') sidecarChild.send('shutdown')
        else sidecarChild.kill('SIGTERM')
      } catch {}
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          try { sidecarChild?.kill('SIGKILL') } catch {}
          resolveExit()
        }, 4000)
        sidecarChild?.once('exit', () => {
          clearTimeout(timer)
          resolveExit()
        })
      })
    }
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await fsp.mkdir(mcpCwd, { recursive: true })
  await fsp.mkdir(path.join(mdWorkspace, '.scratch'), { recursive: true })
  await fsp.mkdir(path.join(mdWorkspace, 'docs', 'agents'), { recursive: true })
  await fsp.writeFile(
    path.join(mdWorkspace, 'docs', 'agents', 'workspace.yaml'),
    `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
    'utf8',
  )

  const sidecarEntry = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'main.mjs')
  const mcpEntry = path.join(REPO_ROOT, 'dist', 'mcp-server.mjs')

  const baseEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )

  sidecarChild = spawn(
    process.execPath,
    [sidecarEntry, '--standalone', `--plugin-root=${REPO_ROOT}`, `--data-dir=${dataDir}`, `--home-dir=${homeDir}`],
    {
      cwd: path.join(REPO_ROOT, 'sidecars', 'deck_pane'),
      env: {
        ...baseEnv,
        PLUGIN_DATA: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    },
  )

  let sidecarStderr = ''
  sidecarChild.stderr?.on('data', (chunk: Buffer) => {
    sidecarStderr += chunk.toString('utf8')
  })

  const ready = await new Promise<{ ipcPort: number; webPort: number; instanceId: string }>((resolveReady, rejectReady) => {
    let stdoutBuf = ''
    const deadline = setTimeout(() => {
      rejectReady(new Error(`打包版 Sidecar 启动超时；stderr=${sidecarStderr}`))
    }, 15000)

    const onEarlyExit = (code: number | null) => {
      clearTimeout(deadline)
      rejectReady(new Error(`打包版 Sidecar 提前退出 code=${code}；stderr=${sidecarStderr}`))
    }
    sidecarChild?.once('exit', onEarlyExit)

    sidecarChild?.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      let nl = stdoutBuf.indexOf('\n')
      while (nl >= 0) {
        const line = stdoutBuf.slice(0, nl).trim()
        stdoutBuf = stdoutBuf.slice(nl + 1)
        if (line.startsWith('SIDECAR_READY:')) {
          clearTimeout(deadline)
          sidecarChild?.off('exit', onEarlyExit)
          resolveReady(
            JSON.parse(line.slice('SIDECAR_READY:'.length)) as {
              ipcPort: number
              webPort: number
              instanceId: string
            },
          )
          return
        }
        nl = stdoutBuf.indexOf('\n')
      }
    })
  })

  assert.ok(ready.webPort > 0, `Sidecar Web 端口无效：${ready.webPort}`)

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpEntry, `--plugin-root=${REPO_ROOT}`, `--data-dir=${dataDir}`],
    cwd: mcpCwd,
    env: {
      ...baseEnv,
      PLUGIN_DATA: dataDir,
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
  })

  client = new Client({ name: 'phase2-t3-inline-e2e-client', version: '2.0.0' }, { capabilities: {} })
  await client.connect(transport)

  // 确认通过 MCP 资源接口读回的正是打包后的新 HTML（非兜底壳、无 deck_ui_storage）
  const statusRes = await client.readResource({ uri: 'ui://matt-skills-deck/status.html' })
  const statusResText = String((statusRes.contents[0] as { text?: string }).text || '')
  assert.equal(statusResText.includes('data-fallback="true"'), false, 'status.html 资源不应回退到兜底占位页')
  assert.ok(statusResText.includes('deck_status_refresh'))
  assert.ok(statusResText.includes('deck_status_prefs'))
  assert.equal(statusResText.includes('deck_ui_storage'), false)

  const webBase = `http://127.0.0.1:${ready.webPort}`

  // 方向 1：Sidecar Web /api/v1/prefs.set -> 薄 MCP 代理 deck_status_prefs(get) & deck_status_bar
  const setSendRes = await fetch(`${webBase}/api/v1/prefs.set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: PREF_KEY_SEND_MODE, value: 'context' }),
  })
  assert.equal(setSendRes.status, 200)
  const setSendJson = (await setSendRes.json()) as { ok?: boolean; data?: { prefs?: Record<string, string> } }
  assert.equal(setSendJson.ok, true)
  assert.equal(setSendJson.data?.prefs?.[PREF_KEY_SEND_MODE], 'context')

  const setAutoOffRes = await fetch(`${webBase}/api/v1/prefs.set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: PREF_KEY_AUTO_INLINE_BAR, value: 'off' }),
  })
  assert.equal(setAutoOffRes.status, 200)
  const setAutoOffJson = (await setAutoOffRes.json()) as { ok?: boolean; data?: { prefs?: Record<string, string> } }
  assert.equal(setAutoOffJson.ok, true)
  assert.equal(setAutoOffJson.data?.prefs?.[PREF_KEY_AUTO_INLINE_BAR], 'off')

  const mcpPrefsGet = (await client.callTool({
    name: 'deck_status_prefs',
    arguments: { action: 'get' },
  })) as { isError?: boolean; structuredContent?: { prefs?: Record<string, string> } }
  assert.ok(!mcpPrefsGet.isError, `deck_status_prefs(get) 失败: ${JSON.stringify(mcpPrefsGet)}`)
  assert.equal(mcpPrefsGet.structuredContent?.prefs?.[PREF_KEY_SEND_MODE], 'context')
  assert.equal(mcpPrefsGet.structuredContent?.prefs?.[PREF_KEY_AUTO_INLINE_BAR], 'off')

  const mcpStatusBar = (await client.callTool({
    name: 'deck_status_bar',
    arguments: { cwd: mdWorkspace },
  })) as { isError?: boolean; structuredContent?: { ok?: boolean; prefs?: Record<string, string> } }
  assert.ok(!mcpStatusBar.isError, `deck_status_bar 失败: ${JSON.stringify(mcpStatusBar)}`)
  assert.equal(mcpStatusBar.structuredContent?.ok, true)
  assert.equal(mcpStatusBar.structuredContent?.prefs?.[PREF_KEY_SEND_MODE], 'context')
  assert.equal(mcpStatusBar.structuredContent?.prefs?.[PREF_KEY_AUTO_INLINE_BAR], 'off')

  // 方向 2：薄 MCP 代理 deck_status_prefs(set) -> Sidecar Web /api/v1/prefs.get & ui-prefs.json 落盘校验
  const mcpPrefsSet = (await client.callTool({
    name: 'deck_status_prefs',
    arguments: { action: 'set', key: PREF_KEY_AUTO_INLINE_BAR, value: 'on' },
  })) as { isError?: boolean; structuredContent?: { prefs?: Record<string, string> } }
  assert.ok(!mcpPrefsSet.isError, `deck_status_prefs(set) 失败: ${JSON.stringify(mcpPrefsSet)}`)
  assert.equal(mcpPrefsSet.structuredContent?.prefs?.[PREF_KEY_AUTO_INLINE_BAR], 'on')

  const webPrefsGetRes = await fetch(`${webBase}/api/v1/prefs.get`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(webPrefsGetRes.status, 200)
  const webPrefsGetJson = (await webPrefsGetRes.json()) as {
    ok?: boolean
    data?: { prefs?: Record<string, string> }
  }
  assert.equal(webPrefsGetJson.ok, true)
  assert.equal(webPrefsGetJson.data?.prefs?.[PREF_KEY_AUTO_INLINE_BAR], 'on')
  assert.equal(webPrefsGetJson.data?.prefs?.[PREF_KEY_SEND_MODE], 'context')

  const diskPrefsPath = path.join(dataDir, 'ui-prefs.json')
  assert.equal(fsSync.existsSync(diskPrefsPath), true, '必须持久化写出 ${PLUGIN_DATA}/ui-prefs.json')
  const diskPrefs = JSON.parse(await fsp.readFile(diskPrefsPath, 'utf8')) as Record<string, string>
  assert.equal(diskPrefs[PREF_KEY_AUTO_INLINE_BAR], 'on')
  assert.equal(diskPrefs[PREF_KEY_SEND_MODE], 'context')
})
