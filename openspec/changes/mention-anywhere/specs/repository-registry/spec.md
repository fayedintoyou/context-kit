## MODIFIED Requirements

### Requirement: Routing skill guidance
The routing skill's body SHALL tell agents to work in a repository's recorded path, not to search the filesystem for it, that `repos open` clones a missing workspace repository, to offer `repos clone` or `repos locate` when it stays missing, and to fetch each unfetched or broken mount with the exact `mounts fetch` command through the portable entry point, never by changing into the workspace. With no registered repositories it SHALL generate no routing skill unless a mount is unavailable.

#### Scenario: Missing checkout guidance
- **WHEN** the skill is rendered for a repository with no recorded path
- **THEN** its body lists that repository as missing, says `repos open` for it clones it, and gives the exact `repos clone` and `repos locate` commands for it

#### Scenario: No repositories
- **WHEN** a workspace has no Repository concepts and declares no mounts
- **THEN** no routing skill is generated

#### Scenario: Mount declared but not fetched
- **WHEN** a workspace declares a mount it has not fetched and registers one repository of its own, and the skill is rendered
- **THEN** its body names the mount with the exact `mounts fetch shared` command and its metadata lists the workspace's repository

#### Scenario: Only unfetched mounts
- **WHEN** a workspace with no Repository concepts of its own declares an unfetched mount, and a caller in an unrelated directory runs `context-kit --root <workspace> agents install` for both agents
- **THEN** each agent gets a `my-repos` skill whose body gives the exact `mounts fetch shared` command through the portable entry point, with no `cd` into the workspace

#### Scenario: Recovery from an unrelated directory
- **WHEN** a caller in an unrelated directory runs the fetch command exactly as that skill's body gives it, then `repos sync` the same way
- **THEN** the mount is fetched in the workspace, nothing is written to the unrelated directory, and the installed skill names the mount's repositories

## ADDED Requirements

### Requirement: Hardened clone
Every repository clone (`repos clone`, `repos setup`, clone on open; not the workspace clone in `setup --from`) SHALL run git with `--` before the upstream, hooks and submodule recursion off, and `GIT_ALLOW_PROTOCOL` set over any inherited value to https and ssh, adding file only for a workspace hub's local upstream and http and git only for an explicit clone, so no other transport or remote helper runs whatever the user's config allows.

#### Scenario: No hook runs during a clone
- **WHEN** the user's global git config sets an `init.templateDir` with a `post-checkout` hook and a `core.hooksPath` hook, each writing a marker, and a caller runs `repos clone` for one workspace repository with a local bare upstream and `repos setup --clone` for another
- **THEN** both clones succeed and no marker file exists

#### Scenario: A rewrite to ext is refused
- **WHEN** the user's global git config sets `protocol.ext.allow=always` and `protocol.foo.allow=always`, rewrites one registered https upstream to an `ext::` command and another to a `foo::` remote helper on `PATH`, each writing a marker, through `url.<base>.insteadOf`, and a caller runs `repos clone` for each
- **THEN** both clones fail with `CLONE_FAILED`, no marker file exists, and nothing is recorded or left at either destination

#### Scenario: A rewrite to a local path is refused
- **WHEN** the user's global git config sets `protocol.file.allow=always` and rewrites a registered https upstream to a local bare repository, and a caller runs `repos clone` for it
- **THEN** the clone fails with `CLONE_FAILED` and nothing is recorded or left at the destination

#### Scenario: Explicit clone keeps plaintext transports
- **WHEN** a workspace repository's upstream is `http://127.0.0.1:1/team/orchard` and a caller runs `repos clone` for it
- **THEN** it fails with `CLONE_FAILED` and reason `network error`, showing git attempted the transport rather than refusing it

#### Scenario: Command-like resources never register
- **WHEN** a workspace hub's Repository concept has resource `ext::sh -c touch% marker` or one starting with `-`, and a caller runs `validate` and `repos open` with its title
- **THEN** `validate` names the resource as not a git upstream, open fails with `UNKNOWN_REPOSITORY`, and no marker file exists

### Requirement: Repository names are one line
`add_repo` SHALL refuse a title, alias or description holding a line break, control, format or surrogate character (a title or alias also a backtick, a title also a square bracket), a name with no letter, number or symbol, and a title or alias that any workspace or mounted repository already answers to by id, title, alias or upstream name, compared by `nameKey`. The routing skill SHALL show every title, alias and keyword on one line, whoever wrote the concept.

#### Scenario: Hostile names are refused over HTTP
- **WHEN** an HTTP server started with `--allow-write` is asked to `add_repo` with a title, alias or description holding a newline, a zero-width or bidirectional character, a lone surrogate or, for names, a backtick, or with an alias that is another repository's upstream name
- **THEN** each call fails with `INVALID_INPUT` or `REPOSITORY_EXISTS`, and no concept is written

#### Scenario: A hand-edited name renders on one line
- **WHEN** a workspace Repository concept's title, alias and keyword each hold a newline and a Markdown heading
- **THEN** the generated `my-repos` skill shows each on one line and gains no heading

#### Scenario: A mounted repository's names are not claimed
- **WHEN** an HTTP server started with `--allow-write` is asked to `add_repo` with an alias, title or upstream a mounted repository already has, in any case or fullwidth spelling
- **THEN** each call fails with `REPOSITORY_EXISTS`, nothing is written, and the name still opens the mounted repository
