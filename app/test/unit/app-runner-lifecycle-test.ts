import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test'
import childProcess, { ChildProcess } from 'child_process'
import { PassThrough } from 'stream'
import { mkdir, writeFile } from 'fs/promises'
import * as Path from 'path'
import { IAppRunnerStatus, idleStatus } from '../../src/lib/app-runner'
import { createTempDirectory } from '../helpers/temp'

interface ITestSender {
  readonly isDestroyed: () => boolean
}
type StartHandler = (
  event: { readonly sender: ITestSender },
  path: string,
  profile: string
) => Promise<void>
type StatusHandler = (event: unknown, path: string) => Promise<IAppRunnerStatus>
type StopHandler = (event: unknown, path: string) => Promise<void>

let start: StartHandler
let status: StatusHandler
let stop: StopHandler
let install: () => void
let branch = 'main'
let branchExitCode = 0
let gitDirectory: string | undefined
const updates: Array<{
  readonly path: string
  readonly status: IAppRunnerStatus
}> = []
const children: ChildProcess[] = []
const originalPath = process.env.PATH

before(async () => {
  mock.module('../../src/main-process/ipc-main.ts', {
    namedExports: {
      handle: (
        channel: string,
        handler: StartHandler & StatusHandler & StopHandler
      ) => {
        if (channel === 'app-runner-start') {
          start = handler
        }
        if (channel === 'app-runner-get-status') {
          status = handler
        }
        if (channel === 'app-runner-stop') {
          stop = handler
        }
      },
    },
  })
  mock.module('../../src/main-process/ipc-webcontents.ts', {
    namedExports: {
      send: (
        _sender: ITestSender,
        _channel: string,
        path: string,
        update: IAppRunnerStatus
      ) => updates.push({ path, status: update }),
    },
  })
  mock.module('dugite', {
    namedExports: {
      exec: async (
        args: ReadonlyArray<string>,
        _path: string,
        options: { env: NodeJS.ProcessEnv }
      ) => {
        gitDirectory = options.env.LOCAL_GIT_DIRECTORY
        return {
          exitCode: args[0] === 'symbolic-ref' ? branchExitCode : 0,
          stdout:
            args[0] === 'symbolic-ref' ? `refs/heads/${branch}\n` : 'abcdef1\n',
          stderr: '',
        }
      },
    },
  })
  install = (await import('../../src/main-process/app-runner'))
    .installAppRunnerHandlers
})

beforeEach(() => {
  branch = 'main'
  branchExitCode = 0
  gitDirectory = undefined
  updates.length = 0
  children.length = 0
  process.env.PATH = Path.dirname(process.execPath)
  mock.method(childProcess, 'spawn', () => {
    const child = Object.assign(new ChildProcess(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    })
    children.push(child)
    process.nextTick(() => child.emit('spawn'))
    return child
  })
  install()
})

afterEach(() => {
  mock.restoreAll()
  if (originalPath === undefined) {
    delete process.env.PATH
  } else {
    process.env.PATH = originalPath
  }
})

async function configure(path: string, build = false) {
  await mkdir(Path.join(path, '.gitybara'))
  await writeFile(
    Path.join(path, '.gitybara', 'run.json'),
    JSON.stringify({
      profiles: [
        {
          name: 'Dev',
          run: ['node'],
          ...(build ? { build: ['node', 'build.js'] } : {}),
        },
      ],
    })
  )
}

async function waitUntil(predicate: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) {
      return
    }
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Runner did not reach the expected state')
}

const event = { sender: { isDestroyed: () => false } }

describe('app runner branch lifecycle', () => {
  it('captures HEAD before building and keeps it through launch after checkout changes', async t => {
    const root = await createTempDirectory(t)
    await configure(root, true)
    await start(event, root, 'Dev')
    await waitUntil(() => children.length === 1)
    assert.equal((await status(null, root)).phase, 'building')
    assert.ok(gitDirectory && Path.isAbsolute(gitDirectory))
    assert.equal(Path.basename(gitDirectory), 'git')
    assert.equal((await status(null, root)).branch, 'main')
    branch = 'feature/next'
    children[0].emit('close', 0)
    await waitUntil(() => children.length === 2)
    assert.equal((await status(null, root)).phase, 'running')
    assert.equal((await status(null, root)).branch, 'main')
    children[1].emit('exit', 0, null)
    assert.deepEqual(await status(null, root), idleStatus)
  })

  it('keeps runs and branch snapshots separate for each repository', async t => {
    const first = await createTempDirectory(t)
    const second = await createTempDirectory(t)
    await configure(first)
    await configure(second)
    await start(event, first, 'Dev')
    await waitUntil(() => children.length === 1)
    branch = 'feature/second'
    await start(event, second, 'Dev')
    await waitUntil(() => children.length === 2)
    assert.equal((await status(null, first)).branch, 'main')
    assert.equal((await status(null, second)).branch, 'feature/second')
    await start(event, first, 'Dev')
    assert.equal(children.length, 2)
    children[0].emit('exit', 0, null)
    assert.equal((await status(null, second)).phase, 'running')
    children[1].emit('exit', 0, null)
    assert.ok(
      updates.some(
        update => update.path === first && update.status.branch === 'main'
      )
    )
  })

  it('reports detached HEAD and unavailable branch information without blocking launch', async t => {
    const root = await createTempDirectory(t)
    await configure(root)
    branchExitCode = 1
    await start(event, root, 'Dev')
    await waitUntil(() => children.length === 1)
    assert.equal((await status(null, root)).branch, 'Detached HEAD (abcdef1)')
    children[0].emit('exit', 0, null)
    branchExitCode = 128
    await start(event, root, 'Dev')
    await waitUntil(() => children.length === 2)
    assert.equal((await status(null, root)).branch, null)
    children[1].emit('exit', 0, null)
  })

  it('blocks a missing .NET profile before building and permits a retry', async t => {
    const root = await createTempDirectory(t)
    await configure(root)
    await mkdir(Path.join(root, 'Properties'))
    await writeFile(Path.join(root, 'App.csproj'), '<Project />')
    await writeFile(
      Path.join(root, 'Properties', 'launchSettings.json'),
      '{"profiles":{"New":{"commandName":"Project"}}}'
    )
    const path = Path.join(root, '.gitybara', 'run.json')
    await writeFile(
      path,
      JSON.stringify({
        profiles: [
          {
            name: 'Dev',
            build: ['node', 'build.js'],
            run: [
              'dotnet',
              'run',
              '--project',
              'App.csproj',
              '--launch-profile',
              'Old',
            ],
          },
        ],
      })
    )
    await start(event, root, 'Dev')
    await waitUntil(() => updates.at(-1)?.status.phase === 'idle')
    assert.match(updates.at(-1)?.status.error ?? '', /Old.*missing/)
    assert.ok(updates.every(update => update.status.phase !== 'running'))
    assert.equal(children.length, 0)
    await writeFile(path, '{"profiles":[{"name":"Dev","run":["node"]}]}')
    await start(event, root, 'Dev')
    await waitUntil(() => children.length === 1)
    children[0].emit('exit', 0, null)
    assert.deepEqual(await status(null, root), idleStatus)
  })

  it('clears a failed startup so the next run can start', async t => {
    const root = await createTempDirectory(t)
    await configure(root)
    const spawn = t.mock.method(childProcess, 'spawn', () => {
      throw new Error('Invalid argument')
    })
    await start(event, root, 'Dev')
    await waitUntil(() => updates.at(-1)?.status.phase === 'idle')
    assert.match(updates.at(-1)?.status.error ?? '', /Invalid argument/)
    spawn.mock.restore()
    await start(event, root, 'Dev')
    await waitUntil(() => children.length === 1)
    children[0].emit('exit', 1, null)
    assert.match(updates.at(-1)?.status.error ?? '', /exited with code 1/)
  })

  it('cancels a build before launching the app', async t => {
    const root = await createTempDirectory(t)
    await configure(root, true)
    await start(event, root, 'Dev')
    await waitUntil(() => children.length === 1)
    await stop(null, root)
    children[0].emit('close', 1)
    await waitUntil(() => updates.at(-1)?.status.phase === 'idle')
    assert.equal(children.length, 1)
    assert.deepEqual(await status(null, root), idleStatus)
  })
})
