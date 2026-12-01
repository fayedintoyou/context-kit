// The core the end-to-end tests drive: this checkout under Node, or, when
// CONTEXT_KIT_TEST_BINARY names one, the single executable built from it
// (scripts/build-binary.mjs). Each entry point is `{ file, args }`, spread into a spawn:
// `exec(kitHub.file, [...kitHub.args, '--root', root, 'list'])`.
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const kit = fileURLToPath(new URL('../../../', import.meta.url));
// Real path: the executable reports its own path with symlinks resolved.
export const BINARY = process.env.CONTEXT_KIT_TEST_BINARY ? realpathSync(resolve(process.env.CONTEXT_KIT_TEST_BINARY)) : null;

const entry = name => BINARY
  ? { file: BINARY, args: name === 'hub' ? [] : [name] }
  : { file: process.execPath, args: [join(kit, 'bin', `${name}.mjs`)] };
export const kitHub = entry('hub');
export const kitMcp = entry('mcp');
export const kitGuard = entry('merge-guard');

// The command `agents install` writes for an entry point, as argv: the core that ran it.
export const installedCommand = name => {
  const { file, args } = entry(name);
  return [file, ...args];
};

// `{ skip }` for a test that needs Node itself (a preload, Node flags, the npm install path);
// docs/testing.md lists them.
export const nodeOnly = reason => ({ skip: BINARY ? `Node only: ${reason}` : false });
// `{ skip }` for a scenario about the executable; its evidence is the executable job.
export const executableOnly = { skip: BINARY ? false : 'executable only: set CONTEXT_KIT_TEST_BINARY' };
