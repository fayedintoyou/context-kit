# Releases

Context Kit ships as one executable per platform, built with `bun build --compile` by
`scripts/build-binary.mjs`:

- `context-kit-darwin-arm64`
- `context-kit-darwin-x64`
- `context-kit-linux-arm64`
- `context-kit-linux-x64`
- `context-kit-windows-x64.exe`

The x64 builds use Bun's baseline builds, which run on CPUs without AVX2. The Linux builds
need glibc: Alpine/musl isn't supported. They come with `SHA256SUMS`. A release is a
`v<version>` tag of this repository. Workspaces pin it as
`github:fayedintoyou/context-kit#v<version>`, which npm and the executable both install.

## Cutting a release

1. **Bump the version.** On a branch, set `version` in `package.json` (and
   `package-lock.json`) to the new version. In the same pull request, bump the
   `v<version>` that `SETUP.md`, `README.md` and the `getting-started` help reference
   name. Land it with `pr land`.
2. **Dry run.** Run the `release` workflow on main with `workflow_dispatch` (Actions →
   release → Run workflow). It builds every target and runs the end-to-end suite against
   the executables:
   - the whole suite on Linux x64 and arm64, and on macOS arm64 and x64
   - on Windows, the `windows` job's suites plus `executable.test.mjs`

   It publishes nothing.
3. **Tag.** Once the dry run is green, tag main's commit and push the tag:

   ```sh
   git tag v<version> <commit>
   git push origin v<version>
   ```

   The workflow checks that the tag matches `package.json`, builds with `--release`, tests
   again, and publishes:
   - the five executables and `SHA256SUMS` as a GitHub **pre-release**
   - build-provenance attestations, which `gh attestation verify <file> --repo
     fayedintoyou/context-kit` checks
4. **Promote.** After the release has been checked on real machines (macOS, the Raspberry
   Pi, Windows), the owner promotes it:

   ```sh
   gh release edit v<version> --prerelease=false --latest
   ```

Never move or delete a published tag. Workspaces and stored executables are keyed by it,
and the store never downloads a version it already holds. Fix a bad release with a new
version.

## Release notes

**Pending notes for the next release.** Each change that needs a line in the GitHub release
notes adds it here. When a release is cut, copy these into its notes and clear this list.

- **Session brief.** `context-kit session` prints your repositories, hubs, and projects the
  workspace doesn't have, and `agents install` adds a session-start hook that runs it in
  Claude Code and Codex. **On each machine, upgrade and run `agents install` once.** Codex
  runs the hook only once you trust it (`/hooks`, or `agents install --trust-codex-hook`).
  The brief looks at folder names in your home directory; `session-ignore.txt` in the
  workspace leaves folders out. An older core neither shows nor removes the hook.
- **Settings files are edited in place.** `agents install` and `uninstall` now change only
  their own entries in `settings.json` and `hooks.json`, write through a symbolic link instead
  of replacing it, check for another program's change just before writing, and keep the previous
  version beside a user-scope file for an hour. A file that isn't UTF-8, lists a key twice where
  those entries go, or has a malformed hook group is now refused, without quoting its text.

- **Guidance.** A workspace's `guidance/` pieces say how you want agents to work.
  `agents guidance` writes them to files of Context Kit's own for Claude Code, Codex and
  Antigravity, `repos sync` refreshes them, `agents status` and `agents uninstall` cover
  them, and `get_guidance` serves them over MCP (over HTTP only the `chat` pieces, also as
  the session's `instructions`). Nothing is written until you run `agents guidance`.
  **Upgrade every machine's core before using it:** an older one keeps its last files and
  its `status` can't show them.
- **Hardened clones.** `repos clone` and `repos setup --clone` now run one hardened git
  clone: an explicit protocol allowlist (never `ext` or `fd`), hooks off, no submodule
  recursion, no prompts, and nothing left behind on failure. An `insteadOf` rewrite to a
  transport that isn't allowed now fails, including an https upstream pointed at a local
  mirror. This changes explicit clones, not only clone on open.
- **`my-hubs` skill.** A workspace with a hub generates a `my-hubs` skill beside
  `my-repos`, which names the workspace's own hubs by title and keywords so an agent reads
  a hub when you mention its topic. `agents install` and `repos sync` install and refresh
  it, and `agents uninstall` removes it. **Every workspace has a hub, so every workspace
  generates `my-hubs`: any second workspace on a machine now gets `WORKSPACE_CONFLICT` from
  `agents install` (it did only with registered repositories before), until `--force` takes
  the launcher and generated skills over.** A hub without a `title` is named by its whole id
  as words, and a new workspace's hub has a `title` and `keywords`.
- **Hub `title` and `keywords`.** `hub.json` accepts the optional `title` and `keywords`.
  Cores older than this release reject a `hub.json` that uses them, so a teammate on an
  older core can't validate or read that workspace or fetch it as a mount. Upgrade the
  core before adding them to a shared hub (see [format](format.md)).

## Dev builds

A build without `--release` is stamped `<version>-dev.<commit>`: every local build, and
every pull-request build. Workspaces a dev build creates pin `#v<version>-dev.<commit>`,
a tag that doesn't exist, so npm and other machines can't install them. `init` and `setup`
from a dev build say so in a warning. Use dev builds for tests, not for real workspaces.

## Upgrading a workspace

A workspace's core changes only by a committed edit to its pin. On a machine with Node:

```sh
npm install context-kit@github:fayedintoyou/context-kit#v<new>
npm run agents -- install
git commit -am "Context Kit v<new>"
```

`npm install` also updates the `package-lock.json`. A workspace without a lockfile can be
edited by hand. On every other machine, after `git pull`, run `context-kit agents
install`. The launcher runs the old version, which installs the newly pinned release into
the store and runs its install. Rerunning `setup --from` does the same.

## Switching a machine between Node and the executable

Both read the same tag pin.

- **To the executable:** run the downloaded executable's `setup --from <workspace-url>
  <existing clone>`, or `context-kit agents install` with an executable. That rewrites the
  launcher, MCP registrations and pull hooks.
- **Back to Node:** run `npm install` (or `npm ci`), then `npm run agents -- install`.

In either direction, the other runtime's merge tripwire entry stays in Claude Code's
settings, unrecorded. It still denies raw merges. Remove it by hand if you want, or run
that runtime's `agents uninstall` before switching.

## Trust

`setup` and `agents install` from the executable download a release from
`https://github.com/<owner>/<repo>/releases/download/v<version>/`, the repository the pin
names. They check the platform's asset against the release's `SHA256SUMS` over HTTPS, and
store it under `<data>/versions/<owner>/<repo>/<version>/`. `<data>` is
`$XDG_DATA_HOME/context-kit`, `%LOCALAPPDATA%\context-kit` on Windows, or
`~/.local/share/context-kit`. A stored version is never replaced.
`CONTEXT_KIT_RELEASE_URL` points downloads at a mirror (tests use a local server).

This catches corrupted, truncated and wrong downloads. It doesn't catch a compromised
release, which could replace both files. Two things narrow that:

- the provenance attestations
- GitHub's immutable releases, an owner setting (Settings → General → Releases), which
  stops a published release's assets and tag from changing

Deferred:

- pinning each platform's digest in the workspace
- a command that prunes old stored versions and core directories (about 100 MB and 3 MB
  each)
- a command that rewrites a workspace's pin without npm
