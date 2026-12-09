#!/usr/bin/env node
// scripts/generate-prompt-config.mts —— 提示词 YAML 配置的生成器（#1292 立）。
//
// 读 config/prompts/ 下的五份模板族 YAML（三处片段按注入时机住在对应族里）、一份公共小节 YAML
// （shared-sections.yaml：模板里的 {{shared:<id>}} 读的时候就展开成完整正文，小节里再嵌小节也逐层展开）与 config/languages.yaml，
// 由 scripts/lib/prompt-config.mts 校验、对得上 PROMPT_TEMPLATE_IDS / PROMPT_FRAGMENT_IDS / PROMPT_SHARED_SECTION_IDS 之后，
// 写成 src/client/kernel/prompt-data.ts —— 这份生成物不入库，构建时现场生成。
//
// 行为与 scripts/generate-time-config.mts 完全同款（见 docs/adr/20261016-time-config-yaml.md §2.2）。
// 区别只是这里产出的不是数字常量而是字符串文本与一份对象表 —— 但产物规则一致：
//   · 改 YAML 忘了跑生成器：typecheck 跑 --check 当场判红并提示跑一次
//   · 全新检出、还没跑过生成器：现场生成一次再判过，不让 typecheck 在新机器上永远先红一次
//
// 产物怎么进客户端闭包：这份 prompt-data.ts 由 scripts/build.mts 登记成内核模块 promptData，
//   在 src/client/index.ts 的 kernel:promptData 标记处（排在 kernel:prompts 之前）拼进去。
//   拼接机制吃的是 JavaScript 文本：构建先转译（esbuild）再剥行首 export，所以本文件里的
//   `export const` / `export type` / `export interface` 都会按各自该有的样子进闭包。
//
// 产物里为什么没有 use 字段：use 是「这条模板什么时候用」的一句人话，只给读代码的人看，
//   不是要发给用户看的文案。#1290 的验收明说「use 不出现在客户端产物」，所以 use 只留在
//   config/prompts/ 的 YAML 里，生成物不写它 —— 门禁要判 use 的文本时读 YAML 那一份。
//
// 用法（在仓库根目录）：
//   node scripts/generate-prompt-config.mts            按 YAML 重写 prompt-data.ts
//   node scripts/generate-prompt-config.mts --check   只比对，不写文件；
//       对不上时退出码 1（package.json 的 typecheck 脚本靠它看门）

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import url from 'node:url'
import {
  PROMPT_DATA_REL,
  WEB_PROMPT_DATA_REL,
  readPromptConfig,
  validatePromptData,
  renderPromptData,
  renderWebPromptData,
} from './lib/prompt-config.mts'

const ROOT: string = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..')
const LEGACY_OUT_PATH: string = path.join(ROOT, PROMPT_DATA_REL)
const WEB_OUT_PATH: string = path.join(ROOT, WEB_PROMPT_DATA_REL)

interface GeneratedTarget {
  readonly rel: string
  readonly abs: string
  readonly text: string
}

/**
 * 读 YAML → 校验 → 渲染成双轨生成物文本（旧闭包路径 + 原生前端 ESM 路径）。
 *
 * 产物满足两条：
 *   1. 生成的键联合类型 = PROMPT_TEMPLATE_IDS 的 id 联合 → 增 / 删模板遗漏时编译期就红
 *   2. 校验过（生成前再跑一遍 validatePromptData） → 缺 zh/en / 占位符声明不一致都当场红
 */
function renderTargets(): GeneratedTarget[] {
  const data = readPromptConfig(ROOT)
  const errors = validatePromptData(data)
  if (errors.length) {
    throw new Error('YAML 校验失败（生成前必须修好）：\n  ' + errors.join('\n  '))
  }
  return [
    { rel: PROMPT_DATA_REL, abs: LEGACY_OUT_PATH, text: renderPromptData(data) + '\n' },
    { rel: WEB_PROMPT_DATA_REL, abs: WEB_OUT_PATH, text: renderWebPromptData(data) + '\n' },
  ]
}

/**
 * 主流程：--check 同时校验新旧两处生成物；任一漂移即退出码 1（package.json 的 typecheck 脚本靠它看门）。
 *
 * 全新检出（任一生成物不在库里）时 --check 会先现场生成缺失项再判过 —— 与 generate-time-config.mts 同款，
 * 不让 typecheck 在新机器上永远先红一次。
 */
function main(): void {
  const checkOnly: boolean = process.argv.includes('--check')
  let targets: GeneratedTarget[]
  try {
    targets = renderTargets()
  } catch (err) {
    console.log('FAIL ' + (err instanceof Error ? err.message : String(err)))
    process.exit(1)
  }
  if (checkOnly) {
    const drifted: string[] = []
    const missing: GeneratedTarget[] = []
    for (const t of targets) {
      let current: string | null = null
      try {
        current = readFileSync(t.abs, 'utf8')
      } catch {
        current = null
      }
      if (current === null) {
        missing.push(t)
      } else if (current !== t.text) {
        drifted.push(t.rel)
      }
    }
    if (drifted.length > 0) {
      console.log('FAIL 生成源码与 config/ 下的 YAML 对不上（' + drifted.join('、') + '）：请先跑生成器 —— node scripts/generate-prompt-config.mts（重算后再提交）')
      process.exit(1)
    }
    if (missing.length > 0) {
      for (const t of missing) {
        mkdirSync(path.dirname(t.abs), { recursive: true })
        writeFileSync(t.abs, t.text)
      }
      console.log('PASS 生成源码不在，已按 config/ 下的 YAML 现场生成（' + missing.map((t) => t.rel).join('、') + '）')
      return
    }
    console.log('PASS 生成源码与 config/ 下的 YAML 一致（' + targets.map((t) => t.rel).join('、') + '）')
    return
  }
  for (const t of targets) {
    mkdirSync(path.dirname(t.abs), { recursive: true })
    writeFileSync(t.abs, t.text)
  }
  console.log('已按 config/ 下的 YAML 写出 ' + targets.map((t) => t.rel).join(' 与 '))
}

main()
