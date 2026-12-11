#!/usr/bin/env node
/**
 * Cross-platform launcher for `scripts/pull-lianxia.py`.
 *
 * Why this exists: macOS ships `python3` but not `python`; Windows ships
 * `python` but not `python3`. npm runs lifecycle scripts through `sh` / `cmd`,
 * where neither name is guaranteed — a raw `python3 scripts/pull-lianxia.py`
 * preinstall fails wherever that spelling is absent. Node is always present
 * (npm requires it), so the interpreter probe lives here and ONE command works
 * everywhere.
 *
 * After forwarding argv to pull-lianxia.py, it also prepares the app-owned
 * file: dependency copy that npm installs. A non-zero pull result still exits
 * unchanged (CI fails on it).
 */

import { spawnSync } from 'node:child_process';
import { chmod, cp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'pull-lianxia.py');
const IS_WINDOWS = process.platform === 'win32';

// OS convention first, then the fallback. DOUXIA_PYTHON pins an interpreter.
const CANDIDATES = [
  process.env.DOUXIA_PYTHON,
  IS_WINDOWS ? 'python' : 'python3',
  IS_WINDOWS ? 'python3' : 'python',
].filter(Boolean);

const args = [SCRIPT, ...process.argv.slice(2)];

// Probe first, then run: a candidate that exists but is unusable (e.g. the
// Windows Store `python` alias stub, which exits non-zero without running the
// script) must not abort the whole launcher — only a real interpreter may run
// the script, and only its exit code is propagated.
function interpreterWorks(candidate) {
  const probe = spawnSync(candidate, ['-c', 'print(1)'], { stdio: 'ignore' });
  return !probe.error && probe.status === 0;
}

const working = CANDIDATES.find(interpreterWorks);
if (!working) {
  console.error(`Error: no usable Python interpreter found (tried: ${CANDIDATES.join(', ')}).`);
  console.error('Install Python 3, or set DOUXIA_PYTHON to an interpreter path.');
  process.exit(1);
}

const result = spawnSync(working, args, { stdio: 'inherit' });
if (result.error) {
  console.error(`Error: failed to run ${working}: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status === null ? 1 : result.status);

// npm must never resolve a file: dependency into the shared read-only store.
// Materialize an app-owned real copy before dependency installation, and strip
// the SDK's own devDependencies so npm does not write into it either.
const appRoot = path.join(HERE, '..', 'douxia-app');
const source = path.join(appRoot, 'vendor', 'lianxia', 'ts');
const target = path.join(appRoot, 'vendor', 'lianxia-app');
// A previous copy can carry the store's read-only mode; make the app-owned
// tree writable before fs.cp tries to replace its files.
async function makeWritableTree(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) await makeWritableTree(child);
    else await chmod(child, 0o644).catch(() => {});
  }
  await chmod(dir, 0o755).catch(() => {});
}
await makeWritableTree(target);
await cp(source, target, {
  recursive: true,
  force: true,
  dereference: true,
  filter: (entry) => !entry.split(path.sep).includes('node_modules'),
});
const packagePath = path.join(target, 'package.json');
await chmod(packagePath, 0o644);
const pkg = JSON.parse(await readFile(packagePath, 'utf8'));
delete pkg.devDependencies;
delete pkg.scripts;
await writeFile(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
console.log('[pull-lianxia] app-owned dependency copy ready at vendor/lianxia-app');
process.exit(0);
