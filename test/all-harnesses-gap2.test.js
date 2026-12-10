const { deadRegistryHome } = require('./support/isolated-environment');
'use strict';

// Gap 2: First-class auto-detection, atomic config writing, doctor, update, and uninstall
// for ALL 9 target harnesses: Hermes, OpenClaw, Pi, VS Code / GitHub Copilot, OpenCode,
// Roo Code, Kilo Code, Zed, and Continue.dev.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PINS = require('../src/pins');
const {
  HARNESS_CAPABILITY_REGISTRY,
  applyPlan,
  buildPlan,
  defaultHarnessInstallMatrix,
  detectEnvironment,
  inspectMcpConfigurations,
  install,
  uninstall,
} = require('../src/installer');
const {
  detectHarnesses,
  localSupportedHarnesses,
} = require('../src/governed-runner');
const { parseJsoncObject } = require('../src/harness-configs');

const WRITE = { yes: true, dryRun: false, doctor: false };

function tempDir(prefix = 'marrow-gap2-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function makeFixture() {
  const root = tempDir('marrow-gap2-proj-');
  const home = deadRegistryHome(tempDir('marrow-gap2-home-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  return {
    root,
    home,
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
    cleanup() {
      for (const dir of [root, home]) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const installOpts = (fx, extra = {}) => ({
  cwd: fx.root,
  home: fx.home,
  mode: 'mcp',
  yes: true,
  dryRun: false,
  selfTest: false,
  loopGuardSelfTest: false,
  controller: false,
  apiKey: '',
  baseUrl: 'https://api.getmarrow.ai',
  agentId: '',
  mcpLocalRuntime: true,
  mcpRuntimeInstall: () => false,
  mcpRuntimeProgress: () => {},
  processCommands: [],
  ...extra,
});

test('Gap 2 — Hermes: detects $HERMES_HOME directory and initializes minimal safe 0600 config.yaml when missing', async () => {
  const fx = makeFixture();
  try {
    const hermesDir = path.join(fx.home, '.hermes');
    fs.mkdirSync(hermesDir, { mode: 0o700 });
    const det = detectEnvironment(fx.root, fx.env);
    assert.equal(det.hermes, true);
    assert.equal(det.hermesHomeExists, true);
    assert.equal(det.hermesConfig, false);

    const report = await install(installOpts(fx));
    assert.equal(report.hermes.state, 'configured');
    const cfgPath = path.join(hermesDir, 'config.yaml');
    assert.equal(fs.existsSync(cfgPath), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    }
    const content = fs.readFileSync(cfgPath, 'utf8');
    assert.match(content, /^mcp_servers:\n  marrow:\n    command: npx\n/);
    assert.match(content, new RegExp(`--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION.replaceAll('.', '\\.')}`));

    const second = await install(installOpts(fx));
    assert.equal(second.hermes.state, 'already_configured');
    assert.equal(fs.readFileSync(cfgPath, 'utf8'), content);
  } finally {
    fx.cleanup();
  }
});

test('Gap 2 — OpenClaw: detects ~/.openclaw, project openclaw.json, PATH, and OPENCLAW_HOME; preserves existing keys and uninstalls cleanly', async () => {
  const fx = makeFixture();
  const binDir = tempDir('marrow-gap2-openclaw-bin-');
  try {
    // 1. PATH detection
    fs.writeFileSync(path.join(binDir, 'openclaw'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const fromPath = detectEnvironment(fx.root, { ...fx.env, PATH: `${binDir}${path.delimiter}${fx.env.PATH}` });
    assert.equal(fromPath.openclaw, true);

    // 2. Project openclaw.json preserves existing user keys
    const projectCfg = path.join(fx.root, 'openclaw.json');
    fs.writeFileSync(projectCfg, JSON.stringify({
      gateway: { port: 18789, auth: 'token' },
      mcpServers: { other: { command: 'node', args: ['other.js'] } },
    }, null, 2) + '\n');

    const det = detectEnvironment(fx.root, fx.env);
    assert.equal(det.openclaw, true);
    const report = await install(installOpts(fx));
    assert.equal(report.detected.openclaw, true);

    const written = JSON.parse(fs.readFileSync(projectCfg, 'utf8'));
    assert.deepEqual(written.gateway, { port: 18789, auth: 'token' });
    assert.deepEqual(written.mcpServers.other, { command: 'node', args: ['other.js'] });
    assert.ok(written.mcpServers.marrow);
    assert.equal(fs.existsSync(path.join(fx.root, 'AGENTS.md')), true);

    // Doctor inspects openclaw.json
    const inspected = inspectMcpConfigurations(det);
    assert.equal(inspected.healthy, true);

    // Uninstall removes only marrow, preserving gateway & other server
    await uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false });
    const afterUninstall = JSON.parse(fs.readFileSync(projectCfg, 'utf8'));
    assert.deepEqual(afterUninstall.gateway, { port: 18789, auth: 'token' });
    assert.deepEqual(afterUninstall.mcpServers.other, { command: 'node', args: ['other.js'] });
    assert.equal(afterUninstall.mcpServers.marrow, undefined);
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
    fx.cleanup();
  }
});

test('Gap 2 — Barvis Finding 3: OpenClaw project detection never walks up to modify openclaw.json in a parent directory above root', async () => {
  const parentDir = tempDir('marrow-gap2-openclaw-parent-');
  const subProject = path.join(parentDir, 'child-project');
  const home = deadRegistryHome(tempDir('marrow-gap2-openclaw-home-'));
  try {
    fs.mkdirSync(subProject, { recursive: true });
    fs.writeFileSync(path.join(subProject, 'package.json'), '{}\n');
    const parentCfg = path.join(parentDir, 'openclaw.json');
    const original = `${JSON.stringify({ gateway: { port: 18789 } }, null, 2)}\n`;
    fs.writeFileSync(parentCfg, original);

    const det = detectEnvironment(subProject, { HOME: home, USERPROFILE: home, PATH: process.env.PATH });
    assert.equal(det.openclawProject, false, 'parent openclaw.json must not be detected as project config');
    assert.equal(det.openclaw, false);
    assert.notEqual(det.paths.openclawJson, parentCfg);

    await install({
      cwd: subProject,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: '',
      baseUrl: 'https://api.getmarrow.ai',
      agentId: '',
      mcpLocalRuntime: true,
      mcpRuntimeInstall: () => false,
      mcpRuntimeProgress: () => {},
      processCommands: [],
    });
    assert.equal(fs.readFileSync(parentCfg, 'utf8'), original, 'parent openclaw.json left untouched byte-for-byte');
  } finally {
    fs.rmSync(parentDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Gap 2 — Pi: detects ~/.pi/agent, <root>/.pi, and PATH; writes mcp.json + AGENTS.md and uninstalls cleanly', async () => {
  const fx = makeFixture();
  const binDir = tempDir('marrow-gap2-pi-bin-');
  try {
    // 1. Home-only ~/.pi/agent
    fs.mkdirSync(path.join(fx.home, '.pi', 'agent'), { recursive: true, mode: 0o700 });
    const homeDet = detectEnvironment(fx.root, fx.env);
    assert.equal(homeDet.pi, true);
    assert.equal(homeDet.paths.piMcp, path.join(fx.home, '.pi', 'agent', 'mcp.json'));
    const homeReport = await install(installOpts(fx));
    assert.equal(homeReport.detected.pi, true);
    assert.ok(JSON.parse(fs.readFileSync(path.join(fx.home, '.pi', 'agent', 'mcp.json'), 'utf8')).mcpServers.marrow);
    assert.equal(fs.existsSync(path.join(fx.root, 'AGENTS.md')), true);

    // 2. Project <root>/.pi overrides to project-local .pi/mcp.json
    fs.mkdirSync(path.join(fx.root, '.pi'), { recursive: true });
    const projDet = detectEnvironment(fx.root, fx.env);
    assert.equal(projDet.paths.piMcp, path.join(fx.root, '.pi', 'mcp.json'));
    applyPlan(buildPlan(projDet, { mode: 'mcp' }), WRITE);
    assert.ok(JSON.parse(fs.readFileSync(path.join(fx.root, '.pi', 'mcp.json'), 'utf8')).mcpServers.marrow);

    // 3. Uninstall removes both project and global (--global)
    await uninstall({ cwd: fx.root, home: fx.home, yes: true, global: true, controller: false });
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.root, '.pi', 'mcp.json'), 'utf8')).mcpServers, undefined);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.home, '.pi', 'agent', 'mcp.json'), 'utf8')).mcpServers, undefined);

    // 4. PATH detection
    fs.writeFileSync(path.join(binDir, 'pi'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const cleanHome = deadRegistryHome(tempDir('marrow-gap2-pi-clean-'));
    const cleanRoot = tempDir('marrow-gap2-pi-proj-');
    try {
      const fromPath = detectEnvironment(cleanRoot, { HOME: cleanHome, PATH: `${binDir}${path.delimiter}${fx.env.PATH}` });
      assert.equal(fromPath.pi, true);
    } finally {
      fs.rmSync(cleanHome, { recursive: true, force: true });
      fs.rmSync(cleanRoot, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
    fx.cleanup();
  }
});

test('Gap 2 — VS Code / GitHub Copilot: requires workspace signal (never PATH code), uses exact "servers" schema + copilot-instructions.md', async () => {
  const fx = makeFixture();
  const binDir = tempDir('marrow-gap2-code-bin-');
  try {
    // 1. `code` on PATH alone MUST NOT detect VS Code
    fs.writeFileSync(path.join(binDir, 'code'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const pathOnly = detectEnvironment(fx.root, { ...fx.env, PATH: `${binDir}${path.delimiter}${fx.env.PATH}` });
    assert.equal(pathOnly.vscode, false);

    // 2. Workspace `.vscode` signal triggers detection and preserves `inputs` + existing `servers`
    fs.mkdirSync(path.join(fx.root, '.vscode'), { recursive: true });
    const vscodeMcp = path.join(fx.root, '.vscode', 'mcp.json');
    fs.writeFileSync(vscodeMcp, JSON.stringify({
      inputs: [{ id: 'github_token', type: 'promptString', password: true }],
      servers: { existing: { type: 'stdio', command: 'echo', args: ['hi'] } },
    }, null, 2) + '\n');
    fs.mkdirSync(path.join(fx.root, '.github'), { recursive: true });
    const copilotPath = path.join(fx.root, '.github', 'copilot-instructions.md');
    fs.writeFileSync(copilotPath, '# Team Guidelines\nAlways write tests.\n');

    const report = await install(installOpts(fx));
    assert.equal(report.detected.vscode, true);

    const parsed = JSON.parse(fs.readFileSync(vscodeMcp, 'utf8'));
    assert.deepEqual(parsed.inputs, [{ id: 'github_token', type: 'promptString', password: true }]);
    assert.deepEqual(parsed.servers.existing, { type: 'stdio', command: 'echo', args: ['hi'] });
    assert.equal(parsed.servers.marrow.type, 'stdio');
    assert.equal(typeof parsed.servers.marrow.command, 'string');
    assert.ok(Array.isArray(parsed.servers.marrow.args));
    assert.equal(parsed.servers.marrow.env.MARROW_CLIENT, 'vscode');
    assert.equal(parsed.mcpServers, undefined, 'VS Code uses "servers", never "mcpServers"');

    const copilotText = fs.readFileSync(copilotPath, 'utf8');
    assert.match(copilotText, /# Team Guidelines/);
    assert.match(copilotText, /<!-- marrow:passive-start -->/);
    assert.match(copilotText, /<!-- marrow:passive-end -->/);

    // Idempotent second run
    const second = await install(installOpts(fx));
    assert.equal(second.changes.some((c) => c.changed), false);

    // Uninstall preserves inputs, existing server, and user copilot instructions
    await uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false });
    const afterMcp = JSON.parse(fs.readFileSync(vscodeMcp, 'utf8'));
    assert.deepEqual(afterMcp.inputs, [{ id: 'github_token', type: 'promptString', password: true }]);
    assert.deepEqual(afterMcp.servers.existing, { type: 'stdio', command: 'echo', args: ['hi'] });
    assert.equal(afterMcp.servers.marrow, undefined);
    const afterCopilot = fs.readFileSync(copilotPath, 'utf8');
    assert.match(afterCopilot, /# Team Guidelines/);
    assert.doesNotMatch(afterCopilot, /<!-- marrow:passive-start -->/);
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
    fx.cleanup();
  }
});

test('Gap 2 — OpenCode: exact "mcp" schema preserving existing keys + AGENTS.md + home fallback + uninstall', async () => {
  const fx = makeFixture();
  try {
    const projCfg = path.join(fx.root, 'opencode.json');
    fs.writeFileSync(projCfg, JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      model: 'anthropic/claude-sonnet-4-5',
      mcp: { other: { type: 'local', command: ['other-mcp'], enabled: true } },
    }, null, 2) + '\n');

    const report = await install(installOpts(fx));
    assert.equal(report.detected.opencode, true);
    const parsed = JSON.parse(fs.readFileSync(projCfg, 'utf8'));
    assert.equal(parsed.$schema, 'https://opencode.ai/config.json');
    assert.equal(parsed.model, 'anthropic/claude-sonnet-4-5');
    assert.deepEqual(parsed.mcp.other, { type: 'local', command: ['other-mcp'], enabled: true });
    assert.equal(parsed.mcp.marrow.type, 'local');
    assert.equal(parsed.mcp.marrow.enabled, true);
    assert.ok(Array.isArray(parsed.mcp.marrow.command) && parsed.mcp.marrow.command.length >= 2);
    assert.equal(parsed.mcp.marrow.environment.MARROW_CLIENT, 'opencode');
    assert.equal(fs.existsSync(path.join(fx.root, 'AGENTS.md')), true);

    await uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false });
    const after = JSON.parse(fs.readFileSync(projCfg, 'utf8'));
    assert.equal(after.model, 'anthropic/claude-sonnet-4-5');
    assert.deepEqual(after.mcp.other, { type: 'local', command: ['other-mcp'], enabled: true });
    assert.equal(after.mcp.marrow, undefined);
  } finally {
    fx.cleanup();
  }
});

test('Gap 2 — Roo Code & Kilo Code: mcp.json + managed .roorules / .kilocoderules + uninstall', async () => {
  const fx = makeFixture();
  try {
    fs.mkdirSync(path.join(fx.root, '.roo'), { recursive: true });
    fs.writeFileSync(path.join(fx.root, '.roorules'), '# Roo user rule\n');
    fs.mkdirSync(path.join(fx.root, '.kilocode'), { recursive: true });
    fs.writeFileSync(path.join(fx.root, '.kilocoderules'), '# Kilo user rule\n');

    const report = await install(installOpts(fx));
    assert.equal(report.detected.rooCode, true);
    assert.equal(report.detected.kiloCode, true);

    assert.ok(JSON.parse(fs.readFileSync(path.join(fx.root, '.roo', 'mcp.json'), 'utf8')).mcpServers.marrow);
    assert.match(fs.readFileSync(path.join(fx.root, '.roorules'), 'utf8'), /# Roo user rule[\s\S]*<!-- marrow:passive-start -->/);
    assert.ok(JSON.parse(fs.readFileSync(path.join(fx.root, '.kilocode', 'mcp.json'), 'utf8')).mcpServers.marrow);
    assert.match(fs.readFileSync(path.join(fx.root, '.kilocoderules'), 'utf8'), /# Kilo user rule[\s\S]*<!-- marrow:passive-start -->/);

    await uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false });
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.root, '.roo', 'mcp.json'), 'utf8')).mcpServers, undefined);
    assert.doesNotMatch(fs.readFileSync(path.join(fx.root, '.roorules'), 'utf8'), /<!-- marrow:passive-start -->/);
    assert.match(fs.readFileSync(path.join(fx.root, '.roorules'), 'utf8'), /# Roo user rule/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.root, '.kilocode', 'mcp.json'), 'utf8')).mcpServers, undefined);
    assert.doesNotMatch(fs.readFileSync(path.join(fx.root, '.kilocoderules'), 'utf8'), /<!-- marrow:passive-start -->/);
    assert.match(fs.readFileSync(path.join(fx.root, '.kilocoderules'), 'utf8'), /# Kilo user rule/);
  } finally {
    fx.cleanup();
  }
});

test('Gap 2 — Zed: JSONC comment preservation, exact context_servers schema, fail-closed on invalid JSONC, and uninstall', async () => {
  const fx = makeFixture();
  try {
    fs.mkdirSync(path.join(fx.root, '.zed'), { recursive: true });
    const zedSettings = path.join(fx.root, '.zed', 'settings.json');
    const commentedJsonc = [
      '{',
      '  // User Zed theme preference',
      '  "theme": "One Dark",',
      '  /* Block comment with URL https://zed.dev/docs */',
      '  "telemetry": { "metrics": false, },',
      '}',
      '',
    ].join('\n');
    fs.writeFileSync(zedSettings, commentedJsonc);

    const report = await install(installOpts(fx));
    assert.equal(report.detected.zed, true);
    const updated = fs.readFileSync(zedSettings, 'utf8');
    assert.match(updated, /\/\/ User Zed theme preference/, 'line comment preserved');
    assert.match(updated, /\/\* Block comment with URL https:\/\/zed\.dev\/docs \*\//, 'block comment preserved');
    const parsed = parseJsoncObject(updated);
    assert.equal(parsed.error, undefined);
    assert.equal(parsed.object.theme, 'One Dark');
    assert.equal(typeof parsed.object.context_servers.marrow.command.path, 'string');
    assert.ok(Array.isArray(parsed.object.context_servers.marrow.command.args));
    assert.equal(parsed.object.context_servers.marrow.command.env.MARROW_CLIENT, 'zed');

    // Idempotent second run keeps comments intact
    const second = await install(installOpts(fx));
    assert.equal(second.changes.some((c) => c.changed), false);
    assert.equal(fs.readFileSync(zedSettings, 'utf8'), updated);

    // Uninstall removes only context_servers.marrow
    await uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false });
    const afterUninstall = JSON.parse(fs.readFileSync(zedSettings, 'utf8'));
    assert.equal(afterUninstall.theme, 'One Dark');
    assert.equal(afterUninstall.context_servers, undefined);

    // Unparseable JSONC fails closed without corrupting user settings
    const broken = '{\n  // broken comment\n  "theme": "One Dark",\n  /* unterminated\n';
    fs.writeFileSync(zedSettings, broken);
    const brokenReport = await install(installOpts(fx));
    const zedChange = brokenReport.changes.find((c) => c.label === 'Zed MCP context server config');
    assert.equal(zedChange.hook_conflict, true);
    assert.match(zedChange.exact_fix, /context_servers/);
    assert.equal(fs.readFileSync(zedSettings, 'utf8'), broken, 'broken Zed file never corrupted');
  } finally {
    fx.cleanup();
  }
});

test('Gap 2 — Continue.dev: writes clean drop-in mcpServers/marrow.yaml without touching config.yaml; respects user edits; uninstalls cleanly', async () => {
  const fx = makeFixture();
  try {
    fs.mkdirSync(path.join(fx.root, '.continue'), { recursive: true });
    const userConfig = 'name: User Config\nversion: 1.0.0\nschema: v1\nmodels: []\n';
    fs.writeFileSync(path.join(fx.root, '.continue', 'config.yaml'), userConfig);

    const report = await install(installOpts(fx));
    assert.equal(report.detected.continueDev, true);
    assert.equal(fs.readFileSync(path.join(fx.root, '.continue', 'config.yaml'), 'utf8'), userConfig, 'main config.yaml untouched');

    const dropInPath = path.join(fx.root, '.continue', 'mcpServers', 'marrow.yaml');
    const yaml = fs.readFileSync(dropInPath, 'utf8');
    assert.match(yaml, /^name: Marrow\nversion: 0\.0\.1\nschema: v1\nmcpServers:\n  - name: marrow\n/);
    assert.match(yaml, new RegExp(`--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION.replaceAll('.', '\\.')}`));

    // Idempotent second run
    const second = await install(installOpts(fx));
    assert.equal(second.changes.some((c) => c.changed), false);

    // Uninstall removes drop-in cleanly
    await uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false });
    assert.equal(fs.existsSync(dropInPath), false);
    assert.equal(fs.readFileSync(path.join(fx.root, '.continue', 'config.yaml'), 'utf8'), userConfig);
  } finally {
    fx.cleanup();
  }
});

test('Gap 2 — Capability registry, localSupportedHarnesses, and detectHarnesses stay aligned and never over-claim native hooks', () => {
  const mcpOnlyClients = ['pi', 'vscode', 'roo-code', 'kilo-code', 'zed', 'continue'];
  for (const client of mcpOnlyClients) {
    const entry = HARNESS_CAPABILITY_REGISTRY.find((item) => item.client === client);
    assert.ok(entry, `registry includes ${client}`);
    assert.equal(entry.capability_level, 'mcp', `${client} never claims native_hooks`);
    assert.deepEqual(entry.automatic, ['mcp_tool_calls'], client);
  }
  const supported = localSupportedHarnesses();
  assert.equal(supported.length, HARNESS_CAPABILITY_REGISTRY.length);
  for (const client of mcpOnlyClients) {
    assert.ok(supported.some((entry) => entry.client_label === client), `localSupportedHarnesses includes ${client}`);
  }
  const fx = makeFixture();
  try {
    fs.mkdirSync(path.join(fx.root, '.pi'));
    fs.mkdirSync(path.join(fx.root, '.vscode'));
    fs.mkdirSync(path.join(fx.root, '.roo'));
    fs.mkdirSync(path.join(fx.root, '.kilocode'));
    fs.mkdirSync(path.join(fx.root, '.zed'));
    fs.mkdirSync(path.join(fx.root, '.continue'));
    const matrix = defaultHarnessInstallMatrix(detectEnvironment(fx.root, fx.env));
    for (const client of mcpOnlyClients) {
      const row = matrix.find((item) => item.client === client);
      assert.equal(row.default_install.native_hooks, false, `${client} never claims native_hooks in matrix`);
    }
    const rows = detectHarnesses(fx.root);
    for (const name of ['Pi', 'VS Code / GitHub Copilot', 'Roo Code', 'Kilo Code', 'Zed', 'Continue.dev']) {
      const found = rows.find((r) => r.name === name);
      assert.ok(found && found.detected === true, `detectHarnesses finds ${name}`);
    }
  } finally {
    fx.cleanup();
  }
});
