// Preload that runs one shard of the suite (scripts/run-shard.mjs starts it with
// `node --import`). Every test file's `import test from 'node:test'` is served by
// shim.mjs, which registers a top-level test only when it belongs to this shard. The test
// files, their names and their assertions are untouched.
import { registerHooks } from 'node:module';

if (typeof registerHooks !== 'function') throw new Error('Running a test shard needs Node 22.15 or later (module.registerHooks)');
const shim = new URL('./shim.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    // Only the test files' own imports: the shim imports the real node:test.
    if (specifier === 'node:test' && context.parentURL && !context.parentURL.startsWith(shim)) {
      return { url: `${shim}?file=${encodeURIComponent(context.parentURL)}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
