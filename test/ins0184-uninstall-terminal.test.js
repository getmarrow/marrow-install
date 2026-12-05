// fu:e045bc4ba3f187f0 (installer 0.1.84, a new refusal the owner approved): `uninstall` runs only from the account
// owner's own terminal, by EXACTLY the test `control disable` uses (src/control-state.js: stdin, stdout and stderr
// all a terminal, isTTY === true), the same exit code (1, through bin/marrow-install.js) and the same message shape
// (why, the next step, "No state was changed."). No environment variable, flag, config value or file skips it;
// `control disable` honours none either. Unit rows use the in-process terminal seam the control-disable tests use;
// the CLI rows run the real bin with real pipes, /dev/null and a REAL pseudo-terminal (test/support/ins0184-pty-run.py).
require('./support/isolated-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
const installer = require('../src/installer');
const control = require('../src/control-state');

const BIN = path.join(__dirname, '..', 'bin', 'marrow-install.js');
const PTY = path.join(__dirname, 'support', 'ins0184-pty-run.py');
const REFUSED = /uninstall was refused: removing Marrow needs the account owner at their own terminal \(stdin, stdout and stderr all a terminal\)\. --yes is a typo guard, not proof of the owner\. Next step: run npx @getmarrow\/install uninstall yourself in a terminal\. No state was changed\.$/;
const CLI_REFUSED = /marrow-install failed: uninstall was refused: removing Marrow needs the account owner at their own terminal[\s\S]*Next step: run npx @getmarrow\/install uninstall yourself in a terminal\. No state was changed\./;
// The control-disable test's own pattern (test/ins10-control-disable.test.js NOT_OWNER): the same shape matches both.
const NOT_OWNER = /account owner[\s\S]*own terminal[\s\S]*No state was changed/;
const python = spawnSync('python3', ['-I', '-c', 'import os; os.openpty()'], { encoding: 'utf8' });
const NO_PTY = { skip: process.platform === 'win32' || python.status !== 0 ? 'needs python3 and a pseudo-terminal' : false };

// Each stream claims a terminal (isTTY true) unless the flag for it is given (any value, undefined included).
function fakeTerminal(flags = {}) {
  const streams = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() };
  for (const name of Object.keys(streams)) streams[name].isTTY = Object.prototype.hasOwnProperty.call(flags, name) ? flags[name] : true;
  return streams;
}

// A project with Marrow installed (library install, offline): what uninstall would remove.
async function installed(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ins0184-uninstall-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const w = { base, home: path.join(base, 'home'), root: path.join(base, 'home', 'proj') };
  fs.mkdirSync(path.join(w.root, '.claude'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(w.root, 'CLAUDE.md'), '# marker\n');
  await installer.install({
    cwd: w.root, home: w.home, mode: 'mcp', yes: true, dryRun: false, selfTest: false, loopGuardSelfTest: false, controller: false,
    apiKey: '', baseUrl: 'https://api.getmarrow.ai', agentId: '', mcpLocalRuntime: false, mcpRuntimeInstall: () => false, mcpRuntimeProgress: () => {},
  });
  assert.match(fs.readFileSync(path.join(w.root, '.claude', 'settings.json'), 'utf8'), /marrow-mcp/, 'Marrow hooks are installed');
  return w;
}
function snapshot(root) {
  const found = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { found[`${full}/`] = ''; walk(full); } else found[full] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(root);
  return found;
}
const hooksPresent = (w) => /marrow-mcp/.test(fs.readFileSync(path.join(w.root, '.claude', 'settings.json'), 'utf8'));
const childEnv = (w, extra = {}) => ({ PATH: process.env.PATH, HOME: w.home, TMPDIR: w.base, ...extra });
function spawnBin(w, args, { input, stdio, env } = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: w.root, env: childEnv(w, env), encoding: 'utf8', timeout: 60_000, ...(stdio ? { stdio } : { input: input ?? '' }) });
  return { status: result.status, out: `${result.stdout || ''}${result.stderr || ''}` };
}
function spawnShell(w, script, args, { env, input = '' } = {}) {
  const result = spawnSync('bash', ['-c', script, process.execPath, BIN, ...args], { cwd: w.root, env: childEnv(w, env), encoding: 'utf8', timeout: 60_000, input });
  return { status: result.status, out: `${result.stdout || ''}${result.stderr || ''}` };
}
function spawnPty(w, ttys, command, { stdin = 'null', input = '', env } = {}) {
  const result = spawnSync('python3', ['-I', PTY, ttys, stdin, '50', '--', ...command], { cwd: w.root, env: childEnv(w, env), encoding: 'utf8', timeout: 70_000, input });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  return { status: parsed.status, out: `${parsed.tty}${parsed.stdout}${parsed.stderr}`, tty: parsed.tty };
}
async function captureStdout(fn) {
  const original = process.stdout.write;
  let text = '';
  process.stdout.write = (chunk) => { text += chunk; return true; };
  try { await fn(); } finally { process.stdout.write = original; }
  return text;
}

// ---- unit rows: the in-process terminal seam (as the control-disable tests use) ----------------------------------

test('FX6-SEAM a terminal on only some of stdin, stdout and stderr is refused before anything is read or changed', async (t) => {
  const w = await installed(t);
  const before = snapshot(w.base);
  for (const missing of ['stdin', 'stdout', 'stderr']) {
    for (const args of [['uninstall'], ['uninstall', '--yes'], ['uninstall', '--yes', '--all'], ['--uninstall', '--yes', '--json']]) {
      const text = await captureStdout(() => assert.rejects(installer.runCli([...args, '--cwd', w.root, '--no-controller'], { terminal: fakeTerminal({ [missing]: false }) }), REFUSED, `${missing} ${args.join(' ')}`));
      assert.equal(text, '', 'nothing printed to stdout');
    }
  }
  assert.deepEqual(snapshot(w.base), before, 'no file changed');
  assert.ok(hooksPresent(w));
});

test('FX6-SEAM a terminal flag that is truthy but not true (1, "true", an object) is not a terminal', async (t) => {
  const w = await installed(t);
  for (const flag of [1, 'true', {}, 'yes', undefined, null]) {
    await assert.rejects(installer.runCli(['uninstall', '--yes', '--cwd', w.root, '--no-controller'], { terminal: fakeTerminal({ stdin: flag, stdout: flag, stderr: flag }) }), REFUSED, String(flag));
  }
  assert.ok(hooksPresent(w));
});

test('FX6-SAME the uninstall refusal and the control-disable refusal agree on every terminal combination', async (t) => {
  const w = await installed(t);
  const values = [true, false, 1, 'true', undefined];
  for (const stdin of values) {
    for (const stdout of values) {
      for (const stderr of values) {
        const label = JSON.stringify({ stdin, stdout, stderr });
        const home = fs.mkdtempSync(path.join(w.base, 'control-'));
        // control disable: NOT_OWNER means the terminal test failed; any other outcome (no answer to the code) means it passed.
        const controlRefused = await control.runControlCli(['control', 'disable', '--yes'], { home, terminal: fakeTerminal({ stdin, stdout, stderr }), confirmTimeoutMs: 1 })
          .then(() => false, (error) => /account owner at their own terminal/.test(error.message));
        let uninstallRefused = false;
        await captureStdout(() => installer.runCli(['uninstall', '--cwd', w.root, '--no-controller'], { terminal: fakeTerminal({ stdin, stdout, stderr }) })
          .catch((error) => { uninstallRefused = REFUSED.test(error.message); if (!uninstallRefused) throw error; }));
        assert.equal(uninstallRefused, controlRefused, label);
        assert.equal(uninstallRefused, !(stdin === true && stdout === true && stderr === true), label);
      }
    }
  }
});

test('FX6-OWNER at the owner terminal (seam) uninstall runs as before: preview, then --yes removes the Marrow hooks', async (t) => {
  const w = await installed(t);
  const preview = await captureStdout(() => installer.runCli(['uninstall', '--cwd', w.root, '--no-controller'], { terminal: fakeTerminal() }));
  assert.match(preview, /^Marrow uninstall \(preview\): \d+ Marrow entries to remove\./);
  assert.ok(hooksPresent(w));
  const applied = await captureStdout(() => installer.runCli(['uninstall', '--yes', '--cwd', w.root, '--no-controller'], { terminal: fakeTerminal() }));
  assert.match(applied, /Marrow entries removed/);
  assert.ok(!hooksPresent(w));
});

test('FX6-MESSAGE the message has the control-disable shape: why, the next step, no state changed', () => {
  assert.match(control.UNINSTALL_NOT_OWNER_TERMINAL, REFUSED);
  assert.match(control.UNINSTALL_NOT_OWNER_TERMINAL, NOT_OWNER);
});

// ---- CLI rows: the real bin, real pipes, /dev/null and a real pseudo-terminal -------------------------------------

test('FX6-ABUSE echo y piped into uninstall, stdin from /dev/null, pipes everywhere: refused with exit 1, nothing changed', async (t) => {
  const w = await installed(t);
  const before = snapshot(w.base);
  const rows = [
    ['echo y | uninstall', () => spawnShell(w, 'echo y | "$0" "$1" uninstall', [])],
    ['echo y | uninstall --yes', () => spawnShell(w, 'echo y | "$0" "$1" uninstall --yes --no-controller', [])],
    ['stdin piped with y', () => spawnBin(w, ['uninstall', '--yes', '--no-controller'], { input: 'y\nyes\n' })],
    ['stdin /dev/null', () => spawnBin(w, ['uninstall', '--yes', '--no-controller'], { stdio: ['ignore', 'pipe', 'pipe'] })],
    ['bash -c', () => spawnShell(w, 'exec "$0" "$1" uninstall --yes --no-controller', [])],
    ['chained true &&', () => spawnShell(w, 'true && "$0" "$1" uninstall --yes --no-controller', [])],
    ['chained ;', () => spawnShell(w, 'true; "$0" "$1" uninstall --yes --no-controller', [])],
    ['subshell', () => spawnShell(w, '( "$0" "$1" uninstall --yes --no-controller )', [])],
    ['--uninstall --yes', () => spawnBin(w, ['--uninstall', '--yes', '--no-controller'])],
    ['uninstall --yes --all', () => spawnBin(w, ['uninstall', '--yes', '--all', '--no-controller'])],
    ['uninstall --yes --json', () => spawnBin(w, ['uninstall', '--yes', '--json', '--no-controller'])],
    ['uninstall --yes --yes', () => spawnBin(w, ['uninstall', '--yes', '--yes', '--no-controller'])],
  ];
  for (const [what, run] of rows) {
    const result = run();
    assert.equal(result.status, 1, `${what}: ${result.out}`);
    assert.match(result.out, CLI_REFUSED, what);
  }
  assert.deepEqual(snapshot(w.base), before, 'no file changed');
});

test('FX6-ABUSE --force (not an installer flag) and -y (the --yes alias): refused with exit 1, nothing changed', async (t) => {
  const w = await installed(t);
  const before = snapshot(w.base);
  for (const args of [['uninstall', '--force'], ['uninstall', '-y'], ['uninstall', '--yes', '--force'], ['uninstall', '-y', '--yes']]) {
    const result = spawnBin(w, args);
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.out}`);
    assert.match(result.out, /Unknown argument|uninstall was refused/, args.join(' '));
  }
  assert.deepEqual(snapshot(w.base), before);
});

test('FX6-ABUSE environment variables cannot stand in for the terminal (uninstall and control disable alike)', async (t) => {
  const w = await installed(t);
  const before = snapshot(w.base);
  const env = { FORCE_TTY: '1', CI: 'true', TERM: 'dumb', MARROW_YES: '1', MARROW_OWNER: '1', MARROW_OWNER_CONFIRMED: '1', MARROW_ASSUME_YES: '1', YES: '1', CONFIRM: '1', FORCE: '1', FORCE_COLOR: '1', MARROW_UNINSTALL_CONFIRM: '1' };
  for (const [name, value] of [...Object.entries(env).map(([key, setting]) => [key, { [key]: setting }]), ['all at once', env]]) {
    const uninstall = spawnBin(w, ['uninstall', '--yes', '--no-controller'], { env: value });
    assert.equal(uninstall.status, 1, `${name}: ${uninstall.out}`);
    assert.match(uninstall.out, CLI_REFUSED, name);
    const disable = spawnBin(w, ['control', 'disable', '--yes'], { env: value });
    assert.equal(disable.status, 1, `${name}: control disable`);
    assert.match(disable.out, NOT_OWNER, `${name}: control disable`);
  }
  assert.deepEqual(snapshot(w.base), before);
});

test('FX6-PTY a real terminal on only some streams is refused, as control disable is: stdout redirected, stderr redirected, stdin piped or /dev/null', NO_PTY, async (t) => {
  const w = await installed(t);
  const before = snapshot(w.base);
  for (const [ttys, stdin, label] of [['ie', 'null', 'stdout redirected only'], ['io', 'null', 'stderr redirected only'], ['oe', 'null', 'stdin /dev/null'], ['oe', 'pipe', 'stdin piped (echo y)'], ['-', 'null', 'no terminal at all']]) {
    const uninstall = spawnPty(w, ttys, [process.execPath, BIN, 'uninstall', '--yes', '--no-controller'], { stdin, input: 'y\n' });
    assert.equal(uninstall.status, 1, `${label}: ${uninstall.out}`);
    assert.match(uninstall.out, CLI_REFUSED, label);
    const disable = spawnPty(w, ttys, [process.execPath, BIN, 'control', 'disable', '--yes'], { stdin, input: 'y\n' });
    assert.equal(disable.status, 1, `${label}: control disable ${disable.out}`);
    assert.match(disable.out, NOT_OWNER, `${label}: control disable refuses the same input`);
  }
  assert.deepEqual(snapshot(w.base), before);
});

test('FX6-PTY at a real terminal on stdin, stdout and stderr uninstall runs, directly and through bash -c (as control disable reaches its code prompt)', NO_PTY, async (t) => {
  const w = await installed(t);
  const preview = spawnPty(w, 'ioe', [process.execPath, BIN, 'uninstall', '--no-controller']);
  assert.equal(preview.status, 0, preview.out);
  assert.match(preview.tty, /Marrow uninstall \(preview\)/);
  assert.ok(hooksPresent(w));
  // control disable passes the same terminal test here and reaches its code prompt (no answer: not confirmed).
  const disable = spawnPty(w, 'ioe', [process.execPath, '-e', `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'control-state'))}).runControlCli(['control','disable','--yes'],{home:${JSON.stringify(w.home)},confirmTimeoutMs:200}).then(()=>process.exit(0),(e)=>{process.stderr.write(e.message+'\\n');process.exit(1);})`]);
  assert.match(disable.tty, /To confirm, type \d{6}/, disable.out);
  assert.doesNotMatch(disable.tty, NOT_OWNER);
  const applied = spawnPty(w, 'ioe', ['bash', '-c', 'true && exec "$0" "$1" uninstall --yes --no-controller', process.execPath, BIN]);
  assert.equal(applied.status, 0, applied.out);
  assert.match(applied.tty, /Marrow entries removed/);
  assert.ok(!hooksPresent(w));
});
