import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink, readdir } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { installedCommand, kitHub, kitMcp } from './support/core.mjs';

const exec = promisify(execFile);
const kit = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
const concept = (type, title, description, body) =>
  `---\ntype: ${type}\ntitle: ${title}\ndescription: ${description}\n---\n\n${body}\n`;

// A workspace whose hub has a root index, a subdirectory without one, links of each kind,
// a non-Markdown resource, a reserved log, a stray nonconformant file and a captured note.
async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-nav-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = { ...process.env, XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config') };
  delete env.CONTEXT_KIT_ROOT;
  const workspace = join(base, 'workspace');
  const run = async (...args) => {
    try { return { code: 0, json: JSON.parse((await exec(kitHub.file, [...kitHub.args, ...args], { env })).stdout) }; }
    catch (error) { return { code: error.code, error: JSON.parse(error.stderr).error, stdout: error.stdout }; }
  };
  await run('init', workspace);
  const hub = join(workspace, 'hubs/personal');
  await mkdir(join(hub, 'playbooks'));
  await mkdir(join(hub, 'references'));
  await writeFile(join(hub, 'playbooks/deploy.md'), concept('Playbook', 'Deploy', 'How to ship a release.',
    'See [the guide](/README.md), [rollback](./rollback.md), [the checklist](../references/checklist.txt), [refs](/references/),\n' +
    '[docs](https://example.com/docs), [escape](../../../outside.md), [self](#steps) and ![diagram](/img.png).\n\n' +
    '```\n[not a link](/README.md)\n```\n\n## Steps\n1. Release.'));
  await writeFile(join(hub, 'playbooks/oncall.md'), concept('Playbook', 'On call', 'Who to page.', 'Page the owner.'));
  await writeFile(join(hub, 'references/checklist.txt'), 'checklist');
  await writeFile(join(hub, 'log.md'), '# Log\n\n## 2026-10-17\n* **Creation**: Added playbooks.\n');
  await writeFile(join(hub, 'scratch.md'), 'not a concept\n');
  await exec('sh', ['-c', `printf 'Remember the walrus.\\n' | ${installedCommand('hub').map(word => `"${word}"`).join(' ')} --root "${workspace}" capture personal/main Idea`], { env });
  const cli = (...args) => run('--root', workspace, ...args);
  const mcp = async () => {
    const client = new Client({ name: 'nav-test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: kitMcp.file, args: [...kitMcp.args, '--root', workspace], env, stderr: 'pipe' }));
    t.after(() => client.close());
    return client;
  };
  return { base, workspace, hub, cli, mcp };
}

// spec: progressive-disclosure / Browse with and without an index
// spec: progressive-disclosure / Unknown or escaping directory
test('browse lists concepts progressively', async t => {
  const { base, hub, cli } = await fixture(t);
  const root = await cli('browse', 'personal/main', '--no-inbox');
  assert.equal(root.code, 0, JSON.stringify(root.error));
  assert.match(root.json.index, /^# Personal context/);
  assert.equal(root.json.indexTruncated, false);
  assert.deepEqual(root.json.directories, [
    { id: 'playbooks', concepts: 2, title: null, inbox: false },
    { id: 'references', concepts: 0, title: null, inbox: false }]);
  assert.deepEqual(root.json.concepts, [{ id: 'README', ref: 'personal/main:/README', type: 'Guide', title: 'Personal context',
    description: 'Durable context and preferences for this workspace.', status: 'stable', trust: 'unverified', stale: false,
    freshness: { action: 'read', reason: 'no freshness rule applies' }, curated: true, inbox: false }]);
  assert.deepEqual(root.json.totals, { directories: 2, concepts: 1 });
  assert.equal(root.json.truncated, false);
  assert.ok(root.json.warnings.some(warning => warning.startsWith('scratch.md:')));

  const playbooks = await cli('browse', 'personal/main', 'playbooks');
  assert.equal(playbooks.json.index, null);
  assert.deepEqual(playbooks.json.concepts.map(entry => [entry.id, entry.description, entry.curated]),
    [['playbooks/deploy', 'How to ship a release.', false], ['playbooks/oncall', 'Who to page.', false]]);
  assert.deepEqual(playbooks.json.warnings, []);

  await mkdir(join(base, 'elsewhere'));
  await symlink(join(base, 'elsewhere'), join(hub, 'linked'));
  for (const [path, code] of [['nowhere', 'UNKNOWN_PATH'], ['README.md', 'UNKNOWN_PATH'], ['../..', 'INVALID_PATH'],
    ['.hidden', 'INVALID_PATH'], ['linked', 'PATH_ESCAPE']]) {
    const result = await cli('browse', 'personal/main', path);
    assert.equal(result.error?.code, code, path);
    assert.equal(result.stdout, '');
  }
});

// spec: progressive-disclosure / Page a large directory
test('large directories page in a stable order', async t => {
  const { hub, cli } = await fixture(t);
  await mkdir(join(hub, 'many'));
  const long = 'x'.repeat(400);
  for (let i = 0; i < 205; i++) {
    await writeFile(join(hub, 'many', `c${String(i).padStart(3, '0')}.md`), concept('Fact', `Fact ${i}`, i === 0 ? long : `Fact ${i}.`, 'Body.'));
  }
  const first = await cli('browse', 'personal/main', 'many');
  assert.equal(first.json.concepts.length, 200);
  assert.deepEqual(first.json.totals, { directories: 0, concepts: 205 });
  assert.equal(first.json.truncated, true);
  assert.equal(first.json.concepts[0].description.length, 300);
  const second = await cli('browse', 'personal/main', 'many', '--offset', '200');
  assert.deepEqual(second.json.concepts.map(entry => entry.id), ['many/c200', 'many/c201', 'many/c202', 'many/c203', 'many/c204']);
  assert.equal(second.json.truncated, false);
  assert.equal(second.json.offset, 200);
  assert.equal((await cli('browse', 'personal/main', 'many', '--offset', 'lots')).error.code, 'INVALID_INPUT');
});

// spec: progressive-disclosure / Follow links
// spec: progressive-disclosure / Not a concept
test('read a concept and follow its links', async t => {
  const { cli } = await fixture(t);
  const deploy = await cli('read', 'personal/main', 'playbooks/deploy');
  assert.equal(deploy.code, 0, JSON.stringify(deploy.error));
  assert.equal(deploy.json.okf.type, 'Playbook');
  assert.match(deploy.json.content, /^See \[the guide\]/);
  assert.deepEqual(deploy.json.links.map(({ text, kind, id, path, url }) => ({ text, kind, ...(id ? { id } : {}), ...(path ? { path } : {}), ...(url ? { url } : {}) })), [
    { text: 'the guide', kind: 'concept', id: 'README' },
    { text: 'rollback', kind: 'missing' },
    { text: 'the checklist', kind: 'file', path: 'references/checklist.txt' },
    { text: 'refs', kind: 'directory', id: 'references' },
    { text: 'docs', kind: 'external', url: 'https://example.com/docs' },
    { text: 'escape', kind: 'outside' },
  ]);
  assert.equal(deploy.json.links[0].hub, 'personal/main');
  assert.equal(deploy.json.frontmatter, undefined);
  assert.equal((await cli('read', 'personal/main', 'playbooks/deploy', '--frontmatter')).json.frontmatter.type, 'Playbook');
  const followed = await cli('read', 'personal/main', deploy.json.links[0].id);
  assert.equal(followed.json.okf.title, 'Personal context');

  for (const [id, code] of [['log', 'NOT_A_CONCEPT'], ['index', 'NOT_A_CONCEPT'], ['scratch', 'NOT_A_CONCEPT'],
    ['playbooks/missing', 'UNKNOWN_CONCEPT'], ['../../outside', 'INVALID_PATH'], ['README.md', 'INVALID_INPUT']]) {
    assert.equal((await cli('read', 'personal/main', id)).error?.code, code, id);
  }
});

// spec: progressive-disclosure / Inbox by default
test('a workspace hub\'s inbox notes are listed, readable and found with no inbox option, marked unreviewed, over CLI and MCP', async t => {
  const { cli, mcp } = await fixture(t);
  const client = await mcp();
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent;

  const root = await cli('browse', 'personal/main');
  assert.deepEqual(root.json.directories.find(entry => entry.id === 'inbox'), { id: 'inbox', concepts: 1, title: null, inbox: true, reviewed: false });
  const browsed = await cli('browse', 'personal/main', 'inbox');
  assert.equal(browsed.json.concepts.length, 1);
  const [note] = browsed.json.concepts;
  assert.deepEqual([note.inbox, note.reviewed, note.curated, note.type, note.status], [true, false, false, 'Note', 'draft']);
  const read = await cli('read', 'personal/main', note.id);
  assert.deepEqual([read.json.inbox, read.json.reviewed], [true, false]);
  assert.match(read.json.content, /Remember the walrus\./);
  const found = await cli('search', 'walrus');
  assert.deepEqual(found.json.results.map(({ id, inbox, reviewed }) => ({ id, inbox, reviewed })), [{ id: note.id, inbox: true, reviewed: false }]);

  // Curated concepts carry no reviewed field, in any of the three results.
  const curated = (await cli('browse', 'personal/main', '--no-inbox')).json.concepts[0];
  assert.equal(curated.reviewed, undefined);
  assert.equal((await cli('read', 'personal/main', 'README')).json.reviewed, undefined);
  assert.equal((await cli('search', 'Personal context')).json.results.find(result => !result.inbox).reviewed, undefined);

  // The same results over MCP.
  assert.deepEqual(await call('browse_hub', { id: 'personal/main' }), root.json);
  assert.deepEqual(await call('browse_hub', { id: 'personal/main', path: 'inbox' }), browsed.json);
  assert.deepEqual(await call('read_concept', { id: 'personal/main', concept: note.id }), read.json);
  assert.deepEqual(await call('search_context', { query: 'walrus' }), found.json);
});

// spec: progressive-disclosure / Inbox requested
test('opting out hides the inbox, and requesting it lists, reads and finds its notes', async t => {
  const { cli, mcp } = await fixture(t);
  const client = await mcp();
  const out = await cli('browse', 'personal/main', '--no-inbox');
  assert.ok(!out.json.directories.some(entry => entry.id === 'inbox'));
  assert.equal((await cli('browse', 'personal/main', 'inbox', '--no-inbox')).error.code, 'UNKNOWN_PATH');
  assert.equal((await cli('search', 'walrus', '--no-inbox')).json.results.length, 0);
  const id = (await cli('browse', 'personal/main', 'inbox')).json.concepts[0].id;
  assert.equal((await cli('read', 'personal/main', id, '--no-inbox')).error.code, 'UNKNOWN_CONCEPT');
  // includeInbox false over MCP is the same.
  assert.equal((await client.callTool({ name: 'search_context', arguments: { query: 'walrus', includeInbox: false } })).structuredContent.results.length, 0);
  assert.equal((await client.callTool({ name: 'read_concept', arguments: { id: 'personal/main', concept: id, includeInbox: false } })).isError, true);

  const withInbox = await cli('browse', 'personal/main', 'inbox', '--inbox');
  assert.equal(withInbox.json.concepts.length, 1);
  const [note] = withInbox.json.concepts;
  assert.deepEqual([note.id, note.inbox, note.reviewed, note.curated, note.type, note.status], [id, true, false, false, 'Note', 'draft']);
  const read = await cli('read', 'personal/main', note.id, '--inbox');
  assert.deepEqual([read.json.inbox, read.json.reviewed], [true, false]);
  assert.match(read.json.content, /Remember the walrus\./);
  const rootWithInbox = await cli('browse', 'personal/main', '--inbox');
  assert.deepEqual(rootWithInbox.json.directories.find(entry => entry.id === 'inbox'), { id: 'inbox', concepts: 1, title: null, inbox: true, reviewed: false });
  const found = await cli('search', 'walrus', '--inbox');
  assert.equal(found.json.results[0].id, note.id);
  assert.deepEqual([found.json.results[0].inbox, found.json.results[0].reviewed], [true, false]);
});

// spec: progressive-disclosure / Malformed inbox does not break default reads
test('a stray file or a symlinked inbox is skipped with a warning by default reads and still fails a requested inbox', async t => {
  const { base, workspace, hub, cli, mcp } = await fixture(t);
  const client = await mcp();
  await writeFile(join(hub, 'inbox/.DS_Store'), 'Finder junk');
  for (const [name, args, via] of [['search_context', { query: 'Personal context' }, ['search', 'Personal context']],
    ['browse_hub', { id: 'personal/main' }, ['browse', 'personal/main']], ['get_context', { id: 'personal/main' }, ['context', 'personal/main']]]) {
    const result = await cli(...via);
    assert.equal(result.code, 0, `${via[0]}: ${JSON.stringify(result.error)}`);
    assert.ok(result.json.warnings.some(warning => warning === 'personal/main: inbox skipped: Invalid inbox entry: .DS_Store'), via[0]);
    assert.deepEqual(await client.callTool({ name, arguments: args }).then(call => call.structuredContent), result.json, name);
  }
  const context = await cli('context', 'personal/main');
  assert.deepEqual(context.json.documents.map(document => document.path), ['README.md']);
  assert.deepEqual(context.json.inbox.notes, []);
  assert.ok((await cli('search', 'Personal context')).json.results.some(result => result.id === 'README'));
  assert.ok((await cli('browse', 'personal/main')).json.concepts.some(entry => entry.id === 'README'));
  // Asked for by name, the inbox keeps its hard error, and validate still fails.
  assert.equal((await cli('search', 'walrus', '--inbox')).error.code, 'INVALID_INBOX');
  assert.equal((await cli('context', 'personal/main', '--inbox')).error.code, 'INVALID_INBOX');
  assert.notEqual((await cli('validate')).code, 0);

  // A symlinked inbox is skipped the same way, and capture still refuses it.
  await rm(join(hub, 'inbox'), { recursive: true });
  const outside = join(base, 'outside');
  await mkdir(outside);
  await symlink(outside, join(hub, 'inbox'));
  for (const via of [['search', 'Personal context'], ['browse', 'personal/main'], ['context', 'personal/main']]) {
    const result = await cli(...via);
    assert.equal(result.code, 0, `${via[0]}: ${JSON.stringify(result.error)}`);
    assert.ok(result.json.warnings.some(warning => warning.startsWith('personal/main: inbox skipped:')), via[0]);
  }
  assert.equal((await cli('context', 'personal/main', '--inbox')).error.code, 'PATH_ESCAPE');
  const captured = await exec('sh', ['-c', `printf 'Escape.' | ${installedCommand('hub').map(word => `"${word}"`).join(' ')} --root "${workspace}" capture personal/main Escape`], {}).catch(error => error);
  assert.equal(JSON.parse(captured.stderr).error.code, 'PATH_ESCAPE');
  assert.deepEqual(await readdir(outside), []);
});

// spec: progressive-disclosure / Notes do not crowd out concepts
test('a hub\'s matching inbox notes come after every hub\'s matching concepts within the result limit', async t => {
  const { hub, workspace, cli } = await fixture(t);
  for (let i = 0; i < 60; i++) {
    const name = `${1700000000000 + i}-00000000-0000-4000-8000-${String(i).padStart(12, '0')}.md`;
    await writeFile(join(hub, 'inbox', name), concept('Note', `Egret sighting ${i}`, 'A bird note.', `# Egret ${i}\n\nAn egret stood in the shallows.`));
  }
  // A second workspace hub, sorted after the first, holds one non-curated concept with the word.
  const other = join(workspace, 'hubs/team');
  await mkdir(join(other, 'notes'), { recursive: true });
  await writeFile(join(other, 'hub.json'), JSON.stringify({ version: 1, id: 'team/birds', description: 'Birds.', documents: ['README.md'], skills: [], links: [] }));
  await writeFile(join(other, 'README.md'), concept('Guide', 'Birds', 'Birds.', '# Birds'));
  await writeFile(join(other, 'notes/egret.md'), concept('Note', 'Egret', 'The egret.', 'The egret hunts at dusk.'));
  const found = await cli('search', 'egret');
  assert.equal(found.code, 0, JSON.stringify(found.error));
  assert.equal(found.json.results.length, 50);
  assert.equal(found.json.truncated, true);
  // The concept matches on its title, description and body lines, ahead of every inbox match.
  const firstNote = found.json.results.findIndex(result => result.inbox);
  assert.equal(firstNote, 3);
  assert.ok(found.json.results.slice(0, firstNote).every(result => result.hub === 'team/birds' && result.id === 'notes/egret' && !result.inbox));
  assert.ok(found.json.results.slice(firstNote).every(result => result.hub === 'personal/main' && result.inbox && result.reviewed === false));
  // Requested by name, the same order holds.
  const requested = await cli('search', 'egret', '--inbox');
  assert.deepEqual(requested.json.results.map(result => result.id), found.json.results.map(result => result.id));
});

// spec: progressive-disclosure / Find what browse shows
test('search finds every concept and context names where to browse', async t => {
  const { cli } = await fixture(t);
  const found = await cli('search', 'page the owner');
  assert.equal(found.json.results.length, 1);
  assert.deepEqual([found.json.results[0].id, found.json.results[0].curated, found.json.results[0].inbox], ['playbooks/oncall', false, false]);
  assert.equal(found.json.results[0].okf.type, 'Playbook');
  const context = await cli('context', 'personal/main');
  assert.deepEqual(context.json.browse, { hub: 'personal/main', path: '' });
});

test('browse and read return the same results over CLI and MCP', async t => {
  const { cli, mcp } = await fixture(t);
  const client = await mcp();
  const names = (await client.listTools()).tools.map(tool => tool.name);
  assert.ok(names.includes('browse_hub') && names.includes('read_concept'));
  const viaMcp = (await client.callTool({ name: 'browse_hub', arguments: { id: 'personal/main', path: 'playbooks' } })).structuredContent;
  assert.deepEqual(viaMcp, (await cli('browse', 'personal/main', 'playbooks')).json);
  const readMcp = (await client.callTool({ name: 'read_concept', arguments: { id: 'personal/main', concept: 'playbooks/deploy' } })).structuredContent;
  assert.deepEqual(readMcp, (await cli('read', 'personal/main', 'playbooks/deploy')).json);
  const error = await client.callTool({ name: 'read_concept', arguments: { id: 'personal/main', concept: 'log' } });
  assert.equal(error.isError, true);
  assert.equal(JSON.parse(error.content[0].text).error.code, 'NOT_A_CONCEPT');
});

// A workspace plus local git repositories holding hubs, mounted over file:// on an isolated
// machine (no system or global git config). No network.
async function mountFixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-nav-mounts-')));
  const children = [];
  t.after(async () => {
    for (const child of children) child.kill();
    await exec('chmod', ['-R', 'u+w', base]).catch(() => {}); // Fetched mounts are read-only.
    await rm(base, { recursive: true, force: true });
  });
  const env = { ...process.env, HOME: join(base, 'home'), XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  for (const name of ['CONTEXT_KIT_ROOT', 'CONTEXT_KIT_MCP_TOKEN', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_CONFIG_COUNT']) delete env[name];
  await mkdir(env.HOME);
  const workspace = join(base, 'workspace');
  const run = async (...args) => {
    try { return { code: 0, json: JSON.parse((await exec(kitHub.file, [...kitHub.args, ...args], { env })).stdout) }; }
    catch (error) { return { code: error.code, error: error.stderr ? JSON.parse(error.stderr).error : undefined, output: `${error.stdout}${error.stderr}` }; }
  };
  await run('init', workspace);
  const cli = (...args) => run('--root', workspace, ...args);
  // A git repository with these files (a { symlink } value commits a symlink); returns its file:// URL.
  const repository = async (name, files) => {
    const path = join(base, name);
    for (const [file, content] of Object.entries(files)) {
      await mkdir(join(path, file, '..'), { recursive: true });
      if (content.symlink) await symlink(content.symlink, join(path, file));
      else await writeFile(join(path, file), content);
    }
    for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'first']]) await exec('git', args, { cwd: path, env });
    return `file://${path}`;
  };
  const call = async (client, name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: JSON.parse(result.content[0].text).error } : { json: result.structuredContent };
  };
  const mcp = async () => {
    const client = new Client({ name: 'nav-mounts-test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: kitMcp.file, args: [...kitMcp.args, '--root', workspace], env, stderr: 'pipe' }));
    t.after(() => client.close());
    return (name, args) => call(client, name, args);
  };
  // The remote HTTP server behind a bearer token, and an MCP SDK client for it.
  const http = async () => {
    const token = 'nav-test-token-0123456789abcdef0123456789abcdef';
    const child = spawn(kitMcp.file, [...kitMcp.args, '--root', workspace, '--http', '0'],
      { env: { ...env, CONTEXT_KIT_MCP_TOKEN: token }, cwd: base, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let stderr = '';
    const line = await new Promise((resolve, reject) => {
      child.stderr.on('data', chunk => { stderr += chunk; if (stderr.includes('\n')) resolve(stderr.split('\n')[0]); });
      child.once('exit', () => reject(new Error('server exited: ' + stderr)));
    });
    const client = new Client({ name: 'nav-mounts-http', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(JSON.parse(line).url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    return (name, args) => call(client, name, args);
  };
  return { base, workspace, cli, repository, mcp, http };
}
const hubFiles = (id, extra = {}) => ({
  'hub.json': JSON.stringify({ version: 1, id, description: `${id} hub.`, documents: ['README.md'], skills: [], links: [] }),
  'README.md': concept('Guide', id, `The ${id} hub.`, `# ${id}`), ...extra });
const under = (prefix, files) => Object.fromEntries(Object.entries(files).map(([file, content]) => [`${prefix}/${file}`, content]));
const kinds = links => Object.fromEntries(links.map(({ target, text, ...rest }) => [target, rest]));

// spec: progressive-disclosure / Link into a mount
// spec: progressive-disclosure / Link into an unfetched mount
test('links into a mount resolve there, never past its fetched export, over CLI, MCP and HTTP', async t => {
  const { base, workspace, cli, repository, mcp, http } = await mountFixture(t);
  const source = await repository('shared-context', hubFiles('team/data', {
    'tables/orders.md': concept('Table', 'Orders', 'One row per order.', 'One row per pelican order.'),
    'tables/aliased.md': { symlink: 'orders.md' }, 'tables/hosts.md': { symlink: '/etc/hosts' } }));
  await writeFile(join(base, 'secret.md'), concept('Guide', 'Secret', 'Outside every hub.', 'Do not read.'));
  await writeFile(join(workspace, 'hubs/personal/links.md'), concept('Guide', 'Links', 'Links into a mount.', [
    '[orders](shared:/tables/orders)', '[orders file](shared:/tables/orders.md#columns)', '[absent](shared:/tables/absent)',
    '[other](other:/x)', '[tables](shared:/tables)', '[aliased](shared:/tables/aliased)', '[hosts](shared:/tables/hosts)',
    '[up](shared:/../secret)', '[encoded up](shared:/tables/%2e%2e/%2e%2e/secret)', '[hidden](shared:/.git/config)',
    '[absolute](shared://etc/passwd)', '[file url](file:///etc/hosts)', '[root](/../../secret.md)'].join(',\n')));
  assert.equal((await cli('mounts', 'add', 'shared', source)).code, 0);

  const read = await cli('read', 'personal/main', 'links');
  assert.equal(read.code, 0, JSON.stringify(read.error));
  const missing = { kind: 'missing', mount: 'shared' };
  const orders = { kind: 'concept', hub: 'shared', id: 'tables/orders', ref: 'shared:/tables/orders' };
  assert.deepEqual(kinds(read.json.links), {
    'shared:/tables/orders': orders, 'shared:/tables/orders.md#columns': orders, 'shared:/tables/absent': missing,
    'other:/x': { kind: 'external', url: 'other:/x' }, 'shared:/tables': missing,
    // Symlinks are never exported, so neither target is there to follow.
    'shared:/tables/aliased': missing, 'shared:/tables/hosts': missing,
    'shared:/../secret': { ...missing, reason: 'invalid-id' }, 'shared:/tables/%2e%2e/%2e%2e/secret': { ...missing, reason: 'invalid-id' },
    'shared:/.git/config': { ...missing, reason: 'invalid-id' },
    'shared://etc/passwd': { kind: 'external', url: 'shared://etc/passwd' }, 'file:///etc/hosts': { kind: 'external', url: 'file:///etc/hosts' },
    '/../../secret.md': { kind: 'outside' } });
  assert.doesNotMatch(JSON.stringify(read.json), new RegExp(base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/(?!workspace)'));
  const followed = await cli('read', read.json.links[0].ref);
  assert.equal(followed.code, 0, JSON.stringify(followed.error));
  assert.deepEqual([followed.json.hub, followed.json.id], ['shared', 'tables/orders']);
  assert.match(followed.json.content, /pelican order/);
  // The same over MCP, stdio and HTTP; over HTTP this machine's paths (the root, a file: mount
  // source) are labeled as the serving machine's (remote-access / Serving machine paths).
  const servingMachine = ({ root, mount, ...rest }) => ({ machine: hostname(), servingMachineRoot: root, ...rest,
    ...(mount ? { mount: Object.fromEntries(Object.entries(mount).map(([key, value]) => [key === 'source' && value.startsWith('file:') ? 'servingMachineSource' : key, value])) } : {}) });
  for (const [call, overHttp] of [[await mcp(), false], [await http(), true]]) {
    const [linked, follow] = [await call('read_concept', { id: 'personal/main', concept: 'links' }), await call('read_concept', { concept: read.json.links[0].ref })];
    assert.deepEqual(linked.json, overHttp ? servingMachine(read.json) : read.json);
    assert.deepEqual(follow.json, overHttp ? servingMachine(followed.json) : followed.json);
    if (overHttp) assert.match(follow.json.mount.servingMachineSource, /^file:/);
  }

  // Declared but not fetched (the export is gone): missing with the reason, and the read succeeds.
  await exec('chmod', ['-R', 'u+w', join(workspace, '.state/mounts')]);
  await rm(join(workspace, '.state/mounts/shared'), { recursive: true });
  const unfetched = await cli('read', 'personal/main', 'links');
  assert.equal(unfetched.code, 0, JSON.stringify(unfetched.error));
  assert.deepEqual(kinds(unfetched.json.links)['shared:/tables/orders'], { kind: 'missing', mount: 'shared', reason: 'unfetched' });
  assert.deepEqual(kinds(unfetched.json.links)['other:/x'], { kind: 'external', url: 'other:/x' });
  assert.deepEqual((await (await mcp())('read_concept', { id: 'personal/main', concept: 'links' })).json, unfetched.json);

  // Fetched again, then broken: missing with reason broken.
  assert.equal((await cli('mounts', 'fetch', 'shared')).code, 0);
  const [key] = (await readdir(join(workspace, '.state/mounts/shared'))).filter(name => !name.startsWith('.'));
  await exec('chmod', ['-R', 'u+w', join(workspace, '.state/mounts/shared')]);
  await writeFile(join(workspace, '.state/mounts/shared', key, 'hub.json'), 'not json');
  assert.deepEqual(kinds((await cli('read', 'personal/main', 'links')).json.links)['shared:/tables/orders'], { kind: 'missing', mount: 'shared', reason: 'broken' });

  // A mount named like a workspace hub is not read, and its links never land in that workspace hub.
  await writeFile(join(workspace, '.state/mounts/shared', key, 'hub.json'), hubFiles('team/data')['hub.json']);
  await mkdir(join(workspace, 'hubs/decoy/tables'), { recursive: true });
  for (const [file, content] of Object.entries(hubFiles('shared', { 'tables/orders.md': concept('Table', 'Decoy', 'A decoy.', 'Decoy.') }))) {
    await writeFile(join(workspace, 'hubs/decoy', file), content);
  }
  const shadowed = await cli('read', 'personal/main', 'links');
  assert.equal(shadowed.code, 0, JSON.stringify(shadowed.error));
  assert.deepEqual(kinds(shadowed.json.links)['shared:/tables/orders'], { kind: 'missing', mount: 'shared', reason: 'name-conflict' });
});

// spec: progressive-disclosure / Outside link a mount covers
test('an outside link resolves in another mount of the same source repository that covers it', async t => {
  const { base, workspace, cli, repository, mcp } = await mountFixture(t);
  await writeFile(join(base, 'secret.md'), concept('Guide', 'Secret', 'Outside every repository.', 'Do not read.'));
  const overview = concept('Guide', 'Overview', 'Where things live.', [
    '[deploy](../platform/deploy.md)', '[deploy from root](/../platform/deploy.md)', '[platform](../platform/)',
    '[runbook](../platform/runbook.txt)', '[absent](../platform/absent.md)', '[aliased](../platform/aliased.md)',
    '[hosts](../platform/hosts.md)', '[via link](../plat/deploy.md)', '[prefix](../platformx/deploy.md)',
    '[repo root](../../README.md)', '[beyond](../../../secret.md)', '[far beyond](../../../../../../../../etc/hosts)'].join(',\n'));
  const files = { ...under('hubs/data', hubFiles('team/data', { 'overview.md': overview })),
    ...under('hubs/platform', hubFiles('team/platform', { 'deploy.md': concept('Playbook', 'Deploy', 'How to ship.', 'Ship with the heron script.'),
      'runbook.txt': 'runbook', 'aliased.md': { symlink: 'deploy.md' }, 'hosts.md': { symlink: '/etc/hosts' } })),
    ...under('hubs/platformx', hubFiles('team/platformx', { 'deploy.md': concept('Playbook', 'Other', 'Not this one.', 'No.') })),
    'hubs/plat': { symlink: 'platform' }, ...hubFiles('team/mono') };
  const mono = await repository('mono', files);
  // The same paths in a different repository never cover the first one's links.
  const copy = await repository('copy', files);
  assert.equal((await cli('mounts', 'add', 'data', mono, '--path', 'hubs/data')).code, 0);
  assert.equal((await cli('mounts', 'add', 'look-alike', copy, '--path', 'hubs/platform')).code, 0);

  const outside = { kind: 'outside' };
  const alone = await cli('read', 'data:/overview');
  assert.equal(alone.code, 0, JSON.stringify(alone.error));
  assert.ok(alone.json.links.every(link => link.kind === 'outside'), JSON.stringify(alone.json.links));

  assert.equal((await cli('mounts', 'add', 'platform', mono, '--path', 'hubs/platform')).code, 0);
  const read = await cli('read', 'data:/overview');
  assert.equal(read.code, 0, JSON.stringify(read.error));
  const deploy = { kind: 'concept', hub: 'platform', id: 'deploy', ref: 'platform:/deploy' };
  const missing = { kind: 'missing', hub: 'platform', mount: 'platform' };
  assert.deepEqual(kinds(read.json.links), {
    '../platform/deploy.md': deploy, '/../platform/deploy.md': deploy, '../platform/': { kind: 'directory', hub: 'platform', id: '' },
    '../platform/runbook.txt': { kind: 'file', hub: 'platform', path: 'runbook.txt' }, '../platform/absent.md': missing,
    // Symlinks in the source are not exported; a symlinked directory is not a path into the mount.
    '../platform/aliased.md': missing, '../platform/hosts.md': missing, '../plat/deploy.md': outside,
    '../platformx/deploy.md': outside, '../../README.md': outside, '../../../secret.md': outside,
    '../../../../../../../../etc/hosts': outside });
  const followed = await cli('read', read.json.links[0].ref);
  assert.deepEqual([followed.json.hub, followed.json.id, followed.json.mount.path], ['platform', 'deploy', 'hubs/platform']);
  assert.match(followed.json.content, /heron script/);
  const call = await mcp();
  assert.deepEqual((await call('read_concept', { concept: 'data:/overview' })).json, read.json);
  assert.deepEqual((await call('read_concept', { concept: 'platform:/deploy' })).json, followed.json);

  // A mount of the repository root covers what no deeper mount does; the deepest one wins.
  assert.equal((await cli('mounts', 'add', 'mono', mono)).code, 0);
  const rooted = kinds((await cli('read', 'data:/overview')).json.links);
  assert.deepEqual(rooted['../platform/deploy.md'], deploy);
  assert.deepEqual(rooted['../platformx/deploy.md'], { kind: 'concept', hub: 'mono', id: 'hubs/platformx/deploy', ref: 'mono:/hubs/platformx/deploy' });
  assert.deepEqual(rooted['../../README.md'], { kind: 'concept', hub: 'mono', id: 'README', ref: 'mono:/README' });
  assert.deepEqual(rooted['../plat/deploy.md'], { kind: 'missing', hub: 'mono', mount: 'mono' });
  assert.deepEqual(rooted['../../../secret.md'], outside);
  // Workspace concepts' links beyond the hub stay outside: only mounted links are resolved in a source.
  await writeFile(join(workspace, 'hubs/personal/up.md'), concept('Guide', 'Up', 'Up.', '[deploy](../../../platform/deploy.md)'));
  assert.deepEqual((await cli('read', 'personal/main', 'up')).json.links.map(link => link.kind), ['outside']);
});

const noteName = (i, stamp = 1700000000000) => `${stamp + i}-00000000-0000-4000-8000-${String(i).padStart(12, '0')}.md`;
const capturedNote = (title, body, by = 'human:mira') => `---\ntype: Note\ntitle: ${title}\nstatus: draft\ngenerated:\n  by: ${by}\n  at: 2026-11-02T08:30:00Z\n---\n\n# ${title}\n\n${body}\n`;

// spec: context-workspaces / Default inbox budget
test('a default context read holds the newest whole notes within 16 KiB and says how to reach the rest', async t => {
  const { hub, cli, mcp } = await fixture(t);
  const inbox = join(hub, 'inbox');
  await rm(inbox, { recursive: true });
  await mkdir(inbox);
  // 20 notes of about 10 KiB each, oldest first, so the newest is the last written.
  for (let i = 0; i < 20; i++) await writeFile(join(inbox, noteName(i)), capturedNote(`Survey ${i}`, `Marker ${i}. ${'Quokka habitat measurements. '.repeat(340)}`));
  const newest = `inbox/${noteName(19)}`;

  const byDefault = await cli('context', 'personal/main');
  assert.equal(byDefault.code, 0, JSON.stringify(byDefault.error));
  const block = byDefault.json.inbox;
  assert.equal(block.status, 'unreviewed');
  assert.equal(block.total, 20);
  assert.equal(block.truncated, true);
  assert.deepEqual(block.next, { tool: 'browse_hub', hub: 'personal/main', path: 'inbox' });
  assert.deepEqual(block.notes.map(note => note.path), [newest]);
  assert.deepEqual([block.notes[0].generatedBy, block.notes[0].capturedAt], ['human:mira', '2026-11-02T08:30:00Z']);
  assert.match(block.notes[0].content, /Marker 19\./);
  assert.ok(block.notes.reduce((sum, note) => sum + Buffer.byteLength(note.content), 0) <= 16 * 1024);
  // Whole notes only: the second note would make 20 KiB, so it is left out and none is cut.
  assert.equal(block.notes[0].content, await readFile(join(inbox, noteName(19)), 'utf8'));
  // The rest is reachable through the named tool.
  const browsed = await cli('browse', block.next.hub, block.next.path);
  assert.equal(browsed.json.concepts.length, 20);

  const requested = await cli('context', 'personal/main', '--inbox');
  const { notes } = requested.json.inbox;
  assert.ok(notes.length > block.notes.length, `${notes.length} notes`);
  assert.ok(notes.length <= 20);
  assert.equal(notes[0].path, newest);
  assert.deepEqual([notes[0].generatedBy, notes[0].capturedAt], ['human:mira', '2026-11-02T08:30:00Z']);
  assert.equal(requested.json.inbox.total, 20);
  assert.equal(requested.json.inbox.next, undefined);
  // Still bounded by the 128 KiB output limit, not by 20 notes.
  assert.ok(notes.length < 20);
  assert.ok(notes.reduce((sum, note) => sum + Buffer.byteLength(note.content), 0) <= 128 * 1024);
  const client = await mcp();
  assert.deepEqual((await client.callTool({ name: 'get_context', arguments: { id: 'personal/main' } })).structuredContent, byDefault.json);

  // At most 20 notes however small: 25 newer short notes leave the 20 newest, and a next.
  for (let i = 0; i < 25; i++) await writeFile(join(inbox, noteName(i, 1800000000000)), capturedNote(`Tick ${i}`, `Short ${i}.`));
  const crowded = (await cli('context', 'personal/main')).json.inbox;
  assert.equal(crowded.notes.length, 20);
  assert.equal(crowded.total, 45);
  assert.equal(crowded.truncated, true);
  assert.equal(crowded.next.path, 'inbox');
  assert.equal(crowded.notes[0].path, `inbox/${noteName(24, 1800000000000)}`);
});

// spec: progressive-disclosure / Mounted inbox stays opt-in
// spec: context-workspaces / Explicit inbox request unchanged
test('a mounted hub\'s inbox notes appear only when requested, and an explicit request is unchanged', async t => {
  const { cli, repository, mcp } = await mountFixture(t);
  const source = await repository('shared-context', hubFiles('team/data', { [`inbox/${noteName(1)}`]: capturedNote('Pelican tally', 'Forty pelicans on the weir.', 'human:ana') }));
  assert.equal((await cli('mounts', 'add', 'shared', source)).code, 0);
  const call = await mcp();
  const ids = results => results.map(result => result.id);
  const noteId = `inbox/${noteName(1).slice(0, -3)}`;

  // No inbox option: the mount's note is not found, not listed, and not in its context.
  assert.deepEqual((await cli('search', 'pelicans')).json.results, []);
  assert.ok(!(await cli('browse', 'shared')).json.directories.some(entry => entry.id === 'inbox'));
  assert.equal((await cli('browse', 'shared', 'inbox')).error.code, 'UNKNOWN_PATH');
  assert.equal((await cli('read', 'shared', noteId)).error.code, 'UNKNOWN_CONCEPT');
  assert.equal((await cli('context', 'shared')).json.inbox, undefined);
  assert.deepEqual((await call('search_context', { query: 'pelicans' })).json.results, []);
  assert.equal((await call('get_context', { id: 'shared' })).json.inbox, undefined);
  // Opted out is the same.
  assert.deepEqual((await cli('search', 'pelicans', '--no-inbox')).json.results, []);

  // Requested: found and listed, marked inbox and unreviewed, and the context has its inbox block.
  const found = await cli('search', 'pelicans', '--inbox');
  assert.deepEqual(found.json.results.map(({ hub, id, inbox, reviewed }) => ({ hub, id, inbox, reviewed })), [{ hub: 'shared', id: noteId, inbox: true, reviewed: false }]);
  const browsed = await cli('browse', 'shared', 'inbox', '--inbox');
  assert.deepEqual(browsed.json.concepts.map(({ id, inbox, reviewed }) => ({ id, inbox, reviewed })), [{ id: noteId, inbox: true, reviewed: false }]);
  const context = await cli('context', 'shared', '--inbox');
  assert.deepEqual(context.json.inbox.notes.map(note => [note.path, note.generatedBy, note.capturedAt]), [[`inbox/${noteName(1)}`, 'human:ana', '2026-11-02T08:30:00Z']]);
  assert.equal(context.json.inbox.status, 'unreviewed');
  assert.equal(context.json.inbox.next, undefined);
  assert.deepEqual(ids((await call('search_context', { query: 'pelicans', includeInbox: true })).json.results), [noteId]);
  assert.deepEqual((await call('get_context', { id: 'shared', includeInbox: true })).json, context.json);
  // The workspace's own hub is unaffected by the mount either way.
  assert.ok((await cli('search', 'Personal context')).json.results.every(result => result.hub === 'personal/main'));
});
