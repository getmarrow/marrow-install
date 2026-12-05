// F-c (installer 0.1.84): the keyless doctor's "agent plugin not counted: <host>" line carries the same reason and fix
// text the keyed doctor prints for that plugin (src/agent-plugins.js describeAgentPlugin). Wording only: which plugin
// is counted does not change. Every row runs the real CLI in a child process inside a private fake home, offline.
require('./support/isolated-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { detectAgentPlugins, describeAgentPlugin } = require('../src/agent-plugins');
const { printReport } = require('../src/installer');

const BIN = path.join(__dirname, '..', 'bin', 'marrow-install.js');
const SUPPORT = (name) => path.join(__dirname, 'support', name);
const EARLY = 'No Marrow key is on this machine yet';

function world(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ins0184-plugin-')));
  t.after(() => { fs.chmodSync(root, 0o700); fs.rmSync(root, { recursive: true, force: true }); });
  const w = { root, home: path.join(root, 'home'), proj: path.join(root, 'proj'), net: path.join(root, 'net.jsonl') };
  for (const dir of [w.home, w.proj, path.join(w.home, '.marrow')]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(w.home, 0o700);
  fs.writeFileSync(path.join(w.proj, 'CLAUDE.md'), '# marker\n');
  return w;
}
function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o644 });
}
function claudePlugin(w, { version = '0.2.1', enabled = true } = {}) {
  const copy = path.join(w.home, '.claude', 'plugins', 'cache', 'getmarrow', 'marrow', '0.2.1');
  const pre = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/marrow-launch.cjs" claude-pre-action-hook';
  put(path.join(copy, '.claude-plugin', 'plugin.json'), { name: 'marrow', version: '0.2.1' });
  put(path.join(copy, 'scripts', 'marrow-launch.cjs'), '// launcher\n');
  put(path.join(copy, 'hooks', 'hooks.json'), { hooks: Object.fromEntries(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'].map((event) => [event, [{ hooks: [{ type: 'command', command: event === 'PreToolUse' ? pre : `${pre}-other` }] }]])) });
  put(path.join(w.home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'marrow@getmarrow': [{ scope: 'user', installPath: copy, version }] } });
  put(path.join(w.home, '.claude', 'settings.json'), { enabledPlugins: { 'marrow@getmarrow': enabled } });
  return copy;
}
function doctor(w, args) {
  const env = { PATH: process.env.PATH, HOME: w.home, TMPDIR: w.root, CAPTURE_FILE: w.net, M2_STUB_NPM: '1', HOMEROOT_PASSWD_HOME: path.join(w.root, 'no-passwd-home') };
  const child = spawnSync(process.execPath, ['--require', SUPPORT('m2-network-recorder.js'), '--require', SUPPORT('homeroot-preload.cjs'), BIN, ...args], {
    cwd: w.proj, env, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { code: child.status, out: `${child.stdout}${child.stderr}`, stdout: child.stdout };
}

const CASES = [
  ['a group-writable home (umask 002)', (w) => { claudePlugin(w); fs.chmodSync(w.home, 0o775); }, /writable by other users \(by a group only[\s\S]*Fix, one line: chmod/],
  ['a world-writable hooks file', (w) => { const copy = claudePlugin(w); fs.chmodSync(path.join(copy, 'hooks', 'hooks.json'), 0o646); }, /is writable by other users\. Fix: chmod go-w /],
  ['a version that is not a plain number', (w) => claudePlugin(w, { version: 'latest' }), /its installed version is not a plain version number\. Fix: reinstall it with /],
  ['a plugin turned off', (w) => claudePlugin(w, { enabled: false }), /Marrow plugin installed but not enabled; not counted/],
];
for (const [what, make, reason] of CASES) {
  test(`FX1-REASON keyless doctor, ${what}: the not-counted line carries the keyed doctor's reason and fix`, (t) => {
    const w = world(t);
    make(w);
    const json = doctor(w, ['doctor', '--json']);
    const report = JSON.parse(json.stdout);
    const plugin = report.doctor.agent_plugins.find((entry) => entry.host === 'claude-code');
    assert.equal(plugin.counted, false, 'not counted, as at BASE');
    assert.match(plugin.summary, reason);
    // The keyed doctor's line for this plugin is `- agent plugin: <summary>`; the keyless one carries the same text.
    let keyed = '';
    printReport(report, (text) => { keyed += text; });
    assert.ok(keyed.includes(`- agent plugin: ${plugin.summary}\n`), 'the keyed doctor prints this summary');
    assert.equal(plugin.summary, describeAgentPlugin(detectAgentPlugins({ home: w.home, project: w.proj }).find((entry) => entry.host === 'claude-code')));
    const plain = doctor(w, ['doctor']);
    assert.ok(plain.out.includes(EARLY), plain.out);
    const line = plain.out.split('\n').find((entry) => entry.startsWith('- agent plugin not counted: claude-code'));
    assert.equal(line, `- agent plugin not counted: claude-code: ${plugin.summary}`, plain.out);
  });
}

test('FX1-COUNTED a counted plugin gives no "not counted" line, and the keyless print still says the key comes first', (t) => {
  const w = world(t);
  claudePlugin(w);
  const report = JSON.parse(doctor(w, ['doctor', '--json']).stdout);
  assert.equal(report.doctor.agent_plugins.find((entry) => entry.host === 'claude-code').counted, true);
  const plain = doctor(w, ['doctor']);
  assert.ok(!plain.out.includes('agent plugin not counted'), plain.out);
});

test('FX1-SAME-COUNT wording only: the counted flag in doctor --json is the one detectAgentPlugins gives, for every case', (t) => {
  for (const [, make] of CASES) {
    const w = world(t);
    make(w);
    const report = JSON.parse(doctor(w, ['doctor', '--json']).stdout);
    const direct = detectAgentPlugins({ home: w.home, project: w.proj });
    assert.deepEqual(report.doctor.agent_plugins.map((entry) => [entry.host, entry.counted]), direct.map((entry) => [entry.host, entry.counted]));
  }
});
