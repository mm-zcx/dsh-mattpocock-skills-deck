/**
 * src/server/ports/fs-port.ts —— 基于 Node 24 `node:fs/promises` 的原生文件系统端口实现
 *
 * 约定：
 *   1. `writeText`、`appendText` 与 `rename` 自动创建缺失的父目录，消除调用方散落的重复 `mkdir` 样板；
 *   2. 兼容字符串路径与旧契约目标包装对象（`{ path | target | filePath }`），便于阶段一平滑去壳；
 *   3. 不在此处施加业务级目录越界策略（例如本地 Markdown 房的工作区根护栏留在房间写路径内显式校验）。
 */

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import type { FsDirEntry, FsPathTarget, FsPort, FsStat } from './types.js'

function unwrapPath(target: FsPathTarget): string {
  if (typeof target === 'string') return target
  if (target && typeof target === 'object') {
    if (typeof target.path === 'string') return target.path
    if (typeof target.target === 'string') return target.target
    if (typeof target.filePath === 'string') return target.filePath
  }
  return ''
}

function toFsStat(st: {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
  size: number
  mtimeMs: number
}, treatSymlink: boolean): FsStat {
  const kind: FsStat['kind'] = treatSymlink && st.isSymbolicLink()
    ? 'symlink'
    : st.isDirectory()
      ? 'directory'
      : st.isFile()
        ? 'file'
        : 'other'
  return {
    isFile: () => st.isFile(),
    isDirectory: () => st.isDirectory(),
    isSymbolicLink: () => st.isSymbolicLink(),
    size: st.size,
    mtimeMs: st.mtimeMs,
    kind,
  }
}

/** 创建基于 Node 24 的原生文件系统端口实例。 */
export function createFsPort(): FsPort {
  return {
    resolve(target: FsPathTarget, optsOrRel?: { cwd?: string } | string): string {
      const base = unwrapPath(target)
      if (optsOrRel && typeof optsOrRel === 'object') {
        if (typeof optsOrRel.cwd === 'string' && optsOrRel.cwd.trim()) {
          return path.resolve(optsOrRel.cwd.trim(), base)
        }
      }
      if (typeof optsOrRel === 'string' && optsOrRel.trim()) {
        return path.resolve(base, optsOrRel.trim())
      }
      return base ? path.resolve(base) : ''
    },

    async exists(target: FsPathTarget): Promise<boolean> {
      const filePath = unwrapPath(target)
      if (!filePath) return false
      try {
        await fsp.access(filePath)
        return true
      } catch {
        return false
      }
    },

    async stat(target: FsPathTarget): Promise<FsStat> {
      const st = await fsp.stat(unwrapPath(target))
      return toFsStat(st, false)
    },

    async lstat(target: FsPathTarget): Promise<FsStat> {
      const st = await fsp.lstat(unwrapPath(target))
      return toFsStat(st, true)
    },

    async sizeOf(target: FsPathTarget): Promise<number> {
      const st = await fsp.stat(unwrapPath(target))
      return st.size
    },

    async readText(target: FsPathTarget): Promise<string> {
      return await fsp.readFile(unwrapPath(target), 'utf8')
    },

    async writeText(target: FsPathTarget, content: string): Promise<void> {
      const filePath = unwrapPath(target)
      await fsp.mkdir(path.dirname(filePath), { recursive: true })
      await fsp.writeFile(filePath, String(content ?? ''), 'utf8')
    },

    async appendText(target: FsPathTarget, content: string): Promise<void> {
      const filePath = unwrapPath(target)
      await fsp.mkdir(path.dirname(filePath), { recursive: true })
      await fsp.appendFile(filePath, String(content ?? ''), 'utf8')
    },

    async mkdir(target: FsPathTarget, opts?: { recursive?: boolean }): Promise<void> {
      await fsp.mkdir(unwrapPath(target), { recursive: opts?.recursive !== false })
    },

    async rename(from: FsPathTarget, to: FsPathTarget): Promise<void> {
      const dst = unwrapPath(to)
      await fsp.mkdir(path.dirname(dst), { recursive: true })
      await fsp.rename(unwrapPath(from), dst)
    },

    async unlink(target: FsPathTarget): Promise<void> {
      await fsp.unlink(unwrapPath(target))
    },

    async listDir(target: FsPathTarget): Promise<FsDirEntry[]> {
      const entries = await fsp.readdir(unwrapPath(target), { withFileTypes: true })
      return entries.map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
        isFile: () => entry.isFile(),
        isDirectory: () => entry.isDirectory(),
      }))
    },
  }
}
