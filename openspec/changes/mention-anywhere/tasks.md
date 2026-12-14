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

- [x] 1.1 In `lib/repos.mjs`, add `hardenedClone(repository, destination, { explicit, local, auto })`. Its environment is `gitEnvironment({ keepConfig: true })` with:
  - `GIT_ALLOW_PROTOCOL` always set, overwriting any inherited value (`gitEnvironment()` passes one through today), to `https:ssh`, plus `:file` when `local` (a workspace local or `file:` upstream), plus `:http:git` when `explicit`. This is the enforcement: per-protocol config such as `protocol.ext.allow=always` beats `protocol.allow`, but not this variable.
  - Defence-in-depth `-c` flags: `protocol.allow=never`, then `protocol.https.allow=always` and `protocol.ssh.allow=always`, plus `protocol.file.allow=always` when `local`, plus `protocol.http.allow=always` and `protocol.git.allow=always` when `explicit`.
  - Then `-c core.hooksPath=<null device>` (`/dev/null`, or `NUL` on Windows; check which one git for Windows accepts) and `-c submodule.recurse=false`.
  - Then `clone --quiet --no-recurse-submodules -- <upstream> <destination>`.
  - When `auto` (clone on open): `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `-c credential.interactive=false`, and stdin closed. Set `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` only when none of `GIT_SSH_COMMAND`, `GIT_SSH` and `git config core.sshCommand` is set (`GIT_SSH_COMMAND` would otherwise replace a user's `GIT_SSH` wrapper such as plink). An explicit clone keeps today's prompting.
- [x] 1.2 Route `cloneRepository`, and through it `setupRepositories`, through `hardenedClone` with `explicit: true` and `local` derived from the upstream kind: true for a local path or `file:` upstream registered by a workspace hub, false otherwise (the existing local-clone test near `repos.test.mjs:207` depends on it). Keep `DESTINATION_EXISTS`, `CLONE_FAILED` and the `cloneFailure` categories. On failure, remove a destination this call created.
- [x] 1.3 Add these tests to `test/e2e/repos.test.mjs`, configuring git through `GIT_CONFIG_GLOBAL` in the test environment:
  - *No hook runs during a clone*: `repos clone` and `repos setup --clone`, each with a global `init.templateDir` `post-checkout` hook and a global `core.hooksPath` hook writing markers.
  - *A rewrite to ext is refused*: `protocol.ext.allow=always` plus an `insteadOf` to `ext::`, and `protocol.foo.allow=always` plus an `insteadOf` to `foo::` with a `git-remote-foo` written by `fakeCli` on `PATH`, each with a marker. Also set an inherited `GIT_ALLOW_PROTOCOL=ext:foo:https` in the caller's environment, to prove it is overwritten.
  - *A rewrite to a local path is refused*
  - *Explicit clone keeps plaintext transports*
  - *Command-like resources never register*: `validate`, then `repos open` gives `UNKNOWN_REPOSITORY`, with a marker.

  Rewrite the existing *Clone and record* test (`repos.test.mjs:1478`): it relies on an https→`file://` `insteadOf` plus `protocol.file.allow=always`, which *A rewrite to a local path is refused* now forbids. Keep what it proves (the user's config file applies; an inherited `GIT_DIR`, `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG` are ignored; `GIT_CONFIG_COUNT` applies like the global file but can't undo the `-c` pins), but register a workspace `file:///…/nowhere.git` upstream and rewrite that to the bare repository, so `:file` is allowed.
- [x] 1.4 In the help topic `skills/context-kit/references/repositories.md`, document that clones are hardened and that an `insteadOf` rewrite to a transport that isn't allowed fails, including an https upstream pointed at a local mirror, which no longer clones even with an explicit `repos clone`. Say the same in the release notes: it changes explicit clones, not only clone on open. The release notes are written when the release is cut, so task 5.5 carries that note.

## 2. clone-on-open (depends on hardened-clone)

- [x] 2.1 In `lib/repos.mjs`, add `acquireCheckout(root, repository, { auto: true })`. It returns `{ status: 'cloned'|'recorded'|'refused'|'failed', code?, reason?, path? }`:
  - Refuse a mounted repository (`CLONE_REFUSED`, reason `mounted`).
  - Refuse a transport outside https, ssh, `git+ssh` and scp-like, unless it is a workspace local or `file:` path (`CLONE_REFUSED`, reason `transport`).
  - Refuse a name that is not one safe path segment: no `.` or `..`, no separator or control character, no leading `-` or `.` (`CLONE_REFUSED`, reason `destination`).
  - When the default destination exists: adopt it if it is a checkout's top with a matching remote and `HEAD^{commit}` resolves (use `sealedGit`, exported from `lib/repo-context.mjs` or moved to a shared module); otherwise refuse with `DESTINATION_EXISTS`.
  - Otherwise create the destination with an exclusive `mkdir`, then clone with `hardenedClone`. On failure, remove the directory and return `CLONE_FAILED` with its category.
  - Record the checkout and refresh the generated skills only after success.
- [x] 2.2 In `lib/repo-context.mjs` `openRepository(..., { clone })`, decide whether to clone:
  - It clones only when there is no record, or the recorded directory is gone.
  - With clone on, call `acquireCheckout`, then open the located checkout, adding `clone: { status }`.
  - A recorded directory that exists but is no longer a checkout's top is refused with `DESTINATION_EXISTS`, with no clone attempt.
  - Refused and failed results are `missing` plus `clone`, with every existing field unchanged.
  - With clone off, return exactly today's result.
  - Keep the 8 KiB budget, and add a case for `clone` to the adversarial-metadata test.
  - Add a code comment that `execute()` can run open a second time when a mount pin moves, which adopts and never clones twice.
- [x] 2.3 In `lib/operations.mjs`, the CLI path passes `clone` from `--no-clone`. MCP `open_repo` in this slice passes `clone: false` and doesn't change; slice `clone-on-open-mcp` adds the argument.
- [x] 2.4 In `bin/hub.mjs`, add `--no-clone`, valid only for `repos open`, and update its usage line.
- [x] 2.5 Update the routing skill body (`routingSkill` in `lib/repos.mjs`): for a missing repository, say that `repos open <id>` clones it, then give `repos clone` and `repos locate`. Update the *Missing checkout guidance* test.
- [x] 2.6 Update the existing tests that would otherwise attempt a network clone or see a new `clone` field. Each one gets `--no-clone`, or asserts the new field where the test is about mounts:
  - `test/e2e/repo-context.test.mjs`: *Not checked out here* (CLI `--no-clone`; the MCP call there still matches, since MCP doesn't clone in this slice), *Stale mapping*, and any other `repos open` of a missing repository (`grep -n "'open'" test/e2e/repo-context.test.mjs`).
  - `test/e2e/repos.test.mjs`:
    - around line 1716, *repos open through an alternate id …*: a mounted repository, so the result gains `clone` `{status: refused, code: CLONE_REFUSED, reason: mounted}`. Assert it, or pass `--no-clone`.
    - the `opened` helpers at about lines 1775 (*every kind of workspace name beats a mount …*), 1860 (*every name in the triggers …*) and 1896 (*names match after Unicode normalization …*)
    - line 1998 (*mounted repositories with the largest allowed names …*)
    - line 2036 (*workspace-only names distinct before NFKC …*)

    Each of those opens an unrecorded `https://github.com/example/…` repository, so pass `--no-clone`.
  - Grep every suite once more for `'repos', 'open'` and `open_repo` before finishing.
- [x] 2.7 New tests in `test/e2e/repo-context.test.mjs`:
  - *Mention clones and opens*, with a global `core.hooksPath` marker
  - *Stale record replaced by a clone*
  - *Existing checkout at the default place*
  - *Something else at the default place*
  - *Recording fails, then adoption*: `posixOnly`, making `.state` read-only. List it in docs/testing.md.
  - *Mounted repository is not cloned*, using the mount fixture helpers from `test/e2e/mounts.test.mjs` with an https upstream
  - *Plaintext transport is not cloned*
  - *Unsafe destination name*
  - *Unreachable upstream*

  For the two "git is never invoked" scenarios, put a logging `git` shim made with `fakeCli` first on the test's `PATH`. It appends its arguments to a log, then runs the real git. Assert that no `clone` was logged. The shim is test harness only.
- [x] 2.8 Update the docs:
  - `skills/context-kit/references/repositories.md`: clone on open, `--no-clone`, mounted repositories need `repos clone`, the refusal and failure codes, the 10-minute timeout, no prompts, and that a partial directory left by a killed clone must be removed by hand.
  - `skills/context-kit/references/commands.md`: the same, briefly.

## 2b. clone-on-open-mcp (depends on clone-on-open)

- [x] 2b.1 In `lib/operations.mjs`:
  - Add `clone: z.boolean().default(true)` to the `open_repo` schema.
  - Have `execute()` pass `allowWrite` from the selection to `run`. (`execute` already hands `run` the whole selection, so `run` reads `s.allowWrite`.)
  - Replace the `selection.noClone` plumbing: `repos open --no-clone` in `bin/hub.mjs` passes `clone: false`, the same argument MCP takes.
  - Rewrite the `open_repo` description: it clones a missing workspace repository when writes are allowed, never a mounted one, and is no longer described as read-only.
  - `localOnly` stays. Add `writesWhenAllowed`, so `lib/mcp/server.mjs` reports `readOnlyHint: false` for `open_repo` on a server started with `--allow-write` (it may write there) and true on a read-only one.
- [x] 2b.2 In `openRepository`, with clone on but writes not allowed, return `missing` plus `clone: { status: 'skipped', code: 'WRITE_DISABLED' }`, writing nothing.
- [x] 2b.3 Update existing tests that compare CLI and MCP opens of a missing repository to pass `clone: false` to `open_repo` (*Not checked out here*, and any others the grep in 2.6 found).
- [x] 2b.4 Tests, over a stdio MCP SDK client: *Write-enabled server clones*, *Read-only server does not clone* and *Clone off over MCP*. Keep *Not offered over HTTP* passing.
- [x] 2b.5 Docs: `repositories.md` says MCP clones only with `--allow-write`, and so do `commands.md` and the generated routing skill (`lib/repos.mjs`), which no longer says `open_repo` doesn't clone.
- [x] 2b.6 Remotely added repositories (design Decision 3b): `addRepository` writes `generated.via: remote` over HTTP; `cloneRefusal` (`lib/repos.mjs`) refuses a stamped workspace repository with `CLONE_REFUSED`, reason `unreviewed`, before git; the routing skill's line says it was added remotely and to ask the person; `repos clone` still clones it and removing the line makes opening clone it. Docs: `remote.md` (`--allow-write` also lets remote clients register repositories, which aren't auto-cloned until reviewed) and `repositories.md`. Tests: *Remote registration is not cloned on open* and *Review makes it clonable*, through the real HTTP server.
- [x] 2b.7 Review follow-ups: `openRepository` answers the git-free refusals (mounted, unreviewed, transport, destination) before `WRITE_DISABLED`; `open_repo`'s `openWorldHint` is true on a write-enabled server; `execute()` keeps the "cloned first" detail when it re-runs an open (test drives a real re-run); design Decision 2 and `repositories.md` wording corrected; the mounted line of the routing skill says to ask the person before cloning.
- [x] 2b.8 Round-2 review: `add_repo` refuses a title, alias or description with a line break, control, format or surrogate character (names also a backtick) at the schema and in `addRepository`, and an alias or title any repository already answers to (id, title, alias, upstream name); `registry()` puts every workspace title, alias and keyword on one line. Spec: requirement *Repository names are one line* (repository-registry). Tests over the real HTTP server and a hand-edited concept. 6.3 is left unticked: an approving review ticks it.
- [x] 2b.9 Round-3 review: `addRepository` checks collisions and the upstream against workspace and mounted repositories (`registryHubs`), by `nameKey`; a title holds no square bracket (and the index line escapes them); a name needs a letter, number or symbol; the routing skill sets every repository label as code. Test with a fixture mount over the real HTTP server.

## 3. inbox-default

- [x] 3.0 In `lib/workspace.mjs`, when `includeInbox` is omitted, catch a workspace hub's `INVALID_INBOX` or `PATH_ESCAPE` from `notePaths` and skip that inbox with a warning naming the hub. With `includeInbox: true` the error stays. `validate` and `capture` are unchanged.
- [x] 3.1 In `lib/operations.mjs`, make `includeInbox` `z.boolean().optional()` for `get_context`, `search_context`, `browse_hub` and `read_concept`, and update their descriptions. Have `workspace.mjs` and `navigate.mjs` resolve it per hub:
  - omitted: workspace hubs yes, mounts no
  - `true`: all hubs
  - `false`: none
- [x] 3.2 Add `reviewed: false` to every inbox item in search results, browse entries and directories, and read results. Add nothing to other concepts. `get_context` keeps its separate `inbox` block.
- [x] 3.2b In `get_context`, when `includeInbox` is omitted:
  - bound the inbox block to 16 KiB of note content, newest first, at most 20 notes, whole notes only
  - add `next` naming `browse_hub` on `inbox` when truncated
  - give each note `generatedBy` and `capturedAt` from its frontmatter's `generated`, or null

  `includeInbox: true` keeps the `MAX_OUTPUT` bound and also adds the two fields.
- [x] 3.3 Make `search` scan every hub's concepts first, then every hub's inbox notes, under the same 50-result and 2 MiB limits.
- [x] 3.4 In `bin/hub.mjs`, add `--no-inbox` for `context`, `search`, `browse` and `read`; it conflicts with `--inbox`. `maps behaviors --inbox` is unchanged.
- [x] 3.5 Tests in `test/e2e/navigate.test.mjs`, `test/e2e/workspace.test.mjs` and `test/e2e/mcp.test.mjs`:
  - `test/e2e/mcp.test.mjs:111-114` (*CLI and MCP return equivalent context …*) compares MCP `includeInbox: false` with the CLI without `--inbox`. Make it compare `false` with `--no-inbox`, `true` with `--inbox`, and omitted with no flag.
  - *Malformed inbox does not break default reads*
  - *Default inbox budget*
  - *Inbox by default*
  - *Inbox requested* (now opting out first)
  - *Mounted inbox stays opt-in*
  - *Notes do not crowd out concepts*
  - *Read curated context* (now with `--no-inbox`)
  - *Captured note comes back in the next read*, through the HTTP server as in `test/e2e/remote.test.mjs`
  - *Explicit inbox request unchanged*

  Update the existing *Inbox requested* test to opt out first.
- [x] 3.6 Update `skills/context-kit/references/capturing.md` and `navigating.md`: notes come back by default, are marked unreviewed, can be opted out of, and a mount's notes stay opt-in.

## 4. gemini-redirects

- [x] 4.1 In `edge/cloudflare/src/index.mjs`:
  - Parse each `ALLOWED_REDIRECT_HOSTS` entry as a bare host or `host/prefix/`. An entry with `*`, a scheme, or a prefix not ending in `/` makes the edge answer `EDGE_MISCONFIGURED`.
  - Match a prefix entry per design Decision 8: `https:`, no username or password, default port, parsed hostname exactly the host, parsed pathname exactly `/prefix/<segment>` with `<segment>` 1–200 characters of `[A-Za-z0-9_-]`, empty search and hash, and the raw URI exactly `https://` plus the host (any case) plus that pathname. That catches `\`, `..`, `.` segments, `%2e` in the host, `:443` and `https:host` forms, which WHATWG parsing rewrites.
  - Extend `DEFAULT_REDIRECT_HOSTS` with the six Google prefixes.
  - Keep the provider cache keyed by the parsed entries.
  - Never set `clientIdMetadataDocumentEnabled`.
- [x] 4.2 Tests in `test/e2e/edge.test.mjs`:
  - *Prefix entry matched exactly*: every listed URI, on an edge started with that variable
  - *Wildcard configuration refused*
  - *Gemini registers its six redirects*, including the consent page
  - *Other Google-hosted pages refused*: also assert the authorization server metadata doesn't advertise Client ID Metadata Documents, and that `/authorize` with an `https://` URL as `client_id` is refused

  Keep *Unlisted redirect host* passing.
- [x] 4.3 Update the docs:
  - `skills/context-kit/references/remote.md`: name Gemini alongside ChatGPT and Claude, give the new default and the entry forms, and add a **Gemini** connection section that says the redirect prefixes come from Google's guide and that the six-URI registration is expected. Add a troubleshooting row: `invalid_redirect_uri` from Gemini means the Google prefixes are missing from an override.
  - `edge/cloudflare/wrangler.jsonc` comment.
- [x] 4.4 Fix the stale docs (gap 5):
  - `README.md`: replace everything between `# Context Kit` and `## Start here` with the redrafted opening, delete the closing paragraph that calls the OAuth edge a "future increment" (the remote section covers remote access), and name Gemini alongside ChatGPT and Claude where it describes reaching a workspace from a hosted client.
  - In `docs/next.md`, move remote MCP and phone access from "Later" to done, keeping Tailscale hosting, interactive pages and external service adapters as later.

## 5. topic-routing

- [x] 5.1 In `lib/hubs.mjs`, add optional manifest fields `title` and `keywords` with the bounds in *Hub names*. Error messages name the field. `list_hubs` (`lib/workspace.mjs` `listHubs`) reports the fields when declared.
- [x] 5.2 Add a new `lib/hub-routing.mjs` that renders the `my-hubs` SKILL.md deterministically:
  - workspace hubs only, in id order
  - title (or the id's last segment with hyphens as spaces), then keywords round by round, within 1024 code points, with skipped names reported by hub id
  - body: a YAML table, the `get_context` tool and the launcher `context <hub>` command, `browse_hub` and `search_context`, a note that inbox notes are unreviewed, and the workspace line
  - Agent Skills frontmatter keys only
- [x] 5.3 In `lib/repos.mjs` `generatedSkills`, also render `my-hubs` when the workspace has a hub, and remove it when it has none. Add `isGeneratedName` (routing names plus `my-hubs`) and `generatedSkillNames(listing, hubs)`, and use them at every call site:
  - stale-skill removal in `generatedSkills`
  - `lib/install.mjs:1596`, the check whether another workspace owns an installed skill
  - `lib/install.mjs:1770`
  - `lib/operations.mjs:123` (`list_addons` generated names)
  - `lib/operations.mjs:195` (`setup_repos` next step)

  `skippedNames` includes `my-hubs`. Make the `sync_repos` description and the `repos sync` help say it rebuilds both skills.
- [x] 5.4 Tests:
  - `test/e2e/agents.test.mjs`: *Install the topic skill*, *Topic names reach the description* (frontmatter rules for both agents) and *Too many topic names*
  - `test/e2e/workspace.test.mjs` or `navigate.test.mjs`: *Hub with a title and keywords* and *Invalid hub names*

  Check that `Harness discovery checks` still finds `my-repos`.
- [x] 5.5 Update `docs/format.md` (the optional manifest fields, their character rule, and that cores older than this release reject a `hub.json` using them, so a teammate on an older core can't fetch such a mount: upgrade the core before adding them to a shared hub), the release notes for the release that ships this (`docs/release.md` flow), which also say that `repos clone` and `repos setup` now run a hardened clone: an `insteadOf` rewrite to a transport that isn't allowed fails, including an https upstream pointed at a local mirror, so this changes explicit clones, not only clone on open (task 1.4), and the help topics `knowledge.md` and `addons-and-install.md` (the `my-hubs` skill).

## 6. Before archive

- [x] 6.1 `openspec validate mention-anywhere --strict` and `node bin/hub.mjs specs archive --rehearse` are clean.
- [x] 6.2 `reconcile-change` against the merged slices.
- [ ] 6.3 An independent output review of each slice: security for hardened-clone, clone-on-open, clone-on-open-mcp and gemini-redirects, graded against the trust model in design.md.
- [ ] 6.4 Live check (owner, after gemini-redirects deploys): connect the Gemini app to a deployed edge, record the `wrangler tail` registration and the redirect URIs actually sent, and confirm the one-segment rule holds; widen it there (never to a wildcard) if Gemini sends more.
