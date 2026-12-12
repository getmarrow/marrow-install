const { deadRegistryHome } = require('./support/isolated-environment');
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PINS = require('../src/pins');
const {
  activationProfile,
  applyPlan,
  buildPlan,
  defaultHarnessInstallMatrix,
  detectEnvironment,
  inspectLifecycleSpool,
  install,
  installSummaryLines,
  printKeylessDoctor,
  printReport,
  refreshHomeManagedConfigs,
  spoolBacklogWarning,
  upsertAntigravityHooks,
} = require('../src/installer');
const { delocalizeHookCommand } = require('../src/mcp-runtime');

const DEFAULT_URL = 'https://api.getmarrow.ai';

function tempDir(prefix = 'marrow-agy-timeout-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function writeSpoolFile(home, name, rows) {
  const marrowDir = path.join(home, '.marrow');
  const spoolDir = path.join(marrowDir, 'spool');
  fs.mkdirSync(marrowDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(spoolDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(spoolDir, 0o700);
  const filePath = path.join(spoolDir, name);
  fs.writeFileSync(filePath, `${JSON.stringify(rows, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
  return filePath;
}

function legacyAntigravityHooksDoc(version = PINS.MCP_ADAPTER_VERSION) {
  return {
    customOwnerHookGroup: { enabled: true },
    marrow: {
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'command',
              command: `npx -y --package=@getmarrow/mcp@${version} marrow-mcp antigravity-pre-action-hook`,
              timeout: 5,
            },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'command',
              command: `npx -y --package=@getmarrow/mcp@${version} marrow-mcp antigravity-hook`,
              timeout: 5,
            },
          ],
        },
      ],
      Stop: [
        {
          type: 'command',
          command: `npx -y --package=@getmarrow/mcp@${version} marrow-mcp antigravity-session-hook`,
          timeout: 3,
        },
      ],
    },
  };
}

test('Antigravity fresh install sets PreToolUse timeout to 15s (PostToolUse 5s, Stop 3s) for home and project scopes', async () => {
  const home = deadRegistryHome(tempDir('marrow-agy-fresh-home-'));
  const project = tempDir('marrow-agy-fresh-proj-');
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{}\n', { mode: 0o600 });
    fs.writeFileSync(path.join(project, 'package.json'), '{}\n');

    await install({
      cwd: home,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: DEFAULT_URL,
      agentId: 'agy-fresh',
      mcpLocalRuntime: false,
      processCommands: [],
      mcpConfigPaths: [],
    });

    const homeHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
    const homeHooks = JSON.parse(fs.readFileSync(homeHooksPath, 'utf8'));
    assert.equal(homeHooks.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(homeHooks.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(homeHooks.marrow.Stop[0].timeout, 3);
    assert.equal(
      delocalizeHookCommand(homeHooks.marrow.PreToolUse[0].hooks[0].command),
      `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-pre-action-hook`,
    );

    const homeDet = detectEnvironment(home, { HOME: home, PATH: process.env.PATH });
    const homeMatrix = defaultHarnessInstallMatrix(homeDet).find((entry) => entry.client === 'antigravity');
    assert.equal(homeMatrix.configured_locally, true);
    const homePlan = buildPlan(homeDet, { mode: 'mcp' });
    const homeProfile = activationProfile(homeDet, homePlan, [], 'antigravity');
    assert.equal(homeProfile.complete, true);
    assert.ok(homeProfile.observed_hooks.includes('pre_action'));

    // Project scope (.agents/hooks.json)
    const projDet = detectEnvironment(project, { HOME: home, PATH: process.env.PATH });
    const projPlan = buildPlan(projDet, { mode: 'mcp', agentId: 'agy-fresh' });
    applyPlan(projPlan, { yes: true, dryRun: false, doctor: false });
    const projHooks = JSON.parse(fs.readFileSync(path.join(project, '.agents', 'hooks.json'), 'utf8'));
    assert.equal(projHooks.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(projHooks.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(projHooks.marrow.Stop[0].timeout, 3);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('Antigravity upgrade from timeout 5s cleanly updates ~/.gemini/config/hooks.json to 15s via setup, update, and home refresh', async () => {
  const home = deadRegistryHome(tempDir('marrow-agy-upgrade-home-'));
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{}\n', { mode: 0o600 });
    const hooksPath = path.join(home, '.gemini', 'config', 'hooks.json');

    // 1. Direct upsertAntigravityHooks upgrades timeout 5 -> 15 and preserves owner keys
    fs.writeFileSync(hooksPath, `${JSON.stringify(legacyAntigravityHooksDoc(), null, 2)}\n`, { mode: 0o600 });
    const preDet = detectEnvironment(home, { HOME: home, PATH: process.env.PATH });
    const preMatrix = defaultHarnessInstallMatrix(preDet).find((entry) => entry.client === 'antigravity');
    assert.equal(preMatrix.configured_locally, false, 'legacy timeout=5 must not count as current configured_locally');
    const preProfile = activationProfile(preDet, buildPlan(preDet, { mode: 'mcp' }), [], 'antigravity');
    assert.equal(preProfile.observed_hooks.includes('pre_action'), false, 'legacy timeout=5 must not count as observed pre_action');

    const upserted = JSON.parse(upsertAntigravityHooks(hooksPath));
    assert.deepEqual(upserted.customOwnerHookGroup, { enabled: true });
    assert.equal(upserted.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(upserted.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(upserted.marrow.Stop[0].timeout, 3);

    // 2. `update` cleanly updates existing ~/.gemini/config/hooks.json even when MCP version already matches
    fs.writeFileSync(hooksPath, `${JSON.stringify(legacyAntigravityHooksDoc(PINS.MCP_ADAPTER_VERSION), null, 2)}\n`, { mode: 0o600 });
    const updateReport = await install({
      cwd: home,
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
      baseUrl: DEFAULT_URL,
      agentId: '',
      mcpLocalRuntime: false,
      mcpRuntimeInstall: () => false,
      mcpRuntimeProgress: () => {},
      processCommands: [],
      mcpConfigPaths: [],
    });
    const hooksChange = updateReport.changes.find((c) => c.path === hooksPath);
    assert.ok(hooksChange && hooksChange.changed && hooksChange.applied, 'update must rewrite ~/.gemini/config/hooks.json from timeout 5 to 15');
    const afterUpdate = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.deepEqual(afterUpdate.customOwnerHookGroup, { enabled: true });
    assert.equal(afterUpdate.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(afterUpdate.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(afterUpdate.marrow.Stop[0].timeout, 3);

    // 3. `refreshHomeManagedConfigs` (used during cross-project update / post-plugin update) also updates timeout 5 -> 15
    fs.writeFileSync(hooksPath, `${JSON.stringify(legacyAntigravityHooksDoc(PINS.MCP_ADAPTER_VERSION), null, 2)}\n`, { mode: 0o600 });
    const refreshChanges = refreshHomeManagedConfigs(home, {
      mode: 'mcp',
      baseUrl: DEFAULT_URL,
      agentId: '',
      mcpLocalRuntime: false,
      mcpRuntimeInstall: () => false,
      mcpRuntimeProgress: () => {},
    });
    const refreshed = refreshChanges.find((c) => c.path === hooksPath);
    assert.ok(refreshed && refreshed.changed && refreshed.applied, 'refreshHomeManagedConfigs must update ~/.gemini/config/hooks.json timeout 5 -> 15');
    const afterRefresh = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.equal(afterRefresh.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(afterRefresh.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(afterRefresh.marrow.Stop[0].timeout, 3);

    // 4. `setup` (`install` with yes: true) updates existing timeout 5 -> 15
    fs.writeFileSync(hooksPath, `${JSON.stringify(legacyAntigravityHooksDoc(PINS.MCP_ADAPTER_VERSION), null, 2)}\n`, { mode: 0o600 });
    await install({
      cwd: home,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: DEFAULT_URL,
      agentId: '',
      mcpLocalRuntime: false,
      processCommands: [],
      mcpConfigPaths: [],
    });
    const afterSetup = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.equal(afterSetup.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(afterSetup.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(afterSetup.marrow.Stop[0].timeout, 3);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('doctor spool backlog prints --quarantine-dead hint only when auth-rejected dead letters exist', async () => {
  const root = tempDir('marrow-spool-hint-proj-');
  const authHome = deadRegistryHome(tempDir('marrow-spool-hint-auth-'));
  const nonAuthHome = deadRegistryHome(tempDir('marrow-spool-hint-nonauth-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({
      mcpServers: { marrow: { command: 'node', args: ['-e', '0'], env: { MARROW_BASE_URL: DEFAULT_URL } } },
    }, null, 2) + '\n');

    // Case 1: auth-rejected dead letters present -> includes both drain-spool and drain-spool --quarantine-dead
    writeSpoolFile(authHome, 'mcp-retired1111111111111.json', [
      { event_id: 'r1', delivery_state: 'dead_letter', last_status: 401, retry_reason: 'authentication_rejected' },
      { event_id: 'r2', delivery_state: 'dead_letter', last_status: 403 },
      { event_id: 'p1', delivery_state: 'queued' },
    ]);
    const authSpool = inspectLifecycleSpool(authHome);
    assert.equal(authSpool.auth_failed, 2);
    assert.equal(authSpool.exact_fix, 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool');
    assert.equal(authSpool.quarantine_dead_fix, 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool --quarantine-dead');

    const authDoctor = await install({
      cwd: root,
      home: authHome,
      mode: 'mcp',
      doctor: true,
      yes: false,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      seatbeltStatus: false,
      controller: false,
      apiKey: '',
      baseUrl: DEFAULT_URL,
      agentId: '',
      processCommands: [],
    });
    let authDoctorText = '';
    printReport(authDoctor, (chunk) => { authDoctorText += chunk; });
    assert.match(authDoctorText, /lifecycle spool backlog: 2 failed \(2 auth-rejected\), 1 pending/);
    assert.match(authDoctorText, /Fix: npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool \(for retired-agent auth-rejected dead letters, run: npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool --quarantine-dead\)/);

    let authKeylessText = '';
    printKeylessDoctor(authDoctor, (chunk) => { authKeylessText += chunk; });
    assert.match(authKeylessText, /marrow-mcp drain-spool --quarantine-dead/);

    const { lines: authSummaryLines } = installSummaryLines(authDoctor, { update: true, controller: false });
    assert.ok(authSummaryLines.some((l) => l.includes('marrow-mcp drain-spool --quarantine-dead')));

    // Case 2: non-auth dead letters only -> keeps drain-spool fix and omits --quarantine-dead
    writeSpoolFile(nonAuthHome, 'mcp-schema22222222222222.json', [
      { event_id: 's1', delivery_state: 'dead_letter', last_status: 400, retry_reason: 'schema_rejected' },
      { event_id: 'p2', delivery_state: 'queued' },
    ]);
    const nonAuthSpool = inspectLifecycleSpool(nonAuthHome);
    assert.equal(nonAuthSpool.failed, 1);
    assert.equal(nonAuthSpool.auth_failed, 0);
    assert.equal(nonAuthSpool.exact_fix, 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool');
    assert.equal(nonAuthSpool.quarantine_dead_fix, null);
    const nonAuthWarn = spoolBacklogWarning(nonAuthSpool);
    assert.match(nonAuthWarn, /npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool$/);
    assert.doesNotMatch(nonAuthWarn, /--quarantine-dead/);

    const nonAuthDoctor = await install({
      cwd: root,
      home: nonAuthHome,
      mode: 'mcp',
      doctor: true,
      yes: false,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      seatbeltStatus: false,
      controller: false,
      apiKey: '',
      baseUrl: DEFAULT_URL,
      agentId: '',
      processCommands: [],
    });
    let nonAuthDoctorText = '';
    printReport(nonAuthDoctor, (chunk) => { nonAuthDoctorText += chunk; });
    assert.match(nonAuthDoctorText, /lifecycle spool backlog: 1 failed, 1 pending/);
    assert.match(nonAuthDoctorText, /Fix: npx -y --package=@getmarrow\/mcp@latest marrow-mcp drain-spool\n/);
    assert.doesNotMatch(nonAuthDoctorText, /--quarantine-dead/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(authHome, { recursive: true, force: true });
    fs.rmSync(nonAuthHome, { recursive: true, force: true });
  }
});
