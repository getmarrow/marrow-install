const { deadRegistryHome } = require('./support/isolated-environment');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PINS = require('../src/pins');
const pkg = require('../package.json');
const {
  buildPlan,
  detectEnvironment,
  install,
  installSummaryLines,
  inspectMcpProcesses,
  managedRootsPath,
  normalizeManagedRoot,
  parseArgs,
  readManagedRoots,
  recordManagedRoot,
  refreshManagedRoots,
  runCli,
  runPostPluginUpdate,
  staleProcessSummaryLine,
  upsertClaudeJsonMcpServers,
} = require('../src/installer');
const {
  MIN_VERSION_FILE,
  ensureMcpRuntime,
  minVersionPath,
  pruneOldCursorPluginCaches,
  pruneOldHostPluginCaches,
  pruneOldNpxCaches,
  readMinRuntimeVersion,
  removeOtherRuntimes,
  runtimeDir,
  runtimeRoot,
  verifyMcpRuntime,
} = require('../src/mcp-runtime');
const { fixture: pluginFixture, cleanup: cleanupPluginFixture } = require('./support/update-path-fixture');

const PIN = PINS.MCP_ADAPTER_VERSION;
const AHEAD = PIN.replace(/\d+$/, (patch) => String(Number(patch) + 1));
const OLD = '3.9.112';
const fakeIntegrity = (seed) => `sha512-${crypto.createHash('sha512').update(seed).digest('base64')}`;

function tempDir(prefix = 'marrow-clean-upgrade-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function fakeNpmInstall({ integrity = PINS.MCP_ADAPTER_INTEGRITY, sdkIntegrity = PINS.SDK_ADAPTER_INTEGRITY, calls = [] } = {}) {
  return (stage, specs) => {
    calls.push(specs);
    const version = specs.find((spec) => spec.startsWith('@getmarrow/mcp@')).slice('@getmarrow/mcp@'.length);
    const mcp = path.join(stage, 'node_modules', '@getmarrow', 'mcp');
    const sdk = path.join(stage, 'node_modules', '@getmarrow', 'sdk');
    fs.mkdirSync(path.join(mcp, 'dist'), { recursive: true });
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(path.join(mcp, 'package.json'), JSON.stringify({
      name: '@getmarrow/mcp',
      version,
      bin: { 'marrow-mcp': 'dist/cli.js' },
      dependencies: { '@getmarrow/sdk': `^${PINS.SDK_ADAPTER_VERSION}` },
    }));
    fs.writeFileSync(path.join(mcp, 'dist', 'cli.js'), '#!/usr/bin/env node\n');
    fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ name: '@getmarrow/sdk', version: PINS.SDK_ADAPTER_VERSION }));
    fs.writeFileSync(path.join(stage, 'package-lock.json'), JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'marrow-mcp-runtime' },
        'node_modules/@getmarrow/mcp': { version, integrity },
        'node_modules/@getmarrow/sdk': { version: PINS.SDK_ADAPTER_VERSION, integrity: sdkIntegrity },
      },
    }));
    return true;
  };
}

test('upgrade and --upgrade are exact aliases for update in parseArgs() and usage()', async () => {
  const env = { HOME: '/tmp/home-upgrade-alias' };
  const fromUpdate = parseArgs(['update'], env);
  for (const alias of ['upgrade', '--upgrade']) {
    const parsed = parseArgs([alias], env);
    assert.deepEqual(parsed, fromUpdate, `${alias} matches update`);
    assert.equal(parsed.update, true);
    assert.equal(parsed.repair, true);
    assert.equal(parsed.yes, true);
    assert.equal(parsed.updateOnly, true);
    assert.equal(parsed.resolveMcpRegistry, true);
  }
  // --remove-user-duplicate works identically with upgrade and still refuses with --repair.
  assert.equal(parseArgs(['upgrade', '--remove-user-duplicate'], env).removeUserDuplicate, true);
  assert.throws(() => parseArgs(['upgrade', '--repair', '--remove-user-duplicate'], env), /--remove-user-duplicate is only valid once, with update/);
  // --key followed by upgrade treats upgrade as the subcommand, never as an API key.
  const missingKey = parseArgs(['--key', 'upgrade'], env);
  assert.equal(missingKey.apiKey, '');
  assert.equal(missingKey.update, true);

  // CLI --help clearly names update / upgrade.
  let helpOut = '';
  const origWrite = process.stdout.write;
  process.stdout.write = (chunk) => { helpOut += String(chunk); return true; };
  try {
    await runCli(['--help']);
  } finally {
    process.stdout.write = origWrite;
  }
  assert.match(helpOut, /npx -y @getmarrow\/install@latest update/);
  assert.match(helpOut, /npx -y @getmarrow\/install@latest upgrade/);
  assert.match(helpOut, /update, upgrade/);
});

test('.min-version floor (mode 0600) blocks downgrading or resurrecting an older 3.9.x version', () => {
  const home = deadRegistryHome(tempDir('marrow-floor-home-'));
  try {
    // 1. Install PIN -> writes .min-version = PIN with mode 0600.
    const first = ensureMcpRuntime({
      home,
      version: PIN,
      integrity: PINS.MCP_ADAPTER_INTEGRITY,
      npmInstall: fakeNpmInstall(),
    });
    assert.equal(first.state, 'installed');
    assert.equal(first.min_version, PIN);
    const floorFile = minVersionPath(home);
    assert.equal(fs.readFileSync(floorFile, 'utf8').trim(), PIN);
    if (process.platform !== 'win32') {
      assert.equal(fs.lstatSync(floorFile).mode & 0o777, 0o600);
    }
    assert.equal(readMinRuntimeVersion(home), PIN);

    // 2. Attempt to install/resurrect older 3.9.112 -> REFUSED, npmInstall never called, PIN untouched.
    const oldCalls = [];
    const refused = ensureMcpRuntime({
      home,
      version: OLD,
      integrity: fakeIntegrity(OLD),
      npmInstall: fakeNpmInstall({ integrity: fakeIntegrity(OLD), calls: oldCalls }),
    });
    assert.equal(refused.state, 'refused');
    assert.equal(refused.reason, 'downgrade_blocked');
    assert.equal(refused.min_version, PIN);
    assert.match(refused.message, /npx -y @getmarrow\/install@latest update/);
    assert.deepEqual(oldCalls, [], 'npmInstall must never run for a version below .min-version');
    assert.equal(fs.existsSync(runtimeDir(home, OLD)), false);
    assert.ok(verifyMcpRuntime(home, PIN, PINS.MCP_ADAPTER_INTEGRITY));

    // 3. Upgrade forward to AHEAD -> raises floor to AHEAD and deletes PIN.
    const aheadIntegrity = fakeIntegrity(`ahead-${AHEAD}`);
    const upgraded = ensureMcpRuntime({
      home,
      version: AHEAD,
      integrity: aheadIntegrity,
      npmInstall: fakeNpmInstall({ integrity: aheadIntegrity }),
    });
    assert.equal(upgraded.state, 'installed');
    assert.equal(upgraded.min_version, AHEAD);
    assert.deepEqual(upgraded.removed_versions, [PIN]);
    assert.equal(readMinRuntimeVersion(home), AHEAD);
    assert.equal(fs.existsSync(runtimeDir(home, PIN)), false);
    assert.equal(fs.existsSync(runtimeDir(home, AHEAD)), true);

    // 4. Attempting to downgrade back to PIN is now REFUSED too.
    const rollback = ensureMcpRuntime({
      home,
      version: PIN,
      integrity: PINS.MCP_ADAPTER_INTEGRITY,
      npmInstall: () => assert.fail('downgrade must never invoke npmInstall'),
    });
    assert.equal(rollback.state, 'refused');
    assert.equal(rollback.reason, 'downgrade_blocked');
    assert.equal(rollback.min_version, AHEAD);
    assert.equal(verifyMcpRuntime(home, PIN, PINS.MCP_ADAPTER_INTEGRITY), null);

    // 5. Symlinked .min-version is never trusted.
    const decoy = path.join(home, 'decoy-floor');
    fs.writeFileSync(decoy, '9.9.9\n', { mode: 0o600 });
    fs.rmSync(floorFile);
    fs.symlinkSync(decoy, floorFile);
    assert.equal(readMinRuntimeVersion(home), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('removeOtherRuntimes removes all older versions + safe _npx and plugin cache pruning never touches unrelated caches or symlinks', () => {
  const home = deadRegistryHome(tempDir('marrow-prune-home-'));
  const outsideTarget = tempDir('marrow-outside-target-');
  try {
    // Prepare runtime root with old versions, stale stage/heal artifacts, fresh stage, and .min-version.
    const rRoot = runtimeRoot(home);
    fs.mkdirSync(path.join(rRoot, OLD), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(rRoot, '3.9.100'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(rRoot, PIN), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(rRoot, '.stage-old-1'), { recursive: true, mode: 0o700 });
    fs.utimesSync(path.join(rRoot, '.stage-old-1'), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    fs.mkdirSync(path.join(rRoot, '.heal-old-1.lock'), { recursive: true, mode: 0o700 });
    fs.utimesSync(path.join(rRoot, '.heal-old-1.lock'), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    fs.mkdirSync(path.join(rRoot, '.stage-fresh-1'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(rRoot, MIN_VERSION_FILE), `${PIN}\n`, { mode: 0o600 });
    for (const dir of [path.join(home, '.marrow'), path.join(home, '.marrow', 'runtime'), rRoot]) fs.chmodSync(dir, 0o700);

    const removedRuntimes = removeOtherRuntimes(home, PIN).sort();
    assert.deepEqual(removedRuntimes, ['.heal-old-1.lock', '.stage-old-1', '3.9.100', OLD].sort());
    assert.deepEqual(fs.readdirSync(rRoot).sort(), [MIN_VERSION_FILE, '.stage-fresh-1', PIN].sort());

    // Prepare ~/.npm/_npx with Marrow-old, Marrow-current, Marrow-latest-old-installed, unrelated, mixed, and symlink entries.
    const npxRoot = path.join(home, '.npm', '_npx');
    fs.mkdirSync(npxRoot, { recursive: true });
    const mkNpx = (name, dependencies, installedPkg = null) => {
      const dir = path.join(npxRoot, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies }));
      if (installedPkg) {
        const modDir = path.join(dir, 'node_modules', ...installedPkg.name.split('/'));
        fs.mkdirSync(modDir, { recursive: true });
        fs.writeFileSync(path.join(modDir, 'package.json'), JSON.stringify({ name: installedPkg.name, version: installedPkg.version }));
      }
      return dir;
    };
    const oldMcpDir = mkNpx('hash-old-mcp', { '@getmarrow/mcp': `^${OLD}` });
    const oldInstallDir = mkNpx('hash-old-install', { '@getmarrow/install': '0.1.70' });
    const latestOldDir = mkNpx('hash-latest-old', { '@getmarrow/mcp': 'latest' }, { name: '@getmarrow/mcp', version: '3.9.110' });
    const currentMcpDir = mkNpx('hash-current-mcp', { '@getmarrow/mcp': PIN });
    const aheadMcpDir = mkNpx('hash-ahead-mcp', { '@getmarrow/mcp': AHEAD });
    const unrelatedDir = mkNpx('hash-eslint', { eslint: '^9.0.0' });
    const mixedDir = mkNpx('hash-mixed', { '@getmarrow/mcp': OLD, prettier: '^3.0.0' });
    // Symlink inside _npx pointing outside with an old marrow package.json: MUST NEVER be followed or deleted.
    fs.writeFileSync(path.join(outsideTarget, 'package.json'), JSON.stringify({ dependencies: { '@getmarrow/mcp': OLD } }));
    const symlinkDir = path.join(npxRoot, 'hash-symlink');
    fs.symlinkSync(outsideTarget, symlinkDir);

    const removedNpx = pruneOldNpxCaches(home, { mcpVersion: PIN, installVersion: pkg.version });
    assert.deepEqual(removedNpx.map((item) => item.entry).sort(), ['hash-latest-old', 'hash-old-install', 'hash-old-mcp']);
    assert.equal(fs.existsSync(oldMcpDir), false);
    assert.equal(fs.existsSync(oldInstallDir), false);
    assert.equal(fs.existsSync(latestOldDir), false);
    assert.equal(fs.existsSync(currentMcpDir), true, 'current @getmarrow/mcp kept');
    assert.equal(fs.existsSync(aheadMcpDir), true, 'newer @getmarrow/mcp kept');
    assert.equal(fs.existsSync(unrelatedDir), true, 'unrelated npx cache untouched');
    assert.equal(fs.existsSync(mixedDir), true, 'mixed non-Marrow cache untouched');
    assert.equal(fs.existsSync(symlinkDir), true, 'symlink entry untouched');
    assert.equal(fs.existsSync(path.join(outsideTarget, 'package.json')), true, 'symlink target outside _npx untouched');

    // Cursor plugin cache pruning: only older mcp-<old>-* removed; newer, unrelated, and symlinks untouched.
    const cursorPluginDir = path.join(home, '.marrow', 'cursor-plugin');
    fs.mkdirSync(path.join(cursorPluginDir, `mcp-${OLD}-abc`), { recursive: true });
    fs.mkdirSync(path.join(cursorPluginDir, `mcp-${PIN}-def`), { recursive: true });
    fs.mkdirSync(path.join(cursorPluginDir, 'owner-dir'), { recursive: true });
    fs.symlinkSync(outsideTarget, path.join(cursorPluginDir, 'mcp-3.9.100-link'));
    const removedCursor = pruneOldCursorPluginCaches(home, { mcpVersion: PIN, verifiedNewer: true });
    assert.deepEqual(removedCursor, [`mcp-${OLD}-abc`]);
    assert.equal(fs.existsSync(path.join(cursorPluginDir, `mcp-${PIN}-def`)), true);
    assert.equal(fs.existsSync(path.join(cursorPluginDir, 'owner-dir')), true);
    assert.equal(fs.existsSync(path.join(cursorPluginDir, 'mcp-3.9.100-link')), true);

    // Claude and Codex plugin cache pruning: removes older cached versions when verified newer copy exists.
    const claudeCache = path.join(home, '.claude', 'plugins', 'cache', 'getmarrow', 'marrow');
    const codexCache = path.join(home, '.codex', 'plugins', 'cache', 'getmarrow', 'marrow');
    for (const [base, manifestRel] of [[claudeCache, '.claude-plugin/plugin.json'], [codexCache, '.codex-plugin/plugin.json']]) {
      for (const ver of ['0.2.5', '0.2.8']) {
        const mPath = path.join(base, ver, manifestRel);
        fs.mkdirSync(path.dirname(mPath), { recursive: true });
        fs.writeFileSync(mPath, JSON.stringify({ name: 'marrow', version: ver }));
      }
    }
    const removedPlugins = pruneOldHostPluginCaches(home);
    assert.deepEqual(removedPlugins.claude, ['0.2.5']);
    assert.deepEqual(removedPlugins.codex, ['0.2.5']);
    assert.equal(fs.existsSync(path.join(claudeCache, '0.2.8')), true);
    assert.equal(fs.existsSync(path.join(codexCache, '0.2.8')), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(outsideTarget, { recursive: true, force: true });
  }
});

test('managed-roots.json records roots (mode 0600), refreshes home configs + sibling roots on update, and prunes deleted roots', async () => {
  const base = tempDir('marrow-roots-update-');
  const home = path.join(base, 'home');
  const projectA = path.join(base, 'project-a');
  const projectB = path.join(base, 'project-b');
  const projectDeleted = path.join(base, 'project-deleted');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  deadRegistryHome(home);
  fs.mkdirSync(path.join(projectA, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(projectB, '.codex'), { recursive: true });
  fs.mkdirSync(projectDeleted, { recursive: true });

  const oldMcpJson = JSON.stringify({
    mcpServers: {
      marrow: {
        command: 'npx',
        args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'],
        env: { MARROW_BASE_URL: 'https://api.getmarrow.ai', MARROW_CLIENT: 'claude-code' },
      },
      other: { command: 'node', args: ['other.js'] },
    },
  }, null, 2) + '\n';
  const oldBlock = `# Project\n\n<!-- marrow:passive-start -->\nUse \`npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp setup\`.\n<!-- marrow:passive-end -->\n`;

  try {
    // Seed Project A with old .mcp.json and old CLAUDE.md block.
    fs.writeFileSync(path.join(projectA, '.mcp.json'), oldMcpJson);
    fs.writeFileSync(path.join(projectA, 'CLAUDE.md'), oldBlock);

    // Seed Project B with old .codex/hooks.json and old .mcp.json.
    fs.writeFileSync(path.join(projectB, '.codex', 'config.toml'), '# owner\n');
    fs.writeFileSync(path.join(projectB, '.codex', 'hooks.json'), JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp codex-pre-action-hook` }] }],
      },
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(projectB, '.mcp.json'), oldMcpJson);

    // Seed home-level configs with old 3.9.112 references.
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({
      theme: 'dark',
      hooks: {
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp claude-pre-action-hook` }] }],
      },
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      numStartups: 5,
      mcpServers: {
        marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'], env: { MARROW_BASE_URL: 'https://api.getmarrow.ai' } },
      },
      projects: {
        [projectA]: {
          mcpServers: {
            marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'], env: { MARROW_BASE_URL: 'https://api.getmarrow.ai' } },
            keepMe: { command: 'echo', args: ['hi'] },
          },
        },
      },
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'), oldMcpJson);
    fs.writeFileSync(path.join(home, '.mcp.json'), oldMcpJson);
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), oldMcpJson);
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), JSON.stringify({
      marrow: {
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp codex-pre-action-hook` }] }],
      },
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(home, 'CLAUDE.md'), oldBlock);
    fs.writeFileSync(path.join(home, 'AGENTS.md'), oldBlock);

    // Record projectB and projectDeleted in managed-roots.json, then delete projectDeleted before update.
    recordManagedRoot(home, projectB);
    recordManagedRoot(home, projectDeleted);
    const registryFile = managedRootsPath(home);
    assert.equal(fs.existsSync(registryFile), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.lstatSync(registryFile).mode & 0o777, 0o600);
    }
    fs.rmSync(projectDeleted, { recursive: true, force: true });

    // Run update from projectA.
    const report = await install({
      cwd: projectA,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      doctor: false,
      update: true,
      repair: true,
      updateOnly: true,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      mcpLocalRuntime: true,
      mcpRuntimeInstall: fakeNpmInstall(),
      mcpRuntimeProgress: () => {},
      mcpRegistryMetadata: null,
      processCommands: [],
    });

    // Verify managed-roots.json now holds realpaths of projectB and projectA, and pruned projectDeleted.
    const recorded = readManagedRoots(home);
    assert.equal(recorded.includes(fs.realpathSync(projectA)), true);
    assert.equal(recorded.includes(fs.realpathSync(projectB)), true);
    assert.equal(recorded.some((entry) => entry.includes('project-deleted')), false);
    assert.deepEqual(report.managed_roots_refresh.pruned_roots.length, 1);

    // Verify projectA CLAUDE.md and .mcp.json updated to PIN.
    assert.match(fs.readFileSync(path.join(projectA, 'CLAUDE.md'), 'utf8'), new RegExp(`@getmarrow/mcp@${PIN.replaceAll('.', '\\.')}`));
    assert.equal(fs.readFileSync(path.join(projectA, 'CLAUDE.md'), 'utf8').includes(OLD), false);
    assert.equal(fs.readFileSync(path.join(projectA, '.mcp.json'), 'utf8').includes(OLD), false);

    // Verify sibling projectB refreshed via managed-roots.json!
    assert.equal(fs.readFileSync(path.join(projectB, '.codex', 'hooks.json'), 'utf8').includes(OLD), false);
    assert.ok(fs.readFileSync(path.join(projectB, '.codex', 'hooks.json'), 'utf8').includes(PIN));
    assert.equal(fs.readFileSync(path.join(projectB, '.mcp.json'), 'utf8').includes(OLD), false);

    // Verify ALL home-level Marrow configs refreshed to PIN without losing unrelated owner keys!
    const homeClaudeSettings = fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8');
    assert.equal(homeClaudeSettings.includes(OLD), false);
    assert.ok(homeClaudeSettings.includes(PIN));
    assert.equal(JSON.parse(homeClaudeSettings).theme, 'dark');

    const homeClaudeJson = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    assert.equal(homeClaudeJson.numStartups, 5);
    assert.equal(JSON.stringify(homeClaudeJson).includes(OLD), false);
    assert.ok(JSON.stringify(homeClaudeJson.mcpServers.marrow).includes(PIN));
    assert.ok(JSON.stringify(homeClaudeJson.projects[projectA].mcpServers.marrow).includes(PIN));
    assert.deepEqual(homeClaudeJson.projects[projectA].mcpServers.keepMe, { command: 'echo', args: ['hi'] });

    for (const rel of [
      path.join('.cursor', 'mcp.json'),
      '.mcp.json',
      path.join('.gemini', 'config', 'mcp_config.json'),
      path.join('.gemini', 'config', 'hooks.json'),
      'CLAUDE.md',
      'AGENTS.md',
    ]) {
      const content = fs.readFileSync(path.join(home, rel), 'utf8');
      assert.equal(content.includes(OLD), false, `home ${rel} must not contain ${OLD}`);
      assert.ok(content.includes(PIN), `home ${rel} must contain ${PIN}`);
    }
    // Verify upsertClaudeJsonMcpServers does not add marrow when absent.
    const noMarrowClaudeJson = path.join(base, 'no-marrow-claude.json');
    const originalNoMarrow = JSON.stringify({ numStartups: 1, mcpServers: { other: { command: 'foo' } } }, null, 2) + '\n';
    fs.writeFileSync(noMarrowClaudeJson, originalNoMarrow);
    assert.equal(upsertClaudeJsonMcpServers(noMarrowClaudeJson, { mcpVersion: PIN }), originalNoMarrow);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('update does NOT short-circuit when Claude plugin is present: refreshes non-Claude configs, prunes old runtimes, and warns on stale processes', () => {
  const fx = pluginFixture({ scope: 'user' });
  try {
    // Add non-Claude Marrow configs in project (.codex/hooks.json) and home (~/.claude.json, ~/.cursor/mcp.json),
    // plus an older cached runtime in ~/.marrow/runtime/mcp/3.9.112.
    fs.mkdirSync(path.join(fx.project, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(fx.project, '.codex', 'config.toml'), '# owner\n');
    fs.writeFileSync(path.join(fx.project, '.codex', 'hooks.json'), JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp codex-pre-action-hook` }] }],
      },
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(fx.home, '.claude.json'), JSON.stringify({
      mcpServers: {
        marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'], env: { MARROW_BASE_URL: 'https://api.getmarrow.ai' } },
      },
    }, null, 2) + '\n');
    fs.mkdirSync(path.join(fx.home, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(fx.home, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: {
        marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'], env: { MARROW_BASE_URL: 'https://api.getmarrow.ai' } },
      },
    }, null, 2) + '\n');
    // Seed an older runtime version in ~/.marrow/runtime/mcp/3.9.112.
    fs.mkdirSync(path.join(fx.home, '.marrow', 'runtime', 'mcp', OLD), { recursive: true, mode: 0o700 });
    for (const d of [path.join(fx.home, '.marrow'), path.join(fx.home, '.marrow', 'runtime'), path.join(fx.home, '.marrow', 'runtime', 'mcp')]) {
      fs.chmodSync(d, 0o700);
    }

    const lines = [];
    const post = runPostPluginUpdate(
      {
        cwd: fx.project,
        home: fx.home,
        mode: 'mcp',
        mcpLocalRuntime: true,
        mcpRuntimeInstall: fakeNpmInstall(),
        mcpRuntimeProgress: () => {},
        processCommands: [{ pid: 7777, command: `npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp` }],
      },
      { done: true, kind: 'plugin', scope: 'user', before: '0.2.7', home: fx.home, project: fx.project },
      { out: (line) => lines.push(line) },
    );

    // Non-Claude configs were refreshed to PIN.
    assert.equal(fs.readFileSync(path.join(fx.project, '.codex', 'hooks.json'), 'utf8').includes(OLD), false);
    assert.ok(fs.readFileSync(path.join(fx.project, '.codex', 'hooks.json'), 'utf8').includes(PIN));
    assert.equal(fs.readFileSync(path.join(fx.home, '.claude.json'), 'utf8').includes(OLD), false);
    assert.ok(fs.readFileSync(path.join(fx.home, '.claude.json'), 'utf8').includes(PIN));
    assert.equal(fs.readFileSync(path.join(fx.home, '.cursor', 'mcp.json'), 'utf8').includes(OLD), false);
    assert.ok(fs.readFileSync(path.join(fx.home, '.cursor', 'mcp.json'), 'utf8').includes(PIN));
    // Claude settings.json was NOT touched (no duplicate hooks written next to the plugin!).
    assert.equal(JSON.parse(fs.readFileSync(fx.userSettings, 'utf8')).hooks, undefined);
    // Older runtime 3.9.112 was deleted and PIN installed with .min-version floor.
    assert.equal(fs.existsSync(runtimeDir(fx.home, OLD)), false);
    assert.equal(fs.existsSync(runtimeDir(fx.home, PIN)), true);
    assert.equal(readMinRuntimeVersion(fx.home), PIN);
    // Stale running marrow-mcp process PID + version was printed!
    assert.equal(post.mcpProcesses.healthy, false);
    assert.ok(lines.some((line) => line.includes(OLD) && line.includes('PID 7777') && /Restart/i.test(line)), lines.join('\n'));
  } finally {
    cleanupPluginFixture(fx);
  }
});

test('inspectMcpProcesses detects global bin/marrow-mcp, supports macOS ps, fails open on Windows, and warns during update', async () => {
  const root = tempDir('marrow-global-bin-');
  const home = deadRegistryHome(tempDir('marrow-proc-home-'));
  const project = tempDir('marrow-proc-project-');
  try {
    // 1. Global npm binary layout: <prefix>/bin/marrow-mcp -> ../lib/node_modules/@getmarrow/mcp/dist/cli.js
    const pkgRoot = path.join(root, 'lib', 'node_modules', '@getmarrow', 'mcp');
    const binDir = path.join(root, 'bin');
    fs.mkdirSync(path.join(pkgRoot, 'dist'), { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: '@getmarrow/mcp', version: OLD }));
    fs.writeFileSync(path.join(pkgRoot, 'dist', 'cli.js'), '#!/usr/bin/env node\n');
    const globalBin = path.join(binDir, 'marrow-mcp');
    fs.symlinkSync('../lib/node_modules/@getmarrow/mcp/dist/cli.js', globalBin);

    const globalCheck = inspectMcpProcesses({
      commands: [{ pid: 4242, command: `node ${globalBin} --transport stdio` }],
    });
    assert.equal(globalCheck.active_processes, 1);
    assert.equal(globalCheck.unknown_version_processes, 0);
    assert.deepEqual(globalCheck.active_versions, [OLD]);
    assert.deepEqual(globalCheck.stale_versions, [OLD]);
    assert.deepEqual(globalCheck.stale_processes, [{ pid: 4242, version: OLD }]);
    assert.equal(globalCheck.healthy, false);

    // 2. macOS `ps -axo pid=,command=` parsing + fail-open on error / Windows.
    const mac = inspectMcpProcesses({
      platform: 'darwin',
      psRunner: () => ({
        status: 0,
        stdout: [
          '  101 /bin/zsh',
          ` 4242 /opt/homebrew/bin/node ${globalBin}`,
          ` 9001 npx -y --package=@getmarrow/mcp@${PIN} marrow-mcp`,
        ].join('\n') + '\n',
      }),
    });
    assert.equal(mac.available, true);
    assert.equal(mac.active_processes, 2);
    assert.deepEqual(mac.stale_versions, [OLD]);
    assert.deepEqual(mac.stale_processes, [{ pid: 4242, version: OLD }]);
    assert.equal(mac.mixed_versions, true);

    const macFailed = inspectMcpProcesses({
      platform: 'darwin',
      psRunner: () => ({ status: 1, error: new Error('EPERM'), stdout: '' }),
    });
    assert.equal(macFailed.available, false);
    assert.equal(macFailed.healthy, true);

    const win = inspectMcpProcesses({ platform: 'win32' });
    assert.equal(win.available, false);
    assert.equal(win.healthy, true);

    // 3. During update, stale-process warning is NOT suppressed and appears in installSummaryLines() with PID + version + restart instruction.
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({
      mcpServers: { marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'] } },
    }, null, 2) + '\n');
    const report = await install({
      cwd: project,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      doctor: false,
      update: true,
      repair: true,
      updateOnly: true,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      mcpLocalRuntime: false,
      mcpRegistryMetadata: null,
      processCommands: [{ pid: 4242, command: `node ${globalBin}` }],
    });
    assert.ok(report.warnings.some((w) => w.includes(OLD) && w.includes('PID 4242')), `expected stale process warning in report.warnings, got: ${JSON.stringify(report.warnings)}`);
    const { lines } = installSummaryLines(report, { update: true, controller: false });
    const summaryText = lines.join('\n');
    assert.match(summaryText, new RegExp(`Warning: Stale running marrow-mcp process\\(es\\) still active: ${OLD.replaceAll('.', '\\.')} \\(PID 4242\\)`));
    assert.match(summaryText, /Restart/i);
    assert.match(staleProcessSummaryLine(globalCheck), new RegExp(`${OLD.replaceAll('.', '\\.')} \\(PID 4242\\)`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('Barvis F1: normalizeManagedRoot rejects /, symlinks, and world-writable dirs; refreshManagedRoots skips ancestor walk-ups and honors skipHomeConfigs', () => {
  const base = tempDir('marrow-barvis-f1-');
  const home = path.join(base, 'home');
  const validDir = path.join(base, 'valid-project');
  const symlinkDir = path.join(base, 'symlink-project');
  const worldWritableDir = path.join(base, 'world-writable');
  const ancestorRepo = path.join(base, 'ancestor-repo');
  const nestedSubdir = path.join(ancestorRepo, 'packages', 'sub');
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    deadRegistryHome(home);
    fs.mkdirSync(validDir, { recursive: true, mode: 0o700 });
    fs.symlinkSync(validDir, symlinkDir);
    fs.mkdirSync(worldWritableDir, { recursive: true });
    fs.chmodSync(worldWritableDir, 0o777);

    // 1. Filesystem root, symlink, and world-writable dir are rejected.
    assert.equal(normalizeManagedRoot(path.parse(base).root), null, 'filesystem root rejected');
    assert.equal(normalizeManagedRoot(symlinkDir), null, 'symlink rejected');
    if (process.platform !== 'win32') {
      assert.equal(normalizeManagedRoot(worldWritableDir), null, 'world-writable dir rejected');
    }
    assert.equal(normalizeManagedRoot(validDir), fs.realpathSync(validDir));

    // 2. refreshManagedRoots skips a recorded subdir whose detectEnvironment walks up to an unmanaged ancestor repo.
    fs.mkdirSync(path.join(ancestorRepo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(ancestorRepo, '.mcp.json'), JSON.stringify({
      mcpServers: { marrow: { command: 'npx', args: ['-y', `--package=@getmarrow/mcp@${OLD}`, 'marrow-mcp'] } },
    }, null, 2) + '\n');
    const ancestorBefore = fs.readFileSync(path.join(ancestorRepo, '.mcp.json'), 'utf8');
    fs.mkdirSync(path.join(nestedSubdir, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(nestedSubdir, '.codex', 'hooks.json'), JSON.stringify({
      hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp codex-pre-action-hook` }] }] },
    }, null, 2) + '\n');
    recordManagedRoot(home, nestedSubdir);
    const refreshed = refreshManagedRoots(home, validDir, { mode: 'mcp', mcpLocalRuntime: false });
    assert.deepEqual(refreshed.refreshed_roots, [], 'walked-up ancestor repo must be skipped');
    assert.equal(fs.readFileSync(path.join(ancestorRepo, '.mcp.json'), 'utf8'), ancestorBefore, 'ancestor repo untouched');

    // 3. buildPlan honors skipHomeConfigs: emits zero writes targeting home-level grokHooks, hermesConfig, or home antigravityMcp.
    fs.mkdirSync(path.join(home, '.grok', 'hooks'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, '.hermes'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'mcp_servers:\n  marrow:\n    command: npx\n', { mode: 0o600 });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{}\n', { mode: 0o600 });
    fs.writeFileSync(path.join(validDir, 'package.json'), '{"name":"valid"}\n');
    const detection = detectEnvironment(validDir, { HOME: home, USERPROFILE: home, PATH: '' });
    const plan = buildPlan(detection, { mode: 'mcp', skipHomeConfigs: true });
    const resolvedValid = `${path.resolve(validDir)}${path.sep}`;
    for (const write of plan.writes) {
      assert.equal(path.resolve(write.path).startsWith(resolvedValid), true, `unexpected write outside project root when skipHomeConfigs=true: ${write.path}`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Barvis F2: CLAUDE.md-only project refreshes ONLY CLAUDE.md on update without injecting new host configs or hooks', async () => {
  const base = tempDir('marrow-barvis-f2-');
  const home = path.join(base, 'home');
  const project = path.join(base, 'claude-md-only');
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    deadRegistryHome(home);
    fs.mkdirSync(path.join(project, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(project, '.codex', 'config.toml'), '# owner\n');
    fs.mkdirSync(path.join(project, '.cursor'), { recursive: true });
    const oldClaudeMd = `# My Project\n\n<!-- marrow:passive-start -->\nUse \`npx -y --package=@getmarrow/mcp@${OLD} marrow-mcp setup\`.\n<!-- marrow:passive-end -->\n`;
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), oldClaudeMd);

    await install({
      cwd: project,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      doctor: false,
      update: true,
      repair: true,
      updateOnly: true,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      mcpLocalRuntime: false,
      mcpRegistryMetadata: null,
      processCommands: [],
    });

    const updatedClaudeMd = fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8');
    assert.equal(updatedClaudeMd.includes(OLD), false, 'CLAUDE.md updated from old version');
    assert.ok(updatedClaudeMd.includes(PIN), 'CLAUDE.md refreshed to pinned version');
    for (const unexpected of [
      '.mcp.json',
      path.join('.claude', 'settings.json'),
      path.join('.codex', 'hooks.json'),
      path.join('.cursor', 'hooks.json'),
      path.join('.cursor', 'mcp.json'),
      'AGENTS.md',
    ]) {
      assert.equal(fs.existsSync(path.join(project, unexpected)), false, `CLAUDE.md-only update must not create ${unexpected}`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Barvis F3: removeOtherRuntimes refuses to delete anything when ~/.marrow or ~/.marrow/runtime is a symlink or unsafe', () => {
  if (process.platform === 'win32') return;
  const base = tempDir('marrow-barvis-f3-');
  const outside = path.join(base, 'outside-store');
  try {
    // Case A: ~/.marrow/runtime is a symlink pointing to an outside directory containing a sibling folder.
    const homeA = path.join(base, 'home-a');
    fs.mkdirSync(path.join(homeA, '.marrow'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(outside, 'mcp', OLD), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(outside, 'mcp', PIN), { recursive: true, mode: 0o700 });
    fs.chmodSync(outside, 0o700);
    fs.chmodSync(path.join(outside, 'mcp'), 0o700);
    fs.symlinkSync(outside, path.join(homeA, '.marrow', 'runtime'));

    assert.deepEqual(removeOtherRuntimes(homeA, PIN), []);
    assert.equal(fs.existsSync(path.join(outside, 'mcp', OLD)), true, 'symlinked runtime ancestor must not be traversed or deleted');

    // Case B: ~/.marrow itself is a symlink.
    const homeB = path.join(base, 'home-b');
    fs.mkdirSync(homeB, { recursive: true, mode: 0o700 });
    const outsideMarrow = path.join(base, 'outside-marrow');
    fs.mkdirSync(path.join(outsideMarrow, 'runtime', 'mcp', OLD), { recursive: true, mode: 0o700 });
    for (const dir of [outsideMarrow, path.join(outsideMarrow, 'runtime'), path.join(outsideMarrow, 'runtime', 'mcp')]) {
      fs.chmodSync(dir, 0o700);
    }
    fs.symlinkSync(outsideMarrow, path.join(homeB, '.marrow'));

    assert.deepEqual(removeOtherRuntimes(homeB, PIN), []);
    assert.equal(fs.existsSync(path.join(outsideMarrow, 'runtime', 'mcp', OLD)), true, 'symlinked .marrow ancestor must not be traversed or deleted');

    // Case C: ~/.marrow has loose permissions (0o777).
    const homeC = path.join(base, 'home-c');
    fs.mkdirSync(path.join(homeC, '.marrow', 'runtime', 'mcp', OLD), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.join(homeC, '.marrow', 'runtime'), 0o700);
    fs.chmodSync(path.join(homeC, '.marrow', 'runtime', 'mcp'), 0o700);
    fs.chmodSync(path.join(homeC, '.marrow'), 0o777);

    assert.deepEqual(removeOtherRuntimes(homeC, PIN), []);
    assert.equal(fs.existsSync(path.join(homeC, '.marrow', 'runtime', 'mcp', OLD)), true, 'loose-mode .marrow ancestor must abort removal');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
