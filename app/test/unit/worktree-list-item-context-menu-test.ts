import assert from 'node:assert'
import { describe, it } from 'node:test'

import { RevealInFileManagerLabel } from '../../src/ui/lib/context-menu'
import { generateWorktreeContextMenuItems } from '../../src/ui/worktrees/worktree-list-item-context-menu'

type MenuConfig = Parameters<typeof generateWorktreeContextMenuItems>[0]

function buildMenu(overrides: Partial<MenuConfig> = {}) {
  return generateWorktreeContextMenuItems({
    path: '/repo-feature',
    isMainWorktree: false,
    isLocked: false,
    isMissing: false,
    onShowWorktree: () => {},
    onRenameWorktree: () => {},
    onRemoveWorktree: () => {},
    ...overrides,
  })
}

function findShowItem(menu: ReturnType<typeof buildMenu>) {
  const item = menu.find(i => i.label === RevealInFileManagerLabel)
  assert(item !== undefined, 'the menu has no item to show the worktree')
  return item
}

describe('generateWorktreeContextMenuItems', () => {
  it('lists the actions in groups', () => {
    const labels = buildMenu().map(item =>
      item.type === 'separator' ? '---' : item.label
    )

    assert.deepStrictEqual(labels, [
      'Rename…',
      __DARWIN__ ? 'Copy Worktree Name' : 'Copy worktree name',
      __DARWIN__ ? 'Copy Worktree Path' : 'Copy worktree path',
      '---',
      RevealInFileManagerLabel,
      '---',
      'Delete…',
    ])
  })

  it('does not end with a separator when the worktree cannot be deleted', () => {
    const menu = buildMenu({ onRemoveWorktree: undefined })

    assert.equal(menu.at(-1)?.label, RevealInFileManagerLabel)
  })

  it('shows the folder of the worktree the menu was opened on', () => {
    const shown = new Array<string>()
    const menu = buildMenu({ onShowWorktree: path => shown.push(path) })

    findShowItem(menu).action?.()

    assert.deepStrictEqual(shown, ['/repo-feature'])
  })

  it('can show the main worktree and a locked one', () => {
    assert.equal(
      findShowItem(buildMenu({ isMainWorktree: true })).enabled,
      true
    )
    assert.equal(findShowItem(buildMenu({ isLocked: true })).enabled, true)
  })

  it('cannot show a worktree whose folder is gone', () => {
    assert.equal(findShowItem(buildMenu({ isMissing: true })).enabled, false)
  })
})
