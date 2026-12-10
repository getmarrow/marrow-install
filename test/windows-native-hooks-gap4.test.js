const { deadRegistryHome } = require('./support/isolated-environment');
'use strict';

// Gap 4: Windows Native PowerShell (.ps1) & Node Verified Launcher Hook Parity.
// Verifies Cline .ps1 native hooks, short digest-verified Windows launchers & shims for all 7
// JSON-hook hosts (claude-code, codex, cursor, windsurf, gemini, antigravity, grok), zero bash
// or single-quoted node -e on win32, quoting safety, fail-closed exit-2 execution, delocalize/
// doctor/fingerprint round-trips, assertSafeGrokHookTarget on win32, unsafe node.exe fallback,
// and clean uninstall.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const PINS = require('../src/pins');
const {
  WINDOWS_CMD_LIMIT,
  WINDOWS_HOOK_MAX,
  delocalizeHookCommand,
  launcherDigest,
  launcherPath,
  localizeHookCommand,
  runtimeConfig,
  windowsCmdLineLength,
  windowsHookCommand,
  windowsLauncherText,
  windowsShimCommand,
  windowsShimDigest,
  windowsStubSource,
  writeWindowsLauncher,
  writeWindowsShim,
} = require('../src/mcp-runtime');
const {
  CLINE_FAIL_CLOSED_JSON,
  SHIM_KINDS,
  canonicalShimCommand,
  clineWindowsPreToolUseScript,
  clineWindowsTelemetryScript,
  windowsShimSource,
} = require('../src/windows-shims');
const {
  WINDOWS_FORM_WRITER_WIRED,
  WINDOWS_HOOK_HOSTS,
  WINDOWS_HOOK_SKIP_REASON,
} = require('../src/windows-hooks');
const { GROK_WINDOWS_SKIP_REASON } = require('../src/grok-platform');
const {
  activationProfile,
  applyPlan,
  assertSafeGrokHookTarget,
  buildPlan,
  clineHookContract,
  defaultHarnessInstallMatrix,
  detectEnvironment,
  exactExecutableFile,
  install,
  uninstall,
} = require('../src/installer');

const PIN = PINS.MCP_ADAPTER_VERSION;
const WRITE = { yes: true, dryRun: false, doctor: false };
const POSIX_ONLY = { skip: process.platform === 'win32' ? 'POSIX mode bits are not meaningful on Windows' : false };

function tempDir(prefix = 'marrow-gap4-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function makeAllHostsProject({ homeMode = 0o700 } = {}) {
  const root = tempDir('marrow-gap4-proj-');
  const home = deadRegistryHome(tempDir('marrow-gap4-home-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Claude\n');
  fs.mkdirSync(path.join(root, '.codex'));
  fs.writeFileSync(path.join(root, '.codex', 'config.toml'), '# codex\n');
  for (const dir of ['.cursor', '.gemini', '.windsurf', '.clinerules', '.agents']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(root, '.agents', 'hooks.json'), '{}\n');
  fs.mkdirSync(path.join(home, '.grok'), { mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(home, homeMode);
  return {
    root,
    home,
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
    cleanup() {
      for (const dir of [root, home]) {
        try { if (process.platform !== 'win32') fs.chmodSync(dir, 0o700); } catch { /* ignore */ }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

async function withPlatform(platform, run) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    return await run();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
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

function collectCommands(obj, acc = []) {
  if (Array.isArray(obj)) {
    for (const item of obj) collectCommands(item, acc);
  } else if (obj && typeof obj === 'object') {
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'command' && typeof value === 'string') acc.push(value);
      else collectCommands(value, acc);
    }
  }
  return acc;
}

test('Gap 4 — HOST_FACTS includes antigravity and WINDOWS_FORM_WRITER_WIRED is true', () => {
  assert.equal(WINDOWS_FORM_WRITER_WIRED, true);
  assert.ok(WINDOWS_HOOK_HOSTS.some((entry) => entry.client === 'antigravity'));
  for (const client of ['claude-code', 'codex', 'cursor', 'cline', 'windsurf', 'gemini', 'antigravity']) {
    assert.ok(WINDOWS_HOOK_HOSTS.some((entry) => entry.client === client), `missing ${client}`);
  }
});

test('Gap 4 — Cline Windows .ps1 hooks: emitted with SHA-256 verification, fail-closed JSON, exactExecutableFile without POSIX +x, doctor & uninstall', POSIX_ONLY, async () => {
  const fx = makeAllHostsProject();
  try {
    const det = detectEnvironment(fx.root, fx.env, { platform: 'win32' });
    assert.equal(det.windowsHooksSkipped, false);
    assert.match(det.paths.clinePreToolUseHook, /PreToolUse\.ps1$/);
    assert.match(det.paths.clinePostToolUseHook, /PostToolUse\.ps1$/);
    assert.match(det.paths.clineTaskCancelHook, /TaskCancel\.ps1$/);

    const plan = buildPlan(det, { mode: 'mcp' });
    assert.ok(plan.windows_launchers);
    applyPlan(plan, WRITE);

    const prePath = det.paths.clinePreToolUseHook;
    const postPath = det.paths.clinePostToolUseHook;
    const cancelPath = det.paths.clineTaskCancelHook;
    for (const file of [prePath, postPath, cancelPath]) {
      assert.equal(fs.existsSync(file), true, file);
      // Remove POSIX execute bit to simulate NTFS (0600)
      fs.chmodSync(file, 0o600);
    }
    const preText = fs.readFileSync(prePath, 'utf8');
    const postText = fs.readFileSync(postPath, 'utf8');
    const cancelText = fs.readFileSync(cancelPath, 'utf8');
    assert.match(preText, /\$stub = '/, 'PreToolUse.ps1 embeds verified stub source');
    assert.match(preText, /\$psi\.Arguments = "-e `"\$stub`" -- --package=@getmarrow\/mcp@\d+\.\d+\.\d+ marrow-mcp cline-pre-action-hook"/);
    assert.match(preText, /ReadToEndAsync\(\)/, 'PreToolUse.ps1 drains stdout asynchronously');
    assert.match(preText, /WaitForExit\(30000\)/, 'PreToolUse.ps1 bounds wait time');
    assert.doesNotMatch(preText, /RedirectStandardError\s*=\s*\$true/, 'PreToolUse.ps1 never redirects unread stderr');
    assert.doesNotMatch(postText, /RedirectStandardOutput|RedirectStandardError/, 'PostToolUse.ps1 never redirects unread pipes');
    assert.match(postText, /WaitForExit\(10000\)/, 'PostToolUse.ps1 bounds wait time');
    assert.doesNotMatch(cancelText, /RedirectStandardOutput|RedirectStandardError/, 'TaskCancel.ps1 never redirects unread pipes');
    assert.ok(preText.includes(CLINE_FAIL_CLOSED_JSON), 'contains fail-closed JSON');
    assert.doesNotMatch(preText, /^#!\/bin\/sh/);

    // Verify exact process.argv.slice(1) layout of the -e stub invocation (Barvis Finding 1)
    const cfg = runtimeConfig(PIN);
    const digest = launcherDigest(windowsLauncherText(cfg));
    const stub = windowsStubSource(digest);
    const argvCheck = spawnSync(process.execPath, [
      '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      '--', `--package=@getmarrow/mcp@${PIN}`, 'marrow-mcp', 'cline-pre-action-hook',
    ], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(argvCheck.stdout), [`--package=@getmarrow/mcp@${PIN}`, 'marrow-mcp', 'cline-pre-action-hook']);

    // Verify unsafe nodePath values (trailing backslash, relative, UNC, metacharacters) are rejected
    for (const badNode of [
      'C:\\Program Files\\nodejs\\node.exe\\',
      '.\\node.exe',
      'node.exe',
      '\\\\server\\share\\node.exe',
      '\\\\?\\C:\\nodejs\\node.exe',
      'C:\\a\\..\\b\\node.exe',
      'C:\\a&b\\node.exe',
    ]) {
      assert.throws(() => clineWindowsPreToolUseScript({ version: PIN, nodePath: badNode, digest, stubSource: stub }), /safe absolute Windows path/, badNode);
      assert.throws(() => clineWindowsTelemetryScript({ version: PIN, sub: 'cline-hook', nodePath: badNode, digest, stubSource: stub }), /safe absolute Windows path/, badNode);
    }

    // exactExecutableFile passes on win32 without POSIX +x and rejects tampered or symlinked files
    assert.equal(exactExecutableFile(prePath, preText, { platform: 'win32' }), true);
    assert.equal(exactExecutableFile(prePath, `${preText} `, { platform: 'win32' }), false);

    // activationProfile & matrix report Cline complete on win32
    const profile = activationProfile(det, plan, [], 'cline');
    assert.equal(profile.capability_level, 'native_hooks');
    assert.equal(profile.complete, true);
    assert.deepEqual(profile.observed_hooks, ['pre_action', 'action_result', 'cancel_closeout']);

    const matrix = defaultHarnessInstallMatrix(det);
    assert.equal(matrix.find((e) => e.client === 'cline').configured_locally, true);

    // Uninstall removes all 3 .ps1 files cleanly
    await withPlatform('win32', () => uninstall({ cwd: fx.root, home: fx.home, yes: true, controller: false }));
    for (const file of [prePath, postPath, cancelPath]) {
      assert.equal(fs.existsSync(file), false, `${file} deleted on uninstall`);
    }
  } finally {
    fx.cleanup();
  }
});

test('Gap 4 — All 7 JSON-hook hosts on win32: zero sh -c / single-quoted node -e, short <2048 chars, launcher & shims written, full doctor/fingerprint/uninstall round-trip', POSIX_ONLY, async () => {
  const fx = makeAllHostsProject({ homeMode: 0o770 }); // 0o770 simulates NTFS non-POSIX mode bits for Grok
  try {
    // 1. Dry-run writes NO launcher files and NO hook files
    const dry = await withPlatform('win32', () => install(installOpts(fx, { yes: false, dryRun: true })));
    assert.equal(dry.skipped_hosts, undefined);
    assert.equal(fs.existsSync(path.join(fx.home, '.marrow', 'runtime', 'launcher')), false, 'dry-run writes no launcher');

    // 2. Real install writes all 7 JSON hook files + Cline .ps1 + verified launcher & shims
    const report = await withPlatform('win32', () => install(installOpts(fx)));
    assert.equal(report.skipped_hosts, undefined);
    assert.equal(report.loop_guard_configured, true);

    const hookFiles = [
      path.join(fx.root, '.claude', 'settings.json'),
      path.join(fx.root, '.codex', 'hooks.json'),
      path.join(fx.root, '.cursor', 'hooks.json'),
      path.join(fx.root, '.windsurf', 'hooks.json'),
      path.join(fx.root, '.gemini', 'settings.json'),
      path.join(fx.root, '.agents', 'hooks.json'),
      path.join(fx.home, '.grok', 'hooks', 'marrow.json'),
    ];
    const launcherDir = path.join(fx.home, '.marrow', 'runtime', 'launcher');
    assert.equal(fs.existsSync(launcherDir), true);
    const launcherFiles = fs.readdirSync(launcherDir).filter((name) => name.endsWith('.cjs'));
    assert.ok(launcherFiles.length >= 2, `expected launcher + shims, got ${launcherFiles.length}`);

    for (const file of hookFiles) {
      assert.equal(fs.existsSync(file), true, `missing ${file}`);
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const commands = collectCommands(parsed);
      assert.ok(commands.length > 0, `no commands in ${file}`);
      for (const cmd of commands) {
        assert.ok(cmd.length <= WINDOWS_HOOK_MAX, `${file}: length ${cmd.length} > ${WINDOWS_HOOK_MAX}`);
        assert.ok(windowsCmdLineLength(cmd) <= WINDOWS_CMD_LIMIT, `${file}: cmd.exe length > ${WINDOWS_CMD_LIMIT}`);
        assert.equal(cmd.startsWith('sh -c'), false, `${file}: must not use sh -c`);
        assert.equal(cmd.startsWith('/bin/sh'), false, `${file}: must not use /bin/sh`);
        assert.equal(cmd.startsWith("node -e '"), false, `${file}: must not use single-quoted node -e`);
        if (/marrow-mcp [a-z-]+-pre-action-hook(?:\s|$)/.test(cmd)) {
          assert.match(cmd, /\|\| exit 2$/, `${file}: pre-action must fail-closed with || exit 2`);
        }
        // Every referenced digest exists on disk in ~/.marrow/runtime/launcher/
        const digestMatch = cmd.match(/=='([0-9a-f]{64})'/);
        assert.ok(digestMatch, `${file}: carries launcher digest`);
        assert.equal(fs.existsSync(path.join(launcherDir, `${digestMatch[1]}.cjs`)), true, `${file}: launcher ${digestMatch[1]}.cjs exists`);
        // delocalizeHookCommand maps back cleanly to canonical form
        const canonical = delocalizeHookCommand(cmd);
        assert.notEqual(canonical, cmd, `${file}: delocalizeHookCommand round-trips`);
        // Tampering even 1 character breaks delocalize (fail-closed)
        assert.equal(delocalizeHookCommand(`${cmd} `), `${cmd} `, `${file}: tampered command rejected`);
      }
    }

    // 3. Activation profile & matrix verify EVERY single host on win32
    const det = detectEnvironment(fx.root, fx.env, { platform: 'win32' });
    const plan = buildPlan(det, { mode: 'mcp' });
    for (const client of ['claude-code', 'codex', 'cursor', 'composer', 'cline', 'windsurf', 'gemini', 'antigravity', 'grok']) {
      const profile = activationProfile(det, plan, [], client);
      assert.equal(profile.capability_level, 'native_hooks', client);
      assert.equal(profile.complete, true, `${client} complete on win32`);
      assert.match(profile.config_fingerprint, /^[0-9a-f]{64}$/, client);
    }
    const matrix = defaultHarnessInstallMatrix(det);
    for (const client of ['claude-code', 'codex', 'cursor', 'composer', 'cline', 'windsurf', 'gemini', 'antigravity', 'grok']) {
      assert.equal(matrix.find((e) => e.client === client).configured_locally, true, `${client} configured_locally on win32`);
    }

    // 4. Second install is 100% idempotent (nothing changed)
    const second = await withPlatform('win32', () => install(installOpts(fx)));
    assert.equal(second.changes.some((c) => c.changed), false);

    // 5. Doctor sees 0 missing hooks and healthy MCP configs
    const doctor = await withPlatform('win32', () => install(installOpts(fx, { yes: false, doctor: true })));
    assert.deepEqual(doctor.doctor.missingHooks, []);
    assert.equal(doctor.doctor.mcpConfigurations.healthy, true);

    // 6. Uninstall removes ALL Marrow hooks (including Grok global hooks with --global)
    await withPlatform('win32', () => uninstall({ cwd: fx.root, home: fx.home, yes: true, global: true, controller: false }));
    for (const file of hookFiles) {
      const remaining = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      assert.doesNotMatch(remaining, /marrow-mcp/, `${file}: Marrow hooks removed`);
    }
  } finally {
    fx.cleanup();
  }
});

test('Gap 4 — Generated Windows .cjs shims execute fail-closed (exit 2) for pre-action hooks and non-blocking (exit 0) for telemetry/context hooks', () => {
  const home = deadRegistryHome(tempDir('marrow-gap4-shim-'));
  const cfg = runtimeConfig(PIN);
  const preShims = [
    ['cursor-mcp-guard', 'cursor-pre-action-hook'],
    ['windsurf-pre', 'windsurf-pre-action-hook'],
    ['gemini-pre', 'gemini-pre-action-hook'],
    ['gemini-pre-guard', 'gemini-pre-action-hook'],
    ['grok-pre-guard', 'grok-pre-action-hook'],
  ];
  const nonBlockingShims = [
    ['windsurf-telemetry', 'windsurf-hook', ''],
    ['gemini-telemetry', 'gemini-hook', '{}'],
    ['gemini-context-guard', 'gemini-context-hook', '{}'],
  ];
  try {
    // Write shims, then delete the base runtime launcher to simulate missing/unavailable runtime
    for (const [kind, sub] of [...preShims, ...nonBlockingShims]) {
      const written = writeWindowsShim(home, kind, cfg, sub);
      assert.equal(fs.existsSync(written.path), true, kind);
    }
    const baseLauncher = launcherPath(home, launcherDigest(windowsLauncherText(cfg)));
    fs.rmSync(baseLauncher, { force: true });

    for (const [kind, sub] of preShims) {
      const { digest } = windowsShimDigest(kind, cfg, sub);
      const shimFile = launcherPath(home, digest);
      const res = spawnSync(process.execPath, [shimFile], {
        cwd: home,
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
        input: '{"tool_name":"Bash"}',
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(res.status, 2, `${kind} must fail-closed with exit 2 (got ${res.status}: ${res.stderr})`);
      assert.ok(res.stderr.trim().length > 0, `${kind} prints denial/failure message to stderr`);
    }

    for (const [kind, sub, expectedStdout] of nonBlockingShims) {
      const { digest } = windowsShimDigest(kind, cfg, sub);
      const shimFile = launcherPath(home, digest);
      const res = spawnSync(process.execPath, [shimFile], {
        cwd: home,
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
        input: '{"tool_name":"Bash"}',
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(res.status, 0, `${kind} must never block (got ${res.status})`);
      if (expectedStdout) assert.equal(res.stdout.trim(), expectedStdout, `${kind} stdout`);
    }

    // Verify all SHIM_KINDS round-trip through localizeHookCommand -> delocalizeHookCommand across cmd, powershell, bash
    const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
    const kindSubs = {
      'cursor-mcp-guard': 'cursor-pre-action-hook',
      'windsurf-pre': 'windsurf-pre-action-hook',
      'windsurf-telemetry': 'windsurf-hook',
      'gemini-pre': 'gemini-pre-action-hook',
      'gemini-pre-guard': 'gemini-pre-action-hook',
      'gemini-context-guard': 'gemini-context-hook',
      'gemini-telemetry': 'gemini-hook',
      'grok-pre-guard': 'grok-pre-action-hook',
    };
    for (const kind of SHIM_KINDS) {
      const sub = kindSubs[kind];
      const canonical = canonicalShimCommand(kind, PIN, sub);
      assert.ok(canonical, `canonical for ${kind}`);
      for (const form of ['cmd', 'powershell', 'bash']) {
        const localized = localizeHookCommand(canonical, PIN, { platform: 'win32', nodePath, form });
        assert.notEqual(localized, canonical, `${kind}/${form}`);
        assert.ok(localized.length <= WINDOWS_HOOK_MAX, `${kind}/${form} length ${localized.length}`);
        assert.equal(delocalizeHookCommand(localized), canonical, `${kind}/${form} round-trip`);
      }
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Gap 4 — assertSafeGrokHookTarget on win32 allows non-POSIX mode bits but still refuses symlinks and wrong paths', POSIX_ONLY, () => {
  const home = tempDir('marrow-gap4-grok-');
  const elsewhere = tempDir('marrow-gap4-grok-else-');
  try {
    fs.chmodSync(home, 0o777);
    const grokDir = path.join(home, '.grok');
    const hooksDir = path.join(grokDir, 'hooks');
    const target = path.join(hooksDir, 'marrow.json');
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.chmodSync(grokDir, 0o777);
    fs.chmodSync(hooksDir, 0o777);
    fs.writeFileSync(target, '{}\n');
    fs.chmodSync(target, 0o666);

    // Passes on win32 (NTFS mode bits)
    assert.doesNotThrow(() => assertSafeGrokHookTarget(home, target, { platform: 'win32' }));
    // Still fails on POSIX!
    assert.throws(() => assertSafeGrokHookTarget(home, target, { platform: 'linux' }), /Refusing Grok hook write/);

    // Symlinked target file is STILL refused on win32!
    fs.rmSync(target);
    fs.writeFileSync(path.join(elsewhere, 'marrow.json'), '{}\n');
    fs.symlinkSync(path.join(elsewhere, 'marrow.json'), target);
    assert.throws(() => assertSafeGrokHookTarget(home, target, { platform: 'win32' }), /Refusing Grok hook write to unsafe owner file/);

    // Symlinked .grok directory is STILL refused on win32!
    fs.rmSync(grokDir, { recursive: true, force: true });
    fs.symlinkSync(elsewhere, grokDir);
    assert.throws(() => assertSafeGrokHookTarget(home, target, { platform: 'win32' }), /Refusing Grok hook write through unsafe owner path/);
  } finally {
    try { fs.chmodSync(home, 0o700); } catch { /* ignore */ }
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test('Gap 4 — Fail-closed skip when node.exe path is unsafe on win32 (UNC / shell metacharacters)', POSIX_ONLY, () => {
  const fx = makeAllHostsProject();
  try {
    for (const badNode of ['\\\\server\\share\\node.exe', 'C:\\a&b\\node.exe', 'C:\\%TEMP%\\node.exe']) {
      const det = detectEnvironment(fx.root, fx.env, { platform: 'win32', windowsNodePath: badNode });
      assert.equal(det.windowsHooksSkipped, true, badNode);
      assert.equal(det.grokHooksSkipped, true, badNode);
      const plan = buildPlan(det, { mode: 'mcp' });
      assert.ok(plan.skipped_hosts.some((e) => e.host === 'Claude Code' && e.reason === WINDOWS_HOOK_SKIP_REASON), badNode);
      assert.ok(plan.skipped_hosts.some((e) => e.host === 'Antigravity CLI' && e.reason === WINDOWS_HOOK_SKIP_REASON), badNode);
      assert.ok(plan.skipped_hosts.some((e) => e.host === 'Grok' && e.reason === GROK_WINDOWS_SKIP_REASON), badNode);
    }
  } finally {
    fx.cleanup();
  }
});

test('Gap 4 — Barvis Finding 2: forged 64-hex digests at pinned MCP version are rejected by delocalizeHookCommand and activationProfile', POSIX_ONLY, () => {
  const fx = makeAllHostsProject();
  const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
  const forgedDigest = '0'.repeat(64);
  try {
    const forgedPlain = windowsHookCommand(PIN, 'claude-pre-action-hook', { form: 'cmd', nodePath, digest: forgedDigest });
    const forgedShim = windowsShimCommand(PIN, 'windsurf-pre-action-hook', 'windsurf-pre', { form: 'cmd', nodePath, digest: forgedDigest });

    // Strict mode (default) rejects forged digests at PIN
    assert.equal(delocalizeHookCommand(forgedPlain), forgedPlain, 'forged plain digest rejected');
    assert.equal(delocalizeHookCommand(forgedShim), forgedShim, 'forged shim digest rejected');

    // Uninstall opt-in still recognizes them for cleanup
    assert.equal(
      delocalizeHookCommand(forgedPlain, { allowAnyDigestForUninstall: true }),
      `npx -y --package=@getmarrow/mcp@${PIN} marrow-mcp claude-pre-action-hook`,
    );

    // Plant forged digest in .claude/settings.json -> parseJsonObject / activationProfile must NOT count pre_action!
    const det = detectEnvironment(fx.root, fx.env, { platform: 'win32' });
    const plan = buildPlan(det, { mode: 'mcp' });
    applyPlan(plan, WRITE);
    const settingsPath = path.join(fx.root, '.claude', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    settings.hooks.PreToolUse[0].hooks[0].command = forgedPlain;
    fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);

    const profile = activationProfile(det, plan, [], 'claude-code');
    assert.equal(profile.complete, false, 'forged digest must not satisfy complete');
    assert.equal(profile.observed_hooks.includes('pre_action'), false, 'forged pre_action must not be observed');
  } finally {
    fx.cleanup();
  }
});
