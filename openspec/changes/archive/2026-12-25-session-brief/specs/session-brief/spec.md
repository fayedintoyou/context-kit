# session-brief Specification

## Purpose
The session brief gives every agent session, on each machine that uses a workspace, the person's repositories and hubs from its first turn, and names projects the workspace doesn't know yet so agents keep it current.

## ADDED Requirements

### Requirement: The brief
`session` SHALL print the workspace's repositories with this machine's paths and concept references, its hubs, projects it doesn't have, and how to keep them current, in at most 6,000 characters. It SHALL change no workspace or project file, use no network, and show names and paths as data. With `--hook` it SHALL print the session-start JSON Claude Code and Codex read, and exit 0 even when the brief can't be made.

#### Scenario: What a session is told
- **WHEN** a workspace has one repository checked out here and one that isn't, and `session` runs, plain and with `--hook`
- **THEN** both name each repository with its concept and its path or that it is not on this machine, each hub, and how to keep them current, and the JSON holds the same text

#### Scenario: A brief that can't be made
- **WHEN** a hub is broken, or the workspace is gone, and `session --hook` runs
- **THEN** it exits 0 with JSON whose text gives the error's code and the command to run, and nothing from the broken file

#### Scenario: Too many repositories
- **WHEN** a workspace has 200 repositories and an unregistered project is present
- **THEN** the brief stays within its limit, keeps the project and the upkeep text, lists checkouts first and says how many it left out

### Requirement: Projects the workspace lacks
The brief SHALL list folders of the home directory that look like the person's projects: repositories with no remote found, unregistered ones whose owner also owns a repository in the workspace's own hubs, and project folders outside git. It SHALL leave out other owners' clones, worktrees, second clones, links, configurations it can't read plainly and folders `session-ignore.txt` names, and never show a raw remote.

#### Scenario: A project nobody registered
- **WHEN** the home directory holds an unregistered repository of a known owner, one with no remote and a project folder outside git
- **THEN** each is listed with what was found, and registering the first removes it from the next brief

#### Scenario: Folders that aren't listed
- **WHEN** it also holds another owner's clone, a linked worktree, a second clone, a link to a folder, a repository whose config includes another file, and an ignored folder
- **THEN** none of them is listed

#### Scenario: Hostile names
- **WHEN** a folder's name holds a line break, backticks and Markdown, and a remote's URL holds a password
- **THEN** the name stays on one line as code, and no part of the password appears

#### Scenario: An ignore list that can't be used
- **WHEN** `session-ignore.txt` holds an absolute path or `..`
- **THEN** `validate` refuses with `INVALID_CONFIG`, and the brief leaves the search out and says why

### Requirement: The session hook
At user scope `agents install` SHALL add one entry running `session --hook` at session start to Claude Code's settings and Codex's `hooks.json`. It SHALL keep all else there byte for byte and other hooks in their places, refuse a file it can't edit faithfully, keep an entry other than the one it wrote unless forced, report it in `agents status`, and remove only its own. Other tools SHALL be `unsupported`.

#### Scenario: Installed on a new machine
- **WHEN** a workspace is joined with `setup --from` where Claude Code and Codex are present, and each entry is run as that tool runs it, from a path with a space
- **THEN** each prints that workspace's brief

#### Scenario: Beside other hooks
- **WHEN** both files hold a person's own hooks, one written by hand and reached through a symbolic link, agents are installed twice and uninstalled, a hook is added after Context Kit's in `hooks.json`, or another program writes a file after it is read and before the last check
- **THEN** the second install reports the hook unchanged, every other byte and the link are kept, each group keeps its position (an empty one holding a removed entry's place while others follow), and the other program's change is kept or nothing is written

#### Scenario: Files the install created
- **WHEN** Claude Code had no settings file, or one with an empty `hooks`, and the tripwire and the session hook are installed and removed in either order
- **THEN** the created file is gone, and the empty `hooks` is still there

#### Scenario: Malformed or edited hook files
- **WHEN** `hooks.json` isn't valid JSON, an event's list or a group in it is of the wrong type, a key is listed twice where the entries go, the file isn't UTF-8, or the entry was edited after install
- **THEN** a malformed file is refused and untouched, no text of it is shown, and the edited entry is kept and reported `edited`

#### Scenario: The core moves
- **WHEN** the core an entry runs has since changed place, and agents are installed again
- **THEN** Claude Code's entry is `updated`, Codex's is `unchanged`, and each file still has one

#### Scenario: Project scope
- **WHEN** agents are installed with `--scope project`
- **THEN** the hook is `skipped`, and an entry installed at user scope is unchanged

#### Scenario: Records an older core can't read
- **WHEN** the hook is installed and `.state/agents.json` holds a record of a kind this core doesn't know
- **THEN** the hook's record isn't in `agents.json`, and status and uninstall keep the unknown record and run no command for it

### Requirement: Trusting the Codex hook
Install and status SHALL report whether Codex trusts the hook as Codex itself says, also when the entry is unchanged, and how to trust it when it doesn't. Only `--trust-codex-hook` SHALL trust it, once, through Codex's own interface and for exactly the hook install wrote. A failure there SHALL never fail the install.

#### Scenario: Asked for
- **WHEN** Codex also lists another untrusted hook, and agents are installed without the flag and then with it
- **THEN** the hook is first `untrusted` with the remedy, and then `trusted`, and the other is still untrusted

#### Scenario: Trust lost later
- **WHEN** the hook was trusted and Codex then lists it as modified, or disabled
- **THEN** status and an unchanged install say `untrusted`, or `disabled`, and a disabled one stays so with the flag

#### Scenario: Codex answers differently
- **WHEN** Codex's interface is missing, hangs or lists no hook with that command, and the flag is given
- **THEN** nothing is trusted, trust is `unknown` with the manual remedy, and the install succeeds
