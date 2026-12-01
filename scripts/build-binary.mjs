// Builds the single executable with `bun build --compile`, one per target, into dist/:
//   node scripts/build-binary.mjs [--target <os>-<arch>[,…]|all] [--out <directory>] [--release]
// Targets: darwin-arm64, darwin-x64, linux-arm64, linux-x64, windows-x64; the default is this
// machine's. x64 targets use Bun's baseline builds, which run on CPUs without AVX2. Without
// --release the version is stamped `<version>-dev.<commit>`, so a local or pull request build
// is never taken for a release. The executable carries the core's own files (lib/runtime.mjs
// writes them out on first run) and OpenSpec bundled into one script that it runs as Bun.
// dist/SHA256SUMS lists every executable in the directory, in the format `sha256sum -c`
// reads. Needs the Bun in .bun-version on PATH, or BUN naming it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64'];
export const assetName = target => `context-kit-${target}${target.startsWith('windows') ? '.exe' : ''}`;
const root = fileURLToPath(new URL('../', import.meta.url));
// The core's own files: what it reads, links or copies at run time.
const CORE = ['package.json', 'README.md', 'SETUP.md', 'skills', 'addons', 'examples'];

const { values } = parseArgs({ options: { target: { type: 'string' }, out: { type: 'string' }, release: { type: 'boolean' } } });
const host = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
const targets = values.target === 'all' ? TARGETS : (values.target ?? host).split(',');
for (const target of targets) if (!TARGETS.includes(target)) throw new Error(`Unknown target ${target} (targets: ${TARGETS.join(', ')}, all)`);
const out = resolve(values.out ?? join(root, 'dist'));
const bun = process.env.BUN || 'bun';
const run = (file, args, options = {}) => execFileSync(file, args, { cwd: root, encoding: 'utf8', ...options });

const wanted = readFileSync(join(root, '.bun-version'), 'utf8').trim();
const found = run(bun, ['--version']).trim();
if (found !== wanted) throw new Error(`Bun ${wanted} builds the executable (.bun-version); found ${found}`);
const base = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const version = values.release ? base : `${base}-dev.${run('git', ['rev-parse', '--short=12', 'HEAD']).trim()}`;

const build = join(root, '.build');
rmSync(build, { recursive: true, force: true });
mkdirSync(build, { recursive: true });

// OpenSpec as one script beside its package.json, which its CLI reads for its version. It
// finds its schemas three directories above the script, so they go to vendor/schemas.
const openspec = join(root, 'node_modules', '@fission-ai', 'openspec');
run(bun, ['build', join(openspec, 'dist', 'cli', 'index.js'), '--target=bun', '--outfile', join(build, 'openspec.js')], { stdio: ['ignore', 'ignore', 'inherit'] });

// Modes are 0755 or 0644 by the owner's execute bit, so the digest doesn't depend on the umask.
const files = {};
const add = (path, data, executable = false) => { files[path.split('\\').join('/')] = { mode: executable ? 0o755 : 0o644, data: data.toString('base64') }; };
const executable = path => process.platform !== 'win32' && Boolean(statSync(path).mode & 0o100);
// The core's own files are what git tracks, never whatever else lies in the checkout.
for (const path of run('git', ['ls-files', '-z', '--', ...CORE]).split('\0').filter(Boolean).sort()) add(path, readFileSync(join(root, path)), executable(join(root, path)));
const walk = (from, to) => {
  if (statSync(from).isDirectory()) for (const name of readdirSync(from).sort()) walk(join(from, name), join(to, name));
  else add(to, readFileSync(from));
};
walk(join(openspec, 'schemas'), join('vendor', 'schemas'));
add('vendor/openspec/package.json', readFileSync(join(openspec, 'package.json')));
add('vendor/openspec/dist/cli/index.js', readFileSync(join(build, 'openspec.js')));
// Empty: the OpenSpec child reads this instead of a bunfig.toml in the repository it runs in.
add('vendor/bunfig.toml', Buffer.from(''));
if (!values.release) add('package.json', Buffer.from(JSON.stringify({ ...JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), version }, null, 2) + '\n'));
const digest = createHash('sha256').update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a < b ? -1 : 1))).digest('hex');
writeFileSync(join(build, 'embedded.json'), JSON.stringify({ version, digest, files }));
writeFileSync(join(build, 'entry.mjs'), [
  "import embedded from './embedded.json' with { type: 'json' };",
  'globalThis.__CONTEXT_KIT_EMBEDDED__ = embedded;',
  "await import('../bin/executable.mjs');",
  '',
].join('\n'));

mkdirSync(out, { recursive: true });
for (const target of targets) {
  // A checkout's bunfig.toml (with its preloads) and .env must never reach the executable.
  run(bun, ['build', '--compile', `--target=bun-${target}${target.endsWith('-x64') ? '-baseline' : ''}`,
    '--no-compile-autoload-bunfig', '--no-compile-autoload-dotenv',
    join(build, 'entry.mjs'), '--outfile', join(out, assetName(target))], { stdio: ['ignore', 'ignore', 'inherit'] });
}
// The executables this run built, not others a reused directory still holds.
const sums = targets.map(assetName).sort()
  .map(name => `${createHash('sha256').update(readFileSync(join(out, name))).digest('hex')}  ${name}\n`).join('');
writeFileSync(join(out, 'SHA256SUMS'), sums);
rmSync(build, { recursive: true, force: true });
process.stdout.write(JSON.stringify({ version, digest, out: relative(process.cwd(), out) || '.', targets: targets.map(assetName) }) + '\n');
