import { ChildProcess, execFile, spawn } from 'child_process'
import { WebContents } from 'electron'
import { exec } from 'dugite'
import { readFile } from 'fs/promises'
import * as Path from 'path'
import {
  readRunProfileSource,
  saveImportedRunProfile,
} from '../lib/script-run-profiles'
import {
  readDotNetLaunchImport,
  saveDotNetLaunchImport,
  validateDotNetLaunch,
} from '../lib/dotnet-launch-profiles'
import {
  IAppRunnerStatus,
  IRunProfile,
  RunConfigResult,
  getWindowsStartCommand,
  idleStatus,
  parseRunConfig,
  findWindowsProgram,
  resolveProgram,
  resolveWorkingDirectory,
  runConfigPath,
  summarizeBuildFailure,
} from '../lib/app-runner'
import * as ipcMain from './ipc-main'
import { send } from './ipc-webcontents'

const buildTimeoutMs = 10 * 60 * 1000

/** Read HEAD in the main process, without the renderer's auth trampoline. */
async function readRunBranch(repositoryPath: string): Promise<string | null> {
  // The renderer sets this for itself in ui/index.tsx. The main bundle also
  // lives beside git/, so dugite's node_modules-relative default won't work.
  const options = {
    env: {
      LOCAL_GIT_DIRECTORY: Path.resolve(__dirname, 'git'),
      GIT_EXEC_PATH: '',
    },
  }
  try {
    const branch = await exec(
      ['symbolic-ref', '--quiet', 'HEAD'],
      repositoryPath,
      options
    )
    if (branch.exitCode === 0) {
      return branch.stdout.trim().replace(/^refs\/heads\//, '') || null
    }
    if (branch.exitCode !== 1) {
      return null
    }
    const head = await exec(
      ['rev-parse', '--short=7', 'HEAD'],
      repositoryPath,
      options
    )
    return head.exitCode === 0 ? `Detached HEAD (${head.stdout.trim()})` : null
  } catch {
    return null
  }
}

/** What is running for one repository. */
interface IRun {
  status: IAppRunnerStatus

  /** The window to tell when the status changes. */
  readonly sender: WebContents

  /** The build or the app, whichever is going. */
  child: ChildProcess | null

  /** Set when the user stopped it, so that its exit isn't reported as a failure. */
  isStopping: boolean
}

async function readRunConfig(repositoryPath: string): Promise<RunConfigResult> {
  try {
    const text = await readFile(
      Path.join(repositoryPath, runConfigPath),
      'utf8'
    )
    return parseRunConfig(text)
  } catch (e) {
    if (e.code === 'ENOENT') {
      return { kind: 'missing' }
    }
    return { kind: 'invalid', message: `Could not read ${runConfigPath}.` }
  }
}

/** Stop a process and everything it started. */
function killTree(child: ChildProcess) {
  if (child.pid === undefined) {
    return
  }

  if (__WIN32__) {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], error => {
      if (error) {
        log.error(`Could not stop process ${child.pid}`, error)
      }
    })
  } else {
    child.kill()
  }
}

/**
 * Run a command to the end in the repository, giving its output (or the reason
 * it couldn't run) if it fails.
 *
 * The profile's `cwd` is only for starting the app. Commands like
 * `dotnet build Project/Project.csproj` are written relative to the repository.
 */
function runToCompletion(
  run: IRun,
  command: ReadonlyArray<string>,
  repositoryPath: string
): Promise<string | null> {
  return new Promise(resolve => {
    const [program, ...args] = command
    let output = ''

    const child = spawn(resolveProgram(repositoryPath, program), args, {
      cwd: repositoryPath,
      windowsHide: true,
    })
    run.child = child

    const timeout = setTimeout(() => killTree(child), buildTimeoutMs)
    const collect = (data: Buffer) => (output += data.toString())
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)

    child.on('error', error => {
      clearTimeout(timeout)
      resolve(`Could not run ${program}: ${error.message}`)
    })
    child.on('close', code => {
      clearTimeout(timeout)
      resolve(code === 0 ? null : summarizeBuildFailure(output))
    })
  })
}

export function installAppRunnerHandlers() {
  const runs = new Map<string, IRun>()

  const setStatus = (
    repositoryPath: string,
    run: IRun,
    status: IAppRunnerStatus
  ) => {
    run.status = status
    if (!run.sender.isDestroyed()) {
      send(run.sender, 'app-runner-status', repositoryPath, status)
    }
  }

  const finish = (
    repositoryPath: string,
    run: IRun,
    profile: IRunProfile,
    error: string | null
  ) => {
    // A process that fails to start reports both an error and an exit.
    if (runs.get(repositoryPath) !== run) {
      return
    }
    runs.delete(repositoryPath)

    const failure = run.isStopping ? null : error
    setStatus(repositoryPath, run, {
      ...idleStatus,
      profile: failure === null ? null : profile.name,
      error: failure,
    })
  }

  const launch = async (
    repositoryPath: string,
    run: IRun,
    profile: IRunProfile,
    branch: string | null
  ) => {
    const workingDirectory = resolveWorkingDirectory(repositoryPath, profile)
    await validateDotNetLaunch(workingDirectory, profile.run)
    if (run.isStopping) {
      finish(repositoryPath, run, profile, null)
      return
    }
    if (profile.build) {
      setStatus(repositoryPath, run, {
        phase: 'building',
        profile: profile.name,
        branch,
        error: null,
      })
      const failure = await runToCompletion(run, profile.build, repositoryPath)
      run.child = null
      if (run.isStopping || failure !== null) {
        if (!run.isStopping) {
          log.warn(`[AppRunner] ${profile.name}: build failed\n${failure}`)
        }
        finish(repositoryPath, run, profile, `Build failed.\n${failure ?? ''}`)
        return
      }
      // The build may have changed the launch settings.
      await validateDotNetLaunch(workingDirectory, profile.run)
    }

    const [program, ...args] = profile.run
    const resolvedProgram = resolveProgram(repositoryPath, program)
    const programPath = __WIN32__
      ? await findWindowsProgram(resolvedProgram)
      : resolvedProgram
    if (programPath === null) {
      finish(
        repositoryPath,
        run,
        profile,
        `Could not run ${program}: it was not found.`
      )
      return
    }

    // On Windows `start` gives a console program a console of its own, so its
    // logs can be seen. The process followed is cmd, which waits for the app,
    // and stopping it ends the app too.
    const startCommand = __WIN32__
      ? getWindowsStartCommand(programPath, args, workingDirectory)
      : null
    if (__WIN32__ && startCommand === null) {
      finish(
        repositoryPath,
        run,
        profile,
        'The run command contains unsupported Windows command characters.'
      )
      return
    }

    if (run.isStopping) {
      finish(repositoryPath, run, profile, null)
      return
    }

    const child =
      startCommand !== null
        ? spawn(
            process.env.ComSpec ?? 'cmd.exe',
            ['/d', '/s', '/c', `"${startCommand}"`],
            {
              cwd: repositoryPath,
              stdio: 'ignore',
              windowsVerbatimArguments: true,
              windowsHide: true,
            }
          )
        : spawn(programPath, args, { cwd: workingDirectory, stdio: 'ignore' })
    run.child = child

    let hasStarted = false

    child.on('spawn', () => {
      hasStarted = true
      setStatus(repositoryPath, run, {
        phase: 'running',
        profile: profile.name,
        branch,
        error: null,
      })
    })
    child.on('error', error => {
      log.warn(`[AppRunner] ${profile.name}: ${program}: ${error.message}`)
      // Once the app is running, how it ends is up to whoever closes it.
      finish(
        repositoryPath,
        run,
        profile,
        hasStarted ? null : `Could not run ${program}: ${error.message}`
      )
    })
    child.on('exit', (code, signal) => {
      log.info(
        `[AppRunner] ${profile.name} exited with code ${code} (signal ${signal})`
      )
      finish(
        repositoryPath,
        run,
        profile,
        code !== null && code !== 0
          ? `${profile.name} exited with code ${code}.`
          : null
      )
    })
  }

  const requireAbsolute = (repositoryPath: string) => {
    if (!Path.isAbsolute(repositoryPath)) {
      throw new Error('Running an app requires an absolute repository path.')
    }
  }

  ipcMain.handle('app-runner-get-config', (_, repositoryPath) => {
    requireAbsolute(repositoryPath)
    return readRunConfig(repositoryPath)
  })

  ipcMain.handle('app-runner-read-source', (_, repositoryPath, path, kind) => {
    requireAbsolute(repositoryPath)
    return readRunProfileSource(repositoryPath, path, kind)
  })

  ipcMain.handle('app-runner-add-profile', (_, repositoryPath, draft) => {
    requireAbsolute(repositoryPath)
    return saveImportedRunProfile(repositoryPath, draft)
  })

  ipcMain.handle(
    'app-runner-preview-import',
    (_, repositoryPath, settingsPath) => {
      requireAbsolute(repositoryPath)
      return readDotNetLaunchImport(repositoryPath, settingsPath)
    }
  )

  ipcMain.handle(
    'app-runner-save-import',
    (_, repositoryPath, settingsPath, project, profiles) => {
      requireAbsolute(repositoryPath)
      return saveDotNetLaunchImport(
        repositoryPath,
        settingsPath,
        project,
        profiles
      )
    }
  )

  ipcMain.handle('app-runner-get-status', async (_, repositoryPath) => {
    requireAbsolute(repositoryPath)
    return runs.get(repositoryPath)?.status ?? idleStatus
  })

  ipcMain.handle(
    'app-runner-start',
    async ({ sender }, repositoryPath, profileName) => {
      requireAbsolute(repositoryPath)
      if (runs.has(repositoryPath)) {
        return
      }

      const run: IRun = {
        status: idleStatus,
        sender,
        child: null,
        isStopping: false,
      }
      runs.set(repositoryPath, run)

      const config = await readRunConfig(repositoryPath)
      const profile =
        config.kind === 'ok'
          ? config.profiles.find(p => p.name === profileName)
          : undefined

      if (profile === undefined) {
        const reason =
          config.kind === 'invalid'
            ? config.message
            : `There is no profile named "${profileName}" in ${runConfigPath}.`
        runs.delete(repositoryPath)
        setStatus(repositoryPath, run, { ...idleStatus, error: reason })
        return
      }

      const branch = await readRunBranch(repositoryPath)
      if (run.isStopping) {
        finish(repositoryPath, run, profile, null)
        return
      }
      // Not awaited: the call returns once it has begun, and the status events
      // carry the rest.
      void launch(repositoryPath, run, profile, branch).catch(error => {
        finish(repositoryPath, run, profile, error.message)
      })
    }
  )

  ipcMain.handle('app-runner-stop', async (_, repositoryPath) => {
    requireAbsolute(repositoryPath)
    const run = runs.get(repositoryPath)
    if (run) {
      run.isStopping = true
      if (run.child) {
        killTree(run.child)
      }
    }
  })
}
