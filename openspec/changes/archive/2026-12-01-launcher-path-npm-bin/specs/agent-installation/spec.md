## MODIFIED Requirements

### Requirement: Launcher
`agents install` SHALL write a managed `context-kit` launcher into `$XDG_BIN_HOME`, or `~/.local/bin` without it, that runs this workspace's pinned core against its root from any directory. It SHALL not overwrite a file it did not write unless forced, SHALL report whether that directory is on `PATH`, ignoring the `node_modules/.bin` directories npm and npx put first, and uninstall SHALL remove it when unchanged.

#### Scenario: Run from anywhere
- **WHEN** agents are installed and a caller runs the launcher with `repos` from an unrelated directory
- **THEN** it lists the workspace's repositories, and status reports the launcher installed and whether its directory is on `PATH`

#### Scenario: Foreign launcher
- **WHEN** a `context-kit` file that Context Kit did not write is already in that directory
- **THEN** install leaves it unchanged and reports a conflict naming it and how to force, and uninstall leaves it

#### Scenario: Under npm run or npx
- **WHEN** the launcher's directory is on `PATH` and a `node_modules/.bin` directory holding a `context-kit` command comes before it, as under `npm run` or `npx`, and a caller installs and asks for status
- **THEN** both report the launcher on `PATH`
