# Tasks

## 1. Byte-order mark

- [x] 1.1 Strip one leading U+FEFF from the payload in `runGuard` (`bin/merge-guard.mjs`).
  Verify with `test/e2e/merge-guard.test.mjs` linked to `pull-request-landing / Payload
  with a byte-order mark`, under Node and against the executable.
