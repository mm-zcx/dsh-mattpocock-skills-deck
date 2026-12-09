// verify-t3-locale.ts — T3 双语字典一致性验证（ticket #366，适配原生 Sidecar 前端 src/web/）
// 用法: node --import ./scripts/ts-hook.mts tests/verify-t3-locale.ts [file...]
// 验证：
//   1) zh/en 字典键完全一致（双语平衡，涵盖 src/web/generated/locale-data.ts 与 src/client/kernel/locale-data.ts）
//   2) src/web/ 与 src/client/ 中所有 tr('...') / tr(locale, '...') 调用键都存在（无悬空键；以 '.' 结尾或模板前缀校验前缀存在）
//   3) 历史改名误伤前缀（tplTextr( 等）全量为 0
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(import.meta.dirname, '..')
const { ensureLocaleData, WEB_LOCALE_DATA_REL } = require('./lib/locale-data.ts')

const walkFiles = (dir: string, exts: RegExp, out: string[] = []): string[] => {
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name)
    if (ent.isDirectory()) { walkFiles(abs, exts, out); continue }
    if (ent.isFile() && exts.test(ent.name)) out.push(abs)
  }
  return out
}

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

const collectUsedKeys = (src: string): Set<string> => {
  const clean = stripComments(src)
  const used = new Set<string>()
  // 匹配 tr('k') / tr("k") / tr(locale, 'k') / tr(locale, "k")
  const strRe = /\btr\(\s*(?:[a-zA-Z_$][\w$]*\s*,\s*)?(["'])([a-zA-Z0-9._-]+)\1(?:\s*\+|\s*[,)])/g
  let m: RegExpExecArray | null
  while ((m = strRe.exec(clean)) !== null) used.add(m[2])
  // 匹配动态前缀拼接：tr('prefix.' + ...) / tr(locale, 'prefix.' + ...) / tr(`prefix.${...}`)
  const prefixRe = /\btr\(\s*(?:[a-zA-Z_$][\w$]*\s*,\s*)?`([a-zA-Z0-9._-]+\.)\$\{/g
  while ((m = prefixRe.exec(clean)) !== null) used.add(m[1])
  const concatRe = /\btr\(\s*(?:[a-zA-Z_$][\w$]*\s*,\s*)?(["'])([a-zA-Z0-9._-]+\.)\1\s*\+/g
  while ((m = concatRe.exec(clean)) !== null) used.add(m[2])
  return used
}

async function main() {
  console.log('T3: 双语字典一致性')
  ensureLocaleData(ROOT)

  const cliTargets = process.argv.slice(2)
  const webLocMod = await import(pathToFileURL(path.join(ROOT, WEB_LOCALE_DATA_REL)).href) as {
    LOCALE_COPY?: { zh?: Record<string, string>; en?: Record<string, string> }
  }
  const zh = new Set<string>(Object.keys(webLocMod.LOCALE_COPY?.zh || {}))
  const en = new Set<string>(Object.keys(webLocMod.LOCALE_COPY?.en || {}))

  const problems: string[] = []
  if (zh.size === 0 || en.size === 0) problems.push('LOCALE_COPY 为空')
  if (zh.size !== en.size) problems.push('zh/en 数量不一致 ' + zh.size + ' vs ' + en.size)
  for (const k of zh) if (!en.has(k)) problems.push('zh 独有键 ' + k)
  for (const k of en) if (!zh.has(k)) problems.push('en 独有键 ' + k)

  const files = cliTargets.length
    ? cliTargets.map((f) => path.resolve(ROOT, f))
    : [
        ...walkFiles(path.join(ROOT, 'src', 'web'), /\.(ts|tsx|mts)$/),
        ...walkFiles(path.join(ROOT, 'src', 'client'), /\.(ts|tsx|mts)$/),
      ]

  const allUsed = new Set<string>()
  for (const abs of files) {
    const src = fs.readFileSync(abs, 'utf8')
    for (const k of collectUsedKeys(src)) allUsed.add(k)
    for (const bad of ['tplTextr(', 'injectr(', 'getr(', 'setHeightr(', 'Heig\u0072(']) {
      if (src.includes(bad)) problems.push(path.relative(ROOT, abs) + ' 改名误伤残留 ' + bad)
    }
  }

  for (const k of allUsed) {
    if (k.endsWith('.')) {
      const ok = [...zh].some((key) => key.startsWith(k))
      if (!ok) problems.push('动态前缀无键 ' + k)
    } else if (!zh.has(k) || !en.has(k)) {
      problems.push('引用缺失 ' + k)
    }
  }

  if (problems.length) {
    console.log('  FAIL', WEB_LOCALE_DATA_REL, problems.join('；'))
    console.log('\n存在失败')
    process.exit(1)
  }
  console.log('  PASS', WEB_LOCALE_DATA_REL, '(' + zh.size + ' 键 × zh/en，扫描 ' + files.length + ' 份源码，' + allUsed.size + ' 处引用)')
  console.log('\n全部通过')
}

main().catch((err) => {
  console.error('T3 门禁异常：', err)
  process.exit(1)
})
