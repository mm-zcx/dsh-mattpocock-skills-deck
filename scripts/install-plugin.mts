#!/usr/bin/env node
/**
 * scripts/install-plugin.mts —— 一键将构建好的 MattSkillsDeck 安装到本机 Antigravity 插件目录
 *
 * 默认安装目录：~/.gemini/config/plugins/mattpocock-skills-deck
 * 用法：
 *   node scripts/install-plugin.mts
 *   node scripts/install-plugin.mts --target /custom/plugins/mattpocock-skills-deck
 */

import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseTarget(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--target=')) return resolve(argv[i].slice('--target='.length))
    if (argv[i] === '--target' && argv[i + 1]) return resolve(argv[++i])
  }
  return join(homedir(), '.gemini', 'config', 'plugins', 'mattpocock-skills-deck')
}

function assertExists(rel: string): void {
  const abs = join(ROOT, rel)
  if (!existsSync(abs)) {
    throw new Error(`[install-plugin] 缺少必要文件或目录：${rel}（请先运行 npm run build）`)
  }
}

function main(): void {
  const targetDir = parseTarget(process.argv.slice(2))
  const required = [
    'plugin.json',
    'mcp_config.json',
    'hooks.json',
    'hooks/sync-workspace.mjs',
    'assets/logo.svg',
    'rules/AGENTS.md',
    'skills',
    'skills-zh',
    'dist/mcp-server.mjs',
    'dist/ui-deck.html',
    'dist/ui-suggest.html',
    'dist/ui-status.html',
    'sidecars/deck_pane/sidecar.json',
    'sidecars/deck_pane/main.mjs',
    'sidecars/deck_pane/index.html',
  ]
  for (const item of required) assertExists(item)

  mkdirSync(targetDir, { recursive: true })

  // 仅覆盖插件代码与资源目录，不触碰用户其他配置
  const copyEntries = [
    'plugin.json',
    'mcp_config.json',
    'hooks.json',
    'hooks',
    'sidecars',
    'README.md',
    'rules',
    'skills',
    'skills-zh',
    'dist',
  ]

  for (const rel of copyEntries) {
    const src = join(ROOT, rel)
    if (!existsSync(src)) continue
    const dst = join(targetDir, rel)
    if (existsSync(dst)) {
      try {
        rmSync(dst, { recursive: true, force: true })
      } catch (err: any) {
        // Windows 上正在运行的 Sidecar 进程会占用目录句柄导致 rmSync 报 EPERM/EBUSY，
        // 此时直接就地覆盖文件即可安全完成热更新（新页面打开即刻生效）
        if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err
      }
    }
    cpSync(src, dst, { recursive: true, force: true })
  }

  // 图标单独拷贝到 assets/logo.svg，避免把 README 截图一起拷进插件目录
  const dstAssets = join(targetDir, 'assets')
  mkdirSync(dstAssets, { recursive: true })
  cpSync(join(ROOT, 'assets', 'logo.svg'), join(dstAssets, 'logo.svg'))

  const serverSize = (statSync(join(targetDir, 'dist', 'mcp-server.mjs')).size / 1024).toFixed(1)
  const deckSize = (statSync(join(targetDir, 'dist', 'ui-deck.html')).size / 1024).toFixed(1)
  const suggestSize = (statSync(join(targetDir, 'dist', 'ui-suggest.html')).size / 1024).toFixed(1)
  const statusSize = (statSync(join(targetDir, 'dist', 'ui-status.html')).size / 1024).toFixed(1)
  const sidecarServerSize = (statSync(join(targetDir, 'sidecars', 'deck_pane', 'main.mjs')).size / 1024).toFixed(1)
  const sidecarHtmlSize = (statSync(join(targetDir, 'sidecars', 'deck_pane', 'index.html')).size / 1024).toFixed(1)

  console.log(`[install-plugin] 安装完成 → ${targetDir}`)
  console.log(`  - mcp-server.mjs              : ${serverSize} KiB`)
  console.log(`  - ui-deck.html                : ${deckSize} KiB`)
  console.log(`  - ui-suggest.html             : ${suggestSize} KiB`)
  console.log(`  - ui-status.html              : ${statusSize} KiB`)
  console.log(`  - sidecars/deck_pane/main.mjs : ${sidecarServerSize} KiB`)
  console.log(`  - sidecars/deck_pane/index.html: ${sidecarHtmlSize} KiB`)
}

main()
