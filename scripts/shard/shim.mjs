// node:test as one test file sees it while a shard runs: the same API, but a top-level test is
// registered only when it falls in the shard named by CONTEXT_KIT_TEST_SHARD ("2/6"). A file's tests are
// numbered in the order the file registers them and dealt out round-robin, from a starting point
// that depends on the file, so one file's slow tests spread over every shard and short files don't
// all land in the first. Every test is in exactly one shard.
//
// CONTEXT_KIT_TEST_LIST=<file> records "<shard>\t<file>\t<name>" for each top-level test instead
// of running it (scripts/run-shard.mjs --check uses it).
import { appendFileSync } from 'node:fs';
import { relative as relativePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import realTest, * as real from 'node:test';

export * from 'node:test';

const [index, total] = (process.env.CONTEXT_KIT_TEST_SHARD ?? '1/1').split('/').map(Number);
if (!Number.isInteger(index) || !Number.isInteger(total) || index < 1 || index > total) {
  throw new Error(`CONTEXT_KIT_TEST_SHARD must look like 2/6, not ${process.env.CONTEXT_KIT_TEST_SHARD}`);
}
const list = process.env.CONTEXT_KIT_TEST_LIST;
const file = fileURLToPath(decodeURIComponent(new URL(import.meta.url).searchParams.get('file')));
// A stable number from the file's name relative to the repository, the same on every machine.
const relative = relativePath(fileURLToPath(new URL('../../', import.meta.url)), file).replaceAll('\\', '/');
let next = [...relative].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0, 7);
const nameOf = args => (typeof args[0] === 'string' ? args[0] : args.find(arg => typeof arg === 'function')?.name || '(anonymous)');

const sharded = run => (...args) => {
  const shard = next++ % total + 1;
  if (list) { appendFileSync(list, `${shard}\t${relative}\t${nameOf(args)}\n`); return Promise.resolve(); }
  return shard === index ? run(...args) : Promise.resolve();
};
const test = Object.assign(sharded(realTest), real.test);
for (const name of ['skip', 'todo', 'only']) test[name] = sharded(realTest[name]);
export { test };
export default test;
// Hooks belong to the file's own tests, so they only run when the file runs.
const hook = run => (...args) => (list ? undefined : run(...args));
export const before = hook(real.before);
export const after = hook(real.after);
export const beforeEach = hook(real.beforeEach);
export const afterEach = hook(real.afterEach);
