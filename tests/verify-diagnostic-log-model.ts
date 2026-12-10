/**
 * tests/verify-diagnostic-log-model.ts —— Sidecar 诊断日志纯计算与视图模型门禁（阶段四适配）
 *
 * 对应真源：
 *   - src/web/features/settings/settings-utils.ts（formatBytes、copyTextSafely 纯工具）
 *   - src/web/features/settings/LogsSection.tsx（禁用/启用态、导出结果、剪贴板失败内联输入框回退、无 window.confirm）
 *
 * 用法：node --import ./scripts/ts-hook.mts tests/verify-diagnostic-log-model.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { formatBytes } from '../src/web/features/settings/settings-utils.ts'
import { tr } from '../src/web/shell/i18n.ts'
import { LOCALE_COPY } from '../src/web/generated/locale-data.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
;(globalThis as unknown as { React?: unknown }).React = React

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
      const parentFile = fileURLToPath(context.parentURL)
      const tsxCandidate = path.resolve(path.dirname(parentFile), specifier.slice(0, -3) + '.tsx')
      if (fs.existsSync(tsxCandidate)) {
        return { url: new URL(specifier.slice(0, -3) + '.tsx', context.parentURL).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.tsx')) {
      const filePath = fileURLToPath(url)
      const source = fs.readFileSync(filePath, 'utf8')
      const compiled = transformSync(source, { loader: 'tsx', format: 'esm', jsx: 'automatic', jsxImportSource: 'react', target: 'es2022', sourcefile: filePath })
      return { format: 'module', source: compiled.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

let failed = false
let total = 0
function check(ok: unknown, msg: string): void {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failed = true
}

async function main(): Promise<void> {
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
  const { LogsSection } = await import('../src/web/features/settings/LogsSection.tsx')
  const trZh = (k: string, vars?: Record<string, string | number>) => tr('zh', k, vars)

  console.log('— 文件字节格式化纯函数（formatBytes）')
  check(formatBytes(0) === '0 B' && formatBytes(-1) === '0 B' && formatBytes(Number.NaN) === '0 B', '异常与零值统一返回 0 B')
  check(formatBytes(512) === '512 B', '小于 1KB 返回整数 B')
  check(formatBytes(2048) === '2.0 KB', 'KB 档保留一位小数')
  check(formatBytes(1024 * 1024 * 1.5) === '1.50 MB', 'MB 档保留两位小数')

  console.log('— 词表真源：诊断日志中英文键齐全（LOCALE_COPY）')
  const zh = LOCALE_COPY.zh as Record<string, string>
  const en = LOCALE_COPY.en as Record<string, string>
  for (const key of ['cfg.dbgTitle', 'cfg.dbgDesc', 'cfg.dbgSwitchOn', 'cfg.dbgSwitchOff', 'cfg.dbgSwitchOnToast', 'cfg.dbgSwitchOffToast', 'cfg.dbgSwitchFail', 'cfg.dbgExportOk', 'cfg.dbgExportFail', 'cfg.dbgOpenedDir', 'cfg.dbgOpenDirFail', 'cfg.dbgClearEmpty', 'cfg.dbgClearFail', 'cfg.dbgCopy', 'cfg.dbgCopied']) {
    check(Boolean(zh[key] && en[key]), `LOCALE_COPY 具备双语词条 ${key}`)
  }

  console.log('— LogsSection 纯视图渲染：关闭 / 开启 / 导出与剪贴板回退输入框')
  const baseProps = {
    locale: 'zh' as const,
    tr: trZh,
    status: { enabled: false, level: 'info', logDir: '/tmp/logs', fileCount: 0 },
    loading: false,
    error: null,
    exportResult: null,
    copyFallbackVisible: false,
    busyAction: null,
    onRefreshStatus: async () => {},
    onToggleSwitch: async () => {},
    onExportLogs: async () => {},
    onOpenDir: async () => {},
    onClearLogs: async () => true,
    onCopyExportPath: async () => {},
  }
  const offHtml = renderToStaticMarkup(React.createElement(LogsSection as any, baseProps))
  check(offHtml.includes('aria-checked="false"') && offHtml.includes(trZh('cfg.dbgSwitchOff')) && offHtml.includes('info'),
    '关闭态：开关 aria-checked=false、状态显示关闭文案与 info 级别')

  const onHtml = renderToStaticMarkup(React.createElement(LogsSection as any, {
    ...baseProps,
    status: { enabled: true, level: 'debug', logDir: '/tmp/logs', fileCount: 3 },
    exportResult: { exportPath: '/tmp/logs/sidecar-diagnostic-export-1.txt', sizeBytes: 2048 },
    copyFallbackVisible: true,
  }))
  check(onHtml.includes('aria-checked="true"') && onHtml.includes(trZh('cfg.dbgSwitchOn')) && onHtml.includes('debug'),
    '开启态：开关 aria-checked=true、状态显示开启文案与 debug 级别')
  check(onHtml.includes('logs-export-result') && onHtml.includes('2.0 KB') && onHtml.includes('sidecar-diagnostic-export-1.txt'),
    '导出结果卡片：展示文件路径与 formatBytes(2048) 大小')
  check(onHtml.includes('data-testid="logs-export-fallback-input"') && /\breadonly\b/i.test(onHtml),
    '剪贴板写失败回退：显式展示只读复制输入框')

  console.log('— 纯度与沙箱规范扫描（无 Node 内置、无 localStorage、无 window.confirm）')
  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/settings/settings-utils.ts'), 'utf8')
  const bareUtils = utilsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  const hits: string[] = []
  if (/new\s+Date\s*\(/.test(bareUtils)) hits.push('读钟 new Date')
  if (/localStorage/.test(bareUtils)) hits.push('禁用的 localStorage')
  if (/require\s*\(|from\s+['"]node:/.test(bareUtils)) hits.push('Node 内置依赖')
  if (/React/.test(bareUtils)) hits.push('碰界面 React')
  check(hits.length === 0, hits.length > 0 ? '纯侧越界：' + hits.join('、') : 'settings-utils.ts 保持纯函数且零 Node / localStorage / React 依赖')

  const logsSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/settings/LogsSection.tsx'), 'utf8')
  const bareLogs = logsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  check(!/window\.confirm|window\.alert/.test(bareLogs) && logsSrc.includes('logs-clear-confirm-box'),
    'LogsSection.tsx 采用内联二次确认条而非被沙箱禁用的 window.confirm')

  console.log('共 ' + total + ' 项，' + (failed ? '有失败' : '全部通过'))
  if (failed) process.exit(1)
}

main().catch((e: unknown) => {
  console.error('  FAIL 异常：' + ((e as Error)?.stack || String(e)))
  process.exit(1)
})
