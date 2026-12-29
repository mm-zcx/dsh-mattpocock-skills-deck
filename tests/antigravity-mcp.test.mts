/**
 * tests/antigravity-mcp.test.mts —— 单核架构双进程端到端集成测试（打包后 dist/mcp-server.mjs ↔ sidecars/deck_pane/main.mjs）
 *
 * 通过真实 Stdio MCP 客户端连接打包产物 dist/mcp-server.mjs，并拉起打包产物 sidecars/deck_pane/main.mjs（--standalone + 宿主 sidecar_sdk 模式），验证：
 *   1. 工具清单精简为 12 模型可见 + 2 app-only（彻底移除 open_matt_skills_deck / deck_ui_rpc / deck_ui_storage / deck_ui_workspaces）
 *   2. 仅暴露 2 套对话内联 MCP App UI 资源（ui://matt-skills-deck/suggest.html 与 status.html，彻底移除 ui://matt-skills-deck/app.html）
 *   3. 本地 Markdown 后端经打包后双进程 IPC 闭环（deck_context → deck_issue_create → deck_issue_list → deck_issue_get → deck_issue_patch）
 *   4. Web /api/v1/* 与临时兼容桥 /api/rpc（skill.readDoc、wf.snapshot、wf.chain）同核互通
 *   5. deck_status_bar、deck_status_refresh 与 deck_status_prefs 与 /api/v1/prefs.* 及 /api/storage 共享 ui-prefs.json
 *   6. suggest_next_steps 纯本地即时排序与结构校验
 *   7. Gitea 内置后端自动识别与检查链（tea:installed / tea:authed / tea:repoAccess）
 *   8. hooks/sync-workspace.mjs 与无状态 /api/workspaces、/api/v1/workspace.attention 多窗口隔离
 *   9. 若本机存在 Antigravity sidecar_sdk 运行时，验证原生 Sidecar 宿主接入与中文路径 workspaceUris 实时切换
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_ENTRY = path.join(ROOT, 'dist', 'mcp-server.mjs')
const SIDECAR_ENTRY = path.join(ROOT, 'sidecars', 'deck_pane', 'main.mjs')

const EXPECTED_DECK_TOOLS = [
  'deck_context',
  'deck_issue_get',
  'deck_map_snapshot',
  'deck_issue_list',
  'deck_issue_create',
  'deck_map_plan_create',
  'deck_map_link',
  'deck_issue_patch',
  'deck_issue_report',
  'deck_work_route',
]

interface StandaloneSidecarHandle {
  readonly pid: number
  readonly ipcPort: number
  readonly webPort: number
  readonly instanceId: string
  stop(): Promise<void>
}

async function startStandaloneSidecar(params: {
  pluginRoot: string
  dataDir: string
  homeDir: string
  cwd: string
}): Promise<StandaloneSidecarHandle> {
  const child = spawn(
    process.execPath,
    [
      SIDECAR_ENTRY,
      '--standalone',
      `--plugin-root=${params.pluginRoot}`,
      `--data-dir=${params.dataDir}`,
      `--home-dir=${params.homeDir}`,
    ],
    {
      cwd: params.cwd,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        ),
        PLUGIN_ROOT: params.pluginRoot,
        PLUGIN_DATA: params.dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    },
  )

  let stderrBuf = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8')
  })

  let exited = false
  const exitPromise = new Promise<void>((resolveExit) => {
    child.once('exit', () => {
      exited = true
      resolveExit()
    })
  })

  const ready = await new Promise<{ pid: number; ipcPort: number; webPort: number; instanceId: string }>(
    (resolveReady, rejectReady) => {
      let stdoutBuf = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        rejectReady(new Error(`打包 Sidecar 启动超时；stderr=${stderrBuf}`))
      }, 15000)

      const onEarlyExit = (code: number | null) => {
        clearTimeout(timer)
        rejectReady(new Error(`打包 Sidecar 提前退出 (code=${code})；stderr=${stderrBuf}`))
      }
      child.once('exit', onEarlyExit)

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8')
        let newlineIdx = stdoutBuf.indexOf('\n')
        while (newlineIdx >= 0) {
          const line = stdoutBuf.slice(0, newlineIdx).trim()
          stdoutBuf = stdoutBuf.slice(newlineIdx + 1)
          if (line.startsWith('SIDECAR_READY:')) {
            clearTimeout(timer)
            child.off('exit', onEarlyExit)
            resolveReady(
              JSON.parse(line.slice('SIDECAR_READY:'.length)) as {
                pid: number
                ipcPort: number
                webPort: number
                instanceId: string
              },
            )
            return
          }
          newlineIdx = stdoutBuf.indexOf('\n')
        }
      })
    },
  )

  return {
    pid: ready.pid,
    ipcPort: ready.ipcPort,
    webPort: ready.webPort,
    instanceId: ready.instanceId,
    async stop() {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          try { child.send('shutdown') } catch { child.kill('SIGTERM') }
        } else {
          child.kill('SIGTERM')
        }
      }
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) =>
          setTimeout(() => {
            if (!exited && child.exitCode === null) {
              try { child.kill('SIGKILL') } catch {}
            }
            resolve()
          }, 4000),
        ),
      ])
    },
  }
}

test('Antigravity 单核打包产物双进程端到端全流程验证', async (t) => {
  assert.equal(fsSync.existsSync(SERVER_ENTRY), true, '缺少打包产物 dist/mcp-server.mjs，请先运行 npm run build')
  assert.equal(fsSync.existsSync(SIDECAR_ENTRY), true, '缺少打包产物 sidecars/deck_pane/main.mjs，请先运行 npm run build')

  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-ag-test-'))
  const dataDir = path.join(tempRoot, 'plugin-data')
  const homeDir = path.join(tempRoot, 'home')
  const sidecarCwd = path.join(tempRoot, 'sidecar-cwd')
  const mcpCwd = path.join(tempRoot, 'mcp-cwd')
  const mdWorkspace = path.join(tempRoot, 'md-workspace')

  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await fsp.mkdir(sidecarCwd, { recursive: true })
  await fsp.mkdir(mcpCwd, { recursive: true })
  await fsp.mkdir(path.join(mdWorkspace, 'docs', 'agents'), { recursive: true })
  await fsp.writeFile(
    path.join(mdWorkspace, 'docs', 'agents', 'workspace.yaml'),
    `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
    'utf8',
  )
  await fsp.writeFile(
    path.join(mdWorkspace, 'docs', 'agents', 'issue-tracker.md'),
    '# Issue Tracker\n\nBackend: local-markdown\n',
    'utf8',
  )

  const sidecar = await startStandaloneSidecar({
    pluginRoot: ROOT,
    dataDir,
    homeDir,
    cwd: sidecarCwd,
  })
  const webBaseUrl = `http://127.0.0.1:${sidecar.webPort}`

  const postWebRaw = async (
    route: string,
    body?: Record<string, unknown>,
    method: 'GET' | 'POST' = 'POST',
  ): Promise<{ status: number; json: any }> => {
    const r = await fetch(`${webBaseUrl}${route}`, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    })
    let json: any = null
    try {
      json = await r.json()
    } catch {
      json = null
    }
    return { status: r.status, json }
  }

  const postWeb = async <T = any>(route: string, body: Record<string, unknown>): Promise<T> => {
    const res = await postWebRaw(route, body, 'POST')
    return res.json as T
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY, `--plugin-root=${ROOT}`, `--data-dir=${dataDir}`],
    cwd: mcpCwd,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      ),
      PLUGIN_DATA: dataDir,
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
  })

  const client = new Client(
    { name: 'antigravity-single-core-client', version: '2.0.0' },
    { capabilities: {} },
  )

  await client.connect(transport)

  t.after(async () => {
    try { await client.close() } catch {}
    await sidecar.stop().catch(() => {})
    try { await fsp.rm(tempRoot, { recursive: true, force: true }) } catch {}
  })

  await t.test('1. 单核工具清单（12 模型可见 + 2 app-only）与 Antigravity 元数据合规', async () => {
    const pluginManifest = JSON.parse(await fsp.readFile(path.join(ROOT, 'plugin.json'), 'utf8'))
    const mcpCfg = JSON.parse(await fsp.readFile(path.join(ROOT, 'mcp_config.json'), 'utf8'))
    const serverKey = Object.keys(mcpCfg.mcpServers || {})[0]
    assert.ok(serverKey, 'mcp_config.json 缺少 mcpServers 定义')

    const listed = await client.listTools()
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]))
    assert.equal(listed.tools.length, 14, `单核 MCP 应精确暴露 14 个工具，实得：${listed.tools.map((x) => x.name).join(', ')}`)

    for (const tool of listed.tools) {
      const fqName = `mcp_${pluginManifest.name}_${serverKey}_${tool.name}`
      assert.ok(
        /^[a-zA-Z0-9_-]{1,64}$/.test(fqName),
        `工具名 ${fqName}（长度 ${fqName.length}）违反 Antigravity 64 字符限制`,
      )
    }

    for (const name of EXPECTED_DECK_TOOLS) {
      assert.ok(byName.has(name), `缺少 deck 工具：${name}`)
    }

    for (const removed of ['open_matt_skills_deck', 'deck_ui_rpc', 'deck_ui_storage', 'deck_ui_workspaces']) {
      assert.equal(byName.has(removed), false, `单核瘦身版不应继续暴露已淘汰工具：${removed}`)
    }

    const suggestTool = byName.get('suggest_next_steps') as any
    assert.ok(suggestTool)
    assert.equal(suggestTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/suggest.html')

    const statusBarTool = byName.get('deck_status_bar') as any
    assert.ok(statusBarTool)
    assert.equal(statusBarTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/status.html')

    for (const appTool of ['deck_status_refresh', 'deck_status_prefs']) {
      const def = byName.get(appTool) as any
      assert.ok(def, `缺少 app-only 窄工具：${appTool}`)
      assert.deepEqual(def._meta?.ui?.visibility, ['app'], `${appTool} 必须标记为仅界面可见`)
    }
  })

  await t.test('2. 两套 MCP App 内联 UI 资源（suggest.html 与 status.html）MIME 与 CSP 校验', async () => {
    const resList = await client.listResources()
    const uris = resList.resources.map((r) => r.uri)
    assert.deepEqual(
      new Set(uris),
      new Set(['ui://matt-skills-deck/suggest.html', 'ui://matt-skills-deck/status.html']),
      `仅允许保留 suggest.html 与 status.html，实得：${uris.join(', ')}`,
    )
    assert.equal(uris.includes('ui://matt-skills-deck/app.html'), false, '必须彻底移除旧版 ui://matt-skills-deck/app.html')

    for (const uri of ['ui://matt-skills-deck/suggest.html', 'ui://matt-skills-deck/status.html']) {
      const read = await client.readResource({ uri })
      assert.equal(read.contents.length, 1)
      const item = read.contents[0] as any
      assert.equal(item.mimeType, 'text/html;profile=mcp-app')
      assert.ok(typeof item.text === 'string' && item.text.length > 5000, `${uri} 内容过短`)
      assert.ok(item.text.includes('<!doctype html>'))
      assert.ok(!/<script[^>]+src=["']https?:/i.test(item.text), `${uri} 不得引用外部脚本`)
      assert.ok(Buffer.byteLength(item.text, 'utf8') < 10 * 1024 * 1024, `${uri} 超过 10 MiB 限制`)
    }
  })

  await t.test('3. 打包单核双进程：本地 Markdown 工单全周期 + Web /api/v1/*（零 /api/rpc）', async () => {
    const ctxRes = (await client.callTool({
      name: 'deck_context',
      arguments: { cwd: mdWorkspace },
    })) as any
    assert.ok(!ctxRes.isError)
    assert.equal(ctxRes.structuredContent?.status, 'ok', `deck_context 失败：${JSON.stringify(ctxRes.structuredContent)}`)

    const createRes = (await client.callTool({
      name: 'deck_issue_create',
      arguments: {
        cwd: mdWorkspace,
        kind: 'issue',
        title: '验证单核双进程 Markdown 工单闭环',
        body: '通过 dist/mcp-server.mjs 转发到 sidecars/deck_pane/main.mjs 写入。',
        effort: 'ag-single-core',
      },
    })) as any
    assert.ok(!createRes.isError)
    assert.equal(createRes.structuredContent?.status, 'ok')
    const createdKey = String(createRes.structuredContent?.data?.ticket?.key || '')
    assert.ok(createdKey, '创建工单应返回有效 key')

    const listRes = (await client.callTool({
      name: 'deck_issue_list',
      arguments: { cwd: mdWorkspace, state: 'open' },
    })) as any
    assert.ok(!listRes.isError)
    assert.ok(String(listRes.content?.[0]?.text || '').includes('验证单核双进程 Markdown 工单闭环'))

    const getRes = (await client.callTool({
      name: 'deck_issue_get',
      arguments: { cwd: mdWorkspace, key: createdKey, effort: 'ag-single-core' },
    })) as any
    assert.ok(!getRes.isError)
    assert.equal(getRes.structuredContent?.data?.ticket?.key, createdKey)

    const patchRes = (await client.callTool({
      name: 'deck_issue_patch',
      arguments: {
        cwd: mdWorkspace,
        key: createdKey,
        effort: 'ag-single-core',
        comment: '单核双进程补丁验证评论',
      },
    })) as any
    assert.ok(!patchRes.isError)
    assert.equal(patchRes.structuredContent?.status, 'ok')

    const v1Snap = await postWeb('/api/v1/snapshot.read', { cwd: mdWorkspace })
    assert.equal(v1Snap.ok, true)
    assert.equal(v1Snap.data?.backendId, 'markdown')

    const v1Checks = await postWeb('/api/v1/checks.run', { cwd: mdWorkspace, force: true })
    assert.equal(v1Checks.ok, true)

    // 旧 DSH 兼容桥已物理删除：/api/rpc 与 /api/health 必须返回 404
    const legacySnap = await postWebRaw('/api/rpc', {
      method: 'wf.snapshot',
      args: { cwd: mdWorkspace, force: true },
    })
    assert.equal(legacySnap.status, 404, '/api/rpc 必须返回 404')

    const legacyHealth = await postWebRaw('/api/health', undefined, 'GET')
    assert.equal(legacyHealth.status, 404, '/api/health 必须返回 404')
  })

  await t.test('4. skill.readDoc 经 Web /api/v1/skills.readDoc 返回中英双语对照（/api/rpc 归零 404）', async () => {
    const v1Doc = await postWeb('/api/v1/skills.readDoc', {
      skillName: 'wayfinder',
      cwd: mdWorkspace,
      lang: 'both',
    })
    assert.equal(v1Doc.ok, true, `skills.readDoc 失败：${JSON.stringify(v1Doc)}`)
    assert.ok(String(v1Doc.data?.en || '').includes('Wayfinder'), '缺少英文原版内容')
    assert.ok(String(v1Doc.data?.zh || '').includes('寻路'), '缺少中文译文内容')

    const rpcDoc = await postWebRaw('/api/rpc', {
      method: 'skill.readDoc',
      args: { name: 'wayfinder', cwd: mdWorkspace },
    })
    assert.equal(rpcDoc.status, 404, '/api/rpc 必须返回 404')
  })

  await t.test('5. deck_status_bar、deck_status_refresh 与 deck_status_prefs 共享 ui-prefs.json', async () => {
    const setPref = (await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'set', key: 'test.pref', value: 'hello-ag-single-core' },
    })) as any
    assert.ok(!setPref.isError)
    assert.equal(setPref.structuredContent?.prefs?.['test.pref'], 'hello-ag-single-core')

    const v1Prefs = await postWeb('/api/v1/prefs.get', {})
    assert.equal(v1Prefs.ok, true)
    assert.equal(v1Prefs.data?.prefs?.['test.pref'], 'hello-ag-single-core')

    const legacyLoad = await postWebRaw('/api/storage', { op: 'load' })
    assert.equal(legacyLoad.status, 404, '/api/storage 必须返回 404')

    const barRes = (await client.callTool({
      name: 'deck_status_bar',
      arguments: { cwd: mdWorkspace, force: true },
    })) as any
    assert.ok(!barRes.isError)
    const sc = barRes.structuredContent
    assert.equal(sc?.ok, true)
    assert.equal(sc?.backendId, 'markdown')
    assert.equal(sc?.repoName, 'md-workspace')
    assert.ok(Number(sc?.takeableCount) >= 1, `预期至少 1 张可接工单，实得：${JSON.stringify(sc)}`)
    assert.ok(Number(sc?.envTotal) > 0 && Number(sc?.envPassed) > 0, `预期返回真实环境检查项计数，实得：${JSON.stringify(sc)}`)
    assert.ok(String(barRes.content?.[0]?.text || '').includes('可接'))

    const refreshRes = (await client.callTool({
      name: 'deck_status_refresh',
      arguments: { cwd: mdWorkspace, force: true },
    })) as any
    assert.ok(!refreshRes.isError)
    assert.equal(refreshRes.structuredContent?.ok, true)

    await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'remove', key: 'test.pref' },
    })
  })

  await t.test('6. suggest_next_steps 本地排序与校验（纯内存零后端）', async () => {
    const res = (await client.callTool({
      name: 'suggest_next_steps',
      arguments: {
        items: [
          {
            intro: '查看本地任务板',
            prompt: '打开右侧 MattSkillsDeck 面板',
            reason: '单核 Sidecar 与 MCP 代理已就绪',
            gain: '直观浏览探索地图和工单进度',
            cost: '切到右侧辅助面板',
            priority: 7,
          },
          {
            intro: '发起新探索地图',
            prompt: '/wayfinder 规划下一阶段前端重写方案',
            reason: '阶段一完成后即可切入原生 Svelte 前端',
            gain: '提前拆清模块与验收边界',
            cost: '需要一轮需求问答',
            priority: 9.5,
          },
        ],
      },
    })) as any
    assert.ok(!res.isError)
    assert.equal(res.structuredContent?.ok, true)
    assert.equal(res.structuredContent?.items?.length, 2)
    assert.equal(res.structuredContent?.items?.[0]?.intro, '发起新探索地图')
  })

  await t.test('7. Gitea 内置后端自动识别与检查链端到端验证', async () => {
    const giteaWorkspace = path.join(tempRoot, 'gitea-workspace')
    await fsp.mkdir(path.join(giteaWorkspace, '.git'), { recursive: true })
    await fsp.mkdir(path.join(giteaWorkspace, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(giteaWorkspace, '.git', 'config'),
      '[remote "origin"]\n\turl = https://gitea.example.com/demo-org/demo-repo.git\n',
      'utf8',
    )
    await fsp.writeFile(
      path.join(giteaWorkspace, 'docs', 'agents', 'issue-tracker.md'),
      '# Issue tracker: Gitea\n\nUse `tea` CLI.\n',
      'utf8',
    )

    const ctxRes = await client.callTool({
      name: 'deck_context',
      arguments: { cwd: giteaWorkspace },
    })
    assert.ok(!ctxRes.isError, 'deck_context 不应报错')
    const ctxText = String((ctxRes.content as any[])?.[0]?.text || '')
    assert.ok(ctxText.includes('gitea'), `deck_context 应识别到 gitea 后端，实际返回：${ctxText}`)

    const v1Checks = await postWeb('/api/v1/checks.list', { cwd: giteaWorkspace })
    assert.equal(v1Checks.ok, true, `checks.list 失败：${JSON.stringify(v1Checks)}`)
    assert.equal(v1Checks.data?.backendId, 'gitea')
    const stepIds = (v1Checks.data?.items || []).map((s: any) => s?.id)
    assert.ok(stepIds.includes('tea:installed'), `检查链应包含 tea:installed，实际：${JSON.stringify(stepIds)}`)
    assert.ok(stepIds.includes('tea:authed'), `检查链应包含 tea:authed，实际：${JSON.stringify(stepIds)}`)
    assert.ok(stepIds.includes('tea:repoAccess'), `检查链应包含 tea:repoAccess，实际：${JSON.stringify(stepIds)}`)
  })

  await t.test('8. hooks 同步、无状态 /api/workspaces 切换与视野上报隔离', async () => {
    const projectA = path.join(tempRoot, 'project-alpha')
    const projectB = path.join(tempRoot, 'project-beta')
    await fsp.mkdir(projectA, { recursive: true })
    await fsp.mkdir(projectB, { recursive: true })

    const hookScript = path.join(ROOT, 'hooks', 'sync-workspace.mjs')
    const runHook = (payload: Record<string, unknown>) => {
      const r = spawnSync(process.execPath, [hookScript], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: { ...process.env, PLUGIN_DATA: dataDir },
      })
      assert.equal(r.status, 0, `钩子退出码异常：${r.stderr}`)
      return JSON.parse(r.stdout.trim()) as Record<string, any>
    }

    assert.deepEqual(
      runHook({
        hookEventName: 'SessionStart',
        conversationId: 'conv-a',
        cwd: projectA,
        workspacePaths: [projectA],
      }),
      {},
    )

    const preOut0 = runHook({
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'conv-b',
      cwd: projectB,
      workspacePaths: [projectB],
    })
    const preMsg0 = String(preOut0.injectSteps?.[0]?.systemMessage?.systemMessage || '')
    assert.ok(
      Array.isArray(preOut0.injectSteps)
        && preMsg0.includes('suggest_next_steps')
        && !preMsg0.includes('调用一次 deck_status_bar')
        && preMsg0.includes('不要在回复末尾自动调用 deck_status_bar'),
    )
    assert.deepEqual(
      runHook({
        hookEventName: 'PreInvocation',
        invocationNum: 1,
        conversationId: 'conv-b',
        cwd: projectB,
        workspacePaths: [projectB],
      }),
      {},
    )

    await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'set', key: 'matt-deck:auto-inline-bar', value: 'off' },
    })
    assert.deepEqual(
      runHook({
        hookEventName: 'PreInvocation',
        invocationNum: 0,
        conversationId: 'conv-b',
        cwd: projectB,
        workspacePaths: [projectB],
      }),
      {},
    )
    await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'remove', key: 'matt-deck:auto-inline-bar' },
    })

    const wsA = await postWeb('/api/v1/workspace.list', {
      conversationId: 'conv-a',
      workspaceUris: [pathToFileURL(projectA).href],
    })
    assert.equal(wsA.ok, true)
    assert.equal(wsA.data?.resolvedCwd, path.resolve(projectA))

    const wsB = await postWeb('/api/v1/workspace.list', {
      conversationId: 'conv-b',
      workspaceUris: [pathToFileURL(projectB).href],
    })
    assert.equal(wsB.ok, true)
    assert.equal(wsB.data?.resolvedCwd, path.resolve(projectB))

    const legacyWs = await postWebRaw('/api/workspaces', {
      op: 'syncHost',
      conversationId: 'conv-a',
      workspaceUris: [pathToFileURL(projectA).href],
    })
    assert.equal(legacyWs.status, 404, '/api/workspaces 必须返回 404')

    const attRes = await postWeb('/api/v1/workspace.attention', {
      windowId: 'aux-win-a',
      cwd: projectA,
      visible: true,
    })
    assert.equal(attRes.ok, true)
    assert.equal(attRes.data?.maxActiveRoots, 2)
  })

  await t.test('9. 原生 Sidecar（sidecars/deck_pane）配置与 sidecar_sdk 宿主模式验证', async () => {
    const sidecarDir = path.join(ROOT, 'sidecars', 'deck_pane')
    const sidecarCfg = JSON.parse(await fsp.readFile(path.join(sidecarDir, 'sidecar.json'), 'utf8'))
    assert.equal(sidecarCfg.has_web_ui, true)
    assert.equal(sidecarCfg.agent_permissions?.allows_user_interactions, true)
    assert.ok(
      sidecarCfg.ui_config?.views?.some((v: any) => v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE'),
      'sidecar.json 缺少 SIDECAR_UI_ENTRYPOINT_AUX_PANE 视图',
    )

    assert.equal(fsSync.existsSync(path.join(sidecarDir, 'index.html')), false, '旧壳 sidecars/deck_pane/index.html 必须物理清除')
    const webHtml = await fsp.readFile(path.join(sidecarDir, 'web', 'index.html'), 'utf8')
    assert.ok(webHtml.includes('<script src="/preload.js"></script>'), 'Sidecar web/index.html 必须加载 /preload.js')
    assert.ok(Buffer.byteLength(webHtml, 'utf8') < 5 * 1024)

    const registerLoader = path.join(
      os.homedir(),
      '.gemini',
      'antigravity',
      'lib',
      'node_modules',
      'sidecar_sdk',
      'register_loader.js',
    )
    if (!fsSync.existsSync(registerLoader)) {
      return
    }

    const hostDataDir = path.join(tempRoot, 'sdk-host-data')
    await fsp.mkdir(hostDataDir, { recursive: true })

    const freePort = await new Promise<number>((resolvePort, rejectPort) => {
      const srv = net.createServer()
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address() as net.AddressInfo
        srv.close(() => resolvePort(addr.port))
      })
      srv.on('error', rejectPort)
    })

    const token = 'test-sidecar-token-123'
    const child = spawn(
      process.execPath,
      ['--import', pathToFileURL(registerLoader).href, SIDECAR_ENTRY],
      {
        cwd: sidecarDir,
        env: {
          ...process.env,
          PLUGIN_ROOT: ROOT,
          PLUGIN_DATA: hostDataDir,
          HOME: homeDir,
          USERPROFILE: homeDir,
          ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
          ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
          ANTIGRAVITY_SIDECAR_WEB_PORT: String(freePort),
          ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )

    const killChild = () => {
      try { child.kill() } catch {}
    }

    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        const deadline = setTimeout(() => rejectReady(new Error('Sidecar 宿主模式启动超时')), 10000)
        child.stdout?.on('data', (chunk) => {
          if (String(chunk).includes('listening on')) {
            clearTimeout(deadline)
            resolveReady()
          }
        })
        child.on('exit', (code) => {
          clearTimeout(deadline)
          rejectReady(new Error(`Sidecar 宿主模式提前退出 (code=${code})`))
        })
      })

      const baseUrl = `http://127.0.0.1:${freePort}`
      const post = async (route: string, body: Record<string, unknown>) => {
        const r = await fetch(`${baseUrl}${route}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Sidecar-Token': token,
          },
          body: JSON.stringify(body),
        })
        assert.equal(r.status, 200, `${route} 返回状态 ${r.status}`)
        return (await r.json()) as any
      }

      const indexResp = await fetch(`${baseUrl}/`)
      assert.equal(indexResp.status, 200)
      assert.ok((await indexResp.text()).includes('/preload.js'))

      const preloadResp = await fetch(`${baseUrl}/preload.js`)
      assert.equal(preloadResp.status, 200)
      assert.ok((await preloadResp.text()).includes('getWorkspaceUris'))

      // 验证含中文路径的 workspaceUris 瞬间切换仅走 /api/v1/*，且 /api/workspaces、/api/rpc、/legacy 返回 404
      const projCn = path.join(tempRoot, '配置项目')
      await fsp.mkdir(projCn, { recursive: true })
      const wsRes1 = await post('/api/v1/workspace.list', {
        workspaceUris: [pathToFileURL(projCn).href],
        conversationId: 'idle-old-conv-1',
      })
      assert.equal(wsRes1.ok, true)
      assert.equal(wsRes1.data?.resolvedCwd, path.resolve(projCn))

      const v1Health = await fetch(`${baseUrl}/api/v1/health`)
      assert.equal(v1Health.status, 200)
      const healthBody = (await v1Health.json()) as { ok: boolean; data: { runtime: { sqliteAvailable: boolean } } }
      assert.equal(healthBody.ok, true)
      assert.equal(healthBody.data.runtime.sqliteAvailable, true)

      const docRes = await post('/api/v1/skills.readDoc', {
        skillName: 'wayfinder',
        cwd: mdWorkspace,
        lang: 'both',
      })
      assert.equal(docRes.ok, true)
      assert.ok(String(docRes.data?.zh || '').includes('寻路'))

      const legacyPageResp = await fetch(`${baseUrl}/legacy`)
      assert.equal(legacyPageResp.status, 404, 'SidecarApp 模式 /legacy 必须返回 404')
      const legacyRpcResp = await fetch(`${baseUrl}/api/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({ method: 'skill.readDoc', args: { name: 'wayfinder' } }),
      })
      assert.equal(legacyRpcResp.status, 404, 'SidecarApp 模式 /api/rpc 必须返回 404')
    } finally {
      killChild()
    }
  })
})
