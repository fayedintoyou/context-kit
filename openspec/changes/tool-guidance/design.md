# Design

## Pieces

`guidance/<name>.md` in the workspace root, in file-name order (`10-delivery.md`, `20-…`).
Optional front matter; anything else in it is `INVALID_GUIDANCE`:

    ---
    tools: [claude, codex, gemini, copilot, cursor]   # default: every tool
    systems: [macos, linux, windows]                  # default: every system
    ---

Tools: `claude`, `codex`, `gemini`, `copilot`, `cursor`, and `chat` for apps with no shell or
checkout (Claude and ChatGPT on the web and phone, Gemini's app). A client the server doesn't
know is `chat` over HTTP, and over stdio gets the pieces that name no tools.

`{{concept <hub>:/<concept>}}` names a hub document. A tool with files gets its absolute path
in this machine's clone; `chat` gets the `read_concept` call that opens it. An unknown concept
fails `validate`, so a rename can't leave a dead pointer. `{{workspace}}` is the clone's path;
a piece that can reach `chat` may not use it.

The rendered text is at most 12,000 characters per tool (`GUIDANCE_TOO_LARGE`): it is loaded
into every session.

## Where it goes

| Tool | Place | How |
| --- | --- | --- |
| Claude Code | `~/.claude/rules/context-kit-guidance.md` | own file, as the global rule |
| Codex | `$CODEX_HOME/AGENTS.md`, or `AGENTS.override.md` when that holds text, since Codex then reads only it | marked block |
| Gemini CLI, Antigravity | `~/.gemini/GEMINI.md` | marked block |
| Copilot CLI | `~/.copilot/instructions/context-kit.instructions.md` | own file |
| Cursor | none it can own | `unsupported`; the MCP server serves it |

Sources: openai/codex `codex-home/src/instructions/mod.rs`; Gemini CLI and Antigravity's rules
docs; GitHub's Copilot CLI "add custom instructions". To re-check before building.

Guidance is on whenever the workspace has a `guidance/` directory; removing it removes what
was installed. User scope only.

**Own files** reuse the global rule's code (record by file identity and hash, symlink refusal,
interrupted-write recovery), made generic over name, path and text.

**Marked block:** between `<!-- context-kit guidance: start … -->` and `… end -->`. Install
replaces only the text between, leaving every other byte. The record holds the block's hash:
an edited block is `edited` and kept unless `--force`. Missing, repeated or half markers
refuse (`GUIDANCE_MALFORMED`). A file that is a symbolic link refuses (`SYMLINKED_PATH`),
naming the target. Uninstall removes the block, and the file only if install created it and
nothing else is left.

**Shell file:** one more Claude Code hook entry, `SessionStart`, that appends
`guidance/shell.sh` to `$CLAUDE_ENV_FILE`. The guard's settings code is made generic over
event and entry. Codex has no equivalent; its pieces say in words what the file does.

## Over MCP

`lib/guidance.mjs` maps `clientInfo.name` to a tool. The low-level `Server` fixes
`instructions` before the client is known, so the factory registers its own `initialize`
handler around the SDK's. A tool that has guidance installed on this machine by this workspace
gets none, or it would read everything twice; others get theirs, cut at 2,000 characters with
a line saying `get_guidance` has the rest, because clients trim long instructions.

`get_guidance` is read-only, on both transports, with `tool` optional and defaulting to the
caller. Its description asks chat apps to call it before the first answer about the person's
own work: OpenAI documents that ChatGPT reads `instructions`; for claude.ai it is unconfirmed.

Guidance is read at each call, so a server started before an edit isn't stale.

## Not doing

- Per-machine pieces: `systems` covers what differs today.
- Editing a person's shell profile.
- Syncing a tool's own memory. Moving facts into hubs is the workspace's work.
