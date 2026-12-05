// F-a (installer 0.1.84): when the private install log cannot be written, the one command prints ONE line before the
// full report saying the log was not written and why, by the error code only (never the error message text and
// never a path beyond the log folder the installer chose), then the report as before. The exit code is unchanged.
require('./support/isolated-environment');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const BIN = path.join(__dirname, '..', 'bin', 'marrow-install.js');
const PRELOAD = path.join(__dirname, 'support', 'ins0184-log-error-preload.js');
const STATUS_STUB = path.join(__dirname, 'support', 'status-child-stub.js');
const LINE = /^The install log was not written to ~\/\.marrow\/logs \(([A-Z][A-Z0-9_]+)\); the full report follows\.$/;
const PROOF = JSON.stringify({ pass: true, isolated: true, live_hook_observed: false, repeat_denied: true, mutation_reset: true, owner_disabled_bypass: true });

function tempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function startStubApi() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const body = raw ? JSON.parse(raw) : {};
        const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
        const data = {
          '/v1/agent/think': { decision_id: 'dec_log' },
          '/v1/agent/commit': { committed: true, decision_id: body.decision_id },
          '/v1/agent/status': { ok: true, enabled: true, health: 'healthy', identity: { agent_id: 'log-fixture', bound_agent_ids: ['log-fixture'] } },
          '/v1/agent/runtime': { ok: true, agent_id: 'log-fixture', decision_id: 'rtdec_log', runtime_authorization: { id: 'gr_log', decision_state: 'created', decision_id: 'rtdec_log' }, risk_gate: { allow: true, decision: 'proceed', enforced: false } },
          '/v1/agent/first-value': { ok: true, active: true, activation_receipt: { id: 'act_log', decision_id: body.decision_id, agent_id: body.agent_id, outcome_success: true, outcome_recorded_at: '2026-09-30T00:00:00.000Z', server_confirmed: true, capture_verified: true, intervention_verified: true, closure_verified: true } },
          '/v1/agent/integrations/events': { accepted: true, evidence_authority: 'client_self_reported' },
        }[pathname] || {};
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data }));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function runBin(args, { cwd, env, preload = false }) {
  return new Promise((resolve) => {
    const nodeOptions = [`--require=${STATUS_STUB}`, ...(preload ? [`--require=${PRELOAD}`] : [])].join(' ');
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { MARROW_LOCAL_RUNTIME: '0', ...env, NODE_OPTIONS: nodeOptions }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end('');
  });
}

// One first install with a stub API. `prepare(home)` breaks the log folder; `extraEnv` drives the preload.
async function firstInstall({ prepare = () => {}, extraEnv = {}, preload = false } = {}) {
  const home = tempDir('marrow-ins0184-log-home-');
  const project = tempDir('marrow-ins0184-log-proj-');
  const fakeBin = tempDir('marrow-ins0184-log-bin-');
  fs.writeFileSync(path.join(project, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(fakeBin, 'npx'), `#!/bin/sh\nprintf '%s' '${PROOF}'\n`, { mode: 0o755 });
  const key = `zzfixture-${crypto.randomBytes(16).toString('hex')}`;
  const api = await startStubApi();
  try {
    prepare(home);
    const env = { PATH: `${fakeBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`, HOME: home, MARROW_API_KEY: key, MARROW_BASE_URL: api.url, ...extraEnv };
    const result = await runBin(['--no-controller'], { cwd: project, env, preload });
    return { ...result, key, home };
  } finally {
    api.server.close();
    for (const directory of [project, fakeBin]) fs.rmSync(directory, { recursive: true, force: true });
    try { fs.chmodSync(path.join(home, '.marrow'), 0o700); } catch {}
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function checkFailedLog(result, code, { marker = null } = {}) {
  const out = `${result.stdout}${result.stderr}`;
  const lines = result.stdout.split('\n');
  const found = lines.filter((line) => /install log was not written/.test(line));
  assert.equal(found.length, 1, `exactly one log line:\n${result.stdout}`);
  const match = LINE.exec(found[0]);
  assert.ok(match, found[0]);
  assert.equal(match[1], code);
  const at = lines.indexOf(found[0]);
  assert.equal(lines[at + 1], 'Marrow passive installer', 'the full report follows the line');
  assert.equal(lines.slice(0, at).some((line) => line === 'Marrow passive installer'), false, 'the line comes before the report');
  assert.ok(!lines.some((line) => line.startsWith('Full report: ')), 'no log path is claimed');
  assert.ok(!out.includes(result.key), 'the key is never printed');
  if (marker) assert.ok(!out.includes(marker), 'the error message text is never printed');
  assert.ok(!out.includes('/var/fixture/other/path'), 'no path from the error');
}

test('FX2-BASELINE the log is written: no log-failure line, Full report path, exit 0', async () => {
  const result = await firstInstall();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!/install log was not written/.test(result.stdout), result.stdout);
  assert.match(result.stdout.trim().split('\n').at(-1), /^Full report: .*\/\.marrow\/logs\/install-.+\.log$/);
});

test('FX2-ENOSPC a full disk (ENOSPC stub): one line with the code, the report, exit unchanged, no message text', async () => {
  const marker = `zzmarker-${crypto.randomBytes(8).toString('hex')}`;
  const result = await firstInstall({ preload: true, extraEnv: { INS0184_LOG_ERROR: 'ENOSPC', INS0184_LOG_MARKER: marker } });
  assert.equal(result.status, 0, result.stderr);
  checkFailedLog(result, 'ENOSPC', { marker });
});

test('FX2-EACCES the log folder is in a folder the user cannot write: one line with EACCES, the report, exit unchanged', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, async () => {
  const result = await firstInstall({
    prepare: (home) => {
      // ~/.marrow exists but is read-only for its owner, so ~/.marrow/logs cannot be created.
      fs.mkdirSync(path.join(home, '.marrow'), { mode: 0o700 });
      fs.chmodSync(path.join(home, '.marrow'), 0o500);
    },
  });
  assert.equal(result.status, 0, result.stderr);
  checkFailedLog(result, 'EACCES');
});

test('FX2-UNSAFE a log folder that is a link: the installer\'s own code, the report, exit unchanged', async () => {
  const result = await firstInstall({
    prepare: (home) => {
      const elsewhere = path.join(home, 'elsewhere');
      fs.mkdirSync(elsewhere, { mode: 0o700 });
      fs.mkdirSync(path.join(home, '.marrow'), { mode: 0o700 });
      fs.symlinkSync(elsewhere, path.join(home, '.marrow', 'logs'));
    },
  });
  assert.equal(result.status, 0, result.stderr);
  checkFailedLog(result, 'UNSAFE_LOG_DIRECTORY');
});

test('FX2-CODES other codes are printed as codes; an error with no code says UNKNOWN; a code that is not a plain code is never echoed', async () => {
  for (const [given, shown] of [['EROFS', 'EROFS'], ['EDQUOT', 'EDQUOT'], ['NOCODE', 'UNKNOWN'], ['e/../x', 'UNKNOWN']]) {
    const marker = `zzmarker-${crypto.randomBytes(8).toString('hex')}`;
    const result = await firstInstall({ preload: true, extraEnv: { INS0184_LOG_ERROR: given, INS0184_LOG_MARKER: marker } });
    assert.equal(result.status, 0, `${given}: ${result.stderr}`);
    checkFailedLog(result, shown, { marker });
  }
});
