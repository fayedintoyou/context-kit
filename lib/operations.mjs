import { createInterface } from 'node:readline';
import { basename, dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import * as workspace from './workspace.mjs';
import { openSpec, storeIdSchema } from './specs/openspec.mjs';
import { loadHubs } from './hubs.mjs';
import { loadAddons, enabledOperations } from './addons.mjs';
import { gardenSpecs } from './specs/garden.mjs';
import { auditSpecs } from './specs/audit.mjs';
import { archivable, archiveReady, rehearseArchive } from './specs/archival.mjs';
import { changeStatus, nextSlices, readSlice, reconcileChange } from './specs/progress.mjs';
import { loadParties, labelContracts } from './specs/parties.mjs';
import { fail } from './files.mjs';
import { help } from './help.mjs';
import * as repos from './repos.mjs';
import * as repoContext from './repo-context.mjs';
import * as mounts from './mounts.mjs';
import { installedSkillDirectories, mcpAvailability, refreshAgentGuidance, refreshGeneratedSkills } from './install.mjs';
import { SYSTEMS, TOOLS, clientTool, composeGuidance, currentSystem, validateGuidance } from './guidance.mjs';
import { landPullRequest } from './landing.mjs';
import { listBehaviors } from './behavior/sources.mjs';
import { evaluationInstant } from './behavior/hub.mjs';
import { listMaps, checkMaps, renderMap, writeDiagram, pinMap, mapName } from './behavior/maps.mjs';

const id = z.string().min(1).max(200);
// Three states, deliberately without a default: omitted reads the workspace's own hubs' inbox
// notes (not a mount's), true reads every hub's, false reads none.
const includeInbox = z.boolean().optional().describe('Inbox notes are unreviewed. Omit to include the workspace\'s own hubs\' inbox notes (never a mounted hub\'s); true also includes mounted hubs\' notes; false leaves every inbox out.');
// How an error names the way to request the inbox: the CLI's flag, or the MCP argument.
const inboxHint = selection => selection.source === 'cli' ? '--inbox' : 'includeInbox true';
// Repository names are bounded in code points (a code point is at most two UTF-16 units).
const bounded = max => z.string().trim().min(1).max(max * 2).refine(value => [...value].length <= max, `at most ${max} characters`);
const repoTitle = bounded(repos.TITLE_MAX).refine(repos.safeTitle, repos.TITLE_RULE);
const repoAlias = bounded(repos.NAME_MAX).refine(repos.safeName, repos.NAME_RULE);
const repoDescription = z.string().trim().min(1).max(500).refine(repos.safeText, repos.TEXT_RULE);
const role = z.string().min(1).max(200).optional().describe('A role the repository declares, such as reviewer: its exclude globs and omitted pointers are withheld (counted, never named) and its own pointers added.');
const checkMcp = z.boolean().default(false).describe('Also ask Claude Code and Codex, through each one\'s own mcp get, whether each declared MCP server is registered: available, missing, or unknown with a fixed code. Off by default; nothing is ever registered or installed.');
// The availability probe for open_repo and context_pack, only when asked: from the checkout, or
// with no checkout every status unknown (CHECKOUT_MISSING) and no CLI run.
const mcpProbe = a => a.checkMcp ? (names, checkout) => mcpAvailability(names, checkout ? { cwd: checkout } : { reason: 'CHECKOUT_MISSING' }) : null;
const openClone = z.boolean().default(true).describe('Clone a missing workspace repository to ~/<name> and record it, as the CLI does. Only a server started with --allow-write clones; otherwise the result is missing with clone.code WRITE_DISABLED. False never writes and adds no clone field.');
const scanDepth = z.number().int().min(0).max(6); // repos.SCAN_DEPTH_LIMIT; literal so an import cycle can't reach it early
const change = storeIdSchema.describe('Active OpenSpec change in the workspace repository, or in the store when one is given.');
const store = storeIdSchema.optional().describe('Shared OpenSpec store declared by a hub; omit for the workspace repository.');
const at = z.string().max(64).optional().describe('Evaluation instant for freshness, ISO 8601 with an offset (2026-03-01T09:00:00Z); the current time when omitted.');
// Spec commands work on any repository; one without hubs simply declares no stores.
async function hubStores(root) {
  let hubs;
  try { hubs = await loadHubs(root); }
  catch (error) { if (error.code === 'NO_HUBS') return []; throw error; }
  return hubs.flatMap(hub => (hub.manifest.specStores ?? []).map(storeId => ({ storeId, via: 'hub', hub: hub.manifest.id })));
}
// Callers may pick only stores the workspace owner declared in a hub manifest or that
// the workspace repository references in its OpenSpec config.
async function specSource(selection, storeId) {
  if (storeId === undefined) return openSpec(selection.root);
  if (!(await hubStores(selection.root)).some(declared => declared.storeId === storeId)) {
    let references = [];
    try { references = await openSpec(selection.root).references(); } catch { /* Not an OpenSpec repository. */ }
    if (!references.some(reference => reference.storeId === storeId && reference.status === 'available')) {
      fail('UNKNOWN_STORE', `Store is neither declared by a hub nor referenced by the repository: ${storeId}`);
    }
  }
  return openSpec(selection.root, { store: storeId });
}
// Available references become store sources with what read returns (their specs by default);
// anything unreadable degrades to a warning.
async function referencedSources(selection, source, read = store => store.list()) {
  const sources = [];
  const warnings = [];
  for (const reference of await source.references()) {
    if (reference.status !== 'available') { warnings.push(reference); continue; }
    const store = openSpec(selection.root, { store: reference.storeId });
    try { sources.push({ storeId: reference.storeId, source: store, specs: await read(store) }); }
    catch (error) {
      warnings.push({ storeId: reference.storeId, status: 'warning',
        issues: [{ severity: 'warning', code: error.code || 'ADAPTER_FAILED', message: error.message }] });
    }
  }
  return Object.assign(sources, { warnings });
}
async function withSource(selection, storeId, read) {
  const source = await specSource(selection, storeId);
  const result = await read(source);
  return { root: source.root, source: source.source, ...result };
}
// Delivery runs where a change is planned: the workspace repository, or the root of a store
// chosen under the same declared-or-referenced rule as spec reads. That root is the plan root;
// the workspace root, whose registry records the party checkouts, is passed on as well. A store's
// results name it as their source.
async function withPlan(selection, storeId, run) {
  if (storeId === undefined) return run(selection.root, openSpec(selection.root), selection.root);
  const source = await specSource(selection, storeId);
  await source.changes(); // A store's root is known once OpenSpec has resolved it.
  const { root, ...result } = await run(source.root, source, selection.root);
  return { root, source: source.source, ...result };
}
// localPaths: the result fields holding a path on this machine, beside localOnly. Over HTTP the
// adapter renames each to servingMachine<Field> and names the machine (lib/mcp/paths.mjs); stdio
// and the CLI get results untouched. Every result's top-level root is declared for all operations
// (localPathFields). A dotted field with * covers every array item; { field, local: true } covers
// a field that holds a path only sometimes (a mount source: a remote URL, or a local path).
const MOUNT_SOURCE = { field: 'source', local: true };
const SPEC_SOURCE = ['source.path'];
const SNAPSHOT = ['snapshot.gitRoot', 'referenced.*.snapshot.gitRoot', 'referenced.*.source.path'];
// Free text that may quote a local path ({ text: true }): remedies naming a party checkout, and
// reasons naming an installed skill's directory.
const text = fields => fields.map(field => ({ field, text: true }));
const SKILL_RESULTS = ['skills.*.path', { field: 'skills.*.source', local: true }, ...text(['skills.*.reason'])];
const REMEDIES = text(['remedies.*', 'repos.*.remedies.*', 'slices.*.remedies.*', 'packets.*.remedies.*', 'status.repos.*.remedies.*', 'status.slices.*.remedies.*', 'changes.*.blockers.*.slices.*.remedies.*']);
const PARTY_CHECKOUTS = ['repo.checkout', 'repos.*.checkout', 'slices.*.repo.checkout', 'packets.*.repo.checkout', 'status.repos.*.checkout', 'status.slices.*.repo.checkout', ...REMEDIES];
const definitions = {
  help: { standalone: true, description: 'Context Kit help: with no topic, list topics; with a topic, return it. Start here when unsure how to use Context Kit.',
    schema: z.object({ topic: z.string().regex(/^[a-z0-9-]+$/).max(60).optional() }).strict(), run: (s, a) => help(a.topic) },
  list_hubs: { localPaths: [{ ...MOUNT_SOURCE, field: 'hubs.*.mount.source' }], description: 'List available context hubs: the workspace\'s own, then mounted hubs from other repositories (with their mount provenance).', schema: z.object({}).strict(), run: s => workspace.listHubs(s.root) },
  get_context: { localPaths: [{ ...MOUNT_SOURCE, field: 'mount.source' }], description: 'Read a hub\'s curated starting documents, then, for a workspace hub, its newest captured inbox notes in a separate block marked unreviewed (whole notes within 16 KiB, at most 20, each with generatedBy and capturedAt; next names browse_hub on inbox for the rest). includeInbox false leaves them out; true also reads a mounted hub\'s notes, with a larger bound. To explore beyond them, use browse_hub.',
    schema: z.object({ id, includeInbox }).strict(), run: (s, a) => workspace.getContext(s.root, a.id, a.includeInbox) },
  search_context: { localPaths: [{ ...MOUNT_SOURCE, field: 'results.*.mount.source' }], description: 'Literal case-insensitive text search across every concept, with concept IDs and line references. Inbox notes (unreviewed, marked inbox and reviewed false) are searched after every hub\'s concepts.',
    schema: z.object({ query: z.string().trim().min(1).max(200), includeInbox }).strict(), run: (s, a) => workspace.search(s.root, a.query, a.includeInbox) },
  browse_hub: { localPaths: [{ ...MOUNT_SOURCE, field: 'mount.source' }], description: 'Progressive disclosure, step 1: list one directory of a hub (start with path "") as child concepts with OKF type, title, description and trust, plus subdirectories and the index; a workspace hub\'s inbox directory and notes are listed too, marked unreviewed. Then read_concept on the IDs you need, or browse a subdirectory.',
    schema: z.object({ id, path: z.string().max(500).default(''), offset: z.number().int().min(0).max(100000).default(0), includeInbox }).strict(),
    run: (s, a) => workspace.browseHub(s.root, a.id, a.path, { includeInbox: a.includeInbox, offset: a.offset, hint: inboxHint(s) }) },
  read_concept: { localPaths: [{ ...MOUNT_SOURCE, field: 'mount.source' }], description: 'Progressive disclosure, step 2: read one OKF concept by ID (path without .md) with its trust summary and classified outgoing links; follow concept links with another read_concept. concept may instead be a result\'s ref, <hub-id>:/<concept-id> (such as shared:/tables/orders), with id omitted.',
    schema: z.object({ id: id.optional(), concept: z.string().min(1).max(700), frontmatter: z.boolean().default(false), includeInbox }).strict(),
    run: (s, a) => workspace.readConcept(s.root, a.id, a.concept, { includeInbox: a.includeInbox, frontmatter: a.frontmatter, hint: inboxHint(s) }) },
  list_addons: { description: 'List Context Kit addons (core plus optional functionality), their skills, and which are enabled in this workspace.',
    schema: z.object({}).strict(), run: async s => {
      // Core also provides the generated skills: my-repos when repositories are registered, my-hubs when the workspace has a hub.
      const generated = repos.generatedSkillNames(await repos.listRepositories(s.root), await repos.workspaceHubs(s.root));
      return { root: s.root, addons: (await loadAddons(s.root)).map(({ name, description, source, skills, enabled }) =>
        ({ name, description, source, enabled, skills: [...skills.map(skill => skill.name), ...(name === 'core' ? generated : [])],
          ...(name === 'core' && generated.length ? { generated } : {}) })) };
    } },
  list_repos: { localPaths: ['repositories.*.path'], description: 'List the user\'s registered repositories (Repository concepts) with upstream, aliases and this machine\'s local checkout path, or missing. Use it to find where to work on a repository instead of searching the filesystem.',
    httpDescription: 'List the user\'s registered repositories (Repository concepts) with upstream and aliases. Each one\'s servingMachinePath is its checkout on the serving machine (named by machine), not on yours, or null when missing there.',
    schema: z.object({}).strict(), run: async s => {
      const { root, repositories, warnings } = await repos.listRepositories(s.root);
      return { root, repositories: repositories.map(repos.listed), warnings };
    } },
  // localOnly: resolves a path or checkout on this machine, so it is offered over stdio and never
  // over HTTP, where the path would be the client's (remote-access / Local-only tools).
  which_repo: { localOnly: true, description: 'Which of the user\'s registered repositories an absolute path on this machine belongs to: the innermost git checkout containing it, matched by its remotes (origin breaks ties, else ambiguous), with the checkout\'s top, the path inside it, and whether it is the recorded checkout, a linked worktree of it, or unrecorded. Also names the hub when the path is in one. Records nothing.',
    schema: z.object({ path: z.string().min(1).max(4096).refine(value => isAbsolute(value), 'must be an absolute path').refine(value => !value.includes('\0'), 'must not contain NUL') }).strict(),
    run: (s, a) => repos.whichRepository(s.root, a.path) },
  // resolve: the one operation the routing skill names for finding a repository, as this tool
  // and as the launcher command given here. localOnly: it reads this machine's checkouts.
  // writesWhenAllowed: a read in this table (so a read-only server lists it), but with `clone` on it
  // writes when the server may, so the tool's readOnlyHint is false on a server started with --allow-write.
  open_repo: { localOnly: true, writesWhenAllowed: true, resolve: 'repos open <repo>', description: 'Start work on one of the user\'s repositories in one call: resolves an id, title, alias or upstream name to this machine\'s recorded checkout (how it resolved, ignoring the working directory) and returns pointers (path, size, SHA-256) to AGENTS.md/CLAUDE.md at the root and down to path, the repository concept, its declared verify commands (text, never run) and pointers (concepts without bodies, skills readable with read_skill, MCP names, plus those of areas containing path; areas, roles and packs summarized), and a bounded tree of tracked files (depth 2, at most 150 entries, the whole result within 8 KiB, truncated reported). Not checked out here: a workspace hub\'s repository is cloned to ~/<name> (hardened, never prompting) and recorded, and the result is located with clone: {status: cloned}; a checkout of its upstream already at ~/<name> is recorded instead (clone: {status: recorded}). A mounted hub\'s repository, an upstream other than https, ssh or a workspace local path, and an unsafe name are never cloned. Whatever is not cloned is status missing with the exact locate and clone commands, and clone says why (skipped, refused or failed, with a code). Cloning WRITES: it creates a directory under the user\'s home, records the checkout in the workspace\'s .state/checkouts.json and refreshes the generated my-repos and my-hubs skills in the agents\' skill folders. It happens only when the server was started with --allow-write; on a read-only server clone is skipped with code WRITE_DISABLED and nothing is written (the CLI\'s `repos open` clones). Pass clone false to never write (no clone field). A large clone can outlast an MCP client\'s timeout (10 minutes at most); the CLI is better for those. checkMcp adds mcpAvailability: per agent, each shown MCP name as available, missing or unknown. Read-only unless it clones.',
    schema: z.object({ repository: id, path: z.string().max(1000).optional().describe('Directory inside the checkout, relative to its root, such as services/billing.'), role, checkMcp, clone: openClone }).strict(),
    // CLI `--no-clone` and MCP `clone: false` are the same argument. The CLI always runs with writes
    // allowed; over MCP only a server started with --allow-write may clone (openRepository answers
    // WRITE_DISABLED, writing nothing, when it may not).
    run: (s, a) => repoContext.openRepository(s.root, a.repository, a.path, { role: a.role, checkMcp: mcpProbe(a), clone: a.clone, allowWrite: Boolean(s.allowWrite) }) },
  // localOnly: it reads this machine's checkout.
  context_pack: { localOnly: true, description: 'Build a repository\'s declared context pack, or default (the tree\'s depth-2 files and the repository\'s declared references), against this machine\'s recorded checkout: a canonical payload (repository, upstream, pack, role, HEAD commit, instruction files, matching tracked files with path, size, SHA-256 and binary flag but no content, missing and skipped counts, concept and skill references, MCP names, dirty, limits, truncated, withheld counts) and its SHA-256 hash, with annotations (checkout path, concept summaries and freshness, skill pointers, warnings) beside it, not hashed. Files stop before the one that would pass the file limit or byte budget (default 100 files and 512 KiB; budget only lowers it). seed adds OKF frontmatter for a draft ContextPack note. No checkout here: CHECKOUT_MISSING with the locate and clone commands. checkMcp adds annotations.mcpAvailability (per agent, each MCP name available, missing or unknown). Read-only.',
    schema: z.object({ repository: id, pack: z.string().min(1).max(200).describe('A pack the repository declares, or default.'), role,
      budget: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().describe('Byte budget for the listed files; lowers the pack\'s limit, never raises it. About 4 bytes per token.'),
      seed: z.boolean().default(false).describe('Also return OKF frontmatter for a working note about this pack.'), checkMcp }).strict(),
    run: (s, a) => repoContext.buildPack(s.root, a.repository, a.pack, { role: a.role, budget: a.budget, seed: a.seed, checkMcp: mcpProbe(a) }) },
  locate_repo: { cliOnly: true, write: true, description: 'Record where a registered repository is checked out on this machine.',
    schema: z.object({ repository: id, path: z.string().min(1).max(4096) }).strict(),
    run: async (s, a) => ({ ...await repos.locateRepository(s.root, a.repository, a.path), skills: await refreshGeneratedSkills(s.root) }) },
  clone_repo: { cliOnly: true, write: true, description: 'Clone a registered repository and record its checkout.',
    schema: z.object({ repository: id, path: z.string().min(1).max(4096).optional() }).strict(),
    run: async (s, a) => ({ ...await repos.cloneRepository(s.root, a.repository, a.path), skills: await refreshGeneratedSkills(s.root) }) },
  add_repo: { write: true, localPaths: ['repository.path', ...SKILL_RESULTS], description: 'Register one of the user\'s repositories in a hub (personal or shared): writes a draft Repository concept with its upstream, title and aliases, and lists it in the hub index. Use when the user asks to add or register a repository.',
    schema: z.object({ id, upstream: z.string().min(1).max(500), title: repoTitle.optional(),
      aliases: z.array(repoAlias).max(20).default([]), description: repoDescription.optional(),
      concept: z.string().min(1).max(200).optional() }).strict(),
    run: async (s, a) => ({ ...await repos.addRepository(s, { hub: a.id, upstream: a.upstream, title: a.title, aliases: a.aliases, description: a.description, concept: a.concept }),
      skills: await refreshGeneratedSkills(s.root) }) },
  add_repo_checkout: { cliOnly: true, write: true, description: 'Register a repository in a hub from a local checkout, recording its path.',
    schema: z.object({ id, path: z.string().min(1).max(4096), upstream: z.string().min(1).max(500).optional(), title: repoTitle.optional(),
      aliases: z.array(repoAlias).max(20).default([]), description: repoDescription.optional(),
      concept: z.string().min(1).max(200).optional() }).strict(),
    run: async (s, a) => ({ ...await repos.addRepository(s, { hub: a.id, upstream: a.upstream, path: a.path, title: a.title, aliases: a.aliases, description: a.description, concept: a.concept }),
      skills: await refreshGeneratedSkills(s.root) }) },
  sync_repos: { cliOnly: true, write: true, description: 'Rebuild the generated my-repos skill (and its my-repos-2, ... shards) from the Repository concepts and this machine\'s checkouts, and the my-hubs skill from the workspace hubs\' titles and keywords, update installed copies, and report names the descriptions had no room for.',
    schema: z.object({}).strict(), run: async s => {
      const { results, skipped, skills: generated } = await refreshGeneratedSkills(s.root, { report: true });
      const skills = generated.map(skill => `${skill.path}/SKILL.md`);
      return { root: s.root, skill: skills[0] ?? null, skills, results: [...results, ...await refreshAgentGuidance(s.root)], skipped,
        ...(skills.length && !results.length ? { next: 'Not installed in any agent yet; run agents install' } : {}) };
    } },
  scan_repos: { cliOnly: true, write: true, description: 'Record checkouts of registered repositories found in a directory or its subdirectories down to depth levels.',
    schema: z.object({ directory: z.string().min(1).max(4096), depth: scanDepth.default(1) }).strict(),
    run: async (s, a) => ({ ...await repos.scanRepositories(s.root, a.directory, { depth: a.depth }), skills: await refreshGeneratedSkills(s.root) }) },
  // Prompts on stderr, one stdin line per missing repository, when stdin is a terminal or ask is set.
  setup_repos: { cliOnly: true, write: true, description: 'Set up this machine: scan for checkouts, clone the repositories named, ask about the rest when interactive, and refresh the routing skill.',
    schema: z.object({ scan: z.array(z.string().min(1).max(4096)).max(20).default([]), depth: scanDepth.default(2),
      clone: z.array(id).max(100).default([]), ask: z.boolean().default(false) }).strict(),
    run: async (s, a) => {
      const lines = a.ask || process.stdin.isTTY ? createInterface({ input: process.stdin, crlfDelay: Infinity }) : null;
      const iterator = lines?.[Symbol.asyncIterator]();
      const tell = text => process.stderr.write(text + '\n');
      const ask = iterator && (async repository => {
        process.stderr.write(`${repository.title ? `${repository.title} (${repository.id}, ${repository.key})` : `${repository.id} (${repository.key})`} is missing. Path to its checkout, "clone", "clone <path>", or empty to skip: `);
        const { value, done } = await iterator.next();
        if (done) process.stderr.write('\n');
        return done ? null : value;
      });
      try {
        const result = await repos.setupRepositories(s.root, { scan: a.scan, depth: a.depth, clone: a.clone, ask, tell });
        const skills = await refreshGeneratedSkills(s.root);
        return { ...result, skills, ...(!skills.length && repos.generatedSkillNames(await repos.listRepositories(s.root), await repos.workspaceHubs(s.root)).length ? { next: 'Not installed in any agent yet; run agents install' } : {}) };
      } finally { lines?.close(); }
    } },
  list_skills: { description: 'List the skills declared by hubs, each once with its name, description and declaring hubs.',
    schema: z.object({}).strict(), run: s => workspace.listSkills(s.root) },
  read_skill: { description: 'Read a skill declared by a hub: its SKILL.md, or another Markdown file in the skill directory via file (for example references/<name>.md).',
    schema: z.object({ id, reference: z.string().min(1).max(300), file: z.string().min(1).max(300).default('SKILL.md') }).strict(),
    run: (s, a) => workspace.getSkill(s.root, a.id, a.reference, a.file) },
  // Guidance over HTTP is the chat text whatever the client says of itself, and a failure says
  // nothing: a piece's name, text or path never leaves the machine. standalone: the addon check
  // would name a local configuration file.
  get_guidance: { standalone: true, description: 'The person\'s own guidance on how to work, composed from the workspace\'s guidance/ pieces for one tool on this machine\'s system. tool is optional: without it, the connected client\'s declared name decides (claude-code, codex-mcp-client, gemini-cli-mcp-client, antigravity-client, cursor…, copilot…), and an unknown one gets the pieces that name no tools. Read-only; read at each call.',
    httpDescription: 'The person\'s own guidance on how to work, as written for a chat app with no shell or files. Takes no argument. Read-only; read at each call.',
    schema: z.object({ tool: z.enum(TOOLS).optional() }).strict(), httpSchema: z.object({}).strict(),
    run: async (s, a) => {
      if (s.transport !== 'http') {
        const { tool, system, text } = await composeGuidance(s.root, a.tool ?? clientTool(s.client));
        return { tool, system, text };
      }
      try { return { tool: 'chat', text: (await composeGuidance(s.root, 'chat')).text }; }
      catch { fail('GUIDANCE_UNAVAILABLE', 'Guidance is unavailable; run context-kit validate on the serving machine'); }
    } },
  show_guidance: { cliOnly: true, standalone: true, description: 'What one tool would get on one system, and the pieces it comes from.',
    schema: z.object({ tool: z.enum(TOOLS).optional(), system: z.enum(SYSTEMS).optional() }).strict(),
    run: async (s, a) => ({ root: s.root, ...await composeGuidance(s.root, a.tool ?? null, a.system ?? currentSystem()) }) },
  validate_hubs: { description: 'Validate manifests, links, paths and inbox structure.', schema: z.object({}).strict(), run: async s => {
    const result = await workspace.validateWorkspace(s.root, { transport: s.transport });
    const clashes = await mounts.mountNameClashes(s.root);
    if (clashes.length) fail('MOUNT_EXISTS', `context-kit.json: mounts named like a workspace hub: ${clashes.join(', ')}; run mounts remove <name>, then mounts add it under another name`);
    // Not over HTTP, where an error would name a local piece.
    if (s.transport !== 'http') await validateGuidance(s.root);
    return result;
  } },
  list_mounts: { localPaths: [{ ...MOUNT_SOURCE, field: 'mounts.*.source' }], description: 'List the hubs this workspace mounts from other git repositories: name, source, path, ref, pinned commit, status (fetched, unfetched or broken, with a reason), the mounted manifest\'s id and its concepts per OKF trust tier. Read-only; adding, fetching, upgrading and removing mounts are CLI-only.',
    schema: z.object({}).strict(), run: s => mounts.listMounts(s.root) },
  add_mount: { cliOnly: true, write: true, description: 'Mount a hub from another git repository: resolve the ref, fetch that commit, check it is a hub and pin it in context-kit.json.',
    schema: z.object({ name: z.string().min(1).max(64), source: z.string().min(1).max(500), ref: z.string().min(1).max(200).optional(), path: z.string().min(1).max(500).optional() }).strict(),
    run: (s, a) => mounts.addMount(s, a) },
  fetch_mounts: { cliOnly: true, write: true, description: 'Fetch every mount, or one, at its pinned commit into untracked state. Never moves a pin.',
    schema: z.object({ name: z.string().regex(mounts.MOUNT_NAME).max(64).optional() }).strict(), run: (s, a) => mounts.fetchMounts(s, a) },
  upgrade_mount: { cliOnly: true, write: true, description: 'Move a mount\'s pin, on request only: resolve its ref (or to, a ref or full commit), fetch and check that commit aside, then switch to it and report concepts and repositories added, removed and changed. check reports the same without moving the pin; a failure keeps the old pin and content.',
    schema: z.object({ name: z.string().regex(mounts.MOUNT_NAME).max(64), to: z.string().min(1).max(200).optional(), check: z.boolean().default(false) }).strict(),
    run: (s, a) => mounts.upgradeMount(s, a) },
  remove_mount: { cliOnly: true, write: true, description: 'Remove a mount\'s declaration and its fetched content.',
    schema: z.object({ name: z.string().regex(mounts.MOUNT_NAME).max(64) }).strict(), run: (s, a) => mounts.removeMount(s, a) },
  capture_note: { description: 'Create a new unreviewed Markdown note. Does not commit or publish. Repeated calls create distinct notes.', write: true,
    schema: z.object({ id, title: z.string().trim().min(1).max(160).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(65536) }).strict(),
    run: (s, a) => workspace.capture(s, a) },
  list_spec_stores: { group: 'specs', description: 'List shared OpenSpec stores readable here: declared by a hub, or referenced by the workspace repository.',
    schema: z.object({}).strict(), run: async s => {
      const stores = await hubStores(s.root);
      let references = [];
      try { references = await openSpec(s.root).references(); } catch { /* Not an OpenSpec repository. */ }
      for (const { storeId, status, issues } of references) stores.push({ storeId, via: 'reference', status, issues });
      return { root: s.root, stores };
    } },
  list_specs: { group: 'specs', localPaths: SPEC_SOURCE, description: 'List canonical specifications from the workspace repository or a shared store. Repository results also list specs from stores it references, kept separate. Store specs carry contract (its parties, or null); referenced ones also carry party, the party this repository plays in that contract, or null.',
    schema: z.object({ store }).strict(), run: (s, a) => withSource(s, a.store, async source => {
      const specs = await source.list();
      // A store's parties file is validated wherever its specs are listed, so a broken one is loud.
      if (a.store !== undefined) return { specs: labelContracts(specs, await loadParties(source.root, specs)) };
      // Referenced contracts name the party this repository plays; a referenced store's broken
      // parties file is a warning about that store, like any other unreadable reference.
      const remotes = await repos.remoteKeys(source.root);
      const references = await referencedSources(s, source, async store => {
        const specs = await store.list();
        return labelContracts(specs, await loadParties(store.root, specs), remotes);
      });
      return { specs, references: [
        ...references.map(({ storeId, specs }) => ({ storeId, status: 'available', issues: [], specs })),
        ...references.warnings] };
    }) },
  read_spec: { group: 'specs', localPaths: SPEC_SOURCE, description: 'Read one canonical spec, excluding pending change deltas. A store spec carries contract: its parties, or null.', schema: z.object({ id, store }).strict(),
    run: (s, a) => withSource(s, a.store, async source => {
      if (a.store === undefined) return { spec: await source.read(a.id) };
      const specs = await source.list();
      const parties = await loadParties(source.root, specs);
      return { spec: labelContracts([await source.read(a.id)], parties)[0] };
    }) },
  list_parties: { group: 'specs', localPaths: SPEC_SOURCE, description: 'A shared store\'s parties (repository upstreams) and contracts (specs binding two or more parties, canonical or proposed) from its openspec/parties.yaml.',
    schema: z.object({ store: storeIdSchema.optional().describe('Shared OpenSpec store declared by a hub or referenced by the workspace repository; required, since only stores declare parties.') }).strict(),
    run: (s, a) => {
      if (a.store === undefined) fail('INVALID_INPUT', 'Parties are declared by stores, not repositories; pass a store (--store <id>)');
      return withSource(s, a.store, async source => {
        const specs = await source.list();
        return loadParties(source.root, specs);
      });
    } },
  garden_specs: { group: 'specs', localPaths: [...SPEC_SOURCE, ...SNAPSHOT], description: 'Read-only spec gardening signals: size, history, locks, lexical overlap, trace and taxonomy.',
    schema: z.object({ store }).strict(), run: async (s, a) => gardenSpecs(await specSource(s, a.store)) },
  change_status: { group: 'specs', localPaths: PARTY_CHECKOUTS, description: 'Derived progress of an active change, in the workspace repository or a shared store: each slice in its slices.yaml is landed, in_progress, ready, blocked or unknown from commits carrying OpenSpec-Change/OpenSpec-Slice trailers (and pull requests when gh is available); each requirement is landed, partial, in_progress, unstarted or unplanned. A store change\'s slices are judged in their party\'s recorded checkout, against the remote matching the party upstream, by OpenSpec-Change: <store-id>:<change>; a party with no recorded checkout, or a checkout with no remote for its upstream, makes its slices unknown.',
    schema: z.object({ change, store }).strict(), run: (s, a) => withPlan(s, a.store, (root, source, workspace) => changeStatus(root, a.change, source, workspace)) },
  next_slices: { group: 'specs', localPaths: PARTY_CHECKOUTS, description: 'Work packets for the slices of a change that are ready to start: dependencies landed, nobody working on them. Each packet carries the requirements, landed dependencies, paths and the commit trailers to use. Does not claim slices.',
    schema: z.object({ change, store }).strict(), run: (s, a) => withPlan(s, a.store, (root, source, workspace) => nextSlices(root, a.change, source, workspace)) },
  read_slice: { group: 'specs', localPaths: PARTY_CHECKOUTS, description: 'The work packet for one slice of a change; for a landed or in-progress slice it also lists the commits, branches, pull requests and linked tests to review.',
    schema: z.object({ change, slice: storeIdSchema, store }).strict(), run: (s, a) => withPlan(s, a.store, (root, source, workspace) => readSlice(root, a.change, a.slice, source, workspace)) },
  reconcile_change: { group: 'specs', localPaths: PARTY_CHECKOUTS, description: 'Facts for checking a change against what was built: files outside each slice\'s paths, files shared by slices, stray trailers, uncovered requirements and unlinked scenarios, with status. Judgment stays with the reconcile-change skill.',
    schema: z.object({ change, store }).strict(), run: (s, a) => withPlan(s, a.store, (root, source, workspace) => reconcileChange(root, a.change, source, workspace)) },
  archivable_changes: { group: 'specs', description: 'Which active changes of the workspace repository or a shared store are ready to archive: every task ticked and, with a slice plan, every slice landed. Lists blockers otherwise: no_tasks, tasks_incomplete, slices_unlanded, evidence_missing (a store slice whose party evidence is unknown, with its party and reason) or invalid_plan (with the plan error).',
    localPaths: REMEDIES, schema: z.object({ store }).strict(), run: (s, a) => withPlan(s, a.store, archivable) },
  archive_ready: { group: 'specs', cliOnly: true, write: true, description: 'Archive every ready change of the workspace repository or a store through OpenSpec and validate its canonical specs strictly. Does not commit.',
    schema: z.object({ store }).strict(), run: (s, a) => withPlan(s, a.store, archiveReady) },
  archive_rehearse: { group: 'specs', cliOnly: true, description: 'Rehearse archiving every active change of the workspace repository or a store, ready or not, on a scratch copy: which change would leave canonical specs failing strict validation, with the spec and requirement. Changes nothing.',
    schema: z.object({ store }).strict(), run: (s, a) => withPlan(s, a.store, rehearseArchive) },
  // Merging publishes: CLI only, never offered over MCP even with writes on. The workspace
  // root plays no part; the repository is --repo or the current checkout's origin.
  land_pull_request: { cliOnly: true, write: true, description: 'Land a pull request through its gates: open, on the default branch, at the tested head, with the policy\'s expected checks passed and, for substantial work, an approving output review record or a posted skip; then merge pinned to the SHA and clean up safely.',
    schema: z.object({ number: z.number().int().positive(), sha: z.string().regex(/^[0-9a-fA-F]{40}$/, 'a full 40-hex commit SHA'),
      repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'owner/name').optional(), wait: z.boolean().default(false),
      timeout: z.number().positive().max(360).optional(), method: z.enum(['squash', 'rebase', 'merge']).optional(),
      skipReview: z.string().trim().min(1).max(1000).optional(), noChecks: z.string().trim().min(1).max(1000).optional(),
      bootstrapPolicy: z.boolean().default(false) }).strict(),
    run: (s, a) => landPullRequest(a) },
  // Behavior maps read the workspace repository and its own hubs only (never mounts); writing the
  // generated diagram and pins is CLI-only.
  list_behaviors: { group: 'maps', description: 'List the behaviors a map can cite from a source: for openspec, the canonical requirements (<capability> / <requirement>) and scenarios (<capability> / <scenario>, naming their requirement) of the workspace repository or a readable store, each with kind, title, text, file and fingerprint. Pending change deltas are not listed. For lid, the linked-intent development entries (**<ID>**: <text>) of docs/intent/**/*-specs.md and docs/specs/*.md, each with its marker (implemented, gap, deferred or none); a duplicate ID fails with INVALID_SOURCE. For hub (with hub), the concepts of one of the workspace\'s own hubs as <hub-id>:/<concept-id>, each with its OKF trust summary and freshness at the instant at (reported), never BehaviorMap concepts, and inbox notes only with inbox. Hub concepts are summaries (title, description, trust, freshness, fingerprint); full adds each concept\'s text, or read_concept one.',
    schema: z.object({ source: z.string().min(1).max(40).describe('Behavior source: openspec, lid or hub.'), store,
      hub: id.optional().describe('For the hub source: a workspace hub ID.'), inbox: z.boolean().optional().describe('For the hub source: also list inbox notes.'),
      full: z.boolean().optional().describe('For the hub source: include each concept\'s full text.'), at }).strict(),
    run: (s, a) => listBehaviors({ kind: a.source, ...Object.fromEntries(['store', 'hub', 'inbox', 'full'].filter(key => a[key] !== undefined).map(key => [key, a[key]])),
      ...(a.at === undefined ? {} : { at: evaluationInstant(a.at) }) }, storeId => specSource(s, storeId)) },
  list_maps: { group: 'maps', description: 'List the behavior maps of the workspace repository (maps/<name>.md) and its own hubs (BehaviorMap concepts, named <hub-id>:/<concept-id>) with title, source and scope, and the first problem of any that does not parse.',
    schema: z.object({}).strict(), run: s => listMaps(s.root) },
  check_map: { group: 'maps', description: 'Check one behavior map, or all: errors (schema, structure, uncited_state, unknown_citation, ambiguous_citation, label, evidence_missing, fix_target) and warnings (uncovered, unpinned, stale, diagram_outdated, context_stale), each with code, element and message, and each node\'s statuses: declared (works, issue or fixed, with evidence) and derived from linked tests (tested, untested or unknown), each with origin, reason and evidence. A map over a hub warns context_stale for a cited concept due for a check, out of date or deprecated at the instant at, which its report gives. Read-only; iterate until a map has no errors.',
    schema: z.object({ map: mapName.optional(), at }).strict(), run: (s, a) => checkMaps(s.root, a.map, storeId => specSource(s, storeId), a.at) },
  render_map: { group: 'maps', description: 'Render a behavior map with no errors as a Mermaid flowchart with status colours, fix edges and a key (format mermaid) or as its normalized JSON model with resolved citations, each citation\'s pin state, each node\'s statuses and the fix edges (format json). The same map, specs and test links always give byte-identical output.',
    schema: z.object({ map: mapName, format: z.enum(['mermaid', 'json']).default('mermaid') }).strict(),
    run: (s, a) => renderMap(s.root, a.map, a.format, storeId => specSource(s, storeId)) },
  write_map_diagram: { group: 'maps', cliOnly: true, write: true, description: 'Write a map\'s generated Mermaid diagram into its file between the diagram markers, or after the map block, changing nothing else.',
    schema: z.object({ map: mapName }).strict(), run: (s, a) => {
      // Like capture, never written into the toolkit checkout by default: the root must be chosen.
      if (!s.explicit) fail('WRITE_DISABLED', 'maps render --write needs an explicit repository: pass --root <directory> or set CONTEXT_KIT_ROOT');
      return writeDiagram(s.root, a.map, storeId => specSource(s, storeId));
    } },
  pin_map: { group: 'maps', cliOnly: true, write: true, description: 'Record each citation\'s current fingerprint under the map block\'s pins, changing nothing else in the file, so the check reports a cited behavior that changes later as stale.',
    schema: z.object({ map: mapName }).strict(), run: (s, a) => {
      if (!s.explicit) fail('WRITE_DISABLED', 'maps pin needs an explicit repository: pass --root <directory> or set CONTEXT_KIT_ROOT');
      return pinMap(s.root, a.map, storeId => specSource(s, storeId));
    } },
  audit_specs: { group: 'specs', localPaths: [...SPEC_SOURCE, ...SNAPSHOT], description: 'Strict structural validation plus a versioned requirement checklist. Semantic compliance remains not_assessed.', schema: z.object({ store }).strict(),
    run: async (s, a) => {
      const source = await specSource(s, a.store);
      return auditSpecs(source, a.store === undefined ? await referencedSources(s, source) : []);
    } },
};
// The operation marked `resolve`, as an MCP tool name and a CLI command.
export function resolveOperation() {
  const [tool, definition] = Object.entries(definitions).find(([, item]) => item.resolve);
  return { tool, command: definition.resolve };
}
// Operations offered to a caller: writes only when allowed, addon groups only when enabled.
// CLI-only operations (recording checkouts, cloning) are never offered as tools, and local-only
// ones (resolving this machine's paths or checkouts) are not offered over HTTP.
export function operations(allowWrite = false, groups = new Set(['core', 'specs', 'maps']), transport = 'stdio') {
  return Object.entries(definitions).filter(([, definition]) =>
    !definition.cliOnly && !(definition.localOnly && transport === 'http') && (!definition.write || allowWrite) && groups.has(definition.group ?? 'core'));
}
// The result fields of an operation that hold paths on this machine: the workspace root, then its own.
export const localPathFields = name => ['root', ...(definitions[name]?.localPaths ?? [])];
// Local paths an operation's free text may quote beyond its own fields, for operations that declare
// text fields: the workspace root, the home directory, every recorded checkout, and every directory
// skills are installed into with the project (or other directory) holding it: <project>/.agents/skills
// is named by <project>, since a reason may name any directory from there down.
export async function quotedLocalPaths(selection, name) {
  if (!(definitions[name]?.localPaths ?? []).some(item => item.text)) return [];
  const { repositories } = await repos.listRepositories(selection.root).catch(() => ({ repositories: [] }));
  const home = process.env.HOME || homedir();
  const installs = (await installedSkillDirectories(selection.root)).flatMap(directory => {
    const holder = dirname(directory);
    const anchor = ['.agents', '.claude'].includes(basename(holder)) ? dirname(holder) : null;
    return [{ value: directory, label: 'servingMachineSkills' }, ...(anchor && anchor !== home ? [{ value: anchor, label: 'servingMachineProject' }] : [])];
  });
  return [{ value: selection.root, label: 'servingMachineRoot' }, { value: home, label: 'servingMachineHome' },
    ...repositories.filter(item => item.path).map(item => ({ value: item.path, label: 'servingMachineCheckout' })), ...installs];
}
// Every operation declared local-only, whatever its group.
export const localOnlyOperations = () => Object.keys(definitions).filter(name => definitions[name].localOnly);
export async function execute(selection, name, args = {}) {
  const definition = definitions[name];
  if (!definition) fail('UNKNOWN_OPERATION', 'Unknown operation: ' + name);
  if (definition.cliOnly && selection.source !== 'cli') fail('UNKNOWN_OPERATION', 'Unknown operation: ' + name);
  // A local-only tool called over HTTP anyway is unknown there, and nothing runs.
  if (definition.localOnly && selection.transport === 'http') fail('UNKNOWN_OPERATION', 'Unknown operation: ' + name);
  if (definition.write && !selection.allowWrite) fail('WRITE_DISABLED', 'Writes are disabled');
  const group = definition.group ?? 'core';
  // Help works even when a workspace's addon configuration is broken; everything else checks it.
  if (!definition.standalone && !(await enabledOperations(selection.root)).has(group)) {
    fail('ADDON_DISABLED', `${name} needs the ${group} addon; enable it in context-kit.json`);
  }
  const parsed = (selection.transport === 'http' && definition.httpSchema || definition.schema).safeParse(args);
  if (!parsed.success) fail('INVALID_INPUT', parsed.error.issues.map(issue => issue.path.join('.') + ': ' + issue.message).join('; '));
  if (definition.write) return definition.run(selection, parsed.data);
  // A read that fails while an upgrade moves a mount's pin is run once more at the new pin.
  const stamp = await mounts.declarationStamp(selection.root);
  try { return await definition.run(selection, parsed.data); }
  catch (error) {
    if (await mounts.declarationStamp(selection.root) === stamp) throw error;
    try { return await definition.run(selection, parsed.data); }
    catch (again) {
      // open_repo may have cloned in the first run; the second only found or adopted that checkout.
      // The final error keeps what the first run did, since that is what happened.
      if (error.code === again.code && error.details?.clone?.status === 'cloned' && [undefined, 'recorded'].includes(again.details?.clone?.status)) {
        again.message = error.message;
        again.details = { ...again.details, clone: error.details.clone };
      }
      throw again;
    }
  }
}
