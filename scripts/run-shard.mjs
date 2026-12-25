// Runs one shard of the test suite, or checks that the shards between them hold every test once:
//   node scripts/run-shard.mjs 2/6 [node --test options and files]   run shard 2 of 6
//   node scripts/run-shard.mjs --check 6 [files]                      every test is in exactly one of 6 shards
// Without files, `node --test` finds the tests itself, so a new test file joins every run. A top-level
// test belongs to the shard its number in its file selects (scripts/shard/shim.mjs); the test
// files are not changed. docs/testing.md has the rest.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
const preload = pathToFileURL(fileURLToPath(new URL('./shard/preload.mjs', import.meta.url))).href;
const [first, ...rest] = process.argv.slice(2);
const usage = () => { console.error('Usage: run-shard.mjs <index>/<total> [node --test arguments]\n       run-shard.mjs --check <total> [test files]'); process.exit(2); };

// Starts the runner with the shard preloaded; the shard travels in the environment.
const runner = (shard, args, env = {}) => spawnSync(process.execPath, ['--import', preload, '--test', ...args], {
  cwd: root, stdio: env.CONTEXT_KIT_TEST_LIST ? 'ignore' : 'inherit', env: { ...process.env, CONTEXT_KIT_TEST_SHARD: shard, ...env } });

// Every test, with the shard that holds it, when the suite is dealt into `total` shards.
function listed(total, files) {
  const dir = mkdtempSync(join(tmpdir(), 'context-kit-shards-'));
  try {
    const out = join(dir, 'tests.tsv');
    const result = runner(`1/${total}`, files, { CONTEXT_KIT_TEST_LIST: out });
    if (result.status !== 0) throw new Error(`Listing the tests failed (exit ${result.status}); run the files without a shard to see why`);
    return readFileSync(out, 'utf8').split('\n').filter(Boolean).map(line => line.split('\t'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// A shard in a workflow that no job runs would lose its tests without a failing check, so each shard
// matrix there must hold exactly 1/total .. total/total. release.yml lists its shards by executable.
function workflowShards() {
  const jobsOf = file => parseYaml(readFileSync(join(root, '.github/workflows', file), 'utf8')).jobs;
  const lists = Object.entries(jobsOf('checks.yml')).flatMap(([name, job]) => (job.strategy?.matrix?.shard ? [[name, job.strategy.matrix.shard]] : []));
  const builds = Object.groupBy(jobsOf('release.yml').test.strategy.matrix.include, row => row.asset);
  for (const [asset, rows] of Object.entries(builds)) lists.push([`release ${asset}`, rows.map(row => row.shard)]);
  return lists.flatMap(([name, shards]) => {
    const total = String(shards[0]).split('/')[1];
    const want = Array.from({ length: Number(total) }, (_, i) => `${i + 1}/${total}`);
    return JSON.stringify(shards.map(String)) === JSON.stringify(want) ? [] : [`${name}: shards ${shards.join(', ')} are not ${want.join(', ')}`];
  });
}

if (first === '--check') {
  const total = Number(rest[0]);
  if (!Number.isInteger(total) || total < 1) usage();
  const files = rest.slice(1);
  const problems = workflowShards();
  const all = listed(1, files).map(([, file, name]) => `${file}\t${name}`).sort();
  const dealt = listed(total, files);
  const sharded = dealt.map(([, file, name]) => `${file}\t${name}`).sort();
  if (JSON.stringify(all) !== JSON.stringify(sharded)) problems.push('the shards do not hold the same tests as the whole suite');
  const sizes = Array.from({ length: total }, (_, i) => dealt.filter(([shard]) => Number(shard) === i + 1).length);
  sizes.forEach((size, i) => { if (!size) problems.push(`shard ${i + 1}/${total} holds no tests`); });
  console.log(`${all.length} top-level tests; shard sizes ${sizes.join(' ')}`);
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
const match = /^(\d+)\/(\d+)$/.exec(first ?? '');
if (!match || Number(match[1]) < 1 || Number(match[1]) > Number(match[2])) usage();
process.exit(runner(first, rest).status ?? 1);
