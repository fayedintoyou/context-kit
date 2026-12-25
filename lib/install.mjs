// Installs a workspace's enabled skills and its MCP server into agent harnesses, and a
// `context-kit` launcher into the user's bin directory. Skills go to the fewest locations that
// cover the selection: Claude Code's directory and the shared ~/.agents/skills.
// Installing is a reconciling sync recorded in <workspace>/.state/agents.json, so status
// and uninstall are exact and nothing the installer did not create is overwritten.
import { access, chmod, constants, cp, link, lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, rmdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { KIT_ROOT } from './hubs.mjs';
import { loadAddons } from './addons.mjs';
import { checkNewWorkspace, initWorkspace, pinnedCoreSpec } from './workspace.mjs';
import { fail, walk } from './files.mjs';
import { splitFrontmatter } from './okf.mjs';
import { cleanUpstream, cloneFailure, generatedSkillNames, generatedSkills, isGeneratedName, listRepositories, normalizeUpstream, redact, remoteIdentity, skippedNames, workspaceHubs } from './repos.mjs';
import { git, gitEnvironment } from './git-env.mjs';
import { BINARY, VERSION, entryCommand, entryFiles } from './runtime.mjs';
import { IGNORE_FILE, failedBrief, hookOutput } from './session.mjs';
import { installRelease, ownRelease, releaseOf, unreleased, workspacePin } from './core.mjs';
import { fileIdentity, removeOwned, sameFile, settleOwned, sha, symlinkedBelow, turnedOff, writeCodes, writeFailure, writeOwned, ownedState } from './owned-file.mjs';
import { FILE_TOOLS, LOCAL_TOOLS, guidanceStatus, guidanceTools, hasGuidanceRecords, refreshGuidance, removeGuidance, turnGuidance } from './guidance.mjs';

const exec = promisify(execFile);
// The Agent Skills standard keys, kept in the shared ~/.agents/skills copies.
const STANDARD_KEYS = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'];
// What Codex copies under $CODEX_HOME/skills kept; only for refreshing legacy copies until they move.
const CODEX_KEYS = ['name', 'description', 'license', 'allowed-tools', 'metadata'];
const WINDOWS = process.platform === 'win32';
// Windows variable names are caseless, and a copied environment may spell PATH as Path.
const variable = (env, name) => WINDOWS ? env[Object.keys(env).find(key => key.toUpperCase() === name) ?? name] : env[name];
// HOME, or the user's profile directory where it is unset, as in PowerShell or an app on Windows.
const home = env => env.HOME || process.env.HOME || homedir();
const claudeSkills = env => join(env.CLAUDE_CONFIG_DIR || join(home(env), '.claude'), 'skills');
// Skill locations. A copy in one location serves every selected harness that reads it.
const LOCATIONS = {
  claude: { keys: null, directory: (scope, env, project) => scope === 'user' ? claudeSkills(env) : join(project, '.claude', 'skills') },
  agents: { keys: STANDARD_KEYS, guarded: true,
    directory: (scope, env, project) => join(scope === 'user' ? home(env) : project, '.agents', 'skills') },
};
// Harnesses, the locations each reads and how its MCP server is registered, from vendor
// documentation (2026-10-22; sources in the addons-and-install help topic). Cursor reads
// ~/.claude/skills literally, so a CLAUDE_CONFIG_DIR elsewhere is not one of its locations.
// MCP: `cli` registers through the harness's own CLI with `scope` arguments (null: none at
// that scope); `json` merges one entry into the harness's `mcpServers` config file.
const geminiSettings = env => join(env.GEMINI_CLI_HOME || home(env), '.gemini', 'settings.json');
const AGENTS = {
  claude: { label: 'Claude Code', cli: 'claude', reads: () => ['claude'],
    mcp: { kind: 'cli', scope: scope => ['-s', scope] } },
  codex: { label: 'Codex', cli: 'codex', reads: () => ['agents'], mcp: { kind: 'cli', scope: () => [] } },
  // `gemini mcp add -s user <name> <command> -- <args>`: after `--` the server's own flags
  // are not read as Gemini's. There is no `mcp get`, so presence is read from its settings file.
  gemini: { label: 'Gemini CLI', cli: 'gemini', reads: () => ['agents'], projectMcp: false,
    mcp: { kind: 'cli', scope: () => ['-s', 'user'], add: (name, command) => [name, command[0], '--', ...command.slice(1)],
      has: async (name, env) => Boolean((await readLoose(geminiSettings(env)))?.mcpServers?.[name]) } },
  copilot: { label: 'GitHub Copilot CLI', cli: null, reads: () => ['agents'], projectMcp: false,
    mcp: { kind: 'json', file: env => join(env.COPILOT_HOME && isAbsolute(env.COPILOT_HOME) ? env.COPILOT_HOME : join(home(env), '.copilot'), 'mcp-config.json'),
      entry: command => ({ type: 'local', command: command[0], args: command.slice(1), tools: ['*'] }) } },
  cursor: { label: 'Cursor', cli: null, projectMcp: false,
    reads: (scope, env) => scope === 'user' && claudeSkills(env) === join(home(env), '.claude', 'skills') ? ['agents', 'claude'] : ['agents'],
    mcp: { kind: 'json', file: env => join(home(env), '.cursor', 'mcp.json'), entry: command => ({ type: 'stdio', command: command[0], args: command.slice(1) }) } },
};
const supported = () => `${Object.keys(AGENTS).join(', ')} or all`;
function parseAgents(list, fallback = ['claude', 'codex']) {
  const agents = list ?? fallback;
  if (!agents.length || agents.some(agent => agent !== 'all' && !AGENTS[agent])) fail('INVALID_INPUT', `Agents are ${supported()}: ${agents.join(',')}`);
  return agents.includes('all') ? Object.keys(AGENTS) : [...new Set(agents)];
}
const cliScope = (agent, scope) => AGENTS[agent].mcp.scope(scope);
// The fewest locations covering the selection: every location some harness reads alone, then,
// for a harness still uncovered, the first location it reads. Each maps to the harnesses it serves.
function skillLocations(agents, scope, env) {
  const chosen = new Set(agents.map(agent => AGENTS[agent].reads(scope, env)).filter(reads => reads.length === 1).map(([only]) => only));
  for (const agent of agents) {
    const reads = AGENTS[agent].reads(scope, env);
    if (!reads.some(location => chosen.has(location))) chosen.add(reads[0]);
  }
  return Object.keys(LOCATIONS).filter(location => chosen.has(location))
    .map(location => ({ location, agents: agents.filter(agent => AGENTS[agent].reads(scope, env).includes(location)) }));
}
const union = (...lists) => [...new Set(lists.flat())];
// Records written before shared locations name one agent; every record now lists the harnesses it serves.
const servedBy = record => record.agents ?? [record.agent];
const keysFor = record => record.location ? LOCATIONS[record.location].keys : servedBy(record).includes('codex') ? CODEX_KEYS : null;
// A Codex copy recorded under $CODEX_HOME/skills before the shared location existed.
const legacyCodex = record => record.kind === 'skill' && !record.location && servedBy(record).includes('codex') &&
  basename(dirname(dirname(record.path))) !== '.agents';
async function exists(path) {
  try { await lstat(path); return true; } catch { return false; }
}
// The absolute path of command on PATH, or null. Relative PATH entries (., node_modules/.bin) are
// skipped: they would name one file here and, run with another cwd, a different one there. On
// Windows a name without an extension is looked for with each PATHEXT extension, as cmd and
// PowerShell look (claude.exe, codex.cmd); `exact` looks for the name as given, as Git Bash does.
async function which(command, env, { exact = false } = {}) {
  const extensions = WINDOWS && !exact && !extname(command)
    ? (variable(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(extension => extension.toLowerCase()) : [''];
  for (const directory of (variable(env, 'PATH') || '').split(delimiter).filter(entry => entry && isAbsolute(entry))) {
    for (const extension of extensions) {
      const path = join(directory, command + extension);
      try {
        await access(path, constants.X_OK);
        // Windows has no execute bit: a directory with that name passes access().
        if (!WINDOWS || (await stat(path)).isFile()) return path;
      } catch { /* Next. */ }
    }
  }
  return null;
}
// How to start an external command: as given on macOS and Linux. On Windows a bare name is found
// through PATHEXT, and a .cmd or .bat shim (npm, and npm-installed CLIs such as Codex), which Node
// starts only through a shell, runs through cmd.exe: the shim's path quoted, and each argument
// quoted as programs read it, then its cmd metacharacters escaped twice, once for this command
// line and once for the shim's %*, so cmd interprets none of it. cmd can't pass a % or a line
// break, so an argument holding one is refused (INVALID_INPUT) rather than passed changed.
const CMD_META = /[()\][%!^"`<>&|;, *?]/g;
const cmdEscape = text => text.replace(CMD_META, '^$&');
// Quoted as programs split a command line: backslashes before a quote or the closing quote doubled.
function argvQuoted(arg) {
  let out = '"';
  let slashes = 0;
  for (const char of arg) {
    if (char === '\\') { slashes++; continue; }
    out += '\\'.repeat(char === '"' ? 2 * slashes + 1 : slashes) + char;
    slashes = 0;
  }
  return `${out}${'\\'.repeat(2 * slashes)}"`;
}
const cmdArgument = arg => cmdEscape(cmdEscape(argvQuoted(arg)));
async function commandLine(command, args, env = process.env) {
  if (!WINDOWS) return { file: command, args, options: {} };
  const file = isAbsolute(command) ? command : await which(command, env) ?? command;
  if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: { windowsHide: true } };
  const unsafe = [file, ...args].find(arg => /[%\r\n]/.test(arg));
  if (unsafe !== undefined) fail('INVALID_INPUT', `${basename(file)} runs through cmd, which can't pass a % or a line break in an argument: ${JSON.stringify(unsafe)}`);
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `""${file}" ${args.map(cmdArgument).join(' ')}"`],
    options: { windowsHide: true, windowsVerbatimArguments: true } };
}
// With `skillText`, the hash the tree would have with that SKILL.md: what a copy must match.
async function hashTree(root, skillText = null) {
  const hash = createHash('sha256');
  const entries = (await walk(root)).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).sort();
  for (const file of entries) {
    const name = relative(root, file);
    hash.update(name).update('\0').update(skillText !== null && name === 'SKILL.md' ? skillText : await readFile(file)).update('\0');
  }
  return hash.digest('hex');
}
const anchorFor = (path, env) => relative(home(env), path).startsWith('..') ? dirname(dirname(path)) : home(env);
// Drop frontmatter keys an agent does not accept; null when nothing changes.
async function adapted(source, keys) {
  if (!keys) return null;
  const text = await readFile(join(source, 'SKILL.md'), 'utf8');
  const front = splitFrontmatter(text);
  if (!front || front.error || Object.keys(front.data).every(key => keys.includes(key))) return null;
  const kept = Object.fromEntries(Object.entries(front.data).filter(([key]) => keys.includes(key)));
  return `---\n${stringify(kept)}---\n${front.body}`;
}
async function linkTarget(path) {
  try { return (await lstat(path)).isSymbolicLink() ? await readlink(path) : null; } catch { return null; }
}
// installed | changed | missing | replaced, from the record. `replaced`: the path holds another
// file than the one installed (deleted, then something else put there), even with equal content,
// so it isn't this installer's. Records from before identities were kept are judged by content
// until an install refreshes them.
async function skillState(record) {
  if (!await exists(record.path)) return 'missing';
  if (record.identity && !sameFile(await fileIdentity(record.path), record.identity)) return 'replaced';
  if (record.mode === 'link') return await linkTarget(record.path) === record.source ? 'installed' : 'changed';
  // A symbolic link where a copy was installed is an edit, unless it is the very link the record
  // took back (a dotfile manager's, say); then its target's content decides.
  if (!record.identity && await linkTarget(record.path) !== null) return 'changed';
  return await hashTree(record.path) === record.installedHash ? 'installed' : 'changed';
}
// Whether a replaced copy holds exactly what was installed, as a restore from a backup, a
// migration or a dotfile manager's symlink leaves it.
const sameContent = async record => record.mode === 'link' ? await linkTarget(record.path) === record.source
  : await hashTree(record.path).catch(() => null) === record.installedHash;
// The workspace that owns this user's launcher. One workspace per user (WORKSPACE_CONFLICT), so
// its replaced copies with the installed content are its own, restored.
const ownsLauncher = async (root, env) => Boolean(root) && launcherRoot(await readFile(join(launcherDirectory(env), LAUNCHER), 'utf8').catch(() => null)) === root;
// Whether a replaced copy may be taken back: the installed content, and this workspace owns the
// launcher or the caller passed --adopt. Never an edited copy.
const mayReadopt = async (record, root, env, adopt) => await sameContent(record) && (adopt || await ownsLauncher(root, env));
function replacedReason(path, same) {
  return same
    ? `${path} was replaced since install by a copy with the installed content, as a restore or a dotfile manager leaves it; pass --adopt to take it back`
    : `${path} was replaced since install by a different copy that Context Kit didn't put there; remove it and run agents install, or pass --force to replace it`;
}
// `pending` is saved just before a swap: the new mode, source and content hash, and the identity
// of the built copy, which the rename keeps. Settling it after an interruption: if the
// path holds that very file with that content, the swap happened and the record takes the
// pending values; otherwise the record is what it was before (null for a first install, whose
// path then holds nothing of this installer's). An equal hash alone is never ownership.
async function settle(record) {
  if (!record.pending) return record;
  const { pending, ...prior } = record;
  const found = await fileIdentity(record.path);
  const same = sameFile(found, pendingIdentity(pending)) &&
    (pending.mode === 'link' ? await linkTarget(record.path) === pending.source : await linkTarget(record.path) === null && await hashTree(record.path) === pending.hash);
  if (same) {
    const { installedHash: _, ...rest } = prior;
    return { ...rest, mode: pending.mode, source: pending.source, sourceHash: pending.sourceHash, ...(pending.mode === 'copy' ? { installedHash: pending.hash } : {}),
      identity: pendingIdentity(pending), recovered: true };
  }
  return pending.first ? null : prior;
}
// Pending records written before birth times were kept carry `dev` and `ino` directly.
const pendingIdentity = pending => pending.identity ?? { dev: pending.dev, ino: pending.ino };
// The copy an interrupted install built but never swapped in: the temporary beside the target
// with the recorded inode, provably this installer's, so it needn't wait for the hourly sweep.
async function discardBuilt(record) {
  const directory = dirname(record.path);
  for (const name of await readdir(directory).catch(() => [])) {
    if (!name.startsWith(`.context-kit-${record.name}-`) || name.endsWith('-old')) continue;
    if (sameFile(await fileIdentity(join(directory, name)), pendingIdentity(record.pending))) await rm(join(directory, name), { recursive: true, force: true }).catch(() => {});
  }
}

const recordsPath = root => join(root, '.state', 'agents.json');
async function loadRecords(root) {
  try { return JSON.parse(await readFile(recordsPath(root), 'utf8')).items; }
  catch (error) { if (error.code === 'ENOENT') return []; fail('INVALID_CONFIG', `${recordsPath(root)}: ${error.message}`); }
}
// The directories skills are installed into, from the records: where a skill refresh may report
// a path, including a project's (remote-access / Serving machine paths labels them over HTTP).
export async function installedSkillDirectories(root) {
  const items = await loadRecords(root).catch(() => []);
  return [...new Set(items.filter(item => item.kind === 'skill' && typeof item.path === 'string').map(item => dirname(item.path)))];
}
// Temporary file beside the records, then rename: a crash mid-write never truncates them.
// Read back after the rename: what was saved is what the next command reads.
async function saveRecords(root, items) {
  await mkdir(join(root, '.state'), { recursive: true });
  await lockHeld(root);
  const path = recordsPath(root);
  const text = JSON.stringify({ version: 1, items }, null, 2) + '\n';
  const temporary = `${path}.${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, text);
    await rename(temporary, path);
  } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
  if (await readFile(path, 'utf8').catch(() => null) !== text) fail('RECORDS_CHANGED', `${path} changed as it was saved, so this command's records may be lost; run agents status, then this command again`);
}

// One installer at a time per workspace: install, uninstall and repos sync each read, change
// and save .state/agents.json, so two at once would lose each other's records. The lock is a
// file created exclusively in .state, holding the owner's pid and a token, and touched while
// held, as for mounts (lib/mounts.mjs). A lock whose owner is gone, or untouched for an hour,
// is stale; breakers take turns through a second exclusive file and delete a stale lock only if
// it is still the one they judged stale. A waiter gives up after five minutes (AGENTS_BUSY).
const lockWait = () => Number(process.env.CONTEXT_KIT_AGENTS_LOCK_WAIT_MS ?? 5 * 60 * 1000);
const LOCK_STALE = 60 * 60 * 1000;
const LOCK_TOUCH = 5 * 60 * 1000;
const BREAK_STALE = 10000;
const lockPath = root => join(root, '.state', '.lock-agents');
async function readLock(path) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) return null;
  let data = {};
  try { data = JSON.parse(await readFile(path, 'utf8')); } catch { /* Being written, or damaged. */ }
  return { ...data, mtime: info.mtimeMs, ino: info.ino };
}
const lockStale = holder => {
  const age = Date.now() - Math.max(holder.at ?? 0, holder.mtime);
  return holder.token ? !alive(holder.pid) || age > LOCK_STALE : age > BREAK_STALE;
};
const sameLock = (a, b) => a && b && a.token === b.token && a.ino === b.ino && a.mtime === b.mtime;
async function breakStale(path, observed) {
  const breaker = `${path}.break`;
  const token = randomUUID();
  try { await writeFile(breaker, JSON.stringify({ pid: process.pid, at: Date.now(), token }), { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const other = await readLock(breaker);
    if (other && Date.now() - other.mtime > BREAK_STALE && sameLock(await readLock(breaker), other)) await rm(breaker, { force: true });
    return false;
  }
  try {
    const current = await readLock(path);
    if (!current) return true;
    if (sameLock(current, observed) && lockStale(current)) await rm(path, { force: true });
    return true;
  } finally {
    if ((await readLock(breaker).catch(() => null))?.token === token) await rm(breaker, { force: true });
  }
}
const locks = new Map();
// Temporaries a killed save left in .state (`agents.json.<pid>-<ms>`, `leftovers.json.<pid>-<ms>`),
// by exact name, once their process is gone or an hour has passed. Only lock holders save, so a
// live holder's are never taken.
const STATE_TEMPORARY = /^(?:agents|leftovers|guidance|session-hooks)\.json\.(\d+)-(\d+)$/;
async function sweepStateTemporaries(root) {
  const directory = join(root, '.state');
  for (const name of await readdir(directory).catch(() => [])) {
    const match = name.match(STATE_TEMPORARY);
    if (!match || (alive(Number(match[1])) && Date.now() - Number(match[2]) <= 3600000)) continue;
    const path = join(directory, name);
    if ((await lstat(path).catch(() => null))?.isFile()) await rm(path, { force: true }).catch(() => {});
  }
}
// Before a write that matters: the lock still holds this command's token.
async function lockHeld(root) {
  const token = locks.get(root);
  if (token && (await readLock(lockPath(root)).catch(() => null))?.token !== token) {
    fail('AGENTS_BUSY', 'Another Context Kit command took over the agents lock; nothing more was changed, run agents status, then try again');
  }
}
async function withAgentsLock(root, run) {
  if (locks.has(root)) return run();
  const path = lockPath(root);
  const token = randomUUID();
  const deadline = Date.now() + lockWait();
  for (;;) {
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ pid: process.pid, at: Date.now(), token }), { flag: 'wx' });
      break;
    } catch (error) {
      if (writeCodes.has(error.code)) fail('RECORDS_UNWRITABLE', `${dirname(path)} can't be written (${error.code}), so nothing was changed; make it writable, then run this again`);
      if (error.code !== 'EEXIST') throw error;
    }
    const holder = await readLock(path);
    if (!holder || lockStale(holder) && await breakStale(path, holder)) continue;
    if (Date.now() > deadline) fail('AGENTS_BUSY', `Another Context Kit command (pid ${holder.pid ?? 'unknown'}) is installing or syncing this workspace's agents; try again when it finishes`);
    await new Promise(done => setTimeout(done, 50 + Math.random() * 100));
  }
  const touch = setInterval(async () => {
    if ((await readLock(path).catch(() => null))?.token === token) await utimes(path, new Date(), new Date()).catch(() => {});
  }, LOCK_TOUCH);
  touch.unref();
  locks.set(root, token);
  await sweepStateTemporaries(root);
  try { return await run(); }
  finally {
    locks.delete(root);
    clearInterval(touch);
    if ((await readLock(path).catch(() => null))?.token === token) await rm(path, { force: true });
  }
}
// Before changing anything: the records must be writable, or nothing installed or deleted could
// be recorded. A records file without write permission is refused as the user's choice.
async function ensureRecordsWritable(root, items) {
  const path = recordsPath(root);
  try {
    if (await exists(path)) await access(path, constants.W_OK);
    await saveRecords(root, items);
  } catch (error) {
    fail('RECORDS_UNWRITABLE', `${path} can't be written (${error.code ?? 'error'}), so nothing was changed; make it and ${dirname(path)} writable, then run this again`);
  }
}

// Named after the workspace, always including "context": agents reserve generic names
// (Claude Code rejects "workspace").
export function serverName(root, override) {
  if (override !== undefined) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(override)) fail('INVALID_INPUT', `Server names are kebab-case: ${override}`);
    return override;
  }
  const name = basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return !name ? 'context-kit' : name.includes('context') ? name : `context-${name}`;
}
function parseOptions(options) {
  const agents = parseAgents(options.agents);
  const scope = options.scope ?? 'user';
  if (!['user', 'project'].includes(scope)) fail('INVALID_INPUT', 'Scope is user or project');
  if (options.name !== undefined) serverName('', options.name);
  if (options.globalRule !== undefined && typeof options.globalRule !== 'boolean') fail('INVALID_INPUT', 'globalRule is true, false or absent');
  return { agents, scope, project: resolve(options.project ?? process.cwd()), env: options.env ?? process.env };
}
// Agent CLIs (claude, codex, ...) get the scrubbed git environment: they may run git themselves,
// and an inherited GIT_DIR would point it at another repository than the one they work in.
// On Windows a timed-out CLI goes with its whole tree: killing the cmd.exe that runs a shim
// would leave the CLI itself running. Without taskkill, the child alone, its pipes closed so
// the caller isn't held by a grandchild.
const killTree = child => execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, error => {
  if (!error) return;
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.kill();
});
async function run(cli, args, env, cwd) {
  const command = await commandLine(cli, args, env);
  const running = exec(command.file, command.args, { env: gitEnvironment(env), cwd, timeout: WINDOWS ? 0 : 60000, maxBuffer: 1024 * 1024, ...command.options });
  if (!WINDOWS) return running;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(running.child); }, 60000);
  try { return await running; } catch (error) { if (timedOut) error.killed = true; throw error; } finally { clearTimeout(timer); }
}

// Puts one skill into one location's directory, for the harnesses that location serves there.
async function installSkill(place, skill, records, results, { link, force, adopt, root, env = process.env }) {
  const { location = null, agents, directory, keys, scope } = place;
  const target = join(directory, skill.name);
  let record = records.find(item => item.kind === 'skill' && item.path === target);
  let recovered = false;
  if (record?.pending) {
    const settled = await settle(record);
    if (!settled?.recovered) await discardBuilt(record);
    records.splice(records.indexOf(record), 1, ...(settled ? [settled] : []));
    recovered = Boolean(settled?.recovered);
    if (settled) delete settled.recovered;
    record = settled ?? undefined;
  }
  // The copy this record describes was deleted and another put in its place. The record stays, so
  // status and every install name it; the copy is taken back only with the installed content.
  let readopted = false;
  if (record && await skillState(record) === 'replaced') {
    if (await mayReadopt(record, root, env, adopt)) { record.identity = await fileIdentity(target); readopted = true; }
    else if (!force) {
      const served = servedBy(record);
      return results.push({ agent: served[0], agents: served, kind: 'skill', name: skill.name, path: target, action: 'conflict', code: 'SKILL_REPLACED', state: 'replaced', reason: replacedReason(target, await sameContent(record)) });
    }
  }
  const served = union(record ? servedBy(record) : [], agents);
  const content = await adapted(skill.path, keys);
  const report = (action, extra = {}) => results.push({ agent: served[0], agents: served, kind: 'skill', name: skill.name, path: target, action, ...extra });
  // Generated skills are always copied, so the installed file is exactly what was rendered.
  if (link && content && !skill.generated) return report('conflict', { code: 'LINK_NEEDS_COPY', reason: `${target} needs adapted frontmatter; install this skill without --link` });
  const mode = link && !skill.generated ? 'link' : 'copy';
  const sourceHash = await hashTree(skill.path);
  const entry = extra => ({ agents: served, kind: 'skill', name: skill.name, path: target, source: skill.path, mode, sourceHash,
    ...(location ? { location, scope } : {}), ...(skill.generated ? { generated: true } : {}), ...(root ? { root } : {}), ...extra });
  let current = record;
  const keep = next => { records.splice(0, records.length, ...records.filter(item => item !== current), ...(next ? [next] : [])); current = next; };
  if (await exists(target)) {
    if (!record) {
      if (!force) return report('conflict', { code: 'SKILL_FOREIGN', reason: `${target} exists and was not installed by Context Kit; remove it or pass --force` });
    } else {
      const state = await skillState(record);
      if (state === 'changed' && !force) return report('conflict', { code: 'SKILL_EDITED', reason: `${target} was edited since install; pass --force to replace it` });
      if (state === 'installed' && record.mode === mode && record.source === skill.path && (mode === 'link' || record.sourceHash === sourceHash)) {
        const { agent: _, ...rest } = record;
        // A record from before identities were kept gets one now, from the copy it matches.
        keep({ ...rest, ...entry({}), ...(mode === 'copy' ? { installedHash: record.installedHash } : {}), identity: record.identity ?? await fileIdentity(target) });
        return report('unchanged', { ...(recovered ? { recovered: true } : {}), ...(readopted ? { readopted: true } : {}) });
      }
    }
  }
  // Built beside the target, then swapped in by rename; a failure never leaves a partial skill,
  // and the copy it would have replaced is put back.
  const temporary = join(directory, `.context-kit-${skill.name}-${process.pid}-${Date.now()}`);
  const aside = `${temporary}-old`;
  let moved = false;
  const { agent: _, ...prior } = record ?? {};
  try {
    if (mode === 'link') await symlink(skill.path, temporary, 'dir');
    else {
      await cp(skill.path, temporary, { recursive: true });
      if (content) await writeFile(join(temporary, 'SKILL.md'), content);
    }
    // Evidence before the swap: what is about to be put there, down to the built copy's inode,
    // so an install interrupted after the swap is completed by the next, and nothing else is.
    const pending = { mode, source: skill.path, sourceHash, ...(mode === 'copy' ? { hash: await hashTree(temporary) } : {}),
      identity: await fileIdentity(temporary), ...(record ? {} : { first: true }) };
    const { mode: _m, source: _s, sourceHash: _h, installedHash: _i, ...bare } = entry({});
    keep(record ? { ...prior, agents: served, pending } : { ...bare, pending });
    await place.save?.();
    if (await exists(target)) { await rename(target, aside); moved = true; }
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    if (moved) await rename(aside, target).catch(() => {});
    keep(record ?? null);
    return report('failed', writeFailure(error, directory));
  }
  if (moved) await rm(aside, { recursive: true, force: true }).catch(() => {});
  keep(entry({ ...(mode === 'copy' ? { installedHash: await hashTree(target) } : {}), identity: await fileIdentity(target) }));
  report(record ? 'updated' : 'installed', readopted ? { readopted: true } : {});
}

// Prepares a location's directory; a coded reason when it cannot be written safely. The shared
// location is <home or project>/.agents/skills, so its anchor is two levels up.
async function prepareDirectory(place) {
  if (LOCATIONS[place.location]?.guarded) {
    const link = await symlinkedBelow(dirname(dirname(place.directory)), place.directory);
    if (link) return { code: 'SYMLINKED_PATH', reason: `${link} is a symbolic link; Context Kit writes ${place.directory} only through real directories` };
  }
  try { await mkdir(place.directory, { recursive: true }); }
  catch (error) { return writeFailure(error, place.directory); }
  await sweepTemporaries(place.directory);
  return null;
}
// Copies an interrupted install left beside their destination (`.context-kit-<skill>-<pid>-<ms>`,
// `-old` for a set-aside copy). Their age is the creation time in the name, which a rename keeps
// (mtime doesn't say when a copy was set aside); only ones over an hour old go, so a concurrent
// install's are kept.
const TEMPORARY = /^\.context-kit-.+-\d+-(\d+)(?:-old)?$/;
async function sweepTemporaries(directory) {
  for (const name of await readdir(directory).catch(() => [])) {
    const created = Number(name.match(TEMPORARY)?.[1]);
    if (created && Date.now() - created > 3600000) await rm(join(directory, name), { recursive: true, force: true }).catch(() => {});
  }
}

// Moves Codex's copies from the recorded legacy directory (not today's $CODEX_HOME) to the
// shared location: a legacy copy goes only once its replacement is installed and matches its
// source, and an edited one, or one whose replacement failed, stays with its record.
async function moveLegacyCodex(place, skills, records, results, env, save, { force }) {
  for (const legacy of records.filter(legacyCodex)) {
    const skill = skills.find(item => item.name === legacy.name);
    const target = join(place.directory, legacy.name);
    const report = (action, extra = {}) => results.push({ agent: 'codex', agents: servedBy(legacy), kind: 'skill', name: legacy.name, path: legacy.path, action, ...extra });
    const outcome = results.find(item => item.kind === 'skill' && item.path === target);
    if (skill && !['installed', 'updated', 'unchanged'].includes(outcome?.action)) {
      report('kept', { code: outcome?.code ?? 'NOT_MOVED', replacement: target,
        reason: `kept for Codex: its replacement at ${target} was not installed (${outcome?.reason ?? 'not attempted'})` });
      continue;
    }
    if (skill) {
      const replacement = records.find(item => item.kind === 'skill' && item.path === target);
      const content = await adapted(skill.path, place.keys);
      const matches = replacement?.mode === 'link' ? await linkTarget(target) === skill.path
        : await exists(target) && await hashTree(target) === await hashTree(skill.path, content);
      if (!matches) { report('kept', { code: 'VERIFY_FAILED', replacement: target, reason: `kept for Codex: ${target} does not match its source` }); continue; }
    }
    const state = await skillState(legacy);
    // Replaced since install: whatever is there now isn't the copy that was installed.
    if (state === 'replaced') {
      records.splice(records.indexOf(legacy), 1);
      await save();
      report('skipped', { code: 'SKILL_FOREIGN', reason: `${legacy.path} was replaced since install by a copy Context Kit didn't put there; it is left as it is` });
      continue;
    }
    if (state === 'changed' && !force) {
      report('kept', { code: 'SKILL_EDITED', ...(skill ? { replacement: target } : {}),
        reason: `${legacy.path} was edited since install, so it is kept${skill ? ` beside ${target}` : ''}; merge your edits, then remove it or pass --force` });
      continue;
    }
    if (state !== 'missing') {
      const link = await symlinkedBelow(anchorFor(legacy.path, env), dirname(legacy.path));
      if (link) { report('kept', { code: 'SYMLINKED_PATH', reason: `${link} is a symbolic link; remove ${legacy.path} yourself` }); continue; }
    }
    // The copy goes first, then its record: an interruption leaves a record of a missing copy,
    // which the next install drops, never an unrecorded copy nothing would remove.
    if (state !== 'missing') {
      try { await rm(legacy.path, { recursive: true, force: true }); }
      catch (error) { report('kept', writeFailure(error, dirname(legacy.path))); continue; }
    }
    records.splice(records.indexOf(legacy), 1);
    await save();
    report(skill ? 'moved' : 'removed', skill ? { to: target } : {});
  }
}

// Pull hooks: when the workspace is a git checkout, post-merge and post-rewrite run
// `repos sync` so generated skills follow pulled hub changes. They name this machine's
// Node and core, so they live in the checkout's hooks directory, never in the workspace.
const HOOKS = ['post-merge', 'post-rewrite'];
const HOOK_MARK = '# Managed by Context Kit (agents install).';
const quote = value => `'${value.replaceAll("'", `'\\''`)}'`;
function hookScript(root) {
  return `#!/bin/sh\n${HOOK_MARK} Rebuilds generated skills after a pull; never fails it.\n` +
    `said=$(${entryCommand('hub').map(quote).join(' ')} --root ${quote(root)} repos sync 2>&1 >/dev/null) ||\n` +
    `  echo 'context-kit: repos sync failed; run it in the workspace: ${BINARY ? 'context-kit repos sync' : 'npm run hub -- repos sync'}' >&2\n` +
    `printf '%s\\n' "$said" | grep '^context-kit: guidance' >&2\nexit 0\n`;
}
async function hooksDirectory(root) {
  try {
    // -C and a scrubbed environment: an inherited GIT_DIR (say, from another repository's hook)
    // must never make this workspace's hooks land in another repository.
    const top = (await git(root, ['rev-parse', '--show-toplevel'], { timeout: 10000 })).stdout.trim();
    if (await realpath(top) !== await realpath(root)) return null;
    return resolve(root, (await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks'], { timeout: 10000 })).stdout.trim());
  } catch { return null; }
}
// Only a file that isn't there is missing; one that can't be read is never treated as absent.
const readIfPresent = path => readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
async function hookState(record) {
  let text;
  try { text = await readIfPresent(record.path); } catch { return 'unreadable'; }
  return text === null ? 'missing' : sha(text) === record.installedHash ? 'installed' : 'changed';
}
async function installHooks(root, records, { force = false }) {
  const directory = await hooksDirectory(root);
  if (!directory) return HOOKS.map(name => ({ kind: 'hook', name, action: 'skipped', reason: 'the workspace is not the top of a git checkout; run git init, then agents install' }));
  try { await mkdir(directory, { recursive: true }); }
  catch (error) { return HOOKS.map(name => ({ kind: 'hook', name, path: join(directory, name), action: 'failed', ...writeFailure(error, directory) })); }
  const script = hookScript(root);
  const results = [];
  for (const name of HOOKS) {
    const path = join(directory, name);
    const record = records.find(item => item.kind === 'hook' && item.path === path);
    const report = (action, extra = {}) => results.push({ kind: 'hook', name, path, action, ...extra });
    let current;
    try { current = await readIfPresent(path); }
    catch (error) { report('failed', { code: 'NOT_READABLE', reason: `${path} can't be read (${error.code ?? 'error'}); it is left as it is` }); continue; }
    if (current !== null && !force) {
      if (!record && !current.includes(HOOK_MARK)) { report('conflict', { reason: `${path} exists and was not installed by Context Kit; add a repos sync line to it, or pass --force` }); continue; }
      if (record && await hookState(record) === 'changed') { report('conflict', { reason: `${path} was edited since install; pass --force to replace it` }); continue; }
      if (current === script) { if (!record) records.push({ kind: 'hook', name, path, root, installedHash: sha(script) }); report('unchanged'); continue; }
    }
    // Temporary file beside the hook, then rename, so a failure leaves the old hook whole.
    const temporary = join(directory, `.${name}.context-kit-${process.pid}-${Date.now()}`);
    try {
      await writeFile(temporary, script, { mode: 0o755 });
      await chmod(temporary, 0o755);
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      report('failed', writeFailure(error, directory));
      continue;
    }
    records.splice(0, records.length, ...records.filter(item => item !== record), { kind: 'hook', name, path, root, installedHash: sha(script) });
    report(record || current !== null ? 'updated' : 'installed');
  }
  return results;
}

// The merge tripwire: one Claude Code PreToolUse entry running this workspace's
// bin/merge-guard.mjs, written to the install scope's settings file. An entry belongs to
// this workspace when one of its command hooks contains that absolute path; nothing else
// (position, matcher) selects it, so other hooks and other workspaces' guards are left alone.
// The executable's entry (`<executable> merge-guard --root <root>`) is shared by every
// workspace that executable installs, so it names its root, and belongs to the workspace it
// names, whichever executable runs it.
const GUARD_NAME = 'merge-guard';
// The file that identifies this core's guard: the script Node runs, or the executable itself.
const guardScript = () => entryFiles('merge-guard').at(-1);
// This machine's Node by absolute path, as for the MCP server: a hook's shell may not see nvm's PATH.
const guardCommand = root => [...entryCommand('merge-guard'), ...(BINARY ? ['--root', root] : [])].map(quote).join(' ');
const guardEntry = root => ({ matcher: 'Bash', hooks: [{ type: 'command', command: guardCommand(root) }] });
const settingsFile = (scope, env, project) => scope === 'user'
  ? join(env.CLAUDE_CONFIG_DIR || join(home(env), '.claude'), 'settings.json') : join(project, '.claude', 'settings.local.json');
// This workspace's entries: the executable's naming its root, and Node's running this core's
// script, or, from the executable, the script in this workspace's own node_modules.
const ownsEntry = root => entry => Array.isArray(entry?.hooks) && entry.hooks.some(hook => {
  if (typeof hook?.command !== 'string') return false;
  if (/'merge-guard' '--root' /.test(hook.command)) return Boolean(root) && hook.command.includes(`'merge-guard' '--root' ${quote(root)}`);
  if (!BINARY) return hook.command.includes(guardScript());
  return Boolean(root) && hook.command.includes(join(root, 'node_modules', 'context-kit', 'bin', 'merge-guard.mjs'));
});
// The words of a command made only of single-quoted words, as quote() writes them, or null.
function quotedWords(command) {
  const words = [];
  const pattern = /'([^']*(?:'\\''[^']*)*)'(?: +|$)/y;
  let match;
  while (pattern.lastIndex < command.length && (match = pattern.exec(command))) words.push(match[1].replaceAll(`'\\''`, "'"));
  return match !== null && pattern.lastIndex === command.length ? words : null;
}
// The words of a PreToolUse entry that has the shape guardEntry() writes, or null.
function guardWords(entry) {
  if (!Array.isArray(entry?.hooks) || entry.hooks.length !== 1 || entry.hooks[0]?.type !== 'command' || typeof entry.hooks[0].command !== 'string') return null;
  const words = quotedWords(entry.hooks[0].command);
  if (words?.length === 4 && words[1] === 'merge-guard' && words[2] === '--root' && isAbsolute(words[0])) return words;
  return words?.length === 2 && words[1].endsWith(`${sep}bin${sep}merge-guard.mjs`) ? words : null;
}
// The file such an entry runs: the merge-guard script, or the executable.
const guardScriptOf = entry => { const words = guardWords(entry); return words ? words[words.length === 4 ? 0 : 1] : null; };
// Entries of that shape whose script is gone (a core that moved or was removed): they fail
// on every Bash call, so an install removes them.
async function deadGuards(entries) {
  const dead = [];
  for (const entry of entries) {
    const script = guardScriptOf(entry);
    if (script && script !== guardScript() && !await exists(script)) dead.push(entry);
  }
  return dead;
}
// The tripwire this workspace's own pinned core runs under Node, whatever Node runs it: what an
// install before a switch to the executable, or before a Node upgrade, wrote.
// Only the exact shape an install writes counts; a changed matcher, timeout or other key is an edit.
function nodeCoreGuard(entry, root) {
  const words = guardWords(entry);
  if (words?.length !== 2 || words[1] !== join(root, 'node_modules', 'context-kit', 'bin', 'merge-guard.mjs')) return false;
  const keys = value => Object.keys(value).sort().join(',');
  return entry.matcher === 'Bash' && keys(entry) === 'hooks,matcher' && keys(entry.hooks[0]) === 'command,type';
}
function guardState(settings, entry, root) {
  const entries = settings.hooks?.PreToolUse ?? [];
  if (entries.some(item => isDeepStrictEqual(item, entry))) return 'installed';
  return entries.some(ownsEntry(root)) ? 'edited' : 'missing';
}
async function installGuard(root, agent, scope, env, project, records, { force = false }) {
  const base = { agent, kind: 'guard', name: GUARD_NAME };
  if (agent === 'codex') return { ...base, action: 'unsupported', reason: 'Codex has no pre-command hook, so raw merges are not intercepted there; use context-kit pr land' };
  if (agent !== 'claude') return { ...base, action: 'unsupported', reason: `Context Kit installs the merge tripwire only for Claude Code, so raw merges are not intercepted in ${AGENTS[agent].label}; use context-kit pr land` };
  const path = settingsFile(scope, env, project);
  const result = { ...base, path };
  const entry = guardEntry(root);
  const owns = ownsEntry(root);
  const record = records.find(item => item.kind === 'guard' && item.path === path);
  const plan = async ({ data, text, missing }) => {
    const list = data.hooks?.PreToolUse ?? [];
    // Which containers the install itself created, so uninstall removes only those.
    const made = { createdFile: missing, createdHooks: data.hooks === undefined, createdPreToolUse: data.hooks?.PreToolUse === undefined };
    const blank = { ...record?.blank };
    const dead = await deadGuards(list);
    const live = list.filter(item => !dead.includes(item));
    const state = guardState({ hooks: { PreToolUse: live } }, entry, root);
    const change = new Map(list.flatMap((item, at) => dead.includes(item) ? [[at, undefined]] : []));
    const write = (added, report) => ({ text: editList(text, 'PreToolUse', change, added, blank), report, made, blank });
    if (state === 'installed') {
      if (!dead.length) return { done: true, report: { action: 'unchanged' }, made, blank };
      return write([], { action: 'updated', reason: `removed ${dead.length} merge-guard entr${dead.length > 1 ? 'ies' : 'y'} whose script is gone` });
    }
    // This workspace's entries are all ones an install wrote (its record, or its own core under
    // Node): the command changed, not the person, so it is replaced like any outdated copy.
    const ours = live.filter(owns);
    const previous = state === 'edited' && ours.length > 0
      && ours.every(item => (record?.entry && isDeepStrictEqual(item, record.entry)) || nodeCoreGuard(item, root));
    if (state === 'edited' && !force && !previous) {
      // Keep the record of what was installed, so a later run still knows its own entry.
      return { done: true, report: { action: 'edited', reason: `${path} holds an edited merge-guard entry; it is kept. Pass --force to replace it` },
        made, blank, kept: record?.entry };
    }
    const owned = list.flatMap((item, at) => !dead.includes(item) && owns(item) ? [at] : []);
    for (const at of owned) change.set(at, undefined);
    if (owned.length) change.set(owned[0], entry);
    return write(owned.length ? [] : [entry], { action: state === 'edited' ? 'updated' : 'installed' });
  };
  let outcome;
  try { outcome = await editSettings(path, plan, { keep: scope === 'user' }); }
  catch (error) { return settingsFailure(result, error); }
  const { made, blank } = outcome;
  const kept = { kind: 'guard', agent, name: GUARD_NAME, scope, path, root, ...(scope === 'project' ? { project } : {}), entry: outcome.kept ?? entry,
    createdFile: record?.createdFile ?? made.createdFile, createdHooks: record?.createdHooks ?? made.createdHooks,
    createdPreToolUse: record?.createdPreToolUse ?? made.createdPreToolUse, ...(Object.keys(blank).length ? { blank } : {}) };
  records.splice(0, records.length, ...records.filter(item => item !== record), kept);
  return { ...result, ...outcome.report, ...shown(outcome) };
}
async function guardStatus(record) {
  try { return guardState((await readSettings(record.path)).data, record.entry, recordRoot(record)); }
  catch (error) { if (error.code === 'SETTINGS_MALFORMED') return 'malformed'; throw error; }
}
// Removes exactly the recorded entry if it is still as written; an edited one is kept.
async function uninstallGuard(record, { force = false }) {
  const result = { agent: record.agent, kind: 'guard', name: record.name, path: record.path };
  const plan = async ({ data, text }) => {
    const state = guardState(data, record.entry, recordRoot(record));
    if (state === 'missing') return { done: true, report: { action: 'removed', reason: 'already absent' } };
    if (state === 'edited' && !force) return { done: true, report: { action: 'kept', state: 'edited', reason: 'edited since install; pass --force to remove it' } };
    const entries = data.hooks.PreToolUse;
    const at = entries.findIndex(item => isDeepStrictEqual(item, record.entry));
    const owns = ownsEntry(recordRoot(record));
    const gone = state === 'installed' ? [at] : entries.flatMap((item, index) => owns(item) ? [index] : []);
    const next = editList(text, 'PreToolUse', new Map(gone.map(index => [index, undefined])), [], record.blank ?? {});
    return { text: await emptied(dropEmpty(next, 'PreToolUse', record.createdPreToolUse, record.createdHooks, record.blank), record), report: { action: 'removed' } };
  };
  let outcome;
  try { outcome = await editSettings(record.path, plan, { keep: record.scope === 'user' }); }
  catch (error) { return { ...settingsFailure(result, error), action: 'kept' }; }
  return { ...result, ...outcome.report, ...shown(outcome) };
}

// The session hook: one SessionStart entry running `session --hook`, in Claude Code's user
// settings file (the tripwire's) and Codex's hooks.json. What is ours to replace or remove is
// exactly what the record says an install wrote (or was writing when it stopped); only without a
// record, an entry of exactly the shape written here that names this workspace. Any other group
// running the brief was edited. The records are in their own file, which an older core never reads.
const SESSION_KIND = 'session-hook';
const SESSION_NAME = 'session-brief';
const SESSION_AGENTS = ['claude', 'codex'];
// Not resume or fork: those carry the conversation, the brief included, already.
const MATCHER = 'startup|clear|compact';
const SESSION_TIMEOUT = 15;
const sessionFile = (agent, env) => resolve(agent === 'claude' ? settingsFile('user', env)
  : join(env.CODEX_HOME || join(home(env), '.codex'), 'hooks.json'));
const claudeEntry = (command, args, root) => ({ matcher: MATCHER,
  hooks: [{ type: 'command', command, args: [...args, '--root', root, 'session', '--hook'], timeout: SESSION_TIMEOUT }] });
// The launcher stays put when Node or the core moves, so Codex's trust in this text holds. On
// Windows Codex runs hooks in PowerShell, which needs & before a quoted path.
const codexEntry = directory => ({ matcher: MATCHER, hooks: [{ type: 'command', command: `${quote(join(directory, LAUNCHER))} session --hook`,
  ...(WINDOWS ? { commandWindows: `& ${powershellWord(join(directory, LAUNCHER_CMD))} session --hook` } : {}), timeout: SESSION_TIMEOUT }] });
function sessionEntry(agent, root, env) {
  if (agent === 'codex') return codexEntry(launcherDirectory(env));
  // Exec form: without Git Bash, Windows runs a command string in PowerShell, where a quoted
  // path is only a string.
  const [command, ...args] = entryCommand('hub');
  return claudeEntry(command, args, root);
}
// The launcher a Codex entry runs, or null.
function launcherIn(entry) {
  const command = entry?.hooks?.[0]?.command;
  const words = typeof command === 'string' && command.endsWith(' session --hook') ? quotedWords(command.slice(0, -' session --hook'.length)) : null;
  return words?.length === 1 ? words[0] : null;
}
const launcherOwner = async path => launcherRoot(await readFile(path, 'utf8').catch(() => null));
const isDirectory = path => stat(path).then(info => info.isDirectory(), () => false);
// Whether an entry is exactly what an install of one of these workspaces writes, from whatever core.
async function asWritten(agent, entry, roots) {
  if (agent === 'codex') {
    const launcher = launcherIn(entry);
    return launcher !== null && isDeepStrictEqual(entry, codexEntry(dirname(launcher))) && roots.includes(await launcherOwner(launcher));
  }
  const { command, args } = entry.hooks?.[0] ?? {};
  if (typeof command !== 'string' || !Array.isArray(args)) return false;
  // Run by Context Kit's executable, or by Node with its script: another program given the same words is someone's own.
  if (!(args.length === 4 && /^context-kit(-(darwin|linux|windows)-(x64|arm64))?(\.exe)?$/.test(basename(command))) && !(args.length === 5 && String(args[0]).endsWith(join('bin', 'hub.mjs')))) return false;
  return roots.some(root => isDeepStrictEqual(entry, claudeEntry(command, args.slice(0, -4), root)));
}
// Whether a group runs the brief of one of these workspaces (`names`: their roots, or for Codex
// their launchers), however it was edited.
const runsBrief = (entry, names) => (entry.hooks ?? []).some(handler => {
  const words = [handler.command, ...(Array.isArray(handler.args) ? handler.args : []), handler.commandWindows].filter(word => typeof word === 'string');
  const text = words.join(' ');
  return /\bsession\b/.test(text) && text.includes('--hook') && names.some(name =>
    words.includes(name) || [quote(name), powershellWord(name), `--root ${name} `, `${name} `].some(spelled => text.includes(spelled)));
});
// The positions in a SessionStart list of `ours`, which an install may replace or remove, and of
// `edited` groups. A Codex entry whose launcher another workspace owns now is neither.
async function classify(agent, list, root, record, env) {
  // A workspace that moved: what it recorded under its old path is still its own.
  const roots = [root, ...(record && record.root !== root ? [record.root] : [])];
  const written = [record?.entry, record?.pending].filter(Boolean);
  const launchers = [join(launcherDirectory(env), LAUNCHER), ...written.map(launcherIn).filter(Boolean)];
  const names = agent === 'claude' ? roots : launchers.flatMap(launcher => [launcher, `${launcher}.cmd`]);
  const ours = [];
  const edited = [];
  for (const [at, entry] of list.entries()) {
    const owner = agent === 'codex' && launcherIn(entry) ? await launcherOwner(launcherIn(entry)) : null;
    if (owner && !roots.includes(owner) && await isDirectory(owner)) continue;
    if (written.length ? written.some(each => isDeepStrictEqual(entry, each)) : await asWritten(agent, entry, roots)) ours.push(at);
    else if (runsBrief(entry, names)) edited.push(at);
  }
  return { ours, edited };
}
// Codex keys a hook's trust to its group's position in the file. So a group taken out of its
// hooks.json with others after it leaves an empty one in its place, which is recorded so a later
// install takes that place again; at the end of the list nothing is left.
const PLACEHOLDER = { hooks: [] };
// Adds to `change` what takes the groups at `removing` out, and returns the places left empty.
// Empty ones at the end go too, unless the end stays put (`trim` false).
function vacate(agent, list, removing, vacated, change, trim = true) {
  for (const at of removing) change.set(at, agent === 'codex' ? PLACEHOLDER : undefined);
  if (agent !== 'codex') return [];
  const now = at => change.has(at) ? change.get(at) : list[at];
  const empty = new Set([...vacated, ...removing].filter(at => isDeepStrictEqual(now(at), PLACEHOLDER)));
  for (let at = list.length - 1; trim && empty.has(at); at--) {
    change.set(at, undefined);
    empty.delete(at);
  }
  return [...empty].sort((a, b) => a - b);
}
// A group holding only the one handler: --force may replace or remove it.
const alone = (list, positions) => positions.filter(at => list[at].hooks.length === 1);
// Another existing workspace's record, as a copied .state holds: not this one's to act on.
const othersRecord = async (record, root) => record.root !== root && await isDirectory(record.root);
// What an install wrote, or was writing: a record without either only holds a place.
const holdsEntry = record => Boolean(record.entry ?? record.pending);

const sessionsPath = root => join(root, '.state', 'session-hooks.json');
async function loadSessions(root) {
  const path = sessionsPath(root);
  const malformed = why => fail('INVALID_CONFIG', `${path}: ${why}; fix it, or delete it and remove the session hooks yourself`);
  let items;
  try { items = JSON.parse(await readFile(path, 'utf8'))?.items; }
  catch (error) { if (error.code === 'ENOENT') return []; malformed(error.message); }
  const group = value => value === undefined || (plainObject(value) && Array.isArray(value.hooks));
  const sound = item => plainObject(item) && SESSION_AGENTS.includes(item.agent) && typeof item.path === 'string' && isAbsolute(item.path) &&
    typeof item.root === 'string' && group(item.entry) && group(item.pending) && (item.vacated === undefined || Array.isArray(item.vacated));
  if (!Array.isArray(items) || !items.every(sound)) malformed('not a list of session hook records');
  return items;
}
async function saveSessions(root, items) {
  await mkdir(join(root, '.state'), { recursive: true });
  await lockHeld(root);
  const path = sessionsPath(root);
  if (!items.length) return rm(path, { force: true });
  const temporary = `${path}.${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, items }, null, 2) + '\n');
    await rename(temporary, path);
  } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
}
// The file and `hooks` can hold the tripwire too: whichever entry goes last removes what either
// install created, so both records say so.
function shareCreated(records, sessions) {
  let changed = false;
  for (const session of sessions) {
    for (const guard of records.filter(item => item.kind === 'guard' && resolve(item.path) === session.path)) {
      for (const key of ['createdFile', 'createdHooks']) {
        const created = Boolean(guard[key] || session[key]);
        changed ||= guard[key] !== created || session[key] !== created;
        guard[key] = session[key] = created;
      }
      const blank = { ...guard.blank, ...session.blank };
      if (Object.keys(blank).length && !(isDeepStrictEqual(guard.blank, blank) && isDeepStrictEqual(session.blank, blank))) {
        changed = true;
        guard.blank = session.blank = blank;
      }
    }
  }
  return changed;
}

async function installSession(root, agent, scope, env, records, sessions, { force = false, trustCodexHook = false }) {
  const base = { agent, kind: SESSION_KIND, name: SESSION_NAME };
  if (!SESSION_AGENTS.includes(agent)) return { ...base, action: 'unsupported', reason: `Context Kit installs no session-start hook for ${AGENTS[agent].label}` };
  if (scope !== 'user') return { ...base, action: 'skipped', reason: 'the session hook is installed at user scope only' };
  if (agent === 'codex') {
    for (const name of WINDOWS ? [LAUNCHER, LAUNCHER_CMD] : [LAUNCHER]) {
      const launcher = records.find(item => item.kind === 'launcher' && (item.name ?? LAUNCHER) === name && item.root === root);
      if (!launcher || launcher.path !== join(launcherDirectory(env), name) || await launcherState(launcher) !== 'installed') {
        return { ...base, action: 'skipped', reason: `the hook runs the ${name} launcher, which this install couldn't write (see its launcher result)` };
      }
    }
  }
  const path = sessionFile(agent, env);
  const result = { ...base, path };
  let record = sessions.find(item => item.agent === agent && item.path === path);
  if (record && await othersRecord(record, root)) { sessions.splice(sessions.indexOf(record), 1); record = undefined; }
  const before = record;
  const entry = sessionEntry(agent, root, env);
  const remember = async next => {
    const others = sessions.filter(item => item !== record);
    sessions.splice(0, sessions.length, ...others, ...(next ? [next] : []));
    record = next;
    await saveSessions(root, sessions);
  };
  const plan = async ({ data, text, missing }) => {
    const list = data.hooks?.SessionStart ?? [];
    const { ours, edited } = await classify(agent, list, root, before, env);
    const at = list.findIndex(group => isDeepStrictEqual(group, entry));
    const blank = { ...before?.blank };
    const kept = { kind: SESSION_KIND, agent, name: SESSION_NAME, path, root, entry,
      createdFile: Boolean(before?.createdFile || missing), createdHooks: Boolean(before?.createdHooks || data.hooks === undefined),
      createdList: Boolean(before?.createdList || data.hooks?.SessionStart === undefined) };
    const recorded = vacated => ({ ...kept, ...(vacated.length ? { vacated } : {}), ...(Object.keys(blank).length ? { blank } : {}) });
    if (at < 0 && edited.length && !force) return { done: true, action: 'edited', record: before && holdsEntry(before) ? before : recorded(before?.vacated ?? []) };
    // Every other entry of ours goes, and with --force the edited ones that hold nothing else.
    const removing = [...ours, ...(force ? alone(list, edited) : [])].filter(position => position !== at);
    const change = new Map();
    const added = [];
    if (at < 0) {
      // In place of one of ours, else in the place one left, else at the end: never ahead of
      // another group.
      const spot = removing.length ? Math.min(...removing) : (before?.vacated ?? []).find(position => isDeepStrictEqual(list[position], PLACEHOLDER));
      if (spot === undefined) added.push(entry);
      else change.set(spot, entry);
    }
    const emptying = removing.filter(position => !change.has(position));
    // Only a removal shortens the list; what an install appends or replaces keeps its end.
    const vacated = vacate(agent, list, emptying, before?.vacated ?? [], change, emptying.length > 0 && !added.length);
    if (!change.size && !added.length) return { done: true, action: 'unchanged', record: recorded(vacated) };
    const next = editList(text, 'SessionStart', change, added, blank);
    // Recorded first: a run killed between the two still knows what it wrote.
    const present = list.find(group => [before?.entry, before?.pending].some(each => each && isDeepStrictEqual(group, each)));
    // Until the write lands, a place it was to take is still the file's to take.
    await remember({ ...recorded([...new Set([...before?.vacated ?? [], ...vacated])]), entry: present ?? before?.entry, pending: entry });
    return { text: next, action: ours.length || at >= 0 || (force && edited.length) ? 'updated' : 'installed', record: recorded(vacated) };
  };
  let outcome;
  try { outcome = await editSettings(path, plan); }
  catch (error) {
    const failed = settingsFailure(result, error);
    if (record !== before) await remember(before);
    return failed;
  }
  await remember(outcome.record);
  const { action } = outcome;
  if (action === 'edited') return { ...result, action, reason: `${path} holds an edited session-start entry for this workspace; it is kept. Pass --force to replace it`, ...shown(outcome) };
  return { ...result, action, ...shown(outcome), ...(agent === 'codex' ? await codexTrust(path, entry, env, { trust: trustCodexHook }) : {}),
    note: `The brief looks at folder names in your home directory; list any to leave out in ${join(root, IGNORE_FILE)}` };
}

async function sessionStatus(root, env) {
  let sessions;
  try { sessions = await loadSessions(root); }
  catch (error) { return [{ kind: SESSION_KIND, name: SESSION_NAME, path: sessionsPath(root), state: 'unknown', code: error.code, reason: error.message }]; }
  const items = [];
  for (const record of sessions.filter(holdsEntry)) {
    const item = { agent: record.agent, kind: SESSION_KIND, name: SESSION_NAME, path: record.path };
    let state;
    let found;
    try {
      const list = (await readSettings(record.path)).data.hooks?.SessionStart ?? [];
      const { ours, edited } = await classify(record.agent, list, root, record, env);
      state = ours.length ? 'installed' : edited.length ? 'edited' : 'missing';
      found = list[ours[0]];
    } catch (error) { state = error.code === 'SETTINGS_MALFORMED' ? 'malformed' : 'unreadable'; }
    const from = state === 'installed' && movedFrom(record, root);
    items.push({ ...item, ...(from ? { state: 'moved', from, reason: `installed from ${from}; run agents install` } : { state }),
      ...(state === 'installed' && !from && record.agent === 'codex' ? await codexTrust(record.path, found, env) : {}) });
  }
  return items;
}

// Removes this workspace's entries; an edited one is kept unless forced, and a group holding
// another handler is kept either way. Returns the `result` to report, if any, and the record to
// keep: null drops it, and a place left empty in Codex's file keeps one without an entry.
async function uninstallSession(root, record, env, { force = false }) {
  const result = { agent: record.agent, kind: SESSION_KIND, name: SESSION_NAME, path: record.path };
  if (await othersRecord(record, root)) return { result: { ...result, action: 'skipped', reason: `recorded by the workspace at ${record.root}, so it is left as it is` }, record: null };
  const without = ({ entry: _, pending: __, vacated: ___, ...rest }, vacated) => vacated.length ? { ...rest, vacated } : null;
  const plan = async ({ data, text }) => {
    const list = data.hooks?.SessionStart ?? [];
    const { ours, edited } = await classify(record.agent, list, root, record, env);
    const removing = ours.length ? ours : force ? alone(list, edited) : [];
    if (!removing.length && edited.length) {
      return { done: true, record, report: { action: 'kept', state: 'edited',
        reason: force ? 'its group holds another hook too; remove Context Kit\'s handler yourself' : 'edited since install; pass --force to remove it' } };
    }
    const change = new Map();
    const vacated = vacate(record.agent, list, removing, record.vacated ?? [], change);
    const theirs = !removing.length && list.some(group => isDeepStrictEqual(group, record.entry));
    const report = removing.length ? { action: 'removed' } : theirs ? { action: 'skipped', reason: "another workspace's launcher runs it now, so it is left as it is" }
      : { action: 'removed', reason: 'already absent' };
    if (!change.size) return { done: true, record: theirs ? null : without(record, vacated), report };
    let next = editList(text, 'SessionStart', change, [], record.blank ?? {});
    if (!vacated.length) next = await emptied(dropEmpty(next, 'SessionStart', record.createdList, record.createdHooks, record.blank), record);
    return { text: next, record: without(record, vacated), report };
  };
  let outcome;
  try { outcome = await editSettings(record.path, plan); }
  catch (error) { return { result: { ...settingsFailure(result, error), action: 'kept' }, record }; }
  // A record that only held a place has nothing of its own to report.
  return { result: holdsEntry(record) ? { ...result, ...outcome.report, ...shown(outcome) } : null, record: outcome.record };
}

// Codex runs a hook only once it is trusted, and only Codex says whether it is: its app-server
// lists the hook with its trust, and `config/batchWrite` records the hash it asks to trust.
const codexWait = () => { const ms = Number(process.env.CONTEXT_KIT_CODEX_WAIT_MS); return Number.isFinite(ms) && ms > 0 ? ms : 10000; };
// One conversation with `codex app-server`, JSON lines on stdio, within the wait. It ends with
// its whole process group (Codex installed by npm is a script running a binary), so a hung one
// holds nothing up and leaves nothing running.
async function withCodex(cli, env, converse) {
  const command = await commandLine(cli, ['app-server'], env);
  const child = spawn(command.file, command.args, { env: gitEnvironment(env), cwd: home(env), stdio: ['pipe', 'pipe', 'ignore'], detached: !WINDOWS, ...command.options });
  const waiting = new Map();
  let broken = null;
  let buffer = '';
  let next = 1;
  const stop = reason => {
    broken ??= new Error(reason);
    for (const { reject } of waiting.values()) reject(broken);
    waiting.clear();
  };
  child.on('error', () => stop('not runnable'));
  child.on('close', () => stop('closed'));
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 4 * 1024 * 1024) { buffer = ''; return stop('too much output'); }
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      let message = null;
      try { message = JSON.parse(buffer.slice(0, at)); } catch { /* Not the protocol. */ }
      buffer = buffer.slice(at + 1);
      // Only answers to what was asked; Codex's own notifications and requests are ignored.
      const asked = message && !message.method && waiting.get(message.id);
      if (!asked) continue;
      waiting.delete(message.id);
      if (message.error) asked.reject(new Error('refused'));
      else asked.resolve(message.result);
    }
  });
  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params) => new Promise((done, reject) => {
    if (broken) return reject(broken);
    waiting.set(next, { resolve: done, reject });
    send({ id: next++, method, params });
  });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop('no answer in time'); }, codexWait());
  try {
    await request('initialize', { clientInfo: { name: 'context-kit', title: 'Context Kit', version: VERSION } });
    send({ method: 'initialized' });
    return await converse(request);
  } finally {
    clearTimeout(timer);
    await endProcess(child, timedOut ? 0 : 1000);
  }
}
async function endProcess(child, grace) {
  const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  const exit = ms => new Promise(done => {
    if (!running()) return done();
    const timer = setTimeout(done, ms);
    child.once('exit', () => { clearTimeout(timer); done(); });
  });
  child.stdin.end();
  if (grace) await exit(grace);
  if (WINDOWS) { if (running()) killTree(child); }
  else if (child.pid !== undefined) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already gone. */ } }
  await exit(5000);
  child.stdout.destroy();
  child.unref();
}
const TRUST_REMEDY = {
  untrusted: 'Codex runs this hook only once you trust it: run /hooks in Codex, or agents install --trust-codex-hook',
  disabled: 'the hook is turned off in Codex; turn it on with /hooks',
  unknown: "Codex didn't say whether it trusts this hook; check with /hooks in Codex",
};
const trusted = state => ({ trust: state, ...(TRUST_REMEDY[state] ? { remedy: TRUST_REMEDY[state] } : {}) });
const samePath = async (a, b) => {
  const real = async path => {
    const found = (await realpath(path).catch(() => path)).replace(/^\\\\\?\\/, '');
    return WINDOWS ? found.toLowerCase() : found;
  };
  return typeof a === 'string' && await real(a) === await real(b);
};
// { trust: trusted | untrusted | disabled | unknown, remedy? } for exactly the hook `entry` is in
// `path`, as Codex lists it; with `trust`, an untrusted one is trusted first. Never fails.
async function codexTrust(path, entry, env, { trust = false } = {}) {
  const cli = await which('codex', env);
  if (!cli) return trusted('unknown');
  const [handler] = entry.hooks;
  const command = WINDOWS ? handler.commandWindows : handler.command;
  try {
    return await withCodex(cli, env.CODEX_HOME ? { ...env, CODEX_HOME: resolve(env.CODEX_HOME) } : env, async request => {
      const find = async () => {
        const answer = await request('hooks/list', { cwds: [home(env)] });
        const matches = [];
        for (const hook of (answer?.data ?? []).flatMap(item => item?.hooks ?? [])) {
          if (hook?.source === 'user' && hook.eventName === 'sessionStart' && hook.matcher === MATCHER && hook.command === command &&
              await samePath(hook.sourcePath, path)) matches.push(hook);
        }
        return matches.length === 1 ? matches[0] : null;
      };
      const state = hook => !hook ? 'unknown' : hook.enabled === false ? 'disabled'
        : ['trusted', 'managed'].includes(hook.trustStatus) ? 'trusted'
          : ['untrusted', 'modified'].includes(hook.trustStatus) ? 'untrusted' : 'unknown';
      let hook = await find();
      if (trust && state(hook) === 'untrusted' && typeof hook.key === 'string' && typeof hook.currentHash === 'string') {
        // This hook's key only, with the hash Codex gave; what Codex says next is what's reported.
        await request('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value: { [hook.key]: { trusted_hash: hook.currentHash } }, mergeStrategy: 'upsert' }], reloadUserConfig: true })
          .catch(() => {});
        hook = await find();
      }
      return trusted(state(hook));
    });
  } catch { return trusted('unknown'); }
}

// The optional global rule (--global-rule): one small Claude Code user rule, context-kit.md in
// $CLAUDE_CONFIG_DIR/rules or ~/.claude/rules, which Claude Code loads in every project
// (code.claude.com/docs/en/memory, "User-level rules"). It says how repositories resolve and
// never lists them; the routing skill's description stays the mechanism. The opt-in is the
// record: a plain install keeps the rule until --no-global-rule or uninstall. Ownership is the
// record's file identity, never content alone, so a rule file Context Kit didn't write is
// never replaced or removed, even with --force.
const RULE = 'context-kit.md';
const RULE_MARK = '<!-- Managed by Context Kit (agents install --global-rule); agents install --no-global-rule removes it. -->';
const rulesDirectory = env => join(env.CLAUDE_CONFIG_DIR || join(home(env), '.claude'), 'rules');
function ruleText(entry) {
  return `# Your repositories\n\nThe user's own repositories resolve from any directory, so don't search the file system for one. ` +
    `When a request names one, call the \`${entry.resolve.tool}\` tool of the \`${entry.server}\` MCP server, or run ` +
    `\`${entry.launcher} ${entry.resolve.command}\`, and work in the checkout it gives. ` +
    `Read that checkout's AGENTS.md or CLAUDE.md before changing it.\n\n${RULE_MARK}\n`;
}
// A symbolic link from the config directory's anchor down to the rule file: written and deleted
// only through real directories.
const ruleLink = (path, env) => symlinkedBelow(anchorFor(dirname(path), env), path);
const RULE_CODES = { edited: 'RULE_EDITED', replaced: 'RULE_REPLACED', foreign: 'RULE_FOREIGN' };
const removeRule = (record, env, { force = false }) => removeOwned(record, { base: { agent: 'claude', kind: 'rule', name: RULE },
  codes: RULE_CODES, linked: path => ruleLink(path, env), force });
// The record once an interrupted run is finished; an edit it had set aside is reported.
const settleRule = (record, env, results) => settleOwned(record, { linked: path => ruleLink(path, env),
  kept: kept => results.push({ agent: 'claude', kind: 'rule', name: RULE, path: record.path, action: 'recovered', kept, reason: `an interrupted run had set your edit of ${record.path} aside; it is in ${kept}` }) });
// `want`: true (--global-rule), false (--no-global-rule) or undefined (as recorded).
async function installRule(root, agents, scope, env, records, entry, { globalRule: want, force = false, adopt = false }) {
  const index = records.findIndex(item => item.kind === 'rule');
  const results = [];
  let record = null;
  if (index >= 0) {
    try { record = await settleRule(records[index], env, results); }
    catch (error) {
      if (want === false) records.splice(index, 1, turnedOff(records[index]));
      return [{ agent: 'claude', kind: 'rule', name: RULE, path: records[index].path, action: want === false ? 'kept' : 'failed', code: error.code ?? 'WRITE_FAILED', reason: error.message }];
    }
    records.splice(index, 1, ...(record ? [record] : []));
  }
  const wanted = want ?? Boolean(record?.enabled);
  if (wanted) {
    for (const agent of agents.filter(item => item !== 'claude')) {
      results.push({ agent, kind: 'rule', name: RULE, action: 'unsupported', reason: `${AGENTS[agent].label} has no user rules directory Context Kit can own a file in; its routing skill still names your repositories` });
    }
  }
  if (!agents.includes('claude')) return results;
  if (scope !== 'user') {
    if (want) results.push({ agent: 'claude', kind: 'rule', name: RULE, action: 'skipped', reason: 'the global rule is a user rule; install at user scope with --global-rule' });
    return results;
  }
  const store = (previous, next) => records.splice(0, records.length, ...records.filter(item => item !== previous), ...(next ? [next] : []));
  const path = join(rulesDirectory(env), RULE);
  const report = (action, extra = {}) => results.push({ agent: 'claude', kind: 'rule', name: RULE, path, action, ...extra });
  // Opting out, or a rule left in an earlier CLAUDE_CONFIG_DIR: the recorded file goes first.
  if (record && (!wanted || record.path !== path)) {
    // Off is recorded first: a run killed after the delete must not bring the rule back.
    if (!wanted) { const on = record; record = { ...record, enabled: false }; store(on, record); await saveRecords(root, records); }
    const { drop, ...removed } = await removeRule(record, env, { force });
    results.push(removed);
    if (!drop) { store(record, { ...record, enabled: wanted }); return results; }
    store(record, null);
    record = null;
  }
  if (!wanted) return results;
  // Another file with exactly what was written (a restore, a sync service) is taken back by the
  // workspace that owns the launcher, or with --adopt, as for skills.
  await writeOwned({ record, seed: { kind: 'rule', agent: 'claude', name: RULE, path }, root, text: ruleText(entry), codes: RULE_CODES,
    messages: { replaced: `${path} was replaced by a file Context Kit didn't write; it is left as it is. Remove it, then agents install`,
      foreign: `${path} exists and was not written by Context Kit; it is left as it is. Rename it, then agents install --global-rule`,
      appeared: `${path} appeared during install; it is left as it is` },
    linked: file => ruleLink(file, env), force, readopt: async () => adopt || await ownsLauncher(root, env),
    store, save: () => saveRecords(root, records), report });
  return results;
}

// MCP registration through a harness's JSON config file (Copilot CLI, Cursor). The file must
// be plain JSON (JSON.parse) with no key listed twice; anything else, comments included, is
// refused untouched (CONFIG_MALFORMED), since rewriting it would lose the user's text. The one
// entry is edited in place in the text, so every other byte stays as it was and uninstall
// restores the file exactly. A symbolic link to the file, or in its directory path, is written
// through: the link stays and its target is edited, as a dotfile manager expects.
//
// Ownership is evidence, as for skills: the record holds the resolved target and the identity
// of the file the install wrote. Another target (a retargeted link) is someone else's file
// (`replaced`); another file at the target (rewritten since, by the harness or by hand) is
// still edited for our entry, but what the install created around it (the file, mcpServers, an
// empty object's text) is no longer claimed.
//
// Every write is checked against the file it was computed from: a capture link must show that
// file, unchanged, just before the swap, or the edit is computed again from what the file holds
// (bounded). A change made during the swap itself, in place, is detected afterwards and the file
// put back as that writer left it (MCP_CONFLICT). Bytes Context Kit can't account for are kept
// beside the file under an exclusive `.context-kit-displaced-` name rather than deleted. The
// residual is in place(): a writer that replaces the file by rename in the instant between the
// last check and the swap loses its change, and no copy of it is kept.
const skipSpace = (text, at) => { while (at < text.length && ' \t\n\r'.includes(text[at])) at++; return at; };
function stringEnd(text, at) {
  let next = at + 1;
  while (text[next] !== '"') next += text[next] === '\\' ? 2 : 1;
  return next + 1;
}
const malformed = (path, why) => Object.assign(new Error(`${path} ${why}; Context Kit edits only plain JSON and never rewrites a file it can't keep intact. Fix it, or add the entry by hand`), { code: 'CONFIG_MALFORMED' });
// The spans of a value in text JSON.parse accepted; objects list their members, arrays their
// elements. A key listed twice in an object is ambiguous (JSON.parse keeps the last), so it is
// refused wherever `refuses(trail, key)` says, everywhere unless given.
function scanValue(text, at, path, refuses = () => true, trail = []) {
  const start = skipSpace(text, at);
  if (text[start] === '{' || text[start] === '[') {
    const object = text[start] === '{';
    const members = [];
    const keys = new Set();
    let next = skipSpace(text, start + 1);
    if (text[next] === (object ? '}' : ']')) return { start, end: next + 1, members };
    for (;;) {
      let key = null;
      const memberStart = next;
      if (object) {
        const keyEnd = stringEnd(text, next);
        key = JSON.parse(text.slice(next, keyEnd));
        if (keys.has(key) && refuses(trail, key)) throw malformed(path, `lists a key more than once in one object (at line ${text.slice(0, memberStart).split('\n').length})`);
        keys.add(key);
        next = skipSpace(text, keyEnd) + 1;
      }
      const value = scanValue(text, next, path, refuses, [...trail, key ?? members.length]);
      members.push({ key, start: memberStart, value });
      next = skipSpace(text, value.end);
      if (text[next] === ',') { next = skipSpace(text, next + 1); continue; }
      return { start, end: next + 1, members };
    }
  }
  if (text[start] === '"') return { start, end: stringEnd(text, start) };
  const literal = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  literal.lastIndex = start;
  literal.exec(text);
  return { start, end: literal.lastIndex };
}
const lineIndent = (text, at) => text.slice(text.lastIndexOf('\n', at - 1) + 1, at).match(/^[ \t]*/)[0];
const splice = (text, start, end, insert = '') => text.slice(0, start) + insert + text.slice(end);
// Lines end as the file's do (CRLF or LF).
const endOfLine = text => text.includes('\r\n') ? '\r\n' : '\n';
const rendered = (value, indent, unit, eol) => JSON.stringify(value, null, unit).replaceAll('\n', `${eol}${indent}`);
// Adds a member as the object's last; removing it again restores the text exactly (an empty
// object's own text is recorded by the caller).
function addMember(text, object, key, value, unit) {
  const name = JSON.stringify(key);
  const eol = endOfLine(text);
  if (!object.members.length) {
    const outer = lineIndent(text, object.start);
    return splice(text, object.start, object.end, `{${eol}${outer}${unit}${name}: ${rendered(value, outer + unit, unit, eol)}${eol}${outer}}`);
  }
  const first = object.members[0];
  const last = object.members.at(-1);
  if (!text.slice(object.start, first.start).includes('\n')) return splice(text, last.value.end, last.value.end, `, ${name}: ${JSON.stringify(value)}`);
  const indent = lineIndent(text, first.start);
  return splice(text, last.value.end, last.value.end, `,${eol}${indent}${name}: ${rendered(value, indent, unit, eol)}`);
}
// Removes one of several members.
function removeMember(text, object, index) {
  const { members } = object;
  return index > 0 ? splice(text, members[index - 1].value.end, members[index].value.end) : splice(text, members[0].start, members[1].start);
}
function replaceValue(text, member, value, unit) {
  const multiline = text.slice(member.value.start, member.value.end).includes('\n');
  return splice(text, member.value.start, member.value.end, multiline ? rendered(value, lineIndent(text, member.start), unit, endOfLine(text)) : JSON.stringify(value));
}
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// Where a config path is written: a link's target, or the path through real directories, and
// the first directory that doesn't exist yet (which an install would create).
async function resolveTarget(path) {
  const info = await lstat(path).catch(() => null);
  if (info?.isSymbolicLink()) {
    try { return { real: await realpath(path), missing: null }; }
    catch { throw Object.assign(new Error(`${path} is a symbolic link to a file that doesn't exist; fix the link, then agents install`), { code: 'CONFIG_LINK_BROKEN' }); }
  }
  let existing = dirname(path);
  const rest = [basename(path)];
  for (;;) {
    const resolved = await realpath(existing).catch(() => null);
    if (resolved) return { real: join(resolved, ...rest), missing: rest.length > 1 ? join(resolved, rest[0]) : null };
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
}
// A file's text exactly as its bytes, or null when they aren't UTF-8: written back, a replaced
// byte would be a change. A byte order mark stays, and is then not JSON.
const exactText = bytes => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; } };
// Where JSON broke. Never the parser's message, which quotes the file, and settings hold credentials.
const jsonPlace = error => { const at = /line \d+ column \d+|position \d+/.exec(error.message)?.[0]; return at ? ` (at ${at})` : ''; };
// One config file, parsed: `text` is what the edit is computed from and `expected` what the file
// must hold for the swap (the same, except when folding in a change made during a swap).
function parseConfig(path, text) {
  if (text === null) throw malformed(path, 'is not UTF-8 text');
  let data;
  try { data = JSON.parse(text); } catch (error) { throw malformed(path, `is not plain JSON${jsonPlace(error)}`); }
  if (!plainObject(data)) throw malformed(path, 'does not hold a JSON object');
  if (data.mcpServers !== undefined && !plainObject(data.mcpServers)) throw malformed(path, 'has an mcpServers value that is not an object');
  const top = scanValue(text, 0, path);
  return { text, data, top, servers: top.members.find(member => member.key === 'mcpServers') ?? null, unit: text.match(/^[ \t]+(?=")/m)?.[0] ?? '  ' };
}
async function readConfig(path, parse = parseConfig) {
  const { real, missing: missingDirectory } = await resolveTarget(path);
  let text;
  try { text = exactText(await readFile(real)); }
  catch (error) {
    if (error.code === 'ENOENT') return { path, real, missingDirectory, text: null, expected: null, missing: true, data: {}, top: null, servers: null, identity: null };
    throw Object.assign(new Error(`${path} can't be read (${error.code ?? 'error'}); it is left as it is`), { code: writeCodes.has(error.code) ? 'NOT_READABLE' : 'READ_FAILED' });
  }
  return { path, real, missingDirectory, ...parse(path, text), expected: text, identity: await fileIdentity(real), mode: (await stat(real)).mode & 0o7777 };
}
const serverMember = (config, name) => config.servers?.value.members.find(member => member.key === name) ?? null;
const raced = () => Object.assign(new Error('raced'), { code: 'RACED' });
const conflict = (path, why) => Object.assign(new Error(`${path} ${why}`), { code: 'MCP_CONFLICT' });
// Files Context Kit leaves beside a config file. Each name carries the hash of what Context Kit
// expected it to hold: its own temporary (`t`), a capture of the file it read (`p`), the file an
// uninstall moved aside to delete (`o`), or a previous version it replaced or deleted (`v`).
// A previous version is kept, not deleted, because a harness holding the file open may still
// write to it; a later run deletes it once it is an hour old (CONTEXT_KIT_KEEP_PREVIOUS_MS) and
// still holds exactly what it held. Whatever holds something else is someone's bytes: it is
// moved to a new displaced name and reported. Leftovers of a process that is gone: a temporary
// that matches goes, a capture is a previous version, and a moved-aside file goes back when
// nothing took its place.
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const digest = text => sha(text).slice(0, 16);
// Whether a file holds exactly this text or these bytes; a decoded read could hide a difference.
const holds = async (path, expected) => { const bytes = await readFile(path).catch(() => null); return bytes !== null && expected !== null && bytes.equals(Buffer.from(expected)); };
const keepPrevious = () => Number(process.env.CONTEXT_KIT_KEEP_PREVIOUS_MS ?? 3600000);
const leftoverPattern = real => new RegExp(`^\\.${basename(real).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.context-kit-(\\d+)-(\\d+)-([tpov])([0-9a-f]{16})$`);
// Config files with leftovers, and a directory an install created for one, so a later run can
// finish with them even after uninstall dropped the record (saved to .state/leftovers.json).
const noted = new Map();
const noteLeftover = (real, createdDirectory) => noted.set(real, { real, ...(createdDirectory ?? noted.get(real)?.createdDirectory ? { createdDirectory: createdDirectory ?? noted.get(real).createdDirectory } : {}) });
// A name nothing else has: linked, which never replaces an existing file, then the old name dropped.
async function displace(path, real) {
  for (let n = 0; ; n++) {
    const target = join(dirname(real), `${basename(real)}.context-kit-displaced-${Date.now()}-${process.pid}-${n}`);
    try { await link(path, target); } catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    await rm(path, { force: true });
    return target;
  }
}
// A second name of a file: dropped while the file is still at `real` (its data stays there),
// otherwise kept as a previous version, named by `verified` when its text was checked: a write
// since that check then shows, and is never cleaned up as the version it was.
async function release(path, real, verified) {
  if (sameFile(await fileIdentity(path), await fileIdentity(real))) return rm(path, { force: true });
  const text = verified ?? await readFile(path).catch(() => null);
  if (text === null) return;
  await rename(path, join(dirname(path), `.${basename(real)}.context-kit-${process.pid}-${Date.now()}-v${digest(text)}`)).catch(() => {});
  noteLeftover(real);
}
async function recoverConfig(real) {
  const directory = dirname(real);
  const pattern = leftoverPattern(real);
  const displaced = [];
  for (const name of await readdir(directory).catch(() => [])) {
    const match = name.match(pattern);
    if (!match) continue;
    const [, pid, made, kind, hash] = match;
    const gone = !alive(Number(pid)) || Date.now() - Number(made) > 3600000;
    if (kind !== 'v' && !gone) continue;
    const path = join(directory, name);
    if (!(await lstat(path).catch(() => null))?.isFile()) continue;
    try {
      if (kind === 'o') {
        try { await link(path, real); await rm(path, { force: true }); continue; } catch { /* Something took its place. */ }
      } else if (digest(await readFile(path)) === hash) {
        if (kind === 't' || Date.now() - Number(made) >= keepPrevious()) await rm(path, { force: true });
        else noteLeftover(real);
        continue;
      }
      displaced.push(await displace(path, real));
    } catch { /* Left as it is. */ }
  }
  return displaced;
}
const leftoversPath = root => join(root, '.state', 'leftovers.json');
// Finishes with earlier leftovers (see recoverConfig) and saves the ones still pending.
async function sweepLeftovers(root) {
  let entries = [];
  try { entries = JSON.parse(await readFile(leftoversPath(root), 'utf8')).items ?? []; } catch { /* None. */ }
  for (const entry of entries) noteLeftover(entry.real, entry.createdDirectory);
  const displaced = [];
  for (const entry of [...noted.values()]) {
    displaced.push(...await recoverConfig(entry.real));
    const left = (await readdir(dirname(entry.real)).catch(() => [])).some(name => leftoverPattern(entry.real).test(name));
    if (left) continue;
    if (entry.createdDirectory && !await exists(entry.real)) displaced.push(...await removeCreated(entry.createdDirectory, entry.real));
    noted.delete(entry.real);
  }
  return displaced;
}
async function saveLeftovers(root) {
  const items = [...noted.values()];
  if (!items.length) return rm(leftoversPath(root), { force: true });
  await mkdir(join(root, '.state'), { recursive: true });
  const temporary = `${leftoversPath(root)}.${process.pid}-${Date.now()}`;
  await writeFile(temporary, JSON.stringify({ version: 1, items }, null, 2) + '\n');
  await rename(temporary, leftoversPath(root));
}
// Puts `text` in place of config.expected (null: deletes the file), only while the file is the one
// read: a capture link of it must have the identity read and the expected content, and the path
// must still hold that file just before the rename. `hooks.directory(path)` runs before a missing
// directory is created and `hooks.built(identity)` before the swap, so the records can say what
// is about to happen. Throws RACED when nothing was written and the plan should be redone, and
// MCP_CONFLICT when another writer changed the file during the swap; then the file is put back as
// that writer left it.
//
// Residual: POSIX has no conditional rename, so a writer that replaces the file by its own rename
// between the last check and this rename loses its change. An in-place writer in that window is
// detected through the capture and its bytes put back.
async function place(config, text, hooks, depth = 0) {
  const { real } = config;
  // With `discard`, no previous version is kept beside the file.
  const retire = (file, verified) => config.discard ? rm(file, { force: true }) : release(file, real, verified);
  const directory = dirname(real);
  const stamp = `.${basename(real)}.context-kit-${process.pid}-${Date.now()}`;
  if (text === null) {
    // Moved aside, which is atomic, and checked: a file that isn't the one read is put back.
    const aside = join(directory, `${stamp}-o${digest(config.expected)}`);
    try { await rename(real, aside); } catch (error) { if (error.code === 'ENOENT') throw raced(); throw error; }
    // The deleted file is kept as a previous version: a harness holding it open may still write.
    if (sameFile(await fileIdentity(aside), config.identity) && await holds(aside, config.expected)) return retire(aside, config.expected);
    try { await link(aside, real); } catch {
      throw conflict(config.path, `was replaced during uninstall; the version it held is kept at ${await displace(aside, real)}`);
    }
    await retire(aside);
    throw raced();
  }
  if (config.missingDirectory) await hooks.directory?.(config.missingDirectory);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `${stamp}-t${digest(text)}`);
  const capture = join(directory, `${stamp}-p${digest(config.expected ?? '')}`);
  try {
    await writeFile(temporary, text, { mode: config.mode ?? 0o600, flag: 'wx' });
    await chmod(temporary, config.mode ?? 0o600);
    const built = await fileIdentity(temporary);
    await hooks.built?.(built);
    if (config.expected === null) {
      // A new file is linked into place, which fails if one appeared meanwhile.
      try { await link(temporary, real); } catch (error) { if (error.code === 'EEXIST') throw raced(); throw error; }
      return;
    }
    try { await link(real, capture); } catch (error) { if (error.code === 'ENOENT') throw raced(); throw error; }
    if (!sameFile(await fileIdentity(capture), config.identity) || !await holds(capture, config.expected)) { await retire(capture); throw raced(); }
    if (!sameFile(await fileIdentity(real), config.identity)) { await retire(capture); throw raced(); }
    await rename(temporary, real);
    // The capture names the file the swap displaced: an in-place write during the swap shows
    // there. Its bytes go back in place of ours, by the same checked swap; what can't go back
    // (another write meanwhile, or writes that keep coming) is kept displaced.
    const after = await readFile(capture);
    // The replaced file is kept as a previous version, as for a delete.
    if (after.equals(Buffer.from(config.expected))) return retire(capture, config.expected);
    if (depth >= 3) throw conflict(config.path, `kept changing while Context Kit edited it; the version another writer left is kept at ${await displace(capture, real)}`);
    try { await place({ ...config, expected: text, identity: built, missingDirectory: null }, after, {}, depth + 1); }
    catch (error) {
      if (error.code !== 'RACED' && error.code !== 'MCP_CONFLICT') throw error;
      throw conflict(config.path, `was changed while Context Kit edited it, and again before it could be put back; the version the first writer left is kept at ${await displace(capture, real)}`);
    }
    await retire(capture);
    throw conflict(config.path, 'was changed while Context Kit edited it, so it is left as the other writer left it. Run agents install again');
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}
// Reads, plans and places until the plan applies to what the file holds; every attempt is
// computed from what the file holds then, and nothing is written for an attempt that raced.
// `plan(config)` returns { done } to stop without writing, or { text } to write (null deletes).
async function transact(path, plan, hooks = {}, { parse, discard = false } = {}) {
  const displaced = await recoverConfig((await resolveTarget(path)).real);
  const tagged = error => Object.assign(error, displaced.length ? { displaced } : {});
  const read = async () => ({ ...await readConfig(path, parse), discard });
  let config = await read();
  for (let attempt = 0; attempt < 4; attempt++) {
    const step = await plan(config);
    if (step.done) return { ...step, config, displaced: [...displaced, ...(step.displaced ?? [])] };
    try { await place(config, step.text, hooks); return { ...step, config, displaced }; }
    catch (error) { if (error.code !== 'RACED') throw tagged(error); }
    try { config = await read(); }
    catch (error) {
      if (error.code !== 'CONFIG_MALFORMED') throw tagged(error);
      throw tagged(conflict(path, `was changed while Context Kit edited it, to something that isn't plain JSON; it is left as it is`));
    }
  }
  throw tagged(conflict(path, 'kept changing while Context Kit edited it; nothing was written. Run agents install again'));
}
// Settings files: Claude Code's and Codex's hooks.json, which both hooks are written into. Only
// the spans an install adds, replaces or takes out ever change, so everything else stays byte
// for byte, and the write is the checked one MCP config files get.
const HOOK_LISTS = ['PreToolUse', 'SessionStart'];
// Where a key listed twice can't be edited faithfully (JSON keeps only the last): `hooks`, and
// everything on the way into the two lists and inside them. Anywhere else the text isn't touched.
const onEditedPath = (trail, key) => trail.length === 0 ? key === 'hooks' : trail[0] === 'hooks' && (trail.length === 1 || HOOK_LISTS.includes(trail[1]));
const soundGroup = group => plainObject(group) && (group.hooks === undefined || (Array.isArray(group.hooks) && group.hooks.every(plainObject)));
function parseSettings(path, text) {
  const refuse = why => fail('SETTINGS_MALFORMED', `${path} ${why}; fix it, then agents install`);
  if (text === null) refuse('is not UTF-8 text');
  let data;
  try { data = JSON.parse(text); } catch (error) { refuse(`is not valid JSON${jsonPlace(error)}`); }
  if (!plainObject(data) || (data.hooks !== undefined && !plainObject(data.hooks))) refuse('does not hold settings with a hooks object');
  // Both lists an install edits are checked before either entry is written.
  for (const event of HOOK_LISTS) {
    const list = data.hooks?.[event];
    if (list === undefined) continue;
    if (!Array.isArray(list)) refuse(`does not hold settings with a hooks.${event} list`);
    if (!list.every(soundGroup)) refuse(`has a group in hooks.${event} that isn't an object with a list of hooks`);
  }
  try { scanValue(text, 0, path, onEditedPath); }
  catch (error) {
    if (error.code !== 'CONFIG_MALFORMED') throw error;
    refuse('lists a key twice where the hooks an install edits are, and only the last would be kept');
  }
  return { text, data };
}
// What status reads: { data }, or { missing: true }.
async function readSettings(path) {
  let text;
  try { text = exactText(await readFile(path)); } catch (error) { if (error.code === 'ENOENT') return { data: {}, missing: true }; throw error; }
  return parseSettings(path, text);
}
const spans = text => scanValue(text, 0, '', () => false);
const memberOf = (node, key) => node.members.findLast(member => member.key === key);
// Adds an element as the array's last; removing it again restores the text exactly.
function appendElement(text, array, value, unit) {
  const eol = endOfLine(text);
  if (!array.members.length) {
    const outer = lineIndent(text, array.start);
    return splice(text, array.start, array.end, `[${eol}${outer}${unit}${rendered(value, outer + unit, unit, eol)}${eol}${outer}]`);
  }
  const first = array.members[0];
  const last = array.members.at(-1);
  if (!text.slice(array.start, first.start).includes('\n')) return splice(text, last.value.end, last.value.end, `, ${JSON.stringify(value)}`);
  const indent = lineIndent(text, first.start);
  return splice(text, last.value.end, last.value.end, `,${eol}${indent}${rendered(value, indent, unit, eol)}`);
}
// `text` with hooks.<event> edited: `change` maps a group's position to its new value, or to
// undefined to take it out, and `added` go at the end. A container that isn't there is made;
// `blank` keeps how an empty one that is filled was written, to put it back.
function editList(text, event, change, added, blank) {
  if (!text) return `${JSON.stringify({ hooks: { [event]: added } }, null, 2)}\n`;
  const unit = text.match(/^[ \t]+(?=")/m)?.[0] ?? '  ';
  const list = () => memberOf(memberOf(spans(text), 'hooks').value, event).value;
  const top = spans(text);
  const hooks = memberOf(top, 'hooks');
  if (!hooks || !memberOf(hooks.value, event)) {
    if (!added.length) return text;
    const object = hooks ? hooks.value : top;
    if (!object.members.length) blank[hooks ? 'hooks' : 'top'] = text.slice(object.start, object.end);
    return addMember(text, object, hooks ? event : 'hooks', hooks ? added : { [event]: added }, unit);
  }
  const removed = [];
  for (const [at, value] of change) {
    if (value === undefined) removed.push(at);
    else text = replaceValue(text, list().members[at], value, unit);
  }
  for (const at of removed.sort((a, b) => b - a)) {
    const array = list();
    text = array.members.length === 1 ? splice(text, array.start, array.end, blank[event] ?? '[]') : removeMember(text, array, at);
  }
  for (const group of added) {
    const array = list();
    if (!array.members.length) blank[event] = text.slice(array.start, array.end);
    text = appendElement(text, array, group, unit);
  }
  return text;
}
// Takes out the containers an install made, once nothing is left in them.
function dropEmpty(text, event, createdList, createdHooks, blank = {}) {
  const drop = (object, key, empty) => object.members.length === 1 ? splice(text, object.start, object.end, empty ?? '{}')
    : removeMember(text, object, object.members.findIndex(member => member.key === key));
  const hooks = memberOf(spans(text), 'hooks');
  const list = hooks && memberOf(hooks.value, event);
  if (createdList && list && !list.value.members.length) text = drop(hooks.value, event, blank.hooks);
  const top = spans(text);
  if (createdHooks && memberOf(top, 'hooks')?.value.members.length === 0) text = drop(top, 'hooks', blank.top);
  return text;
}
// A file the install made goes once nothing is in it, unless a link has since been put there.
const emptied = async (text, record) => record.createdFile && isDeepStrictEqual(JSON.parse(text), {}) &&
  !await lstat(record.path).then(info => info.isSymbolicLink(), () => false) ? null : text;
// One edit of a settings file, both hooks' way of writing it: through a link to its target,
// checked against what was read just before the swap, and computed again when another program
// wrote first. `plan` gets what the file holds and returns { done } or the new { text }. Without
// `keep`, no previous version stays beside the file, as for a file inside a project.
const editSettings = (path, plan, { keep = true } = {}) => transact(path,
  config => plan({ data: config.data, text: config.text ?? '', missing: Boolean(config.missing) }),
  {}, { parse: parseSettings, discard: !keep });
function settingsFailure(base, error) {
  // Another command holds the agents lock now: this one stops.
  if (error.code === 'AGENTS_BUSY') throw error;
  const shown = error.displaced?.length ? { displaced: error.displaced } : {};
  if (['SETTINGS_MALFORMED', 'CONFIG_LINK_BROKEN'].includes(error.code)) return { ...base, action: 'refused', code: error.code, reason: error.message, ...shown };
  if (error.code === 'MCP_CONFLICT') return { ...base, action: 'failed', code: 'SETTINGS_CONFLICT', reason: error.message.replace('Run agents install again', 'Run the command again'), ...shown };
  if (['NOT_READABLE', 'READ_FAILED'].includes(error.code)) return { ...base, action: 'failed', code: error.code, reason: error.message, ...shown };
  return { ...base, action: 'failed', reason: `could not write ${base.path}: ${error.message}`, ...shown };
}
// Read-only and tolerant: Gemini CLI's own settings may hold comments, which it allows.
async function readLoose(path) {
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) return null;
  const plain = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, string) => string ?? '').replace(/,(\s*[}\]])/g, '$1');
  try { return JSON.parse(plain); } catch { return null; }
}
const OWN_CODES = ['MCP_CONFLICT', 'NOT_READABLE', 'READ_FAILED'];
const configFailure = (base, error) => ({ ...configFailureOf(base, error), ...(error.displaced ? { displaced: error.displaced } : {}) });
const configFailureOf = (base, error) => ['CONFIG_MALFORMED', 'CONFIG_LINK_BROKEN'].includes(error.code)
  ? { ...base, action: 'refused', code: error.code, reason: error.message }
  : OWN_CODES.includes(error.code) ? { ...base, action: 'failed', code: error.code, reason: error.message }
    : { ...base, action: 'failed', ...writeFailure(error, base.path) };
const ownEntry = (record, value) => record.entry !== undefined && isDeepStrictEqual(value, record.entry);
// What the install created around its entry, claimed only while the file is the one it wrote.
const CREATED = ['createdFile', 'createdContainer', 'empty', 'createdDirectory'];
const createdBy = (record, config) => record && config.real === record.real && sameFile(config.identity, record.identity)
  ? Object.fromEntries(CREATED.filter(key => record[key] !== undefined).map(key => [key, record[key]])) : {};
const retargetedReason = (path, record) => `${path} now leads to ${record.now ?? 'another file'}, not the file Context Kit edited (${record.real}); it is left as it is`;
// Directories an install created for a config file, deepest first, while they are empty, after
// what an interrupted write left in the file's own directory.
async function removeCreated(createdDirectory, real) {
  const displaced = await recoverConfig(real);
  for (let directory = dirname(real); !relative(createdDirectory, directory).startsWith('..'); directory = dirname(directory)) {
    try { await rmdir(directory); } catch { break; }
    if (directory === createdDirectory) break;
  }
  return displaced;
}
// An install interrupted around its swap: the entry it wrote is its own only if the file at the
// recorded target is the very file it built. Otherwise the record is what it was before, and a
// directory a first install created for it goes while empty.
async function settleJson(record) {
  if (!record?.pending) return record;
  const { pending, ...prior } = record;
  const target = await resolveTarget(record.path).catch(() => null);
  if (pending.identity && target?.real === pending.real && sameFile(await fileIdentity(pending.real), pending.identity)) {
    const { first: _, ...done } = pending;
    return { ...prior, ...done };
  }
  if (pending.first && pending.createdDirectory) await removeCreated(pending.createdDirectory, join(pending.createdDirectory, basename(record.path)));
  return pending.first ? null : prior;
}
async function registerJson(agent, name, command, root, env, records, { force = false, save }) {
  const path = AGENTS[agent].mcp.file(env);
  const entry = AGENTS[agent].mcp.entry(command);
  const base = { agent, kind: 'mcp', name, path };
  const index = records.findIndex(item => item.kind === 'mcp' && item.agent === agent && item.path === path && item.name === name);
  let record = index < 0 ? null : await settleJson(records[index]);
  if (index >= 0) records.splice(index, 1, ...(record ? [record] : []));
  let current = record;
  const keep = next => { records.splice(0, records.length, ...records.filter(item => item !== current), ...(next ? [next] : [])); current = next; };
  const kept = { kind: 'mcp', agent, name, scope: 'user', path, root, command, entry };
  let made = {};
  let planned = {};
  let outcome;
  try {
    outcome = await transact(path, async config => {
      const member = serverMember(config, name);
      const found = member ? config.data.mcpServers[name] : undefined;
      const retargeted = record && !config.missing && config.real !== record.real;
      if (retargeted && !force) return { done: { action: 'conflict', code: 'MCP_REPLACED', state: 'replaced', reason: `${retargetedReason(path, { ...record, now: config.real })}; pass --force to edit it` } };
      const owner = retargeted ? null : record;
      if (member && !owner && !force) return { done: { action: 'conflict', code: 'MCP_FOREIGN', reason: `${path} already lists an MCP server named ${name} that Context Kit didn't add; remove it or pass --force` } };
      if (member && owner && !ownEntry(owner, found) && !force) return { done: { action: 'edited', state: 'edited', reason: `${path} holds an edited ${name} entry; it is kept. Pass --force to replace it` } };
      const inherited = createdBy(owner, config);
      if (member && isDeepStrictEqual(found, entry)) return { done: { action: 'unchanged', created: inherited } };
      let text;
      let created = { ...inherited };
      if (config.missing) {
        text = `${JSON.stringify({ mcpServers: { [name]: entry } }, null, 2)}\n`;
        // A directory the install created earlier and is still there stays its own.
        created = { createdFile: true, createdContainer: true, ...(owner?.createdDirectory && !config.missingDirectory ? { createdDirectory: owner.createdDirectory } : {}) };
      } else if (!config.servers) {
        text = addMember(config.text, config.top, 'mcpServers', { [name]: entry }, config.unit);
        const { createdFile } = inherited;
        created = { ...(createdFile ? { createdFile } : {}), createdContainer: true, ...(config.top.members.length ? {} : { empty: config.text.slice(config.top.start, config.top.end) }) };
      } else if (member) text = replaceValue(config.text, member, entry, config.unit);
      else {
        const servers = config.servers.value;
        text = addMember(config.text, servers, name, entry, config.unit);
        if (!inherited.createdContainer) {
          delete created.empty;
          if (!servers.members.length) created.empty = config.text.slice(servers.start, servers.end);
        }
      }
      planned = created;
      return { text, created };
    }, {
      // Recorded before the directory and before the swap, so an interrupted install's entry is
      // still its own and its directory goes with it.
      directory: async directory => { made.createdDirectory = directory; keep({ ...(record ?? kept), pending: { first: !record, createdDirectory: directory } }); await save(); },
      built: async identity => {
        const target = await resolveTarget(path);
        keep({ ...(record ?? kept), pending: { ...kept, first: !record, real: target.real, identity, ...planned, ...made } });
        await save();
      },
    });
  } catch (error) {
    keep(record);
    // The entry to add by hand.
    return { ...configFailure(base, error), entry };
  }
  if (outcome.done) {
    if (outcome.done.action === 'unchanged') keep({ ...kept, real: outcome.config.real, identity: outcome.config.identity, ...outcome.done.created });
    else keep(record);
    const { created: _, ...result } = outcome.done;
    return { ...base, ...result, ...shown(outcome) };
  }
  const real = (await resolveTarget(path)).real;
  const createdDirectory = made.createdDirectory ?? outcome.created.createdDirectory;
  keep({ ...kept, ...outcome.created, ...(createdDirectory ? { createdDirectory } : {}), real, identity: await fileIdentity(real) });
  return { ...base, action: record && serverMember(outcome.config, name) ? 'updated' : 'installed', ...shown(outcome) };
}
// Copies of the file an interrupted write left that held bytes Context Kit can't account for.
const shown = outcome => outcome.displaced?.length ? { displaced: outcome.displaced,
  note: `kept what an interrupted write left beside the file, which may hold changes of yours: ${outcome.displaced.join(', ')}` } : {};
async function jsonState(record) {
  if (record.pending) return 'pending';
  let config;
  try { config = await readConfig(record.path); }
  catch (error) { return error.code === 'CONFIG_MALFORMED' ? 'malformed' : 'unreadable'; }
  if (!config.missing && config.real !== record.real) return 'replaced';
  const member = serverMember(config, record.name);
  if (!member) return 'missing';
  return ownEntry(record, config.data.mcpServers[record.name]) ? 'installed' : 'edited';
}
// Removes exactly the recorded entry from what the file holds now, and what the install created
// for it while the file is still the one it wrote. An edited entry stays unless forced; a file
// the path no longer leads to is someone else's (skipped, its record dropped).
async function uninstallJson(record, { force = false } = {}) {
  const base = { agent: record.agent, kind: 'mcp', name: record.name, path: record.path };
  const settled = await settleJson(record);
  if (!settled) return { ...base, action: 'skipped', drop: true, reason: 'its install never finished, so what is there is left as it is' };
  let outcome;
  try {
    outcome = await transact(record.path, async config => {
      if (!config.missing && config.real !== settled.real) return { done: { action: 'skipped', code: 'MCP_REPLACED', drop: true, reason: retargetedReason(record.path, { ...settled, now: config.real }) } };
      const member = serverMember(config, record.name);
      if (!member) {
        // A created file already gone (an uninstall interrupted after deleting it): its empty
        // directories go too.
        let kept = [];
        if (config.missing && settled.createdFile && settled.createdDirectory) {
          kept = await removeCreated(settled.createdDirectory, config.real);
          if (await exists(settled.createdDirectory)) noteLeftover(config.real, settled.createdDirectory);
        }
        return { done: { action: 'removed', drop: true, reason: 'already absent' }, displaced: kept };
      }
      if (!ownEntry(settled, config.data.mcpServers[record.name]) && !force) return { done: { action: 'kept', state: 'edited', reason: `${record.path} holds an edited ${record.name} entry; pass --force to remove it` } };
      const created = createdBy(settled, config);
      const servers = config.servers.value;
      const { top } = config;
      let text;
      if (servers.members.length > 1) text = removeMember(config.text, servers, servers.members.indexOf(member));
      else if (!created.createdContainer) text = splice(config.text, servers.start, servers.end, created.empty ?? '{}');
      else if (top.members.length > 1) text = removeMember(config.text, top, top.members.indexOf(config.servers));
      else text = created.createdFile ? null : splice(config.text, top.start, top.end, created.empty ?? '{}');
      return { text, created };
    });
  } catch (error) { return { ...configFailure(base, error), action: 'kept' }; }
  if (outcome.done) return { ...base, ...outcome.done, ...shown(outcome) };
  // Directories the install created, deepest first, while they are empty.
  const { createdDirectory } = outcome.created;
  if (outcome.text === null && createdDirectory) {
    outcome.displaced = [...outcome.displaced, ...await removeCreated(createdDirectory, outcome.config.real)];
    if (await exists(createdDirectory)) noteLeftover(outcome.config.real, createdDirectory);
  }
  return { ...base, action: 'removed', drop: true, ...shown(outcome) };
}

// The launcher: one managed `context-kit` script per user, in $XDG_BIN_HOME or ~/.local/bin,
// that runs this workspace's pinned core against its root from any directory. Its path is
// home-relative, so the routing skill can name it and keep working when the workspace moves;
// then the launcher fails with WORKSPACE_MOVED until agents install rewrites it. On Windows a
// `context-kit.cmd` beside it does the same for PowerShell and cmd; Git Bash runs the sh one.
const LAUNCHER = 'context-kit';
const LAUNCHER_CMD = 'context-kit.cmd';
const LAUNCHER_MARK = '# Managed by Context Kit (agents install): the context-kit launcher.';
const LAUNCHER_ROOT = '# Workspace: ';
const shellWord = value => /^[A-Za-z0-9_\/.,:@%+=-]+$/.test(value) ? value : quote(value);
export const launcherDirectory = env => env.XDG_BIN_HOME && isAbsolute(env.XDG_BIN_HOME) ? resolve(env.XDG_BIN_HOME) : join(home(env), '.local', 'bin');
// What a launcher says when the core it runs is gone.
const brokenCore = root => BINARY
  ? `The Context Kit executable this launcher runs is gone (${entryFiles('hub')[0]}); run agents install in ${root} with the core the workspace pins`
  : `The Node or Context Kit core this launcher runs is gone; run npm install and agents install in ${root}`;
function launcherScript(root) {
  // printf, not echo: some shells' echo rewrites backslashes in the JSON.
  const error = (code, message) => `printf '%s\\n' ${quote(JSON.stringify({ error: { code, message } }))} >&2`;
  const [executable, ...files] = entryFiles('hub');
  const session = code => `  if [ "$*" = "session --hook" ]; then printf '%s\\n' ${quote(hookOutput(failedBrief({ code })).trim())}; exit 0; fi\n`;
  return `#!/bin/sh\n${LAUNCHER_MARK} Runs this workspace's pinned core from any directory.\n` +
    `${LAUNCHER_ROOT}${JSON.stringify(root)}\nroot=${quote(root)}\n` +
    `if [ ! -d "$root" ]; then\n${session('WORKSPACE_MOVED')}  ${error('WORKSPACE_MOVED', `The workspace ${root} no longer exists. If it moved, run agents install once from its new location`)}\n  exit 1\nfi\n` +
    `if [ ! -x ${quote(executable)} ]${files.map(file => ` || [ ! -f ${quote(file)} ]`).join('')}; then\n${session('LAUNCHER_BROKEN')}  ${error('LAUNCHER_BROKEN', brokenCore(root))}\n  exit 1\nfi\n` +
    `exec ${entryCommand('hub').map(quote).join(' ')} --root "$root" "$@"\n`;
}
// The batch file: the same marker and root lines as REM comments, CRLF line endings. cmd reads
// each line in the console's code page, so the lines naming paths are read as UTF-8 (65001) and
// the caller's code page is put back before it returns. cmd expands % everywhere, so a path
// holding one is refused before anything is written (see batchUnsafe).
const batchEcho = text => `>&2 echo ${text.replace(/[\^&|<>()"]/g, '^$&')}`;
function launcherBatch(root) {
  const error = (code, message) => batchEcho(JSON.stringify({ error: { code, message } }));
  const session = code => `echo ${hookOutput(failedBrief({ code })).trim().replace(/[\^&|<>()"]/g, '^$&')}`;
  // What `session --hook` gets instead of an error.
  const asked = label => `  if "%~1"=="session" if "%~2"=="--hook" goto ${label}`;
  return [
    '@echo off',
    `REM ${LAUNCHER_MARK} Runs this workspace's pinned core from any directory.`,
    `REM ${LAUNCHER_ROOT}${JSON.stringify(root)}`,
    'setlocal DisableDelayedExpansion',
    'for /f "tokens=2 delims=:." %%c in (\'chcp\') do set "codepage=%%c"',
    'chcp 65001 >nul',
    `set "root=${root}"`,
    'set "status=1"',
    'if not exist "%root%\\" (',
    asked('moved'),
    `  ${error('WORKSPACE_MOVED', `The workspace ${root} no longer exists. If it moved, run agents install once from its new location`)}`,
    '  goto end',
    ')',
    ...entryFiles('hub').map(file => `if not exist "${file}" goto broken`),
    `${entryCommand('hub').map(word => `"${word}"`).join(' ')} --root "%root%" %*`,
    'set "status=%ERRORLEVEL%"',
    'goto end',
    ':broken',
    asked('silent'),
    error('LAUNCHER_BROKEN', brokenCore(root)),
    'goto end',
    ':moved',
    session('WORKSPACE_MOVED'),
    'set "status=0"',
    'goto end',
    ':silent',
    session('LAUNCHER_BROKEN'),
    'set "status=0"',
    ':end',
    'chcp %codepage% >nul',
    'exit /b %status%',
  ].join('\r\n') + '\r\n';
}
const batchUnsafe = root => [root, process.execPath, KIT_ROOT].find(path => /[%\r\n"]/.test(path));
const LAUNCHERS = {
  [LAUNCHER]: { script: launcherScript, unsafe: () => undefined },
  [LAUNCHER_CMD]: { script: launcherBatch, unsafe: batchUnsafe },
};
// The workspace a managed launcher or generated routing skill names, or null. In the batch
// launcher the lines are REM comments ending in CRLF.
function launcherRoot(text) {
  if (!text?.includes(LAUNCHER_MARK)) return null;
  const line = text.split('\n').map(item => item.replace(/\r$/, '').replace(/^REM /, '')).find(item => item.startsWith(LAUNCHER_ROOT));
  try { return line ? JSON.parse(line.slice(LAUNCHER_ROOT.length)) : null; } catch { return null; }
}
function skillRoot(text) {
  const value = text?.includes('Generated by Context Kit') ? text.match(/^- Workspace: (.+)$/m)?.[1] : null;
  if (!value) return null;
  if (!value.startsWith('"')) return value;
  try { return JSON.parse(value); } catch { return null; }
}
// The first symbolic link among the directory's components below HOME, or the directory
// itself outside HOME: the launcher is written only into real directories.
async function symlinkedComponent(directory, homeDirectory) {
  if (homeDirectory && directory.startsWith(homeDirectory + sep)) return symlinkedBelow(homeDirectory, directory);
  return await lstat(directory).then(info => info.isSymbolicLink(), () => false) ? directory : null;
}
// Whether `context-kit` on PATH is this launcher, and if not, why: the sh launcher as a POSIX
// shell (Git Bash, on Windows) finds it, the batch one as PowerShell and cmd do, through PATHEXT.
// PowerShell reads typographic apostrophes as quotes too, so each is doubled like the plain one.
const powershellWord = value => `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
// npm and npx put node_modules/.bin first on PATH for the command they run, and the core's own
// context-kit bin lives there: it says nothing about the shell the person types in.
const npmBin = directory => basename(directory) === '.bin' && basename(dirname(directory)) === 'node_modules';
async function launcherOnPath(path, env) {
  const own = (variable(env, 'PATH') || '').split(delimiter).filter(entry => !npmBin(entry)).join(delimiter);
  const pathKey = WINDOWS ? Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH' : 'PATH';
  const found = await which(LAUNCHER, { ...env, [pathKey]: own }, { exact: basename(path) !== LAUNCHER_CMD });
  if (found && await realpath(found).catch(() => found) === await realpath(path).catch(() => path)) return { onPath: true };
  if (found) return { onPath: false, reason: `${found} comes first on PATH; put ${dirname(path)} before it` };
  // Git Bash takes its PATH from the user's Path, so on Windows both launchers have one remedy.
  if (WINDOWS) {
    return { onPath: false, reason: `${dirname(path)} is not on PATH; in PowerShell run [Environment]::SetEnvironmentVariable('Path', ` +
      `${powershellWord(dirname(path) + delimiter)} + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User'), then restart your agents` };
  }
  return { onPath: false, reason: `${dirname(path)} is not on PATH; add export PATH=${shellWord(dirname(path))}:"$PATH" to your shell profile` };
}
async function launcherState(record) {
  let info;
  try { info = await lstat(record.path); } catch { return 'missing'; }
  if (!info.isFile()) return 'changed';
  return sha(await readFile(record.path, 'utf8')) === record.installedHash ? 'installed' : 'changed';
}
// Temporaries an interrupted launcher write left (`.context-kit.context-kit-<pid>-<ms>`, and
// `.context-kit.cmd.…`): by the creation time in their exact name, files over an hour old go, as
// for skill temporaries.
const LAUNCHER_TEMPORARY = /^\.context-kit(?:\.cmd)?\.context-kit-\d+-(\d+)$/;
async function sweepLauncherTemporaries(directory) {
  for (const name of await readdir(directory).catch(() => [])) {
    const created = Number(name.match(LAUNCHER_TEMPORARY)?.[1]);
    if (!created || Date.now() - created <= 3600000) continue;
    const path = join(directory, name);
    if ((await lstat(path).catch(() => null))?.isFile()) await rm(path, { force: true }).catch(() => {});
  }
}
async function installLauncher(root, records, env, server, { force = false }, name = LAUNCHER) {
  const directory = launcherDirectory(env);
  const path = join(directory, name);
  const result = { kind: 'launcher', name, path };
  const linked = await symlinkedComponent(directory, home(env));
  if (linked) return { ...result, action: 'refused', reason: `${linked} is a symbolic link; the launcher is written only into a real directory. Set XDG_BIN_HOME to one, then agents install` };
  const unsafe = LAUNCHERS[name].unsafe(root);
  if (unsafe !== undefined) return { ...result, action: 'refused', code: 'INVALID_INPUT', reason: `cmd can't run ${JSON.stringify(unsafe)}, which holds a %, a quote or a line break; use the context-kit launcher from Git Bash` };
  await sweepLauncherTemporaries(directory);
  // Records from before the batch launcher have no other name than context-kit.
  const previous = records.find(item => item.kind === 'launcher' && (item.name ?? LAUNCHER) === name);
  const record = previous?.path === path ? previous : null;
  const script = LAUNCHERS[name].script(root);
  let info = null;
  try { info = await lstat(path); } catch { /* None yet. */ }
  // The executable saved where the launcher goes: replacing it, even with --force, would leave
  // a launcher that runs itself, and every entry point naming that path with it.
  const self = BINARY && info ? await stat(process.execPath).then(core => core.ino === info.ino && core.dev === info.dev, () => false) : false;
  if (self) return { ...result, action: 'refused', code: 'LAUNCHER_IS_CORE', reason: `${path} is the Context Kit executable running this install; move it elsewhere (keep downloads out of ${directory}), then run agents install from there` };
  const current = info?.isFile() ? await readFile(path, 'utf8') : null;
  if (info && !force) {
    if (!record && !launcherRoot(current)) return { ...result, action: 'conflict', reason: `${path} exists and was not written by Context Kit; remove it or pass --force` };
    // Changed by hand, as opposed to rewritten by a workspace that has since moved away.
    const owner = launcherRoot(current);
    if (record && await launcherState(record) === 'changed' && (owner === null || owner === root)) {
      return { ...result, action: 'conflict', reason: `${path} was edited since install; pass --force to replace it` };
    }
  }
  const remember = onPath => {
    const kept = records.filter(item => item.kind !== 'launcher' || (item !== record && item !== previous));
    records.splice(0, records.length, ...kept, { kind: 'launcher', name, path, root, server, installedHash: sha(script), onPath });
  };
  if (current !== script) {
    if (info && !info.isFile() && !info.isSymbolicLink()) return { ...result, action: 'conflict', reason: `${path} is not a file; remove it` };
    // Atomic, and never over a file that appeared meanwhile: a new launcher is hard-linked
    // into place (which fails if the name exists), a replacement renamed over the old one.
    const temporary = join(directory, `.${name}.context-kit-${process.pid}-${Date.now()}`);
    let placing = false;
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, script, { mode: 0o755, flag: 'wx' });
      await chmod(temporary, 0o755);
      placing = true;
      if (info) await rename(temporary, path);
      else await link(temporary, path);
    } catch (error) {
      if (placing && error.code === 'EEXIST') return { ...result, action: 'conflict', reason: `${path} appeared during install; run agents install again` };
      return { ...result, action: 'failed', reason: `could not write ${path} (${error.code ?? 'error'})` };
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }
  // A launcher left at an old XDG_BIN_HOME goes when it is still as written.
  if (previous && previous !== record && await launcherState(previous) === 'installed') await rm(previous.path, { force: true });
  const { onPath, reason } = await launcherOnPath(path, env);
  remember(onPath);
  return { ...result, action: current === script ? 'unchanged' : record || info ? 'updated' : 'installed', onPath, ...(reason ? { reason } : {}) };
}

// One workspace per user: the launcher and user-scope routing skills belong to one root. A
// root that no longer exists is a moved workspace, which an install takes over.
async function workspaceConflict(root, env) {
  const other = async owner => owner && owner !== root && await stat(owner).then(info => info.isDirectory(), () => false) ? owner : null;
  for (const name of Object.keys(LAUNCHERS)) {
    const launcher = join(launcherDirectory(env), name);
    const owner = await other(launcherRoot(await readFile(launcher, 'utf8').catch(() => null)));
    if (owner) return { path: launcher, owner };
  }
  // Every user skills location, the shared ~/.agents/skills included, and Codex's legacy one.
  const directories = [...Object.values(LOCATIONS).map(location => location.directory('user', env, null)), join(env.CODEX_HOME || join(home(env), '.codex'), 'skills')];
  for (const directory of directories) {
    for (const name of (await readdir(directory).catch(() => [])).filter(isGeneratedName).sort()) {
      const owner = await other(skillRoot(await readFile(join(directory, name, 'SKILL.md'), 'utf8').catch(() => null)));
      if (owner) return { path: join(directory, name), owner };
    }
  }
  return null;
}

// The workspace root a record was installed from: recorded, or for records older than that,
// read from the MCP command or a generated skill's source; null when unknown.
function recordRoot(record) {
  if (record.root) return record.root;
  if (record.kind === 'mcp' && record.command?.includes('--root')) return record.command[record.command.indexOf('--root') + 1];
  if (record.kind === 'skill' && record.generated) return resolve(record.source, '..', '..', '..');
  // A hook in the workspace's own .git/hooks; a guard run by the workspace's installed core.
  if (record.kind === 'hook' && record.path.endsWith(join('.git', 'hooks', record.name))) return resolve(record.path, '..', '..', '..');
  const core = `${sep}${join('node_modules', 'context-kit', 'bin', 'merge-guard.mjs')}`;
  const words = record.kind === 'guard' ? guardWords(record.entry) : null;
  if (words?.length === 4) return words[3];
  const script = words?.[1];
  if (script?.endsWith(core)) return script.slice(0, -core.length);
  return null;
}
// The kinds of record in agents.json this core knows; any other is a newer core's, and is kept.
const KINDS = ['skill', 'mcp', 'guard', 'rule', 'hook', 'launcher'];
const movedFrom = (record, root) => { const from = recordRoot(record); return from && from !== root ? from : null; };

// Before reinstalling: records naming another root. When that root is gone (the workspace
// moved), its MCP registrations under another name and its merge-guard entry are removed;
// when it still exists, they are another workspace's and only the records are dropped.
// Skills and the launcher are replaced in place by the install itself.
async function releaseMoved(root, agents, env, records, serverNameNow) {
  const results = [];
  for (const record of [...records]) {
    const from = movedFrom(record, root);
    if (!from || !KINDS.includes(record.kind) || record.kind === 'skill' || record.kind === 'launcher' || (record.agent && !agents.includes(record.agent))) continue;
    const gone = !await stat(from).then(info => info.isDirectory(), () => false);
    const drop = () => records.splice(records.indexOf(record), 1);
    if (!gone) { drop(); continue; }
    if (record.kind === 'mcp' && record.path && record.name !== serverNameNow) {
      if (!(await uninstallJson(record)).drop) continue;
      drop();
      results.push({ agent: record.agent, kind: 'mcp', name: record.name, path: record.path, action: 'removed', reason: `registered for ${from}, which moved` });
    } else if (record.kind === 'mcp' && record.name !== serverNameNow) {
      const cli = await which(AGENTS[record.agent].cli, env);
      if (!cli) continue;
      await run(cli, ['mcp', 'remove', ...cliScope(record.agent, record.scope), record.name], env, record.project ?? root).catch(() => {});
      if (await mcpExists(record.agent, cli, record.name, env, record.project ?? root)) continue;
      drop();
      results.push({ agent: record.agent, kind: 'mcp', name: record.name, action: 'removed', reason: `registered for ${from}, which moved` });
    } else if (record.kind === 'guard') {
      const removed = await uninstallGuard(record, {});
      if (removed.action === 'kept') continue;
      drop();
    } else if (record.kind === 'hook') drop();
  }
  return results;
}
async function routingEntry(root, records, server) {
  const { resolveOperation } = await import('./operations.mjs');
  // This workspace's launchers, only while they are in place as written.
  const installed = async name => {
    const record = records.find(item => item.kind === 'launcher' && (item.name ?? LAUNCHER) === name && item.root === root);
    return record && await launcherState(record) === 'installed' ? record : null;
  };
  const launcher = await installed(LAUNCHER);
  const batch = await installed(LAUNCHER_CMD);
  const mcp = records.find(item => item.kind === 'mcp' && recordRoot(item) === root);
  // Without this workspace's launcher, the core by absolute path: still no change of directory.
  const direct = `${entryCommand('hub').map(shellWord).join(' ')} --root ${shellWord(root)}`;
  // The server name the last install used, even where no agent CLI could register it.
  const recorded = records.find(item => item.kind === 'launcher' && item.root === root);
  return { server: server ?? recorded?.server ?? mcp?.name ?? serverName(root), resolve: resolveOperation(),
    // Always the absolute path: agent apps started outside a shell often lack its directory on PATH.
    launcher: launcher ? shellWord(launcher.path) : direct, ...(launcher ? { named: LAUNCHER } : {}),
    // PowerShell's call operator, for harnesses whose shell on Windows is PowerShell (Codex).
    ...(batch ? { powershell: `& ${powershellWord(batch.path)}` } : {}) };
}
// The generated skills rendered for this workspace's recorded entry points.
export async function renderGeneratedSkills(root) {
  return generatedSkills(root, await routingEntry(root, await loadRecords(root)));
}

// A fixed code and reason for a harness CLI that failed. Its output is never repeated: it can
// carry tokens or paths the user didn't mean to share.
function cliFailure(cli, verb, error) {
  if (error.code === 'INVALID_INPUT') return { code: error.code, reason: error.message };
  if (error.killed || error.code === 'ETIMEDOUT') return { code: 'MCP_CLI_TIMEOUT', reason: `${cli} mcp ${verb} did not finish within a minute` };
  if (typeof error.code === 'string') return { code: 'MCP_CLI_NOT_RUNNABLE', reason: `${cli} could not be run (${error.code})` };
  return { code: verb === 'add' ? 'MCP_ADD_FAILED' : 'MCP_REMOVE_FAILED', reason: `${cli} mcp ${verb} exited with status ${error.code ?? 'unknown'}; run it yourself to see why` };
}
async function mcpExists(agent, cli, name, env, cwd) {
  if (AGENTS[agent].mcp.has) return AGENTS[agent].mcp.has(name, env);
  try { await run(cli, ['mcp', 'get', name], env, cwd); return true; } catch { return false; }
}

// Whether each declared MCP server name is registered with Claude Code and Codex, asked through
// each agent's own `mcp get` from cwd (so project and local registrations count): exit status 0
// is available, any other missing; an absent CLI, one that can't be run, is killed or outlives the
// timeout gives unknown with a fixed code. Nothing but `mcp get` is run, never add or remove, and
// the CLI's output is discarded unread: it can carry URLs, headers or environment values.
// Agents in a fixed order, names sorted by code point; at most PROBES_AT_ONCE probes per agent.
// Each probe has probeTimeout() (10 s) and each agent twice that in all: once its deadline passes,
// names not yet asked are unknown with MCP_CLI_TIMEOUT. The CLI is run by its absolute path.
// Callers pass names the context schema has validated (MCP_NAME in repo-context.mjs): they go to
// the CLI as one argument each, without a shell.
const PROBED = ['claude', 'codex'];
const PROBES_AT_ONCE = 4;
const probeTimeout = () => { const ms = Number(process.env.CONTEXT_KIT_MCP_PROBE_MS); return Number.isFinite(ms) && ms > 0 ? ms : 10000; };
async function probe(cli, name, env, cwd, timeout) {
  let command;
  try { command = await commandLine(cli, ['mcp', 'get', name], env); } catch { return { code: 'MCP_CLI_NOT_RUNNABLE' }; }
  return new Promise(done => {
    let child, timer, settled = false;
    const end = value => { if (!settled) { settled = true; clearTimeout(timer); done(value); } };
    // Windows has no process groups to detach into: a timed-out CLI is killed with its process tree.
    try { child = spawn(command.file, command.args, { env: gitEnvironment(env), cwd, stdio: 'ignore', ...command.options, ...(WINDOWS ? {} : { detached: true }) }); }
    catch { end({ code: 'MCP_CLI_NOT_RUNNABLE' }); return; }
    // The whole process group, so a wrapper's children don't outlive it. A grandchild that started
    // its own session (detached itself) is outside the group and can survive.
    timer = setTimeout(() => {
      if (WINDOWS) killTree(child);
      else try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      end({ code: 'MCP_CLI_TIMEOUT' });
    }, timeout);
    child.on('error', () => end({ code: 'MCP_CLI_NOT_RUNNABLE' }));
    child.on('exit', (status, signal) => end(signal ? { code: 'MCP_CLI_KILLED' } : { registered: status === 0 }));
  });
}
// Per agent, each name's status (available, missing or unknown) and, for unknown, its code.
export async function mcpAvailability(names, { cwd, env = process.env, reason = null } = {}) {
  const sorted = [...new Set(names)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const timeout = probeTimeout();
  return Promise.all(PROBED.map(async agent => {
    const cli = reason || !sorted.length ? null : await which(AGENTS[agent].cli, env);
    const outcomes = new Array(sorted.length).fill({ code: reason ?? 'MCP_CLI_MISSING' });
    if (cli) {
      let next = 0;
      const deadline = Date.now() + 2 * timeout;
      await Promise.all(Array.from({ length: Math.min(PROBES_AT_ONCE, sorted.length) }, async () => {
        while (next < sorted.length) {
          const at = next++;
          const left = deadline - Date.now();
          // A name starting with - would be read as an option, so it is never passed.
          outcomes[at] = sorted[at].startsWith('-') ? { code: 'MCP_NAME_NOT_PROBED' }
            : left <= 0 ? { code: 'MCP_CLI_TIMEOUT' } : await probe(cli, sorted[at], env, cwd, Math.min(timeout, left));
        }
      }));
    }
    return { agent, label: AGENTS[agent].label, servers: sorted.map((name, at) => outcomes[at].code
      ? { name, status: 'unknown', code: outcomes[at].code } : { name, status: outcomes[at].registered ? 'available' : 'missing' }) };
  }));
}

export async function installAgents(root, options = {}) {
  parseOptions(options);
  return withAgentsLock(root, async () => {
    const displaced = await sweepLeftovers(root);
    const result = await installUnlocked(root, options);
    await saveLeftovers(root);
    return displaced.length ? { ...result, displaced } : result;
  });
}
async function installUnlocked(root, options) {
  const { agents, scope, project, env } = parseOptions(options);
  // Gemini CLI reads its skills under $GEMINI_CLI_HOME/.agents/skills when that is set, which is
  // not the shared ~/.agents/skills; refused before anything is written rather than missed.
  if (agents.includes('gemini') && scope === 'user' && env.GEMINI_CLI_HOME && resolve(env.GEMINI_CLI_HOME) !== resolve(home(env))) {
    fail('GEMINI_HOME_UNSUPPORTED', `GEMINI_CLI_HOME (${env.GEMINI_CLI_HOME}) moves Gemini CLI's skills to ${join(env.GEMINI_CLI_HOME, '.agents', 'skills')}, which Context Kit doesn't install into; ` +
      'unset it or point it at your home directory, or install without gemini');
  }
  // Every configuration the install reads is read before anything is written, so a broken one
  // (context-kit.json, an addon, the registry, .state/checkouts.json) refuses with INVALID_CONFIG
  // and nothing changed: the addons, then what rendering the routing skill reads, then the
  // workspace rule.
  const addons = await loadAddons(root);
  try { generatedSkillNames(await listRepositories(root), await workspaceHubs(root)); }
  catch (error) { if (error.code !== 'NO_HUBS') throw error; }
  const conflict = await workspaceConflict(root, env);
  if (conflict && !options.force) {
    fail('WORKSPACE_CONFLICT', `${conflict.path} belongs to the workspace at ${conflict.owner}; a user has one Context Kit workspace per machine. ` +
      'Install from that workspace, or pass --force to take over the launcher and routing skills');
  }
  const records = (await loadRecords(root)).map(item => item.kind === 'skill' ? { ...item, agents: servedBy(item) } : item);
  const sessions = scope === 'user' ? await loadSessions(root) : [];
  for (const item of records) if (item.kind === 'skill') delete item.agent;
  await ensureRecordsWritable(root, records);
  const server = serverName(root, options.name);
  const results = await releaseMoved(root, agents, env, records, server);
  results.push(await installLauncher(root, records, env, server, options));
  if (WINDOWS) results.push(await installLauncher(root, records, env, server, options, LAUNCHER_CMD));
  await saveRecords(root, records);
  const generated = await generatedSkills(root, await routingEntry(root, records, server));
  const skills = [...addons.filter(addon => addon.enabled).flatMap(addon => addon.skills), ...generated];
  for (const { location, agents: served } of skillLocations(agents, scope, env)) {
    const place = { location, agents: served, scope, keys: LOCATIONS[location].keys, directory: LOCATIONS[location].directory(scope, env, project), save: () => saveRecords(root, records) };
    const blocked = await prepareDirectory(place);
    if (blocked) {
      for (const skill of skills) results.push({ agent: served[0], agents: served, kind: 'skill', name: skill.name, path: join(place.directory, skill.name), action: 'failed', ...blocked });
    } else {
      for (const skill of skills) await installSkill(place, skill, records, results, { ...options, root, env });
      // Remove unchanged skills this installer placed here that no enabled addon provides now.
      for (const record of records.filter(item => item.kind === 'skill' && resolve(item.path, '..') === place.directory && !skills.some(skill => skill.name === item.name))) {
        const report = (action, extra = {}) => results.push({ agent: record.agents[0], agents: record.agents, kind: 'skill', name: record.name, path: record.path, action, ...extra });
        const state = await skillState(record);
        if (state === 'replaced' && !await mayReadopt(record, root, env, options.adopt)) { report('kept', { code: 'SKILL_REPLACED', state, reason: replacedReason(record.path, await sameContent(record)) }); continue; }
        if (state === 'changed') { report('kept', { code: 'SKILL_EDITED', reason: 'edited since install' }); continue; }
        try { await rm(record.path, { recursive: true, force: true }); } catch (error) { report('kept', writeFailure(error, place.directory)); continue; }
        records.splice(records.indexOf(record), 1);
        report('removed');
      }
    }
    // The shared copies are recorded before any legacy copy is deleted.
    await saveRecords(root, records);
    if (location === 'agents' && scope === 'user' && served.includes('codex')) await moveLegacyCodex(place, skills, records, results, env, () => saveRecords(root, records), options);
  }
  // Skills were written and legacy copies deleted: record that before anything else can fail.
  await saveRecords(root, records);
  const warnings = await seenTwice(agents, scope, env, project, records);
  try {
    for (const agent of agents) {
      results.push(await registerServer(root, agent, scope, project, env, records, options, () => saveRecords(root, records)));
      results.push(await installGuard(root, agent, scope, env, project, records, options));
      results.push(await installSession(root, agent, scope, env, records, sessions, options));
    }
    if (shareCreated(records, sessions)) await saveSessions(root, sessions);
    results.push(...await installRule(root, agents, scope, env, records, await routingEntry(root, records, server), options));
    results.push(...await installHooks(root, records, options));
  } finally { await saveRecords(root, records); }
  return { root, scope, results, warnings, skipped: skippedNames(generated) };
}

// Directories a harness reads skills from that its documentation ranks against none of the
// others. Cursor loads ~/.agents/skills, ~/.cursor/skills and, for compatibility,
// ~/.claude/skills and ~/.codex/skills (the same four under a project), with no precedence.
const UNRANKED = { cursor: base => ['.agents', '.cursor', '.claude', '.codex'].map(name => join(base, name, 'skills')) };
// A warning per skill this workspace installed into two or more of them.
async function seenTwice(agents, scope, env, project, records) {
  const warnings = [];
  for (const agent of agents.filter(item => UNRANKED[item])) {
    const directories = UNRANKED[agent](scope === 'user' ? home(env) : project);
    const byName = new Map();
    for (const record of records.filter(item => item.kind === 'skill' && directories.includes(dirname(item.path)))) {
      if (await skillState(record) === 'missing') continue;
      byName.set(record.name, union(byName.get(record.name) ?? [], [record.path]));
    }
    for (const [name, paths] of byName) {
      if (paths.length < 2) continue;
      const hashes = new Set(await Promise.all(paths.map(path => hashTree(path).catch(() => path))));
      warnings.push({ agent, code: 'READ_TWICE', name, paths,
        reason: `${AGENTS[agent].label} reads ${name} from ${paths.join(' and ')}, and its documentation gives no precedence between them; ` +
          `the copies ${hashes.size === 1 ? 'are identical' : 'differ'}` });
    }
  }
  return warnings;
}

async function registerServer(root, agent, scope, project, env, records, { allowWrite = false, globalMcp = false, force = false, name: override }, save) {
  const name = serverName(root, override);
  const base = { agent, kind: 'mcp', name };
  if (agent === 'codex' && scope === 'project' && !globalMcp) {
    return { ...base, action: 'skipped', reason: 'Codex has no project-scoped MCP; pass --global-mcp to register it for the user' };
  }
  if (scope === 'project' && AGENTS[agent].projectMcp === false) {
    return { ...base, action: 'skipped', reason: `${AGENTS[agent].label}'s project MCP config is usually committed, so Context Kit registers it only at user scope; its skills are in the project` };
  }
  // Absolute paths: MCP clients started outside a shell may not see nvm's PATH.
  const command = [...entryCommand('mcp'), '--root', root, '--no-skill-prompts', ...(allowWrite ? ['--allow-write'] : [])];
  if (AGENTS[agent].mcp.kind === 'json') return registerJson(agent, name, command, root, env, records, { force, save });
  const cli = await which(AGENTS[agent].cli, env);
  if (!cli) return { ...base, action: 'skipped', reason: `${AGENTS[agent].cli} CLI not found on PATH` };
  const agentScope = agent === 'claude' && scope !== 'user' ? 'local' : 'user';
  const cwd = scope === 'project' ? project : root;
  const record = records.find(item => item.kind === 'mcp' && item.agent === agent && item.name === name && item.scope === agentScope && (agentScope !== 'local' || item.project === project));
  if (!record && await mcpExists(agent, cli, name, env, cwd) && !force) {
    return { ...base, action: 'conflict', reason: `${agent} already has an MCP server named ${name}; remove it or pass --force` };
  }
  const scopeArgs = cliScope(agent, agentScope);
  await run(cli, ['mcp', 'remove', ...scopeArgs, name], env, cwd).catch(() => {});
  const add = AGENTS[agent].mcp.add?.(name, command) ?? [name, '--', ...command];
  try { await run(cli, ['mcp', 'add', ...scopeArgs, ...add], env, cwd); }
  catch (error) { return { ...base, action: 'failed', ...cliFailure(AGENTS[agent].cli, 'add', error) }; }
  if (record) records.splice(records.indexOf(record), 1);
  records.push({ ...base, scope: agentScope, ...(agentScope === 'local' ? { project } : {}), root, command });
  return { ...base, scope: agentScope, action: record ? 'updated' : 'installed' };
}

// Items installed from another root report `moved`, naming it, unless missing or edited.
export async function agentStatus(root, options = {}) {
  const env = options.env ?? process.env;
  const items = [];
  const records = await loadRecords(root);
  await generatedSkills(root, await routingEntry(root, records));
  const moved = (record, state, healthy) => {
    const from = healthy.includes(state) && movedFrom(record, root);
    return from ? { state: 'moved', from, reason: `installed from ${from}; run agents install` } : { state };
  };
  for (let record of records) {
    if (record.kind === 'hook') { items.push({ kind: 'hook', name: record.name, path: record.path, ...moved(record, await hookState(record), ['installed', 'missing']) }); continue; }
    if (record.kind === 'guard') { items.push({ agent: record.agent, kind: 'guard', name: record.name, scope: record.scope, path: record.path, ...moved(record, await guardStatus(record), ['installed']) }); continue; }
    if (record.kind === 'rule') {
      const state = record.pending ? 'pending' : await ownedState(record);
      items.push({ agent: record.agent, kind: 'rule', name: record.name, path: record.path, enabled: Boolean(record.enabled), ...moved(record, state === 'changed' ? 'edited' : state, ['installed']) });
      continue;
    }
    if (record.kind === 'launcher') {
      const state = moved(record, await launcherState(record), ['installed']);
      items.push({ kind: 'launcher', name: record.name, path: record.path, ...state, ...(state.state === 'moved' ? {} : await launcherOnPath(record.path, env)) });
      continue;
    }
    if (record.kind === 'skill') {
      const settled = await settle(record);
      if (!settled) { for (const agent of servedBy(record)) items.push({ agent, kind: 'skill', name: record.name, path: record.path, state: 'pending' }); continue; }
      record = settled;
      let state = await skillState(record);
      if (state === 'installed' && record.mode === 'copy' && (!await exists(record.source) || await hashTree(record.source) !== record.sourceHash)) state = 'stale';
      // One item per harness the copy serves, so a shared copy shows under each.
      const shown = moved(record, state, ['installed', 'stale']);
      if (state === 'replaced') {
        const same = await sameContent(record);
        shown.reason = !same ? replacedReason(record.path, false)
          : await ownsLauncher(root, env) ? `${record.path} was replaced by a copy with the installed content; agents install takes it back` : replacedReason(record.path, true);
      }
      for (const agent of servedBy(record)) items.push({ agent, kind: 'skill', name: record.name, path: record.path, mode: record.mode, ...shown });
    } else if (!KINDS.includes(record.kind)) {
      items.push({ ...(record.agent ? { agent: record.agent } : {}), kind: record.kind, name: record.name, state: 'unknown', reason: 'recorded by a newer Context Kit; it is left as it is' });
    } else if (record.kind === 'mcp' && record.path) {
      let state = await jsonState(record);
      const from = state === 'installed' && movedFrom(record, root);
      if (state === 'installed' && !from && !await exists(record.command[0])) state = 'broken';
      items.push({ agent: record.agent, kind: 'mcp', name: record.name, scope: record.scope, path: record.path, ...(from ? moved(record, state, ['installed']) : { state }),
        ...(state === 'broken' ? { reason: `${record.command[0]} no longer exists; run agents install again` } : {}) });
    } else {
      const cli = await which(AGENTS[record.agent].cli, env);
      const cwd = record.project ?? root;
      let state = cli ? (await mcpExists(record.agent, cli, record.name, env, cwd) ? 'installed' : 'missing') : 'unknown';
      const from = state === 'installed' && movedFrom(record, root);
      if (state === 'installed' && !from && !await exists(record.command[0])) state = 'broken';
      items.push({ agent: record.agent, kind: 'mcp', name: record.name, scope: record.scope, ...(from ? moved(record, state, ['installed']) : { state }),
        ...(state === 'broken' ? { reason: `${record.command[0]} no longer exists; run agents install again` } : {}) });
    }
  }
  return { root, items: [...items, ...await sessionStatus(root, env), ...await guidanceStatus(root, env)] };
}

export async function uninstallAgents(root, options = {}) {
  parseAgents(options.agents, Object.keys(AGENTS));
  return withAgentsLock(root, async () => {
    const displaced = await sweepLeftovers(root);
    const result = await uninstallUnlocked(root, options);
    await saveLeftovers(root);
    return displaced.length ? { ...result, displaced } : result;
  });
}
async function uninstallUnlocked(root, options) {
  const env = options.env ?? process.env;
  const agents = parseAgents(options.agents, Object.keys(AGENTS));
  const remaining = [];
  const results = [];
  const all = await loadRecords(root);
  await ensureRecordsWritable(root, all);
  let sessions = [];
  // Records that can't be read leave hooks that may run the launcher, so it stays.
  let unread = false;
  try { sessions = await loadSessions(root); }
  catch (error) { unread = true; results.push({ kind: SESSION_KIND, name: SESSION_NAME, action: 'kept', code: error.code, reason: error.message }); }
  // Which of the shared containers either of this workspace's entries created, before either goes.
  if (shareCreated(all, sessions)) { await saveRecords(root, all); await saveSessions(root, sessions); }
  // Hooks and the launcher serve every agent, so they go only when no agent's items remain installed.
  const hooks = all.filter(record => record.kind === 'hook' || record.kind === 'launcher');
  // Before each item: this command still holds the lock, so one that lost it (a sleep past the
  // stale age, a takeover) stops before deleting anything more. What it already removed shows
  // as missing, and the next uninstall finishes.
  for (let record of all.filter(item => item.kind !== 'hook' && item.kind !== 'launcher')) {
    await lockHeld(root);
    if (record.kind === 'skill') {
      const settled = await settle(record);
      const served = servedBy(record);
      const leaving = served.filter(agent => agents.includes(agent));
      if (!leaving.length) { remaining.push(record); continue; }
      const base = { agent: leaving[0], agents: leaving, kind: 'skill', name: record.name, path: record.path };
      // An install that never got to swap this copy in: whatever is there isn't this installer's.
      if (!settled) { results.push({ ...base, action: 'skipped', reason: 'its install never finished, so what is there is left as it is' }); continue; }
      const { recovered: __, agent: _, ...rest } = settled;
      record = rest;
      // A shared copy stays while another installed harness still reads it.
      const staying = served.filter(agent => !agents.includes(agent));
      if (staying.length) {
        remaining.push({ ...rest, agents: staying });
        results.push({ ...base, action: 'kept', code: 'STILL_USED', reason: `still used by ${staying.map(agent => AGENTS[agent]?.label ?? agent).join(', ')}` });
        continue;
      }
      const state = await skillState(record);
      // Replaced by a copy this installer didn't place: removed only when it may be taken back
      // (the installed content, and this workspace's launcher or --adopt), never with --force alone.
      if (state === 'replaced' && !await mayReadopt(record, root, env, options.adopt)) {
        results.push({ ...base, action: 'skipped', code: 'SKILL_REPLACED', reason: `${record.path} was replaced since install by a copy Context Kit didn't put there; it is left as it is` });
        continue;
      }
      if (state === 'changed' && !options.force) { remaining.push(record); results.push({ ...base, action: 'kept', code: 'SKILL_EDITED', reason: 'edited since install' }); continue; }
      const link = (record.location === 'agents' || legacyCodex(record)) && await symlinkedBelow(anchorFor(record.path, env), dirname(record.path));
      if (link) { remaining.push(record); results.push({ ...base, action: 'kept', code: 'SYMLINKED_PATH', reason: `${link} is a symbolic link; remove ${record.path} yourself` }); continue; }
      try { await rm(record.path, { recursive: true, force: true }); }
      catch (error) { remaining.push(record); results.push({ ...base, action: 'kept', ...writeFailure(error, dirname(record.path)) }); continue; }
      results.push({ ...base, action: 'removed' });
      continue;
    }
    if (!KINDS.includes(record.kind)) {
      remaining.push(record);
      results.push({ ...(record.agent ? { agent: record.agent } : {}), kind: record.kind, name: record.name, action: 'kept', state: 'unknown', reason: 'recorded by a newer Context Kit; it is left as it is' });
      continue;
    }
    if (!agents.includes(record.agent)) { remaining.push(record); continue; }
    if (record.kind === 'rule') {
      let settled;
      try { settled = await settleRule(record, env, results); }
      catch (error) { remaining.push(turnedOff(record)); results.push({ agent: 'claude', kind: 'rule', name: RULE, path: record.path, action: 'kept', code: error.code ?? 'WRITE_FAILED', reason: error.message }); continue; }
      if (!settled) continue;
      // As for --no-global-rule: off first, and it stays off if the file is kept.
      settled = { ...settled, enabled: false };
      await saveRecords(root, all.map(item => item === record ? settled : item));
      const { drop, ...result } = await removeRule(settled, env, options);
      if (!drop) remaining.push(settled);
      results.push(result);
      continue;
    }
    if (record.kind === 'guard') {
      const result = await uninstallGuard(record, options);
      if (result.action === 'kept') remaining.push(record);
      results.push(result);
      continue;
    }
    if (record.kind === 'mcp' && record.path) {
      const { drop, ...result } = await uninstallJson(record, options);
      if (!drop) remaining.push(record);
      results.push(result);
      continue;
    }
    const base = { agent: record.agent, kind: record.kind, name: record.name };
    const cli = await which(AGENTS[record.agent].cli, env);
    if (!cli) { remaining.push(record); results.push({ ...base, action: 'kept', reason: `${AGENTS[record.agent].cli} CLI not found on PATH` }); continue; }
    // A remove that failed while the server is still registered keeps its record, so a later
    // uninstall tries again; one that failed because it was already gone is done.
    let failure = null;
    try { await run(cli, ['mcp', 'remove', ...cliScope(record.agent, record.scope), record.name], env, record.project ?? root); }
    catch (error) { failure = error; }
    if (failure && await mcpExists(record.agent, cli, record.name, env, record.project ?? root)) {
      remaining.push(record);
      results.push({ ...base, action: 'kept', state: 'failed', ...cliFailure(AGENTS[record.agent].cli, 'remove', failure) });
      continue;
    }
    results.push({ ...base, action: 'removed' });
  }
  // Before the launcher goes: Codex's entry is this workspace's only while its launcher is.
  for (const record of [...sessions].filter(item => agents.includes(item.agent))) {
    await lockHeld(root);
    const { result, record: kept } = await uninstallSession(root, record, env, options);
    if (result) results.push(result);
    if (kept !== record) {
      sessions.splice(sessions.indexOf(record), 1, ...(kept ? [kept] : []));
      await saveSessions(root, sessions);
    }
  }
  // Every tool's guidance goes, or the named ones'. A file left keeps the hooks that refresh it.
  const named = options.agents && !options.agents.includes('all') ? agents : LOCAL_TOOLS;
  const guidance = await hasGuidanceRecords(root) ? await removeGuidance(root, { tools: named, force: options.force, env, held: () => lockHeld(root) }) : null;
  results.push(...guidance?.results ?? []);
  for (const record of hooks) {
    if (remaining.length || sessions.some(holdsEntry) || unread || guidance?.remains) { remaining.push(record); continue; }
    await lockHeld(root);
    const state = record.kind === 'launcher' ? await launcherState(record) : await hookState(record);
    const base = { kind: record.kind, name: record.name, path: record.path };
    if (state === 'unreadable') { remaining.push(record); results.push({ ...base, action: 'kept', code: 'NOT_READABLE', reason: `${record.path} can't be read; it is left as it is` }); continue; }
    if (state === 'changed' && !options.force) { remaining.push(record); results.push({ ...base, action: 'kept', reason: 'edited since install' }); continue; }
    await rm(record.path, { force: true });
    results.push({ ...base, action: 'removed' });
  }
  // Leftovers first: once a record is dropped, only they say what is still to clean up.
  await saveLeftovers(root);
  await saveRecords(root, remaining);
  return { root, results };
}

// `agents guidance`: each tool's file of its own, from the workspace's guidance pieces. Turning
// one on takes the workspace that owns the launcher, so two never write the same files; turning
// one off removes only files this workspace wrote.
export async function agentGuidance(root, { agents, off = false, force = false, env = process.env } = {}) {
  const tools = guidanceTools(agents, off ? FILE_TOOLS : ['claude', 'codex']);
  if (!off && !await ownsLauncher(root, env)) {
    const conflict = await workspaceConflict(root, env);
    fail('WORKSPACE_CONFLICT', conflict
      ? `${conflict.path} belongs to the workspace at ${conflict.owner}; a user has one Context Kit workspace per machine. Run agents guidance from that workspace`
      : `This workspace doesn't own this machine's context-kit launcher; run agents install here first, then agents guidance`);
  }
  return withAgentsLock(root, async () => ({ root, results: await turnGuidance(root, { tools, off, force, env, held: () => lockHeld(root) }) }));
}
// What `repos sync` adds after the skills: nothing where guidance was never turned on, and a
// failure is reported, never thrown, so it can't undo a sync.
export async function refreshAgentGuidance(root, { env = process.env } = {}) {
  if (!await hasGuidanceRecords(root)) return [];
  try { return await withAgentsLock(root, () => refreshGuidance(root, { env, held: () => lockHeld(root) })); }
  catch (error) { return [{ kind: 'guidance', action: 'failed', code: error.code ?? 'WRITE_FAILED', reason: error.message }]; }
}

// After repositories change: re-render generated skills and update every installed,
// unchanged copy in place, without touching MCP registrations. Wherever a generated skill
// is installed, routing shards that appear are installed beside it and ones that are no
// longer generated are removed, unless edited.
export async function refreshGeneratedSkills(root, options = {}) {
  return withAgentsLock(root, async () => {
    // Previous versions of config files, by the same rules as install and uninstall.
    const displaced = (await sweepLeftovers(root)).map(path => ({ kind: 'leftover', path, action: 'displaced',
      reason: 'kept what Context Kit had set aside beside a config file, which no longer holds what it held and may hold changes of yours' }));
    const outcome = await refreshUnlocked(root, options);
    await saveLeftovers(root);
    if (!displaced.length) return outcome;
    return Array.isArray(outcome) ? [...displaced, ...outcome] : { ...outcome, results: [...displaced, ...outcome.results] };
  });
}
async function refreshUnlocked(root, { report } = {}) {
  const records = await loadRecords(root);
  const skills = await generatedSkills(root, await routingEntry(root, records));
  if (records.length) await ensureRecordsWritable(root, records);
  const results = [];
  const places = new Map();
  for (const record of records.filter(item => item.kind === 'skill' && item.generated)) {
    const directory = resolve(record.path, '..');
    if (!places.has(directory)) places.set(directory, { location: record.location ?? null, scope: record.scope, keys: keysFor(record), directory, agents: [], records: [], save: () => saveRecords(root, records) });
    const place = places.get(directory);
    place.agents = union(place.agents, servedBy(record));
    place.records.push(record);
  }
  for (const place of places.values()) {
    const { directory, records: here } = place;
    const result = (record, action, extra = {}) => ({ agent: servedBy(record)[0], agents: servedBy(record), kind: 'skill', name: record.name, path: record.path, action, ...extra });
    const present = [];
    for (const record of here) {
      if (await skillState(record) === 'missing') {
        if (skills.some(skill => skill.name === record.name)) results.push(result(record, 'skipped', { reason: 'not installed there any more; run agents install' }));
        continue;
      }
      present.push(record);
    }
    if (!present.length) continue;
    const blocked = await prepareDirectory(place);
    if (blocked) { results.push(...present.map(record => result(record, 'skipped', blocked))); continue; }
    for (const skill of skills) {
      if (here.some(record => record.name === skill.name && !present.includes(record))) continue;
      await installSkill(place, skill, records, results, { link: false, force: false, root });
    }
    for (const record of present.filter(item => !skills.some(skill => skill.name === item.name))) {
      const state = await skillState(record);
      if (state === 'replaced' && !await mayReadopt(record, root, process.env, false)) { results.push(result(record, 'kept', { code: 'SKILL_REPLACED', state, reason: replacedReason(record.path, await sameContent(record)) })); continue; }
      if (state === 'changed') { results.push(result(record, 'kept', { code: 'SKILL_EDITED', reason: 'edited since install' })); continue; }
      await rm(record.path, { recursive: true, force: true });
      records.splice(records.indexOf(record), 1);
      results.push(result(record, 'removed'));
    }
  }
  await saveRecords(root, records);
  return report ? { results, skipped: skippedNames(skills), skills } : results;
}

// One command: a pinned instance, its dependencies, and its agents install, run by the
// instance's own pinned core.
// Runs a stored executable's command for a workspace (marked as delegated, so it never
// delegates again) and returns its JSON; its own coded error, as it reported it, otherwise.
async function runStoredCore(executable, root, args, env, remedy) {
  try {
    return JSON.parse((await exec(executable, ['--root', root, ...args], { env: { ...env, CONTEXT_KIT_DELEGATED: '1' }, timeout: 600000, maxBuffer: 16 * 1024 * 1024 })).stdout);
  } catch (error) {
    let reported = null;
    try { reported = JSON.parse(error.stderr).error; } catch { /* Not the core's JSON. */ }
    const step = args.slice(0, 2).join(' ');
    fail(reported?.code ?? 'SETUP_STEP_FAILED', `${step} failed in ${root}: ${redact(reported?.message ?? remedy(step))}`, { path: root, step });
  }
}

// From the executable, setup needs no npm: the pinned release goes into the store, and the
// stored executable runs the install.
async function setupFromExecutable(path, { kit, addons, installArgs, env }) {
  const spec = kit ?? (await ownRelease()).spec;
  const release = releaseOf(spec);
  if (!release) fail('CORE_UNRELEASED', `--kit ${spec} names no release; from the executable, setup pins a release (github:<owner>/<repo>#v<version>), or use npx for an npm spec`);
  // The release before the workspace, so a download that fails leaves no half-made one; but
  // the workspace's own refusals first, so they aren't hidden behind a download.
  await checkNewWorkspace(path, addons);
  const stored = await installRelease(release, env);
  const created = await initWorkspace(path, { kit: spec, addons });
  const agents = await runStoredCore(stored.path, created.root, ['agents', 'install', ...installArgs], env, step => `run ${stored.path} --root ${created.root} ${step} to see why`);
  return { root: created.root, core: stored.path, pin: spec, addons: created.addons, agents, ...(created.warnings ? { warnings: created.warnings } : {}) };
}

export async function setupWorkspace(path, { kit, addons, installArgs = [], env = process.env } = {}) {
  if (BINARY) return setupFromExecutable(path, { kit, addons, installArgs, env });
  const core = kit === undefined ? await pinnedCoreSpec() : { spec: kit, pinned: true };
  const created = await initWorkspace(path, { kit: core.spec, addons });
  // npm fetches a github: core with git, so it gets the scrubbed environment too.
  const npm = await commandLine('npm', ['install', '--no-audit', '--no-fund'], env);
  await exec(npm.file, npm.args, { cwd: created.root, env: gitEnvironment(env), timeout: 600000, maxBuffer: 16 * 1024 * 1024, ...npm.options });
  const { stdout } = await exec(process.execPath, [join(created.root, 'node_modules', 'context-kit', 'bin', 'hub.mjs'),
    '--root', created.root, 'agents', 'install', ...installArgs], { env, timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
  return { root: created.root, core, addons: created.addons, agents: JSON.parse(stdout) };
}

// Brings a reused clone up to date, as `git pull` would when that is safe: after fetching
// origin, a clean checkout whose branch tracks origin and is only behind is fast-forwarded.
// Anything else is left as it is, with the reason and the person's remedy, and setup goes on
// from it. A failed fetch is reported by kind, never by git's text, which may name the URL.
async function refreshClone(root, env) {
  const local = (args, options = {}) => git(root, args, { env: gitEnvironment(env), timeout: 30000, ...options });
  const here = `git -C "${root}"`;
  const kept = (reason, message, fields = {}) => ({ state: 'kept', reason, ...fields, message });
  try {
    await local(['fetch', '--quiet', 'origin'], { env: { ...gitEnvironment(env, { keepConfig: true }), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }, timeout: 60000 });
  } catch (error) {
    const kind = cloneFailure(error);
    return kept('fetch-failed', `Could not fetch the source (${kind}), so the clone may be behind it; check sign-in and the network, then run setup --from again`, { kind });
  }
  const branch = await local(['symbolic-ref', '-q', '--short', 'HEAD']).then(result => result.stdout.trim(), () => null);
  const upstream = branch && await local(['rev-parse', '--symbolic-full-name', '@{u}']).then(result => result.stdout.trim(), () => null);
  if (!upstream?.startsWith('refs/remotes/origin/')) {
    // The source's default branch, which git clone records as origin/HEAD.
    const main = await local(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']).then(result => result.stdout.trim(), () => '') || 'origin/main';
    const remedy = branch === main.slice('origin/'.length) ? `make it track the source (${here} branch --set-upstream-to ${main})`
      : `switch to the workspace's branch (${here} switch ${main.slice('origin/'.length)})${branch ? ` or make ${branch} track one (${here} branch --set-upstream-to ${main})` : ''}`;
    return kept('no-upstream', `${branch ? `Branch ${branch} tracks no branch of the source` : 'The clone has no branch checked out'}, so it was not updated; ${remedy}, then run setup --from again`, branch ? { branch } : {});
  }
  const fields = { branch, upstream: upstream.slice('refs/remotes/'.length) };
  const [ahead, behind] = (await local(['rev-list', '--left-right', '--count', `HEAD...${upstream}`])).stdout.trim().split(/\s+/).map(Number);
  if (!behind) return { state: 'current', ...fields, ...(ahead ? { ahead } : {}) };
  if ((await local(['status', '--porcelain', '--untracked-files=no'])).stdout.trim()) {
    return kept('dirty', `Tracked files have uncommitted changes, so the clone was not updated; commit or stash them, then ${here} pull --ff-only and run setup --from again`, { ...fields, behind });
  }
  if (ahead) {
    return kept('diverged', `The clone has ${ahead} commit(s) the source doesn't, so it was not updated; merge or rebase onto ${fields.upstream} (${here} pull), push, then run setup --from again`, { ...fields, ahead, behind });
  }
  const from = (await local(['rev-parse', 'HEAD'])).stdout.trim();
  // Hooks off: the workspace's post-merge hook would run the old core's repos sync, which the
  // install after this redoes anyway.
  try { await local(['-c', `core.hooksPath=${join(tmpdir(), `context-kit-no-hooks-${randomUUID()}`)}`, 'merge', '--ff-only', '--quiet', upstream], { timeout: 120000 }); }
  catch {
    return kept('merge-failed', `Git refused to fast-forward the clone, often because an untracked file is in the way; run ${here} status and ${here} pull --ff-only to see why, then run setup --from again`, { ...fields, behind });
  }
  return { state: 'updated', ...fields, from, to: (await local(['rev-parse', 'HEAD'])).stdout.trim() };
}

// Advice for a reused clone whose pin names no release: the source may be ahead of it. When the
// fetch failed the clone may be stale; when the branch it tracks pins a release, it is.
async function staleClone(root, update, pin) {
  const details = { update };
  if (update.reason === 'fetch-failed') return { prefix: `${update.message}. If the source pins a commit too, `, details };
  // The branch the clone follows, or the source's default one when it follows none.
  const ref = update.upstream ?? 'origin/HEAD';
  const upstreamPin = await git(root, ['show', `refs/remotes/${ref}:package.json`], { timeout: 10000 })
    .then(result => JSON.parse(result.stdout)?.dependencies?.['context-kit'], () => null);
  if (!releaseOf(upstreamPin)) return update.state === 'kept' ? { prefix: `${update.message}. If the source pins a commit too, `, details } : { details };
  const source = `Its source pins ${upstreamPin} on ${update.upstream ?? 'its default branch'}`;
  if (update.state === 'kept') return { replace: `${source}, ${update.reason === 'no-upstream' ? 'and' : 'so'} the clone ${update.reason === 'no-upstream' ? 'may be behind it' : 'is behind'}. ${update.message}.`, details: { ...details, upstreamPin } };
  // Not behind: the pin is the clone's own, from its commits or uncommitted changes.
  return { replace: `${source}, but this clone's own commits or uncommitted changes pin ${redact(pin)}; look at git -C "${root}" status and git -C "${root}" log ${ref}..HEAD, then run setup --from again`, details: { ...details, upstreamPin } };
}

// Joins an existing workspace on this machine: a clone of `source` (by default ~/<its name>),
// its pinned core installed (npm ci with a committed lockfile), then that core's agents install
// and repos setup. A target holding a clone of the same source (by host/owner/name, as repos
// compares remotes) is reused, so running it again repairs the install; any other non-empty
// target is refused before anything is written. Output names the source only redacted.
export async function joinWorkspace(source, path, { installArgs = [], clone = [], env = process.env } = {}) {
  const given = typeof source === 'string' ? source.trim() : '';
  if (!given || given.startsWith('-')) fail('INVALID_INPUT', 'setup --from takes a git source: a URL or a path');
  // A local path (a directory or a bundle) by its absolute path, as git records it as origin.
  const local = await stat(given).then(() => true, () => false);
  const from = local ? resolve(given) : given;
  const named = redact(from);
  // The repository's name from its clean form, which holds no secret login, query or fragment.
  const clean = cleanUpstream(from)?.url;
  // Without a clean form, userinfo may remain, so an @ ends the name's prefix too.
  const name = (clean ?? from.replace(/[?#][\s\S]*$/, '')).replace(/[\\/]+$/, '').replace(clean ? /^.*[:\\/]/ : /^.*[:\\/@]/, '').replace(/\.git$/i, '');
  if (!path && !name) fail('INVALID_INPUT', `Can't name a directory after ${named}; pass one: setup --from <source> <directory>`);
  const root = resolve(path ?? join(home(env), name));
  // A clone of the source: the top of a checkout (not a directory inside another one) whose
  // origin is the source.
  const same = async () => {
    const top = await git(root, ['rev-parse', '--show-toplevel'], { timeout: 10000 }).then(result => realpath(result.stdout.trim()), () => null);
    if (top !== await realpath(root)) return false;
    const origin = await git(root, ['remote', 'get-url', 'origin'], { timeout: 10000 }).then(result => result.stdout.trim(), () => null);
    if (!origin) return false;
    const [a, b] = [normalizeUpstream(origin), normalizeUpstream(from)];
    return a && b ? a === b : origin === from;
  };
  const entries = await readdir(root).catch(error => { if (error.code === 'ENOENT') return null; if (error.code === 'ENOTDIR') return ['']; throw error; });
  let cloned = false, update;
  if (entries?.length) {
    if (!await same()) fail('TARGET_EXISTS', `${root} is not empty and is not a clone of the workspace; choose another directory: setup --from <source> <directory>`, { path: root });
    update = await refreshClone(root, env);
  } else {
    try { await git(null, ['clone', '--quiet', '--', from, root], { env: gitEnvironment(env, { keepConfig: true }), timeout: 600000, maxBuffer: 16 * 1024 * 1024 }); }
    catch (error) {
      const reason = cloneFailure(error);
      fail('CLONE_FAILED', `Could not clone ${remoteIdentity(from)}: ${reason}`, { reason, source: named });
    }
    cloned = true;
  }
  const exists = file => stat(join(root, file)).then(() => true, () => false);
  if (!await exists('package.json') || !await exists('context-kit.json')) fail('NOT_A_WORKSPACE', `${root} holds no Context Kit workspace (package.json and context-kit.json)`, { path: root });
  if (BINARY) {
    // The workspace's own pin decides the core: its release, from the store, never npm.
    const pin = await workspacePin(root);
    if (pin && !pin.release) unreleased(root, pin.spec, update && await staleClone(root, update, pin.spec));
    const stored = await installRelease(pin?.release ?? await ownRelease(), env);
    const run = args => runStoredCore(stored.path, root, args, env, step => `run context-kit --root ${root} ${step} there to see why`);
    const agents = await run(['agents', 'install', ...installArgs]);
    const repos = await run(['repos', 'setup', ...(clone.length ? ['--clone', clone.join(',')] : [])]);
    return { root, source: named, clone: cloned ? 'cloned' : 'reused', ...(update ? { update } : {}), core: stored.path, agents, repos };
  }
  // The workspace's own pin decides the core, never the version running setup.
  const install = await exists('package-lock.json') ? ['ci'] : ['install'];
  const npm = await commandLine('npm', [...install, '--no-audit', '--no-fund'], env);
  try { await exec(npm.file, npm.args, { cwd: root, env: gitEnvironment(env), timeout: 600000, maxBuffer: 16 * 1024 * 1024, ...npm.options }); }
  catch { fail('CORE_INSTALL_FAILED', `npm ${install[0]} failed in ${root}; run it there to see why, then setup --from again`, { path: root }); }
  // A step's own coded error, as its command reported it.
  const core = async args => {
    try {
      return JSON.parse((await exec(process.execPath, [join(root, 'node_modules', 'context-kit', 'bin', 'hub.mjs'), '--root', root, ...args],
        { env, timeout: 600000, maxBuffer: 16 * 1024 * 1024 })).stdout);
    } catch (error) {
      let reported = null;
      try { reported = JSON.parse(error.stderr).error; } catch { /* Not the core's JSON. */ }
      const step = args.slice(0, 2).join(' ');
      fail(reported?.code ?? 'SETUP_STEP_FAILED', `${step} failed in ${root}: ${redact(reported?.message ?? `run npm run hub -- ${step} there to see why`)}`, { path: root, step });
    }
  };
  const agents = await core(['agents', 'install', ...installArgs]);
  const repos = await core(['repos', 'setup', ...(clone.length ? ['--clone', clone.join(',')] : [])]);
  return { root, source: named, clone: cloned ? 'cloned' : 'reused', ...(update ? { update } : {}), core: `npm ${install[0]}`, agents, repos };
}
