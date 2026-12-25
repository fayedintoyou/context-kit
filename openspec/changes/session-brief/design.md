# Design

## The brief

`context-kit session` prints Markdown; `--hook` prints the same text as
`{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":…}}`, which Claude Code and Codex both
read. It is read-only, makes no network call, and with `--hook` always exits 0: a failure is one line of text
saying so. It is at most 6,000 characters (Codex moves more than about 2,500 tokens to a file); past that,
repositories without a checkout here go first, and it says how many were left out. Names and descriptions come
from hubs, mounted ones too, so they pass the same one-line rules as the routing skill's.

1. **Repositories**: title, path here or "not on this machine", and the concept reference.
2. **Hubs**: title and id of the rest.
3. **Projects this workspace doesn't know**, only when there are any.
4. **Keeping it current**, short and generic: register a project the day it starts (check for secrets, a
   private remote, `repos add` with the path, then fill in its concept); correct a concept the work made wrong;
   commit only your own files in the workspace; a subagent leaves this to the agent that started it.

## Unknown projects

Looked for in the home directory's folders, and one level further down for repositories only. Skipped: hidden
folders, `node_modules`, symbolic links, the workspace, registered checkouts, linked worktrees (`.git` is a file),
the usual folders of a home directory (Library, Documents, Downloads, AppData and so on), and the ignore list.

- A repository whose upstream isn't registered, **when its owner also owns a registered repository**. Someone
  else's clone isn't the person's project.
- A repository with no remote: no copy exists off this machine.
- A folder that isn't in git and holds a project file (`package.json`, `pyproject.toml`, `wrangler.toml` or
  `.jsonc`, `Cargo.toml`, `go.mod`, `AGENTS.md`). A README alone is not enough.

Git's config is read as a file, not by running git once per folder. The brief takes under a second for a home
directory of 200 folders. At most 12 are listed, then a count.

`session-ignore.txt` at the workspace's root names the folders to leave out: one path from the home directory per
line with `/`, a trailing `*` matching a prefix, `#` for comments. Absolute paths and `..` are `INVALID_CONFIG`. It is
not a field of `context-kit.json`, because older cores refuse a workspace whose config has a field they don't know,
and one machine's upgrade must not break the others. An older core never reads this file.

## The hook

| Tool | File | Entry |
| --- | --- | --- |
| Claude Code | the settings file the tripwire uses | `hooks.SessionStart`, matcher `startup\|clear\|compact` |
| Codex | `$CODEX_HOME` or `~/.codex`, `hooks.json` | the same shape, with `commandWindows` |

Not `resume`: the text is still in that conversation. Timeout 15 seconds. The command is built as the tripwire's
is: this machine's Node and core, or the stored executable, by absolute path, with `--root`. Claude Code's entry uses
the exec form (`command` and `args`), since on Windows without Git Bash a shell command runs in PowerShell, where a
quoted path is only a string. Codex's has `command` for a POSIX shell and `commandWindows`. User scope only; with
`--scope project` it is `skipped`, since the brief is about the person, not a project.

The tripwire's code for reading, merging, owning, updating and removing one entry is made generic over the event,
the entry and how ownership is recognised, rather than copied. Everything it promises holds here: other keys and
hooks stay, malformed files are refused untouched, an edited entry is kept unless forced, an entry whose command
changed is replaced, uninstall restores the file. A person's own hook that isn't ours is never touched.
Records are a new kind, `session-hook`, in `.state/agents.json`; check what an older core does with an unknown kind.

One workspace per user already holds (`WORKSPACE_CONFLICT`), so there is one brief.

## Codex's trust

Codex lists an untrusted hook and doesn't run it. In its terminal it asks; behind an app it stays silent.

- Install and `agents status` report the hook as `untrusted` with the remedy: run `/hooks` in Codex, or
  `agents install --trust-codex-hook`.
- That flag starts `codex app-server`, reads `hooks/list`, finds the one hook whose source is this file and whose
  command is exactly the one install wrote, and writes its `currentHash` as trusted with `config/batchWrite`. It never
  computes a hash, trusts another hook or edits `config.toml` itself. Any difference in the answers is `untrusted`
  with the manual remedy, never a failed install.
- The flag is remembered in the record, as `--global-rule` is, so a later install that changes the command renews
  it. `--no-trust-codex-hook` forgets it; Codex keeps its own record.

A person asks for this once per machine. It isn't a workspace setting: a repository someone else can push to must
not waive a tool's review.

## Not doing

- Hooks for Gemini CLI, Copilot CLI and Cursor: guidance reaches them. Each can be added by its documentation later.
- Registering automatically. A useful concept needs someone who knows the project.
- A schedule or a watcher. The next session is soon enough.
