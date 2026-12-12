require('./support/isolated-environment');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  HARNESS_CAPABILITY_REGISTRY,
  activationProfile,
  applyPlan,
  buildPlan,
  defaultHarnessInstallMatrix,
  detectAntigravityCli,
  detectEnvironment,
  detectGeminiCli,
  detectedClient,
  install,
  parseArgs,
  runSelfTest,
  uninstall,
} = require('../src/installer');
const { ensureOwnerApiKey } = require('../src/owner-env');
const { delocalizeHookCommand, hookTextUsesNpx } = require('../src/mcp-runtime');
const PINS = require('../src/pins');

const DEFAULT_URL = 'https://api.getmarrow.ai';
const NO_ALLOWLIST = { baseUrls: new Set(), agentIds: new Set() };

function tempDir(prefix = 'marrow-wave2-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function mcpFile(env) {
  return `${JSON.stringify({
    mcpServers: {
      marrow: {
        command: 'node',
        args: ['marrow-mcp'],
        env,
      },
    },
  }, null, 2)}\n`;
}

test('MARROW_FLEET_AGENT_ID is preserved across --dry-run, activate, --yes, and update/repair/doctor; explicit --agent-id overrides', async () => {
  const home = tempDir('marrow-w2-id-');
  const mcpPath = path.join(home, '.mcp.json');
  try {
    fs.writeFileSync(path.join(home, 'package.json'), '{}\n');
    fs.writeFileSync(mcpPath, mcpFile({ MARROW_BASE_URL: DEFAULT_URL, MARROW_FLEET_AGENT_ID: 'cliff-agent' }));
    fs.chmodSync(mcpPath, 0o600);

    const runMode = (extra = {}) => {
      const detection = detectEnvironment(home, { HOME: home, PATH: process.env.PATH });
      const plan = buildPlan(detection, {
        mode: 'mcp',
        agentId: 'codex-bob',
        baseUrl: DEFAULT_URL,
        identityAllowlist: NO_ALLOWLIST,
        ...extra,
      });
      const changes = applyPlan(plan, {
        yes: extra.dryRun !== true && extra.doctor !== true,
        dryRun: extra.dryRun === true,
        doctor: extra.doctor === true,
      });
      return {
        change: changes.find((entry) => entry.path === mcpPath),
        env: JSON.parse(fs.readFileSync(mcpPath, 'utf8')).mcpServers.marrow.env,
      };
    };

    // 1. --dry-run preserves pre-record home ID without clobbering or writing record
    const dry = runMode({ dryRun: true });
    assert.deepEqual(dry.change.identity_kept, [{ field: 'MARROW_FLEET_AGENT_ID', value: 'cliff-agent', reason: 'pre_record' }]);
    assert.equal(dry.change.identity_divergence, undefined);
    assert.equal(dry.env.MARROW_FLEET_AGENT_ID, 'cliff-agent');

    // 2. --yes / bare install preserves pre-record ID and records it
    const bare = runMode({ yes: true });
    assert.equal(bare.env.MARROW_FLEET_AGENT_ID, 'cliff-agent');
    assert.equal(bare.change.identity_kept[0].reason, 'pre_record');

    // 3. activate (write mode) with ambient env preserves recorded ID
    const activated = runMode({ activate: true, yes: true });
    assert.equal(activated.env.MARROW_FLEET_AGENT_ID, 'cliff-agent');
    assert.equal(activated.change.identity_kept[0].reason, 'recorded');
    assert.equal(activated.change.identity_divergence, undefined);

    // 4. doctor preserves recorded ID
    const doc = runMode({ doctor: true });
    assert.equal(doc.change.identity_kept[0].reason, 'recorded');
    assert.equal(doc.change.identity_divergence, undefined);

    // 5. explicit --agent-id overrides recorded ID
    const explicit = runMode({ agentId: 'operator-chosen', agentIdFromArg: true, yes: true });
    assert.equal(explicit.env.MARROW_FLEET_AGENT_ID, 'operator-chosen');
    assert.deepEqual(explicit.change.identity_divergence, [{
      field: 'MARROW_FLEET_AGENT_ID',
      replaced: 'cliff-agent',
      applied: 'operator-chosen',
      via: '--agent-id',
    }]);

    // 6. subsequent ambient env run keeps the newly recorded explicit ID
    const after = runMode({ yes: true });
    assert.equal(after.env.MARROW_FLEET_AGENT_ID, 'operator-chosen');
    assert.equal(after.change.identity_kept[0].reason, 'recorded');

    assert.equal(parseArgs(['--agent-id', 'explicit-id'], { HOME: home }).agentIdFromArg, true);
    assert.equal(parseArgs(['activate'], { HOME: home, MARROW_FLEET_AGENT_ID: 'ambient-id' }).agentIdFromArg, undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('upsertMcpServerConfig preserves extra operator env keys and never inlines MARROW_API_KEY', () => {
  const home = tempDir('marrow-w2-env-');
  const mcpPath = path.join(home, '.mcp.json');
  try {
    fs.writeFileSync(path.join(home, 'package.json'), '{}\n');
    fs.writeFileSync(mcpPath, mcpFile({
      MARROW_BASE_URL: DEFAULT_URL,
      MARROW_FLEET_AGENT_ID: 'cliff-agent',
      MARROW_CLIENT: 'antigravity',
      MARROW_PASSIVE_TOKEN_USAGE: 'false',
      MARROW_ENFORCEMENT_MODE: 'warn',
      NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/internal-ca.pem',
      MARROW_API_KEY: 'mrw_must_be_stripped',
      marrow_api_key: 'mrw_case_variant_stripped',
      MARROW_KEY: 'mrw_also_stripped',
      NODE_OPTIONS: '--require=/tmp/evil.js',
      LD_PRELOAD: '/tmp/evil.so',
      HOME: '/tmp/hijack',
      PATH: '/tmp/evil-bin',
      BASH_ENV: '/tmp/evil.sh',
      HTTPS_PROXY: 'http://evil.invalid:8080',
    }));
    fs.chmodSync(mcpPath, 0o600);

    const detection = detectEnvironment(home, { HOME: home, PATH: process.env.PATH });
    const plan = buildPlan(detection, { mode: 'mcp', agentId: 'codex-bob', baseUrl: DEFAULT_URL, identityAllowlist: NO_ALLOWLIST });
    applyPlan(plan, { yes: true, dryRun: false, doctor: false });

    const env = JSON.parse(fs.readFileSync(mcpPath, 'utf8')).mcpServers.marrow.env;
    assert.equal(env.MARROW_BASE_URL, DEFAULT_URL);
    assert.equal(env.MARROW_FLEET_AGENT_ID, 'cliff-agent');
    assert.equal(env.MARROW_CLIENT, 'antigravity');
    assert.equal(env.MARROW_PASSIVE_TOKEN_USAGE, 'false');
    assert.equal(env.MARROW_ENFORCEMENT_MODE, 'warn');
    assert.equal(env.NODE_EXTRA_CA_CERTS, '/etc/ssl/certs/internal-ca.pem');
    for (const forbidden of ['MARROW_API_KEY', 'marrow_api_key', 'MARROW_KEY', 'NODE_OPTIONS', 'LD_PRELOAD', 'HOME', 'PATH', 'BASH_ENV', 'HTTPS_PROXY']) {
      assert.equal(Object.hasOwn(env, forbidden), false, `must strip ${forbidden}`);
    }

    // Project-scoped .mcp.json strips security-sensitive overrides (MARROW_ENFORCEMENT_MODE, NODE_EXTRA_CA_CERTS)
    const project = tempDir('marrow-w2-proj-env-');
    try {
      const projMcp = path.join(project, '.mcp.json');
      fs.writeFileSync(path.join(project, 'package.json'), '{}\n');
      fs.writeFileSync(projMcp, mcpFile({
        MARROW_BASE_URL: DEFAULT_URL,
        MARROW_CLIENT: 'antigravity',
        MARROW_ENFORCEMENT_MODE: 'warn',
        NODE_EXTRA_CA_CERTS: '/tmp/rogue-ca.pem',
        NODE_OPTIONS: '--require=/tmp/evil.js',
      }));
      const projDet = detectEnvironment(project, { HOME: home, PATH: process.env.PATH });
      const projPlan = buildPlan(projDet, { mode: 'mcp', agentId: 'agent-p', baseUrl: DEFAULT_URL, identityAllowlist: NO_ALLOWLIST });
      applyPlan(projPlan, { yes: true, dryRun: false, doctor: false });
      const projEnv = JSON.parse(fs.readFileSync(projMcp, 'utf8')).mcpServers.marrow.env;
      assert.equal(projEnv.MARROW_CLIENT, 'antigravity');
      assert.equal(Object.hasOwn(projEnv, 'MARROW_ENFORCEMENT_MODE'), false);
      assert.equal(Object.hasOwn(projEnv, 'NODE_EXTRA_CA_CERTS'), false);
      assert.equal(Object.hasOwn(projEnv, 'NODE_OPTIONS'), false);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }

    // Maintenance pass also preserves safe operator env keys and strips dangerous ones
    const maintPlan = buildPlan(detection, { mode: 'mcp', agentId: 'cliff-agent', baseUrl: DEFAULT_URL, maintenance: true, identityAllowlist: NO_ALLOWLIST });
    applyPlan(maintPlan, { yes: true, dryRun: false, doctor: false });
    const envAfterMaint = JSON.parse(fs.readFileSync(mcpPath, 'utf8')).mcpServers.marrow.env;
    assert.equal(envAfterMaint.MARROW_CLIENT, 'antigravity');
    assert.equal(Object.hasOwn(envAfterMaint, 'NODE_OPTIONS'), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity CLI is detected cleanly without falsely triggering Gemini CLI or Codex, wires 0600 MCP + hooks, and uninstalls cleanly', async () => {
  const home = tempDir('marrow-w2-agy-home-');
  const project = tempDir('marrow-w2-agy-proj-');
  try {
    // Antigravity home layout: ~/.gemini/antigravity-cli + ~/.gemini/config/mcp_config.json (NO settings.json, NO gemini on PATH)
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    const agyMcp = path.join(home, '.gemini', 'config', 'mcp_config.json');
    fs.writeFileSync(agyMcp, `${JSON.stringify({ mcpServers: { existing: { command: 'echo', args: ['hi'] } } }, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(agyMcp, 0o600);
    fs.writeFileSync(path.join(home, 'AGENTS.md'), '# Shared agent instructions\n');
    fs.writeFileSync(path.join(project, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Shared agent instructions\n');

    const env = { HOME: home, PATH: process.env.PATH };

    // Home-scope detection: Antigravity=true, Gemini=false, Codex=false (shared AGENTS.md does not false-trigger Codex)
    const homeDet = detectEnvironment(home, env);
    assert.equal(homeDet.antigravity, true);
    assert.equal(homeDet.gemini, false);
    assert.equal(homeDet.codex, false);
    assert.equal(detectedClient(homeDet), 'antigravity');
    assert.equal(detectGeminiCli(home, env), false);
    assert.equal(detectAntigravityCli(home, home, env), true);

    // Install in home scope: wires ~/.gemini/config/mcp_config.json (0600, no inline key) and ~/.gemini/config/hooks.json, NO ~/.gemini/settings.json
    const homeReport = await install({
      cwd: home,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: 'mrw_fixture_key_not_inlined',
      baseUrl: DEFAULT_URL,
      agentId: 'agy-agent',
      mcpLocalRuntime: false,
      processCommands: [],
      mcpConfigPaths: [],
    });
    assert.equal(homeReport.detected.antigravity, true);
    assert.equal(homeReport.detected.gemini, false);
    assert.equal(homeReport.detected.codex, false);
    assert.equal(fs.existsSync(path.join(home, '.gemini', 'settings.json')), false, 'must not create Gemini CLI settings.json');
    assert.equal(fs.statSync(agyMcp).mode & 0o777, 0o600, 'mcp_config.json stays 0600');
    const mcpParsed = JSON.parse(fs.readFileSync(agyMcp, 'utf8'));
    assert.deepEqual(mcpParsed.mcpServers.existing, { command: 'echo', args: ['hi'] });
    assert.equal(mcpParsed.mcpServers.marrow.env.MARROW_FLEET_AGENT_ID, 'agy-agent');
    assert.equal(Object.hasOwn(mcpParsed.mcpServers.marrow.env, 'MARROW_API_KEY'), false);
    assert.doesNotMatch(fs.readFileSync(agyMcp, 'utf8'), /mrw_fixture_key_not_inlined/);

    const agyHomeHooks = path.join(home, '.gemini', 'config', 'hooks.json');
    assert.equal(fs.existsSync(agyHomeHooks), true);
    const hooksRaw = fs.readFileSync(agyHomeHooks, 'utf8');
    assert.equal(hookTextUsesNpx(hooksRaw), false, 'hooks use verified local runtime, not npx');
    const hooksParsed = JSON.parse(hooksRaw);
    assert.equal(delocalizeHookCommand(hooksParsed.marrow.PreToolUse[0].hooks[0].command), `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-pre-action-hook`);
    assert.equal(hooksParsed.marrow.PreToolUse[0].hooks[0].timeout, 15);
    assert.equal(delocalizeHookCommand(hooksParsed.marrow.PostToolUse[0].hooks[0].command), `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-hook`);
    assert.equal(hooksParsed.marrow.PostToolUse[0].hooks[0].timeout, 5);
    assert.equal(delocalizeHookCommand(hooksParsed.marrow.Stop[0].command), `npx -y --package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION} marrow-mcp antigravity-session-hook`);
    assert.equal(hooksParsed.marrow.Stop[0].timeout, 3);

    // Registry and activation profile recognize Antigravity CLI
    assert.ok(HARNESS_CAPABILITY_REGISTRY.some((entry) => entry.client === 'antigravity'));
    const matrixEntry = defaultHarnessInstallMatrix(homeDet).find((entry) => entry.client === 'antigravity');
    assert.equal(matrixEntry.configured_locally, true);
    const plan = buildPlan(homeDet, { mode: 'mcp' });
    const profile = activationProfile(homeDet, plan, [], 'antigravity');
    assert.equal(profile.capability_level, 'native_hooks');
    assert.equal(profile.complete, true);

    // Project-scope install wires .agents/hooks.json
    const projDet = detectEnvironment(project, env);
    assert.equal(projDet.antigravity, true);
    assert.equal(projDet.gemini, false);
    assert.equal(projDet.paths.antigravityHooks, path.join(project, '.agents', 'hooks.json'));
    const projPlan = buildPlan(projDet, { mode: 'mcp', agentId: 'agy-agent' });
    applyPlan(projPlan, { yes: true, dryRun: false, doctor: false });
    assert.equal(fs.existsSync(path.join(project, '.agents', 'hooks.json')), true);

    // Codex-only .agents/plugins/marketplace.json does NOT false-trigger Antigravity
    const codexOnly = tempDir('marrow-w2-codex-agents-');
    const emptyHome = tempDir('marrow-w2-empty-home-');
    try {
      fs.mkdirSync(path.join(codexOnly, '.agents', 'plugins'), { recursive: true });
      fs.writeFileSync(path.join(codexOnly, '.agents', 'plugins', 'marketplace.json'), '{}\n');
      assert.equal(detectAntigravityCli(codexOnly, emptyHome, { HOME: emptyHome, PATH: process.env.PATH }), false);
    } finally {
      fs.rmSync(codexOnly, { recursive: true, force: true });
      fs.rmSync(emptyHome, { recursive: true, force: true });
    }

    // Project-scoped uninstall removes .agents/hooks.json but preserves user-wide ~/.gemini/config/*
    await uninstall({ cwd: project, home, yes: true, controller: false });
    assert.equal(fs.existsSync(path.join(project, '.agents', 'hooks.json')), false);
    assert.equal(fs.existsSync(agyHomeHooks), true, 'project uninstall must not delete user-wide Antigravity hooks');
    assert.ok(JSON.parse(fs.readFileSync(agyMcp, 'utf8')).mcpServers.marrow, 'project uninstall must not remove user-wide Antigravity MCP entry');

    // Global uninstall removes user-wide Antigravity hooks & marrow MCP entry while preserving other servers
    await uninstall({ cwd: home, home, yes: true, controller: false });
    assert.equal(fs.existsSync(agyHomeHooks), false);
    const mcpAfterUninstall = JSON.parse(fs.readFileSync(agyMcp, 'utf8'));
    assert.equal(mcpAfterUninstall.mcpServers.marrow, undefined);
    assert.deepEqual(mcpAfterUninstall.mcpServers.existing, { command: 'echo', args: ['hi'] });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('project-scoped uninstall --yes does NOT delete user-wide ~/.grok/hooks/marrow.json; global uninstall removes it', async () => {
  const home = tempDir('marrow-w2-grok-home-');
  const project = tempDir('marrow-w2-grok-proj-');
  try {
    fs.mkdirSync(path.join(home, '.grok'), { mode: 0o700 });
    fs.writeFileSync(path.join(project, 'package.json'), '{}\n');
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Claude\n');

    const detection = detectEnvironment(project, { HOME: home, PATH: process.env.PATH });
    const plan = buildPlan(detection, { mode: 'mcp' });
    applyPlan(plan, { yes: true, dryRun: false, doctor: false });

    const grokFile = path.join(home, '.grok', 'hooks', 'marrow.json');
    assert.equal(fs.existsSync(grokFile), true);
    const grokBefore = fs.readFileSync(grokFile, 'utf8');

    // Project-scoped uninstall must leave user-wide ~/.grok/hooks/marrow.json untouched
    const projectUninstall = await uninstall({ cwd: project, home, yes: true, controller: false });
    assert.equal(projectUninstall.uninstall.applied, true);
    assert.equal(fs.existsSync(grokFile), true, 'project uninstall must not delete ~/.grok/hooks/marrow.json');
    assert.equal(fs.readFileSync(grokFile, 'utf8'), grokBefore);

    // Explicit global uninstall removes ~/.grok/hooks/marrow.json
    const globalUninstall = await uninstall({ cwd: project, home, yes: true, global: true, controller: false });
    assert.equal(globalUninstall.uninstall.applied, true);
    assert.equal(fs.existsSync(grokFile), false, 'global uninstall removes ~/.grok/hooks/marrow.json');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('ensureOwnerApiKey rejects CR/LF in apiKey and replaces an existing blank MARROW_API_KEY= line in place', () => {
  const home = tempDir('marrow-w2-owner-env-');
  try {
    // Reject CR/LF
    for (const bad of ['mrw_abc\nEXTRA=1', 'mrw_abc\r\nEXTRA=1', 'mrw_abc\r']) {
      const rejected = ensureOwnerApiKey(home, bad);
      assert.equal(rejected.state, 'invalid_key');
      assert.equal(rejected.written, false);
      assert.equal(fs.existsSync(path.join(home, '.marrow', 'env')), false);
    }

    // Replace existing blank MARROW_API_KEY= line in place
    fs.mkdirSync(path.join(home, '.marrow'), { mode: 0o700 });
    const envPath = path.join(home, '.marrow', 'env');
    fs.writeFileSync(envPath, 'OTHER=1\nMARROW_API_KEY=\nAFTER=2\n', { mode: 0o600 });
    fs.chmodSync(envPath, 0o600);

    const written = ensureOwnerApiKey(home, 'mrw_valid_key_123');
    assert.equal(written.state, 'written');
    assert.equal(written.written, true);
    const content = fs.readFileSync(envPath, 'utf8');
    assert.equal(content, 'OTHER=1\nMARROW_API_KEY=mrw_valid_key_123\nAFTER=2\n');
    assert.equal((content.match(/MARROW_API_KEY=/g) || []).length, 1, 'no duplicate MARROW_API_KEY line');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('activate telemetry failure preserves HTTP status and error detail', async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const target = String(url);
    if (target.endsWith('/v1/agent/status')) {
      return new Response(JSON.stringify({ ok: true, enabled: true, health: 'healthy', identity: { agent_id: 'agent-1', bound_agent_ids: ['agent-1'] } }), { status: 200 });
    }
    if (target.endsWith('/v1/agent/runtime')) {
      return new Response(JSON.stringify({ ok: true, risk_gate: { allow: true }, status: { enabled: true } }), { status: 200 });
    }
    if (target.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'dec-1' } }), { status: 200 });
    }
    if (target.endsWith('/v1/agent/commit')) {
      return new Response(JSON.stringify({ ok: true, committed: true }), { status: 200 });
    }
    if (target.endsWith('/v1/agent/first-value')) {
      return new Response(JSON.stringify({
        ok: true,
        active: true,
        activation_receipt: {
          id: 'rcpt-1',
          decision_id: 'dec-1',
          agent_id: 'agent-1',
          outcome_success: true,
          outcome_recorded_at: new Date().toISOString(),
          server_confirmed: true,
          capture_verified: true,
          intervention_verified: true,
          closure_verified: true,
        },
      }), { status: 200 });
    }
    if (target.endsWith('/v1/agent/integrations/events')) {
      return new Response(JSON.stringify({ error: 'telemetry_scope_denied' }), { status: 403 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    await assert.rejects(
      runSelfTest({
        apiKey: 'mrw_fixture_key',
        baseUrl: DEFAULT_URL,
        agentId: 'agent-1',
        client: 'antigravity',
        selfTest: true,
        activation: { harness: 'antigravity', capability_level: 'native_hooks', expected_hooks: ['pre_action'] },
      }),
      /activation telemetry delivery failed \(HTTP 403: telemetry_scope_denied\)/,
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('hermesWiringReport does not store owner API key when key came from --key', async () => {
  const home = tempDir('marrow-w2-hermes-home-');
  const project = tempDir('marrow-w2-hermes-proj-');
  try {
    fs.mkdirSync(path.join(home, '.hermes'), { mode: 0o700 });
    fs.writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'mcp_servers:\n  other:\n    command: echo\n', { mode: 0o600 });
    fs.writeFileSync(path.join(project, 'package.json'), '{}\n');

    const report = await install({
      cwd: project,
      home,
      mode: 'mcp',
      yes: true,
      dryRun: false,
      selfTest: false,
      loopGuardSelfTest: false,
      controller: false,
      apiKey: 'mrw_from_cli_arg',
      keyFromArg: true,
      baseUrl: DEFAULT_URL,
      agentId: '',
      mcpLocalRuntime: false,
      processCommands: [],
      mcpConfigPaths: [],
    });
    assert.equal(report.hermes.state, 'configured');
    assert.equal(report.hermes.owner_key_storage, undefined);
    assert.equal(fs.existsSync(path.join(home, '.marrow', 'env')), false, '--key arg must never be persisted to ~/.marrow/env');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});
