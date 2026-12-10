// tests/phase1-t7-single-core-build.test.mts —— 阶段一票 #07 单核构建产物、移除全页壳、本地安装链路与零缓存污染验收门禁。

import * as assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_MCP_SERVER_BYTES = 350 * 1024

describe('阶段一 #07 单核构建产物、瘦身红线与隔离安装链路门禁', () => {
  it('构建产物体积与清单符合单核定案：mcp-server.mjs < 350 KiB 且彻底移除 dist/ui-deck.html', async () => {
    const mcpPath = path.join(ROOT, 'dist', 'mcp-server.mjs')
    const uiDeckPath = path.join(ROOT, 'dist', 'ui-deck.html')
    const uiSuggestPath = path.join(ROOT, 'dist', 'ui-suggest.html')
    const uiStatusPath = path.join(ROOT, 'dist', 'ui-status.html')
    const sidecarMainPath = path.join(ROOT, 'sidecars', 'deck_pane', 'main.mjs')
    const sidecarHtmlPath = path.join(ROOT, 'sidecars', 'deck_pane', 'index.html')

    assert.equal(fsSync.existsSync(mcpPath), true, '缺少 dist/mcp-server.mjs')
    const mcpStat = await fsp.stat(mcpPath)
    assert.ok(mcpStat.size > 0 && mcpStat.size < MAX_MCP_SERVER_BYTES, `dist/mcp-server.mjs 体积 ${mcpStat.size} B 必须严格小于 350 KiB (${MAX_MCP_SERVER_BYTES} B)`)

    assert.equal(fsSync.existsSync(uiDeckPath), false, 'dist/ui-deck.html 必须彻底停止生成并从磁盘清除')
    assert.equal(fsSync.existsSync(uiSuggestPath), true, '缺少 dist/ui-suggest.html')
    assert.equal(fsSync.existsSync(uiStatusPath), true, '缺少 dist/ui-status.html')
    assert.equal(fsSync.existsSync(sidecarMainPath), true, '缺少 sidecars/deck_pane/main.mjs')
    assert.equal(fsSync.existsSync(sidecarHtmlPath), false, '旧壳 sidecars/deck_pane/index.html 必须彻底停止生成并从磁盘清除')
    assert.equal(fsSync.existsSync(path.join(ROOT, 'sidecars', 'deck_pane', 'web', 'index.html')), true, '缺少 sidecars/deck_pane/web/index.html')

    const statusHtml = await fsp.readFile(uiStatusPath, 'utf8')
    assert.ok(statusHtml.includes('deck_status_refresh'), 'dist/ui-status.html 必须包含窄转发口 deck_status_refresh')
    assert.ok(statusHtml.includes('deck_status_prefs'), 'dist/ui-status.html 必须包含窄转发口 deck_status_prefs')
  })

  it('install-plugin 隔离目标目录安装完备、清除遗留 ui-deck.html，且安装后的打包双进程全互通零缓存污染', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-t7-install-'))
    const installTarget = path.join(tempRoot, 'installed-plugin')
    const dataDir = path.join(tempRoot, 'plugin-data')
    const homeDir = path.join(tempRoot, 'fake-home')
    const mdWorkspace = path.join(tempRoot, 'md-workspace')
    const mcpCwd = path.join(tempRoot, 'mcp-cwd')

    let child: ReturnType<typeof spawn> | null = null
    let client: Client | null = null

    try {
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

      // 预置旧版残留文件，验证 install-plugin.mts 会主动清理遗留全页壳、旧 sidecar index.html 与旧缓存目录
      await fsp.mkdir(path.join(installTarget, 'dist'), { recursive: true })
      await fsp.writeFile(path.join(installTarget, 'dist', 'ui-deck.html'), '<html>stale</html>', 'utf8')
      await fsp.mkdir(path.join(installTarget, '.dsh-mattskillsdeck-cache', 'logs'), {
        recursive: true,
      })
      await fsp.mkdir(path.join(installTarget, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache'), {
        recursive: true,
      })
      await fsp.writeFile(path.join(installTarget, 'sidecars', 'deck_pane', 'index.html'), '<html>stale-legacy</html>', 'utf8')

      const installRun = spawnSync(
        process.execPath,
        [path.join(ROOT, 'scripts', 'install-plugin.mts'), `--target=${installTarget}`],
        { cwd: ROOT, encoding: 'utf8' },
      )
      assert.equal(
        installRun.status,
        0,
        `install-plugin.mts 执行失败：stdout=${installRun.stdout}\nstderr=${installRun.stderr}`,
      )

      const mustExist = [
        'plugin.json',
        'mcp_config.json',
        'hooks.json',
        'hooks/sync-workspace.mjs',
        'assets/logo.svg',
        'rules/AGENTS.md',
        'dist/mcp-server.mjs',
        'dist/ui-suggest.html',
        'dist/ui-status.html',
        'sidecars/deck_pane/sidecar.json',
        'sidecars/deck_pane/main.mjs',
        'sidecars/deck_pane/web/index.html',
        'skills/wayfinder/SKILL.md',
        'skills-zh/wayfinder/SKILL.md',
      ]
      for (const rel of mustExist) {
        assert.equal(fsSync.existsSync(path.join(installTarget, rel)), true, `安装目录缺少文件：${rel}`)
      }
      assert.equal(fsSync.existsSync(path.join(installTarget, 'dist', 'ui-deck.html')), false, '安装目录残留了 dist/ui-deck.html')
      assert.equal(
        fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', 'index.html')),
        false,
        '安装目录残留了旧壳 sidecars/deck_pane/index.html',
      )
      assert.equal(
        fsSync.existsSync(path.join(installTarget, '.dsh-mattskillsdeck-cache')),
        false,
        '安装目录根下存在未清理的缓存目录',
      )
      assert.equal(
        fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')),
        false,
        '安装目录 sidecars/deck_pane 下存在未清理的缓存目录',
      )

      // 启动安装目录内的唯一打包 Sidecar（不传 --plugin-root，验证从安装目录自动反推根路径）
      const installedSidecarEntry = path.join(installTarget, 'sidecars', 'deck_pane', 'main.mjs')
      const installedMcpEntry = path.join(installTarget, 'dist', 'mcp-server.mjs')

      child = spawn(
        process.execPath,
        [installedSidecarEntry, '--standalone', `--data-dir=${dataDir}`, `--home-dir=${homeDir}`],
        {
          cwd: path.join(installTarget, 'sidecars', 'deck_pane'),
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
            ),
            PLUGIN_DATA: dataDir,
          },
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          windowsHide: true,
        },
      )

      let sidecarStderr = ''
      child.stderr?.on('data', (chunk: Buffer) => {
        sidecarStderr += chunk.toString('utf8')
      })

      const ready = await new Promise<{ ipcPort: number; webPort: number; instanceId: string }>(
        (resolveReady, rejectReady) => {
          let buf = ''
          const deadline = setTimeout(() => {
            rejectReady(new Error(`安装目录 Sidecar 启动超时；stderr=${sidecarStderr}`))
          }, 15000)

          const onExit = (code: number | null) => {
            clearTimeout(deadline)
            rejectReady(new Error(`安装目录 Sidecar 提前退出 (code=${code})；stderr=${sidecarStderr}`))
          }
          child?.once('exit', onExit)

          child?.stdout?.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8')
            let nl = buf.indexOf('\n')
            while (nl >= 0) {
              const line = buf.slice(0, nl).trim()
              buf = buf.slice(nl + 1)
              if (line.startsWith('SIDECAR_READY:')) {
                clearTimeout(deadline)
                child?.off('exit', onExit)
                resolveReady(
                  JSON.parse(line.slice('SIDECAR_READY:'.length)) as {
                    ipcPort: number
                    webPort: number
                    instanceId: string
                  },
                )
                return
              }
              nl = buf.indexOf('\n')
            }
          })
        },
      )

      const discoveryPath = path.join(dataDir, 'sidecar-ipc.json')
      assert.equal(fsSync.existsSync(discoveryPath), true, '未写出 sidecar-ipc.json')
      const discovery = JSON.parse(await fsp.readFile(discoveryPath, 'utf8')) as {
        port: number
        instanceId: string
      }
      assert.equal(discovery.port, ready.ipcPort)
      assert.equal(discovery.instanceId, ready.instanceId)

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [installedMcpEntry, `--plugin-root=${installTarget}`, `--data-dir=${dataDir}`],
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
      client = new Client({ name: 't7-installed-mcp-client', version: '2.0.0' }, { capabilities: {} })
      await client.connect(transport)

      // 经安装版 MCP 代理建票，通过安装版 Sidecar Web /api/v1/* 与 /api/rpc 同核读回
      const created = (await client.callTool({
        name: 'deck_issue_create',
        arguments: { cwd: mdWorkspace, kind: 'bug', title: 'T7 安装链路互通缺陷票' },
      })) as any
      assert.ok(!created.isError)
      assert.equal(created.structuredContent?.status, 'ok')

      const webBase = `http://127.0.0.1:${ready.webPort}`
      const v1SnapResp = await fetch(`${webBase}/api/v1/snapshot.read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: mdWorkspace }),
      })
      const v1Snap = (await v1SnapResp.json()) as any
      assert.equal(v1Snap.ok, true)
      assert.ok(
        JSON.stringify(v1Snap.data?.snapshot || {}).includes('T7 安装链路互通缺陷票'),
        'Web /api/v1/snapshot.read 应读到经 MCP 创建的新票',
      )

      const legacyRpcResp = await fetch(`${webBase}/api/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'wf.snapshot', args: { cwd: mdWorkspace } }),
      })
      assert.equal(legacyRpcResp.status, 404, '/api/rpc 必须返回 404')

      // 验证 /ipc/v1/prefs.mutate 与 /api/v1/prefs.get 共享同一份 ui-prefs.json（/api/storage 归零 404）
      const legacyStorageResp = await fetch(`${webBase}/api/storage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'load' }),
      })
      assert.equal(legacyStorageResp.status, 404, '/api/storage 必须返回 404')
      await client.callTool({
        name: 'deck_status_prefs',
        arguments: { action: 'set', key: 't7.shared', value: 'ok' },
      })
      const v1Prefs = (await (
        await fetch(`${webBase}/api/v1/prefs.get`, { method: 'POST', body: '{}' })
      ).json()) as any
      assert.equal(v1Prefs.data?.prefs?.['t7.shared'], 'ok')

      const bar = (await client.callTool({
        name: 'deck_status_bar',
        arguments: { cwd: mdWorkspace, force: true },
      })) as any
      assert.equal(bar.structuredContent?.ok, true)
      assert.ok(Number(bar.structuredContent?.bugCount) >= 1)

      // 触发一次诊断日志导出，验证宿主缓存与日志严格归口到 ${dataDir}/cache
      const logExportResp = await fetch(`${webBase}/api/v1/logs.export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: mdWorkspace }),
      })
      const logExport = (await logExportResp.json()) as any
      assert.equal(logExport.ok, true)
      assert.ok(
        String(logExport.data?.exportPath || '').startsWith(path.join(dataDir, 'cache')),
        `诊断日志导出应落入 \${dataDir}/cache，实际：${logExport.data?.exportPath}`,
      )

      // 关停验证发现文件清理与零缓存污染
      await client.close()
      client = null
      if (process.platform === 'win32') {
        try { child.send('shutdown') } catch { child.kill('SIGTERM') }
      } else {
        child.kill('SIGTERM')
      }
      await new Promise<void>((resolveExit) => {
        const t = setTimeout(() => {
          try { child?.kill('SIGKILL') } catch {}
          resolveExit()
        }, 5000)
        child?.once('exit', () => {
          clearTimeout(t)
          resolveExit()
        })
      })
      child = null

      assert.equal(fsSync.existsSync(discoveryPath), false, '优雅退出后应清理 sidecar-ipc.json')
      assert.equal(
        fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')),
        false,
        '安装目录 sidecars/deck_pane 不允许产生 .dsh-mattskillsdeck-cache',
      )
      const wsCacheDir = path.join(mdWorkspace, '.dsh-mattskillsdeck-cache')
      if (fsSync.existsSync(wsCacheDir)) {
        const entries = fsSync.readdirSync(wsCacheDir)
        assert.deepEqual(
          entries,
          ['snapshot'],
          `工作区缓存目录仅允许 SQLite 快照子目录 snapshot，禁止落入宿主杂散缓存：${JSON.stringify(entries)}`,
        )
      }
      assert.equal(
        fsSync.existsSync(path.join(wsCacheDir, 'logs')),
        false,
        '宿主诊断日志禁止落盘到工作区目录',
      )
      assert.equal(fsSync.existsSync(path.join(dataDir, 'cache')), true, '宿主缓存与日志应统一归口到 ${dataDir}/cache')
      assert.equal(
        fsSync.existsSync(path.join(mcpCwd, '.dsh-mattskillsdeck-cache')),
        false,
        'MCP 启动目录不允许产生 .dsh-mattskillsdeck-cache',
      )
      assert.equal(
        fsSync.existsSync(path.join(ROOT, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')),
        false,
        '仓库 sidecars/deck_pane 下不允许产生 .dsh-mattskillsdeck-cache',
      )
    } finally {
      if (client) await client.close().catch(() => {})
      if (child && child.exitCode === null) {
        try { child.kill('SIGKILL') } catch {}
      }
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    }
  })
})
