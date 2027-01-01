import {
  describeSession,
  findClaudeSessions,
  IClaudeSession,
} from './claude-code/sessions'
import { findCodexSessions, ICodexSession } from './codex/sessions'

/** Keep the destination tied to its provider when the review is sent. */
export type ReviewSession =
  | (ICodexSession & { readonly provider: 'codex' })
  | (IClaudeSession & { readonly provider: 'claude' })

export type ReviewProvider = ReviewSession['provider']

/** Display names for providers supported by the review dialog. */
export const reviewProviderNames = { codex: 'Codex', claude: 'Claude Code' }

/** Query only the provider selected in the dialog. */
export async function findReviewSessions(
  provider: ReviewProvider,
  folders: ReadonlyArray<string>
): Promise<ReadonlyArray<ReviewSession>> {
  if (provider === 'codex') {
    const chats = await findCodexSessions(folders)
    return chats.map(chat => ({ ...chat, provider }))
  }
  const chats = await findClaudeSessions(folders)
  return chats.map(chat => ({ ...chat, provider }))
}

/** Prefer the most recently updated chat for this branch. */
export function pickDefaultSession<
  T extends { readonly lastBranch: string | null }
>(sessions: ReadonlyArray<T>, branch: string | null): T | null {
  const onBranch =
    branch === null ? undefined : sessions.find(s => s.lastBranch === branch)
  return onBranch ?? sessions[0] ?? null
}

/** Include a short ID to distinguish Codex chats with the same title. */
export function describeReviewSession(session: ReviewSession) {
  if (session.provider === 'claude') {
    return describeSession(session)
  }
  const branch = session.lastBranch ? `${session.lastBranch} · ` : ''
  return `${
    session.name ?? 'Untitled chat'
  } (${branch}${session.sessionId.slice(-8)})`
}
