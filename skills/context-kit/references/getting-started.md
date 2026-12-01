# Getting started

Context Kit has two parts:

- **The core toolkit** (this repository): the CLI, the MCP server, bundled skills
  and addons. It holds no personal content.
- **Your workspace**: a directory, usually its own private Git repository, that
  holds your hubs and pins a version of the core in `package.json`.

## Set up

The core ships as one executable per platform, so a machine needs no Node.js. Download
`context-kit-<os>-<arch>` (and `SHA256SUMS`, to check it) from a GitHub release, make it
executable, then run it (`SETUP.md` has the exact commands for each system):

```sh
chmod +x context-kit-<os>-<arch>
./context-kit-<os>-<arch> setup ~/context --addons reflect,review --agent claude,codex
```

This creates `~/context` pinned to that release, puts the executable in your data
directory's store, and installs the enabled skills and an MCP server into Claude Code
and Codex. Restart the agents afterwards. To create a workspace without installing it:
`context-kit init <dir>`.

With Node.js 22 or newer, `npx` runs the same setup:

```sh
npx -y github:fayedintoyou/context-kit#v0.2.1 setup ~/context --addons reflect,review --agent claude,codex
```

Already have a workspace on another machine? Join it here with one command (see
`addons-and-install`):

```sh
./context-kit-<os>-<arch> setup --from <workspace-git-url> --agent claude,codex
```

`SETUP.md` at the root of the Context Kit repository walks an agent through a new
machine, step by step, on macOS, Linux and Windows.

## First commands (inside the workspace)

```sh
npm run hub -- list                           # hubs in this workspace
npm run hub -- browse personal/main           # what a hub holds
npm run hub -- read personal/main README      # one concept
npm run hub -- search "deploy"                # text across every concept
echo "Idea" | npm run hub -- capture personal/main "Title"   # an unreviewed note
npm run validate                              # check every hub
```

Output is JSON. Run `context-kit help` for the topic list.

Register the repositories you work on so agents go straight to them (see
`repositories`): `npm run hub -- repos add <hub> <github-url> --alias <names>`, or
`repos setup` on a new machine to find, locate or clone the repositories already listed.
A hub can be personal or shared by a team through Git; both work the same way.

## Upgrade

Change the `context-kit` dependency in the workspace's `package.json` to a newer
commit, then `npm install`, `npm run validate` and `npm run agents -- install`.
