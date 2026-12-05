require('./support/isolated-environment');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { managedSettingsPath, claudeSettingsFacts, riskWarnings } = require('../src/risk-warnings');
const { install, printReport } = require('../src/installer');

// FU-5 (installer 0.1.84): a risk warning when a Claude Code settings file the risk check reads, the managed settings
// file included, has permissions.defaultMode exactly "bypassPermissions". It names the file and the fix; it is a
// warning, never a refusal. The word anywhere else gives no warning. A managed file that cannot be read is reported.

function workspace() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ins0184-bypass-'));
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(project, { mode: 0o700 });
  return { base, home, project, managed: path.join(base, 'etc', 'claude-code', 'managed-settings.json'), cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
  return file;
}
const FILES = {
  user: (ws) => path.join(ws.home, '.claude', 'settings.json'),
  project: (ws) => path.join(ws.project, '.claude', 'settings.json'),
  local: (ws) => path.join(ws.project, '.claude', 'settings.local.json'),
  managed: (ws) => ws.managed,
};
const LABEL = { user: '~/.claude/settings.json', project: '.claude/settings.json', local: '.claude/settings.local.json', managed: (ws) => ws.managed };
const labelOf = (scope, ws) => (typeof LABEL[scope] === 'function' ? LABEL[scope](ws) : LABEL[scope]);
const marker = () => `zzfixture-${crypto.randomBytes(16).toString('hex')}`;
const warnings = (ws) => riskWarnings({ settings: claudeSettingsFacts({ home: ws.home, root: ws.project, managedPath: ws.managed }), env: {}, keyPresent: true });
const bypass = (list) => list.find((entry) => entry.id === 'bypass_permissions_mode');
const BYPASS = { permissions: { defaultMode: 'bypassPermissions' } };

for (const scope of Object.keys(FILES)) {
  test(`FX4-FIRES defaultMode bypassPermissions in the ${scope} settings file warns, naming the file and the fix`, () => {
    const ws = workspace();
    try {
      const secret = marker();
      put(FILES[scope](ws), { permissions: { defaultMode: 'bypassPermissions', allow: ['Read'] }, note: secret });
      const list = warnings(ws);
      const warning = bypass(list);
      assert.ok(warning, list.map((entry) => entry.id).join(','));
      assert.ok(warning.text.includes(labelOf(scope, ws)), warning.text);
      assert.match(warning.text, /Remove defaultMode from the permissions block/);
      assert.match(warning.text, /restart Claude Code/);
      assert.ok(!JSON.stringify(list).includes(secret), 'no settings text');
      assert.equal(list.filter((entry) => entry.id === 'bypass_permissions_mode').length, 1);
    } finally { ws.cleanup(); }
  });
}

test('FX4-FIRES several files are named in one warning', () => {
  const ws = workspace();
  try {
    put(FILES.user(ws), BYPASS);
    put(FILES.managed(ws), BYPASS);
    const warning = bypass(warnings(ws));
    assert.ok(warning.text.includes(LABEL.user) && warning.text.includes(ws.managed), warning.text);
    assert.match(warning.text, /each file/);
  } finally { ws.cleanup(); }
});

test('FX4-PATH the managed settings file is read at its platform path', () => {
  assert.equal(managedSettingsPath('linux', {}), '/etc/claude-code/managed-settings.json');
  assert.equal(managedSettingsPath('darwin', {}), '/Library/Application Support/ClaudeCode/managed-settings.json');
  assert.equal(managedSettingsPath('win32', { ProgramData: 'D:\\ProgramData' }), 'D:\\ProgramData\\ClaudeCode\\managed-settings.json');
  assert.equal(managedSettingsPath('win32', {}), 'C:\\ProgramData\\ClaudeCode\\managed-settings.json');
  // With no seam, claudeSettingsFacts reads the platform path: listed only when it is there (most machines have none).
  const ws = workspace();
  try {
    const facts = claudeSettingsFacts({ home: ws.home, root: ws.project });
    const there = fs.existsSync(managedSettingsPath());
    assert.equal(facts.files.some((file) => file.label === managedSettingsPath()), there);
    assert.equal(facts.files.length, there ? 4 : 3);
  } finally { ws.cleanup(); }
});

const NO_WARNING = [
  ['an allow rule string', { permissions: { allow: ['bypassPermissions', 'Bash(bypassPermissions)'] } }],
  ['a description value', { description: 'bypassPermissions', permissions: { allow: ['Read'] } }],
  ['a key with another name', { permissions: { mode: 'bypassPermissions', default_mode: 'bypassPermissions' } }],
  ['defaultmode (wrong case key)', { permissions: { defaultmode: 'bypassPermissions' } }],
  ['DefaultMode (wrong case key)', { permissions: { DefaultMode: 'bypassPermissions' } }],
  ['defaultMode acceptEdits', { permissions: { defaultMode: 'acceptEdits' } }],
  ['defaultMode default', { permissions: { defaultMode: 'default' } }],
  ['defaultMode plan', { permissions: { defaultMode: 'plan' } }],
  ['defaultMode in another case', { permissions: { defaultMode: 'BypassPermissions' } }],
  ['defaultMode with spaces', { permissions: { defaultMode: ' bypassPermissions ' } }],
  ['defaultMode as an array', { permissions: { defaultMode: ['bypassPermissions'] } }],
  ['defaultMode at the top level', { defaultMode: 'bypassPermissions' }],
  ['nested in a different object', { other: { permissions: { defaultMode: 'bypassPermissions' } } }],
  ['nested below permissions', { permissions: { nested: { defaultMode: 'bypassPermissions' } } }],
  ['permissions as an array', { permissions: [{ defaultMode: 'bypassPermissions' }] }],
  ['in the env block', { env: { CLAUDE_DEFAULT_MODE: 'bypassPermissions' } }],
];
for (const [what, settings] of NO_WARNING) {
  test(`FX4-NEG "bypassPermissions" as ${what}: no warning`, () => {
    for (const scope of Object.keys(FILES)) {
      const ws = workspace();
      try {
        put(FILES[scope](ws), settings);
        const list = warnings(ws);
        assert.equal(bypass(list), undefined, `${scope}: ${list.map((entry) => entry.id)}`);
        assert.equal(list.find((entry) => entry.id === 'settings_unreadable'), undefined, scope);
      } finally { ws.cleanup(); }
    }
  });
}

const MANAGED_UNREADABLE = [
  ['a directory', 'cannot be read', (file) => fs.mkdirSync(file, { recursive: true })],
  ['invalid JSON', 'not a JSON object', (file) => put(file, '{"permissions":{"defaultMode":"bypassPermissions",}}')],
  ['two BOMs', 'not a JSON object', (file) => put(file, `\ufeff\ufeff${JSON.stringify(BYPASS)}`)],
  ['over 1 MiB', 'over 1 MiB, not read', (file) => put(file, `{"permissions":{"defaultMode":"bypassPermissions"},"pad":"${'x'.repeat(1_100_000)}"}`)],
  ['a broken link', 'cannot be read', (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.symlinkSync(path.join(path.dirname(file), 'nowhere', 'x'), file); }, 'missing'],
  ['a file below a non-folder', 'cannot be read', (file) => { fs.mkdirSync(path.dirname(path.dirname(file)), { recursive: true }); put(path.dirname(file), 'not a folder'); }, 'missing'],
];
for (const [what, word, make, expectState] of MANAGED_UNREADABLE) {
  test(`FX4-MANAGED-UNREADABLE a managed file that is ${what} is ${expectState === 'missing' ? 'treated like a missing file, as for the other three' : 'reported as settings_unreadable, never skipped'}`, () => {
    const ws = workspace();
    try {
      make(ws.managed);
      const facts = claudeSettingsFacts({ home: ws.home, root: ws.project, managedPath: ws.managed });
      const list = riskWarnings({ settings: facts, env: {}, keyPresent: true });
      if (expectState === 'missing') {
        // ENOENT / ENOTDIR are "missing" for every settings file (as at BASE for the other three): nothing is there to read.
        assert.equal(facts.files.some((file) => file.label === ws.managed), false);
        return;
      }
      const unreadable = list.find((entry) => entry.id === 'settings_unreadable');
      assert.ok(unreadable, list.map((entry) => entry.id).join(','));
      assert.ok(unreadable.text.includes(`${ws.managed} (${word})`), unreadable.text);
      assert.match(unreadable.text, /a permission mode that skips every prompt/);
    } finally { ws.cleanup(); }
  });
}

test('FX4-MANAGED-UNREADABLE a managed file with no read permission is reported (skipped when the suite runs as root)', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
  const ws = workspace();
  try {
    put(ws.managed, BYPASS);
    fs.chmodSync(ws.managed, 0o000);
    const unreadable = warnings(ws).find((entry) => entry.id === 'settings_unreadable');
    assert.ok(unreadable && unreadable.text.includes(`${ws.managed} (cannot be read)`));
    fs.chmodSync(ws.managed, 0o644);
  } finally { ws.cleanup(); }
});

test('FX4-BOM a BOM before a bypassPermissions file does not hide the warning (FX-3 abuse row)', () => {
  for (const scope of Object.keys(FILES)) {
    const ws = workspace();
    try {
      put(FILES[scope](ws), `\ufeff${JSON.stringify(BYPASS)}`);
      const list = warnings(ws);
      assert.ok(bypass(list), `${scope}: ${list.map((entry) => entry.id)}`);
      assert.equal(list.find((entry) => entry.id === 'settings_unreadable'), undefined, scope);
    } finally { ws.cleanup(); }
  }
});

test('FX4-WARN-ONLY doctor and setup end to end: the warning is printed and nothing is refused', async () => {
  for (const scope of ['user', 'project', 'local']) {
    const ws = workspace();
    try {
      put(FILES[scope](ws), BYPASS);
      for (const doctor of [true, false]) {
        const report = await install({
          cwd: ws.project, home: ws.home, mode: 'mcp', selfTest: false, loopGuardSelfTest: false, apiKey: '', baseUrl: 'https://api.getmarrow.ai',
          agentId: 'ins0184-fixture', controller: false, processCommands: [], mcpRegistryMetadata: null, yes: false, dryRun: !doctor, doctor,
          seatbeltStatus: true, seatbeltStatusTimeoutMs: 4000,
          seatbeltStatusCommand: { command: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(`${JSON.stringify({ mode: 'seatbelt', reasons: [] })}\n`)})`] },
        });
        const warning = report.risk_warnings.find((entry) => entry.id === 'bypass_permissions_mode');
        assert.ok(warning && warning.text.includes(LABEL[scope]), `${scope} doctor=${doctor}`);
        let text = '';
        printReport(report, (chunk) => { text += chunk; });
        assert.ok(text.includes(warning.text), `${scope} doctor=${doctor}: printed`);
      }
    } finally { ws.cleanup(); }
  }
});
