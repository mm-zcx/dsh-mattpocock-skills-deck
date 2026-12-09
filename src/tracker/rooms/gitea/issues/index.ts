/**
 * src/tracker/rooms/gitea/issues/index.ts —— Gitea 议题子树统一出口。
 *
 * 汇总导出 `read`、`write`、`counts`、`pages`、`maps`、`sub-issues` 与 `idempotency` 的公开操作，
 * 供房间入口 `src/tracker/rooms/gitea/index.ts` 与相关测试统一导入。
 */

import { fetchRawIssue, getIssue, listIssues } from './read.js'
import { closeIssue, createIssue, reopenIssue, updateIssue } from './write.js'
import { counts } from './counts.js'
import { listPage } from './pages.js'
import { listMaps } from './maps.js'
import { listSubIssues } from './sub-issues.js'
import { describeLookupFailure, lookupByAnchor, withAnchor } from './idempotency.js'

export {
  listIssues,
  getIssue,
  fetchRawIssue,
  createIssue,
  closeIssue,
  reopenIssue,
  updateIssue,
  counts,
  listPage,
  listMaps,
  listSubIssues,
  withAnchor,
  lookupByAnchor,
  describeLookupFailure,
}

export default {
  listIssues,
  getIssue,
  fetchRawIssue,
  createIssue,
  closeIssue,
  reopenIssue,
  updateIssue,
  counts,
  listPage,
  listMaps,
  listSubIssues,
}
