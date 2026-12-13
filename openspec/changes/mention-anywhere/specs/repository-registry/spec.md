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
Every clone (`repos clone`, `repos setup`, clone on open) SHALL run git with `--` before the upstream, hooks and submodule recursion off, no prompts, and an explicit protocol allowlist: https and ssh always, file only for a workspace hub's local upstream, http and git only for an explicit clone, never ext or fd, whatever the user's config rewrites to.

#### Scenario: No hook runs during a clone
- **WHEN** the user's global git config sets an `init.templateDir` with a `post-checkout` hook and a `core.hooksPath` hook, each writing a marker, and a caller runs `repos clone` and `repos open` for workspace repositories with local bare upstreams
- **THEN** both clones succeed and no marker file exists

#### Scenario: A rewrite to ext is refused
- **WHEN** the user's global git config sets `protocol.ext.allow=always` and rewrites a registered https upstream to an `ext::` command that writes a marker, through `url.<base>.insteadOf`, and a caller runs `repos clone` for it
- **THEN** the clone fails with `CLONE_FAILED`, no marker file exists, and nothing is recorded or left at the destination

#### Scenario: Command-like resources never register
- **WHEN** a workspace hub's Repository concept has resource `ext::sh -c touch% marker` or one starting with `-`, and a caller runs `validate` and `repos open` with its title
- **THEN** `validate` names the resource as not a git upstream, open fails with `UNKNOWN_REPOSITORY`, and no marker file exists
