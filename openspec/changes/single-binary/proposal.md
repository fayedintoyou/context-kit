# Proposal

## Why

Installing Node.js is the largest step in setting up a machine. The first real Windows
run of `SETUP.md` spent most of its time on `winget`, an approval prompt, and a shell
that could not see the new `PATH`. `docs/next.md` already chose the remedy: ship a single
executable built with `bun build --compile`, after embedding the core's own files and
giving the OpenSpec adapter a runtime that works inside the binary. A spike on this branch
showed that both work. The CLI, the MCP server and the merge tripwire compile into one
file for all five targets. OpenSpec 1.14.3, bundled into one script and run by the
executable as Bun (`BUN_BE_BUN=1`), returns the same JSON as the npm package for every
command the adapter uses.

## What Changes

- A build script, `scripts/build-binary.mjs`, compiles the core with `bun build --compile`
  for macOS arm64/x64, Linux arm64/x64 and Windows x64. It writes `SHA256SUMS` beside the
  executables. The executable carries:
  - the core's own files: bundled skills, addon manifests, help references, `package.json`
  - OpenSpec, bundled into one script

  It writes these files once to a per-user directory named by version and digest.
- One executable serves every entry point. `context-kit <command>` is the CLI,
  `context-kit mcp` the MCP server, and `context-kit merge-guard` the tripwire.
  `agents install` run from the executable points the launcher, MCP registrations, pull
  hooks and tripwire at that executable by absolute path.
- The executable ignores `bunfig.toml` and `.env` in the directory it runs in, and so
  does the OpenSpec it runs. Bun would otherwise load them.
- A new `version` command reports the core's version, how it runs (`node` or
  `executable`), and the workspace's core pin.
- Release pins. A workspace pinned to `github:<owner>/<repo>#v<version>` names a release,
  which npm and the executable both honor. `init` and `setup` run from the executable
  write that pin for their own release. Under Node, they write it when the core is a
  clean checkout at its release tag.
- An executable store at `<data>/context-kit/versions/<owner>/<repo>/<version>/`. A
  release is installed there by copying the running file when it is that release. Otherwise it is downloaded from
  the pin's GitHub release and checked against the release's `SHA256SUMS`. The store
  never replaces a version in place.
- `agents install` from the executable always runs from the store, as the workspace's
  pinned release, so entry points never name a download. It refuses `CORE_UNRELEASED`
  for a pin that names no release, such as a commit.
- `setup <dir>` and `setup --from` run from the executable without npm. On a new machine,
  setup becomes: download one file, check its checksum, run it.
- CI and releases:
  - A required `executable` check runs the end-to-end suite against a Linux x64 build on
    every pull request.
  - A release workflow builds all five targets. It runs the suite against the built
    executable on Linux x64 and arm64 and on macOS arm64 and x64. On Windows it runs the
    Windows job's suites plus the executable's own tests. On a `v*` tag it publishes the
    executables and `SHA256SUMS` as a GitHub pre-release.
- `SETUP.md` leads with the executable. The `npx` path stays documented and supported for
  machines that already have Node.

## Capabilities

### New Capabilities

- `core-executable`: the single executable. It covers what it carries and how it runs the
  core, OpenSpec and its entry points without Node. It also covers the `version` report,
  release pins, and the verified per-user store of released executables that installs
  follow.

### Modified Capabilities

- `agent-installation`:
  - adds `Installed from the executable`: where entry points point, and a tripwire owned
    per workspace
  - modifies `One-command setup`: a workspace pins a core version, which setup installs
    by npm or from the executable into its store, with scenarios for creating, joining,
    and joining a workspace pinned to a commit

  The npm path's behavior is unchanged.

## Impact

- **Code:**
  - `lib/runtime.mjs` (new): the core's directory, version, entry commands and the
    OpenSpec runtime
  - `bin/executable.mjs` (new): dispatch
  - `lib/specs/openspec.mjs`, `lib/hubs.mjs`, `lib/workspace.mjs` (pin, `KIT_ACTOR`)
  - `lib/install.mjs`: launcher, hooks, tripwire, MCP command, setup and join
  - `bin/merge-guard.mjs` (exported `runGuard`)
  - `bin/hub.mjs` (`version`)
  - `lib/core.mjs` (new): pins, store, download and verification
- **Build:** `scripts/build-binary.mjs`. It needs Bun only to build. Bun is pinned in CI
  (1.4.5), and `dist/` and `.build/` are ignored.
- **Tests:**
  - `test/e2e/support/core.mjs` runs the suite against this checkout under Node or, with
    `CONTEXT_KIT_TEST_BINARY`, against an executable.
  - Tests that preload Node code, or that cover the npm install path, skip under the
    executable with a reason.
  - New `core-executable` scenarios run only against an executable.
- **CI:**
  - an `executable` job in `checks.yml`, required in `.context-kit/landing.json`
  - a new `.github/workflows/release.yml`
- **Docs:** `SETUP.md`, `README.md`, `docs/testing.md`, `docs/next.md`, a new
  `docs/release.md`, and help references.
- **Compatibility:** Node 22+ and `npx github:fayedintoyou/context-kit` keep working
  unchanged. Existing workspaces pinned to a commit keep using npm until they re-pin to a
  release.
