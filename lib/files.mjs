import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';

export const MAX_FILE = 128 * 1024;
export const MAX_OUTPUT = 128 * 1024;
// details, when given, is structured context carried alongside the message (pr land's refusals).
export function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, ...(details === undefined ? {} : { details }) });
}
export function errorData(error) {
  return { code: error.code || 'INVALID_INPUT', message: error.message, ...(error.details === undefined ? {} : { details: error.details }) };
}
// Every entry under a directory, breadth first, like `readdir(directory, { recursive: true,
// withFileTypes: true })` under Node (callers don't depend on the order): each with its
// `parentPath`, and a symlinked directory listed but never descended into. Bun's recursive
// readdir follows such links, so the core walks trees itself.
export async function walk(directory) {
  const entries = [];
  for (let queue = [directory]; queue.length;) {
    const parentPath = queue.shift();
    for (const entry of await readdir(parentPath, { withFileTypes: true })) {
      entries.push({ name: entry.name, parentPath, isFile: () => entry.isFile(), isDirectory: () => entry.isDirectory(), isSymbolicLink: () => entry.isSymbolicLink() });
      if (entry.isDirectory()) queue.push(join(parentPath, entry.name));
    }
  }
  return entries;
}
export async function inside(root, path) {
  const base = await realpath(root);
  const target = await realpath(path);
  const offset = relative(base, target);
  if (offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
    fail('PATH_ESCAPE', `Path escapes its root: ${path}`);
  }
  return target;
}
export async function localFile(root, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path)) {
    fail('INVALID_PATH', `Expected a relative file path: ${path}`);
  }
  let file;
  try { file = await inside(root, resolve(root, path)); }
  catch (error) { if (error.code === 'ENOENT') fail('NOT_FOUND', `Missing file: ${path}`); throw error; }
  if (!(await stat(file)).isFile()) fail('INVALID_PATH', `Not a file: ${path}`);
  return file;
}
// localFile for content that is someone else's (a mount's export): every component from the
// root down must be a real directory or, last, a regular file, never a symlink, even one
// that resolves inside the root.
export async function realFile(root, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
    fail('INVALID_PATH', `Expected a relative file path: ${path}`);
  }
  let current = root;
  for (const part of path.split('/')) {
    current = resolve(current, part);
    let info;
    try { info = await lstat(current); }
    catch (error) { if (error.code === 'ENOENT') fail('NOT_FOUND', `Missing file: ${path}`); throw error; }
    if (info.isSymbolicLink()) fail('PATH_ESCAPE', `Symlinked path: ${path}`);
  }
  return localFile(root, path);
}
export async function readText(file, limit = MAX_FILE) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < buffer.length) {
      const { bytesRead } = await handle.read(buffer, count, buffer.length - count, null);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count > limit) fail('TOO_LARGE', `File exceeds ${limit} bytes: ${file}`);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count)); }
    catch { fail('INVALID_UTF8', `File is not UTF-8: ${file}`); }
  } finally { await handle.close(); }
}
