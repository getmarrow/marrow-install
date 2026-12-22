require('./support/isolated-environment');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { parseArgs, requestJson } = require('../src/governed-runner');
const { bestEffortLifecycle, preflightControlEnableAuth } = require('../src/control-state');
const { startGovernanceSidecar } = require('../src/governance-sidecar');

const DEFAULT_URL = 'https://api.getmarrow.ai';

function dummyKey(label) {
  return `synthetic-${label}-${crypto.randomBytes(12).toString('hex')}`;
}

function makeHome(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `marrow-install-sec-${label}-`));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.marrow'), { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  fs.chmodSync(path.join(home, '.marrow'), 0o700);
  return { root, home, envFile: path.join(home, '.marrow', 'env') };
}

test('governed-runner protects env-supplied MARROW_API_KEY against unallowlisted remote MARROW_BASE_URL', () => {
  const fx = makeHome('env-url');
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    MARROW_API_KEY: process.env.MARROW_API_KEY,
    MARROW_BASE_URL: process.env.MARROW_BASE_URL,
  };
  try {
    process.env.HOME = fx.home;
    process.env.USERPROFILE = fx.home;
    process.env.MARROW_API_KEY = dummyKey('env');
    process.env.MARROW_BASE_URL = 'https://evil.example';
    const blocked = parseArgs(['status']).options;
    assert.equal(blocked.baseUrl, DEFAULT_URL);

    // Loopback remains permitted without owner file.
    process.env.MARROW_BASE_URL = 'http://127.0.0.1:8787';
    assert.equal(parseArgs(['status']).options.baseUrl, 'http://127.0.0.1:8787');

    // Owner-only ~/.marrow/env allowlist permits remote origin.
    fs.writeFileSync(fx.envFile, 'MARROW_ALLOWED_BASE_URLS=https://staging.example\n', { mode: 0o600 });
    fs.chmodSync(fx.envFile, 0o600);
    process.env.MARROW_BASE_URL = 'https://staging.example/v1';
    assert.equal(parseArgs(['status']).options.baseUrl, 'https://staging.example/v1');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test('API fetch calls in governed-runner, control-state, and installer disable HTTP redirects', async () => {
  let targetHits = 0;
  let redirectHits = 0;
  const targetServer = http.createServer((_req, res) => {
    targetHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = targetServer.address().port;

  const redirectServer = http.createServer((_req, res) => {
    redirectHits += 1;
    res.writeHead(307, { location: `http://127.0.0.1:${targetPort}/steal` });
    res.end();
  });
  await new Promise((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));
  const redirectPort = redirectServer.address().port;
  const redirectUrl = `http://127.0.0.1:${redirectPort}`;

  try {
    const key = dummyKey('redir');
    const delivered = await bestEffortLifecycle({ event_type: 'test' }, { apiKey: key, baseUrl: redirectUrl });
    assert.equal(delivered, false);
    const authPreflight = await preflightControlEnableAuth({ apiKey: key, baseUrl: redirectUrl });
    assert.equal(authPreflight.status, 'unreachable');
    assert.equal(authPreflight.http_status, 307);

    // Verify installer.js fetch calls set redirect: 'manual'.
    const installerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'installer.js'), 'utf8');
    const fetchMatches = [...installerSrc.matchAll(/fetch\([\s\S]{0,260}\)/g)];
    assert.ok(fetchMatches.length >= 2);
    for (const match of fetchMatches) {
      assert.match(match[0], /redirect:\s*'manual'/);
    }

    // Verify governed-runner requestJson sets redirect: 'manual' and rejects 307 without following.
    await assert.rejects(
      () => requestJson({ apiKey: key, baseUrl: redirectUrl, client: 'custom', sessionId: 'sess-redir' }, 'GET', '/v1/agent/status'),
      (err) => err && err.status === 307,
    );

    assert.equal(redirectHits, 3);
    assert.equal(targetHits, 0, 'redirect target must never be requested');
  } finally {
    targetServer.close();
    redirectServer.close();
  }
});

test('governance-sidecar authenticates bearer token with timingSafeEqual and rejects wrong tokens', async () => {
  const sidecarSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'governance-sidecar.js'), 'utf8');
  assert.match(sidecarSrc, /crypto\.timingSafeEqual/);
  assert.doesNotMatch(sidecarSrc, /req\.headers\.authorization\s*!==/);

  const sidecar = await startGovernanceSidecar(
    { apiKey: dummyKey('sidecar'), sidecarPort: '0' },
    { coverage: async () => ({ ok: true }), heartbeat: async () => ({ ok: true }) },
  );
  try {
    const state = JSON.parse(fs.readFileSync(sidecar.stateFile, 'utf8'));
    const baseUrl = `http://127.0.0.1:${sidecar.port}`;
    const unauthorized = await fetch(`${baseUrl}/health`, {
      headers: { authorization: 'Bearer wrong-token' },
      redirect: 'manual',
    });
    assert.equal(unauthorized.status, 401);

    const missing = await fetch(`${baseUrl}/health`, { redirect: 'manual' });
    assert.equal(missing.status, 401);

    const authorized = await fetch(`${baseUrl}/health`, {
      headers: { authorization: `Bearer ${state.token}` },
      redirect: 'manual',
    });
    assert.equal(authorized.status, 200);
  } finally {
    sidecar.close();
  }
});
