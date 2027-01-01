import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChildProcess, execFile, spawn } from 'child_process'
import { mkdir, readFile, writeFile } from 'fs/promises'
import * as Path from 'path'
import { promisify } from 'util'
import { getWindowsStartCommand } from '../../src/lib/app-runner'
import { createTempDirectory } from '../helpers/temp'

const execFileAsync = promisify(execFile)

async function stopTree(child: ChildProcess) {
  if (child.pid !== undefined && child.exitCode === null) {
    await execFileAsync('taskkill', [
      '/PID',
      String(child.pid),
      '/T',
      '/F',
    ]).catch(() => {})
  }
}

/** Start through the same Windows console boundary as the main-process runner. */
function start(program: string, args: ReadonlyArray<string>, cwd: string) {
  const command = getWindowsStartCommand(program, args, cwd)
  assert.ok(command)
  return spawn(
    process.env.ComSpec ?? 'cmd.exe',
    ['/d', '/s', '/c', `"${command}"`],
    {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
    }
  )
}

describe('Windows script runner', () => {
  it(
    'passes batch arguments and cwd, then exits when the script finishes',
    { skip: !__WIN32__ },
    async t => {
      const root = await createTempDirectory(t)
      const folder = Path.join(root, 'script folder')
      const cwd = Path.join(root, 'working folder')
      await mkdir(folder)
      await mkdir(cwd)
      const resultPath = Path.join(root, 'result.json')
      const script = Path.join(folder, 'start.cmd')
      await writeFile(
        script,
        `@echo off\r\n"${process.execPath}" "%~dp0capture.cjs" %*\r\n`
      )
      await writeFile(
        Path.join(folder, 'capture.cjs'),
        'require("fs").writeFileSync(process.argv[2], JSON.stringify({args:process.argv.slice(3),cwd:process.cwd()}))'
      )
      const child = start(
        script,
        [resultPath, '--message', 'Roads & Bridges'],
        cwd
      )
      let timer: NodeJS.Timeout | undefined
      try {
        await new Promise<void>((resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('The batch launcher did not exit.')),
            15000
          )
          child.once('error', reject)
          child.once('exit', code =>
            code === 0
              ? resolve()
              : reject(new Error(`Launcher exited with code ${code}.`))
          )
        })
        assert.deepEqual(JSON.parse(await readFile(resultPath, 'utf8')), {
          args: ['--message', 'Roads & Bridges'],
          cwd,
        })
      } finally {
        clearTimeout(timer)
        await stopTree(child)
      }
    }
  )
})
