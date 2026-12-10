#!/usr/bin/env node
/**
 * scripts/install-plugin.mts —— 一键将单核构建后的 MattSkillsDeck 安装到本机 Antigravity 插件目录
 *
 * 默认安装目录：~/.gemini/config/plugins/mattpocock-skills-deck
 * 支持覆盖参数：
 *   - 命令行：node scripts/install-plugin.mts --target /custom/plugins/mattpocock-skills-deck
 *   - 环境变量：MATT_DECK_INSTALL_TARGET=/custom/plugins/mattpocock-skills-deck
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseTarget(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--target=')) return resolve(argv[i].slice('--target='.length))
    if (argv[i] === '--target' && argv[i + 1]) return resolve(argv[++i])
  }
  const envTarget = process.env.MATT_DECK_INSTALL_TARGET || process.env.PLUGIN_INSTALL_TARGET
  if (envTarget && envTarget.trim()) {
    return resolve(envTarget.trim())
  }
  return join(homedir(), '.gemini', 'config', 'plugins', 'mattpocock-skills-deck')
}

function assertExists(rel: string): void {
  const abs = join(ROOT, rel)
  if (!existsSync(abs)) {
    throw new Error(`[install-plugin] 缺少必要文件或目录：${rel}（请先运行 npm run build）`)
  }
}

function listRelativeFiles(dirAbs: string): string[] {
  if (!existsSync(dirAbs)) return []
  const out: string[] = []
  const walk = (cur: string): void => {
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const abs = join(cur, ent.name)
      if (ent.isDirectory()) walk(abs)
      else if (ent.isFile()) out.push(relative(dirAbs, abs).replace(/\\/g, '/'))
    }
  }
  walk(dirAbs)
  return out.sort()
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
    'dist/ui-suggest.html',
    'dist/ui-status.html',
    'sidecars/deck_pane/sidecar.json',
    'sidecars/deck_pane/main.mjs',
    'sidecars/deck_pane/web/index.html',
    'sidecars/deck_pane/web/assets/app.js',
    'sidecars/deck_pane/web/assets/app.css',
    'sidecars/deck_pane/web/assets/chunks/tab-board.js',
    'sidecars/deck_pane/web/assets/chunks/tab-map-v2.js',
    'sidecars/deck_pane/web/assets/chunks/tab-skills.js',
    'sidecars/deck_pane/web/assets/chunks/tab-checks.js',
    'sidecars/deck_pane/web/assets/chunks/tab-settings.js',
  ]
  for (const item of required) assertExists(item)

  mkdirSync(targetDir, { recursive: true })

  // 仅覆盖插件代码与资源目录，不触碰用户其他配置，且绝不复制遗留全页壳或缓存目录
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
    const staleLegacySidecarHtml = join(ROOT, 'sidecars', 'deck_pane', 'index.html')
    cpSync(src, dst, {
      recursive: true,
      force: true,
      filter: (sourcePath: string) => {
        const name = basename(sourcePath)
        if (resolve(sourcePath) === staleLegacySidecarHtml) return false
        if (name === 'ui-deck.html' || name === '.dsh-mattskillsdeck-cache' || name.includes('__esbuild_')) return false
        return true
      },
    })
  }

  // 若 Windows 占锁导致 sidecars 未能整目录删除，清理安装目标 web/ 中不再属于当前构建的过时文件
  const srcWebDir = join(ROOT, 'sidecars', 'deck_pane', 'web')
  const dstWebDir = join(targetDir, 'sidecars', 'deck_pane', 'web')
  const expectedWebFiles = new Set(listRelativeFiles(srcWebDir))
  for (const relWeb of listRelativeFiles(dstWebDir)) {
    if (!expectedWebFiles.has(relWeb) || relWeb.includes('__esbuild_')) {
      try {
        rmSync(join(dstWebDir, ...relWeb.split('/')), { force: true })
      } catch (err: any) {
        if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err
      }
    }
  }

  // 显式清理目标安装目录可能残留的旧版全页壳（dist/ui-deck.html、sidecars/deck_pane/index.html）、已退役分包 tab-vc.js 以及旧缓存目录
  rmSync(join(targetDir, 'dist', 'ui-deck.html'), { force: true })
  try {
    rmSync(join(targetDir, 'sidecars', 'deck_pane', 'index.html'), { force: true })
    rmSync(join(dstWebDir, 'assets', 'chunks', 'tab-vc.js'), { force: true })
  } catch (err: any) {
    if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err
  }
  const staleCacheDirs = [
    join(targetDir, '.dsh-mattskillsdeck-cache'),
    join(targetDir, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache'),
  ]
  for (const staleDir of staleCacheDirs) {
    if (!existsSync(staleDir)) continue
    try {
      rmSync(staleDir, { recursive: true, force: true })
    } catch (err: any) {
      if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
        console.warn(`[install-plugin] 警告：${staleDir} 正被尚未重启的旧进程占用，请在重启 Antigravity 后清理或重跑安装`)
      } else {
        throw err
      }
    }
  }

  // 图标单独拷贝到 assets/logo.svg，避免把 README 截图一起拷进插件目录
  const dstAssets = join(targetDir, 'assets')
  mkdirSync(dstAssets, { recursive: true })
  cpSync(join(ROOT, 'assets', 'logo.svg'), join(dstAssets, 'logo.svg'))

  const serverSize = (statSync(join(targetDir, 'dist', 'mcp-server.mjs')).size / 1024).toFixed(1)
  const suggestSize = (statSync(join(targetDir, 'dist', 'ui-suggest.html')).size / 1024).toFixed(1)
  const statusSize = (statSync(join(targetDir, 'dist', 'ui-status.html')).size / 1024).toFixed(1)
  const sidecarServerSize = (statSync(join(targetDir, 'sidecars', 'deck_pane', 'main.mjs')).size / 1024).toFixed(1)
  const webIndexBytes = statSync(join(dstWebDir, 'index.html')).size
  const webAppJsSize = (statSync(join(dstWebDir, 'assets', 'app.js')).size / 1024).toFixed(1)
  const webAppCssSize = (statSync(join(dstWebDir, 'assets', 'app.css')).size / 1024).toFixed(1)
  const webChunkFiles = listRelativeFiles(join(dstWebDir, 'assets', 'chunks'))
  const webChunksCount = webChunkFiles.length

  console.log(`[install-plugin] 安装完成 → ${targetDir}`)
  console.log(`  - mcp-server.mjs                     : ${serverSize} KiB`)
  console.log(`  - ui-suggest.html                    : ${suggestSize} KiB`)
  console.log(`  - ui-status.html                     : ${statusSize} KiB`)
  console.log(`  - sidecars/deck_pane/main.mjs        : ${sidecarServerSize} KiB`)
  console.log(`  - sidecars/deck_pane/web/index.html  : ${webIndexBytes} B (${(webIndexBytes / 1024).toFixed(2)} KiB)`)
  console.log(`  - sidecars/deck_pane/web/assets/app.js : ${webAppJsSize} KiB (${webChunksCount} chunks: ${webChunkFiles.join(', ')})`)
  console.log(`  - sidecars/deck_pane/web/assets/app.css: ${webAppCssSize} KiB`)
}

main()
