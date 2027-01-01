<h1 align="center">Gitybara</h1>

<p align="center">
  <img src="app/static/logos/gitybara.svg" width="144" height="144" alt="Gitybara capybara logo" />
</p>

<p align="center">
  <strong>Review changes. Browse files. Edit code.</strong><br />
  All in one Git app.
</p>

<p align="center">
  <a href="#what-gitybara-adds">Features</a> &middot;
  <a href="#run-it-locally">Run locally</a> &middot;
  <a href="#work-on-gitybara">Contribute</a> &middot;
  <a href="#credits-and-license">License</a>
</p>

---

Gitybara is a version of [GitHub Desktop](https://github.com/desktop/desktop)
with a built-in code editor, a file browser, and more ways to review changes. It
keeps the familiar tools for commits, branches, and pull requests.

## What Gitybara adds

| Feature              | What you can do                                                                         |
| -------------------- | --------------------------------------------------------------------------------------- |
| **Files tab**        | Browse your repository by folder. Filter the file list to find what you need.           |
| **Code editing**     | Edit and save text files inside the app. Hide blocks of code to focus on what you need. |
| **Full-file review** | See changes in the whole file. Show the old lines and jump between changes.             |
| **Text search**      | Find text in the open file and move between matches.                                    |
| **Favorites**        | Star a repo in the picker to keep it at the top. Stars stay local to Gitybara.          |
| **Clearer previews** | Preview SVG images and browse changed files in a folder tree, including in History.     |
| **Catppuccin Mocha** | Choose a dark theme with soft colors in the appearance settings.                        |
| **Chat reviews**     | Comment on lines of a diff and send the review to a Codex or Claude Code chat.          |

## Reviews for Codex and Claude Code

In the Gitybara view in Changes or History, click the **+** next to a line
or right-click it to leave a comment. Gitybara keeps your comments until you
send or discard the review, even when you close the app.

Open **Send review…** and choose a provider and a chat. Gitybara remembers
your provider across repositories. It lists chats for the repository and its
worktrees, suggesting the most recent one on the current branch. The review
includes each comment's file, line and code, plus an optional note. **Copy as
prompt** lets you paste it into any chat without clearing your comments.

### Codex

Install the Codex CLI on your PATH and sign in. **Queue review** adds a
follow-up to the selected chat. The list includes saved chats, so reopen
the chat in Codex if it's closed. This requires a CLI version that supports
the experimental `thread/queue/add` method in the
[Codex app server](https://learn.chatgpt.com/docs/app-server).

### Claude Code

**Send** delivers the review to a running [Claude Code](https://code.claude.com)
chat using
[cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging),
so the chat needs Claude Code 2.1.234 or later on Windows (2.1.224 on macOS and
Linux). The Claude app can't ask whether to accept a message, so add this to
your Claude Code user settings (`~/.claude/settings.json`):

```json
{ "crossSessionInbound": "accept" }
```

This lets other programs and chats on your computer send messages to your
chats without asking. The format of the message is not documented by Claude
Code yet, so this feature is experimental and may need an update after a new
version of Claude Code.

## Run it locally

Use the Node.js version in [`.nvmrc`](.nvmrc). Yarn is included in this
repository. On Windows, you also need Git, Python 3, and the Visual C++ Build
Tools. See the [setup guides](docs/contributing/setup.md) for more help with
your system. Those guides come from GitHub Desktop and still use its name.

Clone this repository, open a terminal in its folder, and run:

```sh
node vendor/yarn-1.21.1.js install
node vendor/yarn-1.21.1.js build:dev
node vendor/yarn-1.21.1.js start
```

Build once before starting the app. After that, use the last command to start
it. On Windows x64, the build is in `dist/Gitybara-dev-win32-x64`.

> **Build notes:** `build:dev` clears the `dist` folder before building. The dev
> server uses port 3000 by default. Stop it before starting another copy.

## Run repository apps

The toolbar Run controls use profiles from `.gitybara/run.json`. The selected
profile and current branch appear beside **Run**. While building or running,
the controls show the profile and branch you started from, even if you
switch branches. Hover for the full names. Switching repositories shows that
repository's run. A detached HEAD shows the short commit ID.

With no configuration, **Run** opens a menu with setup options. Choose **Add run
profile…** to select either a script file (`.ps1`, `.cmd`, `.bat`, or `.sh`) or an
npm script from a `package.json` file. Review the command, name the profile, and
optionally add arguments. Script files use a working directory relative to the
repository. npm commands run from the selected package's directory. The required
interpreter or npm must be installed on PATH. PowerShell scripts follow the
machine's execution policy. Adding a profile does not run it.

Profiles reference the original script file or npm task, so changes to their
contents apply on the next run. Imports preserve existing profiles and other
configuration fields. Gitybara skips a command already in the same working
directory and numbers new profiles when their names are taken.

For .NET, choose the separate **Import .NET launch profiles…** menu item. Select
`Properties/launchSettings.json` for C# or F#, or `My Project/launchSettings.json`
for Visual Basic. Choose the project if more than one is listed, then select
the profiles to import.

Imported `Project` profiles invoke
`dotnet run --project <project> --launch-profile <profile>`. Install the .NET SDK
on your PATH. Gitybara starts `dotnet run` in the repository directory. The SDK
builds the project and reads the original profile's arguments, environment
variables and application URLs on each run.

Before launching a command in this exact format, Gitybara checks that the
project and its named profile still exist in the current checkout. If the
profile is missing or unsupported, opening the Run menu shows why the run
was blocked. Switch branches or update the reference to try again.

This launches the application without attaching Visual Studio's debugger.
Browser launching, `workingDirectory` overrides, and Visual Studio extension
settings are not reproduced. Other providers, including IIS Express, Docker,
and `Executable`, are shown as unsupported in the importer. See Microsoft's
[dotnet run documentation](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-run)
for CLI launch-profile behavior.

## Work on Gitybara

The app uses TypeScript, React, and Electron.

| Folder                                               | What is there                |
| ---------------------------------------------------- | ---------------------------- |
| [`app/src/`](app/src/)                               | App code                     |
| [`app/src/ui/changes/ide/`](app/src/ui/changes/ide/) | File browser and code editor |
| [`app/styles/`](app/styles/)                         | Styles and themes            |
| [`app/test/`](app/test/)                             | App tests                    |
| [`script/`](script/)                                 | Build and test tools         |

Read the [code guide](.github/copilot-instructions.md) before making changes.
Check types with:

```sh
npx tsc --noEmit -p .
```

Run tests for the file or folder you changed:

```sh
node script/test.mjs <file-or-folder>
```

For build script changes, also run `npx tsc --noEmit -p script/tsconfig.json`.

## Credits and license

Built on the work of the
[GitHub Desktop contributors](https://github.com/desktop/desktop). Gitybara is a
separate project, not an official GitHub app.

The code is under the [MIT license](LICENSE). GitHub's names and logos remain
GitHub's trademarks and are not covered by that license.
