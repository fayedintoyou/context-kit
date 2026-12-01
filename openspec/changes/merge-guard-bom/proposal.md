# Proposal

## Why

Issue #101: the merge tripwire fails open when its stdin starts with a UTF-8 byte-order
mark. A Windows 11 machine piped a payload for `gh pr merge 1 --squash` from Windows
PowerShell 5.1, which adds the mark. The tripwire allowed it with `could not read the hook
payload, allowing`, and denied the same payload without the mark. Claude Code itself sends
no mark, so real sessions are guarded, but an encoding accident shouldn't be a bypass.

## What Changes

- The tripwire strips one leading U+FEFF from the payload before parsing it.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pull-request-landing`: `A tripwire on raw merges` reads a payload that starts with a
  byte-order mark, and gains a scenario for it.

## Impact

- **Code:** `bin/merge-guard.mjs` (`runGuard`).
- **Tests:** `test/e2e/merge-guard.test.mjs`, run under Node and against the executable.
