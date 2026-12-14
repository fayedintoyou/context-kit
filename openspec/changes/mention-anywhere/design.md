# Design

## Context

The idea behind this change, in substance: projects and topics have no fixed location.
Mentioning one from any directory, on any machine or chat app, reaches the same
person-owned context. The registry, the per-machine checkout overlay
(`.state/checkouts.json`), `repos open`, the remote edge and capture all exist already.
This change closes the five gaps the proposal lists. Every decision below is graded
against the kit's trust model:

- The workspace's own hubs are trusted: the person wrote them.
- Mounted hubs are someone else's repository, pinned but less trusted. Their names
  already pass bounds and unsafe-character checks, and they may not register `file:`
  upstreams.
- Remote MCP clients are admitted by the edge's OAuth flow and see only what the origin
  offers. Local-only tools never run over HTTP.

## Goals / Non-Goals

**Goals**

- Mentioning a registered repository in a new session clones it, records it and opens it
  in one call, without weakening transport or git hardening.
- A note captured anywhere comes back in the next read, marked unreviewed.
- Gemini's consumer app can register with the edge, through exact matching only.
- Mentioning a topic hub leads a coding agent to read it.

**Non-Goals**

- Cloning from `context_pack`, which keeps `CHECKOUT_MISSING`, or over HTTP.
- Auto-cloning repositories registered by mounted hubs (see Decision 3).
- Machine-specific clone directories. The default stays the existing `repos clone` rule.
- Routing mounted hubs or sharding the hub skill.
- Gemini Enterprise and Gemini Team. Their connector uses a fixed
  `https://vertexaisearch.cloud.google.com/oauth-redirect` with a manually entered client
  ID and secret, and doesn't support secretless PKCE clients
  ([docs](https://docs.cloud.google.com/gemini-enterprise/client/team/admin/custom-mcp-server)).

## Decisions

### 1. Clone on open: the CLI clones by default, `--no-clone` opts out

`repos open <repo>` is what the routing skill tells agents to run, and an agent at a
terminal could run `repos clone` anyway. An extra round trip only adds a stop the person
has to answer. Opening therefore clones when all of these hold:

- the repository has no recorded checkout, or its recorded directory no longer exists
  (a stale record);
- it comes from a workspace hub;
- its upstream is cloneable automatically (Decision 4);
- the default destination is free.

A recorded directory that still exists but is no longer a checkout's top is left alone,
since something is there and it isn't ours to replace. That case stays `missing` with no
clone attempt and `clone.status: "refused"`, code `DESTINATION_EXISTS`.

`--no-clone` gives exactly today's result: no `clone` field, and nothing written.

### 2. MCP `open_repo`: `clone` (default true), effective only with `--allow-write`

`open_repo` stays a read operation in the operations table, so it is still listed on a
read-only stdio server, and stays `localOnly`, so HTTP never offers it. That is
unchanged and tested.

A clone writes: a directory under home, `.state/checkouts.json`, and a refresh of the generated skills in the agents' skill folders (`add_repo` already refreshes them over MCP and HTTP, as the CLI's `sync_repos` and `clone_repo` do; the security review in 6.3 grades this). The server's write
permission is the person's existing, deliberate opt-in for MCP writes. So:

- `clone` true on a server started with `--allow-write`: open clones under the same
  rules as the CLI.
- `clone` true on a read-only server: `missing` with
  `clone: { status: "skipped", code: "WRITE_DISABLED" }` and the usual `next`. The agent
  can run the CLI `repos open`, which clones, and the routing skill says so.
  A refusal that needs no git and no write (Decisions 3 and 3b, the transport and the
  name) is answered first, so the agent hears the real reason instead of
  `WRITE_DISABLED`.
- `clone` false: exactly today's result.

`execute()` passes `selection.allowWrite` to the run function. This is its own slice (`clone-on-open-mcp`), after the CLI slice, so each one stays small. No new operation flag is
needed: the gate is per call, inside `open_repo`.

The tool's `readOnlyHint` annotation follows what it can do: false on a server started with
`--allow-write`, true on a read-only one, where it never writes. `openWorldHint` follows too: a
clone contacts the upstream, so it is true on a server that may write. The table entry stays a read
(`writesWhenAllowed`), so a read-only server still lists it.

### 3. Mounted repositories are never auto-cloned

A mounted hub can register any https or ssh upstream under names that reach the routing
skill. Cloning on mention would let someone else's hub make this machine contact a host
of their choosing and write under home, merely because a name came up. Opening such a
repository therefore returns `missing` with `clone.status: "refused"`, code
`CLONE_REFUSED`, reason `mounted`. `repos clone <id>` still works: the person runs that
command deliberately, exactly as today. A per-mount opt-in, such as `"clone": true` on a
mount declaration, is possible later and is out of scope here.

### 3b. Repositories a remote client registered are not auto-cloned until reviewed

An HTTP server started with `--allow-write` (for remote note capture) also offers `add_repo`. A
remote client, or one steered by a prompt injected into it, could then register a workspace-hub
repository with any upstream, and a local open would clone it on the next mention and hand the
agent its `AGENTS.md` as instructions. `add_repo` stays (the owner registers repositories from
the phone), but over HTTP it writes `generated.via: remote` into the concept it creates, next to
the existing `generated.by` and `at`. A repository whose concept says so is refused for
automatic cloning: `CLONE_REFUSED`, reason `unreviewed`, before any git. `repos clone <id>` still
clones it, because the person types it. Removing the line is the review, and from then on an open
clones it. The routing skill names it as added remotely and says to ask the person first. Stdio
writes carry no stamp: that client is on the person's machine.

### 4. Which upstreams clone automatically, and how git runs

The registry has already settled what an upstream is:

- `normalizeUpstream` accepts only `https?://`, `ssh://`, `git+ssh://`, `git://`,
  `file://`, scp-like, and absolute local paths.
- `cleanUpstream` strips userinfo. So `ext::…`, or anything starting with `-`, never
  becomes a registered repository: `validate` reports it, and opening it by name is
  `UNKNOWN_REPOSITORY`.

On top of that:

- **Automatic transports**: `https://`, `ssh://`, `git+ssh://` and scp-like. A workspace
  hub's absolute local path or `file://` is also allowed, because explicit `repos clone`
  already clones those for workspace hubs, and mounts can't register them. `http://` and
  `git://` are unauthenticated plaintext, so they are refused for auto-clone with code
  `CLONE_REFUSED`, reason `transport`. Explicit `repos clone` keeps cloning them.
- **One hardened invocation** (`hardenedClone` in `lib/repos.mjs`), used by `repos clone`,
  `repos setup` and open. The transport rule is enforced with `GIT_ALLOW_PROTOCOL` in the
  clone's environment:
  - It is always set, overwriting any inherited value. `gitEnvironment()` passes an
    inherited one through today, so `hardenedClone` replaces it explicitly.
  - Its value is `https:ssh`, plus `:file` for a workspace hub's local or `file:` upstream,
    plus `:http:git` for an explicit `repos clone` or `repos setup` only.

  ```
  GIT_ALLOW_PROTOCOL=https:ssh[:file][:http:git] \
  git -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always
      [-c protocol.file.allow=always] [-c protocol.http.allow=always -c protocol.git.allow=always]
      -c core.hooksPath=<null device> -c submodule.recurse=false
      clone --quiet --no-recurse-submodules -- <upstream> <destination>
  ```

  Per-protocol configuration (`protocol.<name>.allow`) takes precedence over
  `protocol.allow` wherever it is set, user config included. So the `-c` flags alone
  don't refuse `ext` when a user's global config says `protocol.ext.allow=always`. The
  plan reviewer reproduced this: an `insteadOf` rewrite to `ext::sh -c …` ran its command
  under the first draft's flags. When `GIT_ALLOW_PROTOCOL` is set, git allows only the
  protocols it lists and ignores every `protocol.*.allow` setting. That refuses:
  - `ext` and `fd`
  - any custom `foo::` remote helper, even with `protocol.foo.allow=always`
  - an `insteadOf` rewrite from https to a local path, unless `file` is listed

  The `-c` flags stay as defence in depth.

  The environment is otherwise `gitEnvironment({ keepConfig: true })`, the existing rule
  for git that contacts a remote. It keeps the user's credential helpers, `insteadOf` and
  SSH settings. With hooks off, neither a template `post-checkout` nor a global
  `core.hooksPath` runs during the clone. `sealedGit` can't do the clone, because it
  seals out the user's config, which credentials need.

  An `insteadOf` rewrite to a transport the variable doesn't list makes the clone fail
  with `CLONE_FAILED`, reason `git failed`, rather than quietly use that transport. The
  docs say so.
- **No prompts during clone on open.** Clone on open sets:
  - `GIT_TERMINAL_PROMPT=0`
  - `GCM_INTERACTIVE=never`, which stops Git Credential Manager's dialogs
  - `-c credential.interactive=false` (git 2.46 and later; older versions ignore it)
  - stdin closed

  ssh can still open `/dev/tty` for a passphrase or a host-key question. The
  implementation sets `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` only when neither
  `GIT_SSH_COMMAND`, `GIT_SSH` nor `core.sshCommand` is set, so a user's own SSH command is never
  replaced. That case is documented as the user's responsibility. An explicit
  `repos clone`, run by a person, keeps today's prompting: changing it would break
  password-prompt users and isn't needed for safety.

### 5. Default destination, adoption, failure, and no partial state

- **Destination**: `join(HOME, repository.name)`, the existing `repos clone` default.
  For auto-clone, `name` must be one safe path segment: not `.` or `..`, no separator or
  control character, no leading `-` or `.`. Otherwise the result is refused with reason
  `destination`.
- **Adoption**: if the destination exists, the result depends on what it holds:
  - a git checkout's top whose remotes include the upstream and whose `HEAD^{commit}`
    resolves (read with `sealedGit`, so a hostile `.git/config` there runs nothing):
    open records it (`clone.status: "recorded"`). This checks one deterministic path,
    so open still never searches.
  - anything else: refused with code `DESTINATION_EXISTS`, and nothing is written.
- **Claiming the destination**: `mkdir` (not recursive; the parent is home) creates
  `destination` exclusively. Losing that race becomes the existing-destination case.
  Git then clones into the empty directory.
- **Failure**: open removes the directory it created, which it owns because the `mkdir`
  was exclusive, and returns `missing` with `clone: { status: "failed", code:
  "CLONE_FAILED", reason }`. The reason uses the existing `cloneFailure` categories:
  `network error`, `authentication failed`, `not found`, `git failed`. The result never
  includes git's stderr.
- **A process killed mid-clone** can leave a partial directory. On the next open it
  fails the adoption check (no resolvable HEAD, or not the top), so the result is refused
  with `DESTINATION_EXISTS` and the person removes it. The docs state this.
- **Recording**: open records only after a successful clone. If recording fails (for
  example, `.state` isn't writable), the clone stays and open fails with the write error.
  The next open adopts the clone with `clone.status: "recorded"`. Scenario: *Recording
  fails, then adoption*.
- **A destination name that isn't one safe segment**, such as an upstream path ending in
  `/..`, is refused before anything is created. Scenario: *Unsafe destination name*.
- **Two opens at once**: one clones; the other sees the destination exists and returns
  refused `DESTINATION_EXISTS` while the clone is incomplete. This is acceptable. No lock
  is added.

### 6. Result shape: one optional `clone` field

A `located` result after a clone or adoption is the normal located result plus
`clone: { status: "cloned" | "recorded" }`. The result path is the new checkout.

A `missing` result keeps every existing field:

- `status`, `repository`, `resolution`, `reason`, `next` (the same two commands)
- `instructions: []`, `tree: null`

It adds `clone: { status: "skipped" | "refused" | "failed", code, reason? }`.

`reason` (top level) keeps today's text. The field is small and fixed, so it counts
toward the 8 KiB budget like the others.

The clone timeout stays 10 minutes, as in `repos clone`. MCP clients may time out
first. The docs say so and point to the CLI for large repositories.

`open_repo` stays a read in the operations table, and `execute()` runs a read a second
time when a mount's pin moved during it. A clone that completed in the first run is then
adopted (`recorded`) by the second, never cloned twice. A mounted repository is refused
in both runs. This is harmless, and the code comment says so.

### 7. Inbox: three states, workspace hubs by default

`includeInbox` becomes optional, with no default in the schema:

| value | workspace hubs' inbox | mounted hubs' inbox |
|---|---|---|
| omitted (new default) | included | excluded |
| `true` (as today) | included | included |
| `false` | excluded | excluded |

The CLI matches: no flag means omitted, `--inbox` means true, and `--no-inbox` means
false. `maps behaviors --inbox` is unchanged.

A mounted inbox is someone else's unreviewed notes. Feeding it into every read by default
would put the least-trusted text in front of the agent unasked.

**A malformed workspace inbox doesn't break default reads.** Today `notePaths` throws
`INVALID_INBOX` for any entry that isn't a note, such as a Finder `.DS_Store`, or
`PATH_ESCAPE` for a symlinked inbox, and only mounts catch it. With the inbox included by
default, either would fail every `search_context` and that hub's `get_context`. So:

- With `includeInbox` omitted, a stray entry that isn't a note (a Finder `.DS_Store`) is
  left out with a warning naming it, and the valid notes are kept, since the owner's Mac
  creates one whenever the inbox is opened in Finder. An inbox that can't be read as a
  directory (a symlink, or one that escapes the hub) is skipped whole, with a warning
  naming the hub and the problem. Browse names a stray entry only when it lists the hub
  root or the inbox.
- With `includeInbox: true`, the hard error stays, as today.
- `validate` still fails on it.
- `capture_note` still refuses a symlinked inbox.

**A smaller budget when the inbox wasn't asked for.** The default read happens on every
`get_context`, including over the internet-facing edge, and a note can be 64 KiB. With
`includeInbox` omitted, the `inbox` block is bounded to 16 KiB of note content:

- newest first, at most 20 notes
- a note that doesn't fit whole is never cut and never hides an older note: a stub
  (`path`, `ref`, `okf`, `generatedBy`, `capturedAt`, `bytes`, `omitted`) takes its place,
  and `read_concept` on its `ref` reads it
- `total`, `truncated`, and `next` naming `browse_hub` on `inbox` so the agent can
  reach the rest

Each note carries `generatedBy` and `capturedAt` from its frontmatter's `generated`, so
the agent can see who wrote it and when. With `includeInbox: true`, the budget stays
today's 128 KiB `MAX_OUTPUT`. Search results are bounded per match already: a 240-byte
snippet, 50 results.

**Marking.** Inbox items already carry `inbox: true`, and `get_context` already returns
them in a separate `inbox: { status: "unreviewed", … }`. Every inbox item in search,
browse and read now also carries `reviewed: false`. The field is absent on other
concepts, so their results don't grow.

**Ordering and budgets**:

- `get_context` keeps curated documents first, then the separate inbox block, bounded at
  20 notes and 16 KiB when `includeInbox` is omitted, or `MAX_OUTPUT` when it is true.
- `search_context` scans every hub's concepts first, then the inbox notes in a second
  pass. Inbox matches can therefore never push a concept match out of the 50 results or
  the 2 MiB scan budget. This replaces the current per-hub order, where notes came at the
  end of each hub.
- `browse_hub` lists the inbox directory and its notes with the same paging.
- `read_concept` reads a workspace inbox note without the flag.

**Risk.** A note captured by a chat app now reaches every read. Today's protections hold:
reads never authorize instructions (`AGENTS.md`), capture is written only by clients the
person allowed to write, and every note is marked `reviewed: false`.

### 8. Gemini redirect URIs: exact hosts plus path prefixes, from Google's docs

Google's OAuth 2.1 guide for the Connected apps platform names the Gemini app as the
OAuth client of an MCP server. It says:

> Allowlist the following URLs for the OAuth setup:
> `https://oauth-redirect.googleusercontent.com/r/*`,
> `https://oauth-redirect-sandbox.googleusercontent.com/r/*`,
> `https://oauth-redirect-test.googleusercontent.com/r/*`, and the same three hosts with
> `/a/*`.

The same guide says the Gemini app "currently requires a dedicated registration_endpoint"
(it uses dynamic client registration), requires PKCE (`S256`), and discovers
`/.well-known/oauth-authorization-server` first. Source:
https://developers.google.com/connected-apps/mcp/oauth, read 2026-12-13, no date on the
page. Google's account linking guide agrees on the prod and sandbox hosts with `/r/<id>`:
https://developers.google.com/identity/account-linking/oauth-linking. A user report says
the app registers all six URIs in one registration request:
https://github.com/danielealbano/android-remote-control-mcp/issues/235. The edge already
supports DCR, PKCE S256 and that metadata.

The hosts are shared `googleusercontent.com` names, so the rule is exact on everything
Google documents:

- The allowlist accepts two entry forms. A bare `host` keeps today's meaning: the URI's
  hostname equals it.
- A `host/prefix/` entry matches only when all of these hold:
  - the scheme is `https:`, with no userinfo and the default port;
  - the parsed hostname equals `host` exactly, so a trailing-dot `host.` or a subdomain
    fails, while an uppercase host matches because the parser lowercases it;
  - the parsed pathname is exactly `/prefix/<segment>`, where `<segment>` is 1–200
    characters of `[A-Za-z0-9_-]`;
  - there is no query or fragment.
- The raw URI string must be exactly `https://`, the host (in any case) and that same
  pathname. The WHATWG parser rewrites `\` to `/`, resolves `..`, `%2e%2e` and `.`
  segments, decodes `%2e` in a host, drops a `:443` port and repairs `https:host` forms,
  so such a URI differs from its parsed form and is refused, not normalized into a match. `%2F` and `%5C` fail the segment rule.
- Restricting what follows the prefix to one segment is stricter than Google's `*`. It
  fits the documented example, `user_bound_custom-mcp-<hex>`, and the live check (task
  6.4) confirms it. If Gemini sends anything wider, the rule is widened there, never
  replaced by a wildcard.
- Wildcards are never accepted in configuration. `*` in an entry makes it invalid and
  the edge reports `EDGE_MISCONFIGURED`.
- `DEFAULT_REDIRECT_HOSTS` becomes:
  - `chatgpt.com`, `claude.ai`, `claude.com`
  - `oauth-redirect.googleusercontent.com/r/` and `oauth-redirect.googleusercontent.com/a/`
  - the same two prefixes on `oauth-redirect-sandbox.googleusercontent.com` and
    `oauth-redirect-test.googleusercontent.com`
- `ALLOWED_REDIRECT_HOSTS` keeps replacing the default when set, so a deployment can drop
  the sandbox and test hosts.

**Client ID Metadata Documents stay off.** `@cloudflare/workers-oauth-provider` 1.2.3
supports them behind `clientIdMetadataDocumentEnabled`, which defaults to off, and the
edge never sets it. A client identified by such a document never passes through
`clientRegistrationCallback`, so it would bypass this allowlist. Enabling it would need
the same matching applied to those clients. A test asserts that the edge's metadata
doesn't advertise these documents and that a URL `client_id` is refused at `/authorize`.

**Residual risk.** A path prefix on Google's relay can't tell this person's Gemini from
an attacker's own Gemini connector, just as `claude.ai` can't tell Claude accounts apart.
What protects the owner is the consent page (client name, redirect host), PKCE, and the
GitHub allowlist. That is the same as for the existing hosts.

**Unsettled.** The guide uses `*` after the prefix and doesn't document the segment's
shape. The user report shows `user_bound_custom-mcp-<id>`. No one has yet connected the
consumer Gemini app end to end through this edge. Task 6.4 is that live check. If Gemini
sends anything outside these prefixes, the defaults change, and
`ALLOWED_REDIRECT_HOSTS` is the documented override until then.

### 9. Topic routing: a sibling generated skill, `my-hubs`

The smallest change that routes topic mentions:

- **A separate generated skill** keeps the `my-repos` sharding and keyword budget
  untouched. Hubs are few, so one description of at most 1024 code points suffices, and
  no shards are needed.
- **Names**: optional `hub.json` fields `title` (at most 80 code points) and `keywords`
  (at most 20 strings, each at most 60), validated like Repository names. They may hold no
  control or format character, newline or backtick, which is the rule that keeps
  mounted names from adding lines or frontmatter keys to the routing skill. Without a
  `title`, the whole id is used as words (slashes and hyphens as spaces), never its last
  segment alone: `personal/main` would otherwise fire on the git branch. A new workspace's
  hub declares its own `title` and `keywords`.
- **Call sites that must learn `my-hubs`**, besides `generatedSkills`:
  - `lib/install.mjs:1596`, the check whether another workspace owns an installed skill,
    which filters by `isRoutingName`
  - `lib/install.mjs:1770`
  - `lib/operations.mjs:123` (`list_addons` generated names) and `:195` (the
    `setup_repos` next step), both calling `routingSkillNames`

  A `generatedSkillNames(root)` that covers both skills replaces these direct uses.
- **Older cores**: `hub.json` is strict (`lib/hubs.mjs:40`), so a teammate on an older
  core can't validate or read a workspace or mount whose manifest uses `title` or
  `keywords`. `docs/format.md` and the release notes say so: upgrade the core before
  adding them to a shared hub.
- **Description**: `Use when the user mentions one of their own topics or areas of
  activity: <title> (<keyword>, …); …. Reads that hub's curated context and notes instead
  of guessing.` Titles are added in hub id order, then keywords round by round, as
  `my-repos` does. Names that don't fit are skipped and reported in `skipped`, keyed by
  hub id, as `repos sync` and `agents install` already report.
- **Body**: a YAML table (id, title, keywords, description). It tells the agent to call
  `get_context` on the `context` MCP server, or run `<launcher> context <hub>`, then
  `browse_hub` or `search_context`, and says inbox notes are unreviewed.
- **Workspace hubs only.** A mounted hub's text would trigger skills the person never
  wrote, and `list_hubs` already reaches mounted hubs.
- **Lifecycle**: `generatedSkills()` renders `my-hubs` beside `my-repos`, whenever the
  workspace has at least one hub. That means install, `repos sync`, the pull hook,
  staleness and removal all apply as for `my-repos`. The new code lives in
  `lib/hub-routing.mjs` so it doesn't collide with the clone work in `lib/repos.mjs`.
  `sync_repos` and `repos sync` regenerate both skills.

## Risks / Trade-offs

- **The CLI default changes.** Scripts that relied on open never writing must add
  `--no-clone`. The tests that open unrecorded `https://github.com/example/…`
  repositories through the CLI get it, so the suite stays network-free.
- **Old cores and new manifest fields.** A workspace using `title` or `keywords` fails
  `validate` on an older core, as any new manifest field does. The manifest version stays
  1, matching earlier optional fields (`freshness`, `specStores`).
- **Gemini prefix rules** may need a change after the live check (Decision 8).
- **Search order.** Inbox notes moving after every hub's concepts changes the order of
  callers who already pass `includeInbox: true`. Their set of results is unchanged
  unless the 50-result or scan limit was reached, and then concept matches win, which is
  the intent.

## Testing approach (docs/testing.md)

Every scenario is linked from an e2e test against the real CLI, a stdio MCP SDK client,
the HTTP server, or `wrangler dev` for the edge.

**Network-free cloning.** The tests register a workspace Repository whose `resource` is
a local bare fixture repository's absolute path, which the production rule already
allows for workspace hubs. `HOME` is the test's temporary home, so the default
destination is inside it. No test-only switch exists.

**Refusals and failures** are proven without the network:

- `http://` refused before git runs
- a mounted repository's https upstream refused before git runs
- an `ext::` resource never registered
- a nonexistent local path, which gives `not found`
- `https://127.0.0.1:1/team/orchard` (connection refused on loopback), which gives
  `network error`

**"Git never ran".** A failed clone cleans up after itself, so an empty destination
proves nothing. The mounted and plaintext refusals are proven with a logging `git`
shim. `fakeCli` from `test/e2e/support/platform.mjs` writes a script, placed first on
the test's `PATH`, that appends its arguments to a log and then runs the real git. The
shim belongs to the test harness only. The test asserts the log has no `clone`.

**Recording failure** makes `.state` read-only after it holds a valid record. That test
is `posixOnly`, since a directory's mode doesn't stop writes on Windows, and is listed
in docs/testing.md.

**Hooks.** A global `init.templateDir` with a `post-checkout` hook, and a global
`core.hooksPath`, set in the test's `GIT_CONFIG_GLOBAL`, each write a marker that must
not appear.

**Reviews.** No test reimplements matching or budgets. For example, the redirect tests
register real URIs with the edge and assert its response.

## Open Questions

- What the consumer Gemini app actually sends: Decision 8, task 6.4.
- Whether a per-mount clone opt-in is wanted (Decision 3). It is deferred until a team
  uses mounted repositories this way.
