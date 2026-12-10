// verify-1463-env-counts-pending.ts — #1463 环境计数与黄条口径一致：pending 计入分母，不计入分子
// 阶段四单核适配：直接在 Sidecar ChecksSkillsService（/api/v1/checks.list）与 Web classifyStepTone/normalizeCheckItems 上验证。
// 用法: node --import ./scripts/ts-hook.mts tests/verify-1463-env-counts-pending.ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { createChecksSkillsService } from '../src/server/services/checks-skills-service.js'
import { classifyStepTone, normalizeCheckItems } from '../src/web/features/checks/checks-model.js'

let failed = false
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log('  PASS ' + msg)
  else {
    failed = true
    console.log('  FAIL ' + msg)
  }
}

const mkSteps = (authedStatus: string) => ([
  { id: 'tracker:initialized', status: 'done' },
  { id: 'env:home', status: 'done' },
  { id: 'env:node', status: 'done' },
  { id: 'gh:installed', status: 'done' },
  { id: 'gh:authed', status: authedStatus },
  { id: 'gh:remote', status: 'done' },
  { id: 'gh:access', status: 'done' },
  { id: 'skill:core', status: 'done' },
  { id: 'docs:ok', status: 'done' },
])

async function main() {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-1463-'))
  try {
    let steps = mkSteps('pending')
    const svc = createChecksSkillsService({
      registry: { resolveWorkspace: async () => wsDir },
      checks: {
        handleChain: async () => ({
          ok: true,
          backendId: 'github',
          fullSnapshot: { steps },
        }),
      },
    } as any)

    console.log('== 1. 1463 形状：8 done + 1 pending → Sidecar checks.list 必须回 passed=8 / total=9（不许报 8/8） ==')
    const pendRes = await svc.listChecks({ cwd: wsDir, lang: 'zh' })
    ok(pendRes.ok === true && pendRes.data.total === 9, '分母是全部 9 步（实得 ' + (pendRes.ok ? pendRes.data.total : 'err') + '）')
    ok(pendRes.ok === true && pendRes.data.passed === 8, '分子只数 done 的 8 步（实得 ' + (pendRes.ok ? pendRes.data.passed : 'err') + '）')
    const normPend = pendRes.ok ? normalizeCheckItems(pendRes.data.items, (k) => k) : []
    ok(
      normPend.filter((s) => s.tone === 'pass').length === 8
        && normPend.filter((s) => s.tone === 'pending').length === 1,
      'Web classifyStepTone 将 1 步 pending 归入 pending 档而非 pass',
    )

    console.log('== 2. 全过 → 仍然 passed=9 / total=9 ==')
    steps = mkSteps('done')
    const doneRes = await svc.listChecks({ cwd: wsDir, lang: 'zh' })
    ok(doneRes.ok === true && doneRes.data.passed === 9 && doneRes.data.total === 9, '全过时 9/9')

    console.log('== 3. fail / current 照旧计入分母、不计入分子 ==')
    steps = mkSteps('fail')
    const failRes = await svc.listChecks({ cwd: wsDir, lang: 'zh' })
    ok(failRes.ok === true && failRes.data.passed === 8 && failRes.data.total === 9, 'fail 版 8/9')
    ok(classifyStepTone('fail') === 'fail' && classifyStepTone('current') === 'fail' && classifyStepTone('pending') === 'pending', 'fail/current -> fail, pending -> pending')

    console.log('== 4. 空步骤 → 0/0，旧客户端 probe-chain-subscription 已清除 ==')
    steps = []
    const emptyRes = await svc.listChecks({ cwd: wsDir, lang: 'zh' })
    ok(emptyRes.ok === true && emptyRes.data.passed === 0 && emptyRes.data.total === 0, '空步骤时 0/0')
    ok(!existsSync(path.join(process.cwd(), 'src', 'refresh', 'rooms', 'client')), '旧 src/refresh/rooms/client 已物理退役')
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }

  console.log(failed ? '\n存在失败' : '\n全部通过（1463 pending 计数口径一致）')
  process.exit(failed ? 1 : 0)
}

main()
