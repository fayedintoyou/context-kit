# Tasks

## 1. Launcher PATH check

- [x] 1.1 Ignore `node_modules/.bin` entries in the launcher's PATH check. Verify with `test/e2e/agents.test.mjs`, linked to `agent-installation / Under npm run or npx`, on POSIX and Windows CI.

## 2. SETUP.md

- [x] 2.1 Step 1: recheck versions after installing, and stop if a tool is still missing. Step 2: run the read check without prompting (`GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`; the latter matters for Git Credential Manager on Windows). Verify by reading the steps and with `node --test test/e2e/help.test.mjs`.
