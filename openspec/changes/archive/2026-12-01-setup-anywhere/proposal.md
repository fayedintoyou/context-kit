# Proposal

## Why

A workspace is meant to follow its owner to every machine. Today that works only on
macOS and Linux, and only for the machine that created the workspace. `setup`
creates a new workspace. Joining an existing private one on a second machine takes
`git clone`, `npm install`, `agents install` and `repos setup`, spread across three
help topics. On Windows none of this runs:

- The launcher is a `sh` script.
- npm and harness CLIs installed as `.cmd` shims are started with `execFile`, which
  can't run them.
- CI never runs on Windows.

There is also no single page an agent can follow to set up a machine. Someone
pointing a coding agent at "set up my context here" has nothing to point it at.

## What Changes

- `setup --from <git-source> [<dir>]` joins an existing workspace in one command:
  1. It clones the workspace.
  2. It installs that workspace's pinned core.
  3. It runs `agents install` with the given options.
  4. It runs `repos setup` so this machine's checkouts are recorded.

  Rerunning it on that clone repairs the install. A target that holds something else
  is refused. Remote credentials never appear in output.
- Windows is supported natively:
  - `agents install` writes a managed `context-kit.cmd` launcher next to the `sh`
    one, so PowerShell, cmd and Git Bash can all run it.
  - npm and harness CLIs are found through `PATHEXT` (today even `claude.exe` isn't
    found), and `.cmd`/`.bat` shims are run correctly.
  - Install works from PowerShell, where `HOME` is unset.
  - A Windows CI job runs the end-to-end suite.
- `SETUP.md` at the repository root is written for an agent to follow, step by step.
  It covers per-OS prerequisites, joining or creating a workspace, verifying the
  result, which agents to restart, and the remote-access pointer for phone apps.
  `getting-started` and the README point to it.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-installation`:
  - `One-command setup` now also covers joining an existing workspace
    (`setup --from`)
  - adds a Windows launcher
  - adds `Commands on Windows`: finding CLIs through `PATHEXT`, running `.cmd`
    shims, and working without `HOME`

## Impact

- **Code:** `lib/install.mjs` (setup, launcher, `which`, home, process spawning)
  and `bin/hub.mjs` (`--from`). `gh` in landing is left as is.
- **Tests:** a fake-CLI helper in the tests that writes `.cmd` fakes on Windows.
- **CI:** `.github/workflows/checks.yml` gains a `windows-latest` job.
- **Docs:** new `SETUP.md`, plus README, `getting-started`, `addons-and-install` and
  `help` updates.
- **Not affected:** no change to the hub format, MCP tools or remote access.
- **Out of scope:**
  - phone access that doesn't depend on the serving Mac being awake
  - writes (capture) from remote clients
  - native symlink support checks for `--link` on Windows (documented as needing
    Developer Mode)
