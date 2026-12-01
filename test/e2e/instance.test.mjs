import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WINDOWS, environment, fakeCli, npm, searchPath } from './support/platform.mjs';
import { kitHub, nodeOnly } from './support/core.mjs';

const exec = promisify(execFile);
const kit = await realpath(fileURLToPath(new URL('../../', import.meta.url)));

// spec: context-workspaces / Run the core from an instance
test('an initialized workspace runs the core from its own dependencies', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-instance-')));
  // The server goes before its directory: Windows can't delete a directory a process runs in.
  let stop = async () => {};
  t.after(async () => { await stop(); await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const env = environment(process.env, { XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'),
    npm_config_cache: join(base, 'npm-cache'), npm_config_update_notifier: 'false' });
  delete env.CONTEXT_KIT_ROOT;
  const workspace = join(base, 'my-context');

  const init = JSON.parse((await exec(kitHub.file, [...kitHub.args, 'init', workspace, '--kit', `file:${kit}`], { env })).stdout);
  assert.deepEqual(init.core, { spec: `file:${kit}`, pinned: true });
  const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.dependencies, { 'context-kit': `file:${kit}` });
  assert.match(await readFile(join(workspace, '.gitignore'), 'utf8'), /^node_modules\/$/m);

  await npm(['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: workspace, env });
  // Run from elsewhere to prove the scripts, not the caller's directory, select the workspace.
  const listed = JSON.parse((await npm(['run', '-s', '--prefix', workspace, 'hub', '--', 'list'], { cwd: base, env })).stdout);
  assert.equal(listed.root, workspace);
  assert.deepEqual(listed.hubs.map(hub => hub.id), ['personal/main']);
  const skill = JSON.parse((await npm(['run', '-s', 'hub', '--', 'read-skill', 'personal/main', 'kit:independent-review'], { cwd: workspace, env })).stdout);
  assert.match(skill.content, /^---\nname: independent-review/);

  const client = new Client({ name: 'instance-test', version: '0' });
  const transport = new StdioClientTransport({ command: 'npm', args: ['run', '-s', 'mcp'], cwd: workspace, env, stderr: 'pipe' });
  await client.connect(transport);
  // On Windows npm runs the server through cmd, and closing npm leaves them running: the whole tree goes.
  stop = async () => {
    if (WINDOWS) await exec('taskkill', ['/pid', String(transport.pid), '/t', '/f']).catch(() => {});
    await client.close();
  };
  const result = await client.callTool({ name: 'list_hubs', arguments: {} });
  assert.equal(result.structuredContent.root, workspace);
  assert.ok(!(await client.listTools()).tools.some(tool => tool.name === 'capture_note'));
});

test('init pins the core repository, at a commit when the core is a clean checkout', nodeOnly('the executable pins its own release (New workspace pin)'), async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-instance-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const init = JSON.parse((await exec(kitHub.file, [...kitHub.args, 'init', join(base, 'w')])).stdout);
  assert.match(init.core.spec, init.core.pinned ? /^github:fayedintoyou\/context-kit#(?:[0-9a-f]{40}|v\d+\.\d+\.\d+)$/ : /^github:fayedintoyou\/context-kit$/);
  const misuse = await exec(kitHub.file, [...kitHub.args, '--kit', 'x', 'list']).catch(error => error);
  assert.equal(JSON.parse(misuse.stderr).error.code, 'INVALID_INPUT');
});

const version = JSON.parse(await readFile(join(kit, 'package.json'), 'utf8')).version;
const git = (cwd, ...args) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });
const exists = path => lstat(path).then(() => true, () => false);
// A copy of this core's tracked files as they are now, with its dependencies linked in.
async function copyKit(directory) {
  // The archive job moves finished changes before it runs the tests, so a tracked file may be gone.
  const { stdout } = await exec('git', ['ls-files', '-z'], { cwd: kit });
  for (const path of stdout.split('\0').filter(Boolean)) {
    if (!await exists(join(kit, path))) continue;
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await copyFile(join(kit, path), join(directory, path));
  }
  await symlink(join(kit, 'node_modules'), join(directory, 'node_modules'), 'junction');
  return directory;
}

// spec: core-executable / Version under Node
test('version under Node reports the package version and the core directory', nodeOnly('Node itself'), async () => {
  const result = JSON.parse((await exec(process.execPath, [join(kit, 'bin/hub.mjs'), 'version'])).stdout);
  assert.deepEqual(result, { version, runtime: 'node', core: kit });
});

// spec: core-executable / Node init at a release tag
test('a clean checkout of the core at its release tag pins that tag', nodeOnly('Node itself'), async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-instance-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const core = await copyKit(join(base, 'core'));
  await git(core, 'init', '-q');
  await git(core, 'add', '.');
  await git(core, 'commit', '-qm', 'Core');
  await git(core, 'tag', `v${version}`);
  const env = environment(process.env, { XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config') });
  delete env.CONTEXT_KIT_ROOT;
  const init = JSON.parse((await exec(process.execPath, [join(core, 'bin/hub.mjs'), 'init', join(base, 'w')], { env })).stdout);
  assert.deepEqual(init.core, { spec: `github:fayedintoyou/context-kit#v${version}`, pinned: true });
  assert.equal(JSON.parse(await readFile(join(base, 'w/package.json'), 'utf8')).dependencies['context-kit'], `github:fayedintoyou/context-kit#v${version}`);
});

// spec: core-executable / Node setup from an installed release
test('setup from an installed copy pins its release tag when the repository has it', nodeOnly('setup by npm'), async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-instance-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  // The repository, holding the tag, and an installed copy (no .git) that names it.
  const repository = join(base, 'context-kit.git');
  const scratch = join(base, 'scratch');
  await mkdir(scratch);
  await git(scratch, 'init', '-q');
  await git(scratch, 'commit', '-q', '--allow-empty', '-m', 'Release');
  await git(scratch, 'tag', `v${version}`);
  await exec('git', ['clone', '-q', '--bare', scratch, repository]);
  const core = await copyKit(join(base, 'installed'));
  const url = `git+file://${repository.split('\\').join('/')}`;
  const manifest = JSON.parse(await readFile(join(core, 'package.json'), 'utf8'));
  await writeFile(join(core, 'package.json'), JSON.stringify({ ...manifest, repository: url }, null, 2) + '\n');
  // npm installs the pinned core: here, the installed copy itself.
  const bin = join(base, 'bin');
  await mkdir(bin);
  await fakeCli(bin, 'npm', `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(join(base, 'npm.jsonl'))}, JSON.stringify(process.argv.slice(2)) + '\\n');
fs.mkdirSync('node_modules', { recursive: true });
fs.symlinkSync(${JSON.stringify(core)}, 'node_modules/context-kit', 'junction');
`);
  const env = environment(process.env, { HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), XDG_DATA_HOME: join(base, 'data'),
    XDG_CONFIG_HOME: join(base, 'config'), XDG_BIN_HOME: join(base, 'launchers'), PATH: searchPath(bin) });
  delete env.CONTEXT_KIT_ROOT;
  await mkdir(env.HOME);
  const setup = JSON.parse((await exec(process.execPath, [join(core, 'bin/hub.mjs'), 'setup', join(base, 'w'), '--agent', 'claude'], { env })).stdout);
  assert.deepEqual(setup.core, { spec: `${url}#v${version}`, pinned: true });
  assert.equal(JSON.parse(await readFile(join(base, 'w/package.json'), 'utf8')).dependencies['context-kit'], `${url}#v${version}`);
  assert.ok(setup.agents.results.some(item => item.kind === 'skill' && item.action === 'installed'));
});
