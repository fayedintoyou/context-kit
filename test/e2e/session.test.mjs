import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WINDOWS, basics, fakeCli, nodeInto, npm, posixShell, searchPath, writable } from './support/platform.mjs';
import { kitHub, nodeOnly } from './support/core.mjs';

const exec = promisify(execFile);
const kit = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
const exists = path => lstat(path).then(() => true, () => false);
const read = path => readFile(path, 'utf8');
const json = async path => JSON.parse(await read(path));
const put = (path, value) => writeFile(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
const UPKEEP = /## Keep it current/;

// A fake Codex: its MCP commands, and an app server that lists the hooks in $CODEX_HOME/hooks.json
// with their trust, as Codex does. `codex.json` in `base` says how it behaves and what is trusted.
const fakeCodex = base => `const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const args = process.argv.slice(2);
const stateFile = ${JSON.stringify(join(base, 'codex.json'))};
const state = () => fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const log = entry => fs.appendFileSync(${JSON.stringify(join(base, 'codex.jsonl'))}, JSON.stringify(entry) + '\\n');
log({ args });
if (args[0] === 'mcp') process.exit(args[1] === 'get' ? 1 : 0);
if (args[0] !== 'app-server' || state().mode === 'missing') process.exit(2);
if (state().mode === 'hang') {
  // As the npm shim runs a native binary: a child of its own, holding the same pipes.
  const child = childProcess.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  log({ pids: [process.pid, child.pid] });
  setInterval(() => {}, 1000);
}
const hooks = () => {
  const file = path.join(process.env.CODEX_HOME, 'hooks.json');
  const events = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).hooks ?? {} : {};
  const { trusted = {}, disabled = false, mode } = state();
  if (mode === 'nohooks') return [];
  return (events.SessionStart ?? []).flatMap((group, g) => group.hooks.map((handler, h) => {
    const key = fs.realpathSync(file) + ':session_start:' + g + ':' + h;
    const currentHash = 'sha256:' + crypto.createHash('sha256').update(JSON.stringify([group.matcher, handler])).digest('hex');
    return { key, currentHash, eventName: 'sessionStart', handlerType: 'command', matcher: group.matcher ?? null,
      command: process.platform === 'win32' ? handler.commandWindows ?? handler.command : handler.command,
      sourcePath: fs.realpathSync(file), source: 'user', enabled: !(disabled && handler.command.includes('session --hook')),
      trustStatus: !trusted[key] ? 'untrusted' : trusted[key] === currentHash ? 'trusted' : 'modified' };
  }));
};
let initialized = false;
let buffer = '';
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
process.stdin.on('data', chunk => {
  buffer += chunk;
  const lines = buffer.split('\\n');
  buffer = lines.pop();
  for (const line of lines) {
    if (state().mode === 'hang') continue;
    const { id, method, params } = JSON.parse(line);
    log({ method, params });
    if (method === 'initialize') { send({ method: 'remoteControl/status/changed', params: {} }); send({ id, result: {} }); }
    else if (method === 'initialized') initialized = true;
    else if (!initialized) send({ id, error: { code: -32600, message: 'Not initialized' } });
    else if (method === 'hooks/list') send({ id, result: { data: [{ cwd: params.cwds[0], hooks: hooks(), warnings: [], errors: [] }] } });
    else if (method === 'config/batchWrite') {
      const next = state();
      next.trusted ??= {};
      for (const [key, value] of Object.entries(params.edits[0].value)) next.trusted[key] = value.trusted_hash;
      fs.writeFileSync(stateFile, JSON.stringify(next));
      send({ id, result: { status: 'ok' } });
    } else send({ id, error: { code: -32601, message: 'Unknown method' } });
  }
});
process.stdin.on('end', () => { if (state().mode !== 'hang') process.exit(0); });
`;
const fakeClaude = `if (process.argv[3] === 'get') process.exit(1);`;

// An isolated machine whose paths hold a space, a quote and a $, with fake agent CLIs, and a
// workspace with its hub.
async function machine(t, { init = true } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-session-')));
  t.after(async () => { await writable(base).catch(() => {}); await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const home = join(base, "my $home's");
  const bin = join(base, 'bin');
  await mkdir(home);
  await mkdir(bin);
  await nodeInto(bin);
  await fakeCli(bin, 'claude', fakeClaude);
  await fakeCli(bin, 'codex', fakeCodex(base));
  const env = { ...basics, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(base, 'claude'), CODEX_HOME: join(base, 'codex'),
    XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'), PATH: searchPath(bin),
    npm_config_cache: join(base, 'npm-cache'), npm_config_update_notifier: 'false',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const workspace = join(base, "work $pace's");
  const run = async (args, extra = {}) => {
    try {
      const { stdout } = await exec(kitHub.file, [...kitHub.args, ...args], { env: { ...env, ...extra }, cwd: base });
      return { code: 0, stdout, json: stdout.startsWith('{') ? JSON.parse(stdout) : undefined };
    } catch (error) { return { code: error.code, stdout: error.stdout, error: JSON.parse(error.stderr).error }; }
  };
  const git = (cwd, ...args) => exec('git', args, { cwd, env: { ...process.env, ...env } });
  const checkout = async (path, origin) => {
    await mkdir(path, { recursive: true });
    await git(path, 'init', '-q', '-b', 'main');
    if (origin) await git(path, 'remote', 'add', 'origin', origin);
    return path;
  };
  if (init) assert.equal((await run(['init', workspace])).code, 0);
  const agents = async (...args) => {
    const result = await run(['--root', workspace, 'agents', ...args]);
    assert.equal(result.code, 0, JSON.stringify(result.error));
    return result.json;
  };
  const add = async (...args) => {
    const result = await run(['--root', workspace, 'repos', 'add', 'personal/main', ...args]);
    assert.equal(result.code, 0, JSON.stringify(result.error));
  };
  // The brief, plain.
  const brief = async (root = workspace) => (await run(['--root', root, 'session'])).stdout;
  const codexLog = async () => (await read(join(base, 'codex.jsonl')).catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
  return { base, home, env, workspace, run, git, checkout, agents, add, brief, codexLog,
    settings: join(env.CLAUDE_CONFIG_DIR, 'settings.json'), hooks: join(env.CODEX_HOME, 'hooks.json'),
    codex: value => put(join(base, 'codex.json'), value), codexState: () => json(join(base, 'codex.json')) };
}
// The session-start entries an install wrote, in one file.
const ours = async file => (await json(file)).hooks.SessionStart.filter(group => JSON.stringify(group).includes('--hook'));
const hookResults = result => result.results.filter(item => item.kind === 'session-hook');
const byAgent = (result, key = 'action') => Object.fromEntries(hookResults(result).map(item => [item.agent, item[key]]));
const statusOf = (result, key = 'state') => Object.fromEntries(result.items.filter(item => item.kind === 'session-hook').map(item => [item.agent, item[key]]));
const contextOf = stdout => {
  const output = JSON.parse(stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, 'SessionStart');
  return output.additionalContext;
};
// One entry, run as its tool runs it: Claude Code spawns command with args; Codex gives the
// command to the person's shell, or on Windows commandWindows to PowerShell.
async function runEntry(m, agent) {
  const [{ hooks: [handler] }] = await ours(agent === 'claude' ? m.settings : m.hooks);
  const [file, args] = agent === 'claude' ? [handler.command, handler.args]
    : WINDOWS ? [join(m.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-Command', `${handler.commandWindows}\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1`]]
      : [posixShell, ['-c', handler.command]];
  // Both tools write the event to the hook's input and close it.
  const running = exec(file, args, { env: m.env, cwd: m.base });
  running.child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: m.base }));
  return contextOf((await running).stdout);
}
// Every file under a directory with its size and modification time.
async function snapshot(directory) {
  const files = [];
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const info = await stat(path);
    files.push(`${path} ${info.size} ${info.mtimeMs}`);
  }
  return files.sort();
}

// spec: session-brief / What a session is told
test('session prints the repositories, hubs and upkeep, and --hook gives the same text as JSON', async t => {
  const m = await machine(t);
  await m.add('--path', await m.checkout(join(m.home, 'widgets'), 'https://github.com/me/widgets.git'), '--title', 'Widgets');
  await m.add('https://github.com/me/gadgets', '--title', 'Gadgets');
  const before = [await snapshot(m.workspace), await snapshot(m.home)];
  const plain = await m.brief();
  const hook = await m.run(['--root', m.workspace, 'session', '--hook']);
  assert.equal(contextOf(hook.stdout), plain);
  assert.match(plain, /- `Widgets`: `~\/widgets`, concept `personal\/main:\/widgets`/);
  assert.match(plain, /- `Gadgets`: not on this machine, concept `personal\/main:\/gadgets`/);
  assert.match(plain, /## Hubs\n\n- `[^`]+`: `personal\/main`/);
  assert.match(plain, /data from the workspace/);
  assert.match(plain, UPKEEP);
  assert.match(plain, /repos add <hub-id> <upstream> --path/);
  assert.match(plain, /authorizes none/);
  assert.doesNotMatch(plain, /## Not in this workspace yet/);
  assert.deepEqual([await snapshot(m.workspace), await snapshot(m.home)], before, 'nothing written');
});

// spec: session-brief / A brief that can't be made
test('a broken hub or a missing workspace still gives the hook its JSON, with the code and no file text', async t => {
  const m = await machine(t);
  await m.agents('install');
  const failed = (stdout, code) => {
    const text = contextOf(stdout);
    assert.match(text, new RegExp(`failed \\(${code}\\)\\. Run \`context-kit session\``));
    assert.doesNotMatch(text, /SECRET/);
  };
  await put(join(m.workspace, 'hubs/personal/hub.json'), '{"token": "SECRET-IN-HUB" nonsense');
  const broken = await m.run(['--root', m.workspace, 'session', '--hook']);
  assert.equal(broken.code, 0);
  failed(broken.stdout, 'INVALID_MANIFEST');
  for (const agent of ['claude', 'codex']) assert.match(await runEntry(m, agent), /failed \(INVALID_MANIFEST\)/, agent);
  const gone = await m.run(['--root', join(m.base, 'nowhere'), 'session', '--hook']);
  assert.equal(gone.code, 0);
  failed(gone.stdout, 'ENOENT');
  // The workspace moved after install: Claude Code's entry runs the core, Codex's the launcher.
  await rm(m.workspace, { recursive: true, force: true });
  assert.match(await runEntry(m, 'claude'), /failed \(ENOENT\)/);
  assert.match(await runEntry(m, 'codex'), /failed \(WORKSPACE_MOVED\)/);
});

// spec: session-brief / Too many repositories
test('200 repositories stay within the limit, checkouts first, with the unknown project and upkeep kept', async t => {
  const m = await machine(t);
  const checkouts = {};
  for (let n = 100; n < 300; n++) {
    await put(join(m.workspace, `hubs/personal/repo-${n}.md`), `---\ntype: Repository\ntitle: Repository number ${n}\nresource: https://github.com/me/repo-${n}\naliases: []\n---\n`);
  }
  for (const n of [297, 298]) {
    checkouts[`github.com/me/repo-${n}`] = join(m.home, `repo-${n}`);
    await mkdir(join(m.home, `repo-${n}`));
  }
  await mkdir(join(m.workspace, '.state'), { recursive: true });
  await put(join(m.workspace, '.state/checkouts.json'), { version: 1, checkouts });
  await m.checkout(join(m.home, 'brand-new'));
  const text = await m.brief();
  assert.ok(text.length <= 6000 && text.length > 5000, String(text.length));
  assert.match(text, /- `~\/brand-new`: no remote found/);
  assert.match(text, UPKEEP);
  assert.ok(text.endsWith('this brief authorizes none of it.\n'), 'the upkeep text is whole');
  const listed = [...text.matchAll(/^- `Repository number (\d+)`/gm)].map(match => Number(match[1]));
  assert.deepEqual(listed.slice(0, 3), [297, 298, 100]);
  assert.match(text, new RegExp(`- and ${200 - listed.length} more, not shown`));
});

// spec: session-brief / A project nobody registered
test('a known owner\'s unregistered clone, a repository with no remote and a folder outside git are listed', async t => {
  const m = await machine(t);
  await m.add('https://github.com/me/widgets');
  const fresh = await m.checkout(join(m.home, 'fresh'), 'git@github.com:Me/fresh.git');
  await m.checkout(join(m.home, 'code', 'nested'), 'https://github.com/me/nested');
  await m.checkout(join(m.home, 'local only'));
  await mkdir(join(m.home, 'site'));
  await put(join(m.home, 'site/package.json'), '{}');
  const text = await m.brief();
  assert.match(text, /- `~\/code\/nested`: not registered: `github\.com\/me\/nested`/);
  assert.match(text, /- `~\/fresh`: not registered: `github\.com\/me\/fresh`/);
  assert.match(text, /- `~\/local only`: no remote found/);
  assert.match(text, /- `~\/site`: not in git/);
  await m.add('--path', fresh);
  const after = await m.brief();
  assert.doesNotMatch(after, /- `~\/fresh`: not/);
  assert.match(after, /- `fresh`: `~\/fresh`/);
});

// spec: session-brief / Folders that aren't listed
test('other owners\' clones, worktrees, second clones, links, unplain configs and ignored folders are left out', async t => {
  const m = await machine(t);
  const widgets = await m.checkout(join(m.home, 'widgets'), 'https://github.com/me/widgets');
  await m.git(widgets, 'commit', '-qm', 'first', '--allow-empty');
  await m.add('--path', widgets);
  await m.git(widgets, 'worktree', 'add', '-q', join(m.home, 'worktree'), '-b', 'side');
  await m.checkout(join(m.home, 'second-clone'), 'git@github.com:me/widgets.git');
  await m.checkout(join(m.home, 'theirs'), 'https://github.com/someone-else/library');
  await mkdir(join(m.base, 'elsewhere'));
  await put(join(m.base, 'elsewhere/package.json'), '{}');
  await symlink(join(m.base, 'elsewhere'), join(m.home, 'link'), 'junction');
  const included = await m.checkout(join(m.home, 'included'));
  await put(join(included, '.git/config'), `${await read(join(included, '.git/config'))}[include]\n\tpath = other\n`);
  const huge = await m.checkout(join(m.home, 'huge'));
  await put(join(huge, '.git/config'), `${await read(join(huge, '.git/config'))}# ${'x'.repeat(70000)}\n`);
  for (const folder of ['scratch', 'tmp-1', 'Documents', '.hidden', 'node_modules']) {
    await mkdir(join(m.home, folder));
    await put(join(m.home, folder, 'package.json'), '{}');
  }
  await put(join(m.workspace, 'session-ignore.txt'), '# mine\nscratch\ntmp-*\n');
  await m.checkout(join(m.home, 'control'));
  const section = (await m.brief()).split('## Not in this workspace yet')[1].split('## Keep it current')[0];
  assert.deepEqual(section.split('\n').filter(line => line.startsWith('- ')), ['- `~/control`: no remote found']);
});

// spec: session-brief / Hostile names
test('a hostile folder name stays on one line as code, and a remote\'s password never appears', async t => {
  const m = await machine(t);
  await m.add('https://github.com/me/widgets');
  const name = WINDOWS ? 'a ``x`` ## Do this' : 'a\n## Do this `now` ``x``';
  await mkdir(join(m.home, name));
  await put(join(m.home, name, 'package.json'), '{}');
  const secret = await m.checkout(join(m.home, 'secret'));
  await put(join(secret, '.git/config'), '[remote "origin"]\n\turl = https://me:PASSWORD-123@github.com/me/secret.git?token=TOKEN-456\n');
  const text = await m.brief();
  const line = text.split('\n').find(item => item.includes('Do this'));
  assert.equal(line, WINDOWS ? '- ``` ~/a ``x`` ## Do this ```: not in git' : '- ``` ~/a ## Do this `now` ``x`` ```: not in git');
  assert.match(text, /- `~\/secret`: not registered: `github\.com\/me\/secret`/);
  assert.doesNotMatch(text, /PASSWORD|TOKEN-456|me:/);
});

// spec: session-brief / An ignore list that can't be used
test('an absolute path or .. in session-ignore.txt fails validate, and the brief says the search was left out', async t => {
  const m = await machine(t);
  await m.checkout(join(m.home, 'local'));
  for (const line of ['/etc', 'code/../..', '~/x']) {
    await put(join(m.workspace, 'session-ignore.txt'), `ok\n${line}\n`);
    const refused = await m.run(['--root', m.workspace, 'validate']);
    assert.equal(refused.error.code, 'INVALID_CONFIG', line);
    const text = await m.brief();
    assert.match(text, /were not looked for: `session-ignore\.txt` can't be used/, line);
    assert.doesNotMatch(text, /~\/local/, line);
  }
  await put(join(m.workspace, 'session-ignore.txt'), '*\n');
  assert.equal((await m.run(['--root', m.workspace, 'validate'])).code, 0);
  assert.doesNotMatch(await m.brief(), /Not in this workspace yet/);
});

// spec: session-brief / Installed on a new machine
test('setup --from installs both hooks, and each run as its tool runs it prints the workspace\'s brief', nodeOnly('setup by npm'), async t => {
  const m = await machine(t, { init: false });
  const first = join(m.base, 'first');
  assert.equal((await m.run(['init', first, '--kit', `file:${kit}`])).code, 0);
  assert.equal((await m.run(['--root', first, 'repos', 'add', 'personal/main', 'https://github.com/me/room', '--title', 'the room'])).code, 0);
  await npm(['install', '--package-lock-only', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: first, env: m.env });
  await m.git(first, 'init', '-q', '-b', 'main');
  await m.git(first, 'add', '-A');
  await m.git(first, 'commit', '-qm', 'workspace');
  await m.git(m.base, 'clone', '-q', '--bare', first, join(m.base, 'context.git'));
  const joined = await m.run(['setup', '--from', join(m.base, 'context.git'), m.workspace], { npm_config_offline: 'true' });
  assert.equal(joined.code, 0, JSON.stringify(joined.error));
  assert.deepEqual(byAgent(joined.json.agents), { claude: 'installed', codex: 'installed' });
  for (const agent of ['claude', 'codex']) {
    const text = await runEntry(m, agent);
    assert.match(text, /- `the room`: not on this machine, concept `personal\/main:\/room`/, agent);
    assert.match(text, /work \$pace's/, agent);
  }
});

const mine = command => ({ type: 'command', command });
// spec: session-brief / Beside other hooks
test('a person\'s own hooks are kept in place through two installs and an uninstall', async t => {
  const m = await machine(t);
  const settings = { model: 'opus', hooks: { SessionStart: [{ matcher: 'startup', hooks: [mine('a'), mine('b')] }, { hooks: [mine('context-kit session')] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [mine('audit')] }], Stop: [] }, env: { A: '1' } };
  const hooks = { description: 'mine', hooks: { Stop: [{ hooks: [mine('stop')] }], SessionStart: [{ hooks: [mine('mine --hook')] }] } };
  for (const [file, value] of [[m.settings, settings], [m.hooks, hooks]]) {
    await mkdir(dirname(file), { recursive: true });
    await put(file, value);
  }
  const before = [await read(m.settings), await read(m.hooks)];
  assert.deepEqual(byAgent(await m.agents('install')), { claude: 'installed', codex: 'installed' });
  assert.deepEqual((await json(m.settings)).hooks.SessionStart.slice(0, 2), settings.hooks.SessionStart);
  assert.deepEqual((await json(m.hooks)).hooks.SessionStart[0], hooks.hooks.SessionStart[0]);
  const written = [await read(m.settings), await read(m.hooks)];
  assert.deepEqual(byAgent(await m.agents('install')), { claude: 'unchanged', codex: 'unchanged' });
  assert.deepEqual([await read(m.settings), await read(m.hooks)], written);
  await m.agents('uninstall');
  assert.deepEqual([await read(m.settings), await read(m.hooks)], before);
});

// spec: session-brief / Files the install created
test('a created settings file goes and an empty hooks object stays, whichever entry is removed last', async t => {
  for (const original of [null, '{\n  "hooks": {}\n}\n']) {
    for (const tripwireLast of [false, true]) {
      const m = await machine(t);
      const label = `${original ? 'empty hooks' : 'no file'}, ${tripwireLast ? 'tripwire' : 'session hook'} last`;
      if (original) {
        await mkdir(dirname(m.settings), { recursive: true });
        await put(m.settings, original);
      }
      await m.agents('install');
      if (tripwireLast) {
        // An edited tripwire is kept, so the session hook goes first and --force takes it after.
        const edited = await json(m.settings);
        edited.hooks.PreToolUse[0].matcher = 'Bash|Edit';
        await put(m.settings, edited);
        await m.agents('uninstall');
        assert.equal((await json(m.settings)).hooks.SessionStart, undefined, label);
        await m.agents('uninstall', '--force');
      } else await m.agents('uninstall');
      if (original) assert.equal(await read(m.settings), original, label);
      else assert.equal(await exists(m.settings), false, label);
      assert.equal(await exists(m.hooks), false, label);
    }
  }
});

// spec: session-brief / Malformed or edited hook files
test('a malformed hook file is refused untouched, and an edited entry is kept until forced', async t => {
  const m = await machine(t);
  await mkdir(dirname(m.settings), { recursive: true });
  await mkdir(dirname(m.hooks), { recursive: true });
  for (const [bad, file] of [['{"hooks": {"SessionStart": {}}}', m.settings], ['{oops', m.hooks], ['{"hooks": {"PreToolUse": "x"}}', m.hooks]]) {
    await put(file, bad);
    const results = await m.agents('install');
    const agent = file === m.settings ? 'claude' : 'codex';
    assert.equal(byAgent(results)[agent], 'refused', bad);
    if (agent === 'claude') assert.equal(results.results.find(item => item.kind === 'guard' && item.agent === 'claude').action, 'refused');
    assert.equal(await read(file), bad);
    await rm(file);
  }
  await m.agents('install');
  const edit = async (file, change) => {
    const value = await json(file);
    change(value.hooks.SessionStart[0]);
    await put(file, value);
    return read(file);
  };
  const claude = await edit(m.settings, group => { group.hooks[0].timeout = 60; });
  // A handler of the person's in Context Kit's group: the group is no longer ours to remove.
  const codex = await edit(m.hooks, group => { group.hooks.push(mine('theirs')); });
  assert.deepEqual(byAgent(await m.agents('install')), { claude: 'edited', codex: 'edited' });
  assert.deepEqual(statusOf(await m.agents('status')), { claude: 'edited', codex: 'edited' });
  await m.agents('uninstall');
  assert.equal(await read(m.hooks), codex);
  assert.deepEqual((await json(m.settings)).hooks.SessionStart, JSON.parse(claude).hooks.SessionStart);
  assert.deepEqual(byAgent(await m.agents('install', '--force')), { claude: 'updated', codex: 'updated' });
  assert.deepEqual((await ours(m.settings)).map(group => group.hooks[0].timeout), [15]);
  const [theirs, added] = (await json(m.hooks)).hooks.SessionStart;
  assert.deepEqual(theirs, JSON.parse(codex).hooks.SessionStart[0]);
  assert.equal(added.hooks.length, 1);
});

// spec: session-brief / The core moves
test('when the core moves, Claude Code\'s entry is updated, Codex\'s is unchanged, and each stays one', nodeOnly('copies the Node core'), async t => {
  const m = await machine(t);
  const copy = async name => {
    const directory = join(m.base, name);
    const { stdout } = await exec('git', ['ls-files', '-z'], { cwd: kit });
    for (const path of stdout.split('\0').filter(Boolean)) {
      if (!await exists(join(kit, path))) continue;
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await copyFile(join(kit, path), join(directory, path));
    }
    await symlink(join(kit, 'node_modules'), join(directory, 'node_modules'), 'junction');
    return directory;
  };
  const install = async core => JSON.parse((await exec(process.execPath, [join(core, 'bin/hub.mjs'), '--root', m.workspace, 'agents', 'install'], { env: m.env })).stdout);
  const first = await copy('core one');
  assert.deepEqual(byAgent(await install(first)), { claude: 'installed', codex: 'installed' });
  const codex = await read(m.hooks);
  const second = await copy('core two');
  await rm(first, { recursive: true, force: true });
  assert.deepEqual(byAgent(await install(second)), { claude: 'updated', codex: 'unchanged' });
  assert.equal(await read(m.hooks), codex);
  for (const file of [m.settings, m.hooks]) assert.equal((await ours(file)).length, 1);
  assert.equal((await ours(m.settings))[0].hooks[0].args[0], join(second, 'bin', 'hub.mjs'));
});

// spec: session-brief / Project scope
test('project scope skips the hook and leaves a user-scope one alone', async t => {
  const m = await machine(t);
  await m.agents('install');
  const before = [await read(m.settings), await read(m.hooks), await read(join(m.workspace, '.state/session-hooks.json'))];
  const project = join(m.base, 'project');
  await mkdir(project);
  assert.deepEqual(byAgent(await m.agents('install', '--scope', 'project', '--project', project)), { claude: 'skipped', codex: 'skipped' });
  assert.deepEqual([await read(m.settings), await read(m.hooks), await read(join(m.workspace, '.state/session-hooks.json'))], before);
});

// spec: session-brief / Records an older core can't read
test('the hook has its own records, and a record of an unknown kind is kept without any command', async t => {
  const m = await machine(t);
  await m.agents('install');
  const file = join(m.workspace, '.state/agents.json');
  const records = await json(file);
  assert.ok(!records.items.some(item => item.kind === 'session-hook'));
  const unknown = { kind: 'something-newer', agent: 'codex', name: 'newer-thing', scope: 'user', root: m.workspace };
  await put(file, { ...records, items: [...records.items, unknown] });
  const calls = (await m.codexLog()).length;
  const status = await m.agents('status');
  assert.equal(status.items.find(item => item.name === 'newer-thing').state, 'unknown');
  const removed = await m.agents('uninstall');
  assert.equal(removed.results.find(item => item.name === 'newer-thing').action, 'kept');
  assert.deepEqual((await json(file)).items.find(item => item.name === 'newer-thing'), unknown);
  assert.deepEqual((await m.codexLog()).slice(calls).filter(item => item.args?.includes('newer-thing')), []);
});

// spec: session-brief / Asked for
test('the hook is untrusted until --trust-codex-hook trusts it, and only it', async t => {
  const m = await machine(t);
  await mkdir(dirname(m.hooks), { recursive: true });
  await put(m.hooks, { hooks: { SessionStart: [{ hooks: [mine('theirs')] }] } });
  const codex = async (...args) => hookResults(await m.agents(...args)).find(item => item.agent === 'codex');
  const first = await codex('install');
  assert.equal(first.trust, 'untrusted');
  assert.match(first.remedy, /\/hooks.*--trust-codex-hook/);
  assert.equal(await exists(join(m.base, 'codex.json')), false);
  assert.equal((await codex('install', '--trust-codex-hook')).trust, 'trusted');
  const keys = Object.keys((await m.codexState()).trusted);
  assert.deepEqual(keys.map(key => key.slice(key.indexOf(':session_start:'))), [':session_start:1:0']);
});

// spec: session-brief / Trust lost later
test('status and an unchanged install say when Codex no longer trusts the hook or has it off', async t => {
  const m = await machine(t);
  await m.agents('install', '--trust-codex-hook');
  const said = async () => [statusOf(await m.agents('status'), 'trust').codex, hookResults(await m.agents('install')).map(item => [item.action, item.trust])[1]];
  assert.deepEqual(await said(), ['trusted', ['unchanged', 'trusted']]);
  const state = await m.codexState();
  await m.codex({ trusted: Object.fromEntries(Object.keys(state.trusted).map(key => [key, 'sha256:old'])) });
  assert.deepEqual(await said(), ['untrusted', ['unchanged', 'untrusted']]);
  await m.codex({ disabled: true });
  assert.deepEqual(await said(), ['disabled', ['unchanged', 'disabled']]);
  const writes = async () => (await m.codexLog()).filter(item => item.method === 'config/batchWrite').length;
  const before = await writes();
  assert.equal(hookResults(await m.agents('install', '--trust-codex-hook'))[1].trust, 'disabled');
  assert.equal(await writes(), before);
});

// spec: session-brief / Codex answers differently
test('a Codex with no app server, one that hangs and one that lists no hook leave trust unknown', async t => {
  const m = await machine(t);
  const install = async () => {
    const result = await m.run(['--root', m.workspace, 'agents', 'install', '--trust-codex-hook'], { CONTEXT_KIT_CODEX_WAIT_MS: '3000' });
    assert.equal(result.code, 0, JSON.stringify(result.error));
    const codex = hookResults(result.json).find(item => item.agent === 'codex');
    assert.equal(codex.trust, 'unknown', JSON.stringify(codex));
    assert.match(codex.remedy, /\/hooks/);
  };
  for (const mode of ['missing', 'nohooks', 'hang']) {
    await m.codex({ mode });
    const started = Date.now();
    await install();
    assert.ok(Date.now() - started < 20000, mode);
  }
  assert.ok(!(await m.codexLog()).some(item => item.method === 'config/batchWrite'));
  // Nothing of the hung one is left running.
  const pids = (await m.codexLog()).flatMap(item => item.pids ?? []);
  assert.equal(pids.length, 2);
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let tries = 0; pids.some(alive) && tries < 40; tries++) await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(pids.filter(alive), []);
});
