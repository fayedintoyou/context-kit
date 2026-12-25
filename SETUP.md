# Set up Context Kit on this machine

These steps are written for a coding agent to follow, top to bottom, when a person
asks it to set up their context on a machine. Run each command as written. Stop and
ask the person where a step says so. `<workspace-git-url>` is the clone URL of the
person's workspace repository; ask for it if you weren't given it. With no workspace
yet, step 3 creates one.

Which shell runs a command depends on the agent and the tools it has:

- On Windows, use PowerShell when your agent has a PowerShell tool: Codex always does,
  and Claude Code may, beside its Bash tool. Otherwise use Git Bash (Claude Code's
  Bash tool).
- On macOS and Linux, agents run the login shell.

Each step gives the command for each shell where they differ.

## 1. Prerequisites

Context Kit is one executable, so the machine needs no Node.js. You need git, and the
GitHub CLI (`gh`) for a private workspace. Check what is there: `git --version`, `gh
--version`. In PowerShell on Windows, reload `PATH` in the same command first (below):
a tool installed after the agent started looks missing without it. Install only what is
missing; a message that a package is already installed is fine.

- **macOS:** `xcode-select --install` for git if `git --version` offers it, and `brew
  install gh`.
- **Linux:** git and gh from the distribution's packages (or GitHub's own package
  repository for gh). The executable runs on 64-bit glibc systems: `uname -m` says
  `x86_64` or `aarch64`, which a Raspberry Pi with a 64-bit OS does too.
- **Windows:** one package at a time, with the agreements accepted so winget doesn't
  stop to ask. The commands are the same in PowerShell and Git Bash:

  ```powershell
  winget install --exact --id Git.Git --accept-source-agreements --accept-package-agreements
  winget install --exact --id GitHub.cli --accept-source-agreements --accept-package-agreements
  ```

  **Before** running an installer, tell the person that Windows may show an approval
  (UAC) prompt on their screen and that they need to approve it there: winget waits,
  without output, until they do. Run each install with a tool timeout of at least ten
  minutes, or in the background, because many agents' default timeout is two minutes.
  If an install hasn't finished after five minutes, stop and ask them to look for
  the prompt (a flashing shield on the taskbar).

  A shell started before an install doesn't see the new tools, whether this agent or
  the person ran it, and an agent can't restart its own shell. In PowerShell, reload
  `PATH` in the same command as each later step, starting with the version checks, every
  time until the agent restarts:

  ```powershell
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User'); git --version; gh --version
  ```

  Without PowerShell (Git Bash only) there is no such reload: stop here and ask the
  person to restart the agent, then continue at step 2. When an app started the
  agent (a desktop app, an IDE, or an agent manager such as T3 Code), a new session
  inherits that app's `PATH`, so they need to quit and reopen the app itself.

After installing, on any system, run the version checks again (with the `PATH` reload
in PowerShell). If a tool is still missing, its install didn't finish, often because
an approval prompt is still waiting: stop and ask the person rather than continuing.

## 2. Sign in (the person does this)

Skip this step for a public workspace. Context Kit itself is public and needs no
sign-in.

Stop and ask the person to run these two commands themselves. They are interactive
and open a browser, and Git Credential Manager may ask again on Windows:

```sh
gh auth login
gh auth setup-git
```

When they say it is done, check that the workspace can be read, without letting git
open a sign-in prompt of its own:

```sh
GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never git ls-remote <workspace-git-url>
```

In PowerShell:

```powershell
$env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never'; git ls-remote <workspace-git-url>
```

It prints commit hashes. If it fails, sign-in is not finished: ask again rather than
working around it.

## 3. Download Context Kit and run it

One command per shell: it downloads this machine's executable and the release's
checksums into a new temporary directory, checks the executable against its line in
`SHA256SUMS`, and only then runs it. Run it as one command, since many agents don't
keep shell variables between commands. If the checksum doesn't match, the command
stops before running anything: tell the person, and never work around it.

macOS and Linux (and Git Bash on Windows). This joins the existing workspace, into
`~/<repository name>` (add a directory after the URL to put it elsewhere):

```sh
cd "$(mktemp -d)" && case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) a=context-kit-darwin-arm64 ;;
  Darwin-x86_64) a=context-kit-darwin-x64 ;;
  Linux-aarch64|Linux-arm64) a=context-kit-linux-arm64 ;;
  Linux-x86_64) a=context-kit-linux-x64 ;;
  MINGW*-x86_64|MSYS*-x86_64) a=context-kit-windows-x64.exe ;;
  *) echo "No Context Kit executable for $(uname -s) $(uname -m)" >&2; false ;;
esac && u=https://github.com/fayedintoyou/context-kit/releases/download/v0.3.1 &&
curl -fsSLO "$u/$a" && curl -fsSLO "$u/SHA256SUMS" &&
want=$(grep " $a\$" SHA256SUMS | cut -d' ' -f1) &&
{ [ -n "$want" ] || { echo "SHA256SUMS lists no $a" >&2; false; }; } &&
have=$( (sha256sum "$a" 2>/dev/null || shasum -a 256 "$a") | cut -d' ' -f1) &&
{ [ "$want" = "$have" ] || { echo "checksum mismatch for $a" >&2; false; }; } &&
chmod +x "$a" && ./"$a" setup --from <workspace-git-url> --agent claude,codex
```

In PowerShell:

```powershell
$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'Stop'
$d = Join-Path $env:TEMP "context-kit-$(Get-Random)"; New-Item -ItemType Directory $d | Out-Null; Set-Location $d
$a = 'context-kit-windows-x64.exe'; $u = 'https://github.com/fayedintoyou/context-kit/releases/download/v0.3.1'
Invoke-WebRequest -UseBasicParsing "$u/$a" -OutFile $a; Invoke-WebRequest -UseBasicParsing "$u/SHA256SUMS" -OutFile SHA256SUMS
$want = ((Get-Content SHA256SUMS | Where-Object { $_ -match " $([regex]::Escape($a))$" }) -split '\s+')[0]
$have = (Get-FileHash $a -Algorithm SHA256).Hash.ToLower()
if (-not $want -or $want -ne $have) { throw "checksum mismatch for $a" }
& ".\$a" setup --from <workspace-git-url> --agent 'claude,codex'
```

With no workspace yet, run the same command with its last part changed to create one:
`./"$a" setup ~/context --agent claude,codex`, or in PowerShell, which doesn't expand
`~` for other programs, `& ".\$a" setup "$HOME\context" --agent 'claude,codex'`.

PowerShell reads an unquoted `claude,codex` as two arguments, so keep the quotes
there. Name the agents the person uses in `--agent`: `claude`, `codex`, `gemini`,
`copilot`, `cursor` or `all`. Running the same command again is safe: `setup --from`
reuses the clone, brings it up to date first when it safely can, and repairs the
install.

Setup copies the executable into the person's data directory (the store), and everything it installs runs that
copy, so the download can be deleted afterwards. Never save the executable as
`~/.local/bin/context-kit`: that is where the launcher goes.

## 4. Read the result

The command prints one JSON object. Check:

- `clone` is `cloned` or `reused`, and `core` is the stored executable that installed it.
- For a reused clone, `update` says what happened to it: `updated` or `current` is fine. On
  `kept`, report its `reason` and `message` to the person. Setup went on from the clone
  as it was, which may be behind its source. Ask before committing, stashing or
  rebasing anything in it: that is the person's work.
- In `agents.results`, items are `installed`, `updated` or `unchanged`, or
  `unsupported` where an agent has no such feature (Codex has no command guard).
  Report any `failed`, `conflict`, `refused`, `edited`, `kept` or `skipped` item to
  the person with its `reason`; a `skipped` MCP registration usually means that
  agent's CLI isn't installed.
- `session-hook` items start each session with the workspace's brief. Codex runs its one
  only once it is trusted: when the item's `trust` isn't `trusted`, tell the person its
  `remedy`, and run `agents install --trust-codex-hook` only if they ask you to.
- In `repos`, `recorded` lists the checkouts found on this machine, and `missing`
  the registered repositories that aren't here, each with its `repos clone` command.

On an error the JSON is on stderr as `{"error": {"code", "message"}}`:

- `TARGET_EXISTS`: the directory holds something else. Ask the person where the
  workspace should go, and pass that directory.
- `CORE_UNRELEASED`: the clone pins a core commit rather than a release, which only npm
  installs. The clone is kept. If `setup --from` reused a clone, first check whether only
  the clone is behind, since its source may already pin a release. Run `git -C <dir>
  fetch origin`, then `git -C <dir> status -sb`, where `<dir>` is the workspace directory.
  `[behind N]` with no `ahead` and no changed files: run `git -C <dir> pull --ff-only`,
  then step 3 again. A clone that is behind and also has changes or commits of its own:
  stop and ask the person what to do with them first. When `status -sb` shows no
  `origin/...` branch (`HEAD (no branch)`, or a branch that tracks none), `git -C <dir>
  show origin/HEAD:package.json` shows the source's pin. If its `context-kit` names a
  release (`#v<version>`), ask the person how to bring the clone onto the source's
  branch. The message also says when the source pins a release.

  When the clone is current, the workspace itself pins a commit. Either use "With
  Node.js instead" below, or ask the person to re-pin the workspace to a release on a
  machine with Node (`docs/release.md`).
- `CHECKSUM_MISMATCH` or `DOWNLOAD_FAILED`: the pinned release couldn't be fetched
  intact. Nothing was installed; stop and tell the person.

## 5. Put the launcher on PATH

`agents install` writes the `context-kit` launcher to `~/.local/bin` (and
`context-kit.cmd` beside it on Windows). Each `launcher` item in `agents.results`
says `onPath`. When it is `false`, its `reason` gives the exact remedy:

- macOS and Linux: an `export PATH=...` line for the shell profile. Add it to
  `~/.zshrc` or `~/.bashrc`.
- Windows: a PowerShell command that adds the directory to the user's `Path`. Run it
  in PowerShell, or from Git Bash as `powershell.exe -NoProfile -Command "<command>"`.

Agents read `my-repos` and the MCP server either way; the launcher on PATH is for the
person's own terminal.

## 6. Verify

With the launcher (from step 5; use its full path if it isn't on `PATH` yet):

```sh
~/.local/bin/context-kit agents status
~/.local/bin/context-kit repos
```

In PowerShell:

```powershell
& "$HOME\.local\bin\context-kit.cmd" agents status
& "$HOME\.local\bin\context-kit.cmd" repos
```

Every `status` item should be `installed`. If one isn't, run `context-kit agents install`
the same way and read its result as in step 4.

## 7. Turn on guidance, if the workspace has it

Only when the workspace has a `guidance/` directory (how the person wants agents to
work), and after joining it. It needs a workspace pinned to v0.3.0 or later; with an older
core the command is unknown, so skip this step and say so:

```sh
~/.local/bin/context-kit agents guidance --agent claude,codex
```

In PowerShell, `& "$HOME\.local\bin\context-kit.cmd" agents guidance --agent 'claude,codex'`.
Name `antigravity` too if they use it. A `conflict` means they already have their own
instructions file there: leave it, and tell them its `reason`.

## 8. Restart the agents

Agents load skills and MCP servers when a session starts. Ask the person to quit
and reopen each agent named in `--agent`. When an app started the agent (a desktop
app, an IDE, or an agent manager such as T3 Code), they quit and reopen that app,
so new sessions see the updated `PATH`. In a new session, the `my-repos` skill is
listed when the workspace registers repositories, and the workspace's MCP server
(named after its directory) is connected.

## 9. Optional: clone the missing repositories

Clone only what the person asks for:

```sh
~/.local/bin/context-kit repos setup --clone room,studio
```

In PowerShell, `& "$HOME\.local\bin\context-kit.cmd" repos setup --clone 'room,studio'`.

`context-kit repos setup --ask` asks about each one still missing instead. It waits for
answers at the terminal, so it is for the person to run, not the agent.

## With Node.js instead

A machine that already has Node.js 22 or newer can run the same setup with `npx`, and a
workspace pinned to a core commit needs it:

```sh
npx -y github:fayedintoyou/context-kit#v0.3.1 setup --from <workspace-git-url> --agent claude,codex
```

In Windows PowerShell 5.1 run `npx.cmd`, never `npx`: the default execution policy
blocks its `.ps1` script. The workspace's own pin decides the core it installs either way.
Afterwards, `npm run agents -- status` in the workspace (`npm.cmd` in PowerShell) checks
the install.

## Phones and other machines

To read the workspace from a phone or a claude.ai project, see `context-kit help
remote`.

## Don't

- Don't install Context Kit globally (`npm install -g`), put the downloaded executable
  on `PATH`, or copy its skills by hand: the workspace pins the core, and `agents
  install` keeps track of what it wrote.
- Don't commit tokens, `.env` files or anything under `.state/` to the workspace.
- Don't edit the installed skills or the launcher: `agents install` rewrites them,
  and reports edited copies instead of replacing them.
- Don't sign in, store credentials or change git's configuration on the person's
  behalf.
