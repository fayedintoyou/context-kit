import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parse as parseYaml } from 'yaml';
import { kitHub, kitMcp } from './support/core.mjs';

const exec = promisify(execFile);
const kit = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
const fixtures = join(kit, 'test/e2e/fixtures/maps');
const golden = await readFile(join(fixtures, 'alerts.mermaid'), 'utf8');
const escapingGolden = await readFile(join(fixtures, 'escaping.mermaid'), 'utf8');
const marker = '<!-- context-kit:diagram:start';
const endMarker = '<!-- context-kit:diagram:end -->';

// A temporary copy of the fictional Pigeon repository (OpenSpec specs and maps/alerts.md),
// or of another fixture repository (lid: entries copied from upstream linked-intent development),
// with an isolated OpenSpec registry, driven through the CLI and an MCP SDK client.
async function fixture(t, name = 'pigeon') {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'context-kit-maps-')));
  // Fetched mounts are read-only exports, so they are made writable before removal.
  t.after(async () => { await exec('chmod', ['-R', 'u+w', base]).catch(() => {}); await rm(base, { recursive: true, force: true }); });
  const env = { ...process.env, XDG_DATA_HOME: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'),
    OPENSPEC_TELEMETRY: '0', DO_NOT_TRACK: '1', OPENSPEC_NO_UPDATE_CHECK: '1' };
  delete env.CONTEXT_KIT_ROOT;
  const root = join(base, name);
  await cp(join(fixtures, name), root, { recursive: true });
  // A git repository, since a declared status's path evidence must be a committed file; commit()
  // commits everything written since.
  const git = (...args) => exec('git', ['-c', 'user.name=Pigeon', '-c', 'user.email=pigeon@example.com', ...args], { cwd: root, env });
  await git('init', '-q');
  const commit = async () => { await git('add', '-A'); await git('commit', '-q', '--allow-empty', '-m', 'fixture'); };
  await commit();
  const cli = async (...args) => {
    const parse = text => (text.trim() ? JSON.parse(text) : undefined);
    try {
      const { stdout } = await exec(kitHub.file, [...kitHub.args, '--root', root, ...args], { env });
      return { code: 0, json: parse(stdout), stdout };
    } catch (error) {
      if (typeof error.code !== 'number') throw error;
      return { code: error.code, json: parse(error.stdout), stdout: error.stdout, error: parse(error.stderr)?.error };
    }
  };
  let client;
  const mcp = async (name, args = {}) => {
    if (!client) {
      client = new Client({ name: 'maps-test', version: '1.0.0' });
      await client.connect(new StdioClientTransport({ command: kitMcp.file, args: [...kitMcp.args, '--root', root], env, stderr: 'pipe' }));
      t.after(() => client.close());
    }
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: JSON.parse(result.content[0].text).error } : result.structuredContent;
  };
  const mapFile = join(root, 'maps/alerts.md');
  const specFile = join(root, 'openspec/specs/alerts/spec.md');
  const original = name === 'pigeon' ? await readFile(mapFile, 'utf8') : undefined;
  // Rewrites the alerts map: edit receives the map file's text and returns the new text.
  const editMap = async edit => writeFile(mapFile, edit(await readFile(mapFile, 'utf8')));
  // Checks over the CLI and MCP, which must report the same; returns the CLI result.
  // at is the evaluation instant, needed for maps over a hub.
  const checkBoth = async (name, at) => {
    const result = await cli('maps', 'check', ...(name === undefined ? [] : [name]), ...(at === undefined ? [] : ['--at', at]));
    assert.deepEqual(await mcp('check_map', { ...(name === undefined ? {} : { map: name }), ...(at === undefined ? {} : { at }) }), result.json ?? { error: result.error });
    return result;
  };
  return { base, root, env, cli, mcp, checkBoth, mapFile, specFile, original, editMap, git, commit };
}

// A map file around a yaml map block.
const mapText = (title, block) => `---\ntype: BehaviorMap\ntitle: ${title}\n---\n\n# ${title}\n\n\`\`\`yaml map\n${block.trim()}\n\`\`\`\n`;
const report = (result, name = 'alerts') => result.json.maps.find(map => map.map === name);
const codes = entries => entries.map(entry => entry.code);
const notPin = entry => !['unpinned', 'stale'].includes(entry.code);
const withoutDiagram = text => text.slice(0, text.indexOf(marker)) + text.slice(text.indexOf(endMarker) + endMarker.length);

// spec: behavior-sources / Unknown source
test('listing behaviors from an unknown source fails naming the supported sources', async t => {
  const { cli, mcp, checkBoth } = await fixture(t);
  const listed = await cli('maps', 'behaviors', '--source', 'jira');
  assert.equal(listed.code, 1);
  assert.equal(listed.error.code, 'INVALID_INPUT');
  assert.match(listed.error.message, /jira.*supported: openspec/);
  assert.deepEqual((await mcp('list_behaviors', { source: 'jira' })).error, listed.error);
});

// spec: behavior-sources / List OpenSpec behaviors
test('OpenSpec behaviors are the canonical requirements and scenarios, not pending deltas', async t => {
  const { root, cli, mcp, checkBoth } = await fixture(t);
  const change = join(root, 'openspec/changes/quiet-hours');
  await mkdir(join(change, 'specs/alerts'), { recursive: true });
  await writeFile(join(change, 'proposal.md'), '# Quiet hours\n\n## Why\nPeople sleep.\n\n## What Changes\n- Quiet hours.\n');
  await writeFile(join(change, 'specs/alerts/spec.md'), '## ADDED Requirements\n\n### Requirement: Quiet hours\nThe app SHALL hold alerts during quiet hours.\n\n' +
    '#### Scenario: Held overnight\n- **WHEN** a teammate posts during quiet hours\n- **THEN** nothing alerts the user until morning\n');
  const listed = await cli('maps', 'behaviors', '--source', 'openspec');
  assert.equal(listed.code, 0, JSON.stringify(listed.error));
  assert.deepEqual(listed.json.source, { kind: 'openspec' });
  assert.deepEqual(listed.json.behaviors.map(({ id, kind, parent }) => [id, kind, parent]), [
    ['alerts / Room post without a mention', 'requirement', undefined],
    ['alerts / Quiet dot for a room post', 'scenario', 'alerts / Room post without a mention'],
    ['alerts / Mention badge', 'requirement', undefined],
    ['alerts / Badge counts mentions', 'scenario', 'alerts / Mention badge'],
    ['alerts / Badge clears when read', 'scenario', 'alerts / Mention badge']]);
  for (const behavior of listed.json.behaviors) {
    assert.match(behavior.fingerprint, /^[0-9a-f]{12}$/);
    assert.equal(behavior.file, 'openspec/specs/alerts/spec.md');
    assert.ok(behavior.title && behavior.text);
  }
  assert.ok(!JSON.stringify(listed.json).includes('Held overnight'));
  assert.deepEqual(await mcp('list_behaviors', { source: 'openspec' }), listed.json);
});

// spec: behavior-sources / Undeclared store
test('OpenSpec behaviors from a store nobody declares or references are refused', async t => {
  const { cli, mcp, checkBoth } = await fixture(t);
  const listed = await cli('maps', 'behaviors', '--source', 'openspec', '--store', 'elsewhere');
  assert.equal(listed.error.code, 'UNKNOWN_STORE');
  assert.match(listed.error.message, /elsewhere/);
  assert.equal((await mcp('list_behaviors', { source: 'openspec', store: 'elsewhere' })).error.code, 'UNKNOWN_STORE');
});

// spec: behavior-sources / Fingerprint follows the text
test('a fingerprint survives line-ending changes and follows edits to the text', async t => {
  const { cli, mcp, specFile } = await fixture(t);
  const fingerprints = async () => {
    const listed = await cli('maps', 'behaviors', '--source', 'openspec');
    assert.deepEqual(await mcp('list_behaviors', { source: 'openspec' }), listed.json);
    return Object.fromEntries(listed.json.behaviors.map(item => [item.id, item.fingerprint]));
  };
  const first = await fingerprints();
  const second = await fingerprints();
  await writeFile(specFile, (await readFile(specFile, 'utf8')).replace(/\n/g, '\r\n'));
  const third = await fingerprints();
  await writeFile(specFile, (await readFile(specFile, 'utf8')).replace('the room shows a badge reading 2', 'the room shows a badge reading two'));
  const fourth = await fingerprints();
  const id = 'alerts / Badge counts mentions';
  assert.equal(second[id], first[id]);
  assert.equal(third[id], first[id]);
  assert.notEqual(fourth[id], first[id]);
  assert.equal(fourth['alerts / Badge clears when read'], first['alerts / Badge clears when read']);
  // The requirement's text includes its scenarios, so it changes with them.
  assert.notEqual(fourth['alerts / Mention badge'], first['alerts / Mention badge']);
});

// spec: behavior-maps / List maps
test('maps list returns the repository maps with title, source and scope', async t => {
  const { root, cli, mcp, checkBoth } = await fixture(t);
  await writeFile(join(root, 'maps/sign-in.md'), mapText('Signing in', `
version: 1
source: { kind: openspec }
scope: [sign-in]
nodes:
  - { id: open, kind: start, label: You open Pigeon }
transitions: []`));
  await writeFile(join(root, 'maps/README.md'), '# Maps\n\nNot a map: its name is not kebab-case.\n');
  const listed = await cli('maps', 'list');
  assert.deepEqual(listed.json.maps.map(({ map, title, source, scope }) => ({ map, title, source, scope })), [
    { map: 'alerts', title: 'When a teammate posts', source: { kind: 'openspec' }, scope: ['alerts'] },
    { map: 'sign-in', title: 'Signing in', source: { kind: 'openspec' }, scope: ['sign-in'] }]);
  assert.deepEqual(await mcp('list_maps'), listed.json);
});

// spec: behavior-maps / Unknown map
test('checking or rendering a map with no file fails with UNKNOWN_MAP', async t => {
  const { cli, mcp, checkBoth } = await fixture(t);
  const checked = await cli('maps', 'check', 'sign-out');
  assert.equal(checked.error.code, 'UNKNOWN_MAP');
  assert.match(checked.error.message, /sign-out/);
  assert.equal((await cli('maps', 'render', 'sign-out')).error.code, 'UNKNOWN_MAP');
  assert.deepEqual((await mcp('check_map', { map: 'sign-out' })).error, checked.error);
});

// spec: behavior-maps / Unknown key
test('an unknown key in a map is an error naming the node and the key', async t => {
  const { cli, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('label: The room shows a number badge', 'label: The room shows a number badge\n    colour: red'));
  const checked = await checkBoth('alerts');
  assert.equal(checked.code, 1);
  assert.equal(checked.json.valid, false);
  const map = report(checked);
  assert.equal(map.map, 'alerts');
  assert.equal(map.errors.length, 1);
  assert.equal(map.errors[0].code, 'schema');
  assert.equal(map.errors[0].element, 'badge');
  assert.match(map.errors[0].message, /colour/);
});

// spec: behavior-maps / Unreachable state
test('a state nothing reaches from the start is a structure error', async t => {
  const { cli, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('  - { id: seen, kind: end', '  - id: muted\n    label: The room stays quiet\n    cites: [alerts / Quiet dot for a room post]\n  - { id: seen, kind: end'));
  const map = report(await checkBoth());
  assert.equal(map.valid, false);
  assert.deepEqual(map.errors.map(({ code, element }) => [code, element]), [['structure', 'muted']]);
  assert.match(map.errors[0].message, /muted is not reachable from the start/);
});

// spec: behavior-maps / Valid map
test('a valid map checks valid with no errors over CLI and MCP alike', async t => {
  const { cli, mcp, checkBoth } = await fixture(t);
  const checked = await checkBoth('alerts');
  assert.equal(checked.code, 0);
  assert.equal(checked.json.valid, true);
  assert.deepEqual(checked.json.maps.map(({ statuses, ...rest }) => rest), [{ map: 'alerts', valid: true, errors: [], warnings: [] }]);
  assert.deepEqual(Object.keys(checked.json.maps[0].statuses), ['posted', 'what-kind', 'dot', 'badge', 'seen']);
  assert.deepEqual(await mcp('check_map', { map: 'alerts' }), checked.json);
  assert.deepEqual((await checkBoth()).json, checked.json);
});

// spec: behavior-maps / Uncited state
test('a state must cite a behavior; a choice need not', async t => {
  const { cli, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('    cites: [alerts / Mention badge]\n', ''));
  const map = report(await checkBoth('alerts'));
  assert.deepEqual(map.errors.map(({ code, element }) => [code, element]), [['uncited_state', 'badge']]);
});

// spec: behavior-maps / Unknown citation
test('a citation naming no behavior is an error naming the state and the citation', async t => {
  const { cli, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('cites: [alerts / Mention badge]', 'cites: [alerts / Badge on mention]'));
  const map = report(await checkBoth('alerts'));
  assert.deepEqual(map.errors.map(({ code, element }) => [code, element]), [['unknown_citation', 'badge']]);
  assert.match(map.errors[0].message, /alerts \/ Badge on mention/);
});

// spec: behavior-maps / Ambiguous citation
test('a citation naming two scenarios is rejected as ambiguous, naming both requirements', async t => {
  const { cli, specFile, editMap, checkBoth } = await fixture(t);
  const quiet = '\n#### Scenario: Quiet hours\n- **WHEN** a teammate posts at night\n- **THEN** nothing alerts the user until morning\n';
  const spec = await readFile(specFile, 'utf8');
  await writeFile(specFile, spec.replace('\n### Requirement: Mention badge', `${quiet}\n### Requirement: Mention badge`) + quiet);
  await editMap(text => text.replace('cites: [alerts / Mention badge]', 'cites: [alerts / Quiet hours]'));
  const map = report(await checkBoth('alerts'));
  assert.deepEqual(map.errors.map(({ code, element }) => [code, element]), [['ambiguous_citation', 'badge']]);
  assert.match(map.errors[0].message, /alerts \/ Quiet hours/);
  assert.match(map.errors[0].message, /alerts \/ Room post without a mention/);
  assert.match(map.errors[0].message, /alerts \/ Mention badge/);
});

// spec: behavior-maps / Uncovered scenario
test('a scenario in scope that nothing cites is an uncovered warning on a valid map', async t => {
  const { cli, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('cites: [alerts / Mention badge]', 'cites: [alerts / Badge counts mentions]'));
  const checked = await checkBoth('alerts');
  assert.equal(checked.code, 0);
  const map = report(checked);
  assert.equal(map.valid, true);
  // The new citation has no pin yet, which is its own warning.
  assert.deepEqual(map.warnings.map(({ code, element }) => [code, element]), [['uncovered', 'alerts / Badge clears when read'], ['unpinned', 'badge']]);
});

// spec: behavior-maps / Scope narrowed to a requirement
test('a scope narrowed to one requirement covers only its scenarios', async t => {
  const { cli, mapFile, checkBoth } = await fixture(t);
  const block = scope => `
version: 1
source: { kind: openspec }
scope: [${scope}]
nodes:
  - { id: mentioned, kind: start, label: Someone mentions you }
  - id: badge
    label: The room shows a number badge
    cites: [alerts / Badge counts mentions, alerts / Badge clears when read]
  - { id: seen, kind: end, label: You've seen it }
transitions:
  - { from: mentioned, to: badge }
  - { from: badge, to: seen }`;
  await writeFile(mapFile, mapText('Mentions', block('alerts / Mention badge')));
  const narrowed = report(await checkBoth('alerts'));
  assert.deepEqual([narrowed.valid, narrowed.errors, narrowed.warnings.filter(notPin)], [true, [], []]);
  await writeFile(mapFile, mapText('Mentions', block('alerts')));
  assert.deepEqual(report(await checkBoth('alerts')).warnings.filter(notPin).map(({ code, element }) => [code, element]),
    [['uncovered', 'alerts / Quiet dot for a room post']]);
});

// spec: behavior-maps / Label reads as code
test('a label that reads as code is an error naming the state and the token', async t => {
  const { cli, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('label: The room shows a number badge', 'label: Sets `unreadCount` on the room'));
  const map = report(await checkBoth('alerts'));
  assert.deepEqual(map.errors.map(({ code, element }) => [code, element]), [['label', 'badge']]);
  assert.match(map.errors[0].message, /unreadCount/);
});

// spec: behavior-maps / Allowed term
test('terms in the map vocabulary are exempt from the label lint', async t => {
  const { cli, mapFile, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('label: The room shows a number badge', 'label: A GitHub issue opens').replace('vocabulary: [DM, "@mention"]', 'vocabulary: [GitHub, DM, "@mention"]'));
  const allowed = report(await checkBoth('alerts'));
  assert.deepEqual(allowed.errors, []);
  assert.ok((await readFile(mapFile, 'utf8')).includes('to: badge, when: A DM or an @mention'));
  await editMap(text => text.replace('vocabulary: [GitHub, DM, "@mention"]', 'vocabulary: [DM, "@mention"]'));
  const flagged = report(await checkBoth('alerts'));
  assert.deepEqual(flagged.errors.map(({ code, element }) => [code, element]), [['label', 'badge']]);
  assert.match(flagged.errors[0].message, /"GitHub"/);
});

// spec: behavior-maps / Strict check in CI
test('--strict fails on warnings while the report stays the same', async t => {
  const { cli, mcp, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('cites: [alerts / Mention badge]', 'cites: [alerts / Badge counts mentions]'));
  const plain = await cli('maps', 'check');
  const strict = await cli('maps', 'check', '--strict');
  assert.equal(plain.code, 0);
  assert.equal(strict.code, 1);
  assert.equal(strict.error, undefined);
  assert.equal(strict.stdout, plain.stdout);
  assert.deepEqual(codes(report(plain).warnings), ['uncovered', 'unpinned']);
  assert.deepEqual(await mcp('check_map', {}), plain.json);
});

// spec: behavior-maps / Render a map
test('rendering a map gives the same Mermaid diagram every time, over CLI and MCP', async t => {
  const { cli, mcp, checkBoth } = await fixture(t);
  const first = await cli('maps', 'render', 'alerts');
  const second = await cli('maps', 'render', 'alerts', '--format', 'mermaid');
  assert.equal(first.json.diagram, golden);
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(await mcp('render_map', { map: 'alerts' }), first.json);
  assert.deepEqual(await mcp('render_map', { map: 'alerts', format: 'mermaid' }), first.json);
  // One shape per kind: start, choice, state, end; choice exits carry their when.
  assert.match(golden, /n_posted\(\("A teammate posts"\)\)/);
  assert.match(golden, /n_what_kind\{"What kind of post is it\?"\}/);
  assert.match(golden, /n_dot\("A quiet dot appears next to the room"\)/);
  assert.match(golden, /n_seen\(\["You've seen it"\]\)/);
  assert.match(golden, /n_what_kind -->\|"A DM or an @mention"\| n_badge/);
});

// spec: behavior-maps / Render as JSON
test('JSON rendering lists nodes and transitions in file order with resolved citations', async t => {
  const { cli, mcp, checkBoth } = await fixture(t);
  const rendered = await cli('maps', 'render', 'alerts', '--format', 'json');
  assert.equal(rendered.code, 0, JSON.stringify(rendered.error));
  const { json } = rendered;
  assert.deepEqual([json.map, json.title, json.source, json.scope], ['alerts', 'When a teammate posts', { kind: 'openspec' }, ['alerts']]);
  assert.deepEqual(json.nodes.map(({ id, kind, label }) => [id, kind, label]), [
    ['posted', 'start', 'A teammate posts'], ['what-kind', 'choice', 'What kind of post is it?'],
    ['dot', 'state', 'A quiet dot appears next to the room'], ['badge', 'state', 'The room shows a number badge'], ['seen', 'end', "You've seen it"]]);
  assert.deepEqual(json.transitions.map(({ from, to, when }) => [from, to, when]), [
    ['posted', 'what-kind', null], ['what-kind', 'dot', 'A post in a room, no @mention'], ['what-kind', 'badge', 'A DM or an @mention'],
    ['dot', 'seen', null], ['badge', 'seen', null]]);
  const behaviors = new Map((await cli('maps', 'behaviors', '--source', 'openspec')).json.behaviors.map(item => [item.id, item]));
  const badge = behaviors.get('alerts / Mention badge');
  assert.deepEqual(json.nodes[3].cites, [{ id: badge.id, kind: 'requirement', title: 'Mention badge', fingerprint: badge.fingerprint, pin: 'current' }]);
  assert.deepEqual(json.nodes[0].cites, []);
  assert.equal((await cli('maps', 'render', 'alerts', '--format', 'json')).stdout, rendered.stdout);
  assert.deepEqual(await mcp('render_map', { map: 'alerts', format: 'json' }), json);
});

// spec: behavior-maps / Outdated diagram
test('an outdated diagram is flagged, and --write replaces only the generated block', async t => {
  const { cli, mapFile, original, editMap, checkBoth } = await fixture(t);
  assert.ok(original.includes(golden.trimEnd()), 'the fixture carries its written diagram');
  assert.deepEqual(report(await checkBoth('alerts')).warnings, []);
  await editMap(text => text.replace('label: The room shows a number badge', 'label: A number badge appears on the room'));
  const edited = await readFile(mapFile, 'utf8');
  const outdated = report(await checkBoth('alerts'));
  assert.equal(outdated.valid, true);
  assert.deepEqual(outdated.warnings.map(({ code, element }) => [code, element]), [['diagram_outdated', 'diagram']]);
  const written = await cli('maps', 'render', 'alerts', '--write');
  assert.deepEqual(written.json, { map: 'alerts', file: 'maps/alerts.md', written: true });
  const after = await readFile(mapFile, 'utf8');
  assert.equal(withoutDiagram(after), withoutDiagram(edited));
  assert.ok(after.includes('n_badge("A number badge appears on the room")'));
  assert.deepEqual(report(await checkBoth('alerts')).warnings, []);
  assert.deepEqual((await cli('maps', 'render', 'alerts', '--write')).json.written, false);
  assert.equal(await readFile(mapFile, 'utf8'), after);

  // Without a generated block, --write adds one after the map block and keeps the prose.
  await writeFile(mapFile, withoutDiagram(original).replace('```\n\n\n\nThe badge', '```\n\nThe badge'));
  const bare = await readFile(mapFile, 'utf8');
  await cli('maps', 'render', 'alerts', '--write');
  const added = await readFile(mapFile, 'utf8');
  assert.equal(added, original);
  assert.notEqual(bare, added);

  // A CRLF map keeps its line endings: its diagram is current, and rewriting changes nothing.
  await writeFile(mapFile, original.replace(/\n/g, '\r\n'));
  assert.deepEqual(report(await checkBoth('alerts')).warnings, []);
  assert.equal((await cli('maps', 'render', 'alerts', '--write')).json.written, false);
  await writeFile(mapFile, withoutDiagram(original).replace('```\n\n\n\nThe badge', '```\n\nThe badge').replace(/\n/g, '\r\n'));
  await cli('maps', 'render', 'alerts', '--write');
  assert.equal(await readFile(mapFile, 'utf8'), original.replace(/\n/g, '\r\n'));
});

// spec: behavior-maps / Label reads as code
test('labels with Mermaid or HTML markup are rejected in plain words, over CLI and MCP', async t => {
  const { checkBoth, cli, editMap } = await fixture(t);
  const payloads = [["A %%{init: {'theme': 'dark'}}%%", '%%{init'], ['A %%{wrap}%%', '%%{wrap}%%'], ['<img src=x onerror=alert(1)>', '<img'],
    ['A badge a:::red', 'a:::red'], ['See [[the room]]', '[[the'], ['Posted --> seen', '-->'], ['A {curly} badge', '{curly}']];
  for (const [label, token] of payloads) {
    await editMap(text => text.replace(/label: (?:The room shows a number badge|'.*')\n/, `label: '${label.replace(/'/g, "''")}'\n`));
    const map = report(await checkBoth('alerts'));
    assert.ok(map.errors.some(error => error.code === 'label' && error.element === 'badge' && error.message.includes(`"${token}"`) && /diagram or web markup/.test(error.message)),
      `${label}: ${JSON.stringify(map.errors)}`);
    assert.equal((await cli('maps', 'render', 'alerts')).error.code, 'INVALID_INPUT');
  }
});

// spec: behavior-maps / Render a map
test('labels with characters Mermaid treats specially render as plain text', async t => {
  const { root, cli, mcp, checkBoth } = await fixture(t);
  await writeFile(join(root, 'maps/escaping.md'), await readFile(join(fixtures, 'escaping.md'), 'utf8'));
  const checked = report(await checkBoth('escaping'), 'escaping');
  assert.deepEqual([checked.valid, checked.errors, checked.warnings], [true, [], []]);
  const rendered = await cli('maps', 'render', 'escaping');
  assert.equal(rendered.json.diagram, escapingGolden);
  assert.deepEqual(await mcp('render_map', { map: 'escaping' }), rendered.json);
  // Inside every label: no raw %, :, ;, &, #-codes of its own, <, >, or statement words.
  for (const label of escapingGolden.match(/"[^"]*"/g)) {
    assert.doesNotMatch(label.slice(1, -1).replace(/#(?:quot|\d+);/g, ''), /[%:;&#<>"]|\b(?:click|style|class|end)\b/i, label);
  }
  assert.match(escapingGolden, /n_price\{"Is it 50#37; off, or full price\?"\}/);
});

test('the skill and help examples pass maps check', async t => {
  // The skill's example declares statuses, over the Pigeon fixture with the pop-up specs and model.
  for (const [file, name] of [['skills/behavior-map/SKILL.md', 'pigeon-status'], ['skills/context-kit/references/maps.md', 'pigeon']]) {
    const { cli, mapFile } = await fixture(t, name);
    const example = (await readFile(join(kit, file), 'utf8')).match(/````markdown\n([\s\S]*?)````/)[1];
    await writeFile(mapFile, example);
    const checked = report(await cli('maps', 'check', 'alerts', '--strict'));
    assert.deepEqual([checked.valid, checked.errors, checked.warnings], [true, [], []], file);
    const declared = Object.entries(checked.statuses).filter(([, status]) => status.declared).map(([id, status]) => [id, status.declared.state]);
    assert.deepEqual(declared, name === 'pigeon-status' ? [['badge', 'works'], ['two-popups', 'issue'], ['one-popup', 'fixed']] : [], file);
  }
});

test('writing refuses a map with errors, and map files are never followed through symlinks', async t => {
  const { base, root, env, cli, mcp, mapFile, editMap, checkBoth } = await fixture(t);
  await editMap(text => text.replace('cites: [alerts / Mention badge]', 'cites: [alerts / Badge on mention]').replace('label: The room shows a number badge', 'label: Something new'));
  const before = await readFile(mapFile, 'utf8');
  const refused = await cli('maps', 'render', 'alerts', '--write');
  assert.equal(refused.error.code, 'INVALID_INPUT');
  assert.match(refused.error.message, /maps check alerts/);
  assert.equal(await readFile(mapFile, 'utf8'), before);
  assert.equal((await mcp('write_map_diagram', { map: 'alerts' })).error.code, 'UNKNOWN_OPERATION');
  const implicit = await exec(kitHub.file, [...kitHub.args, 'maps', 'render', 'alerts', '--write'], { cwd: root, env }).catch(error => error);
  assert.equal(JSON.parse(implicit.stderr).error.code, 'WRITE_DISABLED');

  await writeFile(join(base, 'outside.md'), '---\ntype: BehaviorMap\ntitle: Outside\n---\n\nNot in this repository.\n');
  await symlink(join(base, 'outside.md'), join(root, 'maps/outside.md'));
  const listed = (await cli('maps', 'list')).json.maps.find(map => map.map === 'outside');
  assert.deepEqual([listed.title, listed.source], [null, null]);
  assert.match(listed.problem, /symlink/);
  assert.match(report(await cli('maps', 'check', 'outside'), 'outside').errors[0].message, /symlink/);
  assert.equal((await cli('maps', 'render', 'outside', '--write')).error.code, 'INVALID_INPUT');
  assert.ok((await readFile(join(base, 'outside.md'), 'utf8')).endsWith('Not in this repository.\n'));

  // A symlinked maps/ directory is never read, whether listing or naming a map in it.
  await cp(join(root, 'maps'), join(base, 'elsewhere'), { recursive: true });
  await rm(join(root, 'maps'), { recursive: true });
  await symlink(join(base, 'elsewhere'), join(root, 'maps'));
  assert.equal((await cli('maps', 'list')).error.code, 'PATH_ESCAPE');
  assert.equal((await checkBoth('alerts')).error.code, 'PATH_ESCAPE');
  assert.equal((await cli('maps', 'render', 'alerts', '--write')).error.code, 'PATH_ESCAPE');
});

// Writes a test file into a fixture repository with a `// spec:` link above each test, for the
// derived statuses, and commits it. The link comments are assembled, so this file's own lines are not links.
async function linkTests(root, file, scenarios, body = '') {
  await mkdir(join(root, 'test/e2e'), { recursive: true });
  const tests = scenarios.map(scenario => `${'//'} spec: ${scenario}\ntest(${JSON.stringify(scenario)}, () => {${body}});\n`);
  await writeFile(join(root, 'test/e2e', file), `import test from 'node:test';\n\n${tests.join('\n')}`);
  // A test file can be a declared status's evidence, which must be committed.
  await exec('git', ['add', '-A'], { cwd: root });
  await exec('git', ['-c', 'user.name=Pigeon', '-c', 'user.email=pigeon@example.com', 'commit', '-q', '-m', 'tests'], { cwd: root });
}
const statusGolden = await readFile(join(fixtures, 'alerts-status.mermaid'), 'utf8');

// spec: behavior-maps / Issue and its fix
test('an issue a model checker found, with its fix, is reported as declared with its evidence', async t => {
  const { cli, mapFile, editMap, checkBoth } = await fixture(t, 'pigeon-status');
  const fresh = await readFile(mapFile, 'utf8');
  const checked = await checkBoth('alerts');
  assert.equal(checked.code, 0);
  const map = report(checked);
  assert.deepEqual([map.valid, map.errors, map.warnings], [true, [], []]);
  assert.deepEqual(map.statuses['two-popups'].declared, { state: 'issue', origin: 'declared', reason: 'declared in the map: a problem TLA+ found',
    evidence: [{ kind: 'path', value: 'models/Alerts.tla' }, { kind: 'pull_request', value: '#212' }],
    found_by: 'model-checker', finder: 'TLA+', fixed_by: 'one-popup', note: 'Laptop and tablet both alert when both apps are open' });
  assert.deepEqual(map.statuses['one-popup'].declared, { state: 'fixed', origin: 'declared', reason: 'declared fixed in the map, fixing two-popups',
    evidence: [{ kind: 'pull_request', value: '#231' }] });
  assert.deepEqual(map.statuses.badge.declared, { state: 'works', origin: 'declared', reason: 'declared working in the map', evidence: [{ kind: 'pull_request', value: '#198' }] });
  // Every node has a derived status beside any declared one; a node that cites nothing is unknown.
  assert.equal(map.statuses['one-popup'].derived.state, 'untested');
  assert.deepEqual(map.statuses.posted, { derived: { state: 'unknown', origin: 'derived', reason: 'posted cites no behavior', evidence: [] } });

  // The fix is reached only through its fix edge; without fixed_by nothing reaches it.
  await editMap(text => text.replace('      fixed_by: one-popup\n', ''));
  assert.deepEqual(report(await checkBoth('alerts')).errors.map(({ code, element }) => [code, element]), [['structure', 'one-popup']]);

  // A fix target must be a node of the map, declared fixed.
  await editMap(text => text.replace('      evidence: [models/Alerts.tla, "#212"]\n', '      evidence: [models/Alerts.tla, "#212"]\n      fixed_by: one-pop-up\n'));
  let errors = report(await checkBoth('alerts')).errors;
  assert.deepEqual(errors.map(({ code, element }) => [code, element]), [['structure', 'one-popup'], ['fix_target', 'two-popups']]);
  assert.match(errors[1].message, /one-pop-up, which is no node/);
  await editMap(text => text.replace('fixed_by: one-pop-up', 'fixed_by: watch'));
  errors = report(await checkBoth('alerts')).errors;
  assert.deepEqual(errors.map(({ code, element }) => [code, element]), [['structure', 'one-popup'], ['fix_target', 'two-popups']]);
  assert.match(errors[1].message, /watch, which does not declare fixed/);

  // Status is closed: an issue says who found it, every declared status has evidence, and only
  // an issue names a fix.
  const schemaErrors = async (from, to) => {
    await writeFile(mapFile, fresh.replace(from, to));
    return report(await checkBoth('alerts')).errors.filter(error => error.code === 'schema').map(({ element, message }) => [element, message]);
  };
  let found = await schemaErrors('      found_by: model-checker\n', '');
  assert.equal(found.length, 1);
  assert.deepEqual(found[0][0], 'two-popups');
  assert.match(found[0][1], /found_by/);
  found = await schemaErrors('status: { state: works, evidence: ["#198"] }', 'status: { state: works }');
  assert.deepEqual(found.map(([element]) => element), ['badge']);
  assert.match(found[0][1], /evidence/);
  found = await schemaErrors('status: { state: works, evidence: ["#198"] }', 'status: { state: works, evidence: [] }');
  assert.match(found[0][1], /at least one evidence item/);
  found = await schemaErrors('status: { state: works, evidence: ["#198"] }', 'status: { state: works, evidence: ["#198"], fixed_by: dot }');
  assert.match(found[0][1], /Unknown key: fixed_by/);
  found = await schemaErrors('status: { state: works, evidence: ["#198"] }', 'status: { state: passing, evidence: ["#198"] }');
  assert.deepEqual(found.map(([element]) => element), ['badge']);
  assert.match(found[0][1], /works, issue or fixed/);
  assert.equal((await cli('maps', 'render', 'alerts')).error.code, 'INVALID_INPUT');
});

// spec: behavior-maps / Missing evidence file
test('evidence naming a path that is not a file committed to the repository is an error naming the state and the path', async t => {
  const { base, root, cli, editMap, checkBoth, git, commit } = await fixture(t, 'pigeon-status');
  const message = item => `two-popups declares issue with evidence ${item} is not a file committed to the repository (in HEAD)`;
  const missing = item => ({ code: 'evidence_missing', element: 'two-popups', message: message(item) });
  const errorsFor = async items => {
    await editMap(text => text.replace(/evidence: \[[^\]]*, "#212"\]/, `evidence: [${items.map(item => JSON.stringify(item)).join(', ')}, "#212"]`));
    return report(await checkBoth('alerts')).errors;
  };
  await editMap(text => text.replace('evidence: [models/Alerts.tla, "#212"]', 'evidence: [models/Alert.tla, "#212"]'));
  const checked = await checkBoth('alerts');
  assert.equal(checked.code, 1);
  assert.deepEqual(report(checked).errors, [missing('models/Alert.tla')]);
  assert.equal((await cli('maps', 'render', 'alerts')).error.code, 'INVALID_INPUT');

  // On disk, or staged, is not enough: an untracked file, an ignored one, a staged one and a directory
  // are not committed files.
  await writeFile(join(root, 'models/Draft.tla'), 'not added\n');
  await writeFile(join(root, 'models/Staged.tla'), 'added, not committed\n');
  await writeFile(join(root, '.gitignore'), 'Secret.tla\n');
  await writeFile(join(root, 'models/Secret.tla'), 'ignored\n');
  // A committed symlink, to a file outside the repository or inside it, is refused without being
  // followed; so is a path through a committed symlinked directory.
  await writeFile(join(base, 'outside.tla'), 'outside the repository\n');
  await symlink(join(base, 'outside.tla'), join(root, 'models/Linked.tla'));
  await symlink('Alerts.tla', join(root, 'models/Same.tla'));
  await symlink(base, join(root, 'up'));
  await git('add', '.gitignore', 'models/Linked.tla', 'models/Same.tla', 'up');
  await git('commit', '-q', '-m', 'links');
  await git('add', 'models/Staged.tla');
  // Path forms are refused before any lookup: absolute, `..`, `.` and empty segments, backslashes.
  const items = ['models/Draft.tla', 'models/Staged.tla', 'models/Secret.tla', 'models', 'models/Linked.tla', 'models/Same.tla', 'up/outside.tla',
    '../outside.tla', '/etc/hosts', 'models/../models/Alerts.tla', './models/Alerts.tla', 'models//Alerts.tla', 'models\\Alerts.tla', 'models/Alerts.tla/inner'];
  assert.deepEqual(await errorsFor(items), items.map(missing));
  // Links and pull request numbers are checked by form.
  assert.deepEqual((await errorsFor(['http://example.com/212', '#0'])).map(({ code }) => code), ['evidence_missing', 'evidence_missing']);

  // A committed file, under any Unicode form of its name, a pull request and an https link are evidence, as written.
  await writeFile(join(root, 'models/Café.tla'), 'committed\n');
  await commit();
  assert.deepEqual(await errorsFor(['models/Café.tla', 'models/Staged.tla', 'models/Alerts.tla', 'https://example.com/pigeon/issues/212']), []);
  assert.deepEqual(report(await checkBoth('alerts')).statuses['two-popups'].declared.evidence, [{ kind: 'path', value: 'models/Café.tla' },
    { kind: 'path', value: 'models/Staged.tla' }, { kind: 'path', value: 'models/Alerts.tla' }, { kind: 'link', value: 'https://example.com/pigeon/issues/212' },
    { kind: 'pull_request', value: '#212' }]);

  // Two committed entries whose names differ only in Unicode normalization, a symlink and a regular
  // file, make that name ambiguous: neither spelling is evidence.
  const blob = text => new Promise((resolve, reject) => {
    const child = execFile('git', ['hash-object', '-w', '--stdin'], { cwd: root }, (error, stdout) => (error ? reject(error) : resolve(stdout.trim())));
    child.stdin.end(text);
  });
  const nfd = 'models/Résumé.tla';
  const nfc = nfd.normalize('NFC');
  await git('-c', 'core.precomposeunicode=false', 'update-index', '--add', '--cacheinfo', `120000,${await blob('../../outside.tla')},${nfd}`);
  await git('-c', 'core.precomposeunicode=false', 'update-index', '--add', '--cacheinfo', `100644,${await blob('a regular file\n')},${nfc}`);
  await git('commit', '-q', '-m', 'two spellings');
  assert.match((await git('-c', 'core.quotepath=false', '-c', 'core.precomposeunicode=false', 'ls-tree', '-r', '--name-only', 'HEAD', 'models')).stdout,
    new RegExp(`${nfd}\n[\\s\\S]*${nfc}\n|${nfc}\n[\\s\\S]*${nfd}\n`));
  assert.deepEqual(await errorsFor([nfc, nfd]), [missing(nfc), missing(nfd)]);

  // The repository is read without running the checkout's fsmonitor, filters or hooks.
  const marker = join(base, 'ran');
  await writeFile(join(base, 'hook.sh'), `#!/bin/sh\necho ran >> '${marker}'\ncat\n`, { mode: 0o755 });
  await writeFile(join(root, '.gitattributes'), '*.tla filter=mark\n');
  for (const [key, value] of [['core.fsmonitor', join(base, 'hook.sh')], ['filter.mark.clean', join(base, 'hook.sh')], ['filter.mark.process', join(base, 'hook.sh')], ['core.hooksPath', base]]) {
    await git('config', key, value);
  }
  assert.deepEqual(await errorsFor(['models/Alerts.tla']), []);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  // A repository with no commit, or none at all, has nothing committed.
  await rm(join(root, '.git'), { recursive: true });
  assert.deepEqual(await errorsFor(['models/Alerts.tla']), [missing('models/Alerts.tla')]);
  await git('init', '-q');
  await git('add', '-A');
  assert.deepEqual(await errorsFor(['models/Alerts.tla']), [missing('models/Alerts.tla')]);
});

// One state with a linked test, one without, and one declared working without one.
const testedMap = mapText('Mentions', `
version: 1
source: { kind: openspec }
scope: [alerts]
nodes:
  - { id: mentioned, kind: start, label: Someone mentions you }
  - id: counted
    label: The badge counts the mentions
    cites: [alerts / Badge counts mentions]
  - id: cleared
    label: The badge goes away
    cites: [alerts / Badge clears when read]
  - id: dot
    label: A quiet dot appears next to the room
    cites: [alerts / Room post without a mention]
    status: { state: works, evidence: [test/e2e/alerts.test.mjs] }
  - { id: seen, kind: end, label: You've seen it }
transitions:
  - { from: mentioned, to: counted }
  - { from: counted, to: cleared }
  - { from: cleared, to: dot }
  - { from: dot, to: seen }`);

// spec: behavior-maps / Tested and untested states
test('derived status is tested or untested from linked tests, beside any declared status', async t => {
  const { root, mapFile, checkBoth } = await fixture(t);
  await writeFile(mapFile, testedMap);
  await linkTests(root, 'alerts.test.mjs', ['alerts / Badge counts mentions']);
  // A link that is not directly above a test is no link, as npm test reads it.
  await writeFile(join(root, 'test/e2e/notes.test.mjs'), `${'//'} spec: alerts / Badge clears when read\nconst later = 1;\n`);
  const map = report(await checkBoth('alerts'));
  assert.deepEqual([map.valid, map.errors], [true, []]);
  assert.deepEqual(map.statuses.counted, { derived: { state: 'tested', origin: 'derived', reason: 'every cited scenario has a linked test (1)',
    evidence: [{ kind: 'test', value: 'test/e2e/alerts.test.mjs:3', scenario: 'alerts / Badge counts mentions' }] } });
  assert.deepEqual(map.statuses.cleared, { derived: { state: 'untested', origin: 'derived', reason: 'no linked test for alerts / Badge clears when read',
    evidence: [], untested: ['alerts / Badge clears when read'] } });
  assert.deepEqual(map.statuses.dot, {
    declared: { state: 'works', origin: 'declared', reason: 'declared working in the map', evidence: [{ kind: 'path', value: 'test/e2e/alerts.test.mjs' }] },
    derived: { state: 'untested', origin: 'derived', reason: 'no linked test for alerts / Quiet dot for a room post', evidence: [], untested: ['alerts / Quiet dot for a room post'] } });
  // A cited requirement is tested only when each of its scenarios is.
  await writeFile(mapFile, testedMap.replace('cites: [alerts / Badge counts mentions]', 'cites: [alerts / Mention badge]'));
  assert.deepEqual(report(await checkBoth('alerts')).statuses.counted.derived.untested, ['alerts / Badge clears when read']);
  await linkTests(root, 'badge.test.mjs', ['alerts / Badge clears when read']);
  assert.deepEqual(report(await checkBoth('alerts')).statuses.counted.derived.evidence.map(item => item.value),
    ['test/e2e/alerts.test.mjs:3', 'test/e2e/badge.test.mjs:3']);
});

// spec: behavior-maps / Tested and untested states
test('only links the test policy accepts make a state tested, and a manual check is evidence of its own kind', async t => {
  const { root, mapFile, checkBoth } = await fixture(t);
  await writeFile(mapFile, testedMap);
  const derived = async id => report(await checkBoth('alerts')).statuses[id].derived;
  const write = async (file, text) => { await mkdir(join(root, file, '..'), { recursive: true }); await writeFile(join(root, file), text); };
  const link = scenario => `${'//'} spec: ${scenario}`;
  // A test outside test/e2e and test/unit, and a unit test that doesn't say why, are not accepted links.
  await write('test/integration/badge.test.mjs', `import test from 'node:test';\n${link('alerts / Badge counts mentions')}\ntest('x', () => {});\n`);
  await write('test/unit/badge.test.mjs', `import test from 'node:test';\n${link('alerts / Badge counts mentions')}\ntest('x', () => {});\n`);
  assert.equal((await derived('counted')).state, 'untested');
  // A unit test with its reason is.
  await write('test/unit/badge.test.mjs', `import test from 'node:test';\n${link('alerts / Badge counts mentions')}\n${'//'} because: the race needs a fake clock.\ntest('x', () => {});\n`);
  assert.deepEqual(await derived('counted'), { state: 'tested', origin: 'derived', reason: 'every cited scenario has a linked test (1)',
    evidence: [{ kind: 'test', value: 'test/unit/badge.test.mjs:2', scenario: 'alerts / Badge counts mentions' }] });
  // A manual check counts, as it does for npm test, and says it is one.
  await write('test/manual-checks.md', '# Manual checks\n\n- spec: alerts / Badge clears when read — Open a room with a badge and see it go.\n');
  assert.deepEqual(await derived('cleared'), { state: 'tested', origin: 'derived', reason: 'every cited scenario has a linked test (1)',
    evidence: [{ kind: 'manual_check', value: 'test/manual-checks.md:3', scenario: 'alerts / Badge clears when read' }] });
});

// spec: behavior-maps / Tested and untested states
test('a declared fix stays declared beside a linked test that fails, which is never run', async t => {
  const { root, checkBoth, cli } = await fixture(t, 'pigeon-status');
  const ran = join(root, 'ran.txt');
  await linkTests(root, 'popups.test.mjs', ['alerts / Laptop and tablet both open'],
    ` require('node:fs').writeFileSync(${JSON.stringify(ran)}, 'ran'); throw new Error('two pop-ups again'); `);
  const map = report(await checkBoth('alerts'));
  assert.deepEqual([map.valid, map.errors], [true, []]);
  assert.equal(map.statuses['one-popup'].declared.state, 'fixed');
  assert.deepEqual(map.statuses['one-popup'].derived, { state: 'tested', origin: 'derived', reason: 'every cited scenario has a linked test (1)',
    evidence: [{ kind: 'test', value: 'test/e2e/popups.test.mjs:3', scenario: 'alerts / Laptop and tablet both open' }] });
  // The derived status changed the drawing of nothing declared, so the written diagram is current.
  assert.deepEqual(map.warnings, []);
  assert.equal((await cli('maps', 'render', 'alerts')).json.diagram, statusGolden);
  await assert.rejects(readFile(ran), { code: 'ENOENT' });
});

// spec: behavior-maps / Tested and untested states
test('a store source and the lid source derive unknown, whatever tests the repository has', async t => {
  const { base, root, env, mapFile, checkBoth } = await fixture(t);
  const store = join(base, 'platform-store');
  await cp(join(root, 'openspec'), join(store, 'openspec'), { recursive: true });
  await writeFile(join(store, 'openspec/config.yaml'), 'schema: spec-driven\n');
  await exec(process.execPath, [join(kit, 'node_modules/@fission-ai/openspec/bin/openspec.js'), 'store', 'register', store, '--id', 'platform', '--yes', '--json'], { env });
  await writeFile(join(root, 'openspec/config.yaml'), 'schema: spec-driven\nreferences:\n  - platform\n');
  await writeFile(mapFile, testedMap.replace('source: { kind: openspec }', 'source: { kind: openspec, store: platform }').replace('test/e2e/alerts.test.mjs', '"#7"'));
  await linkTests(root, 'alerts.test.mjs', ['alerts / Badge counts mentions']);
  const map = report(await checkBoth('alerts'));
  assert.deepEqual([map.valid, map.errors], [true, []]);
  for (const id of ['counted', 'cleared', 'dot']) {
    assert.deepEqual(map.statuses[id].derived, { state: 'unknown', origin: 'derived', reason: 'the store platform is tested in its parties, not in this repository', evidence: [] });
  }
  assert.equal(map.statuses.dot.declared.state, 'works');

  const lid = await fixture(t, 'lid');
  await mkdir(join(lid.root, 'maps'));
  await writeFile(lid.mapFile, mapText('Signing in', `
version: 1
source: { kind: lid }
scope: [AUTH-UI-001]
nodes:
  - { id: home, kind: start, label: You open the home screen }
  - { id: button, label: A sign-in button shows, cites: [AUTH-UI-001] }
transitions:
  - { from: home, to: button }`));
  await linkTests(lid.root, 'auth.test.mjs', ['auth / AUTH-UI-001']);
  assert.deepEqual(report(await lid.checkBoth('alerts')).statuses.button,
    { derived: { state: 'unknown', origin: 'derived', reason: 'the lid source has no test links to read', evidence: [] } });
});

// spec: behavior-maps / Statuses in JSON
test('JSON rendering gives each node the statuses, origins, reasons and evidence the check reports', async t => {
  const { root, mapFile, cli, mcp, checkBoth } = await fixture(t);
  await writeFile(mapFile, testedMap);
  await linkTests(root, 'alerts.test.mjs', ['alerts / Badge counts mentions']);
  const { statuses } = report(await checkBoth('alerts'));
  const rendered = await cli('maps', 'render', 'alerts', '--format', 'json');
  assert.equal(rendered.code, 0, JSON.stringify(rendered.error));
  assert.deepEqual(Object.fromEntries(rendered.json.nodes.map(node => [node.id, node.status])), statuses);
  assert.deepEqual(rendered.json.fixes, []);
  assert.deepEqual(await mcp('render_map', { map: 'alerts', format: 'json' }), rendered.json);
  const fixed = await fixture(t, 'pigeon-status');
  const json = (await fixed.cli('maps', 'render', 'alerts', '--format', 'json')).json;
  assert.deepEqual(json.fixes, [{ from: 'two-popups', to: 'one-popup' }]);
  assert.deepEqual(Object.fromEntries(json.nodes.map(node => [node.id, node.status])), report(await fixed.checkBoth('alerts')).statuses);
});

// spec: behavior-maps / Render a map with a fix
test('a diagram colours declared statuses, outlines untested states, draws the fix edge and keys what is present', async t => {
  const { root, cli, mcp, mapFile, checkBoth } = await fixture(t, 'pigeon-status');
  const rendered = await cli('maps', 'render', 'alerts');
  assert.equal(rendered.json.diagram, statusGolden);
  assert.deepEqual(await mcp('render_map', { map: 'alerts' }), rendered.json);
  assert.ok((await readFile(mapFile, 'utf8')).includes(statusGolden.trimEnd()), 'the fixture carries its written diagram');
  const lines = statusGolden.split('\n');
  const styleOf = state => lines.find(line => line.startsWith(`  classDef st_${state} `));
  const members = state => lines.find(line => line.startsWith('  class ') && line.endsWith(` st_${state}`))?.slice(8, -(` st_${state}`.length)).split(',');
  assert.deepEqual([members('works'), members('issue'), members('fixed'), members('untested')], [['n_badge'], ['n_two_popups'], ['n_one_popup'], ['n_dot', 'n_watch']]);
  assert.match(styleOf('works'), /fill:#e5e7eb,stroke:#6b7280/);
  assert.match(styleOf('issue'), /fill:#fee2e2,stroke:#dc2626/);
  assert.match(styleOf('fixed'), /fill:#dcfce7,stroke:#16a34a/);
  assert.match(styleOf('untested'), /fill:#ffffff,stroke:#6b7280,stroke-dasharray/);
  assert.equal(styleOf('tested'), undefined);
  assert.ok(lines.includes('  n_two_popups -. "with the fix" .-> n_one_popup'));
  const key = lines.slice(lines.indexOf('  subgraph status_key["Key"]') + 1, lines.indexOf('  end'));
  assert.deepEqual(key, ['    direction LR', '    key_works("Works"):::st_works', '    key_issue("Problem TLA+ found"):::st_issue', '    key_fixed("Fixed"):::st_fixed',
    '    key_untested("No tests yet (derived)"):::st_untested', '    key_works ~~~ key_issue ~~~ key_fixed ~~~ key_untested']);
  assert.ok(statusGolden.endsWith('  end\n'));

  // A linked test outlines its state as tested, keyed as derived; the written diagram is then outdated.
  await linkTests(root, 'watch.test.mjs', ['alerts / Watch tap when away']);
  const outdated = report(await checkBoth('alerts'));
  assert.deepEqual(outdated.warnings.map(({ code }) => code), ['diagram_outdated']);
  const tested = (await cli('maps', 'render', 'alerts')).json.diagram;
  assert.ok(tested.includes('  class n_watch st_tested\n') && tested.includes('  class n_dot st_untested\n'));
  assert.ok(tested.includes('    key_tested("Has linked tests (derived)"):::st_tested\n    key_untested("No tests yet (derived)"):::st_untested\n'));
  assert.match(tested, /classDef st_tested fill:#ffffff,stroke:#6b7280,color:#111827\n/);
});

// spec: behavior-maps / Render a map with a fix
test('status text from the map is drawn only as escaped text in the key, and notes and evidence never appear', async t => {
  const { cli, mcp, editMap, checkBoth } = await fixture(t, 'pigeon-status');
  const finder = `Ann's "click" test: 100% & #2 end`;
  await editMap(text => text.replace('finder: TLA+', `finder: '${finder.replace(/'/g, "''")}'`)
    .replace('note: Laptop and tablet both alert when both apps are open', "note: '%%{init: {\"theme\": \"dark\"}}%% click n_dot call alert()'")
    .replace('evidence: [models/Alerts.tla, "#212"]', 'evidence: [models/Alerts.tla, "https://example.com/%%7Binit%7D"]'));
  const checked = report(await checkBoth('alerts'));
  assert.deepEqual(checked.errors, []);
  const { diagram } = (await cli('maps', 'render', 'alerts')).json;
  assert.deepEqual(await mcp('render_map', { map: 'alerts' }), { map: 'alerts', format: 'mermaid', diagram });
  assert.ok(diagram.includes(`    key_issue("Problem Ann's #quot;#99;lick#quot; test#58; 100#37; #38; #35;2 #101;nd found"):::st_issue\n`), diagram);
  assert.doesNotMatch(diagram, /%%|init|alert\(|example\.com|Alerts\.tla/);
  // Every classDef and class line is fixed text.
  for (const line of diagram.split('\n').filter(line => /^\s*class(?:Def)?\s/.test(line))) assert.match(line, /^  class(?:Def st_[a-z]+ [a-z0-9:#,. -]+| [a-z_,]+ st_[a-z]+)$/, line);
  // A finder is drawn, so it is linted like a label.
  await editMap(text => text.replace(/finder: '.*'/, "finder: '%%{init}%% TLC'"));
  const flagged = report(await checkBoth('alerts'));
  assert.deepEqual(flagged.errors.map(({ code, element }) => [code, element]), [['label', 'two-popups']]);
});

// The upstream fixture's entries in listing order: files by path, entries in file order.
const LID_ENTRIES = [
  ['AUTH-UI-001', 'implemented', 'docs/intent/auth/auth-specs.md', 'User Authentication / AUTH-UI-001'],
  ['AUTH-UI-002', 'implemented', 'docs/intent/auth/auth-specs.md', 'User Authentication / AUTH-UI-002'],
  ['AUTH-API-001', 'gap', 'docs/intent/auth/auth-specs.md', 'User Authentication / AUTH-API-001'],
  ['AUTH-API-002', 'deferred', 'docs/intent/auth/auth-specs.md', 'User Authentication / AUTH-API-002'],
  ['LID-CORE-001', 'implemented', 'docs/intent/linked-intent-dev/core/core-specs.md', 'Triggering / LID-CORE-001'],
  ['LID-CORE-002', 'implemented', 'docs/intent/linked-intent-dev/core/core-specs.md', 'Triggering / LID-CORE-002'],
  ['LID-CORE-003', 'implemented', 'docs/intent/linked-intent-dev/core/core-specs.md', 'Triggering / LID-CORE-003'],
  ['LID-CORE-004', 'implemented', 'docs/intent/linked-intent-dev/core/core-specs.md', 'Triggering / LID-CORE-004'],
  ['CART-UI-001', 'none', 'docs/specs/cart-specs.md', 'EARS Requirement Patterns / CART-UI-001']];
const lidListing = async (cli, mcp) => {
  const listed = await cli('maps', 'behaviors', '--source', 'lid');
  assert.equal(listed.code, 0, JSON.stringify(listed.error));
  assert.deepEqual(await mcp('list_behaviors', { source: 'lid' }), listed.json);
  return listed;
};

// spec: behavior-sources / Upstream entry forms
test('linked-intent entries in backticked, plain and markerless forms are listed with ID, text, marker and file', async t => {
  const { root, cli, mcp } = await fixture(t, 'lid');
  const listed = await lidListing(cli, mcp);
  assert.deepEqual(listed.json.source, { kind: 'lid' });
  assert.deepEqual(listed.json.skipped, []);
  assert.deepEqual(listed.json.behaviors.map(({ id, marker, file, title }) => [id, marker, file, title]), LID_ENTRIES);
  const byId = Object.fromEntries(listed.json.behaviors.map(behavior => [behavior.id, behavior]));
  for (const behavior of listed.json.behaviors) {
    assert.equal(behavior.kind, 'entry');
    assert.match(behavior.fingerprint, /^[0-9a-f]{12}$/);
  }
  assert.equal(byId['LID-CORE-001'].text, 'When a prompt proposes a change to project code or specifications, the system SHALL consult the linked-intent-dev workflow. ' +
    'The skill errs toward over-triggering, since an over-triggered consult is cheap and an under-triggered one lets drift accumulate.');
  assert.equal(byId['AUTH-API-002'].text, 'Where multi-factor authentication is enabled, the system shall require a second factor.');
  assert.equal(byId['CART-UI-001'].text, 'The system shall display the item count in the cart icon.');
  // An example inside a code block is not an entry, nor is a non-list line such as **LLD**.
  assert.ok(!JSON.stringify(listed.json).includes('CART-UI-002'));
  assert.equal((await lidListing(cli, mcp)).stdout, listed.stdout);

  // The marker is not part of the text: implementing an entry keeps its fingerprint; editing it doesn't.
  const auth = join(root, 'docs/intent/auth/auth-specs.md');
  await writeFile(auth, (await readFile(auth, 'utf8')).replace('- [ ] **AUTH-API-001**', '- `[x]` **AUTH-API-001**').replace(/\n/g, '\r\n'));
  const implemented = Object.fromEntries((await lidListing(cli, mcp)).json.behaviors.map(behavior => [behavior.id, behavior]));
  assert.equal(implemented['AUTH-API-001'].marker, 'implemented');
  assert.equal(implemented['AUTH-API-001'].fingerprint, byId['AUTH-API-001'].fingerprint);
  await writeFile(auth, (await readFile(auth, 'utf8')).replace('every authenticated API request.', 'every authenticated API request,\r\n  including retries.'));
  const edited = Object.fromEntries((await lidListing(cli, mcp)).json.behaviors.map(behavior => [behavior.id, behavior]));
  assert.equal(edited['AUTH-API-001'].text, 'The system shall validate JWT tokens on every authenticated API request,\nincluding retries.');
  assert.notEqual(edited['AUTH-API-001'].fingerprint, byId['AUTH-API-001'].fingerprint);
  assert.equal(edited['AUTH-API-002'].fingerprint, byId['AUTH-API-002'].fingerprint);
});

// spec: behavior-sources / Duplicate linked-intent ID
test('a linked-intent ID defined in two files fails with INVALID_SOURCE naming the ID and both files', async t => {
  const { root, cli, mcp, checkBoth } = await fixture(t, 'lid');
  await writeFile(join(root, 'docs/specs/auth.md'), '## Sign-in\n\n- `[ ]` **AUTH-UI-001**: The system shall show a sign-in link in the header.\n');
  const listed = await cli('maps', 'behaviors', '--source', 'lid');
  assert.equal(listed.code, 1);
  assert.equal(listed.error.code, 'INVALID_SOURCE');
  assert.match(listed.error.message, /AUTH-UI-001/);
  assert.match(listed.error.message, /docs\/intent\/auth\/auth-specs\.md:3/);
  assert.match(listed.error.message, /docs\/specs\/auth\.md:3/);
  assert.deepEqual((await mcp('list_behaviors', { source: 'lid' })).error, listed.error);
  // A map over the source fails the same way rather than resolving either entry.
  await mkdir(join(root, 'maps'));
  await writeFile(join(root, 'maps/sign-in.md'), mapText('Signing in', `
version: 1
source: { kind: lid }
scope: [AUTH-UI]
nodes:
  - { id: home, kind: start, label: You open the home screen }
  - { id: button, label: A login button shows, cites: [AUTH-UI-001] }
transitions:
  - { from: home, to: button }`));
  const checked = await checkBoth('sign-in');
  assert.equal(checked.error.code, 'INVALID_SOURCE');
});

// spec: behavior-maps / Linked-intent scope
test('a map over linked-intent entries cites them by ID, scopes them by ID prefix and renders them', async t => {
  const { root, cli, mcp, checkBoth } = await fixture(t, 'lid');
  await mkdir(join(root, 'maps'));
  const file = join(root, 'maps/sign-in.md');
  const write = (scope, cites) => writeFile(file, mapText('Signing in', `
version: 1
source: { kind: lid }
scope: [${scope}]
nodes:
  - { id: home, kind: start, label: You open the home screen }
  - { id: button, label: A login button shows, cites: [${cites}] }
  - { id: done, kind: end, label: You can sign in }
transitions:
  - { from: home, to: button }
  - { from: button, to: done }`));
  await write('AUTH-UI', 'AUTH-UI-001');
  const checked = report(await checkBoth('sign-in'), 'sign-in');
  assert.equal(checked.valid, true, JSON.stringify(checked.errors));
  assert.deepEqual(checked.warnings.map(({ code, element }) => [code, element]), [['uncovered', 'AUTH-UI-002'], ['unpinned', 'button']]);
  const rendered = await cli('maps', 'render', 'sign-in', '--format', 'json');
  assert.deepEqual(rendered.json.nodes[1].cites, [{ id: 'AUTH-UI-001', kind: 'entry', title: 'User Authentication / AUTH-UI-001', fingerprint: (await lidListing(cli, mcp)).json.behaviors[0].fingerprint, pin: 'unpinned' }]);
  assert.deepEqual(await mcp('render_map', { map: 'sign-in', format: 'json' }), rendered.json);
  // A prefix is whole segments: AUTH-U names nothing; an unknown ID is an unknown citation.
  await write('AUTH-U', 'AUTH-UI-009');
  const wrong = report(await checkBoth('sign-in'), 'sign-in');
  assert.deepEqual(wrong.errors.map(({ code, element }) => [code, element]), [['unknown_citation', 'button'], ['unknown_citation', 'scope']]);
  assert.match(wrong.errors[0].message, /AUTH-UI-009, which names no linked-intent entry/);
});

test('a linked-intent map pins its entries, goes stale when an entry\'s text changes and not when only its marker does', async t => {
  const { root, cli, mcp, checkBoth } = await fixture(t, 'lid');
  await mkdir(join(root, 'maps'));
  const file = join(root, 'maps/sign-in.md');
  const map = mapText('Signing in', `
version: 1
source: { kind: lid }
scope: [AUTH-UI]
nodes:
  - { id: home, kind: start, label: You open the home screen }
  - { id: button, label: A login button shows, cites: [AUTH-UI-001] }
  - { id: form, label: A sign-in form opens, cites: [AUTH-UI-002] }
  - { id: done, kind: end, label: You can sign in }
transitions:
  - { from: home, to: button }
  - { from: button, to: form }
  - { from: form, to: done }`);
  await writeFile(file, map);
  const pinState = async () => {
    const json = (await cli('maps', 'render', 'sign-in', '--format', 'json')).json;
    assert.deepEqual(await mcp('render_map', { map: 'sign-in', format: 'json' }), json);
    return json.nodes.flatMap(node => node.cites.map(cite => [cite.id, cite.pin]));
  };
  assert.deepEqual(report(await checkBoth('sign-in'), 'sign-in').warnings.map(({ code, element }) => [code, element]), [['unpinned', 'button'], ['unpinned', 'form']]);
  assert.equal((await cli('maps', 'pin', 'sign-in')).json.written, true);
  const fingerprints = Object.fromEntries((await lidListing(cli, mcp)).json.behaviors.map(behavior => [behavior.id, behavior.fingerprint]));
  const pinned = await readFile(file, 'utf8');
  assert.equal(pinned, map.replace('\n```\n', `\npins:\n  AUTH-UI-001: ${fingerprints['AUTH-UI-001']}\n  AUTH-UI-002: ${fingerprints['AUTH-UI-002']}\n\`\`\`\n`));
  assert.deepEqual(report(await checkBoth('sign-in'), 'sign-in').warnings, []);
  assert.deepEqual(await pinState(), [['AUTH-UI-001', 'current'], ['AUTH-UI-002', 'current']]);

  // Ticking an entry's marker keeps it current; editing its text makes it stale until pinned again.
  const auth = join(root, 'docs/intent/auth/auth-specs.md');
  const spec = await readFile(auth, 'utf8');
  const entry = spec.split('\n').find(line => line.includes('**AUTH-UI-002**'));
  await writeFile(auth, spec.replace(entry, entry.replace(/\[x\]/, '[ ]')));
  assert.notEqual(await readFile(auth, 'utf8'), spec);
  assert.deepEqual(report(await checkBoth('sign-in'), 'sign-in').warnings, []);
  await writeFile(auth, spec.replace(entry, `${entry} Also on small screens.`));
  const stale = report(await checkBoth('sign-in'), 'sign-in');
  assert.deepEqual(stale.warnings.map(({ code, element }) => [code, element]), [['stale', 'form']]);
  assert.match(stale.warnings[0].message, /AUTH-UI-002/);
  assert.deepEqual(await pinState(), [['AUTH-UI-001', 'current'], ['AUTH-UI-002', 'stale']]);
  assert.equal((await cli('maps', 'pin', 'sign-in')).json.written, true);
  assert.deepEqual(report(await checkBoth('sign-in'), 'sign-in').warnings, []);
  assert.equal((await cli('maps', 'pin', 'sign-in')).json.written, false);
});

test('fenced code at any indentation is never an entry, and an entry-like item that does not parse is reported', async t => {
  const { root, cli, mcp } = await fixture(t, 'lid');
  await writeFile(join(root, 'docs/specs/factors-specs.md'), [
    '## Second factor', '',
    '- [x] **2FA-001**: Require a second factor.', '',
    '    ```markdown',
    '    - [x] **EXAMPLE-003**: This is code, not intent.',
    '    - [x] **AUTH-UI-001**: A duplicate only in an example.',
    '    ```', '',
    '  - `[D]` **2FA-002**: Remember a trusted device',
    '    for thirty days.',
    '- An example that never closes:',
    '  ~~~~',
    '  - **EXAMPLE-004**: Still code.',
    '  ~~~',
    '  - **EXAMPLE-005**: Still code: the closing fence is too short.',
    '- [ ] **2FA-003**: Listed once the item holding the open fence ends.',
    '- [X] **2FA-004**: An upper-case X is no marker.',
    '- [x] **2fa-005**: Lower case is no ID.',
    '- **Notes**: Not an ID, and not reported.', ''].join('\n'));
  const listed = await lidListing(cli, mcp);
  const added = listed.json.behaviors.filter(behavior => behavior.file === 'docs/specs/factors-specs.md');
  assert.deepEqual(added.map(({ id, marker, text }) => [id, marker, text]), [
    ['2FA-001', 'implemented', 'Require a second factor.'],
    ['2FA-002', 'deferred', 'Remember a trusted device\nfor thirty days.'],
    ['2FA-003', 'gap', 'Listed once the item holding the open fence ends.']]);
  assert.ok(!JSON.stringify(listed.json.behaviors).includes('EXAMPLE-'));
  assert.deepEqual(listed.json.skipped.map(({ file, line, id }) => [file, line, id]), [
    ['docs/specs/factors-specs.md', 18, '2FA-004'], ['docs/specs/factors-specs.md', 19, '2fa-005']]);
  assert.match(listed.json.skipped[0].reason, /not a status marker/);
  assert.match(listed.json.skipped[1].reason, /not a linked-intent ID/);
});

test('code blocks opened on a list line, indented at the top level or in a block quote hold no entries', async t => {
  const { root, cli, mcp } = await fixture(t, 'lid');
  await writeFile(join(root, 'docs/specs/examples-specs.md'), [
    '## Examples', '',
    '    ```',
    '    - [x] **A-001**: Indented code at the top level, not a fence that never closes.', '',
    '- [x] **A-001**: The real entry.',
    '- ```markdown',
    '  - [x] **A-001**: An example opened on a list line.',
    '  ```',
    '1. ```',
    '   - [x] **A-001**: An example in an ordered item.',
    '   ```',
    '- Nested:',
    '  - ```',
    '    - [x] **A-001**: An example in a nested item.',
    '    ```', '',
    '> ```',
    '> - [x] **A-001**: An example in a block quote.',
    '> ```', '',
    '> - Quoted list:',
    '>   ```',
    '>   - [x] **A-001**: An example in a list in a block quote.',
    '>   ```', '',
    '- [ ] **A-002**: Listed: nothing above swallowed it.',
    '- [x] **ＡＵＴＨ-００１**: Full-width letters are no ID.', ''].join('\n'));
  const listed = await lidListing(cli, mcp);
  const added = listed.json.behaviors.filter(behavior => behavior.file === 'docs/specs/examples-specs.md');
  assert.deepEqual(added.map(({ id, marker, text }) => [id, marker, text]), [
    ['A-001', 'implemented', 'The real entry.'], ['A-002', 'gap', 'Listed: nothing above swallowed it.']]);
  assert.deepEqual(listed.json.skipped.map(({ file, line, id }) => [file, line, id]), [['docs/specs/examples-specs.md', 28, 'ＡＵＴＨ-００１']]);
  // A label that only looks like an ID in another script is reported too, even without a marker.
  await writeFile(join(root, 'docs/specs/examples-specs.md'), '- **ＡＵＴＨ-００２**: Unmarked.\n- **Notes**: Not reported.\n');
  assert.deepEqual((await lidListing(cli, mcp)).json.skipped.map(({ id }) => id), ['ＡＵＴＨ-００２']);
});

test('only top-level headings title entries, and an entry underlined into a heading is still an entry', async t => {
  const { root, cli, mcp } = await fixture(t, 'lid');
  await writeFile(join(root, 'docs/specs/headings-specs.md'), [
    '## Real', '',
    '- [x] **A-001**: Underlined by a rule.',
    '  ---',
    '- [ ] **A-002**: Underlined twice.',
    '  ===',
    '- [x] **A-003**: After the underlines.', '',
    '> ## Quoted',
    '- **A-004**: After a quoted heading.', '',
    '- ## Inside an item',
    '- [D] **A-005**: After a heading inside an item.', ''].join('\n'));
  const listed = await lidListing(cli, mcp);
  const added = listed.json.behaviors.filter(behavior => behavior.file === 'docs/specs/headings-specs.md');
  assert.deepEqual(added.map(({ id, marker, title, text }) => [id, marker, title, text]), [
    ['A-001', 'implemented', 'Real / A-001', 'Underlined by a rule.'],
    ['A-002', 'gap', 'Real / A-002', 'Underlined twice.'],
    ['A-003', 'implemented', 'Real / A-003', 'After the underlines.'],
    ['A-004', 'none', 'Real / A-004', 'After a quoted heading.'],
    ['A-005', 'deferred', 'Real / A-005', 'After a heading inside an item.']]);
  assert.deepEqual(listed.json.skipped, []);
});

test('the lid source never follows a symlink and takes no store', async t => {
  const { base, root, cli, mcp, checkBoth } = await fixture(t, 'lid');
  const outside = join(base, 'outside');
  await mkdir(join(outside, 'deep'), { recursive: true });
  await writeFile(join(outside, 'outside-specs.md'), '- [x] **OUT-001**: Outside the repository.\n');
  await writeFile(join(outside, 'deep/deep-specs.md'), '- [x] **OUT-002**: Outside the repository too.\n');
  await symlink(join(outside, 'outside-specs.md'), join(root, 'docs/specs/linked.md'));
  await symlink(join(outside, 'deep'), join(root, 'docs/intent/deep'));
  const listed = await lidListing(cli, mcp);
  assert.deepEqual(listed.json.skipped, [{ file: 'docs/intent/deep', reason: 'symlink' }, { file: 'docs/specs/linked.md', reason: 'symlink' }]);
  assert.deepEqual(listed.json.behaviors.map(behavior => behavior.id), LID_ENTRIES.map(([id]) => id));
  await rm(join(root, 'docs'), { recursive: true });
  await symlink(outside, join(root, 'docs'));
  const linked = await lidListing(cli, mcp);
  assert.deepEqual(linked.json, { root, source: { kind: 'lid' }, behaviors: [], skipped: [{ file: 'docs', reason: 'symlink' }] });

  const stored = await cli('maps', 'behaviors', '--source', 'lid', '--store', 'shared');
  assert.equal(stored.error.code, 'INVALID_INPUT');
  assert.match(stored.error.message, /store applies only to the openspec source/);
  assert.deepEqual((await mcp('list_behaviors', { source: 'lid', store: 'shared' })).error, stored.error);
  await mkdir(join(root, 'maps'));
  await writeFile(join(root, 'maps/sign-in.md'), mapText('Signing in', `
version: 1
source: { kind: lid, store: shared }
scope: [AUTH]
nodes:
  - { id: home, kind: start, label: You open the home screen }
transitions: []`));
  const checked = report(await checkBoth('sign-in'), 'sign-in');
  assert.deepEqual(checked.errors.map(({ code, element }) => [code, element]), [['schema', 'source']]);
});

// The map's text with its pins entry taken out, to show pinning changed nothing else.
const withoutPins = text => text.replace(/^pins:\r?\n(?: {2}.*\r?\n)*/m, '');
const pinWarnings = map => map.warnings.filter(entry => !notPin(entry)).map(({ code, element }) => [code, element]);

// spec: behavior-maps / Spec changed after pinning
test('a cited scenario edited after pinning is stale in the check and the JSON until pinned again', async t => {
  const { cli, mcp, mapFile, specFile, original, editMap, checkBoth } = await fixture(t);
  const spec = await readFile(specFile, 'utf8');
  await editMap(text => text.replace('cites: [alerts / Room post without a mention]', 'cites: [alerts / Quiet dot for a room post]'));
  const edited = await readFile(mapFile, 'utf8');
  assert.deepEqual(pinWarnings(report(await checkBoth('alerts'))), [['unpinned', 'dot']]);
  const pinned = await cli('maps', 'pin', 'alerts');
  assert.deepEqual(pinned.json, { map: 'alerts', file: 'maps/alerts.md', written: true });
  const afterPin = await readFile(mapFile, 'utf8');
  assert.equal(withoutPins(afterPin), withoutPins(edited));
  assert.ok(afterPin.includes('  alerts / Quiet dot for a room post: '));
  assert.ok(!afterPin.includes('alerts / Room post without a mention:'), 'a pin nothing cites is dropped');
  assert.deepEqual(report(await checkBoth('alerts')).warnings, []);

  await writeFile(specFile, spec.replace('a dot appears beside the room', 'a grey dot appears beside the room'));
  const stale = report(await checkBoth('alerts'));
  assert.equal(stale.valid, true);
  assert.deepEqual(pinWarnings(stale), [['stale', 'dot']]);
  assert.match(stale.warnings[0].message, /alerts \/ Quiet dot for a room post/);
  const pins = cites => Object.fromEntries(cites.flatMap(node => node.cites.map(cite => [`${node.id}: ${cite.id}`, cite.pin])));
  const json = (await cli('maps', 'render', 'alerts', '--format', 'json')).json;
  assert.deepEqual(await mcp('render_map', { map: 'alerts', format: 'json' }), json);
  assert.deepEqual(pins(json.nodes), { 'dot: alerts / Quiet dot for a room post': 'stale', 'badge: alerts / Mention badge': 'current' });
  assert.equal(await readFile(mapFile, 'utf8'), afterPin, 'checking and rendering never write');

  assert.equal((await cli('maps', 'pin', 'alerts')).json.written, true);
  assert.equal(withoutPins(await readFile(mapFile, 'utf8')), withoutPins(edited));
  assert.deepEqual(report(await checkBoth('alerts')).warnings, []);
  assert.deepEqual(pins((await cli('maps', 'render', 'alerts', '--format', 'json')).json.nodes),
    { 'dot: alerts / Quiet dot for a room post': 'current', 'badge: alerts / Mention badge': 'current' });

  // Pinning an unpinned map adds only the pins entry, in citation order, whatever the line endings.
  await writeFile(specFile, spec);
  for (const eol of ['\n', '\r\n']) {
    await writeFile(mapFile, withoutPins(original).replace(/\n/g, eol));
    assert.deepEqual(pinWarnings(report(await checkBoth('alerts'))), [['unpinned', 'dot'], ['unpinned', 'badge']]);
    assert.equal((await cli('maps', 'pin', 'alerts')).json.written, true);
    assert.equal(await readFile(mapFile, 'utf8'), original.replace(/\n/g, eol));
  }
  // Pins are edited in place: the pins line and every comment stay, a stale value is replaced, a pin
  // nothing cites loses its line and a new one follows the last; pinning again changes nothing.
  const [, dotPin, badgePin] = original.match(/pins:\n {2}alerts \/ Room post without a mention: ([0-9a-f]{12})\n {2}alerts \/ Mention badge: ([0-9a-f]{12})\n/);
  const pinsText = original.match(/pins:\n(?: {2}.*\n)*/)[0];
  const commented = original.replace('scope: [alerts]', 'scope: [alerts]  # the whole capability');
  const withPins = text => commented.replace(pinsText, text);
  const pinTwice = async (before, after) => {
    await writeFile(mapFile, before);
    assert.equal((await cli('maps', 'pin', 'alerts')).json.written, true);
    assert.equal(await readFile(mapFile, 'utf8'), after);
    assert.deepEqual(report(await checkBoth('alerts')).warnings, []);
    assert.equal((await cli('maps', 'pin', 'alerts')).json.written, false);
    assert.equal(await readFile(mapFile, 'utf8'), after);
  };
  await writeFile(mapFile, withPins('pins:  # reviewed in October\n  alerts / Room post without a mention: abcdefabcdef  # first pass\n  alerts / Gone: abcdefabcdef\n'));
  assert.deepEqual(pinWarnings(report(await checkBoth('alerts'))), [['stale', 'dot'], ['unpinned', 'badge']]);
  await pinTwice(await readFile(mapFile, 'utf8'),
    withPins(`pins:  # reviewed in October\n  alerts / Room post without a mention: ${dotPin}  # first pass\n  alerts / Mention badge: ${badgePin}\n`));
  // A flow-style pins value stays one flow mapping on its line, its comment kept.
  await pinTwice(withPins('pins: { alerts / Room post without a mention: abcdefabcdef } # reviewed\n'),
    withPins(`pins: { alerts / Room post without a mention: ${dotPin}, alerts / Mention badge: ${badgePin} } # reviewed\n`));
  // New pins go after the last key, before a document end marker and trailing comments.
  await pinTwice(withPins('...\n# end of the map\n'), withPins(`${pinsText}...\n# end of the map\n`));
});

test('pinning keeps comments in a multi-line flow pins value, matches the file indentation and drops pins when nothing is cited', async t => {
  const { cli, mapFile, original, checkBoth } = await fixture(t);
  const [, dotPin, badgePin] = original.match(/pins:\n {2}alerts \/ Room post without a mention: ([0-9a-f]{12})\n {2}alerts \/ Mention badge: ([0-9a-f]{12})\n/);
  const pinsText = original.match(/pins:\n(?: {2}.*\n)*/)[0];
  const pinTwice = async (before, after) => {
    await writeFile(mapFile, before);
    assert.equal((await cli('maps', 'pin', 'alerts')).json.written, true);
    assert.equal(await readFile(mapFile, 'utf8'), after);
    const checked = report(await checkBoth('alerts'));
    assert.deepEqual([checked.valid, checked.errors, pinWarnings(checked)], [true, [], []]);
    assert.equal((await cli('maps', 'pin', 'alerts')).json.written, false);
    assert.equal(await readFile(mapFile, 'utf8'), after);
  };
  const flow = (dot, badge) => `pins: {  # reviewed\n  alerts / Room post without a mention: ${dot},  # the dot\n  alerts / Mention badge: ${badge}  # the badge\n}\n`;
  await pinTwice(original.replace(pinsText, flow('abcdefabcdef', 'abcdefabcdef')), original.replace(pinsText, flow(dotPin, badgePin)));

  // A block indented four spaces a level gets its new pins indented four spaces too.
  const block = original.slice(original.indexOf('```yaml map\n'), original.indexOf('```\n\n<!--'));
  const wide = original.replace(block, block.replace(/^( +)/gm, '  $1'));
  assert.ok(wide.includes('\npins:\n    alerts / Room post without a mention: '));
  await pinTwice(withoutPins(wide), wide);

  // A map that cites nothing loses its pins entirely, wherever the key is, keeping comment lines.
  const bare = pins => mapText('Nothing cited', `
version: 1
source: { kind: openspec }
scope: [alerts / Mention badge]
${pins.middle ?? ''}nodes:
  - { id: posted, kind: start, label: A teammate posts }
  - { id: seen, kind: end, label: You've seen it }
transitions:
  - { from: posted, to: seen }
${pins.last ?? ''}`);
  const stalePins = 'pins:  # reviewed\n  alerts / Mention badge: abcdefabcdef\n  # between the pins\n  alerts / Gone: abcdefabcdef\n';
  for (const where of ['last', 'middle']) {
    await pinTwice(bare({ [where]: stalePins }), bare({ [where]: '  # between the pins\n' }));
  }
});

// spec: behavior-maps / Pin and render converge
test('pin, check, render and check converge, and pinning and rendering again change nothing', async t => {
  const { cli, mapFile, original, checkBoth } = await fixture(t);
  await writeFile(mapFile, withoutPins(original).replace('label: The room shows a number badge', 'label: A number badge appears on the room'));
  assert.deepEqual(codes(report(await checkBoth('alerts')).warnings), ['unpinned', 'unpinned', 'diagram_outdated']);
  assert.equal((await cli('maps', 'pin', 'alerts')).json.written, true);
  assert.deepEqual(codes(report(await checkBoth('alerts')).warnings), ['diagram_outdated']);
  assert.equal((await cli('maps', 'render', 'alerts', '--write')).json.written, true);
  const second = await checkBoth('alerts');
  assert.deepEqual(report(second).warnings, []);
  assert.equal((await cli('maps', 'check', 'alerts', '--strict')).code, 0);
  const converged = await readFile(mapFile, 'utf8');
  assert.equal((await cli('maps', 'pin', 'alerts')).json.written, false);
  assert.equal((await cli('maps', 'render', 'alerts', '--write')).json.written, false);
  assert.equal(await readFile(mapFile, 'utf8'), converged);
});

// spec: behavior-maps / Pinning a flow-style map
test('pinning is CLI-only, needs an explicit root and refuses a map it cannot pin without other changes', async t => {
  const { root, env, cli, mcp, mapFile, editMap } = await fixture(t);
  assert.equal((await mcp('pin_map', { map: 'alerts' })).error.code, 'UNKNOWN_OPERATION');
  const implicit = await exec(kitHub.file, [...kitHub.args, 'maps', 'pin', 'alerts'], { cwd: root, env }).catch(error => error);
  assert.equal(JSON.parse(implicit.stderr).error.code, 'WRITE_DISABLED');
  assert.equal((await cli('maps', 'pin', 'sign-out')).error.code, 'UNKNOWN_MAP');

  await editMap(text => withoutPins(text).replace('cites: [alerts / Mention badge]', 'cites: [alerts / Badge on mention]'));
  const broken = await readFile(mapFile, 'utf8');
  const refused = await cli('maps', 'pin', 'alerts');
  assert.equal(refused.error.code, 'INVALID_INPUT');
  assert.match(refused.error.message, /maps check alerts/);
  assert.equal(await readFile(mapFile, 'utf8'), broken);

  // A block written as one flow mapping has no line of its own for pins, so it is refused.
  const block = 'version: 1\nsource: { kind: openspec }\nscope: [alerts]\nnodes:\n  - { id: posted, kind: start, label: A teammate posts }\n  - { id: badge, label: The room shows a number badge, cites: [alerts / Mention badge] }\n  - { id: seen, kind: end, label: You have seen it }\ntransitions:\n  - { from: posted, to: badge }\n  - { from: badge, to: seen }';
  const flow = mapText('Flow', JSON.stringify(parseYaml(block)));
  await writeFile(mapFile, flow);
  assert.equal((await cli('maps', 'check', 'alerts')).json.valid, true);
  const flowRefused = await cli('maps', 'pin', 'alerts');
  assert.equal(flowRefused.error.code, 'INVALID_INPUT');
  assert.match(flowRefused.error.message, /block style/);
  assert.equal(await readFile(mapFile, 'utf8'), flow);
});

// Hub maps: the fictional Brightdesk support team's hub, whose map draws a request's working
// states citing the team's concepts. Freshness is always evaluated at a given instant here.
const SUPPORT = 'brightdesk/support';
const WORKING_STATES = `${SUPPORT}:/maps/working-states`;
const workingStatesGolden = await readFile(join(fixtures, 'working-states.mermaid'), 'utf8');
const ref = concept => `${SUPPORT}:/${concept}`;
const AT = '2026-03-01T09:00:00Z';
async function brightdesk(t) {
  const context = await fixture(t, 'brightdesk');
  const hub = join(context.root, 'hubs/support');
  // Adds frontmatter lines to a concept of the hub, after its type.
  const annotate = async (concept, lines) => {
    const file = join(hub, `${concept}.md`);
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^(type: .*)$/m, `$1\n${lines}`));
  };
  return { ...context, hub, annotate, mapPath: join(hub, 'maps/working-states.md') };
}
const contextWarnings = map => map.warnings.filter(entry => entry.code === 'context_stale').map(({ element, message }) => [element, message]);

// spec: behavior-sources / List hub behaviors
test('hub behaviors are the hub\'s concepts with trust and freshness, never its maps, and inbox notes only on request', async t => {
  const { hub, cli, mcp, annotate } = await brightdesk(t);
  await annotate('policies/escalation', 'stale_after: 2026-02-01T00:00:00Z');
  await mkdir(join(hub, 'inbox'));
  await writeFile(join(hub, 'inbox/1767600000000-0f8b2c1e-1d2a-4c3b-9e8f-7a6b5c4d3e2f.md'),
    '---\ntype: Note\ntitle: Refunds take a week\nstatus: draft\ngenerated: { by: human:ana, at: 2026-01-05T09:00:00Z }\n---\n\n# Refunds take a week\n\nHeard on a call.\n');
  const at = '2026-03-01T09:00:00Z';
  const listed = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--at', at);
  assert.equal(listed.code, 0, JSON.stringify(listed.error));
  assert.deepEqual([listed.json.source, listed.json.at], [{ kind: 'hub', hub: SUPPORT }, at]);
  assert.deepEqual(listed.json.behaviors.map(({ id, kind, title, file, okf, freshness }) => [id, kind, title, file, okf.trust, freshness.action]), [
    [ref('README'), 'concept', 'Brightdesk support', 'hubs/support/README.md', 'human-reviewed', 'read'],
    [ref('policies/escalation'), 'concept', 'Escalation', 'hubs/support/policies/escalation.md', 'unverified', 'refresh'],
    [ref('policies/service-hours'), 'concept', 'Service hours', 'hubs/support/policies/service-hours.md', 'unverified', 'read'],
    [ref('policies/triage'), 'concept', 'Triage policy', 'hubs/support/policies/triage.md', 'human-reviewed', 'read']]);
  // A listing is summaries: a description, no text; --full adds each concept's whole file.
  assert.deepEqual(listed.json.behaviors.map(behavior => [behavior.description, 'text' in behavior]).slice(1, 3), [
    ['When and how a request goes to engineering.', false], ['When the team answers, and what a working day is.', false]]);
  const full = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--full', '--at', at);
  assert.deepEqual(await mcp('list_behaviors', { source: 'hub', hub: SUPPORT, full: true, at }), full.json);
  const escalation = full.json.behaviors[1];
  assert.equal(escalation.text, await readFile(join(hub, 'policies/escalation.md'), 'utf8'));
  assert.deepEqual(full.json.behaviors.map(({ text, ...summary }) => summary), listed.json.behaviors);
  // The fingerprint covers the whole concept file, frontmatter included: an edit to it changes it.
  assert.match(escalation.fingerprint, /^[0-9a-f]{12}$/);
  assert.ok(!JSON.stringify(listed.json).includes('working-states') && !JSON.stringify(listed.json).includes('Refunds'));
  assert.deepEqual(await mcp('list_behaviors', { source: 'hub', hub: SUPPORT, at }), listed.json);

  const withInbox = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--inbox', '--at', at);
  const note = withInbox.json.behaviors.filter(behavior => behavior.inbox);
  assert.deepEqual(note.map(({ id, title, okf }) => [id, title, okf.status]), [[ref('inbox/1767600000000-0f8b2c1e-1d2a-4c3b-9e8f-7a6b5c4d3e2f'), 'Refunds take a week', 'draft']]);
  assert.deepEqual(withInbox.json.behaviors.filter(behavior => !behavior.inbox), listed.json.behaviors);
  assert.deepEqual(await mcp('list_behaviors', { source: 'hub', hub: SUPPORT, inbox: true, at }), withInbox.json);

  // The hub source needs a hub of the workspace's own; hub and inbox apply only to it.
  assert.equal((await cli('maps', 'behaviors', '--source', 'hub')).error.code, 'INVALID_INPUT');
  assert.equal((await cli('maps', 'behaviors', '--source', 'hub', '--hub', 'brightdesk/sales')).error.code, 'UNKNOWN_HUB');
  assert.equal((await cli('maps', 'behaviors', '--source', 'openspec', '--hub', SUPPORT)).error.code, 'INVALID_INPUT');
  assert.equal((await mcp('list_behaviors', { source: 'lid', inbox: true })).error.code, 'INVALID_INPUT');
  assert.equal((await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--store', 'shared')).error.code, 'INVALID_INPUT');
  assert.equal((await cli('maps', 'behaviors', '--source', 'openspec', '--full')).error.code, 'INVALID_INPUT');
  // Only hub behaviors depend on the clock, so only they take an instant.
  const timeless = await cli('maps', 'behaviors', '--source', 'lid', '--at', at);
  assert.equal(timeless.error.code, 'INVALID_INPUT');
  assert.match(timeless.error.message, /only to the hub source/);
  assert.deepEqual((await mcp('list_behaviors', { source: 'lid', at })).error, timeless.error);
  assert.equal((await mcp('list_behaviors', { source: 'openspec', at })).error.code, 'INVALID_INPUT');
  assert.equal((await cli('maps', 'list', '--full')).error.code, 'INVALID_INPUT');

  await annotate('policies/escalation', 'owner: Rui');
  const edited = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--at', at);
  assert.notEqual(edited.json.behaviors[1].fingerprint, escalation.fingerprint);
  assert.equal(edited.json.behaviors[2].fingerprint, listed.json.behaviors[2].fingerprint);
  // A concept without a description is described by its first line of prose.
  await writeFile(join(hub, 'policies/rota.md'), '---\ntype: Policy\ntitle: Rota\n---\n\n# Rota\n\nTwo people are on shift at all times.\n');
  const rota = (await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--at', at)).json.behaviors.find(behavior => behavior.title === 'Rota');
  assert.equal(rota.description, 'Two people are on shift at all times.');
  await rm(join(hub, 'policies/rota.md'));

  // Summaries stay small and one line whatever the frontmatter holds; --full and read have the rest.
  const huge = 'Every request is answered. '.repeat(800);
  await writeFile(join(hub, 'policies/huge.md'), `---\ntype: Policy\ntitle: ${'Long title '.repeat(500)}\ndescription: |\n  First line.\n  ${huge}\n---\n\n# Huge\n`);
  const bounded = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--at', at);
  const entry = bounded.json.behaviors.find(behavior => behavior.file === 'hubs/support/policies/huge.md');
  for (const value of [entry.title, entry.description, entry.okf.title, entry.okf.description]) {
    assert.ok([...value].length <= 300 && !value.includes('\n'), value.slice(0, 80));
    assert.ok(value.endsWith('…'));
  }
  assert.ok(entry.description.startsWith('First line. Every request'));
  assert.ok(Buffer.byteLength(bounded.stdout) < 8000, String(Buffer.byteLength(bounded.stdout)));
  assert.deepEqual(await mcp('list_behaviors', { source: 'hub', hub: SUPPORT, at }), bounded.json);
});

// spec: behavior-sources / Reproducible freshness
test('freshness is evaluated at the instant given, which the result reports', async t => {
  const { cli, mcp, annotate } = await brightdesk(t);
  await annotate('policies/escalation', 'stale_after: 2026-03-10T00:00:00Z');
  const escalation = async at => {
    const listed = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--at', at);
    assert.equal(listed.code, 0, JSON.stringify(listed.error));
    assert.deepEqual(await mcp('list_behaviors', { source: 'hub', hub: SUPPORT, at }), listed.json);
    return [listed.json.at, listed.json.behaviors.find(behavior => behavior.id === ref('policies/escalation'))];
  };
  const [beforeAt, before] = await escalation('2026-03-09T00:00:00Z');
  const [afterAt, after] = await escalation('2026-03-11T00:00:00Z');
  assert.deepEqual([beforeAt, before.freshness.action, before.okf.stale], ['2026-03-09T00:00:00Z', 'read', false]);
  assert.deepEqual([afterAt, after.freshness.action, after.okf.stale], ['2026-03-11T00:00:00Z', 'refresh', true]);
  assert.equal(before.fingerprint, after.fingerprint);
  // An offset other than Z is the same instant, reported in UTC.
  assert.equal((await escalation('2026-03-11T01:30:00+01:30'))[0], '2026-03-11T00:00:00Z');
  // Every real date is accepted as written: the end of a short February, leap days in leap years
  // (2000, but not 1900 or 2100, below), the last instant ISO 8601 writes in four digits.
  for (const at of ['2026-02-28T09:00:00Z', '2026-02-02T00:00:00Z', '2100-02-28T00:00:00Z', '2000-02-29T00:00:00Z', '2028-02-29T12:00:00Z',
    '2026-04-30T23:59:59Z', '0050-03-01T00:00:00Z', '9999-12-31T23:59:59.999Z']) assert.equal((await escalation(at))[0], at, at);
  // Without an offset the instant would depend on the machine, so it is refused.
  // Nor is an impossible date or time, which would otherwise roll over into another instant.
  for (const at of ['2026-03-11T00:00:00', '2026-03-11', 'tomorrow', '2026-02-30T00:00:00Z', '2026-02-29T00:00:00Z', '1900-02-29T00:00:00Z',
    '2026-13-01T00:00:00Z', '2026-00-10T00:00:00Z', '2026-03-11T24:00:00Z', '2026-03-11T10:60:00Z', '2026-03-11T10:00:60Z', '2026-03-11T10:00:00+24:00',
    '2100-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '0000-01-01T00:00:00Z', '2026-03-11T10:00:00.1234Z',
    // An offset that moves the instant past year 9999 or before year 1.
    '9999-12-31T23:59:59-23:59', '0001-01-01T00:00:00+00:01']) {
    const refused = await cli('maps', 'behaviors', '--source', 'hub', '--hub', SUPPORT, '--at', at);
    assert.equal(refused.error.code, 'INVALID_INPUT', at);
    assert.deepEqual((await mcp('list_behaviors', { source: 'hub', hub: SUPPORT, at })).error, refused.error);
    const check = await cli('maps', 'check', '--at', at);
    assert.equal(check.error.code, 'INVALID_INPUT', at);
    assert.deepEqual((await mcp('check_map', { at })).error, check.error);
  }
});

// spec: behavior-maps / A team's working states
test('a hub map of a team\'s working states is listed, checked and rendered like a repository map', async t => {
  const { cli, mcp, checkBoth, mapPath } = await brightdesk(t);
  const listed = await cli('maps', 'list');
  assert.deepEqual(listed.json.maps.map(({ map, file, title, source, scope }) => ({ map, file, title, source, scope })), [
    { map: WORKING_STATES, file: 'hubs/support/maps/working-states.md', title: 'A support request', source: { kind: 'hub', hub: SUPPORT }, scope: [''] }]);
  assert.deepEqual(await mcp('list_maps'), listed.json);

  const at = '2026-03-01T09:00:00Z';
  const checked = await cli('maps', 'check', WORKING_STATES, '--strict', '--at', at);
  assert.equal(checked.code, 0);
  const { statuses, ...rest } = report(checked, WORKING_STATES);
  assert.deepEqual(rest, { map: WORKING_STATES, valid: true, errors: [], warnings: [], at });
  // A hub has no test links, so every node's derived status is unknown.
  assert.deepEqual(Object.values(statuses).map(status => [status.derived.state, status.declared]), Array(8).fill(['unknown', undefined]));
  assert.deepEqual(await mcp('check_map', { map: WORKING_STATES, at }), checked.json);
  assert.deepEqual((await cli('maps', 'check', '--at', at)).json, checked.json);

  const drawn = await cli('maps', 'render', WORKING_STATES);
  assert.equal(drawn.json.diagram, workingStatesGolden);
  assert.deepEqual(await mcp('render_map', { map: WORKING_STATES }), drawn.json);
  const json = (await cli('maps', 'render', WORKING_STATES, '--format', 'json')).json;
  assert.deepEqual(json.nodes.map(({ id, kind, label }) => [id, kind, label]).slice(0, 4), [
    ['arrives', 'start', 'A request comes in'], ['urgent', 'choice', 'Is it urgent?'],
    ['within-the-hour', 'state', 'Triage within the hour'], ['next-working-day', 'state', 'Triage on the next working day']]);
  assert.deepEqual(json.nodes[3].cites.map(({ id, kind, title, pin }) => [id, kind, title, pin]), [
    [ref('policies/triage'), 'concept', 'Triage policy', 'current'], [ref('policies/service-hours'), 'concept', 'Service hours', 'current']]);
  assert.deepEqual(await mcp('render_map', { map: WORKING_STATES, format: 'json' }), { map: WORKING_STATES, format: 'json', ...json });

  // Writing the diagram of a hub map changes only its generated block, in the hub's file.
  const original = await readFile(mapPath, 'utf8');
  await writeFile(mapPath, original.replace('label: Waiting on the customer', 'label: Waiting for the customer to reply'));
  assert.deepEqual(codes(report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).warnings), ['diagram_outdated']);
  assert.equal((await cli('maps', 'render', WORKING_STATES, '--write')).json.written, true);
  const rewritten = await readFile(mapPath, 'utf8');
  assert.equal(withoutDiagram(rewritten), withoutDiagram(original).replace('label: Waiting on the customer', 'label: Waiting for the customer to reply'));
  assert.match(rewritten, /n_waiting\("Waiting for the customer to reply"\)/);
  assert.deepEqual(report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).warnings, []);
  assert.equal((await cli('validate')).json.valid, true);

  // Inbox notes are never maps, and a concept that is not a BehaviorMap is no map.
  await mkdir(join(mapPath, '../../inbox'));
  await writeFile(join(mapPath, '../../inbox/1767600000000-0f8b2c1e-1d2a-4c3b-9e8f-7a6b5c4d3e2f.md'), original);
  assert.deepEqual((await cli('maps', 'list')).json.maps.map(map => map.map), [WORKING_STATES]);
  for (const name of [`${SUPPORT}:/inbox/1767600000000-0f8b2c1e-1d2a-4c3b-9e8f-7a6b5c4d3e2f`, ref('policies/triage'), `${SUPPORT}:/maps/missing`]) {
    const unknown = await cli('maps', 'check', name);
    assert.equal(unknown.error.code, 'UNKNOWN_MAP', name);
    assert.deepEqual((await mcp('check_map', { map: name })).error, unknown.error);
  }
});

// spec: behavior-maps / A hub map does not cover itself
test('a hub map scoped to its whole hub and citing every concept leaves nothing uncovered, maps included', async t => {
  const { hub, cli, mcp, checkBoth, mapPath } = await brightdesk(t);
  // A second map in the hub, also scoped to the whole hub.
  await writeFile(join(hub, 'maps/first-reply.md'), mapText('The first reply', `
version: 1
source: { kind: hub, hub: ${SUPPORT} }
scope: [""]
nodes:
  - { id: arrives, kind: start, label: A request comes in }
  - { id: replied, label: The customer gets a first reply, cites: [${ref('README')}, ${ref('policies/triage')}, ${ref('policies/escalation')}, ${ref('policies/service-hours')}] }
  - { id: done, kind: end, label: Done }
transitions:
  - { from: arrives, to: replied }
  - { from: replied, to: done }`));
  const checked = await checkBoth(undefined, AT);
  assert.deepEqual(checked.json.maps.map(map => [map.map, map.valid, codes(map.warnings.filter(notPin))]), [
    [`${SUPPORT}:/maps/first-reply`, true, []], [WORKING_STATES, true, []]]);
  assert.ok(!checked.json.maps.some(map => map.warnings.some(entry => entry.code === 'uncovered')));

  // Coverage still works: a concept nothing cites is uncovered, and a map can't be cited.
  const original = await readFile(mapPath, 'utf8');
  await writeFile(mapPath, original.replace('label: A request comes in, cites: [brightdesk/support:/README] }', 'label: A request comes in }'));
  assert.deepEqual(report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).warnings.filter(entry => entry.code === 'uncovered').map(({ element }) => element), [ref('README')]);
  await writeFile(mapPath, original.replace('cites: [brightdesk/support:/policies/escalation]', `cites: [brightdesk/support:/policies/escalation, ${SUPPORT}:/maps/first-reply]`));
  const citedMap = report(await checkBoth(WORKING_STATES, AT), WORKING_STATES);
  assert.deepEqual(citedMap.errors.map(({ code, element }) => [code, element]), [['unknown_citation', 'escalated']]);
  assert.match(citedMap.errors[0].message, /maps are not behaviors/);

  // A scope is a directory of the hub, or "" for all of it; only a hub source takes "".
  await writeFile(mapPath, original.replace('scope: [""]', 'scope: [policies]'));
  assert.deepEqual(report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).warnings.filter(notPin), []);
  await writeFile(mapPath, original.replace('scope: [""]', 'scope: [rotas]'));
  const unknownScope = report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).errors;
  assert.deepEqual(unknownScope.map(({ code, element }) => [code, element]), [['unknown_citation', 'scope']]);
  assert.match(unknownScope[0].message, /rotas/);
  await writeFile(mapPath, original.replace('source: { kind: hub, hub: brightdesk/support }', 'source: { kind: openspec }'));
  const notHub = report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).errors;
  assert.deepEqual(codes(notHub), ['schema']);
  assert.match(notHub[0].message, /whole hub, for the hub source only/);
  await writeFile(mapPath, original.replace('source: { kind: hub, hub: brightdesk/support }', 'source: { kind: hub }'));
  assert.match(report(await checkBoth(WORKING_STATES, AT), WORKING_STATES).errors[0].message, /hub/);
});

// spec: behavior-maps / Map cites an outdated concept
test('a hub map warns context_stale for each cited concept that is out of date or deprecated at the instant', async t => {
  const { cli, mcp, annotate } = await brightdesk(t);
  await annotate('policies/escalation', 'stale_after: 2026-03-10T00:00:00Z');
  await annotate('policies/service-hours', 'status: deprecated');
  const check = async at => {
    const checked = await cli('maps', 'check', WORKING_STATES, '--at', at);
    assert.deepEqual(await mcp('check_map', { map: WORKING_STATES, at }), checked.json);
    const map = report(checked, WORKING_STATES);
    assert.deepEqual([map.valid, map.at], [true, at]);
    return contextWarnings(map);
  };
  const earlier = await check('2026-03-09T00:00:00Z');
  assert.deepEqual(earlier.map(([element]) => element), ['next-working-day']);
  assert.match(earlier[0][1], /policies\/service-hours, which is deprecated/);
  const later = await check('2026-03-11T00:00:00Z');
  assert.deepEqual(later.map(([element]) => element), ['next-working-day', 'escalated']);
  assert.match(later[1][1], /policies\/escalation, which is out of date \(stale_after has passed, at 2026-03-10T00:00:00Z\)/);

  // A freshness rule makes an old concept due for a check: verify, also a warning.
  const hubJson = join((await cli('list')).json.root, 'hubs/support/hub.json');
  await writeFile(hubJson, JSON.stringify({ ...JSON.parse(await readFile(hubJson, 'utf8')), freshness: { types: { Policy: 'P1Y' } } }));
  const verify = await check('2027-02-01T00:00:00Z');
  assert.deepEqual(verify.map(([element]) => element), ['within-the-hour', 'next-working-day', 'next-working-day', 'waiting', 'escalated']);
  assert.match(verify[0][1], /policies\/triage, which is due for a check \(last verified more than P1Y ago/);
  // Warnings only: --strict fails on them; the report is the same.
  assert.equal((await cli('maps', 'check', WORKING_STATES, '--strict', '--at', '2026-03-09T00:00:00Z')).code, 1);
});

// spec: behavior-maps / Rendering ignores the clock
test('rendering a hub map gives the same JSON and Mermaid before and after a cited concept goes out of date', async t => {
  const { cli, mcp, annotate } = await brightdesk(t);
  // Rendering takes no instant, so this crosses a real stale_after, far enough ahead
  // for a slow machine to render first.
  const staleAt = Math.ceil(Date.now() / 1000) * 1000 + 12000;
  await annotate('policies/escalation', `stale_after: ${new Date(staleAt).toISOString().replace('.000Z', 'Z')}`);
  const render = async () => {
    const outputs = [];
    for (const format of ['json', 'mermaid']) {
      const rendered = await cli('maps', 'render', WORKING_STATES, '--format', format);
      assert.equal(rendered.code, 0, JSON.stringify(rendered.error));
      assert.deepEqual(await mcp('render_map', { map: WORKING_STATES, format }), rendered.json);
      outputs.push(rendered.stdout);
    }
    return outputs;
  };
  const before = await render();
  assert.ok(Date.now() < staleAt, 'rendered before stale_after');
  const fresh = report(await cli('maps', 'check', WORKING_STATES, '--at', new Date(staleAt - 1000).toISOString()), WORKING_STATES);
  assert.deepEqual(contextWarnings(fresh), []);
  await new Promise(resolve => setTimeout(resolve, staleAt - Date.now() + 200));
  const stale = report(await cli('maps', 'check', WORKING_STATES), WORKING_STATES);
  assert.deepEqual(contextWarnings(stale).map(([element]) => element), ['escalated']);
  const after = await render();
  assert.deepEqual(after, before);
  for (const output of after) assert.ok(!output.includes('context_stale') && !output.includes('stale_after'));
  assert.equal((await cli('maps', 'render', WORKING_STATES, '--at', '2026-03-01T00:00:00Z')).error.code, 'INVALID_INPUT');
  assert.equal((await mcp('render_map', { map: WORKING_STATES, at: '2026-03-01T00:00:00Z' })).error.code, 'INVALID_INPUT');
});

test('maps read only the workspace\'s own hubs: a mounted hub\'s map is unlisted, and checking or pinning it is UNKNOWN_MAP', async t => {
  const { base, env, cli, mcp } = await brightdesk(t);
  Object.assign(env, { HOME: join(base, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
  for (const name of ['GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_CONFIG_COUNT']) delete env[name];
  await mkdir(env.HOME);
  // Another team's repository holding the same kind of hub, map included, mounted as `partners`.
  const source = join(base, 'partners');
  await cp(join(fixtures, 'brightdesk/hubs/support'), source, { recursive: true });
  await writeFile(join(source, 'hub.json'), JSON.stringify({ ...JSON.parse(await readFile(join(source, 'hub.json'), 'utf8')), id: 'partners/support' }));
  const git = (...args) => exec('git', args, { cwd: source, env });
  await git('init', '-q', '-b', 'main');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'hub');
  const added = await cli('mounts', 'add', 'partners', `file://${source}`);
  assert.equal(added.code, 0, JSON.stringify(added.error));
  const mounted = 'partners:/maps/working-states';
  assert.equal((await cli('read', mounted)).json.hub, 'partners');

  assert.deepEqual((await cli('maps', 'list')).json.maps.map(map => map.map), [WORKING_STATES]);
  assert.deepEqual((await mcp('list_maps')).maps.map(map => map.map), [WORKING_STATES]);
  const checked = await cli('maps', 'check', mounted);
  assert.equal(checked.error.code, 'UNKNOWN_MAP');
  assert.match(checked.error.message, /partners:\/maps\/working-states.*not mounted hubs/);
  assert.deepEqual((await mcp('check_map', { map: mounted })).error, checked.error);
  assert.equal((await cli('maps', 'render', mounted)).error.code, 'UNKNOWN_MAP');
  assert.equal((await cli('maps', 'render', mounted, '--write')).error.code, 'UNKNOWN_MAP');
  assert.equal((await cli('maps', 'pin', mounted)).error.code, 'UNKNOWN_MAP');
  assert.equal((await cli('maps', 'behaviors', '--source', 'hub', '--hub', 'partners')).error.code, 'UNKNOWN_HUB');
  assert.deepEqual(report(await cli('maps', 'check', '--at', '2026-03-01T09:00:00Z'), WORKING_STATES).warnings, []);
});

test('the skill\'s working-states example passes maps check over the Brightdesk hub', async t => {
  const { cli, mapPath } = await brightdesk(t);
  const examples = [...(await readFile(join(kit, 'skills/behavior-map/SKILL.md'), 'utf8')).matchAll(/````markdown\n([\s\S]*?)````/g)].map(match => match[1]);
  const example = examples.find(text => text.includes('kind: hub'));
  assert.ok(example);
  await writeFile(mapPath, example);
  const checked = report(await cli('maps', 'check', WORKING_STATES, '--strict', '--at', AT), WORKING_STATES);
  assert.deepEqual([checked.valid, checked.errors, checked.warnings], [true, [], []]);
});

test('a hub map declares status with evidence like a repository map, beside a derived unknown', async t => {
  const { cli, mcp, checkBoth, mapPath } = await brightdesk(t);
  await writeFile(mapPath, (await readFile(mapPath, 'utf8')).replace(`  - id: waiting
    label: Waiting on the customer
    cites: [brightdesk/support:/policies/triage]`, `  - id: waiting
    label: Waiting on the customer
    cites: [brightdesk/support:/policies/triage]
    status: { state: works, evidence: [hubs/support/policies/triage.md, "#212"] }`));
  const checked = report(await checkBoth(WORKING_STATES, AT), WORKING_STATES);
  assert.deepEqual([checked.valid, codes(checked.warnings)], [true, ['diagram_outdated']]);
  assert.equal(checked.statuses.waiting.declared.state, 'works');
  assert.deepEqual(checked.statuses.waiting.declared.evidence.map(item => item.value), ['hubs/support/policies/triage.md', '#212']);
  assert.equal(checked.statuses.waiting.derived.state, 'unknown');
  const json = (await cli('maps', 'render', WORKING_STATES, '--format', 'json')).json;
  assert.deepEqual(json.nodes.find(node => node.id === 'waiting').status, checked.statuses.waiting);
  assert.deepEqual(await mcp('render_map', { map: WORKING_STATES, format: 'json' }), { map: WORKING_STATES, format: 'json', ...json });
  assert.equal((await cli('maps', 'render', WORKING_STATES, '--write')).json.written, true);
  assert.match(await readFile(mapPath, 'utf8'), /Works/);
  assert.equal((await cli('maps', 'check', WORKING_STATES, '--strict', '--at', AT)).code, 0);

  // Evidence is a path in the repository; a missing one is an error naming the state.
  await writeFile(mapPath, (await readFile(mapPath, 'utf8')).replace('hubs/support/policies/triage.md', 'hubs/support/policies/missing.md'));
  const missing = report(await checkBoth(WORKING_STATES, AT), WORKING_STATES);
  assert.deepEqual(missing.errors.map(({ code, element }) => [code, element]), [['evidence_missing', 'waiting']]);
});
