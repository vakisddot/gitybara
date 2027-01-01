import { randomUUID } from 'crypto'
import * as Path from 'path'
import { CodexReviewError, isRecord, withCodex } from './app-server'

/** A saved local Codex chat, which may be open in a separate app process. */
export interface ICodexSession {
  readonly sessionId: string
  readonly name: string | null
  readonly lastBranch: string | null
}

/** Find this account's chats for a repository and its worktrees, newest first. */
export function findCodexSessions(folders: ReadonlyArray<string>) {
  return withCodex(async request => {
    const sessions: ICodexSession[] = []
    const seen = new Set<string>()
    const cursors = new Set<string>()
    let cursor: string | null = null
    do {
      const page = await request('thread/list', {
        cwd: folders,
        currentAccountOnly: true,
        sourceKinds: ['cli', 'vscode', 'appServer'],
        useStateDbOnly: true,
        archived: false,
        sortKey: 'updated_at',
        limit: 100,
        cursor,
      })
      if (!isRecord(page) || !Array.isArray(page.data)) {
        throw new CodexReviewError(
          'Could not read the Codex chat list. Try updating the Codex CLI.'
        )
      }

      for (const chat of page.data) {
        if (
          !isRecord(chat) ||
          typeof chat.id !== 'string' ||
          !chat.id ||
          seen.has(chat.id) ||
          chat.ephemeral === true ||
          chat.canAcceptDirectInput === false ||
          typeof chat.cwd !== 'string'
        ) {
          continue
        }
        // Verify the folder even if an older server ignored the cwd filter.
        const cwd = chat.cwd
        if (!folders.some(folder => Path.relative(folder, cwd) === '')) {
          continue
        }
        seen.add(chat.id)
        const branch = isRecord(chat.gitInfo) ? chat.gitInfo.branch : null
        sessions.push({
          sessionId: chat.id,
          name: typeof chat.name === 'string' ? chat.name.trim() || null : null,
          lastBranch: typeof branch === 'string' ? branch : null,
        })
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null
      if (cursor !== null) {
        if (cursors.has(cursor)) {
          throw new CodexReviewError(
            'Codex returned the same page of chats twice.'
          )
        }
        cursors.add(cursor)
      }
    } while (cursor !== null)
    return sessions
  })
}

/** Enqueue a follow-up without taking ownership of a thread open in Codex. */
export async function queueCodexReview(threadId: string, text: string) {
  const clientUserMessageId = randomUUID()
  const result = await withCodex(request =>
    request('thread/queue/add', {
      threadId,
      clientUserMessageId,
      input: [{ type: 'text', text, text_elements: [] }],
    })
  )

  const queued = isRecord(result) ? result.queuedSubmission : null
  if (
    !isRecord(queued) ||
    typeof queued.id !== 'string' ||
    !queued.id ||
    queued.clientUserMessageId !== clientUserMessageId
  ) {
    throw new CodexReviewError(
      'Codex did not confirm the review. Check the chat before retrying.'
    )
  }
}
