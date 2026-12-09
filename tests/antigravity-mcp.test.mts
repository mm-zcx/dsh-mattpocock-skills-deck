/**
 * tests/antigravity-mcp.test.mts —— Antigravity MCP Server 与双后端端到端集成测试
 *
 * 通过真实 Stdio MCP 客户端连接 dist/mcp-server.mjs，验证：
 *   1. MCP 握手、全部 10 个 deck_* 工具、suggest_next_steps、open_matt_skills_deck 与 app-only 工具元数据
 *   2. 双 UI 资源（ui://matt-skills-deck/app.html 与 suggest.html）MIME 类型、体积与 CSP 合法性
 *   3. 双语技能文档读取（英文原版 + 中文译文同时返回）
 *   4. 偏好存储持久化与工作区切换
 *   5. 本地 Markdown 后端全生命周期（绑定后端 → 建票 → 列表查询 → 快照与环境检查链）
 *   6. 当前 Git/GitHub 仓库的上下文、环境检查与 Git 状态查询
 *   7. suggest_next_steps 排序、校验与 structuredContent 输出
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

test('Antigravity MCP Server 端到端全流程验证', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-ag-test-'))
  const dataDir = path.join(tempRoot, 'plugin-data')
  const mdWorkspace = path.join(tempRoot, 'md-workspace')
  await fsp.mkdir(mdWorkspace, { recursive: true })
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

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY, `--plugin-root=${ROOT}`, `--data-dir=${dataDir}`],
    cwd: ROOT,
    env: Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    ),
  })

  const client = new Client(
    { name: 'antigravity-test-client', version: '1.0.0' },
    { capabilities: {} },
  )

  await client.connect(transport)

  t.after(async () => {
    try { await client.close() } catch {}
    try { await fsp.rm(tempRoot, { recursive: true, force: true }) } catch {}
  })

  await t.test('1. 工具清单与 Antigravity UI 元数据完整合规', async () => {
    const pluginManifest = JSON.parse(await fsp.readFile(path.join(ROOT, 'plugin.json'), 'utf8'))
    const mcpCfg = JSON.parse(await fsp.readFile(path.join(ROOT, 'mcp_config.json'), 'utf8'))
    const serverKey = Object.keys(mcpCfg.mcpServers || {})[0]
    assert.ok(serverKey, 'mcp_config.json 缺少 mcpServers 定义')

    const listed = await client.listTools()
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]))

    // 校验所有工具在 Antigravity 命名空间下严格 <= 64 字符（防止被宿主自动禁用）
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

    const openTool = byName.get('open_matt_skills_deck') as any
    assert.ok(openTool, '缺少 open_matt_skills_deck')
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/app.html')
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || []
    assert.ok(entrypoints.some((e: any) => e.type === 'global'), '缺少 global 入口')
    assert.ok(!entrypoints.some((e: any) => e.type === 'aux_pane'), 'aux_pane 入口应交由原生 Sidecar 独占避免重复')

    const suggestTool = byName.get('suggest_next_steps') as any
    assert.ok(suggestTool, '缺少 suggest_next_steps')
    assert.equal(suggestTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/suggest.html')

    const statusBarTool = byName.get('deck_status_bar') as any
    assert.ok(statusBarTool, '缺少 deck_status_bar')
    assert.equal(statusBarTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/status.html')

    for (const appTool of ['deck_ui_rpc', 'deck_ui_storage', 'deck_ui_workspaces']) {
      const def = byName.get(appTool) as any
      assert.ok(def, `缺少 app-only 工具：${appTool}`)
      assert.deepEqual(def._meta?.ui?.visibility, ['app'], `${appTool} 必须标记为仅界面可见`)
    }
  })

  await t.test('2. 三套 MCP App UI 资源 MIME 与内联 CSP 校验', async () => {
    const resList = await client.listResources()
    const uris = resList.resources.map((r) => r.uri)
    assert.ok(uris.includes('ui://matt-skills-deck/app.html'))
    assert.ok(uris.includes('ui://matt-skills-deck/suggest.html'))
    assert.ok(uris.includes('ui://matt-skills-deck/status.html'))

    for (const uri of [
      'ui://matt-skills-deck/app.html',
      'ui://matt-skills-deck/suggest.html',
      'ui://matt-skills-deck/status.html',
    ]) {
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

  await t.test('3. open_matt_skills_deck 空参数启动与偏好持久化', async () => {
    const opened = (await client.callTool({ name: 'open_matt_skills_deck', arguments: {} })) as any
    assert.ok(!opened.isError)
    assert.ok(opened.structuredContent?.version)

    await client.callTool({ name: 'deck_ui_storage', arguments: { op: 'set', key: 'test.pref', value: 'hello-ag' } })
    const loaded = (await client.callTool({ name: 'deck_ui_storage', arguments: { op: 'load' } })) as any
    assert.equal(loaded.structuredContent?.entries?.['test.pref'], 'hello-ag')
    await client.callTool({ name: 'deck_ui_storage', arguments: { op: 'remove', key: 'test.pref' } })
  })

  await t.test('4. skill.readDoc 返回英文原版 + 中文译文双语内容', async () => {
    const res = (await client.callTool({
      name: 'deck_ui_rpc',
      arguments: { method: 'skill.readDoc', args: { name: 'wayfinder' } },
    })) as any
    assert.ok(!res.isError)
    const doc = res.structuredContent?.value
    assert.equal(doc?.ok, true, `skill.readDoc 返回失败：${JSON.stringify(doc)}`)
    assert.ok(typeof doc.md === 'string' && doc.md.includes('Wayfinder'), '缺少英文原版内容')
    assert.ok(typeof doc.mdZh === 'string' && doc.mdZh.includes('寻路'), '缺少中文译文内容')
  })

  await t.test('5. 本地 Markdown 后端全链路（上下文 → 建票 → 列表 → 快照 → 检查链）', async () => {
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
        title: '验证 Antigravity 本地 Markdown 工单创建',
        body: '这是一张自动化测试工单，验证建票、列表与快照全链路。',
        effort: 'ag-verify',
      },
    })) as any
    assert.ok(!createRes.isError)
    assert.equal(
      createRes.structuredContent?.status,
      'ok',
      `deck_issue_create 失败：${JSON.stringify(createRes.structuredContent)}`,
    )

    const listRes = (await client.callTool({
      name: 'deck_issue_list',
      arguments: { cwd: mdWorkspace, state: 'open' },
    })) as any
    assert.ok(!listRes.isError)
    const listText = listRes.content?.[0]?.text || ''
    assert.ok(listText.includes('验证 Antigravity 本地 Markdown 工单创建'), `列表中未看到新建工单：${listText}`)

    const snapRes = (await client.callTool({
      name: 'deck_ui_rpc',
      arguments: { method: 'wf.snapshot', args: { cwd: mdWorkspace, force: true } },
    })) as any
    assert.ok(!snapRes.isError)
    const snap = snapRes.structuredContent?.value
    assert.equal(snap?.ok, true, `wf.snapshot 失败：${JSON.stringify(snap)}`)

    const chainRes = (await client.callTool({
      name: 'deck_ui_rpc',
      arguments: { method: 'wf.chain', args: { cwd: mdWorkspace, force: true } },
    })) as any
    assert.ok(!chainRes.isError)
    const chain = chainRes.structuredContent?.value
    assert.equal(chain?.ok, true, `wf.chain 失败：${JSON.stringify(chain)}`)
  })

  await t.test('6. 当前 Git/GitHub 仓库的 Git 状态与上下文查询', async () => {
    const gitRes = (await client.callTool({
      name: 'deck_ui_rpc',
      arguments: { method: 'wf.gitStatus', args: { cwd: ROOT } },
    })) as any
    assert.ok(!gitRes.isError)
    const gitVal = gitRes.structuredContent?.value
    assert.equal(gitVal?.ok, true, `wf.gitStatus 失败：${JSON.stringify(gitVal)}`)

    const ctxRes = (await client.callTool({
      name: 'deck_context',
      arguments: { cwd: ROOT },
    })) as any
    assert.ok(!ctxRes.isError)
    assert.ok(typeof ctxRes.content?.[0]?.text === 'string' && ctxRes.content[0].text.length > 0)
  })

  await t.test('7. suggest_next_steps 校验与按推荐分排序', async () => {
    const res = (await client.callTool({
      name: 'suggest_next_steps',
      arguments: {
        items: [
          {
            intro: '查看本地任务板',
            prompt: '打开 MattSkillsDeck 任务面板',
            reason: '插件已完成构建并就绪',
            gain: '直观浏览探索地图和工单进度',
            cost: '打开一个侧栏面板',
            priority: 7,
          },
          {
            intro: '发起新探索地图',
            prompt: '/wayfinder 规划 Gitea 与云效后端接入方案',
            reason: '后续需要扩展两个新后端',
            gain: '提前拆清接口边界避免返工',
            cost: '需要一轮需求问答',
            priority: 9.5,
          },
        ],
      },
    })) as any
    assert.ok(!res.isError)
    assert.equal(res.structuredContent?.ok, true)
    const items = res.structuredContent?.items || []
    assert.equal(items.length, 2)
    assert.equal(items[0].intro, '发起新探索地图')
  })

  await t.test('8. deck_status_bar 对话内联快捷状态条返回实时计数', async () => {
    const res = (await client.callTool({
      name: 'deck_status_bar',
      arguments: { cwd: mdWorkspace, force: true },
    })) as any
    assert.ok(!res.isError)
    const sc = res.structuredContent
    assert.equal(sc?.ok, true)
    assert.equal(sc?.backendId, 'markdown')
    assert.equal(sc?.repoName, 'md-workspace')
    assert.ok(Number(sc?.openTotal) >= 1, `预期至少 1 张未关闭工单，实得：${JSON.stringify(sc)}`)
    assert.ok(Number(sc?.envTotal) > 0 && Number(sc?.envPassed) > 0, `预期返回真实环境检查项计数，实得：${JSON.stringify(sc)}`)
    assert.ok(typeof res.content?.[0]?.text === 'string' && res.content[0].text.includes('可接'))
  })

  await t.test('9. hooks 同步、多项目标签页独立绑定不串台与 global 视图隔离', async () => {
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

    // 1) global 视图先选定 mdWorkspace（写入 workspaces.json），绝不应锁死新打开的 aux_pane
    await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'select', view: 'global', cwd: mdWorkspace },
    })

    // 2) 对话 A 启动，钩子上报 projectA → 新打开的标签 A 自动绑定到 projectA
    const startOut = runHook({
      hookEventName: 'SessionStart',
      conversationId: 'conv-a',
      cwd: projectA,
      workspacePaths: [projectA],
    })
    assert.deepEqual(startOut, {}, 'SessionStart 应返回空对象')
    const tabAInit = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'list', view: 'aux_pane' },
    })) as any
    assert.equal(tabAInit.structuredContent?.activeCwd, path.resolve(projectA))
    assert.equal(tabAInit.structuredContent?.hostCwd, path.resolve(projectA))

    // 3) 切到对话 B（PreInvocation invocationNum=0 上报 projectB，并按默认开启策略注入中间状态条提示）
    await new Promise((r) => setTimeout(r, 30))
    const preOut0 = runHook({
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'conv-b',
      cwd: projectB,
      workspacePaths: [projectB],
    })
    assert.ok(
      Array.isArray(preOut0.injectSteps) &&
        String(preOut0.injectSteps[0]?.systemMessage?.systemMessage || '').includes('deck_status_bar'),
      `默认开启自动中间条时，PreInvocation(0) 应注入 deck_status_bar 提示，实得：${JSON.stringify(preOut0)}`,
    )

    // invocationNum > 0 不得重复注入
    const preOut1 = runHook({
      hookEventName: 'PreInvocation',
      invocationNum: 1,
      conversationId: 'conv-b',
      cwd: projectB,
      workspacePaths: [projectB],
    })
    assert.deepEqual(preOut1, {}, 'PreInvocation(1) 必须静默返回空对象')

    // 关闭 matt-deck:auto-inline-bar 开关后，PreInvocation(0) 也不再注入
    await client.callTool({
      name: 'deck_ui_storage',
      arguments: { op: 'set', key: 'matt-deck:auto-inline-bar', value: 'off' },
    })
    const preOutOff = runHook({
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'conv-b',
      cwd: projectB,
      workspacePaths: [projectB],
    })
    assert.deepEqual(preOutOff, {}, '关闭自动中间条后应返回空对象')
    await client.callTool({
      name: 'deck_ui_storage',
      arguments: { op: 'remove', key: 'matt-deck:auto-inline-bar' },
    })

    // 3a) 已绑定的标签 A 刷新列表（携带自己的 cwd: projectA）→ 仍保持在 projectA，绝不被对话 B 拖走！
    const tabAStay = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'list', view: 'aux_pane', cwd: projectA },
    })) as any
    assert.equal(tabAStay.structuredContent?.activeCwd, path.resolve(projectA))
    assert.equal(tabAStay.structuredContent?.hostCwd, path.resolve(projectB))

    // 3b) 在对话 B 里新打开标签 B（未传 cwd）→ 自动绑定到 projectB
    const tabBInit = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'list', view: 'aux_pane' },
    })) as any
    assert.equal(tabBInit.structuredContent?.activeCwd, path.resolve(projectB))

    // 4) 在标签 A 手动切换到 mdWorkspace → 仅返回 mdWorkspace 给标签 A，不影响其他标签页或 hostCwd
    const tabASwitched = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'select', view: 'aux_pane', cwd: mdWorkspace },
    })) as any
    assert.equal(tabASwitched.structuredContent?.activeCwd, path.resolve(mdWorkspace))

    // 确认标签 B 未受任何影响，且新建标签/syncHost 仍指向当前活跃对话 projectB
    const tabBStill = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'list', view: 'aux_pane', cwd: projectB },
    })) as any
    assert.equal(tabBStill.structuredContent?.activeCwd, path.resolve(projectB))

    const synced = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'syncHost', view: 'aux_pane' },
    })) as any
    assert.equal(synced.structuredContent?.activeCwd, path.resolve(projectB))

    // 5) global 全页切换不影响 aux_pane
    const globalSwitched = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'select', view: 'global', cwd: projectA },
    })) as any
    assert.equal(globalSwitched.structuredContent?.activeCwd, path.resolve(projectA))
    assert.equal(globalSwitched.structuredContent?.view, 'global')

    const freshAux = (await client.callTool({
      name: 'deck_ui_workspaces',
      arguments: { op: 'list', view: 'aux_pane' },
    })) as any
    assert.equal(freshAux.structuredContent?.activeCwd, path.resolve(projectB))
  })

  await t.test('10. 原生 Sidecar（sidecars/deck_pane）配置、实时 workspaceUris 切换与 HTTP API 验证', async () => {
    const sidecarDir = path.join(ROOT, 'sidecars', 'deck_pane')
    const sidecarCfg = JSON.parse(await fsp.readFile(path.join(sidecarDir, 'sidecar.json'), 'utf8'))
    assert.equal(sidecarCfg.has_web_ui, true)
    assert.equal(sidecarCfg.agent_permissions?.allows_user_interactions, true)
    assert.ok(
      sidecarCfg.ui_config?.views?.some((v: any) => v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE'),
      'sidecar.json 缺少 SIDECAR_UI_ENTRYPOINT_AUX_PANE 视图',
    )

    const sidecarHtml = await fsp.readFile(path.join(sidecarDir, 'index.html'), 'utf8')
    assert.ok(sidecarHtml.includes('<script src="/preload.js"></script>'), 'Sidecar index.html 必须加载 /preload.js')
    assert.ok(Buffer.byteLength(sidecarHtml, 'utf8') < 10 * 1024 * 1024)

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
      ['--import', pathToFileURL(registerLoader).href, path.join(sidecarDir, 'main.mjs')],
      {
        cwd: sidecarDir,
        env: {
          ...process.env,
          PLUGIN_ROOT: ROOT,
          PLUGIN_DATA: dataDir,
          ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
          ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
          ANTIGRAVITY_SIDECAR_WEB_PORT: String(freePort),
          ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )

    const killChild = () => {
      try { child.kill() } catch {}
    }

    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        const deadline = setTimeout(() => rejectReady(new Error('Sidecar 启动超时')), 8000)
        child.stdout?.on('data', (chunk) => {
          if (String(chunk).includes('listening on')) {
            clearTimeout(deadline)
            resolveReady()
          }
        })
        child.on('exit', (code) => {
          clearTimeout(deadline)
          rejectReady(new Error(`Sidecar 提前退出 (code=${code})`))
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

      // 验证宿主推送含中文路径的 workspaceUris 时，无需发消息即可瞬间精准切到对应项目
      const projCn = path.join(tempRoot, '配置项目')
      await fsp.mkdir(projCn, { recursive: true })
      const wsRes1 = await post('/api/workspaces', {
        op: 'syncHost',
        workspaceUris: [pathToFileURL(projCn).href],
        conversationId: 'idle-old-conv-1',
      })
      assert.equal(wsRes1.activeCwd, path.resolve(projCn))
      assert.equal(wsRes1.hostCwd, path.resolve(projCn))

      const wsRes2 = await post('/api/workspaces', {
        op: 'syncHost',
        workspaceUris: [pathToFileURL(mdWorkspace).href],
        conversationId: 'idle-old-conv-2',
      })
      assert.equal(wsRes2.activeCwd, path.resolve(mdWorkspace))
      assert.equal(wsRes2.hostCwd, path.resolve(mdWorkspace))

      const docRes = await post('/api/rpc', {
        method: 'skill.readDoc',
        args: { name: 'wayfinder', cwd: mdWorkspace },
      })
      assert.equal(docRes.value?.ok, true)
      assert.ok(String(docRes.value?.mdZh || '').includes('寻路'))
    } finally {
      killChild()
    }
  })

  await t.test('11. Gitea 内置后端注册、自动识别与环境检查链端到端验证', async () => {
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

    // 1) deck_context 自动识别 Gitea 后端
    const ctxRes = await client.callTool({
      name: 'deck_context',
      arguments: { cwd: giteaWorkspace },
    })
    assert.ok(!ctxRes.isError, 'deck_context 不应报错')
    const ctxText = String((ctxRes.content as any[])?.[0]?.text || '')
    assert.ok(ctxText.includes('gitea'), `deck_context 应识别到 gitea 后端，实际返回：${ctxText}`)

    // 2) 通过 deck_ui_rpc 的 wf.chain 校验检查链包含 tea:* 三项且能真实执行
    const chainRes = (await client.callTool({
      name: 'deck_ui_rpc',
      arguments: { method: 'wf.chain', args: { cwd: giteaWorkspace, force: true } },
    })) as any
    assert.ok(!chainRes.isError, 'wf.chain 不应报错')
    const chainVal = chainRes.structuredContent?.value
    assert.equal(chainVal?.ok, true, `wf.chain 失败：${JSON.stringify(chainVal)}`)
    assert.equal(chainVal?.backendId, 'gitea', `wf.chain 应返回 gitea 后端，实际：${JSON.stringify(chainVal?.backendId)}`)
    const steps: any[] = chainVal?.fullSnapshot?.steps || chainVal?.steps || []
    const stepIds = steps.map((s) => s?.id)
    assert.ok(stepIds.includes('tea:installed'), `检查链应包含 tea:installed，实际：${JSON.stringify(stepIds)}`)
    assert.ok(stepIds.includes('tea:authed'), `检查链应包含 tea:authed，实际：${JSON.stringify(stepIds)}`)
    assert.ok(stepIds.includes('tea:repoAccess'), `检查链应包含 tea:repoAccess，实际：${JSON.stringify(stepIds)}`)
  })
})
