# Design

An independent plan review (2026-12-25) blocked the first design. What changed: its own state file, since an older core
runs `mcp remove` on a record kind it doesn't know; shared primitives instead of a generic tripwire; trust given once
instead of remembered; cautious wording and bounded discovery; the tools it reaches, stated exactly.

## Where it reaches

| Tool | How | Set up by |
| --- | --- | --- |
| Claude Code | `hooks.SessionStart` in the user settings file the tripwire uses | `agents install` |
| Codex | `hooks.SessionStart` in `$CODEX_HOME` or `~/.codex`, `hooks.json` | `agents install`, then trust |
| Antigravity | a guidance piece the person writes, telling it to run `context-kit session` | `agents guidance` |
| Gemini CLI, Copilot CLI, Cursor | nothing yet: `unsupported`, and install says so | |

`matcher` is `startup|clear|compact`. `resume` and `fork` carry the conversation's text already; one begun before the
install gets the brief at its next compaction. Timeout 15 seconds.

## The brief

`context-kit session` prints Markdown, past the CLI's JSON output. `--hook` prints the same text as
`{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":…}}`, which both tools read, and exits 0
whatever fails once the core runs, root selection and hub loading included: the text is then one line saying the brief
failed, with the error's code and the command to run, never its message. It writes nothing in the workspace or the
folders it looks at, and uses no network. (The executable may still unpack its own runtime, and if that fails the hook
fails; neither tool stops a session for that.)

At most 6,000 characters. The headings, unknown projects and upkeep text are reserved first; then repositories checked
out here, then the others, then a count of those left out.

1. **Repositories**: title, path here or "not on this machine", concept reference.
2. **Hubs**: title and id.
3. **Not in this workspace yet**, when there are any.
4. **Keeping it current**: add a project of the person's you start or work on with `repos add … --path`, and fill in its
   concept; correct a concept the work made wrong; commit only your own files; a subagent leaves this to the agent that
   started it. It says to follow the person's own guidance on publishing, and authorizes none itself.

Titles, ids, paths and folder names are data: a line in the brief says so, and each is shown on one line as code by the
routing skill's functions, which drop control and format characters and handle backticks. Upstreams appear only in
normalized form (`normalizeUpstream`). No raw remote URL, git config or error text appears.

## Projects not in the workspace

Looks at all the home directory's folders first, then one level further for repositories only, one from each folder
in turn so a crowded one can't use up the limit. Skips hidden folders, `node_modules`,
links, the workspace, registered checkouts, linked worktrees and separate git directories (`.git` isn't a directory),
the usual folders of a home directory on each system, and the ignore list. It visits at most 2,000 folders, reads only a
regular `.git/config` of at most 64 KB, and passes over what it can't read.

- `not registered`: `origin` normalizes to an upstream that isn't registered and whose host and owner match a
  repository registered in the workspace's own hubs, not a mount's or an `unreviewed` one. Another owner's clone isn't listed.
- `no remote found`: the config has no `[remote` section and no `[include`. Anything less plain is passed over.
- `not in git`: a folder of the home directory itself holding `package.json`, `pyproject.toml`, `wrangler.toml`,
  `wrangler.jsonc`, `Cargo.toml`, `go.mod` or `AGENTS.md`.

At most 12, then a count. It states what was found, never that no backup exists. This is a new read-only function in
`lib/session.mjs`: `scanRepositories` records checkouts and stops early.

`session-ignore.txt` at the workspace's root: one path from the home directory per line with `/`, a trailing `*` for a
prefix, `#` comments; a line of only `*` turns the search off. Absolute paths and `..` are `INVALID_CONFIG` in `validate`, and
in the brief the search is left out with a line saying why. It isn't a `context-kit.json` field: older cores refuse a
config with a field they don't know, and one machine's upgrade must not break the others. Install's result says that
the brief looks at folder names in the home directory, and names this file.

## The hook

- **Claude Code:** exec form, `command` and `args` from `entryCommand('hub')`, then `--root <workspace> session --hook`: on
  Windows without Git Bash a shell command runs in PowerShell, where a quoted path is only a string.
- **Codex:** the launcher by absolute path, `'…/context-kit' session --hook`, with `commandWindows` naming
  `context-kit.cmd`. The launcher's path stays the same when Node or the core moves, so the trust Codex keyed to the
  declaration holds. If install couldn't write the launcher the hook is `skipped` with that reason.

User scope only. `--scope project` reports `skipped` and touches no session hook, also when the workspace moved.

Records live in `.state/session-hooks.json`, written under the agents lock as `.state/guidance.json` is. An older core
never reads it: its status doesn't show the hook, its uninstall leaves it, and a later install here takes it up again.

**Ownership.** With a record, only the declaration it holds may be replaced or removed: the one written, or the one
being written when a run stopped (recorded before the file, as `pending`). Without a record, an entry of exactly the
shape install writes (one handler, our matcher, the words `session --hook`) that names this workspace: by `--root` for
Claude Code, for Codex by a launcher this workspace owns. Any other group running this brief is `edited` and kept
without `--force`; a group that also holds someone else's handler is never removed. A Codex entry whose launcher another
workspace owns now is left alone.

**Positions.** Codex keys a hook's trust and enabled state to file, event, group and handler position. So install only
appends or takes a place it left, and a group taken out of `hooks.json` with others after it leaves `{"hooks":[]}` in
its place (on uninstall, dedup and forced replacement); at the end of the list it is just removed. The place is
recorded, so a later install takes it again.

**Writing** is shared with the tripwire, and changes it on purpose. Only the spans of what is added, replaced or
removed change, so the rest of the file keeps its bytes (large numbers, keys listed twice elsewhere, layout). A
key listed twice where the edits are (`hooks`, its events, inside the two lists), text that isn't UTF-8, a list or a group of the wrong type is refused untouched. The write is the checked one
MCP config files get: through a symbolic link to its target, checked last just before the rename and computed again if
the file changed, up to four times, then refused (`SETTINGS_CONFLICT`). A program that replaces the whole file between
that check and the rename loses its change; Node has no conditional rename. It keeps the previous version beside the file for an hour,
except inside a project.

The tripwire keeps its own ownership, dead-script and migration rules. Containers are removed when the last of our
entries leaves and one of our installs created them, whichever entry that was, in either order.

Also: `agents.json` handling gets a branch for a kind this core doesn't know (`unknown`, kept, never `mcp remove`).

## Codex's trust

Codex runs a hook only once it is trusted, keyed to the file, event and position and hashing the declaration. In its
terminal it asks; behind an app it says nothing.

- Install and status ask Codex, each time and for an unchanged entry too, with a 10 second limit:
  `codex app-server`, `initialize`, `hooks/list`. They match the user source, this file, the event, matcher and this
  system's command, and report `trust`: `trusted`, `untrusted`, `disabled` or `unknown` (no CLI, no answer, or not exactly
  one match). `untrusted` names the remedy: `/hooks` in Codex, or the flag.
- `agents install --trust-codex-hook` writes the returned key's `trusted_hash` from its `currentHash` with
  `config/batchWrite` (`hooks.state`, `upsert`), then lists again and reports what it then says. It computes no hash, trusts no
  other hook, and leaves a disabled one disabled. Failing to trust never fails the install.
- Not remembered. The flag is one decision about the command it was given for.

## Not doing

- Registering or publishing anything automatically. A schedule or a watcher.
- A generic hook framework, a full git config parser.
- Hooks for the other three tools; each can follow its documentation later.
