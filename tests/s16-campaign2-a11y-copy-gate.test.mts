/**
 * tests/s16-campaign2-a11y-copy-gate.test.mts
 *
 * 第二期 Wave D S16 终局双语文案、无障碍与术语表门禁：
 *   1. 验证 Wave A S04 新增的 11 条双语文案键在对应语义词族齐全、占位符契约准确，
 *      且全部真实被 src/web/ 运行时源码消费（避免死键或漏接）；
 *   2. 验证 src/web/ 中所有静态 tr('...') 与 trSafe(..., '...') 字面量键均已在
 *      config/copy/*.yaml 定义，杜绝界面直接露出裸键名；
 *   3. 验证全仓 config/copy/*.yaml 中英文键集合与占位符严格对称、无跨族重复键、
 *      无单侧空文案，且 validateCopyConfig 零报错；
 *   4. 验证 GLOSSARY.md 禁用旧称、退场词与裸内部缩写零泄露；
 *   5. 验证英文计数类第二期词条（skills.matchCount / logs.healthWarnCount）采用
 *      单复数兼容表述，避免数量为 1 时出现语法瑕疵；
 *   6. 验证生成物 src/web/generated/locale-data.ts 与源 YAML 逐字一致且无残留时间参数。
 */

import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  WEB_LOCALE_DATA_REL,
  readCopyConfig,
  readTimeValues,
  renderWebLocaleData,
  resolveTimeTokens,
  validateCopyConfig,
} from '../scripts/lib/copy-config.mts'
import { collectPlaceholderNames } from '../scripts/lib/prompt-config.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

interface Campaign2KeySpec {
  readonly family: string
  readonly key: string
  readonly placeholders: ReadonlyArray<string>
  readonly consumerHint: string
}

const CAMPAIGN2_KEYS: ReadonlyArray<Campaign2KeySpec> = [
  {
    family: 'flow',
    key: 'detail.labelRemoveAria',
    placeholders: ['name'],
    consumerHint: 'src/web/features/board/TicketDetailLabels.tsx',
  },
  {
    family: 'flow',
    key: 'board.shortcutHint',
    placeholders: [],
    consumerHint: 'src/web/features/board/BoardFilters.tsx',
  },
  {
    family: 'flow',
    key: 'board.activeFilterSummary',
    placeholders: ['shown', 'total'],
    consumerHint: 'src/web/features/board/BoardFilters.tsx',
  },
  {
    family: 'flow',
    key: 'map.stageProgressAria',
    placeholders: [],
    consumerHint: 'src/web/features/map-v2/MapProfileHeader.tsx',
  },
  {
    family: 'panel',
    key: 'checks.copyFullReport',
    placeholders: [],
    consumerHint: 'src/web/features/checks/CheckChainSection.tsx',
  },
  {
    family: 'panel',
    key: 'checks.copyFullReportOk',
    placeholders: [],
    consumerHint: 'src/web/features/checks/CheckChainSection.tsx',
  },
  {
    family: 'panel',
    key: 'checks.healthSummaryAria',
    placeholders: [],
    consumerHint: 'src/web/features/checks/ChecksHealthBar.tsx',
  },
  {
    family: 'word',
    key: 'logs.healthSummaryTitle',
    placeholders: [],
    consumerHint: 'src/web/features/settings/LogHealthStrip.tsx',
  },
  {
    family: 'word',
    key: 'logs.healthClean',
    placeholders: [],
    consumerHint: 'src/web/features/settings/LogHealthStrip.tsx',
  },
  {
    family: 'word',
    key: 'logs.healthWarnCount',
    placeholders: ['count'],
    consumerHint: 'src/web/features/settings/LogHealthStrip.tsx',
  },
  {
    family: 'word',
    key: 'skills.matchCount',
    placeholders: ['count'],
    consumerHint: 'src/web/features/skills/SkillsList.tsx',
  },
]

interface ForbiddenRule {
  readonly label: string
  readonly pattern: RegExp
}

/** 结合 GLOSSARY.md 禁用旧称/退场词与内部缩写，防止面向用户的词条再次泄露机器术语。 */
const GLOSSARY_FORBIDDEN_RULES: ReadonlyArray<ForbiddenRule> = [
  { label: '弃用阶段词「定稿」', pattern: /定稿/ },
  { label: '禁用旧称「电话」', pattern: /电话/ },
  { label: '退场词「面板快照」', pattern: /面板快照/ },
  { label: '禁用旧词「写者租约」', pattern: /写者租约/ },
  { label: '历史旧名「处理链」', pattern: /处理链/ },
  { label: '过期简称「三缓存」', pattern: /三缓存/ },
  { label: '已删除旧机制「进程级写权限」', pattern: /进程级写权限/ },
  { label: '死代码语义「userRenamed」', pattern: /\buserRenamed\b/ },
  { label: '内部词「ghost blank」', pattern: /\bghost blank\b/i },
  { label: '内部组件名「ListTab」', pattern: /\bListTab\b/ },
  { label: '内部代号「G5」', pattern: /\bG5\b/ },
  { label: '内部宿主方法名「wf.snapshot」', pattern: /\bwf\.snapshot\b/ },
  { label: '内部宿主方法名「wf.chain」', pattern: /\bwf\.chain\b/ },
  { label: '内部宿主方法名「wf.listLabels」', pattern: /\bwf\.listLabels\b/ },
  { label: '内部宿主方法名「wf.setLabelColors」', pattern: /\bwf\.setLabelColors\b/ },
  { label: '旧宿主简称「DSH harness」', pattern: /DSH\s*harness/i },
  { label: '内部缩写「同 cwd / same cwd」', pattern: /(?:同\s*cwd|same\s+cwd)\b/i },
  { label: '全大写机器词「ISSUE」', pattern: /\bISSUEs?\b/ },
  { label: '内部工程词「接真」', pattern: /接真/ },
  { label: '晦涩工程简写「不落地」', pattern: /不落地/ },
  { label: '未清理占位标记「TODO/FIXME」', pattern: /\b(?:TODO|FIXME)\b/ },
]

/** 递归收集 src/web 下所有非生成物手写 TypeScript 源码文件。 */
function collectWebSourceFiles(dirAbs: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = path.join(dirAbs, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'generated') continue
      collectWebSourceFiles(abs, acc)
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      acc.push(abs)
    }
  }
  return acc
}

/** 剥离注释避免把文档注释里的示例键误判为真实消费。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

describe('S16 第二期终局双语文案、无障碍与术语表门禁', () => {
  it('第二期 11 条新增词条均已真实被 src/web/ 消费且占位符契约准确', () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const webFiles = collectWebSourceFiles(path.join(REPO_ROOT, 'src/web'))
    const webContents = webFiles.map((file) => ({
      rel: path.relative(REPO_ROOT, file).replace(/\\/g, '/'),
      code: stripComments(fs.readFileSync(file, 'utf8')),
    }))

    for (const spec of CAMPAIGN2_KEYS) {
      const family = config.families.find((f) => f.family === spec.family)
      assert.ok(family, `缺少词族 config/copy/${spec.family}.yaml`)

      const expectedPh = spec.placeholders.slice().sort()
      for (const lang of Object.keys(config.languages.languages)) {
        const raw = family.texts[lang]?.[spec.key]
        assert.equal(typeof raw, 'string', `${spec.family}/${lang} 缺少键 ${spec.key}`)
        assert.ok(raw.trim().length > 0, `${spec.family}/${lang}/${spec.key} 不得为空文案`)
        const resolved = resolveTimeTokens(raw, timeValues).text
        assert.deepEqual(
          collectPlaceholderNames(resolved).slice().sort(),
          expectedPh,
          `${spec.family}/${lang}/${spec.key} 占位符契约不匹配`,
        )
      }

      const keyLiteralPattern = new RegExp(`['"]${spec.key.replace(/\./g, '\\.')}['"]`)
      const consumers = webContents.filter((item) => keyLiteralPattern.test(item.code)).map((item) => item.rel)
      assert.ok(
        consumers.length > 0,
        `第二期新增键 ${spec.key} 未被 src/web/ 任何源码消费（预期至少含 ${spec.consumerHint}）`,
      )
      assert.ok(
        consumers.includes(spec.consumerHint),
        `预期 ${spec.consumerHint} 消费 ${spec.key}，实际命中：${consumers.join(', ')}`,
      )
    }
  })

  it('src/web/ 静态 tr() / trSafe() 字面量键全部存在于 config/copy/*.yaml', () => {
    const config = readCopyConfig(REPO_ROOT)
    const knownKeys = new Set<string>()
    for (const family of config.families) {
      for (const key of Object.keys(family.texts.zh ?? {})) knownKeys.add(key)
    }

    const webFiles = collectWebSourceFiles(path.join(REPO_ROOT, 'src/web'))
    const missing: string[] = []
    for (const file of webFiles) {
      const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/')
      const code = stripComments(fs.readFileSync(file, 'utf8'))
      for (const match of code.matchAll(/\btr\(\s*['"]([^'"$]+)['"]/g)) {
        const key = match[1]
        if (key.endsWith('.')) continue
        if (!knownKeys.has(key)) missing.push(`${rel}: tr('${key}')`)
      }
      for (const match of code.matchAll(/\btrSafe\([^,]+,\s*[^,]+,\s*['"]([^'"$]+)['"]/g)) {
        const key = match[1]
        if (key.endsWith('.')) continue
        if (!knownKeys.has(key)) missing.push(`${rel}: trSafe(..., '${key}')`)
      }
    }
    assert.deepEqual(missing, [], `发现未在 config/copy/ 定义的静态文案键:\n${missing.join('\n')}`)
  })

  it('全仓 config/copy/*.yaml 双语严格对称、无跨族重键且无单侧空文案', () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    assert.deepEqual(validateCopyConfig(config, timeValues), [], 'validateCopyConfig 应零报错')

    const langIds = Object.keys(config.languages.languages)
    assert.ok(langIds.includes('zh') && langIds.includes('en'), '语言清单必须同时包含 zh 与 en')

    const refLang = langIds[0]
    const seenKeys = new Map<string, string>()

    for (const family of config.families) {
      const refTable = family.texts[refLang] ?? {}
      const refKeys = Object.keys(refTable).sort()
      for (const key of refKeys) {
        assert.equal(seenKeys.has(key), false, `发现跨族重复键: ${key} (${seenKeys.get(key)} vs ${family.family})`)
        seenKeys.set(key, family.family)

        const refPh = collectPlaceholderNames(resolveTimeTokens(refTable[key], timeValues).text).slice().sort()
        const emptyLangs: string[] = []
        for (const lang of langIds) {
          const curTable = family.texts[lang]
          assert.ok(curTable, `词族 ${family.family} 缺少语言段 ${lang}`)
          const raw = curTable[key]
          assert.equal(typeof raw, 'string', `${family.family}/${lang} 缺少键 ${key}`)
          const resolved = resolveTimeTokens(raw, timeValues).text
          if (resolved.trim().length === 0) emptyLangs.push(lang)
          assert.deepEqual(
            collectPlaceholderNames(resolved).slice().sort(),
            refPh,
            `${family.family}/${key} 在 ${lang} 与 ${refLang} 的占位符不对称`,
          )
        }
        assert.ok(
          emptyLangs.length === 0 || emptyLangs.length === langIds.length,
          `${family.family}/${key} 存在单侧空文案（空于: ${emptyLangs.join(', ')}）`,
        )
      }
      for (const lang of langIds) {
        assert.deepEqual(Object.keys(family.texts[lang] ?? {}).sort(), refKeys, `${family.family}/${lang} 键集合不一致`)
      }
    }
  })

  it('GLOSSARY.md 禁用旧称、退场词与裸内部缩写零泄露', () => {
    const config = readCopyConfig(REPO_ROOT)
    const violations: string[] = []
    for (const family of config.families) {
      for (const [lang, table] of Object.entries(family.texts)) {
        for (const [key, value] of Object.entries(table)) {
          for (const rule of GLOSSARY_FORBIDDEN_RULES) {
            if (rule.pattern.test(value)) {
              violations.push(`[${family.family}/${lang}] ${key} 命中「${rule.label}」: ${value}`)
            }
          }
        }
      }
    }
    assert.deepEqual(violations, [], `发现 GLOSSARY.md 禁用词或内部术语泄露:\n${violations.join('\n')}`)
  })

  it('英文第二期计数文案兼容单数、零与复数表述（无 "1 matching skills" 瑕疵）', () => {
    const config = readCopyConfig(REPO_ROOT)
    const wordEn = config.families.find((f) => f.family === 'word')?.texts.en ?? {}
    const matchTemplate = wordEn['skills.matchCount'] ?? ''
    const warnTemplate = wordEn['logs.healthWarnCount'] ?? ''

    assert.ok(matchTemplate.includes('{count}'), 'skills.matchCount 必须保留 {count} 占位符')
    assert.ok(warnTemplate.includes('{count}'), 'logs.healthWarnCount 必须保留 {count} 占位符')

    assert.equal(
      /\bmatching skills\b/i.test(matchTemplate),
      false,
      `skills.matchCount 不得使用在 count=1 时语法错误的复数短语: ${matchTemplate}`,
    )

    const oneMatch = matchTemplate.replace('{count}', '1')
    const oneWarn = warnTemplate.replace('{count}', '1')
    assert.equal(
      /\b1\s+[a-z-]+\s+[a-z]*[^s]s\b/i.test(oneMatch),
      false,
      `count=1 时 skills.matchCount 存在可疑复数名词: ${oneMatch}`,
    )
    assert.equal(
      /\b1\s+errors\b|\b1\s+warnings\b|\b1\s+skills\b/i.test(`${oneMatch} | ${oneWarn}`),
      false,
      `count=1 时不得出现裸复数 errors/warnings/skills: ${oneMatch} | ${oneWarn}`,
    )

    assert.equal(matchTemplate.replace('{count}', '0'), '0 skill(s) matched')
    assert.equal(oneMatch, '1 skill(s) matched')
    assert.equal(matchTemplate.replace('{count}', '5'), '5 skill(s) matched')
  })

  it('src/web/generated/locale-data.ts 与源 YAML 逐字一致且无残留时间参数', async () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const generatedAbs = path.join(REPO_ROOT, WEB_LOCALE_DATA_REL)

    assert.equal(fs.existsSync(generatedAbs), true, `${WEB_LOCALE_DATA_REL} 必须存在`)
    const actualSource = fs.readFileSync(generatedAbs, 'utf8')
    const expectedSource = renderWebLocaleData(config, timeValues) + '\n'
    assert.equal(actualSource, expectedSource, `${WEB_LOCALE_DATA_REL} 应与 config/copy/*.yaml 重新生成结果逐字一致`)
    assert.equal(actualSource.includes('{{'), false, '生成物不得残留未替换的 {{时间参数}}')

    const mod = (await import(pathToFileURL(generatedAbs).href)) as {
      LOCALE_COPY?: Readonly<Record<string, Readonly<Record<string, string>>>>
    }
    assert.equal(mod.LOCALE_COPY?.en?.['skills.matchCount'], '{count} skill(s) matched')
    assert.equal(mod.LOCALE_COPY?.zh?.['skills.matchCount'], '匹配 {count} 个技能')
  })
})
