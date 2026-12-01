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

The independent plan review probed the spike build and found three things this design
now handles:

- Bun 1.4.5 executables autoload `bunfig.toml` (including `preload`) and `.env` from the
  working directory by default. A repository's preload ran inside `context-kit help` and
  `merge-guard`.
- The OpenSpec bundle without `schemas/` rejects `skip_specs` changes ("unknown schema
  'spec-driven'"), so `archive` fails.
- With one shared executable, the tripwire entry is shared too, so uninstalling one
  workspace removes another's entry.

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
- `skills/**`, `addons/**` and `examples/**`. `examples/` is the hub the default root
  lists under Node.
- `vendor/openspec/package.json`, `vendor/openspec/dist/cli/index.js`,
  `vendor/schemas/**`, and an empty `vendor/bunfig.toml`

Each file is stored as base64 bytes with its mode, so nothing is re-encoded. They go into
`.build/embedded.json` (`{version, digest, files}`) with a SHA-256 digest over the sorted
entries. A generated entry module imports that JSON, sets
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

An unwritable data directory doesn't throw at import. `lib/runtime.mjs` records the
failure, and `bin/executable.mjs` reports it as `{"error": {"code":
"CORE_FILES_UNWRITABLE"}}` before loading any entry. The tripwire doesn't need the
files, so it still runs. The rename is retried briefly on `EPERM`/`EBUSY`, since Windows
Defender can hold freshly written files.

*The toolkit checkout:* under Node, `KIT_ROOT` is the checkout, so `--root <checkout>`
and the guards that refuse writes inside the toolkit (`capture`, `repos add`, `mounts`)
recognise it. In the executable, a directory is also the toolkit when it, or an ancestor,
holds `addons/core/addon.json` and a `package.json` named `context-kit`. With no
`--root`, the default root is the extracted copy, which lists the example hub as Node
does.

### 2. OpenSpec: a bundled script run with `BUN_BE_BUN`

The adapter's command becomes `[process.execPath, --no-env-file,
--config=<KIT_ROOT>/vendor/bunfig.toml, <KIT_ROOT>/vendor/openspec/dist/cli/index.js,
…args]`. `BUN_BE_BUN=1` is added to that child's environment only, and
`vendor/bunfig.toml` is empty: as plain Bun, the child would otherwise read `.env` and
`bunfig.toml` from the repository it runs in. Under
Node it is unchanged. The bundle is built from `dist/cli/index.js` rather than
`bin/openspec.js`: its own `process.argv[1] === import.meta.url` check then runs the CLI
exactly once.

The version, timeout, kill-on-cancel, JSON schemas and root checks all stay the same, and
the adapter reports the vendored `package.json`'s version.

*Why not in-process:* OpenSpec resolves its own `package.json` and `schemas/` from
`import.meta.url`. Making that work would mean patching its code in a bundler plugin,
which is fragile across upgrades. The subprocess also keeps the adapter's timeout and
kill semantics. `getPackageSchemasDir()` resolves `schemas/` three levels up from the
bundle's own path, so the build places OpenSpec's `schemas/` at `vendor/schemas/`. The
review confirmed by probing that `validate` and `archive` of a `skip_specs` change then
match npm. Putting it under `vendor/openspec/schemas` doesn't work.

### 2a. No Bun configuration from the directory

The build passes `--no-compile-autoload-bunfig --no-compile-autoload-dotenv` (and leaves
`tsconfig` and `package.json` autoload off, as Bun's defaults are), and the OpenSpec
child gets the flags above. The reviewer's probe showed that both close the hole. An
end-to-end scenario guards it with a preload that would write a marker file. While building slice 1, a
global `~/.bunfig.toml` and `$XDG_CONFIG_HOME/.bunfig.toml` with a preload were checked:
they don't reach the OpenSpec child either, because `--config` replaces them.

Building slice 1 also found three more ways Bun differs from Node. Each is handled so that
both runtimes behave the same, and the whole suite runs against the executable:

- **As plain Bun, the OpenSpec child auto-installed `picomatch` from npm.** fdir does an
  optional `require.resolve('picomatch')`. Bun fetched the package into
  `~/.bun/install/cache` at run time, and cached transpiled code under `~/Library/Caches`.
  The child now runs with `--no-install` and `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`, so it
  makes no network access and writes nothing to the home directory. Without the package,
  fdir falls back to the matcher tinyglobby passes it, as the archive tests show.
- **Bun's `readdir(…, { recursive: true })` descends into symlinked directories; Node's
  doesn't.** A mount's planted symlink was therefore walked. `files.mjs` `walk()` now does
  the breadth-first walk itself, without following links, for OKF bundles, skill hashing and
  spec-link discovery.
- **Bun's `realpath` opens the file, so it fails with `EACCES` on an unreadable one.**
  Node's doesn't. The pack walk in `repo-context.mjs` resolves the parent directory instead,
  which, with every component already `lstat`ed, is the same check.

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
direct command. Under Node, every written byte is unchanged, so existing installs report
`unchanged`.

The tripwire entry from the executable is `'<exe>' 'merge-guard' '--root' '<root>'`.
The guard ignores the root. It is there for ownership: an entry belongs to this workspace
when it has that shape with this root, whatever the executable, or when it is the Node
form whose script is this workspace's own core. Several workspaces sharing one stored
executable therefore each keep their own entry. An upgrade, or a switch from Node to the
executable, replaces this workspace's old entry instead of leaving it behind. A dead
entry is one whose executable or script is gone.

### 4. Pins: the `package.json` dependency, read as a release when it is a tag

The pin stays where npm reads it: `dependencies["context-kit"]` in the workspace's
`package.json`. The executable reads it as a release when it has one of these forms:

- `github:<owner>/<repo>#v<semver>`
- `git+https://github.com/<owner>/<repo>(.git)#v<semver>`

The release is then `v<semver>` of `<owner>/<repo>`. Any other form (a commit, branch,
`file:` or registry spec) is `unreleased`.

`init` and `setup` run from the executable write `<repository>#v<VERSION>`, where
`repository` is already `github:fayedintoyou/context-kit` in `package.json`.

Under Node:

- `coreSpec()` writes the tag instead of the commit when the clean checkout's HEAD
  carries the tag `v<version>`.
- `pinnedCoreSpec()` (`setup`) handles an installed copy, as `npx` runs, which has no
  git. It pins `#v<VERSION>` when `VERSION` has no prerelease suffix and `git ls-remote
  <repository> refs/tags/v<VERSION>` resolves. Only otherwise does it fall back to the
  default branch's HEAD commit, as today.
- The version changes only at a release, so a copy reporting `0.2.0` is that release or
  unreleased work after it. The tag is the better pin of the two: today's fallback can
  name code that never ran.
- The repository URL is derived from `package.json` `repository` for `github:`,
  `git+https:` and `git+file:` forms. The last one lets the end-to-end test point it at
  a local bare repository.
- `SETUP.md`'s `npx` commands name the release (`github:fayedintoyou/context-kit#v0.2.0`).

So workspaces created on the npm path pin a release too. npm installs the same tag, so a
workspace can have machines on either path.

*Dev builds aren't releases:* the build script stamps `<version>-dev.<short sha>`
unless `--release` is passed, and only the release workflow passes it. A dev build
stores itself under that version and pins `#v<version>-dev.<sha>`, a tag that doesn't
exist. That is what the tests need, but a workspace a dev build creates can't be joined
by npm or by another machine. `init` and `setup` from a dev build therefore add a warning
to their result saying so, and `docs/release.md` says the same.

*Why not a second pin in `context-kit.json`:* two pins drift. `context-kit.json` also
rejects unknown keys today, so a second pin would need a format change. One pin also lets
a Node machine and an executable machine agree on the core.

*Upgrades stay deliberate:*

- The pin changes only by a committed edit. For a workspace with a `package-lock.json`,
  that edit is `npm install context-kit@github:…#v<new>` on a Node machine, which also
  updates the lockfile. A workspace without one can be edited by hand. A pin-rewriting
  command for executable-only machines is deferred: it can't update a lockfile without
  npm.
- Other machines pull, then run `context-kit agents install` (the launcher), which
  follows the new pin. Or they rerun `setup --from`.
- Nothing updates on its own. Ordinary commands never download.

### 5. The store and verified downloads

A release is stored at
`<data>/context-kit/versions/<owner>/<repo>/<version>/context-kit[.exe]`, with owner and
repo lowercased, so a fork's `v0.2.0` never shares a slot with upstream's. Installing it
works like this:

- **When it is the running executable's release (same repository and version):** the
  running file is copied, using a copy-on-write clone where the file system has one.
  It is never hard-linked: a later download over the original would then rewrite the
  stored file.
- **Otherwise:** the asset `context-kit-<os>-<arch>[.exe]` and `SHA256SUMS` are fetched
  from `https://github.com/<owner>/<repo>/releases/download/v<version>/`. The
  `CONTEXT_KIT_RELEASE_URL` environment variable replaces everything before
  `/v<version>/`, which is used by tests and mirrors.

A download goes to a temporary file in the version directory. Its SHA-256 must equal its
line in `SHA256SUMS`, or the command fails with `CHECKSUM_MISMATCH`. A missing line fails
with `CHECKSUM_MISSING`, and an HTTP failure with `DOWNLOAD_FAILED`; these name the URL
and leave nothing behind. A verified file is made executable and renamed into place.

A stored version is never replaced. Two installs racing for one version both succeed:
the loser finds a stored file and uses it. The executable can't be swapped while it runs on
Windows, and an immutable store means a registration never changes under a running
agent. A download is capped at 512 MiB and ten minutes.

*Trust:* the checksums come from the same GitHub release over HTTPS. That catches
truncated or corrupted downloads and a wrong asset. It doesn't protect against a
compromised release, which would replace both files. Pinning digests in the workspace
would close that gap, at the cost of a per-platform lock file. That is deferred and
recorded in `docs/release.md`.

### 6. Installs follow the pin

`agents install` from the executable reads the workspace's pin before writing anything:

- **An unreleased pin:** it fails with `CORE_UNRELEASED`. The message names the npm path
  for that pin (`npm install`, or `npm ci` with a lockfile, then `npm run agents --
  install`) and how to re-pin to a release on a machine with Node.
- **Otherwise:** the target is the pinned release, or its own release when the workspace
  pins none (a bare hub directory). It installs the target into the store, by copy or
  download. Unless the running file is that stored executable, it runs the stored one
  with the same arguments and relays its stdout, stderr and exit code (a signal becomes
  exit code 1).

"Is the one running" is decided in two ways:

- **A marker.** A run started with `CONTEXT_KIT_DELEGATED=1` (by delegation, or by
  `setup` calling the stored executable) never delegates again. It removes the variable
  from its own environment on reading it, so the children it starts, such as `repos
  setup`'s clones, don't inherit it.
- **Otherwise,** as when the launcher starts the stored executable, it compares the real
  paths of `process.execPath` and the stored file, ignoring case on Windows and macOS. A
  mismatch the comparison misses, such as an 8.3 name, costs only one extra start: the
  delegated child carries the marker.

So every entry point names the store, never a download. That is why `SETUP.md` can say
the download may be deleted.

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

The new `core-executable` scenarios run only against the executable (`executableOnly`),
except `Version under Node`, `Node init at a release tag` and `Node setup from an
installed release`, which are `nodeOnly`.

Some tests assert the commands that were written, not just run them. Those use
`installedEntry(name, env)` from the same helper. Under Node it is the checkout's
script. In the executable it is the test executable in slice 1, and `storedCore(env)`
from slice 2.

`Unwritable data directory` points `XDG_DATA_HOME` at a regular file, which fails the
same way on every platform.
Their evidence is the `executable` job, and the release workflow's matrix. This follows
the `windowsOnly` precedent.

The tests that serve a different release copy the test executable under a `v9.9.9` tag
on a local HTTP server, with a matching or a wrong `SHA256SUMS`. The stored "9.9.9" never
delegates again because it runs with `CONTEXT_KIT_DELEGATED` (Decision 6). So no second
build is needed.

Under the executable, `agents install` stores the test executable and points entry
points at the stored copy. `support/core.mjs` therefore also exports `storedCore(env)`,
the path tests expect in registrations. Copies use copy-on-write clones where the file
system has them. Elsewhere, each stored copy (about 100 MB) lives in the test's own
temporary home and is removed with it.

### 9. CI and release

- **`checks.yml` `executable` job:** on `ubuntu-latest`, with Node 24 and
  `oven-sh/setup-bun` reading `.bun-version` (1.4.5), it runs `npm ci` and builds the
  `linux-x64` baseline asset that ships, then runs the whole e2e suite and the link check
  with `CONTEXT_KIT_TEST_BINARY`. It is added to `.context-kit/landing.json` as an
  expected check. The build script refuses a `bun --version` other than `.bun-version`.
  The job costs about eight more minutes per PR.
- **`release.yml`** runs on a `v*` tag push, on `workflow_dispatch`, and on pull
  requests that touch it or the build script. GitHub can only dispatch a workflow that
  already exists on the default branch, so the pull request run is the slice's dry run.
  1. `build` (`ubuntu-latest`): checks that a tag equals `v` + `package.json` `version`,
     builds all five targets with `--release` and `SHA256SUMS`, and uploads them as an
     artifact. The x64 targets use Bun's `-baseline` builds, for CPUs without AVX2.
  2. `test`, restoring the executable bit after download:
     - the whole e2e suite against the built executable on `ubuntu-latest`
       (linux-x64), `ubuntu-24.04-arm` (linux-arm64), `macos-latest` (darwin-arm64) and
       `macos-15-intel` (darwin-x64)
     - on `windows-latest`, the `windows` job's suites plus `executable.test.mjs`. The
       rest of the suite has never run on Windows.
  3. `publish` (tag pushes only): publishes the tested artifacts, never a rebuild, with
     `gh release create <tag> --verify-tag --prerelease`, plus build-provenance
     attestations (`actions/attest-build-provenance`). It runs with `contents: write`,
     `id-token: write` and `attestations: write`.

  Promoting a pre-release to a full release, and turning on GitHub's immutable releases,
  are owner steps in `docs/release.md`.

### 10. SETUP.md

The prerequisites shrink to git, and `gh` for a private workspace. Step 3 becomes three
commands per OS:

- download `context-kit-<os>-<arch>` and `SHA256SUMS` for the documented version into a
  temporary directory
- check the checksum: `shasum -a 256 -c --ignore-missing` on macOS, `sha256sum -c
  --ignore-missing` on Linux, `Get-FileHash` compared in PowerShell
- run it with `setup --from <url> --agent …`

The downloaded file can be deleted afterwards, because the store holds the pinned
release. It must not be saved as `~/.local/bin/context-kit`, where the launcher goes.
Steps 4, 6 and 8 use the launcher (`~/.local/bin/context-kit …`, or `context-kit.cmd`
on Windows) instead of `npm run`. When the executable writes the messages that name npm,
they name something else:

- the pull hook's failure text and `LAUNCHER_BROKEN` name the launcher
- `init`'s `next`, written before any launcher exists, names the running executable:
  `<exe> --root <dir> agents install`

Upgrades (changing the pin) are done on a machine with Node, as Decision 4 says. Both
`SETUP.md` and `docs/release.md` say so. The `npx` commands stay as "With Node.js already installed". The documented
version is explicit (`v0.2.0`) rather than `latest`: download URLs work for a
pre-release, but `latest` skips pre-releases. Promotion and doc bumps are in
`docs/release.md`.

## Risks / Trade-offs

- [The executables are about 100 MB, mostly the Bun runtime] → Accepted: a one-time
  download, stored once per version. `--minify` saves little, since the runtime dominates.
- [Bun differs from Node in a code path the suite doesn't cover] → The whole e2e suite
  runs against the executable on every PR (Linux) and on every release (four
  platforms). Node-only skips are listed with reasons.
- [Raspberry Pi 5 kernels with 16K pages, a known past Bun issue, or a 32-bit OS] → The
  linux-arm64 build is tested on GitHub's arm64 runner (4K pages). The parent session
  runs the executable's `version` and `specs list` on the Pi (with `uname -m` and
  `getconf PAGESIZE`) before the pre-release is promoted. That is task 3.0.
- [Switching one workspace between Node and the executable leaves the old runtime's
  tripwire entry behind, unrecorded] → It still denies raw merges, so it is a harmless
  duplicate, and Node's own install still owns and removes it. `docs/release.md` names it
  among the steps for switching runtimes. Cleaning it up automatically is left for later.
- [The executable saved as `~/.local/bin/context-kit`, the launcher's path] → An
  install runs from the store, so it never replaces the executable it is running.
  Instead, the saved download is a file Context Kit didn't write: `agents install`
  reports it as a conflict, and replaces it with a launcher, which runs the stored
  executable, only with `--force`. The `LAUNCHER_IS_CORE` refusal remains as a guard
  for a run that isn't from the store.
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

Rollback: a machine can return to the npm path with `npm install` (`npm ci` with a
lockfile), then `npm run agents -- install` in the workspace. That rewrites the entry
points to Node, and the tag pin works for both. The Node install takes over this
workspace's executable-form tripwire entry too, since ownership is by root for that
form. `Tripwire per workspace` covers the switch in both directions.

If task 3.0 fails on the Pi (16K pages or a 32-bit OS), the Pi stays on the npm path,
and the release notes limit linux-arm64 to 64-bit, 4K-page kernels. The tag is not held
back for it.
