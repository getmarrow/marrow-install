require('./support/isolated-environment');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { readSettingsFile, claudeSettingsFacts, riskWarnings } = require('../src/risk-warnings');
const { install } = require('../src/installer');

// FU-7 (installer 0.1.84): the risk check reads a Claude Code settings file whose text is empty or JSON whitespace
// only as {}, and drops ONE leading byte-order mark before parsing. Anything else that does not parse still warns
// (settings_unreadable), and the risk rules run on a BOM file exactly as on the same file without the mark.

function workspace() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ins0184-bom-'));
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(project, { mode: 0o700 });
  return { base, home, project, managed: path.join(base, 'managed', 'managed-settings.json'), cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  fs.writeFileSync(file, text, { mode: 0o644 });
  return file;
}
const USER = (ws) => path.join(ws.home, '.claude', 'settings.json');
const LOCAL = (ws) => path.join(ws.project, '.claude', 'settings.local.json');
const marker = () => `zzfixture-${crypto.randomBytes(16).toString('hex')}`;
const facts = (ws) => claudeSettingsFacts({ home: ws.home, root: ws.project, managedPath: ws.managed });
const warningIds = (ws, extra = {}) => riskWarnings({ settings: facts(ws), env: {}, keyPresent: true, ...extra }).map((entry) => entry.id);
const BLANKET = '{"permissions":{"allow":["Bash(*)"]}}';
const HOOKS_OFF = '{"env":{"MARROW_AUTO_HOOK":"off"}}';

test('FX3-EMPTY an empty or whitespace-only settings file reads as {}: no settings_unreadable and no risk warning', () => {
  for (const text of ['', ' ', '\n', '\r\n\t \n', '﻿', '﻿\n  \n']) {
    const ws = workspace();
    try {
      put(LOCAL(ws), text);
      assert.deepEqual(readSettingsFile(LOCAL(ws)), { state: 'read', value: {} }, JSON.stringify(text));
      assert.deepEqual(warningIds(ws), [], JSON.stringify(text));
    } finally { ws.cleanup(); }
  }
});

test('FX3-BOM one leading BOM before a valid object is read, and the rules run on it as without the BOM', () => {
  for (const [body, id] of [[BLANKET, 'blanket_bash_allow'], [HOOKS_OFF, 'auto_hook_off']]) {
    for (const prefix of ['', '﻿']) {
      const ws = workspace();
      try {
        put(USER(ws), `${prefix}${body}\n`);
        const read = readSettingsFile(USER(ws));
        assert.equal(read.state, 'read', `${JSON.stringify(prefix)} ${body}`);
        assert.deepEqual(read.value, JSON.parse(body));
        const ids = warningIds(ws);
        assert.ok(ids.includes(id), `the BOM does not hide ${id}: ${ids}`);
        assert.ok(!ids.includes('settings_unreadable'), ids.join(','));
      } finally { ws.cleanup(); }
    }
  }
});

// Abuse: every text that is not (one BOM +) a JSON object, and not empty, still warns.
const STILL_UNREADABLE = [
  ['BOM + bad JSON', () => `﻿{"permissions":{"allow":["Bash",]},"note":"${marker()}"}`],
  ['two BOMs + valid JSON', () => `﻿﻿${BLANKET}`],
  ['two BOMs only', () => '﻿﻿'],
  ['BOM not at the start', () => ` ﻿${BLANKET}`],
  ['BOM inside the object', () => `{﻿"permissions":{"allow":["Bash(*)"]}}`],
  ['a NUL byte only', () => '\u0000'],
  ['NUL bytes only', () => '\u0000\u0000\u0000\u0000'],
  ['binary bytes', () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe])],
  ['UTF-16 LE BOM + JSON', () => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(BLANKET, 'utf16le')])],
  ['a non-JSON space (NBSP) only', () => ' '],
  ['a vertical tab and form feed only', () => '\u000b\u000c'],
  ['BOM + an array', () => '﻿["Bash(*)"]'],
  ['BOM + a string', () => '﻿"bypassPermissions"'],
  ['BOM + null', () => '﻿null'],
];
for (const [what, make] of STILL_UNREADABLE) {
  test(`FX3-ABUSE ${what} still raises settings_unreadable`, () => {
    const ws = workspace();
    try {
      put(LOCAL(ws), make());
      assert.equal(readSettingsFile(LOCAL(ws)).state, 'invalid', what);
      const warnings = riskWarnings({ settings: facts(ws), env: {}, keyPresent: true });
      const unreadable = warnings.find((entry) => entry.id === 'settings_unreadable');
      assert.ok(unreadable, `${what}: ${warnings.map((entry) => entry.id)}`);
      assert.ok(unreadable.text.includes('.claude/settings.local.json (not a JSON object)'), unreadable.text);
    } finally { ws.cleanup(); }
  });
}

test('FX3-DOCTOR doctor end to end: a BOM user settings file with a blanket Bash allow warns blanket_bash_allow; an empty local file warns nothing', async () => {
  const ws = workspace();
  try {
    const secret = marker();
    put(USER(ws), `﻿{"permissions":{"allow":["Bash(*)"]},"note":"${secret}"}`);
    put(LOCAL(ws), '');
    const report = await install({
      cwd: ws.project, home: ws.home, mode: 'mcp', selfTest: false, loopGuardSelfTest: false, apiKey: '', baseUrl: 'https://api.getmarrow.ai',
      agentId: 'ins0184-fixture', controller: false, processCommands: [], mcpRegistryMetadata: null, yes: false, dryRun: false, doctor: true,
      seatbeltStatus: true, seatbeltStatusTimeoutMs: 4000,
      seatbeltStatusCommand: { command: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(`${JSON.stringify({ mode: 'seatbelt', reasons: [] })}\n`)})`] },
    });
    const ids = report.risk_warnings.map((entry) => entry.id);
    assert.ok(ids.includes('blanket_bash_allow'), ids.join(','));
    assert.ok(!ids.includes('settings_unreadable'), ids.join(','));
    const states = Object.fromEntries(report.doctor.claude_settings.files.map((file) => [file.label, file.state]));
    assert.equal(states['~/.claude/settings.json'], 'read');
    assert.equal(states['.claude/settings.local.json'], 'read');
    assert.ok(!JSON.stringify(report).includes(secret), 'no settings text in the report');
  } finally { ws.cleanup(); }
});
