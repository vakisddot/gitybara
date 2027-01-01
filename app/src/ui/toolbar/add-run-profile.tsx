import * as React from 'react'
import * as Path from 'path'
import { IRunProfile } from '../../lib/app-runner'
import {
  createImportedRunProfile,
  IRunProfileDraft,
  IRunProfileSource,
  RunProfileSourceKind,
} from '../../lib/script-run-profiles'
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
import { TextBox } from '../lib/text-box'
import { showOpenDialog } from '../main-process-proxy'

interface IAddRunProfileProps {
  readonly repositoryPath: string
  readonly onDismissed: () => void
  readonly onImported: (message: string) => void
}

interface IAddRunProfileState {
  readonly sourceKind: RunProfileSourceKind
  readonly source: IRunProfileSource | null
  readonly script: string
  readonly name: string
  readonly arguments: string
  readonly cwd: string
  readonly busy: boolean
  readonly error: string | null
}

/** Add a Run profile referencing an existing script file or package command. */
export class AddRunProfile extends React.Component<
  IAddRunProfileProps,
  IAddRunProfileState
> {
  public state: IAddRunProfileState = {
    sourceKind: 'script',
    source: null,
    script: '',
    name: '',
    arguments: '',
    cwd: '.',
    busy: false,
    error: null,
  }

  private isUnmounted = false

  public componentWillUnmount() {
    this.isUnmounted = true
  }

  private onSourceKindChanged = (event: React.FormEvent<HTMLSelectElement>) => {
    const kind = event.currentTarget.value
    if (kind === 'script' || kind === 'npm') {
      this.setState({
        sourceKind: kind,
        source: null,
        script: '',
        name: '',
        arguments: '',
        cwd: '.',
        error: null,
      })
    }
  }

  private chooseFile = async () => {
    const { sourceKind } = this.state
    this.setState({ busy: true, error: null })
    try {
      const path = await showOpenDialog({
        title:
          sourceKind === 'script'
            ? 'Choose a startup script'
            : 'Choose package.json',
        defaultPath: this.props.repositoryPath,
        properties: ['openFile'],
        filters: [
          {
            name: sourceKind === 'script' ? 'Scripts' : 'package.json',
            extensions:
              sourceKind === 'script' ? ['ps1', 'cmd', 'bat', 'sh'] : ['json'],
          },
        ],
      })
      if (path === null || this.isUnmounted) {
        return
      }
      const result = await ipcRenderer.invoke(
        'app-runner-read-source',
        this.props.repositoryPath,
        path,
        sourceKind
      )
      if (this.isUnmounted) {
        return
      }
      if (result.kind === 'error') {
        this.setState({ source: null, error: result.message })
      } else {
        const source = result.source
        const script =
          source.scripts.find(entry => entry.name === 'dev')?.name ??
          source.scripts[0]?.name ??
          ''
        const cwd = sourceKind === 'npm' ? Path.posix.dirname(source.path) : '.'
        const name =
          sourceKind === 'npm'
            ? this.getNpmProfileName(source.path, script)
            : Path.posix.basename(source.path, Path.posix.extname(source.path))
        this.setState({ source, script, cwd, name, arguments: '' })
      }
    } catch (error) {
      if (!this.isUnmounted) {
        this.setState({
          source: null,
          error: `Could not read run source: ${error.message}`,
        })
      }
    } finally {
      if (!this.isUnmounted) {
        this.setState({ busy: false })
      }
    }
  }

  private getNpmProfileName(path: string, script: string) {
    const directory = Path.posix.dirname(path)
    return directory === '.' ? script : `${directory}: ${script}`
  }

  private onScriptChanged = (event: React.FormEvent<HTMLSelectElement>) => {
    const script = event.currentTarget.value
    this.setState(state => ({
      script,
      name:
        state.source === null
          ? script
          : this.getNpmProfileName(state.source.path, script),
    }))
  }

  private onNameChanged = (name: string) => this.setState({ name, error: null })
  private onArgumentsChanged = (args: string) =>
    this.setState({ arguments: args, error: null })
  private onCwdChanged = (cwd: string) => this.setState({ cwd, error: null })

  private getDraft(): IRunProfileDraft | null {
    const { source, script, name, arguments: args, cwd } = this.state
    return source === null
      ? null
      : {
          sourceKind: source.kind,
          sourcePath: source.path,
          script,
          name,
          arguments: args,
          cwd,
        }
  }

  private getPreview(): {
    readonly profile: IRunProfile | null
    readonly error: string | null
  } {
    const draft = this.getDraft()
    try {
      return {
        profile: draft === null ? null : createImportedRunProfile(draft),
        error: null,
      }
    } catch (error) {
      return { profile: null, error: error.message }
    }
  }

  private save = async () => {
    const draft = this.getDraft()
    if (
      draft === null ||
      this.state.busy ||
      this.getPreview().profile === null
    ) {
      return
    }
    this.setState({ busy: true, error: null })
    try {
      const result = await ipcRenderer.invoke(
        'app-runner-add-profile',
        this.props.repositoryPath,
        draft
      )
      if (this.isUnmounted) {
        return
      }
      if (result.kind === 'error') {
        this.setState({ busy: false, error: result.message })
      } else {
        this.props.onImported(
          result.added === 0
            ? 'This run profile was already added.'
            : 'Run profile added.'
        )
        this.props.onDismissed()
      }
    } catch (error) {
      if (!this.isUnmounted) {
        this.setState({
          busy: false,
          error: `Could not add run profile: ${error.message}`,
        })
      }
    }
  }

  public render() {
    const {
      sourceKind,
      source,
      script,
      name,
      arguments: args,
      cwd,
      busy,
      error,
    } = this.state
    const preview = this.getPreview()
    const message = error ?? preview.error
    return (
      <Dialog
        id="add-run-profile"
        title="Add run profile"
        onDismissed={this.props.onDismissed}
        onSubmit={this.save}
        dismissDisabled={busy}
        disabled={busy}
      >
        {message !== null && <DialogError>{message}</DialogError>}
        <DialogContent>
          <Select
            label="Source"
            value={sourceKind}
            onChange={this.onSourceKindChanged}
          >
            <option value="script">Script file</option>
            <option value="npm">npm script (package.json)</option>
          </Select>
          <Button onClick={this.chooseFile}>
            {sourceKind === 'script'
              ? 'Choose script…'
              : 'Choose package.json…'}
          </Button>
          <p>
            Save a reference to an existing script or package command. Its
            contents are read when you run it. Adding a profile does not start
            it.
          </p>
          {source !== null && (
            <>
              <p className="run-source-path">{source.path}</p>
              {sourceKind === 'npm' && (
                <Select
                  label="npm script"
                  value={script}
                  onChange={this.onScriptChanged}
                >
                  {source.scripts.map(entry => (
                    <option key={entry.name} value={entry.name}>
                      {entry.name}
                    </option>
                  ))}
                </Select>
              )}
              {sourceKind === 'npm' && (
                <pre className="run-command-preview">
                  {source.scripts.find(entry => entry.name === script)?.command}
                </pre>
              )}
              <TextBox
                label="Profile name"
                value={name}
                onValueChanged={this.onNameChanged}
              />
              <TextBox
                label="Arguments (optional)"
                value={args}
                onValueChanged={this.onArgumentsChanged}
                placeholder={'--message "hello world"'}
              />
              <TextBox
                label="Working directory"
                value={cwd}
                onValueChanged={this.onCwdChanged}
                readOnly={sourceKind === 'npm'}
              />
              <p>
                {sourceKind === 'npm'
                  ? 'npm runs the script in the selected package directory and uses your npm configuration.'
                  : 'Working directory is relative to the repository. PowerShell, Bash or the Windows command processor runs the selected script.'}
              </p>
              {preview.profile !== null && (
                <>
                  <p>Command to run</p>
                  <pre className="run-command-preview">
                    {preview.profile.run
                      .map(arg => (/\s/.test(arg) ? JSON.stringify(arg) : arg))
                      .join(' ')}
                  </pre>
                </>
              )}
            </>
          )}
        </DialogContent>
        <DialogFooter>
          <OkCancelButtonGroup
            okButtonText={busy ? 'Adding…' : 'Add profile'}
            okButtonDisabled={busy || preview.profile === null}
            cancelButtonDisabled={busy}
          />
        </DialogFooter>
      </Dialog>
    )
  }
}
