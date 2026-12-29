/**
 * tests/s04-copy-keys-and-glossary.test.mts
 *
 * 第二期 Wave A S04（品牌守护者）门禁：
 *   1. 验证 config/copy/ 中 Wave B–C 预置的 11 条双语文案键已按语义词族归位、存在且占位符契约精确；
 *   2. 验证全仓 config/copy/*.yaml 通过共享校验、各语言键数与占位符完全对称；
 *   3. 验证新增与既有文案符合 GLOSSARY.md 口径、无裸内部缩写泄露；
 *   4. 验证生成物 src/web/generated/locale-data.ts 与源 YAML 逐字一致，并包含全部新增键。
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

interface WaveBCKeyContract {
  readonly family: string
  readonly key: string
  readonly placeholders: ReadonlyArray<string>
}

const WAVE_BC_KEYS: ReadonlyArray<WaveBCKeyContract> = [
  { family: 'flow', key: 'detail.labelRemoveAria', placeholders: ['name'] },
  { family: 'flow', key: 'board.shortcutHint', placeholders: [] },
  { family: 'flow', key: 'board.activeFilterSummary', placeholders: ['shown', 'total'] },
  { family: 'flow', key: 'map.stageProgressAria', placeholders: [] },
  { family: 'panel', key: 'checks.copyFullReport', placeholders: [] },
  { family: 'panel', key: 'checks.copyFullReportOk', placeholders: [] },
  { family: 'panel', key: 'checks.healthSummaryAria', placeholders: [] },
  { family: 'word', key: 'logs.healthSummaryTitle', placeholders: [] },
  { family: 'word', key: 'logs.healthClean', placeholders: [] },
  { family: 'word', key: 'logs.healthWarnCount', placeholders: ['count'] },
  { family: 'word', key: 'skills.matchCount', placeholders: ['count'] },
]

/** 面向用户的词条中不允许泄露的内部缩写、旧称或裸机器词。 */
const BARE_INTERNAL_LEAK_PATTERNS: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  { label: '内部宿主方法名 wf.snapshot', pattern: /\bwf\.snapshot\b/ },
  { label: '内部宿主方法名 wf.chain', pattern: /\bwf\.chain\b/ },
  { label: '内部代号 G5', pattern: /\bG5\b/ },
  { label: '内部组件名 ListTab', pattern: /\bListTab\b/ },
  { label: '旧宿主称谓 DSH harness', pattern: /DSH\s*harness/i },
  { label: '内部缩写 cwd 简写', pattern: /(?:同\s*cwd|same\s+cwd)\b/i },
  { label: '全大写机器词 ISSUE', pattern: /\bISSUEs?\b/ },
  { label: '禁用旧称「电话」', pattern: /电话/ },
  { label: '过期内部简称「三缓存」', pattern: /三缓存/ },
  { label: '内部工程词「接真」', pattern: /接真/ },
  { label: '晦涩工程简写「不落地」', pattern: /不落地/ },
]

describe('S04 Wave B–C 双语文案键与术语表一致性', () => {
  it('11 条 Wave B–C 键按语义词族存在且占位符契约精确', () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const langIds = Object.keys(config.languages.languages)

    for (const spec of WAVE_BC_KEYS) {
      const family = config.families.find((f) => f.family === spec.family)
      assert.ok(family, `应存在词族 config/copy/${spec.family}.yaml`)

      const expectedPlaceholders = spec.placeholders.slice().sort()
      for (const lang of langIds) {
        const raw = family.texts[lang]?.[spec.key]
        assert.equal(typeof raw, 'string', `${spec.family}/${lang} 应定义 ${spec.key}`)
        assert.ok(raw.trim().length > 0, `${spec.family}/${lang}/${spec.key} 不得为空文案`)
        const resolved = resolveTimeTokens(raw, timeValues).text
        const actualPlaceholders = collectPlaceholderNames(resolved).slice().sort()
        assert.deepEqual(
          actualPlaceholders,
          expectedPlaceholders,
          `${spec.family}/${lang}/${spec.key} 占位符应为 [${expectedPlaceholders.join(', ')}]`,
        )
      }
    }
  })

  it('config/copy/ 全量双语键数、占位符严格对称且校验器零报错', () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    assert.deepEqual(validateCopyConfig(config, timeValues), [], 'validateCopyConfig 应零报错')

    const langIds = Object.keys(config.languages.languages)
    assert.ok(langIds.includes('zh') && langIds.includes('en'), '语言清单应包含 zh 与 en')

    const counts = langIds.map((lang) =>
      config.families.reduce((sum, family) => sum + Object.keys(family.texts[lang] ?? {}).length, 0),
    )
    assert.equal(new Set(counts).size, 1, `各语言词条总数应完全相等：${langIds.map((l, i) => `${l}=${counts[i]}`).join(', ')}`)

    const refLang = langIds[0]
    for (const family of config.families) {
      const refTable = family.texts[refLang] ?? {}
      const refKeys = Object.keys(refTable).sort()
      for (const lang of langIds) {
        const table = family.texts[lang] ?? {}
        assert.deepEqual(Object.keys(table).sort(), refKeys, `${family.family}/${lang} 键集合应与 ${refLang} 一致`)
        for (const key of refKeys) {
          const refPh = collectPlaceholderNames(resolveTimeTokens(refTable[key], timeValues).text).slice().sort()
          const curPh = collectPlaceholderNames(resolveTimeTokens(table[key], timeValues).text).slice().sort()
          assert.deepEqual(curPh, refPh, `${family.family}/${key} 在 ${lang} 与 ${refLang} 的占位符不对称`)
        }
      }
    }
  })

  it('无裸内部缩写泄露，且新增键用语符合 GLOSSARY.md', () => {
    const config = readCopyConfig(REPO_ROOT)
    const violations: string[] = []

    for (const family of config.families) {
      for (const [lang, table] of Object.entries(family.texts)) {
        for (const [key, value] of Object.entries(table)) {
          for (const rule of BARE_INTERNAL_LEAK_PATTERNS) {
            if (rule.pattern.test(value)) {
              violations.push(`[${family.family}/${lang}] ${key} 命中「${rule.label}」: ${value}`)
            }
          }
        }
      }
    }
    assert.deepEqual(violations, [], '发现裸内部缩写或禁用词泄露:\n' + violations.join('\n'))

    const flowZh = config.families.find((f) => f.family === 'flow')?.texts.zh ?? {}
    const panelZh = config.families.find((f) => f.family === 'panel')?.texts.zh ?? {}
    const wordZh = config.families.find((f) => f.family === 'word')?.texts.zh ?? {}

    assert.equal(flowZh['detail.labelRemoveAria'], '移除标签 {name}')
    assert.ok(flowZh['map.stageProgressAria']?.includes('探索地图'), '地图进度条无障碍说明应使用术语「探索地图」')
    assert.equal(panelZh['checks.copyFullReport'], '复制完整诊断摘要')
    assert.equal(panelZh['checks.copyFullReportOk'], '已复制完整诊断摘要')
    assert.ok(wordZh['logs.healthSummaryTitle']?.includes('日志'), '日志健康标题应使用术语「日志」')
    assert.ok(
      wordZh['logs.healthClean']?.includes('错误') && wordZh['logs.healthClean']?.includes('告警'),
      '日志健康文案应使用术语表级别名「错误」「告警」',
    )
    assert.ok(
      wordZh['logs.healthWarnCount']?.includes('错误') && wordZh['logs.healthWarnCount']?.includes('告警'),
      '日志告警计数文案应使用术语表级别名「错误」「告警」',
    )
  })

  it('生成物 src/web/generated/locale-data.ts 与源 YAML 逐字一致且含全部新增键', async () => {
    const config = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    const generatedAbs = path.join(REPO_ROOT, WEB_LOCALE_DATA_REL)

    assert.equal(fs.existsSync(generatedAbs), true, `${WEB_LOCALE_DATA_REL} 必须存在`)
    const actualSource = fs.readFileSync(generatedAbs, 'utf8')
    const expectedSource = renderWebLocaleData(config, timeValues) + '\n'
    assert.equal(actualSource, expectedSource, `${WEB_LOCALE_DATA_REL} 与 config/copy/*.yaml 渲染结果应逐字一致`)

    const mod = (await import(pathToFileURL(generatedAbs).href)) as {
      LOCALE_COPY?: Readonly<Record<string, Readonly<Record<string, string>>>>
    }
    for (const spec of WAVE_BC_KEYS) {
      for (const lang of Object.keys(config.languages.languages)) {
        const expected = resolveTimeTokens(
          config.families.find((f) => f.family === spec.family)!.texts[lang][spec.key],
          timeValues,
        ).text
        assert.equal(mod.LOCALE_COPY?.[lang]?.[spec.key], expected, `LOCALE_COPY.${lang}[${spec.key}] 应与 YAML 一致`)
      }
    }
  })
})
