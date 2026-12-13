# Roadmap

Knowledge is OKF-based so personal and team hubs can be federated, with tunable
freshness and progressive disclosure, maintained in an agent-friendly wiki shape.
Each step is its own OpenSpec change with linked end-to-end tests.

1. **Progressive disclosure** (done): browse a directory, read a concept by its
   OKF ID, follow classified links, search every concept.
2. **Freshness policy** (done): per-hub, per-type maximum ages so each read says
   `read`, `verify` or `refresh`, and why, from OKF `stale_after`, `generated`
   and `verified`.
3. **Federation** (done): a workspace mounts other personal or team bundles,
   read-only and pinned, with namespaced concept IDs (`team-data:/tables/orders`)
   and per-bundle provenance and trust. Links that leave a hub (`outside`) become
   resolvable when a mount names their target, and mounted Repository concepts
   reach `repos` and `my-repos` with each machine's own checkouts.
4. **Wiki upkeep**: agents promote inbox notes into concepts, regenerate
   `index.md`, append `log.md`, and lint for broken links, orphans and stale or
   unverified concepts.

Also done: remote MCP over HTTP behind an OAuth edge, so ChatGPT and Claude on a phone
or the web reach a workspace ([remote access](../skills/context-kit/references/remote.md)),
with Gemini's redirects shipped and the live check against the consumer app pending,
addons with an agent installer for Claude Code and Codex, the `reflect`
skill, canonical spec auditing and gardening (read-only signals plus reviewed
maintenance changes), delivering changes in slices with derived progress and
reconciliation ([delivery](delivery.md)), help through the core `context-kit` skill,
and behavior maps drafted from OpenSpec specs, linked-intent development specs or a
hub's concepts (a team's or persona's working states), pinned, checked and rendered
as Mermaid ([maps](maps.md)). Next for maps (`behavior-maps`): declared and
test-derived status in the diagram; later, read-only maps of mounted hubs.

## Decisions

Agreed defaults, 2026-10-17:

- Federation mounts are pinned git dependencies, upgraded deliberately (like an
  instance pins the core), not live checkouts. Mounts never live inside a hub
  directory.
- Agents write curated concepts only as `status: draft` with no `verified`; a
  person promotes and verifies them.
- A concept with no `stale_after` and no matching freshness rule is read directly;
  stricter rules are set per type.
- The core is written for Node, and the same source ships as a single executable built
  with `bun build --compile` (done: `single-binary`, [releases](release.md)). It
  carries its own files and a bundled OpenSpec, so a new machine needs no Node.js, and
  the end-to-end suite runs against both.
- Installs use `setup` and `agents install`, from the executable or with npx. Both
  follow the workspace's release pin. Native plugin marketplaces are an option for
  distribution later (Codex also reads Claude-format marketplaces).

## Later

Tailscale hosting as an alternative to the Cloudflare Tunnel, interactive pages, and
adapters for external services. Live services stay authoritative for their own state.
