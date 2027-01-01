import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdir, readFile, writeFile, symlink } from 'fs/promises'
import * as Path from 'path'
import { createTempDirectory } from '../helpers/temp'
import {
  createImportedRunProfile,
  IRunProfileDraft,
  readRunProfileSource,
  saveImportedRunProfile,
} from '../../src/lib/script-run-profiles'
import { parseRunConfig, runConfigPath } from '../../src/lib/app-runner'

const draft = (changes: Partial<IRunProfileDraft> = {}): IRunProfileDraft => ({
  sourceKind: 'script',
  sourcePath: 'scripts/start-dev.ps1',
  script: '',
  name: 'Dev',
  arguments: '',
  cwd: '.',
  ...changes,
})

describe('script and npm run profile import', () => {
  it('references PowerShell scripts with arguments and a repository-relative working directory', () => {
    const profile = createImportedRunProfile(
      draft({ arguments: '--message "hello world"', cwd: 'web' }),
      'win32'
    )
    assert.deepEqual(profile, {
      name: 'Dev',
      cwd: 'web',
      run: [
        'powershell',
        '-NoProfile',
        '-File',
        '../scripts/start-dev.ps1',
        '--message',
        'hello world',
      ],
    })
    assert.deepEqual(createImportedRunProfile(draft(), 'linux').run, [
      'pwsh',
      '-NoProfile',
      '-File',
      './scripts/start-dev.ps1',
    ])
  })

  it('uses the appropriate host for batch and Bash scripts', () => {
    assert.deepEqual(
      createImportedRunProfile(
        draft({ sourcePath: 'tools/start.cmd' }),
        'win32'
      ).run,
      ['./tools/start.cmd']
    )
    assert.deepEqual(
      createImportedRunProfile(draft({ sourcePath: 'start.bat' }), 'win32').run,
      ['./start.bat']
    )
    assert.deepEqual(
      createImportedRunProfile(
        draft({ sourcePath: 'scripts/start.sh' }),
        'linux'
      ).run,
      ['bash', './scripts/start.sh']
    )
    assert.throws(
      () =>
        createImportedRunProfile(draft({ sourcePath: 'start.cmd' }), 'linux'),
      /Windows/
    )
  })

  it('references npm commands in their package directory and forwards arguments', () => {
    const profile = createImportedRunProfile(
      draft({
        sourceKind: 'npm',
        sourcePath: 'web/package.json',
        script: 'dev',
        cwd: 'web',
        arguments: '--port 5173',
      }),
      'win32'
    )
    assert.deepEqual(profile, {
      name: 'Dev',
      cwd: 'web',
      run: ['npm.cmd', 'run', '--', 'dev', '--port', '5173'],
    })
    assert.equal(
      createImportedRunProfile(
        draft({ sourceKind: 'npm', sourcePath: 'package.json', script: 'dev' }),
        'linux'
      ).run[0],
      'npm'
    )
    assert.throws(
      () =>
        createImportedRunProfile(
          draft({
            sourceKind: 'npm',
            sourcePath: 'web/package.json',
            script: 'dev',
          })
        ),
      /package directory/
    )
  })

  it('reads package tasks and saves references without executing or copying commands', async t => {
    const root = await createTempDirectory(t)
    const path = Path.join(root, 'web', 'package.json')
    await mkdir(Path.dirname(path))
    await writeFile(
      path,
      JSON.stringify({
        scripts: { dev: 'node start.js', test: 'node test.js' },
      })
    )
    const source = await readRunProfileSource(root, path, 'npm')
    assert.deepEqual(source, {
      kind: 'ok',
      source: {
        kind: 'npm',
        path: 'web/package.json',
        scripts: [
          { name: 'dev', command: 'node start.js' },
          { name: 'test', command: 'node test.js' },
        ],
      },
    })
    const selected = draft({
      sourceKind: 'npm',
      sourcePath: 'web/package.json',
      script: 'dev',
      cwd: 'web',
    })
    assert.deepEqual(await saveImportedRunProfile(root, selected), {
      kind: 'ok',
      added: 1,
      skipped: 0,
    })
    await writeFile(
      path,
      JSON.stringify({ scripts: { dev: 'node changed.js' } })
    )
    assert.deepEqual(await saveImportedRunProfile(root, selected), {
      kind: 'ok',
      added: 0,
      skipped: 1,
    })
    const saved = await readFile(Path.join(root, runConfigPath), 'utf8')
    assert.ok(!saved.includes('start.js'))
    assert.ok(!saved.includes('changed.js'))
    assert.equal(parseRunConfig(saved).kind, 'ok')
  })

  it('preserves existing profiles and fields, handles name collisions, and distinguishes working directories', async t => {
    const root = await createTempDirectory(t)
    await mkdir(Path.join(root, 'scripts'))
    await mkdir(Path.join(root, 'web'))
    await writeFile(
      Path.join(root, 'scripts/start-dev.ps1'),
      'Write-Output "Dev"'
    )
    await mkdir(Path.join(root, '.gitybara'))
    const original = {
      extra: true,
      profiles: [{ name: 'Dev', run: ['node', 'custom.js'], custom: 42 }],
    }
    await writeFile(Path.join(root, runConfigPath), JSON.stringify(original))
    assert.equal((await saveImportedRunProfile(root, draft())).kind, 'ok')
    assert.equal(
      (await saveImportedRunProfile(root, draft({ cwd: 'web' }))).kind,
      'ok'
    )
    assert.deepEqual(await saveImportedRunProfile(root, draft({ cwd: './' })), {
      kind: 'ok',
      added: 0,
      skipped: 1,
    })
    const json = JSON.parse(
      await readFile(Path.join(root, runConfigPath), 'utf8')
    )
    assert.equal(json.extra, true)
    assert.deepEqual(json.profiles[0], original.profiles[0])
    assert.deepEqual(
      json.profiles.map((profile: { readonly name: string }) => profile.name),
      ['Dev', 'Dev (2)', 'Dev (3)']
    )
  })

  it('rejects missing sources, unsupported files, malformed tasks, and removed scripts', async t => {
    const root = await createTempDirectory(t)
    assert.equal(
      (await readRunProfileSource(root, '../outside.ps1', 'script')).kind,
      'error'
    )
    assert.equal(
      (await readRunProfileSource(root, 'missing.ps1', 'script')).kind,
      'error'
    )
    await writeFile(Path.join(root, 'file.txt'), 'text')
    assert.equal(
      (await readRunProfileSource(root, 'file.txt', 'script')).kind,
      'error'
    )
    for (const text of [
      '{ bad',
      '{}',
      '{"scripts": []}',
      '{"scripts":{"dev":42}}',
    ]) {
      await writeFile(Path.join(root, 'package.json'), text)
      assert.equal(
        (await readRunProfileSource(root, 'package.json', 'npm')).kind,
        'error'
      )
    }
    await writeFile(
      Path.join(root, 'package.json'),
      '{"scripts":{"test":"node test.js"}}'
    )
    assert.equal(
      (
        await saveImportedRunProfile(
          root,
          draft({
            sourceKind: 'npm',
            sourcePath: 'package.json',
            script: 'dev',
          })
        )
      ).kind,
      'error'
    )
  })

  it('preserves every concurrent import and skips duplicate commands', async t => {
    const root = await createTempDirectory(t)
    await mkdir(Path.join(root, 'scripts'))
    await writeFile(Path.join(root, 'scripts/start-dev.ps1'), '')
    const results = await Promise.all(
      ['a', 'b', 'c', 'c', 'b', 'd'].map(arg =>
        saveImportedRunProfile(root, draft({ arguments: arg }))
      )
    )
    assert.ok(results.every(result => result.kind === 'ok'))
    const config = parseRunConfig(
      await readFile(Path.join(root, runConfigPath), 'utf8')
    )
    assert.ok(config.kind === 'ok')
    assert.deepEqual(config.profiles.map(p => p.run.at(-1)).sort(), [
      'a',
      'b',
      'c',
      'd',
    ])
  })

  it('keeps linked sources and config writes inside the repository', async t => {
    const root = await createTempDirectory(t)
    const outside = await createTempDirectory(t)
    await writeFile(Path.join(outside, 'script.ps1'), '')
    await symlink(outside, Path.join(root, '.gitybara'), 'junction')
    assert.equal(
      (await readRunProfileSource(root, '.gitybara/script.ps1', 'script')).kind,
      'error'
    )
    await writeFile(Path.join(root, 'local.ps1'), '')
    assert.equal(
      (await saveImportedRunProfile(root, draft({ sourcePath: 'local.ps1' })))
        .kind,
      'error'
    )
    await assert.rejects(readFile(Path.join(outside, 'run.json')), {
      code: 'ENOENT',
    })
  })

  it('rejects invalid names and working directories before saving', async t => {
    assert.throws(() => createImportedRunProfile(draft({ name: ' ' })), /name/)
    assert.throws(
      () => createImportedRunProfile(draft({ cwd: '../outside' })),
      /inside/
    )
    assert.throws(
      () => createImportedRunProfile(draft({ sourcePath: '../outside.ps1' })),
      /inside/
    )
    const root = await createTempDirectory(t)
    await mkdir(Path.join(root, 'scripts'))
    await writeFile(Path.join(root, 'scripts/start-dev.ps1'), '')
    assert.equal(
      (await saveImportedRunProfile(root, draft({ cwd: 'missing' }))).kind,
      'error'
    )
    await mkdir(Path.join(root, '.gitybara'))
    await writeFile(Path.join(root, runConfigPath), '{ broken')
    assert.equal((await saveImportedRunProfile(root, draft())).kind, 'error')
    assert.equal(
      await readFile(Path.join(root, runConfigPath), 'utf8'),
      '{ broken'
    )
  })
})
