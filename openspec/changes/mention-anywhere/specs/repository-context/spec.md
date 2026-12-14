## MODIFIED Requirements

### Requirement: Open a repository
`repos open <repo>` and the stdio MCP tool `open_repo` SHALL take a repository id, title, alias or upstream name as an explicit argument and, in one call, return its resolution, its instruction-file pointers and its default bootstrap. Opening SHALL write only as clone on open allows. CLI and MCP SHALL return equal results when neither clones.

#### Scenario: Open by alias
- **WHEN** `https://github.com/example/orchard` is registered with alias `orchard`, its checkout tracks `AGENTS.md` and is recorded on this machine, and a caller runs `repos open orchard` and calls `open_repo` with `orchard`
- **THEN** both return the same result with the checkout path, the `AGENTS.md` pointer, the repository concept and the default tree

### Requirement: Unmapped repository
When a repository has no usable recorded checkout and opening does not clone or record one, opening SHALL succeed with status `missing`, the repository concept, no instruction files or tree, and `next` giving the exact `repos locate` and `repos clone` commands. With clone off (`--no-clone`, `clone: false`) it SHALL write nothing, search nothing and add no `clone` field.

#### Scenario: Not checked out here
- **WHEN** a caller opens a registered repository whose checkout is not recorded on this machine with `repos open --no-clone`
- **THEN** the result has status `missing`, the repository concept, `next` with both exact commands, no tree and no `clone` field, and `.state/checkouts.json` and the file system are unchanged

#### Scenario: Stale mapping
- **WHEN** a repository's recorded checkout directory has been deleted and a caller opens it with `--no-clone`
- **THEN** the result has status `missing` with both exact commands, and the stale record is left as it was

## ADDED Requirements

### Requirement: Clone on open
When a workspace hub's repository has no recorded checkout, or its recorded directory is gone, `repos open` SHALL by default clone its upstream into the `repos clone` default destination, record it, refresh the generated skills and return the located result with `clone.status` `cloned`. It SHALL use the hardened clone and never wait for a prompt.

#### Scenario: Mention clones and opens
- **WHEN** a workspace hub registers a repository whose resource is a local bare repository tracking `AGENTS.md`, nothing is recorded, the user's global git config sets a `core.hooksPath` hook writing a marker, and a caller runs `repos open` with its alias
- **THEN** the result has status `located`, `clone.status` `cloned`, the `AGENTS.md` pointer and the tree, the checkout is at `<home>/<name>`, `repos` and the `my-repos` skill report that path, and no marker file exists

#### Scenario: Stale record replaced by a clone
- **WHEN** a repository's recorded directory was deleted and a caller runs `repos open` for it
- **THEN** it is cloned to the default destination, the record names the new path, and the result is `located` with `clone.status` `cloned`

### Requirement: Clone on open over MCP
`open_repo` SHALL take `clone` (default true). It SHALL clone as `repos open` does only when the server runs with `--allow-write`; otherwise it SHALL return `missing` with `clone` `{status: skipped, code: WRITE_DISABLED}` and write nothing. `open_repo` SHALL stay local-only.

#### Scenario: Write-enabled server clones
- **WHEN** a stdio MCP server started with `--allow-write` is asked to `open_repo` an unrecorded workspace repository with a local bare upstream
- **THEN** the result is `located` with `clone.status` `cloned` and the checkout is recorded

#### Scenario: Read-only server does not clone
- **WHEN** a stdio MCP server without `--allow-write` is asked to `open_repo` the same repository
- **THEN** the result is `missing` with `clone.code` `WRITE_DISABLED`, both `next` commands, and nothing is created or recorded

#### Scenario: Clone off over MCP
- **WHEN** a stdio MCP server started with `--allow-write` is asked to `open_repo` the same repository with `clone: false`, and a caller runs `repos open --no-clone` for it
- **THEN** both results are equal, with status `missing` and no `clone` field, and nothing is created or recorded

### Requirement: Adopt the default checkout
When the default destination already holds a checkout's top whose remotes include the upstream and whose `HEAD` resolves, opening SHALL record it with `clone.status` `recorded` instead of cloning, reading it with checkout configuration disabled. Any other existing destination SHALL be refused with `DESTINATION_EXISTS`.

#### Scenario: Existing checkout at the default place
- **WHEN** `<home>/orchard` is a checkout of the registered upstream that nothing records, and a caller runs `repos open orchard`
- **THEN** the result is `located` with `clone.status` `recorded` and that path, and no clone ran

#### Scenario: Something else at the default place
- **WHEN** `<home>/orchard` is a plain directory, or a checkout of another upstream, and a caller runs `repos open orchard`
- **THEN** the result is `missing` with `clone` `{status: refused, code: DESTINATION_EXISTS}`, both `next` commands, and the directory and the record are unchanged

#### Scenario: Recording fails, then adoption
- **WHEN** opening clones an unrecorded workspace repository while `.state` is not writable, then `.state` is made writable and the caller opens it again
- **THEN** the first open fails with the write error and leaves the checkout at the default destination, and the second returns `located` with `clone.status` `recorded` and records that path

### Requirement: Clone on open refusals
Opening SHALL NOT auto-clone a mounted hub's repository (`CLONE_REFUSED`, reason `mounted`), an upstream other than https, ssh, scp-like or a workspace local or `file://` path (reason `transport`), or a name that is not one safe path segment (reason `destination`). Each SHALL return `missing` with `clone.status` `refused` before running git.

#### Scenario: Mounted repository is not cloned
- **WHEN** a fetched mount registers a repository with an https upstream and a caller runs `repos open` for it
- **THEN** the result is `missing` with `clone.code` `CLONE_REFUSED` and reason `mounted`, git is never invoked to clone, and nothing is created

#### Scenario: Plaintext transport is not cloned
- **WHEN** a workspace repository's upstream is `http://` or `git://` and a caller runs `repos open` for it
- **THEN** the result is `missing` with `clone.code` `CLONE_REFUSED` and reason `transport`, git is never invoked to clone, and nothing is created

#### Scenario: Unsafe destination name
- **WHEN** a workspace repository's upstream is a local path whose last segment is `..` or starts with `-`, and a caller runs `repos open` for it
- **THEN** the result is `missing` with `clone.code` `CLONE_REFUSED` and reason `destination`, and nothing is created

### Requirement: Clone on open failures
A failed clone SHALL leave no directory or record behind and SHALL return `missing` with `clone` `{status: failed, code: CLONE_FAILED, reason}`, where reason is `network error`, `authentication failed`, `not found` or `git failed`, never git's own output, and `next` with both commands.

#### Scenario: Unreachable upstream
- **WHEN** a workspace repository's upstream is `https://127.0.0.1:1/team/orchard`, or a local path that does not exist, and a caller runs `repos open` for it
- **THEN** the result is `missing` with `clone.reason` `network error` or `not found` respectively, no directory exists at the default destination, and `.state/checkouts.json` is unchanged

### Requirement: Remotely added repositories are not auto-cloned
`add_repo` over HTTP SHALL write `generated.via: remote` into the Repository concept. Opening SHALL NOT auto-clone a workspace repository whose concept has it (`CLONE_REFUSED`, reason `unreviewed`), and SHALL run no git. `repos clone` still clones it; once the person removes the line, opening clones it.

#### Scenario: Remote registration is not cloned on open
- **WHEN** an HTTP server started with `--allow-write` is asked to `add_repo` a repository with a local bare upstream, and a caller runs `repos open` for it, and `open_repo` on a stdio server with `--allow-write`
- **THEN** both return `missing` with `clone.code` `CLONE_REFUSED` and reason `unreviewed`, both `next` commands, git never invoked to clone, and nothing is created or recorded

#### Scenario: Review makes it clonable
- **WHEN** `repos clone` is run for that repository, or the person removes `via: remote` from its concept and a caller runs `repos open`
- **THEN** the checkout is cloned and recorded, with `clone.status` `cloned` for the open
