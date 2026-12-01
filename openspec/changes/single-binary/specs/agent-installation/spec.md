## ADDED Requirements

### Requirement: Installed from the executable
When the executable runs `agents install`, the launcher, MCP registrations, pull hooks and merge tripwire SHALL run that executable by absolute path, with `mcp` or `merge-guard` as its first argument for the server and the tripwire, and the launcher SHALL fail with `LAUNCHER_BROKEN` once the executable is gone.

#### Scenario: Entry points name the executable
- **WHEN** the executable installs a workspace checkout for Claude Code and Codex
- **THEN** each MCP registration runs `<executable> mcp --root <workspace>`, the tripwire runs `<executable> merge-guard`, the pull hooks run `<executable> --root <workspace> repos sync`, and the launcher lists the workspace's repositories from another directory

#### Scenario: Executable gone
- **WHEN** the executable that installed a workspace is deleted
- **THEN** the launcher fails with `LAUNCHER_BROKEN` naming that path, and `agents status` reports the MCP registrations `broken`

### Requirement: Setup from the executable
`setup <dir>` and `setup --from` run from the executable SHALL need no npm or Node: they SHALL install the workspace's pinned release into the store, run that stored executable's `agents install` (and for `--from`, `repos setup`), and report `core` as the stored executable's path.

#### Scenario: Create with the executable
- **WHEN** the executable runs `setup <dir>` with no `npm` or `node` on `PATH`
- **THEN** the workspace pins the executable's release, the store holds it, and the launcher and MCP registrations run the stored executable

#### Scenario: Join with the executable
- **WHEN** the executable runs `setup --from` for a workspace repository pinned to its own release, with no `npm` or `node` on `PATH` and no release server
- **THEN** the clone's agents are installed by the stored executable, `repos setup` ran, and the result's `core` names the stored executable
