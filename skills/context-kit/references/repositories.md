# Repositories

Your hubs list your repositories, and each machine knows where they are checked
out. Agents then go straight to the right directory when you mention one ("my room
has a new issue") instead of searching for it.

## Registering a repository

Add it to any hub: your personal one, or a team hub that several people keep in
Git together, so everyone's agents know the team's repositories.

```sh
npm run hub -- repos add personal/projects https://github.com/me/room --title "the room" --alias room,fayelore.com
cd ~/code/billing && npm --prefix ~/context run hub -- repos add team/platform --path .   # upstream from git
```

`repos add` writes a draft Repository concept (a person promotes it), lists it in
the hub's index, and rebuilds the `my-repos` skill. With `--path` it reads the
upstream from the checkout's `origin` and records where it is on this machine. It
stores only the upstream's clean form: userinfo, a query and a fragment are dropped
(SSH keeps a well-known login such as `git@`, and scp-like `host:path` form), and the result's `removed` says when. It
refuses an upstream, concept, title or alias that is already in use, including one
any repository, mounted ones too, answers to as its id, title, alias or upstream's
name (compared as the lookup does: case and compatibility forms such as fullwidth
letters are the same name). A title or alias must be one line with a letter, number
or symbol and no control, format or surrogate character or backtick, a title also no
square bracket, and a description (which may hold backticks) one line too, because
they reach the generated routing skill and the hub's index. The routing skill shows
every title, alias and keyword on one line, set as code, even when a concept edited
by hand holds a line break or Markdown.
Agents can do the same
over MCP with `add_repo` when the server allows writes; they never record paths.
Then fill in the concept with what someone needs to work on the repository.

A repository is any concept with `type: Repository`. Its `resource` is the upstream,
`aliases` lists what you call it, and optional `keywords` lists topics you might
mention instead of a name:

```markdown
---
type: Repository
title: the room
description: My personal website.
resource: https://github.com/fayedintoyou/room
aliases: [room, fayelore.com]
keywords: [personal site, portfolio]
---
```

Keywords only help agents pick the `my-repos` skill; `repos locate` and `clone`
don't accept them, and two repositories may share one.

`validate` rejects a Repository without a git upstream, a `resource` carrying
credentials, a query or a fragment (without echoing it), `aliases` that is not a
list of names, `keywords` that is not a list of strings, an alias or title used by
two repositories, a keyword that is another repository's title or alias, and names
over their bounds: a title over 80 characters, an alias or keyword over 60. A
blank or absent title counts as none (never the upstream's name), so the repository is named by its first alias, or by
its id; an id over 80 characters with no usable title or alias fails `validate`,
`repos sync` and `agents install` until you give it one. `repos add` refuses names
over the bounds, including a title that defaults to a long upstream name. The list
is shared through the workspace's git like any other concept.

## Checkouts on this machine

Paths are never stored in a hub. Each machine records its own in the workspace's
untracked `.state/checkouts.json`:

- `repos` lists every repository with its upstream, aliases and local `path`, or
  `missing`. Over MCP: `list_repos`.
- `repos locate <repo> <path>` records an existing checkout. `<repo>` is an id,
  title, alias or the upstream's name. The checkout must have a remote that is the
  upstream (SSH or HTTPS, any case).
- `repos clone <repo> [<path>]` clones the upstream, by default into `~/<name>`,
  and records it.
- `repos scan <directory> [--depth <n>]` records every matching checkout of a
  repository with no recorded path, in the directory and its subdirectories down to
  `<n>` levels (default 1, at most 6; 0 is the directory alone). It never enters
  hidden directories, `node_modules`, a symlink or a checkout below the directory, and never
  replaces a recorded path that still exists. The directory itself is searched even
  when it is a checkout, such as a home directory kept in git, unless it is a
  registered repository's checkout: that one is recorded, not entered.
- `repos setup` sets up a new machine, below.
- `repos which [<path>]` says which repository a path belongs to, below.
- `repos open <repo> [<subpath>] [--role <role>] [--check-mcp] [--no-clone]` opens a repository to start work on it, and clones a missing workspace repository first, below.
- `repos pack <repo> <pack> [--role <role>] [--budget <bytes>] [--seed] [--check-mcp]` builds a context pack, below.

Recording and cloning are CLI-only; agents run them when you ask. The exception is
`repos open`, which clones a missing workspace repository for you (see *Opening a
repository*); `--no-clone` turns that off.

### How a clone runs

`repos clone` and `repos setup` (the clone it makes for a repository you name or
answer `clone` for) run git one hardened way, whatever your git config says:

- Only these transports are allowed: `https` and `ssh`, plus `file` for a
  repository a workspace hub registers by local path or `file:` URL, plus `http`
  and `git` because you ran the clone yourself. The kit sets `GIT_ALLOW_PROTOCOL`
  for the clone to that list, replacing any value your shell has, and git then
  ignores every `protocol.<name>.allow` setting. `ext::` commands, `fd` and custom
  `foo::` remote helpers never run.
- An `insteadOf` rewrite to a transport that isn't on the list fails the clone
  with `CLONE_FAILED` (`reason: git failed`) rather than using it. That includes
  an `https://` upstream rewritten to a local mirror: it no longer clones, even
  with an explicit `repos clone`. Register the mirror's path or `file:` URL in a
  workspace hub instead, or clone it yourself and `repos locate` it.
- Hooks are off (a template's `post-checkout`, a global `core.hooksPath`), submodules
  are not cloned, and `--` ends git's options before the upstream.
- Your credential helpers, `insteadOf` rewrites to an allowed transport and SSH
  settings still apply, and a prompt still asks you for a password or passphrase.
- The clone's directory is created by the call and removed if the clone fails, so a
  failed clone leaves nothing and records nothing.

### Clone on open

With no `--no-clone`, `repos open` clones a missing repository of the workspace's
own hubs instead of stopping at `missing`: when nothing is recorded for it, or the
recorded directory is gone, it clones the upstream to the default place (`~/<name>`,
as `repos clone` does), records it, refreshes the generated skills and returns the
located result in the same call, with `clone: { status: "cloned" }`. It uses the
hardened clone above and never waits for a prompt: no terminal prompt, no
credential manager dialog, no stdin, and `ssh -o BatchMode=yes` unless you set
your own ssh command (`GIT_SSH_COMMAND`, `GIT_SSH` or `core.sshCommand`), whose
prompting is then yours.

- If `~/<name>` already holds a checkout of that repository (the top of a
  checkout with a remote that is the upstream and a commit at `HEAD`, read without
  its own configuration), it is recorded instead of cloned: `clone: { status:
  "recorded" }`.
- Otherwise, when the open stays `missing`, the same `missing` result gains
  `clone: { status, code, reason }` and every other field is as before:
  - `refused`, `CLONE_REFUSED`, no git run at all: reason `mounted` (a mounted hub's
    repository is never cloned on open; run `repos clone <id>` yourself), `unreviewed`
    (a remote client registered it through `add_repo`, so its concept says
    `generated.via: remote`; once you have reviewed it, remove that line and an open
    clones it, or run `repos clone <id>` to clone it now), `transport`
    (an upstream other than `https`, `ssh`, `git+ssh` or scp-like, unless a workspace
    hub registers it by local path or `file:`; `http://` and `git://` are
    plaintext, and `repos clone` still clones them) or `destination` (a name that
    isn't one safe directory name).
  - `refused`, `DESTINATION_EXISTS`: `~/<name>` exists and isn't a checkout of this
    upstream, or the recorded directory is still there but no longer a checkout's
    top. It is left as it is.
  - `failed`, `CLONE_FAILED`, reason `network error`, `authentication failed`,
    `not found` or `git failed`, never git's own output. The directory the open made is
    removed and nothing is recorded.
- A clone that is killed midway can leave a partial `~/<name>`. The next open
  refuses it as `DESTINATION_EXISTS`; remove it by hand.
- If recording fails (`.state` isn't writable, say), the clone stays and the open
  fails with the write error; once that is fixed, the next open records it.
- The clone has a 10 minute timeout. For a large repository, run `repos clone` in a
  terminal.
- Two opens at once: one clones and the other sees an incomplete directory and
  returns `DESTINATION_EXISTS`. Open again when the first finishes.

**Over MCP.** The stdio tool `open_repo` takes `clone` (default true) and clones
the same way, but only when the server was started with `--allow-write`, because
a clone writes: a directory under the home directory, `.state/checkouts.json`
and a refresh of the generated `my-repos` and `my-hubs` skills in the agents'
skill folders. On a read-only server a repository that would be cloned comes
back `missing` with `clone: { status: "skipped", code: "WRITE_DISABLED" }` and
the usual `next`, and nothing is written; run `repos open` in a terminal, or
start the server with `--allow-write`. A refusal that needs no write (`mounted`,
`unreviewed`, `transport`, `destination`) is reported as itself, whatever the
server's permission. `clone: false` is `--no-clone`: the
`missing` result without a `clone` field, nothing written. On a server with
`--allow-write` the tool's `readOnlyHint` is false, since it may write. The
tool stays local-only: it is never offered over HTTP, where a call is an unknown
operation. An MCP client may give up on a long clone before the 10 minute
timeout; for a large repository use the CLI.

### Which repository is this

`repos which [<path>]` (default: the current directory) finds the innermost git
checkout containing the path, after resolving symlinks, and matches its remotes
against the registered repositories. It reports the repository (`id`, `title`,
`hub`, `concept` and `upstream` as host/owner/name, never the remote's URL), the
checkout's top as `checkout`, the path inside it as `relative`, the `recorded`
path, and a `status`:

- `recorded`: this is the recorded checkout.
- `worktree`: a linked worktree whose main checkout (`main`) is the recorded one.
  A worktree of a bare repository, or one whose main isn't a checkout, gives
  `main: null` and a `reason`.
- `unrecorded`: another checkout of it, such as a second clone. Nothing is recorded;
  run `repos locate` if it should be.

Only the innermost checkout counts: inside a submodule that is another registered
repository, that repository is reported; inside an unrelated repository nested in
one of yours, none is, never the enclosing one. When remotes match several
repositories, the one `origin` points to wins; otherwise `status` is `ambiguous`
with the `candidates` in id order. A path in a hub also names the `hub`. A path
that isn't one of your repositories reports `repository: null` and exits 0.
Over MCP it is the `which_repo` tool, which takes an absolute path and is offered
only over stdio (see `remote`).

### Opening a repository

`repos open <repo> [<subpath>]` is the one call to start work on a repository. It
resolves `<repo>` (an id, title, alias or the upstream's name) to the checkout this
machine recorded, ignoring the current directory, and returns:

- `status`: `located`, or `missing` when no checkout is recorded or the recorded
  directory is gone or no longer a checkout's top. `missing` gives a `reason` and
  `next`, the exact `repos locate` and `repos clone` commands, its declared
  context below, and no instruction files or tree. It never searches the file
  system. With `--no-clone` (over MCP, `clone: false`) it also never writes: no
  clone, no record, and no `clone` field.
- `repository` (`id`, `title`, `aliases`, `hub`, `concept`): the concept to read.
- What the concept's `context` declares (below), all empty without one:
  - `verify`: the commands to run to check work there, in order, as declared
    text. Context Kit never runs them.
  - `pointers`: `concepts` (`hub`, `concept`, `type`, `title`, `description` up to
    300 characters, `trust`, `freshness` action; never the body), `skills`
    (`hub` and `reference`, the arguments `read-skill` takes, with `name` and
    `description`) and `mcp` server names, in declaration order. With a subpath,
    every area whose path equals or contains it adds its pointers after the
    repository's, outermost first, each once; `matchedAreas` names them.
    A reference that no longer resolves is a pointer marked `missing: true`
    with a warning.
  - Without a subpath, `areas` (`path` and counts of `concepts`, `skills`,
    `mcp`), unexpanded; always `roles` by name and `packs` (`name`,
    `description`).
- `resolution`: how it resolved. `matched` is the field (`id`, `title`, `alias`
  or `upstreamName`); `concept` and `alternateIds`, the upstream (its clean form),
  and the `path` from this machine's record (`source: machine`).
- `instructions`: `path`, `size`, `sha256` and `tracked` for each regular file
  named exactly `AGENTS.md` or `CLAUDE.md` at the root and in each directory down to
  the subpath, outermost first, tracked by git or not. A symlinked one is not read;
  `warnings` names it.
- `tree`: the bootstrap, built from the git index, so ignored and untracked files
  never appear. Paths at depth 1 and 2 below the root or subpath in code-point
  order (`entries`, directories ending in `/`), at most 150, with each listed
  directory's tracked-file count in `counts` and `files` the total.
- `truncated`: `null`, or what didn't fit, each with `next`, where to get the rest.
  Any result is at most 8 KiB as compact JSON (`JSON.stringify` without spacing,
  about 2k tokens), counted for one copy of the result: the CLI prints it
  indented, and MCP carries it as text and as `structuredContent`. The
  resolution and the root's instruction pointers are always kept, each string
  bounded and clipped with a trailing `…`. Then, in order: the concept summary is
  bounded (`repository`: aliases cut from the end), the tree is cut from the end
  (`tree`: `omitted`, the `first` left out, and `next`: a `git ls-files` command
  that lists every tracked file below the tree's root the way Context Kit reads
  them, plus `repos open <id> <directory>` for the first omitted directory), the
  declared items are cut from the end (`declared`: `omitted`, the `first` kind
  left out, such as `pointers.mcp` or `packs`, and `next`: `read
  <hub>:/<concept> --frontmatter`, which shows the whole `context`), and
  deeper instruction pointers go innermost first (`instructions`: `omitted` and
  `from`, the first directory whose `AGENTS.md` and `CLAUDE.md` you then read
  yourself, down to `path`). `fields` lists every value clipped or withheld; a
  path or command too long to give whole is `null`, never cut.

The subpath is a directory relative to the checkout's root without `.`, `..` or
`.git` segments, backslashes, control characters or a leading `/`, at most 200
characters (`INVALID_PATH`). It is matched in Unicode NFC against the tracked
paths, and caselessly when the checkout's file system ignores case, so an NFD or
other-case spelling (which macOS accepts) opens the same directory, reported in
the index's spelling. One holding no tracked files is `UNKNOWN_PATH`; a name that
two tracked spellings share once compared that way is ambiguous (`INVALID_PATH`).
Every read walks from the checkout's real root and stops at any symlink below it:
a symlinked subpath directory fails with `PATH_ESCAPE`. Git is read only through
`rev-parse` and `ls-files -z --stage`, with every `GIT_*` variable removed, global
and system config, hooks and fsmonitor off, so the checkout's own git
configuration (filters, fsmonitor, hooks) never runs; files are hashed by Context
Kit itself. `AMBIGUOUS_REPOSITORY` names every candidate id.

Reading `context` is lenient: opening fails with `INVALID_CONTEXT`, naming the
problems, only when it is structurally invalid (not a mapping, an unknown key, a
value over its bound or malformed). References that stopped resolving are
pointers marked `missing`. `repos`, `list_repos` and the routing skill work for
every repository whatever its `context`; `validate` fails on all of it, unknown
references included.

Over MCP it is `open_repo` (`repository`, optional `path`, `role`, `checkMcp` and `clone`), offered only over stdio
(see `remote`), with the same result; it clones only on a server started with `--allow-write` (see Clone on open). It is the operation the routing skill and
the global rule name for resolving a repository.

### Declaring context

A Repository concept may carry `context`, a closed mapping (fictional example):

```yaml
context:
  verify: ["npm test", "npm run lint"]          # up to 10 single-line commands, never run
  concepts: [/guides/harvest, personal/notes:/orchard/ideas]
  skills: [kit:independent-review]              # as a hub manifest lists them
  mcp: [orchard-tracker]                        # server names only
  areas:
    - path: services/billing                    # a literal directory
      concepts: [/guides/billing-ledger]
  roles:
    reviewer: { exclude: ["notes/builder/**"], omit: [/guides/release-builder], concepts: [/guides/review-checklist] }
  packs:
    release: { description: Cut a release., files: [CHANGELOG.md, "docs/release/**"], limits: { files: 60, bytes: 262144 } }
```

`/<id>` is a concept of the declaring hub (never another), `<hub-id>:/<id>` one
in another workspace hub; inbox notes can't be referenced. A skill must be
declared by some hub and, for `kit:`, provided by an enabled addon, so every
skill pointer reads with `read-skill`. `validate` refuses any other key at any
level and enforces the bounds: 50 entries per list, 50 areas, 8 roles, 20
packs, names lowercase-hyphenated up to 40 characters, references, paths and
globs up to 200, pack descriptions up to 300, `limits.files` 1 to 500 and
`limits.bytes` 1 to 4 MiB. Area paths have no leading `/`, `.` or `..` segment,
backslash or glob character, and differ within a repository. Packs need a
`description` and `files`, and `default` is reserved; globs use only `*`, `**`
and `?`. MCP names are lowercase letters, digits, `-` and `_`, up to 64
characters. Problems are `INVALID_CONTEXT`, each naming the concept and key path.

### Roles

`--role <role>` on `repos open` and `repos pack` (MCP `role`) applies a role the
repository declares, from the first call. Its `exclude` globs remove tracked files
from the tree and from every pack, as if untracked; `omit` removes declared concept,
skill or MCP pointers (the repository's, an area's or a pack's); the role's own
`concepts`, `skills` and `mcp` are added after them. Excludes are matched in
Unicode NFC, and caselessly when the checkout's file system ignores case, as
subpaths are; `x/**` also withholds an entry named `x` itself (a symlink or
submodule tracked at that name). Without a subpath, an area whose directory the
role excludes, or all of whose tracked files it excludes, is left out of `areas`,
and the other areas' counts leave out omitted pointers. The result gives `role` and
`withheld` (`files`, `pointers`, `areas`; a pack's has `files` and `pointers`):
counts only, never the paths or IDs withheld, so a fresh reviewer opened with
`--role reviewer` never sees the builder's notes.

Under a role, `truncated` never offers a command that would show what it withholds:
no full read of the Repository concept (`truncated.declared.next` is `null` and a
clipped field's `next` is just `repos`), and no `git ls-files` listing when the role
withholds files below the tree's root. `repos open <id> <directory> --role <role>`
still opens an omitted directory; when the cut tree held only files, `next` can be
`[]`. A withheld directory can't be opened (`UNKNOWN_PATH`), so the `AGENTS.md` or
`CLAUDE.md` inside it is not pointed at either; the root's and those of every
directory you can open always are. A subpath the role's excludes match is
`UNKNOWN_PATH` whatever the checkout's state, and so is one inside a withheld area,
which `matchedAreas` never names. Without a checkout here the role is applied by its
globs alone and errs on withholding: an area is withheld when, compared caselessly,
an exclude matches its directory or literally names it or a directory inside it (as
`dir/*.md` or `dir/drafts/**` do). Under a role, an invalid `context`
(`INVALID_CONTEXT`) is reported by key paths only, never quoting values.

Free text is not filtered: `verify` commands, pack names and descriptions, and role
names are shown under every role as declared. `validate` warns when one of them
names a path a role excludes; reword it so it doesn't.

An exclude without wildcards withholds only the entry of that name. `validate`
warns when one names no tracked file but a tracked directory in this machine's
checkout (compared caselessly on a caseless file system), suggesting `<dir>/**`.
It reads only a recorded checkout that is still the top of a git checkout, and
never over HTTP, where `validate_hubs` says nothing about this machine's checkouts.
`?` matches one Unicode code point, so an emoji or astral letter counts as one,
but a letter written with a separate combining mark (such as `q̃`) is two. A role the repository doesn't declare fails with
`UNKNOWN_ROLE`, naming the declared ones (`details.roles`).

### Context packs

`repos pack <repo> <pack>` (MCP `context_pack`: `repository`, `pack`, optional
`role`, `budget`, `seed`, `checkMcp`) expands a declared pack, or `default`, against this
machine's recorded checkout. It is read-only, local-only like `open_repo`, and never
returns file contents. The result is `{ root, payload, hash, annotations }`:

- `payload`, the canonical part: `repository` (id), `upstream`, `pack`, `role`,
  `head` (the HEAD commit, or `null` before the first commit), `instructions` (the
  root's `AGENTS.md`/`CLAUDE.md` pointers, tracked or not), `files` (`path`, `size`,
  `sha256`, `binary`), `missing`, `skipped` counts, `concepts` (`hub`, `concept`),
  `skills` (references), `mcp` (names), `dirty`, `limits` (the effective `files` and
  `bytes`), `truncated` and `withheld` (with a role, else `null`).
- `hash`: SHA-256 of the payload as canonical JSON (keys sorted, no spacing). The
  payload depends only on the registry entry, the pack and role declarations, HEAD,
  the index and the selected files' bytes, so the same commit gives the same hash on
  any machine, at any path, at any time. Files are in code-point order.
- `annotations`, beside it and not hashed: the checkout `path`, `budget`
  (`requested`, `effective`), concept pointers with titles, trust and `freshness`,
  skill pointers as `repos open` gives them, `warnings` and, with `--check-mcp`,
  `mcpAvailability` (below). A concept going stale
  changes its annotation, never the hash.

A declared pack selects index paths matching any of its `files` globs and none of
its `exclude` globs (`**/` is zero or more directories, `*` and `?` stay within a
segment); `default` selects the tree's files (depth 1 and 2) and the repository's
own `concepts`, `skills` and `mcp`, and a declared pack its own. Only files in the
index are considered: untracked files are never listed or counted. Each is reached
by the same per-component walk as `repos open`. `skipped` counts, by reason,
`submodule`, `symlink` (tracked as one, or replaced by one), `underSymlink` (below
a symlinked directory), `notRegular`, `changed` (while it was read) and
`unreadable`; a tracked file absent from the working tree is listed in `missing`.

`binary` means a NUL byte in the first 8 KiB; binary files are listed with their
size and hash and count toward the budget like text. `dirty` is true when a listed
or tracked instruction file's raw bytes differ from its index blob (compared as git
blob IDs, in the checkout's object format), when one is missing, and when a selected
tracked file, or a directory above it, has been replaced by a symlink or something
other than a file. Context Kit hashes
the raw working-tree bytes itself and never runs git's filters, so a file whose
index content went through a filter (CRLF conversion, LFS) shows as dirty: check it.

**Budgets.** Files are listed in order until the next would pass the file limit or
the byte budget: by default 100 files and 512 KiB, which a pack's `limits` (`files`
up to 500, `bytes` up to 4 MiB) replace. `--budget <bytes>` (MCP `budget`) lowers
the byte budget, never raises it; the effective one is in `payload.limits.bytes`.
A file's size is checked before it is opened, so one over budget is never read.
Missing files count toward the file limit. When files are left out, `truncated`
gives the `limit` (`files` or `bytes`), its `max`, the count `omitted` and the
`first` path left out. Globs match any character in a name, newlines included.
Budgets are in bytes because bytes are the same for every
model; as a rough rule, 4 bytes is about one token.

**Seeding a note.** With `--seed` (MCP `seed`) the result also has `seed`: OKF
frontmatter for a working note about the pack, `type: ContextPack`, a `title` and
`description` naming the repository, pack and role, `status: draft`, the upstream
as `resource`, and `context_pack` (`repository`, `pack`, `role`, `commit`, `hash`,
`concepts` as `<hub>:/<id>`, `files`). It is deterministic and carries no
`verified` or timestamps; add `generated` and a body when you write the note into a
hub, and `validate` accepts it as a draft, unverified concept.

A repository with no recorded checkout here, or a stale one, fails with
`CHECKOUT_MISSING`, giving the exact `repos locate` and `repos clone` commands in
the message and `details.next`; a pack name the repository doesn't declare fails
with `UNKNOWN_PACK`, naming `default` and its packs (`details.packs`). Neither
records or clones anything.

### MCP availability

A repository's `context` declares MCP servers by name only. `repos open` and
`repos pack` report those names as declared (`pointers.mcp`, `payload.mcp`) and,
by default, run nothing else. With `--check-mcp` (MCP `checkMcp: true`) they also
ask each agent whether it has each name registered, through the agent's own CLI:
`claude mcp get <name>` for Claude Code and `codex mcp get <name>` for Codex, run
from the recorded checkout (so project and local registrations count), with the
scrubbed git environment and no input. Each CLI is found on the `PATH` by absolute
entries only (a relative entry such as `.` or `node_modules/.bin` is skipped, so a
checkout's own script is never run) and started by its full path. Each call has a
10-second timeout and each agent 20 seconds in all (`CONTEXT_KIT_MCP_PROBE_MS`
sets the per-call time; the total is twice it), at most four calls at a time per
agent; names not asked by the deadline are `unknown` with `MCP_CLI_TIMEOUT`.
`repos open` asks only about the names its result shows.

The result is `mcpAvailability` (in `repos open`'s result, and in a pack's
`annotations`, so the hash never changes): one entry per agent, `claude` then
`codex`, each with its `label` and `servers`, the shown names in code-point order
with `status` `available` (exit status 0), `missing` (any other exit status) or
`unknown` with a fixed `code`:

- `MCP_CLI_MISSING`: the agent's CLI is not on the `PATH`.
- `MCP_CLI_TIMEOUT`: it did not finish in time (its process group is killed; a
  child that detached into its own session can survive), or the agent's deadline
  passed before the name was asked.
- `MCP_CLI_KILLED`: it was ended by a signal.
- `MCP_CLI_NOT_RUNNABLE`: it could not be started.
- `MCP_NAME_NOT_PROBED`: the name starts with `-`, which the CLI would read as an option.
- `CHECKOUT_MISSING`: `repos open` found no checkout here, so nothing was asked.

`available` means registered or configured, as the agent's `mcp get` sees it, not
that the server works: Claude Code also exits 0 for a project `.mcp.json` server
still pending approval and for one that fails to connect. Claude Code's `mcp get`
runs a health check that starts the server it asks about, so `--check-mcp` starts
each registered server named; Codex's only reads its configuration.

Only names and statuses are reported. The CLIs' output is discarded unread, since
it can carry URLs, tokens, headers or environment values. In `repos open` the
statuses cover exactly the names the result shows, within its 8 KiB. Context Kit
never registers, installs, configures or removes a declared server (it never runs
`mcp add` or `mcp remove` for one); register it yourself through the agent. Gemini
CLI, Copilot CLI and Cursor are not asked.

### A new machine

`setup --from <workspace-git-url>` clones the workspace, installs it and runs
`repos setup` with its defaults (see `addons-and-install`). Once the workspace is on
the machine, one command makes every listed repository active:

```sh
npm run hub -- repos setup                       # scan ~ two levels deep, report the rest
npm run hub -- repos setup --scan ~/code --scan ~/work --depth 3
npm run hub -- repos setup --clone room,studio   # also clone these two
npm run hub -- repos setup --ask                 # ask about each one still missing
```

It scans each `--scan` directory (default your home directory) to `--depth`
(default 2), then clones the repositories `--clone` names. On a terminal, or with
`--ask`, it then asks about each repository still missing: type a path to record
that checkout, `clone` to clone it into `~/<name>`, `clone <path>` to clone it
there, or nothing to skip it. A wrong path is reported and asked again. It never
clones a repository you didn't name or answer `clone` for. Prompts go to stderr and
the JSON result to stdout: what was `recorded`, `cloned`, `located`, `skipped` or
`failed`, and each repository still `missing` with its `repos locate` and
`repos clone` commands. Remotes are shown only as host/owner/name, so a token in
a remote URL never reaches the output, and a failed clone says only whether it was
authentication, not found, the network or git. It ends by refreshing the installed `my-repos` skill; if
none is installed yet, it says to run `agents install`.

### Worktrees

A linked worktree (`git worktree add`) is never recorded. When `repos scan` or
`repos setup` finds one, it records the main checkout `git worktree list` reports
(the result names the worktree as `worktree`). When there's no main checkout to
record, it records nothing and lists the worktree under `skipped` with the reason:
a worktree of a bare repository, of a main checkout that was deleted, or of a
`--separate-git-dir` checkout (git reports its git directory, not its checkout, as
the main worktree; record that checkout with `repos locate`). A path answered at a
`repos setup` prompt is treated the same way.

## The my-repos skill

When any repositories are registered, core generates a `my-repos` skill and
`agents install` installs it. Agents choose skills by their descriptions, so the
description names your repositories, and agents pick it up when you mention one
from any directory. Its body gives each upstream, alias, keyword and local path
and tells agents not to search the filesystem. It tells them to open a mentioned
repository first, with the exact `repos open <id>` launcher command for each one
(or the `open_repo` tool), adding `--role <role>` when reviewing with a role, then
to read the instruction files and concept the result points at. Nothing from a
repository's `context` is copied into the skill, so its frontmatter and body don't
change when `context` does. `repos locate`, `clone`, `scan` and
`setup` update installed copies at once.

A skill description holds at most 1,024 characters, counted as Unicode code points,
fixed text included. The description names every repository first, by its title
(or its first alias when the title is over its bound, or else its id) with its
first alias. Then it adds names in rounds while they fit: every repository's second
alias in id order, then every third, and so on, then keywords the same way. A name
that doesn't fit is skipped, and a shorter one after it may still fit. `repos sync`
and `agents install` list what was skipped under `skipped`, by repository id;
nothing is dropped silently, and the body still lists every name. To get a skipped
name into the description, shorten names or drop ones nobody uses.

When even those first entries don't fit one description, the skill splits into
the fewest shards that hold them, `my-repos`, `my-repos-2` and so on. Repositories
stay in id order, and the split is balanced so every shard has about the same
room left for further names. Each shard's description says `(1 of 2)` and its body lists
its own repositories and names the other shards. Shards are installed, updated and
removed like the skill itself, so removing repositories folds them back into one.

Repositories from mounted hubs are listed too, as `<mount>:/<concept-id>` with
their mount; names they dispute, recovery for mounts not fetched here and how one
upstream registered twice is one repository are in [mounts](mounts.md#repositories-from-mounts).

Generated skills use only the standard Agent Skills frontmatter keys (`name`,
`description` and `metadata`). `npm run skills-ref` in the toolkit checks rendered
skills with the reference validator when `uv` is installed.

The skill is generated from the Repository concepts; don't edit it. After changing
them (a new repository, new aliases, a pull), run `repos sync`. It rebuilds the
skill's description, metadata and list and updates every installed copy, without
re-registering MCP servers. Until then `agents status` reports the skill `stale`.

You rarely need to: when the workspace is a git checkout, `agents install` adds
`post-merge` and `post-rewrite` hooks that run `repos sync` after every pull, so
repositories someone else registered reach your agents automatically. The hooks
are per machine (they live in `.git/hooks`, not in the workspace), so each machine
gets them from its own `agents install`.

## Reaching the workspace from anywhere

The skill never says `cd` into the workspace. It names one operation for resolving a
repository (`open_repo`, `repos open`): as a tool of the workspace's MCP server, by the
name it is registered under, and as a command of the `context-kit` launcher. Every
other command it gives, such as `repos clone`, `repos locate`, `read` and
`repos sync`, also runs through the launcher.

`agents install` writes the launcher to `$XDG_BIN_HOME/context-kit`, or
`~/.local/bin/context-kit` without it. It is a small managed script that runs this
workspace's pinned core with `--root <workspace>` from any directory, using this
machine's Node by absolute path. The skill always names it by that absolute path,
because agent apps started outside a shell often lack its directory on `PATH`. At a
terminal, `context-kit` alone works once the directory is on `PATH` (and no other
`context-kit` comes first); until then `agents status` reports `onPath: false`
with the line to add to your shell profile. Install never overwrites a `context-kit` it didn't
write (`conflict`, unless `--force`) and never writes through a symlinked
directory below `HOME` (`refused`); either way the skill then names the core by
path instead. Uninstall removes the launcher when it is unchanged and no agent
items remain.

**One workspace per user.** The launcher, `my-repos` and `my-hubs` belong to one workspace
on a machine. Every workspace has a hub, so every one generates `my-hubs`. When either belongs to another workspace that still exists,
`agents install` fails with `WORKSPACE_CONFLICT`, naming it, before writing
anything. `--force` takes over the launcher and routing skills and leaves the
other workspace's other items, such as its MCP server and hooks, alone (bundled
skills of the same name are replaced, as `--force` always does). Keep the
repositories you work on in one workspace's hubs.

**Moving a workspace.** After you move or rename the workspace directory, the
skill's text still works, but what it points at doesn't: `agents status`, run from
the new location, reports the MCP registrations, launcher and skills `moved`,
naming the old path, and the launcher fails with `WORKSPACE_MOVED`. Run
`npm run agents -- install` once in the new location. It rewrites the launcher,
re-registers the MCP server (removing the registration under the old name, which
follows the directory name), reinstalls the skills and replaces the merge
tripwire's entry. Any tripwire entry whose script no longer exists is removed too.
