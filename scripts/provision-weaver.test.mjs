import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const script = join(repoRoot, 'scripts', 'provision-weaver.sh');

const version = '9.9.9';
const semconvVersion = '9.0.0';
const semconvCommit = '0123456789abcdef0123456789abcdef01234567';

// The script's own mapping of uname -s/-m to a Weaver release target.
function hostTarget() {
  if (process.platform === 'linux' && process.arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'aarch64-apple-darwin';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'x86_64-apple-darwin';
  return null;
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

// Builds the two archives the script downloads, in their release layouts
// (weaver-<target>/weaver and semantic-conventions-<commit>/model) and named
// the way the script's URLs expect.
function fixtures(t) {
  const target = hostTarget();
  if (!target) {
    t.skip('no Weaver release target for this platform');
    return null;
  }
  const dir = tempDir('o11y-weaver-fixtures-');
  const weaverDir = join(dir, `weaver-${target}`);
  mkdirSync(weaverDir);
  const weaver = join(weaverDir, 'weaver');
  writeFileSync(weaver, `#!/bin/sh\necho "weaver ${version}"\n`);
  chmodSync(weaver, 0o755);
  mkdirSync(join(dir, 'release'));
  const weaverArchive = join(dir, 'release', `weaver-${target}.tar.xz`);
  try {
    execFileSync('tar', ['-cJf', weaverArchive, '-C', dir, `weaver-${target}`]);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    t.skip('tar with xz support is required');
    return null;
  }
  const semconvDir = join(dir, `semantic-conventions-${semconvCommit}`);
  mkdirSync(join(semconvDir, 'model'), { recursive: true });
  writeFileSync(join(semconvDir, 'model', 'semconv.yml'), 'groups: []\n');
  const semconvArchive = join(dir, 'semconv.tar.gz');
  execFileSync('tar', ['-czf', semconvArchive, '-C', dir, `semantic-conventions-${semconvCommit}`]);
  return {
    dir,
    target,
    pin: `OTEL_WEAVER_SHA256_${target.toUpperCase().replaceAll('-', '_')}`,
    weaverArchive,
    weaverSha256: sha256(weaverArchive),
    semconvArchive,
    semconvSha256: sha256(semconvArchive),
  };
}

function paths(cache) {
  const root = join(cache, 'o11y-workbench');
  return {
    root,
    bin: join(root, 'weaver', version, 'weaver'),
    model: join(root, 'semconv', semconvVersion, 'snapshot', 'model'),
  };
}

// Runs the script against the fixture archives. Every pin comes from the
// environment, which the script prefers over versions/otel.env.
function provision(fx, cache, overrides = {}) {
  const env = {
    ...process.env,
    XDG_CACHE_HOME: cache,
    OTEL_WEAVER_VERSION: version,
    OTEL_SEMCONV_VERSION: semconvVersion,
    OTEL_SEMCONV_COMMIT: semconvCommit,
    OTEL_SEMCONV_SHA256: fx.semconvSha256,
    [fx.pin]: fx.weaverSha256,
    O11Y_WEAVER_RELEASE_URL: `file://${fx.dir}/release`,
    O11Y_SEMCONV_ARCHIVE_URL: `file://${fx.semconvArchive}`,
    ...overrides,
  };
  return spawnSync('bash', [script], { cwd: repoRoot, env, encoding: 'utf8' });
}

function cachedEntries(p) {
  // No staging directory, lock or archive may survive a run.
  return existsSync(p.root) ? readdirSync(p.root).sort() : [];
}

test('provision-weaver.sh verifies, installs by rename and then skips from the cache', (t) => {
  const fx = fixtures(t);
  if (!fx) return;
  const cache = tempDir('o11y-weaver-cache-');
  const p = paths(cache);
  try {
    const first = provision(fx, cache);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, `==> Installed Weaver ${version} at ${p.bin} and semantic-conventions ${semconvVersion} at ${p.model}\n`);
    assert.equal(spawnSync(p.bin, ['--version'], { encoding: 'utf8' }).stdout, `weaver ${version}\n`);
    assert.equal(readFileSync(join(p.model, 'semconv.yml'), 'utf8'), 'groups: []\n');
    assert.deepEqual(cachedEntries(p), ['semconv', 'weaver']);

    // The archives are gone now, so a second run that fetched anything would fail.
    rmSync(fx.weaverArchive, { force: true });
    rmSync(fx.semconvArchive, { force: true });
    const second = provision(fx, cache);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, `==> Weaver ${version} and semantic-conventions ${semconvVersion} already installed in ${p.root}\n`);
    assert.deepEqual(cachedEntries(p), ['semconv', 'weaver']);
  } finally {
    rmSync(cache, { recursive: true, force: true });
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('provision-weaver.sh refuses a checksum mismatch and leaves the cache untouched', (t) => {
  const fx = fixtures(t);
  if (!fx) return;
  const cache = tempDir('o11y-weaver-cache-');
  const p = paths(cache);
  try {
    const badWeaver = provision(fx, cache, { [fx.pin]: '0'.repeat(64) });
    assert.notEqual(badWeaver.status, 0);
    assert.match(badWeaver.stderr, new RegExp(`^ERROR: the Weaver ${version} archive for ${fx.target} from file://\\S+ has SHA-256 ${fx.weaverSha256}, but the pin is ${'0'.repeat(64)}`));
    assert.deepEqual(cachedEntries(p), [], 'a failed run must leave no cache behind');

    const badSemconv = provision(fx, cache, { OTEL_SEMCONV_SHA256: 'f'.repeat(64) });
    assert.notEqual(badSemconv.status, 0);
    assert.match(badSemconv.stderr, new RegExp(`^ERROR: the semantic-conventions ${semconvVersion} archive from file://\\S+ has SHA-256 ${fx.semconvSha256}, but the pin is ${'f'.repeat(64)}`));
    assert.deepEqual(cachedEntries(p), []);
  } finally {
    rmSync(cache, { recursive: true, force: true });
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('provision-weaver.sh refuses an unreachable archive and an unsupported target', (t) => {
  const fx = fixtures(t);
  if (!fx) return;
  const cache = tempDir('o11y-weaver-cache-');
  const p = paths(cache);
  try {
    const offline = provision(fx, cache, { O11Y_WEAVER_RELEASE_URL: 'file:///nonexistent/weaver-release' });
    assert.notEqual(offline.status, 0);
    assert.match(offline.stderr, new RegExp(`ERROR: cannot download the Weaver ${version} archive for ${fx.target} from file:///nonexistent/weaver-release/`));
    assert.deepEqual(cachedEntries(p), []);

    // A uname earlier on PATH makes the script see a machine without a release.
    const bin = join(fx.dir, 'bin');
    mkdirSync(bin);
    const uname = join(bin, 'uname');
    writeFileSync(uname, '#!/bin/sh\ncase "$1" in -s) echo FreeBSD ;; -m) echo x86_64 ;; esac\n');
    chmodSync(uname, 0o755);
    const unsupported = spawnSync('bash', [script], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, XDG_CACHE_HOME: cache, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.notEqual(unsupported.status, 0);
    assert.equal(unsupported.stderr, 'ERROR: no Weaver release for FreeBSD/x86_64; supported targets are x86_64-unknown-linux-gnu, aarch64-apple-darwin and x86_64-apple-darwin.\n');
    assert.deepEqual(cachedEntries(p), []);
  } finally {
    rmSync(cache, { recursive: true, force: true });
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('provision-weaver.sh replaces a cached Weaver that no longer matches the pin', (t) => {
  const fx = fixtures(t);
  if (!fx) return;
  const cache = tempDir('o11y-weaver-cache-');
  const p = paths(cache);
  try {
    assert.equal(provision(fx, cache).status, 0);
    writeFileSync(p.bin, '#!/bin/sh\necho "weaver 0.0.1"\n');
    chmodSync(p.bin, 0o755);
    const again = provision(fx, cache);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, new RegExp(`^==> Installed Weaver ${version} at `));
    assert.equal(spawnSync(p.bin, ['--version'], { encoding: 'utf8' }).stdout, `weaver ${version}\n`);
    assert.deepEqual(cachedEntries(p), ['semconv', 'weaver']);
  } finally {
    rmSync(cache, { recursive: true, force: true });
    rmSync(fx.dir, { recursive: true, force: true });
  }
});
