// F5 (installer 0.1.84, UPDATE-PATH-FINDINGS F5): on a group-writable home, doctor's Grok hook-path stop names its
// fix, with the chmod wording the other group-writable checks use. The stop itself stays: same exit code, same
// refusal, nothing written. Every row runs the real CLI in a child process inside a private fake home, offline.
require('./support/isolated-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { applyPlan } = require('../src/installer');

const BIN = path.join(__dirname, '..', 'bin', 'marrow-install.js');
const SUPPORT = (name) => path.join(__dirname, 'support', name);
const STOP = 'Refusing Grok hook write through unsafe owner path';
const POSIX_ONLY = { skip: process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0) };

function world(t, name = 'home') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ins0184-grok-')));
  t.after(() => { fs.chmodSync(root, 0o700); fs.rmSync(root, { recursive: true, force: true }); });
  const w = { root, home: path.join(root, name), net: path.join(root, 'net.jsonl') };
  w.proj = path.join(w.home, 'proj');
  fs.mkdirSync(path.join(w.proj, '.claude'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(w.home, '.grok'), { mode: 0o700 });
  fs.chmodSync(w.home, 0o700);
  return w;
}
function run(w, args) {
  const env = { PATH: process.env.PATH, HOME: w.home, TMPDIR: w.root, CAPTURE_FILE: w.net, M2_STUB_NPM: '1', HOMEROOT_PASSWD_HOME: path.join(w.root, 'no-passwd-home') };
  const child = spawnSync(process.execPath, ['--require', SUPPORT('m2-network-recorder.js'), '--require', SUPPORT('homeroot-preload.cjs'), BIN, ...args], {
    cwd: w.proj, env, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { code: child.status, out: `${child.stdout}${child.stderr}`, stderr: child.stderr };
}
const hookFile = (w) => path.join(w.home, '.grok', 'hooks', 'marrow.json');

for (const [what, folder, mode] of [
  ['a group-writable home', (w) => w.home, 0o770],
  ['a world-writable home', (w) => w.home, 0o707],
  ['a group-writable ~/.grok', (w) => path.join(w.home, '.grok'), 0o770],
  ['a group-writable ~/.grok/hooks', (w) => { fs.mkdirSync(path.join(w.home, '.grok', 'hooks'), { mode: 0o700 }); return path.join(w.home, '.grok', 'hooks'); }, 0o775],
]) {
  test(`FX5-FIX doctor on ${what}: the Grok stop stays (exit 1, nothing written) and names chmod go-w <that folder>`, POSIX_ONLY, (t) => {
    const w = world(t);
    const target = folder(w);
    fs.chmodSync(target, mode);
    const result = run(w, ['doctor']);
    assert.equal(result.code, 1, result.out);
    const line = result.stderr.split('\n').find((entry) => entry.includes(STOP));
    assert.equal(line, `marrow-install failed: ${STOP}: ${target}. Fix: chmod go-w ${target}, then run doctor again`, result.out);
    assert.equal(fs.existsSync(hookFile(w)), false, 'no Grok hook was written');
    // The fix it names works: after it, the same doctor passes the Grok path check.
    fs.chmodSync(target, mode & ~0o022);
    const after = run(w, ['doctor']);
    assert.ok(!after.out.includes(STOP), after.out);
  });
}

test('FX5-PLAIN a home path that is not plain (a space): the stop names the fix without pasting the path', POSIX_ONLY, (t) => {
  const w = world(t, 'my home');
  fs.chmodSync(w.home, 0o775);
  const result = run(w, ['doctor']);
  assert.equal(result.code, 1, result.out);
  assert.match(result.stderr, new RegExp(`${STOP}: .*my home\\. Fix: run chmod go-w on that folder \\(it must be yours, not a link\\), then run doctor again`));
  assert.doesNotMatch(result.stderr, /Fix: chmod go-w /);
});

test('FX5-NOFIX a ~/.grok that is a link is still refused and gets no chmod fix (chmod would not make it safe)', POSIX_ONLY, (t) => {
  const w = world(t);
  const real = path.join(w.root, 'real-grok');
  fs.mkdirSync(real, { mode: 0o700 });
  fs.rmdirSync(path.join(w.home, '.grok'));
  fs.symlinkSync(real, path.join(w.home, '.grok'));
  const result = run(w, ['doctor']);
  assert.equal(result.code, 1, result.out);
  assert.ok(result.stderr.includes(`${STOP}: ${path.join(w.home, '.grok')}.`), result.out);
  assert.doesNotMatch(result.stderr, /Fix:/);
  assert.equal(fs.readdirSync(real).length, 0, 'nothing written through the link');
});

test('FX5-SAME the library stop is the same throw (applyPlan), with the fix in its message', POSIX_ONLY, (t) => {
  const w = world(t);
  fs.chmodSync(w.home, 0o775);
  const plan = { root: w.proj, writes: [{ label: 'Grok native hooks', root: w.home, path: hookFile(w), content: '{}\n' }] };
  assert.throws(() => applyPlan(plan, {}), (error) => error.message === `${STOP}: ${w.home}. Fix: chmod go-w ${w.home}, then run doctor again`);
  assert.equal(fs.existsSync(hookFile(w)), false);
});
