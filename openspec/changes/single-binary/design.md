# Design

## Context

The core is ESM for Node 22+. It locates its own files from `import.meta.url`, through
`KIT_ROOT` in `lib/hubs.mjs` and `package.json` in `lib/workspace.mjs`. It reads them
from disk: `readdir` over `addons/` and `skills/context-kit/references/`, `realpath`
checks, and symlinks for `agents install --link`.

Entry points are scripts that Node runs: `bin/hub.mjs`, `bin/mcp.mjs` and
`bin/merge-guard.mjs`. Everything `agents install` writes runs them as
`process.execPath <KIT_ROOT>/bin/<entry>.mjs`. That covers the launcher (`sh` and
`.cmd`), the MCP registrations, the pull hooks, the tripwire, and the routing skill's
fallback command.

OpenSpec is the npm dependency `@fission-ai/openspec@1.14.3`, which
`lib/specs/openspec.mjs` spawns as `node <package>/bin/openspec.js`. A workspace pins the
core as an npm dependency in its `package.json`. `setup` and `setup --from` run `npm
install` or `npm ci`, then the pinned core's `bin/hub.mjs` with Node.

Spike evidence, from this branch with Bun 1.4.5 on macOS arm64:

- `bun build --compile bin/hub.mjs` builds in under a second and fails at run time on
  `require.resolve('@fission-ai/openspec')` and on reading `../package.json`, because
  `import.meta.url` is `/$bunfs/root/…` inside the executable.
- Bundling OpenSpec into the executable and calling `runCli` in process fails the same
  way: its CLI does `createRequire(import.meta.url)('../../package.json')`, and
  `getPackageSchemasDir()` resolves `schemas/` from `import.meta.url`.
- `bun build --target=bun` of OpenSpec's `dist/cli/index.js` gives one 2.1 MB script.
  Written to disk as `vendor/openspec/dist/cli/index.js` beside its `package.json`, and
  run by the compiled executable with `BUN_BE_BUN=1`, it returns output identical to the
  npm package's (apart from timestamps) for `list --specs --json`, `list --json`, `show
  <spec> --type spec --json`, `context --json` and `validate --specs --strict --json`.
- With the core's files written to a data directory and `KIT_ROOT` pointed there:
  - `help`, `init` and `agents install` work from the executable.
  - An MCP SDK client lists 26 tools from `context-kit mcp` and calls `list_hubs`.
  - `context-kit merge-guard` denies `gh pr merge 3`.
- `--target bun-<os>-<arch>` cross-compiles all five targets from one Mac in about five
  seconds. Sizes are 93 MB (darwin-arm64), 102 MB (darwin-x64), 113 MB (linux-*) and
  119 MB (windows-x64). The darwin-x64 build runs under Rosetta. The Linux builds
  dynamically link glibc.
- With the runtime changes, the full Node suite still passes: 608 tests, 603 pass,
  5 skipped.

## Goals / Non-Goals

**Goals:**

- One file per platform runs the CLI, the MCP server, the tripwire and OpenSpec, with no
  Node.
- The workspace's committed pin decides which core runs installs on every machine, with
  either runtime.
- Downloads are verified, and versions are immutable once stored.
- The npm/npx path keeps working, unchanged, for existing installs.

**Non-Goals:**

- Removing the npm path or Node support.
- Auto-update, or an update check on ordinary commands.
- Code signing or notarization beyond Bun's ad-hoc signature. Downloads by `curl`, or
  by the executable itself, carry no quarantine attribute.
- musl (Alpine) builds, and package-manager distribution (Homebrew, winget, apt).
- Pruning old stored versions, or old core directories.
- A command that rewrites a workspace's pin.

## Decisions

### 1. Embedding: the core's files are written once to a data directory

The build collects:

- `package.json`, `README.md`, `SETUP.md`
- `skills/**`
- `addons/**`
- `vendor/openspec/package.json` and `vendor/openspec/dist/cli/index.js`

It writes them into `.build/embedded.json` (`{version, digest, files}`) with a SHA-256
digest over the sorted entries. A generated entry module imports that JSON, sets
`globalThis.__CONTEXT_KIT_EMBEDDED__`, and only then dynamically imports
`bin/executable.mjs`. The core has no on-disk templates: `init` writes its files from
inline strings, so nothing else is needed.

`lib/runtime.mjs` owns `KIT_ROOT` and `VERSION`, and `lib/hubs.mjs` re-exports
`KIT_ROOT`. In the executable, `KIT_ROOT` is
`<data>/context-kit/core/<version>-<digest16>/`. A complete copy has a marker file holding
the full digest. Without the marker, the files are written to a unique temporary sibling
and renamed into place. A run that loses the rename race uses the winner's copy, and a
directory without the marker is replaced. `<data>` is `$XDG_DATA_HOME` when it is
absolute, else `%LOCALAPPDATA%` on Windows, else `~/.local/share`.

*Why on disk, not Bun's embedded file system:* the core `readdir`s and `realpath`s these
directories, and `--link` installs symlinks to them. `$bunfs` paths support none of that,
and agents read installed skills from disk. Writing the files keeps every code path, and
every recorded `source` path, the same as under Node.

*Alternatives:*

- Patching every reader to use `Bun.embeddedFiles`: it touches most of `lib/`, and
  `--link` still needs real files.
- Extracting next to the executable: the executable may sit in a read-only or temporary
  directory.

An unwritable data directory fails with a coded error before any command runs.

### 2. OpenSpec: a bundled script run with `BUN_BE_BUN`

The adapter's command becomes `[process.execPath, <KIT_ROOT>/vendor/openspec/dist/cli/
index.js, …args]`, with `BUN_BE_BUN=1` added to that child's environment only. Under
Node it is unchanged. The bundle is built from `dist/cli/index.js` rather than
`bin/openspec.js`: its own `process.argv[1] === import.meta.url` check then runs the CLI
exactly once.

The version, timeout, kill-on-cancel, JSON schemas and root checks all stay the same, and
the adapter reports the vendored `package.json`'s version.

*Why not in-process:* OpenSpec resolves its own `package.json` and `schemas/` from
`import.meta.url`. Making that work would mean patching its code in a bundler plugin,
which is fragile across upgrades. The subprocess also keeps the adapter's timeout and
kill semantics. The `schemas/` directory isn't needed by the commands the adapter runs
(spike: all six identical). If a later OpenSpec needs it, the build copies
`schemas/` to where the bundle's `import.meta.url` resolves it: three levels up from
`dist/cli/`.

### 3. One executable, three entry points

`bin/executable.mjs` dispatches:

- `mcp …` imports `bin/mcp.mjs`, with `mcp` removed from `argv`.
- `merge-guard` calls the exported `runGuard()` of `bin/merge-guard.mjs`. The module
  still runs itself when Node starts it as a script.
- Anything else imports `bin/hub.mjs`.

Neither name collides with a CLI command.

`lib/runtime.mjs` exposes `entryCommand(entry)`:

- In the executable: `[execPath]`, or `[execPath, 'mcp' | 'merge-guard']`.
- Under Node: `[execPath, <KIT_ROOT>/bin/<entry>.mjs]`.

It also exposes `entryFiles(entry)`, the files a launcher checks before it runs.

`lib/install.mjs` builds every written command from these: the `sh` and `.cmd`
launchers, the MCP command, the pull hooks, the tripwire entry, and the routing skill's
direct command. The tripwire entry from the executable is `'<exe>' 'merge-guard'`. Its
ownership key is that whole command rather than a script path, and a dead entry is one
whose executable is gone. Under Node, every written byte is unchanged, so existing
installs report `unchanged`.

### 4. Pins: the `package.json` dependency, read as a release when it is a tag

The pin stays where npm reads it: `dependencies["context-kit"]` in the workspace's
`package.json`. The executable reads it as a release when it has one of these forms:

- `github:<owner>/<repo>#v<semver>`
- `git+https://github.com/<owner>/<repo>(.git)#v<semver>`

The release is then `v<semver>` of `<owner>/<repo>`. Any other form (a commit, branch,
`file:` or registry spec) is `unreleased`.

`init` and `setup` run from the executable write
`github:<repository from its package.json>#v<VERSION>`. npm installs the same tag, so a
workspace can have machines on either path.

*Why not a second pin in `context-kit.json`:* two pins drift. `context-kit.json` also
rejects unknown keys today, so a second pin would need a format change. One pin also lets
a Node machine and an executable machine agree on the core.

*Upgrades stay deliberate:*

- The pin changes only by a committed edit, done by hand or by `npm install
  context-kit@github:…#v<new>` on a Node machine, which also updates the lockfile.
- Other machines pull, then run `context-kit agents install` (the launcher), which
  follows the new pin. Or they rerun `setup --from`.
- Nothing updates on its own. Ordinary commands never download.

### 5. The store and verified downloads

A release is stored at `<data>/context-kit/versions/<version>/context-kit[.exe]`.
Installing it works like this:

- **When it is the running executable's version:** the running file is hard-linked,
  falling back to a copy.
- **Otherwise:** the asset `context-kit-<os>-<arch>[.exe]` and `SHA256SUMS` are fetched
  from `https://github.com/<owner>/<repo>/releases/download/v<version>/`. The
  `CONTEXT_KIT_RELEASE_URL` environment variable replaces everything before
  `/v<version>/`, which is used by tests and mirrors.

A download goes to a temporary file in the version directory. Its SHA-256 must equal its
line in `SHA256SUMS`, or the command fails with `CHECKSUM_MISMATCH`. A missing line fails
with `CHECKSUM_MISSING`, and an HTTP failure with `DOWNLOAD_FAILED`; these name the URL
and leave nothing behind. A verified file is made executable and renamed into place.

A stored version is never replaced. The executable can't be swapped while it runs on
Windows, and an immutable store means a registration never changes under a running
agent. A download is capped at 512 MiB and ten minutes.

*Trust:* the checksums come from the same GitHub release over HTTPS. That catches
truncated or corrupted downloads and a wrong asset. It doesn't protect against a
compromised release, which would replace both files. Pinning digests in the workspace
would close that gap, at the cost of a per-platform lock file. That is deferred and
recorded in `docs/release.md`.

### 6. Installs follow the pin

`agents install` from the executable reads the workspace's pin before writing anything:

- **No pin**, as in a bare hub directory: it runs as is.
- **An unreleased pin:** it fails with `CORE_UNRELEASED`. The message names the npm path
  for that pin (`npm ci` then `npm run agents -- install`) or re-pinning to a release.
- **Its own release:** it runs as is, so entry points name the running file (a loose
  download of the right version installs from where it is, just as a checkout does under
  Node).
- **Another release:** it installs that release into the store, then runs the stored
  executable with the same arguments and environment and relays its output and exit code.
  A stored executable that finds its own path is the pinned one never delegates again.

`setup` and `setup --from` always install the pinned release into the store, then run the
stored executable for `agents install` and `repos setup`. Entry points then name the
store, never a download location. Under Node, `setup` and `setup --from` keep using npm.

*Why delegate only `agents install`:* it is the command that writes the paths agents will
run. Reads under another version behave as running an older or newer `npx` would, so
they run as is.

### 7. `version`

`version` reports:

- `version` and `runtime` (`node` or `executable`)
- `executable` (the path) or `core` (the directory)
- with a selected root that has a `package.json`: `pin` (the spec), and `release`
  (`<version>`) or `unreleased`

### 8. Tests against either runtime

`test/e2e/support/core.mjs` exports `hub`, `mcp` and `guard`, each a `{ file, args }`
pair. They run this checkout under Node or, when `CONTEXT_KIT_TEST_BINARY` names one,
the executable. Every test that spawns the kit's CLI uses them.

Tests that need Node itself skip with a reason under the executable, listed in
`docs/testing.md`:

- preloads, through `--import` and `NODE_OPTIONS` fault injection
- the npm setup path: `--kit file:` and `node_modules/context-kit`

The new `core-executable` scenarios run only against the executable (`executableOnly`).
Their evidence is the `executable` job, and the release workflow's matrix. This follows
the `windowsOnly` precedent.

The tests that serve a different release copy the test executable under a `v9.9.9` tag
on a local HTTP server, with a matching or a wrong `SHA256SUMS`. The stored "9.9.9" never
delegates again because its path is the store's (Decision 6). So no second build is
needed.

### 9. CI and release

- **`checks.yml` `executable` job:** on `ubuntu-latest`, with Node 24 and
  `oven-sh/setup-bun` pinned to 1.4.5, it runs `npm ci`, builds `linux-x64`, then runs
  the whole e2e suite and the link check with `CONTEXT_KIT_TEST_BINARY`. It is added to
  `.context-kit/landing.json` as an expected check.
- **`release.yml`**, on a `v*` tag push or `workflow_dispatch`:
  1. `build` (`ubuntu-latest`): checks that the tag equals `v` + `package.json`
     `version`, builds all five targets with `SHA256SUMS`, and uploads them as an
     artifact. The x64 targets use Bun's `-baseline` builds, for CPUs without AVX2.
  2. `test`: runs the e2e suite against the built executable on `ubuntu-latest`
     (linux-x64), `ubuntu-24.04-arm` (linux-arm64), `macos-latest` (darwin-arm64) and
     `windows-latest` (windows-x64).
  3. `publish` (tag pushes only): `gh release create <tag> --verify-tag --prerelease`
     with the five executables and `SHA256SUMS`.

  A `workflow_dispatch` run is the dry run, with no publish. Promoting a pre-release to
  a full release is a manual step in `docs/release.md`.
- **The darwin-x64 asset** is built but not tested on a runner. It is checked locally
  under Rosetta, as in the spike, and on the owner's Intel machines if any.

### 10. SETUP.md

The prerequisites shrink to git, and `gh` for a private workspace. Step 3 becomes three
commands per OS:

- download `context-kit-<os>-<arch>` and `SHA256SUMS` for the documented version into a
  temporary directory
- check the checksum: `shasum -a 256 -c --ignore-missing` on macOS, `sha256sum -c
  --ignore-missing` on Linux, `Get-FileHash` compared in PowerShell
- run it with `setup --from <url> --agent …`

The downloaded file can be deleted afterwards, because the store holds the pinned
release. The `npx` commands stay as "With Node.js already installed". The documented
version is explicit (`v0.2.0`) rather than `latest`: download URLs work for a
pre-release, but `latest` skips pre-releases. Promotion and doc bumps are in
`docs/release.md`.

## Risks / Trade-offs

- [The executables are about 100 MB, mostly the Bun runtime] → Accepted: a one-time
  download, stored once per version. `--minify` saves little, since the runtime dominates.
- [Bun differs from Node in a code path the suite doesn't cover] → The whole e2e suite
  runs against the executable on every PR (Linux) and on every release (four
  platforms). Node-only skips are listed with reasons.
- [Raspberry Pi 5 kernels with 16K pages, a known past Bun issue] → The linux-arm64
  build is tested on GitHub's arm64 runner (4K pages). A manual check on the owner's Pi
  is a task left for the parent session.
- [`BUN_BE_BUN=1` leaking to other children] → It is set only in the OpenSpec child's
  environment, never in `process.env`.
- [The core directories and stored versions accumulate] → Each core directory is about
  3 MB, and each stored version about 100 MB. Pruning is a later `core prune`, noted in
  `docs/release.md`.
- [An unwritable data directory] → It fails with a coded error naming the directory and
  `XDG_DATA_HOME`.
- [Windows Defender scanning a large executable at every MCP start] → Not mitigated;
  watched in the owner's Windows check.
- [A tag pin is mutable on GitHub] → Releases are immutable by policy (`docs/release.md`:
  never move a tag). The store never re-downloads a version, and npm's lockfile records
  the resolved commit.

## Migration Plan

1. The `executable` slice lands. The Node path is byte-for-byte unchanged, and the new CI
   job guards the executable path.
2. The `pinned-release` slice lands with the release workflow and `SETUP.md`.
   `package.json` becomes `0.2.0`.
3. A `workflow_dispatch` dry run of `release.yml` passes on main. Then the `v0.2.0` tag
   is pushed and published as a pre-release.
4. Parent session, on the owner's machines:
   - re-pin the owner's workspace to `github:fayedintoyou/context-kit#v0.2.0` with `npm
     install`, commit and push
   - on the Pi and the Windows PC, run the downloaded executable's `setup --from`
   - check `agents status`, the MCP server and a pull hook
   - promote the release when satisfied

Rollback: a machine can return to the npm path with `npm ci && npm run agents -- install`
in the workspace. That rewrites the entry points to Node. The tag pin works for both.
