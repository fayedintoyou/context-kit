# Tasks

## 1. The executable (slice `executable`)

- [x] 1.1 Add `test/e2e/support/core.mjs` (`kitHub`, `kitMcp` and `kitGuard` as `{ file,
  args }`, `installedCommand(name)`, `executableOnly`, `nodeOnly(reason)`). Move every e2e
  spawn of the kit's entry points onto it, along with every assertion on a written
  command. Verify that `npm test` stays green under Node with no scenario links
  changed.
- [x] 1.2 Add `lib/runtime.mjs`, holding:
  - `KIT_ROOT`, `VERSION` and `dataDirectory`
  - `entryCommand`, `entryFiles` and `openSpecRuntime`
  - extraction: digest-named, bytes and modes, a marker, a temporary rename retried on
    `EPERM`/`EBUSY`, and a recorded `CORE_FILES_UNWRITABLE` failure
  - toolkit detection

  Route `lib/hubs.mjs` `KIT_ROOT`, `lib/workspace.mjs` `KIT_ACTOR`, the toolkit write
  guards and `lib/specs/openspec.mjs` through it. Verify with `npm test` under Node.
- [x] 1.3 Add the executable's pieces:
  - the `bin/executable.mjs` dispatch, which reports `CORE_FILES_UNWRITABLE` before
    loading an entry
  - export `runGuard()` from `bin/merge-guard.mjs`
  - `.bun-version`
  - `scripts/build-binary.mjs`, which:
    - checks the Bun version and takes `--target`, `--out` and `--release`
    - stamps `-dev.<sha>` unless `--release`, and uses baseline x64 targets
    - builds the OpenSpec bundle with `vendor/schemas` and an empty
      `vendor/bunfig.toml`
    - passes `--no-compile-autoload-bunfig --no-compile-autoload-dotenv`
    - writes `SHA256SUMS`

  Ignore `dist/` and `.build/`. Verify with `test/e2e/executable.test.mjs` linked to
  `core-executable / Run without Node`, `Tripwire from the executable`, `Bun files
  ignored` and `Unwritable data directory`. Check whether a global `~/.bunfig.toml` still
  reaches the OpenSpec child, and record the result in the design.
- [x] 1.4 Point these at `entryCommand`/`entryFiles`:
  - the launcher (`sh` and `.cmd`)
  - the MCP command and the pull hooks
  - the routing skill's direct command
  - the `LAUNCHER_BROKEN` message
  - the tripwire entry (`merge-guard --root <root>`), with per-root ownership that also
    owns this workspace's Node-form entry, and dead-entry detection

  In the executable, make the pull hook's failure text name the launcher. Verify with
  `test/e2e/executable.test.mjs` linked to `agent-installation / Entry points name the
  executable`, `Tripwire per workspace` and `Executable gone`, and with the unchanged
  Node `agents` and `merge-guard` suites.
- [x] 1.5 Verify the embedded core files and OpenSpec inside the executable, with
  `test/e2e/executable.test.mjs` linked to `core-executable / Core files on disk` and
  `Specs without Node`. The latter runs a `skip_specs` change and an archive, with no
  `node` on `PATH`. Then run the whole suite against the executable:
  `CONTEXT_KIT_TEST_BINARY=dist/context-kit-<host> npm test` must be green on macOS. Mark
  the preload and npm-path tests `nodeOnly` with reasons, and list them in
  `docs/testing.md`.
- [x] 1.6 Add the `executable` job to `.github/workflows/checks.yml` (`setup-bun` from
  `.bun-version`, build the `linux-x64` baseline, run the suite with
  `CONTEXT_KIT_TEST_BINARY`), and add it to `.context-kit/landing.json`. Verify that the
  job is green on the slice's PR.

## 2. Pinned releases (slice `pinned-release`)

- [x] 2.1 Add `lib/core.mjs`, which:
  - reads a pin (`github:` and `git+https://github.com/` forms with `#v<semver>`)
  - maps it to a release (owner, repo, version)
  - gives the platform asset name

  Make `coreSpec()` return the release pin in the executable, and under Node when the
  clean checkout's HEAD has tag `v<version>`. Make `pinnedCoreSpec()` pin `#v<VERSION>`
  for an installed copy whose tag exists, deriving the repository URL from `github:`,
  `git+https:` and `git+file:` forms. Add the `version` command to `bin/hub.mjs`
  and help. Verify with `test/e2e/executable.test.mjs` linked to `core-executable /
  Version of the executable` and `New workspace pin`, and with `test/e2e/instance.test.mjs`
  linked to `Version under Node`, `Node init at a release tag` and `Node setup from an
  installed release`. The last uses a copy of the kit without `.git`, whose repository
  is a local bare repository holding the tag.
- [x] 2.2 Implement the store at `versions/<owner>/<repo>/<version>/`:
  - a copy (a clone where possible) of the running file
  - downloads verified against `SHA256SUMS`
  - `CONTEXT_KIT_RELEASE_URL`
  - size and time caps
  - a lost race counts as success
  - `CHECKSUM_MISMATCH`, `CHECKSUM_MISSING` and `DOWNLOAD_FAILED`, with nothing left
    behind

  Verify with `test/e2e/executable.test.mjs`, linked to `core-executable / Pinned release
  downloaded` and `Checksum mismatch`. It uses a local HTTP release server that serves
  the test executable as `v9.9.9` and counts requests.
- [x] 2.3 Make `agents install` in the executable run from the store:
  - an unreleased pin fails `CORE_UNRELEASED` before writing
  - otherwise it stores the target (the pinned release, or its own release when there is
    no pin) and delegates to it with `CONTEXT_KIT_DELEGATED=1`, relaying output and exit
    code, unless it already is the target

  Move test expectations onto `storedCore(env)`. Verify with
  `test/e2e/executable.test.mjs` linked to `core-executable / Install from a download`
  and `Pinned to a commit`, and with the whole suite against the executable.
- [x] 2.4 Make `setup <dir>` and `setup --from` in the executable install the pin into the
  store and run the stored executable, with no npm, reporting `core` as its path.
  `setup --from` of a commit-pinned workspace keeps the clone and fails
  `CORE_UNRELEASED`. In the executable, `init`'s `next` names the running executable,
  and a dev build adds a warning that its pin names an unpublished tag. Pass
  `CONTEXT_KIT_DELEGATED` to the stored executable. Verify with
  `test/e2e/executable.test.mjs` linked to `agent-installation / Create with the
  executable`, `Join with the executable` and `Join a workspace pinned to a commit`, with
  no `npm` or `node` on `PATH`.
- [x] 2.5 Add `.github/workflows/release.yml`, triggered by `v*` tags, `workflow_dispatch`,
  and pull requests touching it or the build script, with three jobs:
  - `build`: check the tag against the version, then build the five `--release` targets
    and `SHA256SUMS`
  - `test`: restore the executable bit, then run the whole suite on ubuntu-latest,
    ubuntu-24.04-arm, macos-latest and macos-15-intel, and on windows-latest the
    `windows` job's suites plus `executable.test.mjs`
  - `publish`: on tags only, publish the tested artifacts as a pre-release with
    provenance attestations

  Add `docs/release.md`, covering:
  - cutting and promoting releases, and never moving a tag
  - dev builds, and upgrading a pin on a machine with Node
  - switching a workspace between Node and the executable, including the old runtime's
    tripwire entry left behind
  - the trust model, with immutable releases as an owner setting
  - deferred work: digest pinning, pruning, and a pin-rewriting command

  Verify with a green `release.yml` run on the slice's pull request.
- [x] 2.6 Bump `package.json` to `0.2.0`. Rewrite `SETUP.md` for the executable:
  - prerequisites
  - per-OS download and checksum commands
  - the launcher in place of `npm run` in steps 4, 6 and 8
  - not saving the download as `~/.local/bin/context-kit`

  Keep the `npx` path as the alternative, pinned to `#v0.2.0`. Add troubleshooting rows
  for `LAUNCHER_IS_CORE`, `CORE_FILES_UNWRITABLE` and `CORE_UNRELEASED`. Update README "Install", the `getting-started`
  and `addons-and-install` help references, and `docs/next.md`. Verify with `node
  bin/hub.mjs validate` and `test/e2e/help.test.mjs`, and check that every command in
  `SETUP.md` exists in the usage.

## 3. Release

- [ ] 3.0 Parent session, before the tag: on the Raspberry Pi, run a `linux-arm64`
  executable from the `release.yml` artifacts (`version`, `help`, and `specs list` in a
  repository with specs). Record `uname -m` and `getconf PAGESIZE`. Verify that the
  commands succeed. If they don't, the Pi stays on npm and the release notes limit
  linux-arm64 (see the design's Migration Plan).
- [ ] 3.1 After both slices land and the parent session has run 3.0, run `release.yml` by
  `workflow_dispatch` on main. Once it is green, push tag `v0.2.0` and check that the
  GitHub release is a pre-release with five executables, `SHA256SUMS` and attestations.
  Verify by downloading `context-kit-linux-x64` and `SHA256SUMS` from the release, then
  running `sha256sum -c --ignore-missing` and `version`.
- [ ] 3.2 Parent session: re-pin the owner's workspace to
  `github:fayedintoyou/context-kit#v0.2.0` with `npm install`, commit, then run `npm run
  agents -- install` on the Mac. Verify that `agents status` reports every item
  installed.
- [ ] 3.3 Parent session: on the Raspberry Pi (linux-arm64) and the Windows PC, download
  the `v0.2.0` executable as `SETUP.md` says and run `setup --from` for the workspace.
  Verify each of these:
  - `agents status`
  - the MCP server in a new agent session
  - a `git pull` sync hook
  - on Windows, no Defender quarantine

  Record the results in `test/manual-checks.md`, then promote the release.

## Workflow follow-up

- Each slice merges through `context-kit pr land`. The openspec workflow archives the
  change once every task is ticked, so 3.0, 3.2 and 3.3 keep it open until the owner's
  checks are done.
