# Tasks

Grouped by slice (see `slices.yaml`). Every new or changed scenario gets an e2e test linked
`// spec: <capability> / <scenario>` directly above `test(` (docs/testing.md). Run only the
suites you touch locally (`node --test test/e2e/<suite>.test.mjs` plus
`node --test test/spec-links.test.mjs`) and leave the full suite to CI. Tests are
network-free:

- Clone from a local bare fixture repository that a workspace hub registers by absolute path.
- Prove failures with a nonexistent path or `https://127.0.0.1:1/…`.
- Never add a switch that exists only for tests.

## 1. hardened-clone

- [ ] 1.1 In `lib/repos.mjs`, add `hardenedClone(repository, destination, { explicit, local })`:
  - Arguments: `-c protocol.allow=never`, then `protocol.https.allow=always` and `protocol.ssh.allow=always`.
  - Add `protocol.file.allow=always` only when the upstream is a workspace local or `file:` path.
  - Add `protocol.http.allow=always` and `protocol.git.allow=always` only when `explicit`.
  - Then `-c core.hooksPath=<null device>` (`/dev/null`, or `NUL` on Windows; check which one git for Windows accepts) and `-c submodule.recurse=false`.
  - Then `clone --quiet --no-recurse-submodules -- <upstream> <destination>`.
  - Environment: `gitEnvironment({ keepConfig: true })` plus `GIT_TERMINAL_PROMPT=0`, and stdin closed.
  - Set `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` only when neither `GIT_SSH_COMMAND` nor `git config core.sshCommand` is set.
- [ ] 1.2 Route `cloneRepository` (and through it `setupRepositories`) through `hardenedClone`. Keep `DESTINATION_EXISTS`, `CLONE_FAILED` and the `cloneFailure` categories. On failure, remove a destination this call created.
- [ ] 1.3 Add these tests to `test/e2e/repos.test.mjs`, configuring git through `GIT_CONFIG_GLOBAL` in the test environment:
  - *No hook runs during a clone*: global `init.templateDir` `post-checkout` hook and global `core.hooksPath` markers.
  - *A rewrite to ext is refused*: `protocol.ext.allow=always` plus an `insteadOf` to `ext::`, with a marker.
  - *Command-like resources never register*: `validate`, then `repos open` gives `UNKNOWN_REPOSITORY`, with a marker.

  Check that the existing *Clone and record* test still passes.
- [ ] 1.4 In the help topic `skills/context-kit/references/repositories.md`, document that clones are hardened and that an `insteadOf` rewrite to an unlisted transport fails.

## 2. clone-on-open (depends on hardened-clone)

- [ ] 2.1 In `lib/repos.mjs`, add `acquireCheckout(root, repository, { auto: true })`. It returns `{ status: 'cloned'|'recorded'|'refused'|'failed', code?, reason?, path? }`:
  - Refuse a mounted repository (`CLONE_REFUSED`, reason `mounted`).
  - Refuse a transport outside https, ssh, `git+ssh` and scp-like, unless it is a workspace local or `file:` path (`CLONE_REFUSED`, reason `transport`).
  - Refuse a name that is not one safe path segment: no `.` or `..`, no separator or control character, no leading `-` or `.` (`CLONE_REFUSED`, reason `destination`).
  - When the default destination exists: adopt it if it is a checkout's top with a matching remote and `HEAD^{commit}` resolves (use `sealedGit`, exported from `lib/repo-context.mjs` or moved to a shared module); otherwise refuse with `DESTINATION_EXISTS`.
  - Otherwise create the destination with an exclusive `mkdir`, then clone with `hardenedClone`. On failure, remove the directory and return `CLONE_FAILED` with its category.
  - Record the checkout and refresh the generated skills only after success.
- [ ] 2.2 In `lib/repo-context.mjs` `openRepository(..., { clone, allowWrite })`, decide whether to clone:
  - It clones only when there is no record, or the recorded directory is gone.
  - With clone on and writes allowed, call `acquireCheckout` and then open the located checkout, adding `clone: { status }`.
  - With clone on but writes not allowed, return `missing` plus `clone: { status: 'skipped', code: 'WRITE_DISABLED' }`.
  - A recorded directory that exists but is no longer a checkout's top is refused with `DESTINATION_EXISTS`, with no clone attempt.
  - Refused and failed results are `missing` plus `clone`, with every existing field unchanged.
  - With clone off, return exactly today's result.
  - Keep the 8 KiB budget, and add a case for `clone` to the adversarial-metadata test.
- [ ] 2.3 In `lib/operations.mjs`:
  - Add `clone: z.boolean().default(true)` to the `open_repo` schema.
  - Have `execute()` pass `allowWrite` from the selection to `run`.
  - The CLI selection already has `allowWrite: true`.
  - Rewrite the `open_repo` description: it clones a missing workspace repository when writes are allowed, it never clones a mounted repository, and it is no longer described as read-only.
  - `localOnly` stays.
- [ ] 2.4 In `bin/hub.mjs`, add `--no-clone`, valid only for `repos open`, and update its usage line.
- [ ] 2.5 Update the routing skill body (`routingSkill` in `lib/repos.mjs`): for a missing repository, say that `repos open <id>` clones it, then give `repos clone` and `repos locate`. Update the *Missing checkout guidance* test.
- [ ] 2.6 Add `--no-clone` to every existing test that opens an unrecorded or stale repository through the CLI. Start with `test/e2e/repo-context.test.mjs`: *Not checked out here*, *Stale mapping*, and any other `repos open` on a missing repository. Find the rest with `grep -n "'open'" test/e2e/*.mjs`. Update *Not checked out here* to call `open_repo` with `clone: false`, and to assert there is no `clone` field.
- [ ] 2.7 New tests in `test/e2e/repo-context.test.mjs`:
  - *Mention clones and opens*
  - *Stale record replaced by a clone*
  - *Write-enabled server clones* and *Read-only server does not clone*, both over a stdio MCP SDK client
  - *Existing checkout at the default place*
  - *Something else at the default place*
  - *Mounted repository is not cloned*, using the mount fixture helpers from `test/e2e/mounts.test.mjs` with an https upstream; assert git never ran by checking that no directory appears
  - *Plaintext transport is not cloned*
  - *Unreachable upstream*

  Keep *Not offered over HTTP* passing.
- [ ] 2.8 Update the docs:
  - `skills/context-kit/references/repositories.md`: clone on open, `--no-clone`, MCP needs `--allow-write`, mounted repositories need `repos clone`, the refusal and failure codes, the 10-minute timeout, and that a partial directory left by a killed clone must be removed by hand.
  - `skills/context-kit/references/commands.md`: the same, briefly.

## 3. inbox-default

- [ ] 3.1 In `lib/operations.mjs`, make `includeInbox` `z.boolean().optional()` for `get_context`, `search_context`, `browse_hub` and `read_concept`, and update their descriptions. Have `workspace.mjs` and `navigate.mjs` resolve it per hub:
  - omitted: workspace hubs yes, mounts no
  - `true`: all hubs
  - `false`: none
- [ ] 3.2 Add `reviewed: false` to every inbox item in search results, browse entries and directories, and read results. Add nothing to other concepts. `get_context` keeps its separate `inbox` block.
- [ ] 3.3 Make `search` scan every hub's concepts first, then every hub's inbox notes, under the same 50-result and 2 MiB limits.
- [ ] 3.4 In `bin/hub.mjs`, add `--no-inbox` for `context`, `search`, `browse` and `read`; it conflicts with `--inbox`. `maps behaviors --inbox` is unchanged.
- [ ] 3.5 Tests in `test/e2e/navigate.test.mjs` and `test/e2e/workspace.test.mjs`:
  - *Inbox by default*
  - *Inbox requested* (now opting out first)
  - *Mounted inbox stays opt-in*
  - *Notes do not crowd out concepts*
  - *Read curated context* (now with `--no-inbox`)
  - *Captured note comes back in the next read*, through the HTTP server as in `test/e2e/remote.test.mjs`
  - *Explicit inbox request unchanged*

  Update the existing *Inbox requested* test to opt out first.
- [ ] 3.6 Update `skills/context-kit/references/capturing.md` and `navigating.md`: notes come back by default, are marked unreviewed, can be opted out of, and a mount's notes stay opt-in.

## 4. gemini-redirects

- [ ] 4.1 In `edge/cloudflare/src/index.mjs`:
  - Parse each `ALLOWED_REDIRECT_HOSTS` entry as a bare host or `host/prefix/`. An entry with `*`, a scheme, or a prefix not ending in `/` makes the edge answer `EDGE_MISCONFIGURED`.
  - Matching follows design Decision 8: the raw URI is checked for `%2F`, `%5C` and dot segments before parsing. A prefix entry needs `https:`, the default port, the exact host, and a path starting with the prefix plus at least one more character.
  - Extend `DEFAULT_REDIRECT_HOSTS` with the six Google prefixes.
  - Keep the provider cache keyed by the parsed entries.
- [ ] 4.2 Tests in `test/e2e/edge.test.mjs`:
  - *Prefix entry matched exactly*, on an edge started with that variable
  - *Wildcard configuration refused*
  - *Gemini registers its six redirects*, including the consent page
  - *Other Google-hosted pages refused*

  Keep *Unlisted redirect host* passing.
- [ ] 4.3 Update the docs:
  - `skills/context-kit/references/remote.md`: name Gemini alongside ChatGPT and Claude, give the new default and the entry forms, and add a **Gemini** connection section that says the redirect prefixes come from Google's guide and that the six-URI registration is expected. Add a troubleshooting row: `invalid_redirect_uri` from Gemini means the Google prefixes are missing from an override.
  - `edge/cloudflare/wrangler.jsonc` comment.
- [ ] 4.4 Fix the stale docs (gap 5):
  - Replace the last line of `README.md`, which calls the OAuth edge a "future increment", with a plain statement that remote MCP access through the OAuth edge is available (link `remote` help), keeping Tailscale hosting, external service adapters and interactive pages as later. No other README edits; the opening is being redrafted separately.
  - In `docs/next.md`, move remote MCP and phone access from "Later" to done.

## 5. topic-routing

- [ ] 5.1 In `lib/hubs.mjs`, add optional manifest fields `title` and `keywords` with the bounds in *Hub names*. Error messages name the field. `list_hubs` (`lib/workspace.mjs` `listHubs`) reports the fields when declared.
- [ ] 5.2 Add a new `lib/hub-routing.mjs` that renders the `my-hubs` SKILL.md deterministically:
  - workspace hubs only, in id order
  - title (or the id's last segment with hyphens as spaces), then keywords round by round, within 1024 code points, with skipped names reported by hub id
  - body: a YAML table, the `get_context` tool and the launcher `context <hub>` command, `browse_hub` and `search_context`, a note that inbox notes are unreviewed, and the workspace line
  - Agent Skills frontmatter keys only
- [ ] 5.3 In `lib/repos.mjs` `generatedSkills`, also render `my-hubs` when the workspace has a hub, and remove it when it has none. Extend `isRoutingName`, or add a check for generated names, so stale-skill removal covers it. `skippedNames` includes it. `list_addons` reports it as generated. Make the `sync_repos` description and the `repos sync` help say it rebuilds both skills.
- [ ] 5.4 Tests:
  - `test/e2e/agents.test.mjs`: *Install the topic skill*, *Topic names reach the description* (frontmatter rules for both agents) and *Too many topic names*
  - `test/e2e/workspace.test.mjs` or `navigate.test.mjs`: *Hub with a title and keywords* and *Invalid hub names*

  Check that `Harness discovery checks` still finds `my-repos`.
- [ ] 5.5 Update `docs/format.md` (the optional manifest fields) and the help topics `knowledge.md` and `addons-and-install.md` (the `my-hubs` skill).

## 6. Before archive

- [ ] 6.1 `openspec validate mention-anywhere --strict` and `node bin/hub.mjs specs archive --rehearse` are clean.
- [ ] 6.2 `reconcile-change` against the merged slices.
- [ ] 6.3 An independent output review of each slice: security for 1, 2 and 4, graded against the trust model in design.md.
- [ ] 6.4 Live check (owner, after slice 4 deploys): connect the Gemini app to a deployed edge, record the `wrangler tail` registration and the redirect URIs actually sent, and adjust the defaults if they differ from Google's guide.
