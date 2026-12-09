// tests/phase3-t1-map-skills-backend.test.mts —— 阶段三波次一 #01 后端地图投影与双语技能路径契约端到端测试。
// 覆盖：
// 1. tickets.mapDetail 的 projection / live / auto 模式、feedMeta 契约字段、阻塞关系与 65 张子票大地图、降级兜底与路径安全拦截；
// 2. skills.readDoc 对仓库真实技能（wayfinder、ask-matt）的 en / zh / path / pathZh 读取及 skills-zh 兜底路径校验。

import * as assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'

import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { createSidecarServices } from '../src/server/services/index.js'

const REPO_ROOT = path.resolve(process.cwd())

async function initMarkdownWorkspace(wsDir: string, title: string): Promise<void> {
  await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
  await fsp.writeFile(
    path.join(wsDir, '.scratch', 'README.md'),
    `# ${title}\n\nPhase 3 backend test workspace.\n`,
    'utf8',
  )
}

function createAssemblyFacade(
  base: SidecarAssembly,
  overrides: {
    handleContainerProjection?: SidecarAssembly['snapshotOps']['handleContainerProjection']
    handleMapTickets?: SidecarAssembly['ticketOps']['handleMapTickets']
    readDoc?: SidecarAssembly['skills']['readDoc']
  },
): SidecarAssembly {
  return {
    ...base,
    snapshotOps: {
      ...base.snapshotOps,
      ...(overrides.handleContainerProjection
        ? { handleContainerProjection: overrides.handleContainerProjection }
        : {}),
    },
    ticketOps: {
      ...base.ticketOps,
      ...(overrides.handleMapTickets
        ? { handleMapTickets: overrides.handleMapTickets }
        : {}),
    },
    skills: {
      ...base.skills,
      ...(overrides.readDoc ? { readDoc: overrides.readDoc } : {}),
    },
  }
}

describe('阶段三 #01：tickets.mapDetail 投影增强与 skills.readDoc 双语路径契约', () => {
  const cleanups: Array<() => Promise<void>> = []

  after(async () => {
    for (const fn of cleanups.reverse()) {
      await fn().catch(() => {})
    }
  })

  it('tickets.mapDetail 完整覆盖 projection / live / auto、阻塞关系、65 张子票大地图、优雅降级与路径安全拦截', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t1-map-'))
    const dataDir = path.join(tempRoot, 'plugin-data')
    const homeDir = path.join(tempRoot, 'home')
    const wsDir = path.join(tempRoot, 'ws-main')
    const wsColdDir = path.join(tempRoot, 'ws-cold')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await initMarkdownWorkspace(wsDir, 'Main Test Workspace')
    await initMarkdownWorkspace(wsColdDir, 'Cold Test Workspace')

    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-phase3-test',
    })
    cleanups.push(async () => {
      await assembly.dispose()
      await fsp.rm(tempRoot, { recursive: true, force: true })
    })

    const services = createSidecarServices(assembly)

    const selMain = await services.workspace.selectBackend({ cwd: wsDir, backendId: 'markdown' })
    assert.equal(selMain.ok, true)
    const selCold = await services.workspace.selectBackend({ cwd: wsColdDir, backendId: 'markdown' })
    assert.equal(selCold.ok, true)

    // 1. 创建带多张子票与阻塞关系的探索地图（地图 A，effort = map-a）
    const mapACreated = await services.tickets.create({
      cwd: wsDir,
      kind: 'map',
      effort: 'map-a',
      title: '探索地图 A：多阶段依赖验证',
      body: '用于验证子票层级与阻塞关系',
    })
    assert.equal(mapACreated.ok, true, `mapACreated 失败: ${JSON.stringify(mapACreated)}`)
    const mapAKey = mapACreated.data.key

    const t1 = await services.tickets.create({
      cwd: wsDir,
      kind: 'map-ticket',
      effort: 'map-a',
      parentKey: mapAKey,
      title: '子票 1：底层契约定义',
      body: '子票 1 详细说明',
      label: 'wayfinder:research',
    })
    assert.equal(t1.ok, true, `t1 创建失败: ${JSON.stringify(t1)}`)

    const t2 = await services.tickets.create({
      cwd: wsDir,
      kind: 'map-ticket',
      effort: 'map-a',
      parentKey: mapAKey,
      title: '子票 2：服务端投影接口',
      body: '子票 2 详细说明',
      label: 'wayfinder:task',
      blockedBy: [t1.data.key],
    })
    assert.equal(t2.ok, true, `t2 创建失败: ${JSON.stringify(t2)}`)

    const t3 = await services.tickets.create({
      cwd: wsDir,
      kind: 'map-ticket',
      effort: 'map-a',
      parentKey: mapAKey,
      title: '子票 3：前端视图适配',
      body: '子票 3 详细说明',
      label: 'wayfinder:task',
      blockedBy: [t1.data.key],
    })
    assert.equal(t3.ok, true, `t3 创建失败: ${JSON.stringify(t3)}`)

    const t4 = await services.tickets.create({
      cwd: wsDir,
      kind: 'map-ticket',
      effort: 'map-a',
      parentKey: mapAKey,
      title: '子票 4：联调验收',
      body: '子票 4 详细说明',
      label: 'wayfinder:task',
      blockedBy: [t2.data.key, t3.data.key],
    })
    assert.equal(t4.ok, true, `t4 创建失败: ${JSON.stringify(t4)}`)

    // 2. 创建含 65 张子票的大地图（地图 B，effort = map-b）
    const mapBCreated = await services.tickets.create({
      cwd: wsDir,
      kind: 'map',
      effort: 'map-b',
      title: '探索地图 B：65 张子票大地图压力测试',
      body: '用于验证大地图分页与投影处理',
    })
    assert.equal(mapBCreated.ok, true)
    const mapBKey = mapBCreated.data.key

    const batchKeys: string[] = []
    for (let i = 1; i <= 65; i += 1) {
      const blockedBy = i > 1 && i % 10 === 0 ? [batchKeys[i - 2]] : undefined
      const created = await services.tickets.create({
        cwd: wsDir,
        kind: 'map-ticket',
        effort: 'map-b',
        parentKey: mapBKey,
        title: `大地图子票 #${String(i).padStart(2, '0')}`,
        body: `大地图子票 #${i} 正文`,
        label: 'wayfinder:task',
        ...(blockedBy ? { blockedBy } : {}),
      })
      assert.equal(created.ok, true)
      batchKeys.push(created.data.key)
    }

    // 3. 触发一次快照构建与落库，确保本地 SQLite 容器投影就绪
    const snapReady = await assembly.snapshotOps.handleSnapshot({ cwd: wsDir }) as { ok?: boolean }
    assert.equal(snapReady.ok, true)

    // 验证地图 A 的 live 模式与阻塞关系
    const liveMapA = await services.tickets.mapDetail({
      cwd: wsDir,
      key: mapAKey,
      effort: 'map-a',
      mode: 'live',
    })
    assert.equal(liveMapA.ok, true)
    assert.equal(liveMapA.data.children.length, 4)
    assert.equal(liveMapA.data.feedMeta?.source, 'live')
    assert.equal(liveMapA.data.feedMeta?.partial, false)
    assert.equal(liveMapA.data.feedMeta?.truncated, false)
    assert.equal(liveMapA.data.feedMeta?.totalCount, 4)
    assert.equal(liveMapA.data.feedMeta?.loadedCount, 4)
    assert.ok(typeof liveMapA.data.feedMeta?.fetchedAt === 'number')
    assert.ok(liveMapA.data.feedMeta?.stats && typeof liveMapA.data.feedMeta.stats === 'object')

    const childT4 = liveMapA.data.children.find((item) => String(item.key) === t4.data.key)
    assert.ok(childT4, '应能在地图 A 子票中找到子票 4')
    const t4BlockedBy = Array.isArray(childT4.blockedBy) ? childT4.blockedBy.map(String) : []
    assert.ok(t4BlockedBy.includes(t2.data.key) && t4BlockedBy.includes(t3.data.key))

    // 验证 65 张子票大地图 B 的 live 模式
    const liveMapB = await services.tickets.mapDetail({
      cwd: wsDir,
      key: mapBKey,
      effort: 'map-b',
      mode: 'live',
    })
    assert.equal(liveMapB.ok, true)
    assert.equal(liveMapB.data.children.length, 65)
    assert.equal(liveMapB.data.feedMeta?.source, 'live')
    assert.equal(liveMapB.data.feedMeta?.totalCount, 65)
    assert.equal(liveMapB.data.feedMeta?.loadedCount, 65)
    assert.equal(liveMapB.data.feedMeta?.partial, false)
    assert.equal(liveMapB.data.feedMeta?.truncated, false)

    // 4. 验证 mode === 'projection'：命中本地投影时直接返回，绝不调用 handleMapTickets
    let mapTicketsCallCount = 0
    const spyServices = createSidecarServices(
      createAssemblyFacade(assembly, {
        handleMapTickets: async (args) => {
          mapTicketsCallCount += 1
          return assembly.ticketOps.handleMapTickets(args)
        },
      }),
    )

    const projMapB = await spyServices.tickets.mapDetail({
      cwd: wsDir,
      key: mapBKey,
      effort: 'map-b',
      mode: 'projection',
    })
    assert.equal(projMapB.ok, true)
    assert.equal(mapTicketsCallCount, 0, 'projection 命中时不得触发实时 handleMapTickets')
    assert.equal(projMapB.data.children.length, 65)
    assert.equal(projMapB.data.feedMeta?.source, 'projection')
    assert.equal(projMapB.data.feedMeta?.partial, false)
    assert.equal(projMapB.data.feedMeta?.totalCount, 65)
    assert.equal(projMapB.data.feedMeta?.loadedCount, 65)

    // 5. 验证默认（缺省 mode，等价于 auto）模式：走 live 并返回合法 feedMeta
    const autoDefaultMapB = await spyServices.tickets.mapDetail({
      cwd: wsDir,
      key: mapBKey,
      effort: 'map-b',
    })
    assert.equal(autoDefaultMapB.ok, true)
    assert.equal(mapTicketsCallCount, 1)
    assert.equal(autoDefaultMapB.data.children.length, 65)
    assert.equal(autoDefaultMapB.data.feedMeta?.source, 'live')

    // 6. 验证 mode === 'auto' 降级场景：实时调用失败而先前投影命中 -> 优雅降级返回投影结果并标 partial=true
    const degradedServices = createSidecarServices(
      createAssemblyFacade(assembly, {
        handleMapTickets: async () => ({
          ok: false,
          error: { kind: 'network', message: 'simulated-remote-timeout' },
        }),
      }),
    )
    const degradedMapB = await degradedServices.tickets.mapDetail({
      cwd: wsDir,
      key: mapBKey,
      effort: 'map-b',
      mode: 'auto',
    })
    assert.equal(degradedMapB.ok, true)
    assert.equal(degradedMapB.data.children.length, 65)
    assert.equal(degradedMapB.data.feedMeta?.source, 'projection')
    assert.equal(degradedMapB.data.feedMeta?.partial, true)
    assert.equal(degradedMapB.data.feedMeta?.stale, true)
    assert.ok(
      typeof degradedMapB.data.feedMeta?.reason === 'string' && degradedMapB.data.feedMeta.reason.length > 0,
      '降级返回必须携带 reason 说明',
    )

    // 7. 验证投影与实时均失败时，回落 handleSnapshot 兜底（source === 'snapshot-fallback'）
    const coldMap = await services.tickets.create({
      cwd: wsColdDir,
      kind: 'map',
      effort: 'cold-map',
      title: '冷工作区地图',
      body: '冷工作区地图正文',
    })
    assert.equal(coldMap.ok, true)
    const coldChild = await services.tickets.create({
      cwd: wsColdDir,
      kind: 'map-ticket',
      effort: 'cold-map',
      parentKey: coldMap.data.key,
      title: '冷工作区子票',
      body: '冷工作区子票正文',
      label: 'wayfinder:task',
    })
    assert.equal(coldChild.ok, true)

    const fallbackServices = createSidecarServices(
      createAssemblyFacade(assembly, {
        handleContainerProjection: async () => ({
          ok: false,
          failKind: 'library',
          reason: 'container-not-in-library',
        }),
        handleMapTickets: async () => ({
          ok: false,
          error: { kind: 'unsupported', message: 'simulated-unsupported' },
        }),
      }),
    )
    const fallbackRes = await fallbackServices.tickets.mapDetail({
      cwd: wsColdDir,
      key: coldMap.data.key,
      effort: 'cold-map',
      mode: 'auto',
    })
    assert.equal(fallbackRes.ok, true)
    assert.equal(fallbackRes.data.feedMeta?.source, 'snapshot-fallback')
    assert.equal(fallbackRes.data.feedMeta?.partial, true)
    assert.equal(fallbackRes.data.children.length, 1, `fallbackRes=${JSON.stringify(fallbackRes)}`)

    // 8. 验证非法规避路径与非法 mode 拦截
    const invalidInputs = [
      { cwd: wsDir, key: '../escape' },
      { cwd: wsDir, key: 'dir/sub' },
      { cwd: wsDir, key: mapAKey, effort: '../bad-effort' },
      { cwd: wsDir, key: mapAKey, feature: 'a\\b' },
      { cwd: 'relative/path', key: mapAKey },
      { cwd: `${wsDir}${path.sep}..${path.sep}ws-main`, key: mapAKey },
      { cwd: wsDir, key: mapAKey, mode: 'unknown-mode' as 'auto' },
    ]
    for (const badReq of invalidInputs) {
      const badRes = await services.tickets.mapDetail(badReq)
      assert.equal(badRes.ok, false)
      assert.equal(badRes.error.code, 'invalid_input')
    }
  })

  it('skills.readDoc 正确读取仓库真实双语技能（wayfinder / ask-matt）与 pathZh，且拦截非法路径片段', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t1-skills-'))
    const dataDir = path.join(tempRoot, 'plugin-data')
    const homeDir = path.join(tempRoot, 'home')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })

    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-phase3-test',
    })
    cleanups.push(async () => {
      await assembly.dispose()
      await fsp.rm(tempRoot, { recursive: true, force: true })
    })

    const services = createSidecarServices(assembly)

    // 1. 验证仓库真实双语技能 wayfinder 与 ask-matt
    for (const skillName of ['wayfinder', 'ask-matt']) {
      const expectedZhPath = path.join(REPO_ROOT, 'skills-zh', skillName, 'SKILL.md')
      const expectedEnPath = path.join(REPO_ROOT, 'skills', skillName, 'SKILL.md')

      const bothRes = await services.checksSkills.readSkillDoc({
        skillName,
        lang: 'both',
      })
      assert.equal(bothRes.ok, true)
      assert.equal(bothRes.data.skillName, skillName)
      assert.ok(typeof bothRes.data.en === 'string' && bothRes.data.en.trim().length > 0)
      assert.ok(typeof bothRes.data.zh === 'string' && bothRes.data.zh.trim().length > 0)
      assert.ok(typeof bothRes.data.path === 'string' && bothRes.data.path.trim().length > 0)
      assert.ok(typeof bothRes.data.pathZh === 'string' && bothRes.data.pathZh.trim().length > 0)

      assert.equal(path.resolve(bothRes.data.path!), path.resolve(expectedEnPath))
      assert.equal(path.resolve(bothRes.data.pathZh!), path.resolve(expectedZhPath))
      const zhStat = await fsp.stat(bothRes.data.pathZh!)
      assert.equal(zhStat.isFile(), true)

      const zhOnlyRes = await services.checksSkills.readSkillDoc({
        skillName,
        lang: 'zh',
      })
      assert.equal(zhOnlyRes.ok, true)
      assert.ok(typeof zhOnlyRes.data.zh === 'string' && zhOnlyRes.data.zh.trim().length > 0)
      assert.equal(path.resolve(zhOnlyRes.data.pathZh!), path.resolve(expectedZhPath))

      const enOnlyRes = await services.checksSkills.readSkillDoc({
        skillName,
        lang: 'en',
      })
      assert.equal(enOnlyRes.ok, true)
      assert.ok(typeof enOnlyRes.data.en === 'string' && enOnlyRes.data.en.trim().length > 0)
      assert.equal(enOnlyRes.data.zh, undefined)
      assert.equal(enOnlyRes.data.pathZh, undefined)
    }

    // 2. 验证 docRes 未返回 pathZh 但返回了 mdZh 时，服务层自动从 pluginRoot/skills-zh 补齐并校验 pathZh
    const fallbackZhServices = createSidecarServices(
      createAssemblyFacade(assembly, {
        readDoc: async (args) => {
          const real = await assembly.skills.readDoc(args)
          return {
            ...real,
            pathZh: undefined,
          }
        },
      }),
    )
    const fallbackZhRes = await fallbackZhServices.checksSkills.readSkillDoc({
      skillName: 'wayfinder',
      lang: 'both',
    })
    assert.equal(fallbackZhRes.ok, true)
    assert.equal(
      path.resolve(fallbackZhRes.data.pathZh!),
      path.resolve(path.join(REPO_ROOT, 'skills-zh', 'wayfinder', 'SKILL.md')),
    )

    // 3. 验证非法 skillName 拦截
    for (const badSkill of ['../escape', 'way/finder', '.hidden', 'way.finder', '']) {
      const badRes = await services.checksSkills.readSkillDoc({ skillName: badSkill })
      assert.equal(badRes.ok, false)
      assert.equal(badRes.error.code, 'invalid_input')
    }
  })
})
