# Tasks

- [ ] 1. `lib/session.mjs`, the `session` command, and `session-ignore.txt` with its check in `validate`.
- [ ] 2. The session hook for Claude Code and Codex in install, status, uninstall, moved and adopted workspaces, with its own records; shared settings primitives; the branch for unknown record kinds.
- [ ] 3. Codex's trust in install and status, and `--trust-codex-hook`.
- [ ] 4. README, `SETUP.md`, `docs/format.md`, the `addons-and-install`, `commands` and `troubleshooting` topics, `test/manual-checks.md`, version 0.3.1 and its release notes.
- [ ] 5. `test/e2e/session.test.mjs`, in the `windows` job and the release workflow's Windows suites.

Verify with `test/e2e/session.test.mjs`, each scenario linked, and the tripwire's tests. Tests that compare a whole settings
file or count installed items gain the new entry; what they say of the tripwire doesn't change.
