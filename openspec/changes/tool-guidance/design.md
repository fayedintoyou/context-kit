# Design

An independent plan review (2026-12-24) found the first design not ready: it edited files a
person writes in, let the client choose what a remote server sends, and depended on a private
SDK method. This is the smaller design that came out of it.

## Pieces

`guidance/<name>.md` in the workspace, composed in file-name order. Optional front matter:

    ---
    tools: [claude, codex]      # default: every local tool, never chat
    systems: [macos]            # default: every system
    ---

Local tools: `claude`, `codex`, `gemini`, `antigravity`, `copilot`, `cursor`. `chat` is a remote
app with no shell or files, and a piece reaches it only by naming it. Any other field, tool or
system is `INVALID_GUIDANCE`, and more than 12,000 characters for one tool is
`GUIDANCE_TOO_LARGE`. `validate` checks every combination. A `chat` text holding this workspace's
path or the home directory is refused too: it could only be a mistake.

No template language: pieces name hub documents as people do (`~/context/hubs/…`, or a concept
reference for `chat`).

## Files

| Tool | File |
| --- | --- |
| claude | `$CLAUDE_CONFIG_DIR` or `~/.claude`, `rules/context-kit-guidance.md` |
| codex | `$CODEX_HOME` or `~/.codex`, `AGENTS.md` |
| gemini | `$GEMINI_CLI_HOME` or `~`, `.gemini/GEMINI.md` |
| antigravity | `~/.gemini/config/rules/context-kit-guidance.md`, front matter `trigger: always_on` |
| copilot | `$COPILOT_HOME` or `~/.copilot`, `instructions/context-kit-guidance.instructions.md` |
| cursor | none: `unsupported`, use `get_guidance` |

`agents guidance --agent claude,codex,…` turns a tool on; `--off` turns it off and removes the
file. Every file is wholly Context Kit's. `.state/guidance.json` holds, per tool, the path and
the hash written. A write happens only when the path is free, already holds exactly the text to
write, or still holds the recorded hash. Otherwise:

- `conflict` / `GUIDANCE_FOREIGN`: something else is there, or it is a symbolic link. Nothing is
  written; the message says to move that text into a guidance piece, or remove the file, and
  run it again. Codex and Gemini read one file, so for them this is the migration step.
- `edited`: the file changed since. Kept, unless `--force`, which first copies it beside itself
  as `<name>.context-kit-kept-<time>`.

New files are hard-linked into place, which fails if one appeared; replacements are renamed over
after reading the hash again. Codex reads `AGENTS.override.md` first when it holds text, so the
result carries a warning when one does.

Two workspaces: `agents guidance` refuses unless this workspace owns the launcher, as install
does (`WORKSPACE_CONFLICT`).

## Staying current

`repos sync`, which the pull hook runs, rewrites the files of the tools that are on, by the same
rules, and removes one whose text became empty. `agents status` lists each as `installed`,
`stale`, `edited`, `missing` or `off`; `agents uninstall` removes them. A machine whose core
predates this keeps its last files; `status` there can't show them, so the release notes say to
upgrade first.

## Over MCP

`get_guidance` is read-only. Over HTTP it takes no argument and always returns `chat`, whatever
the client calls itself, and the server passes the same text, up to 2,000 characters, as
`instructions` when it builds a session's server. Over stdio it takes an optional `tool` and
otherwise goes by the client's declared name: `claude-code`, `codex-mcp-client`,
`gemini-cli-mcp-client`, `antigravity-client`, `cursor…`, `copilot…`; an unknown one gets the pieces
that name no tools. It is read at each call, so an edit needs no restart.

What a remote client can read is unchanged: every hub the origin exposes. Guidance adds nothing
that isn't marked `chat`.

## Not doing

Editing blocks inside other people's files; per-client `initialize`; per-machine pieces; shell
setup; a tool's own memory.
