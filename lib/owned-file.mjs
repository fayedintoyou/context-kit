// A file that is wholly Context Kit's, in a directory that is the person's: the global rule and
// the guidance files. The record holds the identity and hash of the file written, so content
// alone is never ownership, and `pending` before a swap, so the next run finishes an interrupted
// write. Callers name their own codes and remedies, and keep and save the records.
import { link, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, sep } from 'node:path';

export const sha = text => createHash('sha256').update(text).digest('hex');
export const writeCodes = new Set(['EACCES', 'EPERM', 'EROFS']);
export const writeFailure = (error, path) => writeCodes.has(error.code)
  ? { code: 'NOT_WRITABLE', reason: `${path} is not writable` } : { code: 'WRITE_FAILED', reason: `could not write ${path} (${error.code ?? 'error'})` };

// The first symbolic link among the directories from below `anchor` down to `path`, or null.
// A shared location is written and deleted only through real directories, never through a link
// that points somewhere the user did not choose.
export async function symlinkedBelow(anchor, path) {
  const steps = relative(anchor, path);
  if (!steps || steps.startsWith('..')) return null;
  let current = anchor;
  for (const step of steps.split(sep)) {
    current = join(current, step);
    try { if ((await lstat(current)).isSymbolicLink()) return current; } catch { return null; }
  }
  return null;
}
// Which file a path holds: its device, inode and, where the platform reports one, its birth time
// (macOS and Windows; Linux through statx, on file systems that keep it, such as ext4). Device and
// inode alone can repeat: ext4 reuses a deleted copy's inode for the next new file. Where no
// birth time is reported (an older kernel, a file system without one), the identity is device
// and inode only, and that reuse can't be told apart.
export async function fileIdentity(path) {
  const info = await lstat(path, { bigint: true }).catch(() => null);
  return info && { dev: String(info.dev), ino: String(info.ino), ...(info.birthtimeNs > 0n ? { birth: String(info.birthtimeNs) } : {}) };
}
// With a birth time on both sides, inode and birth time decide and the device number is ignored:
// it isn't stable on btrfs subvolumes, NFS or in containers. Without one, device and inode.
export const sameFile = (found, recorded) => Boolean(found && recorded && found.ino === recorded.ino &&
  (found.birth !== undefined && recorded.birth !== undefined ? found.birth === recorded.birth : found.dev === recorded.dev));

// installed | changed | missing | replaced, as for skills: `replaced` when the path holds
// another file than the one written, `changed` when that file was edited or is not a file.
export async function ownedState(record) {
  const info = await lstat(record.path).catch(() => null);
  if (!info) return 'missing';
  if (!sameFile(await fileIdentity(record.path), record.identity)) return 'replaced';
  if (!info.isFile()) return 'changed';
  return sha(await readFile(record.path, 'utf8')) === record.installedHash ? 'installed' : 'changed';
}
// Asked again just before a swap or a delete: still that very file, holding what was checked.
const holds = async (path, identity, bytes) => sameFile(await fileIdentity(path), identity) &&
  await readFile(path).then(now => now.equals(bytes), () => false);
// The file just placed, as it is now. NTFS can give a file that replaces another the creation time
// of the one it replaced, so its identity is read again after the swap, matched by inode.
const sameInode = (found, built) => Boolean(found && built && found.ino === built.ino && found.dev === built.dev);
async function placed(path, built) {
  const now = await fileIdentity(path);
  return sameInode(now, built) ? now : built;
}
// Takes a file away only if it still holds `bytes`: moved aside first, which is atomic, then read
// again, so an edit that landed after the last check is put back rather than deleted. Killed
// halfway, the next run's settleOwned finishes it. Returns where an edit it couldn't put back is.
async function takeAway(path, identity, bytes) {
  const aside = join(dirname(path), `.${basename(path)}.context-kit-removing-${process.pid}-${Date.now()}`);
  await rename(path, aside);
  const found = await fileIdentity(aside);
  if ((sameFile(found, identity) || sameInode(found, identity)) && (await readFile(aside)).equals(bytes)) { await rm(aside, { force: true }); return { gone: true }; }
  return { gone: false, ...(await putBack(aside, path) ? {} : { aside }) };
}
// Back where it was, unless something newer is there already.
async function putBack(aside, path) {
  try { await link(aside, path); } catch { return false; }
  await rm(aside, { force: true }).catch(() => {});
  return true;
}
// Renames `temporary` over the file only if it still holds `bytes`: a second link shows what the
// old file held once it is gone, so an edit in place that landed meanwhile is put back. If that
// fails the second link is the only copy of the edit: it stays, and the error names it.
async function swapIn(temporary, path, identity, bytes) {
  const old = `${temporary}-old`;
  await link(path, old);
  try {
    if (!await holds(path, identity, bytes)) { await rm(old, { force: true }).catch(() => {}); return false; }
    await rename(temporary, path);
  } catch (error) { await rm(old, { force: true }).catch(() => {}); throw error; }
  try {
    if (!(await readFile(old)).equals(bytes)) { await rename(old, path); return false; }
  } catch (error) { throw Object.assign(error, { aside: old }); }
  await rm(old, { force: true }).catch(() => {});
  return true;
}
// The edited file, copied beside itself before it is replaced or removed with --force.
async function keepBeside(path, bytes) {
  const copy = `${path}.context-kit-kept-${Date.now()}`;
  await writeFile(copy, bytes, { flag: 'wx' });
  return copy;
}

// Temporaries beside a file (`.<name>.context-kit-<pid>-<ms>`); over an hour old they go.
const temporaryPattern = (name, before = '', after = '') => new RegExp(`^\\.${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.context-kit-${before}\\d+-(\\d+)${after}$`);
async function sweepTemporaries(directory, name) {
  const pattern = temporaryPattern(name);
  for (const entry of await readdir(directory).catch(() => [])) {
    const created = Number(entry.match(pattern)?.[1]);
    if (!created || Date.now() - created <= 3600000) continue;
    if ((await lstat(join(directory, entry)).catch(() => null))?.isFile()) await rm(join(directory, entry), { force: true }).catch(() => {});
  }
}
// The files beside `path` that `pattern` names, with what each is and holds.
async function beside(path, pattern) {
  const found = [];
  for (const name of await readdir(dirname(path)).catch(() => [])) {
    if (!pattern.test(name)) continue;
    const file = join(dirname(path), name);
    found.push({ file, identity: await fileIdentity(file), hash: await readFile(file).then(sha, () => null) });
  }
  return found;
}
const discard = file => rm(file, { force: true }).catch(() => {});
// Finishes what an interrupted run left: a removal (the recorded file under its aside name), then
// a write (the record holds `pending`: the hash and identity of the built file, which link and
// rename keep, and the hash of what it replaces). The write happened only if that very file is in
// place. Nothing here replaces a file: a leftover goes only when it holds what was meant to go, or
// is a second name of the file in place. One holding an edit goes back to a free path, or beside
// it under a name of its own, which `kept` is told. Through a symbolic link nothing is touched.
// Throws when it can't finish; the caller keeps the record, so a later run can.
export async function settleOwned(record, { linked, kept }) {
  if (!record) return record;
  const { path } = record;
  const { pending, ...prior } = record;
  const through = await linked(path);
  if (through && pending) throw Object.assign(new Error(`${through} is a symbolic link; an interrupted write of ${path} is finished only through real directories`), { code: 'SYMLINKED_PATH' });
  if (through) return record;
  const leftovers = async (pattern, hashes, restore) => {
    if (!prior.identity) return;
    for (const { file, identity, hash } of await beside(path, pattern)) {
      if (!sameFile(identity, prior.identity)) continue;
      if (hashes.includes(hash) || sameInode(identity, await fileIdentity(path))) { await discard(file); continue; }
      if (restore && await putBack(file, path)) continue;
      const copy = `${path}.context-kit-kept-${Date.now()}`;
      if (!await putBack(file, copy)) throw Object.assign(new Error(`${file} holds an edit of ${path} that couldn't be put back; move it yourself`), { code: 'NOT_WRITABLE' });
      kept(copy);
    }
  };
  await leftovers(temporaryPattern(record.name, 'removing-'), [prior.installedHash], true);
  if (!pending) return record;
  const done = await readFile(path).then(sha, () => null) === pending.hash && sameInode(await fileIdentity(path), pending.identity);
  // The built file, by identity: never swapped in, or a second name of the file a link left.
  for (const { file, identity } of await beside(path, temporaryPattern(record.name))) if (sameFile(identity, pending.identity)) await discard(file);
  // The replaced file's second link.
  await leftovers(temporaryPattern(record.name, '', '-old'), [pending.replaces ?? prior.installedHash], false);
  if (done) return { ...prior, installedHash: pending.hash, identity: await placed(path, pending.identity), enabled: !pending.off };
  return pending.first ? null : prior;
}
// The record of a file turned off while settleOwned can't finish: finishing later leaves it off.
export const turnedOff = record => ({ ...record, enabled: false, ...(record.pending ? { pending: { ...record.pending, off: true } } : {}) });
// Removes the recorded file if it is still the file written, as written; reports what it did.
// `linked` answers the symbolic link that forbids removing through it, or null.
export async function removeOwned(record, { base, codes, linked, force = false, keepCopy = false }) {
  const result = { ...base, path: record.path };
  const state = await ownedState(record);
  if (state === 'missing') return { ...result, action: 'removed', reason: 'already absent', drop: true };
  if (state === 'replaced') return { ...result, action: 'skipped', code: codes.replaced, state, drop: true, reason: `${record.path} was replaced by a file Context Kit didn't write; it is left as it is` };
  const edited = reason => ({ ...result, action: 'kept', code: codes.edited, state: 'edited', reason });
  if (state === 'changed' && !force) return edited(`${record.path} was edited since install, so it is kept; remove it yourself or pass --force`);
  const through = await linked(record.path);
  if (through) return { ...result, action: 'kept', code: 'SYMLINKED_PATH', reason: `${through} is a symbolic link; remove ${record.path} yourself` };
  let kept;
  try {
    const bytes = await readFile(record.path);
    if (state === 'installed' && sha(bytes) !== record.installedHash) return edited(`${record.path} changed as it was being removed, so it is kept`);
    if (state === 'changed' && keepCopy) kept = await keepBeside(record.path, bytes);
    if (!await holds(record.path, record.identity, bytes)) return edited(`${record.path} changed as it was being removed, so it is kept`);
    const { gone, aside } = await takeAway(record.path, record.identity, bytes);
    if (!gone) return edited(`${record.path} changed as it was being removed, so it is kept${aside ? ` as ${aside}` : ''}`);
  } catch (error) { return { ...result, action: 'kept', ...writeFailure(error, dirname(record.path)) }; }
  return { ...result, action: 'removed', drop: true, ...(kept ? { kept } : {}) };
}
// Writes text at seed.path: only where the path is free, or holds the recorded file, unedited
// (or with force). `store(previous, next)` swaps the record in the caller's list and `save`
// writes the list; `readopt` says whether another file with exactly what was written is taken
// back. Reports through `report(action, extra)`.
export async function writeOwned({ record, seed, root, text, codes, messages, linked, force = false, keepCopy = false, readopt, store, save, report }) {
  const { path, name } = seed;
  const keep = next => { store(record, next); record = next; };
  let state = record ? await ownedState(record) : null;
  if (state === 'replaced' && readopt && (await lstat(path)).isFile() && sha(await readFile(path, 'utf8')) === record.installedHash && await readopt()) {
    record.identity = await fileIdentity(path);
    state = 'installed';
  }
  const through = await linked(path);
  if (through) return report('refused', { code: 'SYMLINKED_PATH', reason: `${through} is a symbolic link; Context Kit writes ${path} only through real directories` });
  const edited = reason => report('edited', { code: codes.edited, state: 'edited', reason });
  if (state === 'changed' && !force) { keep({ ...record, enabled: true }); return edited(`${path} was edited since install; it is kept. Pass --force to replace it`); }
  if (state === 'replaced') { keep({ ...record, enabled: true }); return report('conflict', { code: codes.replaced, state, reason: messages.replaced }); }
  if (state === 'installed' && record.installedHash === sha(text)) { keep({ ...record, root, enabled: true }); return report('unchanged'); }
  // A recorded file that is missing is written as a new one: never over what appears meanwhile.
  const present = record ? state !== 'missing' : await lstat(path).then(() => true, () => false);
  if (present && !record) return report('conflict', { code: codes.foreign, reason: messages.foreign });
  // Built beside the file, then hard-linked into place when new (which fails if a file appeared
  // meanwhile) or renamed over the recorded one. The record holds the built file's identity as
  // `pending` first, so a write interrupted after the swap is completed by the next.
  const directory = dirname(path);
  const temporary = join(directory, `.${name}.context-kit-${process.pid}-${Date.now()}`);
  try {
    await mkdir(directory, { recursive: true });
    await sweepTemporaries(directory, name);
    const before = present ? await readFile(path) : null;
    if (state === 'installed' && sha(before) !== record.installedHash) return edited(`${path} changed as it was being written, so it is kept`);
    const kept = state === 'changed' && keepCopy ? await keepBeside(path, before) : null;
    await writeFile(temporary, text, { flag: 'wx', mode: 0o644 });
    const pending = { hash: sha(text), identity: await fileIdentity(temporary), ...(before ? { replaces: sha(before) } : {}), ...(record ? {} : { first: true }) };
    const prior = record;
    keep({ ...(prior ?? seed), root, enabled: prior?.enabled ?? false, pending });
    await save();
    if (!present) await link(temporary, path);
    else if (!await swapIn(temporary, path, prior.identity, before)) {
      keep(prior);
      return edited(`${path} changed as it was being written, so it is kept`);
    }
    keep({ ...seed, root, enabled: true, installedHash: pending.hash, identity: await placed(path, pending.identity) });
    return report(present ? 'updated' : 'installed', kept ? { kept } : {});
  } catch (error) {
    // An edit that couldn't be put back: `pending` stays, so the next run finds it.
    if (error.aside) return report('failed', { ...writeFailure(error, path), reason: `${path} changed as it was being written, and the change couldn't be put back; it is in ${error.aside}` });
    const { pending: _, ...prior } = record ?? {};
    keep(!record || record.pending?.first ? null : prior);
    if (error.code === 'EEXIST') return report('conflict', { code: codes.foreign, reason: messages.appeared });
    return report('failed', writeFailure(error, directory));
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}
