import { readFile, readdir } from 'fs/promises'
import * as Path from 'path'
import {
  appendRunProfiles,
  checkRunProfilePath,
  RunProfileImportResult,
} from './run-profile-import'

/** A launch profile and the limitations to show before importing it. */
export interface IDotNetLaunchProfile {
  readonly name: string
  readonly supported: boolean
  readonly warnings: ReadonlyArray<string>
}

/** The selectable projects and profiles from a launch settings file. */
export type DotNetLaunchImportResult =
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ok'
      readonly projects: ReadonlyArray<string>
      readonly profiles: ReadonlyArray<IDotNetLaunchProfile>
    }

/** The outcome of appending selected profiles to the run configuration. */
export type DotNetLaunchSaveResult = RunProfileImportResult

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parse the comments and trailing commas accepted by the .NET SDK. */
export function parseDotNetLaunchProfiles(
  text: string
): ReadonlyArray<IDotNetLaunchProfile> {
  // Match strings first so URLs, escaped quotes and comment markers in values
  // are preserved. Removing comments first also permits commas before comments.
  const withoutComments = text
    .replace(/^\uFEFF/, '')
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, token =>
      token.startsWith('"') ? token : ' '
    )
  const json: unknown = JSON.parse(
    withoutComments.replace(
      /"(?:\\.|[^"\\])*"|,(\s*[}\]])/g,
      (token, closing: string | undefined) => closing ?? token
    )
  )
  if (!isRecord(json) || !isRecord(json.profiles)) {
    throw new Error('launchSettings.json needs a "profiles" object.')
  }

  const names = Object.keys(json.profiles)
  return Object.entries(json.profiles).map(([name, profile]) => {
    if (
      name.trim() === '' ||
      names.some(
        other => other !== name && other.toLowerCase() === name.toLowerCase()
      )
    ) {
      return {
        name,
        supported: false,
        warnings: [
          'Profile names must be nonempty and unique ignoring case for dotnet run.',
        ],
      }
    }
    if (!isRecord(profile) || profile.commandName !== 'Project') {
      return {
        name,
        supported: false,
        warnings: [
          `Unsupported launch provider: ${
            isRecord(profile)
              ? String(profile.commandName ?? '(missing)')
              : '(invalid profile)'
          }. Only Project profiles can be imported.`,
        ],
      }
    }

    const warnings: string[] = []
    if (profile.launchBrowser === true || profile.launchUrl !== undefined) {
      warnings.push('dotnet run does not open a browser or use launchUrl.')
    }
    if (profile.workingDirectory !== undefined) {
      warnings.push(
        'dotnet run ignores workingDirectory for Project profiles. Gitybara starts dotnet run in the repository directory.'
      )
    }
    const cliSettings = new Set([
      'commandName',
      'commandLineArgs',
      'environmentVariables',
      'applicationUrl',
      'dotnetRunMessages',
      'launchBrowser',
      'launchUrl',
      'workingDirectory',
    ])
    const otherSettings = Object.keys(profile).filter(
      key => !cliSettings.has(key)
    )
    if (otherSettings.length > 0) {
      warnings.push(
        `Visual Studio settings are not reproduced by Gitybara: ${otherSettings.join(
          ', '
        )}.`
      )
    }
    return { name, supported: true, warnings }
  })
}

function launchSettingsFolder(project: string) {
  return /\.vbproj$/i.test(project) ? 'My Project' : 'Properties'
}

/** Read a conventional launch settings file and find its sibling projects. */
export async function readDotNetLaunchImport(
  repositoryPath: string,
  settingsPath: string
): Promise<DotNetLaunchImportResult> {
  try {
    const relative = Path.relative(repositoryPath, settingsPath)
    if (
      !Path.isAbsolute(settingsPath) ||
      Path.isAbsolute(relative) ||
      relative === '..' ||
      relative.startsWith(`..${Path.sep}`) ||
      Path.basename(settingsPath) !== 'launchSettings.json' ||
      !['Properties', 'My Project'].includes(
        Path.basename(Path.dirname(settingsPath))
      )
    ) {
      throw new Error(
        'Choose Properties/launchSettings.json or My Project/launchSettings.json inside this repository.'
      )
    }
    await checkRunProfilePath(repositoryPath, settingsPath)
    const folder = Path.basename(Path.dirname(settingsPath))
    const projectDirectory = Path.dirname(Path.dirname(settingsPath))
    const projects = (await readdir(projectDirectory, { withFileTypes: true }))
      .filter(
        entry =>
          entry.isFile() &&
          /\.(cs|fs|vb)proj$/i.test(entry.name) &&
          launchSettingsFolder(entry.name) === folder
      )
      .map(entry =>
        Path.relative(
          repositoryPath,
          Path.join(projectDirectory, entry.name)
        ).replace(/\\/g, '/')
      )
      .sort()
    if (projects.length === 0) {
      throw new Error(
        folder === 'My Project'
          ? 'No .vbproj found beside My Project. For C# or F#, choose Properties/launchSettings.json.'
          : 'No .csproj or .fsproj found beside Properties. For Visual Basic, choose My Project/launchSettings.json.'
      )
    }
    const profiles = parseDotNetLaunchProfiles(
      await readFile(settingsPath, 'utf8')
    )
    if (profiles.length === 0) {
      throw new Error('This launch settings file has no profiles.')
    }
    return { kind: 'ok', projects, profiles }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {
        kind: 'error',
        message: `Missing ${Path.relative(
          repositoryPath,
          settingsPath
        )}. Check the branch or choose the launch settings file again.`,
      }
    }
    return {
      kind: 'error',
      message:
        error instanceof SyntaxError
          ? 'launchSettings.json is not valid JSON (comments and trailing commas are allowed).'
          : `Could not import launch profiles: ${error.message}`,
    }
  }
}

/**
 * dotnet run can fall back to launching without a missing profile. Check the
 * exact command shape saved by the importer against the current checkout.
 */
export async function validateDotNetLaunch(
  workingDirectory: string,
  command: ReadonlyArray<string>
) {
  const [program, verb, projectFlag, project, profileFlag, name] = command
  if (
    command.length !== 6 ||
    program !== 'dotnet' ||
    verb !== 'run' ||
    projectFlag !== '--project' ||
    profileFlag !== '--launch-profile' ||
    !/\.(cs|fs|vb)proj$/i.test(project)
  ) {
    return
  }

  const settings = Path.join(
    Path.dirname(project),
    launchSettingsFolder(project),
    'launchSettings.json'
  )
  const source = await readDotNetLaunchImport(
    workingDirectory,
    Path.resolve(workingDirectory, settings)
  )
  const message = `Cannot start .NET profile "${name}" for ${project}.`
  if (source.kind === 'error') {
    throw new Error(`${message} ${source.message}`)
  }
  const projectPath = Path.resolve(workingDirectory, project)
  if (
    !source.projects.some(
      p => Path.relative(Path.resolve(workingDirectory, p), projectPath) === ''
    )
  ) {
    throw new Error(
      `${message} The project is missing. Check the branch or import the profile again.`
    )
  }
  const profile = source.profiles.find(
    p => p.name.toLowerCase() === name.toLowerCase()
  )
  if (!profile?.supported) {
    const reason = profile
      ? profile.warnings.join(' ')
      : `The profile is missing from ${settings}.`
    throw new Error(
      `${message} ${reason} Check the branch or import the profile again.`
    )
  }
}

/** Add references without replacing existing entries or duplicating imports. */
export async function saveDotNetLaunchImport(
  repositoryPath: string,
  settingsPath: string,
  project: string,
  names: ReadonlyArray<string>
): Promise<DotNetLaunchSaveResult> {
  try {
    const source = await readDotNetLaunchImport(repositoryPath, settingsPath)
    if (source.kind === 'error') {
      return source
    }
    if (!source.projects.includes(project) || names.length === 0) {
      throw new Error('Choose a project and at least one supported profile.')
    }
    const supported = source.profiles.filter(profile => profile.supported)
    if (names.some(name => !supported.some(profile => profile.name === name))) {
      throw new Error(
        'A selected profile is missing or no longer supported. Choose the file again.'
      )
    }
    return appendRunProfiles(
      repositoryPath,
      [...new Set(names)].map(name => ({
        name: `${project}: ${name}`,
        run: ['dotnet', 'run', '--project', project, '--launch-profile', name],
      }))
    )
  } catch (error) {
    return {
      kind: 'error',
      message: `Could not save run profiles: ${error.message}`,
    }
  }
}
