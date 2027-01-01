import { randomUUID } from 'crypto'
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'fs/promises'
import * as Path from 'path'
import { IRunProfile, parseRunConfig, runConfigPath } from './app-runner'

/** The outcome of adding profiles without replacing existing configuration. */
export type RunProfileImportResult =
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ok'; readonly added: number; readonly skipped: number }

/** Check the resolved path too, since an in-repository link can point outside. */
export async function checkRunProfilePath(
  repositoryPath: string,
  path: string
) {
  const [root, target] = await Promise.all([
    realpath(repositoryPath),
    realpath(path),
  ])
  const relative = Path.relative(root, target)
  if (
    Path.isAbsolute(relative) ||
    relative === '..' ||
    relative.startsWith(`..${Path.sep}`)
  ) {
    throw new Error('Choose a path inside this repository.')
  }
}

const pendingImports = new Map<string, Promise<RunProfileImportResult>>()

/** Serialize the entire read, merge and save for each repository. */
export async function appendRunProfiles(
  repositoryPath: string,
  imported: ReadonlyArray<IRunProfile>
): Promise<RunProfileImportResult> {
  const key = __WIN32__ ? repositoryPath.toLowerCase() : repositoryPath
  const previous = pendingImports.get(key)
  const next = Promise.resolve(previous).then(() =>
    saveProfiles(repositoryPath, imported)
  )
  pendingImports.set(key, next)
  try {
    return await next
  } finally {
    if (pendingImports.get(key) === next) {
      pendingImports.delete(key)
    }
  }
}

async function saveProfiles(
  repositoryPath: string,
  imported: ReadonlyArray<IRunProfile>
): Promise<RunProfileImportResult> {
  try {
    const path = Path.join(repositoryPath, runConfigPath)
    await mkdir(Path.dirname(path), { recursive: true })
    await checkRunProfilePath(repositoryPath, Path.dirname(path))
    const file = await lstat(path).catch(error => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    })
    if (file !== null && !file.isFile()) {
      throw new Error(`${runConfigPath} must be a regular file.`)
    }
    const original = file === null ? null : await readFile(path, 'utf8')
    const config = original === null ? null : parseRunConfig(original)
    if (config?.kind === 'invalid') {
      throw new Error(
        `Fix ${runConfigPath} before importing: ${config.message}`
      )
    }
    const profiles: IRunProfile[] =
      config?.kind === 'ok' ? [...config.profiles] : []
    const added: IRunProfile[] = []
    for (const candidate of imported) {
      if (
        profiles.some(
          profile =>
            Path.resolve(repositoryPath, profile.cwd ?? '.') ===
              Path.resolve(repositoryPath, candidate.cwd ?? '.') &&
            profile.run.length === candidate.run.length &&
            profile.run.every((arg, index) => arg === candidate.run[index])
        )
      ) {
        continue
      }
      let name = candidate.name
      let suffix = 2
      while (
        profiles.some(
          profile => profile.name.toLowerCase() === name.toLowerCase()
        )
      ) {
        name = `${candidate.name} (${suffix++})`
      }
      const profile = { ...candidate, name }
      profiles.push(profile)
      added.push(profile)
    }
    if (added.length > 0) {
      // Keep the original objects so fields unknown to this version survive.
      const json = original === null ? { profiles: [] } : JSON.parse(original)
      const updated =
        JSON.stringify(
          { ...json, profiles: [...json.profiles, ...added] },
          null,
          2
        ) + '\n'
      if (original === null) {
        await writeFile(path, updated, { flag: 'wx' })
      } else {
        // A failed write must never truncate the user's existing configuration.
        const temporary = `${path}.${randomUUID()}.tmp`
        try {
          await writeFile(temporary, updated, { flag: 'wx', mode: file?.mode })
          if ((await readFile(path, 'utf8')) !== original) {
            throw new Error(
              `${runConfigPath} changed during import. Try again.`
            )
          }
          await rename(temporary, path)
        } catch (error) {
          await unlink(temporary).catch(() => {})
          throw error
        }
      }
    }
    return {
      kind: 'ok',
      added: added.length,
      skipped: imported.length - added.length,
    }
  } catch (error) {
    return {
      kind: 'error',
      message: `Could not save run profiles: ${error.message}`,
    }
  }
}
