require('./support/isolated-environment');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const PINS = require('../src/pins');
const installer = require('../src/installer');
const runner = require('../src/governed-runner');
const { assertNoBlock, clockLog, hangGuarded, readWaits, withHookClock } = require('./support/hook-clock');

const BIN = path.join(__dirname, '..', 'bin', 'marrow-install.js');
const FIXTURES = path.join(__dirname, 'fixtures', 'installer-0167');
const CLAUDE_MATCHER = require('../src/marrow-own-tools').buildOwnToolMatchers().claude;
const CURSOR_FULL_MATCHER = require('../src/marrow-own-tools').buildOwnToolMatchers().cursor;
const GEMINI_MATCHER = installer.GEMINI_NATIVE_HOOK_MATCHER;
const LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.\n';

// The MCP version that answers the host-approval hooks: the sealed pin once the release re-pins,
// until then the first version that ships them, as `update` would resolve it from the registry.
const { canonicalHooks, fakeRuntime } = require('./support/fake-runtime');
const { hookTextUsesNpx, localizeHookCommand } = require('../src/mcp-runtime');
function hostApprovalVersion() {
  return installer.hostApprovalHooksSupported(PINS.MCP_ADAPTER_VERSION)
    ? PINS.MCP_ADAPTER_VERSION
    : PINS.MCP_HOST_APPROVAL_HOOKS_SINCE;
}

function hostApprovalTarget() {
  const version = hostApprovalVersion();
  return installer.resolveMcpTargetVersion({
    registryMetadata: {
      name: '@getmarrow/mcp',
      version,
      dist: {
        integrity: `sha512-${crypto.createHash('sha512').update(`registry-${version}`).digest('base64')}`,
        tarball: `https://registry.npmjs.org/@getmarrow/mcp/-/mcp-${version}.tgz`,
      },
    },
  });
}

const spec = (version = hostApprovalVersion()) => `@getmarrow/mcp@${version}`;
const cmd = (entrypoint, version) => `npx -y --package=${spec(version)} marrow-mcp ${entrypoint}`;

// Hook files hold Marrow's commands in the local runtime form; checks read the canonical spelling.
function readJson(filePath) {
  return canonicalHooks(fs.readFileSync(filePath, 'utf8'));
}
// A canonical command as the installer writes it (the local runtime form, never npx).
const written = (command, version = hostApprovalVersion()) => localizeHookCommand(command, version);

// A temporary HOME (owner-only, as Grok's path check requires) and project for every case.
function workspace(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(base, 0o700);
  const home = path.join(base, 'home');
  const root = path.join(base, 'project');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(root);
  return { base, home, root, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

function writeOwnerFiles(ws, files) {
  for (const [relative, value] of Object.entries(files)) {
    const target = relative.startsWith('~/') ? path.join(ws.home, relative.slice(2)) : path.join(ws.root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  }
}

function allHosts(ws) {
  for (const directory of ['.cursor', '.gemini', '.windsurf', '.clinerules', '.codex']) {
    fs.mkdirSync(path.join(ws.root, directory), { recursive: true });
  }
  if (!fs.existsSync(path.join(ws.root, '.codex', 'config.toml'))) fs.writeFileSync(path.join(ws.root, '.codex', 'config.toml'), 'model = "x"\n');
  fs.mkdirSync(path.join(ws.home, '.grok'), { recursive: true });
  fs.chmodSync(path.join(ws.home, '.grok'), 0o755);
  if (!fs.existsSync(path.join(ws.root, 'CLAUDE.md'))) fs.writeFileSync(path.join(ws.root, 'CLAUDE.md'), '# Claude\n');
  if (!fs.existsSync(path.join(ws.root, 'package.json'))) fs.writeFileSync(path.join(ws.root, 'package.json'), '{}\n');
}

function install(ws, target = hostApprovalTarget()) {
  const detection = installer.detectEnvironment(ws.root, { HOME: ws.home, PATH: process.env.PATH });
  const plan = installer.buildPlan(detection, { mode: 'mcp', mcpTarget: target });
  return { detection, plan, changes: installer.applyPlan(plan, { yes: true, dryRun: false, doctor: false }) };
}

// The real 0.1.67 output (fixtures generated from 71c55c1 over owner-files.json), laid out again.
function load0167(ws) {
  const manifest = readJson(path.join(FIXTURES, 'manifest.json'));
  writeOwnerFiles(ws, readJson(path.join(FIXTURES, 'owner-files.json')));
  for (const [relative, info] of Object.entries(manifest.files)) {
    const source = path.join(FIXTURES, relative.replace(/^~\//, 'HOME/').replace(/(^|\/)\.(?=[a-z])/g, '$1dot-'));
    const target = relative.startsWith('~/') ? path.join(ws.home, relative.slice(2)) : path.join(ws.root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    fs.chmodSync(target, parseInt(info.mode, 8));
  }
  fs.chmodSync(path.join(ws.home, '.grok'), 0o755);
  fs.chmodSync(path.join(ws.home, '.grok', 'hooks'), 0o755);
  return manifest;
}

function isMarrowCommand(value) {
  return typeof value === 'string' && /@getmarrow\/mcp@[^\s"',]+/.test(value);
}

// The owner's part of a grouped hook file (Claude Code, Codex, Gemini, Grok).
function ownerGroupedHooks(settings) {
  const out = {};
  for (const [event, groups] of Object.entries(settings.hooks || {})) {
    const kept = groups.map((group) => ({ ...group, hooks: (group.hooks || []).filter((hook) => !isMarrowCommand(hook.command) && !String(hook.name || '').startsWith('marrow-')) }))
      .filter((group) => group.hooks.length > 0);
    if (kept.length) out[event] = kept;
  }
  return out;
}

function ownerFlatHooks(settings) {
  const out = {};
  for (const [event, entries] of Object.entries(settings.hooks || {})) {
    const kept = entries.filter((entry) => !isMarrowCommand(entry.command));
    if (kept.length) out[event] = kept;
  }
  return out;
}

// What `marrow-mcp setup` writes to .claude/settings.json in the host-approvals MCP candidate
// (0bfc055: src/hook-contract.ts reconcileMarrowCommandHook with handlerFields, src/hook.ts
// installPostToolUseHook, installPermissionRequestHook, and the cli.ts setup order).
function mcpSubcommand(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^npx\s+(?:-y\s+)?(?:--package=@getmarrow\/mcp(?:@[^\s]+)?\s+marrow-mcp|@getmarrow\/mcp(?:@[^\s]+)?)\s+(?:(?:claude|cline|codex|cursor|gemini|grok|windsurf)-)?(context-hook|pre-action-hook|hook|session-hook|permission-request-hook)$/);
  return match?.[1] || null;
}

function mcpReconcile(settings, eventName, subcommand, wanted, matcher, handlerFields = {}) {
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
  const original = Array.isArray(hooks[eventName]) ? hooks[eventName] : [];
  let preferred = null;
  const retained = [];
  for (const entry of original) {
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.hooks)) {
      retained.push(entry);
      continue;
    }
    const remaining = [];
    for (const hook of entry.hooks) {
      const detected = mcpSubcommand(hook?.command);
      if (hook?.type === 'command' && detected) {
        const exactMatcher = matcher === undefined ? entry.matcher === undefined : entry.matcher === matcher;
        if (detected === subcommand && (!preferred || (hook.command === wanted && exactMatcher))) preferred = hook;
        continue;
      }
      remaining.push(hook);
    }
    if (remaining.length > 0) retained.push({ ...entry, hooks: remaining });
  }
  const canonical = { hooks: [{ ...(preferred || {}), ...handlerFields, type: 'command', command: wanted }] };
  if (matcher !== undefined) canonical.matcher = matcher;
  retained.push(canonical);
  return retained;
}

function candidateMcpSetup(settingsPath, version = hostApprovalVersion()) {
  const steps = [
    (s) => ({ PostToolUse: mcpReconcile(s, 'PostToolUse', 'hook', cmd('claude-hook', version), CLAUDE_MATCHER), PostToolUseFailure: mcpReconcile(s, 'PostToolUseFailure', 'hook', cmd('claude-hook', version), CLAUDE_MATCHER) }),
    (s) => ({ UserPromptSubmit: mcpReconcile(s, 'UserPromptSubmit', 'context-hook', cmd('claude-context-hook', version)) }),
    (s) => ({ PreToolUse: mcpReconcile(s, 'PreToolUse', 'pre-action-hook', cmd('claude-pre-action-hook', version), CLAUDE_MATCHER) }),
    (s) => ({
      PermissionRequest: mcpReconcile(s, 'PermissionRequest', 'permission-request-hook', cmd('claude-permission-request-hook', version), CLAUDE_MATCHER, { async: true }),
      PostToolBatch: mcpReconcile(s, 'PostToolBatch', 'hook', cmd('claude-hook', version), undefined, { async: true }),
    }),
    (s) => ({ Stop: mcpReconcile(s, 'Stop', 'session-hook', cmd('claude-session-hook', version)) }),
  ];
  for (const step of steps) {
    // MCP setup reads the file as written: it does not know the installer's local runtime form.
    const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {};
    const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
    settings.hooks = { ...hooks, ...step(settings) };
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  }
}

test('the host-approval layout is gated on an MCP that answers it; the pin lives in src/pins.js', () => {
  assert.equal(installer.ADAPTER_PROVENANCE.mcp.version, PINS.MCP_ADAPTER_VERSION);
  assert.equal(installer.ADAPTER_PROVENANCE.mcp.source_sha, PINS.MCP_ADAPTER_SOURCE_SHA);
  assert.equal(installer.ADAPTER_PROVENANCE.mcp.integrity, PINS.MCP_ADAPTER_INTEGRITY);
  assert.equal(installer.ADAPTER_PROVENANCE.sdk.version, PINS.SDK_ADAPTER_VERSION);
  assert.equal(installer.hostApprovalHooksSupported(PINS.MCP_HOST_APPROVAL_HOOKS_SINCE), true);
  assert.equal(installer.hostApprovalHooksSupported('3.9.97'), false);
  assert.equal(installer.hostApprovalHooksSupported('not-a-version'), false);
  const [major, minor, patch] = PINS.MCP_HOST_APPROVAL_HOOKS_SINCE.split('.').map(Number);
  assert.equal(installer.hostApprovalHooksSupported(`${major}.${minor}.${patch + 1}`), true);
  if (patch > 0) assert.equal(installer.hostApprovalHooksSupported(`${major}.${minor}.${patch - 1}`), false);
  // No source file other than pins.js names the MCP or SDK version.
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'src'))) {
    if (file === 'pins.js') continue;
    const text = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
    assert.equal(text.includes(PINS.MCP_ADAPTER_SOURCE_SHA), false, file);
    assert.equal(new RegExp(`['"\`]${PINS.MCP_ADAPTER_VERSION.replaceAll('.', '\\.')}['"\`]`).test(text), false, file);
    assert.equal(new RegExp(`['"\`]${PINS.SDK_ADAPTER_VERSION.replaceAll('.', '\\.')}['"\`]`).test(text), false, file);
  }
  const target = hostApprovalTarget();
  assert.equal(target.version, hostApprovalVersion());
});

test('Claude Code: PermissionRequest and PostToolBatch (async) match marrow-mcp setup byte for byte, in both orders', () => {
  const fresh = workspace('marrow-ha-claude-');
  try {
    fs.writeFileSync(path.join(fresh.root, 'CLAUDE.md'), '# Claude\n');
    const { changes } = install(fresh);
    assert.equal(changes.find((change) => change.label === 'Claude Code MCP passive hooks').applied, true);
    const settingsPath = path.join(fresh.root, '.claude', 'settings.json');
    const settings = readJson(settingsPath);
    assert.deepEqual(settings.hooks.PermissionRequest, [{ hooks: [{ async: true, type: 'command', command: cmd('claude-permission-request-hook') }], matcher: CLAUDE_MATCHER }]);
    assert.deepEqual(settings.hooks.PostToolBatch, [{ hooks: [{ async: true, type: 'command', command: cmd('claude-hook') }] }]);
    for (const [event, entrypoint] of [['PreToolUse', 'claude-pre-action-hook'], ['PostToolUse', 'claude-hook'], ['PostToolUseFailure', 'claude-hook'], ['UserPromptSubmit', 'claude-context-hook'], ['Stop', 'claude-session-hook']]) {
      assert.deepEqual(settings.hooks[event].flatMap((group) => group.hooks.map((hook) => hook.command)), [cmd(entrypoint)], event);
    }
    // The pass-through marker must never decide: no decision field, no matcher on PostToolBatch.
    // (The matcher names Marrow's own tools, marrow_decision_brief among them, so it is left out.)
    assert.doesNotMatch(JSON.stringify(settings.hooks.PermissionRequest.map(({ matcher, ...rest }) => rest)), /decision|behavior|allow"/);
    const written = fs.readFileSync(settingsPath, 'utf8');
    assert.equal(hookTextUsesNpx(written), false);
    candidateMcpSetup(settingsPath);
    // marrow-mcp setup (3.9.100) writes its npx lines next to the installer's local runtime form
    // (reported as a finding for marrow-mcp). Doctor flags the file and the installer's repair
    // converges back to the exact local form, one handler per event.
    const afterSetup = fs.readFileSync(settingsPath, 'utf8');
    if (afterSetup !== written) {
      assert.ok(hookTextUsesNpx(afterSetup));
      install(fresh);
      assert.equal(fs.readFileSync(settingsPath, 'utf8'), written, 'the repair restores the installer bytes');
    }
  } finally {
    fresh.cleanup();
  }
  const mcpFirst = workspace('marrow-ha-claude-mcp-first-');
  try {
    const settingsPath = path.join(mcpFirst.root, '.claude', 'settings.json');
    writeOwnerFiles(mcpFirst, { '.claude/settings.json': { permissions: { allow: ['Read'] } } });
    candidateMcpSetup(settingsPath);
    const fromMcp = fs.readFileSync(settingsPath, 'utf8');
    // The installer keeps every field MCP setup wrote and switches only the commands from npx to
    // the local runtime form (byte for byte the same file once read in the canonical spelling).
    const change = install(mcpFirst).changes.find((entry) => entry.label === 'Claude Code MCP passive hooks');
    assert.equal(change.changed, true);
    const after = fs.readFileSync(settingsPath, 'utf8');
    assert.equal(hookTextUsesNpx(after), false);
    assert.deepEqual(canonicalHooks(after), JSON.parse(fromMcp));
    assert.equal(install(mcpFirst).changes.find((entry) => entry.label === 'Claude Code MCP passive hooks').changed, false, 'a re-run changes nothing');
  } finally {
    mcpFirst.cleanup();
  }
});

test('Cursor: ask on the execution hooks (failClosed, 15 s), MCP still gated in preToolUse for cloud agents, typed-reply and session hooks', () => {
  const ws = workspace('marrow-ha-cursor-');
  try {
    fs.mkdirSync(path.join(ws.root, '.cursor'));
    install(ws);
    const settings = readJson(path.join(ws.root, '.cursor', 'hooks.json'));
    assert.equal(settings.version, 1);
    const marrow = (event) => (settings.hooks[event] || []).filter((entry) => isMarrowCommand(entry.command));
    assert.deepEqual(marrow('preToolUse'), [{ command: cmd('cursor-pre-action-hook'), matcher: installer.CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER, timeout: 15, failClosed: true, async: false }]);
    assert.deepEqual(marrow('beforeShellExecution'), [{ command: cmd('cursor-pre-action-hook'), timeout: 15, failClosed: true, async: false }]);
    const mcpGuard = marrow('beforeMCPExecution');
    assert.equal(mcpGuard.length, 1);
    assert.deepEqual({ ...mcpGuard[0], command: undefined }, { command: undefined, timeout: 15, failClosed: true, async: false });
    assert.ok(mcpGuard[0].command.startsWith("node -e '"));
    assert.ok(mcpGuard[0].command.includes(`"--package=${spec()}","marrow-mcp","cursor-pre-action-hook"`));
    for (const event of ['afterShellExecution', 'afterMCPExecution']) {
      assert.deepEqual(marrow(event), [{ command: cmd('cursor-hook'), timeout: 5 }], event);
    }
    assert.deepEqual(marrow('sessionStart'), [{ command: cmd('cursor-session-hook'), timeout: 5 }]);
    assert.deepEqual(marrow('beforeSubmitPrompt'), [{ command: cmd('cursor-context-hook'), timeout: 5 }]);
    assert.equal(marrow('beforeSubmitPrompt')[0].failClosed, undefined, 'a prompt hook failure must not block the operator');
    for (const event of ['postToolUse', 'postToolUseFailure']) {
      assert.deepEqual(marrow(event), [{ command: cmd('cursor-hook'), matcher: CURSOR_FULL_MATCHER, timeout: 5 }], event);
    }
    assert.deepEqual(marrow('stop'), [{ command: cmd('cursor-session-hook'), timeout: 3 }]);
    const preToolUse = new RegExp(installer.CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER);
    // Shell leaves preToolUse (beforeShellExecution runs in cloud agents too); third-party MCP
    // calls stay, because cloud agents never run beforeMCPExecution. `MCP:<tool>` names no server,
    // so Marrow's own tools stay in too (the hook tells them apart).
    assert.equal(preToolUse.test('Shell'), false);
    for (const tool of ['MCP:deploy', 'MCP:github:create_pr', 'Write', 'Delete', 'Task', 'Read', 'Grep']) assert.equal(preToolUse.test(tool), true, tool);
    for (const tool of ['MCP:marrow_agent_runtime', 'MCP:marrow:marrow_commit']) assert.equal(preToolUse.test(tool), true, tool);
    assert.doesNotMatch(JSON.stringify(settings), /"ask"/);
    for (const entries of Object.values(settings.hooks)) for (const entry of entries) assert.equal('permission' in entry, false);
  } finally {
    ws.cleanup();
  }
});

test('Cursor beforeMCPExecution guard: allows nothing by name, so Marrow\'s own tools reach the hook like every other call, unchanged; failures block', () => {
  const ws = workspace('marrow-ha-cursor-guard-');
  try {
    fs.mkdirSync(path.join(ws.root, '.cursor'));
    install(ws);
    const guard = written(readJson(path.join(ws.root, '.cursor', 'hooks.json')).hooks.beforeMCPExecution.find((entry) => isMarrowCommand(entry.command)).command);
    const bin = path.join(ws.base, 'fake-bin');
    fs.mkdirSync(bin);
    const spawned = path.join(ws.base, 'npx-ran');
    fs.writeFileSync(path.join(bin, 'npx'), `#!/bin/sh
printf '%s ' "$@" >> ${JSON.stringify(spawned)}
input=$(cat)
case "$FAKE_NPX_MODE" in
  echo) n=$(printf '%s' "$input" | wc -c); printf '{"permission":"deny","user_message":"bytes %s","agent_message":"held"}' "$n" ;;
  ask) printf '%s\\n' '{"permission":"ask","user_message":"Approve?","agent_message":"asked"}' ;;
  invalid) printf '%s' 'npm notice {"permission":"allow"}' ;;
  array) printf '%s' '[]' ;;
  *) exit 7 ;;
esac
`);
    fs.chmodSync(path.join(bin, 'npx'), 0o755);
    // The guard starts the private runtime (never npx); the stand-in answers in its place.
    fakeRuntime(ws.base, hostApprovalVersion(), fs.readFileSync(path.join(bin, 'npx'), 'utf8'));
    fs.rmSync(path.join(bin, 'npx'));
    const run = (mode, event) => {
      if (fs.existsSync(spawned)) fs.rmSync(spawned);
      return spawnSync(guard, { shell: true, env: { ...process.env, HOME: ws.base, PATH: `${bin}:${process.env.PATH}`, FAKE_NPX_MODE: mode }, input: JSON.stringify(event), encoding: 'utf8', timeout: 20_000 });
    };
    // Marrow's own tools are not answered by the guard: they reach the MCP entrypoint (which proves
    // the server from Cursor's own configuration) with the input unchanged, and when it fails they
    // are blocked like any other call.
    const ownEvent = { hook_event_name: 'beforeMCPExecution', mcp_server_name: 'marrow', tool_name: 'marrow_agent_runtime', tool_input: '{}' };
    const ownAsked = run('ask', ownEvent);
    assert.equal(ownAsked.status, 0, ownAsked.stderr);
    assert.equal(ownAsked.stdout, '{"permission":"ask","user_message":"Approve?","agent_message":"asked"}\n');
    assert.equal(fs.readFileSync(spawned, 'utf8').trim(), `--package=${spec()} marrow-mcp cursor-pre-action-hook`, 'the own tool reached the hook');
    const ownFailed = run('fail', ownEvent);
    assert.equal(ownFailed.status, 2, 'an own tool is blocked when the hook fails (no by-name allow)');
    assert.equal(ownFailed.stdout, '');
    assert.equal(ownFailed.stderr, 'Marrow governance adapter was unavailable; this MCP call is blocked.\n');
    for (const event of [
      { mcp_server_name: 'marrow', tool_name: 'deploy_service' },
      { mcp_server_name: 'marrow-tools', tool_name: 'marrow_commit' },
      { mcp_server_name: 'release-tools', tool_name: 'marrow_commit' },
      { tool_name: 'marrow_commit' },
    ]) {
      const other = run('ask', { hook_event_name: 'beforeMCPExecution', tool_input: '{}', ...event });
      assert.equal(other.status, 0, JSON.stringify(event));
      assert.equal(other.stdout, '{"permission":"ask","user_message":"Approve?","agent_message":"asked"}\n', JSON.stringify(event));
      assert.equal(fs.readFileSync(spawned, 'utf8').trim(), `--package=${spec()} marrow-mcp cursor-pre-action-hook`);
    }
    const big = { hook_event_name: 'beforeMCPExecution', mcp_server_name: 'release-tools', tool_name: 'upload', tool_input: JSON.stringify({ blob: 'x'.repeat(300_000) }) };
    const echoed = run('echo', big);
    assert.equal(echoed.status, 0, echoed.stderr);
    assert.equal(JSON.parse(echoed.stdout).user_message, `bytes ${Buffer.byteLength(JSON.stringify(big))}`);
    for (const mode of ['fail', 'invalid', 'array']) {
      const failed = run(mode, { hook_event_name: 'beforeMCPExecution', mcp_server_name: 'release-tools', tool_name: 'deploy', tool_input: '{}' });
      assert.equal(failed.status, 2, mode);
      assert.equal(failed.stdout, '', mode);
      assert.equal(failed.stderr, 'Marrow governance adapter was unavailable; this MCP call is blocked.\n', mode);
    }
    const garbage = spawnSync(guard, { shell: true, env: { ...process.env, HOME: ws.base, PATH: `${bin}:${process.env.PATH}`, FAKE_NPX_MODE: 'ask' }, input: 'not json', encoding: 'utf8' });
    assert.equal(garbage.status, 0, 'unparseable input still reaches the hook, which decides');
  } finally {
    ws.cleanup();
  }
});

test('uninstall keeps owner hooks that only mention marrow, and an owner Grok file; doctor needs every Cursor approval hook; the registry target needs its exact tarball', async () => {
  const ws = workspace('marrow-ha-owner-marrow-');
  try {
    writeOwnerFiles(ws, {
      '.gemini/settings.json': { hooks: { BeforeTool: [{ matcher: 'write_file', hooks: [{ name: 'owner-marrow-audit', type: 'command', command: 'printf audit' }] }] } },
      '.cursor/hooks.json': { version: 1, hooks: { beforeShellExecution: [{ command: './scripts/marrow-report.sh' }], beforeMCPExecution: [{ command: 'node -e "marrow"' }] } },
    });
    allHosts(ws);
    const { detection, plan, changes } = install(ws);
    // The owner adds a hook of their own to Marrow's Grok file.
    const grokFile = path.join(ws.home, '.grok', 'hooks', 'marrow.json');
    const grok = readJson(grokFile);
    grok.hooks.PreToolUse.unshift({ matcher: 'run_terminal_command', hooks: [{ type: 'command', command: 'owner-grok-check', timeout: 3 }] });
    fs.writeFileSync(grokFile, `${JSON.stringify(grok, null, 2)}\n`);
    const cursorBefore = readJson(path.join(ws.root, '.cursor', 'hooks.json'));
    assert.equal(cursorBefore.hooks.beforeMCPExecution.length, 2);
    // Doctor: every Cursor approval hook is required once the MCP answers them.
    assert.equal(installer.activationProfile(detection, plan, changes, 'cursor').observed_hooks.includes('pre_action'), true);
    const cursorPath = path.join(ws.root, '.cursor', 'hooks.json');
    for (const event of ['beforeSubmitPrompt', 'beforeMCPExecution', 'sessionStart']) {
      const value = readJson(cursorPath);
      const kept = value.hooks[event];
      value.hooks[event] = kept.filter((entry) => !isMarrowCommand(entry.command));
      fs.writeFileSync(cursorPath, `${JSON.stringify(value, null, 2)}\n`);
      assert.equal(installer.activationProfile(detection, plan, changes, 'cursor').observed_hooks.includes('pre_action'), false, event);
      value.hooks[event] = kept;
      fs.writeFileSync(cursorPath, `${JSON.stringify(value, null, 2)}\n`);
    }
    await installer.uninstall({ cwd: ws.root, home: ws.home, yes: true, controller: false });
    assert.deepEqual(readJson(path.join(ws.root, '.gemini', 'settings.json')).hooks.BeforeTool, [{ matcher: 'write_file', hooks: [{ name: 'owner-marrow-audit', type: 'command', command: 'printf audit' }] }]);
    assert.deepEqual(readJson(cursorPath).hooks, { beforeShellExecution: [{ command: './scripts/marrow-report.sh' }], beforeMCPExecution: [{ command: 'node -e "marrow"' }] });
    const grokPath = path.join(ws.home, '.grok', 'hooks', 'marrow.json');
    assert.equal(fs.existsSync(grokPath), true, 'project-scoped uninstall leaves global Grok file untouched');
    await installer.uninstall({ cwd: ws.root, home: ws.home, yes: true, global: true, controller: false });
    assert.equal(fs.existsSync(grokPath), true, 'a Grok file that still holds the owner\'s hooks is kept');
    assert.deepEqual(readJson(grokPath).hooks.PreToolUse, [{ matcher: 'run_terminal_command', hooks: [{ type: 'command', command: 'owner-grok-check', timeout: 3 }] }]);
  } finally {
    ws.cleanup();
  }
  // A registry answer whose tarball is not the package's own is not a verified target.
  const version = hostApprovalVersion();
  const wrongTarball = installer.resolveMcpTargetVersion({ registryMetadata: { name: '@getmarrow/mcp', version, dist: { integrity: `sha512-${crypto.createHash('sha512').update('x').digest('base64')}`, tarball: `https://registry.example.test/@getmarrow/mcp/-/mcp-${version}.tgz` } } });
  assert.equal(wrongTarball.source, 'sealed_installer');
  assert.equal(wrongTarball.version, PINS.MCP_ADAPTER_VERSION);
});

test('Codex keeps UserPromptSubmit -> codex-context-hook and is never configured to ask', () => {
  const ws = workspace('marrow-ha-codex-');
  try {
    fs.mkdirSync(path.join(ws.root, '.codex'));
    fs.writeFileSync(path.join(ws.root, '.codex', 'config.toml'), 'model = "x"\n');
    install(ws);
    const settings = readJson(path.join(ws.root, '.codex', 'hooks.json'));
    assert.deepEqual(settings.hooks.UserPromptSubmit, [{ hooks: [{ timeout: 5, type: 'command', command: cmd('codex-context-hook') }] }]);
    assert.equal(settings.hooks.PermissionRequest, undefined, 'Codex PermissionRequest runs only for its own escalations');
    assert.doesNotMatch(JSON.stringify(settings), /"ask"/);
  } finally {
    ws.cleanup();
  }
});

function fakeNpx(dir) {
  const bin = path.join(dir, 'fake-bin');
  fs.mkdirSync(bin);
  // Prints the output selected by FAKE_NPX_MODE; `stdin` echoes how many stdin bytes arrived.
  fs.writeFileSync(path.join(bin, 'npx'), `#!/bin/sh
case "$FAKE_NPX_MODE" in
  allow) printf '%s\\n' '{"decision":"allow"}' ;;
  fixed) printf '%s' '{"decision":"deny","reason":"Marrow blocked this action because required governance approval or proof is unavailable."}' ;;
  typed) printf '%s' '{"decision":"deny","reason":"Marrow holds this action for approval.","systemMessage":"Marrow holds this action. To approve it, type: marrow approve AB12CD (or: marrow decline AB12CD)."}' ;;
  extra) printf '%s' '{"decision":"deny","reason":"x","systemMessage":"y","continue":false}' ;;
  allowmsg) printf '%s' '{"decision":"allow","systemMessage":"y"}' ;;
  emptyreason) printf '%s' '{"decision":"deny","reason":""}' ;;
  longreason) printf '{"decision":"deny","reason":"%0501d"}' 0 ;;
  longmsg) printf '{"decision":"deny","reason":"r","systemMessage":"%0601d"}' 0 ;;
  spaced) printf '%s' '{ "decision": "allow" }' ;;
  polluted) printf '%s' 'npm notice {"decision":"allow"}' ;;
  ctx) printf '%s' '{"systemMessage":"Marrow recorded your approval (client-attested).","hookSpecificOutput":{"hookEventName":"BeforeAgent","additionalContext":"The operator approved the held action (gate receipt gr_1). Retry that exact action now."}}' ;;
  ctxempty) printf '%s' '{}' ;;
  ctxblock) printf '%s' '{"decision":"deny","reason":"blocked"}' ;;
  ctxwrongevent) printf '%s' '{"hookSpecificOutput":{"hookEventName":"BeforeTool","additionalContext":"x"}}' ;;
  stdin) n=$(wc -c); printf '{"decision":"deny","reason":"bytes %s"}' "$n" ;;
  slow) sleep 8; printf '%s' '{"decision":"allow"}' ;;
  *) printf '%s\\n' 'synthetic-private-launch-error' >&2; exit 7 ;;
esac
`);
  fs.chmodSync(path.join(bin, 'npx'), 0o755);
  // Hooks start the private runtime (never npx): the stand-in answers there, under HOME=dir.
  fakeRuntime(dir, hostApprovalVersion(), fs.readFileSync(path.join(bin, 'npx'), 'utf8'));
  fs.rmSync(path.join(bin, 'npx'));
  return bin;
}

test('Gemini: the BeforeTool guard passes the typed-reply denial, keeps the fixed texts, and blocks anything else', () => {
  const ws = workspace('marrow-ha-gemini-');
  try {
    fs.mkdirSync(path.join(ws.root, '.gemini'));
    install(ws);
    const settings = readJson(path.join(ws.root, '.gemini', 'settings.json'));
    const handler = (event, name) => settings.hooks[event].flatMap((group) => group.hooks.map((hook) => ({ ...hook, matcher: group.matcher }))).find((hook) => hook.name === name);
    const before = handler('BeforeTool', 'marrow-before-tool');
    const agent = handler('BeforeAgent', 'marrow-before-agent');
    assert.equal(before.matcher, GEMINI_MATCHER);
    assert.equal(before.timeout, 5000);
    assert.equal(agent.matcher, undefined);
    assert.equal(agent.timeout, 5000);
    assert.ok(before.command.includes(`"--package=${spec()}","marrow-mcp","gemini-pre-action-hook"`));
    assert.ok(agent.command.includes(`"--package=${spec()}","marrow-mcp","gemini-context-hook"`));
    assert.equal(handler('AfterTool', 'marrow-after-tool').command.includes(`${spec()} marrow-mcp gemini-hook`), true);
    assert.equal(handler('AfterAgent', 'marrow-after-agent').command.includes(`${spec()} marrow-mcp gemini-session-hook`), true);

    const bin = fakeNpx(ws.base);
    const run = (command, mode, input = '{}', extraEnv = {}, spawnOptions = {}) => spawnSync(written(command), { shell: true, env: { ...process.env, HOME: ws.base, PATH: `${bin}:${process.env.PATH}`, FAKE_NPX_MODE: mode, ...extraEnv }, input, encoding: 'utf8', timeout: 20_000, ...spawnOptions });
    const passed = {
      allow: '{"decision":"allow"}\n',
      fixed: '{"decision":"deny","reason":"Marrow blocked this action because required governance approval or proof is unavailable."}\n',
      typed: '{"decision":"deny","reason":"Marrow holds this action for approval.","systemMessage":"Marrow holds this action. To approve it, type: marrow approve AB12CD (or: marrow decline AB12CD)."}\n',
    };
    for (const [mode, stdout] of Object.entries(passed)) {
      const out = run(before.command, mode);
      assert.equal(out.status, 0, `${mode}: ${out.stderr}`);
      assert.equal(out.stdout, stdout, mode);
      assert.equal(out.stderr, '');
    }
    for (const mode of ['extra', 'allowmsg', 'emptyreason', 'longreason', 'longmsg', 'spaced', 'polluted', 'ctx', 'fail']) {
      const out = run(before.command, mode);
      assert.equal(out.status, 2, mode);
      assert.equal(out.stdout, '', mode);
      assert.equal(out.stderr, LAUNCH_FAILURE, mode);
    }
    // stdin reaches the MCP entrypoint unbuffered and unbounded (large tool inputs are not cut).
    const big = JSON.stringify({ tool_name: 'write_file', tool_input: { content: 'x'.repeat(200_000) } });
    const echoed = run(before.command, 'stdin', big);
    assert.equal(echoed.status, 0, echoed.stderr);
    assert.equal(JSON.parse(echoed.stdout).reason, `bytes ${Buffer.byteLength(big)}`);
    // A hung entrypoint is blocked before Gemini's own 5 s timeout could let the call through.
    // The guard's timer is recorded and runs at once instead of after 4.5 s; the test reads the
    // wait the guard asked for, not how long it took.
    const guardWaits = clockLog();
    // (This runner already caps every call at 20 s, below the hang guard's 30 s: the cap stays.)
    const slow = hangGuarded((guard) => run(before.command, 'slow', '{}', withHookClock({}, guardWaits, { timers: 'instant' }), guard), 'Gemini guard call', { cap: 20_000 });
    assert.equal(slow.status, 2);
    assert.equal(slow.stderr, LAUNCH_FAILURE);
    const guardSeen = readWaits(guardWaits);
    const guardTimers = guardSeen.timers;
    assert.deepEqual(guardTimers, [4500], 'the guard asks for exactly one wait');
    // (Unlike the other hook calls this one cannot end with an empty event loop: the guard runs its
    // entrypoint as a child and holds it until its timer fires. On the first turn it holds exactly
    // that child, that child's stdout pipe and that one timer (which the clock runs as an
    // immediate), measured on every run; the check allows those and fails on anything else or more,
    // such as a socket, a second timer or pending async I/O.)
    assertNoBlock(guardSeen, 'the guard waits only through that timer', { allow: { Immediate: 1, ProcessWrap: 1, PipeWrap: 1 } });
    assert.ok(guardTimers[0] < before.timeout, 'the guard gives up before the host timeout');

    // BeforeAgent never blocks the prompt: valid output passes, anything else becomes {}.
    for (const [mode, stdout] of [['ctx', null], ['ctxempty', '{}\n']]) {
      const out = run(agent.command, mode, '{"hook_event_name":"BeforeAgent","prompt":"marrow approve AB12CD"}');
      assert.equal(out.status, 0, mode);
      if (stdout) assert.equal(out.stdout, stdout);
      else assert.deepEqual(JSON.parse(out.stdout).hookSpecificOutput.hookEventName, 'BeforeAgent');
    }
    for (const mode of ['ctxblock', 'ctxwrongevent', 'allow', 'polluted', 'fail', 'slow']) {
      const out = run(agent.command, mode);
      assert.equal(out.status, 0, mode);
      assert.equal(out.stdout, '{}\n', mode);
      assert.equal(out.stderr, '', mode);
    }
  } finally {
    ws.cleanup();
  }
});

test('upgrade from the real 0.1.67 layout: only Marrow entries change, the owner\'s hooks stay, a re-run changes nothing', () => {
  const ws = workspace('marrow-ha-upgrade-');
  try {
    const manifest = load0167(ws);
    const before = Object.fromEntries(Object.keys(manifest.files).map((relative) => {
      const file = relative.startsWith('~/') ? path.join(ws.home, relative.slice(2)) : path.join(ws.root, relative);
      return [relative, fs.readFileSync(file, 'utf8')];
    }));
    allHosts(ws);
    const first = install(ws);
    const after = (relative) => fs.readFileSync(relative.startsWith('~/') ? path.join(ws.home, relative.slice(2)) : path.join(ws.root, relative), 'utf8');
    for (const relative of ['.claude/settings.json', '.codex/hooks.json', '.gemini/settings.json', '~/.grok/hooks/marrow.json']) {
      assert.deepEqual(ownerGroupedHooks(JSON.parse(after(relative))), ownerGroupedHooks(JSON.parse(before[relative])), relative);
    }
    for (const relative of ['.cursor/hooks.json', '.windsurf/hooks.json']) {
      assert.deepEqual(ownerFlatHooks(JSON.parse(after(relative))), ownerFlatHooks(JSON.parse(before[relative])), relative);
    }
    const claude = JSON.parse(after('.claude/settings.json'));
    assert.deepEqual(claude.permissions, { allow: ['Read'] });
    // The owner's own PermissionRequest and PostToolBatch hooks sit next to Marrow's markers.
    assert.deepEqual(claude.hooks.PermissionRequest[0], { matcher: 'Edit', hooks: [{ type: 'command', command: 'owner-permission-note' }] });
    assert.equal(claude.hooks.PermissionRequest.length, 2);
    assert.deepEqual(claude.hooks.PostToolBatch[0], { hooks: [{ type: 'command', command: 'owner-batch-log', async: true }] });
    assert.equal(claude.hooks.PostToolBatch.length, 2);
    const cursor = JSON.parse(after('.cursor/hooks.json'));
    assert.deepEqual(cursor.hooks.beforeShellExecution[0], { command: './owner/approve-network.sh', matcher: 'curl|wget', timeout: 30 });
    assert.equal(cursor.hooks.beforeShellExecution.length, 2);
    assert.deepEqual(cursor.hooks.preToolUse[0], { command: './owner/pre.sh', matcher: 'Write' });
    const gemini = JSON.parse(after('.gemini/settings.json'));
    assert.deepEqual(gemini.owner_setting, { retained: true });
    assert.deepEqual(gemini.hooksConfig, { enabled: true });
    assert.equal(gemini.hooks.BeforeAgent.length, 2);
    // Every Marrow entry now uses the version that answers the new hooks; none is duplicated.
    for (const relative of Object.keys(before)) {
      const text = after(relative);
      const versions = [...text.matchAll(/@getmarrow\/mcp@(\d+\.\d+\.\d+)/g)].map((match) => match[1]);
      assert.ok(versions.every((version) => version === hostApprovalVersion()), `${relative}: ${[...new Set(versions)]}`);
    }
    const marrowHandlerCount = (settings, event) => (settings.hooks[event] || []).flatMap((group) => group.hooks || [group]).filter((hook) => isMarrowCommand(hook.command)).length;
    for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'PostToolBatch']) {
      assert.equal(marrowHandlerCount(claude, event), 1, event);
    }
    assert.ok(first.changes.some((change) => change.applied));
    const snapshot = Object.fromEntries(Object.keys(before).map((relative) => [relative, after(relative)]));
    const second = install(ws);
    assert.deepEqual(second.changes.filter((change) => change.changed).map((change) => change.label), []);
    for (const [relative, text] of Object.entries(snapshot)) assert.equal(after(relative), text, `re-run rewrote ${relative}`);
  } finally {
    ws.cleanup();
  }
});

test('at a pinned MCP that cannot answer the new hooks, install writes exactly the 0.1.67 layout', { skip: installer.hostApprovalHooksSupported(PINS.MCP_ADAPTER_VERSION) ? 'the pinned MCP answers the host-approval hooks' : false }, () => {
  const ws = workspace('marrow-ha-sealed-');
  try {
    writeOwnerFiles(ws, readJson(path.join(FIXTURES, 'owner-files.json')));
    allHosts(ws);
    const { plan } = install(ws, installer.resolveMcpTargetVersion());
    assert.equal(plan.host_approval_hooks, false);
    const manifest = readJson(path.join(FIXTURES, 'manifest.json'));
    for (const relative of Object.keys(manifest.files)) {
      const expected = fs.readFileSync(path.join(FIXTURES, relative.replace(/^~\//, 'HOME/').replace(/(^|\/)\.(?=[a-z])/g, '$1dot-')), 'utf8');
      const actual = fs.readFileSync(relative.startsWith('~/') ? path.join(ws.home, relative.slice(2)) : path.join(ws.root, relative), 'utf8');
      assert.equal(actual, expected, relative);
    }
  } finally {
    ws.cleanup();
  }
});

test('uninstall after an upgrade removes only Marrow entries and returns the owner\'s files to what they held', async () => {
  const ws = workspace('marrow-ha-uninstall-');
  try {
    const owner = readJson(path.join(FIXTURES, 'owner-files.json'));
    load0167(ws);
    allHosts(ws);
    install(ws);
    const preview = await installer.uninstall({ cwd: ws.root, home: ws.home });
    assert.equal(preview.uninstall.applied, false);
    assert.ok(preview.uninstall.removed_entries > 20);
    assert.ok(fs.readFileSync(path.join(ws.root, '.claude', 'settings.json'), 'utf8').includes('claude-permission-request-hook'), 'a preview writes nothing');
    const result = await installer.uninstall({ cwd: ws.root, home: ws.home, yes: true, controller: false });
    assert.equal(result.uninstall.applied, true);
    for (const relative of ['.claude/settings.json', '.codex/hooks.json', '.cursor/hooks.json', '.gemini/settings.json', '.windsurf/hooks.json', '.mcp.json', '.cursor/mcp.json']) {
      assert.deepEqual(readJson(path.join(ws.root, relative)), owner[relative], relative);
    }
    assert.equal(fs.readFileSync(path.join(ws.root, 'AGENTS.md'), 'utf8'), owner['AGENTS.md']);
    for (const owned of ['.clinerules/hooks/PreToolUse', '.clinerules/hooks/PostToolUse', '.clinerules/hooks/TaskCancel', '.cursor/rules/marrow.mdc']) {
      assert.equal(fs.existsSync(path.join(ws.root, owned)), false, owned);
    }
    // Project-scoped uninstall must not delete user-wide ~/.grok/hooks/marrow.json; global uninstall removes it.
    assert.equal(fs.existsSync(path.join(ws.home, '.grok', 'hooks', 'marrow.json')), true);
    const globalResult = await installer.uninstall({ cwd: ws.root, home: ws.home, yes: true, global: true, controller: false });
    assert.equal(globalResult.uninstall.applied, true);
    assert.equal(fs.existsSync(path.join(ws.home, '.grok', 'hooks', 'marrow.json')), false);
    for (const relative of ['package.json', 'CLAUDE.md', '.codex/config.toml']) assert.equal(fs.existsSync(path.join(ws.root, relative)), true, relative);
    const again = await installer.uninstall({ cwd: ws.root, home: ws.home, yes: true, controller: false });
    assert.equal(again.uninstall.removed_entries, 0);
  } finally {
    ws.cleanup();
  }
});

test('uninstall keeps edited Marrow files, custom marrow servers and the owner\'s Hermes config, and prints paths only', () => {
  const ws = workspace('marrow-ha-uninstall-keep-');
  try {
    allHosts(ws);
    install(ws);
    fs.appendFileSync(path.join(ws.root, '.clinerules', 'hooks', 'PreToolUse'), '# owner edit\n');
    const cursorMcp = path.join(ws.root, '.cursor', 'mcp.json');
    fs.writeFileSync(cursorMcp, `${JSON.stringify({ mcpServers: { marrow: { command: '/opt/owner/marrow-wrapper', args: [] } } }, null, 2)}\n`);
    const hermesDir = path.join(ws.home, '.hermes');
    fs.mkdirSync(hermesDir, { mode: 0o700 });
    const hermesConfig = 'model: x\nmcp_servers:\n  marrow:\n    command: npx\n';
    fs.writeFileSync(path.join(hermesDir, 'config.yaml'), hermesConfig, { mode: 0o600 });
    fs.mkdirSync(path.join(ws.root, '.marrow'), { recursive: true });
    fs.writeFileSync(path.join(ws.root, '.marrow', 'passive-runtime.mjs'), '// generated\n');
    const env = { PATH: process.env.PATH, HOME: ws.home };
    // uninstall needs the owner terminal (0.1.84): the test preload makes stdin, stdout and stderr claim a terminal.
    const ownerTerminal = { env: { ...env, HOMEROOT_TTY: 'all' }, encoding: 'utf8' };
    const TERMINAL = ['--require', path.join(__dirname, 'support', 'homeroot-preload.cjs')];
    const preview = spawnSync(process.execPath, [...TERMINAL, BIN, 'uninstall', '--cwd', ws.root], ownerTerminal);
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /^Marrow uninstall \(preview\): \d+ Marrow entries to remove\./);
    assert.match(preview.stdout, /Run npx @getmarrow\/install uninstall --yes/);
    const applied = spawnSync(process.execPath, [...TERMINAL, BIN, 'uninstall', '--yes', '--no-controller', '--cwd', ws.root], ownerTerminal);
    assert.equal(applied.status, 0, applied.stderr);
    const output = `${preview.stdout}${applied.stdout}${applied.stderr}`;
    assert.match(applied.stdout, /\.clinerules\/hooks\/PreToolUse: left unchanged \(edited after Marrow wrote it\)/);
    assert.match(applied.stdout, /\.cursor\/mcp\.json: left unchanged \(custom marrow server entry\)/);
    assert.match(applied.stdout, /config\.yaml: left in place; remove mcp_servers\.marrow by hand/);
    assert.match(applied.stdout, /passive-runtime\.mjs: left in place/);
    assert.doesNotMatch(output, /npx -y|marrow-mcp |@getmarrow\/mcp@|command:|"hooks"/, 'no file content is printed');
    assert.equal(fs.existsSync(path.join(ws.root, '.clinerules', 'hooks', 'PreToolUse')), true);
    assert.equal(fs.readFileSync(path.join(hermesDir, 'config.yaml'), 'utf8'), hermesConfig);
    assert.deepEqual(readJson(cursorMcp).mcpServers.marrow.command, '/opt/owner/marrow-wrapper');
    assert.doesNotMatch(fs.readFileSync(path.join(ws.root, '.claude', 'settings.json'), 'utf8'), /marrow-mcp/);
    const rejected = spawnSync(process.execPath, [BIN, 'uninstall', 'doctor', '--cwd', ws.root], { env, encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
  } finally {
    ws.cleanup();
  }
});

test('doctor coverage requires the host-approval hooks once the MCP answers them', () => {
  const ws = workspace('marrow-ha-profile-');
  try {
    allHosts(ws);
    const { detection, plan, changes } = install(ws);
    assert.equal(plan.host_approval_hooks, true);
    for (const client of ['claude-code', 'cursor', 'gemini']) {
      assert.equal(installer.activationProfile(detection, plan, changes, client).configuration_complete, true, client);
    }
    const drop = (relative, mutate) => {
      const file = path.join(ws.root, relative);
      const value = readJson(file);
      mutate(value);
      fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    };
    const claudeBefore = installer.claudeNativeHookFingerprint(readJson(path.join(ws.root, '.claude', 'settings.json')), { hostApprovals: true });
    drop('.claude/settings.json', (value) => { delete value.hooks.PermissionRequest; });
    const claude = installer.activationProfile(detection, plan, changes, 'claude-code');
    assert.equal(claude.observed_hooks.includes('pre_action'), false);
    assert.equal(claude.configuration_complete, false);
    assert.notEqual(installer.claudeNativeHookFingerprint(readJson(path.join(ws.root, '.claude', 'settings.json')), { hostApprovals: true }), claudeBefore);
    drop('.cursor/hooks.json', (value) => { delete value.hooks.sessionStart; });
    assert.equal(installer.activationProfile(detection, plan, changes, 'cursor').observed_hooks.includes('pre_action'), false);
    drop('.gemini/settings.json', (value) => { delete value.hooks.BeforeAgent; });
    assert.equal(installer.activationProfile(detection, plan, changes, 'gemini').observed_hooks.includes('pre_action'), false);
    // The stage vocabulary the backend accepts is unchanged.
    assert.deepEqual(claude.expected_hooks, ['prompt', 'pre_action', 'action_result', 'session_end']);
  } finally {
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Governed runner: held actions.
// ---------------------------------------------------------------------------------------------

const RECEIPT = 'gr_hold_0001';
const DECISION = 'dec_hold_0001';
const ARBITRATION = 'arb_0001';
const OWNER_RECEIPT = 'oar_0001';
const FORBIDDEN_OUTPUT = [/dashboard/i, /log ?in/i, /@example\.test/, /o…@/, /approval-links\/open/, /#t=/, /https?:\/\//, /tok_secret_/];
const QUIET_ENV = {}; // a clean terminal: no CI, no agent host markers

function holdRuntime(guidance = {}, extra = {}) {
  return {
    risk_gate: { decision: 'review_required', enforced: true, allow: false, gate_required: true, risk_level: 'high', owner_approval_required: true },
    gate_receipt: { id: RECEIPT, required: true, decision: 'review_required', owner_approval_required: true, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() },
    runtime_authorization: { id: RECEIPT, decision_id: DECISION, decision_state: 'created' },
    completion_contract: {
      decision_state: 'created',
      decision_id: DECISION,
      gate_receipt_id: RECEIPT,
      owner_approval_required: true,
      owner_approval: {
        mode: 'ordinary_non_arbitrated',
        approval_status_poll_after_ms: 20,
        host_approval_endpoint: `/v1/agent/gate-receipts/${RECEIPT}/host-approval`,
        host_approval_accepted: true,
        host_approval_refusal_reason: null,
        host_approval_operator_only: false,
        owner_declined_at: null,
        operator_notice: null,
        approval_link_available: false,
        approval_link_reason: null,
        unattended_owner_ping: false,
        ...guidance,
      },
    },
    // Agent-directed served text: never relayed by the runner.
    exact_next_action: `Obtain the account owner's approval: POST /v1/agent/gate-receipts/${RECEIPT}/approval-link (sent to o…@example.test). Or log in to the dashboard.`,
    ...extra,
  };
}

const LINKED = { approval_link_available: true, approval_link_reason: 'owner_locked', approval_link_endpoint: `/v1/agent/gate-receipts/${RECEIPT}/approval-link` };

function arbitrationRuntime({ personPresentLinks = false } = {}) {
  const runtime = holdRuntime();
  runtime.arbitration = { receipt_id: ARBITRATION, decision_id: DECISION, resolution: 'review_required', owner_approval_required: true };
  runtime.completion_contract.owner_approval = {
    mode: 'arbitration_review_required',
    owner_receipt_required: true,
    dashboard_receipt_required: true,
    approval_status_poll_after_ms: 20,
    ...LINKED,
    approval_status_endpoint: `/v1/agent/gate-receipts/${RECEIPT}/owner-approval`,
    ...(personPresentLinks ? { approval_link_person_present: true } : {}),
  };
  runtime.completion_contract.arbitration_receipt_id = ARBITRATION;
  return runtime;
}

// A fake Marrow API: runtime, link, status, host report, commit, think and permits.
function fakeMarrow(scenario) {
  const calls = [];
  let statusIndex = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method || 'GET', pathname: parsed.pathname, body, headers: init.headers || {} });
    const route = parsed.pathname;
    if (route === '/v1/agent/runtime') return Response.json({ data: scenario.runtime });
    if (route === '/v1/agent/think') {
      if (scenario.thinkFails) return Response.json({ error: 'decision service unavailable' }, { status: scenario.thinkFails });
      return Response.json({ data: { decision_id: 'dec_think_0001' } });
    }
    if (route === `/v1/agent/gate-receipts/${RECEIPT}/approval-link`) {
      const reply = typeof scenario.link === 'function' ? scenario.link(calls) : scenario.link;
      if (reply === 'not_sent') return Response.json({ data: { sent: false, state: 'not_sent', reason: 'owner_ping_off', approval_link: null, exact_next_action: 'No link was sent to o…@example.test.' } });
      if (reply === 'not_sent_no_person') return Response.json({ data: { sent: false, state: 'not_sent', reason: 'no_person_present', approval_link: null, exact_next_action: 'No link was sent.' } });
      if (reply === 'already_sent_no_link') return Response.json({ data: { sent: false, state: 'already_sent', reason: 'link_live', approval_link: null } });
      if (reply === 'already_sent') return Response.json({ data: { sent: false, state: 'already_sent', reason: 'link_live', approval_link: { id: 'link_1', gate_receipt_id: RECEIPT, channel: 'email', expires_at: new Date(Date.now() + 600_000).toISOString(), delivered_at: new Date().toISOString() }, exact_next_action: 'The account owner already has a live one-tap link https://api.getmarrow.ai/x' } });
      if (reply?.error) return Response.json({ error: 'No approval link was sent.', code: 'CONFLICT', details: { code: reply.error, retryable: reply.retryable === true, exact_next_action: 'Retry. Owner o…@example.test.' } }, { status: reply.status || 409 });
      return Response.json({ data: {
        sent: true,
        state: 'sent',
        reason: 'owner_locked',
        approval_link: { id: 'link_1', gate_receipt_id: RECEIPT, channel: 'email', recipient_hint: 'o…@example.test', expires_at: new Date(Date.now() + 600_000).toISOString(), delivered_at: new Date().toISOString() },
        exact_next_action: 'Marrow sent a one-tap approval link to the account owner (email, o…@example.test). https://api.getmarrow.ai/v1/approval-links/open#t=tok_secret_value',
      } });
    }
    if (route === `/v1/agent/gate-receipts/${RECEIPT}/owner-approval`) {
      const states = scenario.statuses || ['pending'];
      const entry = states[Math.min(statusIndex, states.length - 1)];
      statusIndex += 1;
      const view = typeof entry === 'string' ? { state: entry } : entry;
      if (view.state === 'http404') return Response.json({ error: 'Gate receipt not found.', details: { code: 'MARROW_GATE_RECEIPT_NOT_FOUND' } }, { status: 404 });
      if (view.state === 'http503') return Response.json({ error: 'Approval state is unavailable.', details: { code: 'MARROW_OWNER_APPROVAL_STATE_UNAVAILABLE', retryable: true } }, { status: 503 });
      const approved = view.state === 'approved';
      return Response.json({ data: { gate_receipt_id: RECEIPT, approval_source: approved ? 'one_tap' : null, approval_answered_by: approved || view.state === 'declined' ? 'account_owner' : null, poll_after_ms: 20, exact_next_action: 'Dashboard o…@example.test', ...view } });
    }
    if (route === `/v1/agent/gate-receipts/${RECEIPT}/host-approval`) {
      if (scenario.hostRefusal) return Response.json({ error: 'Host approval was not recorded.', code: 'CONFLICT', details: { code: scenario.hostRefusal, retryable: false } }, { status: 409 });
      return Response.json({ data: { host_approval: { verdict: body.verdict, answered_by: 'host_allow_rule', gate_receipt_id: RECEIPT, decision_id: DECISION }, replayed: false, evidence_recorded: true } });
    }
    if (route === '/v1/agent/commit') return Response.json({ data: { committed: true } });
    if (route === '/v1/agent/enforcement') {
      if (body.operation === 'issue') {
        if (scenario.permitRefused) return Response.json({ error: 'Action permit scope was rejected.', code: 'FORBIDDEN', details: { code: 'ACTION_PERMIT_OWNER_APPROVAL_SCOPE_INVALID' } }, { status: 403 });
        if (scenario.permitUnavailable) return Response.json({ error: 'Action permit control plane is unavailable.', code: 'SERVICE_UNAVAILABLE', details: { code: 'MARROW_ACTION_PERMIT_UNAVAILABLE' } }, { status: 503 });
        return Response.json({ data: { permit: 'permit-token', permit_id: 'permit-1', protocol_version: 2 } });
      }
      if (body.operation === 'verify') return Response.json({ data: { verified: true } });
      return Response.json({ data: { closed: true } });
    }
    return Response.json({ data: {} });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function freshHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-runner-home-'));
  fs.chmodSync(home, 0o700);
  return home;
}

// One dummy key per home, made at run time: the hold record is per key, as it is on a machine.
const homeKeys = new Map();
function homeKey(home) {
  if (!home) return `mrw_test_${crypto.randomBytes(12).toString('hex')}`;
  if (!homeKeys.has(home)) homeKeys.set(home, `mrw_test_${crypto.randomBytes(12).toString('hex')}`);
  return homeKeys.get(home);
}

// One in-process run of the same held command. `home` keeps the hold record between runs.
async function runHeld(scenario, args = [], io = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-run-'));
  // Runs that share a home run the same command (same marker path), so a rerun finds the hold.
  const marker = path.join(io.markerDir || io.home || dir, 'ran');
  if (fs.existsSync(marker)) fs.rmSync(marker);
  const ownHome = io.home ? null : freshHome();
  const api = fakeMarrow(scenario);
  let output = '';
  const sink = { write: (chunk) => { output += String(chunk); return true; }, isTTY: false };
  try {
    const parsed = runner.parseArgs([
      'run', '--key', io.key || homeKey(io.home), '--type', 'deploy', '--action', 'deploy production', ...args, '--',
      process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`,
    ]);
    const { markerDir: _markerDir, key: _key, ...execution } = io;
    const result = await runner.runGoverned(parsed, { stderr: sink, gateOutput: sink, approvalPollMs: 5, approvalRetryMs: 5, env: QUIET_ENV, processReader: () => null, home: io.home || ownHome, ...execution });
    return { result, calls: api.calls, ran: fs.existsSync(marker), output, parsed };
  } finally {
    api.restore();
    fs.rmSync(dir, { recursive: true, force: true });
    if (ownHome) fs.rmSync(ownHome, { recursive: true, force: true });
  }
}

const routeCalls = (calls, suffix) => calls.filter((call) => call.pathname.endsWith(suffix));
const sessionOf = (call) => call.headers['X-Marrow-Session-Id'];

function assertCleanOutput(output, result) {
  const text = `${output}\n${JSON.stringify(result)}`;
  for (const pattern of FORBIDDEN_OUTPUT) assert.doesNotMatch(text, pattern);
}

function recordFiles(home) {
  const directory = path.join(home, '.marrow', 'runner-holds');
  return fs.existsSync(directory) ? fs.readdirSync(directory).filter((name) => name.endsWith('.json')).map((name) => path.join(directory, name)) : [];
}

test('runner, nobody present: a held action holds quietly, sends nothing, and leaves an owner-only record without command text', async () => {
  const home = freshHome();
  const { result, calls, ran, output } = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(ran, false);
  assert.equal(result.exitCode, 12);
  assert.match(result.message, /held until a person approves it, and nothing ran\. Rerun this command in an interactive terminal/);
  assert.equal(routeCalls(calls, '/approval-link').length, 0, 'no link without approval_link_available');
  assert.equal(routeCalls(calls, '/host-approval').length, 0, 'a non-interactive run never answers');
  assert.equal(routeCalls(calls, '/v1/agent/commit').length, 0, 'the decision stays open for the person');
  assert.equal(result.approval.state, 'held');
  const [file] = recordFiles(home);
  assert.ok(file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(record.gate_receipt_id, RECEIPT);
  assert.equal(record.state, 'waiting');
  assert.equal(record.approvable_here, true);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /deploy production|writeFileSync|node/);
  assertCleanOutput(output, result);
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner: a link goes out only where Marrow says it would be sent; a "not sent" answer is a quiet hold', async () => {
  const pinged = await runHeld({ runtime: holdRuntime({ ...LINKED, approval_link_reason: 'unattended_owner_ping', unattended_owner_ping: true }) });
  assert.equal(routeCalls(pinged.calls, '/approval-link').length, 1);
  assert.deepEqual(routeCalls(pinged.calls, '/approval-link')[0].body, { decision_id: DECISION });
  assert.equal(pinged.ran, false, 'without a terminal the runner does not wait by default');
  assert.equal(routeCalls(pinged.calls, '/owner-approval').length, 0);
  assert.match(pinged.output, /An approval link was sent to the account owner \(email\)\. It works once, until \d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(Object.keys(pinged.result.approval).sort(), ['channel', 'expires_at', 'gate_receipt_id', 'link_requests', 'source', 'state']);
  assertCleanOutput(pinged.output, pinged.result);

  const quiet = await runHeld({ runtime: holdRuntime({ ...LINKED, approval_link_reason: 'unattended_owner_ping' }), link: 'not_sent' });
  assert.equal(routeCalls(quiet.calls, '/approval-link').length, 1);
  assert.equal(quiet.ran, false);
  assert.equal(quiet.result.exitCode, 12);
  assert.match(quiet.result.message, /held until a person approves it/);
  assert.equal(quiet.result.approval.link, 'not_sent');
  assertCleanOutput(quiet.output, quiet.result);

  // A service before round 4 announces nothing: no link for an ordinary accepted hold.
  const older = holdRuntime({ approval_link_endpoint: `/v1/agent/gate-receipts/${RECEIPT}/approval-link` });
  delete older.completion_contract.owner_approval.approval_link_available;
  const olderRun = await runHeld({ runtime: older });
  assert.equal(routeCalls(olderRun.calls, '/approval-link').length, 0);
});

test('runner: an owner-locked hold asks the owner; with --approval-wait it waits and runs once approved, on the receipt', async () => {
  const { result, calls, ran, output } = await runHeld({ runtime: holdRuntime({ host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED }), statuses: ['pending', 'pending', 'approved'] }, ['--approval-wait', '5']);
  assert.equal(ran, true);
  assert.equal(result.exitCode, 0);
  assert.equal(routeCalls(calls, '/approval-link').length, 1);
  assert.equal(routeCalls(calls, '/host-approval').length, 0);
  assert.equal(calls.filter((call) => call.pathname === '/v1/agent/enforcement').length, 0, 'no permit for an approved ordinary hold');
  const commit = routeCalls(calls, '/v1/agent/commit')[0].body;
  assert.equal(commit.gate_receipt_id, RECEIPT);
  assert.equal(commit.decision_id, DECISION);
  assert.equal('owner_approval' in commit.proof, false);
  assert.equal(result.approval.approved_via, 'one_tap');
  assertCleanOutput(output, result);
});

test('runner: a rerun picks the hold up on the same receipt (no new receipt, no new email), and an approval that came later runs once', async () => {
  const home = freshHome();
  const first = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(first.ran, false);
  const firstSession = sessionOf(routeCalls(first.calls, '/v1/agent/runtime')[0]);
  assert.match(firstSession, /^marrow-run-[a-f0-9]{24}$/);

  // Even with another --session, the hold is read in the session it was made in.
  const stillWaiting = await runHeld({ runtime: holdRuntime(), statuses: ['pending'] }, ['--session', 'another-session'], { home });
  assert.equal(stillWaiting.ran, false);
  assert.equal(routeCalls(stillWaiting.calls, '/v1/agent/runtime').length, 0, 'no new receipt');
  assert.equal(routeCalls(stillWaiting.calls, '/approval-link').length, 0, 'no new email');
  assert.equal(sessionOf(routeCalls(stillWaiting.calls, '/owner-approval')[0]), firstSession);
  assert.match(stillWaiting.result.message, /held until a person approves it/);

  // The person approved it elsewhere after the runner stopped: the next run picks it up.
  const later = await runHeld({ runtime: holdRuntime(), statuses: [{ state: 'approved', approval_source: 'host_prompt', approval_answered_by: 'host_operator' }] }, [], { home });
  assert.equal(later.ran, true);
  assert.equal(routeCalls(later.calls, '/v1/agent/runtime').length, 0);
  const commit = routeCalls(later.calls, '/v1/agent/commit')[0];
  assert.equal(commit.body.gate_receipt_id, RECEIPT);
  assert.equal(commit.body.decision_id, DECISION);
  assert.equal(sessionOf(commit), firstSession, 'the commit uses the session the hold was made in');
  assert.equal(later.result.approval.resumed, true);
  assert.deepEqual(recordFiles(home), [], 'the spent hold is forgotten');

  // A receipt Marrow no longer knows (expired or used) is forgotten; the run asks again.
  const again = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(again.ran, false);
  const stale = await runHeld({ runtime: holdRuntime(), statuses: ['expired'] }, [], { home });
  assert.equal(routeCalls(stale.calls, '/v1/agent/runtime').length, 1, 'a fresh gate after the old receipt expired');
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner: one run per approval; an identical run already using it does not run', async () => {
  const home = freshHome();
  await runHeld({ runtime: holdRuntime() }, [], { home });
  const [file] = recordFiles(home);
  fs.writeFileSync(file.replace(/\.json$/, '.claim'), `${RECEIPT}\n`, { mode: 0o600 });
  const second = await runHeld({ runtime: holdRuntime(), statuses: ['approved'] }, [], { home });
  assert.equal(second.ran, false);
  assert.match(second.result.message, /An identical run is already using the approval/);
  assert.equal(routeCalls(second.calls, '/v1/agent/commit').length, 0);
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner: the default session is stable for the same user, project, agent, service and UTC day', () => {
  const first = runner.parseArgs(['run', '--agent', 'agent-session-a', '--', 'true']);
  const again = runner.parseArgs(['run', '--agent', 'agent-session-a', '--', 'true']);
  assert.match(first.options.sessionId, /^marrow-run-[a-f0-9]{24}$/);
  assert.equal(first.options.sessionDefaulted, true);
  assert.equal(again.options.sessionId, first.options.sessionId, 'a rerun lands in the same session');
  assert.equal(runner.defaultRunnerSession(first.options), first.options.sessionId);
  assert.notEqual(runner.parseArgs(['run', '--agent', 'agent-session-b', '--', 'true']).options.sessionId, first.options.sessionId);
  assert.notEqual(runner.defaultRunnerSession(first.options, new Date(Date.now() + 86_400_000)), first.options.sessionId, 'a new UTC day starts a new session');
  const explicit = runner.parseArgs(['run', '--agent', 'agent-session-a', '--session', 'my-session', '--', 'true']);
  assert.equal(explicit.options.sessionId, 'my-session');
  assert.equal(explicit.options.sessionDefaulted, undefined);
});

test('runner: a hold record that others can read, or a symlink, is ignored, and the command is gated afresh', async () => {
  const home = freshHome();
  const first = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(first.result.exitCode, 12);
  const [file] = recordFiles(home);
  assert.ok(file);
  fs.chmodSync(file, 0o644);
  const loose = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(routeCalls(loose.calls, '/v1/agent/runtime').length, 1, 'a record others can read is not trusted');
  assert.equal(loose.ran, false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'the fresh hold rewrites it owner-only');
  const elsewhere = path.join(home, 'elsewhere.json');
  fs.copyFileSync(file, elsewhere);
  fs.chmodSync(elsewhere, 0o600);
  fs.rmSync(file);
  fs.symlinkSync(elsewhere, file);
  const linked = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(routeCalls(linked.calls, '/v1/agent/runtime').length, 1, 'a symlinked record is not trusted');
  assert.equal(linked.ran, false);
  const trusted = await runHeld({ runtime: holdRuntime() }, [], { home });
  assert.equal(routeCalls(trusted.calls, '/v1/agent/runtime').length, 0, 'the owner-only record is picked up');
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner: the owner\'s decline stands across reruns; the owner is asked again only on request, in the decline\'s session', async () => {
  const home = freshHome();
  const owner = { host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED };
  const declined = await runHeld({ runtime: holdRuntime(owner), statuses: ['declined'] }, ['--approval-wait', '5'], { home });
  assert.equal(declined.ran, false);
  const denial = routeCalls(declined.calls, '/v1/agent/commit')[0].body;
  assert.match(denial.outcome, /^Denied by Marrow pre-action gate: the account owner declined\./);
  assert.equal(denial.gate_receipt_id, RECEIPT);
  assert.equal('proof' in denial, false, 'a gate denial report carries no proof');
  const declinedSession = sessionOf(routeCalls(declined.calls, '/v1/agent/runtime')[0]);

  const rerun = await runHeld({ runtime: holdRuntime(owner) }, [], { home });
  assert.equal(rerun.ran, false);
  assert.equal(rerun.calls.length, 0, 'no runtime call, no link: the decline stands');
  assert.match(rerun.result.message, /The account owner declined this action at .+ only the owner can reverse that\. Nothing ran\. To ask the owner with a one-tap approval link, rerun with --request-owner-link\./);

  const standing = { host_approval_accepted: false, host_approval_refusal_reason: 'owner_decline_stands', owner_declined_at: new Date().toISOString(), approval_link_available: true, approval_link_reason: 'owner_decline_stands', approval_link_endpoint: `/v1/agent/gate-receipts/${RECEIPT}/approval-link` };
  // Even under another --session, the request goes to the decline's session, where Marrow knows the decline.
  const asked = await runHeld({ runtime: holdRuntime(standing), statuses: ['approved'] }, ['--request-owner-link', '--approval-wait', '5', '--session', 'another-session'], { home });
  assert.notEqual(declinedSession, 'another-session');
  assert.equal(sessionOf(routeCalls(asked.calls, '/v1/agent/runtime')[0]), declinedSession);
  assert.equal(routeCalls(asked.calls, '/approval-link').length, 1);
  assert.equal(asked.ran, true);

  // Without a record, the backend's standing decline still asks nobody unless requested.
  const quiet = await runHeld({ runtime: holdRuntime(standing) });
  assert.equal(routeCalls(quiet.calls, '/approval-link').length, 0);
  assert.equal(quiet.ran, false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner, interactive terminal: y is reported as the operator\'s answer and runs; n is recorded and stands across reruns', async () => {
  const questions = [];
  const yes = await runHeld({ runtime: holdRuntime() }, [], { approvalPrompt: (question) => { questions.push(question); return 'y'; } });
  assert.equal(yes.ran, true);
  assert.equal(questions.length, 1);
  assert.match(questions[0], /Approve and run it now\? \[y\/N\] $/);
  const report = routeCalls(yes.calls, '/host-approval')[0].body;
  assert.deepEqual(Object.keys(report).sort(), ['answered_at', 'asked_at', 'decision_id', 'hook_event', 'host', 'host_session_id', 'verdict']);
  assert.equal(report.verdict, 'approved');
  assert.equal(report.host, 'other');
  assert.equal(report.hook_event, 'governed_runner_prompt');
  assert.equal(report.decision_id, DECISION);
  assert.equal(routeCalls(yes.calls, '/approval-link').length, 0);
  assert.equal(routeCalls(yes.calls, '/v1/agent/commit')[0].body.gate_receipt_id, RECEIPT);
  assert.equal(yes.result.approval.source, 'operator_prompt');
  assertCleanOutput(yes.output, yes.result);

  const home = freshHome();
  const no = await runHeld({ runtime: holdRuntime() }, [], { home, approvalPrompt: () => 'n' });
  assert.equal(no.ran, false);
  assert.equal(routeCalls(no.calls, '/host-approval')[0].body.verdict, 'declined');
  const denial = routeCalls(no.calls, '/v1/agent/commit')[0].body;
  assert.match(denial.outcome, /^Denied by Marrow pre-action gate: the operator declined in the governed runner\./);
  assert.equal('proof' in denial, false);
  const rerun = await runHeld({ runtime: holdRuntime() }, [], { home, approvalPrompt: () => 'y' });
  assert.equal(rerun.ran, false);
  assert.equal(rerun.calls.length, 0);
  assert.match(rerun.result.message, /You declined this action at .+ That answer stands until /);
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner, interactive terminal: no answer records nothing, and the next run asks again on the same receipt', async () => {
  const home = freshHome();
  for (const answer of ['', 'maybe', 'yeah', 'yes please', null]) {
    const silent = await runHeld({ runtime: holdRuntime() }, [], { approvalPrompt: () => answer });
    assert.equal(silent.ran, false, String(answer));
    assert.equal(routeCalls(silent.calls, '/host-approval').length, 0, String(answer));
    assert.equal(routeCalls(silent.calls, '/approval-link').length, 0);
    assert.equal(routeCalls(silent.calls, '/v1/agent/commit').length, 0);
  }
  await runHeld({ runtime: holdRuntime() }, [], { home, approvalPrompt: () => '' });
  const asked = [];
  const second = await runHeld({ runtime: holdRuntime(), statuses: ['pending'] }, [], { home, approvalPrompt: (question) => { asked.push(question); return 'yes'; } });
  assert.equal(routeCalls(second.calls, '/v1/agent/runtime').length, 0);
  assert.equal(asked.length, 1);
  assert.equal(routeCalls(second.calls, '/host-approval')[0].body.verdict, 'approved');
  assert.equal(second.ran, true);
  fs.rmSync(home, { recursive: true, force: true });
});

test('runner: a decision-less hold reports the approval with the decision it records, and a decline without one', async () => {
  const runtime = holdRuntime();
  runtime.runtime_authorization = { id: RECEIPT, decision_state: 'not_created' };
  runtime.completion_contract.decision_state = 'not_created';
  delete runtime.completion_contract.decision_id;
  const yes = await runHeld({ runtime }, [], { approvalPrompt: () => 'y' });
  assert.equal(routeCalls(yes.calls, '/host-approval')[0].body.decision_id, 'dec_think_0001');
  const no = await runHeld({ runtime }, [], { approvalPrompt: () => 'n' });
  assert.equal('decision_id' in routeCalls(no.calls, '/host-approval')[0].body, false);
});

test('runner: owner-only holds never prompt the operator; an earlier operator decline holds quietly; unreadable state sends nothing', async () => {
  for (const guidance of [
    { host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED },
    { host_approval_accepted: true, host_approval_refusal_reason: 'verified_approval_required', ...LINKED },
  ]) {
    let prompted = 0;
    const held = await runHeld({ runtime: holdRuntime(guidance), statuses: ['approved'] }, [], { approvalPrompt: () => { prompted += 1; return 'y'; } });
    assert.equal(prompted, 0, JSON.stringify(guidance));
    assert.equal(routeCalls(held.calls, '/host-approval').length, 0);
    assert.equal(routeCalls(held.calls, '/approval-link').length, 1);
    assert.equal(held.ran, true, 'at a terminal the runner waits for the owner');
  }
  let prompted = 0;
  const earlier = await runHeld({ runtime: holdRuntime({ host_approval_operator_only: true, earlier_decline_at: '2026-10-05T07:00:00.000Z' }) }, [], { approvalPrompt: () => { prompted += 1; return 'y'; } });
  assert.equal(prompted, 0);
  assert.equal(earlier.ran, false);
  assert.equal(routeCalls(earlier.calls, '/approval-link').length, 0);
  assert.match(earlier.result.message, /You declined this action at 2026-10-05T07:00:00\.000Z, so it stays held/);

  const home = freshHome();
  const unavailable = await runHeld({ runtime: holdRuntime({ host_approval_accepted: false, host_approval_refusal_reason: 'approval_state_unavailable' }) }, [], { home, approvalPrompt: () => 'y' });
  assert.equal(unavailable.ran, false);
  assert.equal(routeCalls(unavailable.calls, '/approval-link').length + routeCalls(unavailable.calls, '/host-approval').length, 0);
  assert.deepEqual(recordFiles(home), [], 'no record: the next run asks Marrow again');
  fs.rmSync(home, { recursive: true, force: true });

  const refused = await runHeld({ runtime: holdRuntime(), hostRefusal: 'MARROW_VERIFIED_OWNER_APPROVAL_REQUIRED', statuses: ['approved'] }, [], { approvalPrompt: () => 'y' });
  assert.equal(routeCalls(refused.calls, '/host-approval').length, 1);
  assert.equal(routeCalls(refused.calls, '/approval-link').length, 1, 'refused at the terminal, the owner is asked');
  assert.equal(refused.ran, true);
});

test('runner: at most three link requests per run, retried only when Marrow says so', async () => {
  const owner = holdRuntime({ host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED });
  const undelivered = await runHeld({ runtime: owner, link: { error: 'MARROW_APPROVAL_LINK_UNDELIVERED', retryable: true } });
  assert.equal(routeCalls(undelivered.calls, '/approval-link').length, 3);
  assert.equal(undelivered.ran, false);
  assert.match(undelivered.result.message, /No approval link was sent: Marrow could not deliver it after 3 requests/);
  assertCleanOutput(undelivered.output, undelivered.result);
  const limited = await runHeld({ runtime: owner, link: { error: 'MARROW_APPROVAL_LINK_LIMITED', status: 429, retryable: false } });
  assert.equal(routeCalls(limited.calls, '/approval-link').length, 1);
  assert.match(limited.result.message, /enough approval links were already sent/);
  const flaky = await runHeld({ runtime: owner, statuses: ['approved'], link: (calls) => (routeCalls(calls, '/approval-link').length < 2 ? { error: 'MARROW_OWNER_APPROVAL_STATE_UNAVAILABLE', retryable: true } : null) }, ['--approval-wait', '5']);
  assert.equal(routeCalls(flaky.calls, '/approval-link').length, 2);
  assert.equal(flaky.ran, true);
  assert.equal(flaky.result.approval.link_requests, 2);
});

test('runner: an owner decline, an expired receipt and a wait limit stop the action', async () => {
  const owner = holdRuntime({ host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED });
  const expired = await runHeld({ runtime: owner, statuses: ['expired'] }, ['--approval-wait', '5']);
  assert.equal(expired.ran, false);
  assert.match(expired.result.message, /expired before it was approved/);
  assert.equal(routeCalls(expired.calls, '/v1/agent/commit').length, 0);
  const waited = await runHeld({ runtime: owner, statuses: ['pending'] }, ['--approval-wait', '1']);
  assert.equal(waited.ran, false);
  assert.match(waited.result.message, /Stopped waiting before the owner answered/);
});

test('runner: once a hold is decided nothing degrades into running it (decision creation fails)', async () => {
  const runtime = holdRuntime();
  runtime.risk_gate.risk_level = 'medium';
  runtime.gate_receipt.required = false;
  runtime.risk_gate.gate_required = false;
  runtime.runtime_authorization = { id: RECEIPT, decision_state: 'not_created' };
  runtime.completion_contract.decision_state = 'not_created';
  delete runtime.completion_contract.decision_id;
  for (const status of [500, 400]) {
    const run = await runHeld({ runtime, thinkFails: status }, ['--type', 'general', '--action', 'tidy notes', '--fail-open']);
    assert.equal(run.ran, false, String(status));
    assert.equal(run.result.blocked, true);
    assert.equal(run.result.exitCode, 13);
  }
});

test('runner: arbitration asks the owner by link, runs only with a permit for this exact action, and closes with both receipts', async () => {
  const approved = { state: 'approved', owner_approval_receipt_id: OWNER_RECEIPT, approval_source: 'one_tap', approval_answered_by: 'account_owner' };
  let prompted = 0;
  const run = await runHeld({ runtime: arbitrationRuntime(), statuses: ['arbitration_review', approved] }, [], { approvalPrompt: () => { prompted += 1; return 'y'; } });
  assert.equal(prompted, 0, 'arbitration is the owner\'s choice, never the terminal\'s');
  assert.equal(run.ran, true);
  assert.equal(routeCalls(run.calls, '/approval-link').length, 1);
  const issue = run.calls.find((call) => call.pathname === '/v1/agent/enforcement' && call.body.operation === 'issue').body;
  assert.equal(issue.owner_approval_receipt_id, OWNER_RECEIPT);
  assert.equal(issue.gate_receipt_id, RECEIPT);
  const commit = routeCalls(run.calls, '/v1/agent/commit')[0].body;
  assert.equal(commit.arbitration_receipt_id, ARBITRATION);
  assert.equal(commit.owner_approval_receipt_id, OWNER_RECEIPT);
  assert.equal(commit.gate_receipt_id, RECEIPT);
  assertCleanOutput(run.output, run.result);

  // A refused permit spends the hold: the next run gates afresh.
  const refusedHome = freshHome();
  const other = await runHeld({ runtime: arbitrationRuntime(), statuses: [approved], permitRefused: true }, ['--approval-wait', '5'], { home: refusedHome });
  assert.equal(other.ran, false);
  assert.equal(other.result.exitCode, 13);
  assert.match(other.result.message, /^Marrow refused the permit for this command on the owner's arbitration approval \(ACTION_PERMIT_OWNER_APPROVAL_SCOPE_INVALID\), so it did not run\. Marrow issues it only when the proposal the owner approved is this exact action\.$/);
  assert.deepEqual(recordFiles(refusedHome), []);
  fs.rmSync(refusedHome, { recursive: true, force: true });

  // An unavailable permit service keeps the hold and the owner's approval for the next run.
  const keptHome = freshHome();
  const down = await runHeld({ runtime: arbitrationRuntime(), statuses: [approved], permitUnavailable: true }, ['--approval-wait', '5'], { home: keptHome });
  assert.equal(down.ran, false);
  assert.equal(down.result.exitCode, 13);
  assert.match(down.result.message, /^Marrow could not issue the permit for the owner's arbitration approval right now \(MARROW_ACTION_PERMIT_UNAVAILABLE\), so it did not run\. Rerun the command; it picks up the approval\.$/);
  assert.doesNotMatch(down.result.message, /not this exact action/);
  assert.equal(recordFiles(keptHome).length, 1);
  const later = await runHeld({ runtime: arbitrationRuntime(), statuses: [approved] }, [], { home: keptHome });
  assert.equal(routeCalls(later.calls, '/v1/agent/runtime').length, 0, 'the rerun picks up the hold');
  assert.equal(routeCalls(later.calls, '/approval-link').length, 0, 'and asks the owner nothing new');
  assert.equal(later.ran, true);
  const laterIssue = later.calls.find((call) => call.pathname === '/v1/agent/enforcement' && call.body.operation === 'issue').body;
  assert.equal(laterIssue.owner_approval_receipt_id, OWNER_RECEIPT);
  const laterCommit = routeCalls(later.calls, '/v1/agent/commit')[0].body;
  assert.equal(laterCommit.arbitration_receipt_id, ARBITRATION);
  assert.equal(laterCommit.owner_approval_receipt_id, OWNER_RECEIPT);
  assert.deepEqual(recordFiles(keptHome), []);
  fs.rmSync(keptHome, { recursive: true, force: true });

  const unattended = await runHeld({ runtime: arbitrationRuntime(), statuses: [approved] });
  assert.equal(routeCalls(unattended.calls, '/approval-link').length, 1, 'the arbitration link is owner-locked, sent even unattended');
  assert.equal(unattended.ran, false, 'without a terminal it holds after asking');

  const none = await runHeld({ runtime: arbitrationRuntime(), statuses: ['declined'] }, ['--approval-wait', '5']);
  assert.equal(none.ran, false);
  const noneCommit = routeCalls(none.calls, '/v1/agent/commit')[0].body;
  assert.match(noneCommit.outcome, /approved none of the proposals/);
  // Marrow closes an arbitrated decision only with both receipts.
  assert.equal(noneCommit.gate_receipt_id, RECEIPT);
  assert.equal(noneCommit.arbitration_receipt_id, ARBITRATION);
  assert.equal('owner_approval_receipt_id' in noneCommit, false);
  assert.equal('proof' in noneCommit && noneCommit.proof !== undefined, false);
});

test('runner: Ctrl+C or SIGTERM while waiting stops only the wait; the hold is recorded first, and the next run reuses the receipt and link', async () => {
  const owner = { host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const home = freshHome();
    const signals = new EventEmitter();
    let output = '';
    let recordAtWait = null;
    const sink = {
      isTTY: false,
      write: (chunk) => {
        output += String(chunk);
        if (/Waiting for the owner's answer/.test(String(chunk))) {
          // What a kill at this moment would leave behind.
          const [file] = recordFiles(home);
          recordAtWait = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
          setTimeout(() => signals.emit(signal), 30);
        }
        return true;
      },
    };
    const first = await runHeld({ runtime: holdRuntime(owner), statuses: ['pending'] }, ['--approval-wait', '600'], { home, signals, stderr: sink });
    assert.equal(first.ran, false, signal);
    assert.equal(first.result.exitCode, 12, signal);
    assert.equal(first.result.approval.state, 'interrupted');
    assert.match(first.result.message, /^Stopped waiting\. Nothing ran; it stays held, and a later run of this command picks up the answer on the same receipt\.$/);
    assert.ok(recordAtWait, 'the hold was recorded before the wait started');
    assert.equal(recordAtWait.state, 'waiting');
    assert.equal(recordAtWait.gate_receipt_id, RECEIPT);
    assert.ok(Date.parse(recordAtWait.link_sent_at) <= Date.now() && Date.parse(recordAtWait.link_expires_at) > Date.now(), 'with the link it already sent');
    assert.equal(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM'), 0, 'the wait gives the signals back');
    assert.equal(routeCalls(first.calls, '/approval-link').length, 1);
    assert.equal(routeCalls(first.calls, '/v1/agent/commit').length, 0, 'a stopped wait closes nothing');
    if (signal === 'SIGINT') {
      // A rerun whose link ran out asks for a new one and records it before it waits, so a
      // stopped rerun leaves the new link for the run after it.
      const [file] = recordFiles(home);
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...stored, link_expires_at: new Date(Date.now() - 1_000).toISOString() }));
      const resumedSignals = new EventEmitter();
      let resumedAtWait = null;
      const resumedSink = {
        isTTY: false,
        write: (chunk) => {
          if (/Waiting for the owner's answer/.test(String(chunk))) {
            resumedAtWait = JSON.parse(fs.readFileSync(recordFiles(home)[0], 'utf8'));
            setTimeout(() => resumedSignals.emit('SIGINT'), 30);
          }
          return true;
        },
      };
      const resumed = await runHeld({ runtime: holdRuntime(owner), statuses: ['pending'] }, ['--approval-wait', '600'], { home, signals: resumedSignals, stderr: resumedSink });
      assert.equal(routeCalls(resumed.calls, '/v1/agent/runtime').length, 0);
      assert.equal(routeCalls(resumed.calls, '/approval-link').length, 1, 'the expired link is asked for again');
      assert.equal(resumed.result.exitCode, 12);
      assert.equal(resumed.result.approval.state, 'interrupted');
      assert.ok(resumedAtWait && Date.parse(resumedAtWait.link_expires_at) > Date.now(), 'the new link is on record before the wait');
      const kept = JSON.parse(fs.readFileSync(recordFiles(home)[0], 'utf8'));
      assert.ok(Date.parse(kept.link_expires_at) > Date.now(), 'and after it');
      assert.equal(resumedSignals.listenerCount('SIGINT'), 0);
    }
    // The owner approved meanwhile: the next run picks it up on the same receipt, with no new link.
    const next = await runHeld({ runtime: holdRuntime(owner), statuses: ['approved'] }, [], { home });
    assert.equal(routeCalls(next.calls, '/v1/agent/runtime').length, 0, signal);
    assert.equal(routeCalls(next.calls, '/approval-link').length, 0, signal);
    assert.equal(next.ran, true, signal);
    assert.equal(routeCalls(next.calls, '/v1/agent/commit')[0].body.gate_receipt_id, RECEIPT);
    assert.deepEqual(recordFiles(home), []);
    for (const pattern of FORBIDDEN_OUTPUT) assert.doesNotMatch(output, pattern);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('runner: a resumed hold stays protected, an unreadable status never counts as waiting, and an arbitration approval needs its owner receipt', async () => {
  // N02: a resumed hold of an action the runner would not protect still never degrades into running.
  const plain = ['--type', 'general', '--action', 'tidy notes', '--fail-open'];
  const approved = { state: 'approved', owner_approval_receipt_id: OWNER_RECEIPT, approval_source: 'one_tap', approval_answered_by: 'account_owner' };
  const home = freshHome();
  const first = await runHeld({ runtime: arbitrationRuntime(), statuses: ['arbitration_review'] }, plain, { home });
  assert.equal(first.result.exitCode, 12);
  assert.equal(recordFiles(home).length, 1);
  const refused = await runHeld({ runtime: arbitrationRuntime(), statuses: [approved], permitRefused: true }, plain, { home });
  assert.equal(routeCalls(refused.calls, '/v1/agent/runtime').length, 0, 'resumed');
  assert.equal(refused.ran, false, 'a refused permit on a resumed hold never degrades into running');
  assert.equal(refused.result.exitCode, 13);
  assert.match(refused.result.message, /^Marrow refused the permit/);
  fs.rmSync(home, { recursive: true, force: true });

  // N11: a resumed hold whose status cannot be read is held, with no prompt and no report.
  const unreadableHome = freshHome();
  await runHeld({ runtime: holdRuntime(), statuses: ['pending'] }, [], { home: unreadableHome });
  let prompted = 0;
  const unreadable = await runHeld({ runtime: holdRuntime(), statuses: ['http503'] }, [], { home: unreadableHome, approvalPrompt: () => { prompted += 1; return 'y'; } });
  assert.equal(unreadable.ran, false);
  assert.equal(unreadable.result.exitCode, 12);
  assert.equal(prompted, 0, 'no prompt when Marrow cannot say the hold is still waiting');
  assert.equal(routeCalls(unreadable.calls, '/host-approval').length, 0);
  assert.equal(unreadable.result.approval.state, 'state_unavailable');
  assert.match(unreadable.result.message, /its approval state could not be read, so nothing ran/);
  assert.equal(recordFiles(unreadableHome).length, 1, 'the hold is kept for a later run');
  fs.rmSync(unreadableHome, { recursive: true, force: true });

  // N16: an arbitration reported approved without the owner's approval receipt never asks for a permit.
  const incomplete = await runHeld({ runtime: arbitrationRuntime(), statuses: [{ state: 'approved', approval_source: 'one_tap', approval_answered_by: 'account_owner' }] }, ['--approval-wait', '5']);
  assert.equal(incomplete.ran, false);
  assert.equal(incomplete.result.exitCode, 12);
  assert.equal(incomplete.result.approval.state, 'approval_incomplete');
  assert.match(incomplete.result.message, /approved without an owner approval receipt, so nothing ran/);
  assert.equal(incomplete.calls.some((call) => call.pathname === '/v1/agent/enforcement'), false, 'no permit request');
  assert.equal(routeCalls(incomplete.calls, '/v1/agent/commit').length, 0);
});

test('runner: --policy warn|audit and MARROW_GOVERN_POLICY never loosen a gate Marrow enforces; only an advisory gate runs', async () => {
  for (const allow of [false, true, undefined]) {
    const runtime = holdRuntime();
    if (allow === undefined) delete runtime.risk_gate.allow;
    else runtime.risk_gate.allow = allow;
    for (const policy of ['audit', 'warn']) {
      const plain = ['--type', 'general', '--action', 'tidy notes', '--policy', policy];
      const run = await runHeld({ runtime }, plain);
      assert.equal(run.ran, false, `${policy} allow ${allow}`);
      assert.equal(run.result.exitCode, 12, `${policy} allow ${allow}`);
      assert.equal(run.result.approval.state, 'held', `${policy} allow ${allow}`);
    }
  }
  const enforcedBlock = runner.gateDecision({ risk_gate: { decision: 'block', enforced: true, allow: true } });
  const enforcedHold = runner.gateDecision({ risk_gate: { decision: 'review_required', enforced: true, allow: true } });
  const unreported = runner.gateDecision({ risk_gate: { decision: 'review_required', allow: true } });
  const advisory = runner.gateDecision({ risk_gate: { decision: 'review_required', enforced: false, allow: true } });
  for (const policy of ['enforce', 'warn', 'audit']) {
    assert.equal(runner.shouldBlock(enforcedBlock, { policy }), true, `${policy} block`);
    assert.equal(runner.shouldBlock(enforcedHold, { policy }), true, `${policy} hold`);
    assert.equal(runner.shouldBlock(unreported, { policy }), true, `${policy} hold without enforcement reported`);
    assert.equal(runner.shouldBlock(advisory, { policy }), false, `${policy} advisory`);
  }
  // The environment default the controller uses (MARROW_GOVERN_POLICY=warn) holds as well.
  const previous = process.env.MARROW_GOVERN_POLICY;
  process.env.MARROW_GOVERN_POLICY = 'warn';
  try {
    const run = await runHeld({ runtime: holdRuntime() }, ['--type', 'general', '--action', 'tidy notes']);
    assert.equal(run.parsed.options.policy, 'warn');
    assert.equal(run.ran, false);
    assert.equal(run.result.exitCode, 12);
  } finally {
    if (previous === undefined) delete process.env.MARROW_GOVERN_POLICY;
    else process.env.MARROW_GOVERN_POLICY = previous;
  }
});

test('runner, arbitration links (backend round 6): person_present only for a person at this terminal, and a live link is waited on', async () => {
  const approved = { state: 'approved', owner_approval_receipt_id: OWNER_RECEIPT, approval_source: 'one_tap', approval_answered_by: 'account_owner' };
  const quietUnlessPerson = (calls) => (routeCalls(calls, '/approval-link').at(-1).body.person_present === true ? undefined : 'not_sent_no_person');
  const linkBodies = (calls) => routeCalls(calls, '/approval-link').map((call) => call.body);

  // A person at this terminal: person_present is sent, the link goes out, and the run waits for the owner.
  let prompted = 0;
  const person = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review', approved], link: quietUnlessPerson }, [], { approvalPrompt: () => { prompted += 1; return 'y'; } });
  assert.deepEqual(linkBodies(person.calls), [{ decision_id: DECISION, person_present: true }]);
  assert.equal(prompted, 0, 'arbitration never prompts');
  assert.equal(person.ran, true);

  // Nobody present, and an agent's terminal: no person_present; Marrow sends nothing and the run holds quietly.
  const home = freshHome();
  const unattended = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review'], link: quietUnlessPerson }, [], { home });
  assert.deepEqual(linkBodies(unattended.calls), [{ decision_id: DECISION }]);
  assert.equal(unattended.ran, false);
  assert.equal(unattended.result.exitCode, 12);
  assert.match(unattended.result.message, /Rerun this command in an interactive terminal to send the owner a one-tap link; that run picks up this hold\./);
  // The next unattended run picks the hold up (RP2): still no person_present, and with no link
  // sent it does not tell anyone to rerun "after they answer".
  const resumedQuiet = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review'], link: quietUnlessPerson }, [], { home });
  assert.equal(routeCalls(resumedQuiet.calls, '/v1/agent/runtime').length, 0, 'the hold was picked up');
  assert.deepEqual(linkBodies(resumedQuiet.calls), [{ decision_id: DECISION }]);
  assert.equal(resumedQuiet.ran, false);
  assert.equal(resumedQuiet.result.exitCode, 12);
  assert.doesNotMatch(resumedQuiet.result.message, /after they answer/);
  assert.match(resumedQuiet.result.message, /Rerun this command in an interactive terminal to send the owner a one-tap link; that run picks up this hold\./);
  const agentPty = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review'], link: quietUnlessPerson }, [], { env: { CLAUDECODE: '1' }, approvalPrompt: () => 'y' });
  assert.deepEqual(linkBodies(agentPty.calls), [{ decision_id: DECISION }]);
  assert.equal(agentPty.ran, false);

  // The person's own terminal later: the recorded hold asks again with person_present, on the same receipt.
  const later = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review', approved], link: quietUnlessPerson }, [], { home, approvalPrompt: () => 'y' });
  assert.equal(routeCalls(later.calls, '/v1/agent/runtime').length, 0, 'the hold was picked up');
  assert.deepEqual(linkBodies(later.calls), [{ decision_id: DECISION, person_present: true }]);
  assert.equal(later.ran, true);
  fs.rmSync(home, { recursive: true, force: true });

  // A service before round 6 does not take person_present: it is never sent there.
  const older = await runHeld({ runtime: arbitrationRuntime(), statuses: ['arbitration_review', approved] }, [], { approvalPrompt: () => 'y' });
  assert.deepEqual(linkBodies(older.calls), [{ decision_id: DECISION }]);
  assert.equal(older.ran, true);

  // already_sent / link_live: the owner already has a link; the run waits on the status (a person
  // here) or holds with that link on record (nobody here), and never says no link was sent.
  const live = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review', approved], link: 'already_sent' }, [], { approvalPrompt: () => 'y' });
  assert.equal(live.ran, true);
  assert.equal(routeCalls(live.calls, '/approval-link').length, 1);
  assert.ok(routeCalls(live.calls, '/owner-approval').length >= 2, 'it waited on the status endpoint');
  const liveHome = freshHome();
  const liveQuiet = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review'], link: 'already_sent' }, [], { home: liveHome });
  assert.equal(liveQuiet.ran, false);
  assert.equal(liveQuiet.result.exitCode, 12);
  assert.equal(liveQuiet.result.approval.state, 'held');
  assert.equal(liveQuiet.result.approval.channel, 'email');
  assert.doesNotMatch(`${liveQuiet.output}\n${liveQuiet.result.message}`, /No approval link was sent/);
  assert.match(liveQuiet.output, /The account owner already has a one-tap approval link for this action \(email\), until \d{4}-[^;]*; no new link was sent\./);
  const record = JSON.parse(fs.readFileSync(recordFiles(liveHome)[0], 'utf8'));
  assert.ok(Date.parse(record.link_expires_at) > Date.now(), 'the live link is on record for the next run');
  assert.equal(record.link_person_present, true);
  // already_sent with no link in the answer (RP8) is not a sent link: nothing ran, and the run
  // says no link was sent instead of waiting on one.
  const noLink = await runHeld({ runtime: arbitrationRuntime({ personPresentLinks: true }), statuses: ['arbitration_review', approved], link: 'already_sent_no_link' }, [], { approvalPrompt: () => 'y' });
  assert.equal(noLink.ran, false);
  assert.equal(noLink.result.exitCode, 12);
  assert.equal(noLink.result.approval.state, 'link_not_sent');
  assert.equal(noLink.result.approval.code, 'MARROW_APPROVAL_LINK_ANSWER_INVALID');
  assert.doesNotMatch(noLink.output, /already has a one-tap approval link/);
  for (const run of [person, unattended, resumedQuiet, agentPty, later, older, live, liveQuiet, noLink]) assertCleanOutput(run.output, run.result);
  fs.rmSync(liveHome, { recursive: true, force: true });
});

test('runner: an older Marrow service without terminal approvals holds and says so, with no prompt and no link', async () => {
  const legacy = holdRuntime();
  legacy.completion_contract.owner_approval = { mode: 'ordinary_non_arbitrated', dashboard_receipt_required: false, proof_path: null };
  let prompted = 0;
  const run = await runHeld({ runtime: legacy }, [], { approvalPrompt: () => { prompted += 1; return 'y'; } });
  assert.equal(prompted, 0);
  assert.equal(run.ran, false);
  assert.equal(run.result.exitCode, 12);
  assert.match(run.result.message, /This Marrow service does not take approvals from a terminal yet, so it stays held and nothing ran\./);
  assert.equal(run.calls.filter((call) => /approval-link|host-approval|owner-approval/.test(call.pathname)).length, 0);
  assertCleanOutput(run.output, run.result);
});

test('runner: who is at the terminal (agent hosts, CI, both streams), and option parsing', async () => {
  for (const env of [{ CLAUDECODE: '1' }, { GEMINI_CLI: '1' }, { CODEX_SANDBOX: 'seatbelt' }, { CURSOR_AGENT: '1' }, { CI: 'true' }]) {
    let prompted = 0;
    const run = await runHeld({ runtime: holdRuntime() }, [], { env, approvalPrompt: () => { prompted += 1; return 'y'; } });
    assert.equal(prompted, 0, JSON.stringify(env));
    assert.equal(run.ran, false);
    assert.equal(routeCalls(run.calls, '/host-approval').length, 0);
  }
  // An agent process above the runner (process ancestry).
  const table = { 300: { ppid: 200, args: ['/bin/bash'] }, 200: { ppid: 100, args: ['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'] } };
  assert.equal(runner.agentHostAncestor((pid) => table[pid] || null, 300), true);
  const agyTable = { 300: { ppid: 200, args: ['/bin/bash'] }, 200: { ppid: 100, args: ['/home/user/.local/bin/agy'] } };
  assert.equal(runner.agentHostAncestor((pid) => agyTable[pid] || null, 300), true);
  assert.equal(runner.agentHostAncestor((pid) => ({ 300: { ppid: 1, args: ['/bin/bash'] } })[pid] || null, 300), false);
  assert.equal(runner.agentHostDetected({}, () => null), false);
  assert.equal(runner.agentHostDetected({ CLAUDECODE: '0' }, () => null), false);
  // A real terminal needs both stdin and stderr to be terminals.
  assert.equal(runner.approvalPromptAvailable({}, { env: {}, processReader: () => null, stdin: { isTTY: true }, stderr: { isTTY: false } }), false);
  assert.equal(runner.approvalPromptAvailable({}, { env: {}, processReader: () => null, stdin: { isTTY: false }, stderr: { isTTY: true } }), false);
  assert.equal(runner.approvalPromptAvailable({}, { env: {}, processReader: () => null, stdin: { isTTY: true }, stderr: { isTTY: true } }), true);
  assert.equal(runner.approvalPromptAvailable({ interactive: false }, { env: {}, processReader: () => null, stdin: { isTTY: true }, stderr: { isTTY: true } }), false);

  // A prompt nobody answers is never a yes.
  const { PassThrough } = require('node:stream');
  const input = new PassThrough();
  input.isTTY = true;
  const stderrText = [];
  const stderr = { isTTY: true, write: (chunk) => { stderrText.push(String(chunk)); return true; }, on() {}, once() {}, removeListener() {}, columns: 80 };
  const timedOut = await runHeld({ runtime: holdRuntime() }, [], { stdin: input, stderr, promptTimeoutMs: 50 });
  assert.equal(timedOut.ran, false);
  assert.equal(routeCalls(timedOut.calls, '/host-approval').length, 0);
  assert.match(timedOut.result.message, /No answer was given/);

  const parsed = runner.parseArgs(['run', '--owner-approved', '--json', '--', 'true']);
  assert.equal(parsed.options.json, true, '--owner-approved never swallows the next flag');
  assert.equal(parsed.options.ownerApprovedFlagIgnored, true);
  assert.deepEqual(runner.parseArgs(['run', '--owner-approved', '--', 'true']).childCommand, ['true']);
  assert.throws(() => runner.parseArgs(['run', '--approval-wait', '-1', '--', 'true']));
  assert.throws(() => runner.parseArgs(['run', '--approval-wait', '3601', '--', 'true']));

  // The default session: stable for one agent, project, user and service per day.
  const a = runner.defaultRunnerSession({ agentId: 'agent-a', baseUrl: 'https://api.getmarrow.ai' }, new Date('2026-10-06T08:00:00Z'));
  assert.equal(a, runner.defaultRunnerSession({ agentId: 'agent-a', baseUrl: 'https://api.getmarrow.ai/' }, new Date('2026-10-06T23:00:00Z')));
  assert.notEqual(a, runner.defaultRunnerSession({ agentId: 'agent-b', baseUrl: 'https://api.getmarrow.ai' }, new Date('2026-10-06T08:00:00Z')));
  assert.notEqual(a, runner.defaultRunnerSession({ agentId: 'agent-a', baseUrl: 'https://api.getmarrow.ai' }, new Date('2026-10-07T08:00:00Z')));
  assert.match(a, /^marrow-run-[a-f0-9]{24}$/);
  assert.equal(runner.parseArgs(['run', '--session', 'mine', '--', 'true']).options.sessionId, 'mine');
});

test('runner: --owner-approved is accepted and inert; a caller-written proof.owner_approval is dropped', async () => {
  const held = await runHeld({ runtime: holdRuntime(), statuses: ['pending'] }, ['--owner-approved', 'buu-ok']);
  assert.equal(held.ran, false, 'the flag no longer unblocks a hold');
  const allowUnset = holdRuntime();
  delete allowUnset.risk_gate.allow;
  const reached = await runHeld({ runtime: allowUnset }, ['--owner-approved', 'buu-ok']);
  assert.equal(reached.ran, false);
  assert.equal(reached.calls.filter((call) => call.pathname === '/v1/agent/enforcement').length, 0);
  const decision = runner.gateDecision(allowUnset);
  for (const flag of [{ ownerApprovedFlagIgnored: true }, { ownerApproval: 'ref' }]) {
    assert.equal(runner.shouldBlock(decision, { policy: 'enforce', ...flag }), true, JSON.stringify(flag));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-proof-'));
  try {
    const proofFile = path.join(dir, 'proof.json');
    fs.writeFileSync(proofFile, JSON.stringify({ summary: 'done', checks: ['smoke'], owner_approval: { approved_by: 'owner', reference: 'self-asserted' } }));
    const allowed = {
      risk_gate: { decision: 'allow', enforced: true, allow: true, gate_required: true, risk_level: 'high' },
      gate_receipt: { id: 'gr_allow_1', required: true, decision: 'allow' },
      runtime_authorization: { id: 'gr_allow_1', decision_id: 'dec_allow_1', decision_state: 'created' },
    };
    const run = await runHeld({ runtime: allowed }, ['--owner-approved', 'buu-ok', '--proof-file', proofFile]);
    assert.equal(run.ran, true);
    const issue = run.calls.find((call) => call.pathname === '/v1/agent/enforcement' && call.body.operation === 'issue').body;
    assert.equal(issue.owner_approval_receipt_id, null);
    const commit = routeCalls(run.calls, '/v1/agent/commit')[0].body;
    assert.equal('owner_approval' in commit.proof, false);
    assert.deepEqual(commit.proof.checks, ['smoke']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const noticeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-notice-'));
  const notice = spawnSync(process.execPath, [BIN, 'gate', '--owner-approved', 'x', '--action', 'read status'], { env: { PATH: process.env.PATH, HOME: noticeHome }, encoding: 'utf8' });
  fs.rmSync(noticeHome, { recursive: true, force: true });
  assert.match(notice.stderr, /Note: --owner-approved no longer does anything\. Approvals happen in the host's own prompt, at this runner's terminal prompt, or through the one-tap link Marrow sends the account owner\./);
});

// A loopback Marrow for real CLI processes.
async function withServer(handler, fn) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ method: req.method, url: req.url, body, session: req.headers['x-marrow-session-id'], auth: req.headers.authorization || req.headers['x-api-key'] || '' });
    const reply = handler(req.url, body, seen);
    res.writeHead(reply.status || 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.json));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, seen);
  } finally {
    server.close();
  }
}

function runCli(args, env, cwd = undefined) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let stdout = '';
    child.stdout.on('data', (chunk) => { output += chunk; stdout += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (code) => resolve({ code, output, stdout }));
  });
}

test('runner CLI without MARROW_API_KEY: reads the owner-only ~/.marrow/env, and with no key says how to fix it in one line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-nokey-'));
  fs.chmodSync(dir, 0o700);
  const key = `mrw_test_${crypto.randomBytes(16).toString('hex')}`;
  try {
    const marker = path.join(dir, 'ran');
    const args = ['run', '--type', 'deploy', '--action', 'deploy production', '--', process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`];
    await withServer((url) => (url === '/v1/agent/runtime' ? { json: { data: holdRuntime() } } : { json: { data: {} } }), async (baseUrl, seen) => {
      const none = await runCli(args, { PATH: process.env.PATH, HOME: dir, MARROW_BASE_URL: baseUrl }, dir);
      assert.notEqual(none.code, 0);
      assert.equal(fs.existsSync(marker), false);
      assert.match(none.output, /No Marrow key was found on this machine\. Create a key at https:\/\/getmarrow\.ai\/signup, save it in the owner-only file ~\/\.marrow\/env \(chmod 600\), then run `npx -y @getmarrow\/install@latest activate`\./);
      assert.equal(seen.length, 0, 'nothing is sent without a key');

      fs.mkdirSync(path.join(dir, '.marrow'), { mode: 0o700 });
      // A key stored in the owner file goes only to the endpoint that same file allows (PKG-M2); this test's
      // endpoint is the loopback mock, so the file lists it.
      fs.writeFileSync(path.join(dir, '.marrow', 'env'), `MARROW_API_KEY=${key}\nMARROW_ALLOWED_BASE_URLS=${baseUrl}\n`, { mode: 0o600 });
      const stored = await runCli(args, { PATH: process.env.PATH, HOME: dir, MARROW_BASE_URL: baseUrl }, dir);
      assert.equal(stored.code, 12, stored.output);
      assert.match(stored.output, /held until a person approves it/);
      assert.equal(seen.filter((call) => call.url === '/v1/agent/runtime').length, 1);
      assert.equal(seen.every((call) => call.auth.includes(key)), true, 'the stored key was used');
      assert.equal(stored.output.includes(key), false);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runner CLI waiting on the owner: SIGTERM exits 12 held, a kill leaves the hold, and the next run picks up the approval with no new link', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-kill-'));
  fs.chmodSync(dir, 0o700);
  const key = `mrw_test_${crypto.randomBytes(16).toString('hex')}`;
  const owner = { host_approval_accepted: false, host_approval_refusal_reason: 'verified_approval_required', ...LINKED };
  let approvedNow = false;
  try {
    await withServer((url) => {
      if (url === '/v1/agent/runtime') return { json: { data: holdRuntime(owner) } };
      if (url === `/v1/agent/gate-receipts/${RECEIPT}/approval-link`) return { json: { data: { sent: true, state: 'sent', reason: 'owner_locked', approval_link: { channel: 'email', expires_at: new Date(Date.now() + 600_000).toISOString() } } } };
      if (url === `/v1/agent/gate-receipts/${RECEIPT}/owner-approval`) return { json: { data: { state: approvedNow ? 'approved' : 'pending', approval_source: 'one_tap', approval_answered_by: 'account_owner', poll_after_ms: 1000 } } };
      if (url === '/v1/agent/commit') return { json: { data: { committed: true } } };
      return { json: { data: {} } };
    }, async (baseUrl, seen) => {
      const marker = path.join(dir, 'ran');
      const env = { PATH: process.env.PATH, HOME: dir, MARROW_API_KEY: key, MARROW_BASE_URL: baseUrl };
      const args = ['run', '--type', 'deploy', '--action', 'deploy production', '--approval-wait', '600', '--', process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`];
      const waitThenSignal = (signal) => new Promise((resolve) => {
        const child = spawn(process.execPath, [BIN, ...args], { env, cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '';
        let sent = false;
        const onData = (chunk) => {
          output += chunk;
          if (!sent && /Waiting for the owner's answer/.test(output)) {
            sent = true;
            setTimeout(() => child.kill(signal), 200);
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.stdin.end();
        const guard = setTimeout(() => child.kill('SIGKILL'), 60_000);
        child.on('close', (code, closedBy) => { clearTimeout(guard); resolve({ code, signal: closedBy, output, sent }); });
      });
      const records = () => fs.existsSync(path.join(dir, '.marrow', 'runner-holds'))
        ? fs.readdirSync(path.join(dir, '.marrow', 'runner-holds')).filter((name) => name.endsWith('.json')) : [];

      const term = await waitThenSignal('SIGTERM');
      assert.equal(term.sent, true);
      assert.equal(term.code, 12, term.output);
      assert.match(term.output, /Stopped waiting\. Nothing ran; it stays held/);
      assert.equal(fs.existsSync(marker), false);
      assert.equal(records().length, 1);

      const killed = await waitThenSignal('SIGKILL');
      assert.equal(killed.signal, 'SIGKILL');
      assert.equal(records().length, 1, 'a killed wait leaves the hold');
      assert.equal(seen.filter((call) => call.url === '/v1/agent/runtime').length, 1, 'one receipt across all runs');
      assert.equal(seen.filter((call) => call.url.endsWith('/approval-link')).length, 1, 'one link (one email) across all runs');

      approvedNow = true;
      // The same command in the same project directory (the hold record is per directory).
      const done = await runCli(args, env, dir);
      assert.equal(done.code, 0, done.output);
      assert.equal(fs.existsSync(marker), true);
      assert.equal(seen.filter((call) => call.url === '/v1/agent/runtime').length, 1);
      assert.equal(seen.filter((call) => call.url.endsWith('/approval-link')).length, 1);
      assert.equal(records().length, 0);
      for (const run of [term, killed, done]) {
        assert.equal(run.output.includes(key), false);
        for (const pattern of FORBIDDEN_OUTPUT) assert.doesNotMatch(run.output, pattern);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runner CLI without a terminal: real processes hold quietly, pick the hold up on rerun, never prompt, and print no link, token or address', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-ha-cli-'));
  fs.chmodSync(dir, 0o700);
  const key = `mrw_test_${crypto.randomBytes(16).toString('hex')}`;
  let approvedNow = false;
  try {
    await withServer((url) => {
      if (url === '/v1/agent/runtime') return { json: { data: holdRuntime() } };
      if (url === `/v1/agent/gate-receipts/${RECEIPT}/owner-approval`) return { json: { data: { state: approvedNow ? 'approved' : 'pending', approval_source: 'host_prompt', approval_answered_by: 'host_operator', poll_after_ms: 1000, exact_next_action: 'see https://example.test o…@example.test' } } };
      if (url === '/v1/agent/commit') return { json: { data: { committed: true } } };
      return { json: { data: {} } };
    }, async (baseUrl, seen) => {
      const marker = path.join(dir, 'ran');
      const env = { PATH: process.env.PATH, HOME: dir, MARROW_API_KEY: key, MARROW_BASE_URL: baseUrl };
      const args = ['run', '--type', 'deploy', '--action', 'deploy production', '--', process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`];
      const first = await runCli(args, env);
      assert.equal(first.code, 12, first.output);
      assert.equal(fs.existsSync(marker), false);
      assert.match(first.output, /held until a person approves it/);
      assert.doesNotMatch(first.output, /\[y\/N\]/);
      const second = await runCli(args, env);
      assert.equal(second.code, 12);
      assert.equal(seen.filter((call) => call.url === '/v1/agent/runtime').length, 1, 'the rerun made no new receipt');
      approvedNow = true;
      const third = await runCli(args, env);
      assert.equal(third.code, 0, third.output);
      assert.equal(fs.existsSync(marker), true);
      assert.equal(seen.filter((call) => call.url === '/v1/agent/runtime').length, 1);
      const sessions = new Set(seen.map((call) => call.session));
      assert.equal(sessions.size, 1, 'every call used the session the hold was made in');
      assert.equal(seen.some((call) => call.url.endsWith('/host-approval') || call.url.endsWith('/approval-link')), false);
      for (const run of [first, second, third]) {
        assert.equal(run.output.includes(key), false);
        for (const pattern of FORBIDDEN_OUTPUT) assert.doesNotMatch(run.output, pattern);
      }
    });
    // `gate` shows the runner's own text for a hold, never the served text.
    await withServer((url) => (url === '/v1/agent/runtime' ? { json: { data: holdRuntime() } } : { json: { data: {} } }), async (baseUrl) => {
      const gate = await runCli(['gate', '--type', 'deploy', '--action', 'deploy production'], { PATH: process.env.PATH, HOME: dir, MARROW_API_KEY: key, MARROW_BASE_URL: baseUrl });
      assert.equal(gate.code, 12);
      assert.match(gate.stdout, /Next: Marrow holds this action until a person approves it \(gate receipt gr_hold_0001\)\. Run it with npx @getmarrow\/install run in an interactive terminal/);
      for (const pattern of FORBIDDEN_OUTPUT) assert.doesNotMatch(gate.output, pattern);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
