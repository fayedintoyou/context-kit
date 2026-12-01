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

You need Node.js 22 or newer, git, and the GitHub CLI (`gh`) for a private
workspace. Check what is there: `node --version`, `git --version`, `gh --version`.
Install only what is missing or older; a message that a package is already
installed is fine.

- **macOS:** `brew install node git gh`
- **Linux:** git and gh from the distribution's packages (or GitHub's own package
  repository for gh), and Node from them too when it is 22 or newer, otherwise from
  nvm.
- **Windows:** one package at a time, with the agreements accepted so winget doesn't
  stop to ask. The commands are the same in PowerShell and Git Bash:

  ```powershell
  winget install --exact --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  winget install --exact --id Git.Git --accept-source-agreements --accept-package-agreements
  winget install --exact --id GitHub.cli --accept-source-agreements --accept-package-agreements
  ```

  **Before** running an installer, tell the person that Windows may show an approval
  (UAC) prompt on their screen and that they need to approve it there: winget waits,
  without output, until they do. Run each install with a tool timeout of at least ten
  minutes, or in the background, because many agents' default timeout is two minutes.
  If an install hasn't finished after five minutes, stop and ask them to look for
  the prompt (a flashing shield on the taskbar).

  A shell started before the install doesn't see the new tools, and an agent can't
  restart its own shell. In PowerShell, reload `PATH` in the same command as the next
  step, every time until the agent restarts:

  ```powershell
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User'); node --version
  ```

  Without PowerShell (Git Bash only) there is no such reload: stop here and ask the
  person to restart the agent, then continue at step 2. When an app started the
  agent (a desktop app, an IDE, or an agent manager such as T3 Code), a new session
  inherits that app's `PATH`, so they need to quit and reopen the app itself.

  In Windows PowerShell 5.1 always run `npx.cmd` and `npm.cmd`, never `npx` or
  `npm`: the default execution policy blocks their `.ps1` scripts.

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

## 3. One command

Join the existing workspace, into `~/<repository name>` (add a directory after the
URL to put it elsewhere):

```sh
npx -y github:fayedintoyou/context-kit setup --from <workspace-git-url> --agent claude,codex
```

In PowerShell:

```powershell
npx.cmd -y github:fayedintoyou/context-kit setup --from <workspace-git-url> --agent 'claude,codex'
```

With no workspace yet, create one instead:

```sh
npx -y github:fayedintoyou/context-kit setup ~/context --agent claude,codex
```

In PowerShell, which doesn't expand `~` for other programs:

```powershell
npx.cmd -y github:fayedintoyou/context-kit setup "$HOME\context" --agent 'claude,codex'
```

PowerShell reads an unquoted `claude,codex` as two arguments, so keep the quotes
there. Name the agents the person uses in `--agent`: `claude`, `codex`, `gemini`,
`copilot`, `cursor` or `all`. Running the same `setup --from` again is safe: it
reuses the clone and repairs the install.

## 4. Read the result

The command prints one JSON object. Check:

- `clone` is `cloned` or `reused`, and `core` names the npm command it ran.
- In `agents.results`, items are `installed`, `updated` or `unchanged`, or
  `unsupported` where an agent has no such feature (Codex has no command guard).
  Report any `failed`, `conflict`, `refused`, `edited`, `kept` or `skipped` item to
  the person with its `reason`; a `skipped` MCP registration usually means that
  agent's CLI isn't installed.
- In `repos`, `recorded` lists the checkouts found on this machine, and `missing`
  the registered repositories that aren't here, each with its `repos clone` command.

On an error the JSON is on stderr as `{"error": {"code", "message"}}`. `TARGET_EXISTS`
means the directory holds something else: ask the person where the workspace should
go, and pass that directory.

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

From the workspace directory (the result's `root`):

```sh
npm run agents -- status
npm run hub -- repos
```

In PowerShell:

```powershell
npm.cmd run agents -- status
npm.cmd run hub -- repos
```

Every `status` item should be `installed`. If one isn't, run
`npm run agents -- install` (`npm.cmd` in PowerShell) and read its result as in step 4.

## 7. Restart the agents

Agents load skills and MCP servers when a session starts. Ask the person to quit
and reopen each agent named in `--agent`. When an app started the agent (a desktop
app, an IDE, or an agent manager such as T3 Code), they quit and reopen that app,
so new sessions see the updated `PATH`. In a new session, the `my-repos` skill is
listed when the workspace registers repositories, and the workspace's MCP server
(named after its directory) is connected.

## 8. Optional: clone the missing repositories

Clone only what the person asks for:

```sh
npm run hub -- repos setup --clone room,studio
```

In PowerShell, `npm.cmd run hub -- repos setup --clone 'room,studio'`.

`npm run hub -- repos setup --ask` asks about each one still missing instead. It
waits for answers at the terminal, so it is for the person to run, not the agent.

## Phones and other machines

To read the workspace from a phone or a claude.ai project, see `context-kit help
remote`.

## Don't

- Don't install Context Kit globally (`npm install -g`) or copy its skills by hand:
  the workspace pins the core, and `agents install` keeps track of what it wrote.
- Don't commit tokens, `.env` files or anything under `.state/` to the workspace.
- Don't edit the installed skills or the launcher: `agents install` rewrites them,
  and reports edited copies instead of replacing them.
- Don't sign in, store credentials or change git's configuration on the person's
  behalf.
