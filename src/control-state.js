const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { DEFAULT_BASE_URL, assertSafeBaseUrl, emitNoticeOnce, envKeyBaseUrl, ownerKeyBaseUrl } = require('./base-url-policy');
const { ownerKeyStoreState, readOwnerEndpointValues, readOwnerKeyDetail } = require('./owner-env');

const CONTROL_STATE_VERSION = 1;
const CONTROL_STATE_DIRECTORY = '.marrow';
const CONTROL_STATE_FILENAME = 'control.json';
const CONTROL_CHANGED_BY = 'owner_cli';
const CONTROL_MAX_BYTES = 4096;
const CONTROL_BYPASS_ACTION = 'protected action bypassed while local control disabled';
const CONTROL_BYPASS_LEDGER_FILENAME = 'control-bypass-receipts.json';
const CONTROL_ENABLE_AUTH_TIMEOUT_MS = 3500;
const CONTROL_ENABLE_REMEDIATION = 'Run `npx -y @getmarrow/install@latest activate` to configure a working key, or pass `--force` to enable local control anyway.';

class UnsafeControlStateError extends Error {
  constructor() { super('Local Marrow control state is unsafe or invalid. Protected actions remain blocked; inspect ~/.marrow/control.json and run npx @getmarrow/install control status.'); this.name = 'UnsafeControlStateError'; }
}

function statePaths(home = os.homedir()) {
  const directory = path.join(home, CONTROL_STATE_DIRECTORY);
  return { directory, target: path.join(directory, CONTROL_STATE_FILENAME) };
}
function unsafe() { throw new UnsafeControlStateError(); }
function ownedPrivate(stat, mode) {
  return !stat.isSymbolicLink() && stat.uid === (typeof process.getuid === 'function' ? process.getuid() : stat.uid) && (stat.mode & 0o777) === mode;
}
function readLocalControlState(options = {}) {
  const { directory, target } = statePaths(options.home);
  let ds;
  try { ds = fs.lstatSync(directory); } catch (error) { if (error.code === 'ENOENT') return { enabled: true, state: 'default_enabled', changed_at: null }; return unsafe(); }
  if (!ds.isDirectory() || ds.isSymbolicLink()) return unsafe();
  let ts;
  try { ts = fs.lstatSync(target); } catch (error) { if (error.code === 'ENOENT') return { enabled: true, state: 'default_enabled', changed_at: null }; return unsafe(); }
  if (!ownedPrivate(ds, 0o700)) return unsafe();
  if (!ts.isFile() || !ownedPrivate(ts, 0o600) || ts.size < 2 || ts.size > CONTROL_MAX_BYTES) return unsafe();
  let fd = -1;
  try {
    fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== ts.ino || !ownedPrivate(opened, 0o600)) return unsafe();
    const raw = fs.readFileSync(fd, 'utf8');
    if (Buffer.byteLength(raw) > CONTROL_MAX_BYTES) return unsafe();
    const value = JSON.parse(raw);
    if (!value || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'change_id,changed_at,changed_by,enabled,version') return unsafe();
    const changedAt = typeof value.changed_at === 'string' ? value.changed_at : '';
    const valid = value.version === CONTROL_STATE_VERSION && typeof value.enabled === 'boolean' && value.changed_by === CONTROL_CHANGED_BY
      && changedAt && new Date(changedAt).toISOString() === changedAt && typeof value.change_id === 'string' && /^ctl_[a-f0-9]{32}$/.test(value.change_id);
    if (!valid) return unsafe();
    return { enabled: value.enabled, state: value.enabled ? 'enabled' : 'disabled', changed_at: changedAt, change_id: value.change_id };
  } catch (error) { if (error instanceof UnsafeControlStateError) throw error; return unsafe(); }
  finally { if (fd >= 0) fs.closeSync(fd); }
}
function writeLocalControlState(enabled, options = {}) {
  const current = readLocalControlState(options);
  if (current.enabled === enabled) return { ...current, changed: false, receipt: null };
  const { directory, target } = statePaths(options.home);
  if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  const ds = fs.lstatSync(directory);
  if (!ds.isDirectory() || !ownedPrivate(ds, 0o700)) return unsafe();
  const value = { version: CONTROL_STATE_VERSION, enabled, changed_at: new Date().toISOString(), change_id: `ctl_${crypto.randomBytes(16).toString('hex')}`, changed_by: CONTROL_CHANGED_BY };
  const bytes = `${JSON.stringify(value)}\n`;
  const temp = path.join(directory, `.control.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  let fd = -1;
  try {
    fd = fs.openSync(temp, 'wx', 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = -1;
    fs.renameSync(temp, target);
    const dirFd = fs.openSync(directory, 'r'); try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  } finally { if (fd >= 0) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch {} }
  return { enabled, state: enabled ? 'enabled' : 'disabled', changed_at: value.changed_at, change_id: value.change_id, changed: true, receipt: { action: enabled ? 'local control enabled' : 'local control disabled', change_id: value.change_id, changed_at: value.changed_at } };
}
function evidence(options = {}) {
  try { const s = readLocalControlState(options); return { ...s, bypass_recording_available: Boolean(options.apiKey), exact_next_action: s.enabled ? 'To disable local enforcement, the account owner runs npx @getmarrow/install control disable --yes in their own terminal and types the confirmation code it shows (--yes is not proof of the owner).' : 'Run npx @getmarrow/install control enable to resume local enforcement; hooks poll local state without reinstalling.' }; }
  catch { return { enabled: false, state: 'error', changed_at: null, bypass_recording_available: false, exact_next_action: 'Inspect and replace unsafe ~/.marrow/control.json, then run npx @getmarrow/install control status; protected actions remain blocked.' }; }
}
async function bestEffortLifecycle(event, options = {}) {
  const key = options.apiKey || process.env.MARROW_API_KEY || process.env.MARROW_KEY;
  if (!key || typeof fetch !== 'function') return false;
  // A key the caller hands in may have come from the owner file, so the process environment URL is
  // never paired with it: the caller names the URL it already checked, or the default is used. A
  // key from the process environment keeps the process environment URL. Whichever applies, a URL
  // that is not https (loopback may be http) skips delivery before any network call; the local
  // control change itself is unaffected.
  const candidate = options.baseUrl || (options.apiKey ? '' : process.env.MARROW_BASE_URL) || DEFAULT_BASE_URL;
  let baseUrl;
  try {
    baseUrl = assertSafeBaseUrl(candidate, options.baseUrl ? 'baseUrl' : 'MARROW_BASE_URL');
  } catch (error) {
    emitNoticeOnce(`skipped delivering the control event to Marrow: ${error.message}`);
    return false;
  }
  if (!options.apiKey && !options.baseUrl && process.env.MARROW_BASE_URL) {
    const decision = envKeyBaseUrl({
      candidate: baseUrl,
      ownerEndpoints: readOwnerEndpointValues(options.home || process.env.HOME || process.env.USERPROFILE || os.homedir()),
      source: 'MARROW_BASE_URL from the process environment',
    });
    baseUrl = decision.baseUrl;
    emitNoticeOnce(decision.notice);
  }
  try { const response = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/agent/integrations/events`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(event), redirect: 'manual', signal: AbortSignal.timeout(1500) }); return response.ok; } catch { return false; }
}
function boundedIdentity(value, fallback) { const safe = String(value || '').trim().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64); return safe || fallback; }
function persistBypassReceipt(input, options = {}) {
  const { directory } = statePaths(options.home);
  if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  const ds = fs.lstatSync(directory); if (!ds.isDirectory() || !ownedPrivate(ds, 0o700)) return unsafe();
  const target = path.join(directory, CONTROL_BYPASS_LEDGER_FILENAME);
  let receipts = [];
  if (fs.existsSync(target)) {
    const ts = fs.lstatSync(target); if (!ts.isFile() || !ownedPrivate(ts, 0o600) || ts.size > CONTROL_MAX_BYTES * 8) return unsafe();
    receipts = JSON.parse(fs.readFileSync(target, 'utf8')); if (!Array.isArray(receipts)) return unsafe();
  }
  const receipt = { version: 1, action: CONTROL_BYPASS_ACTION, harness: boundedIdentity(input.harness, 'governed_runner'), agent_id: boundedIdentity(input.agentId, 'local-owner'), surfaces: [...new Set((input.surfaces || []).filter((v) => ['production','github','npm','secrets','database','financial','filesystem'].includes(v)))].slice(0, 6), risk_level: input.risk === 'high' ? 'high' : 'medium', correlation_id: `bypass_${crypto.randomBytes(16).toString('hex')}`, source: 'client_self_reported', intervention_disposition: 'overridden', action_changed: false, recorded_at: new Date().toISOString() };
  receipts = [...receipts.slice(-63), receipt]; const bytes = `${JSON.stringify(receipts)}\n`; if (Buffer.byteLength(bytes) > CONTROL_MAX_BYTES * 8) return unsafe();
  const temp = path.join(directory, `.bypass.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`); let fd = -1;
  try { fd = fs.openSync(temp, 'wx', 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = -1; fs.renameSync(temp, target); }
  finally { if (fd >= 0) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch {} }
  return receipt;
}
async function recordGovernedBypass(input, options = {}) {
  const receipt = persistBypassReceipt(input, options);
  const remote_delivered = await bestEffortLifecycle({ event_type: 'pre_action_checked', ...receipt }, options);
  return { bypass_recorded: true, remote_delivered, receipt };
}
// INS-10: turning control OFF while it is ON needs the account owner at their own terminal. --yes is only a
// typo guard: an agent can pass it. The owner terminal is stdin, stdout and stderr all being a terminal, and
// the owner types back a random one-time code shown there. A process that can drive a pseudo-terminal can
// still read and answer the code; this check is the installer's part, not the whole defence (the MCP holds
// the command and the backend tells the owner). `options.terminal` and `options.confirmTimeoutMs` are test seams.
const CONFIRM_TIMEOUT_MS = 120000;
const NOT_OWNER_TERMINAL = 'control disable was refused: turning Marrow local control off needs the account owner at their own terminal (stdin, stdout and stderr all a terminal), where it asks for a confirmation code. --yes is a typo guard, not proof of the owner. No state was changed.';
const NOT_CONFIRMED = 'control disable was not confirmed by the account owner; no state was changed';

function readOneLine(input, timeoutMs) {
  return new Promise((resolve) => {
    const lines = readline.createInterface({ input, terminal: false });
    const timer = setTimeout(() => finish(null), timeoutMs);
    let done = false;
    function finish(value) { if (done) return; done = true; clearTimeout(timer); lines.close(); resolve(value); }
    lines.once('line', (line) => finish(line));
    lines.once('close', () => finish(null));
  });
}
// The owner terminal test, shared by `control disable` and `uninstall`: stdin, stdout and stderr all a terminal.
// `terminal` is the test seam (a function argument; nothing from the environment, a flag or a file is read).
function ownerTerminalStreams(terminal = {}) {
  const given = terminal || {};
  return { stdin: given.stdin || process.stdin, stdout: given.stdout || process.stdout, stderr: given.stderr || process.stderr };
}
function isOwnerTerminal(streams) {
  return streams.stdin.isTTY === true && streams.stdout.isTTY === true && streams.stderr.isTTY === true;
}
// FU e045bc4b: uninstall removes Marrow's hooks, so it needs the same owner terminal as control disable.
const UNINSTALL_NOT_OWNER_TERMINAL = 'uninstall was refused: removing Marrow needs the account owner at their own terminal (stdin, stdout and stderr all a terminal). --yes is a typo guard, not proof of the owner. Next step: run npx @getmarrow/install uninstall yourself in a terminal. No state was changed.';
function assertUninstallOwnerTerminal(terminal) {
  if (!isOwnerTerminal(ownerTerminalStreams(terminal))) throw new Error(UNINSTALL_NOT_OWNER_TERMINAL);
}
async function confirmOwnerDisable(options = {}) {
  const streams = ownerTerminalStreams(options.terminal);
  if (!isOwnerTerminal(streams)) throw new Error(NOT_OWNER_TERMINAL);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  streams.stderr.write(`Turning Marrow local control off lets agents on this machine act without Marrow holds. Only the account owner should do this.\nTo confirm, type ${code} and press Enter (anything else cancels): `);
  const typed = await readOneLine(streams.stdin, Number.isFinite(options.confirmTimeoutMs) ? options.confirmTimeoutMs : CONFIRM_TIMEOUT_MS);
  streams.stderr.write('\n');
  if (typed === null || typed.trim() !== code) throw new Error(NOT_CONFIRMED);
}

function resolveControlAuth(options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const optKey = String(options.apiKey || '').trim();
  const envApiKey = String(env.MARROW_API_KEY || '').trim();
  const envKey = String(env.MARROW_KEY || '').trim();
  let apiKey = '';
  let source = null;
  let fromOwnerFile = false;
  let ownerDetail = null;
  if (optKey) {
    apiKey = optKey;
    source = 'MARROW_API_KEY (provided option)';
  } else if (envApiKey) {
    apiKey = envApiKey;
    source = 'MARROW_API_KEY from process env';
  } else if (envKey) {
    apiKey = envKey;
    source = 'MARROW_KEY from process env';
  } else {
    const stored = readOwnerKeyDetail(home);
    const storedKey = String(stored.apiKey || '').trim();
    if (storedKey) {
      apiKey = storedKey;
      source = `~/.marrow/${stored.fileName || 'env'}`;
      fromOwnerFile = true;
      ownerDetail = stored;
    }
  }
  if (!apiKey) {
    const storeState = ownerKeyStoreState(home, env);
    let missingReason = 'no MARROW_API_KEY in process env and missing ~/.marrow/env';
    if (storeState.state === 'unusable' && storeState.problems.length) {
      const details = storeState.problems.map((p) => `${p.source} (${p.reason || 'unusable'})`).join('; ');
      missingReason = `no usable MARROW_API_KEY (${details})`;
    } else if (storeState.state === 'empty' && storeState.problems.length) {
      const details = storeState.problems.map((p) => `${p.name} is empty in ${p.source}`).join('; ');
      missingReason = `MARROW_API_KEY is empty (${details})`;
    }
    return { apiKey: '', source: null, baseUrl: null, fromOwnerFile: false, missingReason };
  }
  let baseUrl;
  if (fromOwnerFile) {
    const candidate = String(options.baseUrl || env.MARROW_BASE_URL || '').trim();
    const sourceLabel = options.baseUrl ? 'baseUrl' : 'MARROW_BASE_URL from the process environment';
    const decision = ownerKeyBaseUrl({
      candidate,
      ownerValues: ownerDetail.endpoint,
      fileName: ownerDetail.fileName || 'env',
      source: sourceLabel,
    });
    emitNoticeOnce(decision.notice);
    baseUrl = assertSafeBaseUrl(decision.baseUrl, 'MARROW_BASE_URL');
  } else {
    const candidate = String(options.baseUrl || (optKey ? '' : env.MARROW_BASE_URL) || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
    baseUrl = assertSafeBaseUrl(candidate, options.baseUrl ? 'baseUrl' : 'MARROW_BASE_URL');
    if (!optKey && !options.baseUrl && env.MARROW_BASE_URL) {
      const decision = envKeyBaseUrl({
        candidate: baseUrl,
        ownerEndpoints: readOwnerEndpointValues(home),
        source: 'MARROW_BASE_URL from the process environment',
      });
      emitNoticeOnce(decision.notice);
      baseUrl = assertSafeBaseUrl(decision.baseUrl, 'MARROW_BASE_URL');
    }
  }
  return { apiKey, source, baseUrl, fromOwnerFile, missingReason: null };
}

async function preflightControlEnableAuth(options = {}) {
  if (options.force === true) {
    return { status: 'skipped_force', checked: false, apiKey: '', baseUrl: null, source: null, warning: null };
  }
  const resolved = resolveControlAuth(options);
  if (!resolved.apiKey) {
    throw new Error(`control enable refused: ${resolved.missingReason}. Enabling local control without a valid key would block agent actions. ${CONTROL_ENABLE_REMEDIATION} No state was changed.`);
  }
  if (options.offline === true) {
    return { status: 'skipped_offline', checked: false, apiKey: resolved.apiKey, baseUrl: resolved.baseUrl, source: resolved.source, warning: null };
  }
  const fetchImpl = typeof options.fetch === 'function' ? options.fetch : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    return {
      status: 'unreachable',
      checked: false,
      apiKey: resolved.apiKey,
      baseUrl: resolved.baseUrl,
      source: resolved.source,
      warning: 'Warning: could not verify Marrow credentials (fetch unavailable). Enabling local control anyway; run `npx -y @getmarrow/install@latest doctor` to verify.',
    };
  }
  const timeoutMs = Number.isFinite(options.authTimeoutMs) && options.authTimeoutMs > 0
    ? options.authTimeoutMs
    : CONTROL_ENABLE_AUTH_TIMEOUT_MS;
  try {
    const response = await fetchImpl(`${resolved.baseUrl.replace(/\/$/, '')}/v1/agent/status`, {
      method: 'GET',
      headers: { authorization: `Bearer ${resolved.apiKey}`, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) {
      throw new Error(`control enable refused: Marrow rejected ${resolved.source} (HTTP 401 UNAUTHORIZED). Enabling local control with a rejected key would block agent actions. ${CONTROL_ENABLE_REMEDIATION} No state was changed.`);
    }
    if (response.ok) {
      return { status: 'verified', checked: true, apiKey: resolved.apiKey, baseUrl: resolved.baseUrl, source: resolved.source, warning: null };
    }
    return {
      status: 'unreachable',
      checked: true,
      http_status: response.status,
      apiKey: resolved.apiKey,
      baseUrl: resolved.baseUrl,
      source: resolved.source,
      warning: `Warning: Marrow auth check returned HTTP ${response.status} (server temporarily unavailable, not 401). Enabling local control anyway; run \`npx -y @getmarrow/install@latest doctor\` once connectivity returns.`,
    };
  } catch (error) {
    if (error instanceof Error && /^control enable refused:/.test(error.message)) throw error;
    return {
      status: 'unreachable',
      checked: true,
      apiKey: resolved.apiKey,
      baseUrl: resolved.baseUrl,
      source: resolved.source,
      warning: 'Warning: could not reach Marrow to verify your key (network unreachable or timed out). Enabling local control anyway; run `npx -y @getmarrow/install@latest doctor` once connectivity returns.',
    };
  }
}

async function runControlCli(argv, options = {}) {
  const action = argv[1] || 'status'; const json = argv.includes('--json');
  const force = argv.includes('--force'); const offline = argv.includes('--offline');
  if (!['status', 'disable', 'enable'].includes(action)) throw new Error('control action must be status, disable, or enable');
  if (action === 'disable' && !argv.includes('--yes')) throw new Error('control disable requires --yes owner confirmation; no state was changed');
  // The state is read first: unsafe state fails closed with no prompt or network call, and turning off a control that is already off asks nothing.
  if (action === 'disable' && readLocalControlState(options).enabled) await confirmOwnerDisable(options);
  let preflight = null;
  if (action === 'enable') {
    readLocalControlState(options);
    preflight = await preflightControlEnableAuth({ ...options, force, offline });
    if (preflight.warning) {
      const errOut = options.stderr || process.stderr;
      errOut.write(`${preflight.warning}\n`);
    }
  }
  let result = action === 'status' ? evidence(options) : writeLocalControlState(action === 'enable', options);
  if (preflight && preflight.warning) {
    result = { ...result, preflight_warning: preflight.warning };
  }
  if (result.changed && !(action === 'enable' && offline)) {
    const lifecycleOptions = preflight && preflight.apiKey
      ? { ...options, apiKey: preflight.apiKey, baseUrl: preflight.baseUrl }
      : options;
    const delivered = await bestEffortLifecycle({ event_type: 'journey_update', action: result.receipt.action, source: 'client_self_reported', harness: 'installer', agent_id: boundedIdentity(options.agentId || process.env.MARROW_FLEET_AGENT_ID || process.env.MARROW_AGENT_ID, 'local-owner'), correlation_id: result.change_id }, lifecycleOptions);
    result = { ...result, lifecycle_delivered: delivered };
  }
  if (json) process.stdout.write(`${JSON.stringify({ ok: result.state !== 'error', local_control: result }, null, 2)}\n`);
  else {
    process.stdout.write(`Marrow local control: ${result.state}. ${result.exact_next_action || ''}\n`);
    if (action === 'disable' && result.changed) process.stdout.write(`${result.lifecycle_delivered ? 'Marrow was told local control is off.' : 'Marrow could not be told right now (offline or no key).'}\n`);
  }
  return result;
}

module.exports = { CONTROL_STATE_VERSION, CONTROL_STATE_DIRECTORY, CONTROL_STATE_FILENAME, CONTROL_CHANGED_BY, CONTROL_MAX_BYTES, CONTROL_BYPASS_ACTION, CONTROL_BYPASS_LEDGER_FILENAME, CONTROL_ENABLE_AUTH_TIMEOUT_MS, UnsafeControlStateError, readLocalControlState, writeLocalControlState, evidence, bestEffortLifecycle, persistBypassReceipt, recordGovernedBypass, resolveControlAuth, preflightControlEnableAuth, runControlCli, UNINSTALL_NOT_OWNER_TERMINAL, assertUninstallOwnerTerminal };
