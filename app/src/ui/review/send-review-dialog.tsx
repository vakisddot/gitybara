import * as React from 'react'
import {
  Dialog,
  DialogContent,
  DialogError,
  DialogFooter,
  OkCancelButtonGroup,
} from '../dialog'
import { Dispatcher } from '../dispatcher'
import { Repository } from '../../models/repository'
import { IReviewComment } from '../../models/review-comment'
import {
  describeReviewSession,
  ReviewProvider,
  reviewProviderNames,
  ReviewSession,
} from '../../lib/review-sessions'
import { CodexReviewError } from '../../lib/codex/app-server'
import {
  SendToClaudeError,
  SendToClaudeFailure,
} from '../../lib/claude-code/send-message'
import { Button } from '../lib/button'
import { Row } from '../lib/row'
import { Select } from '../lib/select'
import { TextArea } from '../lib/text-area'
import { writeClipboardText } from '../main-process-proxy'

const reviewProviderKey = 'review-provider'

interface ISendReviewDialogProps {
  readonly dispatcher: Pick<
    Dispatcher,
    | 'findReviewSessions'
    | 'sendReview'
    | 'getReviewPrompt'
    | 'clearReviewComments'
  >
  readonly repository: Repository

  /** The comments of the review. */
  readonly comments: ReadonlyArray<IReviewComment>
  readonly onDismissed: () => void
}

interface ISendReviewDialogState {
  readonly provider: ReviewProvider
  /** Null while looking up chats for the selected provider. */
  readonly sessions: ReadonlyArray<ReviewSession> | null
  readonly selectedSessionId: string | null
  readonly note: string
  readonly isSending: boolean
  readonly isCopied: boolean
  readonly error: string | null
}

function describeFailure(failure: SendToClaudeFailure) {
  switch (failure) {
    case 'not-running':
      return 'The chat is no longer running. Pick another one, or copy the review.'
    case 'no-key':
      return 'The chat has no inbox. It may have just closed, or its Claude Code may be too old to take messages.'
    case 'timeout':
      return 'The chat didn’t answer in time.'
    case 'failed':
      return 'The review couldn’t be sent.'
  }
}

/** Where the comments are, like "3 comments on 2 files". */
function summarize(comments: ReadonlyArray<IReviewComment>) {
  const files = new Set(comments.map(c => c.path)).size
  return `${comments.length} ${
    comments.length === 1 ? 'comment' : 'comments'
  } on ${files} ${files === 1 ? 'file' : 'files'}`
}

/** Send the repository's review to an existing chat or copy it as a prompt. */
export class SendReviewDialog extends React.Component<
  ISendReviewDialogProps,
  ISendReviewDialogState
> {
  private lookupId = 0

  public constructor(props: ISendReviewDialogProps) {
    super(props)
    this.state = {
      provider:
        localStorage.getItem(reviewProviderKey) === 'claude'
          ? 'claude'
          : 'codex',
      sessions: null,
      selectedSessionId: null,
      note: '',
      isSending: false,
      isCopied: false,
      error: null,
    }
  }

  public componentDidMount() {
    this.loadSessions(this.state.provider)
  }

  public componentWillUnmount() {
    this.lookupId++
  }

  private async loadSessions(provider: ReviewProvider) {
    // A previous lookup can finish after a switch, even back to the same provider.
    const lookupId = ++this.lookupId
    this.setState({
      provider,
      sessions: null,
      selectedSessionId: null,
      error: null,
    })
    try {
      const { sessions, suggested } =
        await this.props.dispatcher.findReviewSessions(
          this.props.repository,
          provider
        )
      if (lookupId === this.lookupId) {
        this.setState({
          sessions,
          selectedSessionId: suggested?.sessionId ?? null,
        })
      }
    } catch (e) {
      if (lookupId === this.lookupId) {
        this.setState({
          sessions: [],
          error:
            e instanceof CodexReviewError
              ? e.message
              : `Could not look up ${reviewProviderNames[provider]} chats.`,
        })
      }
    }
  }

  private onProviderChanged = (event: React.FormEvent<HTMLSelectElement>) => {
    const provider = event.currentTarget.value
    if (provider === 'codex' || provider === 'claude') {
      localStorage.setItem(reviewProviderKey, provider)
      this.loadSessions(provider)
    }
  }

  private getSelectedSession() {
    const { provider, sessions, selectedSessionId } = this.state
    return (
      sessions?.find(
        s => s.provider === provider && s.sessionId === selectedSessionId
      ) ?? null
    )
  }

  private onSessionChanged = (event: React.FormEvent<HTMLSelectElement>) => {
    this.setState({ selectedSessionId: event.currentTarget.value, error: null })
  }

  private onNoteChanged = (note: string) => {
    this.setState({ note, isCopied: false })
  }

  private onSend = async () => {
    const session = this.getSelectedSession()
    if (
      session === null ||
      this.state.isSending ||
      this.props.comments.length === 0
    ) {
      return
    }

    const lookupId = this.lookupId
    this.setState({ isSending: true, error: null })
    try {
      await this.props.dispatcher.sendReview(
        this.props.repository,
        session,
        this.state.note
      )
      if (lookupId === this.lookupId) {
        this.props.onDismissed()
      }
    } catch (e) {
      if (lookupId === this.lookupId) {
        this.setState({
          isSending: false,
          error:
            e instanceof CodexReviewError
              ? e.message
              : e instanceof SendToClaudeError
              ? describeFailure(e.failure)
              : 'The review couldn’t be sent.',
        })
      }
    }
  }

  private onCopy = () => {
    const { dispatcher, repository } = this.props
    writeClipboardText(dispatcher.getReviewPrompt(repository, this.state.note))
    this.setState({ isCopied: true })
  }

  private onDiscard = () => {
    this.props.dispatcher.clearReviewComments(this.props.repository)
    this.props.onDismissed()
  }

  private renderHint() {
    const { provider, sessions, error } = this.state
    if (sessions === null || error !== null) {
      return null
    }

    if (sessions.length === 0) {
      return `Start a ${reviewProviderNames[provider]} chat in this repository, or copy the review and paste it into a chat.`
    }
    if (provider === 'codex') {
      return 'Codex queues the review as a follow-up. If the chat is closed, reopen it to start work.'
    }
    return (
      <>
        Claude Code takes messages from other apps without asking only when its
        settings have <code>"crossSessionInbound": "accept"</code>.
      </>
    )
  }

  public render() {
    const { comments } = this.props
    const {
      provider,
      sessions,
      selectedSessionId,
      isSending,
      isCopied,
      error,
      note,
    } = this.state
    const session = this.getSelectedSession()
    const hint = this.renderHint()

    return (
      <Dialog
        id="send-review"
        title="Send review"
        disabled={isSending}
        loading={isSending}
        dismissDisabled={isSending}
        onSubmit={this.onSend}
        onDismissed={this.props.onDismissed}
      >
        {error !== null && <DialogError>{error}</DialogError>}
        <DialogContent>
          <p>{summarize(comments)}</p>
          <ul className="send-review-comments">
            {comments.map(comment => (
              <li key={comment.id}>
                <span className="send-review-comment-where">
                  {comment.path}, {comment.side === 'old' ? 'old line' : 'line'}{' '}
                  {comment.line}
                </span>
                <span className="send-review-comment-body">{comment.body}</span>
              </li>
            ))}
          </ul>
          <Row>
            <Select
              label="Provider"
              className="send-review-provider"
              value={provider}
              onChange={this.onProviderChanged}
            >
              <option value="codex">Codex</option>
              <option value="claude">Claude Code</option>
            </Select>
            <Select
              label={`${reviewProviderNames[provider]} chat`}
              className="send-review-chat"
              disabled={!sessions?.length}
              value={selectedSessionId ?? ''}
              onChange={this.onSessionChanged}
            >
              {sessions === null ? (
                <option value="">Looking for chats…</option>
              ) : sessions.length === 0 ? (
                <option value="">
                  {error ? 'Chats unavailable' : 'No chats found'}
                </option>
              ) : (
                sessions.map(chat => (
                  <option key={chat.sessionId} value={chat.sessionId}>
                    {describeReviewSession(chat)}
                  </option>
                ))
              )}
            </Select>
          </Row>
          <Row>
            <TextArea
              label="Note (optional)"
              placeholder="Anything else for the whole review?"
              rows={2}
              value={note}
              onValueChanged={this.onNoteChanged}
            />
          </Row>
          {hint && <p className="send-review-hint">{hint}</p>}
        </DialogContent>
        <DialogFooter>
          <div className="send-review-secondary-buttons">
            <Button onClick={this.onCopy} disabled={isSending}>
              {isCopied ? 'Copied' : 'Copy as prompt'}
            </Button>
            <Button onClick={this.onDiscard} disabled={isSending}>
              Discard review
            </Button>
          </div>
          <OkCancelButtonGroup
            okButtonText={provider === 'codex' ? 'Queue review' : 'Send'}
            okButtonDisabled={
              session === null || isSending || comments.length === 0
            }
            onCancelButtonClick={this.props.onDismissed}
          />
        </DialogFooter>
      </Dialog>
    )
  }
}
