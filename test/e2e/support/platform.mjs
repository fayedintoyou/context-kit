// What the end-to-end tests need to run on Windows as well as macOS and Linux: fake CLIs,
// a minimal search path, one PATH key, and a skip for tests that need POSIX facilities.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, readdir, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const WINDOWS = process.platform === 'win32';
const exec = promisify(execFile);

// `{ skip }` for a test that needs what Windows doesn't have (file modes, sh, /dev/null, ...).
// The reasons are listed in docs/testing.md.
export const posixOnly = reason => ({ skip: WINDOWS ? `POSIX only: ${reason}` : false });
// `{ skip }` for a scenario about Windows itself; its evidence is the Windows job.
export const windowsOnly = { skip: WINDOWS ? false : 'Windows only' };

// Where git is on this machine, for a search path that otherwise holds only what a test chose.
const gitDirectory = WINDOWS ? dirname(execFileSync('where.exe', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim()) : null;
const systemRoot = WINDOWS ? process.env.SystemRoot ?? 'C:\\Windows' : null;
// The system's own directories: /usr/bin and /bin, or on Windows git's and System32. No node.
export const systemPath = (...directories) => [...directories, ...(WINDOWS ? [gitDirectory, join(systemRoot, 'System32')] : ['/usr/bin', '/bin'])].join(delimiter);
// The test's directories first, then the system's own and, on Windows, Node's directory
// (node.exe, npm.cmd), where nodeInto leaves them.
export const searchPath = (...directories) => systemPath(...directories, ...(WINDOWS ? [dirname(process.execPath)] : []));
// A POSIX shell: /bin/sh, or on Windows Git's, as Git Bash runs commands for an agent.
export const posixShell = WINDOWS ? join(dirname(gitDirectory), 'bin', 'sh.exe') : '/bin/sh';
// What a Windows process needs in even a minimal environment; nothing elsewhere.
export const basics = WINDOWS
  ? Object.fromEntries(['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP'].map(name => [name, process.env[name]]).filter(([, value]) => value)) : {};
// npm with these arguments. On Windows npm is a .cmd, which execFile can't start, so its script
// runs with node directly.
const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
export const npm = (args, options) => WINDOWS ? exec(process.execPath, [npmCli, ...args], options) : exec('npm', args, options);

// Puts node and npm into bin. On Windows they stay in Node's own directory, which searchPath
// includes: a link there would need Developer Mode, and npm is a .cmd that runs node beside it.
export async function nodeInto(bin) {
  if (WINDOWS) return;
  await symlink(process.execPath, join(bin, 'node'));
  await symlink(join(dirname(process.execPath), 'npm'), join(bin, 'npm'));
}

// A fake CLI named `name` in bin running the Node (CommonJS) `source`: an executable script with
// a shebang elsewhere, and on Windows `<name>.cmd` running `<name>-fake.cjs` with node, as npm's
// shims do. Returns the path a caller runs.
export async function fakeCli(bin, name, source) {
  if (!WINDOWS) {
    await writeFile(join(bin, name), `#!${process.execPath}\n${source}`);
    await chmod(join(bin, name), 0o755);
    return join(bin, name);
  }
  const script = join(bin, `${name}-fake.cjs`);
  await writeFile(script, source);
  await writeFile(join(bin, `${name}.cmd`), `@"${process.execPath}" "${script}" %*\r\n`);
  return join(bin, `${name}.cmd`);
}

// One environment from several, later ones winning. Windows names are caseless, so a spread
// process.env (which carries `Path`) and a test's `PATH` would otherwise both reach the child.
export function environment(...parts) {
  if (!WINDOWS) return Object.assign({}, ...parts);
  const merged = new Map();
  for (const part of parts) for (const [key, value] of Object.entries(part ?? {})) merged.set(key.toUpperCase(), [key, value]);
  return Object.fromEntries([...merged.values()].filter(([, value]) => value !== undefined));
}

// A file: URL for a path, as git, --import and mounts take one (file:///C:/... on Windows).
export const fileUrl = path => pathToFileURL(path).href;
// A path inside a regular expression, matched literally (Windows paths hold backslashes).
export const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Makes a tree writable again (fetched mounts are read-only): chmod -R u+w, or on Windows each
// entry's read-only attribute cleared.
export async function writable(path) {
  if (!WINDOWS) return exec('chmod', ['-R', 'u+w', path]);
  await chmod(path, 0o777);
  for (const entry of await readdir(path, { recursive: true, withFileTypes: true })) await chmod(join(entry.parentPath, entry.name), 0o777);
}
// A command word as the routing skill writes it for a POSIX shell: plain, or single-quoted
// (a Windows path, with its backslashes, always is).
export const shellWord = value => /^[A-Za-z0-9_\/.,:@%+=-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
