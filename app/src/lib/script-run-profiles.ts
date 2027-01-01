import { readFile, stat } from 'fs/promises'
import * as Path from 'path'
import { IRunProfile, getWindowsStartCommand } from './app-runner'
import { parseCustomIntegrationArguments } from './custom-integration'
import {
  appendRunProfiles,
  checkRunProfilePath,
  RunProfileImportResult,
} from './run-profile-import'

/** The two sources supported by the generic profile creation flow. */
export type RunProfileSourceKind = 'script' | 'npm'

/** A command declared in a package.json file. */
export interface INpmRunScript {
  readonly name: string
  readonly command: string
}

/** Information read from a file without running it. */
export interface IRunProfileSource {
  readonly kind: RunProfileSourceKind
  readonly path: string
  readonly scripts: ReadonlyArray<INpmRunScript>
}

/** The outcome of selecting a script file or npm package. */
export type RunProfileSourceResult =
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ok'; readonly source: IRunProfileSource }

/** The fields reviewed before saving a reference to a script or npm command. */
export interface IRunProfileDraft {
  readonly sourceKind: RunProfileSourceKind
  readonly sourcePath: string
  readonly script: string
  readonly name: string
  readonly arguments: string
  readonly cwd: string
}

function requireRelativePath(path: string) {
  const normalized = Path.normalize(path)
  if (
    Path.isAbsolute(path) ||
    normalized === '..' ||
    normalized.startsWith(`..${Path.sep}`)
  ) {
    throw new Error('Choose a path inside this repository.')
  }
  return normalized.split(Path.sep).join('/').replace(/\/$/, '')
}

/** Inspect an existing file inside the repository without executing commands. */
export async function readRunProfileSource(
  repositoryPath: string,
  sourcePath: string,
  kind: RunProfileSourceKind
): Promise<RunProfileSourceResult> {
  try {
    const path = requireRelativePath(
      Path.relative(repositoryPath, Path.resolve(repositoryPath, sourcePath))
    )
    const source = Path.join(repositoryPath, path)
    await checkRunProfilePath(repositoryPath, source)
    if (!(await stat(source)).isFile()) {
      throw new Error('Choose a script file or package.json file.')
    }
    if (kind === 'script') {
      if (
        !['.ps1', '.cmd', '.bat', '.sh'].includes(
          Path.extname(path).toLowerCase()
        )
      ) {
        throw new Error(
          'Choose a PowerShell (.ps1), batch (.cmd/.bat), or Bash (.sh) script.'
        )
      }
      return { kind: 'ok', source: { kind, path, scripts: [] } }
    }
    if (Path.basename(path) !== 'package.json') {
      throw new Error('Choose a package.json file.')
    }
    const json: unknown = JSON.parse(
      (await readFile(source, 'utf8')).replace(/^\uFEFF/, '')
    )
    const scripts =
      typeof json === 'object' && json !== null && 'scripts' in json
        ? json.scripts
        : null
    if (
      typeof scripts !== 'object' ||
      scripts === null ||
      Array.isArray(scripts)
    ) {
      throw new Error('This package.json has no scripts object.')
    }
    const entries = Object.entries(scripts)
    if (
      entries.length === 0 ||
      entries.some(
        ([name, command]) =>
          name.trim() === '' ||
          typeof command !== 'string' ||
          command.trim() === ''
      )
    ) {
      throw new Error(
        'package.json scripts must have nonempty names and command strings.'
      )
    }
    const commands: INpmRunScript[] = []
    for (const [name, command] of entries) {
      if (typeof command === 'string') {
        commands.push({ name, command })
      }
    }
    return { kind: 'ok', source: { kind, path, scripts: commands } }
  } catch (error) {
    return {
      kind: 'error',
      message: `Could not read run source: ${error.message}`,
    }
  }
}

/** Build the command shown in the preview and persisted in the run config. */
export function createImportedRunProfile(
  draft: IRunProfileDraft,
  platform: NodeJS.Platform = process.platform
): IRunProfile {
  if (draft.name.trim() === '') {
    throw new Error('Enter a profile name.')
  }
  const path = requireRelativePath(draft.sourcePath)
  const cwd = requireRelativePath(draft.cwd || '.')
  const args =
    draft.arguments.trim() === ''
      ? []
      : parseCustomIntegrationArguments(draft.arguments)
  if (args.some(arg => arg === '')) {
    throw new Error('Empty arguments are not supported by run profiles.')
  }
  let run: ReadonlyArray<string>
  if (draft.sourceKind === 'npm') {
    if (draft.script === '' || cwd !== Path.posix.dirname(path)) {
      throw new Error(
        'Choose an npm script. npm scripts run in the package directory.'
      )
    }
    run = [
      platform === 'win32' ? 'npm.cmd' : 'npm',
      'run',
      '--',
      draft.script,
      ...args,
    ]
  } else {
    const relative = Path.posix.relative(cwd, path)
    const scriptPath = relative.startsWith('../') ? relative : `./${relative}`
    switch (Path.extname(path).toLowerCase()) {
      case '.ps1':
        run = [
          platform === 'win32' ? 'powershell' : 'pwsh',
          '-NoProfile',
          '-File',
          scriptPath,
          ...args,
        ]
        break
      case '.cmd':
      case '.bat':
        if (platform !== 'win32') {
          throw new Error('Batch scripts require Windows.')
        }
        run = [`./${path}`, ...args]
        break
      case '.sh':
        run = ['bash', scriptPath, ...args]
        break
      default:
        throw new Error('This script type is not supported.')
    }
  }
  if (
    platform === 'win32' &&
    getWindowsStartCommand(run[0], run.slice(1), cwd) === null
  ) {
    throw new Error(
      'The command contains unsupported Windows command characters.'
    )
  }
  return { name: draft.name.trim(), run, cwd }
}

/** Validate the source again, then save its reference without launching it. */
export async function saveImportedRunProfile(
  repositoryPath: string,
  draft: IRunProfileDraft
): Promise<RunProfileImportResult> {
  try {
    const source = await readRunProfileSource(
      repositoryPath,
      draft.sourcePath,
      draft.sourceKind
    )
    if (source.kind === 'error') {
      return source
    }
    if (
      draft.sourceKind === 'npm' &&
      !source.source.scripts.some(script => script.name === draft.script)
    ) {
      throw new Error(
        'The selected npm script no longer exists. Choose the file again.'
      )
    }
    const profile = createImportedRunProfile(draft)
    const directory = Path.resolve(repositoryPath, profile.cwd ?? '.')
    await checkRunProfilePath(repositoryPath, directory)
    if (!(await stat(directory)).isDirectory()) {
      throw new Error('The working directory does not exist.')
    }
    return appendRunProfiles(repositoryPath, [profile])
  } catch (error) {
    return {
      kind: 'error',
      message: `Could not add run profile: ${error.message}`,
    }
  }
}
