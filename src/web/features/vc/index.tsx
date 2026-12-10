/**
 * 原生 Git 版本管理前端主入口。
 * 遵循 FeatureTabProps 标准插槽契约，适配 300px–480px 窄侧栏且零 CSS 副作用导入。
 */

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useVcController } from './useVcController.js'
import { vcText } from './vc-helpers.js'
import type { VcSubViewId } from './vc-types.js'
import { VcAdvancedToolsView } from './VcAdvancedToolsView.js'
import { VcBranchesRemoteView } from './VcBranchesRemoteView.js'
import { VcChangesView } from './VcChangesView.js'
import { VcCloneWizard } from './VcCloneWizard.js'
import { VcCommitHistoryView } from './VcCommitHistoryView.js'
import { VcStatusBanner } from './VcStatusBanner.js'
import { VcTaskBar } from './VcTaskBar.js'
import { VcWorktreesStashView } from './VcWorktreesStashView.js'

export function VcFeature(props: FeatureTabProps) {
  const { locale, activeCwd } = props
  const { state, actions } = useVcController(props)

  const subTabs: ReadonlyArray<{ readonly id: VcSubViewId; readonly label: string }> = [
    { id: 'changes', label: vcText(locale, '改动', 'Changes') },
    { id: 'history', label: vcText(locale, '历史', 'History') },
    { id: 'branches', label: vcText(locale, '分支', 'Branches') },
    { id: 'worktrees', label: vcText(locale, '工作树', 'Worktrees') },
    { id: 'tools', label: vcText(locale, '工具', 'Tools') },
  ]

  return (
    <div
      className="ms-vc-root"
      data-testid="vc-feature-root"
      data-active-cwd={activeCwd}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '8px',
        minWidth: 0,
      }}
    >
      <VcStatusBanner
        locale={locale}
        firstScreen={state.firstScreen}
        loading={state.loadingFirstScreen}
        busy={state.actionBusy}
        bannerNotice={state.bannerNotice}
        bannerError={state.bannerError}
        pendingConfirm={state.pendingConfirm}
        onRefresh={() => void actions.refreshFirstScreen()}
        onClearNotices={actions.clearNotices}
        onConfirmPending={() => void actions.confirmPendingAction()}
        onCancelPending={actions.clearPendingConfirm}
      />

      {state.firstScreen.repoKind === 'loading' && state.loadingFirstScreen ? (
        <div className="ms-loading" data-testid="vc-loading-state" style={{ padding: '12px', fontSize: '12px' }}>
          {vcText(locale, '正在加载 Git 仓库状态…', 'Loading Git repository state...')}
        </div>
      ) : null}

      {state.firstScreen.repoKind === 'error' ? (
        <div className="ms-error-card" data-testid="vc-repo-error" role="alert" style={{ padding: '10px', fontSize: '12px' }}>
          {state.firstScreen.errorMessage || vcText(locale, '无法读取 Git 仓库状态', 'Failed to read Git state')}
        </div>
      ) : null}

      {state.firstScreen.repoKind === 'not-repo' ? (
        <VcCloneWizard
          locale={locale}
          activeCwd={state.activeCwd}
          form={state.cloneForm}
          onUpdateForm={actions.updateCloneForm}
          onSubmitClone={() => void actions.precheckAndStartClone()}
        />
      ) : null}

      {state.firstScreen.repoKind === 'ready' ? (
        <>
          <nav
            className="ms-tabbar ms-vc-subtabs"
            role="tablist"
            aria-label={vcText(locale, '版本控制子视图', 'Version control sections')}
            style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}
          >
            {subTabs.map((tab) => {
              const selected = state.activeView === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`ms-tab ms-vc-subtab ${selected ? 'ms-tab--active' : ''}`}
                  data-testid={`vc-subtab-${tab.id}`}
                  onClick={() => actions.setActiveView(tab.id)}
                >
                  {tab.label}
                </button>
              )
            })}
          </nav>

          {state.activeView === 'changes' ? (
            <VcChangesView
              locale={locale}
              staged={state.firstScreen.staged}
              unstaged={state.firstScreen.unstaged}
              untracked={state.firstScreen.untracked}
              diff={state.diff}
              commitForm={state.commitForm}
              busy={state.actionBusy}
              onSelectDiff={(file, section) => void actions.selectDiffFile(file, section)}
              onStageFile={(path) => void actions.stageFile(path)}
              onStageAll={() => void actions.stageAll()}
              onUnstageFile={(path) => void actions.unstageFile(path)}
              onUnstageAll={() => void actions.unstageAll()}
              onSubmitCommit={actions.submitCommit}
            />
          ) : null}

          {state.activeView === 'history' ? (
            <VcCommitHistoryView
              locale={locale}
              commits={state.historyCommits}
              hasMore={state.historyHasMore}
              loading={state.historyLoading}
              searchQuery={state.historySearchQuery}
              error={state.historyError}
              busy={state.actionBusy}
              selectedNote={state.selectedCommitNote}
              onSearch={(query) => void actions.searchHistory(query)}
              onLoadMore={() => void actions.loadMoreHistory()}
              onLoadNote={(rev) => void actions.loadCommitNote(rev)}
              onSaveNote={actions.saveCommitNote}
              onPrecheckUndo={(opts) => void actions.precheckUndo(opts)}
            />
          ) : null}

          {state.activeView === 'branches' ? (
            <VcBranchesRemoteView
              locale={locale}
              branchesData={state.branchesData}
              remotes={state.remotes}
              remotesLoading={state.remotesLoading}
              remotesError={state.remotesError}
              busy={state.actionBusy}
              onRefresh={() => void actions.loadBranchesAndRemotes()}
              onBranchOp={(opts) => void actions.precheckBranchOp(opts)}
              onRemoteOp={(opts) => void actions.precheckRemoteOp(opts)}
              onSyncOp={(opts) => void actions.precheckSyncOp(opts)}
            />
          ) : null}

          {state.activeView === 'worktrees' ? (
            <VcWorktreesStashView
              locale={locale}
              worktrees={state.firstScreen.worktrees}
              stashes={state.firstScreen.stashes}
              stashPreview={state.stashPreview}
              busy={state.actionBusy || state.worktreeActionBusy}
              onWorktreeOp={(opts) => void actions.precheckWorktreeOp(opts)}
              onRefreshStashes={() => void actions.refreshStashes()}
              onInspectStash={(sel) => void actions.inspectStash(sel)}
              onStashOp={(opts) => void actions.precheckStashOp(opts)}
            />
          ) : null}

          {state.activeView === 'tools' ? (
            <VcAdvancedToolsView
              locale={locale}
              tools={state.tools}
              busy={state.actionBusy}
              onLoadConflicts={() => void actions.loadConflicts()}
              onInspectConflict={(path) => void actions.inspectConflictFile(path)}
              onPrecheckConflictOp={(opts) => void actions.precheckConflictOp(opts)}
              onLoadRebase={() => void actions.loadRebaseState()}
              onLoadSubmodules={() => void actions.loadSubmodules()}
              onLoadConfig={() => void actions.loadConfig()}
              onPrecheckConfigSet={(opts) => void actions.precheckConfigSet(opts)}
              onRunDiagnostic={(kind, params) => void actions.runDiagnostic(kind, params)}
              onLoadMaintenance={(op) => void actions.loadMaintenance(op)}
              onPrecheckGc={() => void actions.precheckMaintenanceGc()}
              onStartFsck={() => void actions.startMaintenanceFsck()}
            />
          ) : null}
        </>
      ) : null}

      <VcTaskBar
        locale={locale}
        task={state.activeTask}
        pollingPaused={state.pollingPaused}
        pollCount={state.pollCount}
        onCancelTask={() => void actions.cancelActiveTask()}
        onDismissTask={actions.dismissFinishedTask}
      />
    </div>
  )
}

export default VcFeature
