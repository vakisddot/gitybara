import * as React from 'react'
import {
  IAppRunnerStatus,
  IRunProfile,
  RunConfigResult,
  describeRunBranch,
  idleStatus,
  runConfigPath,
} from '../../lib/app-runner'
import { Tip } from '../../models/tip'
import * as ipcRenderer from '../../lib/ipc-renderer'
import { Button } from '../lib/button'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { ToolbarButton, ToolbarButtonStyle } from './button'
import {
  DropdownState,
  ToolbarDropdown,
  ToolbarDropdownStyle,
} from './dropdown'

interface IRunButtonProps {
  /** The absolute path of the current repository. */
  readonly repositoryPath: string
  readonly currentTip: Tip
  readonly onImport: (onImported: (message: string) => void) => void
  readonly onAddProfile: (onImported: (message: string) => void) => void

  /** Whether the profile dropdown traps focus. Off while a dialog is open. */
  readonly enableFocusTrap: boolean
}

interface IRunButtonState {
  readonly config: RunConfigResult
  readonly status: IAppRunnerStatus

  /** The name of the profile the button starts. Defaults to the first one. */
  readonly selectedProfile: string | null
  readonly isDropdownOpen: boolean
  readonly importMessage: string | null
}

/** Wider than the button, so that the commands in the list are readable. */
const ProfileListStyle: React.CSSProperties = {
  width: 340,
  maxWidth: '100%',
  marginLeft: 0,
  right: 0,
}

/** What a profile will run, for people to check before they start it. */
function describeCommands(profile: IRunProfile) {
  const commands = [profile.build, profile.run].filter(
    (command): command is ReadonlyArray<string> => command !== undefined
  )
  return commands
    .map(command =>
      command.map(arg => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')
    )
    .join(' → ')
}

interface IRunProfileItemProps {
  readonly profile: IRunProfile
  readonly isSelected: boolean
  readonly onSelected: (profile: IRunProfile) => void
}

/** One profile in the list to pick from. */
class RunProfileItem extends React.Component<IRunProfileItemProps> {
  private onClick = () => this.props.onSelected(this.props.profile)

  public render() {
    const { profile, isSelected } = this.props

    return (
      <Button className="push-pull-dropdown-item" onClick={this.onClick}>
        <Octicon symbol={isSelected ? octicons.check : octicons.play} />
        <div className="text-container">
          <div className="title">{profile.name}</div>
          <div className="detail">{describeCommands(profile)}</div>
        </div>
      </Button>
    )
  }
}

/**
 * A toolbar button that builds and runs the app in the current repository,
 * as described by the repository's run config.
 *
 * Offers configuration guidance and optional imports when there is no config.
 */
export class RunButton extends React.Component<
  IRunButtonProps,
  IRunButtonState
> {
  private isUnmounted = false
  private hasReceivedStatus = false
  private configRequest = 0

  public constructor(props: IRunButtonProps) {
    super(props)
    this.state = {
      config: { kind: 'missing' },
      status: idleStatus,
      selectedProfile: null,
      isDropdownOpen: false,
      importMessage: null,
    }
  }

  public componentDidMount() {
    ipcRenderer.on('app-runner-status', this.onStatusChanged)
    // The config is edited outside the app, so look again on coming back to it.
    window.addEventListener('focus', this.loadConfig)

    this.loadConfig()
    ipcRenderer
      .invoke('app-runner-get-status', this.props.repositoryPath)
      .then(status => {
        // A status event can arrive while this initial request is in flight.
        if (!this.hasReceivedStatus) {
          this.setStatus(status)
        }
      })
  }

  public componentWillUnmount() {
    this.isUnmounted = true
    ipcRenderer.removeListener('app-runner-status', this.onStatusChanged)
    window.removeEventListener('focus', this.loadConfig)
  }

  public componentDidUpdate(prevProps: IRunButtonProps) {
    // Checking out a branch in Gitybara doesn't cause a window focus event.
    if (
      describeRunBranch(prevProps.currentTip) !==
      describeRunBranch(this.props.currentTip)
    ) {
      this.loadConfig()
    }
  }

  private setStatus(status: IAppRunnerStatus) {
    if (!this.isUnmounted) {
      this.setState({ status })
    }
  }

  private onStatusChanged = (
    _: unknown,
    repositoryPath: string,
    status: IAppRunnerStatus
  ) => {
    if (repositoryPath === this.props.repositoryPath) {
      this.hasReceivedStatus = true
      this.setStatus(status)
    }
  }

  private loadConfig = async () => {
    const request = ++this.configRequest
    const config = await ipcRenderer.invoke(
      'app-runner-get-config',
      this.props.repositoryPath
    )
    if (!this.isUnmounted && request === this.configRequest) {
      this.setState({ config })
    }
  }

  private getSelectedProfile(profiles: ReadonlyArray<IRunProfile>) {
    return (
      profiles.find(p => p.name === this.state.selectedProfile) ?? profiles[0]
    )
  }

  private onStartClick = () => {
    const { config } = this.state
    if (config.kind === 'ok') {
      this.setState({ importMessage: null })
      ipcRenderer.invoke(
        'app-runner-start',
        this.props.repositoryPath,
        this.getSelectedProfile(config.profiles).name
      )
    }
  }

  private stop = () => {
    ipcRenderer.invoke('app-runner-stop', this.props.repositoryPath)
  }

  private onDropdownStateChanged = (state: DropdownState) => {
    this.setState({ isDropdownOpen: state === 'open' })
  }

  private onProfileSelected = (profile: IRunProfile) => {
    this.setState({
      selectedProfile: profile.name,
      isDropdownOpen: false,
      status: idleStatus,
      importMessage: null,
    })
  }

  private onSetupClick = () => {
    this.setState(state => ({ isDropdownOpen: !state.isDropdownOpen }))
  }

  private openImport = () => {
    this.setState({
      isDropdownOpen: false,
      importMessage: null,
    })
    this.props.onImport(this.onImported)
  }

  private openAddProfile = () => {
    this.setState({ isDropdownOpen: false, importMessage: null })
    this.props.onAddProfile(this.onImported)
  }

  private onImported = (importMessage: string) => {
    if (!this.isUnmounted) {
      this.setState(state => ({
        importMessage,
        status: state.status.phase === 'idle' ? idleStatus : state.status,
      }))
      this.loadConfig()
    }
  }

  private renderDescription(profile: string, branch: string) {
    return (
      <span className="run-description">
        <span className="run-profile">{profile}</span>
        <span aria-hidden={true}> · </span>
        <span className="run-branch">{branch}</span>
      </span>
    )
  }

  private renderProfiles = () => {
    const { config } = this.state
    const profiles = config.kind === 'ok' ? config.profiles : []
    const selected =
      profiles.length > 0 ? this.getSelectedProfile(profiles) : undefined

    // This borrows the push and pull dropdown's list of buttons.
    return (
      <div className="push-pull-dropdown run-dropdown">
        {this.state.status.error && (
          <p role="alert">{this.state.status.error}</p>
        )}
        {profiles.length === 0 && (
          <p className="run-configuration-hint">
            Add a profile from a script or package.json command, or configure
            commands in <code>{runConfigPath}</code>.
          </p>
        )}
        {profiles.map(profile => (
          <RunProfileItem
            key={profile.name}
            profile={profile}
            isSelected={profile === selected}
            onSelected={this.onProfileSelected}
          />
        ))}
        <Button
          className="push-pull-dropdown-item"
          onClick={this.openAddProfile}
        >
          Add run profile…
        </Button>
        <Button className="push-pull-dropdown-item" onClick={this.openImport}>
          Import .NET launch profiles…
        </Button>
        {this.state.importMessage !== null && (
          <p role="status">{this.state.importMessage}</p>
        )}
      </div>
    )
  }

  private renderRunning(status: IAppRunnerStatus) {
    const isBuilding = status.phase === 'building'
    const description = `${status.profile} · ${
      status.branch ?? 'Branch unavailable'
    }`

    return (
      <ToolbarButton
        className="run-button"
        style={ToolbarButtonStyle.Subtitle}
        icon={octicons.squareFill}
        title={isBuilding ? 'Building…' : 'Stop'}
        description={this.renderDescription(
          status.profile ?? 'Run',
          status.branch ?? 'Branch unavailable'
        )}
        tooltip={`${isBuilding ? 'Cancel build' : 'Stop'}: ${description}`}
        onClick={this.stop}
      />
    )
  }

  private renderStart(profiles: ReadonlyArray<IRunProfile>) {
    const { status, isDropdownOpen } = this.state
    const profile = this.getSelectedProfile(profiles)
    const description = `${profile.name} · ${describeRunBranch(
      this.props.currentTip
    )}`

    return (
      <ToolbarDropdown
        buttonClassName="run-button"
        style={ToolbarButtonStyle.Subtitle}
        dropdownStyle={ToolbarDropdownStyle.MultiOption}
        icon={status.error ? octicons.alert : octicons.play}
        title={status.error ? 'Retry Run' : 'Run'}
        description={this.renderDescription(
          profile.name,
          describeRunBranch(this.props.currentTip)
        )}
        tooltip={`${description}\n${
          status.error ?? this.state.importMessage ?? describeCommands(profile)
        }`}
        onClick={this.onStartClick}
        ariaLabel="Run profiles"
        showDisclosureArrow={true}
        dropdownState={isDropdownOpen ? 'open' : 'closed'}
        onDropdownStateChanged={this.onDropdownStateChanged}
        dropdownContentRenderer={this.renderProfiles}
        foldoutStyleOverrides={ProfileListStyle}
        enableFocusTrap={this.props.enableFocusTrap}
      />
    )
  }

  private renderBody() {
    const { config, status } = this.state

    if (status.phase !== 'idle') {
      return this.renderRunning(status)
    }

    switch (config.kind) {
      case 'missing':
        return (
          <ToolbarDropdown
            buttonClassName="run-button"
            style={ToolbarButtonStyle.Subtitle}
            dropdownStyle={ToolbarDropdownStyle.MultiOption}
            icon={octicons.play}
            title="Run"
            description="No profiles configured"
            tooltip="Configure run profiles for this repository"
            ariaLabel="Run options"
            onClick={this.onSetupClick}
            dropdownState={this.state.isDropdownOpen ? 'open' : 'closed'}
            onDropdownStateChanged={this.onDropdownStateChanged}
            dropdownContentRenderer={this.renderProfiles}
            foldoutStyleOverrides={ProfileListStyle}
            enableFocusTrap={this.props.enableFocusTrap}
          />
        )
      case 'invalid':
        return (
          <ToolbarButton
            className="run-button"
            style={ToolbarButtonStyle.Subtitle}
            icon={octicons.alert}
            title="Run"
            description={`Fix ${runConfigPath}`}
            tooltip={config.message}
          />
        )
      case 'ok':
        return this.renderStart(config.profiles)
    }
  }

  public render() {
    const body = this.renderBody()
    return <div className="run-button-container">{body}</div>
  }
}
