# Tasks

## 1. The executable (slice `executable`)

- [ ] 1.1 Add `lib/runtime.mjs`, holding:
  - `KIT_ROOT`, `VERSION` and `dataDirectory`
  - `entryCommand`, `entryFiles` and `openSpecRuntime`
  - the digest-named extraction, with a marker and a temporary rename

  Route `lib/hubs.mjs` `KIT_ROOT`, `lib/workspace.mjs` `KIT_ACTOR` and
  `lib/specs/openspec.mjs` through it. Verify with `npm test`: the Node suite stays green
  with no output change.
- [ ] 1.2 Add the executable's pieces:
  - the `bin/executable.mjs` dispatch (`mcp`, `merge-guard`, CLI)
  - export `runGuard()` from `bin/merge-guard.mjs`
  - `scripts/build-binary.mjs`, with `--target`, `--out` and `--version`, the OpenSpec
    bundle, and `SHA256SUMS`
  - ignore `dist/` and `.build/`

  Verify by building the host target: the executable must answer `help`, and
  `merge-guard` must deny a raw PR merge. Verify with `test/e2e/executable.test.mjs`
  linked to `core-executable / Run without Node` and `Tripwire from the executable`.
- [ ] 1.3 Point these at `entryCommand`/`entryFiles`:
  - the launcher (`sh` and `.cmd`)
  - the MCP command and the pull hooks
  - the tripwire entry, including ownership and dead-entry detection
  - the routing skill's direct command
  - the `LAUNCHER_BROKEN` message

  Verify with `test/e2e/executable.test.mjs` linked to `agent-installation / Entry points
  name the executable` and `Executable gone`, and with the unchanged Node `agents` suite.
- [ ] 1.4 Verify the embedded core files and OpenSpec inside the executable. Use
  `test/e2e/executable.test.mjs` linked to `core-executable / Core files on disk` and
  `Specs without Node`, the latter with a `PATH` holding no `node`.
- [ ] 1.5 Add `test/e2e/support/core.mjs` (`hub`, `mcp`, `guard`, `executableOnly`,
  `nodeOnly(reason)`), and move every e2e spawn of the kit's entry points onto it. Mark
  the preload and npm-path tests `nodeOnly` with reasons, and list them in
  `docs/testing.md`. Verify that `npm test` is green under Node, and that
  `CONTEXT_KIT_TEST_BINARY=dist/context-kit-<host> npm test` is green on macOS.
- [ ] 1.6 Add the `executable` job to `.github/workflows/checks.yml` (Bun 1.4.5, build
  `linux-x64`, run the suite with `CONTEXT_KIT_TEST_BINARY`), and add it to
  `.context-kit/landing.json`. Verify that the job is green on the slice's PR.

## 2. Pinned releases (slice `pinned-release`)

- [ ] 2.1 Add `lib/core.mjs`, which:
  - reads a pin (`github:` and `git+https://github.com/` forms with `#v<semver>`)
  - maps it to a release
  - gives the platform asset name

  Make `coreSpec()` in the executable return the release pin. Add the `version` command
  to `bin/hub.mjs` and help. Verify with `test/e2e/executable.test.mjs` linked to
  `core-executable / Version of the executable` and `New workspace pin`.
- [ ] 2.2 Implement the store:
  - a hard link or copy of the running file
  - downloads verified against `SHA256SUMS`
  - `CONTEXT_KIT_RELEASE_URL`
  - size and time caps
  - `CHECKSUM_MISMATCH`, `CHECKSUM_MISSING` and `DOWNLOAD_FAILED`, with nothing left
    behind

  Verify with `test/e2e/executable.test.mjs`, linked to `core-executable / Pinned release
  downloaded` and `Checksum mismatch`. It uses a local HTTP release server that serves
  the test executable as `v9.9.9`.
- [ ] 2.3 Make `agents install` in the executable follow the pin:
  - no pin: it runs as is
  - an unreleased pin: it fails `CORE_UNRELEASED` before writing
  - its own release: it runs as is
  - another release: it delegates to the stored executable and relays its output and
    exit code, never delegating from the store's own path

  Verify with `test/e2e/executable.test.mjs` linked to `core-executable / Pinned to a
  commit`.
- [ ] 2.4 Make `setup <dir>` and `setup --from` in the executable install the pin into the
  store and run the stored executable, with no npm, reporting `core` as its path. Verify
  with `test/e2e/executable.test.mjs` linked to `agent-installation / Create with the
  executable` and `Join with the executable`, with no `npm` or `node` on `PATH`.
- [ ] 2.5 Add `.github/workflows/release.yml` with three jobs:
  - `build`: check the tag against the version, then build the five targets (x64
    baseline) and `SHA256SUMS`
  - `test`: run the e2e suite against the executable on ubuntu-latest,
    ubuntu-24.04-arm, macos-latest and windows-latest
  - `publish`: on tags, publish as a pre-release

  Add `docs/release.md`, covering cutting and promoting releases, never moving tags, the
  trust model, and the deferred digest pinning and pruning. Verify with a green
  `workflow_dispatch` run on the slice branch.
- [ ] 2.6 Bump `package.json` to `0.2.0`. Rewrite `SETUP.md` steps 1 and 3 for the
  executable, with per-OS download and checksum commands, and keep the `npx` path as the
  alternative. Update README "Install", the `getting-started` and `addons-and-install`
  help references, and `docs/next.md`. Verify with `node bin/hub.mjs validate` and
  `test/e2e/help.test.mjs`, and check that every command in `SETUP.md` exists in the
  usage.

## 3. Release

- [ ] 3.1 After both slices land, run `release.yml` by `workflow_dispatch` on main. Once
  it is green, push tag `v0.2.0` and check that the GitHub release is a pre-release with
  five executables and a `SHA256SUMS` that verifies them. Verify by downloading
  `context-kit-linux-x64` and `SHA256SUMS` from the release, then running `sha256sum -c
  --ignore-missing` and `version`.
- [ ] 3.2 Parent session: re-pin the owner's workspace to
  `github:fayedintoyou/context-kit#v0.2.0` with `npm install`, commit, then run `npm run
  agents -- install` on the Mac. Verify that `agents status` reports every item
  installed.
- [ ] 3.3 Parent session: on the Raspberry Pi (linux-arm64) and the Windows PC, download
  the `v0.2.0` executable as `SETUP.md` says and run `setup --from` for the workspace.
  Verify that `agents status`, the MCP server in a new agent session and a `git pull`
  sync hook all work. Record the results in `test/manual-checks.md`, then promote the
  release.

## Workflow follow-up

- Each slice merges through `context-kit pr land`. The openspec workflow archives the
  change once every task is ticked, so 3.2 and 3.3 keep it open until the owner's checks
  are done.
