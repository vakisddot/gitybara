import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import { ipcRenderer } from 'electron'
import { resolve } from 'path'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import { ImportRunProfiles } from '../../../src/ui/toolbar/import-run-profiles'
import { DialogStackContext } from '../../../src/ui/dialog'

const root = resolve('repository')
const settings = resolve(root, 'App', 'Properties', 'launchSettings.json')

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
  mock.method(ipcRenderer, 'invoke', async (channel: string) => {
    if (channel === 'show-open-dialog') {
      return settings
    }
    if (channel === 'app-runner-preview-import') {
      return {
        kind: 'ok',
        projects: ['App/First.csproj', 'App/Second.csproj'],
        profiles: [
          {
            name: 'Dev',
            supported: true,
            warnings: ['dotnet run does not open a browser or use launchUrl.'],
          },
          { name: 'Test', supported: true, warnings: [] },
          {
            name: 'IIS Express',
            supported: false,
            warnings: [
              'Unsupported launch provider: IISExpress. Only Project profiles can be imported.',
            ],
          },
        ],
      }
    }
    return null
  })
})

afterEach(() => mock.restoreAll())

describe('Import .NET launch profiles dialog', () => {
  it('opens as a modal and imports only the chosen project and supported profiles', async t => {
    const imported: string[] = []
    const onImported = (message: string) => imported.push(message)
    const onDismissed = () => {}
    const previousInvoke = ipcRenderer.invoke
    t.mock.method(
      ipcRenderer,
      'invoke',
      async (channel: string, ...args: ReadonlyArray<unknown>) => {
        if (channel === 'app-runner-save-import') {
          assert.deepEqual(args, [root, settings, 'App/Second.csproj', ['Dev']])
          return { kind: 'ok', added: 1, skipped: 0 }
        }
        return previousInvoke(channel, ...args)
      }
    )
    render(
      <DialogStackContext.Provider value={{ isTopMost: true }}>
        <ImportRunProfiles
          repositoryPath={root}
          onDismissed={onDismissed}
          onImported={onImported}
        />
      </DialogStackContext.Provider>
    )
    assert.ok(screen.getByRole('dialog'))
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose launch settings…' })
    )
    await waitFor(() =>
      assert.ok(screen.getByRole('checkbox', { name: 'Dev' }))
    )
    assert.ok(
      screen
        .getByRole('checkbox', { name: 'IIS Express' })
        .hasAttribute('disabled')
    )
    assert.ok(screen.getByText(/does not open a browser/))
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: 'App/Second.csproj' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Test' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Import selected profiles' })
    )
    await waitFor(() => assert.equal(imported.length, 1))
    assert.match(imported[0], /Imported 1/)
  })

  it('prevents an empty selection and displays save failures without dismissing', async t => {
    let dismissed = false
    const onDismissed = () => {
      dismissed = true
    }
    const onImported = () => assert.fail('A failed import must stay open')
    const previousInvoke = ipcRenderer.invoke
    t.mock.method(
      ipcRenderer,
      'invoke',
      async (channel: string, ...args: ReadonlyArray<unknown>) => {
        if (channel === 'app-runner-save-import') {
          return {
            kind: 'error',
            message: 'Fix .gitybara/run.json before importing.',
          }
        }
        return previousInvoke(channel, ...args)
      }
    )
    render(
      <DialogStackContext.Provider value={{ isTopMost: true }}>
        <ImportRunProfiles
          repositoryPath={root}
          onDismissed={onDismissed}
          onImported={onImported}
        />
      </DialogStackContext.Provider>
    )
    assert.equal(
      screen
        .getByRole('button', { name: 'Import selected profiles' })
        .getAttribute('aria-disabled'),
      'true'
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose launch settings…' })
    )
    await waitFor(() =>
      assert.ok(screen.getByRole('checkbox', { name: 'Dev' }))
    )
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dev' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Test' }))
    assert.equal(
      screen
        .getByRole('button', { name: 'Import selected profiles' })
        .getAttribute('aria-disabled'),
      'true'
    )
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dev' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Import selected profiles' })
    )
    await waitFor(() =>
      assert.match(screen.getByRole('alert').textContent ?? '', /Fix .gitybara/)
    )
    assert.equal(dismissed, false)
  })
})
