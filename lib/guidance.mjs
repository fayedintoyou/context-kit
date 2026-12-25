// Guidance: Markdown pieces in the workspace's guidance/, each for the tools and systems it
// names, composed for one tool on one system, and the files of Context Kit's own that hold that
// text where a tool reads personal instructions. lib/install.mjs holds the agents lock around
// everything here that writes, and passes `held` to check it still does.
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { splitFrontmatter } from './okf.mjs';
import { fail, readText } from './files.mjs';
import { ownedState, removeOwned, settleOwned, sha, symlinkedBelow, turnedOff, writeOwned } from './owned-file.mjs';

export const LOCAL_TOOLS = ['claude', 'codex', 'gemini', 'antigravity', 'copilot', 'cursor'];
// `chat` is a remote app with no shell or files: a piece reaches it only by naming it.
export const TOOLS = [...LOCAL_TOOLS, 'chat'];
export const SYSTEMS = ['macos', 'linux', 'windows'];
const LIMIT = 12000;
export const currentSystem = () => process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
const home = env => env.HOME || process.env.HOME || homedir();
// The tool a stdio client's declared name is, or null.
const CLIENTS = { 'claude-code': 'claude', 'codex-mcp-client': 'codex', 'gemini-cli-mcp-client': 'gemini', 'antigravity-client': 'antigravity' };
export const clientTool = name => Object.hasOwn(CLIENTS, name ?? '') ? CLIENTS[name]
  : ['cursor', 'copilot'].find(tool => name?.startsWith(tool)) ?? null;

async function loadPieces(root) {
  const directory = join(root, 'guidance');
  const invalid = (name, why) => fail('INVALID_GUIDANCE', `guidance/${name}: ${why}`);
  let names;
  try {
    if ((await lstat(directory)).isSymbolicLink()) fail('INVALID_GUIDANCE', 'guidance is a symbolic link; keep the pieces in a directory of the workspace');
    names = await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (error.code === 'INVALID_GUIDANCE') throw error;
    fail('INVALID_GUIDANCE', `guidance can't be read (${error.code ?? 'error'})`);
  }
  const pieces = [];
  for (const name of names.filter(item => item.endsWith('.md') && !item.startsWith('.')).sort()) {
    const path = join(directory, name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) invalid(name, 'a piece can\'t be a symbolic link');
    if (!info.isFile()) continue;
    let text;
    try { text = (await readText(path)).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n'); }
    catch (error) { invalid(name, error.code === 'TOO_LARGE' ? 'too large to read' : error.code === 'INVALID_UTF8' ? 'not UTF-8' : `can't be read (${error.code ?? 'error'})`); }
    const front = splitFrontmatter(text);
    if (front?.error) invalid(name, front.error);
    const data = front?.data ?? {};
    const unknown = Object.keys(data).filter(key => !['tools', 'systems'].includes(key));
    if (unknown.length) invalid(name, `unknown fields ${unknown.join(', ')} (only tools and systems)`);
    for (const [key, known] of [['tools', TOOLS], ['systems', SYSTEMS]]) {
      if (data[key] === undefined) continue;
      if (!Array.isArray(data[key]) || !data[key].length || data[key].some(value => !known.includes(value))) {
        invalid(name, `${key} is a list from ${known.join(', ')}: ${JSON.stringify(data[key])}`);
      }
    }
    pieces.push({ name, tools: data.tools, systems: data.systems, body: (front?.body ?? text).trim() });
  }
  return pieces;
}

// This workspace's path and the home directory, in every spelling a text might hold them.
async function privatePaths(root, env) {
  const paths = [root, home(env), homedir()];
  for (const path of [...paths]) paths.push(await realpath(path).catch(() => path));
  // macOS shows /private/var and /private/tmp under their short names too.
  paths.push(...paths.filter(path => /^\/private\/(var|tmp)\//.test(path)).map(path => path.slice('/private'.length)));
  const spelled = paths.map(flat).map(path => path.replace(/\/+$/, ''));
  // Git Bash writes C:\Users\me as /c/Users/me.
  spelled.push(...spelled.filter(path => /^[a-z]:\//.test(path)).map(path => `/${path[0]}${path.slice(2)}`));
  // A home of / or a drive's root is in every path, and says nothing.
  return [...new Set(spelled)].filter(path => path.length > 1 && !/^[a-z]:$/.test(path));
}
const flat = text => text.replace(/[\\/]+/g, '/').toLowerCase();
// A text as it is, and as a link (%20) or a shell (a backslash before a space) writes a path, or
// both. The path itself is never decoded: a directory's name can hold %20.
const unlinked = text => text.replace(/(?:%[0-9a-f]{2})+/gi, code => { try { return decodeURIComponent(code); } catch { return code; } });
const unescaped = text => text.replace(/\\(?=\s)/g, '');
const readings = text => [text, unlinked(text), unescaped(text), unescaped(unlinked(text))].map(flat);
const mentions = (text, path) => {
  const pattern = new RegExp(`(?<![a-z0-9-])${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9-])`);
  return readings(text).some(reading => pattern.test(reading));
};

// What `tool` (null: a tool no piece names) gets on `system`. A chat app runs on no system of
// this kind, so `systems` narrows only the local tools.
async function compose(pieces, root, tool, system, env) {
  const chosen = pieces.filter(piece => piece.body && (tool === 'chat' ? piece.tools?.includes('chat')
    : (!piece.tools || piece.tools.includes(tool)) && (!piece.systems || piece.systems.includes(system))));
  if (tool === 'chat') {
    const paths = await privatePaths(root, env);
    for (const piece of chosen) {
      if (paths.some(path => mentions(piece.body, path))) fail('INVALID_GUIDANCE', `guidance/${piece.name}: a chat piece can't hold this workspace's path or your home directory; a chat app has neither`);
    }
  }
  const text = chosen.map(piece => piece.body).join('\n\n');
  const length = [...text].length;
  if (length > LIMIT) fail('GUIDANCE_TOO_LARGE', `The guidance for ${tool ?? 'a tool no piece names'} on ${system} is ${length} characters; at most ${LIMIT}`);
  return { tool, system, text: text ? `${text}\n` : '', pieces: chosen.map(piece => piece.name) };
}
export const composeGuidance = async (root, tool, system = currentSystem(), env = process.env) => compose(await loadPieces(root), root, tool, system, env);
// Every combination, as `validate` checks them.
export async function validateGuidance(root, env = process.env) {
  const pieces = await loadPieces(root);
  for (const tool of TOOLS) for (const system of SYSTEMS) await compose(pieces, root, tool, system, env);
}

// The tools with a file of their own, from vendor documentation: its directory and name. Codex's
// AGENTS.md is in its home; the others load every file of a rules directory.
const FILES = {
  claude: { label: 'Claude Code', name: 'context-kit-guidance.md', rules: true, config: env => env.CLAUDE_CONFIG_DIR || join(home(env), '.claude') },
  codex: { label: 'Codex', name: 'AGENTS.md', config: env => env.CODEX_HOME || join(home(env), '.codex') },
  antigravity: { label: 'Antigravity', name: 'context-kit-guidance.md', rules: true, config: env => join(home(env), '.gemini', 'config'),
    frontmatter: '---\ntrigger: always_on\n---\n\n' },
};
export const FILE_TOOLS = Object.keys(FILES);
const LABELS = { gemini: 'Gemini CLI', copilot: 'GitHub Copilot CLI', cursor: 'Cursor' };
const filePath = (tool, env) => resolve(FILES[tool].config(env), ...(FILES[tool].rules ? ['rules'] : []), FILES[tool].name);
const fileText = (tool, text) => text ? `${FILES[tool].frontmatter ?? ''}${text}` : '';
const wanted = async (root, tool, env) => fileText(tool, (await composeGuidance(root, tool, currentSystem(), env)).text);

export function guidanceTools(list, fallback) {
  const tools = list ?? fallback;
  if (!tools.length || tools.some(tool => tool !== 'all' && !LOCAL_TOOLS.includes(tool))) fail('INVALID_INPUT', `Guidance tools are ${LOCAL_TOOLS.join(', ')} or all: ${tools.join(',')}`);
  return tools.includes('all') ? LOCAL_TOOLS : [...new Set(tools)];
}

// .state/guidance.json: one record per tool that is on (or whose edited file was left), which
// older cores never read.
const recordsPath = root => join(root, '.state', 'guidance.json');
const exists = path => lstat(path).then(() => true, () => false);
export const hasGuidanceRecords = root => exists(recordsPath(root));
async function loadRecords(root) {
  const path = recordsPath(root);
  const malformed = why => fail('INVALID_CONFIG', `${path}: ${why}; fix it, or delete it and remove the guidance files yourself`);
  let items;
  try { items = JSON.parse(await readFile(path, 'utf8'))?.items; }
  catch (error) { if (error.code === 'ENOENT') return []; malformed(error.message); }
  const sound = item => item && typeof item === 'object' && Object.hasOwn(FILES, item.agent) && item.name === FILES[item.agent].name &&
    typeof item.path === 'string' && isAbsolute(item.path) && basename(item.path) === item.name;
  if (!Array.isArray(items) || !items.every(sound)) malformed('not a list of guidance records');
  return items;
}
async function saveRecords(root, items, held) {
  await mkdir(join(root, '.state'), { recursive: true });
  await held();
  const path = recordsPath(root);
  const temporary = `${path}.${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, items }, null, 2) + '\n');
    await rename(temporary, path);
  } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
}
// A record another workspace that still exists made (a copied .state): not this one's to act on.
const theirs = async (record, root) => Boolean(record.root) && record.root !== root && await stat(record.root).then(info => info.isDirectory(), () => false);

// Written and removed only through real directories, from home, or outside it from the
// directory holding the tool's own.
function linkedDirectory(tool, env) {
  return path => {
    const config = FILES[tool].rules ? dirname(dirname(path)) : dirname(path);
    const offset = relative(home(env), config);
    const anchor = offset && !offset.startsWith('..') && !isAbsolute(offset) ? home(env) : dirname(config);
    return symlinkedBelow(anchor, dirname(path));
  };
}
const CODES = { edited: 'GUIDANCE_EDITED', replaced: 'GUIDANCE_FOREIGN', foreign: 'GUIDANCE_FOREIGN' };
const base = tool => ({ agent: tool, kind: 'guidance', name: FILES[tool].name });
const foreignReason = path => `${path} is not a file Context Kit wrote (or is a symbolic link); it is left as it is. ` +
  'Move its text into a piece in guidance/, remove the file, then run agents guidance again';
// Codex reads AGENTS.override.md instead of AGENTS.md when it holds text.
async function overrideWarning(tool, path) {
  if (tool !== 'codex') return {};
  const override = join(dirname(path), 'AGENTS.override.md');
  const text = await readFile(override, 'utf8').catch(() => '');
  return text.trim() ? { warning: `${override} holds text, and Codex reads it instead of ${path}` } : {};
}
const remove = (record, env, force) => removeOwned(record, { base: base(record.agent), codes: CODES, linked: linkedDirectory(record.agent, env), force, keepCopy: true });
// A tool that is on with no file.
const emptyRecord = (tool, path, root) => ({ kind: 'guidance', ...base(tool), path, root, enabled: true });

// The records as one run changes them: each settled first, then replaced and saved per tool.
async function session(root, env, held) {
  let records = await loadRecords(root);
  // Edits an interrupted run had set aside, now beside the file.
  const recovered = [];
  const save = () => saveRecords(root, records, held);
  const store = (previous, next) => { records = [...records.filter(item => item !== previous), ...(next ? [next] : [])]; };
  const take = async tool => {
    const found = records.find(item => item.agent === tool);
    if (!found) return null;
    if (await theirs(found, root)) { store(found, null); return null; }
    const settled = await settleOwned(found, { linked: linkedDirectory(tool, env),
      kept: kept => recovered.push({ ...base(tool), path: found.path, action: 'recovered', kept, reason: `an interrupted run had set your edit of ${found.path} aside; it is in ${kept}` }) });
    store(found, settled);
    return settled;
  };
  const off = tool => { const found = records.find(item => item.agent === tool); if (found) store(found, turnedOff(found)); };
  return { recovered, off, tools: () => records.map(item => item.agent), records: () => records, save, store, take };
}
// Brings one tool's file to `text`; an empty text removes it, and the tool stays on.
async function apply({ root, tool, record, path, text, env, force, state, report }) {
  if (!text) {
    if (!record?.identity) { state.store(record, emptyRecord(tool, record?.path ?? path, root)); return report('skipped', { reason: 'no guidance piece reaches this tool here, so there is no file' }); }
    const { drop, action, ...removed } = await remove(record, env, force);
    state.store(record, drop ? emptyRecord(tool, record.path, root) : { ...record, enabled: true });
    return report(action, { ...removed, ...(action === 'removed' ? { reason: 'no guidance piece reaches this tool here' } : {}) });
  }
  const seed = { kind: 'guidance', ...base(tool), path };
  const foreign = foreignReason(path);
  let written;
  await writeOwned({ record, seed, root, text, codes: CODES, messages: { foreign, replaced: foreign, appeared: foreign },
    linked: linkedDirectory(tool, env), force, keepCopy: true, store: state.store, save: state.save,
    report: (action, extra) => { written = [action, extra]; } });
  const [action, extra = {}] = written;
  return report(action, { ...extra, ...(['installed', 'updated', 'unchanged'].includes(action) ? await overrideWarning(tool, path) : {}) });
}

// `agents guidance [--off]`: turns the tools on and writes their files, or off and removes them.
export async function turnGuidance(root, { tools, off = false, force = false, env, held }) {
  // Every text is composed before anything is written, so a broken piece changes nothing.
  const texts = new Map();
  if (!off) for (const tool of tools.filter(item => FILES[item])) texts.set(tool, await wanted(root, tool, env));
  const state = await session(root, env, held);
  const results = [];
  for (const tool of tools) {
    if (!FILES[tool]) {
      results.push({ agent: tool, kind: 'guidance', action: 'unsupported', reason: `${LABELS[tool]} has no file Context Kit writes; it can read its guidance with the get_guidance tool` });
      continue;
    }
    const path = filePath(tool, env);
    const report = (action, extra = {}) => results.push({ ...base(tool), path: extra.path ?? path, action, ...extra });
    let record;
    try { record = await state.take(tool); }
    catch (error) {
      if (off) state.off(tool);
      report(off ? 'kept' : 'failed', { code: error.code ?? 'WRITE_FAILED', reason: error.message });
      await state.save();
      continue;
    }
    // Turning off, or a file left in an earlier CLAUDE_CONFIG_DIR or CODEX_HOME: it goes first.
    if (record && (off || record.path !== path)) {
      if (record.identity) {
        // Off is recorded first: a run killed after the delete must not bring the file back.
        if (off) { const on = record; record = { ...record, enabled: false }; state.store(on, record); await state.save(); }
        const { drop, action, ...removed } = await remove(record, env, force);
        report(action, removed);
        if (!drop) { state.store(record, { ...record, enabled: !off }); await state.save(); continue; }
      } else if (off) report('removed', { path: record.path, reason: 'there was no file' });
      state.store(record, null);
      record = null;
    } else if (off) report('unchanged', { state: 'off' });
    if (!off) await apply({ root, tool, record, path, text: texts.get(tool), env, force, state, report });
    await state.save();
  }
  return [...state.recovered, ...results];
}
// As `repos sync` runs it: the files of the tools that are on, by the same rules. A tool whose
// pieces can't be composed keeps its last file.
export async function refreshGuidance(root, { env, held }) {
  const state = await session(root, env, held);
  const results = [];
  for (const tool of state.tools()) {
    try {
      const record = await state.take(tool);
      if (!record?.enabled) continue;
      const report = (action, extra = {}) => results.push({ ...base(tool), path: record.path, action, ...extra });
      try {
        await apply({ root, tool, record, path: record.path, text: await wanted(root, tool, env), env, force: false, state, report });
      } catch (error) { report('failed', { code: error.code ?? 'WRITE_FAILED', reason: error.message }); }
    } catch (error) { results.push({ ...base(tool), action: 'failed', code: error.code ?? 'WRITE_FAILED', reason: error.message }); }
    await state.save();
  }
  return [...state.recovered, ...results];
}
// `agents uninstall`. `remains` says a guidance file is still here or on, so the hooks and the
// launcher stay.
export async function removeGuidance(root, { tools, force = false, env, held }) {
  let state;
  try { state = await session(root, env, held); }
  catch (error) {
    if (error.code !== 'INVALID_CONFIG') throw error;
    return { results: [{ kind: 'guidance', action: 'kept', code: error.code, reason: error.message }], remains: false };
  }
  const results = [];
  for (const tool of state.tools().filter(item => tools.includes(item))) {
    await held();
    try {
      const taken = await state.take(tool);
      if (!taken) continue;
      const record = { ...taken, enabled: false };
      state.store(taken, record);
      await state.save();
      if (!record.identity) state.store(record, null);
      else {
        const { drop, ...result } = await remove(record, env, force);
        results.push(result);
        state.store(record, drop ? null : { ...record, enabled: false });
      }
    } catch (error) { state.off(tool); results.push({ ...base(tool), action: 'kept', code: error.code ?? 'WRITE_FAILED', reason: error.message }); }
    await state.save();
  }
  return { results: [...state.recovered, ...results], remains: state.records().length > 0 };
}
// `agents status`: each tool with a file, once the workspace has pieces or has turned one on.
export async function guidanceStatus(root, env) {
  if (!await hasGuidanceRecords(root) && !await exists(join(root, 'guidance'))) return [];
  let records;
  try { records = await loadRecords(root); }
  catch (error) { return [{ kind: 'guidance', name: 'guidance.json', path: recordsPath(root), state: 'unknown', code: error.code, reason: error.message }]; }
  const items = [];
  for (const tool of FILE_TOOLS) {
    const found = records.find(item => item.agent === tool);
    const record = found && !await theirs(found, root) ? found : null;
    const item = { ...base(tool), path: record?.path ?? filePath(tool, env), enabled: Boolean(record?.enabled) };
    try { items.push({ ...item, ...await fileStatus(root, tool, record, env) }); }
    catch (error) { items.push({ ...item, state: 'unknown', code: error.code, reason: error.message }); }
  }
  return items;
}
async function fileStatus(root, tool, record, env) {
  if (!record) return { state: 'off' };
  if (record.pending) return { state: 'pending' };
  const conflict = { state: 'conflict', code: CODES.foreign, reason: foreignReason(record.path) };
  if (!record.identity && await exists(record.path)) return conflict;
  const state = record.identity ? await ownedState(record) : 'missing';
  if (state === 'replaced') return conflict;
  if (state === 'changed') return { state: 'edited' };
  if (!record.enabled) return { state: 'off' };
  let text;
  try { text = await wanted(root, tool, env); }
  catch (error) { return { state: state === 'missing' ? 'missing' : 'stale', code: error.code, reason: error.message }; }
  if (state === 'missing') return text ? { state } : { state: 'installed', reason: 'no guidance piece reaches this tool here, so there is no file' };
  return { state: sha(text) === record.installedHash ? 'installed' : 'stale' };
}
