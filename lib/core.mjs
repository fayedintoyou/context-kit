// Which core a workspace runs, for the single executable: the release its pin names, held in
// a per-user store of released executables that are copied or downloaded and checked, never
// replaced. The pin stays where npm reads it, `context-kit` in the workspace's package.json,
// so a machine on npm and a machine on the executable install the same core.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync, realpathSync } from 'node:fs';
import { chmod, copyFile, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fail } from './files.mjs';
import { BINARY, KIT_ROOT, VERSION, dataDirectory } from './runtime.mjs';

const WINDOWS = process.platform === 'win32';
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;
export const MAX_DOWNLOAD = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT = 10 * 60 * 1000;

// The release a core pin names, or null: a GitHub repository at a tag v<version>, as
// github:<owner>/<repo>#v<version> or git+https://github.com/<owner>/<repo>(.git)#v<version>.
export function releaseOf(spec) {
  if (typeof spec !== 'string') return null;
  const match = spec.match(/^(?:github:([^/#]+)\/([^/#]+)|git\+https:\/\/github\.com\/([^/#]+)\/([^/#]+?)(?:\.git)?)#v([^#]+)$/);
  if (!match) return null;
  const [owner, repo, version] = [match[1] ?? match[3], match[2] ?? match[4], match[5]];
  if (!NAME.test(owner) || !NAME.test(repo) || repo.endsWith('.git') || !SEMVER.test(version)) return null;
  return { owner: owner.toLowerCase(), repo: repo.toLowerCase(), version };
}
export const releaseSpec = (repository, version) => `${repository}#v${version}`;

// This core's own release: its repository (package.json) at its version.
export async function ownRelease() {
  const { repository } = JSON.parse(await readFile(join(KIT_ROOT, 'package.json'), 'utf8'));
  return { ...releaseOf(releaseSpec(repository, VERSION)), spec: releaseSpec(repository, VERSION) };
}

// A workspace's pin: { spec, release } with release null when the pin names none; null when
// the workspace pins no core (no package.json, or no context-kit dependency).
export async function workspacePin(root) {
  let manifest;
  try { manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; fail('INVALID_CONFIG', `${join(root, 'package.json')} is not valid JSON`); }
  const spec = manifest?.dependencies?.['context-kit'];
  return typeof spec === 'string' ? { spec, release: releaseOf(spec) } : null;
}
export const unreleased = (root, spec) => fail('CORE_UNRELEASED',
  `${root} pins context-kit to ${spec}, which names no release, so the executable can't run it. ` +
  'Use npm there (npm install, or npm ci with a package-lock.json, then npm run agents -- install), ' +
  'or re-pin it to a release (github:fayedintoyou/context-kit#v<version>) on a machine with Node', { pin: spec });

// The release asset for this platform: context-kit-<os>-<arch>[.exe].
export const assetName = () => `context-kit-${WINDOWS ? 'windows' : process.platform}-${process.arch}${WINDOWS ? '.exe' : ''}`;
export const storedPath = (release, env = process.env) =>
  join(dataDirectory(env), 'versions', release.owner, release.repo, release.version, WINDOWS ? 'context-kit.exe' : 'context-kit');
const sameRelease = (a, b) => a.owner === b.owner && a.repo === b.repo && a.version === b.version;

const sha256 = async path => {
  const hash = createHash('sha256');
  const handle = await open(path, 'r');
  try { for await (const chunk of handle.createReadStream()) hash.update(chunk); } finally { await handle.close().catch(() => {}); }
  return hash.digest('hex');
};
// A response body into a file, refusing more than the cap.
async function download(url, file, signal) {
  let response;
  try { response = await fetch(url, { signal, redirect: 'follow' }); }
  catch (error) { fail('DOWNLOAD_FAILED', `Could not download ${url}: ${error.cause?.code ?? error.name ?? error.message}`, { url }); }
  if (!response.ok) fail('DOWNLOAD_FAILED', `Could not download ${url}: HTTP ${response.status}`, { url });
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_DOWNLOAD) fail('DOWNLOAD_FAILED', `${url} is larger than ${MAX_DOWNLOAD} bytes`, { url });
  const handle = await open(file, 'wx', 0o600);
  let total = 0;
  try {
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > MAX_DOWNLOAD) fail('DOWNLOAD_FAILED', `${url} is larger than ${MAX_DOWNLOAD} bytes`, { url });
      await handle.write(chunk);
    }
  } finally { await handle.close(); }
}

// The release's executable in the store, installed when missing: a copy of this executable
// when it is that release, otherwise the platform's asset from the release, checked against
// the release's SHA256SUMS. A stored version is never replaced; a run that loses the race to
// put one in place uses the winner's. Returns { path, installed: 'stored' | 'copied' | 'downloaded' }.
export async function installRelease(release, env = process.env) {
  const path = storedPath(release, env);
  if (existsSync(path)) return { path, installed: 'stored' };
  const directory = join(path, '..');
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.${process.pid}-${randomUUID()}.partial`);
  let how;
  try {
    if (BINARY && sameRelease(release, await ownRelease())) {
      await copyFile(process.execPath, temporary, constants.COPYFILE_FICLONE);
      how = 'copied';
    } else {
      const base = (env.CONTEXT_KIT_RELEASE_URL || `https://github.com/${release.owner}/${release.repo}/releases/download`).replace(/\/+$/, '');
      const at = `${base}/v${release.version}`;
      const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
      const sums = join(directory, `.${process.pid}-${randomUUID()}.sums`);
      try {
        await download(`${at}/SHA256SUMS`, sums, signal);
        const line = (await readFile(sums, 'utf8')).split('\n').map(item => item.trim().split(/\s+\*?/)).find(([, name]) => name === assetName());
        if (!line || !/^[0-9a-f]{64}$/i.test(line[0])) fail('CHECKSUM_MISSING', `${at}/SHA256SUMS lists no checksum for ${assetName()}`, { url: `${at}/SHA256SUMS` });
        await download(`${at}/${assetName()}`, temporary, signal);
        const actual = await sha256(temporary);
        if (actual !== line[0].toLowerCase()) {
          fail('CHECKSUM_MISMATCH', `${at}/${assetName()} does not match its SHA256SUMS line (expected ${line[0].toLowerCase()}, got ${actual}); nothing was installed`, { url: `${at}/${assetName()}` });
        }
      } finally { await rm(sums, { force: true }); }
      how = 'downloaded';
    }
    await chmod(temporary, 0o755);
    try { await rename(temporary, path); }
    catch (error) { if (!existsSync(path)) throw error; return { path, installed: 'stored' }; }
    return { path, installed: how };
  } finally { await rm(temporary, { force: true }); }
}

// Whether this process is the given stored executable: started as one by delegation or setup
// (CONTEXT_KIT_DELEGATED, removed here so the processes it starts don't inherit it), or the
// same file by real path, ignoring case where the file system usually does.
export function runningAs(path) {
  if (process.env.CONTEXT_KIT_DELEGATED === '1') { delete process.env.CONTEXT_KIT_DELEGATED; return true; }
  const real = file => { try { return realpathSync.native(file); } catch { return file; } };
  const [a, b] = [real(process.execPath), real(path)];
  return WINDOWS || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// Runs a stored executable with these arguments, relaying its output and exit code.
export function runStored(path, args, env = process.env) {
  return new Promise(done => {
    const child = spawn(path, args, { stdio: 'inherit', env: { ...env, CONTEXT_KIT_DELEGATED: '1' } });
    child.on('error', error => { process.stderr.write(JSON.stringify({ error: { code: 'CORE_FAILED', message: `Could not run ${path}: ${error.message}` } }) + '\n'); done(1); });
    child.on('close', code => done(code ?? 1));
  });
}

// The stored executable `agents install` runs from for a workspace: the pinned release, or
// this executable's own when the workspace pins none. Fails CORE_UNRELEASED for a pin that
// names no release.
export async function installTarget(root, env = process.env) {
  const pin = await workspacePin(root);
  if (pin && !pin.release) unreleased(root, pin.spec);
  const release = pin?.release ?? await ownRelease();
  return { release, ...await installRelease(release, env) };
}
export const fileExists = path => stat(path).then(() => true, () => false);
