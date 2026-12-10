/**
 * tests/verify-diagnostic-log-actions.ts —— Sidecar 诊断日志服务端动作与控制流门禁（阶段四适配）
 *
 * 覆盖真源：
 *   - src/server/services/settings-logs-service.ts（logsStatus / logsSwitchSet / logsExport / logsOpenDir / logsClear）
 *   - src/web/features/settings/useSettingsController.ts + LogsSection.tsx（控制流、提示词条键与内联确认条）
 *
 * 用法：node --import ./scripts/ts-hook.mts tests/verify-diagnostic-log-actions.ts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSettingsLogsService } from '../src/server/services/settings-logs-service.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = false
let total = 0
function check(ok: unknown, msg: string): void {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failed = true
}

async function main(): Promise<void> {
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msd-diag-actions-'))
  try {
    const cacheDir = path.join(tmpRoot, 'cache')
    const dataDir = path.join(tmpRoot, 'data')
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })

    let switchEnabled = false
    let switchBehavior: 'ok' | 'fail' = 'ok'
    let clearRemoved = 0
    const openedDirs: string[] = []

    const fakeAssembly: any = {
      instanceId: 'test-inst-1',
      ports: { env: { cacheDir, dataDir, pluginVersion: '0.0.0-test' } },
      runtime: { nodeVersion: process.version, sqliteAvailable: true },
      attention: { getActiveRoots: () => ['/ws/demo'] },
      hostAccess: { getGateStats: () => ({ admitted: 0 }) },
      platform: { openFolder: async (dir: string) => { openedDirs.push(dir); return { ok: true } } },
      settings: {
        handleGetSettings: async () => ({ ok: true, value: { version: 1, debug: { enabled: switchEnabled } } }),
        handleSetSettings: async () => ({ ok: true, value: { version: 1 } }),
      },
      logger: {
        isEnabled: () => switchEnabled,
        getSwitchState: async () => ({ effective: switchEnabled, enabled: switchEnabled }),
        handleLogSetSwitch: async (arg: { enabled: boolean }) => {
          if (switchBehavior === 'fail') throw new Error('switch-down')
          switchEnabled = arg.enabled
          return { ok: true, enabled: switchEnabled }
        },
        handleLogExport: async () => ({ ok: false }),
        handleLogClear: async () => ({ ok: true, removed: clearRemoved }),
      },
    }

    const svc = createSettingsLogsService(fakeAssembly)

    console.log('— logsStatus：读取当前状态与目录')
    const st0 = await svc.logsStatus()
    check(st0.ok && st0.data.enabled === false && st0.data.level === 'info' && st0.data.fileCount === 0,
      '初始关闭态回 enabled=false、level=info、fileCount=0')

    console.log('— logsSwitchSet：开启 / 关闭 / 失败分支与非法入参拦截')
    const swBad = await svc.logsSwitchSet({ enabled: 'yes' as any })
    check(!swBad.ok && swBad.error.code === 'invalid_input', '非布尔 enabled 判 invalid_input')
    const swOn = await svc.logsSwitchSet({ enabled: true })
    check(swOn.ok && swOn.data.enabled === true && switchEnabled === true, '开启日志开关成功同步')
    const st1 = await svc.logsStatus()
    check(st1.ok && st1.data.enabled === true && st1.data.level === 'debug', '开启后 logsStatus 反映 debug 级别')
    switchBehavior = 'fail'
    const swFail = await svc.logsSwitchSet({ enabled: false })
    check(!swFail.ok, '开关写入异常如实返回错误信封（不假装成功）')
    switchBehavior = 'ok'

    console.log('— logsExport：导出落盘在 cacheDir/logs 下并带字节大小')
    const exp = await svc.logsExport({})
    check(exp.ok && exp.data.exportPath.startsWith(path.join(cacheDir, 'logs')) && fs.existsSync(exp.data.exportPath) && exp.data.sizeBytes > 0,
      'logsExport 导出摘要文件在 cacheDir/logs 下且文件真实存在')
    const st2 = await svc.logsStatus()
    check(st2.ok && st2.data.fileCount >= 1, '导出后 logsStatus 统计到新增日志文件')

    console.log('— logsOpenDir：调用宿主平台打开日志目录')
    const od = await svc.logsOpenDir()
    check(od.ok && od.data.opened === true && openedDirs.length === 1 && openedDirs[0] === path.join(cacheDir, 'logs'),
      'logsOpenDir 经 platform.openFolder 打开 cacheDir/logs')

    console.log('— logsClear：日期参数校验与清理计数回传')
    const clrBad = await svc.logsClear({ date: '../etc/passwd' })
    check(!clrBad.ok && clrBad.error.code === 'invalid_input', '非法日期字符串判 invalid_input，拒绝对目录越权操作')
    clearRemoved = 0
    const clrEmpty = await svc.logsClear({ date: 'all' })
    check(clrEmpty.ok && clrEmpty.data.ok === true && clrEmpty.data.removed === 0, '无日志可清返回 removed=0')
    clearRemoved = 2
    const clrTwo = await svc.logsClear({ date: '2026-10-15' })
    check(clrTwo.ok && clrTwo.data.removed === 2, '合法 YYYY-MM-DD 日期清理回传 removed=2')

    console.log('— 前端控制器（useSettingsController.ts）完整消费五动作与词表提示键')
    const ctrlSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/settings/useSettingsController.ts'), 'utf8')
    for (const tok of [
      '/api/v1/logs.switch.set',
      '/api/v1/logs.export',
      '/api/v1/logs.openDir',
      '/api/v1/logs.clear',
      'cfg.dbgSwitchOnToast',
      'cfg.dbgSwitchOffToast',
      'cfg.dbgSwitchFail',
      'cfg.dbgExportOk',
      'cfg.dbgExportFail',
      'cfg.dbgOpenedDir',
      'cfg.dbgOpenDirFail',
      'cfg.dbgClearEmpty',
      'cfg.dbgClearFail',
      'cfg.dbgCopied',
    ]) {
      check(ctrlSrc.includes(tok), 'useSettingsController.ts 接线与词表键到位：' + tok)
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }

  console.log('共 ' + total + ' 项，' + (failed ? '有失败' : '全部通过'))
  if (failed) process.exit(1)
}

main().catch((e: unknown) => {
  console.error('  FAIL 异常：' + ((e as Error)?.stack || String(e)))
  process.exit(1)
})
