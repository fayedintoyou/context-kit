// The single executable (scripts/build-binary.mjs), driven with no Node on PATH. These run
// only with CONTEXT_KIT_TEST_BINARY naming a build; the executable CI job is their evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WINDOWS, basics, fakeCli, posixOnly, systemPath } from './support/platform.mjs';
import { BINARY, executableOnly } from './support/core.mjs';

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
  t.after(() => rm(base, { recursive: true, force: true }));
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
  const server = [BINARY, 'mcp', '--root', workspace, '--no-skill-prompts'];
  const adds = (await m.calls()).filter(call => call.args.includes('add'));
  assert.deepEqual(adds.map(call => [call.agent, call.args.slice(call.args.indexOf('--') + 1)]), [['claude', server], ['codex', server]]);
  const settings = JSON.parse(await readFile(join(m.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  assert.deepEqual(settings.hooks.PreToolUse.map(entry => entry.hooks[0].command), [[BINARY, 'merge-guard', '--root', workspace].map(quote).join(' ')]);
  for (const name of ['post-merge', 'post-rewrite']) {
    const hook = await readFile(join(workspace, '.git', 'hooks', name), 'utf8');
    assert.ok(hook.includes(`${quote(BINARY)} --root ${quote(workspace)} repos sync`), hook);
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
  assert.deepEqual(entries, [one, two].map(root => [BINARY, 'merge-guard', '--root', root].map(quote).join(' ')));
  const removed = await m.run(['--root', one, 'agents', 'uninstall', '--agent', 'claude']);
  assert.ok(removed.json.results.some(item => item.kind === 'guard' && item.action === 'removed'), removed.stdout);
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')).hooks.PreToolUse.map(entry => entry.hooks[0].command), [entries[1]]);
  const status = await m.run(['--root', two, 'agents', 'status']);
  assert.deepEqual(status.json.items.filter(item => item.kind === 'guard').map(item => item.state), ['installed']);
});

// spec: agent-installation / Executable gone
test('once the executable is gone the launcher fails LAUNCHER_BROKEN and the registrations are broken', executableOnly, async t => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-executable-copy-')));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const copy = join(scratch, WINDOWS ? 'context-kit.exe' : 'context-kit');
  await copyFile(BINARY, copy);
  const m = await machine(t, { agents: ['claude'], binary: copy });
  const workspace = await workspaceIn(m);
  assert.equal((await m.run(['--root', workspace, 'agents', 'install', '--agent', 'claude'])).code, 0);
  await rm(copy);
  const launcher = join(m.env.XDG_BIN_HOME, WINDOWS ? 'context-kit.cmd' : 'context-kit');
  const broken = await exec(launcher, ['repos'], { env: m.env, shell: WINDOWS }).catch(error => error);
  assert.notEqual(broken.code, 0);
  const error = JSON.parse(broken.stderr.trim().split('\n').at(-1)).error;
  assert.equal(error.code, 'LAUNCHER_BROKEN');
  assert.ok(error.message.includes(copy), error.message);
  const status = await exec(BINARY, ['--root', workspace, 'agents', 'status'], { env: m.env });
  assert.deepEqual(JSON.parse(status.stdout).items.filter(item => item.kind === 'mcp').map(item => item.state), ['broken']);
});

// The executable saved where the launcher goes is never replaced by it, even with --force:
// that launcher would run itself.
test('agents install refuses to write the launcher over the executable running it', executableOnly, async t => {
  const m = await machine(t);
  await mkdir(m.env.XDG_BIN_HOME, { recursive: true });
  const saved = join(m.env.XDG_BIN_HOME, WINDOWS ? 'context-kit.exe' : 'context-kit');
  await copyFile(BINARY, saved);
  const workspace = join(m.base, 'workspace');
  assert.equal((await m.run(['init', workspace])).code, 0);
  const before = await readFile(saved);
  for (const args of [[], ['--force']]) {
    const result = await exec(saved, ['--root', workspace, 'agents', 'install', '--agent', 'claude', ...args], { env: m.env });
    const launcher = JSON.parse(result.stdout).results.find(item => item.kind === 'launcher' && item.path === saved);
    if (!WINDOWS) assert.deepEqual([launcher.action, launcher.code], ['refused', 'LAUNCHER_IS_CORE'], result.stdout);
  }
  assert.ok((await readFile(saved)).equals(before), 'the executable is unchanged');
});
