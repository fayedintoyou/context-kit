# Design

An independent plan review (2026-12-24) found the first design not ready: it edited files a
person writes in, let the client choose what a remote server sends, and depended on a private
SDK method. This is the smaller design that came out of it. A second review's findings (ownership by identity, the HTTP
boundary for validation, Gemini CLI and Antigravity sharing a file, Windows coverage) are folded in.

## Pieces

`guidance/<name>.md` in the workspace, composed in file-name order. Optional front matter:

    ---
    tools: [claude, codex]      # default: every local tool, never chat
    systems: [macos]            # default: every system
    ---

Local tools: `claude`, `codex`, `gemini`, `antigravity`, `copilot`, `cursor`. `chat` is a remote
app with no shell or files, and a piece reaches it only by naming it. Any other field, tool or
system is `INVALID_GUIDANCE`, and more than 12,000 characters for one tool is
`GUIDANCE_TOO_LARGE`. The CLI's `validate`
checks every combination; the `validate_hubs` tool over HTTP doesn't look at guidance at all, so
no piece's name or error leaves the machine. A piece that is a symbolic link is refused. A `chat` text holding this workspace's
path or the home directory is refused too: it could only be a mistake.

No template language: pieces name hub documents as people do (`~/context/hubs/…`, or a concept
reference for `chat`).

## Files

| Tool | File |
| --- | --- |
| claude | `$CLAUDE_CONFIG_DIR` or `~/.claude`, `rules/context-kit-guidance.md` |
| codex | `$CODEX_HOME` or `~/.codex`, `AGENTS.md` |
| antigravity | `~/.gemini/config/rules/context-kit-guidance.md`, front matter `trigger: always_on` |

Every other tool is `unsupported` for now and has `get_guidance`. Gemini CLI waits because
Antigravity also loads its `~/.gemini/GEMINI.md`, so the two would mix.

`agents guidance --agent claude,codex,…` turns a tool on; `--off` turns it off and removes the
file. Every file is wholly Context Kit's, owned the way the global rule is: by the identity of
the file it wrote as well as its hash, under the agents lock, with a `pending` record that lets
the next run finish an interrupted write. That code (`installRule`, `ruleState`, `settleRule`,
`removeRule`) is made generic over name, path and text rather than copied. Records live in
`.state/guidance.json`, which older cores never read.

- `conflict` / `GUIDANCE_FOREIGN`: a file Context Kit didn't write is there, even one with the
  same text, or it is a symbolic link. Nothing is written; the message says to move that text
  into a guidance piece, then remove the file, and run it again.
- `edited`: ours, changed since. Kept, unless `--force`, which first copies it beside itself as
  `<name>.context-kit-kept-<time>`.

Codex reads `AGENTS.override.md` first when it holds text, so the result warns when one does.

Two workspaces: `agents guidance` refuses unless this workspace owns the launcher
(`WORKSPACE_CONFLICT`), as install does.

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

If the `chat` pieces can't be composed, HTTP answers `GUIDANCE_UNAVAILABLE` with no detail, and a
session starts without `instructions` rather than failing.

What a remote client can read is unchanged: every hub the origin exposes. Guidance adds nothing
that isn't marked `chat`.

## Not doing

Gemini CLI, Copilot CLI and Cursor files; editing blocks inside other people's files; per-client `initialize`; per-machine pieces; shell
setup; a tool's own memory.
