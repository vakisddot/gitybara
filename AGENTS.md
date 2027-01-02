# Gitybara

A fork of GitHub Desktop (Electron, TypeScript, React), renamed Gitybara. Read
`.github/copilot-instructions.md` for the code style and conventions.

## Running the app

- Use the Dev profile (npm start). Keep the two profile files in .gitybara/run.json
  and .claude/run.json identical.
- Run npm ci to install dependencies. Electron Forge packages a missing dev
  build on first start and watches the source while the app runs.
- Rebuild with npm run build:dev after changes to app identity or native assets.
  The Windows development build lives in dist/Gitybara-dev-win32-x64.
- Both build:dev and build:prod clear dist before packaging.

## Checking changes

- Types: `npx tsc --noEmit -p .` (about 20 seconds). For `script/`: `npx tsc --noEmit -p script/tsconfig.json`.
- Tests: `node script/test.mjs <file or folder>`. Run the tests for what you touched.
  On Windows, use Git Bash for the full suite. Some tests create symbolic links.
- Format: `npx prettier --write <files>`.
- Lint: `npx eslint --rulesdir ./eslint-rules <files>`.
- Before pushing, run `npm run lint` (Prettier and ESLint over the whole repo). CI runs the same
  check and fails on any error.

## Releasing

- Change the version only when asked, to the version you were given. If none was given, ask.
  Keep app/package.json and app/package-lock.json in sync. Commit it on its own as "Set the app version to X.Y.Z" and push.
- Tag that commit `vX.Y.Z` and push the tag. `.github/workflows/release.yml` checks that the tag
  matches the version, builds the Windows installer and creates a draft release.
- When the run finishes, check the draft and publish it (`gh release edit vX.Y.Z --draft=false`).
  Installed apps update from the latest published release, so a draft reaches no one.

## Working in this repo

- The IDE view and the Gitybara diff display (once called Full file) are in
  `app/src/ui/changes/ide/`, with styles in `app/styles/ui/changes/_ide-file-viewer.scss`.
- Other people's changes may be in the working tree. Check `git status` first, stage files by
  name (not `git add -A`), and don't revert changes you didn't make.
- Don't commit, push or rename the app unless asked.
- The repo is public. Everything pushed (code, comments, commit messages, PR text, release
  notes) can be read by anyone. Don't include anything that isn't about Gitybara itself, such as
  names or paths from other projects or details of the machine you work on, without asking first.
