# Proposal

## Why

A real Windows run of `SETUP.md` found a machine that already had the workspace cloned,
one commit behind its source. That commit was the one re-pinning the workspace to release
`v0.2.0`. Step 3's `setup --from` (run from the `v0.2.0` executable) reused the clone as
it was, read the old pin (a commit) and failed with `CORE_UNRELEASED`. `SETUP.md` says
rerunning `setup --from` "reuses the clone and repairs the install", and no step says to
pull first. The error's advice, to use Node or re-pin, was also wrong: the source was
already re-pinned. Only the clone was stale.

The same run found `gh` looking missing in a PowerShell session started before it was
installed, because `SETUP.md` reloads `PATH` only after an install.

## What Changes

- `setup --from` fetches a reused clone's `origin` before reading it. When the checkout
  is on a branch with an upstream on `origin`, has no uncommitted changes to tracked
  files, and is only behind, setup fast-forwards it, as `git pull` would. Otherwise it
  leaves the checkout as it is and continues from the local state: a dirty checkout, one
  with commits of its own (diverged), a branch with no upstream or a detached HEAD, a
  fast-forward git refuses, or a fetch that fails. The result's new `update` field says
  what happened, why, and the remedy for that reason.
- When the executable refuses a reused clone with `CORE_UNRELEASED`:
  - if the branch it tracks pins a release, the message says to update the clone rather
    than to use Node or re-pin
  - if the fetch failed, it says the source couldn't be reached, so the clone may be
    behind, before the old advice
- Credentials stay out of output, as in `One-command setup`: a failed fetch is reported
  by kind (`authentication failed`, `not found`, `network error`), never by git's text.
- `SETUP.md`:
  - step 1 on Windows reloads `PATH` before the first version checks, not only after an
    install
  - step 3 says a rerun brings the clone up to date when it can
  - step 4 reads `update`, and for `CORE_UNRELEASED` from a reused clone first checks
    whether the clone is behind. That advice works with `v0.2.0`, whose `setup --from`
    doesn't refresh a clone yet. The fix reaches the executable people download only with
    the next release, which is a separate step.
- The `addons-and-install` and `troubleshooting` help references and the README say the
  same.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-installation`: adds `Reused clone brought up to date`.

  This is an added requirement rather than a change to `One-command setup`. That
  requirement is already 492 characters, and the in-flight `single-binary` change
  modifies it. `single-binary` stays open until the owner's release checks. If this
  change also modified the requirement, it would archive first, and `single-binary`'s
  version would later replace it without these rules.

## Impact

- **Code:** `lib/install.mjs` (`joinWorkspace`) and `lib/core.mjs` (the
  `CORE_UNRELEASED` message).
- **Tests:** `test/e2e/agents.test.mjs` (Node) and `test/e2e/executable.test.mjs`.
- **Docs:** `SETUP.md`, `README.md`, `docs/testing.md`,
  `skills/context-kit/references/addons-and-install.md` and
  `skills/context-kit/references/troubleshooting.md`.
- **Compatibility:** a clone that was already current behaves as before. A stale clean
  clone now moves forward, which is what `git pull` would have done. Local work is never
  changed.
