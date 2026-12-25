# Proposal

## Why

A workspace travels between machines and tools, but how a person wants agents to work does
not. It sits in one tool's file on one machine: a Claude Code rule, a hand-made link to
`~/.codex/AGENTS.md`, nothing at all for Gemini or a phone app. One wording can't serve them
all either. A coding agent needs to know which tests to run on a busy machine; a chat app on
a phone has no shell, no checkout and no file paths. Shell facts depend on the system and the
tool.

## What Changes

- A workspace keeps **guidance**: Markdown pieces in `guidance/`, each saying which tools and
  systems it is for. One composition function renders them for one tool on one system.
- `agents install` writes the result where each tool reads a person's own instructions:
  Claude Code, Codex, Gemini CLI (whose file Antigravity shares) and Copilot CLI. The pull
  hook, which today refreshes only the generated skills, refreshes installed guidance too, so
  an edit reaches every machine.
- The MCP server gives a client the guidance for that client, told by the name it declares:
  through `instructions` when it connects, and through a `get_guidance` tool.
- `guidance/shell.sh`, when present, is loaded into the shells Claude Code starts.
- `context-kit guidance [--tool] [--system]` prints what a tool would get.

## Capabilities

### New Capabilities

- `tool-guidance`: pieces, composition, and serving them over MCP and the CLI.

### Modified Capabilities

- `agent-installation`: installing guidance and the shell file into each tool.

## Impact

- **Code:** new `lib/guidance.mjs`; `lib/install.mjs`, `lib/operations.mjs`,
  `lib/mcp/server.mjs`, `bin/hub.mjs`, help topics.
- **Existing files:** a person's own `AGENTS.md`, `GEMINI.md` or settings are never replaced:
  guidance goes in a marked block, or a file of its own where the tool reads a directory.
- **Release:** machines running the executable need a release to get it.
