## MODIFIED Requirements

### Requirement: One-command setup
`setup <dir>` SHALL create a workspace pinned to a core commit, install its dependencies and its agents. `setup --from <git-source> [<dir>]` SHALL instead clone that workspace (default `~/<repository name>`), install its pinned core, run `agents install` with the given options, then `repos setup`. A clone of that source as target SHALL be reused as a repair; any other non-empty target SHALL fail `TARGET_EXISTS` before writing. Output SHALL omit source credentials.

#### Scenario: Set up a workspace
- **WHEN** a caller runs setup for a new directory with a local core source and selected addons
- **THEN** the instance pins that core, enables those addons, and its agents install has run

#### Scenario: Join a workspace
- **WHEN** a workspace with a registered repository is pushed to a git source, that repository is checked out under the home directory, and a caller runs `setup --from` that source into a new directory
- **THEN** the directory is a clone of the source with its pinned core installed, the agents install has run, the routing skill names the repository, and the result reports that checkout recorded

#### Scenario: Rerun repairs
- **WHEN** a caller runs `setup --from` a source into a directory already holding a clone of it, after an installed skill copy was deleted
- **THEN** nothing is cloned, the result reports the clone reused, and the deleted skill is installed again

#### Scenario: Occupied target
- **WHEN** a caller runs `setup --from` a source into a non-empty directory that is not a clone of it, with credentials in the source URL
- **THEN** the command fails with `TARGET_EXISTS` naming the directory, the directory is unchanged, and neither output stream contains the credentials

## ADDED Requirements

### Requirement: Windows launcher
On Windows, `agents install` SHALL also write a managed `context-kit.cmd` beside the `context-kit` launcher, running the same core and root under the same ownership, conflict, moved-workspace and uninstall rules. Status SHALL report both, and whether `context-kit.cmd` resolves on `PATH` with a PowerShell remedy; the routing skill SHALL give a PowerShell form of its command.

#### Scenario: Run from anywhere on Windows
- **WHEN** agents are installed on Windows and a caller runs `context-kit.cmd repos` through `cmd` from an unrelated directory, then uninstalls
- **THEN** it lists the workspace's repositories, status reports both launchers installed, the routing skill contains an `& '...context-kit.cmd'` command, and uninstall removes both

### Requirement: Commands on Windows
On Windows, the installer SHALL find npm and each harness CLI on `PATH` through `PATHEXT`, run `.cmd`/`.bat` shims without shell interpretation of their arguments, treat a harness with no match as missing, and use the user's profile directory when `HOME` is unset.

#### Scenario: Harness CLIs as shims
- **WHEN** a caller on Windows installs for Claude Code and Codex with `claude` on `PATH` only as `claude.exe` and `codex` only as a `.cmd` shim, the workspace path containing spaces and `&`
- **THEN** each CLI received the MCP registration arguments exactly, and status reports both registrations installed

#### Scenario: No HOME
- **WHEN** a caller on Windows installs with `HOME` unset and `USERPROFILE` set to a temporary directory
- **THEN** the skills and launchers are under that directory, and status reports them installed
