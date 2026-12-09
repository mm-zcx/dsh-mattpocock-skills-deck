/**
 * tests/phase1-t6-thin-mcp-e2e.test.mts
 *
 * 阶段一实施票 #06 接缝一真实双进程端到端测试（无状态薄 MCP 代理 ↔ 唯一 Sidecar 内部 IPC + createSidecarAssembly）：
 *   1. 工具与资源清单精确核验：10 个 deck_* + suggest_next_steps + deck_status_bar + deck_status_refresh +
 *      deck_status_prefs，确认 open_matt_skills_deck / deck_ui_rpc / deck_ui_storage / deck_ui_workspaces
 *      与 ui://matt-skills-deck/app.html 均已彻底移除；仅注册 suggest.html 与 status.html（含合规 CSP）；
 *   2. Sidecar 未启动时：suggest_next_steps 纯本地即时成功，deck_context 超 4 秒退避后诚实返回
 *      sidecar-unreachable 负载（绝不启动进程内宿主）；
 *   3. 启动真实 Sidecar 后端子进程（createSidecarAssembly + startInternalIpcServer）后：
 *      - 完成本地 Markdown 后端真实 deck_context → deck_issue_create → deck_issue_list → deck_issue_get →
 *        deck_issue_patch 闭环，并验证 host-workspace.json 兜底工作区解析；
 *      - 确认工作区根目录与安装目录零 `.dsh-mattskillsdeck-cache` 污染；
 *   4. 调用 deck_status_bar、deck_status_refresh 与 deck_status_prefs（set + get），确认读写同一份
 *      `${dataDir}/ui-prefs.json`；
 *   5. 强杀 Sidecar 子进程 1 并在新端口拉起新 Sidecar 子进程 2，验证薄 MCP 代理只读调用在退避窗口内
 *      自动换端口重连成功。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import { IPC_DECK_TOOLS } from '../src/shared/api-contract/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TS_HOOK_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'ts-hook.mts')).href
const MCP_SERVER_ENTRY = path.join(REPO_ROOT, 'src', 'mcp', 'server.ts')
const ASSEMBLY_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'server', 'assembly.ts')).href
const HTTP_INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'server', 'http', 'index.ts')).href
const PLUGIN_DATA_DIR_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'shared', 'plugin-data-dir.ts')).href

async function spawnRealSidecarBackend(params: {
  dataDir: string
  homeDir: string
  sidecarCwd: string
  pluginVersion?: string
}): Promise<{
  pid: number
  port: number
  instanceId: string
  killHard: () => Promise<void>
  stopGraceful: () => Promise<number | null>
}> {
  const script = `
    import * as fsp from 'node:fs/promises';
    import * as path from 'node:path';
    import { createSidecarAssembly } from ${JSON.stringify(ASSEMBLY_URL)};
    import { startInternalIpcServer } from ${JSON.stringify(HTTP_INDEX_URL)};
    import { resolveUiPrefsFilePath } from ${JSON.stringify(PLUGIN_DATA_DIR_URL)};

    const dataDir = process.env.TEST_SIDECAR_DATA_DIR;
    const homeDir = process.env.TEST_SIDECAR_HOME_DIR;
    const pluginRoot = process.env.TEST_SIDECAR_PLUGIN_ROOT;
    const uiPrefsPath = resolveUiPrefsFilePath(dataDir);

    const readPrefs = async () => {
      try {
        const raw = await fsp.readFile(uiPrefsPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const out = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') out[k] = v;
          }
          return out;
        }
      } catch {}
      return {};
    };

    const writePrefs = async (prefs) => {
      await fsp.mkdir(path.dirname(uiPrefsPath), { recursive: true });
      const tmp = uiPrefsPath + '.' + process.pid + '.tmp';
      await fsp.writeFile(tmp, JSON.stringify(prefs, null, 2) + '\\n', 'utf8');
      await fsp.rename(tmp, uiPrefsPath);
    };

    const assembly = await createSidecarAssembly({
      pluginRoot,
      dataDir,
      homeDir,
      pluginVersion: process.env.TEST_SIDECAR_VERSION || '2.0.0-e2e',
      env: process.env,
    });

    const ipc = await startInternalIpcServer({
      dataDir,
      pluginVersion: assembly.ports.env.pluginVersion,
      handlers: {
        health: () => assembly.runtime,
        deckExec: async (req) => {
          const res = await assembly.deckTools.exec(req.tool, req.args ?? {}, {
            cwd: req.cwd ?? '',
            sessionId: req.sessionId ?? 'antigravity-session',
          });
          const summary = res && typeof res.text === 'string' ? res.text : '';
          let text = summary;
          if (res && res.data !== undefined && res.data !== null) {
            const dataJson = JSON.stringify(res.data, null, 2);
            text = summary ? summary + '\\n\\n' + dataJson : dataJson;
          }
          if (!text) text = JSON.stringify(res);
          return {
            content: [{ type: 'text', text }],
            structuredContent: res && typeof res === 'object' ? res : { value: res },
          };
        },
        statusBarRead: async (req) => {
          const cwd = (typeof req.cwd === 'string' ? req.cwd.trim() : '') || '';
          const prefs = await readPrefs();
          let openCount = 0;
          if (cwd) {
            try {
              const listRes = await assembly.deckTools.exec('deck_issue_list', { state: 'open' }, { cwd, sessionId: 'status-bar' });
              const rows = listRes?.data?.rows;
              if (Array.isArray(rows)) openCount = rows.length;
            } catch {}
          }
          return {
            cwd,
            workspaceName: cwd ? path.basename(cwd) || cwd : '',
            backendId: cwd ? 'markdown' : null,
            counts: {
              ready: openCount,
              bugs: 0,
              diagnostics: 0,
              checksPassed: 3,
              checksTotal: 3,
            },
            prefs,
            updatedAt: Date.now(),
          };
        },
        prefsMutate: async (req) => {
          const cur = await readPrefs();
          if (req.action === 'set') {
            cur[req.key] = req.value;
            await writePrefs(cur);
          } else if (req.action === 'remove') {
            delete cur[req.key];
            await writePrefs(cur);
          }
          return { prefs: cur };
        },
      },
    });

    process.stdout.write('READY:' + JSON.stringify({ pid: ipc.pid, port: ipc.port, instanceId: ipc.instanceId }) + '\\n');

    const shutdown = async () => {
      await ipc.close();
      await assembly.dispose();
      process.exit(0);
    };
    process.on('SIGTERM', () => { void shutdown(); });
    process.on('SIGINT', () => { void shutdown(); });
    process.on('message', (msg) => {
      if (msg === 'shutdown') void shutdown();
    });
    setInterval(() => {}, 60000);
  `

  const child = spawn(process.execPath, ['--import', TS_HOOK_URL, '--input-type=module', '-e', script], {
    cwd: params.sidecarCwd,
    env: {
      ...process.env,
      PLUGIN_DATA: params.dataDir,
      TEST_SIDECAR_DATA_DIR: params.dataDir,
      TEST_SIDECAR_HOME_DIR: params.homeDir,
      TEST_SIDECAR_PLUGIN_ROOT: REPO_ROOT,
      TEST_SIDECAR_VERSION: params.pluginVersion ?? '2.0.0-e2e',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })

  let stderrBuf = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8')
  })

  let exited = false
  let exitCodeVal: number | null = null
  const exitPromise = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      exited = true
      exitCodeVal = code
      resolve(code)
    })
  })

  const ready = await new Promise<{ pid: number; port: number; instanceId: string }>((resolve, reject) => {
    let stdoutBuf = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`等待真实 Sidecar 后端启动超时；stderr=${stderrBuf}`))
    }, 15000)

    const onEarlyExit = (code: number | null) => {
      clearTimeout(timer)
      reject(new Error(`真实 Sidecar 后端提前退出 code=${code}; stderr=${stderrBuf}`))
    }
    child.once('exit', onEarlyExit)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      const idx = stdoutBuf.indexOf('\n')
      if (idx >= 0) {
        const line = stdoutBuf.slice(0, idx).trim()
        if (line.startsWith('READY:')) {
          clearTimeout(timer)
          child.off('exit', onEarlyExit)
          resolve(JSON.parse(line.slice('READY:'.length)) as { pid: number; port: number; instanceId: string })
        }
      }
    })
  })

  const waitExit = () => {
    if (exited || child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve(exitCodeVal ?? child.exitCode)
    }
    return exitPromise
  }

  return {
    pid: ready.pid,
    port: ready.port,
    instanceId: ready.instanceId,
    killHard: async () => {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await waitExit()
    },
    stopGraceful: async () => {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          child.send('shutdown')
        } else {
          child.kill('SIGTERM')
        }
      }
      return await waitExit()
    },
  }
}

test('接缝一双进程端到端：无状态薄 MCP 代理 ↔ 真实 Sidecar 内部 IPC + createSidecarAssembly', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-thin-mcp-t6-'))
  const dataDir = path.join(tempRoot, 'plugin-data')
  const homeDir = path.join(tempRoot, 'fake-home')
  const sidecarInstallCwd = path.join(tempRoot, 'plugin-install', 'sidecars', 'deck_pane')
  const mcpSpawnCwd = path.join(tempRoot, 'mcp-spawn-cwd')
  const mdWorkspace = path.join(tempRoot, 'md-workspace')
  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await fsp.mkdir(sidecarInstallCwd, { recursive: true })
  await fsp.mkdir(mcpSpawnCwd, { recursive: true })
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

  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
  cleanEnv.PLUGIN_DATA = dataDir

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', TS_HOOK_URL, MCP_SERVER_ENTRY, `--plugin-root=${REPO_ROOT}`, `--data-dir=${dataDir}`],
    cwd: mcpSpawnCwd,
    env: cleanEnv,
    stderr: 'pipe',
  })

  const mcpStderrChunks: string[] = []
  transport.stderr?.on('data', (chunk: Buffer) => {
    mcpStderrChunks.push(chunk.toString('utf8'))
  })

  const client = new Client(
    { name: 'phase1-t6-e2e-client', version: '1.0.0' },
    { capabilities: {} },
  )

  let sidecar1: Awaited<ReturnType<typeof spawnRealSidecarBackend>> | null = null
  let sidecar2: Awaited<ReturnType<typeof spawnRealSidecarBackend>> | null = null

  t.after(async () => {
    try { await client.close() } catch {}
    if (sidecar1) await sidecar1.killHard().catch(() => {})
    if (sidecar2) await sidecar2.killHard().catch(() => {})
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  await client.connect(transport)

  await t.test('1. 工具与资源清单精确核验（12 模型可见 + 2 app-only；彻底移除旧入口）', async () => {
    const listed = await client.listTools()
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]))

    assert.equal(listed.tools.length, 14, `应精确暴露 14 个工具，实际为 ${listed.tools.map((x) => x.name).join(', ')}`)

    for (const deckName of IPC_DECK_TOOLS) {
      assert.ok(byName.has(deckName), `缺少工具 ${deckName}`)
    }

    const suggestTool = byName.get('suggest_next_steps') as any
    assert.ok(suggestTool)
    assert.equal(suggestTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/suggest.html')

    const statusBarTool = byName.get('deck_status_bar') as any
    assert.ok(statusBarTool)
    assert.equal(statusBarTool._meta?.ui?.resourceUri, 'ui://matt-skills-deck/status.html')

    for (const appTool of ['deck_status_refresh', 'deck_status_prefs']) {
      const def = byName.get(appTool) as any
      assert.ok(def, `缺少窄转发口：${appTool}`)
      assert.deepEqual(def._meta?.ui?.visibility, ['app'])
    }

    for (const removed of ['open_matt_skills_deck', 'deck_ui_rpc', 'deck_ui_storage', 'deck_ui_workspaces']) {
      assert.equal(byName.has(removed), false, `已下线工具 ${removed} 不应再出现`)
    }

    const resList = await client.listResources()
    const uris = resList.resources.map((r) => r.uri)
    assert.deepEqual(uris.sort(), [
      'ui://matt-skills-deck/status.html',
      'ui://matt-skills-deck/suggest.html',
    ])
    assert.equal(uris.includes('ui://matt-skills-deck/app.html'), false)

    for (const uri of uris) {
      const read = await client.readResource({ uri })
      assert.equal(read.contents.length, 1)
      const item = read.contents[0] as any
      assert.equal(item.mimeType, 'text/html;profile=mcp-app')
      assert.ok(typeof item.text === 'string' && item.text.includes('<!doctype html>'))
      assert.ok(item._meta?.ui?.csp, `${uri} 必须携带 CSP 元数据`)
    }
  })

  await t.test('2. Sidecar 未启动时：suggest_next_steps 纯本地即时成功，deck_context 诚实返回 sidecar-unreachable', async () => {
    const suggestRes = (await client.callTool({
      name: 'suggest_next_steps',
      arguments: {
        items: [
          {
            intro: '先查环境状态',
            prompt: '请先调用 deck_context 检查当前工作区后端是否就绪。',
            reason: '尚未确认工作区后端类型',
            gain: '避免盲目写入错误位置',
            cost: '多一次本地只读检查',
            priority: 9,
          },
          {
            intro: '查看未关闭工单',
            prompt: '请调用 deck_issue_list 查看当前工作区所有未关闭工单。',
            reason: '需要了解当前积压任务',
            gain: '快速掌握优先级全貌',
            cost: '读取一次工单列表',
            priority: 6,
          },
        ],
      },
    })) as any
    assert.ok(!suggestRes.isError, `suggest_next_steps 无 Sidecar 时必须即时成功: ${JSON.stringify(suggestRes)}`)
    assert.equal(suggestRes.structuredContent?.ok, true)
    assert.equal(suggestRes.structuredContent?.items?.length, 2)

    const t0 = Date.now()
    const unreachable = (await client.callTool({
      name: 'deck_context',
      arguments: { cwd: mdWorkspace },
    })) as any
    const elapsed = Date.now() - t0
    assert.equal(unreachable.isError, true)
    assert.equal(unreachable.structuredContent?.status, 'unavailable')
    assert.equal(unreachable.structuredContent?.reason, 'sidecar-unreachable')
    assert.ok(elapsed >= 3500, `应走完 4 秒退避窗口再报错，实际 ${elapsed}ms`)
    assert.equal(fsSync.existsSync(path.join(mdWorkspace, '.dsh-mattskillsdeck-cache')), false)
  })

  await t.test('3. 启动真实 Sidecar 后端后完成 Markdown 闭环与 host-workspace.json 兜底解析', async () => {
    sidecar1 = await spawnRealSidecarBackend({ dataDir, homeDir, sidecarCwd: sidecarInstallCwd, pluginVersion: '2.0.0-s1' })

    // 3a. 写入 host-workspace.json 并测试省略 cwd 参数时的自动工作区解析
    await fsp.writeFile(
      path.join(dataDir, 'host-workspace.json'),
      JSON.stringify({ cwd: mdWorkspace, workspacePaths: [mdWorkspace], updatedAt: Date.now() }, null, 2),
      'utf8',
    )

    const ctxNoCwd = (await client.callTool({
      name: 'deck_context',
      arguments: {},
    })) as any
    assert.ok(!ctxNoCwd.isError, `通过 host-workspace.json 兜底解析失败: ${JSON.stringify(ctxNoCwd)}`)
    assert.equal(ctxNoCwd.structuredContent?.status, 'ok')

    // 3b. deck_issue_create
    const createRes = (await client.callTool({
      name: 'deck_issue_create',
      arguments: {
        cwd: mdWorkspace,
        kind: 'issue',
        title: '验证薄 MCP 代理端到端建票与修改闭环',
        body: '通过真实 Sidecar 内部 IPC 通道执行本地 Markdown 建票。',
        effort: 'thin-mcp-e2e',
      },
    })) as any
    assert.ok(!createRes.isError, `deck_issue_create 失败: ${JSON.stringify(createRes)}`)
    assert.equal(createRes.structuredContent?.status, 'ok')
    const createdKey = String(createRes.structuredContent?.data?.ticket?.key || '')
    assert.ok(createdKey.length > 0, `建票未返回有效 ticket.key: ${JSON.stringify(createRes.structuredContent)}`)

    // 3c. deck_issue_list
    const listRes = (await client.callTool({
      name: 'deck_issue_list',
      arguments: { cwd: mdWorkspace, state: 'open' },
    })) as any
    assert.ok(!listRes.isError)
    const listText = String(listRes.content?.[0]?.text || '')
    assert.ok(listText.includes('验证薄 MCP 代理端到端建票与修改闭环'), `列表未命中新建工单：${listText}`)

    // 3d. deck_issue_get
    const getRes = (await client.callTool({
      name: 'deck_issue_get',
      arguments: { cwd: mdWorkspace, key: createdKey, effort: 'thin-mcp-e2e' },
    })) as any
    assert.ok(!getRes.isError, `deck_issue_get 失败: ${JSON.stringify(getRes)}`)
    assert.equal(getRes.structuredContent?.status, 'ok')

    // 3e. deck_issue_patch（追加评论并关闭）
    const patchRes = (await client.callTool({
      name: 'deck_issue_patch',
      arguments: {
        cwd: mdWorkspace,
        key: createdKey,
        effort: 'thin-mcp-e2e',
        comment: '端到端核验完成，关闭此测试票。',
        close: true,
        closeReason: '端到端验收通过',
      },
    })) as any
    assert.ok(!patchRes.isError, `deck_issue_patch 失败: ${JSON.stringify(patchRes)}`)
    assert.equal(patchRes.structuredContent?.status, 'ok')

    // 验证进程 cwd（模拟 sidecars/deck_pane 与 MCP 启动目录）零 .dsh-mattskillsdeck-cache 污染，且宿主日志与缓存归口到 ${dataDir}/cache
    assert.equal(fsSync.existsSync(path.join(sidecarInstallCwd, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(mcpSpawnCwd, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(mdWorkspace, '.dsh-mattskillsdeck-cache', 'logs')), false)
    assert.equal(fsSync.existsSync(path.join(dataDir, 'cache')), true)
  })

  await t.test('4. deck_status_bar、deck_status_refresh 与 deck_status_prefs 共享 ui-prefs.json', async () => {
    const setPref = (await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'set', key: 'matt-deck:auto-inline-bar', value: 'off' },
    })) as any
    assert.ok(!setPref.isError, `deck_status_prefs set 失败: ${JSON.stringify(setPref)}`)
    assert.equal(setPref.structuredContent?.prefs?.['matt-deck:auto-inline-bar'], 'off')

    const diskPrefs = JSON.parse(await fsp.readFile(path.join(dataDir, 'ui-prefs.json'), 'utf8'))
    assert.equal(diskPrefs['matt-deck:auto-inline-bar'], 'off')

    const getPref = (await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'get' },
    })) as any
    assert.ok(!getPref.isError)
    assert.equal(getPref.structuredContent?.prefs?.['matt-deck:auto-inline-bar'], 'off')

    const barRes = (await client.callTool({
      name: 'deck_status_bar',
      arguments: { cwd: mdWorkspace, note: 't6-note' },
    })) as any
    assert.ok(!barRes.isError, `deck_status_bar 失败: ${JSON.stringify(barRes)}`)
    assert.equal(barRes.structuredContent?.cwd, mdWorkspace)
    assert.equal(barRes.structuredContent?.backendId, 'markdown')
    assert.equal(barRes.structuredContent?.prefs?.['matt-deck:auto-inline-bar'], 'off')
    assert.equal(barRes.structuredContent?.note, 't6-note')

    const refreshRes = (await client.callTool({
      name: 'deck_status_refresh',
      arguments: { cwd: mdWorkspace, force: true },
    })) as any
    assert.ok(!refreshRes.isError, `deck_status_refresh 失败: ${JSON.stringify(refreshRes)}`)
    assert.equal(refreshRes.structuredContent?.cwd, mdWorkspace)
    assert.equal(refreshRes.structuredContent?.checksPassed ?? refreshRes.structuredContent?.envPassed, 3)
  })

  await t.test('5. 强杀 Sidecar 子进程 1 并换端口拉起子进程 2，只读调用退避窗口内自动重连', async () => {
    assert.ok(sidecar1)
    await sidecar1.killHard()
    sidecar1 = null

    const restartTimer = setTimeout(async () => {
      sidecar2 = await spawnRealSidecarBackend({ dataDir, homeDir, sidecarCwd: sidecarInstallCwd, pluginVersion: '2.0.0-s2' })
    }, 300)
    t.after(() => clearTimeout(restartTimer))

    const recoveredList = (await client.callTool({
      name: 'deck_issue_list',
      arguments: { cwd: mdWorkspace, state: 'all' },
    })) as any
    assert.ok(sidecar2, '新 Sidecar 子进程 2 应在退避窗口内就绪')
    assert.ok(!recoveredList.isError, `换端口重启后只读调用应自动重连成功: ${JSON.stringify(recoveredList)}`)
    assert.equal(recoveredList.structuredContent?.status, 'ok')

    const exitCode = await sidecar2.stopGraceful()
    assert.equal(exitCode, 0)
    sidecar2 = null
  })
})
