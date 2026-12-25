import { mkdir, writeFile, realpath, lstat, readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, relative, isAbsolute, basename, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { KIT_ROOT, loadHubs, context, skillFile, hubFile, conceptRef, parseRef, short } from './hubs.mjs';
import { loadMounts, unavailable, mountWarnings, refuseMountWrite } from './mounts.mjs';
import { fail, inside, readText, MAX_OUTPUT } from './files.mjs';
import { OKF_VERSION, concept, summarize, freshness, timestamp, isActor, splitFrontmatter } from './okf.mjs';
import * as navigate from './navigate.mjs';
import { loadAddons } from './addons.mjs';
import { registry, registryHubs } from './repos.mjs';
import { contextProblems, contextWarnings } from './repo-context.mjs';
import { git as runGit } from './git-env.mjs';
import { ignoreList } from './session.mjs';
import { BINARY, VERSION, inToolkit, useExecutable } from './runtime.mjs';
import { ownRelease, releaseSpec, storedPath, workspacePin } from './core.mjs';
export const KIT_ACTOR = `context-kit/${VERSION}`;

const notePattern = /^\d{13}-[0-9a-f-]{36}\.md$/;
// The core source a new instance pins. The executable pins its own release. A clean git
// checkout pins its release tag when HEAD carries one (v<version>), otherwise its commit;
// anything else the repository's default branch, unpinned.
export async function coreSpec() {
  const { repository } = JSON.parse(await readFile(resolve(KIT_ROOT, 'package.json'), 'utf8'));
  if (BINARY) return { spec: releaseSpec(repository, VERSION), pinned: true };
  const git = async args => (await runGit(KIT_ROOT, args, { timeout: 10000 })).stdout.trim();
  try {
    if (await realpath(await git(['rev-parse', '--show-toplevel'])) === await realpath(KIT_ROOT) &&
        !await git(['status', '--porcelain', '--untracked-files=no'])) {
      const tagged = (await git(['tag', '--points-at', 'HEAD'])).split('\n').includes(`v${VERSION}`);
      return { spec: tagged ? releaseSpec(repository, VERSION) : `${repository}#${await git(['rev-parse', 'HEAD'])}`, pinned: true };
    }
  } catch { /* Not a git checkout, e.g. an installed copy. */ }
  return { spec: repository, pinned: false };
}
// The git URL of a package.json repository: github:<owner>/<repo>, git+https: or git+file:.
const repositoryUrl = spec => spec.startsWith('github:') ? spec.replace(/^github:/, 'https://github.com/') + '.git' : spec.replace(/^git\+/, '');
// Like coreSpec, but pins something when not in a clean checkout: an installed copy (as npx
// runs) its release tag when the repository has one for its version, which changes only at a
// release; otherwise the repository's current commit.
export async function pinnedCoreSpec() {
  const core = await coreSpec();
  if (core.pinned) return core;
  const url = repositoryUrl(core.spec);
  if (!VERSION.includes('-')) {
    const { stdout } = await runGit(null, ['ls-remote', url, `refs/tags/v${VERSION}`], { timeout: 30000 }).catch(() => ({ stdout: '' }));
    if (/^[0-9a-f]{40}\s/.test(stdout)) return { spec: releaseSpec(core.spec, VERSION), pinned: true };
  }
  const { stdout } = await runGit(null, ['ls-remote', url, 'HEAD'], { timeout: 30000 });
  const sha = stdout.split(/\s/)[0];
  if (!/^[0-9a-f]{40}$/.test(sha)) fail('ADAPTER_FAILED', `Could not resolve the core commit from ${url}`);
  return { spec: `${core.spec}#${sha}`, pinned: true };
}
// A path as the shell the person runs commands in reads it: double quotes on Windows (cmd and
// PowerShell), single quotes elsewhere.
const shellQuote = value => process.platform === 'win32' ? `"${value}"` : `'${value.replaceAll("'", `'\\''`)}'`;
// What init refuses before writing anything, so setup can check it before it downloads.
export async function checkNewWorkspace(path, addons) {
  const catalog = (await loadAddons(KIT_ROOT)).filter(addon => addon.name !== 'core').map(addon => addon.name);
  const unknown = (addons ?? []).filter(name => !catalog.includes(name));
  if (unknown.length) fail('INVALID_INPUT', `Unknown addons: ${unknown.join(', ')} (available: ${catalog.join(', ')})`);
  const root = resolve(path);
  if (await lstat(root).then(() => true, () => false)) fail('WORKSPACE_EXISTS', `Refusing to initialize an existing path: ${root}`);
  if (!await lstat(resolve(root, '..')).then(info => info.isDirectory(), () => false)) fail('INVALID_PATH', `Parent directory does not exist: ${root}`);
}
export async function initWorkspace(path, { kit, addons } = {}) {
  if (kit !== undefined && (typeof kit !== 'string' || !/^\S{1,500}$/.test(kit))) fail('INVALID_INPUT', '--kit requires an npm dependency spec');
  const core = kit === undefined ? await coreSpec() : { spec: kit, pinned: true };
  const all = await loadAddons(KIT_ROOT);
  const catalog = all.filter(addon => addon.name !== 'core');
  const kitAddons = catalog.map(addon => addon.name);
  const enabled = addons ?? catalog.filter(addon => !addon.optIn).map(addon => addon.name);
  const unknown = enabled.filter(name => !kitAddons.includes(name));
  if (unknown.length) fail('INVALID_INPUT', `Unknown addons: ${unknown.join(', ')} (available: ${kitAddons.join(', ')})`);
  const root = resolve(path);
  try { await mkdir(root, { recursive: false }); }
  catch (error) {
    if (error.code === 'EEXIST') fail('WORKSPACE_EXISTS', `Refusing to initialize an existing path: ${root}`);
    if (error.code === 'ENOENT') fail('INVALID_PATH', `Parent directory does not exist: ${root}`);
    throw error;
  }
  const hub = resolve(root, 'hubs', 'personal');
  await mkdir(hub, { recursive: true });
  await writeFile(resolve(hub, 'hub.json'), JSON.stringify({ version: 1, id: 'personal/main', title: 'Personal context', keywords: ['preferences', 'current projects'],
    description: 'My context, preferences and current projects.', documents: ['README.md'],
    skills: all.filter(addon => addon.name === 'core' || enabled.includes(addon.name)).flatMap(addon => addon.skills.map(skill => `kit:${skill.name}`)), links: [] }, null, 2) + '\n', { flag: 'wx' });
  const generated = { by: KIT_ACTOR, at: timestamp() };
  await writeFile(resolve(hub, 'README.md'), concept({ type: 'Guide', title: 'Personal context',
    description: 'Durable context and preferences for this workspace.', generated },
  '# Personal context\n\nAdd durable context and preferences here. Captures stay in inbox until reviewed.\n'), { flag: 'wx' });
  await writeFile(resolve(hub, 'index.md'), `---\nokf_version: "${OKF_VERSION}"\n---\n\n# Personal context\n\n* [Personal context](README.md) - Durable context and preferences for this workspace.\n`, { flag: 'wx' });
  await writeFile(resolve(root, '.gitignore'), 'node_modules/\n.env\n.env.*\n.state/\n.DS_Store\n', { flag: 'wx' });
  // The workspace is an instance of the core: it pins a core version and runs it against itself.
  const name = basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '') || 'context';
  await writeFile(resolve(root, 'package.json'), JSON.stringify({ name, private: true, type: 'module',
    scripts: { hub: 'context-kit --root .', mcp: 'context-kit-mcp --root .', validate: 'context-kit --root . validate', agents: 'context-kit --root . agents' },
    dependencies: { 'context-kit': core.spec } }, null, 2) + '\n', { flag: 'wx' });
  await writeFile(resolve(root, 'context-kit.json'), JSON.stringify({ version: 1, addons: enabled }, null, 2) + '\n', { flag: 'wx' });
  const real = await realpath(root);
  return { root: real, id: 'personal/main', initialized: true, core, addons: enabled,
    next: BINARY ? `Run ${shellQuote(process.execPath)} --root ${shellQuote(real)} agents install` : 'Run npm install in the workspace, then npm run agents -- install',
    ...(BINARY && VERSION.includes('-dev.') ? { warnings: [`${core.spec} names a development build, not a published release: npm and other machines can't install this workspace's core until it is re-pinned to a release`] } : {}) };
}

export async function selectRoot(value) {
  const root = await realpath(resolve(value || KIT_ROOT));
  // The executable's entry points name the stored executable of the release this workspace
  // pins, or of its own when it pins none, once it is in the store (agents install puts it
  // there); until then, and for a pin that names no release, this executable.
  if (BINARY) {
    const pin = await workspacePin(root).catch(() => null);
    const stored = !pin || pin.release ? storedPath(pin?.release ?? await ownRelease()) : null;
    if (stored && existsSync(stored)) useExecutable(stored);
  }
  return { root, explicit: Boolean(value) };
}
// Workspace hubs, then fetched mounts by name, side by side and never merged: each keeps its
// own bundle (index, log, okf_version, concept IDs). A mount that is not loaded, or is named
// like a workspace hub, is left out with a warning, so it never breaks the other hubs.
export async function loadView(root) {
  const hubs = await loadHubs(root, { allowEmpty: true });
  const ids = new Set(hubs.map(hub => hub.manifest.id));
  const mounts = await loadMounts(root);
  const warnings = mountWarnings(mounts);
  for (const mount of mounts.filter(item => item.hub)) {
    if (ids.has(mount.name)) warnings.push(`mount ${mount.name} is named like a workspace hub and is not read; run mounts remove ${mount.name}, then mounts add it under another name`);
    else hubs.push(mount.hub);
  }
  if (!hubs.length) fail('NO_HUBS', 'No hubs found');
  // A mounted manifest's links are offered only to hubs present here.
  const present = new Set(hubs.map(hub => hub.manifest.id));
  for (const hub of hubs.filter(item => item.mount)) {
    hub.manifest.links = hub.links.filter(link => present.has(link));
    for (const link of hub.links.filter(item => !present.has(item))) hub.warnings.push(`hub.json: linked hub ${short(link)} is not a hub here; ignored`);
  }
  return { hubs, mounts, warnings };
}
const provenance = hub => hub.mount ? { mount: hub.mount } : {};
const withWarnings = warnings => warnings.length ? { warnings } : {};
function findHub({ hubs, mounts }, id) {
  const hub = hubs.find(item => item.manifest.id === id);
  if (hub) return hub;
  const mount = mounts.find(item => item.name === id);
  if (mount) unavailable(mount);
  fail('UNKNOWN_HUB', `Unknown hub: ${id}`);
}
async function inboxDirectory(hub, create = false) {
  const path = resolve(hub.root, 'inbox');
  if (create) {
    try { await mkdir(path); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  let info;
  try { info = await lstat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (info.isSymbolicLink() || !info.isDirectory()) fail('PATH_ESCAPE', 'Inbox must be a real directory');
  return inside(hub.root, path);
}
// An inbox's note paths, newest first. An entry that is not a note fails INVALID_INBOX, or, when
// strays is given, is named there and left out.
async function notePaths(hub, strays) {
  const directory = await inboxDirectory(hub);
  if (!directory) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const notes = [];
  for (const entry of entries) {
    if (entry.isFile() && notePattern.test(entry.name)) notes.push(entry);
    else if (strays) strays.push(entry.name);
    else fail('INVALID_INBOX', `Invalid inbox entry: ${entry.name}`);
  }
  return notes.map(entry => `inbox/${entry.name}`).sort().reverse();
}
// Whether a hub's inbox is read. includeInbox is three-state: omitted reads a workspace hub's
// inbox and never a mount's, true reads every hub's, false reads none.
const inboxWanted = (hub, includeInbox) => includeInbox ?? !hub.mount;
// A hub's inbox note paths. A mount's inbox is someone else's: one that is not a real
// directory of notes is skipped with a warning naming only the mount. A workspace hub's, when
// the caller did not ask for the inbox by name (includeInbox omitted), is read around what
// does not belong: a stray entry such as a Finder .DS_Store is left out with a warning naming
// it and the notes are kept, and an inbox that is a symlink or escapes the hub is skipped whole
// (state.skipped), so neither breaks a default read. With includeInbox true the error stands.
const STRAY_WARNINGS = 5;
async function readableNotes(hub, warnings, includeInbox, state = {}) {
  if (hub.mount) {
    try { return await notePaths(hub); }
    catch { state.skipped = true; warnings.push(`mount ${hub.mount.name}: inbox skipped: it is not a directory holding only inbox notes`); return []; }
  }
  if (includeInbox !== undefined) return notePaths(hub);
  const strays = [];
  try {
    const paths = await notePaths(hub, strays);
    for (const name of strays.slice(0, STRAY_WARNINGS)) warnings.push(`${hub.manifest.id}: inbox entry skipped: ${name} is not an inbox note`);
    if (strays.length > STRAY_WARNINGS) warnings.push(`${hub.manifest.id}: ${strays.length - STRAY_WARNINGS} more inbox entries skipped`);
    state.strays = strays.length;
    return paths;
  } catch (error) {
    if (error.code !== 'INVALID_INBOX' && error.code !== 'PATH_ESCAPE') throw error;
    state.skipped = true;
    warnings.push(`${hub.manifest.id}: inbox skipped: ${error.message}`);
    return [];
  }
}
// A file's text, or, in a mount, null with a warning when it cannot be read (too large, not
// UTF-8, gone), so one bad file never fails the read of every hub.
async function noteText(hub, path, warnings) {
  try { return await readText(await hubFile(hub, path)); }
  catch (error) {
    if (!hub.mount) throw error;
    warnings.push(`mount ${hub.mount.name}: ${path} skipped: not a readable file`);
    return null;
  }
}
// A mount's own warnings, at most 50 of them, so someone else's hub can't flood validate.
const capped = (name, warnings) => [...warnings.slice(0, 50).map(warning => `${name}: ${warning}`), ...(warnings.length > 50 ? [`${name}: and ${warnings.length - 50} more warnings`] : [])];
// Workspace hubs strictly, since the person can fix them; mounts leniently, their problems
// (and unfetched or broken mounts) as warnings naming the mount, never failures.
// Over HTTP (transport 'http') nothing is said about this machine's checkouts: reading them is
// local-only, so the role-exclude warnings that read a recorded checkout's index are skipped
// (those about free text, which read no checkout, stay).
export async function validateWorkspace(root, { transport = 'stdio' } = {}) {
  const hubs = await loadHubs(root, { strict: true });
  for (const hub of hubs) await notePaths(hub);
  // Mounted Repository concepts join the registry; collisions they are part of are warnings.
  const { mounted, warnings: unread } = await registryHubs(root);
  const { problems, warnings: repositories } = registry([...hubs, ...mounted]);
  if (problems.length) fail('INVALID_REPOSITORY', problems.join('; '));
  // A Repository's `context`: its closed schema, bounds and references (repository-context).
  const context = await contextProblems(root, hubs);
  if (context.length) fail('INVALID_CONTEXT', context.join('; '));
  // session-ignore.txt, which the session brief reads.
  await ignoreList(root);
  const mounts = await loadMounts(root);
  const warnings = [...new Set([...mountWarnings(mounts), ...unread]), ...mounts.filter(mount => mount.hub).flatMap(mount => capped(mount.name, mount.hub.warnings)),
    ...await contextWarnings(root, hubs, { checkouts: transport !== 'http' }), ...repositories];
  return { root, valid: true, hubs: hubs.length, ...withWarnings(warnings) };
}
export async function listHubs(root) {
  const { hubs, warnings } = await loadView(root);
  return { root, hubs: hubs.map(({ manifest: { id, description, title, keywords }, manifestId, mount }) => ({ id, description, ...(title !== undefined ? { title } : {}), ...(keywords !== undefined ? { keywords } : {}),
      ...(mount ? { manifestId, mount } : {}) })),
    ...withWarnings(warnings) };
}
// With the inbox omitted the block is bounded tightly, since every default read pays for it:
// whole notes, newest first, at most 20 and 16 KiB of content. includeInbox true keeps the
// 128 KiB output bound.
const DEFAULT_INBOX_NOTES = 20;
const DEFAULT_INBOX_BYTES = 16 * 1024;
const attribution = data => ({ generatedBy: typeof data?.generated?.by === 'string' ? data.generated.by.slice(0, 200) : null,
  capturedAt: typeof data?.generated?.at === 'string' ? data.generated.at.slice(0, 64) : null });
export async function getContext(root, id, includeInbox) {
  const hub = findHub(await loadView(root), id);
  const result = { root, ...await context(hub) };
  if (inboxWanted(hub, includeInbox)) {
    const paths = await readableNotes(hub, result.warnings, includeInbox);
    const bounded = includeInbox === undefined;
    const limit = bounded ? DEFAULT_INBOX_BYTES : MAX_OUTPUT;
    const notes = [];
    let bytes = bounded ? 0 : Buffer.byteLength(JSON.stringify(result));
    let stubs = 0;
    for (const path of paths.slice(0, DEFAULT_INBOX_NOTES)) {
      const content = await noteText(hub, path, result.warnings);
      if (content === null) continue;
      const size = Buffer.byteLength(content);
      const data = hub.concepts.get(path);
      const head = { path, ref: conceptRef(hub, path), okf: data ? summarize(data).summary : null, ...attribution(data) };
      // In the default read a note that doesn't fit whole is replaced by a stub, so one long
      // note never hides the older ones; read_concept reaches it.
      if (bounded && bytes + size > limit) { stubs++; notes.push({ ...head, bytes: size, omitted: 'too large for the default read' }); continue; }
      bytes += size;
      if (!bounded && bytes > limit) break;
      notes.push({ ...head, content });
    }
    const truncated = notes.length < paths.length || stubs > 0;
    result.inbox = { status: 'unreviewed', total: paths.length, truncated, ...(bounded && truncated ? { next: { tool: 'browse_hub', hub: id, path: 'inbox' } } : {}), notes };
  }
  return result;
}
export async function browseHub(root, id, path, { includeInbox, offset, hint }) {
  const hub = findHub(await loadView(root), id);
  const warnings = [];
  // A workspace hub's inbox, left alone (includeInbox omitted), is checked when the browse is
  // of the hub root or the inbox, the two places it shows: a stray entry is named in a warning,
  // and an inbox that is not a real directory is left out of the listing, with a warning.
  let wanted = inboxWanted(hub, includeInbox);
  if (wanted && !hub.mount && includeInbox === undefined && ['', 'inbox'].includes(path.replace(/^\/+|\/+$/g, ''))) {
    const state = {};
    await readableNotes(hub, warnings, includeInbox, state);
    wanted = !state.skipped;
  }
  const result = await navigate.browse(hub, path, { includeInbox: wanted, offset, hint });
  return { root, hub: id, ...provenance(hub), ...result, warnings: [...result.warnings, ...warnings] };
}
// concept may be a reference, <hub-id>:/<concept-id>, in place of the hub and concept.
export async function readConcept(root, id, concept, options) {
  const ref = parseRef(concept);
  if (ref) {
    if (id !== undefined && id !== ref.hub) fail('INVALID_INPUT', `Hub ${id} differs from the reference's hub ${ref.hub}; give the reference alone`);
    [id, concept] = [ref.hub, ref.concept];
  } else if (id === undefined) fail('INVALID_INPUT', 'Give a hub and a concept ID, or a reference <hub-id>:/<concept-id>');
  const view = await loadView(root);
  const hub = findHub(view, id);
  // A named note is read when its hub's inbox is wanted; no directory listing is involved, so
  // a stray file beside it does not matter.
  return { root, hub: id, ...provenance(hub), ...await navigate.read(hub, concept, { ...options, includeInbox: inboxWanted(hub, options.includeInbox), hint: options.hint }, view) };
}
export async function getSkill(root, id, reference, file = 'SKILL.md') {
  const hub = findHub(await loadView(root), id);
  if (!hub.manifest.skills.includes(reference)) fail('UNKNOWN_SKILL', 'Skill is not declared by this hub');
  return { root, id, reference, file, content: await readText(await skillFile(root, reference, file)) };
}
// Each declared skill once, with its Agent Skills name and description.
export async function listSkills(root) {
  const skills = new Map();
  // Bundled skills are listed only when an enabled addon provides them.
  const provided = new Set((await loadAddons(root)).filter(addon => addon.enabled && addon.source === 'kit').flatMap(addon => addon.skills.map(skill => `kit:${skill.name}`)));
  for (const hub of await loadHubs(root)) {
    for (const reference of hub.manifest.skills.filter(item => !item.startsWith('kit:') || provided.has(item))) {
      if (!skills.has(reference)) {
        const front = splitFrontmatter(await readText(await skillFile(root, reference)));
        const data = front && !front.error ? front.data : {};
        skills.set(reference, { reference, name: typeof data.name === 'string' ? data.name : reference.replace(/^kit:|\/SKILL\.md$/g, '').split('/').pop(),
          description: typeof data.description === 'string' ? data.description : '', hubs: [] });
      }
      skills.get(reference).hubs.push(hub.manifest.id);
    }
  }
  return { root, skills: [...skills.values()] };
}
// Every hub's concepts, workspace hubs then mounts, and only then every hub's inbox notes, all
// within one scan budget and result limit, so a note can never push a concept match out.
export async function search(root, query, includeInbox) {
  const results = [];
  let scanned = 0;
  const { hubs, warnings } = await loadView(root);
  const done = truncated => ({ root, results, truncated, ...withWarnings(warnings) });
  const needle = query.toLowerCase();
  // Scans one file; true when the scan budget or the result limit ends the search.
  const scan = async (hub, path) => {
    const content = await noteText(hub, path, warnings);
    if (content === null) return false;
    scanned += Buffer.byteLength(content);
    if (scanned > 2 * 1024 * 1024) return true;
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const index = lines[i].toLowerCase().indexOf(needle);
      if (index < 0) continue;
      if (results.length === 50) return true;
      const start = Math.max(0, index - 80);
      const inbox = path.startsWith('inbox/');
      results.push({ hub: hub.manifest.id, ...provenance(hub), id: path.slice(0, -3), ref: conceptRef(hub, path), path, line: i + 1,
        curated: hub.manifest.documents.includes(path), inbox, ...(inbox ? { reviewed: false } : {}),
        okf: hub.concepts.has(path) ? summarize(hub.concepts.get(path)).summary : null,
        freshness: hub.concepts.has(path) ? freshness(hub.concepts.get(path), hub.manifest.freshness) : null, snippet: lines[i].slice(start, start + 240) });
    }
    return false;
  };
  for (const hub of hubs) {
    // Every concept, curated documents first.
    const others = [...hub.concepts.keys()].filter(path => !hub.manifest.documents.includes(path) && !path.startsWith('inbox/')).sort();
    for (const path of [...hub.manifest.documents, ...others]) if (await scan(hub, path)) return done(true);
  }
  for (const hub of hubs.filter(item => inboxWanted(item, includeInbox))) {
    for (const path of await readableNotes(hub, warnings, includeInbox)) if (await scan(hub, path)) return done(true);
  }
  return done(false);
}
export async function capture(selection, { id, title, body }) {
  const { root, explicit, actor } = selection;
  if (!isActor(actor)) fail('INVALID_INPUT', 'Capture needs an actor such as human:<id>, process:<id> or <producer>/<version>');
  if (!explicit || inToolkit(root)) fail('WRITE_DISABLED', 'Capture requires an explicit workspace outside the toolkit checkout');
  if (Buffer.byteLength(body) > 64 * 1024) fail('TOO_LARGE', 'Capture body exceeds 64 KiB');
  await refuseMountWrite(root, id); // Before anything else, so a mount is always READ_ONLY_MOUNT.
  const hub = findHub({ hubs: await loadHubs(root), mounts: [] }, id);
  const directory = await inboxDirectory(hub, true);
  const name = `${Date.now()}-${randomUUID()}.md`;
  // An OKF draft concept with no verification: the inbox is the review boundary.
  const text = concept({ type: 'Note', title, status: 'draft', generated: { by: actor, at: timestamp() } }, `# ${title}\n\n${body}\n`);
  await writeFile(resolve(directory, name), text, { flag: 'wx', mode: 0o600 });
  return { root, id, path: relative(root, resolve(directory, name)).split(sep).join('/'), status: 'unreviewed' };
}
