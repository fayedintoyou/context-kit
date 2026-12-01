# Design

## Context

- `setupWorkspace` (`lib/install.mjs`) runs `initWorkspace`, `npm install` through
  `execFile('npm')`, then the pinned core's `agents install` in a subprocess.
- Harness CLIs are started with `execFile`/`spawn` by bare name (`claude`, `codex`,
  `gemini`).
- On Windows, Node (since 18.20.2/20.12.2) refuses to `execFile` a `.cmd`/`.bat`
  without `shell: true`. npm, and npm-installed CLIs such as Codex and Gemini, are
  exactly such shims.
- `which()` checks `join(dir, command)` with no `PATHEXT`, so even Claude Code's
  native `claude.exe` is reported missing on Windows today.
- `home()` reads only `HOME`. PowerShell and app-launched processes don't set it.
- `launcherRoot()` parses `# Workspace:` lines split on `\n`.
- `launcherOnPath()` gives an `export PATH=` remedy.
- The MCP probe spawns `detached` and kills the process group.
- The routing skill emits POSIX-quoted launcher paths.
- The launcher is a `#!/bin/sh` script in `~/.local/bin`.
- On Windows, agents run commands in different shells:
  - Claude Code's Bash tool runs Git Bash, which can run the `sh` launcher.
  - Codex runs PowerShell, which needs a `.cmd`.
- Sync hooks are `sh` scripts, which Git for Windows runs with its bundled `sh`.
- `repos setup` already scans, records and optionally clones a machine's
  repositories, and `redact` already strips URL userinfo.
- CI runs only on `ubuntu-latest`. The e2e tests fake harness CLIs with `#!/bin/sh`
  scripts.

Observed on the owner's Windows PC (2026-11-30):

- Windows 11 25H2 with Windows PowerShell 5.1 and no `pwsh`.
- git 2.53 is installed, with system `autocrlf=true` and `symlinks=false`.
- There is no Node, npm or gh.
- `claude.exe` is in `~/.local/bin`.
- Developer Mode is off.
- WSL Ubuntu is installed but out of scope: native Windows harnesses don't see WSL
  installs.

## Goals / Non-Goals

**Goals:**
- One command joins an existing workspace on any machine.
- The kit runs natively on Windows for Claude Code and Codex.
- One page an agent can follow end to end.

**Non-Goals:**
- An always-on remote origin.
- Remote writes.
- A single-file executable (the `bun build --compile` plan in `docs/next.md` stays
  later).
- `--link` without Developer Mode.
- WSL installs.

## Decisions

1. **`--from` on `setup` rather than a new `join` command.** It is the same
   user-level intent ("set this machine up"), and it shares the install-option
   plumbing.
   - **Target selection:**
     - The default target is `~/<name>` from the source's last path segment, minus
       `.git`.
     - An existing directory whose `origin` matches the source by host/owner/name
       (the comparison `repos` already uses) is reused.
     - An empty or missing target is cloned into.
     - Anything else fails with `TARGET_EXISTS` before writing.
   - **Installing the core:** it uses `npm ci` when a lockfile is committed,
     otherwise `npm install`. The workspace's pin decides the core, never the `npx`
     version running `setup`.
   - **Repos step:** `repos setup` runs non-interactively with defaults, scanning
     home two levels deep. Clones happen only via `--clone`, passed through.
   - **Alternative considered:** documenting the four commands only. That was
     rejected because the agent-followable path should be one idempotent command
     whose JSON says what happened.
2. **A single spawn helper for external commands.**
   - Everything else is unchanged: no shell is used on macOS and Linux.
   - On Windows, it resolves the command on `PATH` using `PATHEXT`:
     - `.exe`/`.com` run directly.
     - `.cmd`/`.bat` run through `cmd.exe /d /s /c` with each argument quoted for
       cmd. That means caret-escaping metacharacters, and doubling `%` is not
       possible, so a `%` in an argument is refused with `INVALID_INPUT`.
   - Not found means `missing`, as today.
   - `which()` itself becomes `PATHEXT`-aware on Windows, so registration, probes,
     status and uninstall all find `claude.exe` and `.cmd` shims.
   - The probe drops `detached` and the group kill on Windows, and sets
     `windowsHide`.
   - `home()` falls back to `os.homedir()`, as `lib/repos.mjs` already does.
   - This also covers npm in `setup`. `gh` in landing spawns `gh.exe` and is left as
     is.
   - **Alternative considered:** `shell: true` everywhere, rejected as argument
     injection risk with paths containing `&`.
3. **Two launchers on Windows.** The `sh` launcher stays, because Git Bash agents
   need it. `context-kit.cmd` is written with CRLF and carries the same marker and root
   lines as `REM` comments. `launcherRoot()` learns to strip an optional `REM `
   prefix and a trailing `\r`, so ownership, moved-workspace and conflict detection
   are shared.
   - On Windows, the PATH check looks for `context-kit.cmd`, and its remedy is the
     PowerShell user-PATH command.
   - The routing skill keeps the `sh` form for Git Bash. On Windows it adds
     `& '<path>\context-kit.cmd' <command>` for PowerShell harnesses.
4. **Windows CI as a separate job.**
   - It runs on `windows-latest` with Node 24 and starts with the `agents`,
     `instance`, `repos` and `workspace` suites plus the spec-link check. It widens
     to the full suite later, outside this change.
   - The test fake-CLI helper writes a `.cmd` that runs a Node fake script on
     Windows, and the current `sh` fake elsewhere. Existing fakes move onto this
     helper. The helper also normalises the environment's `Path`/`PATH` key on
     Windows, so a spread `process.env` doesn't carry both.
   - Tests that need POSIX-only facilities (modes, `sh` hooks semantics,
     `/dev/null`) skip on Windows with a reason, and the job lists them.
   - Windows-only scenarios (`Windows launcher`, `Command shims on Windows`) skip
     off Windows. Their evidence is the Windows job, which is a required check.
5. **`SETUP.md` is documentation, not behavior.** It is written as numbered
   imperative steps with copyable commands per OS:
   1. Install prerequisites:
      - macOS: `brew install node git gh`.
      - Windows: one `winget install --exact --id <package>` per package (Node LTS,
        Git, GitHub CLI) with the agreements accepted. An agent
        can't reopen its own shell, so in PowerShell the next steps reload `PATH`
        from the registry first, or the agent stops and asks the user to restart it
        (calling `npx.cmd` by full path would leave npm and git off `PATH`). Windows PowerShell 5.1 blocks `npx.ps1`, so steps use
        `npx.cmd`. Each step names its shell: Claude Code runs Git Bash, Codex runs
        PowerShell.
      - Linux: distro packages or nvm.
   2. **A user step:** sign in with `gh auth login` and run `gh auth setup-git`.
      Both are interactive, and Git Credential Manager may prompt. Check the result
      with `git ls-remote <workspace-url>` before continuing. The kit itself is
      public and needs no sign-in.
   3. Run the one command: `npx -y github:fayedintoyou/context-kit setup --from <url>`,
      or a new workspace.
   4. Check the JSON for `failed` or `skipped` items.
   5. Put `~/.local/bin` on PATH: use the remedy `agents status` prints. On Windows
      that's the PowerShell user-PATH command.
   6. Verify with `context-kit agents status`, `context-kit repos`, and a new
      harness session that lists `my-repos`.
   7. Restart the agents.
   8. Optionally run `repos setup --clone`.

   It also covers what not to do: no global installs and no committing secrets. It
   ends with the phone/remote pointer to `help remote`.

## Risks / Trade-offs

- **The existing suite on Windows may surface many path and EOL failures.** This is
  mitigated by slicing: the Windows job lands first as non-required with an explicit
  skip list, and is made required when the Windows slice lands.
- **cmd quoting is subtle.** `%` is refused rather than mis-escaped, and the shim
  scenario exercises spaces and `&`.
- **`autocrlf=true` on Windows could alter skill sources in the clone.** That would
  make installed copies look `stale` or `changed`. The Windows job checks the
  install → status → reinstall cycle on a CRLF checkout. If it fails, the fix is
  comparing content with normalized line endings, not asking users to change git
  config.
- **The real-machine check on the owner's Windows PC is manual.** It is recorded in
  `test/manual-checks.md` like the other harness checks. It also covers the Claude
  Code PreToolUse guard and the `post-merge` sync hook. Both embed a POSIX-quoted
  `node.exe` path and run under Git Bash, and neither is exercised by the Windows
  job.
