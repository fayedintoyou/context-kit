# Design

## Where it runs

In `joinWorkspace`, right after a non-empty target is accepted as a clone of the source
and before `NOT_A_WORKSPACE`, the pin read and `npm ci`. A fresh clone isn't refreshed:
it is already current. Both runtimes get it, since the npm path installs the clone's
lockfile and would install a stale core the same way.

## Steps

1. `git fetch --quiet origin`, with the scrubbed environment that keeps user config
   (`gitEnvironment(env, { keepConfig: true })`, as the clone uses) plus
   `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`, and a 60-second timeout. A failed
   fetch doesn't stop setup, so it shouldn't wait on a prompt or a dead network for
   long. SSH can still prompt on a terminal (a host key or passphrase), as it can for
   the clone. Its `kind` comes from `cloneFailure`, which gives a kind and never git's
   text, so no URL or credential can leak.
2. The branch to follow is the current branch's upstream (`@{u}`) when it is on
   `origin`, which is the branch `git pull` would merge. A detached HEAD, or a branch with
   no upstream on `origin`, is `no-upstream`. The tracked branch of the workspace is
   normally `main`, but a person working on another tracked branch gets that branch
   updated, as `git pull` would.
3. `git status --porcelain --untracked-files=no`: any output is `dirty`. Untracked
   files don't count, since a fast-forward keeps them. Workspaces ignore `.state/` and
   `node_modules/`.
4. `git rev-list --left-right --count HEAD...<ref>`: behind 0 is `current`, with
   `ahead` when the clone has commits of its own. Ahead and behind is `diverged`.
5. Behind only: `git merge --ff-only --quiet <ref>` with hooks off
   (`-c core.hooksPath=<a path that doesn't exist>`). Otherwise the workspace's
   `post-merge` hook would run the old core's `repos sync`, which the install after it
   redoes anyway. If git refuses, as for an untracked file the update would overwrite,
   the reason is `merge-failed`. Git checks before it moves anything, so a refusal leaves
   the checkout as it was. An I/O failure partway through, such as a file locked on
   Windows, could leave the tree partly updated. Setup then reports `merge-failed` and
   says to look at `git status` there.

## Result

`update` appears only when the clone was reused:

```json
{ "state": "updated", "branch": "main", "upstream": "origin/main", "from": "<sha>", "to": "<sha>" }
{ "state": "current", "branch": "main", "upstream": "origin/main", "ahead": 1 }
{ "state": "kept", "reason": "dirty", "branch": "main", "upstream": "origin/main", "behind": 1, "message": "…" }
```

`ahead` appears only when it isn't 0. `reason` is one of `fetch-failed`, `no-upstream`,
`dirty`, `diverged` or `merge-failed`. `message` is a sentence for the person with the
remedy for that reason:

- `fetch-failed`: the source couldn't be reached (the kind), so the clone may be behind
  it. Check sign-in and the network, then run `setup --from` again.
- `no-upstream`: the checkout is on a branch with no upstream on `origin`, or a detached
  HEAD. Switch to the source's default branch (from `origin/HEAD`), or make the branch
  track it, then run it again.
- `dirty`: tracked files have changes. Commit or stash them, then `git pull --ff-only`.
- `diverged`: the clone has commits the source doesn't. Merge or rebase onto the
  upstream (`git pull`), then push.
- `merge-failed`: git refused the fast-forward, often because an untracked file is in
  the way. Run `git -C <root> status` and `git -C <root> pull --ff-only` there to see why.

Each of these is the person's work to decide on, so `SETUP.md` tells the agent to ask
before stashing, committing or rebasing.

## CORE_UNRELEASED

`unreleased(root, spec, extra)` in `lib/core.mjs` takes an optional replacement for its
advice and extra details. In `joinWorkspace` under the executable, when the clone's pin
names no release:

- If the fetch failed, the message says the source couldn't be reached (the kind), so
  the clone may be behind it, and to run `setup --from` again once it can be reached.
  Only after that does it give the old advice, for a source that pins a commit too.
- Otherwise setup reads `package.json` at the followed ref (`git show
  <ref>:package.json`), or at `origin/HEAD` for a clone that follows no branch. If that
  pins a release, the message says the source pins `<spec>`, and the advice depends on
  the clone:
  - When the clone was kept, it says why (the `update` message) and to update it, then
    run `setup --from` again. It doesn't mention re-pinning.
  - When the clone is current, the commit pin is the clone's own, from its commits or
    uncommitted changes. The message says so and points at `git status` and `git log`.

  The details carry `upstreamPin`.
- When the ref also pins a commit, or can't be read, the old advice stays. A kept
  clone's `update` message comes first.

The details always carry `update`. `agents install`'s own `CORE_UNRELEASED` is
unchanged: it never fetches. The pin is redacted in the message and details, since a
`git+https://<login>@…` pin could carry a token.

## Reaching people

`SETUP.md` downloads `v0.2.0`, and `npx …#v0.2.0` runs it too. That release's `setup
--from` doesn't refresh a clone, so this fix reaches people only with the next release.
Cutting it is a separate step (`docs/release.md`), outside this change. Until then,
`SETUP.md` step 4 handles a `CORE_UNRELEASED` from a reused clone by hand: fetch, check
whether the clone is behind, fast-forward it when it can, then run step 3 again. That
works for `v0.2.0` and stays right after the release. Step 4 also reads `update` when
the result has it.

## Not done

- No `--no-update` flag. The rule only ever fast-forwards a clean checkout on its
  tracked branch, which `git pull` would do too.
- No release here: see "Reaching people".
