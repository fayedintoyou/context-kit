# Tasks

## 1. Tripwire replacement

- [x] 1.1 Treat an owned entry that equals the recorded entry, or is this workspace's own pinned core under Node, as the install's own, and replace it. Keep the recorded entry when an edited one is kept. Verify with `test/e2e/merge-guard.test.mjs` linked to `agent-installation / A new command replaces the old entry`, with the existing `Malformed or edited settings` and `Forcing past an edit` tests still passing, on Node, the executable job and Windows.
