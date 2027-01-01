import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import { ipcRenderer } from 'electron'
import { resolve } from 'path'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import { AddRunProfile } from '../../../src/ui/toolbar/add-run-profile'
import { DialogStackContext } from '../../../src/ui/dialog'

const root = resolve('repository')
let selectedPath: string

before(() => {
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true
    },
    close(this: HTMLDialogElement) {
      this.open = false
    },
  })
  ipcRenderer.send = () => {}
})

beforeEach(() => {
  selectedPath = resolve(root, 'scripts/start-dev.ps1')
  mock.method(
    ipcRenderer,
    'invoke',
    async (channel: string, ...args: ReadonlyArray<unknown>) => {
      if (channel === 'show-open-dialog') {
        return selectedPath
      }
      if (channel === 'app-runner-read-source') {
        const kind = args[2]
        return {
          kind: 'ok',
          source: {
            kind,
            path:
              kind === 'script' ? 'scripts/start-dev.ps1' : 'web/package.json',
            scripts:
              kind === 'script'
                ? []
                : [
                    { name: 'test', command: 'node test.js' },
                    { name: 'dev', command: 'node start.js' },
                  ],
          },
        }
      }
      return null
    }
  )
})

afterEach(() => mock.restoreAll())

function showDialog(
  onImported: (message: string) => void,
  onDismissed: () => void
) {
  return render(
    <DialogStackContext.Provider value={{ isTopMost: true }}>
      <AddRunProfile
        repositoryPath={root}
        onImported={onImported}
        onDismissed={onDismissed}
      />
    </DialogStackContext.Provider>
  )
}

describe('Add run profile', () => {
  it('adds a script reference after reviewing its name, arguments, directory and command', async t => {
    let dismissed = false
    const onDismissed = () => {
      dismissed = true
    }
    const messages: string[] = []
    const onImported = (message: string) => messages.push(message)
    const previousInvoke = ipcRenderer.invoke
    t.mock.method(
      ipcRenderer,
      'invoke',
      async (channel: string, ...args: ReadonlyArray<unknown>) => {
        if (channel === 'app-runner-add-profile') {
          assert.deepEqual(args, [
            root,
            {
              sourceKind: 'script',
              sourcePath: 'scripts/start-dev.ps1',
              script: '',
              name: 'Local stack',
              arguments: '--message "hello world"',
              cwd: 'app',
            },
          ])
          return { kind: 'ok', added: 1, skipped: 0 }
        }
        return previousInvoke(channel, ...args)
      }
    )
    showDialog(onImported, onDismissed)
    assert.equal(
      screen
        .getByRole('button', { name: 'Add profile' })
        .getAttribute('aria-disabled'),
      'true'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Choose script…' }))
    await waitFor(() =>
      assert.ok(screen.getByRole('textbox', { name: 'Profile name' }))
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Profile name' }), {
      target: { value: 'Local stack' },
    })
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Arguments (optional)' }),
      { target: { value: '--message "hello world"' } }
    )
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Working directory' }),
      { target: { value: 'app' } }
    )
    assert.ok(
      screen.getByText(
        /-File ..\/scripts\/start-dev.ps1 --message "hello world"/
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => assert.equal(dismissed, true))
    assert.deepEqual(messages, ['Run profile added.'])
  })

  it('supports package.json commands in the same dialog and defaults to dev when present', async t => {
    const onImported = () => {}
    const onDismissed = () => {}
    const previousInvoke = ipcRenderer.invoke
    const added: unknown[] = []
    t.mock.method(
      ipcRenderer,
      'invoke',
      async (channel: string, ...args: ReadonlyArray<unknown>) => {
        if (channel === 'app-runner-add-profile') {
          added.push(args[1])
          return { kind: 'ok', added: 1, skipped: 0 }
        }
        return previousInvoke(channel, ...args)
      }
    )
    showDialog(onImported, onDismissed)
    fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), {
      target: { value: 'npm' },
    })
    selectedPath = resolve(root, 'web/package.json')
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose package.json…' })
    )
    await waitFor(() => assert.ok(screen.getByText('node start.js')))
    assert.equal(
      screen
        .getByRole('textbox', { name: 'Working directory' })
        .getAttribute('readonly'),
      ''
    )
    fireEvent.change(screen.getByRole('combobox', { name: 'npm script' }), {
      target: { value: 'test' },
    })
    assert.ok(screen.getByText('node test.js'))
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => assert.equal(added.length, 1))
    assert.deepEqual(added[0], {
      sourceKind: 'npm',
      sourcePath: 'web/package.json',
      script: 'test',
      name: 'web: test',
      arguments: '',
      cwd: 'web',
    })
  })

  it('keeps failures visible and prevents invalid profiles from being submitted', async t => {
    const onImported = () =>
      assert.fail('A failed save must not report success')
    const onDismissed = () => assert.fail('A failed save must stay open')
    const previousInvoke = ipcRenderer.invoke
    t.mock.method(
      ipcRenderer,
      'invoke',
      async (channel: string, ...args: ReadonlyArray<unknown>) => {
        if (channel === 'app-runner-add-profile') {
          return {
            kind: 'error',
            message: 'Fix the existing run configuration.',
          }
        }
        return previousInvoke(channel, ...args)
      }
    )
    showDialog(onImported, onDismissed)
    fireEvent.click(screen.getByRole('button', { name: 'Choose script…' }))
    await waitFor(() =>
      assert.ok(screen.getByRole('textbox', { name: 'Profile name' }))
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Profile name' }), {
      target: { value: '' },
    })
    assert.equal(
      screen
        .getByRole('button', { name: 'Add profile' })
        .getAttribute('aria-disabled'),
      'true'
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Profile name' }), {
      target: { value: 'Dev' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() =>
      assert.match(
        screen.getByRole('alert').textContent ?? '',
        /Fix the existing/
      )
    )
  })
})
