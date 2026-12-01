// How this core runs: from a Node checkout or installed package, or as a single executable
// built with `bun build --compile` (scripts/build-binary.mjs). The executable carries the
// core's own files (skills, addons, help references, the example hub, the OpenSpec bundle)
// and writes them once to a directory named by their digest, so everything that reads them
// from disk, links to them or records their paths works the same either way.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

// Set by the executable's entry point before anything else loads.
const embedded = globalThis.__CONTEXT_KIT_EMBEDDED__;
export const BINARY = Boolean(embedded);
const WINDOWS = process.platform === 'win32';

// Per-user data: $XDG_DATA_HOME, %LOCALAPPDATA% on Windows, otherwise ~/.local/share.
export function dataDirectory(env = process.env) {
  if (env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME)) return join(env.XDG_DATA_HOME, 'context-kit');
  if (WINDOWS && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'context-kit');
  return join(env.HOME || homedir(), '.local', 'share', 'context-kit');
}

// Windows (Defender, the indexer) can hold a freshly written file for a moment.
function renameRetrying(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return renameSync(from, to); }
    catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 20 || existsSync(join(to, '.context-kit-core'))) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// The embedded files, written once per digest. A partial write never becomes the directory:
// files go to a temporary sibling that is renamed into place, and a run that loses the race
// to another uses the winner's.
function extract() {
  const directory = join(dataDirectory(), 'core', `${embedded.version}-${embedded.digest.slice(0, 16)}`);
  const marker = join(directory, '.context-kit-core');
  const complete = () => existsSync(marker) && readFileSync(marker, 'utf8') === embedded.digest;
  if (complete()) return directory;
  const temporary = `${directory}.${process.pid}-${randomUUID()}.tmp`;
  try {
    for (const [path, { mode, data }] of Object.entries(embedded.files)) {
      const target = join(temporary, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(data, 'base64'));
      if (!WINDOWS) chmodSync(target, mode);
    }
    writeFileSync(join(temporary, '.context-kit-core'), embedded.digest);
    // An incomplete copy is moved aside before it is deleted, which narrows (to the moment
    // between the check and the move) the chance of deleting a complete one another run has
    // just put in its place.
    if (existsSync(directory) && !complete()) {
      const stale = `${directory}.${process.pid}-${randomUUID()}.stale`;
      try { renameSync(directory, stale); } catch { /* Another run moved it. */ }
      rmSync(stale, { recursive: true, force: true });
    }
    try { renameRetrying(temporary, directory); }
    catch (error) { if (!complete()) throw error; }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
  return directory;
}

// A failure to write the core's files is reported by the executable's entry point as a coded
// error before any command runs, not thrown while modules load.
export let coreFilesError = null;
function kitRoot() {
  if (!BINARY) return fileURLToPath(new URL('../', import.meta.url));
  try { return extract(); }
  catch (error) {
    const directory = dataDirectory();
    coreFilesError = { code: 'CORE_FILES_UNWRITABLE',
      message: `Can't write the core's files under ${directory} (${error.code ?? error.message}); make it writable, or set XDG_DATA_HOME to a writable directory` };
    return join(directory, 'core', 'unavailable');
  }
}
export const KIT_ROOT = kitRoot();
export const VERSION = BINARY ? embedded.version : JSON.parse(readFileSync(join(KIT_ROOT, 'package.json'), 'utf8')).version;

// Whether a directory is the toolkit itself or inside it: this core's own files or, for the
// executable, which doesn't run from one, a Context Kit checkout.
const checkout = directory => {
  try {
    return statSync(join(directory, 'addons', 'core', 'addon.json')).isFile() &&
      JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).name === 'context-kit';
  } catch { return false; }
};
const real = path => { try { return realpathSync.native(path); } catch { return resolve(path); } };
export function isToolkit(root) {
  return real(root) === real(KIT_ROOT) || (BINARY && checkout(real(root)));
}
export function inToolkit(root) {
  const base = real(KIT_ROOT);
  const path = real(root);
  const offset = relative(base, path);
  if (!offset || (offset !== '..' && !offset.startsWith(`..${sep}`) && !isAbsolute(offset))) return true;
  if (!BINARY) return false;
  for (let directory = path; ; directory = dirname(directory)) {
    if (checkout(directory)) return true;
    if (dirname(directory) === directory) return false;
  }
}

// The executable that entry points name: the stored executable of the selected workspace's
// pinned release (lib/core.mjs), so what an install writes, and what status or a sync run by
// any copy compares it with, is the same; this one until a workspace is selected.
let executable = process.execPath;
export const useExecutable = path => { executable = path; };
export const installedExecutable = () => executable;

// The command that starts one of the core's entry points (`hub`, `mcp`, `merge-guard`): the
// executable, with the entry as its first argument, or Node running the script.
export function entryCommand(entry) {
  if (BINARY) return [executable, ...(entry === 'hub' ? [] : [entry])];
  return [process.execPath, join(KIT_ROOT, 'bin', `${entry}.mjs`)];
}
// What an entry command depends on, so a launcher can say when it is gone.
export const entryFiles = entry => BINARY ? [executable] : [process.execPath, join(KIT_ROOT, 'bin', `${entry}.mjs`)];

// The pinned OpenSpec CLI: Node running the npm package's script, or the executable acting as
// Bun (BUN_BE_BUN) running the bundle it carries. As Bun it would read .env and bunfig.toml
// from the repository it runs in, install a package an optional require asks for from npm,
// and cache transpiled code in the home directory; it does none of these.
export function openSpecRuntime() {
  if (!BINARY) return null;
  const vendor = join(KIT_ROOT, 'vendor');
  return { packageRoot: join(vendor, 'openspec'), env: { BUN_BE_BUN: '1', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    command: [process.execPath, '--no-install', '--no-env-file', `--config=${join(vendor, 'bunfig.toml')}`, join(vendor, 'openspec', 'dist', 'cli', 'index.js')] };
}
