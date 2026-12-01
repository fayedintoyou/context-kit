// The single executable (scripts/build-binary.mjs), driven with no Node on PATH. These run
// only with CONTEXT_KIT_TEST_BINARY naming a build; the executable CI job is their evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WINDOWS, basics, fakeCli, posixOnly, systemPath } from './support/platform.mjs';
import { BINARY, VERSION, executableOnly, storedCore } from './support/core.mjs';

const exec = promisify(execFile);
const exists = path => access(path).then(() => true, () => false);
const quote = value => `'${value.replaceAll("'", `'\\''`)}'`;
const put = async (root, path, text) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); };

// A fake harness CLI: records its arguments, and keeps the servers it was asked to add.
const fake = (base, agent) => `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(base, 'calls.jsonl'))}, JSON.stringify({ agent: ${JSON.stringify(agent)}, args }) + '\\n');
const file = ${JSON.stringify(join(base, `${agent}-servers.json`))};
const servers = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const rest = args.slice(1).filter((arg, i, all) => arg !== '-s' && all[i - 1] !== '-s');
if (args[0] !== 'mcp') process.exit(2);
if (rest[0] === 'get') process.exit(servers[rest[1]] ? 0 : 1);
if (rest[0] === 'remove') delete servers[rest[1]];
if (rest[0] === 'add') servers[rest[1]] = rest.slice(rest.indexOf('--') + 1);
fs.writeFileSync(file, JSON.stringify(servers));
`;

// An isolated machine whose PATH holds git and the chosen fake agent CLIs, and no node.
async function machine(t, { agents = [], binary = BINARY } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-executable-')));
  // Windows can hold a stored executable that just ran (Defender) for a moment.
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const bin = join(base, 'bin');
  await mkdir(bin);
  if (!WINDOWS) {
    const git = (await exec('sh', ['-c', 'command -v git'])).stdout.trim();
    await writeFile(join(bin, 'git'), `#!/bin/sh\nexec ${quote(git)} "$@"\n`, { mode: 0o755 });
  }
  for (const agent of agents) await fakeCli(bin, agent, fake(base, agent));
  const env = { ...basics, HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), CODEX_HOME: join(base, 'codex'),
    XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'), XDG_BIN_HOME: join(base, 'launchers'),
    PATH: WINDOWS ? systemPath(bin) : [bin, '/usr/bin', '/bin'].join(delimiter), GIT_CONFIG_NOSYSTEM: '1' };
  await mkdir(env.HOME);
  for (const directory of env.PATH.split(delimiter)) {
    for (const name of ['node', 'node.exe']) assert.equal(await exists(join(directory, name)), false, `no node on PATH: ${join(directory, name)}`);
  }
  const run = async (args, { cwd = base, extra = {}, input } = {}) => new Promise(done => {
    const child = spawn(binary, args, { env: { ...env, ...extra }, cwd });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => {
      let json = null, error = null;
      try { json = JSON.parse(stdout); } catch { /* not JSON */ }
      try { error = JSON.parse(stderr).error; } catch { /* not JSON */ }
      done({ code, json, error, stdout, stderr });
    });
    child.stdin.end(input ?? '');
  });
  const calls = async () => (await readFile(join(base, 'calls.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
  return { base, env, run, calls };
}
const workspaceIn = async (m, name = 'workspace') => {
  const workspace = join(m.base, name);
  const init = await m.run(['init', workspace]);
  assert.equal(init.code, 0, init.stderr);
  return workspace;
};
// The directory the executable writes its own files to under this machine's XDG_DATA_HOME.
const coreDirectory = async m => {
  const [name] = (await readdir(join(m.env.XDG_DATA_HOME, 'context-kit', 'core'))).filter(entry => !entry.endsWith('.tmp'));
  return join(m.env.XDG_DATA_HOME, 'context-kit', 'core', name);
};

// spec: core-executable / Run without Node
test('the executable runs the CLI and the MCP server with no node on PATH', executableOnly, async t => {
  const m = await machine(t);
  const workspace = await workspaceIn(m);
  const captured = await m.run(['--root', workspace, 'capture', 'personal/main', 'Walrus', '--by', 'human:test'], { input: 'Remember the walrus.\n' });
  assert.equal(captured.code, 0, captured.stderr);
  const found = await m.run(['--root', workspace, 'search', 'walrus', '--inbox']);
  assert.equal(found.code, 0, found.stderr);
  assert.ok(found.json.results.length > 0, found.stdout);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: BINARY, args: ['mcp', '--root', workspace], env: m.env, stderr: 'pipe' }));
  t.after(() => client.close());
  const listed = JSON.parse((await client.callTool({ name: 'list_hubs', arguments: {} })).content[0].text);
  assert.deepEqual(listed.hubs.map(hub => hub.id), ['personal/main']);
});

// spec: core-executable / Tripwire from the executable
test('context-kit merge-guard denies a raw pull request merge', executableOnly, async t => {
  const m = await machine(t);
  const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command: ['gh', 'pr', 'merge', '7'].join(' ') } });
  const denied = await m.run(['merge-guard'], { input: payload });
  assert.equal(denied.code, 0, denied.stderr);
  const decision = JSON.parse(denied.stdout).hookSpecificOutput;
  assert.equal(decision.permissionDecision, 'deny');
  assert.match(decision.permissionDecisionReason, /context-kit pr land/);
  const allowed = await m.run(['merge-guard'], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' } }) });
  assert.deepEqual([allowed.code, allowed.stdout], [0, '']);
});

// spec: core-executable / Bun files ignored
test('a bunfig.toml preload and a .env in the directory never reach the executable or its OpenSpec', executableOnly, async t => {
  const m = await machine(t);
  const repo = join(m.base, 'repo');
  await put(repo, 'openspec/config.yaml', 'schema: spec-driven\n');
  await put(repo, 'openspec/specs/demo/spec.md', '# demo Specification\n\n## Purpose\nA demo capability that the executable lists without Node.\n\n## Requirements\n\n### Requirement: Thing\nThe system SHALL do a thing.\n\n#### Scenario: Works\n- **WHEN** it runs\n- **THEN** it works\n');
  const marker = join(m.base, 'MARKER');
  const preload = join(m.base, 'preload.js');
  await writeFile(preload, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.env.PLANTED ?? 'ran');\n`);
  // A loaded .env would move the core's files to its XDG_DATA_HOME, which is left unset for
  // the first run: Bun never lets .env override a variable that is set. The OpenSpec child
  // has no such observable variable, so its --no-env-file flag guards it alone.
  const planted = join(m.base, 'planted-data');
  for (const directory of [m.base, repo]) {
    await writeFile(join(directory, 'bunfig.toml'), `preload = [${JSON.stringify(preload)}]\n`);
    await writeFile(join(directory, '.env'), `PLANTED=yes\nXDG_DATA_HOME=${planted}\n`);
  }
  await exec('git', ['init', '-q'], { cwd: repo });
  assert.equal((await m.run(['list'], { extra: { XDG_DATA_HOME: undefined } })).code, 0);
  assert.ok(await exists(join(m.env.HOME, '.local', 'share', 'context-kit', 'core')), 'the core went to the default data directory');
  assert.equal((await m.run(['merge-guard'], { input: '{}' })).code, 0);
  const specs = await m.run(['--root', repo, 'specs', 'list'], { cwd: repo });
  assert.equal(specs.code, 0, specs.stderr);
  assert.deepEqual(specs.json.specs.map(spec => spec.id), ['demo']);
  assert.equal(await exists(marker), false, 'the preload never ran');
  assert.equal(await exists(planted), false, 'no .env was loaded');
  assert.ok(await exists(join(m.env.XDG_DATA_HOME, 'context-kit', 'core')));
});

// spec: core-executable / Unwritable data directory
test('a data directory that cannot be created fails with CORE_FILES_UNWRITABLE', executableOnly, async t => {
  const m = await machine(t);
  const file = join(m.base, 'not-a-directory');
  await writeFile(file, '');
  const result = await m.run(['list'], { extra: { XDG_DATA_HOME: file } });
  assert.equal(result.code, 1);
  assert.equal(result.error.code, 'CORE_FILES_UNWRITABLE', result.stderr);
  assert.ok(result.error.message.includes(file), result.error.message);
});

// spec: core-executable / Core files on disk
test('the core\'s own files are written once and installed skills link to them', executableOnly, async t => {
  const m = await machine(t);
  const workspace = await workspaceIn(m);
  const first = await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude', '--link']);
  assert.equal(first.code, 0, first.stderr);
  const core = await coreDirectory(m);
  assert.match(await readFile(join(core, '.context-kit-core'), 'utf8'), /^[0-9a-f]{64}$/);
  const link = join(m.env.CLAUDE_CONFIG_DIR, 'skills', 'context-kit');
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.equal(await realpath(link), await realpath(join(core, 'skills', 'context-kit')));
  const help = await m.run(['help', 'addons-and-install']);
  assert.equal(help.json.content, await readFile(join(core, 'skills', 'context-kit', 'references', 'addons-and-install.md'), 'utf8'));
  const second = await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude', '--link']);
  assert.ok(second.json.results.filter(item => item.kind === 'skill').every(item => item.action === 'unchanged'), second.stdout);
  assert.equal(await coreDirectory(m), core);
});

// spec: core-executable / Specs without Node
test('specs commands run the bundled OpenSpec, archiving a change with deltas and one with skip_specs', executableOnly, async t => {
  const m = await machine(t);
  const repo = join(m.base, 'repo');
  const spec = '# demo Specification\n\n## Purpose\nA demo capability that the executable reads and archives into without Node.\n\n## Requirements\n\n### Requirement: Thing\nThe system SHALL do a thing.\n\n#### Scenario: Works\n- **WHEN** it runs\n- **THEN** it works\n';
  await put(repo, 'openspec/config.yaml', 'schema: spec-driven\n');
  await put(repo, 'openspec/specs/demo/spec.md', spec);
  const change = async (name, extra) => {
    await put(repo, `openspec/changes/${name}/proposal.md`, `# Why\n\nDeliver ${name} for the demo.\n\n## What Changes\n\nAdd ${name}.\n\n## Impact\n\nThe demo.\n`);
    await put(repo, `openspec/changes/${name}/tasks.md`, '# Tasks\n\n## 1. Work\n\n- [x] 1.1 Done\n');
    for (const [path, text] of Object.entries(extra)) await put(repo, `openspec/changes/${name}/${path}`, text);
  };
  await change('add-other', { '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-11-30\n',
    'specs/demo/spec.md': '## ADDED Requirements\n\n### Requirement: Other\nThe system SHALL do another thing.\n\n#### Scenario: Also works\n- **WHEN** it runs again\n- **THEN** it works again\n' });
  await change('docs-only', { '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-11-30\nskip_specs: true\n' });
  const git = (...args) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, env: m.env });
  await git('init', '-q', '-b', 'main');
  await git('add', '.');
  await git('commit', '-qm', 'Work');
  const listed = await m.run(['--root', repo, 'specs', 'list']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(listed.json.specs, [{ id: 'demo', requirementCount: 1 }]);
  const read = await m.run(['--root', repo, 'specs', 'read', 'demo']);
  assert.equal(read.json.spec.content, spec);
  const archived = await m.run(['--root', repo, 'specs', 'archive', '--ready']);
  assert.equal(archived.code, 0, archived.stderr);
  assert.deepEqual(archived.json.archived.map(item => item.name).sort(), ['add-other', 'docs-only'], archived.stdout);
  assert.match(await readFile(join(repo, 'openspec/specs/demo/spec.md'), 'utf8'), /### Requirement: Other/);
  assert.deepEqual((await readdir(join(repo, 'openspec/changes'))).filter(name => name !== 'archive'), []);
});

// spec: agent-installation / Entry points name the executable
test('agents install from the executable points every entry point at it', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude', 'codex'] });
  const workspace = await workspaceIn(m);
  await exec('git', ['init', '-q'], { cwd: workspace });
  const installed = await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude,codex']);
  assert.equal(installed.code, 0, installed.stderr);
  // The stored executable: an install runs from the store, never from a download.
  const stored = storedCore(m.env);
  const server = [stored, 'mcp', '--root', workspace, '--no-skill-prompts'];
  const adds = (await m.calls()).filter(call => call.args.includes('add'));
  assert.deepEqual(adds.map(call => [call.agent, call.args.slice(call.args.indexOf('--') + 1)]), [['claude', server], ['codex', server]]);
  const settings = JSON.parse(await readFile(join(m.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  assert.deepEqual(settings.hooks.PreToolUse.map(entry => entry.hooks[0].command), [[stored, 'merge-guard', '--root', workspace].map(quote).join(' ')]);
  for (const name of ['post-merge', 'post-rewrite']) {
    const hook = await readFile(join(workspace, '.git', 'hooks', name), 'utf8');
    assert.ok(hook.includes(`${quote(stored)} --root ${quote(workspace)} repos sync`), hook);
  }
  const elsewhere = join(m.base, 'elsewhere');
  await mkdir(elsewhere);
  const launcher = join(m.env.XDG_BIN_HOME, WINDOWS ? 'context-kit.cmd' : 'context-kit');
  const repos = await exec(launcher, ['repos'], { cwd: elsewhere, env: m.env, shell: WINDOWS });
  assert.equal(JSON.parse(repos.stdout).root, workspace);
});

// spec: agent-installation / Tripwire per workspace
test('workspaces installed by one executable each own their tripwire entry', executableOnly, async t => {
  const m = await machine(t);
  const one = await workspaceIn(m, 'one');
  const two = await workspaceIn(m, 'two');
  const settingsFile = join(m.env.CLAUDE_CONFIG_DIR, 'settings.json');
  assert.equal((await m.run(['--root', one, 'agents', 'install', '--agent', 'claude'])).code, 0);
  assert.equal((await m.run(['--root', two, 'agents', 'install', '--agent', 'claude', '--force'], { extra: { XDG_BIN_HOME: join(m.base, 'bin-two') } })).code, 0);
  const entries = JSON.parse(await readFile(settingsFile, 'utf8')).hooks.PreToolUse.map(entry => entry.hooks[0].command);
  assert.deepEqual(entries, [one, two].map(root => [storedCore(m.env), 'merge-guard', '--root', root].map(quote).join(' ')));
  const removed = await m.run(['--root', one, 'agents', 'uninstall', '--agent', 'claude']);
  assert.ok(removed.json.results.some(item => item.kind === 'guard' && item.action === 'removed'), removed.stdout);
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')).hooks.PreToolUse.map(entry => entry.hooks[0].command), [entries[1]]);
  const status = await m.run(['--root', two, 'agents', 'status']);
  assert.deepEqual(status.json.items.filter(item => item.kind === 'guard').map(item => item.state), ['installed']);
});

// spec: agent-installation / Executable gone
test('once the executable is gone the launcher fails LAUNCHER_BROKEN and the registrations are broken', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude'] });
  const workspace = await workspaceIn(m);
  assert.equal((await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude'])).code, 0);
  const stored = storedCore(m.env);
  await rm(stored);
  const launcher = join(m.env.XDG_BIN_HOME, WINDOWS ? 'context-kit.cmd' : 'context-kit');
  const broken = await exec(launcher, ['repos'], { env: m.env, shell: WINDOWS }).catch(error => error);
  assert.notEqual(broken.code, 0);
  const error = JSON.parse(broken.stderr.trim().split('\n').at(-1)).error;
  assert.equal(error.code, 'LAUNCHER_BROKEN');
  assert.ok(error.message.includes(stored), error.message);
  const status = await m.run(['--root', workspace, 'agents', 'status']);
  assert.deepEqual(status.json.items.filter(item => item.kind === 'mcp').map(item => item.state), ['broken']);
});

// A download saved where the launcher goes is a file Context Kit didn't write: install leaves
// it without --force. With --force it becomes the launcher, which runs the stored executable,
// never itself.
test('the launcher replaces a download saved in its place only with --force, and runs the stored executable', executableOnly, async t => {
  const m = await machine(t);
  await mkdir(m.env.XDG_BIN_HOME, { recursive: true });
  // On Windows the launchers are context-kit and context-kit.cmd; an .exe can't take either name.
  if (WINDOWS) return t.skip('Windows can\'t start an executable saved without .exe as the launcher\'s name');
  const saved = join(m.env.XDG_BIN_HOME, 'context-kit');
  await copyFile(BINARY, saved);
  const workspace = join(m.base, 'workspace');
  assert.equal((await m.run(['init', workspace])).code, 0);
  const first = JSON.parse((await exec(saved, ['--root', workspace, 'agents', 'install', '--agent', 'claude'], { env: m.env })).stdout);
  assert.equal(first.results.find(item => item.kind === 'launcher' && item.path === saved).action, 'conflict');
  const forced = JSON.parse((await exec(saved, ['--root', workspace, 'agents', 'install', '--agent', 'claude', '--force'], { env: m.env })).stdout);
  assert.ok(['installed', 'updated'].includes(forced.results.find(item => item.kind === 'launcher' && item.path === saved).action), forced.results);
  if (!WINDOWS) {
    assert.ok((await readFile(saved, 'utf8')).includes(quote(storedCore(m.env))));
    const listed = await exec(saved, ['repos'], { env: m.env, timeout: 20000 });
    assert.equal(JSON.parse(listed.stdout).root, workspace);
  }
});

// --- Pinned releases ---------------------------------------------------------------------

const asset = `context-kit-${WINDOWS ? 'windows' : process.platform}-${process.arch}${WINDOWS ? '.exe' : ''}`;
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex');
// A local release server: /v<version>/<asset> and /v<version>/SHA256SUMS from a directory of
// releases, counting the requests for each path.
async function releaseServer(t, releases) {
  const requests = {};
  const server = createServer(async (request, response) => {
    requests[request.url] = (requests[request.url] ?? 0) + 1;
    try { response.end(await readFile(join(releases, decodeURIComponent(request.url)))); }
    catch { response.statusCode = 404; response.end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}
// Release v<version> served as this executable, with SHA256SUMS holding `sum` or its own.
async function release(m, version, sum) {
  const directory = join(m.base, 'releases', `v${version}`);
  await mkdir(directory, { recursive: true });
  await copyFile(BINARY, join(directory, asset));
  await writeFile(join(directory, 'SHA256SUMS'), `${sum ?? await sha256(BINARY)}  ${asset}\n${'0'.repeat(64)}  context-kit-other-target\n`);
  return join(m.base, 'releases');
}
const pinTo = async (workspace, spec) => {
  const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'));
  await writeFile(join(workspace, 'package.json'), JSON.stringify({ ...manifest, dependencies: { 'context-kit': spec } }, null, 2) + '\n');
};
const storedAt = (m, version) => join(dirname(dirname(storedCore(m.env))), version, WINDOWS ? 'context-kit.exe' : 'context-kit');

// spec: core-executable / New workspace pin
test('init from the executable pins its own release', executableOnly, async t => {
  const m = await machine(t);
  const workspace = join(m.base, 'workspace');
  const init = await m.run(['init', workspace]);
  assert.equal(init.code, 0, init.stderr);
  const pin = `github:fayedintoyou/context-kit#v${VERSION}`;
  assert.equal(JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8')).dependencies['context-kit'], pin);
  assert.deepEqual(init.json.core, { spec: pin, pinned: true });
  assert.ok(init.json.next.includes(BINARY), init.json.next);
});

// spec: core-executable / Version of the executable
test('version reports the executable, its path and the workspace pin\'s release', executableOnly, async t => {
  const m = await machine(t);
  const workspace = await workspaceIn(m);
  const own = await m.run(['--root', workspace, 'version']);
  assert.deepEqual(own.json, { version: VERSION, runtime: 'executable', executable: BINARY, pin: `github:fayedintoyou/context-kit#v${VERSION}`, release: VERSION });
  await pinTo(workspace, `github:fayedintoyou/context-kit#${'a'.repeat(40)}`);
  assert.equal((await m.run(['--root', workspace, 'version'])).json.release, 'unreleased');
});

// spec: core-executable / Pinned release downloaded
test('a pinned release is downloaded once, checked and stored, and the install runs as it', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude'] });
  const workspace = await workspaceIn(m);
  await pinTo(workspace, 'github:fayedintoyou/context-kit#v9.9.9');
  const server = await releaseServer(t, await release(m, '9.9.9'));
  const extra = { CONTEXT_KIT_RELEASE_URL: server.url };
  for (const round of [1, 2]) {
    const installed = await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude'], { extra });
    assert.equal(installed.code, 0, `${round}: ${installed.stderr}`);
  }
  const stored = storedAt(m, '9.9.9');
  assert.equal(await sha256(stored), await sha256(BINARY));
  const adds = (await m.calls()).filter(call => call.args.includes('add'));
  assert.ok(adds.length >= 2 && adds.every(call => call.args[call.args.indexOf('--') + 1] === stored), JSON.stringify(adds));
  assert.equal(server.requests[`/v9.9.9/${asset}`], 1);
});

// spec: core-executable / Checksum mismatch
test('an asset that does not match SHA256SUMS is refused and nothing is stored or installed', executableOnly, async t => {
  const m = await machine(t);
  const workspace = await workspaceIn(m);
  await pinTo(workspace, 'github:fayedintoyou/context-kit#v9.9.9');
  const server = await releaseServer(t, await release(m, '9.9.9', 'f'.repeat(64)));
  const refused = await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude'], { extra: { CONTEXT_KIT_RELEASE_URL: server.url } });
  assert.equal(refused.code, 1);
  assert.equal(refused.error.code, 'CHECKSUM_MISMATCH', refused.stderr);
  assert.deepEqual(await readdir(dirname(storedAt(m, '9.9.9'))).catch(() => []), []);
  assert.equal(await exists(join(m.env.CLAUDE_CONFIG_DIR, 'skills')), false);
  assert.equal(await exists(m.env.XDG_BIN_HOME), false);
});

// Setup stores the release before it creates the workspace, so a refused download leaves none;
// what init would refuse is still reported first.
test('setup whose release cannot be installed leaves no workspace, and reports a taken target first', executableOnly, async t => {
  const m = await machine(t);
  const server = await releaseServer(t, await release(m, '9.9.9', 'f'.repeat(64)));
  const extra = { CONTEXT_KIT_RELEASE_URL: server.url };
  const workspace = join(m.base, 'workspace');
  const refused = await m.run(['setup', workspace, '--kit', 'github:fayedintoyou/context-kit#v9.9.9', '--agent', 'claude'], { extra });
  assert.equal(refused.error.code, 'CHECKSUM_MISMATCH', refused.stderr);
  assert.equal(await exists(workspace), false);
  await mkdir(workspace);
  const taken = await m.run(['setup', workspace, '--kit', 'github:fayedintoyou/context-kit#v9.9.9', '--agent', 'claude'], { extra });
  assert.equal(taken.error.code, 'WORKSPACE_EXISTS', taken.stderr);
  assert.equal(server.requests[`/v9.9.9/${asset}`], 1, 'no second download for a taken target');
});

// spec: core-executable / Install from a download
test('agents install from a download stores it and points entry points at the stored copy', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude'] });
  const download = join(m.base, 'Downloads', WINDOWS ? 'context-kit.exe' : 'context-kit');
  await mkdir(dirname(download));
  await copyFile(BINARY, download);
  const workspace = join(m.base, 'workspace');
  assert.equal((await m.run(['init', workspace])).code, 0);
  const installed = await exec(download, ['--root', workspace, 'agents', 'install', '--agent', 'claude'], { env: m.env });
  assert.ok(JSON.parse(installed.stdout).results.length);
  const stored = storedCore(m.env);
  assert.equal(await sha256(stored), await sha256(download));
  const add = (await m.calls()).find(call => call.args.includes('add'));
  assert.equal(add.args[add.args.indexOf('--') + 1], stored);
  const launcher = await readFile(join(m.env.XDG_BIN_HOME, 'context-kit'), 'utf8');
  assert.ok(launcher.includes(quote(stored)) && !launcher.includes(download), launcher);
});

// spec: core-executable / Pinned to a commit
test('a workspace pinned to a commit is refused CORE_UNRELEASED before anything is written', executableOnly, async t => {
  const m = await machine(t);
  const workspace = await workspaceIn(m);
  await pinTo(workspace, `github:fayedintoyou/context-kit#${'b'.repeat(40)}`);
  const refused = await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude']);
  assert.equal(refused.code, 1);
  assert.equal(refused.error.code, 'CORE_UNRELEASED', refused.stderr);
  assert.match(refused.error.message, /npm install/);
  assert.equal(await exists(join(m.env.CLAUDE_CONFIG_DIR, 'skills')), false);
  assert.equal(await exists(m.env.XDG_BIN_HOME), false);
  assert.equal(await exists(join(workspace, '.state')), false);
});

// spec: agent-installation / Create with the executable
test('setup from the executable creates a workspace pinned to its release with no npm or node', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude'] });
  const workspace = join(m.base, 'workspace');
  const setup = await m.run(['setup', workspace, '--agent', 'claude']);
  assert.equal(setup.code, 0, setup.stderr);
  const stored = storedCore(m.env);
  assert.equal(setup.json.core, stored);
  assert.equal(JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8')).dependencies['context-kit'], `github:fayedintoyou/context-kit#v${VERSION}`);
  assert.ok(await exists(stored));
  assert.ok((await readFile(join(m.env.XDG_BIN_HOME, 'context-kit'), 'utf8')).includes(quote(stored)));
  const add = (await m.calls()).find(call => call.args.includes('add'));
  assert.equal(add.args[add.args.indexOf('--') + 1], stored);
  assert.equal(await exists(join(workspace, 'node_modules')), false);
});

// A workspace repository made by the executable, pushed to a bare repository as its source.
async function source(m, pin) {
  const workspace = await workspaceIn(m, 'origin-workspace');
  if (pin) await pinTo(workspace, pin);
  const git = (...args) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: workspace, env: m.env });
  await git('init', '-q', '-b', 'main');
  await git('add', '.');
  await git('commit', '-qm', 'Workspace');
  const bare = join(m.base, 'workspace.git');
  await exec('git', ['clone', '-q', '--bare', workspace, bare], { env: m.env });
  return bare;
}

// spec: agent-installation / Join with the executable
test('setup --from with the executable installs the clone by the stored executable, with no npm, node or network', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude'] });
  const bare = await source(m);
  const target = join(m.base, 'joined');
  const joined = await m.run(['setup', '--from', bare, target, '--agent', 'claude'], { extra: { CONTEXT_KIT_RELEASE_URL: 'http://127.0.0.1:9' } });
  assert.equal(joined.code, 0, joined.stderr);
  assert.equal(joined.json.clone, 'cloned');
  assert.equal(joined.json.core, storedCore(m.env));
  assert.ok(joined.json.agents.results.some(item => item.kind === 'skill' && item.action === 'installed'));
  assert.ok(Array.isArray(joined.json.repos.recorded) && Array.isArray(joined.json.repos.missing), JSON.stringify(joined.json.repos));
  const add = (await m.calls()).find(call => call.args.includes('add'));
  assert.deepEqual(add.args.slice(add.args.indexOf('--') + 1, add.args.indexOf('--') + 4), [storedCore(m.env), 'mcp', '--root']);
});

// spec: agent-installation / Join a workspace pinned to a commit
test('setup --from with the executable keeps the clone of a commit-pinned workspace and fails CORE_UNRELEASED', executableOnly, async t => {
  const m = await machine(t);
  const bare = await source(m, `github:fayedintoyou/context-kit#${'c'.repeat(40)}`);
  const target = join(m.base, 'joined');
  const refused = await m.run(['setup', '--from', bare, target, '--agent', 'claude']);
  assert.equal(refused.code, 1);
  assert.equal(refused.error.code, 'CORE_UNRELEASED', refused.stderr);
  assert.match(refused.error.message, /re-pin/);
  assert.ok(await exists(join(target, 'context-kit.json')), 'the clone is kept');
  assert.equal(await exists(join(m.env.CLAUDE_CONFIG_DIR, 'skills')), false);
  assert.equal(await exists(m.env.XDG_BIN_HOME), false);
});

// The run that found it: a clone one commit behind a source that re-pinned to a release.
// spec: agent-installation / Stale pin behind a released source
test('setup --from with the executable says to update a stale commit-pinned clone it can\'t fast-forward, and fast-forwards it once clean', executableOnly, async t => {
  const m = await machine(t, { agents: ['claude'] });
  const bare = await source(m, `github:fayedintoyou/context-kit#${'c'.repeat(40)}`);
  const target = join(m.base, 'joined');
  assert.equal((await m.run(['setup', '--from', bare, target, '--agent', 'claude'])).error?.code, 'CORE_UNRELEASED');
  const origin = join(m.base, 'origin-workspace');
  const release = `github:fayedintoyou/context-kit#v${VERSION}`;
  await pinTo(origin, release);
  const git = (cwd, ...args) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, env: m.env }).then(result => result.stdout.trim());
  await git(origin, 'commit', '-qam', 'Pin the release');
  await git(origin, 'push', '-q', bare, 'HEAD:main');
  const before = await git(target, 'rev-parse', 'HEAD');
  const readme = join(target, 'hubs/personal/README.md');
  const changed = (await readFile(readme, 'utf8')) + '\nA local note.\n';
  await writeFile(readme, changed);
  const refused = await m.run(['setup', '--from', bare, target, '--agent', 'claude']);
  assert.equal(refused.error?.code, 'CORE_UNRELEASED', refused.stderr);
  assert.match(refused.error.message, /git -C .* pull --ff-only/);
  assert.match(refused.error.message, new RegExp(`pins ${release.replace(/[.#]/g, '\\$&')} on origin/main`));
  assert.doesNotMatch(refused.error.message, /re-pin/);
  assert.deepEqual([refused.error.details.upstreamPin, refused.error.details.update.reason], [release, 'dirty']);
  assert.equal(await git(target, 'rev-parse', 'HEAD'), before);
  assert.equal(await readFile(readme, 'utf8'), changed);
  assert.equal(await exists(join(m.env.CLAUDE_CONFIG_DIR, 'skills')), false);

  await git(target, 'checkout', '--', 'hubs/personal/README.md');
  const joined = await m.run(['setup', '--from', bare, target, '--agent', 'claude'], { extra: { CONTEXT_KIT_RELEASE_URL: 'http://127.0.0.1:9' } });
  assert.equal(joined.code, 0, joined.stderr);
  assert.deepEqual([joined.json.clone, joined.json.update.state, joined.json.update.from, joined.json.update.to],
    ['reused', 'updated', before, await git(origin, 'rev-parse', 'HEAD')]);
  assert.equal(joined.json.core, storedCore(m.env));
  assert.ok(joined.json.agents.results.some(item => item.kind === 'skill' && item.action === 'installed'));

  // A clone that isn't behind, pinning a commit by its own change: the pin is the clone's, not stale.
  const own = `github:fayedintoyou/context-kit#${'d'.repeat(40)}`;
  await pinTo(target, own);
  const mine = await m.run(['setup', '--from', bare, target, '--agent', 'claude']);
  assert.equal(mine.error?.code, 'CORE_UNRELEASED', mine.stderr);
  assert.match(mine.error.message, /this clone's own commits or uncommitted changes pin/);
  assert.doesNotMatch(mine.error.message, /undefined|re-pin/);
  assert.equal(mine.error.details.update.state, 'current');
  await git(target, 'checkout', '--', 'package.json');

  // A detached HEAD at the old commit follows no branch: the source's default branch decides.
  await git(target, 'checkout', '-q', '--detach', before);
  const detached = await m.run(['setup', '--from', bare, target, '--agent', 'claude']);
  assert.equal(detached.error?.code, 'CORE_UNRELEASED', detached.stderr);
  assert.match(detached.error.message, /on its default branch, and the clone may be behind it\. The clone has no branch checked out/);
  assert.match(detached.error.message, /switch main/);
  assert.doesNotMatch(detached.error.message, /undefined|re-pin/);
  assert.equal(await git(target, 'rev-parse', 'HEAD'), before);
});
