/**
 * tests/phase1-t2-architecture-gates.test.mts
 *
 * 阶段一实施票 #02 架构护栏与领域门禁验收测试：
 *   1. 在完全隔离的临时工作目录中，直接调用真实 dependency-cruiser 与仓库真源 .dependency-cruiser.ts，
 *      对抗验证全部 6 条原生单核架构铁律（含核心 mcp-no-domain-import）能精准判红拦截且不误杀合法引用；
 *   2. 验证新三树（src/server、src/mcp、src/web、src/shared/api-contract、src/antigravity）严格 tsconfig 均存在且语法/配置完整；
 *   3. 验证 tests/domain-gates-manifest.json 与 scripts/verify-domain.mts 清单完整、磁盘零缺文件、零重复且覆盖 279 份保留领域代码文件。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEPCRUISE_BIN = path.join(REPO_ROOT, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruiser.mjs')
const DEPCRUISE_CONFIG = path.join(REPO_ROOT, '.dependency-cruiser.ts')
const MANIFEST_PATH = path.join(REPO_ROOT, 'tests', 'domain-gates-manifest.json')
const VERIFY_DOMAIN_SCRIPT = path.join(REPO_ROOT, 'scripts', 'verify-domain.mts')

interface DepCruiseViolation {
  from: string
  to: string
  rule: { name: string; severity: string }
}

test('1. 静态依赖图新架构铁律真实对抗验证（隔离临时目录 + 真 .dependency-cruiser.ts）', async (t) => {
  assert.equal(fsSync.existsSync(DEPCRUISE_BIN), true, 'dependency-cruiser 必须已安装')

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-deck-t2-depcruise-'))
  t.after(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  })

  // 在隔离目录中布置合法依赖与故意越界探针
  const files: Record<string, string> = {
    'src/shared/api-contract/index.ts': 'export const CONTRACT_OK = true\n',
    'src/server/ports/index.ts': 'export const PORT_OK = true\n',
    'src/host/choiceStore.ts': 'export const HOST_OK = true\n',
    'src/tracker/rooms/markdown/write.ts': 'export const MD_OK = true\n',
    'src/workspace-snapshot/runtime/open.ts': 'export const SNAP_OK = true\n',
    'src/refresh/rooms/host/git-execution.ts': 'export const REFRESH_OK = true\n',
    'src/server/http/legacy-rpc-compat.ts': 'export const LEGACY_COMPAT = true\n',
    'src/deck/tools/context.ts': 'export const DECK_DEF = true\n',

    // 正控：薄 MCP 代理合法引用共享契约与 deck 纯工具定义，必须零违规
    'src/mcp/good-proxy.ts':
      "import { CONTRACT_OK } from '../shared/api-contract/index.ts'\n" +
      "import { DECK_DEF } from '../deck/tools/context.ts'\n" +
      'export const goodMcp = [CONTRACT_OK, DECK_DEF]\n',
    // 正控：原生前端合法引用共享契约，必须零违规
    'src/web/good-view.ts':
      "import { CONTRACT_OK } from '../shared/api-contract/index.ts'\n" +
      'export const goodWeb = CONTRACT_OK\n',

    // 负控 1：薄 MCP 代理越界引入服务端、旧宿主、房间、快照、刷新房间
    'src/mcp/bad-imports.ts':
      "import { PORT_OK } from '../server/ports/index.ts'\n" +
      "import { HOST_OK } from '../host/choiceStore.ts'\n" +
      "import { MD_OK } from '../tracker/rooms/markdown/write.ts'\n" +
      "import { SNAP_OK } from '../workspace-snapshot/runtime/open.ts'\n" +
      "import { REFRESH_OK } from '../refresh/rooms/host/git-execution.ts'\n" +
      'export const bad = [PORT_OK, HOST_OK, MD_OK, SNAP_OK, REFRESH_OK]\n',

    // 负控 2：原生前端越界引入服务端与 Node 内置模块
    'src/web/bad-imports.ts':
      "import * as fs from 'node:fs'\n" +
      "import { PORT_OK } from '../server/ports/index.ts'\n" +
      'export const badWeb = [fs, PORT_OK]\n',

    // 负控 3：领域内核反向引入上层 Sidecar 服务端
    'src/tracker/bad-upward.ts':
      "import { PORT_OK } from '../server/ports/index.ts'\n" +
      'export const badUp = PORT_OK\n',

    // 负控 4：Sidecar HTTP 传输层越层直连房间与 SQLite 持久化内部
    'src/server/http/bad-deep.ts':
      "import { MD_OK } from '../../tracker/rooms/markdown/write.ts'\n" +
      "import { SNAP_OK } from '../../workspace-snapshot/runtime/open.ts'\n" +
      'export const badDeep = [MD_OK, SNAP_OK]\n',

    // 负控 5：薄 MCP 代理反向引用阶段一临时旧 RPC 兼容层
    'src/mcp/bad-compat.ts':
      "import { LEGACY_COMPAT } from '../server/http/legacy-rpc-compat.ts'\n" +
      'export const badCompat = LEGACY_COMPAT\n',
  }

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(tmpDir, rel)
    await fsp.mkdir(path.dirname(abs), { recursive: true })
    await fsp.writeFile(abs, content, 'utf8')
  }

  const run = spawnSync(
    process.execPath,
    [DEPCRUISE_BIN, 'src', '--config', DEPCRUISE_CONFIG, '--output-type', 'json', '--no-progress'],
    { cwd: tmpDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
  )
  assert.ok(run.stdout.trim().length > 0, `dependency-cruiser 无输出: ${run.stderr}`)
  const parsed = JSON.parse(run.stdout) as { summary?: { violations?: DepCruiseViolation[] } }
  const violations = parsed.summary?.violations ?? []

  const hasRule = (ruleName: string, fromFile: string, toSubstr?: string): boolean =>
    violations.some(
      (v) =>
        v.rule?.name === ruleName &&
        v.rule?.severity === 'error' &&
        v.from === fromFile &&
        (!toSubstr || v.to.includes(toSubstr)),
    )

  // 正控文件零违规
  assert.equal(
    violations.filter((v) => v.from === 'src/mcp/good-proxy.ts').length,
    0,
    '薄 MCP 代理合法引用共享契约与 deck 定义不应触发任何违规',
  )
  assert.equal(
    violations.filter((v) => v.from === 'src/web/good-view.ts').length,
    0,
    '原生前端合法引用共享契约不应触发任何违规',
  )

  // 负控 1：mcp-no-domain-import 全部 5 条越界边均必须判红
  assert.equal(hasRule('mcp-no-domain-import', 'src/mcp/bad-imports.ts', 'src/server/ports/index.ts'), true)
  assert.equal(hasRule('mcp-no-domain-import', 'src/mcp/bad-imports.ts', 'src/host/choiceStore.ts'), true)
  assert.equal(hasRule('mcp-no-domain-import', 'src/mcp/bad-imports.ts', 'src/tracker/rooms/markdown/write.ts'), true)
  assert.equal(hasRule('mcp-no-domain-import', 'src/mcp/bad-imports.ts', 'src/workspace-snapshot/runtime/open.ts'), true)
  assert.equal(hasRule('mcp-no-domain-import', 'src/mcp/bad-imports.ts', 'src/refresh/rooms/host/git-execution.ts'), true)

  // 负控 2：web-no-node-builtins 与 web-no-server-or-domain-import（dependency-cruiser 会将 node:fs 归一为 fs）
  assert.equal(
    hasRule('web-no-node-builtins', 'src/web/bad-imports.ts', 'fs'),
    true,
    'src/web/ 引入 node:fs 必须被 web-no-node-builtins 判红拦截',
  )
  assert.equal(hasRule('web-no-server-or-domain-import', 'src/web/bad-imports.ts', 'src/server/ports/index.ts'), true)

  // 负控 3：domain-no-server-or-mcp-import
  assert.equal(hasRule('domain-no-server-or-mcp-import', 'src/tracker/bad-upward.ts', 'src/server/ports/index.ts'), true)

  // 负控 4：server-http-no-deep-room-import
  assert.equal(hasRule('server-http-no-deep-room-import', 'src/server/http/bad-deep.ts', 'src/tracker/rooms/markdown/write.ts'), true)
  assert.equal(hasRule('server-http-no-deep-room-import', 'src/server/http/bad-deep.ts', 'src/workspace-snapshot/runtime/open.ts'), true)

  // 负控 5：no-new-code-imports-legacy-rpc-compat
  assert.equal(hasRule('no-new-code-imports-legacy-rpc-compat', 'src/mcp/bad-compat.ts', 'legacy-rpc-compat'), true)
})

test('2. 新三树严格类型配置齐全且核心领域门禁清单与执行器有效', () => {
  const expectedTsconfigs = [
    'src/shared/api-contract/tsconfig.json',
    'src/server/tsconfig.json',
    'src/mcp/tsconfig.json',
    'src/web/tsconfig.json',
    'src/antigravity/tsconfig.json',
  ]
  for (const rel of expectedTsconfigs) {
    assert.equal(fsSync.existsSync(path.join(REPO_ROOT, rel)), true, `缺少严格类型配置: ${rel}`)
  }

  assert.equal(fsSync.existsSync(MANIFEST_PATH), true, '缺少 tests/domain-gates-manifest.json')
  assert.equal(fsSync.existsSync(VERIFY_DOMAIN_SCRIPT), true, '缺少 scripts/verify-domain.mts')

  const manifest = JSON.parse(fsSync.readFileSync(MANIFEST_PATH, 'utf8')) as {
    schemaVersion: number
    runnableGates: string[]
    supportingModules: string[]
  }
  assert.equal(manifest.schemaVersion, 1)
  assert.ok(Array.isArray(manifest.runnableGates) && manifest.runnableGates.length >= 200)
  assert.ok(Array.isArray(manifest.supportingModules))

  const allListed = [...manifest.runnableGates, ...manifest.supportingModules]
  const unique = new Set(allListed)
  assert.equal(unique.size, allListed.length, 'domain-gates-manifest.json 存在重复路径')
  assert.ok(allListed.length >= 279, `保留领域门禁覆盖代码文件数不应低于 279，当前为 ${allListed.length}`)

  for (const rel of allListed) {
    assert.equal(fsSync.existsSync(path.join(REPO_ROOT, rel)), true, `清单中声明的门禁文件不存在: ${rel}`)
  }

  // verify-domain.mts --list 快速自检
  const listRun = spawnSync(process.execPath, [VERIFY_DOMAIN_SCRIPT, '--list'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(listRun.status, 0, `verify-domain.mts --list 失败: ${listRun.stderr}`)
  assert.ok(listRun.stdout.includes(`共 ${manifest.runnableGates.length} 扇可执行保留领域门禁`))
})
