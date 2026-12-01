## MODIFIED Requirements

### Requirement: One-command setup
`setup <dir>` SHALL create a workspace pinned to a core version and install that core (by npm, or from the executable into its store) and its agents. `setup --from <git-source> [<dir>]` SHALL instead clone it (default `~/<repository name>`), install its pinned core, run `agents install` with the given options, then `repos setup`. A clone of that source as target SHALL be reused as a repair; another non-empty target SHALL fail `TARGET_EXISTS` before writing. Output SHALL omit credentials.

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

#### Scenario: Create with the executable
- **WHEN** the executable runs `setup <dir>` with no `npm` or `node` on `PATH`
- **THEN** the workspace pins the executable's release, the store holds it, the launcher and MCP registrations run the stored executable, and the result's `core` names it

#### Scenario: Join with the executable
- **WHEN** the executable runs `setup --from` for a workspace repository pinned to its own release, with no `npm` or `node` on `PATH` and no release server
- **THEN** the clone's agents are installed by the stored executable, `repos setup` ran, and the result's `core` names the stored executable

#### Scenario: Join a workspace pinned to a commit
- **WHEN** the executable runs `setup --from` for a workspace repository whose pin names a commit
- **THEN** it fails with `CORE_UNRELEASED` naming the npm path and how to re-pin, the clone is kept, and no agent install ran

## ADDED Requirements

### Requirement: Installed from the executable
When the executable runs `agents install`, the launcher, MCP registrations, pull hooks and merge tripwire SHALL run it by absolute path (`mcp` first for the server; `merge-guard --root <workspace>` for the tripwire, which each workspace owns by its root), and the launcher SHALL fail with `LAUNCHER_BROKEN` once the executable is gone.

#### Scenario: Entry points name the executable
- **WHEN** the executable installs a workspace checkout for Claude Code and Codex
- **THEN** each MCP registration runs `<executable> mcp --root <workspace>`, the tripwire runs `<executable> merge-guard --root <workspace>`, the pull hooks run `<executable> --root <workspace> repos sync`, and the launcher lists the workspace's repositories from another directory

#### Scenario: Tripwire per workspace
- **WHEN** two workspaces are installed for Claude Code at user scope by the same executable, and the first is uninstalled
- **THEN** the settings hold both tripwire entries after the installs, and the second workspace's entry is still there and reported installed after the uninstall

#### Scenario: Executable gone
- **WHEN** the executable that the installed entry points name is deleted
- **THEN** the launcher fails with `LAUNCHER_BROKEN` naming that path, and `agents status` reports the MCP registrations `broken`
