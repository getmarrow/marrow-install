const { deadRegistryHome } = require('./support/isolated-environment');
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PINS = require('../src/pins');
const {
  CONTROLLER_SPOOL_AUTO_DRAIN_COOLDOWN_MS,
  LIFECYCLE_SPOOL_AUTO_DRAIN_TIMEOUT_MS,
  activationProfile,
  applyPlan,
  autoDrainLifecycleSpool,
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
  uninstall,
  upsertAntigravityHooks,
  withoutMarrowAntigravityHooks,
} = require('../src/installer');
const { agentHostAncestor, createControllerMaintenanceHandler } = require('../src/governed-runner');
const { delocalizeHookCommand, verifyMcpRuntime } = require('../src/mcp-runtime');
const { fakePackageInstall, fakeRuntime } = require('./support/fake-runtime');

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

test('Antigravity fresh install sets PreToolUse timeout to 15s (PostToolUse 5s, Stop 6s) for home and project scopes', async () => {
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
    assert.equal(homeHooks.marrow.Stop[0].timeout, 6);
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
    assert.equal(projHooks.marrow.Stop[0].timeout, 6);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('Antigravity upgrade from legacy timeouts (PreToolUse 5s, Stop 3s) cleanly updates ~/.gemini/config/hooks.json to (15s, 6s) via setup, update, and home refresh', async () => {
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
    assert.equal(preProfile.observed_hooks.includes('turn_closeout'), false, 'legacy Stop timeout=3 must not count as observed turn_closeout');

    const upserted = JSON.parse(upsertAntigravityHooks(hooksPath));
    assert.deepEqual(upserted.customOwnerHookGroup, { enabled: true });
    assert.equal(upserted.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(upserted.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(upserted.marrow.Stop[0].timeout, 6);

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
    assert.equal(afterUpdate.marrow.Stop[0].timeout, 6);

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
    assert.equal(afterRefresh.marrow.Stop[0].timeout, 6);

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
    assert.equal(afterSetup.marrow.Stop[0].timeout, 6);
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

test('setup and update auto-drain active spool backlog via verified local runtime, clear stale warnings, and skip on doctor/dry-run/empty', async () => {
  const root = tempDir('marrow-autodrain-proj-');
  const home = deadRegistryHome(tempDir('marrow-autodrain-home-'));
  const secretKey = 'mrw_fixture_secret_key_never_leaked_12345';
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({
      mcpServers: { marrow: { command: 'node', args: ['-e', '0'], env: { MARROW_BASE_URL: DEFAULT_URL } } },
    }, null, 2) + '\n');

    // Install a genuine verified local runtime under home/.marrow/runtime/mcp/<version>
    fakeRuntime(home, PINS.MCP_ADAPTER_VERSION, 'echo ok');
    const verified = verifyMcpRuntime(home, PINS.MCP_ADAPTER_VERSION, PINS.MCP_ADAPTER_INTEGRITY);
    assert.ok(verified && verified.bin, 'verified local MCP runtime must be present');

    const spoolFile = writeSpoolFile(home, 'mcp-active11111111111111.json', [
      { event_id: 'e1', delivery_state: 'queued' },
      { event_id: 'e2', delivery_state: 'dead_letter', last_status: 503, retry_reason: 'transient_upstream' },
    ]);

    // 1. Read-only `doctor` MUST NEVER invoke auto-drain even with backlog + credentials + local runtime
    let doctorCalls = 0;
    await install({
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
      apiKey: secretKey,
      baseUrl: DEFAULT_URL,
      agentId: 'agent-autodrain',
      processCommands: [],
      spoolDrainRunner: () => {
        doctorCalls += 1;
        return { status: 0, stdout: '{}', stderr: '' };
      },
    });
    assert.equal(doctorCalls, 0, 'read-only doctor must never auto-drain');

    // 2. `--dry-run` MUST NEVER invoke auto-drain
    let dryRunCalls = 0;
    await install({
      cwd: root,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: true,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: secretKey,
      baseUrl: DEFAULT_URL,
      agentId: 'agent-autodrain',
      processCommands: [],
      spoolDrainRunner: () => {
        dryRunCalls += 1;
        return { status: 0, stdout: '{}', stderr: '' };
      },
    });
    assert.equal(dryRunCalls, 0, 'dry-run must never auto-drain');

    // 3. `update` (write pass) invokes verified local `drain-spool`, clears backlog, and omits stale warning
    const invocations = [];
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
      apiKey: secretKey,
      baseUrl: DEFAULT_URL,
      agentId: 'agent-autodrain',
      mcpRuntimeInstall: fakePackageInstall('echo ok'),
      mcpRuntimeProgress: () => {},
      processCommands: [],
      spoolDrainRunner: (inv) => {
        invocations.push(inv);
        // Simulate drain-spool delivering all queued/recoverable events
        fs.writeFileSync(spoolFile, '[]\n', { mode: 0o600 });
        return {
          status: 0,
          stdout: JSON.stringify({
            ok: true,
            scope: 'current_credential_namespace',
            legacy_namespace_debt: false,
            lifecycle_spool: { state: 'clear', pending: 0, failed: 0 },
          }),
          stderr: '',
        };
      },
    });
    assert.equal(invocations.length, 1);
    assert.equal(invocations[0].command, process.execPath);
    assert.deepEqual(invocations[0].args, [verified.bin, 'drain-spool']);
    assert.equal(invocations[0].shell, false);
    assert.equal(invocations[0].timeout, LIFECYCLE_SPOOL_AUTO_DRAIN_TIMEOUT_MS);
    assert.equal(invocations[0].env.MARROW_API_KEY, secretKey);
    assert.equal(invocations[0].env.MARROW_BASE_URL, DEFAULT_URL);
    assert.equal(invocations[0].env.MARROW_FLEET_AGENT_ID, 'agent-autodrain');
    assert.ok(!invocations[0].args.includes('--quarantine-dead'), 'auto-drain must never pass --quarantine-dead');

    assert.equal(updateReport.lifecycle_spool_auto_drain.attempted, true);
    assert.equal(updateReport.lifecycle_spool_auto_drain.ok, true);
    assert.equal(updateReport.lifecycle_spool_auto_drain.drained, 2);
    assert.equal(updateReport.doctor.lifecycle_spool.attention_required, false);
    assert.equal(updateReport.doctor.lifecycle_spool.pending, 0);
    assert.equal(updateReport.doctor.lifecycle_spool.failed, 0);
    assert.equal(updateReport.warnings.some((w) => w.includes('Lifecycle spool backlog')), false, 'cleared backlog must not leave stale warning');

    const { lines: summaryLines } = installSummaryLines(updateReport, { update: true, controller: false });
    assert.ok(summaryLines.some((l) => l.includes('Lifecycle spool auto-drained: 2 event(s) delivered.')), summaryLines.join('\n'));
    assert.equal(summaryLines.some((l) => l.includes('Lifecycle spool backlog')), false, 'summary must not print stale backlog warning after full drain');

    let reportText = '';
    printReport(updateReport, (chunk) => { reportText += chunk; });
    assert.match(reportText, /lifecycle spool auto-drained: 2 event\(s\) delivered \(spool clear\)/);
    assert.doesNotMatch(reportText, /lifecycle spool backlog:/);
    assert.doesNotMatch(JSON.stringify(updateReport), new RegExp(secretKey));
    assert.doesNotMatch(reportText, new RegExp(secretKey));

    // 4. Clean spool (backlog === 0) skips auto-drain cleanly on `setup` (`yes: true`)
    let emptyCalls = 0;
    const emptyReport = await install({
      cwd: root,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: secretKey,
      baseUrl: DEFAULT_URL,
      agentId: 'agent-autodrain',
      mcpRuntimeInstall: fakePackageInstall('echo ok'),
      mcpRuntimeProgress: () => {},
      processCommands: [],
      spoolDrainRunner: () => {
        emptyCalls += 1;
        return { status: 0, stdout: '{}', stderr: '' };
      },
    });
    assert.equal(emptyCalls, 0, 'zero backlog must skip auto-drain');
    assert.equal(emptyReport.lifecycle_spool_auto_drain, undefined);

    // 5. Partial drain (queued delivered, retired-agent auth-rejected remains) + timeout/offline non-fatal handling
    writeSpoolFile(home, 'mcp-active11111111111111.json', [
      { event_id: 'e3', delivery_state: 'queued' },
      { event_id: 'e4', delivery_state: 'dead_letter', last_status: 401, retry_reason: 'authentication_rejected' },
    ]);
    const partialReport = await install({
      cwd: root,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: secretKey,
      baseUrl: DEFAULT_URL,
      agentId: 'agent-autodrain',
      mcpRuntimeInstall: fakePackageInstall('echo ok'),
      mcpRuntimeProgress: () => {},
      processCommands: [],
      spoolDrainRunner: () => {
        fs.writeFileSync(spoolFile, JSON.stringify([
          { event_id: 'e4', delivery_state: 'dead_letter', last_status: 401, retry_reason: 'authentication_rejected' },
        ]) + '\n', { mode: 0o600 });
        return {
          status: 2,
          stdout: JSON.stringify({
            ok: false,
            scope: 'current_credential_namespace',
            legacy_namespace_debt: true,
            lifecycle_spool: { state: 'attention_required', pending: 0, failed: 1 },
          }),
          stderr: '',
        };
      },
    });
    assert.equal(partialReport.lifecycle_spool_auto_drain.attempted, true);
    assert.equal(partialReport.lifecycle_spool_auto_drain.ok, true);
    assert.equal(partialReport.lifecycle_spool_auto_drain.drained, 1);
    assert.equal(partialReport.doctor.lifecycle_spool.failed, 1);
    assert.equal(partialReport.doctor.lifecycle_spool.auth_failed, 1);
    const { lines: partialLines } = installSummaryLines(partialReport, { controller: false });
    assert.ok(partialLines.some((l) => l.includes('Lifecycle spool auto-drained: 1 event(s) delivered (1 failed, 0 pending remaining).')));
    assert.ok(partialLines.some((l) => l.includes('marrow-mcp drain-spool --quarantine-dead')));

    // Timeout / offline failure is strictly non-fatal and never leaks secrets
    const timeoutReport = await install({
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
      apiKey: secretKey,
      baseUrl: DEFAULT_URL,
      agentId: 'agent-autodrain',
      mcpRuntimeInstall: fakePackageInstall('echo ok'),
      mcpRuntimeProgress: () => {},
      processCommands: [],
      spoolDrainRunner: () => ({
        status: null,
        signal: 'SIGTERM',
        error: Object.assign(new Error(`timed out with ${secretKey}`), { code: 'ETIMEDOUT' }),
        stdout: '',
        stderr: `secret ${secretKey}`,
      }),
    });
    assert.equal(timeoutReport.lifecycle_spool_auto_drain.attempted, true);
    assert.equal(timeoutReport.lifecycle_spool_auto_drain.ok, false);
    assert.equal(timeoutReport.lifecycle_spool_auto_drain.timed_out, true);
    assert.equal(timeoutReport.lifecycle_spool_auto_drain.error, 'timeout');
    assert.doesNotMatch(JSON.stringify(timeoutReport), new RegExp(secretKey));

    // Missing verified local runtime skips safely without falling back to npx
    const noRuntimeHome = deadRegistryHome(tempDir('marrow-autodrain-noruntime-'));
    try {
      writeSpoolFile(noRuntimeHome, 'mcp-pending2222222222222.json', [{ event_id: 'q1', delivery_state: 'queued' }]);
      let noRuntimeCalls = 0;
      const skipped = autoDrainLifecycleSpool({
        home: noRuntimeHome,
        apiKey: secretKey,
        baseUrl: DEFAULT_URL,
        mcpRuntime: null,
        runner: () => {
          noRuntimeCalls += 1;
          return { status: 0, stdout: '{}', stderr: '' };
        },
      });
      assert.equal(noRuntimeCalls, 0);
      assert.equal(skipped.attempted, false);
      assert.equal(skipped.skipped_reason, 'local_runtime_unavailable');
    } finally {
      fs.rmSync(noRuntimeHome, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('controller maintenance tick runs rate-limited bounded drain-spool and bypasses cooldown on runtime version upgrade', async () => {
  const root = tempDir('marrow-ctrl-drain-proj-');
  const home = deadRegistryHome(tempDir('marrow-ctrl-drain-home-'));
  const secretKey = 'mrw_fixture_ctrl_secret_98765';
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fakeRuntime(home, PINS.MCP_ADAPTER_VERSION, 'echo ok');
    const verifiedV1 = verifyMcpRuntime(home, PINS.MCP_ADAPTER_VERSION, PINS.MCP_ADAPTER_INTEGRITY);
    assert.ok(verifiedV1 && verifiedV1.bin);

    // Fake second verified runtime directory to simulate a runtime upgrade on a later tick
    const v2Dir = path.join(home, '.marrow', 'runtime', 'mcp', '3.9.999');
    fs.mkdirSync(v2Dir, { recursive: true, mode: 0o700 });
    const v2Bin = path.join(v2Dir, 'cli.js');
    fs.writeFileSync(v2Bin, '// v2 stub\n', { mode: 0o600 });
    let activeRuntime = verifiedV1;

    let clock = 1_700_000_000_000;
    const calls = [];
    const spoolFile = writeSpoolFile(home, 'mcp-ctrl3333333333333333.json', [
      { event_id: 'c1', delivery_state: 'queued' },
    ]);

    const maintain = createControllerMaintenanceHandler({
      root,
      managedMode: 'mcp',
      options: { apiKey: secretKey, baseUrl: DEFAULT_URL, agentId: 'ctrl-agent', client: 'antigravity' },
      env: { ...process.env, HOME: home, USERPROFILE: home },
      now: () => clock,
      maintenanceIntervalMs: 5 * 60_000,
      spoolDrainCooldownMs: CONTROLLER_SPOOL_AUTO_DRAIN_COOLDOWN_MS,
      resolveRuntime: () => activeRuntime,
      planBuilder: () => ({ mode: 'mcp', writes: [] }),
      planApplier: () => [],
      spoolDrainRunner: (inv) => {
        calls.push({ at: clock, args: inv.args, timeout: inv.timeout, shell: inv.shell });
        fs.writeFileSync(spoolFile, '[]\n', { mode: 0o600 });
        return { status: 0, stdout: JSON.stringify({ ok: true, lifecycle_spool: { state: 'clear', pending: 0, failed: 0 } }), stderr: '' };
      },
    });

    // Tick 1 at t=0: pending backlog exists -> drains immediately
    const tick1 = await maintain();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, [verifiedV1.bin, 'drain-spool']);
    assert.equal(calls[0].shell, false);
    assert.equal(calls[0].timeout, LIFECYCLE_SPOOL_AUTO_DRAIN_TIMEOUT_MS);
    assert.equal(tick1.lifecycle_spool_drain.attempted, true);
    assert.equal(tick1.lifecycle_spool_drain.drained, 1);

    // Tick 2 at t=+6 min (maintenance interval elapsed, but 15-min drain cooldown active) -> must NOT drain
    clock += 6 * 60_000;
    writeSpoolFile(home, 'mcp-ctrl3333333333333333.json', [{ event_id: 'c2', delivery_state: 'queued' }]);
    const tick2 = await maintain();
    assert.equal(calls.length, 1, '15-minute cooldown must prevent repeated draining on next maintenance tick');
    assert.equal(tick2.lifecycle_spool_drain, undefined);

    // Tick 3 at t=+12 min (still inside 15-min cooldown), BUT runtime version upgraded -> bypasses cooldown!
    clock += 6 * 60_000;
    activeRuntime = { state: 'verified', version: '3.9.999', directory: v2Dir, bin: v2Bin };
    const tick3 = await maintain();
    assert.equal(calls.length, 2, 'verified runtime version upgrade must trigger immediate drain-spool');
    assert.deepEqual(calls[1].args, [v2Bin, 'drain-spool']);
    assert.equal(tick3.lifecycle_spool_drain.attempted, true);
    assert.equal(tick3.lifecycle_spool_drain.drained, 1);

    // Tick 4 at t=+28 min (>= 15 min after tick 3) with ONLY auth-rejected dead letters (no pending, no recoverable failed, same version) -> skips periodic retry
    clock += 16 * 60_000;
    writeSpoolFile(home, 'mcp-ctrl3333333333333333.json', [
      { event_id: 'c3', delivery_state: 'dead_letter', last_status: 401, retry_reason: 'authentication_rejected' },
    ]);
    const tick4 = await maintain();
    assert.equal(calls.length, 2, 'periodic controller tick must not hammer API on auth-rejected dead letters alone');
    assert.equal(tick4.lifecycle_spool_drain, undefined);

    // Tick 5 at t=+34 min (>= 15 min after tick 3) with non-auth recoverable failed event -> drains!
    clock += 6 * 60_000;
    writeSpoolFile(home, 'mcp-ctrl3333333333333333.json', [
      { event_id: 'c4', delivery_state: 'dead_letter', last_status: 503, retry_reason: 'transient_upstream' },
    ]);
    const tick5 = await maintain();
    assert.equal(calls.length, 3, 'controller tick must drain non-auth recoverable failed events once cooldown elapsed');
    assert.equal(tick5.lifecycle_spool_drain.attempted, true);
    assert.equal(tick5.lifecycle_spool_drain.drained, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity hooks.json install writes only supported events (PreToolUse, PostToolUse, Stop) and never PostToolUseFailure', async () => {
  const home = deadRegistryHome(tempDir('marrow-agy-schema-home-'));
  const project = tempDir('marrow-agy-schema-proj-');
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
      agentId: 'agy-schema',
      mcpLocalRuntime: false,
      processCommands: [],
      mcpConfigPaths: [],
    });

    const homeHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
    const homeHooks = JSON.parse(fs.readFileSync(homeHooksPath, 'utf8'));
    assert.deepEqual(Object.keys(homeHooks.marrow).sort(), ['PostToolUse', 'PreToolUse', 'Stop']);
    assert.equal(Object.hasOwn(homeHooks.marrow, 'PostToolUseFailure'), false);

    // Project scope (.agents/hooks.json) also writes only supported Antigravity events
    const projDet = detectEnvironment(project, { HOME: home, PATH: process.env.PATH });
    const projPlan = buildPlan(projDet, { mode: 'mcp', agentId: 'agy-schema' });
    applyPlan(projPlan, { yes: true, dryRun: false, doctor: false });
    const projHooks = JSON.parse(fs.readFileSync(path.join(project, '.agents', 'hooks.json'), 'utf8'));
    assert.deepEqual(Object.keys(projHooks.marrow).sort(), ['PostToolUse', 'PreToolUse', 'Stop']);
    assert.equal(Object.hasOwn(projHooks.marrow, 'PostToolUseFailure'), false);

    // Direct upsertAntigravityHooks writes only PreToolUse, PostToolUse, Stop
    const freshPath = path.join(home, '.gemini', 'config', 'fresh-hooks.json');
    const upserted = JSON.parse(upsertAntigravityHooks(freshPath));
    assert.deepEqual(Object.keys(upserted.marrow).sort(), ['PostToolUse', 'PreToolUse', 'Stop']);
    assert.equal(Object.hasOwn(upserted.marrow, 'PostToolUseFailure'), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('Antigravity activationProfile reports structured metadata and explicit-disable exact_fix without --repair loop', () => {
  const home = deadRegistryHome(tempDir('marrow-agy-disable-home-'));
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{}\n', { mode: 0o600 });
    const hooksPath = path.join(home, '.gemini', 'config', 'hooks.json');

    // Enabled hooks -> complete profile with Antigravity structured metadata
    fs.writeFileSync(hooksPath, upsertAntigravityHooks(hooksPath), { mode: 0o600 });
    const enabledDet = detectEnvironment(home, { HOME: home, PATH: process.env.PATH });
    const enabledProfile = activationProfile(enabledDet, buildPlan(enabledDet, { mode: 'mcp' }), [], 'antigravity');
    assert.equal(enabledProfile.complete, true);
    assert.equal(enabledProfile.hooks_enabled, true);
    assert.equal(enabledProfile.explicit_disable_preserved, false);
    assert.equal(enabledProfile.restart_required, true);
    assert.equal(enabledProfile.mcp_tools, 'on_demand');
    assert.equal(enabledProfile.deterministic_closeout, 'Stop');
    assert.match(enabledProfile.exact_fix, /Restart Antigravity CLI/);

    // Explicitly disabled (marrow.enabled === false) -> exact_fix explains how to re-enable, never loops --repair
    const disabledDoc = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    disabledDoc.marrow.enabled = false;
    fs.writeFileSync(hooksPath, `${JSON.stringify(disabledDoc, null, 2)}\n`, { mode: 0o600 });

    // Re-upserting preserves explicit disablement
    const reupserted = JSON.parse(upsertAntigravityHooks(hooksPath));
    assert.equal(reupserted.marrow.enabled, false);

    const disabledDet = detectEnvironment(home, { HOME: home, PATH: process.env.PATH });
    const disabledMatrix = defaultHarnessInstallMatrix(disabledDet).find((entry) => entry.client === 'antigravity');
    assert.equal(disabledMatrix.configured_locally, false);
    const disabledProfile = activationProfile(disabledDet, buildPlan(disabledDet, { mode: 'mcp' }), [], 'antigravity');
    assert.equal(disabledProfile.complete, false);
    assert.equal(disabledProfile.hooks_enabled, false);
    assert.equal(disabledProfile.explicit_disable_preserved, true);
    assert.equal(disabledProfile.restart_required, true);
    assert.equal(disabledProfile.mcp_tools, 'on_demand');
    assert.equal(disabledProfile.deterministic_closeout, 'Stop');
    assert.match(disabledProfile.exact_fix, /Hooks are explicitly disabled.*marrow\.enabled.*restart Antigravity CLI/i);
    assert.doesNotMatch(disabledProfile.exact_fix, /--repair/);

    // Windows-skipped governed_wrapper fallback must not emit native Antigravity profile fields
    const winSkippedDet = { ...disabledDet, windowsHooksSkipped: true };
    const winSkippedProfile = activationProfile(winSkippedDet, buildPlan(winSkippedDet, { mode: 'mcp' }), [], 'antigravity');
    assert.equal(winSkippedProfile.capability_level, 'governed_wrapper');
    assert.equal(winSkippedProfile.hooks_enabled, undefined);
    assert.equal(winSkippedProfile.deterministic_closeout, undefined);
    assert.equal(winSkippedProfile.exact_fix, 'npx @getmarrow/install run -- antigravity');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('withoutMarrowAntigravityHooks and uninstall defensively clean manually added Marrow PostToolUseFailure handlers while preserving owner handlers', async () => {
  const home = deadRegistryHome(tempDir('marrow-agy-uninstall-ptuf-'));
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{}\n', { mode: 0o600 });
    const hooksPath = path.join(home, '.gemini', 'config', 'hooks.json');

    // Direct unit check: Marrow PostToolUseFailure handler removed, owner handler inside PostToolUseFailure preserved
    const mixed = {
      ownerGroup: { enabled: true },
      marrow: {
        PreToolUse: [
          { matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-pre-action-hook`, timeout: 15 }] },
        ],
        PostToolUse: [
          { matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-hook`, timeout: 5 }] },
        ],
        PostToolUseFailure: [
          {
            matcher: '*',
            hooks: [
              { type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-hook`, timeout: 5 },
              { type: 'command', command: './scripts/owner-failure-logger.sh', timeout: 10 },
            ],
          },
        ],
        Stop: [
          { type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-session-hook`, timeout: 6 },
        ],
      },
    };
    const cleaned = withoutMarrowAntigravityHooks(mixed);
    assert.equal(cleaned.removed, 4);
    assert.deepEqual(cleaned.settings.ownerGroup, { enabled: true });
    assert.equal(cleaned.settings.marrow.PreToolUse, undefined);
    assert.equal(cleaned.settings.marrow.PostToolUse, undefined);
    assert.equal(cleaned.settings.marrow.Stop, undefined);
    assert.deepEqual(cleaned.settings.marrow.PostToolUseFailure, [
      { matcher: '*', hooks: [{ type: 'command', command: './scripts/owner-failure-logger.sh', timeout: 10 }] },
    ]);

    // End-to-end uninstall: file with ONLY Marrow handlers (including manually added PostToolUseFailure) is removed cleanly
    const marrowOnly = {
      marrow: {
        PreToolUse: [
          { matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-pre-action-hook`, timeout: 15 }] },
        ],
        PostToolUse: [
          { matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-hook`, timeout: 5 }] },
        ],
        PostToolUseFailure: [
          { matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-hook`, timeout: 5 }] },
        ],
        Stop: [
          { type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-session-hook`, timeout: 6 },
        ],
      },
    };
    fs.writeFileSync(hooksPath, `${JSON.stringify(marrowOnly, null, 2)}\n`, { mode: 0o600 });
    await uninstall({ cwd: home, home, yes: true, controller: false });
    assert.equal(fs.existsSync(hooksPath), false, 'uninstall must remove hooks.json once all Marrow handlers including manual PostToolUseFailure are stripped');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('governed-runner agentHostAncestor detects Antigravity CLI (agy / agy.exe)', () => {
  const posixTable = {
    400: { ppid: 300, args: ['/bin/bash', '-c', 'npm test'] },
    300: { ppid: 1, args: ['/home/user/.local/bin/agy', '--mode', 'auto'] },
  };
  assert.equal(agentHostAncestor((pid) => posixTable[pid] || null, 400), true);

  const exeTable = {
    500: { ppid: 450, args: ['cmd.exe', '/c', 'npm test'] },
    450: { ppid: 1, args: ['agy.exe', '--mode', 'auto'] },
  };
  assert.equal(agentHostAncestor((pid) => exeTable[pid] || null, 500), true);

  assert.equal(agentHostAncestor((pid) => ({ 600: { ppid: 1, args: ['/bin/bash'] } })[pid] || null, 600), false);
});
