# Proposal

## Why

On a real Windows machine that moved from the npm/Node install to the v0.2.0 executable,
`setup --from` updated every item except the merge tripwire. Install reported it `edited`
("holds an edited merge-guard entry; it is kept. Pass --force to replace it"), although
nobody had edited it. The settings held exactly the entry the earlier Node install wrote.
Install compared the settings only with the entry the current runtime would write, so its
own older entry looked like a person's edit. In the edited branch, it also overwrote its
record with the new entry, so later runs lost track of what it had written. The tripwire
kept running through Node, against the old npm core. The same happens after a Node upgrade
changes `process.execPath`.

## What Changes

- An owned tripwire entry is replaced, not kept as edited, when it equals the recorded
  entry from an earlier install, or is the 2-word Node form running this workspace's own
  pinned core (`<root>/node_modules/context-kit/bin/merge-guard.mjs`).
- When an entry is genuinely edited and kept, the record keeps the entry the install
  wrote, so a later run can still recognize its own.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-installation`: `The merge tripwire` replaces an entry it wrote whose command has
  since changed.

## Impact

`lib/install.mjs` (`installGuard`) and `test/e2e/merge-guard.test.mjs`.
