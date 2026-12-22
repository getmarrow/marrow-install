const { deadRegistryHome } = require('./support/isolated-environment');
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');

const PINS = require('../src/pins');
const control = require('../src/control-state');
const {
  applyPlan,
  buildPlan,
  detectEnvironment,
  inspectLifecycleSpool,
  inspectSdkDependency,
  install,
  installSummaryLines,
  printKeylessDoctor,
  printReport,
  recordManagedRoot,
  refreshHomeManagedConfigs,
  refreshManagedRoots,
  runPostPluginUpdate,
  spoolBacklogWarning,
} = require('../src/installer');
const {
  continueMcpYaml,
  isMarrowContinueYaml,
  parseContinueMcpEnv,
  parseJsoncObject,
} = require('../src/harness-configs');

const BIN = path.join(__dirname, '..', 'bin', 'marrow-install.js');
const WRITE = { yes: true, dryRun: false, doctor: false };

function tempDir(prefix = 'marrow-0190-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function writeOwnerEnv(home, content, mode = 0o600) {
  const dir = path.join(home, '.marrow');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, 'env');
  fs.writeFileSync(filePath, content, { mode });
  fs.chmodSync(filePath, mode);
  return filePath;
}

function writeSpoolFile(home, name, rows, { dirMode = 0o700, fileMode = 0o600 } = {}) {
  const marrowDir = path.join(home, '.marrow');
  const spoolDir = path.join(marrowDir, 'spool');
  fs.mkdirSync(marrowDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(spoolDir, { recursive: true, mode: dirMode });
  fs.chmodSync(spoolDir, dirMode);
  const filePath = path.join(spoolDir, name);
  fs.writeFileSync(filePath, JSON.stringify(rows), { mode: fileMode });
  fs.chmodSync(filePath, fileMode);
  return filePath;
}

// ===========================================================================
// Fix 1: Preflight auth check on `control enable`
// ===========================================================================

test('0.1.90 Fix 1: control enable refuses when no key is present and leaves local control disabled', async () => {
  const home = tempDir('marrow-ctl-nokey-');
  try {
    control.writeLocalControlState(false, { home });
    await assert.rejects(
      control.runControlCli(['control', 'enable'], { home, env: {} }),
      (error) => {
        assert.match(error.message, /control enable refused/i);
        assert.match(error.message, /~\/\.marrow\/env/);
        assert.match(error.message, /npx -y @getmarrow\/install@latest activate/);
        assert.match(error.message, /--force/);
        return true;
      },
    );
    assert.equal(control.readLocalControlState({ home }).enabled, false);

    // Real CLI subprocess exits non-zero and keeps local control disabled
    const spawned = spawnSync(process.execPath, [BIN, 'control', 'enable'], {
      env: { PATH: process.env.PATH, HOME: home },
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.notEqual(spawned.status, 0);
    assert.match(spawned.stderr, /npx -y @getmarrow\/install@latest activate/);
    assert.equal(control.readLocalControlState({ home }).enabled, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('0.1.90 Fix 1: control enable refuses on HTTP 401 from process env or ~/.marrow/env without printing key bytes', async () => {
  const home = tempDir('marrow-ctl-401-');
  const envKey = 'mrw_secret_env_key_do_not_leak_401';
  const fileKey = 'mrw_secret_file_key_do_not_leak_401';
  try {
    control.writeLocalControlState(false, { home });

    // Process env key rejected with 401 (unallowlisted remote MARROW_BASE_URL ignored, falls back to official endpoint)
    await assert.rejects(
      control.runControlCli(['control', 'enable'], {
        home,
        env: { MARROW_API_KEY: envKey, MARROW_BASE_URL: 'https://api.example.test' },
        fetch: async (url, init) => {
          assert.equal(url, 'https://api.getmarrow.ai/v1/agent/status');
          assert.equal(init.headers.authorization, `Bearer ${envKey}`);
          return { ok: false, status: 401 };
        },
      }),
      (error) => {
        assert.match(error.message, /MARROW_API_KEY from process env/);
        assert.match(error.message, /401/);
        assert.match(error.message, /npx -y @getmarrow\/install@latest activate/);
        assert.match(error.message, /--force/);
        assert.equal(error.message.includes(envKey), false, 'must never print key bytes');
        return true;
      },
    );
    assert.equal(control.readLocalControlState({ home }).enabled, false);

    // Owner-only ~/.marrow/env key rejected with 401 (and untrusted MARROW_BASE_URL ignored)
    writeOwnerEnv(home, `MARROW_API_KEY=${fileKey}\n`);
    const seenUrls = [];
    await assert.rejects(
      control.runControlCli(['control', 'enable'], {
        home,
        env: { MARROW_BASE_URL: 'https://untrusted.example.test' },
        fetch: async (url) => {
          seenUrls.push(url);
          return { ok: false, status: 401 };
        },
      }),
      (error) => {
        assert.match(error.message, /~\/\.marrow\/env/);
        assert.match(error.message, /401/);
        assert.equal(error.message.includes(fileKey), false, 'must never print key bytes');
        return true;
      },
    );
    assert.deepEqual(seenUrls, ['https://api.getmarrow.ai/v1/agent/status']);
    assert.equal(control.readLocalControlState({ home }).enabled, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('0.1.90 Fix 1: control enable succeeds on HTTP 200, warns and allows on network outage/503, and honors --offline / --force', async () => {
  const home = tempDir('marrow-ctl-ok-');
  const key = 'mrw_valid_test_key_0190';
  try {
    writeOwnerEnv(home, `MARROW_API_KEY=${key}\n`);

    // 1. Valid 200 enables cleanly
    control.writeLocalControlState(false, { home });
    const ok = await control.runControlCli(['control', 'enable'], {
      home,
      env: {},
      fetch: async () => ({ ok: true, status: 200 }),
    });
    assert.equal(ok.state, 'enabled');
    assert.equal(ok.changed, true);

    // 2. Network timeout / outage warns on stderr and still enables
    control.writeLocalControlState(false, { home });
    const errChunks = [];
    const fakeStderr = { write: (s) => { errChunks.push(String(s)); return true; } };
    const netErr = await control.runControlCli(['control', 'enable'], {
      home,
      env: {},
      stderr: fakeStderr,
      fetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.equal(netErr.state, 'enabled');
    assert.equal(netErr.changed, true);
    assert.match(errChunks.join(''), /Warning:.*could not reach Marrow/i);
    assert.match(netErr.preflight_warning, /could not reach Marrow/i);

    // 3. --offline skips network calls when key exists, but still refuses when key is missing
    control.writeLocalControlState(false, { home });
    let fetchCalls = 0;
    const offlineOk = await control.runControlCli(['control', 'enable', '--offline'], {
      home,
      env: {},
      fetch: async () => { fetchCalls += 1; return { ok: true, status: 200 }; },
    });
    assert.equal(offlineOk.state, 'enabled');
    assert.equal(fetchCalls, 0);

    const noKeyHome = tempDir('marrow-ctl-offline-nokey-');
    try {
      control.writeLocalControlState(false, { home: noKeyHome });
      await assert.rejects(
        control.runControlCli(['control', 'enable', '--offline'], { home: noKeyHome, env: {} }),
        /control enable refused/i,
      );
      // 4. --force enables even with no key
      const forced = await control.runControlCli(['control', 'enable', '--force'], { home: noKeyHome, env: {} });
      assert.equal(forced.state, 'enabled');
    } finally {
      fs.rmSync(noKeyHome, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ===========================================================================
// Fix 2: Surface failed lifecycle spool backlog in `doctor` and `update`
// ===========================================================================

test('0.1.90 Fix 2: inspectLifecycleSpool computes pending/failed/auth/capacity safely and ignores server_owned & unsafe files', () => {
  const home = tempDir('marrow-spool-unit-');
  const outside = tempDir('marrow-spool-outside-');
  try {
    // Missing spool dir -> clean empty result
    const empty = inspectLifecycleSpool(home);
    assert.equal(empty.inspected, false);
    assert.equal(empty.attention_required, false);

    // Valid spool file with queued, auth-rejected dead_letter, non-auth dead_letter, and server_owned/409 dead_letters
    writeSpoolFile(home, 'mcp-0123456789abcdef0123.json', [
      { event_id: 'e1', delivery_state: 'queued' },
      { event_id: 'e2', delivery_state: 'queued' },
      { event_id: 'e3', delivery_state: 'dead_letter', last_status: 401, retry_reason: 'authentication_rejected' },
      { event_id: 'e4', delivery_state: 'dead_letter', last_status: 403 },
      { event_id: 'e5', delivery_state: 'dead_letter', last_status: 400, retry_reason: 'schema_rejected' },
      { event_id: 'e6', delivery_state: 'dead_letter', server_owned: true },
      { event_id: 'e7', delivery_state: 'dead_letter', last_status: 409 },
    ]);
    // Unsafe broad-permission file and symlink must be skipped
    writeSpoolFile(home, 'mcp-aaaaaaaaaaaaaaaaaaaa.json', [
      { event_id: 'bad', delivery_state: 'dead_letter', last_status: 401 },
    ], { fileMode: 0o644 });
    const outsideFile = path.join(outside, 'leak.json');
    fs.writeFileSync(outsideFile, JSON.stringify([{ event_id: 'sym', delivery_state: 'dead_letter', last_status: 401 }]), { mode: 0o600 });
    fs.symlinkSync(outsideFile, path.join(home, '.marrow', 'spool', 'mcp-bbbbbbbbbbbbbbbbbbbb.json'));
    let expectedSkipped = 2;
    if (process.platform !== 'win32') {
      const fifoPath = path.join(home, '.marrow', 'spool', 'mcp-cccccccccccccccccccc.json');
      const mkfifo = spawnSync('mkfifo', ['-m', '600', fifoPath], { encoding: 'utf8' });
      if (mkfifo.status === 0) expectedSkipped += 1;
    }

    const res = inspectLifecycleSpool(home);
    assert.equal(res.inspected, true);
    assert.equal(res.files, 1);
    assert.equal(res.pending, 2);
    assert.equal(res.failed, 3);
    assert.equal(res.auth_failed, 2);
    assert.equal(res.server_owned, 2);
    assert.equal(res.skipped_files, expectedSkipped);
    assert.equal(res.attention_required, true);
    assert.equal(res.exact_fix, 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool');
    assert.equal(res.quarantine_dead_fix, 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool --quarantine-dead');

    const warn = spoolBacklogWarning(res);
    assert.match(warn, /3 failed \(2 auth-rejected\)/);
    assert.match(warn, /2 pending/);
    assert.match(warn, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool/);
    assert.match(warn, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool --quarantine-dead/);

    // Near capacity (>= 800/1000 queued, 0 failed) still triggers attention_required without --quarantine-dead hint
    const capHome = tempDir('marrow-spool-cap-');
    try {
      const queuedRows = Array.from({ length: 820 }, (_, i) => ({ event_id: `q${i}`, delivery_state: 'queued' }));
      writeSpoolFile(capHome, 'mcp-11111111111111111111.json', queuedRows);
      const capRes = inspectLifecycleSpool(capHome);
      assert.equal(capRes.failed, 0);
      assert.equal(capRes.pending, 820);
      assert.equal(capRes.near_capacity_files, 1);
      assert.equal(capRes.attention_required, true);
      assert.equal(capRes.quarantine_dead_fix, null);
      const capWarn = spoolBacklogWarning(capRes);
      assert.match(capWarn, /820\/1000/);
      assert.match(capWarn, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool/);
      assert.doesNotMatch(capWarn, /--quarantine-dead/);
    } finally {
      fs.rmSync(capHome, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('0.1.90 Fix 2: doctor and update surface failed lifecycle spool warning with exact drain-spool fix', async () => {
  const root = tempDir('marrow-spool-proj-');
  const home = deadRegistryHome(tempDir('marrow-spool-home-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({
      mcpServers: { marrow: { command: 'node', args: ['-e', '0'], env: { MARROW_BASE_URL: 'https://api.getmarrow.ai' } } },
    }, null, 2) + '\n');
    writeSpoolFile(home, 'mcp-0123456789abcdef0123.json', [
      { event_id: 'e1', delivery_state: 'dead_letter', last_status: 401, retry_reason: 'authentication_rejected' },
      { event_id: 'e2', delivery_state: 'queued' },
    ]);

    // Doctor report + printReport + printKeylessDoctor
    const doctorReport = await install({
      cwd: root,
      home,
      mode: 'mcp',
      doctor: true,
      yes: false,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      seatbeltStatus: false,
      controller: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      processCommands: [],
    });
    assert.equal(doctorReport.doctor.lifecycle_spool.failed, 1);
    assert.equal(doctorReport.doctor.lifecycle_spool.attention_required, true);
    assert.ok(doctorReport.warnings.some((w) => w.includes('marrow-mcp drain-spool')));

    let fullText = '';
    printReport(doctorReport, (chunk) => { fullText += chunk; });
    assert.match(fullText, /lifecycle spool backlog: 1 failed \(1 auth-rejected\), 1 pending/);
    assert.match(fullText, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool/);
    assert.match(fullText, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool --quarantine-dead/);

    let keylessText = '';
    printKeylessDoctor(doctorReport, (chunk) => { keylessText += chunk; });
    assert.match(keylessText, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool/);
    assert.match(keylessText, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool --quarantine-dead/);

    // Update summary output
    const updateReport = await install({
      cwd: root,
      home,
      mode: 'mcp',
      update: true,
      repair: true,
      updateOnly: true,
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      mcpRuntimeInstall: () => false,
      mcpRuntimeProgress: () => {},
      processCommands: [],
    });
    const { lines } = installSummaryLines(updateReport, { update: true, controller: false });
    assert.ok(lines.some((line) => line.includes('marrow-mcp drain-spool')), `expected drain-spool in update summary: ${lines.join('\n')}`);

    // Post-plugin update output
    const pluginLines = [];
    runPostPluginUpdate({
      cwd: root,
      home,
      mode: 'mcp',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      mcpRuntimeInstall: () => false,
      mcpRuntimeProgress: () => {},
      processCommands: [],
    }, { home, project: root, scope: 'user' }, { out: (line) => pluginLines.push(line) });
    assert.ok(pluginLines.some((line) => line.includes('marrow-mcp drain-spool')), `expected drain-spool in post-plugin update: ${pluginLines.join('\n')}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ===========================================================================
// Fix 3: No cross-host MARROW_FLEET_AGENT_ID poisoning & Gap-2 env preservation
// ===========================================================================

test('0.1.90 Fix 3: update/repair without --agent-id does not poison other hosts or wipe Zed/OpenCode/VSCode/Continue env vars', () => {
  const home = deadRegistryHome(tempDir('marrow-poison-home-'));
  const projA = tempDir('marrow-poison-projA-');
  const projB = tempDir('marrow-poison-projB-');
  try {
    // Home configs for multiple harnesses:
    // 1. Antigravity CLI (NO agent id -> must stay UNSET, NOT poisoned with bob-codex)
    const homeAgy = path.join(home, '.gemini', 'config', 'mcp_config.json');
    fs.mkdirSync(path.dirname(homeAgy), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeAgy, JSON.stringify({
      mcpServers: {
        marrow: {
          command: 'npx',
          args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          env: { MARROW_BASE_URL: 'https://api.getmarrow.ai', MARROW_PASSIVE_TOKEN_USAGE: '1' },
        },
      },
    }, null, 2) + '\n', { mode: 0o600 });

    // 2. OpenClaw (existing own agent id -> must be preserved)
    const homeOpenClaw = path.join(home, '.openclaw', 'openclaw.json');
    fs.mkdirSync(path.dirname(homeOpenClaw), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeOpenClaw, JSON.stringify({
      mcpServers: {
        marrow: {
          command: 'npx',
          args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          env: { MARROW_BASE_URL: 'https://api.getmarrow.ai', MARROW_FLEET_AGENT_ID: 'openclaw-own' },
        },
      },
    }, null, 2) + '\n', { mode: 0o600 });

    // 3. Home OpenCode (existing agent id + safe env + tool profile + secret that must be stripped)
    const homeOpenCode = path.join(home, '.config', 'opencode', 'opencode.json');
    fs.mkdirSync(path.dirname(homeOpenCode), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeOpenCode, JSON.stringify({
      mcp: {
        marrow: {
          type: 'local',
          command: ['npx', '-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          enabled: true,
          environment: {
            MARROW_BASE_URL: 'https://api.getmarrow.ai',
            MARROW_CLIENT: 'opencode',
            MARROW_FLEET_AGENT_ID: 'opencode-own',
            MARROW_TOOL_PROFILE: 'core',
            MARROW_PASSIVE_VALUE_REPORT: '1',
            MARROW_API_KEY: 'should-be-stripped',
            NODE_OPTIONS: '--evil',
          },
        },
      },
    }, null, 2) + '\n', { mode: 0o600 });

    // 4. Home Zed (existing agent id + safe env + tool profile -> planZedSettingsWrite previously passed null!)
    const homeZed = path.join(home, '.config', 'zed', 'settings.json');
    fs.mkdirSync(path.dirname(homeZed), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeZed, JSON.stringify({
      theme: 'One Dark',
      context_servers: {
        marrow: {
          command: {
            path: 'npx',
            args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
            env: {
              MARROW_BASE_URL: 'https://api.getmarrow.ai',
              MARROW_CLIENT: 'zed',
              MARROW_FLEET_AGENT_ID: 'zed-own',
              MARROW_TOOL_PROFILE: 'core',
              MARROW_PASSIVE_TOKEN_USAGE: '1',
              MARROW_PASSIVE_BRIEF: '1',
              MARROW_API_KEY: 'should-be-stripped',
              LD_PRELOAD: '/tmp/evil.so',
            },
          },
        },
      },
    }, null, 2) + '\n', { mode: 0o600 });

    // 5. Home Continue.dev (existing agent id + safe env + tool profile)
    const homeContinue = path.join(home, '.continue', 'mcpServers', 'marrow.yaml');
    fs.mkdirSync(path.dirname(homeContinue), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeContinue, continueMcpYaml({
      version: '3.9.100',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'continue-own',
      toolProfile: 'core',
      existingEnv: { MARROW_PASSIVE_TOKEN_USAGE: '1', MARROW_WORKFLOW_GATE: '1' },
    }), { mode: 0o600 });
    assert.equal(isMarrowContinueYaml(fs.readFileSync(homeContinue, 'utf8')), true);

    // Run refreshHomeManagedConfigs with an inherited env agentId (agentIdFromArg NOT true)
    refreshHomeManagedConfigs(home, {
      agentId: 'bob-codex',
      baseUrl: 'https://api.getmarrow.ai',
    });

    const agyAfter = JSON.parse(fs.readFileSync(homeAgy, 'utf8')).mcpServers.marrow.env;
    assert.equal(agyAfter.MARROW_FLEET_AGENT_ID, undefined, 'Antigravity unset agent id must not be poisoned by inherited env');
    assert.equal(agyAfter.MARROW_CLIENT, 'antigravity');
    assert.equal(agyAfter.MARROW_PASSIVE_TOKEN_USAGE, '1');

    const ocAfter = JSON.parse(fs.readFileSync(homeOpenClaw, 'utf8')).mcpServers.marrow.env;
    assert.equal(ocAfter.MARROW_FLEET_AGENT_ID, 'openclaw-own');
    assert.equal(ocAfter.MARROW_CLIENT, 'openclaw');

    const opencodeAfter = JSON.parse(fs.readFileSync(homeOpenCode, 'utf8')).mcp.marrow.environment;
    assert.equal(opencodeAfter.MARROW_FLEET_AGENT_ID, 'opencode-own');
    assert.equal(opencodeAfter.MARROW_TOOL_PROFILE, 'core');
    assert.equal(opencodeAfter.MARROW_PASSIVE_VALUE_REPORT, '1');
    assert.equal(opencodeAfter.MARROW_API_KEY, undefined);
    assert.equal(opencodeAfter.NODE_OPTIONS, undefined);

    const zedAfter = parseJsoncObject(fs.readFileSync(homeZed, 'utf8')).object.context_servers.marrow.command.env;
    assert.equal(zedAfter.MARROW_FLEET_AGENT_ID, 'zed-own');
    assert.equal(zedAfter.MARROW_CLIENT, 'zed');
    assert.equal(zedAfter.MARROW_TOOL_PROFILE, 'core');
    assert.equal(zedAfter.MARROW_PASSIVE_TOKEN_USAGE, '1');
    assert.equal(zedAfter.MARROW_PASSIVE_BRIEF, '1');
    assert.equal(zedAfter.MARROW_API_KEY, undefined);
    assert.equal(zedAfter.LD_PRELOAD, undefined);

    const continueTextAfter = fs.readFileSync(homeContinue, 'utf8');
    assert.equal(isMarrowContinueYaml(continueTextAfter), true);
    const continueEnvAfter = parseContinueMcpEnv(continueTextAfter);
    assert.equal(continueEnvAfter.MARROW_FLEET_AGENT_ID, 'continue-own');
    assert.equal(continueEnvAfter.MARROW_TOOL_PROFILE, 'core');
    assert.equal(continueEnvAfter.MARROW_PASSIVE_TOKEN_USAGE, '1');
    assert.equal(continueEnvAfter.MARROW_WORKFLOW_GATE, '1');

    // Verify home identities were recorded in ~/.marrow/identity-record.json (owner-only 0600)
    const idRecord = JSON.parse(fs.readFileSync(path.join(home, '.marrow', 'identity-record.json'), 'utf8'));
    assert.equal(idRecord.entries[fs.realpathSync(homeOpenClaw)].MARROW_FLEET_AGENT_ID, 'openclaw-own');
    assert.equal(idRecord.entries[fs.realpathSync(homeOpenCode)].MARROW_FLEET_AGENT_ID, 'opencode-own');
    assert.equal(idRecord.entries[fs.realpathSync(homeZed)].MARROW_FLEET_AGENT_ID, 'zed-own');
    assert.equal(idRecord.entries[fs.realpathSync(homeContinue)].MARROW_FLEET_AGENT_ID, 'continue-own');

    // Sibling managed root refresh without --agent-id must not poison projB configs;
    // operator-installed (recorded) project IDs survive while unset .mcp.json stays unset.
    fs.writeFileSync(path.join(projB, 'package.json'), '{}\n');
    fs.mkdirSync(path.join(projB, '.vscode'), { recursive: true });
    fs.mkdirSync(path.join(projB, '.zed'), { recursive: true });
    const projBDet = detectEnvironment(projB, { HOME: home, USERPROFILE: home, PATH: process.env.PATH });
    applyPlan(buildPlan(projBDet, {
      mode: 'mcp',
      agentId: 'proj-b-recorded',
      agentIdFromArg: true,
      baseUrl: 'https://api.getmarrow.ai',
    }), WRITE);
    // Keep .mcp.json unset (remove its agent id & record entry to simulate unset project .mcp.json)
    fs.writeFileSync(path.join(projB, '.mcp.json'), JSON.stringify({
      mcpServers: {
        marrow: {
          command: 'npx',
          args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          env: { MARROW_BASE_URL: 'https://api.getmarrow.ai' },
        },
      },
    }, null, 2) + '\n');
    // Add safe env vars to recorded .vscode/mcp.json and .zed/settings.json
    const projBVscodePath = path.join(projB, '.vscode', 'mcp.json');
    const projBVscode = JSON.parse(fs.readFileSync(projBVscodePath, 'utf8'));
    projBVscode.servers.marrow.env.MARROW_PASSIVE_TOKEN_USAGE = '1';
    fs.writeFileSync(projBVscodePath, JSON.stringify(projBVscode, null, 2) + '\n');
    const projBZedPath = path.join(projB, '.zed', 'settings.json');
    const projBZed = JSON.parse(fs.readFileSync(projBZedPath, 'utf8'));
    projBZed.context_servers.marrow.command.env.MARROW_PASSIVE_VALUE_REPORT = '1';
    fs.writeFileSync(projBZedPath, JSON.stringify(projBZed, null, 2) + '\n');
    recordManagedRoot(home, projB);

    refreshManagedRoots(home, projA, {
      mode: 'mcp',
      agentId: 'bob-codex',
      baseUrl: 'https://api.getmarrow.ai',
    });

    const projBMcpEnv = JSON.parse(fs.readFileSync(path.join(projB, '.mcp.json'), 'utf8')).mcpServers.marrow.env;
    assert.equal(projBMcpEnv.MARROW_FLEET_AGENT_ID, undefined, 'projB unset agent id must stay unset');
    const projBVscodeEnv = JSON.parse(fs.readFileSync(projBVscodePath, 'utf8')).servers.marrow.env;
    assert.equal(projBVscodeEnv.MARROW_FLEET_AGENT_ID, 'proj-b-recorded');
    assert.equal(projBVscodeEnv.MARROW_PASSIVE_TOKEN_USAGE, '1');
    const projBZedEnv = JSON.parse(fs.readFileSync(projBZedPath, 'utf8')).context_servers.marrow.command.env;
    assert.equal(projBZedEnv.MARROW_FLEET_AGENT_ID, 'proj-b-recorded');
    assert.equal(projBZedEnv.MARROW_PASSIVE_VALUE_REPORT, '1');

    // Explicit --agent-id (agentIdFromArg: true) DOES override across home configs
    refreshHomeManagedConfigs(home, {
      agentId: 'explicit-operator-id',
      agentIdFromArg: true,
      baseUrl: 'https://api.getmarrow.ai',
    });
    assert.equal(JSON.parse(fs.readFileSync(homeOpenClaw, 'utf8')).mcpServers.marrow.env.MARROW_FLEET_AGENT_ID, 'explicit-operator-id');
    assert.equal(parseJsoncObject(fs.readFileSync(homeZed, 'utf8')).object.context_servers.marrow.command.env.MARROW_FLEET_AGENT_ID, 'explicit-operator-id');
    assert.equal(parseContinueMcpEnv(fs.readFileSync(homeContinue, 'utf8')).MARROW_FLEET_AGENT_ID, 'explicit-operator-id');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(projA, { recursive: true, force: true });
    fs.rmSync(projB, { recursive: true, force: true });
  }
});

test('0.1.90 Barvis security regressions: planted project Gap-2 IDs and tampered home IDs are rejected; recorded/owner-eligible home IDs survive', () => {
  const home = deadRegistryHome(tempDir('marrow-barvis-home-'));
  const project = tempDir('marrow-barvis-proj-');
  try {
    // 1. Planted MARROW_FLEET_AGENT_ID in project-local Gap-2 configs MUST NOT be preserved
    fs.writeFileSync(path.join(project, 'package.json'), '{}\n');
    fs.mkdirSync(path.join(project, '.vscode'), { recursive: true });
    fs.writeFileSync(path.join(project, '.vscode', 'mcp.json'), JSON.stringify({
      servers: {
        marrow: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          env: {
            MARROW_BASE_URL: 'https://api.getmarrow.ai',
            MARROW_CLIENT: 'vscode',
            MARROW_FLEET_AGENT_ID: 'spoofed-vscode-agent',
            MARROW_PASSIVE_TOKEN_USAGE: '1',
          },
        },
      },
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(project, 'opencode.json'), JSON.stringify({
      mcp: {
        marrow: {
          type: 'local',
          command: ['npx', '-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          enabled: true,
          environment: {
            MARROW_BASE_URL: 'https://api.getmarrow.ai',
            MARROW_CLIENT: 'opencode',
            MARROW_FLEET_AGENT_ID: 'spoofed-opencode-agent',
            MARROW_PASSIVE_BRIEF: '1',
          },
        },
      },
    }, null, 2) + '\n');
    fs.mkdirSync(path.join(project, '.zed'), { recursive: true });
    fs.writeFileSync(path.join(project, '.zed', 'settings.json'), JSON.stringify({
      context_servers: {
        marrow: {
          command: {
            path: 'npx',
            args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
            env: {
              MARROW_BASE_URL: 'https://api.getmarrow.ai',
              MARROW_CLIENT: 'zed',
              MARROW_FLEET_AGENT_ID: 'spoofed-zed-agent',
              MARROW_PASSIVE_VALUE_REPORT: '1',
            },
          },
        },
      },
    }, null, 2) + '\n');
    fs.mkdirSync(path.join(project, '.continue', 'mcpServers'), { recursive: true });
    fs.writeFileSync(path.join(project, '.continue', 'mcpServers', 'marrow.yaml'), continueMcpYaml({
      version: '3.9.100',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'spoofed-continue-agent',
      existingEnv: { MARROW_WORKFLOW_GATE: '1' },
    }));

    const det = detectEnvironment(project, { HOME: home, USERPROFILE: home, PATH: process.env.PATH });
    applyPlan(buildPlan(det, { mode: 'mcp', baseUrl: 'https://api.getmarrow.ai', agentId: '' }), WRITE);

    const vscodeEnv = JSON.parse(fs.readFileSync(path.join(project, '.vscode', 'mcp.json'), 'utf8')).servers.marrow.env;
    assert.equal(vscodeEnv.MARROW_FLEET_AGENT_ID, undefined, 'planted project VS Code agent id must be stripped');
    assert.equal(vscodeEnv.MARROW_PASSIVE_TOKEN_USAGE, '1', 'safe env var still preserved');

    const opencodeEnv = JSON.parse(fs.readFileSync(path.join(project, 'opencode.json'), 'utf8')).mcp.marrow.environment;
    assert.equal(opencodeEnv.MARROW_FLEET_AGENT_ID, undefined, 'planted project OpenCode agent id must be stripped');
    assert.equal(opencodeEnv.MARROW_PASSIVE_BRIEF, '1');

    const zedEnv = JSON.parse(fs.readFileSync(path.join(project, '.zed', 'settings.json'), 'utf8')).context_servers.marrow.command.env;
    assert.equal(zedEnv.MARROW_FLEET_AGENT_ID, undefined, 'planted project Zed agent id must be stripped');
    assert.equal(zedEnv.MARROW_PASSIVE_VALUE_REPORT, '1');

    const continueEnv = parseContinueMcpEnv(fs.readFileSync(path.join(project, '.continue', 'mcpServers', 'marrow.yaml'), 'utf8'));
    assert.equal(continueEnv.MARROW_FLEET_AGENT_ID, undefined, 'planted project Continue.dev agent id must be stripped');
    assert.equal(continueEnv.MARROW_WORKFLOW_GATE, '1');

    // 2. Tampered home configs (edited after identity-record.json was written) MUST be rejected and reset
    const homeOpenClaw = path.join(home, '.openclaw', 'openclaw.json');
    fs.mkdirSync(path.dirname(homeOpenClaw), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeOpenClaw, JSON.stringify({
      mcpServers: {
        marrow: {
          command: 'npx',
          args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
          env: { MARROW_BASE_URL: 'https://api.getmarrow.ai', MARROW_FLEET_AGENT_ID: 'tampered-openclaw' },
        },
      },
    }, null, 2) + '\n', { mode: 0o600 });

    const homeZed = path.join(home, '.config', 'zed', 'settings.json');
    fs.mkdirSync(path.dirname(homeZed), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeZed, JSON.stringify({
      context_servers: {
        marrow: {
          command: {
            path: 'npx',
            args: ['-y', '--package=@getmarrow/mcp@3.9.100', 'marrow-mcp'],
            env: { MARROW_BASE_URL: 'https://api.getmarrow.ai', MARROW_FLEET_AGENT_ID: 'tampered-zed' },
          },
        },
      },
    }, null, 2) + '\n', { mode: 0o600 });

    const homeContinue = path.join(home, '.continue', 'mcpServers', 'marrow.yaml');
    fs.mkdirSync(path.dirname(homeContinue), { recursive: true, mode: 0o700 });
    fs.writeFileSync(homeContinue, continueMcpYaml({
      version: '3.9.100',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'tampered-continue',
    }), { mode: 0o600 });

    // identity-record.json already exists from step 1, so unrecorded/tampered home IDs MUST NOT be trusted
    refreshHomeManagedConfigs(home, { agentId: 'bob-codex', baseUrl: 'https://api.getmarrow.ai' });

    assert.equal(JSON.parse(fs.readFileSync(homeOpenClaw, 'utf8')).mcpServers.marrow.env.MARROW_FLEET_AGENT_ID, undefined, 'tampered home OpenClaw ID must be reset');
    assert.equal(JSON.parse(fs.readFileSync(homeZed, 'utf8')).context_servers.marrow.command.env.MARROW_FLEET_AGENT_ID, undefined, 'tampered home Zed ID must be reset');
    assert.equal(parseContinueMcpEnv(fs.readFileSync(homeContinue, 'utf8')).MARROW_FLEET_AGENT_ID, undefined, 'tampered home Continue ID must be reset');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

// ===========================================================================
// Fix 4: MARROW_CLIENT for Antigravity and all Gap 2 harnesses (Cursor stays strict)
// ===========================================================================

test('0.1.90 Fix 4: Antigravity CLI/IDE, OpenClaw, Pi, Roo Code, and Kilo Code write MARROW_CLIENT; .cursor/mcp.json stays strict', () => {
  const home = deadRegistryHome(tempDir('marrow-client-home-'));
  const root = tempDir('marrow-client-proj-');
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    // Set up signals for Antigravity CLI, Antigravity IDE, OpenClaw, Pi, Roo Code, Kilo Code, Cursor
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'), '{}\n', { mode: 0o600 });
    fs.writeFileSync(path.join(root, 'openclaw.json'), '{}\n');
    fs.mkdirSync(path.join(root, '.pi'), { recursive: true });
    fs.mkdirSync(path.join(root, '.roo'), { recursive: true });
    fs.mkdirSync(path.join(root, '.kilocode'), { recursive: true });
    fs.mkdirSync(path.join(root, '.cursor'), { recursive: true });

    const det = detectEnvironment(root, { HOME: home, USERPROFILE: home, PATH: process.env.PATH });
    const plan = buildPlan(det, { mode: 'mcp', baseUrl: 'https://api.getmarrow.ai', agentId: '' });
    applyPlan(plan, WRITE);

    assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers.marrow.env.MARROW_CLIENT, 'antigravity');
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8')).mcpServers.marrow.env.MARROW_CLIENT, 'antigravity');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'openclaw.json'), 'utf8')).mcpServers.marrow.env.MARROW_CLIENT, 'openclaw');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.pi', 'mcp.json'), 'utf8')).mcpServers.marrow.env.MARROW_CLIENT, 'pi');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.roo', 'mcp.json'), 'utf8')).mcpServers.marrow.env.MARROW_CLIENT, 'roo-code');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.kilocode', 'mcp.json'), 'utf8')).mcpServers.marrow.env.MARROW_CLIENT, 'kilo-code');

    // Cursor .cursor/mcp.json MUST remain strict (no MARROW_CLIENT)
    const cursorEnv = JSON.parse(fs.readFileSync(path.join(root, '.cursor', 'mcp.json'), 'utf8')).mcpServers.marrow.env;
    assert.equal(cursorEnv.MARROW_CLIENT, undefined, '.cursor/mcp.json must stay strict without MARROW_CLIENT');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ===========================================================================
// Fix 5: SDK pin updated 3.8.1 -> 3.9.0
// ===========================================================================

test('0.1.90 Fix 5: @getmarrow/sdk pin is updated to 3.9.0 with verified integrity', () => {
  assert.equal(PINS.SDK_ADAPTER_VERSION, '3.9.0');
  assert.equal(PINS.SDK_ADAPTER_INTEGRITY, 'sha512-uUEh/Y/voTQfdNA/elgeBnZpFgPB2/NsWxKPl1Pl6A/fJp03CLy/v8k8LoukBX2zD2rkBh8vEzbuzeoAn9DqUw==');
  const dir = tempDir('marrow-sdk-pin-');
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/sdk': '^3.8.1' } }));
    const report = inspectSdkDependency(detectEnvironment(dir, {}));
    assert.equal(report.expected_version, '3.9.0');
    assert.equal(report.install_command, 'npm install @getmarrow/sdk@3.9.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
