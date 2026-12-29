/**
 * tests/r14-copy-glossary-hygiene.test.mts
 *
 * Wave 4 R14 品牌守护者门禁：
 *   1. 验证 config/copy/*.yaml 中所有词族与 config/languages.yaml 的语言清单完全对齐；
 *   2. 验证同键各语言占位符对称、无单侧空文案、无跨族重复键、无裸时长或未知时间参数；
 *   3. 验证面向用户的词条不含术语表禁用词、内部缩写或晦涩机器词；
 *   4. 验证生成的 src/web/generated/locale-data.ts 与 config/copy/*.yaml 逐语言逐键完全一致；
 *   5. 验证 src/web/shell/i18n.ts 由生成物驱动、无语种分支硬编码。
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
  resolveTimeTokens,
  validateCopyConfig,
} from '../scripts/lib/copy-config.mts'
import { collectPlaceholderNames } from '../scripts/lib/prompt-config.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

interface ForbiddenPattern {
  readonly label: string
  readonly pattern: RegExp
}

const FORBIDDEN_ZH_PATTERNS: ReadonlyArray<ForbiddenPattern> = [
  { label: '术语表禁用旧称「电话」', pattern: /电话/ },
  { label: '内部简称「Host 半」', pattern: /Host\s*半/i },
  { label: '内部组件名「ListTab」', pattern: /\bListTab\b/ },
  { label: '内部工程词「接真」', pattern: /接真/ },
  { label: '内部代号「G5」', pattern: /\bG5\b/ },
  { label: '代码片段「if(capability)」', pattern: /if\s*\(\s*capability\s*\)/i },
  { label: '旧宿主简称「DSH harness」', pattern: /DSH\s*harness/i },
  { label: '旧宿主侧边栏称谓「DSH 右侧边栏」', pattern: /DSH\s*右侧边栏/ },
  { label: '内部缩写「同 cwd」', pattern: /同\s*cwd\b/i },
  { label: '过期内部简称「三缓存」', pattern: /三缓存/ },
  { label: '晦涩工程简写「不落地」', pattern: /不落地/ },
  { label: '非正式比喻「环境检查红牌」', pattern: /环境检查红牌/ },
  { label: '半中半英「字段 presence」', pattern: /字段\s*presence/i },
  { label: '内部宿主方法名「wf.snapshot」', pattern: /\bwf\.snapshot\b/ },
  { label: '内部宿主方法名「wf.chain」', pattern: /\bwf\.chain\b/ },
  { label: '内部通道名「host.call 不可用」', pattern: /host\.call\s*不可用/ },
  { label: '未汉化服务名「connection 服务」', pattern: /\bconnection\s*服务/i },
  { label: '全大写机器词「ISSUE」', pattern: /\bISSUE\b/ },
  { label: '英文简称「repo 内」', pattern: /\brepo\s*内/i },
  { label: '英文简称「跨 session」', pattern: /跨\s*session\b/i },
  { label: '英文简称「BUG 单 prompt」', pattern: /BUG\s*单\s*prompt\b/i },
]

const FORBIDDEN_EN_PATTERNS: ReadonlyArray<ForbiddenPattern> = [
  { label: 'internal jargon "host half"', pattern: /\bhost half\b/i },
  { label: 'internal component name "ListTab"', pattern: /\bListTab\b/ },
  { label: 'internal code "G5"', pattern: /\bG5\b/ },
  { label: 'code snippet "if(capability)"', pattern: /if\s*\(\s*capability\s*\)/i },
  { label: 'legacy host label "DSH harness"', pattern: /DSH\s*harness/i },
  { label: 'internal abbreviation "same cwd"', pattern: /\bsame cwd\b/i },
  { label: 'internal method name "wf.snapshot"', pattern: /\bwf\.snapshot\b/ },
  { label: 'internal method name "wf.chain"', pattern: /\bwf\.chain\b/ },
  { label: 'internal endpoint token "write-debug-switch"', pattern: /write-debug-switch/ },
  { label: 'internal call name "host.call unavailable"', pattern: /host\.call unavailable/i },
  { label: 'all-caps machine word "ISSUE"', pattern: /\bISSUEs?\b|\bISSUE\(s\)/ },
  { label: 'extra space in "Link # "', pattern: /Link #\s+\{/ },
]

describe('R14 文案、术语表与配置归属卫生', () => {
  it('config/copy/*.yaml 通过共享校验且中英文键完全对齐', () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const problems = validateCopyConfig(config, timeValues)
    assert.deepEqual(problems, [], 'validateCopyConfig 应零报错')

    const langIds = Object.keys(config.languages.languages)
    assert.ok(langIds.includes('zh') && langIds.includes('en'), '语言清单应包含 zh 与 en')

    const seenKeys = new Map<string, string>()
    for (const family of config.families) {
      const refKeys = Object.keys(family.texts[langIds[0]] ?? {}).sort()
      assert.ok(refKeys.length > 0, `词族 ${family.family} 不得为空`)
      for (const key of refKeys) {
        assert.equal(seenKeys.has(key), false, `发现跨族重复键: ${key} (${seenKeys.get(key)} vs ${family.family})`)
        seenKeys.set(key, family.family)
      }
      for (const lang of langIds) {
        const table = family.texts[lang]
        assert.ok(table, `词族 ${family.family} 缺少语言段 ${lang}`)
        assert.deepEqual(Object.keys(table).sort(), refKeys, `词族 ${family.family} 的 ${lang} 段键集合与 ${langIds[0]} 不一致`)
      }
    }
  })

  it('同键各语言占位符对称且无单侧空文案', () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const langIds = Object.keys(config.languages.languages)
    const refLang = langIds[0]

    for (const family of config.families) {
      const refTable = family.texts[refLang] ?? {}
      for (const key of Object.keys(refTable)) {
        const refText = resolveTimeTokens(refTable[key], timeValues).text
        const refPlaceholders = collectPlaceholderNames(refText).slice().sort()
        const emptyLangs: string[] = []

        for (const lang of langIds) {
          const text = resolveTimeTokens(family.texts[lang][key], timeValues).text
          const placeholders = collectPlaceholderNames(text).slice().sort()
          assert.deepEqual(placeholders, refPlaceholders, `${family.family}/${key} 在 ${lang} 的占位符与 ${refLang} 不对称`)
          if (text.trim().length === 0) emptyLangs.push(lang)
        }
        assert.ok(
          emptyLangs.length === 0 || emptyLangs.length === langIds.length,
          `${family.family}/${key} 存在单侧空文案（空于: ${emptyLangs.join(', ')}）`,
        )
      }
    }
  })

  it('面向用户的中英文文案不含术语表禁用词、内部缩写或晦涩机器词', () => {
    const config = readCopyConfig(REPO_ROOT)
    const violations: string[] = []

    for (const family of config.families) {
      for (const [key, text] of Object.entries(family.texts.zh ?? {})) {
        for (const rule of FORBIDDEN_ZH_PATTERNS) {
          if (rule.pattern.test(text)) {
            violations.push(`[${family.family}/zh] ${key} 命中${rule.label}: ${text}`)
          }
        }
      }
      for (const [key, text] of Object.entries(family.texts.en ?? {})) {
        for (const rule of FORBIDDEN_EN_PATTERNS) {
          if (rule.pattern.test(text)) {
            violations.push(`[${family.family}/en] ${key} 命中${rule.label}: ${text}`)
          }
        }
      }
    }

    assert.deepEqual(violations, [], '发现禁用内部缩写或机器词:\n' + violations.join('\n'))
  })

  it('生成的 src/web/generated/locale-data.ts 与 config/copy/*.yaml 逐键逐值完全一致', async () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const langIds = Object.keys(config.languages.languages)
    const generatedAbs = path.join(REPO_ROOT, WEB_LOCALE_DATA_REL)

    assert.equal(fs.existsSync(generatedAbs), true, `${WEB_LOCALE_DATA_REL} 应已由生成器产出`)
    const generatedText = fs.readFileSync(generatedAbs, 'utf8')
    assert.equal(generatedText.includes('{{'), false, '生成物不得残留未替换的 {{时间参数}} 占位符')

    const mod = (await import(pathToFileURL(generatedAbs).href)) as {
      LOCALE_LANGS?: ReadonlyArray<string>
      LOCALE_COPY?: Readonly<Record<string, Readonly<Record<string, string>>>>
    }
    assert.deepEqual([...(mod.LOCALE_LANGS ?? [])].sort(), langIds.slice().sort(), 'LOCALE_LANGS 应与 config/languages.yaml 一致')

    for (const lang of langIds) {
      const expected: Record<string, string> = {}
      for (const family of config.families) {
        for (const [key, raw] of Object.entries(family.texts[lang] ?? {})) {
          expected[key] = resolveTimeTokens(raw, timeValues).text
        }
      }
      const actual = mod.LOCALE_COPY?.[lang] ?? {}
      assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `LOCALE_COPY.${lang} 键集合应与 YAML 并集一致`)
      for (const key of Object.keys(expected)) {
        assert.equal(actual[key], expected[key], `LOCALE_COPY.${lang}[${key}] 与 YAML 不一致`)
      }
    }
  })

  it('spec 七节术语与 GLOSSARY 对齐且技能描述均达到可读长度', () => {
    const config = readCopyConfig(REPO_ROOT)
    const specZh = config.families.find((f) => f.family === 'spec')?.texts.zh ?? {}
    assert.equal(specZh['spec.section.problem'], '问题陈述')
    assert.equal(specZh['spec.section.solution'], '解决方案')
    assert.equal(specZh['spec.section.userStories'], '用户故事')
    assert.equal(specZh['spec.section.implDecisions'], '实现决策')
    assert.equal(specZh['spec.section.testDecisions'], '测试决策')
    assert.equal(specZh['spec.section.outOfScope'], '不在范围内')
    assert.equal(specZh['spec.section.notes'], '补充说明')

    const skillDesc = config.families.find((f) => f.family === 'skilldesc')
    assert.ok(skillDesc, 'skilldesc 词族必须存在')
    for (const lang of Object.keys(config.languages.languages)) {
      for (const [key, text] of Object.entries(skillDesc.texts[lang] ?? {})) {
        assert.ok(text.trim().length >= 8, `${lang}/${key} 长度不足 8 字符: ${text}`)
      }
    }
  })

  it('src/web/shell/i18n.ts 仅从生成物读取文案且不写死语种等值分支', () => {
    const i18nSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/web/shell/i18n.ts'), 'utf8')
    const stripped = i18nSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
    assert.ok(stripped.includes('../generated/locale-data.js'), 'i18n.ts 应静态导入 locale-data.js')
    assert.ok(stripped.includes('LANG_CONFIG'), 'i18n.ts 应使用 LANG_CONFIG 驱动回退链')
    assert.equal(
      /(?:locale|lang)\s*(?:===|!==|==|!=)\s*['"](?:zh|en)['"]|['"](?:zh|en)['"]\s*(?:===|!==|==|!=)\s*(?:locale|lang)/.test(stripped),
      false,
      'i18n.ts 不得写死语种等值分支',
    )
  })
})
