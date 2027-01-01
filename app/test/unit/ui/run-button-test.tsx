import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import { ipcRenderer } from 'electron'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import { act } from 'react-dom/test-utils'
import { RunButton } from '../../../src/ui/toolbar/run-button'
import {
  IAppRunnerStatus,
  idleStatus,
  RunConfigResult,
} from '../../../src/lib/app-runner'
import { TipState } from '../../../src/models/tip'
import { resolve } from 'path'

const first = resolve('first')
const second = resolve('second')
let config: RunConfigResult
let currentStatus: IAppRunnerStatus
let listeners: Array<(path: string, status: IAppRunnerStatus) => void>
const onImport = () => {}

beforeEach(() => {
  config = { kind: 'ok', profiles: [{ name: 'Dev', run: ['node'] }] }
  currentStatus = idleStatus
  listeners = []
  mock.method(ipcRenderer, 'invoke', async (channel: string) => {
    if (channel === 'app-runner-get-config') {
      return config
    }
    if (channel === 'app-runner-get-status') {
      return currentStatus
    }
    return null
  })
  mock.method(
    ipcRenderer,
    'on',
    (_channel: string, listener: (...args: ReadonlyArray<unknown>) => void) => {
      listeners.push((path, status) => listener(null, path, status))
      return ipcRenderer
    }
  )
  ipcRenderer.removeListener = () => ipcRenderer
})

afterEach(() => mock.restoreAll())

describe('Run toolbar', () => {
  it('shows the selected profile and current branch, including detached and unknown HEAD', async () => {
    const view = render(
      <RunButton
        repositoryPath={first}
        currentTip={{ kind: TipState.Unborn, ref: 'feature/long-branch-name' }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    await waitFor(() => assert.ok(screen.getByText('feature/long-branch-name')))
    assert.ok(screen.getByText('Dev'))
    view.rerender(
      <RunButton
        repositoryPath={first}
        currentTip={{ kind: TipState.Detached, currentSha: 'abcdef1234567' }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    assert.ok(screen.getByText('Detached HEAD (abcdef1)'))
    view.rerender(
      <RunButton
        repositoryPath={first}
        currentTip={{ kind: TipState.Unknown }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    assert.ok(screen.getByText('Branch unavailable'))
  })

  it('reloads profiles on checkout and ignores a late config read', async t => {
    let finish = () => {}
    const pending = new Promise<void>(resolve => {
      finish = resolve
    })
    let firstRead = true
    t.mock.method(ipcRenderer, 'invoke', async (channel: string) => {
      if (channel === 'app-runner-get-status') {
        return idleStatus
      }
      if (firstRead) {
        firstRead = false
        await pending
        return config
      }
      return { kind: 'ok', profiles: [{ name: 'New profile', run: ['node'] }] }
    })
    const toolbar = (ref: string) => (
      <RunButton
        repositoryPath={first}
        currentTip={{ kind: TipState.Unborn, ref }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    const view = render(toolbar('first'))
    view.rerender(toolbar('other'))
    await screen.findByText('New profile')
    finish()
    await pending
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.ok(screen.getByText('New profile'))
    assert.equal(screen.queryByText('Dev'), null)
  })

  it('keeps the launch branch and profile visible when checkout or configuration changes', async () => {
    const view = render(
      <RunButton
        key={first}
        repositoryPath={first}
        currentTip={{ kind: TipState.Unborn, ref: 'main' }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    await waitFor(() => assert.ok(screen.getByText('main')))
    act(() =>
      listeners.forEach(listener =>
        listener(second, {
          phase: 'running',
          profile: 'Other',
          branch: 'other',
          error: null,
        })
      )
    )
    assert.equal(screen.queryByText('Other'), null)
    currentStatus = {
      phase: 'building',
      profile: 'Build and Run',
      branch: 'main',
      error: null,
    }
    act(() => listeners.forEach(listener => listener(first, currentStatus)))
    assert.ok(screen.getByText('Building…'))
    view.rerender(
      <RunButton
        key={first}
        repositoryPath={first}
        currentTip={{ kind: TipState.Unborn, ref: 'changed' }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    assert.ok(screen.getByText('main'))
    assert.ok(screen.getByText('Build and Run'))
    config = { kind: 'missing' }
    currentStatus = { ...currentStatus, phase: 'running' }
    act(() => {
      listeners.forEach(listener => listener(first, currentStatus))
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => assert.ok(screen.getByText('Stop')))
    assert.ok(screen.getByText('main'))
    assert.equal(screen.queryByText('No profiles configured'), null)
    currentStatus = idleStatus
    config = { kind: 'ok', profiles: [{ name: 'Second Dev', run: ['node'] }] }
    view.rerender(
      <RunButton
        key={second}
        repositoryPath={second}
        currentTip={{ kind: TipState.Unborn, ref: 'second' }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    await waitFor(() => assert.ok(screen.getByText('Second Dev')))
    assert.ok(screen.getByText('second'))
    assert.equal(screen.queryByText('Build and Run'), null)
  })

  it('keeps .NET import optional for repositories without a configuration', async () => {
    config = { kind: 'missing' }
    const importProfiles = mock.fn(onImport)
    render(
      <RunButton
        key={first}
        repositoryPath={first}
        currentTip={{ kind: TipState.Unknown }}
        enableFocusTrap={false}
        onImport={importProfiles}
        onAddProfile={onImport}
      />
    )
    await waitFor(() => assert.ok(screen.getByText('No profiles configured')))
    assert.equal(screen.queryByText(/\.NET/), null)
    fireEvent.click(screen.getByText('Run'))
    assert.equal(importProfiles.mock.callCount(), 0)
    assert.ok(screen.getByText('.gitybara/run.json'))
    fireEvent.click(
      screen.getByRole('button', { name: 'Import .NET launch profiles…' })
    )
    assert.equal(importProfiles.mock.callCount(), 1)
  })

  it('opens the combined script and npm setup from the generic Run menu', async () => {
    config = { kind: 'missing' }
    const addProfile = mock.fn(onImport)
    const importProfiles = mock.fn(onImport)
    render(
      <RunButton
        repositoryPath={first}
        currentTip={{ kind: TipState.Unknown }}
        enableFocusTrap={false}
        onImport={importProfiles}
        onAddProfile={addProfile}
      />
    )
    await waitFor(() => assert.ok(screen.getByText('No profiles configured')))
    fireEvent.click(screen.getByText('Run'))
    fireEvent.click(screen.getByRole('button', { name: 'Add run profile…' }))
    assert.equal(addProfile.mock.callCount(), 1)
    assert.equal(importProfiles.mock.callCount(), 0)
  })

  it('offers .NET import in the profile menu when a profile already exists', async () => {
    render(
      <RunButton
        repositoryPath={first}
        currentTip={{ kind: TipState.Unknown }}
        enableFocusTrap={false}
        onImport={onImport}
        onAddProfile={onImport}
      />
    )
    await waitFor(() => assert.ok(screen.getByText('Dev')))
    fireEvent.click(screen.getByRole('button', { name: 'Run profiles' }))
    assert.ok(
      screen.getByRole('button', { name: 'Import .NET launch profiles…' })
    )
  })
})
