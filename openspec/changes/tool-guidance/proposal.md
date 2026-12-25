# Proposal

## Why

A workspace travels between machines and tools, but how a person wants agents to work does
not. It sits in one tool's file on one machine: a Claude Code rule, a hand-made link to
`~/.codex/AGENTS.md`, nothing at all for Gemini or a phone app. One wording can't serve them
all either. A coding agent needs to know which tests to run on a busy machine; a chat app on
a phone has no shell, no checkout and no file paths. Shell facts depend on the system and the
tool.

## What Changes

- A workspace keeps **guidance**: Markdown pieces in `guidance/`, each naming the tools and
  systems it is for. Pieces reach tools on the person's machines unless they say otherwise,
  and a remote chat app only when they name `chat`.
- `agents guidance` turns on writing the composed text to a file of Context Kit's own where
  each tool reads personal instructions: Claude Code, Codex, Gemini CLI, Antigravity and
  Copilot CLI. It never edits a file someone else wrote.
- The pull hook, which today refreshes only generated skills, refreshes these files too.
- `get_guidance` serves it over MCP: over HTTP always the `chat` text, over stdio the text for
  the tool that connected. Over HTTP the server's `instructions` hold the `chat` text as well.
- `context-kit guidance [--tool] [--system]` prints what a tool would get.

## Capabilities

### New Capabilities

- `tool-guidance`

### Modified Capabilities

None. Installing guidance is its own command with its own record, so an older core that
finds the workspace neither installs nor misreads it.

## Impact

- **Code:** new `lib/guidance.mjs`; small hooks in `lib/install.mjs` (status, uninstall, sync),
  `lib/operations.mjs`, `lib/mcp/server.mjs`, `bin/hub.mjs`, help topics.
- **Release:** machines running the executable need a release to get it. Until then their
  tools can still read the pieces and hubs as files.
