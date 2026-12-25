# session-brief Specification

## Purpose
The session brief gives every agent session, on each machine that uses a workspace, the person's repositories and hubs from its first turn, and names projects the workspace doesn't know yet so agents keep it current.

## ADDED Requirements

### Requirement: The brief
`session` SHALL print the workspace's repositories with this machine's paths and concept references, its hubs, any unknown projects, and how to keep them current, in at most 6,000 characters and without writing or using the network. With `--hook` it SHALL print the session-start JSON Claude Code and Codex read, and exit 0 even when the brief can't be made.

#### Scenario: What a session is told
- **WHEN** a workspace has one repository checked out here and one that isn't, and `session` runs, plain and with `--hook`
- **THEN** both name each repository, the path or that it is not on this machine, and each hub, and the JSON holds the same text

#### Scenario: A brief that can't be made
- **WHEN** a hub is broken and `session --hook` runs
- **THEN** it exits 0 with JSON whose text says the brief failed and how to see why

#### Scenario: Too many repositories
- **WHEN** a workspace has 200 repositories
- **THEN** the brief stays within its limit, keeps those checked out here first and says how many it left out

### Requirement: Unknown projects
The brief SHALL list folders of the home directory that look like the person's projects and aren't registered: repositories with no remote, repositories whose upstream's owner also owns a registered one, and project folders outside git. It SHALL leave out other people's clones, linked worktrees, second clones, symbolic links and the folders the workspace's `session-ignore.txt` names.

#### Scenario: A project nobody registered
- **WHEN** the home directory holds an unregistered repository of a known owner, one with no remote and a project folder outside git
- **THEN** each is listed with what it lacks, and registering the first removes it from the next brief

#### Scenario: Folders that aren't new projects
- **WHEN** it also holds a stranger's clone, a linked worktree, a second clone of a registered repository, a link to a folder and an ignored folder
- **THEN** none of them is listed

#### Scenario: An ignore list that can't be used
- **WHEN** `session-ignore.txt` holds an absolute path or `..`
- **THEN** `validate` refuses with `INVALID_CONFIG`

### Requirement: The session hook
`agents install` SHALL add an entry running `session --hook` at session start to Claude Code's user settings and Codex's `hooks.json`, keeping every other setting and hook, refusing malformed files untouched, and leaving an edited entry unless forced. It SHALL replace an entry whose command has since changed, report it in `agents status`, and remove only its own on uninstall. Other tools SHALL be `unsupported`.

#### Scenario: Installed on a new machine
- **WHEN** a workspace is joined with `setup --from` where Claude Code and Codex are present, and each file's command is run as written
- **THEN** each command prints that workspace's brief

#### Scenario: Beside other hooks
- **WHEN** both files hold a person's own session-start hooks, and agents are installed twice and uninstalled
- **THEN** the second install reports the hook unchanged, and afterwards both files are as before

#### Scenario: Malformed or edited hook files
- **WHEN** `hooks.json` isn't valid JSON, or the entry was edited after install
- **THEN** the malformed file is refused and untouched, and the edited entry is kept and reported `edited`

#### Scenario: The core moves
- **WHEN** the installed entry runs a core that has since changed place, and agents are installed again
- **THEN** the entry is `updated` and there is still one

#### Scenario: Project scope
- **WHEN** agents are installed with `--scope project`
- **THEN** the hook is `skipped` and no user file changes

### Requirement: Trusting the Codex hook
Install and status SHALL say when Codex doesn't yet trust the hook and how to trust it. Only with `--trust-codex-hook`, remembered for later installs, SHALL install record trust, through Codex's own interface and for exactly the hook it wrote. A failure there SHALL leave the hook installed and `untrusted`.

#### Scenario: Asked for
- **WHEN** Codex also lists another untrusted hook, and agents are installed without the flag and then with it
- **THEN** the hook is first reported `untrusted` with the remedy, and then only that hook is trusted

#### Scenario: Codex answers differently
- **WHEN** Codex's interface is missing, hangs or lists a different command, and the flag is given
- **THEN** nothing is trusted, the hook is `untrusted` with the manual remedy, and the install succeeds
