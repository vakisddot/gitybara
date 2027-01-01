import assert from 'node:assert/strict'
import { afterEach, before, describe, it, mock } from 'node:test'
import * as React from 'react'
import { ipcRenderer } from 'electron'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import { CodexReviewError } from '../../../src/lib/codex/app-server'
import { ReviewSession } from '../../../src/lib/review-sessions'
import { Repository } from '../../../src/models/repository'
import { IReviewComment } from '../../../src/models/review-comment'
import { DialogStackContext } from '../../../src/ui/dialog'
import { SendReviewDialog } from '../../../src/ui/review/send-review-dialog'

const repo = new Repository('/repo', 1, null, false)
const comment: IReviewComment = {
  id: 'one',
  path: 'file.ts',
  line: 5,
  side: 'new',
  lineText: 'return 1',
  body: 'Check the return value',
  commitSha: null,
}
const codex: ReviewSession = {
  provider: 'codex',
  sessionId: 'first',
  name: 'First chat',
  lastBranch: null,
}
const claude: ReviewSession = {
  provider: 'claude',
  sessionId: 'second',
  name: 'Second chat',
  lastBranch: null,
  pid: 1,
  cwd: repo.path,
  status: 'idle',
  app: 'terminal',
  socketPath: '',
  updatedAt: 1,
}

before(() => {
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true
    },
    close(this: HTMLDialogElement) {
      this.open = false
    },
  })
  ipcRenderer.send = () => {}
})

afterEach(() => localStorage.removeItem('review-provider'))

type Dispatcher = React.ComponentProps<typeof SendReviewDialog>['dispatcher']

function openDialog(
  findReviewSessions: Dispatcher['findReviewSessions'],
  sendReview: Dispatcher['sendReview'] = async () =>
    assert.fail('Unexpected send')
) {
  const onDismissed = mock.fn()
  const dispatcher: Dispatcher = {
    findReviewSessions,
    sendReview,
    getReviewPrompt: (_, note) => comment.body + note,
    clearReviewComments: () => assert.fail('Unexpected discard'),
  }
  const { unmount } = render(
    <DialogStackContext.Provider value={{ isTopMost: true }}>
      <SendReviewDialog
        repository={repo}
        comments={[comment]}
        dispatcher={dispatcher}
        onDismissed={onDismissed}
      />
    </DialogStackContext.Provider>
  )
  return { onDismissed, unmount }
}

const button = (name: string) => screen.getByRole('button', { name })
const isDisabled = (name: string) =>
  button(name).getAttribute('aria-disabled') === 'true'

describe('Send review', () => {
  it('keeps the note, ignores late results, and remembers the provider on reopen', async () => {
    let finishLookup = () => {}
    const pending = new Promise<void>(resolve => {
      finishLookup = resolve
    })
    const lookup: Dispatcher['findReviewSessions'] = async (_, provider) => {
      if (provider === 'codex') {
        await pending
        return { sessions: [codex], suggested: codex }
      }
      return { sessions: [claude], suggested: claude }
    }
    const send = mock.fn(async () => {})
    const dialog = openDialog(lookup, send)
    assert.ok(isDisabled('Queue review'))
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Please test' },
    })
    fireEvent.change(screen.getByLabelText('Provider'), {
      target: { value: 'claude' },
    })
    await screen.findByText(/Second chat/)
    finishLookup()
    await pending
    await waitFor(() => assert.ok(!isDisabled('Send')))
    assert.equal(screen.queryByText(/First chat/), null)
    fireEvent.click(button('Send'))
    await waitFor(() => assert.equal(dialog.onDismissed.mock.callCount(), 1))
    assert.deepEqual(send.mock.calls[0].arguments, [
      repo,
      claude,
      'Please test',
    ])
    dialog.unmount()
    openDialog(lookup)
    await screen.findByText(/Second chat/)
    assert.ok(screen.getByDisplayValue('Claude Code'))
  })

  it('queues to the selected chat and keeps the review available if it fails', async t => {
    const other = { ...codex, name: 'Another chat', sessionId: 'another' }
    const send = mock.fn(async () => {
      throw new CodexReviewError('Queue unavailable')
    })
    const dialog = openDialog(
      async () => ({ sessions: [codex, other], suggested: other }),
      send
    )
    await screen.findByDisplayValue(/Another chat/)
    fireEvent.change(screen.getByLabelText('Codex chat'), {
      target: { value: 'first' },
    })
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: ' and test it' },
    })
    fireEvent.click(button('Queue review'))
    await screen.findByText('Queue unavailable')
    assert.deepEqual(send.mock.calls[0].arguments, [
      repo,
      codex,
      ' and test it',
    ])
    assert.equal(dialog.onDismissed.mock.callCount(), 0)
    const copy = t.mock.method(ipcRenderer, 'invoke', async () => {})
    fireEvent.click(button('Copy as prompt'))
    assert.deepEqual(copy.mock.calls[0].arguments, [
      'write-clipboard-text',
      comment.body + ' and test it',
    ])
  })

  it('allows copying and switching providers when lookup fails', async () => {
    openDialog(async (_, provider) => {
      if (provider === 'codex') {
        throw new CodexReviewError('Codex is not installed')
      }
      return { sessions: [], suggested: null }
    })
    await screen.findByText('Codex is not installed')
    assert.ok(isDisabled('Queue review'))
    assert.ok(!isDisabled('Copy as prompt'))
    fireEvent.change(screen.getByLabelText('Provider'), {
      target: { value: 'claude' },
    })
    await screen.findByText('No chats found')
    assert.equal(screen.queryByText('Codex is not installed'), null)
    assert.ok(isDisabled('Send'))
  })
})
