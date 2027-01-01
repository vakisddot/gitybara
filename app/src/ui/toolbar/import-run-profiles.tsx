import * as React from 'react'
import * as Path from 'path'
import { DotNetLaunchImportResult } from '../../lib/dotnet-launch-profiles'
import * as ipcRenderer from '../../lib/ipc-renderer'
import {
  Dialog,
  DialogContent,
  DialogError,
  DialogFooter,
  OkCancelButtonGroup,
} from '../dialog'
import { Button } from '../lib/button'
import { Select } from '../lib/select'
import { showOpenDialog } from '../main-process-proxy'

interface IImportRunProfilesProps {
  readonly repositoryPath: string
  readonly onDismissed: () => void
  readonly onImported: (message: string) => void
}

interface IImportRunProfilesState {
  readonly settingsPath: string | null
  readonly preview: DotNetLaunchImportResult | null
  readonly project: string
  readonly selected: ReadonlyArray<string>
  readonly busy: boolean
  readonly error: string | null
}

/** Choose .NET profiles and review CLI limitations before saving references. */
export class ImportRunProfiles extends React.Component<
  IImportRunProfilesProps,
  IImportRunProfilesState
> {
  public state: IImportRunProfilesState = {
    settingsPath: null,
    preview: null,
    project: '',
    selected: [],
    busy: false,
    error: null,
  }

  private isUnmounted = false

  public componentWillUnmount() {
    this.isUnmounted = true
  }

  private chooseFile = async () => {
    this.setState({ busy: true, error: null })
    try {
      const path = await showOpenDialog({
        title: 'Choose .NET launchSettings.json',
        defaultPath: this.props.repositoryPath,
        properties: ['openFile'],
        filters: [{ name: 'Launch settings', extensions: ['json'] }],
      })
      if (path === null || this.isUnmounted) {
        return
      }
      const preview = await ipcRenderer.invoke(
        'app-runner-preview-import',
        this.props.repositoryPath,
        path
      )
      if (!this.isUnmounted) {
        this.setState({
          settingsPath: path,
          preview,
          project: preview.kind === 'ok' ? preview.projects[0] : '',
          selected:
            preview.kind === 'ok'
              ? preview.profiles
                  .filter(profile => profile.supported)
                  .map(profile => profile.name)
              : [],
        })
      }
    } catch (error) {
      if (!this.isUnmounted) {
        this.setState({
          preview: null,
          settingsPath: null,
          selected: [],
          error: `Could not read launch settings: ${error.message}`,
        })
      }
    } finally {
      if (!this.isUnmounted) {
        this.setState({ busy: false })
      }
    }
  }

  private onProjectChanged = (event: React.FormEvent<HTMLSelectElement>) => {
    this.setState({ project: event.currentTarget.value })
  }

  private onProfileChanged = (event: React.ChangeEvent<HTMLInputElement>) => {
    const { value, checked } = event.currentTarget
    this.setState(state => ({
      selected: checked
        ? [...state.selected, value]
        : state.selected.filter(name => name !== value),
    }))
  }

  private save = async () => {
    const { settingsPath, project, selected, busy } = this.state
    if (settingsPath === null || selected.length === 0 || busy) {
      return
    }
    this.setState({ busy: true, error: null })
    try {
      const result = await ipcRenderer.invoke(
        'app-runner-save-import',
        this.props.repositoryPath,
        settingsPath,
        project,
        selected
      )
      if (this.isUnmounted) {
        return
      }
      if (result.kind === 'error') {
        this.setState({ error: result.message, busy: false })
      } else {
        const { added, skipped } = result
        const summary = `Imported ${added} ${
          added === 1 ? 'profile' : 'profiles'
        }.`
        this.props.onImported(
          skipped === 0
            ? summary
            : `${summary} Skipped ${skipped} already imported.`
        )
        this.props.onDismissed()
      }
    } catch (error) {
      if (!this.isUnmounted) {
        this.setState({
          error: `Could not save run profiles: ${error.message}`,
          busy: false,
        })
      }
    }
  }

  public render() {
    const { preview, settingsPath, project, selected, busy, error } = this.state
    const message =
      error ?? (preview?.kind === 'error' ? preview.message : null)
    return (
      <Dialog
        id="import-run-profiles"
        title="Import .NET launch profiles"
        onDismissed={this.props.onDismissed}
        onSubmit={this.save}
        dismissDisabled={busy}
        disabled={busy}
      >
        {message !== null && <DialogError>{message}</DialogError>}
        <DialogContent>
          <p>
            Choose <code>Properties/launchSettings.json</code> for C# or F#, or{' '}
            <code>My Project/launchSettings.json</code> for Visual Basic.
          </p>
          <Button onClick={this.chooseFile} disabled={busy}>
            Choose launch settings…
          </Button>
          {settingsPath !== null && (
            <p className="launch-settings-path">
              {Path.relative(this.props.repositoryPath, settingsPath)}
            </p>
          )}
          <p>
            <code>dotnet run</code> builds the project and reads the selected
            profile from this file each time you run it. Install the .NET SDK on
            your PATH.
          </p>
          <p>
            This starts the app without Visual Studio’s debugger. Browser
            launching, custom working directories and Visual Studio extensions
            are not reproduced.
          </p>
          {preview?.kind === 'ok' && (
            <>
              <Select
                label="Project"
                value={project}
                onChange={this.onProjectChanged}
                disabled={busy}
              >
                {preview.projects.map(path => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
              </Select>
              <div className="launch-profile-list">
                {preview.profiles.map(profile => (
                  <div key={profile.name} className="launch-profile-choice">
                    <label>
                      <input
                        type="checkbox"
                        value={profile.name}
                        checked={selected.includes(profile.name)}
                        disabled={busy || !profile.supported}
                        onChange={this.onProfileChanged}
                      />{' '}
                      {profile.name}
                    </label>
                    {profile.warnings.map(warning => (
                      <p key={warning}>{warning}</p>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}
        </DialogContent>
        <DialogFooter>
          <OkCancelButtonGroup
            okButtonText={busy ? 'Importing…' : 'Import selected profiles'}
            okButtonDisabled={busy || selected.length === 0}
            cancelButtonDisabled={busy}
          />
        </DialogFooter>
      </Dialog>
    )
  }
}
