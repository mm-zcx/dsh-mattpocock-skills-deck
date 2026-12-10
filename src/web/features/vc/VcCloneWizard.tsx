/**
 * 非 Git 目录空态与内置克隆向导。
 * 先经 /api/v1/vc.clone.check 预检目标，再调用 /api/v1/vc.task.start 发起可取消长任务。
 */

import type { FormEvent } from 'react'

import { vcText } from './vc-helpers.js'
import type { LocaleCode, VcCloneFormState } from './vc-types.js'

export interface VcCloneWizardProps {
  readonly locale: LocaleCode
  readonly activeCwd: string
  readonly form: VcCloneFormState
  readonly onUpdateForm: (patch: Partial<VcCloneFormState>) => void
  readonly onSubmitClone: () => void
}

export function VcCloneWizard(props: VcCloneWizardProps) {
  const { locale, activeCwd, form, onUpdateForm, onSubmitClone } = props

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmitClone()
  }

  return (
    <section
      className="ms-empty-state ms-vc-clone-wizard"
      data-testid="vc-clone-wizard"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px',
        border: '1px solid var(--ms-border, #334155)',
        borderRadius: '6px',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <strong style={{ fontSize: '14px' }}>
          {vcText(locale, '当前目录尚不是 Git 仓库', 'Current directory is not a Git repository')}
        </strong>
        <p className="ms-muted-text" style={{ margin: 0, fontSize: '12px', overflowWrap: 'anywhere' }}>
          {vcText(
            locale,
            `工作区 ${activeCwd} 未检测到 .git 仓库。你可以直接使用下方克隆向导拉取本地或远端仓库：`,
            `No Git repository detected at ${activeCwd}. Use the clone wizard below to clone a local or remote repository:`,
          )}
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
          <span>{vcText(locale, '仓库地址或本地路径（URL / Path）', 'Repository URL or local path')}</span>
          <input
            type="text"
            className="ms-vc-input"
            data-testid="vc-clone-url-input"
            value={form.url}
            disabled={form.busy}
            placeholder="https://github.com/org/repo.git"
            onChange={(e) => onUpdateForm({ url: e.target.value, error: null })}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
          <span>{vcText(locale, '目标目录（相对当前工作区或绝对路径）', 'Target folder name or path')}</span>
          <input
            type="text"
            className="ms-vc-input"
            data-testid="vc-clone-dir-input"
            value={form.dir}
            disabled={form.busy}
            placeholder="my-repo"
            onChange={(e) => onUpdateForm({ dir: e.target.value, error: null })}
          />
        </label>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <label style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
            <span>{vcText(locale, '分支（可选）', 'Branch (optional)')}</span>
            <input
              type="text"
              className="ms-vc-input"
              data-testid="vc-clone-branch-input"
              value={form.branch}
              disabled={form.busy}
              placeholder="main"
              onChange={(e) => onUpdateForm({ branch: e.target.value })}
            />
          </label>
          <label style={{ flex: '0 1 90px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
            <span>{vcText(locale, '深度（可选）', 'Depth')}</span>
            <input
              type="text"
              className="ms-vc-input"
              data-testid="vc-clone-depth-input"
              value={form.depth}
              disabled={form.busy}
              placeholder="1"
              onChange={(e) => onUpdateForm({ depth: e.target.value })}
            />
          </label>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
          <input
            type="checkbox"
            checked={form.offline}
            disabled={form.busy}
            onChange={(e) => onUpdateForm({ offline: e.target.checked })}
          />
          <span>{vcText(locale, '离线模式 (--local)', 'Offline / local mode')}</span>
        </label>

        {form.checkMessage ? (
          <div className="ms-muted-text" style={{ fontSize: '12px' }} data-testid="vc-clone-check-msg">
            {form.checkMessage}
          </div>
        ) : null}

        {form.error ? (
          <div className="ms-error-card" data-testid="vc-clone-error" role="alert" style={{ fontSize: '12px', padding: '6px 8px' }}>
            {form.error}
          </div>
        ) : null}

        <div className="ms-action-row">
          <button
            type="submit"
            className="ms-btn ms-vc-btn-primary"
            data-testid="vc-clone-submit-btn"
            disabled={form.busy}
          >
            {form.busy
              ? vcText(locale, '预检并启动克隆…', 'Checking & starting clone...')
              : vcText(locale, '预检并开始克隆', 'Precheck & Clone')}
          </button>
        </div>
      </form>
    </section>
  )
}
