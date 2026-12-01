# Proposal

## Why

The first real run of `SETUP.md` on Windows reported the launcher as off `PATH`, with
the reason "`…\_npx\…\node_modules\.bin\context-kit` comes first on PATH". That was a
false alarm. `npx` and `npm run` put their own `node_modules/.bin` first on `PATH` for
the command they run, and the core's own `context-kit` bin lives there. The person's
user `Path` already held `~/.local/bin`. Every `setup` (run through `npx`) and every
`npm run agents` hit this, and `SETUP.md` step 5 then told the agent to "fix" a PATH
that was already right.

## What Changes

- The launcher's `PATH` check ignores `node_modules/.bin` directories, so it reports
  on the PATH the person's shell would have.
- `SETUP.md` lessons from the same run:
  - step 1 rechecks the versions after installing, which catches an install still
    waiting for approval;
  - step 2's read check can't pop up a sign-in window from the agent's shell.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-installation`: `Launcher` ignores npm's own bin directories when reporting
  whether its directory is on `PATH`.

## Impact

`lib/install.mjs` (`launcherOnPath`), `test/e2e/agents.test.mjs`, `SETUP.md`.
