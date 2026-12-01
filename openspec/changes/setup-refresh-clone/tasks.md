# Tasks

## 1. Bring a reused clone up to date

- [x] 1.1 In `joinWorkspace` (`lib/install.mjs`), refresh a reused clone as `design.md`
  says: fetch `origin` (60-second timeout, no prompts), follow the branch's upstream on
  `origin`, check clean, ahead and behind, and fast-forward with hooks off. Report it as
  `update`, with a remedy for each reason. Verify with `test/e2e/agents.test.mjs` linked
  to `agent-installation / Clone brought up to date`, `Local work kept` and `Unreachable
  source` (Node, `nodeOnly('setup by npm')`), and with the unchanged `Rerun repairs`
  test. List the new `nodeOnly` tests in `docs/testing.md`.
- [x] 1.2 Let `unreleased` in `lib/core.mjs` take replacement advice and extra details,
  and redact the pin. In the executable's `joinWorkspace`, say to update the clone when
  the followed ref pins a release, and that the source couldn't be reached when the
  fetch failed. Verify with `test/e2e/executable.test.mjs` linked to `agent-installation
  / Stale pin behind a released source` and `Clone brought up to date`, and with the
  unchanged `Join a workspace pinned to a commit` test.

## 2. Docs

- [x] 2.1 `SETUP.md`:
  - step 1: reload `PATH` before the version checks in PowerShell
  - step 3: say a rerun brings the clone up to date when it can
  - step 4: read `update` when present; for `CORE_UNRELEASED`, first check by hand
    whether a reused clone is behind its source and fast-forward it (asking the person
    before touching their changes), which works with `v0.2.0`; only then the Node or
    re-pin advice

  Update the README and the `addons-and-install` and `troubleshooting` help references
  to match. Verify with `node bin/hub.mjs validate` and `test/e2e/help.test.mjs`.
