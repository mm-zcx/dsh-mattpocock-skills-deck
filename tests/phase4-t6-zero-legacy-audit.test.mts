/**
 * tests/phase4-t6-zero-legacy-audit.test.mts —— 阶段四 #06 零旧壳永久审计终验门禁
 *
 * 永久看守四条不可回退的架构收口红线：
 *   1. 已物理清零的 11 处旧 DSH 壳层路径（src/client、src/refresh/rooms/client、src/host/index.ts、
 *      legacy-rpc-compat.ts、host-log-slot.ts、src/antigravity、scripts/generated 等）永不复燃；
 *   2. 扫描 src/ 下全部 .ts / .tsx 源码，零 DECK_SETTINGS_BUS_SLOT 与零 HOST_LOG_SLOT 全局槽引用；
 *   3. tests/domain-gates-manifest.json 覆盖 >= 395 扇 runnableGates，且清单中全部文件 100% 存在于磁盘、零重复；
 *   4. sidecars/deck_pane/web/ 包含全部 5 个零内容哈希经典 IIFE 页签分包（零 tab-vc.js），且 index.html < 5 KiB、零 type="module"。
 */

import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { hasContentHashOrTempChunkName } from '../scripts/lib/web-bundle.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_INDEX_HTML_BYTES = 5 * 1024

const RETIRED_LEGACY_PATHS = [
  'src/client',
  'src/refresh/rooms/client',
  'src/host/index.ts',
  'src/server/http/legacy-rpc-compat.ts',
  'src/shared/host-log-slot.ts',
  'src/antigravity',
  'scripts/generated',
  'scripts/lib/client-splice-manifest.mts',
  'sidecars/deck_pane/index.html',
  'tsconfig.client.json',
  'docs/prototype/vc-redesign/tsconfig.json',
  'src/web/features/vc',
  'src/server/services/version-control-service.ts',
  'src/shared/api-contract/vc-routes.ts',
  'src/host/versionControl.ts',
  'src/shared/version-control',
] as const

const EXPECTED_FIVE_TAB_CHUNKS = [
  'assets/chunks/tab-board.js',
  'assets/chunks/tab-map-v2.js',
  'assets/chunks/tab-skills.js',
  'assets/chunks/tab-checks.js',
  'assets/chunks/tab-settings.js',
] as const

function walkFiles(dirAbs: string, predicate: (name: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dirAbs)) return out
  for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = path.join(dirAbs, ent.name)
    if (ent.isDirectory()) {
      walkFiles(abs, predicate, out)
    } else if (ent.isFile() && predicate(ent.name)) {
      out.push(abs)
    }
  }
  return out
}

describe('阶段四 #06 零旧壳永久审计门禁', () => {
  it('1. 全部旧 DSH 壳层路径物理不存在', () => {
    for (const rel of RETIRED_LEGACY_PATHS) {
      const abs = path.join(REPO_ROOT, ...rel.split('/'))
      assert.equal(fs.existsSync(abs), false, `禁止复活已退役旧壳路径：${rel}`)
    }
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'tests', 'phase4-t3-adapted-vc-gates.json')),
      false,
      '临时中转清单 tests/phase4-t3-adapted-vc-gates.json 应已合并清理',
    )
  })

  it('2. src/ 下全部 .ts/.tsx 源码零 DECK_SETTINGS_BUS_SLOT 与零 HOST_LOG_SLOT 全局槽引用', () => {
    const srcDir = path.join(REPO_ROOT, 'src')
    const files = walkFiles(srcDir, (name) => /\.(ts|tsx)$/.test(name))
    assert.ok(files.length >= 500, `src/ 下源码数量过少（实得 ${files.length}），疑似扫描路径失效`)

    const violations: string[] = []
    const forbiddenTokens = [
      /\bDECK_SETTINGS_BUS_SLOT\b/,
      /\bHOST_LOG_SLOT\b/,
      /__dsh_mattskillsdeck_settings_bus__/,
      /__dsh_mattskillsdeck_host_log__/,
    ]

    for (const abs of files) {
      const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/')
      const text = fs.readFileSync(abs, 'utf8')
      for (const pattern of forbiddenTokens) {
        if (pattern.test(text)) {
          violations.push(`${rel} 命中 ${pattern.source}`)
        }
      }
    }

    assert.deepEqual(
      violations,
      [],
      `src/ 源码中仍残留旧全局槽引用：\n${violations.join('\n')}`,
    )
  })

  it('3. domain-gates-manifest.json 覆盖 >= 395 扇 runnableGates 且磁盘 100% 存在、零重复', () => {
    const manifestPath = path.join(REPO_ROOT, 'tests', 'domain-gates-manifest.json')
    assert.equal(fs.existsSync(manifestPath), true, '缺少 tests/domain-gates-manifest.json')

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      schemaVersion: number
      runnableGates: string[]
      supportingModules?: string[]
    }
    assert.equal(manifest.schemaVersion, 1, 'domain-gates-manifest.json schemaVersion 必须为 1')
    assert.ok(Array.isArray(manifest.runnableGates), 'runnableGates 必须为数组')
    assert.ok(Array.isArray(manifest.supportingModules), 'supportingModules 必须为数组')
    assert.ok(
      manifest.runnableGates.length >= 395,
      `runnableGates 数量必须 >= 395，实得 ${manifest.runnableGates.length}`,
    )

    const allEntries = [...manifest.runnableGates, ...(manifest.supportingModules ?? [])]
    const seen = new Set<string>()
    const duplicates: string[] = []
    const missing: string[] = []

    for (const rawRel of allEntries) {
      const normRel = rawRel.replace(/\\/g, '/')
      if (seen.has(normRel)) duplicates.push(normRel)
      seen.add(normRel)
      const abs = path.join(REPO_ROOT, ...normRel.split('/'))
      if (!fs.existsSync(abs)) missing.push(normRel)
    }

    assert.deepEqual(duplicates, [], `domain-gates-manifest.json 存在重复路径：${duplicates.join(', ')}`)
    assert.deepEqual(missing, [], `domain-gates-manifest.json 存在磁盘缺失路径：${missing.join(', ')}`)
    assert.equal(
      seen.has('tests/phase4-t6-zero-legacy-audit.test.mts'),
      true,
      'domain-gates-manifest.json 必须包含本审计门禁自身',
    )
  })

  it('4. sidecars/deck_pane/web/ 含全部 5 个零内容哈希经典 IIFE 页签分包且零 tab-vc.js、index.html < 5 KiB、零 type="module"', () => {
    const webDir = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'web')
    const indexHtmlPath = path.join(webDir, 'index.html')
    assert.equal(fs.existsSync(indexHtmlPath), true, '缺少 sidecars/deck_pane/web/index.html（请先执行 npm run build）')

    const indexStat = fs.statSync(indexHtmlPath)
    assert.ok(
      indexStat.size > 0 && indexStat.size < MAX_INDEX_HTML_BYTES,
      `sidecars/deck_pane/web/index.html 体积 ${indexStat.size} B 必须严格小于 5 KiB`,
    )
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8')
    assert.equal(indexHtml.includes('type="module"'), false, 'index.html 严禁出现 type="module"')
    assert.equal(indexHtml.includes("type='module'"), false, "index.html 严禁出现 type='module'")

    const allWebFiles = walkFiles(webDir, () => true).map((abs) =>
      path.relative(webDir, abs).replace(/\\/g, '/'),
    )
    for (const rel of allWebFiles) {
      assert.equal(
        hasContentHashOrTempChunkName(rel),
        false,
        `sidecars/deck_pane/web/${rel} 命中了禁止的内容哈希或临时分包命名`,
      )
    }

    assert.equal(fs.existsSync(path.join(webDir, 'assets', 'app.js')), true, '缺少 assets/app.js')
    assert.equal(fs.existsSync(path.join(webDir, 'assets', 'app.css')), true, '缺少 assets/app.css')

    assert.equal(fs.existsSync(path.join(webDir, 'assets', 'chunks', 'tab-vc.js')), false, '禁止残留 tab-vc.js')

    for (const chunkRel of EXPECTED_FIVE_TAB_CHUNKS) {
      const chunkAbs = path.join(webDir, ...chunkRel.split('/'))
      assert.equal(fs.existsSync(chunkAbs), true, `缺少页签经典分包：sidecars/deck_pane/web/${chunkRel}`)
      const code = fs.readFileSync(chunkAbs, 'utf8')
      assert.equal(code.includes('__esbuild_'), false, `${chunkRel} 残留 __esbuild_ 临时引用`)
      assert.equal(/^\s*(?:import|export)\s/m.test(code), false, `${chunkRel} 应为经典 IIFE 脚本，禁止顶层 ESM import/export`)
      assert.ok(code.includes('__MSD_TABS__'), `${chunkRel} 必须注册到 window.__MSD_TABS__`)
    }
  })
})
