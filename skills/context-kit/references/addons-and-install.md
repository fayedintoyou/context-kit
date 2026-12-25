# Addons and installing

## Addons

| Addon | Gives you |
|---|---|
| `core` (always) | Hubs, browse, read, search, capture, skills, help, and this skill |
| `specs` | OpenSpec specs and audits, and the `audit-canonical-specs` skill |
| `maps` (opt-in) | Behavior maps checked and rendered from specs, and the `behavior-map` skill |
| `reflect` | The `reflect` skill |
| `review` | The `independent-review` skill |

The workspace's `context-kit.json` lists enabled addons:
`{"version": 1, "addons": ["reflect", "specs"]}`. `addons` shows what is
available and enabled. Disabled addons' tools disappear and their CLI commands
return `ADDON_DISABLED`. Choose at creation with `--addons a,b` or `--addons none`.
Without `--addons`, a new workspace gets every kit addon except opt-in ones
(`maps`): name them, as in `--addons maps,specs`, or add them to
`context-kit.json` later.

**Your own skills** become an addon: create `addons/<name>/addon.json`
(`{"name", "description", "skills": ["my-skill"]}`) and
`addons/<name>/skills/my-skill/SKILL.md` in the workspace, then enable it.
Workspace addons carry skills only, never code.

## Joining a workspace

```sh
./context-kit-<os>-<arch> setup --from <git-source> [<directory>] [--clone a,b] [agents install options]
npx -y github:fayedintoyou/context-kit#v<version> setup --from <git-source> …   # with Node.js
```

Run it from the downloaded executable (`SETUP.md` gives the download for each system) or
npx, not through the `context-kit` launcher, which runs every command against its
workspace.

`setup --from` puts an existing workspace on this machine. It clones the source
(by default into `~/<repository name>`) and installs the core the workspace pins, never
the version running `setup`:

- From the executable, the pinned release goes into the store (see "The executable").
- With npx, it runs `npm ci` when the workspace's lockfile is committed, else `npm
  install`.

It then runs that core's `agents install` with the options given, then `repos setup`
with its defaults, cloning only what `--clone` names. The JSON result has
`root`, `source`, `clone` (`cloned` or `reused`), `update` for a reused clone (see
below), `core` (the stored executable's path, or the npm command), and the
`agents` and `repos` results; check them for `failed`, `conflict`, `refused`,
`edited`, `kept` or `skipped` items. A directory that already holds a clone of the same source (its `origin`
matches by host/owner/name, as `repos` compares remotes) is reused, so running it
again repairs the install. A directory holding anything else fails with
`TARGET_EXISTS` before anything is written.

A reused clone is brought up to date first, as `git pull` would when it is safe:
setup fetches `origin`, and fast-forwards a checkout whose branch tracks `origin`, has
no uncommitted changes to tracked files and is only behind. `update` says what happened:

- `updated`, with `from` and `to` commits
- `current`, with `ahead` when the clone has commits the source doesn't
- `kept`, with a `reason` and a `message` giving the remedy. The reasons are
  `fetch-failed` (with the failure's `kind`), `no-upstream` (a detached HEAD or a branch
  with no upstream on `origin`), `dirty`, `diverged` and `merge-failed` (git refused the
  fast-forward, as for an untracked file in the way). Setup goes on from the clone as it
  is, and never touches local work: committing, stashing or rebasing it is yours to decide.

When the executable then refuses the clone's pin with `CORE_UNRELEASED`, the message says
when the branch it tracks pins a release (update the clone, then run `setup --from`
again) and when the source couldn't be reached. The source is shown only redacted, so a
token in its URL never reaches the output. Signing in to a private source is yours
to do first (`gh auth login`, `gh auth setup-git`); check it with `git ls-remote`.

## Installing into agents

```sh
npm run agents -- install [--agent claude,codex] [--scope user|project] [--project <dir>]
                          [--name <server>] [--link] [--allow-write] [--force] [--adopt] [--global-mcp]
                          [--global-rule | --no-global-rule] [--trust-codex-hook]
npm run agents -- status
npm run agents -- uninstall [--agent claude,codex]
```

- `--agent` takes `claude`, `codex`, `gemini` (Gemini CLI), `copilot` (GitHub
  Copilot CLI), `cursor` or `all`; the default is `claude,codex`. Any other name
  fails with `INVALID_INPUT` naming them, before anything is written. `status`
  covers every harness, and `uninstall` without `--agent` removes them all.

  | Harness | User skills it reads | MCP registration | Documented limits |
  |---|---|---|---|
  | Claude Code | `$CLAUDE_CONFIG_DIR/skills` (default `~/.claude/skills`) | `claude mcp add -s user` | listing truncates `description` plus `when_to_use` at 1,536 characters |
  | Codex | `~/.agents/skills` | `codex mcp add` | not documented |
  | Gemini CLI | `~/.agents/skills` (wins over `~/.gemini/skills`) | `gemini mcp add -s user` (`~/.gemini/settings.json`) | not documented |
  | Copilot CLI | `~/.agents/skills`, `~/.copilot/skills` | `mcpServers` in `$COPILOT_HOME/mcp-config.json` (default `~/.copilot`) | not documented |
  | Cursor | `~/.agents/skills`, `~/.cursor/skills`, `~/.claude/skills`, `~/.codex/skills`, no precedence given | `mcpServers` in `~/.cursor/mcp.json` | not documented |

  Sources (checked 2026-10-22): code.claude.com/docs/en/skills;
  learn.chatgpt.com/docs/build-skills; geminicli.com/docs/cli/skills and
  /docs/tools/mcp-server; docs.github.com Copilot CLI "Adding skills", "Adding MCP
  servers" and "Configuration directory"; cursor.com/docs/context/skills and
  /docs/context/mcp. OpenCode and Antigravity CLI come later: OpenCode has two MCP
  config shapes, and Antigravity CLI reads its own skills directory
  (`~/.gemini/antigravity-cli/skills`, not `~/.agents/skills`; its IDE reads
  `~/.gemini/config/skills`) with MCP in `~/.gemini/config/mcp_config.json`
  (antigravity.google/docs/skills and /docs/mcp), so it needs a location of its own.
  `GEMINI_CLI_HOME` moves Gemini CLI's skills under it, so an install for Gemini CLI
  with it set away from your home is refused (`GEMINI_HOME_UNSUPPORTED`) before
  anything is written.
- Skills go to the fewest locations that cover the selection, one copy each:

  | Location | User scope | Project scope | Read by |
  |---|---|---|---|
  | Claude Code's | `$CLAUDE_CONFIG_DIR/skills` (default `~/.claude/skills`) | `<project>/.claude/skills` | Claude Code; Cursor (`~/.claude/skills` only) |
  | Shared | `~/.agents/skills` | `<project>/.agents/skills` | Codex, Gemini CLI, Copilot CLI, Cursor |

  Claude Code's directory is used when Claude Code is selected, the shared one when
  Codex, Gemini CLI or Copilot CLI is, or when Cursor isn't already covered. Shared copies keep
  only the Agent Skills standard keys (`name`, `description`, `license`,
  `compatibility`, `metadata`, `allowed-tools`); Claude Code's keep every key.
  Nothing is written to `$CODEX_HOME/skills`, `~/.gemini/skills`,
  `~/.copilot/skills` or `~/.cursor/skills`.
- **Copies Cursor reads twice.** With Claude Code and Codex, Gemini CLI or Copilot
  CLI selected, Cursor reads both copies, and its documentation doesn't say which
  wins. `install` then lists a `warnings` entry per skill (`READ_TWICE`, naming the
  harness, the skill and both paths, and whether the copies are identical).
  Generated skills such as `my-repos` and `my-hubs` are byte-identical in both; bundled skills
  with keys only Claude Code reads differ.
- A shared copy's record lists every agent it serves. `uninstall --agent codex`
  keeps a copy Gemini CLI still uses (reported `kept`, `STILL_USED`) and status
  then reports it for Gemini CLI only; the last agent's uninstall removes it.
- **Codex's old copies move.** An older core installed Codex skills in
  `$CODEX_HOME/skills`. A user-scope install for Codex installs each into
  `~/.agents/skills`, checks the copy matches its source, and only then removes the
  old copy from the directory its record names (not today's `$CODEX_HOME`),
  reporting it `moved`. The old copy and its record stay, reported `kept` with a
  code, when the old copy was edited (`SKILL_EDITED`, until `--force`) or its
  replacement wasn't installed: a skill of that name Context Kit didn't write
  (`SKILL_FOREIGN`), a shared copy edited since install (`SKILL_EDITED`), a
  directory that isn't writable (`NOT_WRITABLE`), or a symbolic link in the path to
  `~/.agents/skills` (`SYMLINKED_PATH`; Context Kit writes and deletes there only
  through real directories). The rest still move; rerun install once it's fixed.
- One MCP server named after the workspace is registered for each agent: through
  its CLI for Claude Code, Codex and Gemini CLI (`-s user`; Gemini CLI has no
  `mcp get`, so status reads `~/.gemini/settings.json`), and by editing the config
  file for Copilot CLI (`{"type": "local", "command", "args", "tools": ["*"]}`) and
  Cursor (`{"type": "stdio", "command", "args"}`). A config file is edited in place:
  one entry under `mcpServers` is added, every other byte is kept, and uninstall
  removes only that entry (and `mcpServers`, the file or its directory if the
  install created them, and an empty object's own whitespace), so the file is as it
  was. It must be plain JSON with no key listed twice: anything else is refused
  untouched (`refused`, `CONFIG_MALFORMED`, with the path and the `entry` to add
  by hand), and the skills still install. A server of that name that Context Kit
  didn't add is a conflict (`MCP_FOREIGN`) until `--force`; an entry you edited is
  kept and reported `edited` by install and uninstall until `--force`.
  - Every write is checked against the file it was computed from: a temporary file
    beside the target, keeping its mode (a new file is `0600`), swapped in only
    while a hard-link snapshot shows the very file that was read, unchanged, and
    the path still holds it just before the rename. A change made before that, by
    the harness or by hand, means nothing is written and the edit is computed
    again from the new content, up to four times; then it stops with
    `MCP_CONFLICT` and the file as the other writer left it. A change made in
    place during the swap itself is detected afterwards and that writer's bytes
    are put back, also reported `MCP_CONFLICT`; rerun install to apply the entry.
    A version that can't be put back is kept beside the file under a new
    `<file>.context-kit-displaced-<time>-<pid>-<n>` name, never over an existing
    one. Uninstall removes the entry from what the file holds at that moment and
    deletes a file it created only while nothing else is in it.
  - **Residual:** there is no conditional rename on POSIX, so a writer that
    replaces the file by its own rename in the instant between the last check
    and Context Kit's rename loses its change, with no copy kept. Measured on one
    Mac with a writer replacing the file by rename continuously (random gaps of
    up to 1–200 ms) during 1,840 installs and uninstalls: 3 of 16,581 writes
    were lost, all with gaps of 60–200 ms and 2 of them while the machine was
    under load; with shorter gaps installs stopped with `MCP_CONFLICT` instead.
    Installing while the harness isn't running avoids it.
  - The record holds the file's resolved target and identity. A symbolic link to
    the file or its directory is written through and kept; a link to nothing is
    refused (`CONFIG_LINK_BROKEN`). A link retargeted to another file since
    install makes it someone else's file: status says `replaced`, install reports
    `MCP_REPLACED` until `--force`, and uninstall skips it. A file rewritten in
    place since install (the harness saving it) still loses our entry, but the
    file and `mcpServers` the install created are then left.
  - A file Context Kit replaced or deleted is kept beside it as a previous version
    (`.<file>.context-kit-<pid>-<ms>-v<hash>`), since a harness that has it open
    may still write to it. A later install, uninstall or `repos sync` deletes it once
    it is an hour old and still holds exactly what it held (the hash in its name);
    one that holds anything else is moved to a displaced copy and listed in the
    result (`displaced`; for `repos sync`, a `leftover` item in `results`). A write
    that lands in the instant between that hash check and the delete, at least an
    hour after the swap, is lost, as is any write after the delete; the hour is the
    margin. What an interrupted write leaves follows the same rule; a
    file an interrupted uninstall moved aside is put back. A directory the install
    created goes once only such files were in it, even after uninstall
    (`.state/leftovers.json` remembers them).
- One install, uninstall or `repos sync` runs at a time per workspace: each takes
  `.state/.lock-agents` (created exclusively, with its pid; a dead holder's lock is
  taken over), and another waits up to five minutes, then fails with
  `AGENTS_BUSY`. Records are read back after each save (`RECORDS_CHANGED` if they
  differ), and uninstall checks it still holds the lock before each item it
  removes, so one that lost the lock stops with `AGENTS_BUSY` before deleting
  more (the next uninstall finishes). Temporaries a killed save left in `.state`
  (`agents.json.<pid>-<ms>`, `leftovers.json.<pid>-<ms>`) are removed by the next
  lock holder once their process is gone or they are over an hour old (so a reused
  pid doesn't keep one forever).
- A harness CLI that fails is reported with a fixed code (`MCP_ADD_FAILED`,
  `MCP_REMOVE_FAILED`, `MCP_CLI_TIMEOUT`, `MCP_CLI_NOT_RUNNABLE`) and never its
  output. A remove that failed while the server is still registered is reported
  `kept` with state `failed`, and its record stays so the next uninstall retries.
- `install` is a sync: rerun it after changing addons or upgrading the core.
- It never overwrites or removes a skill it did not create or that you edited;
  `--force` overrides. A copy is built beside its destination and swapped in by
  rename, so a failure leaves the previous copy in place; leftovers older than an
  hour from an interrupted install are swept on the next one. A skill, hook or
  settings file that can't be written is reported `failed` with a code
  (`NOT_WRITABLE`, `WRITE_FAILED`, `NOT_READABLE`, `READ_FAILED`) rather than
  stopping the install, and what was already done stays recorded. A hook that
  can't be read is never replaced. The records (`.state/agents.json`) are written
  by temporary file and rename, and `install`, `uninstall` and `repos sync` first
  check they can be written: if not, they fail with `RECORDS_UNWRITABLE` before
  changing anything. An invalid `--name` fails before anything is written. Before
  swapping a copy in, install records it as `pending`: its new mode, source, content
  hash and the built copy's identity. An install interrupted after the swap is
  completed by the next one (`unchanged`, `recovered: true`) only when that very
  file is in place. A copy with no record, or one an equal hash alone would match,
  is never claimed: it stays `SKILL_FOREIGN`.
- Each record remembers which copy it installed: inode and birth time where the
  platform reports one (macOS; Linux through statx on file systems such as ext4),
  otherwise device and inode. A path that now holds another file is `replaced`,
  and its record is kept, so status and every install name it with the remedy:
  - The installed content (a Time Machine or Migration Assistant restore, `cp -R`,
    a sync service, a dotfile manager's symlink to it) is taken back by the
    workspace that owns the launcher: `unchanged`, `readopted: true`. Since one
    workspace per user owns it, another workspace's copies are never claimed.
    Without the launcher, it is reported `SKILL_REPLACED` until `install --adopt`
    takes back such copies (never edited ones, and never the launcher itself).
  - Different content stays foreign (`SKILL_REPLACED`): remove it and reinstall,
    or `--force` to replace it. Uninstall and cleanup leave it, even with `--force`.
  - A replaced legacy Codex copy is left in place and its record dropped.
  Without a birth time, a reused inode can't be told apart. Records from older
  cores are judged by content until the next install adds an identity.
- `--link` symlinks skills so edits apply immediately (not possible in the shared
  location when a skill needs adapted frontmatter).
- Project scope keeps Claude Code's server private to the project; Codex needs
  `--global-mcp`. Gemini CLI, Copilot CLI and Cursor get skills under the
  project's `.agents/skills`, and their MCP registration is reported `skipped`,
  since their project config files are usually committed.
- When repositories are registered, the generated `my-repos` skill is installed
  too, always as a copy (see `repositories`). So is the generated `my-hubs` skill,
  whenever the workspace has a hub: it names the workspace's own hubs by title and
  keywords (see `knowledge`), never a mounted hub's. Both are rebuilt by `repos sync`
  and after every pull, removed by a later install once the workspace no longer
  generates them, and owned by one workspace per user like `my-repos`.
- When the workspace is a git checkout, `post-merge` and `post-rewrite` hooks are
  added to its hooks directory. They run `repos sync` after every pull and never
  fail it. Their output is discarded, so a previous version that sync displaces
  from a hook isn't shown: the copy stays on disk beside its config file as
  `<file>.context-kit-displaced-*`, and a later run doesn't report it again.
  An existing hook that Context Kit didn't write is kept and reported as a
  conflict; add `npm run -s hub -- repos sync` to it yourself, or `--force`.
  Uninstall removes the hooks once no agent items remain.
- **Settings files** (`settings.json`, `settings.local.json`, `hooks.json`), for the tripwire
  and the session hook alike, are edited in place: only what an install adds, replaces or
  removes changes, and every other byte is kept. A file that isn't plain JSON in UTF-8, that lists
  a key twice where those edits are (`hooks`, its events, or inside those two lists), or whose `PreToolUse` or `SessionStart` list or group has the wrong type
  is `refused` untouched. Writes are checked like those of MCP config files (above): a symbolic
  link is written through and kept, a change another program made since the file was read is kept
  (after four tries, `SETTINGS_CONFLICT` and nothing written), and a previous version is kept
  beside a user-scope file for an hour. One gap is left, as for MCP config files: a program that
  replaces the whole file in the instant between the last check and the write loses its change.
- Claude Code gets the merge tripwire: a `PreToolUse` hook on Bash running the
  core's `bin/merge-guard.mjs`, which denies raw `gh pr merge` and `gh api` PUTs to
  a pull request's merge endpoint and points to `pr land` (see `commands`). User
  scope writes `$CLAUDE_CONFIG_DIR/settings.json` (default
  `~/.claude/settings.json`); project scope writes `<project>/.claude/settings.local.json`.
  Other keys and hooks are kept; malformed settings are refused untouched
  (`SETTINGS_MALFORMED`); an entry you edited is kept and reported `edited` unless
  `--force`. The other harnesses are reported `unsupported`. The entry belongs
  to the core it runs, so workspaces run from the same core share one entry, and
  uninstalling either of them removes it (the other then reports it `missing`).
- `--global-rule` (off by default) writes a Claude Code user rule,
  `$CLAUDE_CONFIG_DIR/rules/context-kit.md` (default `~/.claude/rules/`), which
  Claude Code loads in every project. It is under 600 characters: your
  repositories resolve from any directory through the server's `list_repos` tool
  or the launcher's `repos`, and the checkout's `AGENTS.md` or `CLAUDE.md` comes
  first. It never lists repositories; the `my-repos` description does the routing.
  The opt-in is recorded, so later installs keep and refresh it until
  `--no-global-rule` or `uninstall` removes it. It is user scope only (a project
  install reports it `skipped`); Codex, Gemini CLI and Cursor report it
  `unsupported`. A `context-kit.md` Context Kit didn't write is never replaced or
  removed, even with `--force` (`RULE_FOREIGN`, or `RULE_REPLACED` when another
  file took its place). An edited one is kept and reported `edited`
  (`RULE_EDITED`) by install, `--no-global-rule` and uninstall until `--force`. It
  is written by temporary file and link or rename, and only through real
  directories (`SYMLINKED_PATH`). Status shows it with `enabled`.
- A managed `context-kit` launcher goes to `$XDG_BIN_HOME` or `~/.local/bin`, and
  one workspace per user owns it, `my-repos` and `my-hubs` (`WORKSPACE_CONFLICT` otherwise;
  see `repositories`).
- On Windows a managed `context-kit.cmd` goes beside it, for PowerShell and cmd
  (Git Bash runs the `context-kit` script). It follows the same ownership, conflict,
  moved-workspace and uninstall rules, and `my-repos` adds its PowerShell form,
  `& '<path>\context-kit.cmd' <command>`. `claude.exe` and npm's `.cmd` shims (npm,
  Codex, Gemini CLI) are found through `PATHEXT`; a shim runs through `cmd.exe` with
  its arguments quoted, and refuses one holding `%` (`INVALID_INPUT`). Without
  `HOME`, as in PowerShell, the profile directory is home. `--link` needs symbolic
  links, which Windows allows only in Developer Mode or as administrator.
- `status` reports each item `installed`, `changed`, `stale` (source changed;
  reinstall), `missing`, `replaced` (another copy in its place) or `pending` (an
  interrupted install), `broken` if the Node path moved, and `moved` if it was
  installed from another workspace path; the tripwire is `installed`, `edited` or
  `missing`; the rule is `installed`, `edited`, `missing`, `replaced` or `pending`;
  a config-file registration is `installed`, `edited`, `missing`, `replaced`,
  `pending` or `malformed`.
  The launcher also reports `onPath`; off `PATH`, `context-kit.cmd`'s reason gives
  the PowerShell command that adds its directory to the user's `Path`.
- Discovery checks: `CONTEXT_KIT_HARNESS_SMOKE=1 node --test test/e2e/discovery.test.mjs`
  proves that real Claude Code and Codex sessions started outside any checkout list
  `my-repos`; Gemini CLI, Copilot CLI and Cursor are checked by hand
  (`test/manual-checks.md`).

Restart the agent after installing or changing addons.

## The session brief

Claude Code and Codex start every new session (and every `/clear` and compaction) with the
output of `context-kit session`: at most 6,000 characters naming the workspace's
repositories with this machine's checkouts, its hubs, projects in your home directory it
doesn't have, and how to keep both current. It reads files only: no network, no git, and
nothing is written. Names, paths and remotes are shown as code and described to the agent
as data; a remote appears only as `host/owner/name`.

- **Projects it doesn't have:** repositories with no remote, unregistered ones whose owner
  also owns a repository in your own hubs, and folders of the home directory holding
  `package.json`, `pyproject.toml`, `wrangler.toml`, `wrangler.jsonc`, `Cargo.toml`,
  `go.mod` or `AGENTS.md` outside git. Hidden folders, links, worktrees, `node_modules`, the
  home directory's usual folders (Documents, Downloads, Library and the like) and what
  [`session-ignore.txt`](https://github.com/fayedintoyou/context-kit/blob/main/docs/format.md#session-ignoretxt)
  names are not looked at, and at most 2,000 folders are.
- **The hook** (kind `session-hook`): one `SessionStart` entry in the user settings file
  (`$CLAUDE_CONFIG_DIR/settings.json`) and in `$CODEX_HOME/hooks.json` (default
  `~/.codex`). Claude Code's runs Node and the core, or the executable, by argument list;
  Codex's runs the `context-kit` launcher, so it is `skipped` when the launcher couldn't be
  written. Only the entry Context Kit recorded writing is replaced or removed: one you edited
  is kept and reported `edited` until `--force`, and a group that also holds a handler of
  yours is never removed.
- **Empty groups in `hooks.json`.** Codex trusts a hook by its position in the file, so when
  hooks follow Context Kit's, removing it leaves `{"hooks": []}` in its place; a later install
  takes the place again, and nothing is left when it was the last one.
- **Taking over with `--force`** from another workspace leaves that workspace's entry in Claude
  Code's settings, so sessions there load both briefs until `agents uninstall` is run in the
  other workspace.
- User scope only: `--scope project` reports it `skipped`. Gemini CLI, Copilot CLI and
  Cursor are `unsupported`; for Antigravity or another tool with no hook, a guidance piece
  can tell the agent to run `context-kit session`.
- Its records are in `.state/session-hooks.json`, which an older core never reads: its
  `status` doesn't show the hook and its `uninstall` leaves it.
- **Codex runs it only once you trust it.** Install and `status` ask Codex (`codex
  app-server`, up to 10 seconds) and report `trust`: `trusted`, `untrusted`, `disabled` or
  `unknown`, with a `remedy`. Trust it with `/hooks` in Codex, or `agents install
  --trust-codex-hook`, which has Codex trust this one hook and no other. A hook you turned
  off stays off.
- A run that fails still exits 0 and tells the session the error's code; run
  `context-kit session` to see the error.

## Guidance files

`agents guidance` turns on writing what a tool gets from the workspace's `guidance/`
pieces (see `commands`) to a file of Context Kit's own where the tool reads personal
instructions. It is separate from `agents install` and off until you run it.

```sh
npm run agents -- guidance [--agent claude,codex,antigravity] [--off] [--force]
```

| Tool | File |
|---|---|
| Claude Code | `rules/context-kit-guidance.md` under `$CLAUDE_CONFIG_DIR` (default `~/.claude`) |
| Codex | `AGENTS.md` under `$CODEX_HOME` (default `~/.codex`) |
| Antigravity | `~/.gemini/config/rules/context-kit-guidance.md`, with `trigger: always_on` |

`--agent` defaults to `claude,codex`; `--off` alone turns all three off. `gemini`,
`copilot` and `cursor` are reported `unsupported`; they have `get_guidance`. Codex reads
`AGENTS.override.md` instead when it holds text, and the result says so.

- It never edits a file someone else wrote. Where the path holds one, even with the very
  same text, or a symbolic link, the tool is `conflict` (`GUIDANCE_FOREIGN`) and nothing
  changes: move that text into a piece, remove the file and run it again. Because
  ownership is the file itself, an editor that saves by renaming a new file into place
  makes it a file Context Kit didn't write. Directories on the way must be real ones
  (`SYMLINKED_PATH`).
- A file of its own that you edited is kept (`edited`, `GUIDANCE_EDITED`) until
  `--force`, which first copies it beside itself as `<name>.context-kit-kept-<time>`.
  Writes and removals check the file again just before the swap; an edit landing between
  that check and the swap itself can still be lost.
- Only the workspace that owns the launcher turns guidance on (`WORKSPACE_CONFLICT`),
  so run `agents install` there first.
- `repos sync`, which the pull hook runs, rewrites the files of the tools that are on and
  removes one whose text became empty. A piece that can't be used leaves the last file
  and is reported there; skills still sync. A tool stays on until `--off` or uninstall.
- `agents status` lists each file once the workspace has pieces: `installed`, `stale`,
  `edited`, `missing`, `off`, `conflict` or `pending` (an interrupted write, which the
  next run finishes). `agents uninstall` removes unedited files; one it keeps also keeps
  the pull hooks and launcher.
- The record is `.state/guidance.json`, which older cores never read: a machine on an
  older core keeps its last files and its `status` doesn't show them.

## The executable

The core also ships as one executable per platform (`context-kit-<os>-<arch>`, on GitHub
releases with `SHA256SUMS`), so a machine needs no Node.js:

- **What it runs as.** `context-kit mcp` is the MCP server, and `context-kit merge-guard`
  the tripwire.
- **Pins.** A workspace pins a release as `github:fayedintoyou/context-kit#v<version>` in
  its `package.json`, which npm reads too. `version --root <workspace>` shows the pin and
  the release it names. A pin to a commit names no release: the executable refuses it with
  `CORE_UNRELEASED`, and that workspace stays on npm.
- **The store.** `agents install` and `setup` run from the store, under your data
  directory at `context-kit/versions/<owner>/<repo>/<version>/`:
  - The executable copies itself there when it is the pinned release.
  - Otherwise it downloads the release's asset and checks it against `SHA256SUMS`, failing
    `CHECKSUM_MISMATCH` and installing nothing on a mismatch.

  A stored version is never replaced. The launcher, MCP registrations, pull hooks and
  tripwire name the stored executable, so the downloaded file can be deleted. Don't save
  it as `~/.local/bin/context-kit`, which is the launcher's place: a later `agents
  install` reports it as a conflict, and replaces it with the launcher only with
  `--force`.
- **Upgrades.** Change the pin on a machine with Node (`npm install
  context-kit@github:fayedintoyou/context-kit#v<new>`), commit and push. On every other
  machine, pull, then run `context-kit agents install`: the launcher installs the new
  release and runs its install. Nothing updates on its own.
