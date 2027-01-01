import assert from 'node:assert/strict'
import { describe, it, TestContext } from 'node:test'
import childProcess, { ChildProcess } from 'child_process'
import { writeFile } from 'fs/promises'
import { join, resolve } from 'path'
import { PassThrough } from 'stream'
import { queueCodexReview } from '../../src/lib/codex/sessions'
import {
  findReviewSessions,
  pickDefaultSession,
} from '../../src/lib/review-sessions'
import { createTempDirectory } from '../helpers/temp'

/** Talk to the real client through in-memory pipes, including its handshake. */
async function fakeServer(
  t: TestContext,
  reply: (method: string, params: Record<string, unknown>) => object
) {
  // Keep even an unmocked spawn away from the developer's Codex installation.
  const bin = await createTempDirectory(t)
  await writeFile(join(bin, 'codex.exe'), '')
  const original = process.env.PATH
  process.env.PATH = bin
  t.after(() => {
    if (original === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = original
    }
  })

  const stdin = new PassThrough()
  const stdout = new PassThrough()
  t.mock.method(childProcess, 'spawn', (_file: string, args: string[]) => {
    assert.deepEqual(args, ['app-server', '--stdio'])
    return Object.assign(new ChildProcess(), { stdin, stdout })
  })
  let initialized = false
  stdin.on('data', (data: Buffer) => {
    const { id, method, params } = JSON.parse(data.toString())
    if (method === 'initialize') {
      assert.equal(params.capabilities.experimentalApi, true)
      stdout.write(JSON.stringify({ id, result: {} }) + '\n')
    } else if (method === 'initialized') {
      initialized = true
    } else {
      assert.ok(initialized)
      stdout.write('{"method":"notification"}\n{"id":0,"result":{}}\n')
      stdout.write(JSON.stringify({ id, ...reply(method, params) }) + '\n')
    }
  })
  return stdin
}

describe('Codex reviews', () => {
  it('finds local chats across pages and suggests the latest branch match', async t => {
    const repo = resolve('repo')
    const worktree = resolve('worktree')
    const first = { id: 'a', cwd: repo, name: ' First ' }
    const match = { id: 'b', cwd: worktree, gitInfo: { branch: 'main' } }
    await fakeServer(t, (method, params) => {
      assert.equal(method, 'thread/list')
      assert.deepEqual(params.cwd, [repo, worktree])
      assert.equal(params.currentAccountOnly, true)
      assert.equal(params.archived, false)
      assert.equal(params.sortKey, 'updated_at')
      if (params.cursor === null) {
        return { result: { data: [first], nextCursor: 'more' } }
      }
      assert.equal(params.cursor, 'more')
      return {
        result: {
          data: [
            first,
            { id: 'unrelated', cwd: resolve('repo-other') },
            { id: 'temporary', cwd: repo, ephemeral: true },
            { id: 'unavailable', cwd: repo, canAcceptDirectInput: false },
            match,
          ],
          nextCursor: null,
        },
      }
    })
    const chats = await findReviewSessions('codex', [repo, worktree])
    assert.deepEqual(chats, [
      { provider: 'codex', sessionId: 'a', name: 'First', lastBranch: null },
      { provider: 'codex', sessionId: 'b', name: null, lastBranch: 'main' },
    ])
    assert.equal(pickDefaultSession(chats, 'main'), chats[1])
  })

  it('queues long, multiline reviews over stdin and closes the pipe', async t => {
    const text = 'Review\n' + 'Long comment. '.repeat(4000)
    const pipe = await fakeServer(t, (method, params) => {
      assert.equal(method, 'thread/queue/add')
      assert.equal(params.threadId, 'chosen')
      assert.deepEqual(params.input, [
        { type: 'text', text, text_elements: [] },
      ])
      const { clientUserMessageId } = params
      assert.equal(typeof clientUserMessageId, 'string')
      return {
        result: { queuedSubmission: { id: 'queued', clientUserMessageId } },
      }
    })
    await queueCodexReview('chosen', text)
    assert.ok(pipe.writableEnded)
  })

  it('rejects a confirmation belonging to a different message', async t => {
    await fakeServer(t, () => ({
      result: {
        queuedSubmission: { id: 'queued', clientUserMessageId: 'other' },
      },
    }))
    await assert.rejects(
      queueCodexReview('chosen', 'review'),
      /did not confirm/
    )
  })

  it('handles an unsupported API without exposing the server response', async t => {
    const pipe = await fakeServer(t, () => ({
      error: { code: -32601, message: 'private text' },
    }))
    await assert.rejects(
      queueCodexReview('chosen', 'review'),
      (error: Error) => {
        assert.match(error.message, /Update the Codex CLI/)
        assert.doesNotMatch(error.message, /private text/)
        return true
      }
    )
    assert.ok(pipe.writableEnded)
  })
})
