# Proposal

## Why

Repositories, projects and topics should feel like they have no fixed location. A person
starts a coding session in any directory on any machine (macOS, Windows, Linux), mentions
a project by name, and the agent finds its checkout. If the project isn't on that machine
yet, the agent clones it and carries on. Chat apps such as Claude, ChatGPT and Gemini reach
the same hubs through the remote MCP server. They read projects and general topics and
write notes back, so the person keeps their own memory instead of leaving it with a
platform. The kit is one implementation of a general pattern: a context layer the person
owns, which sits under every agent and above every folder and vendor memory.

Five gaps stand in the way. Each one was checked against the code on `main` at `e63a135`:

1. **No clone when a project is mentioned.** `repos open` and `open_repo` return
   `status: "missing"` with the commands `repos locate` and `repos clone` for a registered
   repository that has no checkout here, and clone nothing (`lib/repo-context.mjs`
   `openRepository`; the e2e test asserts "nothing was cloned"). `clone_repo` is `cliOnly`
   (`lib/operations.mjs`). On a new machine, every mention therefore stops and the person
   has to step in.
2. **Inbox notes are hidden by default.** `capture_note` writes to `<hub>/inbox/`.
   `get_context`, `search_context`, `browse_hub` and `read_concept` leave the inbox out
   unless `includeInbox: true` is passed (`lib/operations.mjs`, `includeInbox` defaults to
   false). As a result, a note captured from a phone doesn't come back in the next chat.
3. **Gemini can't connect to the edge.** The edge's `DEFAULT_REDIRECT_HOSTS` is
   `chatgpt.com, claude.ai, claude.com` (`edge/cloudflare/src/index.mjs:5`), so dynamic
   client registration from the Gemini app fails with `invalid_redirect_uri`.
4. **Topic hubs get no routing.** Coding agents invoke the generated `my-repos` skill
   because its description lists repository names. Nothing does the same for a hub about
   a general topic, so mentioning that topic never leads an agent to read the hub.
5. **The docs are stale.** The last lines of `README.md` still call the OAuth edge a
   "future increment", and `docs/next.md` lists remote MCP and phone access under "Later".
   Both have shipped.

## What Changes

- **Clone on open.** Opening a registered repository that has no checkout on this machine
  clones it into the same default place `repos clone` uses (`~/<name>`), records it,
  refreshes the generated skills, and returns the located result in the same call. A
  checkout of that repository already at the default place is recorded instead of cloned.
  - `repos open --no-clone` opts out.
  - The stdio tool `open_repo` gains `clone` (default true). It clones only when the
    server runs with `--allow-write`; otherwise it returns `missing` as today and says why.
  - `open_repo` stays local-only, so it is never offered over HTTP.
  - Repositories from mounted hubs are never cloned automatically.
  - Only `https`, `ssh` and scp-like upstreams are cloned automatically. A workspace
    hub's local or `file://` upstream is also cloned, because explicit `repos clone`
    already allows it.
  - Every other case returns the old `missing` result, unchanged, plus a `clone` field
    that says what happened.
- **One hardened clone.** `repos clone` and clone on open share one git invocation:
  - an explicit protocol allowlist (`ext` and `fd` never)
  - hooks off and no submodule recursion
  - `--` before the URL
  - no prompts
  - nothing left behind when it fails
- **Inbox included by default.** `get_context`, `search_context`, `browse_hub`,
  `read_concept` and their CLI commands include the workspace hubs' inbox notes unless
  told not to (`includeInbox: false`, `--no-inbox`).
  - Inbox notes are marked `reviewed: false` and come after curated and other concepts.
  - Mounted hubs' inboxes stay opt-in (`includeInbox: true`).
  - Callers that pass `includeInbox` explicitly get exactly what they get today.
- **Gemini over the edge.** The default redirect allowlist adds the six prefixes in
  Google's own documentation: `https://oauth-redirect{,-sandbox,-test}.googleusercontent.com`
  followed by `/r/` or `/a/`. Each entry matches an exact host plus a path prefix, never a
  wildcard host. `ALLOWED_REDIRECT_HOSTS` accepts `host` and `host/path/` entries. The
  remote-access docs name Gemini alongside ChatGPT and Claude.
- **Topic routing.** A generated `my-hubs` skill lists the workspace's own hubs. Each
  hub appears by its title (new optional `title` in `hub.json`, defaulting to the id's last
  segment) and by its keywords (new optional `keywords`), within the 1024-character
  description limit. The skill's body tells the agent to read the hub with `get_context`.
  It is installed, synced and kept current like `my-repos`.
- **Docs.** The README's closing line and the "Later" section of `docs/next.md` record
  that remote MCP and phone access have shipped. The `repositories`, `remote`,
  `capturing` and `navigating` help topics, and `docs/format.md`, describe the new
  behaviour. This change writes no marketing copy, since the README's opening is being
  redrafted separately.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `repository-context`: open clones a missing workspace repository (CLI by default; MCP
  when writes are allowed), with refusals and failures returned as `missing` plus a
  `clone` field.
- `repository-registry`: clones are hardened, and the routing skill's guidance says that
  `repos open` clones.
- `progressive-disclosure`: inbox notes are included and marked by default for workspace
  hubs; mounted inboxes stay opt-in.
- `context-workspaces`: retrieving context includes the inbox notes, kept separate and
  marked unreviewed.
- `remote-access`: the redirect allowlist matches exact hosts and path prefixes, and
  admits Gemini's documented redirects by default.
- `agent-installation`: the generated skills include `my-hubs`.
- `knowledge-format`: `hub.json` accepts optional `title` and `keywords`.

## Impact

- Code:
  - `lib/repos.mjs`: hardened clone, default destination check, adopt-or-clone
  - `lib/repo-context.mjs`: open calls it
  - `lib/operations.mjs`: `open_repo` `clone`, `includeInbox` becomes three-state, descriptions
  - `lib/workspace.mjs` and `lib/navigate.mjs`: inbox defaults, second search pass
  - `lib/hubs.mjs`: manifest fields
  - a new `lib/hub-routing.mjs`
  - `lib/install.mjs`: generated skills
  - `bin/hub.mjs`: `--no-clone`, `--no-inbox`
  - `edge/cloudflare/src/index.mjs`
- Tests:
  - new e2e tests in `test/e2e/repo-context.test.mjs`, `repos.test.mjs`,
    `navigate.test.mjs`, `workspace.test.mjs`, `edge.test.mjs` and `agents.test.mjs`
  - existing tests that open an unrecorded https repository through the CLI gain `--no-clone`
- Behaviour visible to existing users:
  - the CLI's `repos open` now clones
  - context reads now include the workspace's inbox notes
- Back-compatibility:
  - explicit `includeInbox` is honoured exactly
  - `missing` results keep their fields
  - a `hub.json` using `title` or `keywords` is rejected by cores older than this change,
    the same as any new manifest field
