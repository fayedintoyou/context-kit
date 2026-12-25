# Context Kit

Context Kit is one way to keep working context for your projects and topics in a Git repository you own and share it across coding agents and chat clients. Every connected tool reads from the same repository and writes notes back, so the working directory and the client stop mattering.

From any directory, naming a registered project lets a coding agent find its local checkout, or clone it if it is missing, and start working. Over a remote MCP server, Claude, ChatGPT and Gemini read the same hubs for projects or general topics and capture notes back.

Each hub is a folder of plain Markdown in the [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format) (OKF) v0.2, with provenance and freshness metadata so other OKF tools can read it. Context Kit ships a CLI and MCP server as one executable per platform for macOS, Linux and Windows. Optional addons supply working methods such as application specs shared across repositories, independent review, reflection and behavior maps; the hubs themselves work without them. Sharing a format does not imply sharing data or credentials.

## Start here

- Personal context belongs in your own workspace (see [Your own workspace](#your-own-workspace)); this repository ships only the tool and a fictional example.
- For the preferred plan/review/implement loop, use [Independent review](skills/independent-review/SKILL.md).
- For a business-domain example, read [Fictional onboarding](examples/onboarding/README.md).
- For the manifest contract, read [Format](docs/format.md).
- For how behavior is tested, read [Testing](docs/testing.md).
- For the next increments, read [Next steps](docs/next.md).

## Try it

Requires Node.js 22 or newer. Install the pinned dependencies (the MCP SDK, Zod and
OpenSpec) with `npm ci`.

```sh
node bin/hub.mjs list
node bin/hub.mjs context example/onboarding
node bin/hub.mjs validate
npm test
```

`context-kit help` lists help topics (`help <topic>` shows one); agents get the
same help through the `help` MCP tool and the core `context-kit` skill.

Output is JSON. `context` returns a hub's curated starting documents in manifest
order. To explore further, browse progressively: `browse <hub-id> [directory]`
lists one directory (concepts with OKF type, title, description and trust, plus
subdirectories and the index), and `read <hub-id> <concept-id>` opens one concept
with its outgoing links classified, so you follow only what you need. `search`
covers every concept. It does not perform semantic retrieval, execute instructions, fetch remote
sources, or include linked hubs automatically. Commands work from any directory.

## Install

Setting up a machine with a coding agent? Point it at [SETUP.md](SETUP.md): step by
step, it joins your existing workspace or creates one, on macOS, Linux or Windows.

Context Kit is a core plus optional addons, installed into your agents from your
own workspace (an instance of this core, usually a private repository). It ships as
one executable per platform (macOS, Linux and Windows; see [Releases](docs/release.md)),
so a machine needs no Node.js: download `context-kit-<os>-<arch>` from a release, check
it against `SHA256SUMS`, and run it ([SETUP.md](SETUP.md) has the commands for each
system):

```sh
chmod +x context-kit-<os>-<arch>
./context-kit-<os>-<arch> setup ~/context --addons reflect,review --agent claude,codex
```

With Node.js 22 or newer, `npx` does the same:

```sh
npx -y github:fayedintoyou/context-kit#v0.3.1 setup ~/context --addons reflect,review --agent claude,codex
```

On another machine, `setup --from <workspace-git-url>` joins that workspace instead:
it clones it, installs the core it pins, installs it into your agents and records
this machine's checkouts of its repositories. Running it again brings the clone up to
date when it safely can and repairs the install.

`setup` creates the workspace pinned to the core's release. The executable puts
itself in its store, and npx runs `npm install`. Then it installs the core into Claude
Code and Codex: the enabled addons' skills are installed
where those agents read them, and one MCP server for the workspace is registered
through each agent's own CLI.

`--agent` takes `claude`, `codex`, `gemini` (Gemini CLI), `copilot` (GitHub
Copilot CLI), `cursor` or `all` (default `claude,codex`). Skills go to the fewest
locations that cover the agents you select: Claude Code's `~/.claude/skills` (or
`$CLAUDE_CONFIG_DIR/skills`) when Claude Code is selected, and one shared copy in
`~/.agents/skills`, which Codex, Gemini CLI, Copilot CLI and Cursor read, when any
of them is. Cursor also reads `~/.claude/skills`, so with Claude Code alone it
needs no second copy; when it does see two, install warns, since Cursor documents
no precedence. Shared copies keep only the Agent Skills standard frontmatter keys,
and uninstalling one agent keeps them while another still uses them. The MCP
server is registered through `claude`, `codex` and `gemini mcp add`, and as one
entry in Copilot CLI's `~/.copilot/mcp-config.json` and Cursor's
`~/.cursor/mcp.json`, edited in place so your other entries and formatting stay;
a config file with comments or invalid JSON is refused untouched. The `help
addons-and-install` topic has the harness table and its sources, and the narrow
races install can't close (install while the harness isn't running); OpenCode and
Antigravity CLI come later. Reinstalling for Codex moves the copies an
older core put in `$CODEX_HOME/skills` to `~/.agents/skills`, removing each only
after its replacement is in place and matches; one you edited is kept and reported.

It runs natively on Windows too, from PowerShell, cmd or Git Bash: install also
writes a `context-kit.cmd` launcher beside `context-kit`, and finds `claude.exe` and
npm's `.cmd` shims (Codex, Gemini CLI) on `PATH`. In Windows PowerShell 5.1, run
`npx.cmd` rather than `npx`, which the default execution policy blocks.

| Addon | Gives you |
|---|---|
| `core` (always) | OKF hubs, progressive `browse`/`read`, `search`, `capture`, skills |
| `specs` | OpenSpec specs from repositories and shared stores, structural audits, gardening signals, change progress and review skills |
| `maps` (opt-in) | Behavior maps: journeys of what a person sees, citing specs, checked and rendered as Mermaid |
| `reflect` | Turn a conversation's learnings into reviewed edits on skills and hubs |
| `review` | Independent plan and output review |

Your own skills are addons too: put `addons/<name>/addon.json` (`name`,
`description`, `skills`) and `addons/<name>/skills/<skill>/SKILL.md` in your
workspace and enable it. Enabled addons live in `context-kit.json`; `--addons
none` gives just the core, and opt-in addons such as `maps` are enabled only when
named (`--addons maps,specs`).

A workspace can also say how you want agents to work, once for every tool and
machine: Markdown pieces in `guidance/`, each naming the tools and systems it is for.
`agents guidance` writes what each of Claude Code, Codex and Antigravity gets to a file
of its own, never editing one you wrote; the pull hook keeps it current; other tools and
chat apps read it with `get_guidance`. See [Format](docs/format.md#guidance).

Every new session in Claude Code and Codex also starts with a **session brief**: your
repositories with their paths on this machine, your hubs, projects in your home directory
the workspace doesn't have yet, and how to keep both current. `agents install` adds the
session-start hook; Codex runs it once you trust it (`/hooks` in Codex, or
`agents install --trust-codex-hook`). `context-kit session` prints the same text, and
[`session-ignore.txt`](docs/format.md#session-ignoretxt) names folders to leave out.

From inside a workspace:

```sh
npm run agents -- install [--agent claude,codex] [--scope user|project] [--link] [--allow-write]
npm run agents -- status
npm run agents -- uninstall
```

`install` is a sync: rerun it after changing addons or upgrading the core, and it
adds, updates and removes what it installed. It never overwrites or removes a skill
it did not create or that you edited (`--force` overrides). `--link` symlinks
skills so edits to one you are iterating on apply immediately. Project scope puts
skills in the project and keeps the MCP server private to it (Codex needs
`--global-mcp`). Restart your agent after changing addons so its MCP server
reloads them.

Agents find your repositories through the generated `my-repos` skill, whose
description names them. `repos open <repo>` (MCP `open_repo`, stdio only) starts
work in one call: it resolves the repository to this machine's checkout and
returns its `AGENTS.md`/`CLAUDE.md` files and a small tree of tracked files. `--global-rule` is an optional extra for Claude Code: a
short user rule, `~/.claude/rules/context-kit.md`, that says how repositories
resolve from any directory, without listing them. Later installs keep it until
`--no-global-rule` or `uninstall`; other agents report it `unsupported`.

## Your own workspace

`init <new-directory>` creates a workspace without installing it. Your context
lives there, never in this toolkit: it pins this core in `package.json`, so
upgrades are deliberate, and bundled skills are referenced as `kit:<name>`.

`capture <hub-id> <title>` writes stdin as a new unreviewed note in that hub's
`inbox/`, without committing. `search`, `context`, `browse` and `read` include the
workspace's own hubs' notes by default, marked unreviewed; `--no-inbox` leaves them out
and `--inbox` adds mounted hubs' notes. Outside an instance, select a workspace with `--root <directory>` or
`CONTEXT_KIT_ROOT`; with neither, commands read this checkout and capture is
refused.

A hub kept in another git repository can be mounted next to your own:
`mounts add <name> <source> [--ref <ref>] [--path <dir>]` pins it to a commit in
`context-kit.json`, `mounts fetch` fetches exactly the pinned commits on another
machine, and `mounts` lists them with their status and trust counts. Sources never
carry credentials; private ones use your git credential helpers or SSH. A
mounted hub's Repository concepts reach `repos` and `my-repos` as
`<mount>:/<concept-id>`, mapped to this machine's checkouts, and every MCP client
you admit (stdio or HTTP) sees mounted content like your own hubs. See
`help mounts`.

## Agents over MCP

`npm run mcp` in an instance, or `node bin/mcp.mjs --root <workspace>`, serves the same operations to a local MCP
client over stdio. The root is fixed at startup. Capture is offered only with
`--allow-write`.

The same server also speaks Streamable HTTP, for a client on another machine or a
tunnel: `CONTEXT_KIT_MCP_TOKEN=<32+ characters> node bin/mcp.mjs --root <workspace> --http <port>`
serves `/mcp` with exactly the stdio server's tools, prompts and coded errors, and
writes one JSON line with its URL to stderr when it is listening (`--http 0` picks a
free port). It never runs without the token, which is read only from the
environment and sent as `Authorization: Bearer`, and it listens on `127.0.0.1`
unless `--host` says otherwise. Requests whose `Host` is not the server's own
address or a `--public-host` (repeatable; the tunnel's hostname), or that carry an
`Origin` not given with `--allow-origin` (repeatable), get 403 before the token is
checked. Each initialized client has a session, so captures name that client; sessions end
on `DELETE` or after `--session-idle` seconds (default 1800), and `--max-sessions`
(default 16) bounds them, with 503 beyond. `GET /mcp` answers 405.

To reach a workspace from ChatGPT, Gemini or a Claude connector, put the HTTP server behind
a Cloudflare Tunnel and the OAuth edge in `edge/cloudflare/`, a Cloudflare Worker
that shows a consent page per client, signs you in with GitHub and admits only the
GitHub user IDs you list. [Remote access](skills/context-kit/references/remote.md) (`help remote`) walks through it.

## Specs

`specs list|read <id>|audit|garden` read a repository's canonical OpenSpec specs through
the pinned OpenSpec CLI. Pending change deltas are not canonical. Specs may also
live in a shared OpenSpec store used across repositories: `specs stores` lists the
stores hubs declare, and `--store <id>` reads one. A repository's own listing and
audit also show stores it references, kept separate. Audits are structural;
[audit-canonical-specs](skills/audit-canonical-specs/SKILL.md) describes the
evidence-based semantic review. `specs garden` reports size, history, locks,
lexical overlap, trace and optional taxonomy checks;
[garden-canonical-specs](skills/garden-canonical-specs/SKILL.md) investigates those
signals and proposes one maintenance change for review.

Large changes can be delivered in slices: `slices.yaml` in the change plans
independently mergeable PRs, and commits carry `OpenSpec-Change`/`OpenSpec-Slice`
trailers. `specs status|next|slice|reconcile <change>` derive progress, hand out
work packets for ready slices and list facts for reconciliation, for the
repository's changes or, with `--store <id>`, a store's, whose slices land in
its parties' checkouts recorded with `repos locate`;
[slice-change](skills/slice-change/SKILL.md) writes the plan and
[reconcile-change](skills/reconcile-change/SKILL.md) checks what was built. See
[docs/delivery.md](docs/delivery.md).

Finished changes are archived after merge, not in PRs: the reusable
[openspec workflow](.github/workflows/openspec.yml) runs `specs archive --ready`
on every push to the default branch, tests the result and pushes the archive, and
fails pull requests that edit `openspec/specs/` directly or whose changes would not
archive into valid canonical specs (`specs archive --rehearse`).

## Maps

A behavior map (statechart-like) shows a journey the way the person living it
experiences it, *A teammate posts → What kind of post is it? → The room shows a
number badge*, with every state citing the spec behaviors behind it. An agent
drafts `maps/<name>.md` with the [behavior-map](skills/behavior-map/SKILL.md)
skill; Context Kit checks it deterministically. `maps behaviors --source openspec`
lists what a map can cite, with fingerprints. `maps check` reports structure,
citation, coverage and plain-language label problems (`--strict` for CI), and
`maps render` draws it as Mermaid or JSON, byte-identical for the same inputs;
`--write` puts the diagram in the map file so GitHub shows it. Nothing is executed
and MCP never writes maps. See [docs/maps.md](docs/maps.md).

## Contribute

Update the relevant hub when work changes its understanding. Keep source links
near claims and distinguish an explicit preference from an agent inference in
plain language. Useful corrections belong here; routine execution logs do not.
Git diffs make changes reviewable. Use a PR when the collaboration calls for one.

Durable documents live in Git. Credentials and disposable execution state do
not. Live services remain authoritative for their own state; avoid a second copy
that quietly becomes stale.

Skills are repository artifacts, not globally installed skills. Hubs declare
them (`kit:<name>` for skills bundled here), `skills` lists them, and
`read-skill <hub> <reference> [--file <path>]` reads a skill or its reference
files. The MCP server also offers every declared skill as a prompt, so a client
can invoke it directly; Claude Code shows them as `/mcp__<server>__<skill>`.

Bundled skills: `context-kit` (help for using Context Kit, always installed), `independent-review` (plan and output review),
`audit-canonical-specs` (evidence-based spec audits), `garden-canonical-specs`
(spec maintenance proposals), `slice-change` and `reconcile-change` (delivering a
change in slices), `behavior-map` (drafting behavior maps) and `reflect` (three
parallel reviewers turn a conversation's learnings into proposed edits on skills
and hub knowledge, applied only after approval). Improve them with `reflect`
itself.
