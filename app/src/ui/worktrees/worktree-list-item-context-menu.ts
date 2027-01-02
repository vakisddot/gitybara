import * as Path from 'path'

import { IMenuItem } from '../../lib/menu-item'
import { RevealInFileManagerLabel } from '../lib/context-menu'
import { writeClipboardText } from '../main-process-proxy'
import { isRepositoryAffectedByAssistedCommit } from '../../lib/git/repository-operation'

interface IWorktreeContextMenuConfig {
  readonly path: string
  readonly isMainWorktree: boolean
  readonly isLocked: boolean
  /** The worktree's folder is gone, so there is nothing to show. */
  readonly isMissing: boolean
  readonly onShowWorktree: (path: string) => void
  readonly onRenameWorktree?: (path: string) => void
  readonly onRemoveWorktree?: (path: string) => void
}

export function generateWorktreeContextMenuItems(
  config: IWorktreeContextMenuConfig
): ReadonlyArray<IMenuItem> {
  const {
    path,
    isMainWorktree,
    isLocked,
    isMissing,
    onShowWorktree,
    onRenameWorktree,
    onRemoveWorktree,
  } = config
  const name = Path.basename(path)
  const canMutate =
    !isMainWorktree && !isLocked && !isRepositoryAffectedByAssistedCommit(path)
  const items = new Array<IMenuItem>()

  if (onRenameWorktree !== undefined) {
    items.push({
      label: 'Rename…',
      action: () => onRenameWorktree(path),
      enabled: canMutate,
    })
  }

  items.push({
    label: __DARWIN__ ? 'Copy Worktree Name' : 'Copy worktree name',
    action: () => writeClipboardText(name),
  })

  items.push({
    label: __DARWIN__ ? 'Copy Worktree Path' : 'Copy worktree path',
    action: () => writeClipboardText(path),
  })

  items.push({ type: 'separator' })

  items.push({
    label: RevealInFileManagerLabel,
    action: () => onShowWorktree(path),
    enabled: !isMissing,
  })

  if (onRemoveWorktree !== undefined) {
    items.push(
      { type: 'separator' },
      {
        label: 'Delete…',
        action: () => onRemoveWorktree(path),
        enabled: canMutate,
      }
    )
  }

  return items
}
