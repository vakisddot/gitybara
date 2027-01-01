import { spawn } from 'child_process'
import { homedir } from 'os'
import * as Path from 'path'
import { createInterface } from 'readline'
import { pathExists } from '../path-exists'

/** Errors that can be shown without revealing the review or server output. */
export class CodexReviewError extends Error {}

// npm's Windows launcher is a .cmd script. Use the native binary directly so
// the app server always gets pipes, without going through a command shell.
async function codexExecutable() {
  if (!__WIN32__) {
    return 'codex'
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const target = arch === 'arm64' ? 'aarch64' : 'x86_64'
  for (const dir of (process.env.PATH ?? '').split(Path.delimiter)) {
    if (!Path.isAbsolute(dir)) {
      continue
    }

    const exe = Path.join(dir, 'codex.exe')
    if (await pathExists(exe)) {
      return exe
    }
    if (await pathExists(Path.join(dir, 'codex.cmd'))) {
      const npm = Path.join(
        dir,
        'node_modules',
        '@openai',
        'codex',
        'node_modules',
        '@openai',
        `codex-win32-${arch}`,
        'vendor',
        `${target}-pc-windows-msvc`,
        'bin',
        'codex.exe'
      )
      if (await pathExists(npm)) {
        return npm
      }
    }
  }
  throw new CodexReviewError(
    'Install the Codex CLI and make sure it is on your PATH.'
  )
}

type Request = (method: string, params: object) => Promise<unknown>

/** Run one short operation with sequential, newline-delimited JSON requests. */
export async function withCodex<T>(
  operation: (request: Request) => Promise<T>
) {
  const child = spawn(await codexExecutable(), ['app-server', '--stdio'], {
    cwd: homedir(),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()
  let id = 0
  const send = (message: object) =>
    child.stdin.write(JSON.stringify(message) + '\n')
  const request: Request = async (method, params) => {
    const requestId = ++id
    send({ id: requestId, method, params })
    for (;;) {
      const line = await replies.next()
      if (line.done) {
        throw new CodexReviewError(
          'Codex closed before replying. Check the chat before retrying.'
        )
      }
      const reply: unknown = JSON.parse(line.value)
      // Notifications and replies to unrelated requests have no matching ID.
      if (!isRecord(reply) || 'method' in reply || reply.id !== requestId) {
        continue
      }
      if (isRecord(reply.error)) {
        if (reply.error.code === -32601) {
          throw new CodexReviewError(
            'Update the Codex CLI to a version that supports queued messages.'
          )
        }
        throw new CodexReviewError(
          method === 'thread/queue/add'
            ? 'Codex rejected the review. Check that the chat is still available or copy the prompt.'
            : 'Could not list Codex chats. Check your Codex CLI version and sign-in.'
        )
      }
      return reply.result
    }
  }

  let timer: NodeJS.Timeout | undefined
  const failure = new Promise<never>((_, reject) => {
    child.once('error', () =>
      reject(
        new CodexReviewError(
          'Could not start Codex. Check that the Codex CLI is on your PATH.'
        )
      )
    )
    child.stdin.on('error', reject)
    lines.on('error', reject)
    timer = setTimeout(
      () =>
        reject(
          new CodexReviewError(
            'Codex timed out. Check the chat before retrying.'
          )
        ),
      15000
    )
  })

  try {
    await Promise.race([
      failure,
      request('initialize', {
        clientInfo: {
          name: 'gitybara',
          title: 'Gitybara',
          version: __APP_VERSION__,
        },
        capabilities: { experimentalApi: true },
      }),
    ])
    send({ method: 'initialized' })
    return await Promise.race([failure, operation(request)])
  } finally {
    clearTimeout(timer)
    lines.close()
    child.stdin.end()
    // Let the private server exit on EOF, but don't leave a hung process behind.
    if (child.pid !== undefined && child.exitCode === null) {
      const stop = setTimeout(() => child.kill(), 2000)
      child.once('close', () => clearTimeout(stop))
    }
  }
}

/** Narrow JSON values returned by the Codex app server. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
