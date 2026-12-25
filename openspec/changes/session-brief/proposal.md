# Proposal

## Why

A workspace is one person's context on every machine and in every tool, but a session only meets it
when the agent thinks to look. The routing skills are picked by name, so a project nobody registered
is never mentioned: the agent searches the disk and says the hubs have nothing. Nothing notices a new
project either. In the owner's workspace three were built in ten days, one of them live on the web, and
none was in a hub or had a copy off the machine.

A script and two hand-written hooks fixed this on one machine. That is the wrong place: whatever makes
a session start with its context has to arrive with Context Kit, on each machine that uses the workspace.

## What Changes

- `context-kit session` prints a **session brief**: the workspace's repositories with this machine's
  checkouts, its hubs, the projects on this machine it doesn't know, and how to keep both current.
- `agents install` adds a session-start hook that runs it to Claude Code and Codex, on macOS, Linux and
  Windows, as it adds the merge tripwire today. `setup`, which runs install, brings it to a new machine.
- Codex runs a hook only once it is trusted. Install and status say whether it is, and
  `--trust-codex-hook` trusts this one, once, through Codex's own interface.
- `session-ignore.txt` in the workspace lists folders the brief should not call unknown, so the choice travels too.
- Antigravity can be told to run `context-kit session` by a guidance piece. Gemini CLI, Copilot CLI and Cursor
  are reported `unsupported` for now.

## Capabilities

### New Capabilities

- `session-brief`

### Modified Capabilities

None. The hook has its own records, so an older core neither reports nor misreads it.

## Impact

- **Code:** new `lib/session.mjs`; the hook in `lib/install.mjs` (install, status, uninstall), sharing the
  tripwire's settings code; `bin/hub.mjs`; help topics.
- **Release:** 0.3.1. Machines on the executable need it, then `agents install` once.
