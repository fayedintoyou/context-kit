import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WINDOWS, basics, fileUrl, posixOnly, searchPath } from './support/platform.mjs';
import { BINARY, kit, kitHub, kitMcp, nodeOnly } from './support/core.mjs';

const exec = promisify(execFile);
const SYSTEM = { darwin: 'macos', win32: 'windows' }[process.platform] ?? 'linux';
const exists = path => lstat(path).then(() => true, () => false);
const read = path => readFile(path, 'utf8');
const token = 'guidance-test-token-0123456789abcdef0123456789';

// An isolated machine and workspace. Pieces are written as { name: [front matter lines, body] }.
async function fixture(t, pieces = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-guidance-')));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const home = join(base, 'home');
  await mkdir(home);
  const env = { ...basics, HOME: home, USERPROFILE: home, XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'), PATH: searchPath(),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const workspace = join(base, 'workspace');
  const runIn = (root, extra = {}) => async (...args) => {
    try { return { code: 0, json: JSON.parse((await exec(kitHub.file, [...kitHub.args, ...(root ? ['--root', root] : []), ...args], { env: { ...env, ...extra }, cwd: base })).stdout) }; }
    catch (error) { return { code: error.code, error: JSON.parse(error.stderr).error }; }
  };
  await runIn()('init', workspace);
  const run = runIn(workspace);
  const piece = async (name, front, body, root = workspace) => {
    await mkdir(join(root, 'guidance'), { recursive: true });
    await writeFile(join(root, 'guidance', `${name}.md`), `${front.length ? `---\n${front.join('\n')}\n---\n\n` : ''}${body}\n`);
  };
  for (const [name, [front, body]] of Object.entries(pieces)) await piece(name, front, body);
  const files = { claude: join(home, '.claude/rules/context-kit-guidance.md'), codex: join(home, '.codex/AGENTS.md'),
    antigravity: join(home, '.gemini/config/rules/context-kit-guidance.md') };
  const install = async () => { const result = await run('agents', 'install', '--agent', 'claude'); assert.equal(result.code, 0, JSON.stringify(result.error)); };
  const guide = async (...args) => {
    const result = await run('agents', 'guidance', ...args);
    assert.equal(result.code, 0, JSON.stringify(result.error));
    return Object.fromEntries(result.json.results.map(item => [item.agent, item]));
  };
  const status = async () => Object.fromEntries((await run('agents', 'status')).json.items.filter(item => item.kind === 'guidance').map(item => [item.agent, item.state]));
  return { base, home, env, workspace, run, runIn, piece, files, install, guide, status };
}
const outcome = result => [result.action, result.code];
// Runs the CLI under Node with a preload that interferes with its file operations.
async function preloaded(machine, source, args) {
  const preload = join(machine.base, 'preload.mjs');
  await writeFile(preload, `import fs from 'node:fs/promises';\nimport { syncBuiltinESMExports } from 'node:module';\n${source}\nsyncBuiltinESMExports();\n`);
  return exec(process.execPath, ['--import', fileUrl(preload), join(kit, 'bin/hub.mjs'), '--root', machine.workspace, ...args], { env: machine.env })
    .then(({ stdout }) => JSON.parse(stdout), error => ({ killed: error.signal ?? (error.code === 137 ? 'SIGKILL' : error.code) }));
}

const ONE = { '10-all': [[], 'Write plainly.'] };
const THREE = { '10-all': [[], 'Write plainly.'], '20-codex': [['tools: [codex]', 'systems: [macos]'], 'Test by file.'], '30-chat': [['tools: [chat]'], 'No shell here.'] };

// spec: tool-guidance / Two tools, two texts
test('each tool and system gets the pieces naming it, in file-name order, and chat only its own', async t => {
  const { workspace, run } = await fixture(t, THREE);
  // As a Windows editor saves it: a byte-order mark and CRLF.
  const codex = join(workspace, 'guidance/20-codex.md');
  await writeFile(codex, `﻿${(await read(codex)).replaceAll('\n', '\r\n')}`);
  const text = async (...args) => (await run('guidance', ...args)).json.text;
  assert.equal(await text('--tool', 'codex', '--system', 'macos'), 'Write plainly.\n\nTest by file.\n');
  assert.equal(await text('--tool', 'codex', '--system', 'linux'), 'Write plainly.\n');
  assert.equal(await text('--tool', 'claude', '--system', 'macos'), 'Write plainly.\n');
  assert.equal(await text('--tool', 'chat', '--system', 'windows'), 'No shell here.\n');
  assert.equal(await text(), 'Write plainly.\n');
  assert.equal((await run('guidance', '--tool', 'vim')).error.code, 'INVALID_INPUT');
  assert.equal((await run('validate')).code, 0);
});

// spec: tool-guidance / Pieces that can't be used
test('validate and guidance refuse a piece that cannot be used, naming it or the tool', async t => {
  const { base, home, workspace, run, runIn, piece } = await fixture(t);
  const refused = async (code, pattern, args = ['guidance', '--tool', 'codex']) => {
    for (const command of [['validate'], args]) {
      const { error } = await run(...command);
      assert.equal(error?.code, code, `${command.join(' ')}: ${pattern}`);
      assert.match(error.message, pattern);
    }
    await rm(join(workspace, 'guidance'), { recursive: true });
  };
  for (const [front, pattern] of [[['tools: [vim]'], /bad\.md: tools/], [['systems: [amiga]'], /bad\.md: systems/], [['tools: codex'], /bad\.md: tools/],
    [['only: codex'], /bad\.md: unknown fields only/], [['tools: ['], /bad\.md: invalid YAML/]]) {
    await piece('bad', front, 'x');
    await refused('INVALID_GUIDANCE', pattern);
  }
  await piece('long', ['tools: [codex]'], 'x'.repeat(12001));
  await refused('GUIDANCE_TOO_LARGE', /for codex on \w+ is 12001 characters/);
  const spelled = [`${workspace}/hubs`, workspace.replaceAll('/', '\\'), `${home}.`, `[here](${fileUrl(workspace).replaceAll('-', '%2D')})`];
  if (workspace.startsWith('/private/var/')) spelled.push(workspace.slice('/private'.length));
  for (const path of spelled) {
    await piece('phone', ['tools: [chat]'], `Read ${path}`);
    await refused('INVALID_GUIDANCE', /phone\.md: a chat piece/, ['guidance', '--tool', 'chat']);
  }
  // A workspace whose own name holds %20, as it is and as a link.
  const odd = join(base, 'my%20 notes');
  assert.equal((await runIn()('init', odd)).code, 0);
  for (const path of [odd, fileUrl(odd), odd.replaceAll(' ', '\\ ')]) {
    await piece('phone', ['tools: [chat]'], `Read ${path}/hubs`, odd);
    assert.equal((await runIn(odd)('validate')).error?.code, 'INVALID_GUIDANCE', path);
  }
  // Another directory that merely starts the same is not this one.
  await piece('phone', ['tools: [chat]'], `Read ${home}-old and ~/context/hubs.`);
  assert.equal((await run('validate')).code, 0);
  if (WINDOWS) return;
  await writeFile(join(base, 'elsewhere.md'), 'Not a piece.\n');
  await symlink(join(base, 'elsewhere.md'), join(workspace, 'guidance/linked.md'));
  await refused('INVALID_GUIDANCE', /linked\.md: a piece can't be a symbolic link/);
  await symlink(base, join(workspace, 'guidance'));
  await refused('INVALID_GUIDANCE', /guidance is a symbolic link/);
});

// spec: tool-guidance / Each tool its own file
test('turning guidance on writes each tool its own file where it reads instructions', async t => {
  const { home, env, files, run, runIn, workspace, install, guide } = await fixture(t, { ...THREE,
    '20-codex': [['tools: [codex]'], 'Test by file.'], '40-ag': [['tools: [antigravity]'], 'Ask first.'] });
  await install();
  const results = await guide('--agent', 'claude,codex,antigravity,cursor');
  assert.deepEqual(Object.values(results).map(item => [item.agent, item.action]), [['claude', 'installed'], ['codex', 'installed'], ['antigravity', 'installed'], ['cursor', 'unsupported']]);
  assert.match(results.cursor.reason, /get_guidance/);
  assert.equal(await read(files.claude), 'Write plainly.\n');
  assert.equal(await read(files.codex), 'Write plainly.\n\nTest by file.\n');
  assert.equal(await read(files.antigravity), '---\ntrigger: always_on\n---\n\nWrite plainly.\n\nAsk first.\n');
  assert.equal(await exists(join(home, '.cursor')), false);
  // Moved tool directories: the old file goes, the new one is written; Codex's override is named.
  const moved = { CLAUDE_CONFIG_DIR: join(home, 'claude2'), CODEX_HOME: join(home, 'codex2') };
  await mkdir(moved.CODEX_HOME);
  await writeFile(join(moved.CODEX_HOME, 'AGENTS.override.md'), 'mine\n');
  const again = (await runIn(workspace, moved)('agents', 'guidance')).json.results;
  assert.deepEqual(again.map(item => [item.agent, item.action]), [['claude', 'removed'], ['claude', 'installed'], ['codex', 'removed'], ['codex', 'installed']]);
  assert.match(again.at(-1).warning, /AGENTS\.override\.md holds text/);
  assert.equal(await read(join(moved.CODEX_HOME, 'AGENTS.md')), 'Write plainly.\n\nTest by file.\n');
  assert.equal(await exists(files.codex), false);
  assert.equal((await run('agents', 'guidance', '--scope', 'project')).error.code, 'INVALID_INPUT');
  assert.equal((await run('agents', 'install', '--off')).error.code, 'INVALID_INPUT');
  // With no HOME, as PowerShell runs it, the profile directory is home.
  if (WINDOWS) { delete env.HOME; assert.equal((await guide('--agent', 'antigravity')).antigravity.action, 'unchanged'); }
});

// spec: tool-guidance / Someone else's file
test('a file Context Kit did not write is left alone, whatever it holds, even with --force', async t => {
  const machine = await fixture(t, THREE);
  const { base, files, run, install, guide } = machine;
  await install();
  await mkdir(dirname(files.codex), { recursive: true });
  if (!BINARY) {
    // A file that appears between the check and the write is not written over.
    const appearing = `const real = fs.writeFile;
fs.writeFile = async (path, ...rest) => {
  if (String(path).includes('.AGENTS.md.context-kit-')) await real(${JSON.stringify(files.codex)}, 'just now\\n');
  return real(path, ...rest);
};`;
    assert.deepEqual(outcome((await preloaded(machine, appearing, ['agents', 'guidance', '--agent', 'codex'])).results[0]), ['conflict', 'GUIDANCE_FOREIGN']);
    assert.equal(await read(files.codex), 'just now\n');
    await rm(files.codex);
  }
  const conflict = async (flags = []) => {
    const { codex } = await guide('--agent', 'codex', ...flags);
    assert.deepEqual(outcome(codex), ['conflict', 'GUIDANCE_FOREIGN']);
    assert.match(codex.reason, /piece in guidance\/, remove the file, then run agents guidance again/);
  };
  const untouched = async content => {
    await guide('--off');
    await run('agents', 'uninstall', '--force');
    assert.equal(await read(files.codex), content);
    await install();
  };
  const same = (await run('guidance', '--tool', 'codex')).json.text;
  for (const content of ['my own notes\n', same]) {
    await writeFile(files.codex, content);
    await conflict();
    await conflict(['--force']);
    await untouched(content);
  }
  // Ours, then another file with the very same text put in its place.
  await rm(files.codex);
  await guide('--agent', 'codex');
  await writeFile(`${files.codex}.new`, same);
  await rename(`${files.codex}.new`, files.codex);
  await conflict(['--force']);
  assert.equal((await run('agents', 'status')).json.items.find(item => item.agent === 'codex' && item.kind === 'guidance').state, 'conflict');
  await untouched(same);
  if (WINDOWS) return;
  const elsewhere = join(base, 'dotfiles');
  await mkdir(elsewhere);
  await writeFile(join(elsewhere, 'AGENTS.md'), same);
  await rm(files.codex);
  await symlink(join(elsewhere, 'AGENTS.md'), files.codex);
  await conflict(['--force']);
  assert.ok((await lstat(files.codex)).isSymbolicLink());
  // A directory on the way that is a link is never written through.
  await rm(dirname(files.codex), { recursive: true });
  await rm(join(elsewhere, 'AGENTS.md'));
  await symlink(elsewhere, dirname(files.codex));
  assert.deepEqual(outcome((await guide('--agent', 'codex')).codex), ['refused', 'SYMLINKED_PATH']);
  assert.deepEqual(await readdir(elsewhere), []);
});

// spec: tool-guidance / Edited since
test('an edited file is kept, and --force saves it beside itself first', nodeOnly('a Node preload edits during a write'), async t => {
  const machine = await fixture(t, ONE);
  const { files, run, piece, install, guide } = machine;
  await install();
  await guide('--agent', 'codex');
  const copies = async () => Promise.all((await readdir(dirname(files.codex))).filter(name => name.startsWith('AGENTS.md.context-kit-kept-')).sort()
    .map(name => read(join(dirname(files.codex), name))));
  await writeFile(files.codex, 'edited by hand\n');
  await piece('10-all', [], 'Write briefly.');
  assert.deepEqual(outcome((await run('repos', 'sync')).json.results.find(item => item.kind === 'guidance')), ['edited', 'GUIDANCE_EDITED']);
  assert.deepEqual(outcome((await guide('--agent', 'codex')).codex), ['edited', 'GUIDANCE_EDITED']);
  assert.equal(await read(files.codex), 'edited by hand\n');
  assert.equal((await guide('--agent', 'codex', '--force')).codex.action, 'updated');
  assert.equal(await read(files.codex), 'Write briefly.\n');
  assert.deepEqual(await copies(), ['edited by hand\n']);
  await writeFile(files.codex, 'again\n');
  assert.deepEqual(outcome((await guide('--agent', 'codex', '--off')).codex), ['kept', 'GUIDANCE_EDITED']);
  assert.equal((await run('repos', 'sync')).json.results.some(item => item.kind === 'guidance'), false, 'off is not rewritten');
  assert.equal((await guide('--agent', 'codex', '--off', '--force')).codex.action, 'removed');
  assert.equal(await exists(files.codex), false);
  assert.deepEqual(await copies(), ['edited by hand\n', 'again\n']);
  // An edit made between the check and the swap, or the check and the delete, is kept too.
  await guide('--agent', 'codex');
  await piece('10-all', [], 'Write more.');
  const during = (call, when) => `const real = fs.${call};
let done = false;
fs.${call} = async (path, ...rest) => {
  const result = await real(path, ...rest);
  if (!done && ${when}) { done = true; await fs.appendFile(${JSON.stringify(files.codex)}, 'late\\n'); }
  return result;
};`;
  const swapped = await preloaded(machine, during('writeFile', `String(path).includes('.AGENTS.md.context-kit-')`), ['agents', 'guidance', '--agent', 'codex']);
  assert.deepEqual(outcome(swapped.results[0]), ['edited', 'GUIDANCE_EDITED']);
  assert.equal(await read(files.codex), 'Write briefly.\nlate\n');
  await guide('--agent', 'codex', '--force');
  const removed = await preloaded(machine, during('readFile', `rest.length === 0 && String(path).endsWith('AGENTS.md')`), ['agents', 'guidance', '--agent', 'codex', '--off']);
  assert.deepEqual(outcome(removed.results[0]), ['kept', 'GUIDANCE_EDITED']);
  assert.equal(await read(files.codex), 'Write more.\nlate\n');
  // And one that lands after the last check, as the file is being moved.
  const last = `const real = fs.rename;
fs.rename = async (from, to) => { if ([from, to].some(path => String(path).endsWith(${JSON.stringify(sep)} + 'AGENTS.md'))) { fs.rename = real; await fs.appendFile(${JSON.stringify(files.codex)}, 'last\\n'); } return real(from, to); };`;
  await guide('--agent', 'codex', '--force');
  await piece('10-all', [], 'Write less.');
  for (const [args, action, body] of [[[], 'edited', 'Write more.'], [['--off'], 'kept', 'Write less.']]) {
    const late = await preloaded(machine, last, ['agents', 'guidance', '--agent', 'codex', ...args]);
    assert.deepEqual(outcome(late.results[0]), [action, 'GUIDANCE_EDITED']);
    assert.equal(await read(files.codex), `${body}\nlast\n`);
    await guide('--agent', 'codex', '--force');
  }
  assert.deepEqual((await readdir(dirname(files.codex))).filter(name => !name.includes('-kept-')), ['AGENTS.md']);
  // An edit that can't be put back is named, not deleted. The next run puts it back where the path
  // is free, and beside the file where something newer is.
  const stuck = `const { rename, link } = fs;
const refuse = () => { throw Object.assign(new Error('refused'), { code: 'EACCES' }); };
let late = false;
fs.rename = async (from, to) => {
  if (late) return String(to).endsWith(${JSON.stringify(sep)} + 'AGENTS.md') ? refuse() : rename(from, to);
  if ([from, to].some(path => String(path).endsWith(${JSON.stringify(sep)} + 'AGENTS.md'))) { late = true; await fs.appendFile(${JSON.stringify(files.codex)}, 'stuck\\n'); }
  return rename(from, to);
};
fs.link = async (from, to) => late ? refuse() : link(from, to);`;
  await piece('10-all', [], 'Write once.');
  for (const [args, action, body] of [[[], 'failed', 'Write less.'], [['--off'], 'kept', 'Write once.']]) {
    const [result] = (await preloaded(machine, stuck, ['agents', 'guidance', '--agent', 'codex', ...args])).results;
    assert.equal(result.action, action);
    const aside = (await readdir(dirname(files.codex))).find(name => name.startsWith('.AGENTS.md.context-kit-'));
    assert.ok(result.reason.includes(aside), result.reason);
    assert.equal(await read(join(dirname(files.codex), aside)), `${body}\nstuck\n`);
    if (action === 'failed') await writeFile(files.codex, 'newer\n');
    const { results } = (await run('agents', 'guidance', '--agent', 'codex')).json;
    if (action === 'failed') {
      assert.equal(results[0].action, 'recovered');
      assert.equal(await read(results[0].kept), `${body}\nstuck\n`);
      assert.equal(await read(files.codex), 'newer\n', 'what is in place is never replaced');
      await rm(files.codex);
      await guide('--agent', 'codex');
      continue;
    }
    assert.deepEqual(outcome(results[0]), ['edited', 'GUIDANCE_EDITED']);
    assert.equal(await read(files.codex), `${body}\nstuck\n`);
    await guide('--agent', 'codex', '--force');
  }
  assert.deepEqual((await readdir(dirname(files.codex))).filter(name => !name.includes('-kept-')), ['AGENTS.md']);
  // While the edit can't be recovered (a linked directory, a refused write) the record waits, and off stays off.
  await piece('10-all', [], 'Write twice.');
  assert.equal((await preloaded(machine, stuck, ['agents', 'guidance', '--agent', 'codex'])).results[0].action, 'failed');
  const codex = dirname(files.codex);
  if (!WINDOWS) {
    await rename(codex, `${codex}-real`);
    await symlink(`${codex}-real`, codex);
    assert.deepEqual(outcome((await guide('--agent', 'codex')).codex), ['failed', 'SYMLINKED_PATH']);
    await rm(codex);
    await rename(`${codex}-real`, codex);
  }
  const refused = `fs.link = async () => { throw Object.assign(new Error('refused'), { code: 'EACCES' }); };`;
  assert.deepEqual(outcome((await preloaded(machine, refused, ['agents', 'guidance', '--agent', 'codex', '--off'])).results[0]), ['kept', 'NOT_WRITABLE']);
  await piece('10-all', [], 'Write thrice.');
  const [recovered, ...rest] = (await run('repos', 'sync')).json.results.filter(item => item.kind === 'guidance');
  assert.equal(await read(recovered.kept), 'Write once.\nstuck\n');
  assert.deepEqual(rest, []);
  assert.equal(await read(files.codex), 'Write twice.\n');
  assert.equal((await guide('--agent', 'codex', '--off')).codex.action, 'removed');
});

// spec: tool-guidance / Interrupted write
test('a write killed after the swap is completed by the next run', nodeOnly('a Node preload kills the write'), async t => {
  const machine = await fixture(t, ONE);
  const { files, piece, install, guide, status } = machine;
  await install();
  const kill = call => `const real = fs.${call};
fs.${call} = async (from, to) => { await real(from, to); if (String(to).endsWith('AGENTS.md')) process.platform === 'win32' ? process.reallyExit(137) : process.kill(process.pid, 'SIGKILL'); };`;
  // A new file is linked into place, a replacement renamed over the old one.
  for (const [call, body] of [['link', 'Write plainly.'], ['rename', 'Write briefly.']]) {
    await piece('10-all', [], body);
    assert.equal((await preloaded(machine, kill(call), ['agents', 'guidance', '--agent', 'codex'])).killed, 'SIGKILL');
    assert.equal((await status()).codex, 'pending');
    assert.equal((await guide('--agent', 'codex')).codex.action, 'unchanged');
    assert.equal(await read(files.codex), `${body}\n`);
    assert.deepEqual(await readdir(dirname(files.codex)), ['AGENTS.md']);
    assert.equal((await status()).codex, 'installed');
  }
  // Killed just after a removal: off stays off.
  const gone = `const real = fs.rm;
fs.rm = async (path, ...rest) => { await real(path, ...rest); if (String(path).includes('-removing-')) process.platform === 'win32' ? process.reallyExit(137) : process.kill(process.pid, 'SIGKILL'); };`;
  assert.equal((await preloaded(machine, gone, ['agents', 'guidance', '--agent', 'codex', '--off'])).killed, 'SIGKILL');
  assert.equal((await machine.run('repos', 'sync')).code, 0);
  assert.equal(await exists(files.codex), false);
  await guide('--agent', 'codex');
  // Killed with the old file under a second name, or moved aside: the next run leaves only the file.
  const stop = `process.platform === 'win32' ? process.reallyExit(137) : process.kill(process.pid, 'SIGKILL')`;
  const linked = `const real = fs.link; fs.link = async (from, to) => { await real(from, to); if (String(to).endsWith('-old')) ${stop}; };`;
  const aside = `const real = fs.rename; fs.rename = async (from, to) => { await real(from, to); if (String(to).includes('-removing-')) ${stop}; };`;
  await piece('10-all', [], 'Write once.');
  for (const [source, args] of [[linked, []], [aside, ['--off']]]) {
    assert.equal((await preloaded(machine, source, ['agents', 'guidance', '--agent', 'codex', ...args])).killed, 'SIGKILL');
    assert.equal((await readdir(dirname(files.codex))).some(name => name.startsWith('.AGENTS.md.context-kit-')), true);
    await guide('--agent', 'codex');
    assert.equal(await read(files.codex), 'Write once.\n');
    assert.deepEqual(await readdir(dirname(files.codex)), ['AGENTS.md']);
  }
  // The global rule shares this: opted out or uninstalled, a plain install doesn't bring it back.
  const rule = join(machine.home, '.claude/rules/context-kit.md');
  for (const args of [['install', '--agent', 'claude', '--no-global-rule'], ['uninstall', '--agent', 'claude']]) {
    assert.equal((await machine.run('agents', 'install', '--agent', 'claude', '--global-rule')).code, 0);
    assert.equal(await exists(rule), true);
    assert.equal((await preloaded(machine, gone, ['agents', ...args])).killed, 'SIGKILL');
    await install();
    assert.equal(await exists(rule), false, args.join(' '));
  }
  // Uninstall keeps an edited rule, and off: once the person removes it, it stays gone.
  await machine.run('agents', 'install', '--agent', 'claude', '--global-rule');
  await appendFile(rule, 'mine\n');
  assert.equal((await machine.run('agents', 'uninstall', '--agent', 'claude')).json.results.find(item => item.kind === 'rule').action, 'kept');
  await rm(rule);
  await install();
  assert.equal(await exists(rule), false);
  await piece('10-all', [], 'Write briefly.');
  // Killed before the swap: the same text someone else puts there meanwhile is still theirs.
  await guide('--agent', 'codex', '--off');
  const before = `fs.link = async () => process.platform === 'win32' ? process.reallyExit(137) : process.kill(process.pid, 'SIGKILL');`;
  assert.equal((await preloaded(machine, before, ['agents', 'guidance', '--agent', 'codex'])).killed, 'SIGKILL');
  await writeFile(files.codex, 'Write briefly.\n');
  assert.deepEqual(outcome((await guide('--agent', 'codex')).codex), ['conflict', 'GUIDANCE_FOREIGN']);
  assert.deepEqual(await readdir(dirname(files.codex)), ['AGENTS.md']);
  assert.equal((await status()).codex, 'off', 'an equal hash is not ownership: nothing is recorded');
});

// spec: tool-guidance / A second workspace
test('a workspace that does not own the launcher cannot turn guidance on', async t => {
  const { base, files, run, runIn, piece, install, guide } = await fixture(t, ONE);
  const unowned = await run('agents', 'guidance');
  assert.equal(unowned.error.code, 'WORKSPACE_CONFLICT');
  assert.match(unowned.error.message, /agents install/);
  await install();
  const second = join(base, 'second');
  await runIn()('init', second);
  await piece('10-all', [], 'Theirs.', second);
  const refused = await runIn(second)('agents', 'guidance');
  assert.equal(refused.error.code, 'WORKSPACE_CONFLICT');
  assert.match(refused.error.message, /belongs to the workspace at/);
  assert.equal(await exists(files.codex), false);
  assert.equal(await exists(join(second, '.state/guidance.json')), false);
  await guide('--agent', 'codex');
  // A copy of this workspace's records leaves the original's files alone.
  await cp(join(base, 'workspace/.state'), join(second, '.state'), { recursive: true });
  await runIn(second)('agents', 'guidance', '--off');
  await runIn(second)('agents', 'uninstall', '--force');
  assert.equal(await read(files.codex), 'Write plainly.\n');
});

// spec: tool-guidance / A pull changes a piece
test('a pull refreshes the files, and a broken piece leaves them while skills still sync', async t => {
  const { base, env, workspace, files, run, piece, install, guide } = await fixture(t, ONE);
  const git = (cwd, ...args) => exec('git', args, { cwd, env });
  await git(workspace, 'init', '-q', '-b', 'main');
  await git(workspace, 'config', 'core.autocrlf', 'true');
  await git(workspace, 'add', '-A');
  await git(workspace, 'commit', '-qm', 'workspace');
  const remote = join(base, 'remote.git');
  const other = join(base, 'other');
  await git(base, 'clone', '-q', '--bare', workspace, remote);
  await git(base, 'clone', '-q', remote, other);
  await git(workspace, 'remote', 'add', 'origin', remote);
  await git(workspace, 'fetch', '-q', 'origin');
  await git(workspace, 'branch', '-q', '--set-upstream-to', 'origin/main');
  const pulled = async change => {
    await change();
    await git(other, 'add', '-A');
    await git(other, 'commit', '-qm', 'change');
    await git(other, 'push', '-q');
    return (await git(workspace, 'pull', '-q', '--no-rebase')).stderr;
  };
  const synced = async () => {
    const result = await run('repos', 'sync');
    assert.equal(result.code, 0, JSON.stringify(result.error));
    return result.json.results;
  };
  // Never turned on: a sync writes and records nothing.
  assert.equal((await synced()).some(item => item.kind === 'guidance'), false);
  assert.equal(await exists(join(workspace, '.state/guidance.json')), false);
  await install();
  await guide();
  await pulled(() => piece('10-all', [], 'Write briefly.', other));
  assert.equal(await read(files.codex), 'Write briefly.\n');
  assert.equal(await read(files.claude), 'Write briefly.\n');
  assert.match(await pulled(() => piece('20-codex', ['tools: [vim]'], 'x', other)), /guidance was not refreshed.*20-codex\.md/);
  const broken = await synced();
  assert.ok(broken.some(item => item.kind === 'skill' && item.action === 'unchanged'), JSON.stringify(broken));
  assert.deepEqual(broken.filter(item => item.kind === 'guidance').map(outcome), [['failed', 'INVALID_GUIDANCE'], ['failed', 'INVALID_GUIDANCE']]);
  assert.equal(await read(files.codex), 'Write briefly.\n');
  await pulled(() => rm(join(other, 'guidance'), { recursive: true }));
  assert.equal(await exists(files.codex), false);
  assert.equal(await exists(files.claude), false);
  // The tools stay on: pieces that come back are written again.
  await pulled(() => piece('10-all', [], 'Back.', other));
  assert.equal(await read(files.codex), 'Back.\n');
  await writeFile(join(workspace, '.state/guidance.json'), '{');
  const malformed = await synced();
  assert.ok(malformed.some(item => item.kind === 'skill'));
  assert.deepEqual(outcome(malformed.at(-1)), ['failed', 'INVALID_CONFIG']);
});

// spec: tool-guidance / Status and removal
test('status follows each file, and turning off or uninstalling removes it', async t => {
  const { base, env, workspace, files, run, runIn, piece, install, guide, status } = await fixture(t, THREE);
  await install();
  assert.deepEqual(await status(), { claude: 'off', codex: 'off', antigravity: 'off' });
  await guide();
  assert.deepEqual(await status(), { claude: 'installed', codex: 'installed', antigravity: 'off' });
  await piece('10-all', [], 'Write briefly.');
  assert.equal((await status()).codex, 'stale');
  await rm(files.claude);
  assert.equal((await status()).claude, 'missing');
  assert.equal((await guide('--agent', 'codex', '--off')).codex.action, 'removed');
  assert.equal(await exists(files.codex), false);
  assert.equal((await status()).codex, 'off');
  // A moved workspace keeps its files: they are in home, not in it.
  await guide('--agent', 'codex,antigravity');
  const moved = join(base, 'moved');
  await rename(workspace, moved);
  const there = runIn(moved);
  await there('agents', 'install', '--agent', 'claude');
  assert.equal((await there('agents', 'status')).json.items.find(item => item.agent === 'antigravity').state, 'installed');
  await writeFile(files.codex, 'kept\n');
  const partly = await there('agents', 'uninstall');
  assert.deepEqual(partly.json.results.filter(item => item.kind === 'guidance').map(item => [item.agent, item.action]).sort(),
    [['antigravity', 'removed'], ['claude', 'removed'], ['codex', 'kept']]);
  assert.equal(await exists(files.antigravity), false);
  assert.equal(partly.json.results.some(item => item.kind === 'launcher'), false, 'an edited file keeps the hooks and launcher');
  const rest = await there('agents', 'uninstall', '--force');
  assert.ok(rest.json.results.some(item => item.kind === 'launcher' && item.action === 'removed'));
  assert.equal(await exists(files.codex), false);
  await writeFile(join(moved, '.state/guidance.json'), '{"items": [{}]}');
  const unknown = (await there('agents', 'status')).json.items.filter(item => item.kind === 'guidance');
  assert.deepEqual(unknown.map(item => [item.state, item.code]), [['unknown', 'INVALID_CONFIG']]);
  const uninstalled = await there('agents', 'uninstall');
  assert.deepEqual(uninstalled.json.results.filter(item => item.kind === 'guidance').map(outcome), [['kept', 'INVALID_CONFIG']]);
  assert.equal((await there('agents', 'guidance', '--off')).error.code, 'INVALID_CONFIG');
});

// Starts the server over HTTP; `connect(name)` is a client of that declared name.
async function served(t, { workspace, env }) {
  const child = spawn(kitMcp.file, [...kitMcp.args, '--root', workspace, '--http', '0'], { env: { ...env, CONTEXT_KIT_MCP_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => new Promise(done => { child.once('exit', done); child.kill(); }));
  const url = await new Promise((done, fail) => {
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; if (stderr.includes('\n')) done(JSON.parse(stderr.split('\n')[0]).url); });
    child.once('exit', () => fail(new Error(stderr)));
  });
  return async name => {
    const client = new Client({ name, version: '1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    return client;
  };
}
const ask = async (client, name = 'get_guidance', args = {}) => (await client.callTool({ name, arguments: args })).structuredContent
  ?? JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);

// spec: tool-guidance / A remote client
test('over HTTP every client gets the chat text, as the tool and as instructions', async t => {
  const machine = await fixture(t, THREE);
  const connect = await served(t, machine);
  for (const name of ['claude-ai', 'codex-mcp-client']) {
    const client = await connect(name);
    assert.deepEqual(await ask(client), { tool: 'chat', text: 'No shell here.\n' }, name);
    assert.equal(client.getInstructions(), 'No shell here.', name);
    assert.equal((await ask(client, 'get_guidance', { tool: 'codex' })).error.code, 'INVALID_INPUT');
    const tool = (await client.listTools()).tools.find(item => item.name === 'get_guidance');
    assert.deepEqual([Object.keys(tool.inputSchema.properties), tool.annotations.readOnlyHint], [[], true]);
  }
  await machine.piece('40-long', ['tools: [chat]'], '🙂'.repeat(3000));
  const late = await connect('claude-ai');
  assert.equal([...late.getInstructions()].length, 2000);
  assert.ok([...(await ask(late)).text].length > 3000);
});

// spec: tool-guidance / Nothing local leaks
test('over HTTP a broken piece names nothing, and the session still starts', async t => {
  const machine = await fixture(t);
  const { base, workspace, piece, run } = machine;
  const connect = await served(t, machine);
  for (const [name, front, body] of [['secret-local', ['tools: [vim]'], 'local-only-text'], ['secret-chat', ['tools: [chat]'], `see ${workspace}`]]) {
    await piece(name, front, body);
    assert.equal((await run('validate')).code, 1);
    const client = await connect(`${workspace}/../codex-mcp-client`);
    assert.equal(client.getInstructions(), undefined);
    const answers = [await ask(client), await ask(client, 'validate_hubs'), await ask(client, 'get_guidance', { [base]: base }),
      await ask(client, 'help'), await ask(client, 'help', { topic: 'commands' }), await client.listTools()];
    assert.equal(answers[0].error.code, 'GUIDANCE_UNAVAILABLE', name);
    assert.equal(answers[1].valid, true);
    // validate_hubs names the root, labeled as the serving machine's, as every result does.
    delete answers[1].servingMachineRoot;
    // The argument's own name is the client's: everything else holds nothing from this machine.
    const odd = await ask(client, 'get_guidance', { unrelated: true });
    const said = JSON.stringify([...answers.filter((_, index) => index !== 2), odd]);
    for (const hidden of [base, 'secret-', 'local-only-text']) assert.ok(!said.includes(hidden), hidden);
    await rm(join(workspace, 'guidance'), { recursive: true });
  }
  // A configuration that stops other tools says nothing through this one.
  const client = await connect('claude-ai');
  await appendFile(join(workspace, 'context-kit.json'), '{');
  assert.deepEqual(await ask(client), { tool: 'chat', text: '' });
});

// spec: tool-guidance / A local client
test('over stdio the connected client decides the text, read at each call', async t => {
  const { env, workspace, piece } = await fixture(t, { ...THREE, '20-codex': [['tools: [codex]', `systems: [${SYSTEM}]`], 'Test by file.'] });
  const connect = async name => {
    const client = new Client({ name, version: '1.0' });
    await client.connect(new StdioClientTransport({ command: kitMcp.file, args: [...kitMcp.args, '--root', workspace], env, stderr: 'pipe' }));
    t.after(() => client.close());
    return client;
  };
  const [codex, other] = [await connect('codex-mcp-client'), await connect('something-else')];
  assert.deepEqual(await ask(codex), { tool: 'codex', system: SYSTEM, text: 'Write plainly.\n\nTest by file.\n' });
  assert.equal(codex.getInstructions(), undefined);
  assert.deepEqual(await ask(other), { tool: null, system: SYSTEM, text: 'Write plainly.\n' });
  assert.equal((await ask(other, 'get_guidance', { tool: 'chat' })).text, 'No shell here.\n');
  for (const [name, tool] of [['claude-code', 'claude'], ['gemini-cli-mcp-client', 'gemini'], ['antigravity-client', 'antigravity'], ['cursor-vscode', 'cursor'], ['copilot-cli', 'copilot']]) {
    assert.equal((await ask(await connect(name))).tool, tool, name);
  }
  await piece('10-all', [], 'Write briefly.');
  assert.equal((await ask(codex)).text, 'Write briefly.\n\nTest by file.\n');
  await piece('10-all', ['tools: [vim]'], 'x');
  assert.equal((await ask(other, 'validate_hubs')).error.code, 'INVALID_GUIDANCE');
});
