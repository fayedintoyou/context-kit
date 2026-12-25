# Testing

Run `npm run test:quick` to check CLI and MCP help, repository resolution and which transports expose local repository tools. PRs and main still run the full suites. A newer commit cancels unfinished checks on the same PR.

Behavior is proven end to end and linked to the spec scenario it demonstrates.
`npm test` runs `test/spec-links.test.mjs`, which fails when a scenario in
`openspec/specs` or an in-flight change has no linked test, or a link names a
scenario that does not exist. `npm run spec-links` prints the full map.

A change delivered in slices (`slices.yaml`, see [delivery](delivery.md)) is
checked a slice at a time: a scenario needs its test once a slice implementing
its requirement has landed, or has an `OpenSpec-Slice` trailer commit on the
current branch that isn't on the plan's base. Until then it is listed as pending
(`○`) and doesn't fail. When a scenario is required only because its slice
landed on the base, and HEAD has no record of that landing (no trailer or
merge commit), the failure says so: if the branch is behind the base, update it
and re-run; otherwise link the test.
A requirement no slice names is always required, and so is every scenario of a sliced change whose progress can't be read, as in a
shallow clone; the output says why. Archive still needs every scenario linked.

## Shards

CI splits each suite across parallel jobs. `node scripts/run-shard.mjs 2/6` runs shard 2 of 6 of
what `npm test` runs; extra arguments and files go to `node --test`. A preload
(`scripts/shard/`) serves each test file's `node:test` so that a top-level test registers only in
its shard: a file's tests are numbered in the order it registers them and dealt round-robin, so a
slow file spreads over every shard. Test files, names and assertions are unchanged, and a new
test or file joins the shards by itself. Shard names are `structural shard (22, 2/6)`,
`windows shard (1/3)` and `executable shard (4/6)`; `structural`, `windows` and `executable` are
the checks `.context-kit/landing.json` names, and each fails when any shard of its job failed, was
cancelled or was skipped. `structural (22)` and `structural (24)` both read the shards of both Node
versions, so a failure on one shows on both.

`node scripts/run-shard.mjs --check 6` lists the suite whole and dealt into 6 shards without
running a test, and fails when the shards hold different tests, a shard is empty, or a shard matrix
in `.github/workflows/checks.yml` or `release.yml` lacks one of its shards. Shard 1 runs it in CI.
The release workflow shards each executable's suite the same way, two or three shards a platform, except
Apple silicon, which runs whole because GitHub often has no second machine free. Shards need
Node 22.15 or later (`module.registerHooks`); `npm test` is unchanged.

## Main after a merge

A push to main whose files a pull request's passed `checks` run already tested doesn't run the suites again
(`tested` in `checks.yml`): it runs only the link check, which reads main's new history. The weekly run and a
manual run (`gh workflow run checks.yml`) always test everything.

## End-to-end first

Tests in `test/e2e/` drive the real interfaces: CLI subprocesses, an MCP SDK
client over stdio, and the pinned OpenSpec CLI against temporary repositories and
an isolated OpenSpec registry (`XDG_DATA_HOME`, `XDG_CONFIG_HOME`). Shared
functionality, meaning anything reachable through both CLI and MCP, is tested
through those interfaces, not through internal modules.

Link a test to every scenario it demonstrates, directly above `test(`:

```js
// spec: context-workspaces / Capture and find
test('captured notes are searchable with inbox enabled', async t => { ... });
```

These need not be formal evals. A scenario's WHEN/THEN should read as the test's
setup and assertions.

## Unit tests, under strict rules

A unit test in `test/unit/` is allowed only when all of these hold:

- An end-to-end test cannot show the behavior reliably, such as a race between
  two reads or an input space too large to drive through a subprocess.
- It calls real project code. Fakes stand in only for external boundaries
  (OpenSpec, git, the file system), never for another project module.
- When it is a scenario's evidence, its link carries a reason:

```js
// spec: canonical-spec-audit / Referenced store changes during audit
// because: the change must land between the audit's two collections, which a subprocess cannot time reliably.
```

Do not add unit tests to cover implementation details an end-to-end test already
exercises. Prefer extending an end-to-end test.

## Windows

The `windows` job in `.github/workflows/checks.yml` runs the link check and the
`agents`, `guidance`, `instance`, `repo-context`, `repos`, `session` and `workspace` suites natively on `windows-latest`
with Node 24, and is a required check. Helpers in `test/e2e/support/platform.mjs`
keep tests portable:

- `fakeCli` writes a fake harness CLI: an executable Node script, or on Windows a
  `.cmd` shim running a Node script, as npm's shims do.
- `searchPath` and `systemPath` build a minimal `PATH`; `environment` merges
  environments with one key per variable, since Windows names are caseless.
- `posixShell` is `/bin/sh`, or Git's `sh.exe`, as Git Bash runs commands for an agent.
- `windowsOnly` marks the Windows scenarios (`Run from anywhere on Windows`,
  `Harness CLIs as shims`, `No HOME`); their evidence is this job.
- `posixOnly(reason)` skips a test that needs a POSIX facility. Each one is listed
  here with its reason:

  - `agents`: *a hook that cannot be written still leaves the move recorded*: a
    directory's mode does not stop writes on Windows.
  - `agents`: *a hook that cannot be read is reported and never replaced*: a file's
    mode does not stop reads.
  - `agents`: *a workspace path with a backtick and a newline keeps the skill's
    commands runnable*: a Windows file name cannot hold a newline.
  - `agents`: *a late write through a descriptor to the file install replaced or
    uninstall deleted is kept*: the write needs POSIX file semantics for a replaced or
    deleted file that is still open.
  - `repos`: *a main checkout whose path holds a newline is recorded through its
    worktree*: a Windows file name cannot hold a newline.
  - `repo-context`: *when the record cannot be written the clone stays, and the next
    open adopts it*: a directory's mode does not stop writes on Windows.
  - `repo-context`, a symlink needs a privilege Windows runners lack: *a symlinked
    CLAUDE.md gets a warning …*, *a tracked directory replaced by a symlink to
    outside …*, *a pack lists only tracked files, never mentions untracked ones …*, *a
    selected file, or its directory, replaced by a symlink makes the pack dirty*.
  - `repo-context`, a path or file name Windows cannot hold: *opening 98 levels down
    …*, *every mix of long metadata, deep subpaths and big trees …* and *declared
    items at every bound …* pass its path length limit; *role excludes cover names
    with newlines …* needs a newline in a file name; *the command to read a trimmed
    context in full is shell-quoted …* needs `$(`, `/` and spaces in a concept name.
  - `repo-context`, the test runs a POSIX shell or `/usr/bin` search path: *400 long
    root file names fit 8 KiB …* (the expected listing command is quoted for one),
    *omitted directories open on their own …*, *fsmonitor, clean and process filters,
    hooks and injected git settings never run …*, *validate_hubs over HTTP reads no
    checkout …* and the six `--check-mcp` tests (*with --check-mcp open and pack
    report …*, *a probe that outlives its timeout …*, *each agent has an overall
    deadline …*, *a relative PATH entry is never used …*, *open asks about only the MCP
    names …*, *without --check-mcp …*), whose fake agent CLIs are POSIX scripts.
  - `repo-context`: *when execute() re-runs an open that cloned, the final error still says the
    repository was cloned*: its git shim must be found on `PATH`, which Windows `execFile` bypasses.
  - `repo-context`: *the same commit checked out at two paths …*: the two checkouts
    hash differently on Windows (not yet explained).

  Parts of two `guidance` tests return early on Windows: the symbolic links in *a file
  Context Kit did not write …* and in *validate and guidance refuse a piece …*.

  Parts of three tests are skipped the same way: the unwritable half of *an
  unwritable or symlinked shared directory keeps every legacy Codex copy* (its
  symlinked half runs), and the file-mode checks in *the launcher runs the workspace
  from any directory* and *Copilot CLI and Cursor config files gain one entry*.

On Windows the core is checked out with LF endings, as npm installs it. The tests
`Disable an addon and reinstall` and `A pull rebuilds the skill` make the workspace a
checkout with `core.autocrlf=true`, so its text files end lines in CRLF, as Git for
Windows checks them out by default.

## The executable

The same suite runs against the single executable (`scripts/build-binary.mjs`, which
needs the Bun in `.bun-version`):

```sh
node scripts/build-binary.mjs
CONTEXT_KIT_TEST_BINARY=dist/context-kit-darwin-arm64 npm test
```

Tests start the kit through `test/e2e/support/core.mjs`, never `bin/*.mjs` directly:

- `kitHub`, `kitMcp` and `kitGuard` are `{ file, args }` pairs for the CLI, the MCP server
  and the tripwire: this checkout under Node, or the executable named by
  `CONTEXT_KIT_TEST_BINARY`.
- `installedCommand(name, env)` is the command `agents install` writes for an entry
  point (see below).
- `executableOnly` marks the `core-executable` scenarios and the executable's
  `agent-installation` ones. Their evidence is the required `executable` job in
  `.github/workflows/checks.yml`, which builds the Linux x64 executable and runs the whole
  suite against it.
- `nodeOnly(reason)` skips a test that needs Node itself. Each one is listed here with its
  reason:

  - `agents`: the six `setup` tests: setup by npm.
- `session`: *setup --from installs both hooks …*: setup by npm; *when the core moves …*:
  copies the Node core.
  - `agents`: *an install killed right after a swap …* and *a kill right after a swap
    between --link and copy …*: a Node preload kills the install.
  - `agents`: *a harness writing its config …*, *a writer racing every attempt …* and *a
    file the install created is deleted on uninstall …*: a Node preload races the edit.
  - `agents`: *a late write through a descriptor …*: a Node preload writes late.
  - `agents`: *an uninstall that loses the agents lock …*: a Node preload takes the lock.
  - `guidance`: *an edited file is kept …* and *a write killed after the swap …*: a Node
    preload edits or kills during a write.
  - `archival`: *SIGINT/SIGTERM during a rehearsal …*: a Node preload slows OpenSpec.
  - `merge-guard`: *workspaces run from the same core share one guard entry*: the
    executable gives each workspace its own entry (`Tripwire per workspace`).
  - `instance`: *init pins the core repository …*: the executable pins its own release
    (`New workspace pin`).
  - `instance`: *version under Node …* and *a clean checkout of the core at its release
    tag …*: Node itself.
  - `instance`: *setup from an installed copy …*: setup by npm.

  From the executable, `agents install` runs from the store under the test's data
  directory, so tests that check a written command compare it with
  `installedCommand(name, env)`. That is the stored executable (`storedCore(env)`) once an
  install has put it there, and the executable under test until then.

  A few tests start Node on purpose, and pass either way:
  - an npm-installed second core
  - the `openspec` workflow's `node bin/hub.mjs`
  - a preloaded install killed midway
  - the wide `repos scan` with `--stack-size=100`

## Manual checks

A scenario about an agent's reasoning rather than program behavior goes in
`test/manual-checks.md` with how it is verified. Keep this list short. A scenario
listed there is a candidate for a sharper, testable rewrite.
