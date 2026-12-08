require('./support/isolated-environment');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  HARNESS_CAPABILITY_REGISTRY,
  loopGuardInvocation,
  passiveInstructions,
  runLoopGuardSelfTest,
  runSelfTest,
} = require('../src/installer');
const { localSupportedHarnesses } = require('../src/governed-runner');
const PINS = require('../src/pins');
const { fakeRuntime } = require('./support/fake-runtime');

const PROOF = {
  pass: true,
  isolated: true,
  live_hook_observed: false,
  repeat_denied: true,
  mutation_reset: true,
  owner_disabled_bypass: true,
};

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

test('passiveInstructions() is concise (<= 1600 bytes), deduplicated, accurate, and covers Antigravity CLI', () => {
  for (const hostApprovals of [false, true]) {
    const text = passiveInstructions({ hostApprovals });
    const bytes = Buffer.byteLength(text, 'utf8');
    assert.ok(bytes <= 1600, `hostApprovals=${hostApprovals}: expected <= 1600 bytes, got ${bytes}`);
    assert.ok(text.startsWith('<!-- marrow:passive-start -->'));
    assert.ok(text.endsWith('<!-- marrow:passive-end -->'));
    assert.equal(text.includes('Native Claude hooks install only when `.claude` is present.'), false, 'stale Claude hook claim removed');
    // No back-to-back duplicate host list.
    assert.equal((text.match(/\.codex\/hooks\.json/g) || []).length, 1);
    assert.equal((text.match(/\.cursor\/hooks\.json/g) || []).length, 1);
    assert.equal((text.match(/\.gemini\/settings\.json/g) || []).length, 1);
    assert.equal((text.match(/~\/\.grok\/hooks\/marrow\.json/g) || []).length, 1);
    assert.equal((text.match(/\bCodex\b/g) || []).length, 1);
    assert.equal((text.match(/\bWindsurf\b/g) || []).length, 1);
    // Mentions Antigravity CLI config paths.
    assert.match(text, /Antigravity CLI/);
    assert.match(text, /~\/\.gemini\/config\/hooks\.json/);
    assert.match(text, /~\/\.gemini\/config\/mcp_config\.json/);
    // Preserves essential safety rules.
    assert.match(text, /Stay quiet on routine low-risk work/i);
    assert.match(text, /passive token\/model usage proof enabled/i);
    assert.match(text, /empty savings stay zero/i);
    assert.match(text, /never invent savings/i);
    assert.match(text, /doctor --self-test/);
    assert.match(text, /marrow_commit/);
    assert.match(text, new RegExp(`--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION.replaceAll('.', '\\.')} marrow-mcp setup`));
    assert.equal(text.includes('@getmarrow/mcp@latest'), false);
    if (hostApprovals) {
      assert.match(text, /wait quietly without running/i);
      assert.match(text, /Never ask for a dashboard login/i);
    }
  }
});

test('loop-guard self-test prefers the verified local runtime copy and falls back to npx when absent or tampered', () => {
  const home = tempDir('marrow-zf-lg-home-');
  const emptyHome = tempDir('marrow-zf-lg-empty-');
  try {
    // Without local runtime: falls back to npx on POSIX.
    if (process.platform !== 'win32') {
      const fallback = loopGuardInvocation(PINS.MCP_ADAPTER_VERSION, { home: emptyHome });
      assert.equal(fallback.command, 'npx');
      assert.deepEqual(fallback.args, ['-y', `--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION}`, 'marrow-mcp', 'loop-guard-self-test']);
    }

    // With verified local runtime installed under home: prefers node + local cli.js directly (no npx).
    const runtimeRoot = fakeRuntime(
      home,
      PINS.MCP_ADAPTER_VERSION,
      `printf '%s\\n' '${JSON.stringify(PROOF)}'`,
    );
    const expectedCli = path.join(runtimeRoot, 'node_modules', '@getmarrow', 'mcp', 'dist', 'cli.js');
    const planned = loopGuardInvocation(PINS.MCP_ADAPTER_VERSION, { home });
    assert.equal(planned.command, process.execPath);
    assert.deepEqual(planned.args, [expectedCli, 'loop-guard-self-test']);

    let seen;
    const mocked = runLoopGuardSelfTest({
      home,
      loopGuardSelfTestRunner(input) {
        seen = input;
        return { status: 0, stdout: JSON.stringify(PROOF), stderr: '' };
      },
    });
    assert.equal(mocked.passed, true);
    assert.equal(seen.command, process.execPath);
    assert.deepEqual(seen.args, [expectedCli, 'loop-guard-self-test']);
    assert.equal(seen.env.MARROW_API_KEY, '');

    // Real execution of the local runtime cli.js passes without touching npx.
    if (process.platform !== 'win32') {
      const live = runLoopGuardSelfTest({ home });
      assert.equal(live.passed, true);
      assert.equal(live.isolated, true);
      assert.equal(live.live_hook_observed, false);
    }

    // If the local runtime is tampered with, verification fails and it safely falls back to npx.
    fs.appendFileSync(expectedCli, '\n// tampered\n');
    if (process.platform !== 'win32') {
      const afterTamper = loopGuardInvocation(PINS.MCP_ADAPTER_VERSION, { home });
      assert.equal(afterTamper.command, 'npx');
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

test('runSelfTest() runs independent read-only endpoints (status, context, agent-performance, value/proof) in parallel', async () => {
  const originalFetch = global.fetch;
  const readOnlyInFlight = new Set();
  let maxConcurrentReadOnly = 0;
  const readOnlyWaiters = [];
  const readOnlyPaths = [
    '/v1/agent/status',
    '/v1/agent/context',
    '/v1/analytics/agent-performance',
    '/v1/agent/value/proof',
  ];

  global.fetch = async (url) => {
    const href = String(url);
    const matchedReadOnly = readOnlyPaths.find((suffix) => href.includes(suffix));
    if (matchedReadOnly) {
      readOnlyInFlight.add(matchedReadOnly);
      maxConcurrentReadOnly = Math.max(maxConcurrentReadOnly, readOnlyInFlight.size);
      // Hold until all 4 read-only endpoints are in flight simultaneously (with a short safety timer).
      if (readOnlyInFlight.size < readOnlyPaths.length) {
        await new Promise((resolve) => {
          readOnlyWaiters.push(resolve);
          setTimeout(resolve, 250);
        });
      } else {
        while (readOnlyWaiters.length) readOnlyWaiters.shift()();
      }
      readOnlyInFlight.delete(matchedReadOnly);
      if (matchedReadOnly === '/v1/agent/status') {
        return new Response(JSON.stringify({ data: { ok: true, enabled: true, health: 'healthy' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/think')) {
      return new Response(JSON.stringify({ data: { decision_id: 'dec-parallel' } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/commit')) {
      return new Response(JSON.stringify({ data: { ok: true, committed: true } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/runtime')) {
      return new Response(JSON.stringify({ data: { ok: true, risk_gate: { allow: true } } }), { status: 200 });
    }
    if (href.endsWith('/v1/agent/first-value')) {
      return new Response(JSON.stringify({ data: { ok: true, active: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  };

  try {
    const result = await runSelfTest({
      selfTest: true,
      apiKey: 'test-api-key',
      baseUrl: 'https://api.example.test',
      agentId: 'parallel-agent',
      selfTestRetryDelayMs: 0,
    });
    assert.equal(result.active, true);
    assert.equal(result.decision_id, 'dec-parallel');
    assert.equal(maxConcurrentReadOnly, 4, 'all 4 independent read-only GET endpoints run concurrently');
  } finally {
    global.fetch = originalFetch;
  }
});

test('localSupportedHarnesses() stays aligned with HARNESS_CAPABILITY_REGISTRY for codex, gemini, grok, and antigravity', () => {
  const harnesses = localSupportedHarnesses();
  const byClient = new Map(harnesses.map((entry) => [entry.client_label, entry]));

  assert.equal(harnesses.length, HARNESS_CAPABILITY_REGISTRY.length);
  for (const reg of HARNESS_CAPABILITY_REGISTRY) {
    const item = byClient.get(reg.client);
    assert.ok(item, `missing harness ${reg.client}`);
    assert.equal(item.capability_level, reg.capability_level, reg.client);
  }
  for (const client of ['codex', 'gemini', 'grok', 'antigravity']) {
    const item = byClient.get(client);
    assert.equal(item.capability_level, 'native_hooks', client);
    assert.equal(item.support_level, 'native_hooks', client);
    assert.match(item.install_command, new RegExp(`--package=@getmarrow/mcp@${PINS.MCP_ADAPTER_VERSION.replaceAll('.', '\\.')} marrow-mcp setup`), client);
  }
});

test('README.md hero image uses an absolute GitHub raw URL so npmjs.com renders it', () => {
  const readme = fs.readFileSync(path.resolve(__dirname, '..', 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /\(assets\/readme-hero\.gif\)/);
  assert.match(readme, /\(https:\/\/raw\.githubusercontent\.com\/getmarrow\/marrow-install\/master\/assets\/readme-hero\.gif\)/);
});
