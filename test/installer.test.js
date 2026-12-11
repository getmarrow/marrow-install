require('./support/isolated-environment');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const {
  ADAPTER_PROVENANCE,
  PRIMARY_TOOL_NAMES,
  buildMcpToolProfileReport,
  buildPlan,
  applyPlan,
  detectEnvironment,
  install,
  inspectSdkDependency,
  inspectMcpConfigurations,
  inspectMcpProcesses,
  parseArgs,
  passiveRuntimeSource,
  printReport,
  resolveMcpTargetVersion,
  resolveToolProfile,
  runLoopGuardSelfTest,
  runSelfTest,
} = require('../src/installer');
const control = require('../src/control-state');
const PINS = require('../src/pins');
const PIN_RE = PINS.MCP_ADAPTER_VERSION.replaceAll('.', '\\.');
// A stable version just ahead of the pin (the next patch), for unverified-ahead cases.
const AHEAD = PINS.MCP_ADAPTER_VERSION.replace(/\d+$/, (patch) => String(Number(patch) + 1));
const HOST_APPROVALS = require('../src/installer').hostApprovalHooksSupported(PINS.MCP_ADAPTER_VERSION);

test('release-candidate adapter provenance matches the exact MCP source and certified SDK package', () => {
  assert.deepEqual(ADAPTER_PROVENANCE, {
    mcp: {
      package: '@getmarrow/mcp',
      version: PINS.MCP_ADAPTER_VERSION,
      source_sha: PINS.MCP_ADAPTER_SOURCE_SHA,
      integrity: PINS.MCP_ADAPTER_INTEGRITY,
      integrity_state: 'verified_npm_registry_metadata',
    },
    sdk: {
      package: '@getmarrow/sdk',
      version: PINS.SDK_ADAPTER_VERSION,
      integrity: PINS.SDK_ADAPTER_INTEGRITY,
    },
  });
  assert.notEqual(ADAPTER_PROVENANCE.mcp.source_sha, '24a78df7fcc4cd33a79a25f571cd41782d082516');
});

function loopGuardProof() {
  return {
    pass: true,
    isolated: true,
    live_hook_observed: false,
    repeat_denied: true,
    mutation_reset: true,
    owner_disabled_bypass: true,
  };
}

test('isolated MCP loop-guard self-test uses the exact pin and never touches the owner home', () => {
  const ownerHome = tempDir();
  let invocation;
  try {
    const result = runLoopGuardSelfTest({
      loopGuardSelfTestRunner(input) {
        invocation = input;
        assert.notEqual(input.env.HOME, ownerHome);
        assert.equal(input.env.HOME, input.env.USERPROFILE);
        assert.equal(input.env.MARROW_API_KEY, '');
        assert.deepEqual(input.args, ['-y', `--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION}`, 'marrow-mcp', 'loop-guard-self-test']);
        return { status: 0, stdout: JSON.stringify(loopGuardProof()), stderr: '' };
      },
    });
    assert.equal(result.passed, true);
    assert.equal(result.live_hook_observed, false);
    assert.equal(fs.existsSync(path.join(ownerHome, '.marrow')), false);
    assert.equal(fs.existsSync(invocation.env.HOME), false);
  } finally {
    fs.rmSync(ownerHome, { recursive: true, force: true });
  }
});

test('install reports loop guard configuration, isolated proof, and observation separately', async () => {
  const root = tempDir();
  const home = tempDir();
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Claude\n');
    const report = await install({
      cwd: root,
      mode: 'mcp',
      yes: true,
      doctor: false,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: true,
      loopGuardSelfTestRunner: () => ({ status: 0, stdout: JSON.stringify(loopGuardProof()), stderr: '' }),
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'loop-guard-fixture',
      controller: false,
      processCommands: [],
      mcpRegistryMetadata: null,
    });
    assert.equal(report.loop_guard_configured, true);
    assert.equal(report.loop_guard_self_tested, true);
    assert.equal(report.loop_guard_observed, false);
    assert.equal(report.activation.profile.loop_guard_configured, true);
    assert.equal(report.activation.profile.loop_guard_self_tested, true);
    assert.equal(report.activation.profile.loop_guard_observed, false);
    assert.equal(report.doctor.loop_guard_configured, true);
    assert.equal(report.doctor.loop_guard_self_tested, true);
    assert.equal(report.doctor.loop_guard_observed, false);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('update preserves explicit owner disable bytes and does not ensure the controller', async () => {
  const root = tempDir();
  const home = tempDir();
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.mkdirSync(path.join(root, '.codex'), { recursive: true });
    control.writeLocalControlState(false, { home });
    const controlPath = path.join(home, '.marrow', 'control.json');
    const before = fs.readFileSync(controlPath);
    const report = await install({
      cwd: root,
      mode: 'mcp',
      yes: true,
      repair: true,
      update: true,
      doctor: false,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: true,
      loopGuardSelfTestRunner: () => ({ status: 0, stdout: JSON.stringify(loopGuardProof()), stderr: '' }),
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'owner-disabled-fixture',
      controlHome: home,
      controller: true,
      controllerPlatform: 'linux',
      processCommands: [],
      mcpRegistryMetadata: null,
    });
    assert.deepEqual(fs.readFileSync(controlPath), before);
    assert.equal(report.local_control.enabled, false);
    assert.equal(report.activation.profile.loop_guard_enabled, false);
    assert.equal(report.controller.active, false);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

function managedHomeWithStaleClaudeHooks() {
  const home = tempDir();
  fs.writeFileSync(path.join(home, 'CLAUDE.md'), '# Claude\n');
  fs.mkdirSync(path.join(home, '.grok'), { mode: 0o700 });
  const plan = buildPlan(detectEnvironment(home, { HOME: home }), { mode: 'mcp', agentId: 'managed-home-fixture' });
  applyPlan({ ...plan, writes: plan.writes.filter((write) => write.label !== 'Grok native hooks') }, {
    yes: true, dryRun: false, doctor: false,
  });
  const settingsPath = path.join(home, '.claude', 'settings.json');
  // Stale hooks as an older installer wrote them: the npx layout for an older pin.
  const stale = `${JSON.stringify(require('./support/fake-runtime').canonicalHooks(fs.readFileSync(settingsPath, 'utf8')), null, 2)}\n`;
  fs.writeFileSync(settingsPath, stale.replaceAll(`@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION}`, '@getmarrow/mcp@3.9.95'));
  return home;
}

function snapshotTree(directory) {
  const entries = {};
  const walk = (current) => {
    for (const name of fs.readdirSync(current).sort()) {
      const target = path.join(current, name);
      const stat = fs.lstatSync(target);
      if (stat.isDirectory()) walk(target);
      else entries[path.relative(directory, target)] = fs.readFileSync(target, 'utf8');
    }
  };
  walk(directory);
  return entries;
}

function updateOptions(root, home) {
  return {
    cwd: root,
    home,
    mode: 'auto',
    yes: true,
    repair: true,
    update: true,
    doctor: false,
    dryRun: false,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: 'update-root-fixture',
    controller: false,
    processCommands: [],
    mcpRegistryMetadata: null,
  };
}

test('update from an unrelated checkout stops without writing and names the managed home command', async () => {
  const home = managedHomeWithStaleClaudeHooks();
  const checkout = path.join(home, 'builds', 'unrelated-backend');
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
    fs.writeFileSync(path.join(checkout, 'package.json'), '{"name":"unrelated-backend"}\n');
    const before = snapshotTree(home);

    await assert.rejects(install(updateOptions(checkout, home)), (error) => {
      assert.match(error.message, new RegExp(`Refusing to update ${checkout}: it has no Marrow-managed files`));
      assert.ok(error.message.includes(`npx -y @getmarrow/install@latest update --cwd ${home}`));
      assert.ok(error.message.includes('run the install command from that directory instead: npx -y @getmarrow/install@latest'));
      return true;
    });

    const cli = require('node:child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'bin', 'marrow-install.js'), 'update'],
      { cwd: checkout, env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' },
    );
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /marrow-install failed: Refusing to update .*unrelated-backend: it has no Marrow-managed files/);
    assert.ok(cli.stderr.includes(`update --cwd ${home}`));

    assert.deepEqual(snapshotTree(home), before);
    for (const name of ['.marrow', '.mcp.json', 'AGENTS.md']) {
      assert.equal(fs.existsSync(path.join(checkout, name)), false, name);
    }
    assert.equal(fs.existsSync(path.join(home, '.grok', 'hooks', 'marrow.json')), false);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('update targets the managed home root, and deliberate project install then update keep working', async () => {
  const home = managedHomeWithStaleClaudeHooks();
  const project = tempDir();
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const homeUpdate = await install(updateOptions(home, home));
    assert.equal(homeUpdate.root, home);
    const homeSettings = fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8');
    assert.match(homeSettings, new RegExp(String.raw`@getmarrow\/mcp@${PIN_RE} marrow-mcp claude-pre-action-hook`));
    assert.doesNotMatch(homeSettings, /@getmarrow\/mcp@3\.9\.95/);

    fs.mkdirSync(path.join(project, '.git'));
    fs.writeFileSync(path.join(project, 'package.json'), '{}\n');
    const deliberate = await install({ ...updateOptions(project, home), repair: false, update: false, mode: 'mcp' });
    assert.equal(deliberate.root, project);
    assert.match(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), /<!-- marrow:passive-start -->/);
    assert.equal(fs.existsSync(path.join(project, '.mcp.json')), true);

    const projectUpdate = await install(updateOptions(project, home));
    assert.equal(projectUpdate.root, project);
    assert.equal(projectUpdate.writeMode, 'repair');
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('doctor identifies stale and mixed MCP processes without exposing command lines', () => {
  const report = inspectMcpProcesses({ commands: [
    'npx -y @getmarrow/mcp@2.8.0',
    `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp`,
    'node unrelated.js --token=must-not-appear',
  ] });
  assert.equal(report.healthy, false);
  assert.equal(report.mixed_versions, true);
  assert.deepEqual(report.stale_versions, ['2.8.0']);
  assert.deepEqual(report.active_versions, ['2.8.0', PINS.MCP_ADAPTER_VERSION]);
  assert.doesNotMatch(JSON.stringify(report), /must-not-appear|unrelated\.js/);
  assert.equal(report.exact_fix, 'npx -y @getmarrow/install@latest update');
  assert.equal(report.restart_required, true);
  assert.match(report.restart_instruction, /after the update completes.*restart.*once/i);
  assert.match(report.restart_instruction, /remain unchanged until that restart/i);
  assert.equal(report.verification_command, 'npx -y @getmarrow/install@latest doctor --self-test');
});

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-install-'));
}

test('doctor treats version-unknown MCP processes as unhealthy with executable repair', () => {
  const report = inspectMcpProcesses({ commands: [
    'npx -y @getmarrow/mcp@latest',
    'marrow-mcp --transport stdio --token=must-not-appear',
  ] });
  assert.equal(report.active_processes, 2);
  assert.equal(report.unknown_version_processes, 2);
  assert.equal(report.healthy, false);
  assert.equal(report.exact_fix, 'npx -y @getmarrow/install@latest update');
  assert.doesNotMatch(report.exact_fix, /stop|restart|then/i);
  assert.doesNotMatch(JSON.stringify(report), /must-not-appear/);
  assert.equal(report.restart_required, true);
  assert.equal(report.verification_command, 'npx -y @getmarrow/install@latest doctor --self-test');
});

test('doctor ignores parent shells and sandbox wrappers that only mention MCP commands', () => {
  const report = inspectMcpProcesses({ commands: [
    `/usr/bin/bwrap --ro-bind / / /bin/bash -lc npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp setup`,
    '/bin/bash -lc npx -y @getmarrow/mcp@2.8.0',
    'rg @getmarrow/mcp package.json',
    'rg /tmp/node_modules/@getmarrow/mcp package-lock.json',
  ] });
  assert.equal(report.active_processes, 0);
  assert.equal(report.unknown_version_processes, 0);
  assert.equal(report.healthy, true);
  assert.equal(report.exact_fix, null);
});

test('doctor flags stale and mixed MCP owner configurations without exposing paths or contents', () => {
  const root = tempDir();
  const stale = path.join(root, 'claude.json');
  const current = path.join(root, 'cursor.json');
  fs.writeFileSync(stale, JSON.stringify({ mcp: { command: 'npx', args: ['-y', '@getmarrow/mcp@2.8.0'], secret: 'must-not-appear' } }));
  fs.writeFileSync(current, JSON.stringify({ mcp: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION}`, 'marrow-mcp'] } }));
  try {
    const report = inspectMcpConfigurations({}, { paths: [stale, current] });
    assert.equal(report.healthy, false);
    assert.equal(report.mixed_versions, true);
    assert.deepEqual(report.configured_versions, ['2.8.0', PINS.MCP_ADAPTER_VERSION]);
    assert.deepEqual(report.stale_versions, ['2.8.0']);
    assert.equal(report.exact_fix, 'npx -y @getmarrow/install@latest update');
    assert.equal(report.restart_required, true);
    assert.equal(report.verification_command, 'npx -y @getmarrow/install@latest doctor --self-test');
    assert.doesNotMatch(JSON.stringify(report), /must-not-appear|claude\.json|cursor\.json/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor accepts a current-only MCP owner configuration', () => {
  const root = tempDir();
  const current = path.join(root, '.mcp.json');
  fs.writeFileSync(current, JSON.stringify({ mcpServers: { marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION}`, 'marrow-mcp'] } } }));
  try {
    const report = inspectMcpConfigurations({}, { paths: [current] });
    assert.equal(report.healthy, true);
    assert.equal(report.mixed_versions, false);
    assert.deepEqual(report.configured_versions, [PINS.MCP_ADAPTER_VERSION]);
    assert.equal(report.exact_fix, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor treats stable newer minor and major MCP configurations as unverified-ahead', () => {
  const root = tempDir();
  const newerMinor = path.join(root, '.mcp.json');
  const newerMajor = path.join(root, 'claude.json');
  fs.writeFileSync(newerMinor, JSON.stringify({ mcpServers: { marrow: { args: ['--package=@getmarrow/mcp@3.10.0'] } } }));
  fs.writeFileSync(newerMajor, JSON.stringify({ mcpServers: { marrow: { args: ['--package=@getmarrow/mcp@4.0.0'] } } }));
  try {
    const report = inspectMcpConfigurations({}, { paths: [newerMinor, newerMajor] });
    assert.equal(report.healthy, false);
    assert.deepEqual(report.configured_versions, ['3.10.0', '4.0.0']);
    assert.deepEqual(report.stale_versions, []);
    assert.deepEqual(report.ahead_unverified_versions, ['3.10.0', '4.0.0']);
    assert.equal(report.automatic_repair_suppressed, true);
    assert.equal(report.restart_required, false);
    assert.match(report.exact_fix, /official npm registry access/);
    assert.doesNotMatch(report.exact_fix, /@getmarrow\/install@latest update|marrow-mcp setup/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor treats the previously pinned MCP 3.9.59 as stale', () => {
  const report = inspectMcpProcesses({ commands: [
    'npx -y --package=@getmarrow/mcp@3.9.59 marrow-mcp',
  ] });
  assert.equal(report.expected_version, PINS.MCP_ADAPTER_VERSION);
  assert.deepEqual(report.active_versions, ['3.9.59']);
  assert.deepEqual(report.stale_versions, ['3.9.59']);
  assert.equal(report.healthy, false);
  assert.equal(report.exact_fix, 'npx -y @getmarrow/install@latest update');
});

test('doctor treats both immediately superseded MCP releases as stale', () => {
  for (const version of ['3.9.72', '3.9.73']) {
    const report = inspectMcpProcesses({ commands: [
      `npx -y --package=@getmarrow/mcp@${version} marrow-mcp`,
    ] });
    assert.equal(report.expected_version, PINS.MCP_ADAPTER_VERSION);
    assert.deepEqual(report.active_versions, [version]);
    assert.deepEqual(report.stale_versions, [version]);
    assert.equal(report.healthy, false);
    assert.equal(report.exact_fix, 'npx -y @getmarrow/install@latest update');
  }
});

test('doctor reports a nonexistent local MCP ahead as unverified without targeting or downgrading it', () => {
  const report = inspectMcpProcesses({ commands: [
    `npx -y --package=@getmarrow/mcp@${AHEAD} marrow-mcp`,
  ] });
  assert.equal(report.expected_version, PINS.MCP_ADAPTER_VERSION);
  assert.deepEqual(report.stale_versions, []);
  assert.deepEqual(report.ahead_unverified_versions, [AHEAD]);
  assert.equal(report.ahead_unverified, true);
  assert.equal(report.healthy, false);
  assert.equal(report.automatic_repair_suppressed, true);
  assert.equal(report.restart_required, false);
  assert.match(report.exact_fix, /npm view @getmarrow\/mcp@latest name version dist\.integrity dist\.tarball --json/);
  assert.doesNotMatch(report.exact_fix, /--package=@getmarrow\/mcp@3\.9\.(?:89|90).*setup/);
});

test('doctor treats stable newer minor and major MCP processes as unverified-ahead', () => {
  const report = inspectMcpProcesses({ commands: [
    'npx -y --package=@getmarrow/mcp@3.10.0 marrow-mcp',
    'npx -y --package=@getmarrow/mcp@4.0.0 marrow-mcp',
  ] });
  assert.equal(report.expected_version, PINS.MCP_ADAPTER_VERSION);
  assert.deepEqual(report.active_versions, ['3.10.0', '4.0.0']);
  assert.deepEqual(report.stale_versions, []);
  assert.deepEqual(report.ahead_unverified_versions, ['3.10.0', '4.0.0']);
  assert.equal(report.automatic_repair_suppressed, true);
  assert.equal(report.restart_required, false);
  assert.match(report.exact_fix, /official npm registry access/);
  assert.doesNotMatch(report.exact_fix, /@getmarrow\/install@latest update|marrow-mcp setup/);
});

test('mixed stale and unverified-ahead MCP evidence fails closed before automatic repair', () => {
  const report = inspectMcpProcesses({ commands: [
    `npx -y --package=@getmarrow/mcp@${AHEAD} marrow-mcp`,
    'npx -y --package=@getmarrow/mcp@3.9.72 marrow-mcp',
  ] });
  assert.equal(report.expected_version, PINS.MCP_ADAPTER_VERSION);
  assert.deepEqual(report.stale_versions, ['3.9.72']);
  assert.deepEqual(report.ahead_unverified_versions, [AHEAD]);
  assert.equal(report.mixed_versions, true);
  assert.equal(report.automatic_repair_suppressed, true);
  assert.match(report.exact_fix, /official npm registry access/);
  assert.doesNotMatch(report.exact_fix, /marrow-mcp setup/);
});

test('verified registry latest retargets update and repair plans with an exact pin', () => {
  const registryIntegrity = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
  const target = resolveMcpTargetVersion({
    currentVersions: [`${AHEAD}9`],
    registryMetadata: {
      name: '@getmarrow/mcp',
      version: PINS.MCP_ADAPTER_VERSION,
      dist: {
        integrity: registryIntegrity,
        tarball: `https://registry.npmjs.org/@getmarrow/mcp/-/mcp-${PINS.MCP_ADAPTER_VERSION}.tgz`,
      },
    },
  });
  assert.deepEqual(target, {
    version: PINS.MCP_ADAPTER_VERSION,
    source: 'verified_npm_registry',
    integrity: registryIntegrity,
    source_sha: null,
  });

  const root = tempDir();
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  // A Codex project, so AGENTS.md (which Codex reads) is written and retargeted too.
  fs.mkdirSync(path.join(root, '.codex'));
  fs.writeFileSync(path.join(root, '.codex', 'config.toml'), '# owner\n');
  try {
    const detection = detectEnvironment(root, { ...process.env, HOME: root });
    const plan = buildPlan(detection, {
      mode: 'mcp',
      agentId: 'codex-registry-target',
      baseUrl: 'https://api.getmarrow.ai',
      toolProfile: resolveToolProfile(undefined),
      mcpTarget: target,
    });
    applyPlan(plan, { yes: true, dryRun: false, doctor: false });
    const generated = [
      fs.readFileSync(detection.paths.mcpJson, 'utf8'),
      fs.readFileSync(detection.paths.agentsMd, 'utf8'),
    ].join('\n');
    assert.match(generated, new RegExp(String.raw`@getmarrow\/mcp@${PIN_RE}`));
    assert.doesNotMatch(generated, /@getmarrow\/mcp@3\.9\.79|@getmarrow\/mcp@latest/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('latest-target resolution stays offline-safe and rejects unverified or incompatible registry claims', () => {
  assert.deepEqual(resolveMcpTargetVersion({ currentVersions: [PINS.MCP_ADAPTER_VERSION] }), {
    version: PINS.MCP_ADAPTER_VERSION,
    source: 'sealed_installer',
    integrity: PINS.MCP_ADAPTER_INTEGRITY,
    source_sha: PINS.MCP_ADAPTER_SOURCE_SHA,
  });
  assert.equal(resolveMcpTargetVersion({
    registryMetadata: {
      name: '@getmarrow/mcp',
      version: PINS.MCP_ADAPTER_VERSION,
      dist: {
        integrity: 'sha512-not-a-complete-digest',
        tarball: `https://registry.npmjs.org/@getmarrow/mcp/-/mcp-${PINS.MCP_ADAPTER_VERSION}.tgz`,
      },
    },
  }).version, PINS.MCP_ADAPTER_VERSION);
  assert.equal(resolveMcpTargetVersion({ currentVersions: ['4.0.0'] }).version, PINS.MCP_ADAPTER_VERSION);
});

test('offline repair preserves unverified-ahead config and never propagates it into managed targets', async () => {
  const root = tempDir();
  const home = tempDir();
  const configPath = path.join(root, '.mcp.json');
  const codexHooksPath = path.join(root, '.codex', 'hooks.json');
  const configBefore = JSON.stringify({
    mcpServers: { marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${AHEAD}`, 'marrow-mcp'] } },
  });
  const hooksBefore = JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${AHEAD} marrow-mcp codex-pre-action-hook` }] }] },
  });
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Owner instructions\n');
  fs.writeFileSync(configPath, configBefore);
  fs.mkdirSync(path.dirname(codexHooksPath), { recursive: true });
  fs.writeFileSync(codexHooksPath, hooksBefore);
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const unsafeDirectPlan = buildPlan(detectEnvironment(root, { HOME: home }), {
      mode: 'mcp',
      agentId: 'unverified-ahead-direct-target',
      baseUrl: 'https://api.getmarrow.ai',
      toolProfile: resolveToolProfile(undefined),
      mcpTargetVersion: AHEAD,
    });
    assert.equal(unsafeDirectPlan.mcp_target_version, PINS.MCP_ADAPTER_VERSION);
    const forgedRegistryPlan = buildPlan(detectEnvironment(root, { HOME: home }), {
      mode: 'mcp',
      agentId: 'forged-registry-target',
      baseUrl: 'https://api.getmarrow.ai',
      toolProfile: resolveToolProfile(undefined),
      mcpTarget: {
        version: AHEAD,
        source: 'verified_npm_registry',
        integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}`,
        source_sha: null,
      },
    });
    assert.equal(forgedRegistryPlan.mcp_target_version, PINS.MCP_ADAPTER_VERSION);

    const report = await install({
      cwd: root,
      mode: 'mcp',
      yes: true,
      repair: true,
      doctor: false,
      dryRun: false,
      selfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      controller: false,
      processCommands: [`npx -y --package=@getmarrow/mcp@${AHEAD} marrow-mcp`],
      mcpConfigPaths: [configPath],
      mcpRegistryMetadata: null,
    });

    assert.equal(fs.readFileSync(configPath, 'utf8'), configBefore);
    assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), hooksBefore);
    const instructions = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    assert.match(instructions, new RegExp(String.raw`@getmarrow\/mcp@${PIN_RE}`));
    assert.doesNotMatch(instructions, /@getmarrow\/mcp@3\.9\.81|@getmarrow\/mcp@latest/);
    const suppressed = report.changes.find((change) => change.label === 'Project MCP server config');
    assert.equal(suppressed.automatic_repair_suppressed, true);
    assert.equal(suppressed.applied, false);
    assert.deepEqual(suppressed.ahead_unverified_versions, [AHEAD]);
    const suppressedHook = report.changes.find((change) => change.label === 'Codex native hooks');
    assert.equal(suppressedHook.automatic_repair_suppressed, true);
    assert.equal(suppressedHook.applied, false);
    assert.equal(report.doctor.automatic_mcp_repair_suppressed, true);
    assert.deepEqual(report.doctor.ahead_unverified_versions, [AHEAD]);
    assert.match(report.doctor.recommendedFix, /npm view @getmarrow\/mcp@latest/);
    assert.doesNotMatch(report.doctor.recommendedFix, /--package=@getmarrow\/mcp@3\.9\.(?:89|90)/);
    assert.equal(report.activation.profile.automatic_repair_suppressed, true);
    assert.match(report.activation.profile.exact_fix, /npm view @getmarrow\/mcp@latest/);
    assert.doesNotMatch(report.activation.profile.exact_fix, /marrow-mcp setup/);
    assert.equal(report.adapterProvenance.mcp.version, PINS.MCP_ADAPTER_VERSION);
    assert.equal(report.adapterProvenance.mcp.integrity_state, 'verified_npm_registry_metadata');
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('update preserves stable newer minor and major MCP surfaces while suppressing automatic repair', async () => {
  const root = tempDir();
  const home = tempDir();
  const configPath = path.join(root, '.mcp.json');
  const codexHooksPath = path.join(root, '.codex', 'hooks.json');
  const configBefore = JSON.stringify({
    mcpServers: { marrow: { command: 'npx', args: ['-y', '--package=@getmarrow/mcp@3.10.0', 'marrow-mcp'] } },
  });
  const hooksBefore = JSON.stringify({
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'npx -y --package=@getmarrow/mcp@4.0.0 marrow-mcp codex-pre-action-hook' }] }] },
  });
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Owner instructions\n');
  fs.writeFileSync(configPath, configBefore);
  fs.mkdirSync(path.dirname(codexHooksPath), { recursive: true });
  fs.writeFileSync(codexHooksPath, hooksBefore);
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const report = await install({
      cwd: root,
      mode: 'mcp',
      yes: true,
      repair: true,
      update: true,
      doctor: false,
      dryRun: false,
      selfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'cross-boundary-ahead',
      controller: false,
      processCommands: [
        'npx -y --package=@getmarrow/mcp@3.10.0 marrow-mcp',
        'npx -y --package=@getmarrow/mcp@4.0.0 marrow-mcp',
      ],
      mcpConfigPaths: [configPath, codexHooksPath],
      mcpRegistryMetadata: null,
    });

    assert.equal(fs.readFileSync(configPath, 'utf8'), configBefore);
    assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), hooksBefore);
    assert.deepEqual(report.doctor.ahead_unverified_versions, ['3.10.0', '4.0.0']);
    assert.equal(report.doctor.automatic_mcp_repair_suppressed, true);
    assert.equal(report.doctor.restart_required, false);
    for (const label of ['Project MCP server config', 'Codex native hooks']) {
      const change = report.changes.find((entry) => entry.label === label);
      assert.equal(change.automatic_repair_suppressed, true, label);
      assert.equal(change.applied, false, label);
    }
    assert.match(report.doctor.recommendedFix, /official npm registry access/);
    assert.doesNotMatch(report.doctor.recommendedFix, /@getmarrow\/install@latest update|marrow-mcp setup/);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('doctor uses verified registry evidence without emitting a downgrade recommendation', async () => {
  const root = tempDir();
  const configPath = path.join(root, '.mcp.json');
  const registryIntegrity = ADAPTER_PROVENANCE.mcp.integrity;
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  fs.writeFileSync(configPath, JSON.stringify({
    mcpServers: { marrow: { command: 'npx', args: ['-y', '--package=@getmarrow/mcp@3.9.79', 'marrow-mcp'] } },
  }));
  try {
    const report = await install({
      cwd: root,
      mode: 'mcp',
      yes: false,
      doctor: true,
      dryRun: false,
      selfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      controller: false,
      processCommands: ['npx -y --package=@getmarrow/mcp@3.9.79 marrow-mcp'],
      mcpConfigPaths: [configPath],
      mcpRegistryMetadata: {
        name: '@getmarrow/mcp',
        version: PINS.MCP_ADAPTER_VERSION,
        dist: {
          integrity: registryIntegrity,
          tarball: `https://registry.npmjs.org/@getmarrow/mcp/-/mcp-${PINS.MCP_ADAPTER_VERSION}.tgz`,
        },
      },
    });
    assert.equal(report.doctor.mcpProcesses.expected_version, PINS.MCP_ADAPTER_VERSION);
    assert.equal(report.doctor.mcpConfigurations.expected_version, PINS.MCP_ADAPTER_VERSION);
    assert.equal(report.doctor.recommendedFix, 'npx -y @getmarrow/install@latest update');
    assert.doesNotMatch(report.doctor.recommendedFix, /marrow-mcp setup|@getmarrow\/mcp@3\.9\.79/);
    assert.deepEqual(report.adapterProvenance.mcp, ADAPTER_PROVENANCE.mcp);
    assert.equal(fs.readFileSync(configPath, 'utf8').includes('3.9.79'), true);
    let output = '';
    const originalWrite = process.stdout.write;
    process.stdout.write = (chunk) => {
      output += String(chunk);
      return true;
    };
    try {
      printReport(report);
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal((output.match(/npx -y @getmarrow\/install@latest update/g) || []).length, 1);
    assert.equal((output.match(/After the update completes, restart the detected owning harnesses once\./g) || []).length, 1);
    assert.equal((output.match(/npx -y @getmarrow\/install@latest doctor --self-test/g) || []).length, 1);
    assert.doesNotMatch(output, /marrow-mcp setup/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('one update synchronizes mixed managed MCP surfaces with one restart and one doctor verification', async () => {
  const root = tempDir();
  const paths = {
    agents: path.join(root, 'AGENTS.md'),
    mcp: path.join(root, '.mcp.json'),
    claude: path.join(root, '.claude', 'settings.json'),
    codex: path.join(root, '.codex', 'hooks.json'),
    grok: path.join(root, '.grok', 'hooks', 'marrow.json'),
  };
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  for (const filePath of [paths.claude, paths.codex, paths.grok]) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  fs.chmodSync(path.join(root, '.grok'), 0o700);
  fs.chmodSync(path.join(root, '.grok', 'hooks'), 0o700);
  fs.writeFileSync(paths.agents, `# Owner retained instructions
Historical owner example: \`npx -y --package=@getmarrow/mcp@3.9.79 marrow-mcp\`.

<!-- marrow:passive-start -->
- Use MCP: \`npx -y --package=@getmarrow/mcp@3.9.79 marrow-mcp setup\`.
<!-- marrow:passive-end -->
`);
  fs.writeFileSync(paths.mcp, JSON.stringify({
    owner: { retained: true },
    mcpServers: { marrow: { command: 'npx', args: ['-y', '--package=@getmarrow/mcp@3.9.79', 'marrow-mcp'] } },
  }, null, 2) + '\n');
  fs.writeFileSync(paths.claude, JSON.stringify({
    owner: { retained: true },
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp pre-action-hook` }] }] },
  }, null, 2) + '\n');
  fs.writeFileSync(paths.codex, JSON.stringify({
    owner: { retained: true },
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'npx -y --package=@getmarrow/mcp@3.9.79 marrow-mcp codex-pre-action-hook' }] }] },
  }, null, 2) + '\n');
  fs.writeFileSync(paths.grok, JSON.stringify({
    enabled: false,
    owner: { retained: true },
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'npx -y --package=@getmarrow/mcp@3.9.79 marrow-mcp grok-pre-action-hook', enabled: false }] }] },
  }, null, 2) + '\n', { mode: 0o600 });

  const configurationPaths = Object.values(paths);
  const before = inspectMcpConfigurations({}, { paths: configurationPaths });
  assert.equal(before.healthy, false);
  assert.equal(before.mixed_versions, true);
  assert.deepEqual([...before.configured_versions].sort(), ['3.9.79', PINS.MCP_ADAPTER_VERSION].sort());
  assert.equal(before.exact_fix, 'npx -y @getmarrow/install@latest update');

  const registryMetadata = {
    name: '@getmarrow/mcp',
    version: PINS.MCP_ADAPTER_VERSION,
    dist: {
      integrity: ADAPTER_PROVENANCE.mcp.integrity,
      tarball: `https://registry.npmjs.org/@getmarrow/mcp/-/mcp-${PINS.MCP_ADAPTER_VERSION}.tgz`,
    },
  };
  let registryFetches = 0;
  const registryFetch = async () => {
    registryFetches += 1;
    return { ok: true, json: async () => registryMetadata };
  };
  const originalHome = process.env.HOME;
  process.env.HOME = root;
  try {
    const options = {
      cwd: root,
      mode: 'mcp',
      yes: true,
      repair: true,
      update: true,
      doctor: false,
      dryRun: false,
      selfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'mixed-owner',
      controller: false,
      resolveMcpRegistry: true,
      registryFetch,
      processCommands: [
        'npx -y --package=@getmarrow/mcp@3.9.79 marrow-mcp',
        `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp`,
      ],
      mcpConfigPaths: configurationPaths,
    };
    const report = await install({ ...options });
    assert.equal(registryFetches, 1);
    assert.equal(report.adapterProvenance.mcp.version, PINS.MCP_ADAPTER_VERSION);
    assert.equal(report.doctor.mcpConfigurations.healthy, true);
    assert.deepEqual(report.doctor.mcpConfigurations.configured_versions, [PINS.MCP_ADAPTER_VERSION]);
    assert.equal(report.doctor.mcpProcesses.healthy, false);
    assert.equal(report.doctor.mcpProcesses.update_completed, true);
    assert.equal(report.doctor.mcpProcesses.awaiting_restart, true);
    assert.equal(report.doctor.mcp_update_required, false);
    assert.match(report.doctor.recommendedFix, /running Marrow MCP processes remain unchanged until that restart/i);
    assert.doesNotMatch(JSON.stringify(report.doctor), /@getmarrow\/install@latest update/);
    assert.equal(report.harnessReload.required, true);
    assert.equal(report.harnessReload.live_in_this_process, false);
    const agents = fs.readFileSync(paths.agents, 'utf8');
    assert.match(agents, /Historical owner example: .*@getmarrow\/mcp@3\.9\.79/);
    const managedAgentsBlock = agents.slice(
      agents.indexOf('<!-- marrow:passive-start -->'),
      agents.indexOf('<!-- marrow:passive-end -->') + '<!-- marrow:passive-end -->'.length,
    );
    assert.match(managedAgentsBlock, new RegExp(String.raw`@getmarrow\/mcp@${PIN_RE}`));
    assert.doesNotMatch(managedAgentsBlock, /@getmarrow\/mcp@3\.9\.79|@getmarrow\/mcp@latest/);
    for (const filePath of [paths.mcp, paths.claude, paths.codex, paths.grok]) {
      const contents = fs.readFileSync(filePath, 'utf8');
      assert.match(contents, new RegExp(String.raw`@getmarrow\/mcp@${PIN_RE}`), filePath);
      assert.doesNotMatch(contents, /@getmarrow\/mcp@3\.9\.79/, filePath);
      assert.doesNotMatch(contents, /@getmarrow\/mcp@latest/, filePath);
      assert.match(contents, /retained/, filePath);
    }
    const grok = JSON.parse(fs.readFileSync(paths.grok, 'utf8'));
    assert.equal(grok.enabled, false);
    assert.equal(grok.hooks.PreToolUse.at(-1).hooks[0].enabled, false);

    let output = '';
    const originalWrite = process.stdout.write;
    process.stdout.write = (chunk) => {
      output += String(chunk);
      return true;
    };
    try {
      printReport(report);
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal((output.match(/After the update completes, restart the detected owning harnesses once\./g) || []).length, 1);
    assert.equal((output.match(/npx -y @getmarrow\/install@latest doctor --self-test/g) || []).length, 1);
    assert.doesNotMatch(output, /marrow-mcp setup/);

    const snapshots = Object.fromEntries(configurationPaths.map((filePath) => [filePath, fs.readFileSync(filePath)]));
    const second = await install({
      ...options,
      processCommands: [`npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp`],
    });
    assert.equal(registryFetches, 2);
    assert.equal(second.changes.every((change) => !change.changed && !change.applied && change.already_present), true);
    assert.equal(second.harnessReload.required, false);
    assert.equal(second.doctor.mcpConfigurations.healthy, true);
    assert.deepEqual(second.doctor.mcpConfigurations.configured_versions, [PINS.MCP_ADAPTER_VERSION]);
    for (const filePath of configurationPaths) {
      assert.deepEqual(fs.readFileSync(filePath), snapshots[filePath]);
    }
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor flags an unpinned MCP owner configuration as version-unknown', () => {
  const root = tempDir();
  const current = path.join(root, '.mcp.json');
  fs.writeFileSync(current, JSON.stringify({ mcpServers: { marrow: { command: 'npx', args: ['-y', '@getmarrow/mcp@latest'] } } }));
  try {
    const report = inspectMcpConfigurations({}, { paths: [current] });
    assert.equal(report.healthy, false);
    assert.equal(report.unknown_version_configurations, 1);
    assert.deepEqual(report.configured_versions, []);
    assert.equal(report.exact_fix, 'npx -y @getmarrow/install@latest update');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor resolves direct node_modules bin MCP process versions', () => {
  const root = tempDir();
  const packageRoot = path.join(root, 'node_modules', '@getmarrow', 'mcp');
  const binRoot = path.join(root, 'node_modules', '.bin');
  fs.mkdirSync(path.join(packageRoot, 'dist'), { recursive: true });
  fs.mkdirSync(binRoot, { recursive: true });
  fs.writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({ name: '@getmarrow/mcp', version: '3.9.56' }));
  fs.writeFileSync(path.join(packageRoot, 'dist', 'cli.js'), '#!/usr/bin/env node\n');
  fs.symlinkSync('../@getmarrow/mcp/dist/cli.js', path.join(binRoot, 'marrow-mcp'));
  try {
    const report = inspectMcpProcesses({ commands: [
      `node ${path.join(binRoot, 'marrow-mcp')} --transport stdio`,
    ] });
    assert.equal(report.active_processes, 1);
    assert.equal(report.unknown_version_processes, 0);
    assert.deepEqual(report.active_versions, ['3.9.56']);
    assert.deepEqual(report.stale_versions, ['3.9.56']);
    assert.equal(report.healthy, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeSdkLock(root, declaredSpec = `^${PINS.SDK_ADAPTER_VERSION}`) {
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({
    name: 'fixture',
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { '@getmarrow/sdk': declaredSpec } },
      'node_modules/@getmarrow/sdk': {
        version: PINS.SDK_ADAPTER_VERSION,
        resolved: `https://registry.npmjs.org/@getmarrow/sdk/-/sdk-${PINS.SDK_ADAPTER_VERSION}.tgz`,
        integrity: ADAPTER_PROVENANCE.sdk.integrity,
      },
    },
  }));
}

test('parseArgs makes only the bare install path default-on while preserving explicit controls', () => {
  const defaults = parseArgs([], {});
  assert.equal(defaults.yes, true);
  assert.equal(defaults.activate, true);
  assert.equal(defaults.selfTest, true);
  assert.equal(defaults.controller, true);
  assert.deepEqual(defaults.toolProfile, {
    configured_profile: 'unset',
    effective_profile: 'primary',
    expected_visible_count: 17,
  });

  const dry = parseArgs(['--mcp']);
  assert.equal(dry.mode, 'mcp');
  assert.equal(dry.yes, false);

  const write = parseArgs(['--yes', '--sdk', '--agent-id', 'codex']);
  assert.equal(write.mode, 'sdk');
  assert.equal(write.yes, true);
  assert.equal(write.agentId, 'codex');

  const doctor = parseArgs(['doctor']);
  assert.equal(doctor.doctor, true);
  assert.equal(doctor.yes, false);
  assert.equal(doctor.activate, false);

  const preview = parseArgs(['--dry-run']);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.yes, false);
  assert.equal(preview.activate, false);
  assert.equal(preview.selfTest, false);

  const repair = parseArgs(['--repair']);
  assert.equal(repair.repair, true);
  assert.equal(repair.yes, true);
  assert.equal(repair.controller, true);

  const update = parseArgs(['update']);
  assert.equal(update.repair, true);
  assert.equal(update.yes, true);
  assert.equal(update.update, true);

  const noController = parseArgs(['--repair', '--no-controller']);
  assert.equal(noController.controller, false);

  const defaultWithoutController = parseArgs(['--no-controller']);
  assert.equal(defaultWithoutController.yes, true);
  assert.equal(defaultWithoutController.activate, true);
  assert.equal(defaultWithoutController.selfTest, true);
  assert.equal(defaultWithoutController.controller, false);
});

test('tool profile parsing preserves explicit profiles and rejects invalid values with bounded repair', () => {
  assert.deepEqual(resolveToolProfile(undefined), {
    configured_profile: 'unset',
    effective_profile: 'primary',
    expected_visible_count: 17,
  });
  assert.deepEqual(parseArgs([], {}).toolProfile, {
    configured_profile: 'unset',
    effective_profile: 'primary',
    expected_visible_count: 17,
  });
  assert.deepEqual(resolveToolProfile({ configured_profile: 'unset' }), {
    configured_profile: 'unset',
    effective_profile: 'primary',
    expected_visible_count: 17,
  });
  assert.deepEqual(resolveToolProfile('primary'), {
    configured_profile: 'primary',
    effective_profile: 'primary',
    expected_visible_count: 17,
  });
  assert.deepEqual(resolveToolProfile('core'), {
    configured_profile: 'core',
    effective_profile: 'core',
    expected_visible_count: 7,
  });
  assert.deepEqual(resolveToolProfile('full'), {
    configured_profile: 'full',
    effective_profile: 'full',
    expected_visible_count: null,
  });
  assert.equal(parseArgs([], { MARROW_TOOL_PROFILE: 'core' }).toolProfile.configured_profile, 'core');
  assert.equal(parseArgs([], { MARROW_TOOL_PROFILE: 'full' }).toolProfile.effective_profile, 'full');
  assert.throws(
    () => parseArgs([], { MARROW_TOOL_PROFILE: 'everything' }),
    /Invalid MARROW_TOOL_PROFILE.*Unset MARROW_TOOL_PROFILE to use primary.*core.*full/i,
  );
  assert.throws(
    () => parseArgs([], { MARROW_TOOL_PROFILE: 'unset' }),
    /Invalid MARROW_TOOL_PROFILE/,
  );
  for (const invalidProfile of ['', '   ', '\t', ' core ', 'primary ', ' full']) {
    assert.throws(
      () => resolveToolProfile(invalidProfile),
      /Invalid MARROW_TOOL_PROFILE.*Unset MARROW_TOOL_PROFILE to use primary.*core.*full/i,
    );
    assert.throws(
      () => parseArgs([], { MARROW_TOOL_PROFILE: invalidProfile }),
      /Invalid MARROW_TOOL_PROFILE.*Unset MARROW_TOOL_PROFILE to use primary.*core.*full/i,
    );
  }
});

function primaryAvailability(evidenceState = 'available') {
  const tools = PRIMARY_TOOL_NAMES.map((name) => {
    const gated = name === 'marrow_workflow_gate' || name === 'marrow_fleet_lessons';
    return {
      name,
      state: gated ? 'upgrade_required' : 'entitled',
      always_available: !gated,
      plan_feature: gated ? (name === 'marrow_workflow_gate' ? 'pre_action_risk_gates' : 'fleet_learning') : null,
      minimum_plan: gated ? 'team' : null,
      owner_management_url: 'https://getmarrow.ai/account/#billing',
    };
  });
  return {
    profile: 'primary',
    current_plan: evidenceState === 'available' ? 'free' : null,
    owner_management_url: 'https://getmarrow.ai/account/#billing',
    entitlement_evidence: {
      state: evidenceState,
      source: evidenceState === 'available' ? 'plan_entitlement_service' : 'entitlement_read_unavailable',
      authoritative: evidenceState === 'available',
      authorizing: false,
    },
    counts: { total: 17, entitled: 15, upgrade_required: 2 },
    tools,
  };
}

test('self-test profile report trusts only matching reloaded MCP visibility and non-authorizing backend evidence', () => {
  const report = buildMcpToolProfileReport(
    resolveToolProfile(undefined),
    {
      configured_profile: 'unset',
      effective_profile: 'primary',
      visible_tool_count: 17,
      visible_tool_names: [...PRIMARY_TOOL_NAMES],
      local_visibility_grants_entitlement: false,
      backend_entitlement_projection: {
        evidence_state: 'unavailable',
        source: 'backend_projection_not_provided',
        authorizes_calls: false,
        primary_tool_availability: null,
      },
    },
    primaryAvailability('available'),
  );

  assert.equal(report.configured_profile, 'unset');
  assert.equal(report.effective_profile, 'primary');
  assert.equal(report.expected_visible_count, 17);
  assert.equal(report.visible_tool_count, 17);
  assert.deepEqual(report.visible_tool_names, PRIMARY_TOOL_NAMES);
  assert.equal(report.visibility_live, true);
  assert.equal(report.reload_required, false);
  assert.equal(report.local_visibility_grants_entitlement, false);
  assert.equal(report.backend_entitlement_projection.evidence_state, 'available');
  assert.equal(report.backend_entitlement_projection.source, 'authenticated_backend');
  assert.equal(report.backend_entitlement_projection.authorizes_calls, false);
  assert.deepEqual(report.backend_entitlement_projection.primary_tool_availability.counts, {
    total: 17,
    entitled: 15,
    upgrade_required: 2,
  });
});

test('non-reloaded and unavailable profile evidence stays not-live and non-authorizing', () => {
  const cold = buildMcpToolProfileReport(
    resolveToolProfile(undefined),
    {
      configured_profile: 'core',
      effective_profile: 'core',
      visible_tool_count: 7,
      visible_tool_names: Array.from({ length: 7 }, (_, index) => `core-tool-${index}`),
      local_visibility_grants_entitlement: false,
    },
    primaryAvailability('unavailable'),
  );

  assert.equal(cold.visible_tool_count, null);
  assert.deepEqual(cold.visible_tool_names, []);
  assert.equal(cold.visibility_live, false);
  assert.equal(cold.reload_required, true);
  assert.equal(cold.backend_entitlement_projection.evidence_state, 'unavailable');
  assert.equal(cold.backend_entitlement_projection.authorizes_calls, false);

  const fullNames = Array.from({ length: 58 }, (_, index) => `full-tool-${index}`);
  const full = buildMcpToolProfileReport(resolveToolProfile('full'), {
    configured_profile: 'full',
    effective_profile: 'full',
    visible_tool_count: fullNames.length,
    visible_tool_names: fullNames,
    local_visibility_grants_entitlement: false,
  });
  assert.equal(full.expected_visible_count, 58);
  assert.equal(full.visible_tool_count, 58);
  assert.equal(full.visibility_live, true);
});

test('ordinary MCP setup leaves profile unset while explicit core/full profiles are preserved', () => {
  const createPlan = (root, toolProfile) => {
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    fs.writeFileSync(path.join(root, '.mcp.json'), '{}');
    return buildPlan(detectEnvironment(root, { HOME: root }), {
      mode: 'mcp',
      agentId: 'agent-profile-test',
      baseUrl: 'https://api.example.test',
      toolProfile,
    });
  };

  const ordinary = tempDir();
  applyPlan(createPlan(ordinary, resolveToolProfile(undefined)), { yes: true, dryRun: false, doctor: false });
  let config = JSON.parse(fs.readFileSync(path.join(ordinary, '.mcp.json'), 'utf8'));
  assert.equal('MARROW_TOOL_PROFILE' in config.mcpServers.marrow.env, false);

  const core = tempDir();
  applyPlan(createPlan(core, resolveToolProfile('core')), { yes: true, dryRun: false, doctor: false });
  config = JSON.parse(fs.readFileSync(path.join(core, '.mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.marrow.env.MARROW_TOOL_PROFILE, 'core');

  const full = tempDir();
  fs.writeFileSync(path.join(full, 'package.json'), '{}');
  fs.writeFileSync(path.join(full, '.mcp.json'), JSON.stringify({
    mcpServers: { marrow: { env: { MARROW_TOOL_PROFILE: 'full' } } },
  }));
  const fullPlan = buildPlan(detectEnvironment(full, { HOME: full }), {
    mode: 'mcp',
    agentId: 'agent-profile-test',
    baseUrl: 'https://api.example.test',
    toolProfile: resolveToolProfile(undefined),
  });
  applyPlan(fullPlan, { yes: true, dryRun: false, doctor: false });
  config = JSON.parse(fs.readFileSync(path.join(full, '.mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.marrow.env.MARROW_TOOL_PROFILE, 'full');
});

test('invalid stored MCP profile fails closed before configuration can broaden', () => {
  for (const invalidProfile of ['everything', '', '   ', ' core ']) {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({
      mcpServers: { marrow: { env: { MARROW_TOOL_PROFILE: invalidProfile } } },
    }));
    const plan = buildPlan(detectEnvironment(dir, { HOME: dir }), {
      mode: 'mcp',
      agentId: 'agent-profile-test',
      baseUrl: 'https://api.example.test',
      toolProfile: resolveToolProfile(undefined),
    });

    assert.throws(
      () => applyPlan(plan, { yes: true, dryRun: false, doctor: false }),
      /Invalid MARROW_TOOL_PROFILE.*Unset MARROW_TOOL_PROFILE to use primary.*core.*full/i,
    );
    const config = JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8'));
    assert.equal(config.mcpServers.marrow.env.MARROW_TOOL_PROFILE, invalidProfile);
  }
});

test(`SDK detection accepts the exact npm-verified ${PINS.SDK_ADAPTER_VERSION} package and rejects a different integrity`, () => {
  const dir = tempDir();
  const moduleDir = path.join(dir, 'node_modules', '@getmarrow', 'sdk');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/sdk': PINS.SDK_ADAPTER_VERSION } }));
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ name: '@getmarrow/sdk', version: PINS.SDK_ADAPTER_VERSION }));
  writeSdkLock(dir, PINS.SDK_ADAPTER_VERSION);

  let report = inspectSdkDependency(detectEnvironment(dir, {}));
  assert.equal(report.present, true);
  assert.equal(report.lock_verified, true);
  assert.equal(report.install_command, null);

  const lockPath = path.join(dir, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.packages['node_modules/@getmarrow/sdk'].integrity = 'sha512-5htliY4wfn8a1mbLT9N4OWXqhp9fWzMHuAQgUetc3RUKjOes5mWB3t91/leRKFRRIgCnEczJN6jHXg7Aw489Mw==';
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  report = inspectSdkDependency(detectEnvironment(dir, {}));
  assert.equal(report.present, false);
  assert.equal(report.lock_verified, false);
  assert.equal(report.install_command, `npm install @getmarrow/sdk@${PINS.SDK_ADAPTER_VERSION}`);
});

test('SDK doctor preserves an installed stable version ahead of its sealed target', () => {
  const dir = tempDir();
  const moduleDir = path.join(dir, 'node_modules', '@getmarrow', 'sdk');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/sdk': '3.10.0' } }));
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ name: '@getmarrow/sdk', version: '3.10.0' }));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { '@getmarrow/sdk': '3.10.0' } },
      'node_modules/@getmarrow/sdk': {
        version: '3.10.0',
        resolved: 'https://registry.npmjs.org/@getmarrow/sdk/-/sdk-3.10.0.tgz',
        integrity: 'sha512-unverified',
      },
    },
  }));

  const report = inspectSdkDependency(detectEnvironment(dir, {}));
  assert.equal(report.present, false);
  assert.equal(report.ahead_unverified, true);
  assert.equal(report.install_command, null);
  assert.match(report.warning, /Preserve it.*official npm registry/i);
});

test('SDK doctor preserves newer stable declarations without an installed package or lockfile', () => {
  const dir = tempDir();
  for (const spec of ['3.10.0', '^3.10.0', '~3.10.0', '>=3.10.0', `>${PINS.SDK_ADAPTER_VERSION}`, 'v3.10.0']) {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/sdk': spec } }));
    const report = inspectSdkDependency(detectEnvironment(dir, {}));
    assert.equal(report.present, false, spec);
    assert.equal(report.ahead_unverified, true, spec);
    assert.equal(report.install_command, null, spec);
    assert.match(report.warning, /Preserve it.*official npm registry/i, spec);
  }
});

test('SDK doctor does not certify ambiguous or unsupported declarations as installed', () => {
  const dir = tempDir();
  const moduleDir = path.join(dir, 'node_modules', '@getmarrow', 'sdk');
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ name: '@getmarrow/sdk', version: PINS.SDK_ADAPTER_VERSION }));
  for (const spec of [`>=${PINS.SDK_ADAPTER_VERSION} <4.0.0`, '3.7.x', `${PINS.SDK_ADAPTER_VERSION} || 3.10.0`]) {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/sdk': spec } }));
    writeSdkLock(dir, spec);
    const report = inspectSdkDependency(detectEnvironment(dir, {}));
    assert.equal(report.present, false, spec);
    assert.equal(report.declaration_trusted, false, spec);
  }
});

test('SDK doctor does not recommend a downgrade for an unsupported newer range without a lockfile', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    dependencies: { '@getmarrow/sdk': '>=3.10.0 <4.0.0' },
  }));

  const report = inspectSdkDependency(detectEnvironment(dir, {}));
  assert.equal(report.present, false);
  assert.equal(report.declaration_trusted, false);
  assert.equal(report.install_command, null);
  assert.match(report.warning, /Preserve it.*official npm registry/i);
});

test('activate is the one-command write and server verification path', () => {
  const parsed = parseArgs(['activate']);
  assert.equal(parsed.activate, true);
  assert.equal(parsed.yes, true);
  assert.equal(parsed.selfTest, true);
});

test('activate rejects dry-run and disabled self-test modifiers in any order', () => {
  assert.throws(() => parseArgs(['activate', '--dry-run']), /cannot be combined with --dry-run/);
  assert.throws(() => parseArgs(['--dry-run', 'activate']), /cannot be combined with --dry-run/);
  assert.throws(() => parseArgs(['activate', '--no-self-test']), /cannot be combined with --no-self-test/);
  assert.throws(() => parseArgs(['--no-self-test', 'activate']), /cannot be combined with --no-self-test/);
});

test('parseArgs marks --key for process-list warning', () => {
  const opts = parseArgs(['--key', 'mrw_live_test']);
  assert.equal(opts.apiKey, 'mrw_live_test');
  assert.equal(opts.keyFromArg, true);
});

test('detectEnvironment finds Node, Claude, Codex, Cursor, and MCP targets', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{}');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{}');
  fs.mkdirSync(path.join(dir, '.cursor'), { recursive: true });

  const detected = detectEnvironment(dir, {});
  assert.equal(detected.node, true);
  assert.equal(detected.claudeCode, true);
  assert.equal(detected.codex, true);
  assert.equal(detected.cursor, true);
  assert.equal(detected.mcpConfig, true);
});

test('buildPlan chooses both mode for Node agent projects that use the SDK, and mcp otherwise', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  let plan = buildPlan(detectEnvironment(dir, {}), { mode: 'auto' });
  assert.equal(plan.mode, 'mcp');
  assert.equal(plan.writes.some((w) => w.path.endsWith('.marrow/passive-runtime.mjs')), false);
  assert.ok(plan.writes.some((w) => w.path.endsWith('AGENTS.md')), 'owner AGENTS.md content means Codex, which reads it');

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { '@getmarrow/sdk': '3.7.65' } }));
  plan = buildPlan(detectEnvironment(dir, {}), { mode: 'auto' });
  assert.equal(plan.mode, 'both');
  assert.ok(plan.writes.some((w) => w.path.endsWith('.marrow/passive-runtime.mjs')));
  assert.ok(plan.writes.some((w) => w.path.endsWith('AGENTS.md')));
});

test('generated passive instructions pin the supported MCP release', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  const detected = detectEnvironment(dir, {});
  const plan = buildPlan(detected, { mode: 'mcp' });
  const instructions = plan.writes.find((write) => write.path.endsWith('AGENTS.md'))?.block;

  assert.match(instructions, new RegExp(String.raw`npx -y --package=@getmarrow\/mcp@${PIN_RE} marrow-mcp setup`));
  assert.doesNotMatch(instructions, /@getmarrow\/mcp@latest/);
});

test('install dry-run does not write files', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const report = await install({
    cwd: dir,
    mode: 'sdk',
    yes: false,
    dryRun: true,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  });

  assert.equal(report.writeMode, 'dry-run');
  assert.equal(fs.existsSync(path.join(dir, '.marrow', 'passive-runtime.mjs')), false);
});

test('programmatic activation cannot attest to a dry-run or skipped self-test', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const base = {
    cwd: dir,
    mode: 'sdk',
    yes: true,
    activate: true,
    apiKey: 'test-api-key',
    baseUrl: 'https://api.example.test',
    agentId: 'agent-one',
  };

  await assert.rejects(install({ ...base, dryRun: true, selfTest: true }), /requires write mode/);
  await assert.rejects(install({ ...base, yes: false, dryRun: false, selfTest: true }), /requires write mode/);
  await assert.rejects(install({ ...base, yes: undefined, dryRun: false, selfTest: true }), /requires write mode/);
  await assert.rejects(install({ ...base, doctor: true, dryRun: false, selfTest: true }), /requires write mode/);
  await assert.rejects(install({ ...base, dryRun: false, selfTest: false }), /requires the server self-test/);
});

test('default activation fails before writing when MARROW_API_KEY is unavailable', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const options = { ...parseArgs([]), cwd: dir, apiKey: '' };

  await assert.rejects(install(options), /activation requires MARROW_API_KEY/);
  assert.equal(fs.existsSync(path.join(dir, '.marrow')), false);
});

test('applyPlan distinguishes files written now from configuration already present', () => {
  const dir = tempDir();
  const target = path.join(dir, 'existing.txt');
  fs.writeFileSync(target, 'same\n');
  const plan = { root: dir, writes: [{ type: 'file', path: target, label: 'Existing hook config', content: 'same\n' }] };
  const [change] = applyPlan(plan, { yes: true, dryRun: false, doctor: false });
  assert.equal(change.changed, false);
  assert.equal(change.applied, false);
  assert.equal(change.already_present, true);
});

function reversedKeyOrder(value) {
  if (Array.isArray(value)) return value.map(reversedKeyOrder);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reversedKeyOrder(value[key])]));
}

test('managed JSON that differs only in key order or formatting is present and never rewritten', () => {
  const root = tempDir();
  const home = tempDir();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Claude\n');
    for (const directory of ['.codex', '.cursor', '.windsurf', '.gemini']) {
      fs.mkdirSync(path.join(root, directory), { recursive: true });
    }
    fs.mkdirSync(path.join(home, '.grok'), { recursive: true, mode: 0o700 });
    const plan = buildPlan(detectEnvironment(root, { HOME: home }), { mode: 'mcp', agentId: 'semantic-json-fixture' });
    applyPlan(plan, { yes: true, dryRun: false, doctor: false });
    const jsonWrites = plan.writes.filter((write) => /json-transform$/.test(write.type));
    assert.deepEqual(jsonWrites.map((write) => write.label).sort(), [
      'Claude Code MCP passive hooks',
      'Codex native hooks',
      'Cursor MCP server config',
      'Cursor native hooks',
      'Gemini CLI native hooks',
      'Grok native hooks',
      'Project MCP server config',
      'Windsurf native hooks',
    ]);

    const resaved = new Map();
    for (const write of jsonWrites) {
      const text = JSON.stringify(reversedKeyOrder(JSON.parse(fs.readFileSync(write.path, 'utf8'))), null, '\t');
      fs.writeFileSync(write.path, text);
      resaved.set(write.path, text);
    }
    const claudeEntry = JSON.parse(resaved.get(plan.writes.find((write) => write.label === 'Claude Code MCP passive hooks').path))
      .hooks.PreToolUse[0];
    assert.deepEqual(Object.keys(claudeEntry), ['matcher', 'hooks']);

    for (const options of [{ doctor: true }, { yes: true, dryRun: false, doctor: false }]) {
      const changes = applyPlan(plan, options)
        .filter((change) => jsonWrites.some((write) => write.path === change.path));
      for (const change of changes) {
        assert.equal(change.changed, false, change.label);
        assert.equal(change.applied, false, change.label);
        assert.equal(change.already_present, true, change.label);
      }
    }
    for (const [filePath, text] of resaved) assert.equal(fs.readFileSync(filePath, 'utf8'), text);

    const claudePath = path.join(root, '.claude', 'settings.json');
    fs.writeFileSync(claudePath, resaved.get(claudePath).replaceAll(`@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION}`, '@getmarrow/mcp@3.9.95'));
    const stale = applyPlan(plan, { doctor: true }).find((change) => change.path === claudePath);
    assert.equal(stale.changed, true);
    assert.equal(stale.already_present, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a stale MCP pin hidden in an earlier duplicate JSON key is still repaired and doctor converges', () => {
  const root = tempDir();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    const detection = detectEnvironment(root, { HOME: root });
    const plan = buildPlan(detection, { mode: 'mcp', agentId: 'duplicate-key-fixture' });
    applyPlan(plan, { yes: true, dryRun: false, doctor: false });
    const mcpPath = path.join(root, '.mcp.json');
    const current = fs.readFileSync(mcpPath, 'utf8');
    const staleServers = { marrow: { command: 'npx', args: ['-y', '--package=@getmarrow/mcp@3.9.10', 'marrow-mcp'] } };
    const duplicated = current.replace('{', `{\n  "mcpServers": ${JSON.stringify(staleServers)},`);
    assert.deepEqual(JSON.parse(duplicated), JSON.parse(current));
    fs.writeFileSync(mcpPath, duplicated);
    assert.deepEqual(inspectMcpConfigurations(detection, { paths: [mcpPath] }).stale_versions, ['3.9.10']);

    const doctor = applyPlan(plan, { doctor: true }).find((change) => change.path === mcpPath);
    assert.equal(doctor.changed, true);
    assert.equal(doctor.already_present, false);
    const repaired = applyPlan(plan, { yes: true, dryRun: false, doctor: false }).find((change) => change.path === mcpPath);
    assert.equal(repaired.applied, true);
    assert.doesNotMatch(fs.readFileSync(mcpPath, 'utf8'), /@getmarrow\/mcp@3\.9\.10(?![0-9])/);
    assert.deepEqual(inspectMcpConfigurations(detection, { paths: [mcpPath] }).stale_versions, []);
    assert.equal(applyPlan(plan, { doctor: true }).find((change) => change.path === mcpPath).already_present, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor does not report Claude hooks missing after Claude Code re-saves settings with matcher first', async () => {
  const root = tempDir();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Claude\n');
    const options = {
      cwd: root,
      mode: 'mcp',
      selfTest: false,
      loopGuardSelfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'claude-resave-fixture',
      controller: false,
      processCommands: [],
      mcpRegistryMetadata: null,
    };
    await install({ ...options, yes: true, dryRun: false, doctor: false });
    const settingsPath = path.join(root, '.claude', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    for (const entries of Object.values(settings.hooks)) {
      entries.forEach((entry, index) => {
        entries[index] = entry.matcher === undefined ? entry : { matcher: entry.matcher, hooks: entry.hooks };
      });
    }
    const resaved = JSON.stringify({ autoMode: { enabled: true }, ...settings }, null, 2);
    fs.writeFileSync(settingsPath, resaved);

    const report = await install({ ...options, yes: false, dryRun: false, doctor: true });
    assert.equal(report.doctor.missingHooks.includes('Claude Code MCP passive hooks'), false);
    assert.deepEqual(report.activation.profile.observed_hooks.sort(), ['action_result', 'pre_action', 'prompt', 'session_end']);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), resaved);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('applyPlan rejects symlinked targets and cannot modify files outside the project', () => {
  const dir = tempDir();
  const outside = tempDir();
  const outsideFile = path.join(outside, 'owner-file.md');
  fs.writeFileSync(outsideFile, 'owner content\n');
  fs.symlinkSync(outsideFile, path.join(dir, 'AGENTS.md'));
  const plan = {
    root: dir,
    writes: [{ type: 'file', path: path.join(dir, 'AGENTS.md'), label: 'Agent instructions', content: 'changed\n' }],
  };

  assert.throws(
    () => applyPlan(plan, { yes: true, dryRun: false, doctor: false }),
    /unsafe managed target/i,
  );
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'owner content\n');
});

test('applyPlan rejects symlinked parent directories and lexical path escapes', () => {
  const dir = tempDir();
  const outside = tempDir();
  fs.symlinkSync(outside, path.join(dir, '.marrow'));
  const linkedPlan = {
    root: dir,
    writes: [{ type: 'file', path: path.join(dir, '.marrow', 'passive-runtime.mjs'), label: 'Runtime', content: 'safe\n' }],
  };
  const escapedPlan = {
    root: dir,
    writes: [{ type: 'file', path: path.join(dir, '..', 'escaped.txt'), label: 'Escape', content: 'unsafe\n' }],
  };

  assert.throws(
    () => applyPlan(linkedPlan, { yes: true, dryRun: false, doctor: false }),
    /unsafe path component/i,
  );
  assert.throws(
    () => applyPlan(escapedPlan, { yes: true, dryRun: false, doctor: false }),
    /outside project root/i,
  );
  assert.equal(fs.existsSync(path.join(outside, 'passive-runtime.mjs')), false);
});

test('install --yes writes passive runtime and instructions idempotently', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{}');

  const options = {
    cwd: dir,
    mode: 'both',
    yes: true,
    dryRun: false,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  };
  await install(options);
  await install(options);

  const runtime = fs.readFileSync(path.join(dir, '.marrow', 'passive-runtime.mjs'), 'utf8');
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));

  assert.match(runtime, /await import\('@getmarrow\/sdk'\)/);
  assert.match(runtime, /passive runtime skipped/);
  assert.doesNotMatch(runtime, /error\.message|String\(error\)|message =/);
  assert.match(runtime, /createPassiveRuntime/);
  assert.match(runtime, /useAgentRuntime/);
  assert.match(runtime, /useWorkflowGate/);
  assert.match(runtime, /requireOutcomeClosure/);
  assert.match(runtime, /captureModelUsage/);
  assert.match(runtime, /MARROW_PASSIVE_VALUE_REPORT !== 'false'/);
  assert.match(runtime, /MARROW_PASSIVE_TOKEN_USAGE !== 'false'/);
  const envExample = fs.readFileSync(path.join(dir, '.marrow', 'env.example'), 'utf8');
  assert.match(envExample, /MARROW_PASSIVE_TOKEN_USAGE=true/);
  assert.equal((agents.match(/marrow:passive-start/g) || []).length, 1);
  assert.match(agents, /passive token\/model usage proof enabled/);
  assert.ok(settings.hooks.PostToolUse);
  assert.ok(settings.hooks.UserPromptSubmit);
});

test('generated config never carries a derived agent id and the self-test reports the server-resolved one (F-C)', async () => {
  const dir = tempDir();
  const sdkDir = path.join(dir, 'node_modules', '@getmarrow', 'sdk');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({
    mcpServers: {
      marrow: {
        command: 'npx',
        args: ['-y', '--package=@getmarrow/mcp@3.9.79', 'marrow-mcp'],
        env: {
          MARROW_API_KEY: 'fixture-old-credential',
          MARROW_BASE_URL: '${MARROW_BASE_URL}',
          MARROW_FLEET_AGENT_ID: '${MARROW_FLEET_AGENT_ID}',
        },
      },
    },
  }));
  fs.mkdirSync(sdkDir, { recursive: true });
  fs.writeFileSync(path.join(sdkDir, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  fs.writeFileSync(path.join(sdkDir, 'index.js'), `export class MarrowClient {
  constructor(apiKey, options) { globalThis.__MARROW_INSTALL_IDENTITY_CAPTURE__ = { apiKey, options }; }
  createPassiveRuntime() { return { install() {} }; }
}
`);

  const installKey = 'fixture-install-credential';
  const originalFetch = global.fetch;
  const selfTestAgentIds = [];
  let report;
  global.fetch = async (url, request = {}) => {
    selfTestAgentIds.push(request.headers?.['x-marrow-agent-id']);
    const href = String(url);
    if (href.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'installer-identity-decision' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/status')) {
      return new Response(JSON.stringify({ data: {
        ok: true,
        enabled: true,
        health: 'healthy',
        identity: { agent_id: 'free-seat-fixture', bound_agent_ids: ['free-seat-fixture'] },
      } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/runtime')) {
      return new Response(JSON.stringify({ data: { ok: true, risk_gate: { allow: true } } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/first-value')) {
      return new Response(JSON.stringify({ data: { ok: true, active: true } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/commit')
      || href.includes('/v1/analytics/agent-performance')
      || href.includes('/v1/agent/value/proof')) {
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unexpected URL' }), { status: 404 });
  };
  try {
    report = await install({
      cwd: dir,
      mode: 'both',
      yes: true,
      repair: true,
      dryRun: false,
      selfTest: true,
      controller: false,
      apiKey: installKey,
      baseUrl: 'https://api.identity.example.test',
      agentId: '',
      processCommands: [],
      mcpConfigPaths: [],
    });
  } finally {
    global.fetch = originalFetch;
  }
  const mcpPath = path.join(dir, '.mcp.json');
  const runtimePath = path.join(dir, '.marrow', 'passive-runtime.mjs');
  const mcpRaw = fs.readFileSync(mcpPath, 'utf8');
  const runtimeRaw = fs.readFileSync(runtimePath, 'utf8');
  const mcp = JSON.parse(mcpRaw);
  const envExample = fs.readFileSync(path.join(dir, '.marrow', 'env.example'), 'utf8');

  // Nothing server-facing carries a locally derived <client>-<hash> id.
  assert.ok(selfTestAgentIds.length > 0);
  assert.equal(selfTestAgentIds.every((agentId) => agentId === undefined), true);
  assert.equal(report.activation.agent_id, 'free-seat-fixture');
  assert.equal(report.activation.agent_id_source, 'server_status_identity');
  assert.equal(Object.hasOwn(mcp.mcpServers.marrow.env, 'MARROW_FLEET_AGENT_ID'), false);
  assert.match(runtimeRaw, /const installedAgentId = "";/);
  assert.doesNotMatch(`${mcpRaw}\n${runtimeRaw}\n${envExample}`, /(?:custom|codex|claude-code|hermes)-[a-f0-9]{12}/);
  assert.equal(mcp.mcpServers.marrow.env.MARROW_BASE_URL, 'https://api.identity.example.test');
  assert.equal('MARROW_API_KEY' in mcp.mcpServers.marrow.env, false);
  assert.doesNotMatch(mcpRaw, /MARROW_API_KEY|\$\{MARROW_(?:API_KEY|BASE_URL|FLEET_AGENT_ID)\}/);
  assert.doesNotMatch(`${mcpRaw}\n${runtimeRaw}`, new RegExp(installKey));
  assert.doesNotMatch(`${mcpRaw}\n${runtimeRaw}`, /fixture-old-credential/);

  const previous = {
    MARROW_API_KEY: process.env.MARROW_API_KEY,
    MARROW_BASE_URL: process.env.MARROW_BASE_URL,
    MARROW_FLEET_AGENT_ID: process.env.MARROW_FLEET_AGENT_ID,
    MARROW_AGENT_ID: process.env.MARROW_AGENT_ID,
  };
  try {
    process.env.MARROW_API_KEY = 'fixture-runtime-credential';
    process.env.MARROW_BASE_URL = 'https://wrong-runtime.example.test';
    const runRuntime = async (caseName) => {
      delete globalThis.__MARROW_PASSIVE_RUNTIME__;
      delete globalThis.__MARROW_INSTALL_IDENTITY_CAPTURE__;
      await import(`${pathToFileURL(runtimePath).href}?case=${caseName}-${Date.now()}`);
      return globalThis.__MARROW_INSTALL_IDENTITY_CAPTURE__.options;
    };

    process.env.MARROW_FLEET_AGENT_ID = 'codex-bob-current';
    process.env.MARROW_AGENT_ID = 'codex-bob-agent-current';
    const fleetIdentity = await runRuntime('fleet-identity');
    assert.equal(fleetIdentity.agentId, 'codex-bob-current');
    assert.equal(fleetIdentity.baseUrl, 'https://api.identity.example.test');

    delete process.env.MARROW_FLEET_AGENT_ID;
    const agentIdentity = await runRuntime('agent-identity');
    assert.equal(agentIdentity.agentId, 'codex-bob-agent-current');

    delete process.env.MARROW_AGENT_ID;
    const serverIdentity = await runRuntime('server-identity');
    assert.equal(serverIdentity.agentId, undefined);
  } finally {
    delete globalThis.__MARROW_PASSIVE_RUNTIME__;
    delete globalThis.__MARROW_INSTALL_IDENTITY_CAPTURE__;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('explicit installer identity wins and repair remains byte-idempotent', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  const explicitAgentId = 'customer-approved-agent';
  const options = () => ({
    cwd: dir,
    mode: 'both',
    yes: true,
    repair: true,
    dryRun: false,
    selfTest: false,
    controller: false,
    apiKey: 'fixture-explicit-credential',
    baseUrl: 'https://api.explicit.example.test',
    agentId: explicitAgentId,
    processCommands: [],
    mcpConfigPaths: [],
  });

  const first = await install(options());
  const mcpPath = path.join(dir, '.mcp.json');
  const runtimePath = path.join(dir, '.marrow', 'passive-runtime.mjs');
  const firstMcp = fs.readFileSync(mcpPath, 'utf8');
  const firstRuntime = fs.readFileSync(runtimePath, 'utf8');
  const second = await install(options());

  assert.equal(first.activation.agent_id, explicitAgentId);
  assert.equal(second.activation.agent_id, explicitAgentId);
  assert.equal(JSON.parse(firstMcp).mcpServers.marrow.env.MARROW_FLEET_AGENT_ID, explicitAgentId);
  assert.match(firstRuntime, /const installedAgentId = "customer-approved-agent";/);
  assert.equal(fs.readFileSync(mcpPath, 'utf8'), firstMcp);
  assert.equal(fs.readFileSync(runtimePath, 'utf8'), firstRuntime);
  assert.equal(second.changes.some((change) => change.applied), false);
  assert.equal(second.changes.every((change) => change.already_present), true);
  assert.doesNotMatch(`${firstMcp}\n${firstRuntime}`, /fixture-explicit-credential/);
  assert.doesNotMatch(firstMcp, /MARROW_API_KEY|\$\{MARROW_API_KEY\}/);
});



test('generated passive runtime warning redacts SDK initialization errors', async () => {
  const dir = tempDir();
  const moduleDir = path.join(dir, 'node_modules', '@getmarrow', 'sdk');
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  fs.writeFileSync(path.join(moduleDir, 'index.js'), `export class MarrowClient {\n  constructor(apiKey, options) {\n    throw new Error('leaked ' + apiKey + ' ' + options.baseUrl + ' ' + options.agentId + ' ' + options.sessionId);\n  }\n}\n`);
  fs.mkdirSync(path.join(dir, '.marrow'), { recursive: true });
  const runtimePath = path.join(dir, '.marrow', 'passive-runtime.mjs');
  fs.writeFileSync(runtimePath, passiveRuntimeSource());

  const previous = {
    HOME: process.env.HOME,
    MARROW_API_KEY: process.env.MARROW_API_KEY,
    MARROW_BASE_URL: process.env.MARROW_BASE_URL,
    MARROW_AGENT_ID: process.env.MARROW_AGENT_ID,
    MARROW_SESSION_ID: process.env.MARROW_SESSION_ID,
  };
  const originalWarn = console.warn;
  const warnings = [];
  try {
    process.env.HOME = dir;
    process.env.MARROW_API_KEY = 'mrw_live_should_not_print';
    process.env.MARROW_BASE_URL = 'https://secret.example.test';
    process.env.MARROW_AGENT_ID = 'agent-secret-value';
    process.env.MARROW_SESSION_ID = 'session-secret-value';
    delete globalThis.__MARROW_PASSIVE_RUNTIME__;
    console.warn = (...args) => warnings.push(args.join(' '));

    await import(`${pathToFileURL(runtimePath).href}?case=redaction-${Date.now()}`);
  } finally {
    console.warn = originalWarn;
    delete globalThis.__MARROW_PASSIVE_RUNTIME__;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const stderr = warnings.join('\n');
  assert.match(stderr, /passive runtime skipped/);
  assert.doesNotMatch(stderr, /mrw_live_should_not_print/);
  assert.doesNotMatch(stderr, /secret\.example\.test/);
  assert.doesNotMatch(stderr, /agent-secret-value/);
  assert.doesNotMatch(stderr, /session-secret-value/);
});

test('install reports missing SDK dependency for passive runtime projects', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: {} }));

  const report = await install({
    cwd: dir,
    mode: 'sdk',
    yes: false,
    dryRun: true,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  });

  assert.equal(report.sdkDependency.required, true);
  assert.equal(report.sdkDependency.present, false);
  assert.equal(report.sdkDependency.install_command, `npm install @getmarrow/sdk@${PINS.SDK_ADAPTER_VERSION}`);
  assert.deepEqual(report.adapterProvenance, ADAPTER_PROVENANCE);

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/sdk': '^3.7.27' } }));
  const moduleDir = path.join(dir, 'node_modules', '@getmarrow', 'sdk');
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ name: '@getmarrow/sdk', version: '0.0.1' }));
  let detected = detectEnvironment(dir, {});
  let sdk = inspectSdkDependency(detected);
  assert.equal(sdk.present, false);
  assert.equal(sdk.installed_version, '0.0.1');
  fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ name: '@getmarrow/sdk', version: PINS.SDK_ADAPTER_VERSION }));
  writeSdkLock(dir, '^3.7.27');
  detected = detectEnvironment(dir, {});
  sdk = inspectSdkDependency(detected);
  assert.equal(sdk.present, true);
  assert.equal(sdk.lock_verified, true);
  assert.equal(sdk.installed_version, PINS.SDK_ADAPTER_VERSION);
  assert.equal(sdk.install_command, null);
});

test('the public installer never reads, reports or writes npm publishing tokens (N-2)', async () => {
  const installer = require('../src/installer');
  assert.equal(Object.hasOwn(installer, 'inspectNpmTokenConfig'), false);
  const source = fs.readdirSync(path.join(__dirname, '..', 'src'))
    .map((name) => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8'))
    .join('\n');
  assert.doesNotMatch(source, /NPM_TOKEN|npm-getmarrow-token|_authToken|\.npmrc/);
  assert.doesNotMatch(source, /credentials['"],\s*['"]marrow-mcp\.env|gateway\.systemd\.env/);

  const dir = tempDir();
  const home = tempDir();
  fs.mkdirSync(path.join(home, '.openclaw', 'credentials'), { recursive: true });
  fs.writeFileSync(path.join(home, '.openclaw', '.env'), 'NPM_TOKEN=npm_fixture_source_value\n');
  fs.writeFileSync(path.join(home, '.openclaw', 'credentials', 'npm-getmarrow-token.txt'), 'npm_fixture_file_value\n');
  const npmrc = 'prefix=/tmp/npm\n//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n';
  fs.writeFileSync(path.join(home, '.npmrc'), npmrc, { mode: 0o600 });
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    for (const options of [
      { doctor: true, dryRun: true, yes: false, repair: false },
      { doctor: false, dryRun: false, yes: true, repair: true, update: true },
    ]) {
      const report = await install({
        cwd: dir,
        home,
        mode: 'md',
        ...options,
        selfTest: false,
        controller: false,
        apiKey: 'mrw_test_key',
        baseUrl: 'https://api.getmarrow.ai',
        agentId: '',
        processCommands: [],
        mcpConfigPaths: [],
      });
      const text = JSON.stringify(report);
      assert.equal(Object.hasOwn(report, 'configDiagnostics'), false);
      assert.equal(Object.hasOwn(report, 'configRepairs'), false);
      assert.doesNotMatch(text, /npm_fixture|npm_token|npmrc/i);
      assert.equal(fs.readFileSync(path.join(home, '.npmrc'), 'utf8'), npmrc);
      assert.equal(fs.existsSync(path.join(home, '.npmrc.marrow-backup')), false);
    }
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('repair dry-run remains dry-run and does not write files', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');

  const report = await install({
    cwd: dir,
    mode: 'sdk',
    yes: true,
    repair: true,
    dryRun: true,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  });

  assert.equal(report.writeMode, 'dry-run');
  assert.equal(fs.existsSync(path.join(dir, '.marrow', 'passive-runtime.mjs')), false);
});

test('programmatic repair requires explicit write authorization', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');

  await assert.rejects(install({
    cwd: dir,
    mode: 'sdk',
    yes: false,
    repair: true,
    dryRun: false,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  }), /repair requires explicit write authorization/);

  assert.equal(fs.existsSync(path.join(dir, '.marrow', 'passive-runtime.mjs')), false);
});

test('doctor mode never writes files and reports missing env/hooks', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');

  const report = await install({
    cwd: dir,
    mode: 'both',
    yes: true,
    dryRun: false,
    doctor: true,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  });

  assert.equal(report.writeMode, 'doctor');
  assert.equal(fs.existsSync(path.join(dir, '.marrow', 'passive-runtime.mjs')), false);
  assert.deepEqual(report.doctor.missingEnv, ['MARROW_API_KEY']);
  assert.ok(report.doctor.missingHooks.length > 0);
  assert.equal(report.doctor.healthCommand, 'npx -y --package=@getmarrow/mcp@latest marrow-mcp ping');
});

test('repair mode writes config and reports self-test remediation state', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');

  const report = await install({
    cwd: dir,
    mode: 'both',
    yes: true,
    repair: true,
    dryRun: false,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  });

  assert.equal(report.writeMode, 'repair');
  assert.equal(fs.existsSync(path.join(dir, '.marrow', 'passive-runtime.mjs')), true);
  assert.equal(report.remediation.attempted, true);
  assert.equal(report.remediation.fixedConfig, true);

  let output = '';
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    output += String(chunk);
    return true;
  };
  try {
    printReport(report);
  } finally {
    process.stdout.write = originalWrite;
  }
  assert.match(output, /- wrote: SDK passive runtime preload/);
  assert.doesNotMatch(output, /would write/);
  assert.match(output, /configured tool profile: unset/);
  assert.match(output, /effective tool profile: primary/);
  assert.match(output, /expected visible tools: 17/);
  assert.match(output, /actual visible tools: unavailable until process reload/);
  assert.match(output, /visible tool names: unavailable until process reload/);
  assert.match(output, /backend-projected tools in your plan: unavailable.*non-authorizing/);
});

test('doctor reports likely env files when MARROW_API_KEY is not loaded', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');
  fs.mkdirSync(path.join(dir, '.marrow'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.marrow', 'env'), 'MARROW_API_KEY=mrw_live_placeholder\n');

  const report = await install({
    cwd: dir,
    mode: 'md',
    yes: false,
    dryRun: true,
    selfTest: true,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
    processCommands: [],
    mcpConfigPaths: [],
  });

  assert.equal(report.selfTest.skipped, true);
  assert.match(report.selfTest.exact_fix, /getmarrow\.ai\/signup.*install@latest activate$/);
  assert.doesNotMatch(report.selfTest.exact_fix, /--repair|mrw_live/);
  assert.ok(report.doctor.envHints.some((hint) => hint.endsWith(path.join('.marrow', 'env'))));
  assert.match(report.doctor.recommendedFix, /trusted secret storage/);
  assert.doesNotMatch(report.doctor.recommendedFix, /set -a;\s*\./);
});

test('install auto mode does not create Claude settings when Claude is not detected', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n');

  await install({
    cwd: dir,
    mode: 'both',
    yes: true,
    dryRun: false,
    selfTest: false,
    apiKey: '',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: '',
  });

  assert.equal(fs.existsSync(path.join(dir, '.claude', 'settings.json')), false);
  assert.equal(fs.existsSync(path.join(dir, '.mcp.json')), true);
});

test('self-test returns first five-minute value signal and proof', async () => {
  const originalFetch = global.fetch;
  let requestHeaders;
  global.fetch = async (url, request = {}) => {
    requestHeaders = request.headers || requestHeaders;
    const href = String(url);
    if (href.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'dec_install_value' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/commit')) {
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/status')) {
      return new Response(JSON.stringify({ data: {
        ok: true,
        enabled: true,
        health: 'healthy',
        mcp_tool_profile: {
          configured_profile: 'unset',
          effective_profile: 'primary',
          visible_tool_count: 17,
          visible_tool_names: [...PRIMARY_TOOL_NAMES],
          local_visibility_grants_entitlement: false,
          backend_entitlement_projection: {
            evidence_state: 'unavailable',
            source: 'backend_projection_not_provided',
            authorizes_calls: false,
            primary_tool_availability: null,
          },
        },
        capture_coverage: { decisions: true, tools: 'detected', commands: 'detected', deploys: 'unknown', publishes: 'unknown' },
        auto_outcome_closure: { state: 'active' },
        client_update: {
          installed_version: '0.1.43',
          latest_version: '0.1.43',
          version_status: 'behind',
          update_available: true,
          notification_state: 'recommended',
          update_command: 'npx @getmarrow/install@latest --repair',
          verification_command: 'npx @getmarrow/install@latest doctor',
        },
      } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/context')) {
      return new Response(JSON.stringify({ data: {
        primary_tool_availability: primaryAvailability('available'),
      } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/runtime')) {
      return new Response(JSON.stringify({ data: {
        ok: true,
        exact_next_action: 'Use the safe deploy playbook before continuing.',
        before_you_act: 'Before continuing, reuse the safe deploy lesson.',
      } }), { status: 200 });
    }
    if (href.includes('/v1/analytics/agent-performance')) {
      return new Response(JSON.stringify({ data: {
        avoided_mistakes: 1,
        reused_winning_decisions: 2,
        prevented_bad_actions: 1,
        token_time_saved_estimate: { estimated_tokens_saved: 6600, estimated_minutes_saved: 46 },
        agent_reliability_score: 0.91,
      } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/first-value')) {
      return new Response(JSON.stringify({ data: {
        ok: true,
        active: true,
        headline: 'Your agent is no longer starting from zero.',
        first_value: {
          proof: ['Captured this setup decision', 'Closed the outcome successfully', 'Runtime gate is active'],
          first_lesson: 'Before continuing, reuse the safe deploy lesson.',
          try_this_now: 'Ask your agent: "I am about to deploy to production. What should I check first?"',
          expected_response: 'Marrow should answer with a risk gate, required proof, and matching fleet lessons before the agent acts.',
        },
        history_signal: { summary: 'Marrow found 1 avoided mistake signal.' },
        capture: { surfaces: ['decisions', 'outcomes:active', 'risk-gate'] },
        value_proof: { avoided_mistakes: 1, reused_winning_decisions: 2, prevented_bad_actions: 1, estimated_tokens_saved: 6600 },
        next_action: { reason: 'Use this one-call runtime check before risky actions.' },
      } }), { status: 200 });
    }
    if (href.includes('/v1/agent/value/proof')) {
      return new Response(JSON.stringify({ data: {
        summary: 'Marrow has 12 recorded outcomes in the selected period with 92% success rate.',
        model_usage: {
          enabled: true,
          capture_default: 'on_when_sdk_mcp_or_installer_hooks_available',
          observed: {
            model_calls: 3,
            agents_seen: 1,
            workflows_seen: 1,
            tokens: { input: 1200, output: 500, cached: 300, total: 2000 },
            cost_usd: 0.02,
            avg_latency_ms: 820,
          },
          savings: {
            estimated_tokens_saved: 700,
            estimated_cost_saved_usd: 0.01,
            estimated_minutes_saved: 2,
            confidence: 'medium',
            method: 'explicit_measurements',
          },
          trend: {
            period_days: 30,
            recent_tokens_per_call: 500,
            previous_tokens_per_call: 700,
            reduction_pct: 28.6,
            direction: 'improving',
          },
          top_models: [{ provider: 'openai', model: 'codex-5.5', calls: 3, tokens: 2000 }],
          proof_line: 'Marrow observed 3 model calls and estimates 700 tokens saved in 30 days.',
          exact_next_action: 'Show this token_value_signal after work completes and include it in owner reports.',
        },
      } }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
  };

  try {
    const result = await runSelfTest({
      selfTest: true,
      apiKey: 'mrw_test_key',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'installer-test',
    });
    assert.equal(requestHeaders['x-marrow-package'], '@getmarrow/install');
    assert.equal(requestHeaders['x-marrow-package-version'], '0.1.90');
    assert.equal(requestHeaders['x-marrow-install-version'], '0.1.90');
    assert.equal(requestHeaders['x-marrow-sdk-version'], PINS.SDK_ADAPTER_VERSION);
    assert.equal(requestHeaders['x-marrow-mcp-version'], PINS.MCP_ADAPTER_VERSION);
    assert.equal(result.mcp_tool_profile.configured_profile, 'unset');
    assert.equal(result.mcp_tool_profile.effective_profile, 'primary');
    assert.equal(result.mcp_tool_profile.expected_visible_count, 17);
    assert.equal(result.mcp_tool_profile.visible_tool_count, 17);
    assert.equal(result.mcp_tool_profile.visibility_live, true);
    assert.equal(result.mcp_tool_profile.backend_entitlement_projection.evidence_state, 'available');
    assert.equal(result.mcp_tool_profile.backend_entitlement_projection.authorizes_calls, false);
    assert.equal(result.mcp_tool_profile.backend_entitlement_projection.primary_tool_availability.counts.entitled, 15);
    assert.equal(result.mcp_tool_profile.backend_entitlement_projection.primary_tool_availability.counts.upgrade_required, 2);
    assert.equal(result.first_value_signal.active, true);
    assert.match(result.first_value_signal.headline, /Marrow active/);
    assert.ok(result.first_value_signal.captured.includes('decisions'));
    assert.ok(result.first_value_signal.captured.includes('outcomes:active'));
    assert.match(result.first_value_signal.first_lesson, /safe deploy lesson/);
    assert.match(result.install_value_moment.headline, /starting from zero/);
    assert.match(result.install_value_moment.try_this_now, /deploy to production/);
    assert.match(result.install_value_moment.fleet_signal, /avoided mistake/);
    assert.equal(result.first_value.headline, 'Your agent is no longer starting from zero.');
    assert.ok(result.first_value_signal.value_proof.some((line) => line.includes('avoided mistake')));
    assert.ok(result.first_value_signal.value_proof.some((line) => line.includes('observed 3 model call')));
    assert.ok(result.first_value_signal.value_proof.some((line) => line.includes('explicit_measurements')));
    assert.equal(result.first_value_signal.value_proof.some((line) => line.includes('6600')), false);
    assert.equal(result.first_value_signal.value_proof.some((line) => line.includes('measured model tokens')), false);
    assert.equal(result.performance_proof.estimated_tokens_saved, 700);
    assert.equal(result.performance_proof.token_savings_available, true);
    assert.equal(result.performance_proof.token_savings_source, 'agent_model_usage_events');
    assert.equal(result.performance_proof.token_savings_method, 'explicit_measurements');
    assert.equal(result.token_value_proof.observed.model_calls, 3);
    assert.equal(result.token_value_proof.observed.tokens.total, 2000);
    assert.equal(result.token_value_proof.savings.estimated_tokens_saved, 700);
    assert.equal(result.client_update.update_available, true);
    assert.equal(result.client_update.verification_command, 'npx @getmarrow/install@latest doctor');
    assert.ok(result.install_value_moment.proof.some((line) => line.includes('model calls')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('activation requires a receipt bound to the exact decision, agent, and successful outcome', async () => {
  const originalFetch = global.fetch;
  let receipt = null;
  let activationProfileEvent = null;
  let telemetryStatus = 200;
  let telemetryResponse = { accepted: true };
  let runtimePayload = { ok: true, risk_gate: { allow: true } };
  let runtimeRequestBody = null;
  global.fetch = async (url, request = {}) => {
    const href = String(url);
    if (href.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'decision-activation' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/commit')) {
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/status')) {
      return new Response(JSON.stringify({ data: { ok: true, enabled: true, health: 'healthy' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/runtime')) {
      runtimeRequestBody = JSON.parse(request.body);
      return new Response(JSON.stringify({ data: runtimePayload }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/first-value')) {
      return new Response(JSON.stringify({ data: { ok: true, active: true, activation_receipt: receipt } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/integrations/events')) {
      activationProfileEvent = JSON.parse(request.body);
      if (telemetryStatus !== 200) {
        return new Response(JSON.stringify({ error: 'telemetry unavailable' }), { status: telemetryStatus });
      }
      return new Response(JSON.stringify({ data: telemetryResponse }), { status: 200 });
    }
    if (href.includes('/v1/analytics/agent-performance') || href.includes('/v1/agent/value/proof')) {
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
  };

  const options = {
    selfTest: true,
    apiKey: 'test-api-key',
    baseUrl: 'https://api.example.test',
    agentId: 'agent-one',
    client: 'codex',
    activation: {
      harness: 'codex',
      install_surface: 'both',
      mode: 'passive',
      hooks_installed: ['passive runtime'],
      capture_verified: false,
      configuration_complete: true,
      evidence_authority: 'client_self_reported',
      coverage_verified: false,
      complete: false,
      adapter_version: '0.1.43',
      capability_level: 'governed_wrapper',
      config_fingerprint: 'fixture-config-fingerprint',
      expected_hooks: ['pre_action', 'action_result', 'outcome_closure'],
    },
  };

  try {
    await assert.rejects(runSelfTest(options), /activation receipt did not verify/);
    receipt = {
      id: 'activation-receipt-one',
      decision_id: 'wrong-decision',
      agent_id: 'agent-one',
      outcome_success: true,
      outcome_recorded_at: '2026-07-23T00:00:00.000Z',
      server_confirmed: true,
      capture_verified: true,
      intervention_verified: true,
      closure_verified: true,
    };
    await assert.rejects(runSelfTest(options), /activation receipt did not verify/);
    receipt.decision_id = 'decision-activation';
    receipt.agent_id = 'foreign-agent';
    await assert.rejects(runSelfTest(options), /activation receipt did not verify/);
    receipt.agent_id = 'agent-one';
    receipt.outcome_success = false;
    await assert.rejects(runSelfTest(options), /activation receipt did not verify/);
    receipt.outcome_success = true;
    receipt.outcome_recorded_at = '';
    await assert.rejects(runSelfTest(options), /activation receipt did not verify/);
    receipt.outcome_recorded_at = 'not-a-timestamp';
    await assert.rejects(runSelfTest(options), /activation receipt did not verify/);
    receipt.outcome_recorded_at = '2026-07-23T00:00:00.000Z';
    await assert.rejects(runSelfTest(options), /not acknowledged as authenticated client_self_reported/);
    telemetryResponse = {
      accepted: true,
      evidence_authority: 'client_self_reported',
      certified_coverage: true,
      activation_coverage: {
        profile_receipt: {
          config_fingerprint_verified: true,
          expected_hooks_verified: true,
        },
      },
    };
    const forgedResult = await runSelfTest(options);
    assert.equal(runtimeRequestBody.response_mode, 'expanded');
    assert.equal(forgedResult.activation_verified, true);
    assert.equal(forgedResult.coverage_verified, false);
    assert.equal(forgedResult.activation_coverage, null);
    assert.equal(forgedResult.activation_profile_receipt.certified_coverage, false);
    assert.equal('activation_coverage' in forgedResult.activation_profile_receipt, false);
    telemetryResponse.certified_coverage = false;
    const result = await runSelfTest(options);
    assert.equal(result.activation_verified, true);
    assert.equal(result.activation_scope, 'server_self_test_only');
    assert.equal(result.coverage_verified, false);
    assert.equal(result.passive_live, false);
    assert.equal(result.reload_required, true);
    assert.match(result.activation_next_action, /restart.*doctor --self-test/i);
    assert.equal(result.activation_receipt.decision_id, 'decision-activation');
    assert.deepEqual(result.activation_profile_receipt, {
      accepted: true,
      evidence_authority: 'client_self_reported',
      certified_coverage: false,
    });
    assert.equal(result.activation_coverage, null);
    assert.equal('activation_coverage' in result.activation_profile_receipt, false);
    assert.equal(activationProfileEvent.event_type, 'activation_profile_registered');
    assert.equal(activationProfileEvent.agent_id, 'agent-one');
    assert.equal(activationProfileEvent.config_fingerprint, 'fixture-config-fingerprint');
    assert.equal('observed_hook' in activationProfileEvent, false);
    assert.equal('observed_hooks' in activationProfileEvent, false);
    assert.equal('capture_verified' in activationProfileEvent, false);
    assert.equal('coverage_verified' in activationProfileEvent, false);
    assert.equal('configuration_complete' in activationProfileEvent, false);
    assert.equal('certified_coverage' in activationProfileEvent, false);
    assert.equal('profile_receipt' in activationProfileEvent, false);
    assert.equal('outcome_state' in activationProfileEvent, false);
    assert.equal('success' in activationProfileEvent, false);
    assert.equal('correlation_id' in activationProfileEvent, false);
    assert.equal('intervention_disposition' in activationProfileEvent, false);
    assert.equal('action_changed' in activationProfileEvent, false);
    runtimePayload = { ok: true };
    await assert.rejects(runSelfTest(options), /runtime_gate_verified/);
    runtimePayload = { ok: true, risk_gate: { allow: true } };
    telemetryStatus = 503;
    await assert.rejects(runSelfTest(options), /activation telemetry delivery failed/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('activation rejects an ambiguous empty runtime payload', async () => {
  const originalFetch = global.fetch;
  let firstValueCalled = false;
  global.fetch = async (url) => {
    const href = String(url);
    if (href.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'decision-runtime-empty' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/commit') || href.endsWith('/v1/agent/status')) {
      return new Response(JSON.stringify({ data: { ok: true, enabled: true } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/runtime')) {
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/first-value')) {
      firstValueCalled = true;
      return new Response(JSON.stringify({ data: { active: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  };

  try {
    await assert.rejects(runSelfTest({
      selfTest: true,
      apiKey: 'test-api-key',
      baseUrl: 'https://api.example.test',
      agentId: 'agent-one',
      activation: { harness: 'codex', capture_verified: true },
    }), /activation receipt did not verify/);
    assert.equal(firstValueCalled, true);
  } finally {
    global.fetch = originalFetch;
  }
});

test('activation fails before confirmation when runtime verification is unavailable', async () => {
  const originalFetch = global.fetch;
  let firstValueCalled = false;
  global.fetch = async (url) => {
    const href = String(url);
    if (href.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'decision-runtime-fail' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/commit') || href.endsWith('/v1/agent/status')) {
      return new Response(JSON.stringify({ data: { ok: true, enabled: true } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/runtime')) {
      return new Response(JSON.stringify({ error: 'runtime unavailable' }), { status: 503 });
    }
    if (href.endsWith('/v1/agent/first-value')) firstValueCalled = true;
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  };

  try {
    await assert.rejects(runSelfTest({
      selfTest: true,
      apiKey: 'test-api-key',
      baseUrl: 'https://api.example.test',
      agentId: 'agent-one',
      activation: { harness: 'codex', capture_verified: true },
    }), /runtime unavailable/);
    assert.equal(firstValueCalled, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('activation endpoint failure rejects install instead of returning a false success report', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ error: 'activation service unavailable' }), { status: 503 });
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');

  try {
    await assert.rejects(install({
      cwd: dir,
      mode: 'sdk',
      yes: true,
      activate: true,
      dryRun: false,
      selfTest: true,
      apiKey: 'test-api-key',
      baseUrl: 'https://api.example.test',
      agentId: 'agent-one',
      selfTestRetryDelayMs: 0,
    }), /Marrow activation failed: self-test did not return decision_id after 3 attempts \(last: HTTP 503: activation service unavailable\)/);
  } finally {
    global.fetch = originalFetch;
  }
});

function selfTestWriteHarness(thinkResponses, commitResponses = [() => ({ status: 200, body: { data: { ok: true } } })]) {
  const calls = { think: [], commit: [] };
  const fetchStub = async (url, request = {}) => {
    const href = String(url);
    const key = request.headers?.['idempotency-key'];
    if (href.endsWith('/v1/agent/think')) {
      const next = thinkResponses[Math.min(calls.think.length, thinkResponses.length - 1)];
      calls.think.push({ key, body: request.body });
      const { status, body } = next(key);
      return new Response(JSON.stringify(body), { status });
    }
    if (href.endsWith('/v1/agent/commit')) {
      const next = commitResponses[Math.min(calls.commit.length, commitResponses.length - 1)];
      calls.commit.push({ key, body: JSON.parse(request.body) });
      const { status, body } = next(key);
      return new Response(JSON.stringify(body), { status });
    }
    return new Response(JSON.stringify({ error: 'stop-after-commit' }), { status: 400 });
  };
  const run = () => runSelfTest({
    selfTest: true,
    apiKey: 'mrw_test_key',
    baseUrl: 'https://api.getmarrow.ai',
    agentId: 'installer-test',
    selfTestRetryDelayMs: 0,
  });
  return { calls, fetchStub, run };
}

async function withFetch(stub, fn) {
  const originalFetch = global.fetch;
  global.fetch = stub;
  try {
    await fn();
  } finally {
    global.fetch = originalFetch;
  }
}

test('self-test retries a transient think 503 with the same idempotency key', async () => {
  const harness = selfTestWriteHarness([
    () => ({ status: 503, body: { error: 'Authentication store timed out; retry once.', code: 'AUTH_STORE_TIMEOUT' } }),
    () => ({ status: 200, body: { data: { decision_id: 'dec-after-503' } } }),
  ]);
  await withFetch(harness.fetchStub, async () => {
    await assert.rejects(harness.run(), /stop-after-commit/);
  });
  assert.equal(harness.calls.think.length, 2);
  assert.match(harness.calls.think[0].key, /^install-self-test:[0-9a-f-]{36}:think$/);
  assert.equal(harness.calls.think[1].key, harness.calls.think[0].key);
  assert.equal(harness.calls.think[1].body, harness.calls.think[0].body);
  assert.equal(harness.calls.commit.length, 1);
  assert.equal(harness.calls.commit[0].body.decision_id, 'dec-after-503');
  assert.match(harness.calls.commit[0].key, /^install-self-test:[0-9a-f-]{36}:commit$/);
});

test('self-test follows a pending think acknowledgement until the decision exists', async () => {
  const harness = selfTestWriteHarness([
    (key) => ({ status: 202, body: { data: {
      retryable: true, committed: false, idempotency_key: key, phase: 'think_pending',
      decision_state: 'pending', retry_after_ms: 1000,
    } } }),
    () => ({ status: 200, body: { data: { decision_id: 'dec-after-pending' } } }),
  ]);
  await withFetch(harness.fetchStub, async () => {
    await assert.rejects(harness.run(), /stop-after-commit/);
  });
  assert.equal(harness.calls.think.length, 2);
  assert.equal(harness.calls.commit[0].body.decision_id, 'dec-after-pending');
});

function createdPendingThink(key, overrides = {}) {
  return { status: 202, body: { data: {
    retryable: true, committed: false, idempotency_key: key, decision_id: 'dec-created',
    decision_state: 'created', reconciliation_state: 'runtime_continuation_persistence_pending',
    safe_to_continue: false, ...overrides,
  } } };
}

test('self-test keeps reconciling a created pending think and commits only the confirmed decision id', async () => {
  const harness = selfTestWriteHarness([
    (key) => createdPendingThink(key),
    () => ({ status: 200, body: { data: { decision_id: 'dec-created' } } }),
  ]);
  await withFetch(harness.fetchStub, async () => {
    await assert.rejects(harness.run(), /stop-after-commit/);
  });
  assert.equal(harness.calls.think.length, 2);
  assert.equal(harness.calls.think[1].key, harness.calls.think[0].key);
  assert.equal(harness.calls.commit.length, 1);
  assert.equal(harness.calls.commit[0].body.decision_id, 'dec-created');
});

test('self-test never commits a pending decision id or a mismatched reconciliation', async () => {
  const neverConfirmed = selfTestWriteHarness([(key) => createdPendingThink(key)]);
  await withFetch(neverConfirmed.fetchStub, async () => {
    await assert.rejects(neverConfirmed.run(), /self-test did not return decision_id after 3 attempts \(last: pending\)/);
  });
  assert.equal(neverConfirmed.calls.think.length, 3);
  assert.equal(neverConfirmed.calls.commit.length, 0);

  const changedId = selfTestWriteHarness([
    (key) => createdPendingThink(key),
    () => ({ status: 200, body: { data: { decision_id: 'dec-other' } } }),
  ]);
  await withFetch(changedId.fetchStub, async () => {
    await assert.rejects(changedId.run(), /different decision id than its pending acknowledgement/);
  });
  assert.equal(changedId.calls.think.length, 2);
  assert.equal(changedId.calls.commit.length, 0);

  for (const response of [
    () => createdPendingThink('install-self-test:someone-else:think'),
    () => ({ status: 200, body: { data: { decision_id: 'dec-created', idempotency_key: 'install-self-test:someone-else:think' } } }),
  ]) {
    const wrongEcho = selfTestWriteHarness([response]);
    await withFetch(wrongEcho.fetchStub, async () => {
      await assert.rejects(wrongEcho.run(), /self-test write returned a different idempotency key/);
    });
    assert.equal(wrongEcho.calls.think.length, 1);
    assert.equal(wrongEcho.calls.commit.length, 0);
  }

  const unconfirmedCommit = selfTestWriteHarness(
    [() => ({ status: 200, body: { data: { decision_id: 'dec-commit' } } })],
    [() => ({ status: 202, body: { data: { retryable: true, committed: false, decision_id: 'dec-commit' } } })],
  );
  await withFetch(unconfirmedCommit.fetchStub, async () => {
    await assert.rejects(unconfirmedCommit.run(), /pending acknowledgement without its idempotency key/);
  });
  assert.equal(unconfirmedCommit.calls.commit.length, 1);
});

test('self-test reports the last state after bounded think attempts and does not retry client errors', async () => {
  const unavailable = selfTestWriteHarness([() => ({ status: 503, body: { error: 'unavailable' } })]);
  await withFetch(unavailable.fetchStub, async () => {
    await assert.rejects(unavailable.run(), /self-test did not return decision_id after 3 attempts \(last: HTTP 503: unavailable\)/);
  });
  assert.equal(unavailable.calls.think.length, 3);
  assert.equal(unavailable.calls.commit.length, 0);

  const rejected = selfTestWriteHarness([() => ({ status: 401, body: { error: 'Invalid API key' } })]);
  await withFetch(rejected.fetchStub, async () => {
    await assert.rejects(rejected.run(), /Invalid API key/);
  });
  assert.equal(rejected.calls.think.length, 1);
});

test('self-test retries a transient commit failure with its own idempotency key', async () => {
  const harness = selfTestWriteHarness(
    [() => ({ status: 200, body: { data: { decision_id: 'dec-commit-retry' } } })],
    [
      () => ({ status: 503, body: { error: 'unavailable' } }),
      () => ({ status: 200, body: { data: { committed: true } } }),
    ],
  );
  await withFetch(harness.fetchStub, async () => {
    await assert.rejects(harness.run(), /stop-after-commit/);
  });
  assert.equal(harness.calls.commit.length, 2);
  assert.equal(harness.calls.commit[1].key, harness.calls.commit[0].key);
});

test('doctor never recommends starting a stale controller while local control is owner-disabled', async () => {
  const root = tempDir();
  const home = tempDir();
  const stateDirectory = tempDir();
  const originalStateDirectory = process.env.MARROW_SIDECAR_STATE_DIR;
  process.env.MARROW_SIDECAR_STATE_DIR = stateDirectory;
  try {
    fs.chmodSync(stateDirectory, 0o700);
    const exited = require('node:child_process').spawnSync(process.execPath, ['-e', '']);
    const statePath = path.join(stateDirectory, 'active.json');
    fs.writeFileSync(statePath, JSON.stringify({
      instance_id: 'sidecar-409c8dcb-be07-4367-a610-4b130ec24f24',
      pid: exited.pid,
      host: '127.0.0.1',
      port: 35483,
      token: 'a'.repeat(64),
      started_at: '2026-09-20T02:06:58.885Z',
    }), { mode: 0o600 });
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    const options = {
      cwd: root,
      mode: 'mcp',
      yes: false,
      dryRun: false,
      doctor: true,
      selfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'stale-controller-fixture',
      controlHome: home,
      controllerPlatform: 'linux',
      processCommands: [],
      mcpRegistryMetadata: null,
    };

    const enabled = await install(options);
    assert.equal(enabled.controller.state, 'stale');
    assert.equal(enabled.controller.started_at, '2026-09-20T02:06:58.885Z');
    assert.equal(enabled.controller.exact_fix, 'Run npx @getmarrow/install controller ensure.');

    control.writeLocalControlState(false, { home });
    const disabled = await install(options);
    assert.equal(disabled.local_control.enabled, false);
    assert.equal(disabled.controller.state, 'stale');
    assert.equal(disabled.controller.required, false);
    assert.equal(disabled.controller.exact_fix, null);
    assert.match(disabled.controller.reason, /disabled by the owner, so the controller is intentionally not started/);
    let output = '';
    const originalWrite = process.stdout.write;
    process.stdout.write = (chunk) => { output += String(chunk); return true; };
    try {
      printReport(disabled);
    } finally {
      process.stdout.write = originalWrite;
    }
    const controllerSection = output.slice(output.indexOf('Automatic controller:'));
    assert.match(controllerSection, /- state: stale\n- started: 2026-09-20T02:06:58.885Z\n- reason: Local control is disabled/);
    assert.doesNotMatch(output, /controller ensure/);
    assert.equal(fs.existsSync(statePath), true);
  } finally {
    if (originalStateDirectory === undefined) delete process.env.MARROW_SIDECAR_STATE_DIR;
    else process.env.MARROW_SIDECAR_STATE_DIR = originalStateDirectory;
    for (const directory of [root, home, stateDirectory]) fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('disabled local control keeps the exact fix for unsafe, unverified, unresponsive and unsupported controllers', async () => {
  const { spawn } = require('node:child_process');
  const http = require('node:http');
  const root = tempDir();
  const home = tempDir();
  const stateDirectory = tempDir();
  const childStateDirectory = tempDir();
  const childProject = tempDir();
  const originalStateDirectory = process.env.MARROW_SIDECAR_STATE_DIR;
  process.env.MARROW_SIDECAR_STATE_DIR = stateDirectory;
  let child;
  try {
    fs.chmodSync(stateDirectory, 0o700);
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
    control.writeLocalControlState(false, { home });
    const statePath = path.join(stateDirectory, 'active.json');
    const writeState = (pid, { mode = 0o600, port = 35483 } = {}) => {
      fs.rmSync(statePath, { force: true });
      fs.writeFileSync(statePath, JSON.stringify({
        instance_id: 'sidecar-409c8dcb-be07-4367-a610-4b130ec24f24',
        pid,
        host: '127.0.0.1',
        port,
        token: 'c'.repeat(64),
        started_at: '2026-09-20T02:06:58.885Z',
      }), { mode });
      fs.chmodSync(statePath, mode);
    };
    const doctor = (controllerPlatform = 'linux') => install({
      cwd: root,
      mode: 'mcp',
      yes: false,
      dryRun: false,
      doctor: true,
      selfTest: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: 'controller-state-fixture',
      controlHome: home,
      controllerPlatform,
      processCommands: [],
      mcpRegistryMetadata: null,
    });
    const expectExactFixKept = (report, state, fix) => {
      assert.equal(report.local_control.enabled, false);
      assert.equal(report.controller.state, state);
      assert.match(report.controller.exact_fix, fix, state);
      assert.equal(report.controller.required, undefined, state);
      assert.equal(report.controller.reason, undefined, state);
    };

    const stopped = await doctor();
    assert.equal(stopped.controller.state, 'stopped');
    assert.equal(stopped.controller.required, false);
    assert.equal(stopped.controller.exact_fix, null);
    assert.match(stopped.controller.reason, /intentionally not started/);

    writeState(process.pid, { mode: 0o644 });
    expectExactFixKept(await doctor(), 'invalid_state', /controller stop, then npx @getmarrow\/install controller ensure/);

    writeState(process.pid);
    expectExactFixKept(await doctor(), 'identity_mismatch', /will not signal an unverified PID/);

    fs.chmodSync(childStateDirectory, 0o700);
    child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'marrow-install.js'), 'sidecar', '--client', 'codex'], {
      // The shipped doctor compares this process's /proc command line with the one a controller has, so no --require goes on it.
      isolationKeepsArgv: true,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        MARROW_API_KEY: 'test-controller-api-key',
        MARROW_BASE_URL: 'http://127.0.0.1:9',
        MARROW_SIDECAR_STATE_DIR: childStateDirectory,
        MARROW_CONTROLLER_PROJECT_ROOT: childProject,
        MARROW_CONTROLLER_MANAGED_MODE: 'md',
      },
      stdio: 'ignore',
    });
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(path.join(childStateDirectory, 'active.json')) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(fs.existsSync(path.join(childStateDirectory, 'active.json')), true);
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const closedPort = closed.address().port;
    await new Promise((resolve) => closed.close(resolve));
    writeState(child.pid, { port: closedPort });
    expectExactFixKept(await doctor(), 'unreachable', /controller stop, then npx @getmarrow\/install controller ensure/);

    expectExactFixKept(await doctor('darwin'), 'unsupported_platform', /owner-managed service/);
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
    if (originalStateDirectory === undefined) delete process.env.MARROW_SIDECAR_STATE_DIR;
    else process.env.MARROW_SIDECAR_STATE_DIR = originalStateDirectory;
    for (const directory of [root, home, stateDirectory, childStateDirectory, childProject]) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});
