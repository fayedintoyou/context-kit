# Manual checks

Scenarios that describe an agent's reasoning rather than program behavior. Each
entry says how the scenario is verified. Format:
`- spec: <capability> / <scenario> — <how it is verified>`

- spec: canonical-spec-audit / Semantic review — skills/audit-canonical-specs/SKILL.md requires evidence per requirement and forbids silently rewriting canonical intent; check a sample audit report against it during independent review.

- spec: spec-gardening / Gardening proposes, never rewrites — During independent review, run skills/garden-canonical-specs/SKILL.md on a fixture copy with an oversized spec, a stale requirement and a locked requirement; hash canonical files before and after, inspect the single garden-<date> change for identical moved text and scenario names, a deferred lock, and a retirement question with no unconfirmed removal. Also check that a healthy tree creates no change.

- spec: change-progress / Divergence is surfaced, not absorbed — During independent review, run skills/reconcile-change/SKILL.md on a fixture change whose landed slice adds behavior outside its deltas (an out-of-scope file in `specs reconcile`); check the report names the divergence with commit and file evidence, recommends a proposal amendment or a separate change, and that the change's deltas and canonical specs are unchanged (hash before and after).

- spec: change-archival / Archived on merge — After merging this change, check the first run of .github/workflows/archive.yml on main archives the finished changes (repo-registry, spec-garden) in one bot commit that passed `npm test`; for the failure path, a run whose test command fails pushes nothing.
- spec: change-archival / Canonical edit in a pull request — Open a throwaway PR that edits a file under openspec/specs/: the canonical-guard check fails naming the file; adding the canonical-edit label re-runs it green. Close the PR without merging.

- session-brief (real tools, beyond the end-to-end scenarios) — On a machine with Claude Code and Codex, run `agents install --trust-codex-hook`, start a new session in each from an unrelated directory and ask what Context Kit said at the start; both name the registered repositories. In Codex, `/hooks` lists the hook as trusted. On Windows do the same with Codex's default shell (PowerShell). Trust with the real CLI in an isolated `CODEX_HOME`: codex-cli 0.177.3 on macOS, 2026-12-25, `untrusted` then `trusted`; Codex sessions on Windows: not run yet.

- remote-access (live hosts, beyond the end-to-end scenarios) — Following skills/context-kit/references/remote.md against a real Cloudflare account: `curl` to the tunnel hostname without the token returns 401; adding `https://<edge>/mcp` as a Claude custom connector and as a ChatGPT plugin each shows the consent page naming that host's domain, completes GitHub sign-in, and lists and calls Context Kit tools; the Claude connector then appears and works in Claude Code; signing in with another GitHub account is refused; stopping the origin gives `ORIGIN_UNREACHABLE` in the host.

- spec: agent-installation / Routing skill is discovered — Claude Code and Codex: `CONTEXT_KIT_HARNESS_SMOKE=1 node --test test/e2e/discovery.test.mjs` (end to end; 2026-10-22: Claude Code 2.1.303 and codex-cli 0.163.0 both list `my-repos` naming the repository). The others by hand: in a workspace with a registered repository, run `agents install --agent <harness>`, `cd "$(mktemp -d)"`, start the harness there and record its version, the date and whether `my-repos` is listed with a description naming the repository.
  - Gemini CLI: `gemini skills list` (or `/skills list` in a session). Result: not run yet (not installed on the owner's machine, 2026-10-22).
  - GitHub Copilot CLI: `copilot skill list` (or `/skills list`). Result: not run yet (not installed, 2026-10-22).
  - Cursor: open a window on the temporary directory, then Customize → Skills; `my-repos` is listed once per copy (see the `READ_TWICE` warning). Result: not run yet (not installed, 2026-10-22).

- spec: agent-installation / Join a workspace (on a real Windows machine, beyond the end-to-end scenarios). A fresh Claude Code session is told only "follow SETUP.md to join <workspace>". Check that:
  - it completes setup;
  - a new session in a temporary directory lists `my-repos`;
  - `context-kit.cmd repos` (PowerShell) and `context-kit repos` (Git Bash) both list the workspace;
  - an ordinary Bash call passes the PreToolUse merge guard, and the guard denies `gh pr merge`;
  - a real `git pull` runs the post-merge sync hook.

  Result (2026-12-01, Windows 11 25H2, PowerShell 5.1; Claude Code 2.1.332, Node 26.13.1, git 2.53.0, gh 2.106.0): passed.
  - **First run:** it stopped correctly at a Node install waiting for UAC approval. SETUP.md gained the warning before the installer runs, tool timeouts, and the reopen-the-launching-app note (#98).
  - **Second run:** it stopped correctly because the installs hadn't finished. SETUP.md now rechecks versions after installing and reads the workspace without a git prompt (#99).
  - **Third run:**
    - `setup --from` cloned the workspace, ran `npm ci`, and installed all 16 items;
    - `my-repos` was listed in a new session;
    - both launchers worked;
    - the guard allowed `echo` and denied the raw merge;
    - a fast-forward pull wrote the sync state between the merge and the pull's end, with no error.
  - **Fixed along the way:** the launcher reported a false `onPath: false` under `npx`, also fixed in #99. After the update it reports `onPath: true`.
  - **Not fixed:** the guard allows a payload that starts with a UTF-8 BOM. Windows PowerShell 5.1 adds one when it pipes text; Claude Code doesn't.

- spec: agent-installation / Join with the executable — On real machines, beyond the end-to-end scenario: on a Raspberry Pi and a Windows PC, download the release's executable as SETUP.md step 3 says, run `setup --from` for a workspace pinned to that release, then check:
  - `agents status`
  - the MCP server answering a client
  - the sync hook on a real `git pull`
  - on Windows, Defender

  Result (2026-12-01, v0.2.0): passed.
  - **Raspberry Pi 4** (Ubuntu 22.04, aarch64, page size 4096; Node removed from PATH):
    - `version`, `help`, and `specs list` given a repository's root (21 specs) all succeeded;
    - `setup --from` installed 14 items, all `installed`. The 15th, Claude Code's MCP registration, was skipped because no Claude Code is installed;
    - `context-kit mcp` over stdio answered `initialize` as context-kit 0.2.0 and listed the workspace's hubs;
    - after stepping the clone back one commit, `git pull` rewrote `.state/agents.json` through the hook, which runs the stored executable.
  - **Windows 11** (PowerShell 5.1, Claude Code 2.1.332). Node was installed there from an earlier npm setup, so this run checks the switch from Node to the executable. The Pi run covers "no node on PATH":
    - the first run stopped at `CORE_UNRELEASED`, because the reused clone was one commit behind the remote's new release pin. Follow-up: `setup --from` refreshes a stale clone;
    - after a pull, setup reused the clone. Launchers, MCP, hooks and skills switched to `%LOCALAPPDATA%\context-kit\versions\…\0.2.0\context-kit.exe`;
    - the tripwire written by the earlier Node install was kept as `edited`. That was fixed by `guard-runtime-switch` (#106); this machine needed one `--force`, after which 26/26 items were `installed`;
    - the guard allowed `echo` and denied a raw merge;
    - in a new session, `my-repos` was listed and `context` showed Connected through the executable;
    - Defender reported no detections.
  - **Owner's macOS workspace:** re-pinned with `npm install` to `github:fayedintoyou/context-kit#v0.2.0`. `agents install` reported every item `unchanged` or `updated`, with the tripwire unsupported for Codex, and `agents status` reported 26/26 `installed`. It still runs under Node, which the plan allows.
  - **Promotion:** the release is promoted from pre-release to latest once this record lands.

- spec: behavior-maps / Diagram shows on GitHub — Open test/e2e/fixtures/maps/pigeon/maps/alerts.md (its diagram written by `maps render alerts --write`, and kept current by the "Outdated diagram" test) on GitHub at the pull request's head and check GitHub draws the flowchart: a circle for the start, a diamond for the choice with both `when` labels on its exits, rounded boxes for the two states and a stadium for the end, with the labels as written. Result (2026-10-22, commit 744ab37): GitHub drew all five shapes, both exit labels and every label as written. Also test/e2e/fixtures/maps/escaping.md (labels with `%`, `:`, `;`, `"`, `&`, `#` and the words click, style, class and end, all entity-encoded): at commit 954414f GitHub showed every label exactly as written, with no styling, link or directive. Escaping was also run through Mermaid 11.14.0 (jsdom, securityLevel strict) with labels in both a node and an edge: `%%{init}%%` and `%%{wrap}%%` directives, `%%` comments, `click`/`style`/`classDef`/`linkStyle` statements, `:::`, HTML (`<img onerror>`, `<a href>`), `[[...]]` and Markdown links, arrows, `end`, quotes, emoji and pre-encoded entities. All rendered as literal text, the theme stayed default, and there were no active elements.
- spec: behavior-maps / Draft from specs — Give a fresh-context agent only the installed skills/behavior-map/SKILL.md and a fictional repository with a small OpenSpec capability unlike the skill's example, and have it draft and render a map with the CLI (its `help` topics allowed, the kit's source, tests and fixtures not). Then check independently that `maps check --strict` passes, every state cites a behavior, the map claims no status, and the labels say what the person sees; fold anything the agent found unclear back into the skill. Result (2026-10-22): a fresh agent mapped a fictional coffee app's `orders` capability (3 requirements, 4 scenarios) into 8 nodes citing all four scenarios, valid on its first `maps check`; `--strict`, `render` and `render --write` were clean on re-check; labels were plain ("Does your card go through?", "A notification says your drink is ready and names the pickup counter"); no status was claimed. It found the skill unclear on `when` outside choices, on loops, on when a map needs review, and on steps the person doesn't see; the skill now covers each.
- spec: behavior-maps / Status key shows on GitHub — Open test/e2e/fixtures/maps/pigeon-status/maps/alerts.md (declared works, issue and fixed, derived untested, its diagram written by `maps render alerts --write` and kept current by the "Render a map with a fix" test) on GitHub at the pull request's head and check GitHub draws the status colours, the dashed "with the fix" edge and the key. Result (2026-10-22, commit f392e84): GitHub drew the badge grey, the every-device pop-up red and the one-device pop-up green, the quiet dot and the watch in white with dashed outlines, a dotted "with the fix" edge from the red state to the green one, and a yellow "Key" box reading Works, Problem TLA+ found, Fixed, No tests yet (derived), in that order. At 8fac22e the key's entries came out in another order (Fixed first); invisible links now hold them in table order. The same diagram was also run through Mermaid 11.17.2 (jsdom, securityLevel strict): it parsed, every node took its class, the fix edge was dotted and the SVG had no links or scripts.
