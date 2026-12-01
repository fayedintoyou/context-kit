// The core the end-to-end tests drive: this checkout under Node, or, when
// CONTEXT_KIT_TEST_BINARY names one, the single executable built from it
// (scripts/build-binary.mjs). Each entry point is `{ file, args }`, spread into a spawn:
// `exec(kitHub.file, [...kitHub.args, '--root', root, 'list'])`.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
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

// The executable's version, as it reports it.
export const VERSION = BINARY ? JSON.parse(execFileSync(BINARY, ['version'], { encoding: 'utf8',
  env: { ...process.env, XDG_DATA_HOME: join(tmpdir(), 'context-kit-test-version') } })).version : null;
// Where the executable stores its own release for a machine with this environment.
export const storedCore = env => join(
  env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? join(env.XDG_DATA_HOME, 'context-kit')
    : process.platform === 'win32' && env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'context-kit') : join(env.HOME || homedir(), '.local', 'share', 'context-kit'),
  'versions', 'fayedintoyou', 'context-kit', VERSION, process.platform === 'win32' ? 'context-kit.exe' : 'context-kit');

// The command the core writes for an entry point, as argv: this checkout's script under Node;
// from the executable, the stored executable of the workspace's release on the machine whose
// environment is given, once an install has put it there, and the executable under test until then.
export const installedCommand = (name, env) => {
  const { file, args } = entry(name);
  return [BINARY && env && existsSync(storedCore(env)) ? storedCore(env) : file, ...args];
};

// `{ skip }` for a test that needs Node itself (a preload, Node flags, the npm install path);
// docs/testing.md lists them.
export const nodeOnly = reason => ({ skip: BINARY ? `Node only: ${reason}` : false });
// `{ skip }` for a scenario about the executable; its evidence is the executable job.
export const executableOnly = { skip: BINARY ? false : 'executable only: set CONTEXT_KIT_TEST_BINARY' };
