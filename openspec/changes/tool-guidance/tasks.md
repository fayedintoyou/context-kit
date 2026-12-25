# Tasks

## 1. Pieces and composition

- [ ] 1.1 `lib/guidance.mjs`: read, validate and render pieces; `validate` covers them; `guidance` CLI command and help topic. Verify with `test/e2e/guidance.test.mjs`.

## 2. MCP

- [ ] 2.1 `get_guidance` on both transports, client-to-tool mapping, `instructions` per client. Verify over stdio and HTTP with the SDK client.

## 3. Installing

- [ ] 3.1 Own-file guidance (Claude Code, Copilot CLI) on the global rule's code, made generic.
- [ ] 3.2 Marked blocks (Codex, Gemini CLI).
- [ ] 3.3 The `SessionStart` shell entry on the guard's code, made generic.
- [ ] 3.4 `status`, `uninstall`, pull sync and Windows paths for all of these. Verify with `test/e2e/agents-guidance.test.mjs`.

## 4. Docs

- [ ] 4.1 README, `docs/format.md`, the `addons-and-install` and `commands` topics, and release notes.
