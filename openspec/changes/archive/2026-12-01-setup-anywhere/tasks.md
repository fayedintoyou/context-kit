# Tasks

## 1. Windows test footing (slice `windows`)

- [x] 1.1 Add a fake-CLI helper to the e2e tests that writes a Node fake plus a `.cmd` wrapper on Windows and the current `sh` fake elsewhere, and normalises the `Path`/`PATH` env key on Windows. Move `agents.test.mjs`, `instance.test.mjs` and `repos.test.mjs` fakes onto it. Verify by running `npm test` on macOS, which stays green with no scenario links changed.
- [x] 1.2 Add a `windows-latest` / Node 24 job to `.github/workflows/checks.yml` running the spec-link check plus the `agents`, `instance`, `repos` and `workspace` e2e suites. Give each POSIX-only test there a skip with a reason, and list those tests in `docs/testing.md`. Until 2.1 lands, that list includes every npm-backed `setup` test and every harness-registration test. Verify the job runs green on the PR, with its skips matching `docs/testing.md`.

## 2. Native Windows (slice `windows`)

- [x] 2.1 Make `which()` `PATHEXT`-aware on Windows, and add one spawn helper (`.exe` direct; `.cmd`/`.bat` through `cmd.exe /d /s /c` with cmd quoting, refusing `%`; unchanged on POSIX). Use it for npm in `setup` and for harness CLI registration, probes, status and uninstall. On Windows, the probe gets `windowsHide` and no `detached` group kill. Verify with `test/e2e/agents.test.mjs` linked to `agent-installation / Harness CLIs as shims` on the Windows job, and shrink the skip list.
- [x] 2.2 Give `home()` an `os.homedir()` fallback. Verify with `test/e2e/agents.test.mjs` linked to `agent-installation / No HOME`, on the Windows job.
- [x] 2.3 On Windows, write, record, report, conflict-check, repair and uninstall `context-kit.cmd` (CRLF, with `REM`-prefixed marker and root lines; `launcherRoot()` strips `REM ` and `\r`) beside the `sh` launcher. Check it on PATH with a PowerShell remedy, and add the `& '…context-kit.cmd'` form to the routing skill. Verify with `test/e2e/agents.test.mjs` linked to `agent-installation / Run from anywhere on Windows`, on the Windows job. `Run from anywhere`, `Foreign launcher` and `Move and repair` must also pass there.
- [x] 2.4 Confirm the install → status → reinstall cycle reports `installed` (not `stale`/`changed`) when the test workspace is a git checkout with `core.autocrlf=true`. Verify with the Windows job's `Disable an addon and reinstall` and `A pull rebuilds the skill` runs. If either fails, normalize line endings in content comparison.
- [x] 2.5 Make the Windows job a required check in `.context-kit/landing.json`, the repository's gate: it has no branch protection or rulesets, and adding them would also block the openspec workflow's archive push to main. `pr land` reads the gate from the default branch, so verify that it lists the Windows job among required checks on the next PR (`join`).

## 3. Join a workspace (slice `join`)

- [x] 3.1 Implement `setup --from <git-source> [<dir>]`:
  - pick the target, reuse a clone matching by host/owner/name, and refuse anything else with `TARGET_EXISTS` before writing
  - use `npm ci` when there's a lockfile
  - run `agents install` with the given options, then `repos setup` with defaults (`--clone` passed through)
  - return a JSON result per step, with remotes redacted

  Verify with `test/e2e/agents.test.mjs`, beside `Set up a workspace`, linked to `agent-installation / Join a workspace`, `Rerun repairs` and `Occupied target`. The fixture is a local bare repository holding a workspace whose committed lockfile pins the kit by absolute `file:` path, with `HOME` set to the scan root that holds the registered checkout.
- [x] 3.2 Add `--from` to `bin/hub.mjs` usage, `help` and the `addons-and-install`/`repositories` references. Verify with `test/e2e/help.test.mjs` and `node bin/hub.mjs validate`.

## 4. Agent-followable setup (slice `join`)

- [x] 4.1 Write `SETUP.md`. It must cover:
  - prerequisites per OS, with the Windows specifics: `winget`, a `PATH` reload in PowerShell or a stop to restart the agent (calling `npx.cmd` by full path leaves npm and git off `PATH` for the steps after it), and no `npx.ps1`
  - which shell each step runs in
  - sign-in as an explicit user step, checked with `git ls-remote`
  - the one command for joining or creating a workspace
  - reading the JSON result
  - the PATH remedy
  - verification, restarts and optional clones
  - the remote-access pointer
  - what not to do

  Point README "Install", `getting-started` and the `help` index to it. Verify `node bin/hub.mjs validate`, and check that every command in `SETUP.md` exists in `bin/hub.mjs` usage.
- [x] 4.2 After both slices land, re-pin `~/context` to the landed commit, then run `npm install` and `npm run agents -- install` on the Mac. Add a "New machine?" line to the workspace README naming `SETUP.md` and the clone URL. Verify that `context-kit agents status` reports everything installed.
- [x] 4.3 Add a `test/manual-checks.md` entry and run it on the owner's Windows PC:
  - Starting from "follow SETUP.md to join <workspace>", a fresh Claude Code session completes setup.
  - A new session lists `my-repos`.
  - A guarded Bash call passes the PreToolUse guard.
  - `git pull` in the workspace runs the sync hook.

  Record the harness versions, date and result there.

## Workflow follow-up

- Each slice merges through `context-kit pr land`. The openspec workflow archives the change after merge once every task is ticked.
