# core-executable Specification

## Purpose
Ship the Context Kit core as one self-contained executable per platform, so a machine runs the CLI, the MCP server and OpenSpec without Node.js, and workspaces pin released executables that are installed and verified deliberately.

## Requirements

### Requirement: Self-contained executable
The core SHALL build into one executable per supported platform (macOS arm64 and x64, Linux arm64 and x64, Windows x64) that runs every CLI command, the MCP server as `context-kit mcp` and the merge tripwire as `context-kit merge-guard`, with no Node.js on the machine.

#### Scenario: Run without Node
- **WHEN** the executable runs `init`, `capture` and `search` for a new workspace, and an MCP client starts it with `mcp --root <workspace>`, all with a `PATH` that holds no `node`
- **THEN** each command succeeds, the search finds the captured note, and the client lists the workspace's hub

#### Scenario: Tripwire from the executable
- **WHEN** `context-kit merge-guard` reads a Claude Code Bash hook payload for a raw `gh` pull request merge
- **THEN** it denies the command and names `context-kit pr land`

### Requirement: No Bun configuration from the directory
The executable, and the OpenSpec it runs, SHALL ignore `bunfig.toml` and `.env` files in the working directory and in the workspace or repository it reads, so a checkout can't make the executable run code or change its environment.

#### Scenario: Bun files ignored
- **WHEN** the working directory and a repository with canonical specs each hold a `bunfig.toml` whose preload writes a marker file and a `.env` setting a variable, and the executable runs `list`, `merge-guard` and `specs list` there
- **THEN** every command succeeds and no marker file exists

### Requirement: Embedded core files
The executable SHALL carry the core's own files (bundled skills, addon manifests, help references, the example hub, `package.json`) byte for byte, and write them once to a per-user directory named by version and digest under `$XDG_DATA_HOME/context-kit/core/` (else `%LOCALAPPDATA%` on Windows, else `~/.local/share`), never using a partial copy. An unwritable directory SHALL fail `CORE_FILES_UNWRITABLE`.

#### Scenario: Core files on disk
- **WHEN** the executable runs `agents install --link` for Claude Code, then `help addons-and-install`, then `agents install --link` again
- **THEN** the installed bundled skills are links into that directory's `skills/`, help returns the reference's text, and the second install reports the skills unchanged

#### Scenario: Unwritable data directory
- **WHEN** `XDG_DATA_HOME` names a path where the directory can't be created, such as a regular file, and the executable runs `list`
- **THEN** it fails with `CORE_FILES_UNWRITABLE` naming that directory, as JSON on stderr

### Requirement: OpenSpec in the executable
The executable SHALL carry its pinned OpenSpec CLI, with its schemas, as one bundled script and run it as its own Bun runtime, so every `specs` command and tool works without Node or npm and gives the results the npm package gives.

#### Scenario: Specs without Node
- **WHEN** the executable, with no `node` on `PATH`, runs `specs list`, `specs read` and `specs archive --ready` in a repository with canonical specs, one finished change with spec deltas and one finished change marked `skip_specs`
- **THEN** the list and read match the canonical spec, and both changes are archived, the first into the spec

### Requirement: Core version
`version` SHALL report the running core's version and runtime (`node` with its core directory, or `executable` with the executable's path) and, for a workspace root, its core pin and the release the pin names, or `unreleased` when it names none.

#### Scenario: Version of the executable
- **WHEN** the executable runs `version --root` for a workspace it initialized, and for a workspace pinned to a commit
- **THEN** it reports its version, runtime `executable` and its path, the first pin's release as its own version, and the second as `unreleased`

#### Scenario: Version under Node
- **WHEN** the core runs `version` under Node
- **THEN** it reports the version in its `package.json`, runtime `node` and its core directory

### Requirement: Release pins
A core pin (`context-kit` in a workspace's `package.json`) SHALL name a release when it is a GitHub repository at a tag `v<version>`. `init` and `setup` SHALL pin a release when the core is one: from the executable, its own; under Node, a clean checkout at its version's tag, or for `setup` an installed copy whose version's tag exists.

#### Scenario: New workspace pin
- **WHEN** the executable runs `init` for a new workspace
- **THEN** its `package.json` pins `context-kit` to `github:fayedintoyou/context-kit#v<the executable's version>`

#### Scenario: Node init at a release tag
- **WHEN** a clean checkout of the core whose HEAD is tagged `v<its version>` runs `init` under Node
- **THEN** the new workspace pins `context-kit` to that tag rather than the commit

#### Scenario: Node setup from an installed release
- **WHEN** a copy of the core that is not a git checkout, whose repository has the tag `v<its version>`, runs `setup` under Node
- **THEN** the new workspace pins `context-kit` to that tag

### Requirement: Executable store
The executable SHALL install a release into `<data>/context-kit/versions/<owner>/<repo>/<version>/`, copying its own file when it is that release and otherwise downloading the platform's asset from the pin's GitHub release (or `CONTEXT_KIT_RELEASE_URL`) and checking it against the release's `SHA256SUMS`. A mismatch SHALL fail `CHECKSUM_MISMATCH`, installing nothing. A stored version is never replaced.

#### Scenario: Pinned release downloaded
- **WHEN** a workspace pins a release other than the executable's, a local release server serves that release's asset and `SHA256SUMS`, and the executable runs `agents install` for the workspace twice
- **THEN** the release is in the store, the workspace's MCP registrations run the stored executable, and the server served the asset once

#### Scenario: Checksum mismatch
- **WHEN** the served asset does not match its line in `SHA256SUMS`
- **THEN** `agents install` fails with `CHECKSUM_MISMATCH`, the store holds no executable for that version, and nothing is installed

### Requirement: Installs follow the pin
`agents install` run from the executable SHALL run from the store: as the workspace's pinned release, or its own release when the workspace pins none, installing it first, then running that stored executable unless it is the one running. A pin that names no release, such as a commit, SHALL fail `CORE_UNRELEASED` before anything is written.

#### Scenario: Install from a download
- **WHEN** an executable outside the store runs `agents install` for a workspace pinned to its own release
- **THEN** its release is in the store, and the launcher and MCP registrations run the stored executable, not the download

#### Scenario: Pinned to a commit
- **WHEN** a workspace pins `context-kit` to `github:fayedintoyou/context-kit#<commit>` and the executable runs `agents install`
- **THEN** it fails with `CORE_UNRELEASED`, naming the npm install for that pin, and no launcher, skill or registration is written
