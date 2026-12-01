## ADDED Requirements

### Requirement: Reused clone brought up to date
When `setup --from` reuses a clone, it SHALL first fetch `origin`. A clean checkout whose branch tracks `origin` and is only behind SHALL be fast-forwarded. Any other checkout, or a failed fetch, SHALL be left as it is and setup continues from it. The result SHALL say which, why and the remedy. A `CORE_UNRELEASED` whose tracked branch pins a release SHALL say to update the clone. Output SHALL omit credentials.

#### Scenario: Clone brought up to date
- **WHEN** a caller runs `setup --from` a source into a clean clone of it, on its tracking branch, after the source gained a commit registering another repository
- **THEN** the clone is fast-forwarded to the source, the result's `update` reports `updated` with both commits, and the routing skill names the new repository

#### Scenario: Local work kept
- **WHEN** a caller runs `setup --from` a source that gained a commit into a clone of it with an uncommitted change to a tracked file, then with a commit of its own, then on a branch with no upstream, then with an untracked file where the new commit adds one
- **THEN** each time the clone's HEAD and files are unchanged, `update` reports `kept` with `dirty`, `diverged`, `no-upstream` and `merge-failed` in turn, and the install still ran

#### Scenario: Stale pin behind a released source
- **WHEN** the executable runs `setup --from` into a clone that pins a commit and has an uncommitted change, while its source now pins the executable's release, and again once the change is undone
- **THEN** the first run fails `CORE_UNRELEASED` saying to update the clone, without re-pinning, and leaves the clone unchanged; the second fast-forwards it and installs with the stored executable

#### Scenario: Unreachable source
- **WHEN** a caller runs `setup --from` a URL with credentials into a clone whose `origin` is that URL, and the URL can't be reached
- **THEN** setup succeeds from the local state, `update` reports `kept` with `fetch-failed`, and neither output stream contains the credentials
