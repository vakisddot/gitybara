import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdir, readFile, writeFile } from 'fs/promises'
import * as Path from 'path'
import { createTempDirectory } from '../helpers/temp'
import {
  parseDotNetLaunchProfiles,
  readDotNetLaunchImport,
  saveDotNetLaunchImport,
  validateDotNetLaunch,
} from '../../src/lib/dotnet-launch-profiles'
import { parseRunConfig, runConfigPath } from '../../src/lib/app-runner'

async function createProject(
  root: string,
  project = 'Web App',
  folder = 'Properties'
) {
  const directory = Path.join(root, project)
  const settings = Path.join(directory, folder, 'launchSettings.json')
  await mkdir(Path.dirname(settings), { recursive: true })
  await writeFile(
    Path.join(directory, folder === 'My Project' ? 'App.vbproj' : 'App.csproj'),
    '<Project />'
  )
  await writeFile(
    settings,
    JSON.stringify({
      profiles: {
        'Local dev': {
          commandName: 'Project',
          commandLineArgs: '--message "hello world"',
          environmentVariables: { MODE: 'local' },
        },
        'IIS Express': { commandName: 'IISExpress' },
      },
    })
  )
  return settings
}

describe('.NET launch profile import', () => {
  it('accepts comments and trailing commas without changing strings', () => {
    const profiles = parseDotNetLaunchProfiles(`{
      // Shared launch configuration
      "profiles": {
        "https://local/*dev*/": { "commandName": "Project", "commandLineArgs": "say \\\"hi\\\"", }, /* comment */
      },
    }`)
    assert.equal(profiles[0].name, 'https://local/*dev*/')
    assert.equal(profiles[0].supported, true)
    assert.throws(() => parseDotNetLaunchProfiles('{"profiles": {,,}}'))
    assert.throws(() => parseDotNetLaunchProfiles('{"profiles": []}'))
    assert.equal(
      parseDotNetLaunchProfiles(
        '\uFEFF{"profiles":{"Dev":{"commandName":"Project"}}}'
      )[0].supported,
      true
    )
  })

  it('disables empty and case-ambiguous profile names', () => {
    const profiles = parseDotNetLaunchProfiles(
      JSON.stringify({
        profiles: {
          Dev: { commandName: 'Project' },
          dev: { commandName: 'Project' },
          ' ': { commandName: 'Project' },
        },
      })
    )
    assert.ok(profiles.every(profile => !profile.supported))
    assert.ok(profiles.every(profile => profile.warnings.length > 0))
  })

  it('explains unsupported providers and settings before import', () => {
    const profiles = parseDotNetLaunchProfiles(
      JSON.stringify({
        profiles: {
          Web: {
            commandName: 'Project',
            launchBrowser: true,
            launchUrl: 'swagger',
            workingDirectory: '../custom',
            nativeDebugging: true,
          },
          IIS: { commandName: 'IISExpress' },
          Tool: { commandName: 'Executable' },
        },
      })
    )
    assert.equal(profiles[0].supported, true)
    assert.match(profiles[0].warnings.join('\n'), /browser/)
    assert.match(profiles[0].warnings.join('\n'), /workingDirectory/)
    assert.match(profiles[0].warnings.join('\n'), /nativeDebugging/)
    assert.equal(profiles[1].supported, false)
    assert.match(profiles[1].warnings.join('\n'), /IISExpress/)
    assert.equal(profiles[2].supported, false)
  })

  it('creates references, preserves existing fields, and skips repeated imports', async t => {
    const root = await createTempDirectory(t)
    const settings = await createProject(root)
    const project = Path.posix.join('Web App', 'App.csproj')
    const preview = await readDotNetLaunchImport(root, settings)
    assert.equal(preview.kind, 'ok')
    assert.ok(preview.kind === 'ok' && preview.projects.includes(project))
    await mkdir(Path.join(root, '.gitybara'))
    const original = {
      custom: { keep: true },
      profiles: [
        {
          name: `${project.replace(/\\/g, '/')}: Local dev`,
          run: ['node', 'custom.js'],
          extra: 42,
        },
      ],
    }
    const path = Path.join(root, runConfigPath)
    await writeFile(path, JSON.stringify(original))
    assert.deepEqual(
      await saveDotNetLaunchImport(root, settings, project, ['Local dev']),
      { kind: 'ok', added: 1, skipped: 0 }
    )
    const saved = await readFile(path, 'utf8')
    const json = JSON.parse(saved)
    assert.deepEqual(json.custom, original.custom)
    assert.deepEqual(json.profiles[0], original.profiles[0])
    assert.equal(
      json.profiles[1].name,
      `${project.replace(/\\/g, '/')}: Local dev (2)`
    )
    assert.deepEqual(json.profiles[1].run, [
      'dotnet',
      'run',
      '--project',
      project,
      '--launch-profile',
      'Local dev',
    ])
    assert.equal(parseRunConfig(saved).kind, 'ok')
    assert.deepEqual(
      await saveDotNetLaunchImport(root, settings, project, ['Local dev']),
      { kind: 'ok', added: 0, skipped: 1 }
    )
    assert.equal(await readFile(path, 'utf8'), saved)
  })

  it('handles new configs, VB settings folders, and shared names across projects', async t => {
    const root = await createTempDirectory(t)
    for (const [projectName, folder] of [
      ['First', 'Properties'],
      ['Second', 'My Project'],
    ]) {
      const settings = await createProject(root, projectName, folder)
      const project = Path.posix.join(
        projectName,
        folder === 'My Project' ? 'App.vbproj' : 'App.csproj'
      )
      assert.equal(
        (await saveDotNetLaunchImport(root, settings, project, ['Local dev']))
          .kind,
        'ok'
      )
    }
    const config = parseRunConfig(
      await readFile(Path.join(root, runConfigPath), 'utf8')
    )
    assert.ok(config.kind === 'ok')
    assert.equal(config.profiles.length, 2)
    assert.notEqual(config.profiles[0].name, config.profiles[1].name)
  })

  it('only offers projects that use the selected settings folder', async t => {
    const root = await createTempDirectory(t)
    const cs = await createProject(root)
    const vb = await createProject(root, 'Web App', 'My Project')
    await writeFile(Path.join(root, 'Web App', 'Other.fsproj'), '<Project />')
    const properties = await readDotNetLaunchImport(root, cs)
    const myProject = await readDotNetLaunchImport(root, vb)
    assert.ok(properties.kind === 'ok' && myProject.kind === 'ok')
    assert.deepEqual(properties.projects, [
      'Web App/App.csproj',
      'Web App/Other.fsproj',
    ])
    assert.deepEqual(myProject.projects, ['Web App/App.vbproj'])
  })

  it('rechecks the named profile in the current checkout before launch', async t => {
    const root = await createTempDirectory(t)
    const settings = await createProject(root)
    const command = [
      'dotnet',
      'run',
      '--project',
      'Web App/App.csproj',
      '--launch-profile',
      'Local dev',
    ]
    await validateDotNetLaunch(root, command)
    await assert.rejects(
      validateDotNetLaunch(root, [
        'dotnet',
        'run',
        '--project',
        'Moved/App.csproj',
        '--launch-profile',
        'Local dev',
      ]),
      /Local dev.*Missing.*launchSettings.json/
    )
    await writeFile(
      settings,
      '{"profiles":{"Other":{"commandName":"Project"}}}'
    )
    await assert.rejects(
      validateDotNetLaunch(root, command),
      /Local dev.*missing/
    )
    await writeFile(
      settings,
      '{"profiles":{"Local dev":{"commandName":"IISExpress"}}}'
    )
    await assert.rejects(
      validateDotNetLaunch(root, command),
      /Local dev.*IISExpress/
    )
    await validateDotNetLaunch(root, [
      'dotnet',
      'run',
      '--project',
      'Web App/App.csproj',
    ])
  })

  it('refuses malformed configs, changed providers, and mismatched projects', async t => {
    const root = await createTempDirectory(t)
    const settings = await createProject(root)
    const project = Path.posix.join('Web App', 'App.csproj')
    const path = Path.join(root, runConfigPath)
    await mkdir(Path.dirname(path))
    await writeFile(path, '{ broken')
    assert.equal(
      (await saveDotNetLaunchImport(root, settings, project, ['Local dev']))
        .kind,
      'error'
    )
    assert.equal(await readFile(path, 'utf8'), '{ broken')
    await writeFile(path, '{"profiles":[{"name":"Dev","run":["node"]}]}')
    const original = await readFile(path, 'utf8')
    for (const [selectedProject, names] of [
      [project, ['IIS Express']],
      ['Other.csproj', ['Local dev']],
      [project, ['Removed']],
      [project, []],
    ] as const) {
      assert.equal(
        (await saveDotNetLaunchImport(root, settings, selectedProject, names))
          .kind,
        'error'
      )
    }
    assert.equal(await readFile(path, 'utf8'), original)
  })

  it('reports missing, malformed and misplaced launch settings', async t => {
    const root = await createTempDirectory(t)
    const settings = await createProject(root)
    assert.equal(
      (
        await readDotNetLaunchImport(
          root,
          Path.resolve(root, '..', 'Properties', 'launchSettings.json')
        )
      ).kind,
      'error'
    )
    assert.equal(
      (
        await readDotNetLaunchImport(
          root,
          Path.join(root, 'launchSettings.json')
        )
      ).kind,
      'error'
    )
    await writeFile(settings, '{ bad')
    const result = await readDotNetLaunchImport(root, settings)
    assert.ok(result.kind === 'error')
    assert.match(result.message, /not valid JSON/)
  })
})
