import assert from 'node:assert'
import { afterEach, beforeEach, describe, it } from 'node:test'
import * as React from 'react'

import { Repository } from '../../../src/models/repository'
import { CloningRepository } from '../../../src/models/cloning-repository'
import { GitHubRepository } from '../../../src/models/github-repository'
import { Owner } from '../../../src/models/owner'
import { RepositoryListItem } from '../../../src/ui/repositories-list/repository-list-item'
import { render, fireEvent, screen, waitFor } from '../../helpers/ui/render'
import { IMatches } from '../../../src/lib/fuzzy-find'
import {
  advanceTimersBy,
  enableTestTimers,
  resetTestTimers,
} from '../../helpers/ui/timers'

const noMatches: IMatches = { title: [], subtitle: [] }
const fixtureRepositoryPath = '/tmp/desktop-fixture'

function createRepository(alias: string | null = null) {
  const owner = new Owner('octocat', 'https://api.github.com', 1)
  const gitHubRepository = new GitHubRepository('desktop', owner, 99)

  return new Repository(
    fixtureRepositoryPath,
    123,
    gitHubRepository,
    false,
    alias
  )
}

describe('RepositoryListItem', () => {
  beforeEach(() => {
    enableTestTimers(['setTimeout'])
  })

  afterEach(() => {
    resetTestTimers()
  })

  it('toggles a favorite without selecting or opening its row', () => {
    const repository = createRepository('desktop-app')
    const changes: boolean[] = []
    const onSetRepositoryFavorite = (repo: Repository, value: boolean) => {
      assert.strictEqual(repo, repository)
      changes.push(value)
    }
    let rowActivated = false
    const onActivate = () => {
      rowActivated = true
    }
    const row = (isFavorite: boolean) => (
      <div
        role="option"
        tabIndex={0}
        aria-selected={false}
        onMouseDown={onActivate}
        onClick={onActivate}
        onKeyDown={onActivate}
      >
        <RepositoryListItem
          repository={repository}
          isFavorite={isFavorite}
          onSetRepositoryFavorite={onSetRepositoryFavorite}
          needsDisambiguation={false}
          matches={noMatches}
          aheadBehind={null}
          changedFilesCount={0}
        />
      </div>
    )
    const view = render(row(false))
    const star = screen.getByRole('button', { name: 'Favorite desktop-app' })
    assert.equal(star.getAttribute('aria-pressed'), 'false')
    assert.equal(fireEvent.mouseDown(star), false)
    fireEvent.click(star)
    view.rerender(row(true))
    assert.equal(star.getAttribute('aria-pressed'), 'true')
    fireEvent.click(star)

    assert.deepStrictEqual(changes, [true, false])
    assert.equal(rowActivated, false)
  })

  it('does not offer a favorite button until cloning finishes', () => {
    render(
      <RepositoryListItem
        repository={
          new CloningRepository('repo', 'https://github.com/me/repo.git')
        }
        isFavorite={false}
        onSetRepositoryFavorite={() => assert.fail()}
        needsDisambiguation={false}
        matches={noMatches}
        aheadBehind={null}
        changedFilesCount={0}
      />
    )

    assert.equal(screen.queryByRole('button'), null)
  })

  it('renders the repository name and status indicators', () => {
    const repository = createRepository()
    const view = render(
      <RepositoryListItem
        repository={repository}
        isFavorite={false}
        onSetRepositoryFavorite={() => assert.fail()}
        needsDisambiguation={false}
        matches={noMatches}
        aheadBehind={{ ahead: 2, behind: 1 }}
        changedFilesCount={3}
      />
    )

    const name = view.container.querySelector('.name')
    const aheadBehind = view.container.querySelector('.ahead-behind')
    const changeIndicator = view.container.querySelector(
      '.change-indicator-wrapper'
    )

    assert.equal(name?.textContent, 'desktop')
    assert.notEqual(aheadBehind, null)
    assert.notEqual(changeIndicator, null)
    assert.equal(aheadBehind?.querySelectorAll('svg').length, 2)
  })

  it('renders owner prefix and alias when disambiguation is required', () => {
    const repository = createRepository('desktop-app')
    const view = render(
      <RepositoryListItem
        repository={repository}
        isFavorite={false}
        onSetRepositoryFavorite={() => assert.fail()}
        needsDisambiguation={true}
        matches={noMatches}
        aheadBehind={null}
        changedFilesCount={0}
      />
    )

    const prefix = view.container.querySelector('.prefix')
    const name = view.container.querySelector('.name')

    assert.equal(prefix?.textContent, 'octocat/')
    assert.equal(name?.textContent, 'octocat/desktop-app')
  })

  it('shows tooltip content for the repository full name, alias, and path', async () => {
    const repository = createRepository('desktop-app')
    const view = render(
      <RepositoryListItem
        repository={repository}
        isFavorite={false}
        onSetRepositoryFavorite={() => assert.fail()}
        needsDisambiguation={true}
        matches={noMatches}
        aheadBehind={null}
        changedFilesCount={0}
      />
    )

    const row = view.container.querySelector('.repository-list-item')

    assert.notEqual(row, null)

    if (row === null) {
      throw new Error('Expected repository row to be rendered')
    }

    fireEvent.mouseEnter(row, { clientX: 20, clientY: 20 })
    fireEvent.mouseMove(row, { clientX: 20, clientY: 20 })
    advanceTimersBy(400)

    await waitFor(() => {
      assert.ok(screen.getByText('octocat/desktop', { selector: 'strong' }))
      assert.ok(screen.getByText(fixtureRepositoryPath))
    })
  })
})
