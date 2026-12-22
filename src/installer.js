const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { version: INSTALLER_ADAPTER_VERSION } = require('../package.json');
const {
  controllerStatus,
  controllerSupportedPlatform,
  ensureCurrentGovernanceController,
  stopProjectControllers,
} = require('./controller-manager');
const { firstCapturePath, harnessReloadPlan } = require('./first-hour');
const {
  GROK_WINDOWS_SKIP_LABEL,
  GROK_WINDOWS_SKIP_NOTICE,
  GROK_WINDOWS_SKIP_REASON,
  grokHooksSkipped,
} = require('./grok-platform');
const {
  WINDOWS_HOOK_SKIP_REASON,
  WINDOWS_PLUGIN_ROUTE,
  windowsHookHost,
  windowsHookNotice,
  windowsHookSkipEntries,
  windowsHookWriteSkipped,
} = require('./windows-hooks');
const { evidence: localControlEvidence, assertUninstallOwnerTerminal } = require('./control-state');
const { claudeSettingsFacts, riskWarnings } = require('./risk-warnings');
const { parseUserJson } = require('./user-json');
const { runUpdatePath, settingsUpdateSummary } = require('./update-path');
const {
  hermesEnvHasKey,
  hermesPaths,
  manualBlock: hermesManualBlock,
  marrowEnvKeyNames: hermesMarrowEnvKeyNames,
  planHermesMcpConfig,
} = require('./hermes-config');
const { KEYLESS_NEXT_STEP, ensureOwnerApiKey, ownerKeyStoreState, readOwnerKeyDetail } = require('./owner-env');
const { assertSafeBaseUrl, emitNoticeOnce, ownerKeyBaseUrl } = require('./base-url-policy');
const { buildOwnToolMatchers } = require('./marrow-own-tools');
const { detectAgentPlugins, describeAgentPlugin } = require('./agent-plugins');
const { buildStatusEnv, runSeatbeltStatus, safeFixPath, seatbeltLine, seatbeltReport, seatbeltWhyLine, statusInvocation } = require('./seatbelt-status');
const {
  delocalizeHookCommand,
  delocalizeHookScriptText,
  ensureMcpRuntime,
  hookTextUsesNpx,
  launcherDigest,
  launcherPath,
  localizeHookScriptText,
  localizeHookSettingsText,
  mapHookCommands,
  mcpServerLaunch,
  mcpServerLaunchVersion,
  mcpServerUsesNpx,
  privateDirOk,
  pruneOldCaches,
  pruneOldHostPluginCaches,
  pruneOldNpxCaches,
  readMinRuntimeVersion,
  removeMcpRuntime,
  removeOtherRuntimes,
  resolveWindowsNodePath,
  runtimeConfig,
  verifyMcpRuntime,
  windowsLauncherText,
  windowsStubSource,
  writeMinRuntimeVersion,
  writeWindowsLauncher,
  writeWindowsShim,
} = require('./mcp-runtime');
const {
  clineWindowsPreToolUseScript,
  clineWindowsTelemetryScript,
} = require('./windows-shims');
const {
  continueMcpYaml,
  isMarrowContinueYaml,
  parseContinueMcpEnv,
  parseJsoncObject,
  planZedContextServersConfig,
  upsertOpenCodeMcpObject,
  upsertVscodeMcpObject,
  withoutMarrowOpenCodeMcpServer,
  withoutMarrowVscodeMcpServer,
  withoutMarrowZedContextServer,
  zedManualBlock,
} = require('./harness-configs');
const {
  MCP_ADAPTER_VERSION,
  MCP_ADAPTER_SOURCE_SHA,
  MCP_ADAPTER_INTEGRITY,
  MCP_HOST_APPROVAL_HOOKS_SINCE,
  SDK_ADAPTER_VERSION,
  SDK_ADAPTER_INTEGRITY,
} = require('./pins');

const DEFAULT_BASE_URL = 'https://api.getmarrow.ai';
const MARROW_BLOCK_START = '<!-- marrow:passive-start -->';
const MARROW_BLOCK_END = '<!-- marrow:passive-end -->';
const SDK_ADAPTER_TARBALL = `https://registry.npmjs.org/@getmarrow/sdk/-/sdk-${SDK_ADAPTER_VERSION}.tgz`;
const MCP_PACKAGE_SPEC = `@getmarrow/mcp@${MCP_ADAPTER_VERSION}`;
const ADAPTER_PROVENANCE = Object.freeze({
  mcp: Object.freeze({
    package: '@getmarrow/mcp',
    version: MCP_ADAPTER_VERSION,
    source_sha: MCP_ADAPTER_SOURCE_SHA,
    integrity: MCP_ADAPTER_INTEGRITY,
    integrity_state: 'verified_npm_registry_metadata',
  }),
  sdk: Object.freeze({
    package: '@getmarrow/sdk',
    version: SDK_ADAPTER_VERSION,
    integrity: SDK_ADAPTER_INTEGRITY,
  }),
});
const MCP_REGISTRY_LATEST_URL = 'https://registry.npmjs.org/%40getmarrow%2Fmcp/latest';
const MCP_REGISTRY_VERIFICATION_COMMAND = 'npm view @getmarrow/mcp@latest name version dist.integrity dist.tarball --json --registry=https://registry.npmjs.org';
const INSTALLER_UPDATE_COMMAND = 'npx -y @getmarrow/install@latest update';
const INSTALLER_DOCTOR_COMMAND = 'npx -y @getmarrow/install@latest doctor --self-test';
const STALE_CODEX_HOOKS_FIX = 'npx @getmarrow/install@latest update';
const printable = (text) => String(text).replace(/[\u0000-\u001f\u007f]/g, '?');
const INSTALLER_RESTART_INSTRUCTION = 'After the update completes, restart the detected owning harnesses once. Running Marrow MCP processes remain unchanged until that restart.';
const MCP_STABLE_VERSION_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,9})$/;
const SHA512_INTEGRITY_RE = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
const VERIFIED_MCP_EXECUTABLE_TARGET = Symbol('verified_mcp_executable_target');

function validSha512Integrity(value) {
  if (!SHA512_INTEGRITY_RE.test(value)) return false;
  const encoded = value.slice('sha512-'.length);
  try {
    const digest = Buffer.from(encoded, 'base64');
    return digest.length === 64 && digest.toString('base64') === encoded;
  } catch {
    return false;
  }
}

function parsedStableMcpVersion(value) {
  const match = String(value || '').match(MCP_STABLE_VERSION_RE);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function compareMcpVersions(left, right) {
  const leftParts = parsedStableMcpVersion(left);
  const rightParts = parsedStableMcpVersion(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

function declaredStableSdkLowerBound(spec) {
  if (typeof spec !== 'string') return null;
  const match = spec.trim().match(/^(v|\^|~|>=|>)?(\d{1,6}\.\d{1,6}\.\d{1,9})$/);
  if (!match || !parsedStableMcpVersion(match[2])) return null;
  return { version: match[2], exclusive: match[1] === '>' };
}

function compatibleMcpTargetVersion(value) {
  const candidate = parsedStableMcpVersion(value);
  const sealed = parsedStableMcpVersion(MCP_ADAPTER_VERSION);
  return Boolean(candidate && sealed
    && candidate[0] === sealed[0]
    && candidate[1] === sealed[1]
    && compareMcpVersions(value, MCP_ADAPTER_VERSION) >= 0);
}

// Whether an MCP version answers the host-approval hooks (see MCP_HOST_APPROVAL_HOOKS_SINCE).
function hostApprovalHooksSupported(version = MCP_ADAPTER_VERSION) {
  const comparison = compareMcpVersions(version, MCP_HOST_APPROVAL_HOOKS_SINCE);
  return comparison !== null && comparison >= 0;
}

function mcpVersionsInText(value) {
  return [...String(value || '').matchAll(/@getmarrow\/mcp@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)]
    .map((match) => match[1]);
}

function marrowManagedBlockInText(value) {
  const content = String(value || '');
  const start = content.indexOf(MARROW_BLOCK_START);
  if (start < 0) return '';
  const end = content.indexOf(MARROW_BLOCK_END, start + MARROW_BLOCK_START.length);
  if (end < 0) return '';
  return content.slice(start, end + MARROW_BLOCK_END.length);
}

function unverifiedAheadMcpVersions(versions, targetVersion = MCP_ADAPTER_VERSION) {
  if (!parsedStableMcpVersion(targetVersion)) return [];
  return [...new Set((Array.isArray(versions) ? versions : [])
    .filter((version) => parsedStableMcpVersion(version)
      && compareMcpVersions(version, targetVersion) > 0))].sort((left, right) => compareMcpVersions(left, right));
}

function mcpRegistryVerificationAction(versions) {
  const ahead = [...new Set(Array.isArray(versions) ? versions : [])].sort((left, right) => compareMcpVersions(left, right));
  const targets = ahead.map((version) => `@getmarrow/mcp@${version}`).join(', ');
  return `Run ${MCP_REGISTRY_VERIFICATION_COMMAND} with official npm registry access, then rerun npx -y @getmarrow/install@latest doctor --self-test. Automatic repair is suppressed${targets ? ` for ${targets}` : ''}; preserve each existing surface until registry metadata verifies it or the owner chooses the sealed or verified version.`;
}

function verifiedMcpRegistryMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const version = typeof value.version === 'string' ? value.version : '';
  const integrity = typeof value.dist?.integrity === 'string' ? value.dist.integrity : '';
  const tarball = typeof value.dist?.tarball === 'string' ? value.dist.tarball : '';
  const expectedTarball = `https://registry.npmjs.org/@getmarrow/mcp/-/mcp-${version}.tgz`;
  if (value.name !== '@getmarrow/mcp'
    || !compatibleMcpTargetVersion(version)
    || !validSha512Integrity(integrity)
    || tarball !== expectedTarball) return null;
  return { version, integrity, tarball };
}

function resolveMcpTargetVersion(options = {}) {
  const registry = verifiedMcpRegistryMetadata(options.registryMetadata);
  if (registry) {
    const target = {
      version: registry.version,
      source: 'verified_npm_registry',
      integrity: registry.integrity,
      source_sha: null,
    };
    Object.defineProperty(target, VERIFIED_MCP_EXECUTABLE_TARGET, { value: true });
    return target;
  }
  return {
    version: MCP_ADAPTER_VERSION,
    source: 'sealed_installer',
    integrity: MCP_ADAPTER_INTEGRITY,
    source_sha: MCP_ADAPTER_SOURCE_SHA,
  };
}

function executableMcpTarget(options = {}) {
  const target = options.mcpTarget;
  if (target?.[VERIFIED_MCP_EXECUTABLE_TARGET] === true
    && target.source === 'verified_npm_registry'
    && compatibleMcpTargetVersion(target.version)
    && validSha512Integrity(target.integrity)
    && target.source_sha === null) return target;
  return resolveMcpTargetVersion();
}

function expectedMcpInspectionVersion(options = {}) {
  if (options.expectedVersion === MCP_ADAPTER_VERSION) return MCP_ADAPTER_VERSION;
  return executableMcpTarget({ mcpTarget: options.expectedTarget }).version;
}

async function readMcpRegistryMetadata(options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'mcpRegistryMetadata')) {
    return options.mcpRegistryMetadata;
  }
  if (options.resolveMcpRegistry !== true) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const fetcher = typeof options.registryFetch === 'function' ? options.registryFetch : fetch;
    const response = await fetcher(MCP_REGISTRY_LATEST_URL, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function adapterProvenanceForMcpTarget(target) {
  if (!target || target.version === MCP_ADAPTER_VERSION) return ADAPTER_PROVENANCE;
  return {
    mcp: {
      package: '@getmarrow/mcp',
      version: target.version,
      source_sha: target.source_sha,
      integrity: target.integrity,
      integrity_state: target.source === 'verified_npm_registry'
        ? 'verified_npm_registry_metadata'
        : 'exact_current_configuration',
    },
    sdk: ADAPTER_PROVENANCE.sdk,
  };
}

function retargetMcpPackageSpec(value, version) {
  const target = compatibleMcpTargetVersion(version) ? version : MCP_ADAPTER_VERSION;
  return String(value).split(MCP_PACKAGE_SPEC).join(`@getmarrow/mcp@${target}`)
    .split(`/.marrow/runtime/mcp/${MCP_ADAPTER_VERSION}/`).join(`/.marrow/runtime/mcp/${target}/`);
}

function retargetMcpDowngradeRecommendation(value, targetVersion) {
  if (typeof value !== 'string' || !compatibleMcpTargetVersion(targetVersion)) return value;
  return value.replace(/@getmarrow\/mcp@(\d+\.\d+\.\d+)/g, (match, version) => (
    parsedStableMcpVersion(version) && version !== targetVersion
      ? `@getmarrow/mcp@${targetVersion}`
      : match
  ));
}

function alignMcpRecommendationVersions(value, targetVersion, key = '', verificationAction = null) {
  if (Array.isArray(value)) {
    return value.map((entry) => alignMcpRecommendationVersions(entry, targetVersion, key, verificationAction));
  }
  if (!value || typeof value !== 'object') {
    return /(?:command|fix|instruction|next_action|notice)$/i.test(key)
      ? verificationAction && typeof value === 'string' && /@getmarrow\/mcp@\d+\.\d+\.\d+/.test(value)
        ? verificationAction
        : retargetMcpDowngradeRecommendation(value, targetVersion)
      : value;
  }
  return Object.fromEntries(Object.entries(value).map(([entryKey, entryValue]) => [
    entryKey,
    alignMcpRecommendationVersions(entryValue, targetVersion, entryKey, verificationAction),
  ]));
}
// Claude Code hooks use the Claude-specific entrypoints that MCP setup also writes. MCP labels a
// hook by its entrypoint, and the bare spellings resolve to the generic mcp-client harness.
// Writing the same spelling as `marrow-mcp setup` means neither writer rewrites the other.
const MCP_CONTEXT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp claude-context-hook`;
const MCP_PRE_ACTION_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp claude-pre-action-hook`;
const MCP_ACTION_RESULT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp claude-hook`;
const MCP_SESSION_END_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp claude-session-hook`;
// Host approvals: a pass-through PermissionRequest hook (installed async) that only notes that
// Claude Code is about to show its own permission dialog for a held call, and PostToolBatch
// (async, the result entrypoint) that settles a declined dialog. Same spelling and fields as
// `marrow-mcp setup` writes, so neither writer rewrites the other.
const MCP_PERMISSION_REQUEST_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp claude-permission-request-hook`;
const CODEX_CONTEXT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp codex-context-hook`;
const CODEX_PRE_ACTION_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp codex-pre-action-hook`;
const CODEX_ACTION_RESULT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp codex-hook`;
const CODEX_SESSION_END_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp codex-session-hook`;
const CURSOR_PRE_ACTION_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cursor-pre-action-hook`;
const CURSOR_ACTION_RESULT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cursor-hook`;
const CURSOR_SESSION_END_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cursor-session-hook`;
const CURSOR_CONTEXT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cursor-context-hook`;
// Cursor's beforeMCPExecution takes no matcher, so this guard sees every MCP call. It allows
// nothing itself, by name or otherwise: every call, Marrow's own tools included, goes to the MCP
// entrypoint (cursor-pre-action-hook) with its input unchanged. Whether a `marrow` server is the
// official Marrow MCP server is a fact of Cursor's own MCP configuration, which the event does not
// carry, so only @getmarrow/mcp (own-server-identity.ts) decides it; a look-alike server named
// `marrow` is held like any other. A crash, a non-zero exit or output that is not a JSON object
// blocks (exit 2).
const CURSOR_MCP_GUARD_FAILURE = 'Marrow governance adapter was unavailable; this MCP call is blocked.';
const CURSOR_MCP_PRE_ACTION_GUARD_SOURCE = [
  'const {spawn}=require("node:child_process");',
  'const chunks=[];let size=0,over=false,done=false;',
  `const fail=()=>{if(done)return;done=true;process.exitCode=2;process.stderr.write(${JSON.stringify(`${CURSOR_MCP_GUARD_FAILURE}\n`)},()=>process.exit(2));};`,
  'process.stdin.on("error",fail);',
  'process.stdin.on("data",c=>{size+=c.length;if(size>16777216){over=true;return;}chunks.push(c);});',
  'process.stdin.on("end",()=>{if(over){fail();return;}const raw=Buffer.concat(chunks);',
  'let child;try{',
  `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${MCP_PACKAGE_SPEC}`, 'marrow-mcp', 'cursor-pre-action-hook'])},{stdio:["pipe","pipe","ignore"]});`,
  '}catch{fail();return;}',
  'let out="",bytes=0;child.stdout.on("data",c=>{bytes+=c.length;if(bytes<=65536)out+=c.toString("utf8");});',
  'child.on("error",fail);child.stdin.on("error",()=>{});',
  'child.on("close",code=>{if(done)return;let p=null;try{p=JSON.parse(out);}catch{p=null;}if(code!==0||bytes>65536||!p||typeof p!=="object"||Array.isArray(p)){fail();return;}done=true;process.stdout.write(JSON.stringify(p)+"\\n");});',
  'child.stdin.end(raw);});',
].join('');
const CURSOR_MCP_PRE_ACTION_GUARD_COMMAND = `node -e '${CURSOR_MCP_PRE_ACTION_GUARD_SOURCE}'`;
const CLINE_PRE_ACTION_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cline-pre-action-hook`;
const CLINE_ACTION_RESULT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cline-hook`;
const CLINE_SESSION_END_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cline-session-hook`;
const WINDSURF_PRE_ACTION_ENTRYPOINT = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp windsurf-pre-action-hook`;
const WINDSURF_ACTION_RESULT_ENTRYPOINT = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp windsurf-hook`;
const WINDSURF_SESSION_END_ENTRYPOINT = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp windsurf-session-hook`;
const WINDSURF_LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.';
const WINDSURF_PRE_ACTION_HOOK_COMMAND = `sh -c 'stderr="$(${WINDSURF_PRE_ACTION_ENTRYPOINT} 2>&1 >/dev/null)"; status=$?; if [ "$status" -eq 0 ]; then exit 0; fi; if [ "$status" -eq 2 ]; then printf "%s\\n" "$stderr" >&2; exit 2; fi; printf "%s\\n" "${WINDSURF_LAUNCH_FAILURE}" >&2; exit 2'`;
const WINDSURF_ACTION_RESULT_HOOK_COMMAND = `sh -c '${WINDSURF_ACTION_RESULT_ENTRYPOINT} >/dev/null 2>&1 || :; exit 0'`;
const WINDSURF_SESSION_END_HOOK_COMMAND = `sh -c '${WINDSURF_SESSION_END_ENTRYPOINT} >/dev/null 2>&1 || :; exit 0'`;
const GEMINI_PRE_ACTION_ENTRYPOINT = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp gemini-pre-action-hook`;
const GEMINI_ACTION_RESULT_ENTRYPOINT = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp gemini-hook`;
const GEMINI_SESSION_END_ENTRYPOINT = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp gemini-session-hook`;
const GEMINI_FIXED_DENIAL = 'Marrow blocked this action because required governance approval or proof is unavailable.';
const GEMINI_LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.';
const GEMINI_PRE_ACTION_HOOK_COMMAND = `sh -c 'output="$(${GEMINI_PRE_ACTION_ENTRYPOINT} 2>/dev/null)" && { case "$output" in "{\\"decision\\":\\"allow\\"}"|"{\\"decision\\":\\"deny\\",\\"reason\\":\\"${GEMINI_FIXED_DENIAL}\\"}") printf "%s\\n" "$output"; exit 0 ;; esac; }; printf "%s\\n" "${GEMINI_LAUNCH_FAILURE}" >&2; exit 2'`;
// Host approvals: the BeforeTool guard also passes the hold denial that carries a typed-reply
// code for the user only (`systemMessage`), so it checks the JSON shape instead of two fixed
// strings. Anything else (a crash, a timeout before Gemini's own, invalid or oversized output)
// still blocks with the fixed launch-failure text. stdin goes straight to the MCP entrypoint.
const GEMINI_HOOK_GUARD_TIMEOUT_MS = 4500;
const GEMINI_PRE_ACTION_GUARD_SOURCE = [
  'const {spawn}=require("node:child_process");',
  'const valid=value=>{try{const p=JSON.parse(value);if(!p||typeof p!=="object"||Array.isArray(p)||JSON.stringify(p)!==value)return false;const keys=Object.keys(p);',
  'if(p.decision==="allow")return keys.length===1;',
  'if(p.decision!=="deny"||typeof p.reason!=="string"||p.reason.length<1||p.reason.length>500)return false;',
  'if(keys.length===2)return keys.includes("reason");',
  'return keys.length===3&&keys.includes("systemMessage")&&typeof p.systemMessage==="string"&&p.systemMessage.length>0&&p.systemMessage.length<=600;}catch{return false;}};',
  'let child=null,timer=null,done=false,output="",bytes=0;',
  // Exits at once: a grandchild still holding the pipe must not keep the hook alive until the
  // host's own timeout, which Gemini treats as a non-blocking failure.
  `const fail=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);try{if(child){if(child.stdout)child.stdout.destroy();if(!child.killed)child.kill("SIGKILL");}}catch{}process.exitCode=2;process.stderr.write(${JSON.stringify(`${GEMINI_LAUNCH_FAILURE}\n`)},()=>process.exit(2));};`,
  'try{',
  `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${MCP_PACKAGE_SPEC}`, 'marrow-mcp', 'gemini-pre-action-hook'])},{stdio:["inherit","pipe","ignore"]});`,
  `timer=setTimeout(fail,${GEMINI_HOOK_GUARD_TIMEOUT_MS});`,
  'child.stdout.on("data",chunk=>{if(done)return;bytes+=chunk.length;if(bytes>4096){fail();return;}output+=chunk.toString("utf8");});',
  'child.on("error",fail);',
  'child.on("close",code=>{if(done)return;const out=output.replace(/\\n+$/,"");if(code!==0||!valid(out)){fail();return;}done=true;clearTimeout(timer);process.stdout.write(out+"\\n");});',
  '}catch{fail();}',
].join('');
const GEMINI_PRE_ACTION_GUARD_COMMAND = `node -e '${GEMINI_PRE_ACTION_GUARD_SOURCE}'`;
// BeforeAgent records a typed reply ("marrow approve CODE") in a local interactive session. It
// never blocks the prompt: only a confirmation for the user (`systemMessage`) and a retry note
// for the agent pass; any failure prints `{}` and the prompt continues. A held action stays
// denied at BeforeTool until Marrow has the answer, so this hook cannot let one run.
const GEMINI_CONTEXT_GUARD_SOURCE = [
  'const {spawn}=require("node:child_process");',
  'const text=(v)=>typeof v==="string"&&v.length<=1000;',
  'const valid=value=>{try{const p=JSON.parse(value);if(!p||typeof p!=="object"||Array.isArray(p)||JSON.stringify(p)!==value)return false;',
  'for(const key of Object.keys(p)){if(key==="systemMessage"){if(!text(p.systemMessage))return false;}',
  'else if(key==="hookSpecificOutput"){const h=p.hookSpecificOutput;if(!h||typeof h!=="object"||Array.isArray(h)||Object.keys(h).sort().join()!=="additionalContext,hookEventName"||h.hookEventName!=="BeforeAgent"||!text(h.additionalContext))return false;}',
  'else return false;}return true;}catch{return false;}};',
  'let child=null,timer=null,done=false,output="",bytes=0;',
  'const neutral=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);try{if(child){if(child.stdout)child.stdout.destroy();if(!child.killed)child.kill("SIGKILL");}}catch{}process.exitCode=0;process.stdout.write("{}\\n",()=>process.exit(0));};',
  'try{',
  `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${MCP_PACKAGE_SPEC}`, 'marrow-mcp', 'gemini-context-hook'])},{stdio:["inherit","pipe","ignore"]});`,
  `timer=setTimeout(neutral,${GEMINI_HOOK_GUARD_TIMEOUT_MS});`,
  'child.stdout.on("data",chunk=>{if(done)return;bytes+=chunk.length;if(bytes>4096){neutral();return;}output+=chunk.toString("utf8");});',
  'child.on("error",neutral);',
  'child.on("close",code=>{if(done)return;const out=output.replace(/\\n+$/,"");if(code!==0||!valid(out)){neutral();return;}done=true;clearTimeout(timer);process.stdout.write(out+"\\n");});',
  '}catch{neutral();}',
].join('');
const GEMINI_CONTEXT_HOOK_COMMAND = `node -e '${GEMINI_CONTEXT_GUARD_SOURCE}'`;
const GEMINI_ACTION_RESULT_HOOK_COMMAND = `sh -c '${GEMINI_ACTION_RESULT_ENTRYPOINT} >/dev/null 2>&1 || :; printf "%s\\n" "{}"; exit 0'`;
const GEMINI_SESSION_END_HOOK_COMMAND = `sh -c '${GEMINI_SESSION_END_ENTRYPOINT} >/dev/null 2>&1 || :; printf "%s\\n" "{}"; exit 0'`;
const GROK_CONTEXT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp grok-context-hook`;
const GROK_ACTION_RESULT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp grok-hook`;
const GROK_SESSION_END_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp grok-session-hook`;
const ANTIGRAVITY_PRE_ACTION_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp antigravity-pre-action-hook`;
const ANTIGRAVITY_ACTION_RESULT_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp antigravity-hook`;
const ANTIGRAVITY_SESSION_END_HOOK_COMMAND = `npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp antigravity-session-hook`;
const GROK_FIXED_DENIAL = 'Marrow blocked this protected action.';
const GROK_LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.';
const GROK_PRE_ACTION_GUARD_SOURCE = [
  'const {spawn}=require("node:child_process");',
  `const valid=new Set([${JSON.stringify('{"decision":"allow"}')},${JSON.stringify(`{"decision":"deny","reason":"${GROK_FIXED_DENIAL}"}`)}]);`,
  'let child=null,timer=null,done=false,input=[],inputBytes=0,output="",outputBytes=0;',
  `const fail=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);if(child&&!child.killed)child.kill("SIGKILL");process.stderr.write(${JSON.stringify(`${GROK_LAUNCH_FAILURE}\n`)});process.exitCode=2;process.stdin.destroy();};`,
  'process.stdin.on("error",fail);',
  'process.stdin.on("data",chunk=>{const value=Buffer.from(chunk);inputBytes+=value.length;if(inputBytes>65536){fail();return;}input.push(value);});',
  'process.stdin.on("end",()=>{if(done)return;try{',
  `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${MCP_PACKAGE_SPEC}`, 'marrow-mcp', 'grok-pre-action-hook'])},{stdio:["pipe","pipe","ignore"]});`,
  'timer=setTimeout(fail,5000);',
  'child.stdout.on("data",chunk=>{if(done)return;outputBytes+=chunk.length;if(outputBytes>512){fail();return;}output+=chunk.toString("utf8");});',
  'child.on("error",fail);child.stdin.on("error",fail);',
  'child.on("close",code=>{if(done)return;if(code!==0||!valid.has(output)){fail();return;}done=true;if(timer)clearTimeout(timer);process.stdout.write(output);});',
  'child.stdin.end(Buffer.concat(input));}catch{fail();}});',
].join('');
const GROK_PRE_ACTION_HOOK_COMMAND = `node -e '${GROK_PRE_ACTION_GUARD_SOURCE}'`;
const OWN_TOOL_MATCHERS = buildOwnToolMatchers();
const NATIVE_HOOK_MATCHER = OWN_TOOL_MATCHERS.claude;
const CODEX_NATIVE_HOOK_MATCHER = OWN_TOOL_MATCHERS.codex;
const CURSOR_NATIVE_HOOK_MATCHER = OWN_TOOL_MATCHERS.cursor;
// Host approvals: Cursor enforces an "ask" only on beforeShellExecution and beforeMCPExecution,
// never on preToolUse. Shell calls move to beforeShellExecution (it runs in cloud agents too).
// MCP calls stay in preToolUse as well, because cloud agents never run beforeMCPExecution: the
// MCP hook defers there to beforeMCPExecution only in a local interactive session (sessionStart
// evidence) and holds in cloud and background agents. The result hooks keep the full matcher.
const CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER = OWN_TOOL_MATCHERS.cursorPreToolUseHostApproval;
// Cursor's gating hooks are failClosed: a cold npx start on a slow network must not block a
// call, so they get room beyond the MCP hook's own 4-second budget.
const CURSOR_GATE_HOOK_TIMEOUT_SECONDS = 15;
const CURSOR_EXECUTION_PRE_EVENTS = Object.freeze(['beforeShellExecution', 'beforeMCPExecution']);
const CURSOR_EXECUTION_POST_EVENTS = Object.freeze(['afterShellExecution', 'afterMCPExecution']);
const GEMINI_NATIVE_HOOK_MATCHER = OWN_TOOL_MATCHERS.gemini;
const GROK_NATIVE_HOOK_MATCHER = 'run_terminal_command|search_replace|write|spawn_subagent|use_tool|workflow|image_gen|image_edit|image_to_video|reference_to_video';
const CODEX_HOOK_TIMEOUT_SECONDS = 5;
const CODEX_SESSION_TIMEOUT_SECONDS = 3;
// Antigravity's PreToolUse gating hook runs remote checks + permit verification; give it 15s
// (matching Cursor gating hooks) so transient 4s/5s latency spikes don't fail-closed.
const ANTIGRAVITY_PRE_ACTION_HOOK_TIMEOUT_SECONDS = 15;
// Antigravity's Stop closeout hook runs session-end and passive native usage capture in parallel;
// give it 6s so transcript delta capture + upload completes reliably without starving.
const ANTIGRAVITY_SESSION_END_HOOK_TIMEOUT_SECONDS = 6;
const GEMINI_HOOK_TIMEOUT_MS = 5000;
const GEMINI_CLOSEOUT_TIMEOUT_MS = 3000;
const NATIVE_EXPECTED_HOOKS = ['prompt', 'pre_action', 'action_result', 'session_end'];
const SOURCE_CLIENTS = new Set(['claude-code', 'cursor', 'composer', 'windsurf', 'openclaw', 'codex', 'gemini', 'grok', 'antigravity', 'pi', 'vscode', 'roo-code', 'kilo-code', 'zed', 'continue', 'deepseek', 'qwen', 'kimi', 'minimax', 'cline', 'opencode', 'hermes', 'glm', 'mcp', 'ci', 'custom', 'unknown']);
const TOOL_PROFILES = new Set(['primary', 'core', 'full']);
const TOOL_PROFILE_EXPECTED_COUNTS = Object.freeze({ primary: 17, core: 7, full: null });
const TOOL_PROFILE_EXACT_FIX = 'Unset MARROW_TOOL_PROFILE to use primary, or set MARROW_TOOL_PROFILE=core or MARROW_TOOL_PROFILE=full, then restart the owning harness and run npx @getmarrow/install@latest doctor --self-test.';
const PRIMARY_TOOL_NAMES = Object.freeze([
  'marrow_agent_runtime',
  'marrow_arbitrate',
  'marrow_coordinate',
  'marrow_replay_compare',
  'marrow_decision_brief',
  'marrow_think',
  'marrow_commit',
  'marrow_workflow_gate',
  'marrow_completion_contracts',
  'marrow_evaluate_completion_contract',
  'marrow_agent_status',
  'marrow_value_report',
  'marrow_buyer_proof',
  'marrow_governance_timeline',
  'marrow_decision_trace',
  'marrow_fleet_lessons',
  'marrow_model_usage',
]);
const HARNESS_CAPABILITY_REGISTRY = Object.freeze([
  { client: 'claude-code', capability_level: 'native_hooks', automatic: ['prompt', 'pre_action', 'action_result', 'session_end'], install_surface: 'mcp' },
  { client: 'cursor', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'mcp' },
  { client: 'composer', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'mcp' },
  { client: 'cline', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'cancel_closeout'], install_surface: 'mcp' },
  { client: 'windsurf', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'response_closeout'], install_surface: 'mcp' },
  { client: 'codex', capability_level: 'native_hooks', automatic: ['prompt', 'pre_action', 'action_result', 'session_end'], install_surface: 'mcp' },
  { client: 'opencode', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'hermes', capability_level: 'event_contract', automatic: [], install_surface: 'addon' },
  { client: 'openclaw', capability_level: 'event_contract', automatic: [], install_surface: 'addon' },
  { client: 'gemini', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'turn_closeout'], install_surface: 'mcp' },
  { client: 'grok', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'turn_closeout'], install_surface: 'mcp' },
  { client: 'antigravity', capability_level: 'native_hooks', automatic: ['pre_action', 'action_result', 'turn_closeout'], install_surface: 'mcp' },
  { client: 'pi', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'vscode', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'roo-code', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'kilo-code', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'zed', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'continue', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'deepseek', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'qwen', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'kimi', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'minimax', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'glm', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'mcp', capability_level: 'mcp', automatic: ['mcp_tool_calls'], install_surface: 'mcp' },
  { client: 'ci', capability_level: 'governed_wrapper', automatic: ['pre_action', 'action_result', 'outcome_closure'], install_surface: 'runner' },
  { client: 'custom', capability_level: 'event_contract', automatic: [], install_surface: 'event_contract' },
]);

function explicitMcpVersion(command) {
  const match = String(command || '').match(/@getmarrow\/mcp@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return match ? match[1] : null;
}

function resolveToolProfile(value) {
  const structured = value !== null && typeof value === 'object' && !Array.isArray(value);
  const candidate = structured
    ? value.configured_profile
    : value;
  const absent = !structured && candidate === undefined;
  const structuredUnset = structured && candidate === 'unset';
  const configuredProfile = absent || structuredUnset
    ? 'unset'
    : candidate;
  if (!absent && !structuredUnset && !TOOL_PROFILES.has(configuredProfile)) {
    throw new Error(`Invalid MARROW_TOOL_PROFILE. ${TOOL_PROFILE_EXACT_FIX}`);
  }
  const effectiveProfile = configuredProfile === 'unset' ? 'primary' : configuredProfile;
  return {
    configured_profile: configuredProfile,
    effective_profile: effectiveProfile,
    expected_visible_count: TOOL_PROFILE_EXPECTED_COUNTS[effectiveProfile],
  };
}

function normalizePrimaryToolAvailability(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.profile !== 'primary') return null;
  const evidence = value.entitlement_evidence;
  const counts = value.counts;
  const tools = Array.isArray(value.tools) ? value.tools : [];
  if (!evidence || typeof evidence !== 'object' || evidence.authorizing !== false) return null;
  if (!['available', 'unavailable'].includes(evidence.state)) return null;
  if (!counts || counts.total !== 17 || !Number.isInteger(counts.entitled) || !Number.isInteger(counts.upgrade_required)) return null;
  if (counts.entitled + counts.upgrade_required !== counts.total || tools.length !== counts.total) return null;
  const normalizedTools = [];
  const seen = new Set();
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object' || !PRIMARY_TOOL_NAMES.includes(tool.name) || seen.has(tool.name)) return null;
    if (!['entitled', 'upgrade_required'].includes(tool.state) || typeof tool.always_available !== 'boolean') return null;
    seen.add(tool.name);
    normalizedTools.push({
      name: tool.name,
      state: tool.state,
      always_available: tool.always_available,
      plan_feature: typeof tool.plan_feature === 'string' ? tool.plan_feature : null,
      minimum_plan: typeof tool.minimum_plan === 'string' ? tool.minimum_plan : null,
      owner_management_url: typeof tool.owner_management_url === 'string' ? tool.owner_management_url : '',
    });
  }
  if (PRIMARY_TOOL_NAMES.some((name) => !seen.has(name))) return null;
  const entitled = normalizedTools.filter((tool) => tool.state === 'entitled').length;
  const upgradeRequired = normalizedTools.filter((tool) => tool.state === 'upgrade_required').length;
  if (entitled !== counts.entitled || upgradeRequired !== counts.upgrade_required) return null;
  return {
    profile: 'primary',
    current_plan: typeof value.current_plan === 'string' ? value.current_plan : null,
    owner_management_url: typeof value.owner_management_url === 'string' ? value.owner_management_url : '',
    entitlement_evidence: {
      state: evidence.state,
      source: typeof evidence.source === 'string' ? evidence.source : 'entitlement_read_unavailable',
      authoritative: evidence.authoritative === true,
      authorizing: false,
    },
    counts: { total: 17, entitled, upgrade_required: upgradeRequired },
    tools: normalizedTools,
  };
}

function backendEntitlementProjection(statusProfile, contextProjection) {
  const freshProjection = normalizePrimaryToolAvailability(contextProjection);
  if (freshProjection) {
    return {
      evidence_state: freshProjection.entitlement_evidence.state,
      source: 'authenticated_backend',
      authorizes_calls: false,
      primary_tool_availability: freshProjection,
    };
  }
  const envelope = statusProfile?.backend_entitlement_projection;
  const projected = normalizePrimaryToolAvailability(envelope?.primary_tool_availability);
  const source = ['authenticated_backend', 'cached_or_stale_status', 'backend_projection_not_provided'].includes(envelope?.source)
    ? envelope.source
    : 'backend_projection_not_provided';
  const available = envelope?.authorizes_calls === false
    && envelope?.evidence_state === 'available'
    && source === 'authenticated_backend'
    && projected?.entitlement_evidence.state === 'available';
  return {
    evidence_state: available ? 'available' : 'unavailable',
    source,
    authorizes_calls: false,
    primary_tool_availability: projected,
  };
}

function buildMcpToolProfileReport(value, statusProfile = null, contextProjection = null, forceReload = false) {
  const expected = resolveToolProfile(value);
  const reportedNames = Array.isArray(statusProfile?.visible_tool_names)
    ? statusProfile.visible_tool_names.filter((name) => typeof name === 'string')
    : [];
  const reportedCount = statusProfile?.visible_tool_count;
  const reportedConfigured = statusProfile?.configured_profile;
  const reportedEffective = statusProfile?.effective_profile;
  const uniqueNames = new Set(reportedNames);
  const profileIdentityMatches = reportedConfigured === expected.configured_profile
    && reportedEffective === expected.effective_profile;
  const reportedCatalogIsConsistent = Number.isInteger(reportedCount)
    && reportedCount >= 0
    && reportedNames.length === reportedCount
    && uniqueNames.size === reportedCount;
  const expectedCount = expected.effective_profile === 'full'
    && profileIdentityMatches
    && reportedCatalogIsConsistent
    ? reportedCount
    : expected.expected_visible_count;
  const expectedPrimaryNames = expected.effective_profile !== 'primary'
    || (reportedNames.length === PRIMARY_TOOL_NAMES.length
      && PRIMARY_TOOL_NAMES.every((name) => uniqueNames.has(name)));
  const visibilityLive = !forceReload
    && profileIdentityMatches
    && statusProfile?.local_visibility_grants_entitlement === false
    && reportedCatalogIsConsistent
    && reportedCount === expectedCount
    && expectedPrimaryNames;
  return {
    configured_profile: expected.configured_profile,
    effective_profile: expected.effective_profile,
    expected_visible_count: expectedCount,
    visible_tool_count: visibilityLive ? reportedCount : null,
    actual_visible_count: visibilityLive ? reportedCount : null,
    visible_tool_names: visibilityLive ? reportedNames : [],
    local_visibility_grants_entitlement: false,
    visibility_live: visibilityLive,
    reload_required: !visibilityLive,
    reported_configured_profile: typeof reportedConfigured === 'string' ? reportedConfigured : null,
    reported_effective_profile: typeof reportedEffective === 'string' ? reportedEffective : null,
    backend_entitlement_projection: backendEntitlementProjection(statusProfile, contextProjection),
  };
}

function initialToolProfileReport(value) {
  return {
    ...buildMcpToolProfileReport(value),
  };
}

function readMcpPackageVersion(packageRoot) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)
      ? pkg.version
      : null;
  } catch {
    return null;
  }
}

function packageMcpVersion(command) {
  const normalized = String(command || '').replace(/\0/g, ' ');
  const packageRoots = [];
  for (const match of normalized.matchAll(/((?:\/|[A-Za-z]:[\\/])[^\s]+[\\/]node_modules[\\/]@getmarrow[\\/]mcp)(?:[\\/]|\s|$)/g)) {
    packageRoots.push(match[1]);
  }
  for (const match of normalized.matchAll(/((?:\/|[A-Za-z]:[\\/])[^\s]+[\\/]node_modules[\\/]\.bin[\\/]marrow-mcp(?:\.cmd)?)(?:\s|$)/g)) {
    const binPath = match[1];
    packageRoots.push(path.resolve(path.dirname(binPath), '..', '@getmarrow', 'mcp'));
    try {
      const resolved = fs.realpathSync(binPath);
      const marker = `${path.sep}node_modules${path.sep}@getmarrow${path.sep}mcp${path.sep}`;
      const markerIndex = resolved.indexOf(marker);
      if (markerIndex >= 0) packageRoots.push(resolved.slice(0, markerIndex + marker.length - 1));
    } catch {
      // The derived package root still gives a deterministic best-effort lookup.
    }
  }
  for (const match of normalized.matchAll(/((?:\/|[A-Za-z]:[\\/])[^\s]+[\\/]bin[\\/]marrow-mcp(?:\.cmd)?)(?:\s|$)/g)) {
    const binPath = match[1];
    try {
      const resolved = fs.realpathSync(binPath);
      const marker = `${path.sep}node_modules${path.sep}@getmarrow${path.sep}mcp${path.sep}`;
      const markerIndex = resolved.indexOf(marker);
      if (markerIndex >= 0) packageRoots.push(resolved.slice(0, markerIndex + marker.length - 1));
    } catch {
      // Fall back to standard global prefix layouts relative to bin/marrow-mcp.
    }
    packageRoots.push(path.resolve(path.dirname(binPath), '..', 'lib', 'node_modules', '@getmarrow', 'mcp'));
    packageRoots.push(path.resolve(path.dirname(binPath), '..', 'node_modules', '@getmarrow', 'mcp'));
    packageRoots.push(path.resolve(path.dirname(binPath), '..', '@getmarrow', 'mcp'));
  }
  for (const packageRoot of [...new Set(packageRoots)]) {
    const version = readMcpPackageVersion(packageRoot);
    if (version) return version;
  }
  return null;
}

function isMcpProcessCommand(command) {
  const raw = String(command || '');
  const args = (raw.includes('\0') ? raw.split('\0') : raw.trim().split(/\s+/)).filter(Boolean);
  if (!args.length) return false;

  const executable = path.basename(args[0]).toLowerCase();
  if (new Set(['bash', 'bwrap', 'dash', 'fish', 'sh', 'zsh']).has(executable)) return false;
  if (executable === 'marrow-mcp' || executable === 'marrow-mcp.cmd') return true;
  // The verified local runtime: node on the inline loader with the pinned package spec.
  if ((executable === 'node' || executable === 'node.exe') && args[1] === '-e' && args.includes('marrow-mcp')
    && args.some((arg) => /^--package=@getmarrow\/mcp@\d+\.\d+\.\d+$/.test(arg))) return true;

  if ((executable === 'node' || executable === 'node.exe')
    && args[1]
    && /(?:^|[\\/])(?:node_modules[\\/](?:@getmarrow[\\/]mcp(?:[\\/]|$)|\.bin[\\/]marrow-mcp(?:\.cmd)?$)|bin[\\/]marrow-mcp(?:\.cmd)?$)/.test(args[1])) {
    return true;
  }

  const packageManagers = new Set(['bun', 'bunx', 'npm', 'npm-cli.js', 'npx', 'npx-cli.js', 'pnpm', 'pnpx', 'yarn']);
  const runner = (executable === 'node' || executable === 'node.exe') && args[1] ? path.basename(args[1]).toLowerCase() : executable;
  return packageManagers.has(runner)
    && args.some((arg) => /^(?:--package=)?@getmarrow\/mcp(?:@[^\s]+)?$/.test(arg));
}

function readLinuxProcesses(procRoot = '/proc') {
  try {
    const entries = fs.readdirSync(procRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name));
    const processes = [];
    for (const entry of entries) {
      try {
        const command = fs.readFileSync(path.join(procRoot, entry.name, 'cmdline'), 'utf8');
        if (command) processes.push({ pid: Number(entry.name), command });
      } catch {
        // Process exited or unreadable; skip cleanly.
      }
    }
    return { available: true, processes };
  } catch {
    return { available: false, processes: [] };
  }
}

function readMacOsProcesses(options = {}) {
  try {
    const result = typeof options.psRunner === 'function'
      ? options.psRunner()
      : spawnSync('ps', ['-axo', 'pid=,command='], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        shell: false,
      });
    if (!result || result.error || result.status !== 0 || typeof result.stdout !== 'string') {
      return { available: false, processes: [] };
    }
    const processes = [];
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (match) processes.push({ pid: Number(match[1]), command: match[2].trim() });
    }
    return { available: true, processes };
  } catch {
    return { available: false, processes: [] };
  }
}

function staleProcessSummaryLine(mcpProcesses) {
  if (!mcpProcesses || mcpProcesses.healthy || mcpProcesses.ahead_unverified) return null;
  const staleDetails = Array.isArray(mcpProcesses.stale_processes) ? mcpProcesses.stale_processes : [];
  const allDetails = Array.isArray(mcpProcesses.active_process_details) ? mcpProcesses.active_process_details : [];
  const items = [];
  if (staleDetails.length > 0) {
    for (const entry of staleDetails) {
      items.push(Number.isInteger(entry.pid) ? `${entry.version} (PID ${entry.pid})` : entry.version);
    }
  } else if (Array.isArray(mcpProcesses.stale_versions) && mcpProcesses.stale_versions.length > 0) {
    for (const version of mcpProcesses.stale_versions) items.push(version);
  }
  const unknownDetails = allDetails.filter((entry) => entry.version === 'unknown');
  if (unknownDetails.length > 0) {
    for (const entry of unknownDetails) {
      items.push(Number.isInteger(entry.pid) ? `unknown (PID ${entry.pid})` : 'version-unknown');
    }
  } else if (mcpProcesses.unknown_version_processes > 0) {
    items.push(`${mcpProcesses.unknown_version_processes} version-unknown`);
  }
  if (items.length === 0) return null;
  return `Stale running marrow-mcp process(es) still active: ${items.join(', ')}. Restart your agent harnesses so they switch to @getmarrow/mcp@${mcpProcesses.expected_version}.`;
}

function inspectMcpProcesses(options = {}) {
  const platform = options.platform || process.platform;
  let available = false;
  let processes = [];
  if (Array.isArray(options.commands)) {
    available = true;
    processes = options.commands.map((entry) => (
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? { pid: Number.isInteger(entry.pid) ? entry.pid : null, command: String(entry.command || '') }
        : { pid: null, command: String(entry) }
    ));
  } else if (platform === 'linux') {
    ({ available, processes } = readLinuxProcesses(options.procRoot));
  } else if (platform === 'darwin') {
    ({ available, processes } = readMacOsProcesses({ psRunner: options.psRunner }));
  }
  const activeDetails = processes
    .filter((entry) => isMcpProcessCommand(entry.command))
    .map((entry) => ({
      pid: entry.pid,
      version: explicitMcpVersion(entry.command) || packageMcpVersion(entry.command) || 'unknown',
    }));
  const active = activeDetails.map((entry) => entry.version);
  const versions = [...new Set(active.filter((version) => version !== 'unknown'))].sort();
  const expectedVersion = expectedMcpInspectionVersion(options);
  const unknownVersionProcesses = active.filter((version) => version === 'unknown').length;
  const aheadUnverifiedVersions = unverifiedAheadMcpVersions(versions, expectedVersion);
  const staleVersions = versions.filter((version) => version !== expectedVersion
    && !aheadUnverifiedVersions.includes(version));
  const staleProcesses = activeDetails.filter((entry) => staleVersions.includes(entry.version));
  const mixedVersions = versions.length > 1 || (versions.length > 0 && unknownVersionProcesses > 0);
  const stale = staleVersions.length > 0;
  const aheadUnverified = aheadUnverifiedVersions.length > 0;
  const needsRepair = stale || mixedVersions || unknownVersionProcesses > 0 || aheadUnverified;
  const automaticRepairSuppressed = aheadUnverified;
  return {
    available,
    expected_version: expectedVersion,
    active_processes: active.length,
    active_versions: versions,
    active_process_details: activeDetails,
    unknown_version_processes: unknownVersionProcesses,
    stale_versions: staleVersions,
    stale_processes: staleProcesses,
    ahead_unverified: aheadUnverified,
    ahead_unverified_versions: aheadUnverifiedVersions,
    mixed_versions: mixedVersions,
    healthy: !needsRepair,
    automatic_repair_suppressed: automaticRepairSuppressed,
    registry_verification_required: aheadUnverified,
    exact_fix: automaticRepairSuppressed
      ? mcpRegistryVerificationAction(aheadUnverifiedVersions)
      : needsRepair ? INSTALLER_UPDATE_COMMAND : null,
    restart_required: needsRepair && !automaticRepairSuppressed,
    restart_instruction: needsRepair && !automaticRepairSuppressed
      ? INSTALLER_RESTART_INSTRUCTION
      : null,
    verification_command: needsRepair && !automaticRepairSuppressed ? INSTALLER_DOCTOR_COMMAND : null,
  };
}

function inspectMcpConfigurations(detection, options = {}) {
  const home = options.home || process.env.HOME || process.env.USERPROFILE || os.homedir();
  const configuredPaths = Array.isArray(options.paths) ? options.paths : [
    detection?.paths?.agentsMd,
    detection?.paths?.mcpJson,
    detection?.paths?.claudeSettings,
    detection?.paths?.codexHooks,
    detection?.paths?.cursorHooks,
    detection?.paths?.cursorMcp,
    detection?.paths?.clinePreToolUseHook,
    detection?.paths?.clinePostToolUseHook,
    detection?.paths?.clineTaskCancelHook,
    detection?.paths?.windsurfHooks,
    detection?.paths?.geminiSettings,
    detection?.paths?.grokHooks,
    detection?.paths?.antigravityMcp,
    detection?.paths?.antigravityIdeMcp,
    detection?.paths?.antigravityHooks,
    detection?.paths?.hermesConfig,
    detection?.paths?.openclawJson,
    detection?.paths?.piMcp,
    detection?.paths?.vscodeMcp,
    detection?.paths?.copilotInstructions,
    detection?.paths?.opencodeJson,
    detection?.paths?.rooMcp,
    detection?.paths?.rooRules,
    detection?.paths?.kiloMcp,
    detection?.paths?.kiloRules,
    detection?.paths?.zedSettings,
    detection?.paths?.continueMcp,
    path.join(home, '.claude', 'settings.json'),
    path.join(home, '.claude.json'),
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.cursor', 'hooks.json'),
    path.join(home, '.codex', 'hooks.json'),
    path.join(home, '.windsurf', 'hooks.json'),
    path.join(home, '.mcp.json'),
    path.join(home, '.gemini', 'settings.json'),
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    path.join(home, '.gemini', 'config', 'hooks.json'),
    path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
    path.join(home, '.openclaw', 'openclaw.json'),
    path.join(home, '.pi', 'agent', 'mcp.json'),
    path.join(home, '.config', 'opencode', 'opencode.json'),
    path.join(home, '.config', 'zed', 'settings.json'),
    path.join(home, '.continue', 'mcpServers', 'marrow.yaml'),
  ];
  const versions = [];
  let filesChecked = 0;
  let configurationsFound = 0;
  let unknownVersionConfigurations = 0;
  const MANAGED_BLOCK_BASENAMES = new Set(['AGENTS.md', 'CLAUDE.md', 'copilot-instructions.md', '.roorules', '.kilocoderules']);
  for (const filePath of [...new Set(configuredPaths.filter(Boolean).map((entry) => path.resolve(String(entry))))]) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue;
      filesChecked += 1;
      const raw = fs.readFileSync(filePath, 'utf8');
      const inspected = MANAGED_BLOCK_BASENAMES.has(path.basename(filePath))
        ? marrowManagedBlockInText(raw)
        : raw;
      const specs = mcpVersionsInText(inspected);
      if (/@getmarrow\/mcp(?:@|["'\s])/.test(inspected)) {
        configurationsFound += 1;
        if (specs.length === 0) unknownVersionConfigurations += 1;
      }
      versions.push(...specs);
    } catch {
      // Doctor remains read-only and ignores inaccessible or malformed owner configuration.
    }
  }
  const configuredVersions = [...new Set(versions)].sort();
  const expectedVersion = expectedMcpInspectionVersion(options);
  const aheadUnverifiedVersions = unverifiedAheadMcpVersions(configuredVersions, expectedVersion);
  const staleVersions = configuredVersions.filter((version) => version !== expectedVersion
    && !aheadUnverifiedVersions.includes(version));
  const mixedVersions = configuredVersions.length > 1
    || (configuredVersions.length > 0 && unknownVersionConfigurations > 0);
  const aheadUnverified = aheadUnverifiedVersions.length > 0;
  const healthy = staleVersions.length === 0 && !mixedVersions
    && unknownVersionConfigurations === 0 && !aheadUnverified;
  return {
    expected_version: expectedVersion,
    files_checked: filesChecked,
    configurations_found: configurationsFound,
    configured_versions: configuredVersions,
    unknown_version_configurations: unknownVersionConfigurations,
    stale_versions: staleVersions,
    ahead_unverified: aheadUnverified,
    ahead_unverified_versions: aheadUnverifiedVersions,
    mixed_versions: mixedVersions,
    healthy,
    automatic_repair_suppressed: aheadUnverified,
    registry_verification_required: aheadUnverified,
    exact_fix: healthy
      ? null
      : aheadUnverified
        ? mcpRegistryVerificationAction(aheadUnverifiedVersions)
        : INSTALLER_UPDATE_COMMAND,
    restart_required: !healthy && !aheadUnverified,
    restart_instruction: !healthy && !aheadUnverified ? INSTALLER_RESTART_INSTRUCTION : null,
    verification_command: !healthy && !aheadUnverified ? INSTALLER_DOCTOR_COMMAND : null,
  };
}

function sourceClient() {
  const raw = String(process.env.MARROW_CLIENT || process.env.MARROW_HARNESS || process.env.MARROW_AGENT_CLIENT || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/^@/, '');
  const aliases = {
    claude: 'claude-code',
    claude_code: 'claude-code',
    'claude-code': 'claude-code',
    cursor: 'cursor',
    composer: 'composer',
    windsurf: 'windsurf',
    openclaw: 'openclaw',
    codex: 'codex',
    'openai-codex': 'codex',
    gemini: 'gemini',
    google: 'gemini',
    grok: 'grok',
    antigravity: 'antigravity',
    agy: 'antigravity',
    'antigravity-cli': 'antigravity',
    pi: 'pi',
    'pi-coding-agent': 'pi',
    vscode: 'vscode',
    'vs-code': 'vscode',
    copilot: 'vscode',
    'github-copilot': 'vscode',
    roo: 'roo-code',
    'roo-code': 'roo-code',
    roocode: 'roo-code',
    kilo: 'kilo-code',
    'kilo-code': 'kilo-code',
    kilocode: 'kilo-code',
    zed: 'zed',
    continue: 'continue',
    'continue-dev': 'continue',
    'continue.dev': 'continue',
    deepseek: 'deepseek',
    qwen: 'qwen',
    kimi: 'kimi',
    minimax: 'minimax',
    cline: 'cline',
    opencode: 'opencode',
    'open-code': 'opencode',
    hermes: 'hermes',
    'hermes-agent': 'hermes',
    glm: 'glm',
    mcp: 'mcp',
    ci: 'ci',
    'github-actions': 'ci',
  };
  return aliases[raw] || (SOURCE_CLIENTS.has(raw) ? raw : 'custom');
}

// What an error may print of an argument it does not know: an option's name (the text before
// `=`, never its value) when it looks like one (--lower-case-name, or one letter after one dash),
// or a short plain word. Anything else may be a pasted key (-pPASSWORD) and is not shown.
function argumentLabel(arg) {
  const text = String(arg ?? '');
  if (text.startsWith('-')) {
    const name = text.split('=')[0];
    return /^(?:--[a-z][a-z0-9-]{0,40}|-[A-Za-z])$/.test(name) ? name : '(an option that is not known; not shown)';
  }
  return /^[a-z][a-z-]{0,23}$/.test(text) ? text : '(a value that is not an option; not shown)';
}

// Operation words parseArgs accepts. A --key value equal to one of these is a missing key.
const SUBCOMMAND_WORDS = new Set(['activate', 'update', 'upgrade', 'repair', 'uninstall', 'doctor', 'check']);

function parseArgs(argv, env = process.env) {
  const options = {
    cwd: process.cwd(),
    home: env.HOME || env.USERPROFILE || os.homedir(),
    yes: false,
    dryRun: false,
    doctor: false,
    repair: false,
    mode: 'auto',
    // MARROW_KEY is accepted when MARROW_API_KEY is absent or blank, as the runner and owner files do.
    apiKey: String(env.MARROW_API_KEY || '').trim() || String(env.MARROW_KEY || '').trim(),
    baseUrl: env.MARROW_BASE_URL || DEFAULT_BASE_URL,
    baseUrlSource: env.MARROW_BASE_URL ? 'MARROW_BASE_URL from the process environment' : null,
    agentId: env.MARROW_FLEET_AGENT_ID || env.MARROW_AGENT_ID || '',
    toolProfile: resolveToolProfile(env.MARROW_TOOL_PROFILE),
    selfTest: true,
    loopGuardSelfTest: true,
    seatbeltStatus: true,
    selfTestExplicitlyDisabled: false,
    json: false,
    activate: false,
    controller: true,
    // Hooks start only the verified local copy of the pinned MCP (installed on write runs); they
    // never start npx, which resolves the package from the project directory first. The old
    // opt-out (MARROW_LOCAL_RUNTIME=0, --no-local-runtime) is accepted and ignored.
    mcpLocalRuntime: true,
    ...(env.MARROW_LOCAL_RUNTIME === '0' ? { localRuntimeSwitchIgnored: true } : {}),
  };
  let explicitOperation = false;

  // Value of the option at argv[i]. Only consumes the next argument when it exists and is not an
  // option itself, so a missing value never swallows a following flag.
  let i = 0;
  const optionValue = (refuseWords = false) => {
    const next = argv[i + 1];
    if (next === undefined || String(next).startsWith('-')) return '';
    // `--key $UNSET activate` must not take the subcommand word as the key.
    if (refuseWords && SUBCOMMAND_WORDS.has(String(next))) return '';
    i += 1;
    return next;
  };
  for (; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === 'activate' || arg === '--activate') {
      explicitOperation = true;
      options.activate = true;
      options.yes = true;
      options.selfTest = true;
    }
    else if (arg === '--yes' || arg === '-y') {
      explicitOperation = true;
      options.yes = true;
    }
    else if (arg === '--repair' || arg === 'repair' || arg === 'update' || arg === '--update' || arg === 'upgrade' || arg === '--upgrade') {
      explicitOperation = true;
      options.repair = true;
      options.yes = true;
      options.update = true;
      // `update` / `upgrade` refreshes what Marrow already configured; `repair` restores every
      // managed surface as before (a repair word anywhere wins).
      options.updateOnly = (arg === 'update' || arg === '--update' || arg === 'upgrade' || arg === '--upgrade') && options.updateOnly !== false;
    }
    else if (arg === '--remove-user-duplicate') options.removeUserDuplicate = options.removeUserDuplicate ? 'repeated' : true;
    else if (arg === '--dry-run') {
      explicitOperation = true;
      options.dryRun = true;
    }
    else if (arg === 'uninstall' || arg === '--uninstall') {
      explicitOperation = true;
      options.uninstall = true;
    }
    else if (arg === '--all') {
      options.all = true;
    }
    else if (arg === '--doctor' || arg === 'doctor' || arg === 'check') {
      explicitOperation = true;
      options.doctor = true;
    }
    else if (arg === '--json') options.json = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--no-self-test') {
      explicitOperation = true;
      options.selfTest = false;
      options.selfTestExplicitlyDisabled = true;
    }
    else if (arg === '--no-controller') options.controller = false;
    else if (arg === '--no-local-runtime') options.localRuntimeSwitchIgnored = true;
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--global') options.global = true;
    else if (arg === '--cwd') options.cwd = path.resolve((options.cwdFlag = optionValue()) || options.cwd);
    else if (arg === '--mode') {
      explicitOperation = true;
      options.mode = optionValue() || options.mode;
    }
    else if (arg === '--key') {
      // A missing value (end of argv, or another option next) or a blank one is a missing key, never
      // a key: the key, and where it may be sent, stay as if --key were absent.
      const value = optionValue(true);
      if (String(value).trim()) {
        options.apiKey = value;
        options.keyFromArg = true;
      }
    }
    else if (arg === '--base-url') {
      const value = optionValue();
      if (value) {
        options.baseUrl = value;
        options.baseUrlSource = 'the --base-url option';
      }
    }
    else if (arg === '--agent-id') {
      const value = optionValue();
      if (value) {
        options.agentId = value;
        options.agentIdFromArg = true;
      }
    }
    else if (arg === '--mcp') {
      explicitOperation = true;
      options.mode = 'mcp';
    }
    else if (arg === '--sdk') {
      explicitOperation = true;
      options.mode = 'sdk';
    }
    else if (arg === '--md' || arg === '--instructions') {
      explicitOperation = true;
      options.mode = 'md';
    }
    else if (arg === '--both') {
      explicitOperation = true;
      options.mode = 'both';
    }
    else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${argumentLabel(arg)}`);
    }
  }

  if (options.all && !options.uninstall) {
    throw new Error('--all is only valid with uninstall');
  }
  if (options.uninstall && (options.activate || options.repair || options.doctor)) {
    throw new Error('uninstall cannot be combined with activate, update, repair, or doctor');
  }
  if (options.removeUserDuplicate && (options.removeUserDuplicate !== true || options.updateOnly !== true || options.dryRun || options.doctor || options.activate || options.uninstall)) {
    throw new Error('--remove-user-duplicate is only valid once, with update');
  }
  if (!['auto', 'mcp', 'sdk', 'both', 'md'].includes(options.mode)) {
    throw new Error('--mode must be one of auto, mcp, sdk, both, md');
  }
  if (!explicitOperation) {
    options.activate = true;
    options.yes = true;
    options.selfTest = true;
  }
  if (options.dryRun) options.selfTest = false;
  if (options.activate && options.selfTestExplicitlyDisabled) {
    throw new Error('activate cannot be combined with --no-self-test because server verification is required');
  }
  if (options.activate && options.dryRun) {
    throw new Error('activate cannot be combined with --dry-run; use --dry-run without activate to preview changes');
  }
  options.resolveMcpRegistry = Boolean(options.doctor || options.repair || options.update);
  if (options.global && options.cwdFlag && realFolder(options.cwd) !== realFolder(options.home)) throw new Error('--global installs into your home folder; it cannot be combined with --cwd <another folder>');
  if (options.global) options.cwd = path.resolve(options.home);

  return options;
}

function usage() {
  return `Usage:
  npx @getmarrow/install
  npx @getmarrow/install --dry-run
  npx @getmarrow/install activate
  npx @getmarrow/install --yes
  npx -y @getmarrow/install@latest update [--remove-user-duplicate]
  npx -y @getmarrow/install@latest upgrade
  npx @getmarrow/install --repair
  npx @getmarrow/install doctor
  npx @getmarrow/install doctor --self-test
  npx @getmarrow/install verify <record.json> <signing-key.pem>
  npx @getmarrow/install control <status|enable|disable>
  npx @getmarrow/install --mcp --yes
  npx @getmarrow/install --sdk --yes
  npx @getmarrow/install uninstall [--yes] [--all]

Options:
  (no command)             Detect, install, self-test, and start the supported persistent controller
  activate                 Detect, install, self-test, and return a server-confirmed activation receipt
  --dry-run                Print planned changes without writing
  --doctor                 Check install health without writing
  doctor --self-test       Same as doctor, which already runs the server self-test: run it after restarting the harness
  update, upgrade          Single update command: refresh all configured Marrow surfaces, home configs, and recorded
                           managed repos to the latest version and permanently remove all older cached versions (no rollback)
  --remove-user-duplicate  With update: remove an older user-level hook copy already covered by a verified plugin
  --repair                 Write or restore every detected managed hook/config surface, then run self-test and status check
  verify                   Verify a signed Marrow audit bundle offline against its signing public key
  control <action>         Inspect, enable, or disable local Marrow control (status, enable, disable)
  --yes, -y                Write detected config files (needs your API key; stops before writing without one)
  --global                 Install user-wide, into your home folder, for every project (a run from your home folder asks, or refuses without a terminal)
  --mode <mode>            auto, mcp, sdk, both, or md
  --base-url <url>         Marrow API base URL
  --agent-id <id>          Explicit agent/fleet id override for MCP config and self-test headers
  --no-controller          Do not start the local background controller during install/repair
  --no-local-runtime       Ignored: hooks always start the verified local MCP copy in ~/.marrow/runtime, never npx
  --no-self-test           Skip API smoke/self-test
  --verbose                Print the full report instead of the one-line summary and log file
  uninstall                Preview removing only Marrow's own hooks, MCP server entries and instructions
                           from this project; add --yes to remove them. Your own hooks and settings are
                           kept, and so is the local MCP runtime other projects share; --all removes it.

Get a key at https://getmarrow.ai/signup. Put it in the owner-only ~/.marrow/env as
MARROW_API_KEY=your_key, then run chmod 700 ~/.marrow && chmod 600 ~/.marrow/env, or export MARROW_API_KEY. Keep it off the command line: command-line
arguments land in shell history and process listings.

Environment:
  MARROW_TOOL_PROFILE  Leave unset for primary (17 tools), or explicitly set primary, core, or full.
                       Visibility never grants entitlement; backend plans and permissions authorize calls.
`;
}

function stableAgentId(root, client = sourceClient()) {
  const identity = `${path.resolve(root)}:${os.hostname()}:${client}`;
  return `${client}-${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 12)}`;
}

function detectedClient(detection) {
  if (sourceClient() !== 'custom') return sourceClient();
  if (detection.openclaw) return 'openclaw';
  if (detection.claudeCodeProject ?? detection.claudeCode) return 'claude-code';
  if (detection.cursorProject ?? detection.cursor) return 'cursor';
  if (detection.clineProject ?? detection.cline) return 'cline';
  if (detection.windsurfProject ?? detection.windsurf) return 'windsurf';
  if (detection.gemini) return 'gemini';
  if (detection.codexProject) return 'codex';
  // Home-level harnesses rank below project markers; a shared AGENTS.md is a weaker signal.
  if (detection.claudeCode) return 'claude-code';
  if (detection.cursor) return 'cursor';
  if (detection.cline) return 'cline';
  if (detection.windsurf) return 'windsurf';
  if (detection.antigravity || detection.antigravityIde) return 'antigravity';
  if (detection.hermes) return 'hermes';
  if (detection.codex) return 'codex';
  if (detection.vscode) return 'vscode';
  if (detection.opencode) return 'opencode';
  if (detection.pi) return 'pi';
  if (detection.rooCode) return 'roo-code';
  if (detection.kiloCode) return 'kilo-code';
  if (detection.zed) return 'zed';
  if (detection.continueDev) return 'continue';
  return 'custom';
}

function executableOnPath(name, env = process.env) {
  const extensions = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const directory of String(env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      try {
        const stat = fs.statSync(path.join(directory, `${name}${extension}`));
        if (stat.isFile() && (process.platform === 'win32' || (stat.mode & 0o111) !== 0)) return true;
      } catch {
        // Missing or unreadable PATH entries are not a detection signal.
      }
    }
  }
  return false;
}

// Harnesses installed for the user rather than in the project. Each detector is one bounded
// check; the list is extended one harness at a time. MARROW_CLIENT still overrides detection.
const HOME_HARNESS_DETECTORS = Object.freeze([
  Object.freeze({
    client: 'hermes',
    detect: ({ home, env }) => exists(hermesPaths(home, env).home)
      || exists(hermesPaths(home, env).config)
      || executableOnPath('hermes', env),
  }),
  Object.freeze({
    client: 'openclaw',
    detect: ({ home, env }) => exists(path.join(home, '.openclaw'))
      || exists(path.join(home, '.openclaw', 'openclaw.json'))
      || executableOnPath('openclaw', env)
      || Boolean(env.OPENCLAW_HOME || env.OPENCLAW_AGENT_ID),
  }),
  Object.freeze({
    client: 'pi',
    detect: ({ home, env }) => exists(path.join(home, '.pi', 'agent'))
      || executableOnPath('pi', env),
  }),
  Object.freeze({
    client: 'opencode',
    detect: ({ home, env }) => exists(path.join(home, '.config', 'opencode'))
      || exists(path.join(home, '.config', 'opencode', 'opencode.json'))
      || executableOnPath('opencode', env),
  }),
  Object.freeze({
    client: 'roo-code',
    detect: ({ home }) => exists(path.join(home, '.roo')),
  }),
  Object.freeze({
    client: 'kilo-code',
    detect: ({ home }) => exists(path.join(home, '.kilocode')),
  }),
  Object.freeze({
    client: 'zed',
    detect: ({ home, env }) => exists(path.join(home, '.config', 'zed', 'settings.json'))
      || executableOnPath('zed', env),
  }),
  Object.freeze({
    client: 'continue',
    detect: ({ home }) => exists(path.join(home, '.continue')),
  }),
  Object.freeze({
    client: 'cursor',
    detect: ({ home, env }) => exists(path.join(home, '.cursor')) || executableOnPath('cursor', env),
  }),
  Object.freeze({
    client: 'codex',
    detect: ({ home, env }) => exists(path.join(home, '.codex')) || executableOnPath('codex', env),
  }),
  Object.freeze({
    client: 'windsurf',
    detect: ({ home, env }) => exists(path.join(home, '.windsurf'))
      || exists(path.join(home, '.codeium', 'windsurf'))
      || executableOnPath('windsurf', env),
  }),
  Object.freeze({
    client: 'cline',
    detect: ({ home }) => exists(path.join(home, '.cline')) || exists(path.join(home, '.clinerules')),
  }),
  Object.freeze({
    client: 'antigravity-ide',
    detect: ({ home }) => exists(path.join(home, '.gemini', 'antigravity', 'mcp_config.json')),
  }),
]);

function detectHomeHarnesses(home, env) {
  return Object.fromEntries(HOME_HARNESS_DETECTORS.map((detector) => {
    try {
      return [detector.client, Boolean(detector.detect({ home, env }))];
    } catch {
      return [detector.client, false];
    }
  }));
}

// AGENTS.md is shared by many agents, and earlier installers created it with only the Marrow
// block, which then made every later run treat the project as Codex. Only owner content or a
// .codex directory holding more than Marrow's own hooks file is a Codex signal.
function agentsMdHasOwnerContent(filePath) {
  const raw = safeRead(filePath);
  if (!raw.trim()) return false;
  const block = marrowManagedBlockInText(raw);
  return (block ? raw.replace(block, '') : raw).trim().length > 0;
}

function codexDirectoryIsOwnerConfigured(directory) {
  let entries;
  try {
    entries = fs.readdirSync(directory);
  } catch {
    return false;
  }
  // Marrow only ever creates .codex/hooks.json, so any other content, or an empty directory the
  // owner or Codex created, is an owner signal.
  if (entries.length === 0 || entries.some((entry) => entry !== 'hooks.json')) return true;
  const settings = safeJsonObject(path.join(directory, 'hooks.json'));
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? Object.values(settings.hooks) : [];
  return hooks.some((entries) => Array.isArray(entries) && entries.some((entry) => (
    Array.isArray(entry?.hooks) && entry.hooks.some((hook) => !marrowHookSubcommand(hook?.command))
  )));
}

// Marrow's own Codex handlers in the file an earlier install wrote at .codex/hooks.json. A
// project that holds only this file is not a Codex project by the rule above, yet 0.1.70 left
// exactly that layout with a matcher Codex rejects, so the file is a signal to refresh and to
// report (never a project marker: an earlier installer could write it where Codex was not used).
function regularCodexHooksFile(filePath) {
  // The installer refuses to write through a link, so a link must not turn a run that used to
  // skip Codex into a refused one: only a regular file in a real .codex folder counts.
  try {
    return !fs.lstatSync(path.dirname(filePath)).isSymbolicLink() && fs.lstatSync(filePath).isFile();
  } catch {
    return false;
  }
}

function codexHooksCarryMarrow(filePath) {
  if (!regularCodexHooksFile(filePath)) return false;
  const hooks = safeJsonObject(filePath).hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return false;
  return Object.values(hooks).some((groups) => Array.isArray(groups) && groups.some((group) => (
    group && typeof group === 'object' && Array.isArray(group.hooks) && group.hooks.some(isMarrowCommandHandler)
  )));
}

// Codex compiles a hook matcher with Rust `regex`, which has no look-around, and drops a group
// whose matcher fails to compile, so a Marrow tool-hook group that still carries 0.1.69/0.1.70's
// look-ahead matcher checks nothing. Returns the events that hold one.
const CODEX_REJECTED_MATCHER = /\(\?<?[=!]/;
function staleCodexHookEvents(filePath) {
  if (!regularCodexHooksFile(filePath)) return [];
  const hooks = safeJsonObject(filePath).hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return [];
  return ['PreToolUse', 'PostToolUse'].filter((eventName) => Array.isArray(hooks[eventName]) && hooks[eventName].some((group) => (
    group && typeof group === 'object' && typeof group.matcher === 'string' && CODEX_REJECTED_MATCHER.test(group.matcher)
    && Array.isArray(group.hooks) && group.hooks.some(isMarrowCommandHandler)
  )));
}

function exists(filePath) {
  return fs.existsSync(filePath);
}

function safeRead(filePath) {
  return exists(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
}

function assertSafeGrokHookTarget(homePath, targetPath, { platform = process.platform } = {}) {
  const isWin = platform === 'win32' || process.platform === 'win32';
  const home = path.resolve(homePath);
  const target = path.resolve(targetPath);
  const expected = path.join(home, '.grok', 'hooks', 'marrow.json');
  if (target !== expected) throw new Error('Refusing Grok hook write outside the direct owner hook path');
  const uid = !isWin && typeof process.getuid === 'function' ? process.getuid() : null;
  const checkDirectory = (directory) => {
    if (!exists(directory)) return;
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()
      || (uid !== null && stat.uid !== uid) || (!isWin && (stat.mode & 0o022) !== 0)) {
      // F5: a folder that is yours and only writable by others (a group-writable home) names the same chmod fix the
      // other group-writable checks give; the path is pasted only when it is plain (seatbelt-status safeFixPath).
      const onlyWritable = stat.isDirectory() && !stat.isSymbolicLink() && (uid === null || stat.uid === uid);
      const fix = !onlyWritable ? ''
        : safeFixPath(directory, home) ? ` Fix: chmod go-w ${directory}, then run doctor again`
        : ' Fix: run chmod go-w on that folder (it must be yours, not a link), then run doctor again';
      throw new Error(`Refusing Grok hook write through unsafe owner path: ${directory}.${fix}`);
    }
  };
  checkDirectory(home);
  checkDirectory(path.join(home, '.grok'));
  checkDirectory(path.join(home, '.grok', 'hooks'));
  if (exists(target)) {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()
      || (uid !== null && stat.uid !== uid) || (!isWin && (stat.mode & 0o022) !== 0)) {
      throw new Error('Refusing Grok hook write to unsafe owner file');
    }
  }
}

// What a skipped Grok write is reported as (plan, install report, doctor). Never `configured`.
function grokSkipEntry(detection) {
  return {
    host: 'Grok',
    label: GROK_WINDOWS_SKIP_LABEL,
    path: detection.paths.grokHooks,
    action: 'skipped',
    reason: GROK_WINDOWS_SKIP_REASON,
    configured: false,
    message: `${GROK_WINDOWS_SKIP_NOTICE} ${WINDOWS_PLUGIN_ROUTE}`,
  };
}

function findUp(startDir, names, maxDepth = 8, stopAt = null) {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    if (depth > 0 && stopAt && stopAt(dir)) return null;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function realFolder(folder) {
  let real = path.resolve(folder);
  try { real = fs.realpathSync.native(real); } catch { /* a missing folder compares by its text */ }
  return process.platform === 'win32' || process.platform === 'darwin' ? real.toLowerCase() : real;
}

// The home folders, by real path (the one detectEnvironment reads as `home`, and the passwd one): projectRoot's walk stops at them.
function homeFolders(env = process.env) {
  const homes = [env.HOME || env.USERPROFILE || os.homedir()];
  try { homes.push(os.userInfo().homedir); } catch { /* no passwd entry: the environment home only */ }
  return homes.filter(Boolean).map(realFolder);
}

function projectRoot(startDir, env = process.env) {
  const homes = homeFolders(env);
  const marker = findUp(startDir, ['package.json', 'pyproject.toml', 'requirements.txt', '.git', 'AGENTS.md', 'CLAUDE.md'], 8, (dir) => homes.includes(realFolder(dir)));
  return marker ? path.dirname(marker) : path.resolve(startDir);
}

const ANTIGRAVITY_GEMINI_ENTRIES = new Set([
  'antigravity',
  'antigravity-cli',
  'browser_recordings',
  'config',
  'tmp',
]);

function geminiDirectoryIsAntigravityOnly(geminiDir) {
  let entries;
  try {
    entries = fs.readdirSync(geminiDir);
  } catch {
    return false;
  }
  if (entries.length === 0 || entries.includes('settings.json')) return false;
  const hasAntigravityMarker = entries.includes('antigravity-cli')
    || entries.includes('antigravity')
    || exists(path.join(geminiDir, 'config', 'mcp_config.json'))
    || exists(path.join(geminiDir, 'config', 'hooks.json'));
  if (!hasAntigravityMarker) return false;
  return entries.every((entry) => ANTIGRAVITY_GEMINI_ENTRIES.has(entry));
}

function detectGeminiCli(root, env = process.env) {
  const geminiDir = path.join(root, '.gemini');
  if (exists(path.join(geminiDir, 'settings.json'))) return true;
  if (executableOnPath('gemini', env)) return true;
  if (!exists(geminiDir)) return false;
  return !geminiDirectoryIsAntigravityOnly(geminiDir);
}

function detectAntigravityCli(root, home, env = process.env) {
  return executableOnPath('agy', env)
    || exists(path.join(home, '.gemini', 'antigravity-cli'))
    || exists(path.join(root, '.gemini', 'config', 'mcp_config.json'))
    || exists(path.join(root, '.agents', 'hooks.json'));
}

// `options.platform` is a test seam: it can only ADD the Grok skip on another platform (F-2G); the
// real process.platform decides on a real host, whatever the environment or arguments say.
function detectEnvironment(cwd = process.cwd(), env = process.env, options = {}) {
  const root = projectRoot(cwd, env);
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const rootIsHome = realFolder(root) === realFolder(home);
  const effectivePlatform = process.platform === 'win32'
    ? 'win32'
    : (options?.platform === 'win32' ? 'win32' : process.platform);
  const isWin = effectivePlatform === 'win32';
  const windowsNodePath = isWin
    ? resolveWindowsNodePath({ execPath: options?.execPath || process.execPath, windowsNodePath: options?.windowsNodePath })
    : null;
  const windowsHooksUnavailable = isWin && !windowsNodePath;
  const antigravityProjectMcp = !rootIsHome && exists(path.join(root, '.gemini', 'config', 'mcp_config.json'));
  const openclawHome = String(env.OPENCLAW_HOME || '').trim()
    ? path.resolve(String(env.OPENCLAW_HOME).trim())
    : path.join(home, '.openclaw');
  const openclawProjectJson = !rootIsHome && exists(path.join(root, 'openclaw.json'))
    ? path.join(root, 'openclaw.json')
    : null;
  const piProject = !rootIsHome && exists(path.join(root, '.pi'));
  const opencodeProject = !rootIsHome && exists(path.join(root, 'opencode.json'));
  const zedProject = !rootIsHome && exists(path.join(root, '.zed'));
  const continueProject = !rootIsHome && exists(path.join(root, '.continue'));
  const clineExt = isWin ? '.ps1' : '';
  const paths = {
    root,
    packageJson: path.join(root, 'package.json'),
    pyproject: path.join(root, 'pyproject.toml'),
    requirements: path.join(root, 'requirements.txt'),
    setupPy: path.join(root, 'setup.py'),
    claudeSettings: path.join(root, '.claude', 'settings.json'),
    codexHooks: path.join(root, '.codex', 'hooks.json'),
    cursorHooks: path.join(root, '.cursor', 'hooks.json'),
    windsurfHooks: path.join(root, '.windsurf', 'hooks.json'),
    geminiSettings: path.join(root, '.gemini', 'settings.json'),
    grokHooks: path.join(home, '.grok', 'hooks', 'marrow.json'),
    antigravityMcp: antigravityProjectMcp
      ? path.join(root, '.gemini', 'config', 'mcp_config.json')
      : path.join(home, '.gemini', 'config', 'mcp_config.json'),
    antigravityIdeMcp: path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
    antigravityHooks: rootIsHome
      ? path.join(home, '.gemini', 'config', 'hooks.json')
      : path.join(root, '.agents', 'hooks.json'),
    clinePreToolUseHook: path.join(root, '.clinerules', 'hooks', `PreToolUse${clineExt}`),
    clinePostToolUseHook: path.join(root, '.clinerules', 'hooks', `PostToolUse${clineExt}`),
    clineTaskCancelHook: path.join(root, '.clinerules', 'hooks', `TaskCancel${clineExt}`),
    claudeMd: path.join(root, 'CLAUDE.md'),
    agentsMd: path.join(root, 'AGENTS.md'),
    cursorRules: path.join(root, '.cursor', 'rules', 'marrow.mdc'),
    cursorMcp: path.join(root, '.cursor', 'mcp.json'),
    mcpJson: path.join(root, '.mcp.json'),
    marrowDir: path.join(root, '.marrow'),
    passiveRuntime: path.join(root, '.marrow', 'passive-runtime.mjs'),
    passiveEnv: path.join(root, '.marrow', 'env.example'),
    openclawHome,
    openclawJson: openclawProjectJson || path.join(openclawHome, 'openclaw.json'),
    hermesHome: hermesPaths(home, env).home,
    hermesConfig: hermesPaths(home, env).config,
    hermesEnv: hermesPaths(home, env).env,
    piMcp: piProject
      ? path.join(root, '.pi', 'mcp.json')
      : path.join(home, '.pi', 'agent', 'mcp.json'),
    vscodeMcp: path.join(root, '.vscode', 'mcp.json'),
    copilotInstructions: path.join(root, '.github', 'copilot-instructions.md'),
    opencodeJson: opencodeProject
      ? path.join(root, 'opencode.json')
      : path.join(home, '.config', 'opencode', 'opencode.json'),
    rooMcp: path.join(root, '.roo', 'mcp.json'),
    rooRules: path.join(root, '.roorules'),
    kiloMcp: path.join(root, '.kilocode', 'mcp.json'),
    kiloRules: path.join(root, '.kilocoderules'),
    zedSettings: zedProject
      ? path.join(root, '.zed', 'settings.json')
      : path.join(home, '.config', 'zed', 'settings.json'),
    continueMcp: continueProject
      ? path.join(root, '.continue', 'mcpServers', 'marrow.yaml')
      : path.join(home, '.continue', 'mcpServers', 'marrow.yaml'),
  };
  const homeHarnesses = detectHomeHarnesses(home, env);
  const codexProject = codexDirectoryIsOwnerConfigured(path.join(root, '.codex'));
  const cursorProject = exists(path.join(root, '.cursor'));
  const clineProject = exists(path.join(root, '.clinerules'));
  const windsurfProject = exists(path.join(root, '.windsurf'));
  const antigravityCli = detectAntigravityCli(root, home, env);
  const antigravityIde = homeHarnesses['antigravity-ide'] === true;
  const antigravity = antigravityCli || antigravityIde;
  const pi = piProject || exists(path.join(root, '.pi')) || homeHarnesses.pi === true;
  // VS Code / GitHub Copilot: workspace signal only (never trigger globally from `code` on PATH).
  const vscode = exists(path.join(root, '.vscode')) || exists(paths.copilotInstructions);
  const opencode = opencodeProject || exists(path.join(root, 'opencode.json')) || homeHarnesses.opencode === true;
  const rooProject = exists(path.join(root, '.roo')) || exists(paths.rooRules);
  const rooCode = rooProject || homeHarnesses['roo-code'] === true;
  const kiloProject = exists(path.join(root, '.kilocode')) || exists(paths.kiloRules);
  const kiloCode = kiloProject || homeHarnesses['kilo-code'] === true;
  const zed = zedProject || exists(path.join(root, '.zed')) || homeHarnesses.zed === true;
  const continueDev = continueProject || exists(path.join(root, '.continue')) || homeHarnesses.continue === true;
  // Claude Code is detected from the project (CLAUDE.md, .claude/settings.json) or, for a repo
  // that has neither yet, from the user's installation: ~/.claude/, ~/.claude.json or `claude`
  // on PATH. Either way the project gets .claude/settings.json.
  const claudeCodeProject = exists(paths.claudeSettings) || exists(paths.claudeMd);
  const claudeCodeSource = claudeCodeProject ? 'project'
    : exists(path.join(home, '.claude')) || exists(path.join(home, '.claude.json')) ? 'home'
    : executableOnPath('claude', env) ? 'path'
    : null;

  return {
    root,
    home,
    rootIsHome,
    platform: effectivePlatform,
    windowsNodePath,
    paths,
    node: exists(paths.packageJson),
    python: exists(paths.pyproject) || exists(paths.requirements) || exists(paths.setupPy),
    claudeCode: Boolean(claudeCodeSource),
    claudeCodeProject,
    claudeCodeSource,
    cursorProject,
    cursor: cursorProject || homeHarnesses.cursor === true,
    clineProject,
    cline: clineProject || homeHarnesses.cline === true,
    windsurfProject,
    windsurf: windsurfProject || homeHarnesses.windsurf === true,
    gemini: detectGeminiCli(root, env),
    antigravity,
    antigravityCli,
    antigravityIde,
    grok: exists(path.join(home, '.grok')) || exists(path.join(root, '.grok')),
    // True only when native Windows hooks cannot be written safely (e.g. unsafe node.exe path).
    grokHooksSkipped: windowsHooksUnavailable,
    windowsHooksSkipped: windowsHooksUnavailable,
    codexProject,
    codex: codexProject || codexHooksCarryMarrow(paths.codexHooks) || homeHarnesses.codex === true || (!antigravity && agentsMdHasOwnerContent(paths.agentsMd)),
    hermes: homeHarnesses.hermes === true,
    hermesHomeExists: exists(paths.hermesHome),
    hermesConfig: exists(paths.hermesConfig),
    mcpConfig: exists(paths.mcpJson) || exists(paths.cursorMcp) || exists(paths.claudeSettings)
      || (antigravityCli && exists(paths.antigravityMcp)) || (antigravityIde && exists(paths.antigravityIdeMcp))
      || exists(paths.vscodeMcp) || exists(paths.rooMcp) || exists(paths.kiloMcp)
      || (pi && exists(paths.piMcp)) || (opencode && exists(paths.opencodeJson))
      || (zed && exists(paths.zedSettings)) || (continueDev && exists(paths.continueMcp)),
    openclawProject: Boolean(openclawProjectJson),
    openclaw: Boolean(openclawProjectJson) || homeHarnesses.openclaw === true,
    piProject,
    pi,
    vscode,
    opencodeProject,
    opencode,
    rooProject,
    rooCode,
    kiloProject,
    kiloCode,
    zedProject,
    zed,
    continueProject,
    continueDev,
  };
}

const MARROW_MANAGED_ROOT_FILES = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  '.mcp.json',
  path.join('.claude', 'settings.json'),
  path.join('.codex', 'hooks.json'),
  path.join('.cursor', 'hooks.json'),
  path.join('.cursor', 'mcp.json'),
  path.join('.cursor', 'rules', 'marrow.mdc'),
  path.join('.windsurf', 'hooks.json'),
  path.join('.gemini', 'settings.json'),
  path.join('.gemini', 'config', 'hooks.json'),
  path.join('.gemini', 'config', 'mcp_config.json'),
  path.join('.gemini', 'antigravity', 'mcp_config.json'),
  path.join('.agents', 'hooks.json'),
  path.join('.clinerules', 'hooks', 'PreToolUse'),
  path.join('.clinerules', 'hooks', 'PostToolUse'),
  path.join('.clinerules', 'hooks', 'TaskCancel'),
  path.join('.clinerules', 'hooks', 'PreToolUse.ps1'),
  path.join('.clinerules', 'hooks', 'PostToolUse.ps1'),
  path.join('.clinerules', 'hooks', 'TaskCancel.ps1'),
  'openclaw.json',
  path.join('.pi', 'mcp.json'),
  path.join('.vscode', 'mcp.json'),
  path.join('.github', 'copilot-instructions.md'),
  'opencode.json',
  path.join('.roo', 'mcp.json'),
  '.roorules',
  path.join('.kilocode', 'mcp.json'),
  '.kilocoderules',
  path.join('.zed', 'settings.json'),
  path.join('.continue', 'mcpServers', 'marrow.yaml'),
  path.join('.marrow', 'passive-runtime.mjs'),
]);
const MARROW_MANAGED_TEXT_RE = /@getmarrow\/mcp|marrow-mcp|<!-- marrow:passive-start -->/;

function marrowManagedRootFiles(root) {
  return MARROW_MANAGED_ROOT_FILES.filter((relative) => {
    try {
      const filePath = path.join(path.resolve(root), relative);
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return false;
      return relative === path.join('.marrow', 'passive-runtime.mjs')
        || MARROW_MANAGED_TEXT_RE.test(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return false;
    }
  });
}

function shellArgument(value) {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

function assertUpdateTargetsManagedRoot(detection) {
  const root = path.resolve(detection.root);
  const home = path.resolve(detection.home);
  if (root === home || marrowManagedRootFiles(root).length > 0) return;
  if (marrowManagedRootFiles(home).length === 0) return;
  throw new Error([
    `Refusing to update ${root}: it has no Marrow-managed files, and update never creates new Marrow project files in an unmanaged directory.`,
    `Marrow-managed configuration was found at ${home}. To update it, run: ${INSTALLER_UPDATE_COMMAND} --cwd ${shellArgument(home)}`,
    `To install Marrow into ${root} deliberately, run the install command from that directory instead: npx -y @getmarrow/install@latest`,
  ].join('\n'));
}

function existingUserWideInstall(root) {
  if (marrowManagedRootFiles(root).length > 0) return true;
  try {
    const grokHooks = path.join(path.resolve(root), '.grok', 'hooks', 'marrow.json');
    const stat = fs.lstatSync(grokHooks);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2 * 1024 * 1024
      && MARROW_MANAGED_TEXT_RE.test(fs.readFileSync(grokHooks, 'utf8'));
  } catch {
    return false;
  }
}

// A home-folder root is a user-wide install (hooks for every project): it needs --global, --cwd <home> or a typed yes.
// Updating an existing user-wide installation from `~` proceeds directly without re-prompting.
async function confirmUserWide(options, { input = process.stdin, output = process.stdout, timeoutMs = 60_000 } = {}) {
  const env = { HOME: options.home };
  const root = projectRoot(options.cwd, env);
  if (options.global || options.cwdFlag || !homeFolders(env).includes(realFolder(root))) return true;
  if (options.update === true && options.updateOnly !== false && existingUserWideInstall(root)) return true;
  const scope = printable(`Root: ${root} (user-wide: it writes ${path.join(root, '.claude', 'settings.json')} and ${path.join(root, '.mcp.json')}, which apply to every project)`);
  if (input.isTTY !== true || output.isTTY !== true) {
    output.write(`${scope}\nNot installed: a user-wide install has to be asked for, and this is not a terminal.\nTo install for your whole user account on purpose, run: npx -y @getmarrow/install@latest ${options.update ? 'update' : 'activate'} --global\nTo install into one project, run the command from that project's folder.\n`);
    return false;
  }
  const lines = require('node:readline').createInterface({ input, signal: AbortSignal.timeout(timeoutMs) });
  output.write(`${scope}\nInstall Marrow for your whole user account? [y/N] `);
  for await (const line of lines) return ['y', 'yes'].includes(line.trim().toLowerCase());
  return false;
}

// The walk no longer reaches a home-level install from a folder below it: name it and the exact command.
function homeInstallNote(root, home, command) {
  if (realFolder(root) === realFolder(home) || marrowManagedRootFiles(root).length > 0 || marrowManagedRootFiles(home).length === 0) return {};
  return { home_install: `${printable(`Marrow is installed for your user account at ${home}. To use that install, run: ${command} --cwd ${shellArgument(home)}`)}\n` };
}

function findLikelyEnvFiles(detection, env = process.env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const candidates = [
    path.join(detection.root, '.env'),
    path.join(detection.root, '.env.local'),
    path.join(detection.root, '.marrow', 'env'),
    path.join(detection.root, '.marrow', 'env.local'),
    path.join(home, '.marrow', 'env'),
  ];
  return candidates.filter((filePath) => {
    if (!exists(filePath)) return false;
    const raw = safeRead(filePath);
    return /\bMARROW_API_KEY\s*=/.test(raw) || /\bMARROW_KEY(_[A-Z0-9]+)?\s*=/.test(raw);
  });
}

function passiveInstructions(options = {}) {
  const hostApprovals = options.hostApprovals === true;
  const approvals = hostApprovals
    ? '\n- Approvals: use the host prompt or typed reply; if unattended, wait quietly without running and tell the user. Never ask for a dashboard login or self-approve.'
    : '';
  return `${MARROW_BLOCK_START}
## Marrow Passive Agent Memory

- Setup: \`npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp setup\` (leave \`MARROW_TOOL_PROFILE\` unset). Restart the host after install/update, then run \`npx @getmarrow/install@latest doctor --self-test\` before claiming live.
- Hooks: Claude (\`.claude/settings.json\`), Codex (\`.codex/hooks.json\`), Cursor (\`.cursor/hooks.json\`), Cline (\`.clinerules/hooks/\`), Windsurf (\`.windsurf/hooks.json\`), Gemini (\`.gemini/settings.json\`), Grok (\`~/.grok/hooks/marrow.json\`), Antigravity CLI (\`~/.gemini/config/hooks.json\`, \`~/.gemini/config/mcp_config.json\`).
- Quiet & honest: keep passive token/model usage proof enabled; empty savings stay zero until observed—never invent savings. Stay quiet on routine low-risk work; surface the trace receipt on block, warn, or review.${approvals}
- Closeout: close open work with \`marrow_commit\` or session-end auto-commit, check \`marrow_agent_status\`, and report \`client_update\`. Env: \`MARROW_API_KEY\`.
${MARROW_BLOCK_END}`;
}

function passiveRuntimeSource(options = {}) {
  const installedAgentId = String(options.agentId || '').trim();
  const installedBaseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  return `const apiKey = process.env.MARROW_API_KEY;
const installedAgentId = ${JSON.stringify(installedAgentId)};
const installedBaseUrl = ${JSON.stringify(installedBaseUrl)};
if (apiKey && !globalThis.__MARROW_PASSIVE_RUNTIME__) {
  try {
    const { MarrowClient } = await import('@getmarrow/sdk');
    const marrow = new MarrowClient(apiKey, {
      baseUrl: installedBaseUrl,
      agentId: process.env.MARROW_FLEET_AGENT_ID || process.env.MARROW_AGENT_ID || installedAgentId || undefined,
      sessionId: process.env.MARROW_SESSION_ID,
      mode: process.env.MARROW_ENFORCEMENT_MODE || 'auto',
    });

    const runtime = marrow.createPassiveRuntime({
      includeValueReport: process.env.MARROW_PASSIVE_VALUE_REPORT !== 'false',
      valueReportPeriod: process.env.MARROW_VALUE_REPORT_PERIOD || '7d',
      useAgentRuntime: process.env.MARROW_AGENT_RUNTIME !== 'false',
      useWorkflowGate: process.env.MARROW_WORKFLOW_GATE !== 'false',
      requireOutcomeClosure: process.env.MARROW_REQUIRE_OUTCOME_CLOSURE !== 'false',
      captureModelUsage: process.env.MARROW_PASSIVE_TOKEN_USAGE !== 'false',
    });

    runtime.install();
    globalThis.__MARROW_PASSIVE_RUNTIME__ = runtime;
  } catch {
    console.warn('[Marrow] passive runtime skipped: install @getmarrow/sdk or verify SDK initialization. Run npm install @getmarrow/sdk, then rerun npx @getmarrow/install --repair.');
  }
}
`;
}

function envExample(options = {}) {
  const agentId = String(options.agentId || '').trim();
  const client = String(options.client || 'custom').trim() || 'custom';
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const agentLine = agentId
    ? `MARROW_FLEET_AGENT_ID=${JSON.stringify(agentId)}`
    : '# MARROW_FLEET_AGENT_ID is optional. Unset, Marrow uses the key\'s bound agent or the plan seat.';
  return `MARROW_API_KEY=mrw_live_replace_me
MARROW_BASE_URL=${JSON.stringify(baseUrl)}
${agentLine}
MARROW_CLIENT=${JSON.stringify(client)}
# MARROW_TOOL_PROFILE is intentionally unset: ordinary setup uses primary. Set core or full only as an explicit opt-in.
MARROW_ENFORCEMENT_MODE=auto
MARROW_PASSIVE_BRIEF=auto
MARROW_PASSIVE_VALUE_REPORT=true
MARROW_AGENT_RUNTIME=true
MARROW_WORKFLOW_GATE=true
MARROW_REQUIRE_OUTCOME_CLOSURE=true
MARROW_PASSIVE_TOKEN_USAGE=true
`;
}

// Hook files are read with Marrow's hook commands in their canonical (npx) form, whether they
// start through npx or the local runtime, so every check and merge sees one spelling; writes
// switch them to the local runtime again when it is verified.
function parseJsonObject(filePath) {
  const text = safeRead(filePath);
  if (!text.trim()) return {};
  const parsed = parseUserJson(text, filePath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return mapHookCommands(parsed, delocalizeHookCommand);
}

function canonicalJsonValue(value) {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJsonValue(value[key])]));
}

function sameJsonDocument(left, right) {
  try {
    return JSON.stringify(canonicalJsonValue(JSON.parse(left.trim())))
      === JSON.stringify(canonicalJsonValue(JSON.parse(right.trim())));
  } catch {
    return false;
  }
}

// JSON.parse keeps the last duplicate key, so equal documents keep their bytes only when the
// raw text also pins the same MCP versions; otherwise a stale earlier duplicate is never repaired.
function equivalentManagedJson(before, after) {
  const pinnedVersions = (text) => [...new Set(mcpVersionsInText(text))].sort().join(',');
  return sameJsonDocument(before, after) && pinnedVersions(before) === pinnedVersions(after);
}

function upsertBlock(content, block) {
  if (content.includes(MARROW_BLOCK_START) && content.includes(MARROW_BLOCK_END)) {
    const start = content.indexOf(MARROW_BLOCK_START);
    const end = content.indexOf(MARROW_BLOCK_END) + MARROW_BLOCK_END.length;
    return `${content.slice(0, start)}${block}${content.slice(end)}`;
  }
  const separator = content && !content.endsWith('\n') ? '\n\n' : content ? '\n' : '';
  return `${content}${separator}${block}\n`;
}

function exactHookConfigured(settings, eventName, command, matcher) {
  const entries = settings?.hooks?.[eventName];
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if (matcher != null && entry.matcher !== matcher) return false;
    if (!Array.isArray(entry.hooks)) return false;
    return entry.hooks.some((hook) => (
      hook
      && typeof hook === 'object'
      && !Array.isArray(hook)
      && hook.type === 'command'
      && typeof hook.command === 'string'
      && hook.command.trim() === command
    ));
  });
}

function exactHookDescriptors(settings, eventName, command, matcher) {
  const entries = settings?.hooks?.[eventName];
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    if (matcher != null && entry.matcher !== matcher) return [];
    if (!Array.isArray(entry.hooks)) return [];
    return entry.hooks.flatMap((hook) => {
      if (!hook || typeof hook !== 'object' || Array.isArray(hook)
        || hook.type !== 'command' || typeof hook.command !== 'string'
        || hook.command.trim() !== command) return [];
      return [{
        matcher: typeof entry.matcher === 'string' ? entry.matcher : null,
        command,
        timeout: typeof hook.timeout === 'number' && Number.isFinite(hook.timeout)
          ? hook.timeout
          : null,
      }];
    });
  });
}

function marrowHookSubcommand(command) {
  if (typeof command !== 'string') return null;
  const match = command.trim().match(
    /^npx\s+(?:-y\s+)?(?:--package=@getmarrow\/mcp(?:@[^\s]+)?\s+marrow-mcp|@getmarrow\/mcp(?:@[^\s]+)?)\s+(?:(?:antigravity|claude|cline|codex|cursor|gemini|grok|windsurf)-)?(context-hook|pre-action-hook|hook|session-hook|permission-request-hook)$/,
  );
  return match?.[1] || null;
}

// Which existing Marrow handler keeps its owner options (such as a timeout) when entries are
// merged: the exact canonical entry, then a pinned entry with the same matcher (an earlier
// version or entrypoint spelling of the canonical one), then the first Marrow handler.
function marrowHandlerRank(hook, command, exactMatcher) {
  if (hook.command === command && exactMatcher) return 3;
  if (exactMatcher && /^npx\s+-y\s+--package=@getmarrow\/mcp@[^\s]+\s+marrow-mcp\s+/.test(String(hook.command || '').trim())) return 2;
  return 1;
}

function reconcileMarrowCommandHook(settings, eventName, subcommand, command, matcher, handlerOptions = {}) {
  const original = Array.isArray(settings?.hooks?.[eventName]) ? settings.hooks[eventName] : [];
  let preferredHandler = null;
  let preferredRank = 0;
  const retained = [];
  for (const entry of original) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.hooks)) {
      retained.push(entry);
      continue;
    }
    const remaining = [];
    for (const hook of entry.hooks) {
      const detected = hook && typeof hook === 'object' && !Array.isArray(hook)
        && hook.type === 'command' ? marrowHookSubcommand(hook.command) : null;
      if (detected) {
        const exactMatcher = matcher == null ? entry.matcher === undefined : entry.matcher === matcher;
        const rank = detected === subcommand ? marrowHandlerRank(hook, command, exactMatcher) : 0;
        if (rank > preferredRank) {
          preferredHandler = hook;
          preferredRank = rank;
        }
        continue;
      }
      remaining.push(hook);
    }
    if (remaining.length > 0) retained.push({ ...entry, hooks: remaining });
  }
  const canonical = { hooks: [{ ...(preferredHandler || {}), ...handlerOptions, type: 'command', command }] };
  if (matcher != null) canonical.matcher = matcher;
  retained.push(canonical);
  return retained;
}

function marrowHookDescriptors(settings, eventName, subcommand) {
  const entries = settings?.hooks?.[eventName];
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.hooks)) return [];
    return entry.hooks.flatMap((hook) => {
      if (!hook || typeof hook !== 'object' || Array.isArray(hook)
        || hook.type !== 'command') return [];
      const detected = marrowHookSubcommand(hook.command);
      if (!detected || (subcommand && detected !== subcommand)) return [];
      return [{
        matcher: typeof entry.matcher === 'string' ? entry.matcher : null,
        command: hook.command.trim(),
        timeout: typeof hook.timeout === 'number' && Number.isFinite(hook.timeout) ? hook.timeout : null,
      }];
    });
  });
}

function safeJsonObject(filePath) {
  try {
    return parseJsonObject(filePath);
  } catch {
    return {};
  }
}

// The host-approval hooks Claude Code needs besides the core five (see upsertClaudeHooks).
function claudeHostApprovalHooksConfigured(settings, targetCommand = (command) => command) {
  return {
    permission_request: exactHookConfigured(settings, 'PermissionRequest', targetCommand(MCP_PERMISSION_REQUEST_HOOK_COMMAND), NATIVE_HOOK_MATCHER),
    post_tool_batch: exactHookConfigured(settings, 'PostToolBatch', targetCommand(MCP_ACTION_RESULT_HOOK_COMMAND)),
  };
}

// Doctor, INS-6: how many of the Claude Code hook entries this installer writes are in a settings file
// (the user-level one), as counts. A command that differs from the current one only in the pinned MCP
// version is "other version": the hook is there, written by another pin. Anything else that differs is missing.
// Read-only: it changes no plan and prints no command.
const MCP_PIN_IN_COMMAND = /@getmarrow\/mcp@\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?/g;
function pinNeutral(command) { return String(command).replace(MCP_PIN_IN_COMMAND, '@getmarrow/mcp@*'); }
function pinNeutralSettings(settings) {
  const hooks = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings.hooks : null;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return {};
  const neutralHook = (hook) => (hook && typeof hook === 'object' && !Array.isArray(hook) && typeof hook.command === 'string' ? { ...hook, command: pinNeutral(hook.command.trim()) } : hook);
  const neutralEntry = (entry) => (entry && typeof entry === 'object' && !Array.isArray(entry) && Array.isArray(entry.hooks) ? { ...entry, hooks: entry.hooks.map(neutralHook) } : entry);
  return { hooks: Object.fromEntries(Object.entries(hooks).map(([event, entries]) => [event, Array.isArray(entries) ? entries.map(neutralEntry) : entries])) };
}
function claudeHookCounts(settings) {
  const specs = [
    ['UserPromptSubmit', MCP_CONTEXT_HOOK_COMMAND, undefined],
    ['PreToolUse', MCP_PRE_ACTION_HOOK_COMMAND, NATIVE_HOOK_MATCHER],
    ['PostToolUse', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER],
    ['PostToolUseFailure', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER],
    ['Stop', MCP_SESSION_END_HOOK_COMMAND, undefined],
    ...(hostApprovalHooksSupported() ? [
      ['PermissionRequest', MCP_PERMISSION_REQUEST_HOOK_COMMAND, NATIVE_HOOK_MATCHER],
      ['PostToolBatch', MCP_ACTION_RESULT_HOOK_COMMAND, undefined],
    ] : []),
  ];
  const neutral = pinNeutralSettings(settings);
  const counts = { expected: specs.length, current: 0, other_version: 0, missing: 0 };
  for (const [event, command, matcher] of specs) {
    if (exactHookConfigured(settings, event, command, matcher)) counts.current += 1;
    else if (exactHookConfigured(neutral, event, pinNeutral(command), matcher)) counts.other_version += 1;
    else counts.missing += 1;
  }
  return counts;
}

function claudeNativeHookFingerprint(settings, options = {}) {
  const hostApprovals = options.hostApprovals ?? hostApprovalHooksSupported();
  const contract = {
    schema: 'marrow-claude-native-hooks.v3',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: NATIVE_EXPECTED_HOOKS,
    ...(hostApprovals ? {
      host_approvals: {
        configured: claudeHostApprovalHooksConfigured(settings),
        descriptors: {
          permission_request: exactHookDescriptors(settings, 'PermissionRequest', MCP_PERMISSION_REQUEST_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
          post_tool_batch: exactHookDescriptors(settings, 'PostToolBatch', MCP_ACTION_RESULT_HOOK_COMMAND),
        },
        active_marrow_handlers: {
          permission_request: marrowHookDescriptors(settings, 'PermissionRequest'),
          post_tool_batch: marrowHookDescriptors(settings, 'PostToolBatch'),
        },
      },
    } : {}),
    configured: {
      prompt: exactHookConfigured(settings, 'UserPromptSubmit', MCP_CONTEXT_HOOK_COMMAND),
      pre_action: exactHookConfigured(settings, 'PreToolUse', MCP_PRE_ACTION_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
      action_result_success: exactHookConfigured(settings, 'PostToolUse', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
      action_result_failure: exactHookConfigured(settings, 'PostToolUseFailure', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
      session_end: exactHookConfigured(settings, 'Stop', MCP_SESSION_END_HOOK_COMMAND),
    },
    descriptors: {
      prompt: exactHookDescriptors(settings, 'UserPromptSubmit', MCP_CONTEXT_HOOK_COMMAND),
      pre_action: exactHookDescriptors(settings, 'PreToolUse', MCP_PRE_ACTION_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
      action_result_success: exactHookDescriptors(settings, 'PostToolUse', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
      action_result_failure: exactHookDescriptors(settings, 'PostToolUseFailure', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER),
      session_end: exactHookDescriptors(settings, 'Stop', MCP_SESSION_END_HOOK_COMMAND),
    },
    active_marrow_handlers: {
      prompt: marrowHookDescriptors(settings, 'UserPromptSubmit'),
      pre_action: marrowHookDescriptors(settings, 'PreToolUse'),
      action_result_success: marrowHookDescriptors(settings, 'PostToolUse'),
      action_result_failure: marrowHookDescriptors(settings, 'PostToolUseFailure'),
      session_end: marrowHookDescriptors(settings, 'Stop'),
    },
  };
  return crypto.createHash('sha256').update(JSON.stringify(contract)).digest('hex');
}

function upsertClaudeHooks(settingsPath, options = {}) {
  const settings = parseJsonObject(settingsPath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? settings.hooks
    : {};
  const postToolUse = reconcileMarrowCommandHook(
    settings, 'PostToolUse', 'hook', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER,
  );
  const postToolUseFailure = reconcileMarrowCommandHook(
    settings, 'PostToolUseFailure', 'hook', MCP_ACTION_RESULT_HOOK_COMMAND, NATIVE_HOOK_MATCHER,
  );
  const preToolUse = reconcileMarrowCommandHook(
    settings, 'PreToolUse', 'pre-action-hook', MCP_PRE_ACTION_HOOK_COMMAND, NATIVE_HOOK_MATCHER,
  );
  const userPromptSubmit = reconcileMarrowCommandHook(
    settings, 'UserPromptSubmit', 'context-hook', MCP_CONTEXT_HOOK_COMMAND,
  );
  const stop = reconcileMarrowCommandHook(
    settings, 'Stop', 'session-hook', MCP_SESSION_END_HOOK_COMMAND,
  );

  settings.hooks = {
    ...hooks,
    PreToolUse: preToolUse,
    PostToolUse: postToolUse,
    PostToolUseFailure: postToolUseFailure,
    UserPromptSubmit: userPromptSubmit,
    Stop: stop,
  };
  if (options.hostApprovals) {
    // Both async, exactly as `marrow-mcp setup` writes them: the marker never delays or answers
    // the dialog, and PostToolBatch settles a declined dialog in the background.
    settings.hooks.PermissionRequest = reconcileMarrowCommandHook(
      settings, 'PermissionRequest', 'permission-request-hook', MCP_PERMISSION_REQUEST_HOOK_COMMAND, NATIVE_HOOK_MATCHER,
      { async: true },
    );
    settings.hooks.PostToolBatch = reconcileMarrowCommandHook(
      settings, 'PostToolBatch', 'hook', MCP_ACTION_RESULT_HOOK_COMMAND, undefined,
      { async: true },
    );
  }

  return JSON.stringify(settings, null, 2) + '\n';
}

// Whether this project's hook file holds a Marrow pre-action hook the installer writes (any version).
function installerHooksPresent(detection, host) {
  const file = host === 'codex' ? detection.paths.codexHooks : detection.paths.claudeSettings;
  return marrowHookDescriptors(safeJsonObject(file), 'PreToolUse', 'pre-action-hook').length > 0;
}

function codexNativeHookFingerprint(settings) {
  const contract = {
    schema: 'marrow-codex-native-hooks.v1',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: NATIVE_EXPECTED_HOOKS,
    configured: {
      prompt: exactHookConfigured(settings, 'UserPromptSubmit', CODEX_CONTEXT_HOOK_COMMAND),
      pre_action: exactHookConfigured(settings, 'PreToolUse', CODEX_PRE_ACTION_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER),
      action_result: exactHookConfigured(settings, 'PostToolUse', CODEX_ACTION_RESULT_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER),
      session_end: exactHookConfigured(settings, 'SessionEnd', CODEX_SESSION_END_HOOK_COMMAND),
    },
    descriptors: {
      prompt: exactHookDescriptors(settings, 'UserPromptSubmit', CODEX_CONTEXT_HOOK_COMMAND),
      pre_action: exactHookDescriptors(settings, 'PreToolUse', CODEX_PRE_ACTION_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER),
      action_result: exactHookDescriptors(settings, 'PostToolUse', CODEX_ACTION_RESULT_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER),
      session_end: exactHookDescriptors(settings, 'SessionEnd', CODEX_SESSION_END_HOOK_COMMAND),
    },
    active_marrow_handlers: {
      prompt: marrowHookDescriptors(settings, 'UserPromptSubmit'),
      pre_action: marrowHookDescriptors(settings, 'PreToolUse'),
      action_result: marrowHookDescriptors(settings, 'PostToolUse'),
      session_end: marrowHookDescriptors(settings, 'SessionEnd'),
    },
  };
  return crypto.createHash('sha256').update(JSON.stringify(contract)).digest('hex');
}

function upsertCodexHooks(hooksPath) {
  const settings = parseJsonObject(hooksPath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? settings.hooks
    : {};
  settings.hooks = {
    ...hooks,
    UserPromptSubmit: reconcileMarrowCommandHook(
      settings, 'UserPromptSubmit', 'context-hook', CODEX_CONTEXT_HOOK_COMMAND, undefined,
      { timeout: CODEX_HOOK_TIMEOUT_SECONDS },
    ),
    PreToolUse: reconcileMarrowCommandHook(
      settings, 'PreToolUse', 'pre-action-hook', CODEX_PRE_ACTION_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER,
      { timeout: CODEX_HOOK_TIMEOUT_SECONDS, async: false },
    ),
    PostToolUse: reconcileMarrowCommandHook(
      settings, 'PostToolUse', 'hook', CODEX_ACTION_RESULT_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER,
      { timeout: CODEX_HOOK_TIMEOUT_SECONDS },
    ),
    SessionEnd: reconcileMarrowCommandHook(
      settings, 'SessionEnd', 'session-hook', CODEX_SESSION_END_HOOK_COMMAND, undefined,
      { timeout: CODEX_SESSION_TIMEOUT_SECONDS },
    ),
  };
  return JSON.stringify(settings, null, 2) + '\n';
}

// A Marrow Cursor entry: the npx entrypoint, or the node guard that names it as JSON items.
function cursorMarrowHookSubcommand(command) {
  const direct = marrowHookSubcommand(command);
  if (direct) return direct;
  if (typeof command !== 'string') return null;
  const guarded = command.match(/@getmarrow\/mcp@[^\s"',]+["'],["']marrow-mcp["'],["']cursor-(pre-action-hook|context-hook|hook|session-hook)["']/);
  return guarded?.[1] || null;
}

function reconcileCursorHook(settings, eventName, subcommand, canonical) {
  const original = Array.isArray(settings?.hooks?.[eventName]) ? settings.hooks[eventName] : [];
  const retained = original.filter((entry) => !(
    entry && typeof entry === 'object' && !Array.isArray(entry)
    && cursorMarrowHookSubcommand(entry.command)
  ));
  return [...retained, canonical];
}

function exactCursorHookConfigured(settings, eventName, command, matcher, required = {}) {
  const entries = settings?.hooks?.[eventName];
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
    && entry.command === command
    && (matcher === undefined ? entry.matcher === undefined : entry.matcher === matcher)
    && Object.entries(required).every(([key, value]) => entry[key] === value));
}

function cursorHookDescriptors(settings, eventName) {
  const entries = settings?.hooks?.[eventName];
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !cursorMarrowHookSubcommand(entry.command)) return [];
    return [{
      matcher: typeof entry.matcher === 'string' ? entry.matcher : null,
      command: String(entry.command).trim(),
      timeout: typeof entry.timeout === 'number' && Number.isFinite(entry.timeout) ? entry.timeout : null,
      failClosed: entry.failClosed === true,
      async: entry.async === false ? false : null,
    }];
  });
}

// The Cursor hooks that host approvals add (see upsertCursorHooks), as configured checks.
function cursorHostApprovalHooksConfigured(settings, targetCommand = (command) => command) {
  const pre = targetCommand(CURSOR_PRE_ACTION_HOOK_COMMAND);
  const post = targetCommand(CURSOR_ACTION_RESULT_HOOK_COMMAND);
  const gate = { timeout: CURSOR_GATE_HOOK_TIMEOUT_SECONDS, failClosed: true, async: false };
  return {
    pre_tool_use: exactCursorHookConfigured(settings, 'preToolUse', pre, CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER, gate),
    beforeShellExecution: exactCursorHookConfigured(settings, 'beforeShellExecution', pre, undefined, gate),
    beforeMCPExecution: exactCursorHookConfigured(settings, 'beforeMCPExecution', targetCommand(CURSOR_MCP_PRE_ACTION_GUARD_COMMAND), undefined, gate),
    ...Object.fromEntries(CURSOR_EXECUTION_POST_EVENTS.map((event) => [event, exactCursorHookConfigured(settings, event, post, undefined, {
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    })])),
    sessionStart: exactCursorHookConfigured(settings, 'sessionStart', targetCommand(CURSOR_SESSION_END_HOOK_COMMAND), undefined, {
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    }),
    beforeSubmitPrompt: exactCursorHookConfigured(settings, 'beforeSubmitPrompt', targetCommand(CURSOR_CONTEXT_HOOK_COMMAND), undefined, {
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    }),
  };
}

function cursorNativeHookFingerprint(settings, options = {}) {
  const hostApprovals = options.hostApprovals ?? hostApprovalHooksSupported();
  const contract = {
    schema: 'marrow-cursor-native-hooks.v1',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: ['pre_action', 'action_result', 'outcome_closure'],
    ...(hostApprovals ? {
      host_approvals: {
        configured: cursorHostApprovalHooksConfigured(settings),
        descriptors: Object.fromEntries([...CURSOR_EXECUTION_PRE_EVENTS, ...CURSOR_EXECUTION_POST_EVENTS, 'sessionStart', 'beforeSubmitPrompt']
          .map((event) => [event, cursorHookDescriptors(settings, event)])),
      },
    } : {}),
    configured: {
      pre_action: exactCursorHookConfigured(settings, 'preToolUse', CURSOR_PRE_ACTION_HOOK_COMMAND, hostApprovals ? CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER : CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: hostApprovals ? CURSOR_GATE_HOOK_TIMEOUT_SECONDS : CODEX_HOOK_TIMEOUT_SECONDS,
        failClosed: true,
        async: false,
      }),
      action_result_success: exactCursorHookConfigured(settings, 'postToolUse', CURSOR_ACTION_RESULT_HOOK_COMMAND, CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: CODEX_HOOK_TIMEOUT_SECONDS,
      }),
      action_result_failure: exactCursorHookConfigured(settings, 'postToolUseFailure', CURSOR_ACTION_RESULT_HOOK_COMMAND, CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: CODEX_HOOK_TIMEOUT_SECONDS,
      }),
      outcome_closure: exactCursorHookConfigured(settings, 'stop', CURSOR_SESSION_END_HOOK_COMMAND, undefined, {
        timeout: CODEX_SESSION_TIMEOUT_SECONDS,
      }),
    },
    descriptors: {
      pre_action: cursorHookDescriptors(settings, 'preToolUse'),
      action_result_success: cursorHookDescriptors(settings, 'postToolUse'),
      action_result_failure: cursorHookDescriptors(settings, 'postToolUseFailure'),
      outcome_closure: cursorHookDescriptors(settings, 'stop'),
    },
  };
  return crypto.createHash('sha256').update(JSON.stringify(contract)).digest('hex');
}

function upsertCursorHooks(hooksPath, options = {}) {
  const settings = parseJsonObject(hooksPath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? settings.hooks
    : {};
  settings.version = 1;
  const hostApprovals = options.hostApprovals === true;
  settings.hooks = {
    ...hooks,
    preToolUse: reconcileCursorHook(settings, 'preToolUse', 'pre-action-hook', {
      command: CURSOR_PRE_ACTION_HOOK_COMMAND,
      matcher: hostApprovals ? CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER : CURSOR_NATIVE_HOOK_MATCHER,
      timeout: hostApprovals ? CURSOR_GATE_HOOK_TIMEOUT_SECONDS : CODEX_HOOK_TIMEOUT_SECONDS,
      failClosed: true,
      async: false,
    }),
    postToolUse: reconcileCursorHook(settings, 'postToolUse', 'hook', {
      command: CURSOR_ACTION_RESULT_HOOK_COMMAND,
      matcher: CURSOR_NATIVE_HOOK_MATCHER,
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    }),
    postToolUseFailure: reconcileCursorHook(settings, 'postToolUseFailure', 'hook', {
      command: CURSOR_ACTION_RESULT_HOOK_COMMAND,
      matcher: CURSOR_NATIVE_HOOK_MATCHER,
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    }),
    stop: reconcileCursorHook(settings, 'stop', 'session-hook', {
      command: CURSOR_SESSION_END_HOOK_COMMAND,
      timeout: CODEX_SESSION_TIMEOUT_SECONDS,
    }),
  };
  if (hostApprovals) {
    // Cursor enforces "ask" only here. failClosed: a crash or timeout blocks the call instead
    // of letting it through (Cursor fails open by default).
    for (const eventName of CURSOR_EXECUTION_PRE_EVENTS) {
      settings.hooks[eventName] = reconcileCursorHook(settings, eventName, 'pre-action-hook', {
        command: eventName === 'beforeMCPExecution' ? CURSOR_MCP_PRE_ACTION_GUARD_COMMAND : CURSOR_PRE_ACTION_HOOK_COMMAND,
        timeout: CURSOR_GATE_HOOK_TIMEOUT_SECONDS,
        failClosed: true,
        async: false,
      });
    }
    for (const eventName of CURSOR_EXECUTION_POST_EVENTS) {
      settings.hooks[eventName] = reconcileCursorHook(settings, eventName, 'hook', {
        command: CURSOR_ACTION_RESULT_HOOK_COMMAND,
        timeout: CODEX_HOOK_TIMEOUT_SECONDS,
      });
    }
    // sessionStart tells the hooks whether the session is local and interactive (not a
    // background agent); without it Cursor holds are denied instead of asked.
    settings.hooks.sessionStart = reconcileCursorHook(settings, 'sessionStart', 'session-hook', {
      command: CURSOR_SESSION_END_HOOK_COMMAND,
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    });
    // The typed reply ("marrow approve CODE") in a local interactive session. Never failClosed:
    // a failure must not block the operator's own prompts.
    settings.hooks.beforeSubmitPrompt = reconcileCursorHook(settings, 'beforeSubmitPrompt', 'context-hook', {
      command: CURSOR_CONTEXT_HOOK_COMMAND,
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    });
  }
  return JSON.stringify(settings, null, 2) + '\n';
}

const WINDSURF_PRE_EVENTS = ['pre_write_code', 'pre_run_command', 'pre_mcp_tool_use'];
const WINDSURF_POST_EVENTS = ['post_write_code', 'post_run_command', 'post_mcp_tool_use'];

function windsurfMarrowHookEntrypoint(command) {
  if (typeof command !== 'string') return null;
  const match = command.match(/@getmarrow\/mcp(?:@[^\s]+)?\s+marrow-mcp\s+windsurf-(pre-action-hook|hook|session-hook)(?:\s|['"]|$)/);
  return match?.[1] || null;
}

function reconcileWindsurfHook(settings, eventName, command) {
  const original = Array.isArray(settings?.hooks?.[eventName]) ? settings.hooks[eventName] : [];
  const retained = original.filter((entry) => !(
    entry && typeof entry === 'object' && !Array.isArray(entry)
    && windsurfMarrowHookEntrypoint(entry.command)
  ));
  return [...retained, { command, show_output: false }];
}

function exactWindsurfHookConfigured(settings, eventName, command) {
  const entries = settings?.hooks?.[eventName];
  return Array.isArray(entries) && entries.some((entry) => (
    entry && typeof entry === 'object' && !Array.isArray(entry)
    && entry.command === command
    && entry.show_output === false
  ));
}

function windsurfNativeHookFingerprint(settings) {
  const configured = Object.fromEntries([
    ...WINDSURF_PRE_EVENTS.map((event) => [event, exactWindsurfHookConfigured(settings, event, WINDSURF_PRE_ACTION_HOOK_COMMAND)]),
    ...WINDSURF_POST_EVENTS.map((event) => [event, exactWindsurfHookConfigured(settings, event, WINDSURF_ACTION_RESULT_HOOK_COMMAND)]),
    ['post_cascade_response', exactWindsurfHookConfigured(settings, 'post_cascade_response', WINDSURF_SESSION_END_HOOK_COMMAND)],
  ]);
  return crypto.createHash('sha256').update(JSON.stringify({
    schema: 'marrow-windsurf-native-hooks.v1',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: ['pre_action', 'action_result', 'response_closeout'],
    restricted_mode_disables_hooks: true,
    configured,
  })).digest('hex');
}

function upsertWindsurfHooks(hooksPath) {
  const settings = parseJsonObject(hooksPath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? settings.hooks
    : {};
  settings.hooks = { ...hooks };
  for (const eventName of WINDSURF_PRE_EVENTS) {
    settings.hooks[eventName] = reconcileWindsurfHook(
      settings, eventName, WINDSURF_PRE_ACTION_HOOK_COMMAND,
    );
  }
  for (const eventName of WINDSURF_POST_EVENTS) {
    settings.hooks[eventName] = reconcileWindsurfHook(
      settings, eventName, WINDSURF_ACTION_RESULT_HOOK_COMMAND,
    );
  }
  settings.hooks.post_cascade_response = reconcileWindsurfHook(
    settings, 'post_cascade_response', WINDSURF_SESSION_END_HOOK_COMMAND,
  );
  return JSON.stringify(settings, null, 2) + '\n';
}

function geminiMarrowHookEntrypoint(command) {
  if (typeof command !== 'string') return null;
  const match = command.match(/@getmarrow\/mcp(?:@[^\s]+)?\s+marrow-mcp\s+gemini-(pre-action-hook|context-hook|hook|session-hook)(?:\s|['"]|$)/)
    // The node guards name the entrypoint as JSON array items.
    || command.match(/@getmarrow\/mcp@[^\s"',]+["'],["']marrow-mcp["'],["']gemini-(pre-action-hook|context-hook|hook|session-hook)["']/);
  return match?.[1] || null;
}

function reconcileGeminiHook(settings, eventName, canonical) {
  const original = Array.isArray(settings?.hooks?.[eventName]) ? settings.hooks[eventName] : [];
  const retained = [];
  for (const group of original) {
    if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.hooks)) {
      retained.push(group);
      continue;
    }
    const hooks = group.hooks.filter((handler) => !(
      handler && typeof handler === 'object' && !Array.isArray(handler)
      && (String(handler.name || '').startsWith('marrow-') || geminiMarrowHookEntrypoint(handler.command))
    ));
    if (hooks.length > 0) retained.push({ ...group, hooks });
  }
  return [...retained, canonical];
}

function exactGeminiHookConfigured(settings, eventName, name, command, matcher, timeout) {
  const groups = settings?.hooks?.[eventName];
  if (!Array.isArray(groups)) return false;
  return groups.some((group) => (
    group && typeof group === 'object' && !Array.isArray(group)
    && (matcher === undefined ? group.matcher === undefined : group.matcher === matcher)
    && Array.isArray(group.hooks)
    && group.hooks.some((handler) => (
      handler && typeof handler === 'object' && !Array.isArray(handler)
      && handler.name === name
      && handler.type === 'command'
      && handler.command === command
      && handler.timeout === timeout
    ))
  ));
}

function geminiHooksExplicitlyDisabled(settings) {
  return settings?.hooksConfig?.enabled === false;
}

// The Gemini BeforeTool command: the JSON-checking guard with host approvals, otherwise the
// earlier fixed-string wrapper.
function geminiPreActionCommand(hostApprovals) {
  return hostApprovals ? GEMINI_PRE_ACTION_GUARD_COMMAND : GEMINI_PRE_ACTION_HOOK_COMMAND;
}

function geminiNativeHookFingerprint(settings, options = {}) {
  const hostApprovals = options.hostApprovals ?? hostApprovalHooksSupported();
  return crypto.createHash('sha256').update(JSON.stringify({
    schema: 'marrow-gemini-native-hooks.v1',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: ['pre_action', 'action_result', 'turn_closeout'],
    explicitly_enabled: settings?.hooksConfig?.enabled === true,
    explicitly_disabled: geminiHooksExplicitlyDisabled(settings),
    configured: {
      pre_action: exactGeminiHookConfigured(
        settings, 'BeforeTool', 'marrow-before-tool', geminiPreActionCommand(hostApprovals),
        GEMINI_NATIVE_HOOK_MATCHER, GEMINI_HOOK_TIMEOUT_MS,
      ),
      action_result: exactGeminiHookConfigured(
        settings, 'AfterTool', 'marrow-after-tool', GEMINI_ACTION_RESULT_HOOK_COMMAND,
        GEMINI_NATIVE_HOOK_MATCHER, GEMINI_HOOK_TIMEOUT_MS,
      ),
      turn_closeout: exactGeminiHookConfigured(
        settings, 'AfterAgent', 'marrow-after-agent', GEMINI_SESSION_END_HOOK_COMMAND,
        undefined, GEMINI_CLOSEOUT_TIMEOUT_MS,
      ),
      ...(hostApprovals ? {
        typed_reply: exactGeminiHookConfigured(
          settings, 'BeforeAgent', 'marrow-before-agent', GEMINI_CONTEXT_HOOK_COMMAND,
          undefined, GEMINI_HOOK_TIMEOUT_MS,
        ),
      } : {}),
    },
    session_end_claimed: false,
  })).digest('hex');
}

function exactGrokHookConfigured(settings, eventName, command, matcher, timeout) {
  const entries = settings?.hooks?.[eventName];
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => (
    entry && typeof entry === 'object' && !Array.isArray(entry)
    && (matcher === undefined ? entry.matcher === undefined : entry.matcher === matcher)
    && Array.isArray(entry.hooks)
    && entry.hooks.some((handler) => (
      handler && typeof handler === 'object' && !Array.isArray(handler)
      && handler.type === 'command'
      && handler.command === command
      && handler.timeout === timeout
    ))
  ));
}

function grokHasDuplicateSessionEnd(settings) {
  const entries = settings?.hooks?.SessionEnd;
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => Array.isArray(entry?.hooks) && entry.hooks.some((handler) => (
    handler && typeof handler === 'object' && !Array.isArray(handler)
    && typeof handler.command === 'string'
    && /marrow-mcp\s+grok-session-hook(?:\s|['"]|$)/.test(handler.command)
  )));
}

function grokNativeHookFingerprint(settings) {
  return crypto.createHash('sha256').update(JSON.stringify({
    schema: 'marrow-grok-native-hooks.v1',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: ['pre_action', 'action_result', 'turn_closeout'],
    configured: {
      context: exactGrokHookConfigured(settings, 'UserPromptSubmit', GROK_CONTEXT_HOOK_COMMAND, undefined, 5),
      pre_action: exactGrokHookConfigured(settings, 'PreToolUse', GROK_PRE_ACTION_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 7),
      action_result_success: exactGrokHookConfigured(settings, 'PostToolUse', GROK_ACTION_RESULT_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 5),
      action_result_failure: exactGrokHookConfigured(settings, 'PostToolUseFailure', GROK_ACTION_RESULT_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 5),
      turn_closeout: exactGrokHookConfigured(settings, 'Stop', GROK_SESSION_END_HOOK_COMMAND, undefined, 3),
      duplicate_session_end: grokHasDuplicateSessionEnd(settings),
    },
  })).digest('hex');
}

function grokMarrowHookSubcommand(command) {
  const direct = marrowHookSubcommand(command);
  if (direct) return direct;
  if (typeof command !== 'string') return null;
  const guarded = command.match(
    /@getmarrow\/mcp@[^\s"',]+["'],["']marrow-mcp["'],["']grok-(pre-action-hook)["']/,
  );
  return guarded?.[1] || null;
}

function reconcileGrokHook(settings, eventName, subcommand, command, matcher, timeout) {
  const original = Array.isArray(settings?.hooks?.[eventName]) ? settings.hooks[eventName] : [];
  const retained = [];
  let preferredHandler = null;
  for (const entry of original) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.hooks)) {
      retained.push(entry);
      continue;
    }
    const remaining = [];
    for (const handler of entry.hooks) {
      const detected = handler && typeof handler === 'object' && !Array.isArray(handler)
        && handler.type === 'command' ? grokMarrowHookSubcommand(handler.command) : null;
      if (detected) {
        if (detected === subcommand && !preferredHandler) preferredHandler = handler;
        continue;
      }
      remaining.push(handler);
    }
    if (remaining.length > 0) retained.push({ ...entry, hooks: remaining });
  }
  if (!command) return retained;
  const canonical = {
    ...(matcher === undefined ? {} : { matcher }),
    hooks: [{ ...preferredHandler, type: 'command', command, timeout }],
  };
  return [...retained, canonical];
}

function upsertGrokHooks(settingsPath) {
  const settings = parseJsonObject(settingsPath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? settings.hooks
    : {};
  settings.hooks = {
    ...hooks,
    UserPromptSubmit: reconcileGrokHook(settings, 'UserPromptSubmit', 'context-hook', GROK_CONTEXT_HOOK_COMMAND, undefined, 5),
    PreToolUse: reconcileGrokHook(settings, 'PreToolUse', 'pre-action-hook', GROK_PRE_ACTION_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 7),
    PostToolUse: reconcileGrokHook(settings, 'PostToolUse', 'hook', GROK_ACTION_RESULT_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 5),
    PostToolUseFailure: reconcileGrokHook(settings, 'PostToolUseFailure', 'hook', GROK_ACTION_RESULT_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 5),
    Stop: reconcileGrokHook(settings, 'Stop', 'session-hook', GROK_SESSION_END_HOOK_COMMAND, undefined, 3),
    SessionEnd: reconcileGrokHook(settings, 'SessionEnd', 'session-hook', null, undefined, 3),
  };
  return JSON.stringify(settings, null, 2) + '\n';
}

function managedGrokHooksFile(filePath) {
  if (!exists(filePath)) return false;
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return true;
    if (stat.size > 2 * 1024 * 1024) return true;
    return /@getmarrow\/mcp@[^\s"']+[\s\S]{0,4096}marrow-mcp[\s\S]{0,512}grok-(?:context-hook|pre-action-hook|hook|session-hook)/
      .test(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return true;
  }
}

function antigravityMarrowHookSubcommand(command) {
  if (typeof command !== 'string') return null;
  const match = command.trim().match(
    /^npx\s+(?:-y\s+)?(?:--package=@getmarrow\/mcp(?:@[^\s]+)?\s+marrow-mcp|@getmarrow\/mcp(?:@[^\s]+)?)\s+antigravity-(pre-action-hook|hook|session-hook)$/,
  );
  return match?.[1] || null;
}

function exactAntigravityGroupedHookConfigured(marrowSpec, eventName, command, matcher, timeout) {
  const groups = marrowSpec?.[eventName];
  if (!Array.isArray(groups)) return false;
  return groups.some((group) => (
    group && typeof group === 'object' && !Array.isArray(group)
    && group.matcher === matcher
    && Array.isArray(group.hooks)
    && group.hooks.some((handler) => (
      handler && typeof handler === 'object' && !Array.isArray(handler)
      && handler.type === 'command'
      && typeof handler.command === 'string'
      && handler.command.trim() === command
      && handler.timeout === timeout
    ))
  ));
}

function exactAntigravityFlatHookConfigured(marrowSpec, eventName, command, timeout) {
  const entries = marrowSpec?.[eventName];
  if (!Array.isArray(entries)) return false;
  return entries.some((handler) => (
    handler && typeof handler === 'object' && !Array.isArray(handler)
    && handler.type === 'command'
    && typeof handler.command === 'string'
    && handler.command.trim() === command
    && handler.timeout === timeout
  ));
}

function antigravityHooksExplicitlyDisabled(settings) {
  return settings?.marrow?.enabled === false;
}

function antigravityNativeHookFingerprint(settings) {
  const marrow = settings?.marrow && typeof settings.marrow === 'object' && !Array.isArray(settings.marrow)
    ? settings.marrow
    : {};
  return crypto.createHash('sha256').update(JSON.stringify({
    schema: 'marrow-antigravity-native-hooks.v1',
    adapter_version: MCP_ADAPTER_VERSION,
    expected_hooks: ['pre_action', 'action_result', 'turn_closeout'],
    explicitly_disabled: antigravityHooksExplicitlyDisabled(settings),
    configured: {
      pre_action: exactAntigravityGroupedHookConfigured(marrow, 'PreToolUse', ANTIGRAVITY_PRE_ACTION_HOOK_COMMAND, '*', ANTIGRAVITY_PRE_ACTION_HOOK_TIMEOUT_SECONDS),
      action_result: exactAntigravityGroupedHookConfigured(marrow, 'PostToolUse', ANTIGRAVITY_ACTION_RESULT_HOOK_COMMAND, '*', CODEX_HOOK_TIMEOUT_SECONDS),
      turn_closeout: exactAntigravityFlatHookConfigured(marrow, 'Stop', ANTIGRAVITY_SESSION_END_HOOK_COMMAND, ANTIGRAVITY_SESSION_END_HOOK_TIMEOUT_SECONDS),
    },
  })).digest('hex');
}

function upsertAntigravityHooks(hooksPath) {
  const settings = parseJsonObject(hooksPath);
  const existingMarrow = settings.marrow && typeof settings.marrow === 'object' && !Array.isArray(settings.marrow)
    ? settings.marrow
    : {};
  settings.marrow = {
    ...existingMarrow,
    PreToolUse: [
      {
        matcher: '*',
        hooks: [{ type: 'command', command: ANTIGRAVITY_PRE_ACTION_HOOK_COMMAND, timeout: ANTIGRAVITY_PRE_ACTION_HOOK_TIMEOUT_SECONDS }],
      },
    ],
    PostToolUse: [
      {
        matcher: '*',
        hooks: [{ type: 'command', command: ANTIGRAVITY_ACTION_RESULT_HOOK_COMMAND, timeout: CODEX_HOOK_TIMEOUT_SECONDS }],
      },
    ],
    Stop: [
      { type: 'command', command: ANTIGRAVITY_SESSION_END_HOOK_COMMAND, timeout: ANTIGRAVITY_SESSION_END_HOOK_TIMEOUT_SECONDS },
    ],
  };
  return JSON.stringify(settings, null, 2) + '\n';
}

function withoutMarrowAntigravityHooks(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { settings, removed: 0, kept: 0 };
  const marrow = settings.marrow;
  if (!marrow || typeof marrow !== 'object' || Array.isArray(marrow)) {
    return { settings, removed: 0, kept: Object.keys(settings).length };
  }
  let removed = 0;
  let keptInMarrow = 0;
  const nextMarrow = {};
  for (const [key, value] of Object.entries(marrow)) {
    // Antigravity hooks.json supports PreToolUse, PostToolUse, and Stop (PostToolUse fires on both
    // success and failure). PostToolUseFailure is never written on install, but uninstall still
    // defensively removes any manually added Marrow PostToolUseFailure handler.
    if ((key === 'PreToolUse' || key === 'PostToolUse' || key === 'PostToolUseFailure') && Array.isArray(value)) {
      const retained = [];
      for (const group of value) {
        if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.hooks)) {
          retained.push(group);
          keptInMarrow += 1;
          continue;
        }
        const handlers = group.hooks.filter((handler) => !(
          handler && typeof handler === 'object' && !Array.isArray(handler)
          && antigravityMarrowHookSubcommand(handler.command)
        ));
        keptInMarrow += handlers.length;
        removed += group.hooks.length - handlers.length;
        if (handlers.length > 0) retained.push({ ...group, hooks: handlers });
      }
      if (retained.length > 0) nextMarrow[key] = retained;
    } else if (key === 'Stop' && Array.isArray(value)) {
      const retained = value.filter((handler) => !(
        handler && typeof handler === 'object' && !Array.isArray(handler)
        && antigravityMarrowHookSubcommand(handler.command)
      ));
      keptInMarrow += retained.length;
      removed += value.length - retained.length;
      if (retained.length > 0) nextMarrow[key] = retained;
    } else {
      nextMarrow[key] = value;
      if (key !== 'enabled') keptInMarrow += 1;
    }
  }
  if (removed === 0) return { settings, removed: 0, kept: Object.keys(settings).length };
  const result = { ...settings };
  if (keptInMarrow === 0) delete result.marrow;
  else result.marrow = nextMarrow;
  return { settings: result, removed, kept: Object.keys(result).length };
}

function upsertGeminiHooks(settingsPath, options = {}) {
  const settings = parseJsonObject(settingsPath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? settings.hooks
    : {};
  const hostApprovals = options.hostApprovals === true;
  settings.hooks = {
    ...hooks,
    BeforeTool: reconcileGeminiHook(settings, 'BeforeTool', {
      matcher: GEMINI_NATIVE_HOOK_MATCHER,
      hooks: [{
        name: 'marrow-before-tool',
        type: 'command',
        command: geminiPreActionCommand(hostApprovals),
        timeout: GEMINI_HOOK_TIMEOUT_MS,
      }],
    }),
    AfterTool: reconcileGeminiHook(settings, 'AfterTool', {
      matcher: GEMINI_NATIVE_HOOK_MATCHER,
      hooks: [{
        name: 'marrow-after-tool',
        type: 'command',
        command: GEMINI_ACTION_RESULT_HOOK_COMMAND,
        timeout: GEMINI_HOOK_TIMEOUT_MS,
      }],
    }),
    AfterAgent: reconcileGeminiHook(settings, 'AfterAgent', {
      hooks: [{
        name: 'marrow-after-agent',
        type: 'command',
        command: GEMINI_SESSION_END_HOOK_COMMAND,
        timeout: GEMINI_CLOSEOUT_TIMEOUT_MS,
      }],
    }),
  };
  if (hostApprovals) {
    // The typed reply in a local interactive session (`gemini`, never `gemini -p`).
    settings.hooks.BeforeAgent = reconcileGeminiHook(settings, 'BeforeAgent', {
      hooks: [{
        name: 'marrow-before-agent',
        type: 'command',
        command: GEMINI_CONTEXT_HOOK_COMMAND,
        timeout: GEMINI_HOOK_TIMEOUT_MS,
      }],
    });
  }
  return JSON.stringify(settings, null, 2) + '\n';
}

function clinePreToolUseHookSource() {
  return `#!/bin/sh
output="$(npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp cline-pre-action-hook 2>/dev/null)" || output=""
if [ -n "$output" ]; then
  validated="$(printf '%s' "$output" | NODE_OPTIONS= node -e 'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const v=JSON.parse(s);const keys=Object.keys(v).sort();const allow=v.cancel===false&&keys.length===1&&keys[0]==="cancel";const deny=v.cancel===true&&typeof v.errorMessage==="string"&&v.errorMessage.length>0&&v.errorMessage.length<=500&&keys.length===2&&keys[0]==="cancel"&&keys[1]==="errorMessage";if(!allow&&!deny)process.exit(1);process.stdout.write(JSON.stringify(v));}catch{process.exit(1);}});' 2>/dev/null)" || validated=""
  if [ -n "$validated" ]; then
    printf '%s\n' "$validated"
    exit 0
  fi
fi
printf '%s\n' '{"cancel":true,"errorMessage":"Marrow governance did not return a valid decision. Restore trusted configuration and retry."}'
exit 0
`;
}

function clineTelemetryHookSource(entrypoint) {
  return `#!/bin/sh
npx -y --package=${MCP_PACKAGE_SPEC} marrow-mcp ${entrypoint} >/dev/null 2>&1 || :
exit 0
`;
}

function clineHookContract(detection, options = {}) {
  const platform = options.platform || detection?.platform || process.platform;
  if (platform === 'win32') {
    const version = compatibleMcpTargetVersion(options.mcpTargetVersion)
      ? options.mcpTargetVersion
      : MCP_ADAPTER_VERSION;
    const cfg = runtimeConfig(version, options.mcpIntegrity ? { integrity: options.mcpIntegrity } : {});
    const digest = launcherDigest(windowsLauncherText(cfg));
    const stubSource = windowsStubSource(digest);
    const nodePath = options.windowsNodePath || detection?.windowsNodePath || resolveWindowsNodePath();
    const preContent = nodePath
      ? clineWindowsPreToolUseScript({ version, nodePath, digest, stubSource })
      : '';
    const postContent = nodePath
      ? clineWindowsTelemetryScript({ version, sub: 'cline-hook', nodePath, digest, stubSource })
      : '';
    const cancelContent = nodePath
      ? clineWindowsTelemetryScript({ version, sub: 'cline-session-hook', nodePath, digest, stubSource })
      : '';
    return [
      {
        stage: 'pre_action',
        path: detection.paths.clinePreToolUseHook,
        label: 'Cline PreToolUse native hook',
        content: preContent,
        source: preContent,
        legacyContent: null,
        powershell: true,
      },
      {
        stage: 'action_result',
        path: detection.paths.clinePostToolUseHook,
        label: 'Cline PostToolUse native hook',
        content: postContent,
        source: postContent,
        legacyContent: null,
        powershell: true,
      },
      {
        stage: 'cancel_closeout',
        path: detection.paths.clineTaskCancelHook,
        label: 'Cline TaskCancel native hook',
        content: cancelContent,
        source: cancelContent,
        legacyContent: null,
        powershell: true,
      },
    ];
  }
  return [
    {
      stage: 'pre_action',
      path: detection.paths.clinePreToolUseHook,
      label: 'Cline PreToolUse native hook',
      content: localizeHookScriptText(clinePreToolUseHookSource(), MCP_ADAPTER_VERSION),
      source: clinePreToolUseHookSource(),
      legacyContent: clinePreToolUseHookSource(),
    },
    {
      stage: 'action_result',
      path: detection.paths.clinePostToolUseHook,
      label: 'Cline PostToolUse native hook',
      content: localizeHookScriptText(clineTelemetryHookSource('cline-hook'), MCP_ADAPTER_VERSION),
      source: clineTelemetryHookSource('cline-hook'),
      legacyContent: clineTelemetryHookSource('cline-hook'),
    },
    {
      stage: 'cancel_closeout',
      path: detection.paths.clineTaskCancelHook,
      label: 'Cline TaskCancel native hook',
      content: localizeHookScriptText(clineTelemetryHookSource('cline-session-hook'), MCP_ADAPTER_VERSION),
      source: clineTelemetryHookSource('cline-session-hook'),
      legacyContent: clineTelemetryHookSource('cline-session-hook'),
    },
  ];
}

function exactExecutableFile(filePath, content, options = {}) {
  const platform = options.platform || process.platform;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    if (platform !== 'win32' && !String(filePath).endsWith('.ps1') && (stat.mode & 0o111) === 0) return false;
    return safeRead(filePath) === content;
  } catch {
    return false;
  }
}

function clineNativeHookFingerprint(detection, options = {}) {
  const platform = options.platform || detection?.platform || process.platform;
  const hooks = clineHookContract(detection, options).map((hook) => ({
    stage: hook.stage,
    configured: exactExecutableFile(hook.path, hook.content, { platform }),
    content_sha256: exactExecutableFile(hook.path, hook.content, { platform })
      ? crypto.createHash('sha256').update(hook.content).digest('hex')
      : null,
  }));
  return crypto.createHash('sha256').update(JSON.stringify({
    schema: 'marrow-cline-native-hooks.v1',
    adapter_version: options.mcpTargetVersion || MCP_ADAPTER_VERSION,
    task_complete_support: 'coming_soon_not_configured',
    hooks,
  })).digest('hex');
}

// Grok on native Windows (F-2G): no native hooks are written, so the registry's native_hooks entry
// does not describe it. It is reported as the explicit bounded wrapper fallback with no automatic hooks.
function grokWindowsRegistry(entry) {
  return { ...entry, capability_level: 'governed_wrapper', automatic: [], install_surface: 'runner' };
}

function activationProfile(detection, plan, changes, client) {
  const grokSkipped = client === 'grok' && grokHooksSkipped(detection);
  // Native Windows (F-2c): a hook host whose hooks were not written is never counted, whatever its files hold.
  const windowsSkip = windowsHookHost(detection, client);
  const registryEntry = HARNESS_CAPABILITY_REGISTRY.find((entry) => entry.client === client)
    || HARNESS_CAPABILITY_REGISTRY.find((entry) => entry.client === 'custom');
  const registry = grokSkipped || windowsSkip ? grokWindowsRegistry(registryEntry) : registryEntry;
  const sdkDependency = inspectSdkDependency(detection, { sdkMode: plan.mode === 'sdk' || plan.mode === 'both' });
  const capabilityLevel = client === 'custom' && (plan.mode === 'sdk' || plan.mode === 'both')
    ? 'sdk_passive_runtime'
    : registry.capability_level;
  const expectedHooks = capabilityLevel === 'sdk_passive_runtime'
    ? ['pre_action', 'action_result', 'outcome_closure']
    : [...registry.automatic];
  const mcpTargetVersion = compatibleMcpTargetVersion(plan.mcp_target_version)
    ? plan.mcp_target_version
    : MCP_ADAPTER_VERSION;
  const targetCommand = (command) => retargetMcpPackageSpec(command, mcpTargetVersion);
  const hostApprovals = hostApprovalHooksSupported(mcpTargetVersion);
  const adapterVersion = capabilityLevel === 'native_hooks' || capabilityLevel === 'mcp'
    ? mcpTargetVersion
    : capabilityLevel === 'sdk_passive_runtime'
    ? SDK_ADAPTER_VERSION
    : INSTALLER_ADAPTER_VERSION;
  const observedHooks = [];
  const claudeSettings = safeJsonObject(detection.paths.claudeSettings);
  const codexSettings = safeJsonObject(detection.paths.codexHooks);
  const cursorSettings = safeJsonObject(detection.paths.cursorHooks);
  const windsurfSettings = safeJsonObject(detection.paths.windsurfHooks);
  const geminiSettings = safeJsonObject(detection.paths.geminiSettings);
  const antigravitySettings = safeJsonObject(detection.paths.antigravityHooks);
  // A Grok hook file found on native Windows is never counted: Marrow did not write it and cannot prove it.
  const grokSettings = grokSkipped ? {} : safeJsonObject(detection.paths.grokHooks);
  if (windowsSkip) {
    // Nothing observed: Marrow wrote no hooks for this host here.
  } else if (client === 'codex') {
    if (exactHookConfigured(codexSettings, 'UserPromptSubmit', targetCommand(CODEX_CONTEXT_HOOK_COMMAND))) observedHooks.push('prompt');
    if (exactHookConfigured(codexSettings, 'PreToolUse', targetCommand(CODEX_PRE_ACTION_HOOK_COMMAND), CODEX_NATIVE_HOOK_MATCHER)) observedHooks.push('pre_action');
    if (exactHookConfigured(codexSettings, 'PostToolUse', targetCommand(CODEX_ACTION_RESULT_HOOK_COMMAND), CODEX_NATIVE_HOOK_MATCHER)) observedHooks.push('action_result');
    if (exactHookConfigured(codexSettings, 'SessionEnd', targetCommand(CODEX_SESSION_END_HOOK_COMMAND))) observedHooks.push('session_end');
  } else if (client === 'cursor' || client === 'composer') {
    const approvalHooks = hostApprovals ? cursorHostApprovalHooksConfigured(cursorSettings, targetCommand) : null;
    if ((hostApprovals
      ? approvalHooks.pre_tool_use && approvalHooks.beforeShellExecution && approvalHooks.beforeMCPExecution
        && approvalHooks.sessionStart && approvalHooks.beforeSubmitPrompt
      : exactCursorHookConfigured(cursorSettings, 'preToolUse', targetCommand(CURSOR_PRE_ACTION_HOOK_COMMAND), CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: CODEX_HOOK_TIMEOUT_SECONDS, failClosed: true, async: false,
      }))) observedHooks.push('pre_action');
    if (exactCursorHookConfigured(cursorSettings, 'postToolUse', targetCommand(CURSOR_ACTION_RESULT_HOOK_COMMAND), CURSOR_NATIVE_HOOK_MATCHER, {
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    }) && exactCursorHookConfigured(cursorSettings, 'postToolUseFailure', targetCommand(CURSOR_ACTION_RESULT_HOOK_COMMAND), CURSOR_NATIVE_HOOK_MATCHER, {
      timeout: CODEX_HOOK_TIMEOUT_SECONDS,
    }) && (!hostApprovals || (approvalHooks.afterShellExecution && approvalHooks.afterMCPExecution))) observedHooks.push('action_result');
    if (exactCursorHookConfigured(cursorSettings, 'stop', targetCommand(CURSOR_SESSION_END_HOOK_COMMAND), undefined, {
      timeout: CODEX_SESSION_TIMEOUT_SECONDS,
    })) observedHooks.push('outcome_closure');
  } else if (client === 'cline') {
    const clinePlatform = detection.platform || process.platform;
    for (const hook of clineHookContract(detection, { platform: clinePlatform, mcpTargetVersion })) {
      const expectedContent = hook.powershell ? hook.content : targetCommand(hook.content);
      if (exactExecutableFile(hook.path, expectedContent, { platform: clinePlatform })) observedHooks.push(hook.stage);
    }
  } else if (client === 'windsurf') {
    if (WINDSURF_PRE_EVENTS.every((event) => exactWindsurfHookConfigured(
      windsurfSettings, event, targetCommand(WINDSURF_PRE_ACTION_HOOK_COMMAND),
    ))) observedHooks.push('pre_action');
    if (WINDSURF_POST_EVENTS.every((event) => exactWindsurfHookConfigured(
      windsurfSettings, event, targetCommand(WINDSURF_ACTION_RESULT_HOOK_COMMAND),
    ))) observedHooks.push('action_result');
    if (exactWindsurfHookConfigured(
      windsurfSettings, 'post_cascade_response', targetCommand(WINDSURF_SESSION_END_HOOK_COMMAND),
    )) observedHooks.push('response_closeout');
  } else if (client === 'gemini' && !geminiHooksExplicitlyDisabled(geminiSettings)) {
    if (exactGeminiHookConfigured(
      geminiSettings, 'BeforeTool', 'marrow-before-tool', targetCommand(geminiPreActionCommand(hostApprovals)),
      GEMINI_NATIVE_HOOK_MATCHER, GEMINI_HOOK_TIMEOUT_MS,
    ) && (!hostApprovals || exactGeminiHookConfigured(
      geminiSettings, 'BeforeAgent', 'marrow-before-agent', targetCommand(GEMINI_CONTEXT_HOOK_COMMAND),
      undefined, GEMINI_HOOK_TIMEOUT_MS,
    ))) observedHooks.push('pre_action');
    if (exactGeminiHookConfigured(
      geminiSettings, 'AfterTool', 'marrow-after-tool', targetCommand(GEMINI_ACTION_RESULT_HOOK_COMMAND),
      GEMINI_NATIVE_HOOK_MATCHER, GEMINI_HOOK_TIMEOUT_MS,
    )) observedHooks.push('action_result');
    if (exactGeminiHookConfigured(
      geminiSettings, 'AfterAgent', 'marrow-after-agent', targetCommand(GEMINI_SESSION_END_HOOK_COMMAND),
      undefined, GEMINI_CLOSEOUT_TIMEOUT_MS,
    )) observedHooks.push('turn_closeout');
  } else if (client === 'antigravity' && !antigravityHooksExplicitlyDisabled(antigravitySettings)) {
    const marrowSpec = antigravitySettings?.marrow;
    if (exactAntigravityGroupedHookConfigured(
      marrowSpec, 'PreToolUse', targetCommand(ANTIGRAVITY_PRE_ACTION_HOOK_COMMAND), '*', ANTIGRAVITY_PRE_ACTION_HOOK_TIMEOUT_SECONDS,
    )) observedHooks.push('pre_action');
    if (exactAntigravityGroupedHookConfigured(
      marrowSpec, 'PostToolUse', targetCommand(ANTIGRAVITY_ACTION_RESULT_HOOK_COMMAND), '*', CODEX_HOOK_TIMEOUT_SECONDS,
    )) observedHooks.push('action_result');
    if (exactAntigravityFlatHookConfigured(
      marrowSpec, 'Stop', targetCommand(ANTIGRAVITY_SESSION_END_HOOK_COMMAND), ANTIGRAVITY_SESSION_END_HOOK_TIMEOUT_SECONDS,
    )) observedHooks.push('turn_closeout');
  } else if (client === 'grok') {
    if (exactGrokHookConfigured(
      grokSettings, 'PreToolUse', targetCommand(GROK_PRE_ACTION_HOOK_COMMAND), GROK_NATIVE_HOOK_MATCHER, 7,
    )) observedHooks.push('pre_action');
    if (exactGrokHookConfigured(
      grokSettings, 'PostToolUse', targetCommand(GROK_ACTION_RESULT_HOOK_COMMAND), GROK_NATIVE_HOOK_MATCHER, 5,
    ) && exactGrokHookConfigured(
      grokSettings, 'PostToolUseFailure', targetCommand(GROK_ACTION_RESULT_HOOK_COMMAND), GROK_NATIVE_HOOK_MATCHER, 5,
    )) observedHooks.push('action_result');
    if (exactGrokHookConfigured(
      grokSettings, 'Stop', targetCommand(GROK_SESSION_END_HOOK_COMMAND), undefined, 3,
    ) && !grokHasDuplicateSessionEnd(grokSettings)) observedHooks.push('turn_closeout');
  } else {
    if (capabilityLevel === 'native_hooks'
      && exactHookConfigured(claudeSettings, 'UserPromptSubmit', targetCommand(MCP_CONTEXT_HOOK_COMMAND))) observedHooks.push('prompt');
    const claudeApprovalHooks = hostApprovals ? claudeHostApprovalHooksConfigured(claudeSettings, targetCommand) : null;
    if (capabilityLevel === 'native_hooks'
      && exactHookConfigured(claudeSettings, 'PreToolUse', targetCommand(MCP_PRE_ACTION_HOOK_COMMAND), NATIVE_HOOK_MATCHER)
      && (!hostApprovals || claudeApprovalHooks.permission_request)) observedHooks.push('pre_action');
    if (capabilityLevel === 'native_hooks'
      && exactHookConfigured(claudeSettings, 'PostToolUse', targetCommand(MCP_ACTION_RESULT_HOOK_COMMAND), NATIVE_HOOK_MATCHER)
      && exactHookConfigured(claudeSettings, 'PostToolUseFailure', targetCommand(MCP_ACTION_RESULT_HOOK_COMMAND), NATIVE_HOOK_MATCHER)
      && (!hostApprovals || claudeApprovalHooks.post_tool_batch)) observedHooks.push('action_result');
    if (capabilityLevel === 'native_hooks'
      && exactHookConfigured(claudeSettings, 'Stop', targetCommand(MCP_SESSION_END_HOOK_COMMAND))) observedHooks.push('session_end');
  }
  const passiveRuntime = safeRead(detection.paths.passiveRuntime);
  if (capabilityLevel === 'sdk_passive_runtime'
    && sdkDependency.present
    && /await import\('@getmarrow\/sdk'\)/.test(passiveRuntime)
    && /runtime\.install\(\)/.test(passiveRuntime)) {
    for (const hook of ['pre_action', 'action_result', 'outcome_closure']) {
      if (!observedHooks.includes(hook)) observedHooks.push(hook);
    }
  }
  const mcpConfigs = [
    detection.paths.mcpJson,
    detection.paths.cursorMcp,
    detection.paths.antigravityMcp,
    detection.paths.antigravityIdeMcp,
    detection.paths.openclawJson,
    detection.paths.piMcp,
    detection.paths.rooMcp,
    detection.paths.kiloMcp,
  ].filter(Boolean).map((filePath) => safeJsonObject(filePath));
  const vscodeCfg = detection.paths.vscodeMcp ? safeJsonObject(detection.paths.vscodeMcp) : null;
  const opencodeCfg = detection.paths.opencodeJson ? safeJsonObject(detection.paths.opencodeJson) : null;
  const zedCfg = detection.paths.zedSettings ? safeJsonObject(detection.paths.zedSettings) : null;
  const continueYaml = detection.paths.continueMcp ? safeRead(detection.paths.continueMcp) : '';
  const hasMcpServerConfigured = mcpConfigs.some((config) => (
    mcpServerLaunchVersion(config?.mcpServers?.marrow) === mcpTargetVersion
  ))
    || mcpServerLaunchVersion(vscodeCfg?.servers?.marrow) === mcpTargetVersion
    || (Array.isArray(opencodeCfg?.mcp?.marrow?.command)
      && mcpServerLaunchVersion({
        command: opencodeCfg.mcp.marrow.command[0],
        args: opencodeCfg.mcp.marrow.command.slice(1),
      }) === mcpTargetVersion)
    || (zedCfg?.context_servers?.marrow?.command
      && mcpServerLaunchVersion({
        command: zedCfg.context_servers.marrow.command.path,
        args: zedCfg.context_servers.marrow.command.args,
      }) === mcpTargetVersion)
    || (isMarrowContinueYaml(continueYaml) && continueYaml.includes(`--package=@getmarrow/mcp@${mcpTargetVersion}`));
  if (capabilityLevel === 'mcp' && hasMcpServerConfigured) observedHooks.push('mcp_tool_calls');
  const fingerprintMaterial = changes
    .filter((change) => change.applied || change.already_present)
    .map((change) => `${change.label}:${crypto.createHash('sha256').update(safeRead(change.path)).digest('hex')}`)
    .sort()
    .join('|');
  const configFingerprint = capabilityLevel === 'native_hooks'
    ? client === 'codex' ? codexNativeHookFingerprint(codexSettings)
      : client === 'cursor' || client === 'composer' ? cursorNativeHookFingerprint(cursorSettings, { hostApprovals })
      : client === 'cline' ? clineNativeHookFingerprint(detection, { platform: detection.platform || process.platform, mcpTargetVersion })
      : client === 'windsurf' ? windsurfNativeHookFingerprint(windsurfSettings)
      : client === 'gemini' ? geminiNativeHookFingerprint(geminiSettings, { hostApprovals })
      : client === 'antigravity' ? antigravityNativeHookFingerprint(antigravitySettings)
      : client === 'grok' ? grokNativeHookFingerprint(grokSettings)
      : claudeNativeHookFingerprint(claudeSettings, { hostApprovals })
    : crypto.createHash('sha256')
      .update(`${client}:${capabilityLevel}:${expectedHooks.join(',')}:${fingerprintMaterial}`)
      .digest('hex');
  const complete = expectedHooks.length > 0 && expectedHooks.every((hook) => observedHooks.includes(hook));
  const clineConflicts = changes
    .filter((change) => change.hook_conflict)
    .map((change) => change.label);
  const exactFix = complete
    ? client === 'cline'
      ? 'Enable Hooks in Cline, trust the project hook executables and workspace, then restart Cline. TaskComplete remains unverified and is not configured.'
      : client === 'windsurf'
      ? 'Restart Windsurf, trust the workspace hook configuration, and leave Restricted Mode before expecting hooks to run. MCP tools remain on demand.'
      : client === 'gemini'
      ? 'Restart Gemini CLI, open /hooks panel, and review and approve the project hook fingerprints. MCP tools remain on demand.'
      : client === 'antigravity'
      ? 'Restart Antigravity CLI so native hooks and MCP config load. MCP tools remain on demand.'
      : client === 'grok'
      ? 'Restart Grok, inspect the installed global hooks with /hooks, and confirm they are enabled. Configuration remains client-self-reported and does not verify observed coverage.'
      : null
    : capabilityLevel === 'sdk_passive_runtime' && !sdkDependency.present
    ? sdkDependency.install_command
      ? `${sdkDependency.install_command} && npx @getmarrow/install --repair`
      : sdkDependency.warning
    : capabilityLevel === 'governed_wrapper'
    ? `npx @getmarrow/install run -- ${client}`
    : client === 'cline' && clineConflicts.length > 0
    ? 'Move or remove the conflicting owner-managed Cline hook file after owner review, then run npx @getmarrow/install --repair. Marrow will never overwrite or compose it.'
    : client === 'gemini' && geminiHooksExplicitlyDisabled(geminiSettings)
    ? 'Hooks are explicitly disabled. After owner review, run /hooks enable-all, open /hooks panel, review and approve the project hook fingerprints, then restart Gemini CLI.'
    : client === 'antigravity' && antigravityHooksExplicitlyDisabled(antigravitySettings)
    ? 'Hooks are explicitly disabled (marrow.enabled is false in hooks.json). After owner review, set marrow.enabled to true or remove "enabled": false, then restart Antigravity CLI.'
    : client === 'grok'
    ? `Run npx -y --package=@getmarrow/mcp@${mcpTargetVersion} marrow-mcp setup, restart Grok, then inspect /hooks and confirm the global hooks are enabled.`
    : 'npx @getmarrow/install --repair';
  return {
    adapter_version: adapterVersion,
    capability_level: capabilityLevel,
    config_fingerprint: configFingerprint,
    expected_hooks: expectedHooks,
    observed_hooks: observedHooks,
    evidence_authority: 'client_self_reported',
    coverage_verified: false,
    passive_live: false,
    configuration_complete: complete,
    complete,
    loop_guard_configured: capabilityLevel === 'native_hooks' && complete,
    loop_guard_self_tested: false,
    loop_guard_observed: false,
    exact_fix: exactFix,
    ...(client === 'cline' ? {
      hook_conflicts: clineConflicts,
      task_complete_support: 'coming_soon_not_configured',
      task_completion_closure_verified: false,
      enable_hooks_required: true,
      executable_trust_required: true,
    } : {}),
    ...(client === 'windsurf' ? {
      restricted_mode_disables_hooks: true,
      restart_required: true,
      workspace_trust_required: true,
      mcp_tools: 'on_demand',
    } : {}),
    ...(client === 'gemini' ? {
      hooks_enabled: !geminiHooksExplicitlyDisabled(geminiSettings),
      explicit_disable_preserved: geminiHooksExplicitlyDisabled(geminiSettings),
      trust_review_required: true,
      restart_required: true,
      mcp_tools: 'on_demand',
      session_end_delivery_claimed: false,
      deterministic_closeout: 'AfterAgent',
    } : {}),
    ...(client === 'antigravity' && !windowsSkip ? {
      hooks_enabled: !antigravityHooksExplicitlyDisabled(antigravitySettings),
      explicit_disable_preserved: antigravityHooksExplicitlyDisabled(antigravitySettings),
      restart_required: true,
      mcp_tools: 'on_demand',
      deterministic_closeout: 'Stop',
    } : {}),
    ...(grokSkipped ? {
      grok_native_windows: 'not_governed',
      skipped_reason: GROK_WINDOWS_SKIP_REASON,
      notice: GROK_WINDOWS_SKIP_NOTICE,
      global_hook_path: null,
      governed_wrapper_fallback: 'explicit_bounded_only',
    } : {}),
    ...(windowsSkip ? {
      native_windows: 'not_governed',
      skipped_reason: WINDOWS_HOOK_SKIP_REASON,
      notice: windowsHookNotice(windowsSkip.host),
      governed_wrapper_fallback: 'explicit_bounded_only',
    } : {}),
    ...(client === 'grok' && !grokSkipped ? {
      hooks_user_toggleable: true,
      hook_review_required: true,
      restart_required: true,
      global_hook_path: detection.paths.grokHooks,
      mcp_tools: 'on_demand',
      duplicate_session_end_configured: grokHasDuplicateSessionEnd(grokSettings),
      deterministic_closeout: 'Stop',
      governed_wrapper_fallback: 'explicit_bounded_only',
    } : {}),
  };
}

const MCP_ENV_PLACEHOLDER_RE = /\$\{[^}]*\}/;
const AGENT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

// Values in reports are identity labels, never secrets: a URL is reduced to its origin, so
// credentials embedded in it are never printed.
function safeIdentityValue(field, value) {
  if (field === 'MARROW_BASE_URL') {
    try {
      const url = new URL(value);
      return `${url.protocol}//${url.host}`;
    } catch {
      return '[unparseable URL]';
    }
  }
  return AGENT_ID_RE.test(value) ? value : '[invalid agent id]';
}

function identityAllowlist(env = process.env) {
  const list = (value) => new Set(String(value || '').split(',').map((entry) => entry.trim()).filter(Boolean));
  return {
    baseUrls: list(env.MARROW_ALLOWED_BASE_URLS),
    agentIds: list(env.MARROW_ALLOWED_AGENT_IDS),
  };
}

// The agent id each write run applied to each managed MCP config, keyed by the file's realpath.
// Base URLs are never recorded: they are kept only as before (configured or allowlisted),
// because a redirected base URL sends the key elsewhere. The record is 'absent' only when
// ~/.marrow or the record file does not exist; a record that exists but is not an owner-only,
// single-link regular file of the expected shape in an owner-only ~/.marrow is 'invalid'. An
// invalid record keeps nothing (identities reset as before), opens no migration, and is never
// written over.
const IDENTITY_RECORD_FILE = 'identity-record.json';
const IDENTITY_RECORD_MAX_BYTES = 64 * 1024;
const IDENTITY_RECORD_INVALID_LINE = 'identity record ~/.marrow/identity-record.json is unsafe or unreadable (it must be an owner-only file in an owner-only ~/.marrow); ignored: agent ids were reset as before';
const UPDATE_SKIPPED_FIX = 'run npx -y @getmarrow/install@latest --repair to add or restore it';

// A host whose Marrow hook config is absent. The installer cannot tell a host that lost its hooks
// from one that never had them: its identity record names MCP configs only, never a hook file, and
// installs from 0.1.71 and earlier have no record. So both get this one line, which says "if".
function missingHooksLine(host) {
  return `Marrow hooks for ${host} are missing. If Marrow was set up here, something removed them. Run npx -y @getmarrow/install@latest --repair to restore them.`;
}

// Doctor's version of that line for Cursor: doctor cannot see a Cursor plugin (its install layout is unverified),
// so the line keeps its repair and adds the caveat that a plugin would make the repair a second set.
const CURSOR_PLUGIN_CAVEAT = 'If you installed a Marrow plugin in Cursor, check Cursor\'s plugin list first: doctor cannot see it (layout unverified) and --repair would add a second set.';
function doctorMissingHooksLine(host) {
  return host === 'Cursor' ? `${missingHooksLine(host)} ${CURSOR_PLUGIN_CAVEAT}` : missingHooksLine(host);
}

// Skipped writes grouped for the report: one entry per host whose hooks are absent, and the
// writes that belong to no hook host (the AGENTS.md block, the Hermes config) in the older form.
function groupMissingHosts(entries) {
  const hosts = new Map();
  const others = [];
  for (const entry of entries || []) {
    if (!entry.host) {
      others.push(entry);
    } else {
      if (!hosts.has(entry.host)) hosts.set(entry.host, []);
      hosts.get(entry.host).push(entry);
    }
  }
  return { hosts, others };
}

function ownerOnly(stat, mask) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  return (uid === null || stat.uid === uid) && (stat.mode & mask) === 0;
}

function identityRecordPath(home) {
  return path.join(path.resolve(home), '.marrow', IDENTITY_RECORD_FILE);
}

function readIdentityRecord(home) {
  const absent = { state: 'absent', entries: {}, text: null };
  const invalid = { state: 'invalid', entries: {}, text: null };
  if (!home) return invalid;
  const filePath = identityRecordPath(home);
  try {
    const directory = fs.lstatSync(path.dirname(filePath));
    if (!directory.isDirectory() || !ownerOnly(directory, 0o022)) return invalid;
  } catch (error) {
    return error?.code === 'ENOENT' ? absent : invalid;
  }
  let descriptor = -1;
  try {
    descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (error) {
    return error?.code === 'ENOENT' ? absent : invalid;
  }
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1 || !ownerOnly(stat, 0o077) || stat.size > IDENTITY_RECORD_MAX_BYTES) return invalid;
    const text = fs.readFileSync(descriptor, 'utf8');
    const parsed = JSON.parse(text);
    if (!parsed || parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object'
      || Array.isArray(parsed.entries)) return invalid;
    const entries = {};
    for (const [key, entry] of Object.entries(parsed.entries)) {
      if (!path.isAbsolute(key) || !entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid;
      const agentId = entry.MARROW_FLEET_AGENT_ID;
      if (agentId !== undefined && (typeof agentId !== 'string' || !AGENT_ID_RE.test(agentId))) return invalid;
      entries[key] = agentId === undefined ? {} : { MARROW_FLEET_AGENT_ID: agentId };
    }
    return { state: 'valid', entries, text };
  } catch {
    return invalid;
  } finally {
    fs.closeSync(descriptor);
  }
}

function identityRecordKey(filePath) {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function writeIdentityRecord(home, updates) {
  const filePath = identityRecordPath(home);
  const directory = path.dirname(filePath);
  // An invalid record is never written over or through: it stays, and keeps nothing.
  const record = readIdentityRecord(home);
  if (record.state === 'invalid') return false;
  if (!exists(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  const folder = fs.lstatSync(directory);
  if (!folder.isDirectory() || !ownerOnly(folder, 0o022)) return false;
  // Rewritten from what was read and validated; a record that already holds exactly these bytes
  // is left alone (a second run writes nothing).
  for (const [key, applied] of Object.entries(updates)) {
    record.entries[key] = applied && AGENT_ID_RE.test(applied) ? { MARROW_FLEET_AGENT_ID: applied } : {};
  }
  const text = `${JSON.stringify({ version: 1, entries: record.entries }, null, 2)}\n`;
  if (record.state === 'valid' && record.text === text) return true;
  const tempPath = path.join(directory, `.${IDENTITY_RECORD_FILE}.${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  let descriptor = -1;
  try {
    descriptor = fs.openSync(tempPath, 'wx', 0o600);
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, text);
    fs.closeSync(descriptor);
    descriptor = -1;
    fs.renameSync(tempPath, filePath);
  } finally {
    if (descriptor !== -1) fs.closeSync(descriptor);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
  return true;
}

// Installs made before identities were recorded (no record file at all) keep an agent id only
// when the file could only have been set by the owner: a plain owner-only home config (no linked
// folder, symlink or hard link on the way to it) outside any git work tree, one
// MARROW_FLEET_AGENT_ID key and a well-formed id that is not an installer-derived
// <client>-<hash>. Anything uncertain is reset as before.
const DERIVED_AGENT_ID_RE = new RegExp(`^(?:${[...SOURCE_CLIENTS].join('|')})-[0-9a-f]{12}$`);

function gitTracksFile(filePath) {
  const directory = path.dirname(filePath);
  if (!findUp(directory, ['.git'], 64)) return false;
  const result = spawnSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--', path.basename(filePath)], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 5000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (result.error || result.status !== 0) return true;
  return String(result.stdout || '').trim().length > 0;
}

function preRecordAgentIdEligible(filePath, rawValue, { homeScope, home, yaml = false }) {
  if (!homeScope || !home || typeof rawValue !== 'string' || !AGENT_ID_RE.test(rawValue)) return false;
  if (DERIVED_AGENT_ID_RE.test(rawValue)) return false;
  let realPath;
  try {
    const relative = path.relative(path.resolve(home), path.resolve(filePath));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
    realPath = fs.realpathSync(filePath);
    if (realPath !== path.join(fs.realpathSync(home), relative)) return false;
    const stat = fs.lstatSync(realPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !ownerOnly(stat, 0o022)) return false;
    const raw = fs.readFileSync(realPath, 'utf8');
    if (yaml) {
      if (!isMarrowContinueYaml(raw) || raw.includes('\\u') || raw.split('MARROW_FLEET_AGENT_ID:').length !== 2) return false;
    } else if (raw.includes('\\u') || raw.split('"MARROW_FLEET_AGENT_ID"').length !== 2) {
      return false;
    }
  } catch {
    return false;
  }
  return !gitTracksFile(realPath);
}

// Single identity-trust gate shared across all MCP config writers (standard mcpServers,
// VS Code, OpenCode, Zed, Continue.dev). An existing MARROW_FLEET_AGENT_ID is kept ONLY
// when allowlisted, matching a valid ~/.marrow/identity-record.json entry, or eligible as
// a pre-record owner-only non-git-tracked home config; never blindly copied from project
// or tampered configs.
function resolveTrustedAgentId(filePath, rawExistingValue, options = {}) {
  const agentId = String(options.agentId || '').trim();
  const derivedAgentIds = new Set(Array.isArray(options.derivedAgentIds) ? options.derivedAgentIds : []);
  const allowlist = options.allowlist || identityAllowlist();
  const report = typeof options.onDivergence === 'function' ? options.onDivergence : () => {};
  const reportKept = typeof options.onKept === 'function' ? options.onKept : () => {};
  const recordState = options.identityRecord?.state;
  const recorded = recordState === 'valid' ? options.identityRecord.entries[identityRecordKey(filePath)] || null : null;
  if (recordState === 'invalid' && typeof options.onRecordInvalid === 'function') options.onRecordInvalid();
  const explicit = options.explicitAgentId === true;
  const trimmed = typeof rawExistingValue === 'string' ? rawExistingValue.trim() : '';
  const existingAgentId = trimmed && !MCP_ENV_PLACEHOLDER_RE.test(trimmed) ? trimmed : '';
  let keptAgentId = agentId;
  // An allowlisted id is recorded only if it was already: it stays kept only while allowlisted.
  let recordAgentId = null;
  if (existingAgentId && existingAgentId !== agentId && !derivedAgentIds.has(existingAgentId)) {
    const validFormat = AGENT_ID_RE.test(existingAgentId) && !DERIVED_AGENT_ID_RE.test(existingAgentId);
    if (validFormat && allowlist.agentIds.has(existingAgentId)) {
      keptAgentId = existingAgentId;
      recordAgentId = recorded?.MARROW_FLEET_AGENT_ID === existingAgentId ? existingAgentId : '';
    } else if (!explicit && validFormat && recordState === 'valid' && recorded?.MARROW_FLEET_AGENT_ID === existingAgentId) {
      keptAgentId = existingAgentId;
      reportKept({ field: 'MARROW_FLEET_AGENT_ID', value: existingAgentId, reason: 'recorded' });
    } else if (!explicit && recordState === 'absent' && options.preRecordScope
      && preRecordAgentIdEligible(filePath, rawExistingValue, { ...options.preRecordScope, yaml: options.yaml === true })) {
      keptAgentId = existingAgentId;
      reportKept({ field: 'MARROW_FLEET_AGENT_ID', value: existingAgentId, reason: 'pre_record' });
    } else {
      report({
        field: 'MARROW_FLEET_AGENT_ID',
        replaced: safeIdentityValue('MARROW_FLEET_AGENT_ID', existingAgentId),
        applied: agentId ? safeIdentityValue('MARROW_FLEET_AGENT_ID', agentId) : 'unset (resolved by Marrow)',
        ...(explicit && options.identityRecord ? { via: '--agent-id' } : {}),
      });
    }
  }
  return { keptAgentId, recordAgentId };
}

// The managed MCP entry always carries the configured identity: the base URL and agent id the
// installer or controller runs with. An existing concrete value is kept only when it is equal
// or on the owner's allowlist (MARROW_ALLOWED_BASE_URLS, MARROW_ALLOWED_AGENT_IDS); otherwise
// it is replaced and the divergence is reported. A <client>-<hash> id written by an earlier
// installer is removed without a report.
function upsertMcpServerConfig(filePath, options = {}) {
  const allowlist = options.allowlist || identityAllowlist();
  const report = typeof options.onDivergence === 'function' ? options.onDivergence : () => {};
  const config = parseJsonObject(filePath);
  const servers = config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers)
    ? config.mcpServers
    : {};
  const existingEnv = servers.marrow?.env && typeof servers.marrow.env === 'object' && !Array.isArray(servers.marrow.env)
    ? servers.marrow.env
    : {};
  const concrete = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text && !MCP_ENV_PLACEHOLDER_RE.test(text) ? text : '';
  };
  const configuredBaseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const existingBaseUrl = concrete(existingEnv.MARROW_BASE_URL);
  let baseUrl = configuredBaseUrl;
  if (existingBaseUrl && existingBaseUrl !== configuredBaseUrl) {
    if (allowlist.baseUrls.has(existingBaseUrl)) baseUrl = existingBaseUrl;
    else {
      report({
        field: 'MARROW_BASE_URL',
        replaced: safeIdentityValue('MARROW_BASE_URL', existingBaseUrl),
        applied: safeIdentityValue('MARROW_BASE_URL', configuredBaseUrl),
      });
    }
  }
  const { keptAgentId, recordAgentId } = resolveTrustedAgentId(filePath, existingEnv.MARROW_FLEET_AGENT_ID, options);
  const existingProfile = resolveToolProfile(servers.marrow?.env?.MARROW_TOOL_PROFILE).configured_profile;
  const requestedProfile = resolveToolProfile(options.toolProfile).configured_profile;
  const configuredProfile = requestedProfile === 'unset' ? existingProfile : requestedProfile;
  const env = { MARROW_BASE_URL: baseUrl };
  if (keptAgentId) env.MARROW_FLEET_AGENT_ID = keptAgentId;
  if (configuredProfile !== 'unset') env.MARROW_TOOL_PROFILE = configuredProfile;
  // Preserve only an explicit allowlist of safe operator env vars. Never copy
  // process-execution/trust-boundary vars (HOME, NODE_OPTIONS, LD_PRELOAD, PATH,
  // BASH_ENV, proxies, etc.) or secrets (case-insensitive), and keep Cursor's
  // .cursor/mcp.json strictly within own-server-identity SERVER_ENV_KEYS.
  const isCursorMcp = /(?:^|[\\/])\.cursor[\\/]mcp\.json$/i.test(filePath);
  if (!isCursorMcp) {
    if (options.defaultClient) env.MARROW_CLIENT = options.defaultClient;
    const SAFE_MCP_ENV_KEYS = new Set([
      'MARROW_CLIENT',
      'MARROW_PASSIVE_TOKEN_USAGE',
      'MARROW_PASSIVE_VALUE_REPORT',
      'MARROW_VALUE_REPORT_PERIOD',
      'MARROW_AGENT_RUNTIME',
      'MARROW_WORKFLOW_GATE',
      'MARROW_REQUIRE_OUTCOME_CLOSURE',
      'MARROW_PASSIVE_BRIEF',
    ]);
    const HOME_ONLY_MCP_ENV_KEYS = new Set([
      'MARROW_ENFORCEMENT_MODE',
      'NODE_EXTRA_CA_CERTS',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
    ]);
    const homeBase = options.home ? path.resolve(options.home) : (options.preRecordScope?.home ? path.resolve(options.preRecordScope.home) : '');
    const resolvedDir = path.dirname(path.resolve(filePath));
    const isHomeConfig = Boolean(homeBase) && (
      resolvedDir === homeBase
      || resolvedDir === path.join(homeBase, '.gemini', 'config')
      || resolvedDir === path.join(homeBase, '.gemini', 'antigravity')
    );
    for (const [key, value] of Object.entries(existingEnv)) {
      if (typeof value !== 'string') continue;
      const upper = key.toUpperCase();
      if (upper === 'MARROW_API_KEY' || upper === 'MARROW_KEY') continue;
      if (key === 'MARROW_CLIENT' && !value.trim()) continue;
      if (SAFE_MCP_ENV_KEYS.has(key) || (isHomeConfig && HOME_ONLY_MCP_ENV_KEYS.has(key))) {
        env[key] = value;
      }
    }
  }
  // The server starts the verified local runtime (it installs the pinned copy itself when it is
  // missing), never npx from the project directory: a copy planted there would otherwise become
  // the Marrow MCP server, whose own tools the hook matchers leave ungated.
  const serverVersion = compatibleMcpTargetVersion(options.mcpVersion) ? options.mcpVersion : MCP_ADAPTER_VERSION;
  servers.marrow = {
    ...mcpServerLaunch(serverVersion, {
      platform: options.hookPlatform || process.platform,
      ...(options.mcpIntegrity && serverVersion === options.mcpVersion ? { integrity: options.mcpIntegrity } : {}),
    }),
    env,
  };
  config.mcpServers = servers;
  if (typeof options.onApplied === 'function') options.onApplied(recordAgentId ?? keptAgentId);
  return JSON.stringify(config, null, 2) + '\n';
}

function buildMcpLaunchAndEnv(filePath, existingEnv, options = {}) {
  const existingEnvObj = existingEnv && typeof existingEnv === 'object' && !Array.isArray(existingEnv)
    ? existingEnv
    : {};
  const concrete = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text && !MCP_ENV_PLACEHOLDER_RE.test(text) ? text : '';
  };
  const allowlist = options.allowlist || identityAllowlist();
  const report = typeof options.onDivergence === 'function' ? options.onDivergence : () => {};
  const configuredBaseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const existingBaseUrl = concrete(existingEnvObj.MARROW_BASE_URL);
  let baseUrl = configuredBaseUrl;
  if (existingBaseUrl && existingBaseUrl !== configuredBaseUrl) {
    if (allowlist.baseUrls.has(existingBaseUrl)) baseUrl = existingBaseUrl;
    else {
      report({
        field: 'MARROW_BASE_URL',
        replaced: safeIdentityValue('MARROW_BASE_URL', existingBaseUrl),
        applied: safeIdentityValue('MARROW_BASE_URL', configuredBaseUrl),
      });
    }
  }
  const { keptAgentId, recordAgentId } = resolveTrustedAgentId(filePath, existingEnvObj.MARROW_FLEET_AGENT_ID, options);
  const existingProfile = resolveToolProfile(existingEnvObj.MARROW_TOOL_PROFILE).configured_profile;
  const requestedProfile = resolveToolProfile(options.toolProfile).configured_profile;
  const configuredProfile = requestedProfile === 'unset' ? existingProfile : requestedProfile;
  const env = { MARROW_BASE_URL: baseUrl };
  if (keptAgentId) env.MARROW_FLEET_AGENT_ID = keptAgentId;
  if (configuredProfile !== 'unset') env.MARROW_TOOL_PROFILE = configuredProfile;
  if (options.defaultClient) env.MARROW_CLIENT = options.defaultClient;
  const SAFE_MCP_ENV_KEYS = new Set([
    'MARROW_CLIENT',
    'MARROW_PASSIVE_TOKEN_USAGE',
    'MARROW_PASSIVE_VALUE_REPORT',
    'MARROW_VALUE_REPORT_PERIOD',
    'MARROW_AGENT_RUNTIME',
    'MARROW_WORKFLOW_GATE',
    'MARROW_REQUIRE_OUTCOME_CLOSURE',
    'MARROW_PASSIVE_BRIEF',
  ]);
  const HOME_ONLY_MCP_ENV_KEYS = new Set([
    'MARROW_ENFORCEMENT_MODE',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
  ]);
  const homeBase = options.home ? path.resolve(options.home) : (options.preRecordScope?.home ? path.resolve(options.preRecordScope.home) : '');
  const resolvedDir = filePath ? path.dirname(path.resolve(filePath)) : '';
  const isHomeConfig = Boolean(homeBase && resolvedDir) && (
    resolvedDir === homeBase
    || resolvedDir === path.join(homeBase, '.config', 'opencode')
    || resolvedDir === path.join(homeBase, '.config', 'zed')
  );
  for (const [key, value] of Object.entries(existingEnvObj)) {
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (upper === 'MARROW_API_KEY' || upper === 'MARROW_KEY') continue;
    if (key === 'MARROW_CLIENT' && !value.trim()) continue;
    if (SAFE_MCP_ENV_KEYS.has(key) || (isHomeConfig && HOME_ONLY_MCP_ENV_KEYS.has(key))) {
      env[key] = value;
    }
  }
  const serverVersion = compatibleMcpTargetVersion(options.mcpVersion) ? options.mcpVersion : MCP_ADAPTER_VERSION;
  const launch = mcpServerLaunch(serverVersion, {
    platform: options.hookPlatform || process.platform,
    ...(options.mcpIntegrity && serverVersion === options.mcpVersion ? { integrity: options.mcpIntegrity } : {}),
  });
  if (typeof options.onApplied === 'function') options.onApplied(recordAgentId ?? keptAgentId);
  return { launch, env, serverVersion };
}

function upsertVscodeMcpConfig(filePath, options = {}) {
  const config = parseJsonObject(filePath);
  const existingEnv = config?.servers?.marrow?.env;
  const { launch, env } = buildMcpLaunchAndEnv(filePath, existingEnv, { ...options, defaultClient: 'vscode' });
  const next = upsertVscodeMcpObject(config, { launch, env });
  return JSON.stringify(next, null, 2) + '\n';
}

function upsertOpenCodeMcpConfig(filePath, options = {}) {
  const config = parseJsonObject(filePath);
  const existingEnv = config?.mcp?.marrow?.environment;
  const { launch, env } = buildMcpLaunchAndEnv(filePath, existingEnv, { ...options, defaultClient: 'opencode' });
  const next = upsertOpenCodeMcpObject(config, { launch, env });
  return JSON.stringify(next, null, 2) + '\n';
}

function planZedSettingsWrite(beforeText, filePath, options = {}) {
  const parsed = parseJsoncObject(beforeText);
  const existingEnv = !parsed.error ? parsed.object?.context_servers?.marrow?.command?.env : null;
  const { launch, env } = buildMcpLaunchAndEnv(filePath, existingEnv, { ...options, defaultClient: 'zed' });
  return {
    plan: planZedContextServersConfig(beforeText, { launch, env }),
    manualBlock: zedManualBlock({ launch, env }),
  };
}

const MANAGED_ROOTS_FILE = 'managed-roots.json';
const MANAGED_ROOTS_SCHEMA = 'marrow-managed-roots.v1';
const MAX_MANAGED_ROOTS = 200;

function managedRootsPath(home) {
  return path.join(path.resolve(home), '.marrow', MANAGED_ROOTS_FILE);
}

function normalizeManagedRoot(candidate) {
  if (typeof candidate !== 'string' || !candidate.trim() || /[\n\r\0]/.test(candidate)) return null;
  const resolved = path.resolve(candidate);
  if (!path.isAbsolute(resolved)) return null;
  try {
    const stat = fs.lstatSync(resolved);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    const real = fs.realpathSync(resolved);
    if (!path.isAbsolute(real) || /[\n\r\0]/.test(real)) return null;
    if (path.dirname(real) === real) return null;
    const realStat = fs.lstatSync(real);
    if (!realStat.isDirectory() || realStat.isSymbolicLink()) return null;
    if (process.platform !== 'win32') {
      const me = typeof process.getuid === 'function' ? process.getuid() : null;
      if (me !== null && realStat.uid !== me) return null;
      if ((realStat.mode & 0o002) !== 0) return null;
    }
    return real;
  } catch {
    return null;
  }
}

function readManagedRoots(home) {
  if (!home) return [];
  const filePath = managedRootsPath(home);
  const directory = path.dirname(filePath);
  try {
    const dirStat = fs.lstatSync(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !ownerOnly(dirStat, 0o022)) return [];
    const fileStat = fs.lstatSync(filePath);
    if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > 256 * 1024) return [];
    if (!ownerOnly(fileStat, 0o077)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || parsed.schema !== MANAGED_ROOTS_SCHEMA || !Array.isArray(parsed.roots)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of parsed.roots) {
      if (typeof entry !== 'string' || !path.isAbsolute(entry) || /[\n\r\0]/.test(entry)) continue;
      if (seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
      if (out.length >= MAX_MANAGED_ROOTS) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writeManagedRoots(home, roots) {
  if (!home) return [];
  const filePath = managedRootsPath(home);
  const directory = path.dirname(filePath);
  if (!exists(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  const dirStat = fs.lstatSync(directory);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !ownerOnly(dirStat, 0o022)) return [];
  try {
    const existingStat = fs.lstatSync(filePath);
    if (existingStat.isSymbolicLink() || !existingStat.isFile()) return [];
  } catch {
    // absent
  }
  const seen = new Set();
  const deduped = [];
  for (const entry of Array.isArray(roots) ? roots : []) {
    const normalized = normalizeManagedRoot(entry);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    deduped.push(normalized);
  }
  const capped = deduped.slice(-MAX_MANAGED_ROOTS);
  const text = `${JSON.stringify({ schema: MANAGED_ROOTS_SCHEMA, roots: capped }, null, 2)}\n`;
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === text) {
      if (process.platform !== 'win32' && (fs.lstatSync(filePath).mode & 0o077) !== 0) {
        fs.chmodSync(filePath, 0o600);
      }
      return capped;
    }
  } catch {
    // rewrite below
  }
  const tempPath = path.join(directory, `.${MANAGED_ROOTS_FILE}.${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  let descriptor = -1;
  try {
    descriptor = fs.openSync(tempPath, 'wx', 0o600);
    if (process.platform !== 'win32') fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, text);
    fs.closeSync(descriptor);
    descriptor = -1;
    fs.renameSync(tempPath, filePath);
  } finally {
    if (descriptor !== -1) fs.closeSync(descriptor);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
  return capped;
}

function recordManagedRoot(home, root) {
  try {
    const normalized = normalizeManagedRoot(root);
    if (!normalized) return [];
    const existing = readManagedRoots(home).filter((entry) => entry !== normalized);
    existing.push(normalized);
    return writeManagedRoots(home, existing);
  } catch {
    return [];
  }
}

// Rewrites ONLY existing `marrow` entries inside ~/.claude.json (top-level `mcpServers.marrow`
// and/or per-project `projects[<path>].mcpServers.marrow`) without touching any other field or
// creating new entries where none existed.
function upsertClaudeJsonMcpServers(filePath, options = {}) {
  const before = safeRead(filePath);
  if (!before) return before;
  let config;
  try {
    config = JSON.parse(before);
  } catch {
    return before;
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return before;
  const serverVersion = compatibleMcpTargetVersion(options.mcpVersion) ? options.mcpVersion : MCP_ADAPTER_VERSION;
  const launch = mcpServerLaunch(serverVersion, {
    platform: options.hookPlatform || process.platform,
    ...(options.mcpIntegrity && serverVersion === options.mcpVersion ? { integrity: options.mcpIntegrity } : {}),
  });
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const SAFE_KEYS = new Set([
    'MARROW_BASE_URL',
    'MARROW_FLEET_AGENT_ID',
    'MARROW_TOOL_PROFILE',
    'MARROW_CLIENT',
    'MARROW_PASSIVE_TOKEN_USAGE',
    'MARROW_PASSIVE_VALUE_REPORT',
    'MARROW_VALUE_REPORT_PERIOD',
    'MARROW_AGENT_RUNTIME',
    'MARROW_WORKFLOW_GATE',
    'MARROW_REQUIRE_OUTCOME_CLOSURE',
    'MARROW_PASSIVE_BRIEF',
    'MARROW_ENFORCEMENT_MODE',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
  ]);
  const rewriteEntry = (entry) => {
    const existingEnv = entry?.env && typeof entry.env === 'object' && !Array.isArray(entry.env) ? entry.env : {};
    const env = { MARROW_BASE_URL: baseUrl };
    for (const [key, value] of Object.entries(existingEnv)) {
      if (typeof value !== 'string') continue;
      const upper = key.toUpperCase();
      if (upper === 'MARROW_API_KEY' || upper === 'MARROW_KEY') continue;
      if (SAFE_KEYS.has(key)) env[key] = value;
    }
    return { ...launch, env };
  };
  let touched = false;
  if (config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers) && config.mcpServers.marrow && typeof config.mcpServers.marrow === 'object') {
    config.mcpServers.marrow = rewriteEntry(config.mcpServers.marrow);
    touched = true;
  }
  if (config.projects && typeof config.projects === 'object' && !Array.isArray(config.projects)) {
    for (const projectConfig of Object.values(config.projects)) {
      if (projectConfig && typeof projectConfig === 'object' && projectConfig.mcpServers && typeof projectConfig.mcpServers === 'object'
        && !Array.isArray(projectConfig.mcpServers) && projectConfig.mcpServers.marrow && typeof projectConfig.mcpServers.marrow === 'object') {
        projectConfig.mcpServers.marrow = rewriteEntry(projectConfig.mcpServers.marrow);
        touched = true;
      }
    }
  }
  return touched ? `${JSON.stringify(config, null, 2)}\n` : before;
}

function inspectSdkDependency(detection, { sdkMode = false } = {}) {
  // No SDK advice unless this project uses the SDK or the owner asked for the SDK runtime.
  if (!sdkMode && !sdkUseDetected(detection)) {
    return { required: false, present: false, install_command: null };
  }

  const raw = safeRead(detection.paths.packageJson);
  let packageJson = {};
  try {
    packageJson = raw ? JSON.parse(raw) : {};
  } catch {
    return {
      required: true,
      present: false,
      install_command: `npm install @getmarrow/sdk@${SDK_ADAPTER_VERSION}`,
      warning: 'package.json could not be parsed; verify @getmarrow/sdk manually.',
    };
  }

  const dependencyBlocks = [
    packageJson.dependencies,
    packageJson.devDependencies,
    packageJson.optionalDependencies,
    packageJson.peerDependencies,
  ];
  const declaredSpec = dependencyBlocks
    .map((deps) => deps && typeof deps['@getmarrow/sdk'] === 'string' ? deps['@getmarrow/sdk'] : null)
    .find(Boolean) || null;
  const objectTargetsSdk = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return Object.entries(value).some(([key, nested]) => (
      key.includes('@getmarrow/sdk') || objectTargetsSdk(nested)
    ));
  };
  const overrideDetected = objectTargetsSdk(packageJson.overrides)
    || objectTargetsSdk(packageJson.resolutions)
    || objectTargetsSdk(packageJson.pnpm?.overrides);
  let lockVerified = false;
  let lockedVersion = null;
  try {
    const lock = JSON.parse(safeRead(path.join(detection.root, 'package-lock.json')) || '{}');
    const rootLock = lock?.packages?.[''];
    const lockedSdk = lock?.packages?.['node_modules/@getmarrow/sdk'];
    lockedVersion = typeof lockedSdk?.version === 'string' ? lockedSdk.version : null;
    const lockedDeclaration = [
      rootLock?.dependencies,
      rootLock?.devDependencies,
      rootLock?.optionalDependencies,
      rootLock?.peerDependencies,
    ].map((deps) => deps && typeof deps['@getmarrow/sdk'] === 'string' ? deps['@getmarrow/sdk'] : null)
      .find(Boolean) || null;
    lockVerified = [2, 3].includes(lock?.lockfileVersion)
      && lockedDeclaration === declaredSpec
      && lockedSdk?.version === SDK_ADAPTER_VERSION
      && lockedSdk?.resolved === SDK_ADAPTER_TARBALL
      && lockedSdk?.integrity === SDK_ADAPTER_INTEGRITY;
  } catch {
    lockVerified = false;
  }
  const installedPackagePath = findUp(
    detection.root,
    [path.join('node_modules', '@getmarrow', 'sdk', 'package.json')],
  );
  let installedVersion = null;
  let installedName = null;
  try {
    const installedPackage = installedPackagePath ? JSON.parse(safeRead(installedPackagePath)) : null;
    installedVersion = typeof installedPackage?.version === 'string' ? installedPackage.version : null;
    installedName = typeof installedPackage?.name === 'string' ? installedPackage.name : null;
  } catch {
    installedVersion = null;
    installedName = null;
  }
  const declaredLowerBound = declaredStableSdkLowerBound(declaredSpec);
  const declarationTrusted = declaredLowerBound !== null;
  const unsupportedDeclaration = declaredSpec !== null && !declarationTrusted;
  const declaredComparison = declaredLowerBound
    ? compareMcpVersions(declaredLowerBound.version, SDK_ADAPTER_VERSION) : null;
  const declaredAhead = declaredComparison !== null
    && (declaredComparison > 0 || (declaredLowerBound.exclusive && declaredComparison === 0));
  const aheadVersions = [installedVersion, lockedVersion]
    .filter((version) => compareMcpVersions(version, SDK_ADAPTER_VERSION) > 0);
  const aheadUnverified = aheadVersions.length > 0 || declaredAhead;
  const present = declarationTrusted
    && !overrideDetected
    && lockVerified
    && installedName === '@getmarrow/sdk'
    && installedVersion === SDK_ADAPTER_VERSION;
  return {
    required: true,
    present,
    declared: declaredSpec != null,
    declared_spec: declaredSpec,
    declaration_trusted: declarationTrusted,
    override_detected: overrideDetected,
    lock_verified: lockVerified,
    installed_name: installedName,
    installed_version: installedVersion,
    ahead_unverified: aheadUnverified,
    expected_version: SDK_ADAPTER_VERSION,
    install_command: present || aheadUnverified || unsupportedDeclaration
      ? null : `npm install @getmarrow/sdk@${SDK_ADAPTER_VERSION}`,
    ...(aheadUnverified ? {
      warning: 'A newer SDK version is configured or installed. Preserve it and verify its exact version and integrity against the official npm registry before changing it.',
    } : unsupportedDeclaration ? {
      warning: 'The configured SDK version range is unsupported or ambiguous. Preserve it and verify the intended version against the official npm registry before changing it.',
    } : {}),
  };
}

function defaultHarnessInstallMatrix(detection = detectEnvironment(process.cwd())) {
  const node = Boolean(detection.node);
  return HARNESS_CAPABILITY_REGISTRY.map((registryEntry) => {
    // Native Windows (F-2G): Grok is detected, never configured, and not a native_hooks host.
    const grokSkipped = registryEntry.client === 'grok' && grokHooksSkipped(detection);
    // Native Windows (F-2c): a hook host whose hooks are not written is never configured or native_hooks.
    const windowsSkip = windowsHookHost(detection, registryEntry.client);
    const entry = grokSkipped || windowsSkip ? grokWindowsRegistry(registryEntry) : registryEntry;
    const detected = detectedClient(detection) === entry.client
      || (entry.client === 'claude-code' && detection.claudeCode)
      || (entry.client === 'cursor' && detection.cursor)
      || (entry.client === 'cline' && detection.cline)
      || (entry.client === 'windsurf' && detection.windsurf)
      || (entry.client === 'gemini' && detection.gemini)
      || (entry.client === 'antigravity' && detection.antigravity)
      || (entry.client === 'grok' && detection.grok)
      || (entry.client === 'codex' && detection.codex)
      || (entry.client === 'pi' && detection.pi)
      || (entry.client === 'vscode' && detection.vscode)
      || (entry.client === 'opencode' && detection.opencode)
      || (entry.client === 'roo-code' && detection.rooCode)
      || (entry.client === 'kilo-code' && detection.kiloCode)
      || (entry.client === 'zed' && detection.zed)
      || (entry.client === 'continue' && detection.continueDev);
    const codexSettings = entry.client === 'codex' ? safeJsonObject(detection.paths.codexHooks) : null;
    const codexConfigured = Boolean(codexSettings
      && exactHookConfigured(codexSettings, 'UserPromptSubmit', CODEX_CONTEXT_HOOK_COMMAND)
      && exactHookConfigured(codexSettings, 'PreToolUse', CODEX_PRE_ACTION_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER)
      && exactHookConfigured(codexSettings, 'PostToolUse', CODEX_ACTION_RESULT_HOOK_COMMAND, CODEX_NATIVE_HOOK_MATCHER)
      && exactHookConfigured(codexSettings, 'SessionEnd', CODEX_SESSION_END_HOOK_COMMAND));
    const hostApprovals = hostApprovalHooksSupported();
    const cursorSettings = ['cursor', 'composer'].includes(entry.client) ? safeJsonObject(detection.paths.cursorHooks) : null;
    const cursorApprovalHooks = cursorSettings && hostApprovals ? cursorHostApprovalHooksConfigured(cursorSettings) : null;
    const cursorConfigured = Boolean(cursorSettings
      && exactCursorHookConfigured(cursorSettings, 'preToolUse', CURSOR_PRE_ACTION_HOOK_COMMAND, hostApprovals ? CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER : CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: hostApprovals ? CURSOR_GATE_HOOK_TIMEOUT_SECONDS : CODEX_HOOK_TIMEOUT_SECONDS, failClosed: true, async: false,
      })
      && (!cursorApprovalHooks || Object.values(cursorApprovalHooks).every(Boolean))
      && exactCursorHookConfigured(cursorSettings, 'postToolUse', CURSOR_ACTION_RESULT_HOOK_COMMAND, CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: CODEX_HOOK_TIMEOUT_SECONDS,
      })
      && exactCursorHookConfigured(cursorSettings, 'postToolUseFailure', CURSOR_ACTION_RESULT_HOOK_COMMAND, CURSOR_NATIVE_HOOK_MATCHER, {
        timeout: CODEX_HOOK_TIMEOUT_SECONDS,
      })
      && exactCursorHookConfigured(cursorSettings, 'stop', CURSOR_SESSION_END_HOOK_COMMAND, undefined, {
        timeout: CODEX_SESSION_TIMEOUT_SECONDS,
      }));
    const clinePlatform = detection.platform || process.platform;
    const clineConfigured = entry.client === 'cline'
      && clineHookContract(detection, { platform: clinePlatform }).every((hook) => exactExecutableFile(hook.path, hook.content, { platform: clinePlatform }));
    const windsurfSettings = entry.client === 'windsurf' ? safeJsonObject(detection.paths.windsurfHooks) : null;
    const windsurfConfigured = Boolean(windsurfSettings
      && WINDSURF_PRE_EVENTS.every((event) => exactWindsurfHookConfigured(
        windsurfSettings, event, WINDSURF_PRE_ACTION_HOOK_COMMAND,
      ))
      && WINDSURF_POST_EVENTS.every((event) => exactWindsurfHookConfigured(
        windsurfSettings, event, WINDSURF_ACTION_RESULT_HOOK_COMMAND,
      ))
      && exactWindsurfHookConfigured(
        windsurfSettings, 'post_cascade_response', WINDSURF_SESSION_END_HOOK_COMMAND,
      ));
    const geminiSettings = entry.client === 'gemini' ? safeJsonObject(detection.paths.geminiSettings) : null;
    const geminiConfigured = Boolean(geminiSettings
      && !geminiHooksExplicitlyDisabled(geminiSettings)
      && exactGeminiHookConfigured(
        geminiSettings, 'BeforeTool', 'marrow-before-tool', geminiPreActionCommand(hostApprovals),
        GEMINI_NATIVE_HOOK_MATCHER, GEMINI_HOOK_TIMEOUT_MS,
      )
      && (!hostApprovals || exactGeminiHookConfigured(
        geminiSettings, 'BeforeAgent', 'marrow-before-agent', GEMINI_CONTEXT_HOOK_COMMAND,
        undefined, GEMINI_HOOK_TIMEOUT_MS,
      ))
      && exactGeminiHookConfigured(
        geminiSettings, 'AfterTool', 'marrow-after-tool', GEMINI_ACTION_RESULT_HOOK_COMMAND,
        GEMINI_NATIVE_HOOK_MATCHER, GEMINI_HOOK_TIMEOUT_MS,
      )
      && exactGeminiHookConfigured(
        geminiSettings, 'AfterAgent', 'marrow-after-agent', GEMINI_SESSION_END_HOOK_COMMAND,
        undefined, GEMINI_CLOSEOUT_TIMEOUT_MS,
      ));
    const antigravityCliDetected = detection.antigravityCli ?? detection.antigravity;
    const antigravitySettings = entry.client === 'antigravity' ? safeJsonObject(detection.paths.antigravityHooks) : null;
    const antigravityIdeConfigured = Boolean(
      entry.client === 'antigravity'
      && detection.antigravityIde
      && !antigravityCliDetected
      && safeJsonObject(detection.paths.antigravityIdeMcp)?.mcpServers?.marrow,
    );
    const antigravityConfigured = antigravityIdeConfigured || (!windowsHookWriteSkipped(detection, 'antigravity') && Boolean(antigravitySettings
      && !antigravityHooksExplicitlyDisabled(antigravitySettings)
      && exactAntigravityGroupedHookConfigured(
        antigravitySettings.marrow, 'PreToolUse', ANTIGRAVITY_PRE_ACTION_HOOK_COMMAND, '*', ANTIGRAVITY_PRE_ACTION_HOOK_TIMEOUT_SECONDS,
      )
      && exactAntigravityGroupedHookConfigured(
        antigravitySettings.marrow, 'PostToolUse', ANTIGRAVITY_ACTION_RESULT_HOOK_COMMAND, '*', CODEX_HOOK_TIMEOUT_SECONDS,
      )
      && exactAntigravityFlatHookConfigured(
        antigravitySettings.marrow, 'Stop', ANTIGRAVITY_SESSION_END_HOOK_COMMAND, ANTIGRAVITY_SESSION_END_HOOK_TIMEOUT_SECONDS,
      )));
    const grokSettings = entry.client === 'grok' ? safeJsonObject(detection.paths.grokHooks) : null;
    const grokConfigured = !grokSkipped && Boolean(grokSettings
      && exactGrokHookConfigured(
        grokSettings, 'PreToolUse', GROK_PRE_ACTION_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 7,
      )
      && exactGrokHookConfigured(
        grokSettings, 'PostToolUse', GROK_ACTION_RESULT_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 5,
      )
      && exactGrokHookConfigured(
        grokSettings, 'PostToolUseFailure', GROK_ACTION_RESULT_HOOK_COMMAND, GROK_NATIVE_HOOK_MATCHER, 5,
      )
      && exactGrokHookConfigured(
        grokSettings, 'Stop', GROK_SESSION_END_HOOK_COMMAND, undefined, 3,
      )
      && !grokHasDuplicateSessionEnd(grokSettings));
    return {
      client: entry.client,
      capability_level: entry.capability_level,
      automatic: entry.automatic,
      install_surface: entry.install_surface,
      default_install: {
        mcp: true,
        instructions: true,
        sdk_passive_runtime: node,
        native_hooks: entry.capability_level === 'native_hooks' && Boolean(
          entry.client === 'claude-code' ? detection.claudeCode
            : entry.client === 'codex' ? detection.codex
            : ['cursor', 'composer'].includes(entry.client) ? detection.cursor
            : entry.client === 'cline' ? detection.cline
            : entry.client === 'windsurf' ? detection.windsurf
            : entry.client === 'gemini' ? detection.gemini
            : entry.client === 'antigravity' ? antigravityCliDetected && !windowsHookWriteSkipped(detection, 'antigravity')
            : entry.client === 'grok' ? detection.grok
            : false,
        ),
        governed_wrapper: entry.capability_level === 'governed_wrapper' && !grokSkipped && !windowsSkip,
      },
      configured_locally: windowsSkip ? false
        : entry.client === 'codex' ? codexConfigured
        : ['cursor', 'composer'].includes(entry.client) ? cursorConfigured
        : entry.client === 'cline' ? clineConfigured
        : entry.client === 'windsurf' ? windsurfConfigured
        : entry.client === 'gemini' ? geminiConfigured
        : entry.client === 'antigravity' ? antigravityConfigured
        : entry.client === 'grok' ? grokConfigured
        : detected && entry.automatic.length > 0,
      verified_passive: false,
      ...(grokSkipped ? { skipped_reason: GROK_WINDOWS_SKIP_REASON } : {}),
      ...(windowsSkip ? { skipped_reason: WINDOWS_HOOK_SKIP_REASON } : {}),
      unsupported_claim: grokSkipped
        ? GROK_WINDOWS_SKIP_NOTICE
        : windowsSkip
        ? windowsHookNotice(windowsSkip.host)
        : entry.client === 'cline'
        ? 'TaskComplete is documented as coming soon and is not configured or counted as observed coverage.'
        : entry.client === 'windsurf'
        ? 'Restricted Mode disables hooks; configuration requires restart and trust review and never verifies passive coverage.'
        : entry.client === 'gemini'
        ? 'Project hooks require restart and project fingerprint review and approval in /hooks panel; explicit hooksConfig.enabled=false is preserved and SessionEnd delivery is not claimed.'
        : entry.client === 'grok'
        ? 'Global hooks are user-toggleable; restart and /hooks inspection are required, configuration remains client-self-reported, and duplicate SessionEnd closeout is forbidden.'
        : entry.capability_level === 'event_contract'
        ? 'Needs a bounded event adapter. MCP tools remain on demand.'
        : null,
    };
  });
}

const HERMES_WRITE_LABEL = 'Hermes MCP server (mcp_servers.marrow)';

function hermesTargetIsSafe(detection) {
  try {
    assertContainedManagedTarget(detection.paths.hermesHome, detection.paths.hermesConfig);
    return true;
  } catch {
    return false;
  }
}

function derivedAgentIdsFor(root) {
  return [...SOURCE_CLIENTS].map((candidate) => stableAgentId(root, candidate));
}

// SDK use in this project: the SDK is a declared or installed dependency, or an earlier install
// already wrote Marrow's passive runtime here. Without it, no SDK file or SDK advice is written.
function sdkUseDetected(detection) {
  if (exists(detection.paths.passiveRuntime)) return true;
  if (!detection.node) return false;
  if (findUp(detection.root, [path.join('node_modules', '@getmarrow', 'sdk', 'package.json')])) return true;
  const raw = safeRead(detection.paths.packageJson);
  if (!raw) return false;
  // A package.json Marrow cannot parse is checked by hand (the SDK check says so).
  try {
    JSON.parse(raw);
  } catch {
    return /@getmarrow\/sdk/.test(raw);
  }
  return /"@getmarrow\/sdk"/.test(raw) || /@getmarrow\/sdk@/.test(raw);
}

// Hosts that read AGENTS.md. Claude Code reads CLAUDE.md and Cursor gets its own rule file, so
// a project with only those gets no AGENTS.md unless it already holds Marrow's block.
const AGENTS_MD_READERS = Object.freeze(['codex', 'windsurf', 'gemini', 'antigravity', 'cline', 'grok', 'hermes', 'openclaw', 'pi', 'opencode']);

function agentsMdWanted(detection) {
  if (AGENTS_MD_READERS.some((name) => detection[name])) return true;
  return Boolean(marrowManagedBlockInText(safeRead(detection.paths.agentsMd)));
}

function buildPlan(detection, options) {
  const client = options.client || detectedClient(detection);
  // Server-facing configuration carries only a configured agent id. Without one, the MCP
  // server, SDK and hooks let Marrow resolve the key's bound agent or the plan seat.
  const agentId = String(options.agentId || '').trim();
  const derivedAgentIds = derivedAgentIdsFor(detection.root);
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const mcpConfigOptions = {
    agentId,
    baseUrl,
    toolProfile: options.toolProfile,
    derivedAgentIds,
    allowlist: options.identityAllowlist || identityAllowlist(),
  };
  // Keep the identity this installer recorded (and, once, an owner-set home id from before it
  // recorded any) across all non-maintenance modes (--dry-run, activate, --yes, bare install,
  // update, repair, doctor); an explicit --agent-id overrides. The controller's maintenance pass
  // does not use the record.
  const update = options.update === true && options.maintenance !== true;
  if (options.maintenance !== true) {
    mcpConfigOptions.identityRecord = readIdentityRecord(detection.home);
    mcpConfigOptions.preRecordScope = {
      homeScope: identityRecordKey(detection.root) === identityRecordKey(detection.home),
      home: detection.home,
    };
    mcpConfigOptions.explicitAgentId = options.agentIdFromArg === true && Boolean(agentId);
  }
  const mcpConfigWrite = (filePath, label, extra = {}) => {
    const { defaultClient, ...writeExtra } = extra;
    const write = { type: 'json-transform', path: filePath, label, identityDivergence: [], identityKept: [], ...writeExtra };
    const targetOptions = writeExtra.root && identityRecordKey(writeExtra.root) === identityRecordKey(detection.home) && mcpConfigOptions.preRecordScope
      ? { ...mcpConfigOptions, preRecordScope: { homeScope: true, home: detection.home } }
      : mcpConfigOptions;
    write.transform = (target) => {
      write.identityDivergence = [];
      write.identityKept = [];
      write.identityRecordInvalid = false;
      return retarget(upsertMcpServerConfig(target, {
        ...targetOptions,
        ...(defaultClient ? { defaultClient } : {}),
        mcpVersion: mcpTargetVersion,
        mcpIntegrity: mcpTargetIntegrity,
        hookPlatform,
        onDivergence: (divergence) => write.identityDivergence.push(divergence),
        onKept: (kept) => write.identityKept.push(kept),
        onRecordInvalid: () => { write.identityRecordInvalid = true; },
        onApplied: (agentId) => { write.appliedAgentId = agentId; },
      }));
    };
    return write;
  };
  const mcpTargetVersion = executableMcpTarget(options).version;
  // Hooks always start the verified local MCP runtime for this exact version, never npx: when
  // that copy is missing or changed, a pre-action hook holds the call until a repair installs it.
  const hookPlatform = options.hookPlatform || detection.platform || process.platform;
  const mcpTargetIntegrity = executableMcpTarget(options).integrity;
  const windowsNodePath = hookPlatform === 'win32'
    ? (detection.windowsNodePath || resolveWindowsNodePath({ windowsNodePath: options.windowsNodePath }))
    : null;
  const windowsShimsNeeded = [];
  const registerWindowsShim = (kind, sub) => {
    if (hookPlatform !== 'win32' || !windowsNodePath) return;
    if (!windowsShimsNeeded.some((entry) => entry.kind === kind && entry.sub === sub)) {
      windowsShimsNeeded.push({ kind, sub });
    }
  };
  let windowsLauncherNeeded = false;
  // A Marrow command already in the file with the same configuration is kept byte for byte.
  const localize = (text, filePath) => localizeHookSettingsText(text, mcpTargetVersion, {
    platform: hookPlatform,
    integrity: mcpTargetIntegrity,
    previousText: filePath ? safeRead(filePath) : null,
    nodePath: windowsNodePath,
  });
  const retarget = (value) => retargetMcpPackageSpec(value, mcpTargetVersion);
  // The host-approval hook layout only for an MCP that answers those hooks.
  const hostApprovals = hostApprovalHooksSupported(mcpTargetVersion);
  const mode = options.mode === 'auto'
    ? sdkUseDetected(detection) ? 'both' : 'mcp'
    : options.mode;
  const writes = [];
  const isWithin = (dirPath, filePath) => Boolean(dirPath && filePath)
    && path.resolve(filePath).startsWith(`${path.resolve(dirPath)}${path.sep}`);

  if (mode === 'sdk' || mode === 'both') {
    writes.push({
      type: 'file',
      path: detection.paths.passiveRuntime,
      label: 'SDK passive runtime preload',
      content: passiveRuntimeSource({ agentId, baseUrl }),
    });
    writes.push({
      type: 'file',
      path: detection.paths.passiveEnv,
      label: 'Marrow passive env example',
      content: envExample({ agentId, baseUrl, client }),
      overwrite: false,
    });
  }

  if (mode === 'mcp' || mode === 'both') {
    if (detection.claudeCode && options.skipClaudeSettings !== true && !windowsHookWriteSkipped(detection, 'claude-code')) {
      if (hookPlatform === 'win32' && windowsNodePath) windowsLauncherNeeded = true;
      writes.push({
        type: 'json-transform',
        path: detection.paths.claudeSettings,
        label: 'Claude Code MCP passive hooks',
        transform: (filePath) => localize(retarget(upsertClaudeHooks(filePath, { hostApprovals })), filePath),
      });
    }
    if (detection.codex && !windowsHookWriteSkipped(detection, 'codex')) {
      if (hookPlatform === 'win32' && windowsNodePath) windowsLauncherNeeded = true;
      writes.push({
        type: 'json-transform',
        path: detection.paths.codexHooks,
        label: 'Codex native hooks',
        transform: (filePath) => localize(retarget(upsertCodexHooks(filePath)), filePath),
      });
    }
    if (detection.cline && !windowsHookWriteSkipped(detection, 'cline')) {
      if (hookPlatform === 'win32' && windowsNodePath) windowsLauncherNeeded = true;
      for (const hook of clineHookContract(detection, {
        platform: hookPlatform,
        mcpTargetVersion,
        mcpIntegrity: mcpTargetIntegrity,
        windowsNodePath,
      })) {
        writes.push({
          type: 'owned-executable',
          path: hook.path,
          label: hook.label,
          content: hook.powershell
            ? hook.content
            : localizeHookScriptText(retarget(hook.source), mcpTargetVersion, { integrity: mcpTargetIntegrity }),
          // The npx script 0.1.68 and earlier wrote is Marrow's too, and is rewritten.
          legacyContent: hook.legacyContent ? retarget(hook.legacyContent) : null,
          ...(hook.powershell ? {} : { mode: 0o755 }),
          conflict_fix: 'Move or remove the existing owner-managed Cline hook after owner review, then run npx @getmarrow/install --repair.',
        });
      }
    }
    if (detection.windsurf && !windowsHookWriteSkipped(detection, 'windsurf')) {
      if (hookPlatform === 'win32' && windowsNodePath) {
        windowsLauncherNeeded = true;
        registerWindowsShim('windsurf-pre', 'windsurf-pre-action-hook');
        registerWindowsShim('windsurf-telemetry', 'windsurf-hook');
        registerWindowsShim('windsurf-telemetry', 'windsurf-session-hook');
      }
      writes.push({
        type: 'json-transform',
        path: detection.paths.windsurfHooks,
        label: 'Windsurf native hooks',
        transform: (filePath) => localize(retarget(upsertWindsurfHooks(filePath)), filePath),
      });
    }
    if (detection.gemini && !windowsHookWriteSkipped(detection, 'gemini')) {
      if (hookPlatform === 'win32' && windowsNodePath) {
        windowsLauncherNeeded = true;
        if (hostApprovals) {
          registerWindowsShim('gemini-pre-guard', 'gemini-pre-action-hook');
          registerWindowsShim('gemini-context-guard', 'gemini-context-hook');
        } else {
          registerWindowsShim('gemini-pre', 'gemini-pre-action-hook');
        }
        registerWindowsShim('gemini-telemetry', 'gemini-hook');
        registerWindowsShim('gemini-telemetry', 'gemini-session-hook');
      }
      writes.push({
        type: 'json-transform',
        path: detection.paths.geminiSettings,
        label: 'Gemini CLI native hooks',
        transform: (filePath) => localize(retarget(upsertGeminiHooks(filePath, { hostApprovals })), filePath),
      });
    }
    if (detection.antigravityCli ?? detection.antigravity) {
      if (!windowsHookWriteSkipped(detection, 'antigravity') && (!detection.rootIsHome || options.skipHomeConfigs !== true)) {
        if (hookPlatform === 'win32' && windowsNodePath) windowsLauncherNeeded = true;
        writes.push({
          type: 'json-transform',
          path: detection.paths.antigravityHooks,
          root: detection.rootIsHome ? detection.home : detection.root,
          mode: 0o600,
          label: 'Antigravity CLI native hooks',
          transform: (filePath) => localize(retarget(upsertAntigravityHooks(filePath)), filePath),
        });
      }
      if (options.maintenance !== true) {
        const antigravityMcpInRoot = isWithin(detection.root, detection.paths.antigravityMcp);
        if (antigravityMcpInRoot || options.skipHomeConfigs !== true) {
          writes.push(mcpConfigWrite(detection.paths.antigravityMcp, 'Antigravity MCP server config', {
            root: antigravityMcpInRoot ? detection.root : detection.home,
            mode: 0o600,
            defaultClient: 'antigravity',
          }));
        }
      }
    }
    if (detection.antigravityIde && options.maintenance !== true && options.skipHomeConfigs !== true && detection.paths.antigravityIdeMcp) {
      writes.push(mcpConfigWrite(detection.paths.antigravityIdeMcp, 'Antigravity IDE MCP server config', {
        root: detection.home,
        mode: 0o600,
        defaultClient: 'antigravity',
      }));
    }
    if (detection.grok && options.skipHomeConfigs !== true && !grokHooksSkipped(detection)) {
      if (hookPlatform === 'win32' && windowsNodePath) {
        windowsLauncherNeeded = true;
        registerWindowsShim('grok-pre-guard', 'grok-pre-action-hook');
      }
      writes.push({
        type: 'managed-json-transform',
        path: detection.paths.grokHooks,
        root: detection.home,
        label: 'Grok native hooks',
        isManaged: managedGrokHooksFile,
        conflict_fix: 'Preserve or move the unmanaged owner Grok hook file after owner review, then rerun npx @getmarrow/install --repair.',
        transform: (filePath) => localize(retarget(upsertGrokHooks(filePath)), filePath),
      });
    }
    writes.push(mcpConfigWrite(detection.paths.mcpJson, 'Project MCP server config'));
    // The owner's Hermes config changes only on an explicit install or update, never from the
    // controller's background maintenance pass or sibling managed-root passes.
    // When $HERMES_HOME exists without config.yaml, initialize a minimal safe 0600 config.yaml.
    if ((detection.hermesConfig || detection.hermesHomeExists) && options.maintenance !== true && options.skipHomeConfigs !== true && hermesTargetIsSafe(detection)) {
      writes.push({
        type: 'yaml-transform',
        path: detection.paths.hermesConfig,
        root: detection.paths.hermesHome,
        ...(detection.hermesConfig ? {} : { mode: 0o600 }),
        label: HERMES_WRITE_LABEL,
        transform: (before) => planHermesMcpConfig(before, {
          mcpPackageSpec: `@getmarrow/mcp@${mcpTargetVersion}`,
          keyReference: hermesEnvHasKey(detection.paths.hermesEnv),
        }),
        conflict_fix: (reason) => `Marrow left ${detection.paths.hermesConfig} unchanged because it could not be edited safely (${reason}). Add this block under mcp_servers by hand, then restart Hermes:\n${hermesManualBlock({ mcpPackageSpec: `@getmarrow/mcp@${mcpTargetVersion}`, keyReference: hermesEnvHasKey(detection.paths.hermesEnv) })}`,
      });
    }
    if (detection.openclaw && detection.paths.openclawJson) {
      const openclawInRoot = isWithin(detection.root, detection.paths.openclawJson);
      const openclawInHome = isWithin(detection.home, detection.paths.openclawJson);
      const openclawInCustomHome = !openclawInRoot && !openclawInHome
        && detection.paths.openclawHome
        && exists(detection.paths.openclawHome)
        && isWithin(detection.paths.openclawHome, detection.paths.openclawJson);
      const openclawRoot = openclawInRoot
        ? detection.root
        : openclawInHome
          ? detection.home
          : openclawInCustomHome
            ? detection.paths.openclawHome
            : null;
      if (openclawRoot && (openclawInRoot || (options.maintenance !== true && options.skipHomeConfigs !== true))) {
        writes.push(mcpConfigWrite(detection.paths.openclawJson, 'OpenClaw MCP server config', {
          root: openclawRoot,
          ...(openclawInRoot ? {} : { mode: 0o600 }),
          defaultClient: 'openclaw',
        }));
      }
    }
    if (detection.pi && detection.paths.piMcp) {
      const piInRoot = isWithin(detection.root, detection.paths.piMcp);
      if (piInRoot || (options.maintenance !== true && options.skipHomeConfigs !== true)) {
        writes.push(mcpConfigWrite(detection.paths.piMcp, 'Pi MCP server config', {
          root: piInRoot ? detection.root : detection.home,
          ...(piInRoot ? {} : { mode: 0o600 }),
          defaultClient: 'pi',
        }));
      }
    }
    if (detection.vscode && detection.paths.vscodeMcp) {
      const vscodeWrite = {
        type: 'json-transform',
        path: detection.paths.vscodeMcp,
        label: 'VS Code MCP server config',
        identityDivergence: [],
        identityKept: [],
      };
      vscodeWrite.transform = (filePath) => {
        vscodeWrite.identityDivergence = [];
        vscodeWrite.identityKept = [];
        vscodeWrite.identityRecordInvalid = false;
        return retarget(upsertVscodeMcpConfig(filePath, {
          ...mcpConfigOptions,
          mcpVersion: mcpTargetVersion,
          mcpIntegrity: mcpTargetIntegrity,
          hookPlatform,
          onDivergence: (divergence) => vscodeWrite.identityDivergence.push(divergence),
          onKept: (kept) => vscodeWrite.identityKept.push(kept),
          onRecordInvalid: () => { vscodeWrite.identityRecordInvalid = true; },
          onApplied: (appliedId) => { vscodeWrite.appliedAgentId = appliedId; },
        }));
      };
      writes.push(vscodeWrite);
    }
    if (detection.opencode && detection.paths.opencodeJson) {
      const opencodeInRoot = isWithin(detection.root, detection.paths.opencodeJson);
      if (opencodeInRoot || (options.maintenance !== true && options.skipHomeConfigs !== true)) {
        const opencodeTargetOptions = !opencodeInRoot && mcpConfigOptions.preRecordScope
          ? { ...mcpConfigOptions, preRecordScope: { homeScope: true, home: detection.home } }
          : mcpConfigOptions;
        const opencodeWrite = {
          type: 'json-transform',
          path: detection.paths.opencodeJson,
          root: opencodeInRoot ? detection.root : detection.home,
          ...(opencodeInRoot ? {} : { mode: 0o600 }),
          label: 'OpenCode MCP server config',
          identityDivergence: [],
          identityKept: [],
        };
        opencodeWrite.transform = (filePath) => {
          opencodeWrite.identityDivergence = [];
          opencodeWrite.identityKept = [];
          opencodeWrite.identityRecordInvalid = false;
          return retarget(upsertOpenCodeMcpConfig(filePath, {
            ...opencodeTargetOptions,
            mcpVersion: mcpTargetVersion,
            mcpIntegrity: mcpTargetIntegrity,
            hookPlatform,
            onDivergence: (divergence) => opencodeWrite.identityDivergence.push(divergence),
            onKept: (kept) => opencodeWrite.identityKept.push(kept),
            onRecordInvalid: () => { opencodeWrite.identityRecordInvalid = true; },
            onApplied: (appliedId) => { opencodeWrite.appliedAgentId = appliedId; },
          }));
        };
        writes.push(opencodeWrite);
      }
    }
    if (detection.rooCode && detection.paths.rooMcp) {
      writes.push(mcpConfigWrite(detection.paths.rooMcp, 'Roo Code MCP server config', {
        defaultClient: 'roo-code',
      }));
    }
    if (detection.kiloCode && detection.paths.kiloMcp) {
      writes.push(mcpConfigWrite(detection.paths.kiloMcp, 'Kilo Code MCP server config', {
        defaultClient: 'kilo-code',
      }));
    }
    if (detection.zed && detection.paths.zedSettings) {
      const zedInRoot = isWithin(detection.root, detection.paths.zedSettings);
      if (zedInRoot || (options.maintenance !== true && options.skipHomeConfigs !== true)) {
        const zedTargetOptions = !zedInRoot && mcpConfigOptions.preRecordScope
          ? { ...mcpConfigOptions, preRecordScope: { homeScope: true, home: detection.home } }
          : mcpConfigOptions;
        const zedWrite = {
          type: 'jsonc-transform',
          path: detection.paths.zedSettings,
          root: zedInRoot ? detection.root : detection.home,
          ...(zedInRoot ? {} : { mode: 0o600 }),
          label: 'Zed MCP context server config',
          identityDivergence: [],
          identityKept: [],
          conflict_fix: (reason) => {
            const { manualBlock } = planZedSettingsWrite('', detection.paths.zedSettings, {
              ...zedTargetOptions,
              mcpVersion: mcpTargetVersion,
              mcpIntegrity: mcpTargetIntegrity,
              hookPlatform,
            });
            return `Marrow left ${detection.paths.zedSettings} unchanged because it could not be parsed safely (${reason}). Add this block to your Zed settings by hand, then restart Zed:\n${manualBlock}`;
          },
        };
        zedWrite.transform = (before) => {
          zedWrite.identityDivergence = [];
          zedWrite.identityKept = [];
          zedWrite.identityRecordInvalid = false;
          return planZedSettingsWrite(before, detection.paths.zedSettings, {
            ...zedTargetOptions,
            mcpVersion: mcpTargetVersion,
            mcpIntegrity: mcpTargetIntegrity,
            hookPlatform,
            onDivergence: (divergence) => zedWrite.identityDivergence.push(divergence),
            onKept: (kept) => zedWrite.identityKept.push(kept),
            onRecordInvalid: () => { zedWrite.identityRecordInvalid = true; },
            onApplied: (appliedId) => { zedWrite.appliedAgentId = appliedId; },
          }).plan;
        };
        writes.push(zedWrite);
      }
    }
    if (detection.continueDev && detection.paths.continueMcp) {
      const continueInRoot = isWithin(detection.root, detection.paths.continueMcp);
      if (continueInRoot || (options.maintenance !== true && options.skipHomeConfigs !== true)) {
        const continueTargetOptions = !continueInRoot && mcpConfigOptions.preRecordScope
          ? { ...mcpConfigOptions, preRecordScope: { homeScope: true, home: detection.home } }
          : mcpConfigOptions;
        const existingContinueEnv = parseContinueMcpEnv(safeRead(detection.paths.continueMcp));
        const continueWrite = {
          type: 'owned-yaml',
          path: detection.paths.continueMcp,
          root: continueInRoot ? detection.root : detection.home,
          ...(continueInRoot ? {} : { mode: 0o600 }),
          label: 'Continue.dev MCP server config',
          identityDivergence: [],
          identityKept: [],
          isManaged: isMarrowContinueYaml,
          conflict_fix: `Marrow left ${detection.paths.continueMcp} unchanged because it appears customized. Preserve or move it after review, then run npx @getmarrow/install --repair.`,
        };
        const resolvedContinue = resolveTrustedAgentId(
          detection.paths.continueMcp,
          existingContinueEnv.MARROW_FLEET_AGENT_ID,
          {
            ...continueTargetOptions,
            yaml: true,
            onDivergence: (divergence) => continueWrite.identityDivergence.push(divergence),
            onKept: (kept) => continueWrite.identityKept.push(kept),
            onRecordInvalid: () => { continueWrite.identityRecordInvalid = true; },
          },
        );
        continueWrite.appliedAgentId = resolvedContinue.recordAgentId ?? resolvedContinue.keptAgentId;
        continueWrite.content = continueMcpYaml({
          version: mcpTargetVersion,
          baseUrl,
          agentId: resolvedContinue.keptAgentId,
          toolProfile: resolveToolProfile(options.toolProfile).configured_profile,
          existingEnv: existingContinueEnv,
        });
        writes.push(continueWrite);
      }
    }
    if (detection.cursor) {
      if (!windowsHookWriteSkipped(detection, 'cursor')) {
        if (hookPlatform === 'win32' && windowsNodePath) {
          windowsLauncherNeeded = true;
          if (hostApprovals) registerWindowsShim('cursor-mcp-guard', 'cursor-pre-action-hook');
        }
        writes.push({
          type: 'json-transform',
          path: detection.paths.cursorHooks,
          label: 'Cursor native hooks',
          transform: (filePath) => localize(retarget(upsertCursorHooks(filePath, { hostApprovals })), filePath),
        });
      }
      writes.push(mcpConfigWrite(detection.paths.cursorMcp, 'Cursor MCP server config'));
    }
  }

  // AGENTS.md only for a host that reads it, an explicit --md or --both, or a file that already
  // carries Marrow's block (so its pins stay current).
  if (mode === 'md' || (options.mode === 'both') || ((mode === 'both' || mode === 'mcp') && agentsMdWanted(detection))) {
    writes.push({
      type: 'md-block',
      path: detection.paths.agentsMd,
      label: 'Agent instructions',
      block: retarget(passiveInstructions({ hostApprovals })),
    });
  }

  // CLAUDE.md: only refresh when it already carries a Marrow managed block (never create a new block).
  if ((mode === 'md' || mode === 'both' || mode === 'mcp') && marrowManagedBlockInText(safeRead(detection.paths.claudeMd))) {
    writes.push({
      type: 'md-block',
      path: detection.paths.claudeMd,
      label: 'Claude agent instructions',
      block: retarget(passiveInstructions({ hostApprovals })),
    });
  }

  if (detection.cursor && (mode === 'md' || mode === 'both' || mode === 'mcp')) {
    writes.push({
      type: 'file',
      path: detection.paths.cursorRules,
      label: 'Cursor Marrow rule',
      content: retarget(passiveInstructions({ hostApprovals })).replace(/<!--[^>]+-->/g, '').trim() + '\n',
    });
  }

  if ((detection.vscode || marrowManagedBlockInText(safeRead(detection.paths.copilotInstructions)))
    && (mode === 'md' || mode === 'both' || mode === 'mcp')) {
    writes.push({
      type: 'md-block',
      path: detection.paths.copilotInstructions,
      label: 'GitHub Copilot instructions',
      block: retarget(passiveInstructions({ hostApprovals })),
    });
  }

  if ((detection.rooCode || marrowManagedBlockInText(safeRead(detection.paths.rooRules)))
    && (mode === 'md' || mode === 'both' || mode === 'mcp')) {
    writes.push({
      type: 'md-block',
      path: detection.paths.rooRules,
      label: 'Roo Code instructions',
      block: retarget(passiveInstructions({ hostApprovals })),
    });
  }

  if ((detection.kiloCode || marrowManagedBlockInText(safeRead(detection.paths.kiloRules)))
    && (mode === 'md' || mode === 'both' || mode === 'mcp')) {
    writes.push({
      type: 'md-block',
      path: detection.paths.kiloRules,
      label: 'Kilo Code instructions',
      block: retarget(passiveInstructions({ hostApprovals })),
    });
  }

  // Native Windows: if hooks could not be written safely (e.g. unsafe node.exe path), report skipped_hosts cleanly.
  const skippedHosts = mode === 'mcp' || mode === 'both'
    ? [...windowsHookSkipEntries(detection), ...(detection.grok && grokHooksSkipped(detection) ? [grokSkipEntry(detection)] : [])]
    : [];
  const updateOnly = update && options.updateOnly === true;
  // Doctor reads the same filter, only to name the hosts whose hooks are absent; it writes nothing.
  const doctorNamesAbsent = !updateOnly && options.doctor === true && options.maintenance !== true;
  const retained = updateOnly || doctorNamesAbsent ? updateWrites(writes, detection, options) : writes;
  const planned = updateOnly ? retained : writes;
  const hostOf = (write) => {
    const group = updateHostGroups(detection.paths).find((candidate) => candidate.hooks && candidate.files.includes(write.path));
    // Doctor only (`update` output is unchanged): .mcp.json is the MCP config several hosts read. It sits in the
    // Claude Code group, but doctor names Claude Code for it only when Claude Code is detected.
    if (doctorNamesAbsent && group && write.path === detection.paths.mcpJson && !detection.claudeCode) return { mcp_config_host_unknown: true };
    return group ? { host: group.host } : {};
  };
  const dropped = writes.filter((write) => !retained.includes(write)).map((write) => ({ label: write.label, path: write.path, ...hostOf(write) }));
  const skipped = updateOnly ? dropped : [];
  const absentHosts = doctorNamesAbsent ? dropped.filter((entry) => entry.host) : [];
  const absentMcpConfig = doctorNamesAbsent ? dropped.filter((entry) => entry.mcp_config_host_unknown) : [];
  const windowsLaunchers = hookPlatform === 'win32' && windowsNodePath && windowsLauncherNeeded
    ? {
      home: detection.home,
      cfg: runtimeConfig(mcpTargetVersion, { integrity: mcpTargetIntegrity }),
      shims: windowsShimsNeeded,
    }
    : null;
  return {
    mode,
    root: detection.root,
    writes: planned,
    ...(skipped.length ? { update_skipped: skipped } : {}),
    ...(skippedHosts.length ? { skipped_hosts: skippedHosts } : {}),
    ...(absentHosts.length ? { absent_hosts: absentHosts } : {}),
    ...(absentMcpConfig.length ? { absent_mcp_config: absentMcpConfig } : {}),
    mcp_target_version: mcpTargetVersion,
    host_approval_hooks: hostApprovals,
    ...(options.maintenance !== true ? { identityRecordHome: detection.home } : {}),
    ...(detection.platform === 'win32' ? { platform: 'win32' } : {}),
    ...(windowsLaunchers ? { windows_launchers: windowsLaunchers } : {}),
  };
}

// The files of each host, as `update` reads them. `hooks` is false for a host with no hook file.
function updateHostGroups(paths) {
  return [
    { host: 'Claude Code', hooks: true, files: [paths.claudeSettings, paths.mcpJson] },
    { host: 'Codex', hooks: true, files: [paths.codexHooks] },
    { host: 'Cline', hooks: true, files: [paths.clinePreToolUseHook, paths.clinePostToolUseHook, paths.clineTaskCancelHook] },
    { host: 'Windsurf', hooks: true, files: [paths.windsurfHooks] },
    { host: 'Gemini CLI', hooks: true, files: [paths.geminiSettings] },
    { host: 'Antigravity CLI', hooks: true, files: [paths.antigravityHooks, paths.antigravityMcp] },
    ...(paths.antigravityIdeMcp ? [{ host: 'Antigravity IDE', hooks: false, files: [paths.antigravityIdeMcp] }] : []),
    { host: 'Grok', hooks: true, files: [paths.grokHooks] },
    { host: 'Cursor', hooks: true, files: [paths.cursorHooks, paths.cursorMcp, paths.cursorRules] },
    { host: 'Hermes', hooks: false, files: [paths.hermesConfig] },
    ...(paths.openclawJson ? [{ host: 'OpenClaw', hooks: false, files: [paths.openclawJson] }] : []),
    ...(paths.piMcp ? [{ host: 'Pi', hooks: false, files: [paths.piMcp] }] : []),
    ...(paths.vscodeMcp ? [{ host: 'VS Code / GitHub Copilot', hooks: false, files: [paths.vscodeMcp, paths.copilotInstructions].filter(Boolean) }] : []),
    ...(paths.opencodeJson ? [{ host: 'OpenCode', hooks: false, files: [paths.opencodeJson] }] : []),
    ...(paths.rooMcp ? [{ host: 'Roo Code', hooks: false, files: [paths.rooMcp, paths.rooRules].filter(Boolean) }] : []),
    ...(paths.kiloMcp ? [{ host: 'Kilo Code', hooks: false, files: [paths.kiloMcp, paths.kiloRules].filter(Boolean) }] : []),
    ...(paths.zedSettings ? [{ host: 'Zed', hooks: false, files: [paths.zedSettings] }] : []),
    ...(paths.continueMcp ? [{ host: 'Continue.dev', hooks: false, files: [paths.continueMcp] }] : []),
  ];
}

// Doctor only: true when a host's hook or config file would still be written for a host no counted
// Marrow plugin supplies (so `--repair` stays the right fix there). The project .mcp.json is not
// counted: it is planned for any project, whichever host is used.
function uncoveredHostWrites(changes, paths, plugins) {
  const covered = new Set(plugins.filter((plugin) => plugin.counted).map((plugin) => plugin.name));
  const groups = updateHostGroups(paths).filter((group) => group.hooks && !covered.has(group.host));
  return (changes || []).some((change) => change.changed && change.path !== paths.mcpJson && groups.some((group) => group.files.includes(change.path)));
}

// Doctor, no key, a counted Marrow plugin: the plugin reads the key from ~/.marrow/env and already
// supplies the hooks, so the fix is the key path, not --repair or activate.
function pluginKeyFix(plugins) {
  const claude = plugins.some((plugin) => plugin.host === 'claude-code');
  const codex = plugins.some((plugin) => plugin.host === 'codex');
  const reload = claude && codex ? 'run /reload-plugins in Claude Code and restart Codex' : claude ? 'run /reload-plugins in Claude Code' : 'restart Codex';
  return `Put MARROW_API_KEY in ~/.marrow/env, run chmod 600 ~/.marrow/env, then ${reload}. ${pluginSuppliesSentence(plugins)}`;
}

function pluginSuppliesSentence(plugins) {
  return `The ${plugins.length > 1 ? 'plugins already supply' : 'plugin already supplies'} the hooks; do not run --repair or activate.`;
}

// Doctor, no usable key, and a key entry that is present but blank or an owner env file that cannot be used: a
// failure, never "no key yet". The line names the entry and its source, never a value.
function keyProblemLine(problem) {
  return problem.state === 'empty'
    ? `${problem.name} is set but empty in ${problem.source}`
    : `${problem.source} ${problem.reason}, so a key in it is not used`;
}

function keyProblemFix(problems, homeWritable, plugins) {
  const files = [...new Set(problems.filter((problem) => problem.state === 'unusable').map((problem) => problem.source))];
  const empty = problems.filter((problem) => problem.state === 'empty');
  const parts = [];
  if (files.length) parts.push(`${files.join(' and ')} must be a plain file you own in a mode-700 ~/.marrow (run ${homeWritable ? 'chmod go-w ~ && ' : ''}chmod 700 ~/.marrow && chmod 600 ${files.join(' ')})`);
  // A blank environment variable is unset; a blank line in a file is removed.
  for (const problem of empty) parts.push(`${problem.name} in ${problem.source} must be a real key, not blank (fill it in, or ${problem.source === 'the environment' ? 'unset it' : 'remove the line'})`);
  // With plugins supplying every host's hooks the plugin sentence ends it; otherwise --repair stays the last step.
  return plugins
    ? `${parts.join('; ')}. Then run npx -y @getmarrow/install@latest doctor. ${pluginSuppliesSentence(plugins)}`
    : `${parts.join('; ')}. Then run npx @getmarrow/install --repair.`;
}

// The word `update` refreshes what Marrow already configured: no host gets its first Marrow file,
// and an AGENTS.md without Marrow's block gets none (an explicit --md or --both still may). What
// it leaves alone is reported; `repair` (and install/activate) still write it, as before.
function updateWrites(writes, detection, options) {
  const { paths } = detection;
  const hosts = updateHostGroups(paths).map((group) => group.files);
  const carriesMarrow = (filePath) => {
    try {
      const stat = fs.lstatSync(filePath);
      return stat.isFile() && stat.size <= 2 * 1024 * 1024 && MARROW_MANAGED_TEXT_RE.test(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return false;
    }
  };
  const hasPassiveRuntime = (() => {
    try {
      const stat = fs.lstatSync(paths.passiveRuntime);
      return stat.isFile() && !stat.isSymbolicLink();
    } catch {
      return false;
    }
  })();
  // With no Marrow configuration anywhere yet, update installs as it always has.
  const hasAnyManaged = hosts.flat().some(carriesMarrow)
    || Boolean(marrowManagedBlockInText(safeRead(paths.agentsMd)))
    || Boolean(marrowManagedBlockInText(safeRead(paths.claudeMd)))
    || hasPassiveRuntime;
  if (!hasAnyManaged) return writes;
  const explicitMd = options.mode === 'md' || options.mode === 'both';
  return writes.filter((write) => {
    if (write.type === 'md-block') {
      if (write.path === paths.claudeMd) return Boolean(marrowManagedBlockInText(safeRead(write.path)));
      return explicitMd || Boolean(marrowManagedBlockInText(safeRead(write.path)));
    }
    const host = hosts.find((files) => files.includes(write.path));
    return !host || host.some(carriesMarrow);
  });
}

function assertContainedManagedTarget(root, targetPath) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedRoot || !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Refusing installer write outside project root: ${resolvedTarget}`);
  }
  if (!fs.existsSync(resolvedRoot)) throw new Error(`Project root does not exist: ${resolvedRoot}`);
  const rootStat = fs.lstatSync(resolvedRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Refusing installer write through unsafe project root: ${resolvedRoot}`);
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const relativeParent = path.relative(resolvedRoot, path.dirname(resolvedTarget));
  let current = resolvedRoot;
  for (const segment of relativeParent.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) break;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing installer write through unsafe path component: ${current}`);
    }
    const realCurrent = fs.realpathSync(current);
    if (realCurrent !== realRoot && !realCurrent.startsWith(`${realRoot}${path.sep}`)) {
      throw new Error(`Refusing installer write outside resolved project root: ${current}`);
    }
  }
  if (fs.existsSync(resolvedTarget)) {
    const targetStat = fs.lstatSync(resolvedTarget);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      throw new Error(`Refusing installer write to unsafe managed target: ${resolvedTarget}`);
    }
  }
  return { resolvedRoot, resolvedTarget };
}

// A creation mode is filtered through the process umask, so it cannot be the mode a plan
// compares against. A write that has an intended mode (`intendedMode`) sets it on the
// descriptor before the rename: the file is never visible at another mode, under any umask.
// Without one the file keeps its own mode (0600 when new) minus group and world write, so a
// rewritten file is never more open than before under any umask (the umask still only removes
// further bits).
function atomicWriteManagedFile(root, targetPath, contents, intendedMode) {
  const { resolvedTarget } = assertContainedManagedTarget(root, targetPath);
  const parent = path.dirname(resolvedTarget);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  assertContainedManagedTarget(root, resolvedTarget);
  const explicitMode = Number.isInteger(intendedMode) ? intendedMode & 0o777 : null;
  const existingMode = fs.existsSync(resolvedTarget)
    ? fs.lstatSync(resolvedTarget).mode & 0o777
    : 0o600;
  const tempPath = path.join(
    parent,
    `.${path.basename(resolvedTarget)}.marrow-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
  );
  let descriptor = -1;
  try {
    descriptor = fs.openSync(tempPath, 'wx', explicitMode === null ? existingMode & ~0o022 : 0o600);
    if (explicitMode !== null) fs.fchmodSync(descriptor, explicitMode);
    fs.writeFileSync(descriptor, contents);
    fs.closeSync(descriptor);
    descriptor = -1;
    assertContainedManagedTarget(root, resolvedTarget);
    fs.renameSync(tempPath, resolvedTarget);
  } finally {
    if (descriptor !== -1) fs.closeSync(descriptor);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
}

function applyPlan(plan, options) {
  if (!Array.isArray(plan?.writes) || plan.writes.length === 0) return [];
  const root = path.resolve(plan.root || path.dirname(plan.writes[0].path));
  for (const write of plan.writes) {
    if (write.label === 'Grok native hooks') {
      assertSafeGrokHookTarget(path.resolve(write.root), write.path, { platform: plan.platform || process.platform });
    }
    assertContainedManagedTarget(path.resolve(write.root || root), write.path);
  }
  const applyNow = Boolean(options.yes && !options.dryRun && !options.doctor);
  if (applyNow && plan.windows_launchers) {
    writeWindowsLauncher(plan.windows_launchers.home, plan.windows_launchers.cfg);
    for (const shim of plan.windows_launchers.shims || []) {
      writeWindowsShim(plan.windows_launchers.home, shim.kind, plan.windows_launchers.cfg, shim.sub);
    }
  }
  const prepared = plan.writes.map((write) => {
    const fileExists = exists(write.path);
    const before = safeRead(write.path);
    const inspectedBefore = write.type === 'md-block'
      ? marrowManagedBlockInText(before)
      : before;
    const aheadUnverifiedVersions = unverifiedAheadMcpVersions(
      mcpVersionsInText(inspectedBefore),
      plan.mcp_target_version,
    );
    const automaticRepairSuppressed = aheadUnverifiedVersions.length > 0;
    let after;
    let hookConflict = false;
    let conflictReason = null;
    let hostedEntry = false;
    let undo = null;
    if (automaticRepairSuppressed) {
      after = before;
    } else if (write.type === 'file') {
      if (write.overwrite === false && before) {
        after = before;
      } else {
        after = write.content;
      }
    } else if (write.type === 'md-block') {
      after = upsertBlock(before, write.block);
    } else if (write.type === 'json-transform') {
      after = write.transform(write.path);
      if (equivalentManagedJson(before, after)) after = before;
    } else if (write.type === 'managed-json-transform') {
      if (fileExists && !write.isManaged(write.path)) {
        after = before;
        hookConflict = true;
      } else {
        after = write.transform(write.path);
        if (equivalentManagedJson(before, after)) after = before;
      }
    } else if (write.type === 'yaml-transform' || write.type === 'jsonc-transform') {
      const planned = write.transform(before);
      if (planned.action === 'refuse') {
        after = before;
        hookConflict = true;
        conflictReason = planned.reason;
      } else {
        after = planned.action === 'update' ? planned.content : before;
        hostedEntry = planned.hosted === true;
        undo = planned.action === 'update' ? planned.undo || [] : null;
      }
    } else if (write.type === 'owned-yaml') {
      if (fileExists && before !== write.content && !write.isManaged(before)) {
        after = before;
        hookConflict = true;
      } else {
        after = write.content;
      }
    } else if (write.type === 'owned-executable') {
      // A file Marrow wrote for another pinned MCP version is still Marrow's and moves to this
      // pin; any other difference is the owner's edit and is never overwritten.
      if (fileExists && before !== write.content && !sameMarrowFile(before, [write.content, write.legacyContent].filter(Boolean))) {
        after = before;
        hookConflict = true;
      } else {
        after = write.content;
      }
    } else {
      throw new Error(`Unknown write type: ${write.type}`);
    }

    // The whole permission word, special bits included, against the exact planned mode.
    const beforeMode = fileExists ? fs.lstatSync(write.path).mode & 0o7777 : null;
    const modeChanged = !hookConflict && typeof write.mode === 'number' && beforeMode !== write.mode;
    return {
      write,
      before,
      after,
      hookConflict,
      conflictReason,
      hostedEntry,
      undo,
      modeChanged,
      automaticRepairSuppressed,
      aheadUnverifiedVersions,
      fileExists,
    };
  });

  const changes = [];
  const recordIdentities = {};
  for (const {
    write,
    before,
    after,
    hookConflict,
    conflictReason,
    hostedEntry,
    undo,
    modeChanged,
    automaticRepairSuppressed,
    aheadUnverifiedVersions,
    fileExists,
  } of prepared) {
    const contentChanged = before !== after;
    const changed = !automaticRepairSuppressed && !hookConflict && (contentChanged || modeChanged);
    const writeApplied = Boolean(options.yes && !options.dryRun && !options.doctor
      && !hookConflict && !automaticRepairSuppressed);
    changes.push({
      path: write.path,
      label: write.label,
      changed,
      applied: changed && writeApplied,
      already_present: !changed && !hookConflict && !automaticRepairSuppressed,
      hook_conflict: hookConflict,
      automatic_repair_suppressed: automaticRepairSuppressed,
      ...(automaticRepairSuppressed ? {
        ahead_unverified_versions: aheadUnverifiedVersions,
        exact_fix: mcpRegistryVerificationAction(aheadUnverifiedVersions),
      } : {}),
      ...(hookConflict ? {
        exact_fix: typeof write.conflict_fix === 'function' ? write.conflict_fix(conflictReason) : write.conflict_fix,
        ...(conflictReason ? { conflict_reason: conflictReason } : {}),
      } : {}),
      ...(hostedEntry ? { hosted_entry_preserved: true } : {}),
      // Redacted marrow-entry lines only; the file itself is never copied.
      ...(undo && contentChanged ? { undo } : {}),
      ...(write.identityDivergence?.length && changed ? { identity_divergence: write.identityDivergence } : {}),
      ...(write.identityKept?.length ? { identity_kept: write.identityKept } : {}),
      ...(write.identityRecordInvalid ? { identity_record_invalid: true } : {}),
      ...(changed ? { change_class: changeClass(write, fileExists, before, after) } : {}),
    });
    if (write.appliedAgentId !== undefined && writeApplied && !hookConflict) {
      recordIdentities[identityRecordKey(write.path)] = write.appliedAgentId;
    }
    if (contentChanged && writeApplied) {
      atomicWriteManagedFile(path.resolve(write.root || root), write.path, after, write.mode);
    }
    if (modeChanged && writeApplied) {
      assertContainedManagedTarget(path.resolve(write.root || root), write.path);
      fs.chmodSync(write.path, write.mode);
    }
  }
  if (plan.identityRecordHome && Object.keys(recordIdentities).length > 0) {
    // A record that cannot be written safely is skipped: the next update then resets as before.
    try {
      writeIdentityRecord(plan.identityRecordHome, recordIdentities);
    } catch {}
  }
  return changes;
}

// What a planned write changes, for the report: a new file, only Marrow's block, only the pinned
// MCP version (and its integrity), or Marrow's managed entries.
function changeClass(write, fileExists, before, after) {
  if (!fileExists) return 'new file';
  if (write.type === 'md-block') return 'managed block only';
  if (write.identityDivergence?.length) return 'identity reset + managed entries';
  const unpinned = (text) => String(text).replace(/sha512-[A-Za-z0-9+/=]+/g, '').replace(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, '');
  return unpinned(before) === unpinned(after) ? 'pin only' : 'managed entries';
}

// ---------------------------------------------------------------------------
// Uninstall: removes only what Marrow wrote. Every other hook, server, setting and file is kept.
// Files are read in-process and never printed; the report names paths and counts only.
// ---------------------------------------------------------------------------

// Hook groups of the Claude Code, Codex, Grok and Gemini shape:
// hooks[event] = [{ matcher?, hooks: [handler, ...] }].
function withoutMarrowGroupedHandlers(settings, isMarrowHandler) {
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return { settings, removed: 0, kept: 0 };
  let removed = 0;
  let kept = 0;
  const next = {};
  for (const [eventName, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) {
      next[eventName] = entries;
      continue;
    }
    const retained = [];
    let touched = false;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.hooks)) {
        retained.push(entry);
        kept += 1;
        continue;
      }
      const handlers = entry.hooks.filter((handler) => !isMarrowHandler(handler));
      kept += handlers.length;
      if (handlers.length === entry.hooks.length) {
        retained.push(entry);
        continue;
      }
      touched = true;
      removed += entry.hooks.length - handlers.length;
      if (handlers.length > 0) retained.push({ ...entry, hooks: handlers });
    }
    // An event that held only Marrow's entries goes away with them.
    if (touched && retained.length === 0) continue;
    next[eventName] = retained;
  }
  const result = { ...settings, hooks: next };
  if (removed > 0 && Object.keys(next).length === 0) delete result.hooks;
  return { settings: result, removed, kept };
}

// Flat hook lists of the Cursor and Windsurf shape: hooks[event] = [{ command, ... }].
function withoutMarrowFlatEntries(settings, isMarrowEntry) {
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return { settings, removed: 0, kept: 0 };
  let removed = 0;
  let kept = 0;
  const next = {};
  for (const [eventName, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) {
      next[eventName] = entries;
      continue;
    }
    const retained = entries.filter((entry) => !(entry && typeof entry === 'object' && !Array.isArray(entry) && isMarrowEntry(entry)));
    kept += retained.length;
    removed += entries.length - retained.length;
    if (retained.length === 0 && entries.length > 0) continue;
    next[eventName] = retained;
  }
  const result = { ...settings, hooks: next };
  if (removed > 0 && Object.keys(next).length === 0) delete result.hooks;
  return { settings: result, removed, kept };
}

const isMarrowCommandHandler = (handler) => Boolean(handler && typeof handler === 'object' && !Array.isArray(handler)
  && handler.type === 'command' && marrowHookSubcommand(handler.command));
const isMarrowGeminiHandler = (handler) => Boolean(handler && typeof handler === 'object' && !Array.isArray(handler)
  && (String(handler.name || '').startsWith('marrow-') || geminiMarrowHookEntrypoint(handler.command)));
const isMarrowGrokHandler = (handler) => Boolean(handler && typeof handler === 'object' && !Array.isArray(handler)
  && handler.type === 'command' && grokMarrowHookSubcommand(handler.command));

// The MCP server entry only when Marrow wrote it: npx running the published package.
function withoutMarrowMcpServer(config) {
  const servers = config?.mcpServers;
  const entry = servers && typeof servers === 'object' && !Array.isArray(servers) ? servers.marrow : null;
  if (!entry) return { config, removed: 0, kept: 0, custom: false };
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const ours = Boolean(mcpServerLaunchVersion(entry)) || (entry.command === 'npx' && args.includes('marrow-mcp')
    && args.some((arg) => /^--package=@getmarrow\/mcp(?:@[^\s]+)?$/.test(arg)));
  if (!ours) return { config, removed: 0, kept: 1, custom: true };
  const nextServers = { ...servers };
  delete nextServers.marrow;
  const result = { ...config, mcpServers: nextServers };
  if (Object.keys(nextServers).length === 0) delete result.mcpServers;
  return { config: result, removed: 1, kept: Object.keys(nextServers).length, custom: false };
}

function withoutMarrowInstructionBlock(content) {
  const block = marrowManagedBlockInText(content);
  if (!block) return { content, removed: 0 };
  const start = content.indexOf(block);
  const before = content.slice(0, start);
  const after = content.slice(start + block.length).replace(/^\n/, '');
  const head = before.trim() ? before.replace(/\n*$/, after.trim() ? '\n\n' : '\n') : '';
  return { content: `${head}${after}`, removed: 1 };
}

// Marrow-written files compare equal once the pinned MCP version is normalized.
function sameMarrowFile(actual, candidates) {
  const normalize = (value) => delocalizeHookScriptText(String(value))
    .replace(/@getmarrow\/mcp@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, '@getmarrow/mcp@<pinned>')
    .replace(/\/\.marrow\/runtime\/mcp\/\d+\.\d+\.\d+\//g, '/.marrow/runtime/mcp/<pinned>/')
    .replace(/^\$node = '[^']*'$/gm, "$node = '<node>'")
    .replace(/^\$stub = '.*'$/gm, "$stub = '<stub>'");
  const normalized = normalize(actual);
  return candidates.some((candidate) => normalize(candidate) === normalized);
}

function isMarrowMcpEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  return Boolean(mcpServerLaunchVersion(entry)) || (entry.command === 'npx' && args.includes('marrow-mcp')
    && args.some((arg) => /^--package=@getmarrow\/mcp(?:@[^\s]+)?$/.test(arg)));
}

function buildUninstallPlan(detection, options = {}) {
  const steps = [];
  const json = (filePath, label, transform, extra = {}) => steps.push({ kind: 'json', path: filePath, label, transform, ...extra });
  const mcpServer = (value) => {
    const result = withoutMarrowMcpServer(value);
    return { settings: result.config, removed: result.removed, kept: result.kept, custom: result.custom };
  };
  const vscodeMcpServer = (value) => withoutMarrowVscodeMcpServer(value, isMarrowMcpEntry);
  const opencodeMcpServer = (value) => withoutMarrowOpenCodeMcpServer(value, isMarrowMcpEntry);
  const includeGlobal = Boolean(options.global === true || options.all === true || detection.rootIsHome === true);
  json(detection.paths.claudeSettings, 'Claude Code hooks', (value) => withoutMarrowGroupedHandlers(value, isMarrowCommandHandler));
  json(detection.paths.codexHooks, 'Codex hooks', (value) => withoutMarrowGroupedHandlers(value, isMarrowCommandHandler));
  json(detection.paths.cursorHooks, 'Cursor hooks', (value) => withoutMarrowFlatEntries(value, (entry) => Boolean(cursorMarrowHookSubcommand(entry.command))));
  json(detection.paths.windsurfHooks, 'Windsurf hooks', (value) => withoutMarrowFlatEntries(value, (entry) => Boolean(windsurfMarrowHookEntrypoint(entry.command))));
  json(detection.paths.geminiSettings, 'Gemini CLI hooks', (value) => withoutMarrowGroupedHandlers(value, isMarrowGeminiHandler));
  if (!detection.rootIsHome) {
    json(path.join(detection.root, '.agents', 'hooks.json'), 'Antigravity CLI hooks', (value) => withoutMarrowAntigravityHooks(value), { removeWhenEmpty: true });
    json(path.join(detection.root, '.gemini', 'config', 'mcp_config.json'), 'Antigravity MCP server config', mcpServer);
    json(path.join(detection.root, 'openclaw.json'), 'OpenClaw MCP server config', mcpServer);
    json(path.join(detection.root, '.pi', 'mcp.json'), 'Pi MCP server config', mcpServer);
    json(path.join(detection.root, 'opencode.json'), 'OpenCode MCP server config', opencodeMcpServer);
    steps.push({ kind: 'zed-jsonc', path: path.join(detection.root, '.zed', 'settings.json'), label: 'Zed MCP context server config' });
    steps.push({ kind: 'owned-yaml', path: path.join(detection.root, '.continue', 'mcpServers', 'marrow.yaml'), label: 'Continue.dev MCP server config', isManaged: isMarrowContinueYaml });
  }
  if (includeGlobal) {
    json(detection.paths.grokHooks, 'Grok hooks', (value) => withoutMarrowGroupedHandlers(value, isMarrowGrokHandler), {
      root: detection.home,
      grok: true,
      // Marrow's own global file: deleted when nothing but Marrow's hooks was in it.
      removeWhenEmpty: true,
    });
    json(path.join(detection.home, '.gemini', 'config', 'hooks.json'), 'Antigravity CLI hooks', (value) => withoutMarrowAntigravityHooks(value), {
      root: detection.home,
      removeWhenEmpty: true,
    });
    json(path.join(detection.home, '.gemini', 'config', 'mcp_config.json'), 'Antigravity MCP server config', mcpServer, {
      root: detection.home,
    });
    json(path.join(detection.home, '.openclaw', 'openclaw.json'), 'OpenClaw MCP server config', mcpServer, {
      root: detection.home,
    });
    json(path.join(detection.home, '.pi', 'agent', 'mcp.json'), 'Pi MCP server config', mcpServer, {
      root: detection.home,
    });
    json(path.join(detection.home, '.config', 'opencode', 'opencode.json'), 'OpenCode MCP server config', opencodeMcpServer, {
      root: detection.home,
    });
    steps.push({
      kind: 'zed-jsonc',
      path: path.join(detection.home, '.config', 'zed', 'settings.json'),
      label: 'Zed MCP context server config',
      root: detection.home,
    });
    steps.push({
      kind: 'owned-yaml',
      path: path.join(detection.home, '.continue', 'mcpServers', 'marrow.yaml'),
      label: 'Continue.dev MCP server config',
      root: detection.home,
      isManaged: isMarrowContinueYaml,
    });
  }
  json(detection.paths.mcpJson, 'Project MCP server config', mcpServer);
  json(detection.paths.cursorMcp, 'Cursor MCP server config', mcpServer);
  json(detection.paths.vscodeMcp, 'VS Code MCP server config', vscodeMcpServer);
  json(detection.paths.rooMcp, 'Roo Code MCP server config', mcpServer);
  json(detection.paths.kiloMcp, 'Kilo Code MCP server config', mcpServer);
  steps.push({ kind: 'md-block', path: detection.paths.agentsMd, label: 'Agent instructions' });
  steps.push({ kind: 'md-block', path: detection.paths.copilotInstructions, label: 'GitHub Copilot instructions' });
  steps.push({ kind: 'md-block', path: detection.paths.rooRules, label: 'Roo Code instructions' });
  steps.push({ kind: 'md-block', path: detection.paths.kiloRules, label: 'Kilo Code instructions' });
  const instructionVariants = [false, true].map((hostApprovals) => passiveInstructions({ hostApprovals }).replace(/<!--[^>]+-->/g, '').trim() + '\n');
  steps.push({ kind: 'owned-file', path: detection.paths.cursorRules, label: 'Cursor Marrow rule', candidates: instructionVariants });
  const seenClinePaths = new Set();
  for (const clinePlat of [detection.platform || process.platform, 'linux', 'win32']) {
    const ext = clinePlat === 'win32' ? '.ps1' : '';
    const clineDet = {
      ...detection,
      platform: clinePlat,
      paths: {
        ...detection.paths,
        clinePreToolUseHook: path.join(detection.root, '.clinerules', 'hooks', `PreToolUse${ext}`),
        clinePostToolUseHook: path.join(detection.root, '.clinerules', 'hooks', `PostToolUse${ext}`),
        clineTaskCancelHook: path.join(detection.root, '.clinerules', 'hooks', `TaskCancel${ext}`),
      },
    };
    for (const hook of clineHookContract(clineDet, { platform: clinePlat })) {
      if (seenClinePaths.has(hook.path) || !hook.content) continue;
      seenClinePaths.add(hook.path);
      steps.push({
        kind: 'owned-file',
        path: hook.path,
        label: hook.label,
        candidates: [hook.content, hook.legacyContent].filter(Boolean),
      });
    }
  }
  return steps;
}

function uninstallFileState(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return 'unsafe';
    if (stat.size > 4 * 1024 * 1024) return 'too_large';
    return 'file';
  } catch {
    return 'missing';
  }
}

async function uninstall(options = {}) {
  const home = options.home || process.env.HOME || process.env.USERPROFILE || os.homedir();
  const detection = detectEnvironment(options.cwd || process.cwd(), { ...process.env, HOME: home, USERPROFILE: home });
  const apply = Boolean(options.yes && !options.dryRun);
  const root = path.resolve(detection.root);
  const changes = [];
  let controller = null;
  if (apply && options.controller !== false) {
    // A running controller restores missing managed hooks every five minutes; stop it first.
    try {
      const stopped = await stopProjectControllers({ root, client: detectedClient(detection), mode: 'auto' });
      controller = { stopped: stopped.stopped || 0, changed: Boolean(stopped.changed) };
    } catch {
      controller = { stopped: 0, changed: false, error: 'controller_stop_failed' };
    }
  }
  for (const step of buildUninstallPlan(detection, options)) {
    const state = uninstallFileState(step.path);
    if (state === 'missing') continue;
    const change = { path: step.path, label: step.label, removed_entries: 0, kept_entries: 0, action: 'unchanged', applied: false };
    if (state !== 'file') {
      changes.push({ ...change, action: 'skipped', reason: state === 'unsafe' ? 'not a regular file' : 'larger than 4 MB' });
      continue;
    }
    try {
      const writeRoot = step.root ? path.resolve(step.root) : root;
      if (step.grok) {
        if (!managedGrokHooksFile(step.path)) {
          changes.push({ ...change, action: 'skipped', reason: 'not managed by Marrow' });
          continue;
        }
        // Native Windows (F-2G): the same explicit skip as install; the proof below cannot pass there.
        if (grokHooksSkipped(detection)) {
          changes.push({ ...change, action: 'skipped', reason: GROK_WINDOWS_SKIP_REASON });
          continue;
        }
        assertSafeGrokHookTarget(writeRoot, step.path, { platform: detection.platform || process.platform });
      }
      assertContainedManagedTarget(writeRoot, step.path);
      const before = fs.readFileSync(step.path, 'utf8');
      if (step.kind === 'owned-file') {
        if (!sameMarrowFile(before, step.candidates)) {
          if (MARROW_MANAGED_TEXT_RE.test(before)) changes.push({ ...change, action: 'kept', reason: 'edited after Marrow wrote it' });
          continue;
        }
        change.removed_entries = 1;
        change.action = 'delete_file';
        if (apply) fs.unlinkSync(step.path);
      } else if (step.kind === 'owned-yaml') {
        if (!step.isManaged(before)) {
          if (MARROW_MANAGED_TEXT_RE.test(before)) changes.push({ ...change, action: 'kept', reason: 'edited after Marrow wrote it' });
          continue;
        }
        change.removed_entries = 1;
        change.action = 'delete_file';
        if (apply) fs.unlinkSync(step.path);
      } else if (step.kind === 'zed-jsonc') {
        const result = withoutMarrowZedContextServer(before, isMarrowMcpEntry);
        if (result.error) {
          changes.push({ ...change, action: 'skipped', reason: result.error });
          continue;
        }
        change.kept_entries = result.kept;
        if (result.custom) {
          changes.push({ ...change, action: 'kept', reason: 'custom marrow server entry' });
          continue;
        }
        if (!result.removed) continue;
        change.removed_entries = result.removed;
        change.action = 'update';
        if (apply) atomicWriteManagedFile(writeRoot, step.path, JSON.stringify(result.settings, null, 2) + '\n');
      } else if (step.kind === 'md-block') {
        const result = withoutMarrowInstructionBlock(before);
        if (!result.removed) continue;
        change.removed_entries = 1;
        change.action = result.content.trim() ? 'update' : 'delete_file';
        if (change.action === 'delete_file') change.note = 'it held only the Marrow block';
        else change.note = 'block_only';
        if (apply) {
          if (change.action === 'delete_file') fs.unlinkSync(step.path);
          else atomicWriteManagedFile(writeRoot, step.path, result.content);
        }
      } else {
        let parsed;
        try {
          // Marrow's hook commands in their canonical form, whether they start through npx or
          // the local runtime, so both are recognized and removed.
          parsed = before.trim()
            ? mapHookCommands(JSON.parse(before), (command) => delocalizeHookCommand(command, { allowAnyDigestForUninstall: true }))
            : {};
        } catch {
          changes.push({ ...change, action: 'skipped', reason: 'invalid JSON' });
          continue;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          changes.push({ ...change, action: 'skipped', reason: 'root is not a JSON object' });
          continue;
        }
        const result = step.transform(parsed);
        change.kept_entries = result.kept;
        if (result.custom) {
          changes.push({ ...change, action: 'kept', reason: 'custom marrow server entry' });
          continue;
        }
        if (!result.removed) continue;
        change.removed_entries = result.removed;
        const emptied = step.removeWhenEmpty && result.kept === 0
          && Object.keys(result.settings).every((key) => key === 'hooks');
        change.action = emptied ? 'delete_file' : 'update';
        if (apply) {
          if (emptied) fs.unlinkSync(step.path);
          else atomicWriteManagedFile(writeRoot, step.path, JSON.stringify(result.settings, null, 2) + '\n');
        }
      }
      change.applied = apply;
      changes.push(change);
    } catch (error) {
      changes.push({ ...change, action: 'skipped', reason: error instanceof Error ? error.message.slice(0, 200) : 'unsafe target' });
    }
  }
  const kept = [];
  if (exists(detection.paths.passiveRuntime)) kept.push({ path: detection.paths.passiveRuntime, reason: 'your start command may import it; remove that import first, then delete the file' });
  if (exists(detection.paths.passiveEnv)) kept.push({ path: detection.paths.passiveEnv, reason: 'it may hold your own edits; delete it when no longer needed' });
  let hermesEntry = false;
  try {
    hermesEntry = Boolean(detection.hermesConfig)
      && /(?:^|\n)mcp_servers:[\s\S]*\n[ \t]+marrow:/.test(fs.readFileSync(detection.paths.hermesConfig, 'utf8'));
  } catch {
    hermesEntry = false;
  }
  if (hermesEntry) kept.push({ path: detection.paths.hermesConfig, reason: 'remove mcp_servers.marrow by hand; uninstall never rewrites the Hermes config, which holds other servers\' settings' });
  // The local MCP runtime (~/.marrow/runtime) is shared by every project on this machine, so a
  // project uninstall keeps it. `uninstall --all` removes it too; hooks left in other projects
  // then install it again on their next start (or hold when they cannot).
  const runtime = options.all === true
    ? removeMcpRuntime(options.home || detection.home, { dryRun: !apply })
    : { removed: false, would_remove: false, kept: true, path: path.join(options.home || detection.home, '.marrow', 'runtime') };
  const removedEntries = changes.reduce((sum, change) => sum + change.removed_entries, 0);
  return {
    uninstall: {
      applied: apply,
      dry_run: !apply,
      root,
      ...homeInstallNote(root, home, 'npx -y @getmarrow/install@latest uninstall'),
      controller,
      changes,
      kept,
      runtime: runtime.removed || runtime.would_remove ? runtime : null,
      runtime_kept: runtime.kept === true && fs.existsSync(runtime.path) ? runtime.path : null,
      removed_entries: removedEntries,
      next_step: apply
        ? 'Restart the agent hosts so they stop loading the removed hooks and MCP server.'
        : removedEntries > 0 || runtime.would_remove
        ? 'Nothing was changed. Run npx @getmarrow/install uninstall --yes to remove these Marrow entries.'
        : 'Nothing to remove.',
    },
  };
}

function printUninstallReport(report, sink = (text) => process.stdout.write(text)) {
  const result = report.uninstall;
  const where = (filePath) => (filePath.startsWith(`${result.root}${path.sep}`) ? path.relative(result.root, filePath) : filePath);
  const entries = (count) => `${count} Marrow entr${count === 1 ? 'y' : 'ies'}`;
  sink(`Marrow uninstall${result.applied ? '' : ' (preview)'}: ${entries(result.removed_entries)} ${result.applied ? 'removed' : 'to remove'}.\n`);
  for (const change of result.changes) {
    if (change.action === 'update' && change.note) sink(`- ${where(change.path)}: ${result.applied ? 'removed' : 'would remove'} the Marrow block; your text is kept.\n`);
    else if (change.action === 'update') sink(`- ${where(change.path)}: ${result.applied ? 'removed' : 'would remove'} ${entries(change.removed_entries)}; kept ${change.kept_entries} of yours.\n`);
    else if (change.action === 'delete_file') sink(`- ${where(change.path)}: ${result.applied ? 'deleted' : 'would delete'} (${change.note || 'Marrow\'s own file'}).\n`);
    else if (change.action === 'kept' || change.action === 'skipped') sink(`- ${where(change.path)}: left unchanged (${change.reason}).\n`);
  }
  for (const entry of result.kept) sink(`- ${where(entry.path)}: left in place; ${entry.reason}.\n`);
  if (result.runtime) sink(`- ${result.runtime.path}: ${result.applied ? 'removed' : 'would remove'} Marrow's local MCP runtime (Marrow hooks left in other projects install it again on their next start).\n`);
  else if (result.runtime_kept) sink(`- ${result.runtime_kept}: kept; other projects on this machine may use Marrow's local MCP runtime. Add --all to remove it too.\n`);
  if (result.controller?.stopped) sink(`Stopped ${result.controller.stopped} Marrow controller${result.controller.stopped === 1 ? '' : 's'} for this project.\n`);
  if (result.home_install) sink(result.home_install);
  sink(`${result.next_step}\n`);
}

const SELF_TEST_READ_TIMEOUT_MS = 15_000;

async function requestJson(url, options) {
  const res = await fetch(url, { signal: AbortSignal.timeout(SELF_TEST_READ_TIMEOUT_MS), ...options, redirect: 'manual' });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    const message = json.error || json.message || `HTTP ${res.status}`;
    throw refusalError(String(message), res.status, json);
  }
  return json.data || json;
}

// INS-6: an HTTP refusal as an Error. Marrow can say a key is not bound to the agent the call named
// (HTTP 409 with key_binding "unbound"); only that exact status and value set `keyBinding`, any other
// answer, casing, type or shape leaves it unset.
function refusalError(message, status, json) {
  const error = new Error(message);
  if (typeof status === 'number') error.status = status;
  const data = json && typeof json.data === 'object' && json.data !== null && !Array.isArray(json.data) ? json.data : {};
  const binding = typeof json?.key_binding === 'string' ? json.key_binding : typeof data.key_binding === 'string' ? data.key_binding : '';
  if (status === 409 && binding === 'unbound') error.keyBinding = 'unbound';
  return error;
}

const SELF_TEST_WRITE_ATTEMPTS = 3;
const SELF_TEST_RETRY_DELAY_MS = 1_000;
const SELF_TEST_MAX_RETRY_DELAY_MS = 2_000;
const SELF_TEST_TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
const SELF_TEST_ATTEMPT_TIMEOUT_MS = 10_000;
const SELF_TEST_TOTAL_TIMEOUT_MS = 25_000;

function selfTestRetryDelayMs(response, data, override) {
  if (Number.isFinite(override) && override >= 0) return override;
  const hinted = Number(data?.retry_after_ms);
  const header = Number(response?.headers?.get?.('retry-after')) * 1000;
  const delay = hinted > 0 ? hinted : header > 0 ? header : SELF_TEST_RETRY_DELAY_MS;
  return Math.min(delay, SELF_TEST_MAX_RETRY_DELAY_MS);
}

// A first write can meet a transient 5xx, or a durable "pending" acknowledgement.
// Marrow's contract is to resend the identical request with the same Idempotency-Key,
// so a retry can never create a second record. As in the MCP client, a pending
// acknowledgement is never complete, even when it names a created decision: that id
// is pinned and the final response must carry the same one.
async function selfTestWrite(url, options, { idempotencyKey, complete, retryDelayMs, attemptTimeoutMs, deadlineMs }) {
  let lastState = 'no response';
  let pinnedDecisionId = null;
  const perAttempt = Number.isFinite(attemptTimeoutMs) ? attemptTimeoutMs : SELF_TEST_ATTEMPT_TIMEOUT_MS;
  const deadline = Date.now() + (Number.isFinite(deadlineMs) ? deadlineMs : SELF_TEST_TOTAL_TIMEOUT_MS);
  for (let attempt = 1; attempt <= SELF_TEST_WRITE_ATTEMPTS; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { failed: `deadline reached (last: ${lastState})` };
    let res;
    try {
      // Each attempt is bounded, and all attempts share one deadline, so a stalled service
      // can never hold the install open.
      res = await fetch(url, {
        ...options,
        headers: { ...options.headers, 'idempotency-key': idempotencyKey },
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1, Math.min(perAttempt, remaining))),
      });
    } catch (error) {
      if (error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
      lastState = 'timed out';
      continue;
    }
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 500) };
    }
    const data = json.data || json;
    if (res.ok) {
      if (data?.idempotency_key !== undefined && data.idempotency_key !== idempotencyKey) {
        throw new Error('self-test write returned a different idempotency key');
      }
      const decisionId = selfTestDecisionId(data);
      if (pinnedDecisionId && decisionId && decisionId !== pinnedDecisionId) {
        throw new Error('self-test write returned a different decision id than its pending acknowledgement');
      }
      if (data?.retryable !== true || data?.committed !== false) return complete(data);
      if (data.idempotency_key !== idempotencyKey) {
        throw new Error('self-test write returned a pending acknowledgement without its idempotency key');
      }
      if (decisionId && data.decision_state === 'created') pinnedDecisionId = decisionId;
      lastState = 'pending';
    } else if (SELF_TEST_TRANSIENT_STATUSES.has(res.status)) {
      const reason = String(json.error || json.message || '').slice(0, 200);
      lastState = reason ? `HTTP ${res.status}: ${reason}` : `HTTP ${res.status}`;
    } else {
      throw refusalError(String(json.error || json.message || `HTTP ${res.status}`), res.status, json);
    }
    if (attempt < SELF_TEST_WRITE_ATTEMPTS) {
      const wait = Math.min(selfTestRetryDelayMs(res, data, retryDelayMs), Math.max(0, deadline - Date.now()));
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return { failed: lastState };
}

function selfTestDecisionId(data) {
  const decisionId = data?.decision_id || data?.decisionId;
  return typeof decisionId === 'string' && decisionId ? decisionId : undefined;
}

// How the isolated loop-guard self-test starts the pinned MCP (F-2b + 0.1.86 local runtime).
// Prefers the verified local runtime copy (~/.marrow/runtime/mcp/<ver>/node_modules/@getmarrow/mcp/dist/cli.js)
// when installed and integrity-verified, avoiding npx startup latency and PATH lookups. Falls back
// to `npx` (POSIX) or npm's own npx-cli.js beside node (Windows, no shell, no .cmd) when the local
// runtime is not yet installed. `platform`, `execPath`, `home`, `integrity`, and `mcpRuntime` are
// test/caller seams; a real host reads process.platform and process.execPath.
function loopGuardInvocation(version, {
  platform = process.platform,
  execPath = process.execPath,
  home = null,
  integrity = null,
  mcpRuntime = null,
} = {}) {
  let localBin = null;
  if (mcpRuntime && mcpRuntime.version === version && ['present', 'installed', 'verified'].includes(mcpRuntime.state) && typeof mcpRuntime.bin === 'string' && mcpRuntime.bin) {
    try {
      if (fs.statSync(mcpRuntime.bin).isFile()) localBin = mcpRuntime.bin;
    } catch {
      localBin = null;
    }
  }
  if (!localBin && home) {
    const expectedIntegrity = integrity || (version === MCP_ADAPTER_VERSION ? MCP_ADAPTER_INTEGRITY : null);
    const verified = expectedIntegrity ? verifyMcpRuntime(home, version, expectedIntegrity, { platform }) : null;
    if (verified && typeof verified.bin === 'string' && verified.bin) localBin = verified.bin;
  }
  if (localBin) {
    return { command: execPath, args: [localBin, 'loop-guard-self-test'] };
  }
  const args = ['-y', `--package=@getmarrow/mcp@${version}`, 'marrow-mcp', 'loop-guard-self-test'];
  if (platform !== 'win32') return { command: 'npx', args };
  const cli = path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  let found = false;
  try {
    found = fs.statSync(cli).isFile();
  } catch {
    found = false;
  }
  if (!found) return { command: null, args, reason: `npx-cli.js was not found next to node (${cli}); repair the Node.js and npm installation, then run npx @getmarrow/install --repair` };
  return { command: execPath, args: [cli, ...args] };
}

function runLoopGuardSelfTest(options = {}) {
  const target = executableMcpTarget(options);
  const runtimeHome = options.home || process.env.HOME || process.env.USERPROFILE || os.homedir();
  const planned = loopGuardInvocation(target.version, {
    platform: options.loopGuardPlatform,
    execPath: options.loopGuardExecPath,
    home: runtimeHome,
    integrity: target.integrity || null,
    mcpRuntime: options.mcpRuntime || null,
  });
  if (!planned.command) throw new Error(`MCP ${target.version} isolated loop-guard self-test failed: ${planned.reason}`);
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'marrow-install-loop-guard-'));
  const { command, args } = planned;
  try {
    const invocation = {
      command,
      args,
      cwd: isolatedHome,
      env: {
        ...process.env,
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        MARROW_API_KEY: '',
        MARROW_KEY: '',
      },
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 16 * 1024,
    };
    const result = typeof options.loopGuardSelfTestRunner === 'function'
      ? options.loopGuardSelfTestRunner(invocation)
      : spawnSync(command, args, invocation);
    if (!result || result.error || result.status !== 0) {
      const reason = result?.error?.message || String(result?.stderr || '').trim() || `exit ${result?.status ?? 'unknown'}`;
      throw new Error(`MCP ${target.version} isolated loop-guard self-test failed: ${reason.slice(0, 300)}`);
    }
    let proof;
    try {
      proof = JSON.parse(String(result.stdout || ''));
    } catch {
      throw new Error(`MCP ${target.version} isolated loop-guard self-test returned invalid JSON`);
    }
    const valid = proof && !Array.isArray(proof)
      && proof.pass === true
      && proof.isolated === true
      && proof.live_hook_observed === false
      && proof.repeat_denied === true
      && proof.mutation_reset === true
      && proof.owner_disabled_bypass === true;
    if (!valid) throw new Error(`MCP ${target.version} isolated loop-guard self-test returned incomplete proof`);
    return {
      attempted: true,
      passed: true,
      isolated: true,
      mcp_version: target.version,
      repeat_denied: true,
      mutation_reset: true,
      owner_disabled_bypass: true,
      live_hook_observed: false,
    };
  } finally {
    fs.rmSync(isolatedHome, { recursive: true, force: true });
  }
}

// Doctor only: the pinned MCP's read-only `seatbelt-status` command. It is started as `process.execPath
// <npm's own npx-cli.js> -y --package=@getmarrow/mcp@<pin> marrow-mcp seatbelt-status`: no shell and no lookup
// of npx or node on PATH (the loop-guard self-test above still looks npx up on PATH). The script is accepted
// only at the one place npm puts it beside the node running doctor, with no link in its path and no folder
// from it up to / that another user could write (src/seatbelt-status.js resolveTrustedNpx); otherwise nothing is
// started. It runs in a fresh private empty folder, never the project, with an environment built from an
// allow-list: the key reaches it only as a fixed presence marker, never its value. The status describes this
// machine's real HOME and ~/.marrow, which the loop-guard's isolated HOME would hide. Nothing the child prints
// is echoed. Returns { mode, reasons } or null (could not check). `refusal`, when given, is filled with the base
// folder that made the run refuse and why (src/seatbelt-status.js seatbeltWhyLine); it changes nothing returned.
async function readSeatbeltStatus(options = {}, refusal = null) {
  if (options.seatbeltStatus !== true) return null;
  const target = executableMcpTarget(options);
  // options.seatbeltStatusCommand is set only by API callers (tests); no flag or variable sets it.
  const invocation = options.seatbeltStatusCommand
    ? { ...options.seatbeltStatusCommand, env: buildStatusEnv(process.env) }
    : statusInvocation({ version: target.version });
  if (!invocation) return null;
  const limits = Number.isFinite(options.seatbeltStatusTimeoutMs) ? { timeoutMs: options.seatbeltStatusTimeoutMs } : {};
  return runSeatbeltStatus(invocation, limits, refusal);
}

function isCanonicalTimestamp(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function runtimeGateVerified(runtime) {
  if (!runtime || typeof runtime !== 'object') return false;
  const gate = runtime.risk_gate;
  if (!gate || typeof gate !== 'object') return false;
  if (typeof gate.allow === 'boolean' || typeof gate.allowed === 'boolean') return true;
  const decision = typeof gate.decision === 'string' ? gate.decision.toLowerCase() : '';
  return ['allow', 'warn', 'review_required', 'block'].includes(decision);
}

// When Marrow refuses this machine's agent identity, the one command that fixes it. A key that
// is simply not bound to one agent needs nothing: Marrow resolves the agent on each call.
const IDENTITY_REFUSED_RE = /AGENT_NOT_REGISTERED|wrong_agent_id|MARROW_AGENT_SCOPE_MISMATCH|Agent-bound key cannot access another agent/i;
function identityRefusalFix(message, configuredAgentId = '') {
  if (!IDENTITY_REFUSED_RE.test(String(message || ''))) return null;
  return configuredAgentId
    ? 'unset MARROW_AGENT_ID MARROW_FLEET_AGENT_ID && npx -y @getmarrow/install@latest activate'
    : 'npx -y @getmarrow/install@latest activate  (with a key for one agent from your Marrow account saved in ~/.marrow/env, or exported as MARROW_API_KEY)';
}

// The agent Marrow resolved for this key: its single bound agent or the Free plan seat. An
// unbound key has no single agent, and a locally derived id is never substituted for it.
function serverAgentIdentity(status, runtime) {
  const identity = status?.identity && typeof status.identity === 'object' ? status.identity : {};
  const safe = (value) => (typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : '');
  const bound = Array.isArray(identity.bound_agent_ids) ? identity.bound_agent_ids.map(safe).filter(Boolean) : [];
  const fromStatus = safe(identity.agent_id) || (bound.length === 1 ? bound[0] : '');
  if (fromStatus) return { agent_id: fromStatus, source: 'server_status_identity', bound_agent_ids: bound };
  const fromRuntime = safe(runtime?.agent_id);
  if (fromRuntime) return { agent_id: fromRuntime, source: 'server_runtime', bound_agent_ids: bound };
  return { agent_id: null, source: 'unresolved', bound_agent_ids: bound };
}

// A runtime call that creates a decision leaves it open unless it is closed. The self-test
// closes its own runtime decision in the same session with the runtime authorization id as
// gate_receipt_id. A failed close is reported, never retried as a new decision.
async function closeSelfTestRuntimeDecision(baseUrl, headers, runtime, selfTestKey, options) {
  const authorization = runtime?.runtime_authorization && typeof runtime.runtime_authorization === 'object'
    ? runtime.runtime_authorization
    : {};
  const decisionId = typeof runtime?.decision_id === 'string' && runtime.decision_id
    ? runtime.decision_id
    : typeof authorization.decision_id === 'string' ? authorization.decision_id : '';
  if (!decisionId || authorization.decision_state === 'not_created') return { created: false, committed: null };
  const gateReceiptId = String(authorization.id || runtime?.gate_receipt?.id || runtime?.risk_gate?.gate_receipt_id || '');
  try {
    const closed = await selfTestWrite(`${baseUrl}/v1/agent/commit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        decision_id: decisionId,
        success: true,
        outcome: 'Marrow installer self-test runtime check responded; no action was executed.',
        ...(gateReceiptId ? { gate_receipt_id: gateReceiptId } : {}),
        proof: {
          checks: ['installer self-test runtime responded'],
          outcome: 'self-test runtime decision closed',
        },
      }),
    }, {
      idempotencyKey: `${selfTestKey}:runtime-commit`,
      complete: (data) => data,
      retryDelayMs: options.selfTestRetryDelayMs,
    attemptTimeoutMs: options.selfTestAttemptTimeoutMs,
    deadlineMs: options.selfTestDeadlineMs,
    });
    if (closed?.failed) return { created: true, decision_id: decisionId, committed: false, error: closed.failed };
    return { created: true, decision_id: decisionId, committed: closed?.committed === true };
  } catch (error) {
    return { created: true, decision_id: decisionId, committed: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function runSelfTest(options) {
  const initialProfile = initialToolProfileReport(options.toolProfile);
  if (!options.selfTest) return { skipped: true, reason: 'disabled', mcp_tool_profile: initialProfile };
  if (!options.apiKey) {
    return {
      skipped: true,
      reason: 'missing MARROW_API_KEY',
      exact_fix: 'Create a key at https://getmarrow.ai/signup, save it as MARROW_API_KEY=your_key in the owner-only ~/.marrow/env, then run chmod 700 ~/.marrow && chmod 600 ~/.marrow/env, then run npx -y @getmarrow/install@latest activate',
      mcp_tool_profile: initialProfile,
    };
  }

  const headers = {
    authorization: `Bearer ${options.apiKey}`,
    'content-type': 'application/json',
    'x-marrow-session-id': `install-${Date.now()}`,
    'x-marrow-client': options.client || sourceClient(),
    'x-marrow-package': '@getmarrow/install',
    'x-marrow-package-version': INSTALLER_ADAPTER_VERSION,
    'x-marrow-install-version': INSTALLER_ADAPTER_VERSION,
    'x-marrow-sdk-version': SDK_ADAPTER_VERSION,
    'x-marrow-mcp-version': executableMcpTarget(options).version,
  };
  // Only a configured id is sent. Without one, Marrow resolves the key's bound agent or the
  // plan seat, and the self-test reads that server answer back for activation.
  const configuredAgentId = String(options.agentId || '').trim();
  if (configuredAgentId) headers['x-marrow-agent-id'] = configuredAgentId;

  // The last check before the key leaves this process, whoever built the options.
  const baseUrl = assertSafeBaseUrl(options.baseUrl).replace(/\/+$/, '');
  const selfTestKey = `install-self-test:${crypto.randomUUID()}`;
  const think = await selfTestWrite(`${baseUrl}/v1/agent/think`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      type: 'process',
      action: 'Marrow passive install self-test: verify SDK/MCP hooks can record a harmless setup event',
      source_meta: {
        channel: 'cli',
        client: options.client || sourceClient(),
        user_intent: 'operate',
      },
    }),
  }, {
    idempotencyKey: `${selfTestKey}:think`,
    complete: (data) => selfTestDecisionId(data),
    retryDelayMs: options.selfTestRetryDelayMs,
    attemptTimeoutMs: options.selfTestAttemptTimeoutMs,
    deadlineMs: options.selfTestDeadlineMs,
  });

  const decisionId = typeof think === 'string' ? think : undefined;
  if (!decisionId) {
    throw new Error(`self-test did not return decision_id${think?.failed ? ` after ${SELF_TEST_WRITE_ATTEMPTS} attempts (last: ${think.failed})` : ''}`);
  }

  const commit = await selfTestWrite(`${baseUrl}/v1/agent/commit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      decision_id: decisionId,
      success: true,
      outcome: 'Marrow passive installer self-test completed successfully',
    }),
  }, {
    idempotencyKey: `${selfTestKey}:commit`,
    complete: (data) => data,
    retryDelayMs: options.selfTestRetryDelayMs,
    attemptTimeoutMs: options.selfTestAttemptTimeoutMs,
    deadlineMs: options.selfTestDeadlineMs,
  });
  if (commit?.failed) {
    throw new Error(`self-test commit did not complete after ${SELF_TEST_WRITE_ATTEMPTS} attempts (last: ${commit.failed})`);
  }

  const [status, context, performance, valueProof] = await Promise.all([
    requestJson(`${baseUrl}/v1/agent/status`, { headers }),
    requestJson(`${baseUrl}/v1/agent/context`, { headers })
      .catch(() => null),
    requestJson(`${baseUrl}/v1/analytics/agent-performance?period=7`, { headers })
      .catch((error) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })),
    requestJson(`${baseUrl}/v1/agent/value/proof?period_days=30`, { headers })
      .catch((error) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })),
  ]);
  const toolProfile = buildMcpToolProfileReport(
    options.toolProfile,
    status.mcp_tool_profile,
    context?.primary_tool_availability,
    Boolean(options.activation),
  );
  const runtime = await selfTestWrite(`${baseUrl}/v1/agent/runtime`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'Marrow passive install self-test: verify one-call agent runtime and outcome closure',
      type: 'process',
      role: 'general',
      response_mode: 'expanded',
      surfaces: ['workspace'],
      proof: {
        checks: ['installer self-test'],
        outcome: 'self-test outcome committed',
      },
    }),
  }, {
    idempotencyKey: `${selfTestKey}:runtime`,
    complete: (data) => data,
    retryDelayMs: options.selfTestRetryDelayMs,
    attemptTimeoutMs: options.selfTestAttemptTimeoutMs,
    deadlineMs: options.selfTestDeadlineMs,
  });
  if (runtime?.failed) {
    throw new Error(`self-test runtime did not complete after ${SELF_TEST_WRITE_ATTEMPTS} attempts (last: ${runtime.failed})`);
  }
  const runtimeDecisionClosure = await closeSelfTestRuntimeDecision(baseUrl, headers, runtime, selfTestKey, options);
  const serverIdentity = serverAgentIdentity(status, runtime);
  const activationAgentId = configuredAgentId || serverIdentity.agent_id || '';
  const activationIdentityUnresolved = Boolean(options.activation && !activationAgentId);
  const firstValueResult = await selfTestWrite(`${baseUrl}/v1/agent/first-value`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'I am about to deploy to production. What should I check first?',
      type: 'deploy',
      role: 'deploy',
      surfaces: ['production', 'deploy'],
      proof: {
        checks: ['installer first-value self-test'],
        outcome: 'first-value endpoint reached',
      },
      decision_id: decisionId,
      agent_id: activationAgentId || undefined,
      activation: options.activation && activationAgentId ? {
        ...options.activation,
        agent_id: activationAgentId,
        intervention_verified: runtimeGateVerified(runtime),
        closure_verified: true,
      } : undefined,
    }),
  }, {
    idempotencyKey: `${selfTestKey}:first-value`,
    complete: (data) => data,
    retryDelayMs: options.selfTestRetryDelayMs,
    attemptTimeoutMs: options.selfTestAttemptTimeoutMs,
    deadlineMs: options.selfTestDeadlineMs,
  });
  if (firstValueResult?.failed) {
    throw new Error(`self-test first-value did not complete after ${SELF_TEST_WRITE_ATTEMPTS} attempts (last: ${firstValueResult.failed})`);
  }
  const firstValue = firstValueResult;
  const tokenValueProof = buildTokenValueProof(valueProof);
  const firstValueSignal = buildFirstValueSignal(status, runtime, performance, firstValue, tokenValueProof);
  const installValueMoment = buildInstallValueMoment(firstValueSignal, status, runtime, performance, firstValue, tokenValueProof);
  let activationReceipt = null;
  let activationVerified = false;
  let activationProfileReceipt = null;
  if (options.activation && !activationIdentityUnresolved) {
    const activationAdapterVersion = options.activation.adapter_version || INSTALLER_ADAPTER_VERSION;
    const activationCapabilityLevel = options.activation.capability_level || 'event_contract';
    const activationExpectedHooks = Array.isArray(options.activation.expected_hooks) ? options.activation.expected_hooks : [];
    const activationConfigFingerprint = options.activation.config_fingerprint || crypto.createHash('sha256')
      .update(JSON.stringify({
        harness: options.activation.harness || options.client || 'custom',
        install_surface: options.activation.install_surface || 'unknown',
        adapter_version: activationAdapterVersion,
        expected_hooks: activationExpectedHooks,
      }))
      .digest('hex');
    activationReceipt = firstValue && firstValue.activation_receipt;
    const receiptValid = activationReceipt
      && typeof activationReceipt === 'object'
      && typeof activationReceipt.id === 'string'
      && activationReceipt.id.length > 0
      && activationReceipt.decision_id === decisionId
      && activationReceipt.agent_id === activationAgentId
      && activationReceipt.outcome_success === true
      && isCanonicalTimestamp(activationReceipt.outcome_recorded_at)
      && activationReceipt.server_confirmed === true
      && activationReceipt.capture_verified === true
      && activationReceipt.intervention_verified === true
      && activationReceipt.closure_verified === true;
    if (!receiptValid) {
      throw new Error('activation receipt did not verify the exact self-test decision, agent, runtime gate, and closed successful outcome');
    }
    let activationTelemetry;
    try {
      activationTelemetry = await requestJson(`${baseUrl}/v1/agent/integrations/events`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          // One registration per agent: two agents with the same hook configuration (a second
          // agent installed on the same project) are two events, so the second is not refused
          // as a conflicting reuse of the first agent's event id. Reruns by one agent repeat
          // the same id.
          event_id: `activation-${crypto.createHash('sha256').update(`${activationConfigFingerprint}\0${activationAgentId}`).digest('hex').slice(0, 32)}`,
          event_type: 'activation_profile_registered',
          harness: options.activation.harness,
          agent_id: activationAgentId,
          session_id: headers['x-marrow-session-id'],
          adapter_version: activationAdapterVersion,
          capability_level: activationCapabilityLevel,
          config_fingerprint: activationConfigFingerprint,
          expected_hooks: activationExpectedHooks,
          action: 'integration activation profile registered as client self-reported telemetry',
          occurred_at: new Date().toISOString(),
        }),
      });
    } catch (error) {
      const status = typeof error?.status === 'number' ? `HTTP ${error.status}` : '';
      const rawMessage = error instanceof Error ? error.message : String(error || '');
      const cleanMessage = rawMessage.replace(/[\r\n]+/g, ' ').trim().slice(0, 240);
      const detail = status && cleanMessage && !cleanMessage.startsWith(status)
        ? `${status}: ${cleanMessage}`
        : (cleanMessage || status);
      throw new Error(`activation telemetry delivery failed${detail ? ` (${detail})` : ''}; retry activate after the integration-events endpoint accepts authenticated client_self_reported telemetry`);
    }
    const telemetryAccepted = Boolean(
      activationTelemetry?.accepted === true
      && activationTelemetry?.evidence_authority === 'client_self_reported'
    );
    if (!telemetryAccepted) {
      throw new Error('activation telemetry was not acknowledged as authenticated client_self_reported delivery; update the backend/client compatibility pair, then retry activate');
    }
    // Never project response-supplied coverage or profile receipts into the install
    // result. This endpoint acknowledges bounded, authenticated client telemetry;
    // it does not certify that hooks, wrappers, or adapters continuously ran.
    activationProfileReceipt = {
      accepted: true,
      evidence_authority: 'client_self_reported',
      certified_coverage: false,
    };
    const activationPrerequisites = {
      first_value_active: firstValue?.active === true,
      runtime_gate_verified: runtimeGateVerified(runtime),
      status_enabled: (status.enabled ?? status.ok) === true,
      telemetry_accepted: telemetryAccepted,
    };
    activationVerified = Object.values(activationPrerequisites).every(Boolean);
    if (!activationVerified) {
      const missing = Object.entries(activationPrerequisites)
        .filter(([, verified]) => !verified)
        .map(([name]) => name)
        .join(',');
      throw new Error(`activation self-test prerequisites were not all verified by the server (${missing})`);
    }
  }
  return {
    skipped: false,
    mcp_tool_profile: toolProfile,
    decision_id: decisionId,
    // Only committed:true is trusted closure; anything else is reported as such.
    decision_committed: commit?.committed === true,
    active: Boolean(status.enabled ?? status.ok),
    health: status.health || null,
    last_event_at: status.last_event_at || null,
    recommended_fix: status.recommended_fix || null,
    next_action: status.next_action || null,
    auto_outcome_closure: status.auto_outcome_closure || null,
    runtime_active: runtimeGateVerified(runtime),
    runtime_exact_next_action: runtime.exact_next_action || null,
    runtime_before_you_act: runtime.before_you_act || null,
    runtime_decision_closure: runtimeDecisionClosure,
    agent_id: activationAgentId || null,
    agent_id_source: configuredAgentId ? 'configured' : serverIdentity.source,
    bound_agent_ids: serverIdentity.bound_agent_ids,
    activation_verified: activationVerified,
    activation_identity_unresolved: activationIdentityUnresolved,
    // An unbound key is fine: Marrow resolves the agent on each call, so there is nothing to fix.
    activation_exact_fix: null,
    activation_scope: options.activation ? 'server_self_test_only' : null,
    coverage_verified: false,
    passive_live: false,
    reload_required: Boolean(options.activation),
    activation_next_action: options.activation
      ? 'Restart the owning harness, then run npx @getmarrow/install@latest doctor --self-test.'
      : null,
    activation_receipt: activationReceipt,
    activation_profile_receipt: activationProfileReceipt,
    activation_coverage: null,
    first_value: firstValue && firstValue.ok !== false ? firstValue : null,
    first_value_signal: firstValueSignal,
    install_value_moment: installValueMoment,
    token_value_proof: tokenValueProof,
    client_update: status.client_update || runtime.client_update || runtime.status?.client_update || null,
    performance_proof: performance && performance.ok !== false ? {
      avoided_mistakes: performance.avoided_mistakes ?? performance.avoided_repeated_mistakes ?? 0,
      reused_winning_decisions: performance.reused_winning_decisions ?? 0,
      prevented_bad_actions: performance.prevented_bad_actions ?? 0,
      estimated_tokens_saved: tokenValueProof?.savings?.estimated_tokens_saved ?? null,
      estimated_minutes_saved: tokenValueProof?.savings?.estimated_minutes_saved ?? null,
      token_savings_available: Number(tokenValueProof?.observed?.model_calls || 0) > 0
        && Number(tokenValueProof?.savings?.estimated_tokens_saved || 0) > 0,
      token_savings_source: 'agent_model_usage_events',
      token_savings_method: tokenValueProof?.savings?.method || 'warming_up',
      token_savings_confidence: tokenValueProof?.savings?.confidence || 'none',
      reliability_score: performance.agent_reliability_score ?? null,
    } : null,
  };
}

function buildTokenValueProof(valueProof = {}) {
  const modelUsage = valueProof && valueProof.ok !== false
    ? valueProof.model_usage || valueProof.token_value_signal || valueProof
    : null;
  if (!modelUsage || typeof modelUsage !== 'object') {
    return {
      enabled: true,
      capture_default: 'on_when_sdk_mcp_or_installer_hooks_available',
      observed: { model_calls: 0, tokens: { total: 0 } },
      savings: { estimated_tokens_saved: 0, estimated_minutes_saved: 0, confidence: 'none', method: 'warming_up' },
      proof_line: 'Token usage capture is ready; no model calls have been reported yet.',
      exact_next_action: 'Keep passive token capture enabled so Marrow can attach usage proof after real model calls complete.',
    };
  }
  return modelUsage;
}

function tokenValueProofLine(tokenValueProof) {
  const calls = Number(tokenValueProof?.observed?.model_calls || 0);
  const saved = Number(tokenValueProof?.savings?.estimated_tokens_saved || 0);
  if (calls > 0 && saved > 0) {
    const method = tokenValueProof.savings?.method || 'unspecified';
    const confidence = tokenValueProof.savings?.confidence || 'unknown';
    return `Marrow observed ${calls} model call${calls === 1 ? '' : 's'} and estimates ~${saved} tokens saved (${method}, ${confidence} confidence)`;
  }
  return tokenValueProof?.proof_line || null;
}

function buildInstallValueMoment(firstValueSignal = {}, status = {}, runtime = {}, performance = {}, firstValue = {}, tokenValueProof = null) {
  if (firstValue && firstValue.ok !== false && firstValue.first_value) {
    const proof = Array.isArray(firstValue.first_value.proof) ? [...firstValue.first_value.proof] : [];
    const tokenProofLine = tokenValueProofLine(tokenValueProof);
    if (tokenProofLine && !proof.includes(tokenProofLine)) proof.push(tokenProofLine);
    return {
      headline: firstValue.headline || firstValue.first_value.headline || 'Your agent is no longer starting from zero.',
      proof,
      fleet_signal: firstValue.history_signal?.summary || 'Fresh account: Marrow will build fleet memory from this first captured outcome.',
      try_this_now: firstValue.first_value.try_this_now || 'Ask your agent: "I am about to deploy to production. What should I check first?"',
      expected_response: firstValue.first_value.expected_response || 'Marrow should answer with a risk gate, required proof, and any matching fleet lessons before the agent acts.',
      first_lesson: firstValue.first_value.first_lesson || null,
    };
  }

  const proof = firstValueSignal.value_proof || [];
  const hasFleetSignal = proof.length > 0;
  const runtimeLesson = runtime.before_you_act
    || runtime.before_you_act_injection?.message
    || runtime.exact_next_action
    || firstValueSignal.first_lesson;

  return {
    headline: 'Your agent is no longer starting from zero.',
    proof: [
      'Captured this setup decision',
      'Closed the outcome successfully',
      'Runtime gate is ' + (firstValueSignal.active ? 'active' : 'installed'),
      runtimeLesson ? 'Future risky work now gets a pre-action brief' : 'Future risky work now gets checked before action',
      tokenValueProofLine(tokenValueProof) || 'Token usage proof is active and warming up after the first model call',
    ],
    fleet_signal: hasFleetSignal
      ? 'Marrow already found signal: ' + proof.join('; ') + '.'
      : 'Fresh account: Marrow will start building fleet memory from this first captured outcome.',
    try_this_now: 'Ask your agent: "I am about to deploy to production. What should I check first?"',
    expected_response: 'Marrow should answer with a risk gate, required proof, and any matching fleet lessons before the agent acts.',
    first_lesson: runtimeLesson || 'Marrow will surface prior lessons before risky or repeated work.',
  };
}

function buildFirstValueSignal(status, runtime, performance, firstValue = {}, tokenValueProof = null) {
  if (firstValue && firstValue.ok !== false && firstValue.first_value) {
    const capture = firstValue.capture || {};
    const proof = firstValue.value_proof || {};
    const proofBits = [];
    if (Number(proof.avoided_mistakes || 0) > 0) proofBits.push(`${proof.avoided_mistakes} avoided mistake(s)`);
    if (Number(proof.reused_winning_decisions || 0) > 0) proofBits.push(`${proof.reused_winning_decisions} reused winning decision(s)`);
    if (Number(proof.prevented_bad_actions || 0) > 0) proofBits.push(`${proof.prevented_bad_actions} prevented risky action(s)`);
    const tokenProofLine = tokenValueProofLine(tokenValueProof);
    if (tokenProofLine) proofBits.push(tokenProofLine);
    return {
      active: Boolean(firstValue.active),
      headline: `Marrow active: ${(capture.surfaces || ['decisions']).join(', ')} captured.`,
      captured: capture.surfaces || ['decisions'],
      first_lesson: firstValue.first_value.first_lesson,
      value_proof: proofBits,
      next_action: firstValue.next_action?.reason || 'Keep working; Marrow will capture outcomes and reuse lessons automatically.',
    };
  }

  const capture = status.capture_coverage || {};
  const closure = status.auto_outcome_closure || {};
  const captured = [];
  if (status.enabled || capture.decisions) captured.push('decisions');
  if (capture.tools === 'detected') captured.push('tools');
  if (capture.commands === 'detected') captured.push('commands');
  if (capture.deploys === 'detected') captured.push('deploys');
  if (capture.publishes === 'detected') captured.push('publishes');
  if (closure.state) captured.push(`outcomes:${closure.state}`);

  const proof = performance && performance.ok !== false ? performance : {};
  const proofBits = [];
  if (Number(proof.avoided_mistakes || proof.avoided_repeated_mistakes || 0) > 0) proofBits.push(`${proof.avoided_mistakes || proof.avoided_repeated_mistakes} avoided mistake(s)`);
  if (Number(proof.reused_winning_decisions || 0) > 0) proofBits.push(`${proof.reused_winning_decisions} reused winning decision(s)`);
  if (Number(proof.prevented_bad_actions || 0) > 0) proofBits.push(`${proof.prevented_bad_actions} prevented risky action(s)`);
  const tokenProofLine = tokenValueProofLine(tokenValueProof);
  if (tokenProofLine) proofBits.push(tokenProofLine);

  const firstLesson = runtime.before_you_act
    || runtime.before_you_act_injection?.message
    || runtime.exact_next_action
    || status.recommended_fix
    || 'Marrow will surface prior lessons before risky or repeated work.';

  return {
    active: Boolean(status.enabled ?? status.ok),
    headline: `Marrow active: ${captured.length ? captured.join(', ') : 'decisions'} captured.`,
    captured,
    first_lesson: firstLesson,
    value_proof: proofBits,
    next_action: runtime.exact_next_action || status.next_action || 'Keep working; Marrow will capture outcomes and reuse lessons automatically.',
  };
}

// The change labels a counted Marrow plugin supplies for its host: its hooks, and for Claude Code
// the project .mcp.json server entry the plugin also provides.
const PLUGIN_SUPPLIED = Object.freeze({
  'claude-code': { host: 'Claude Code', labels: ['Claude Code MCP passive hooks', 'Project MCP server config'] },
  codex: { host: 'Codex', labels: ['Codex native hooks'] },
});

function pluginSuppliedHosts(report) {
  return (report.doctor?.agent_plugins || []).filter((plugin) => plugin.counted && Object.prototype.hasOwnProperty.call(PLUGIN_SUPPLIED, plugin.host)).map((plugin) => PLUGIN_SUPPLIED[plugin.host]);
}

// Reports whose key state was "nothing stored anywhere" with no plugin supplying the key fix (an identity, never a field:
// doctor --json and every other print stay as they were).
const KEYLESS_DOCTOR_REPORTS = new WeakSet();

// `marrow-install doctor` and `doctor --self-test`, no key stored: the way to a key first, then the local findings by name.
// The seatbelt lines and every warning are the ones printReport prints; the fix commands wait for the key.
function printKeylessDoctor(report, sink) {
  const out = typeof sink === 'function' ? sink : (text) => process.stdout.write(text);
  const doctor = report.doctor;
  const pluginLabels = new Set(pluginSuppliedHosts(report).flatMap((entry) => entry.labels));
  const missing = doctor.missingHooks.filter((label) => !pluginLabels.has(label));
  const findings = [
    [`missing hooks/config: ${missing.join('; ')}`, missing.length],
    [`possible env files: ${doctor.envHints.join(', ')}`, doctor.envHints.length],
    // F-c: the same reason and fix the keyed doctor prints for that plugin (describeAgentPlugin); the plugin fix needs no key.
    ...(doctor.agent_plugins || []).map((plugin) => [`agent plugin not counted: ${plugin.host}`, !plugin.counted, `agent plugin not counted: ${plugin.host}: ${plugin.summary}`]),
    ['hooks missing for a host', (doctor.hooks_missing_hosts || []).length],
    ['MCP config for an unknown host', (doctor.mcp_config_host_unknown || []).length],
    ['host coverage not configured', (doctor.skipped_hosts || []).length],
    ['duplicate hooks', doctor.duplicate_hooks.length],
    ['stale hooks', doctor.stale_hooks.length],
    ['SDK dependency', report.sdkDependency?.required],
    ['automatic controller', report.controller?.exact_fix],
    ['Hermes wiring', report.hermes?.exact_fix],
    ['MCP clients or configuration out of date', doctor.mcp_update_required || doctor.automatic_mcp_repair_suppressed || (doctor.ahead_unverified_versions || []).length || doctor.mcpProcesses?.healthy === false || doctor.mcpConfigurations?.healthy === false],
    [`MCP local runtime: ${report.mcp_runtime?.state}${report.mcp_runtime?.reason ? ` (${report.mcp_runtime.reason})` : ''}`, report.mcp_runtime && report.mcp_runtime.hooks_start !== 'local_runtime'],
    ['hooks still start the MCP through npx', (report.mcp_runtime?.legacy_npx_hooks || []).length],
    ['loop guard not configured', !doctor.loop_guard_configured],
    ['loop guard self-test not passed', !doctor.loop_guard_self_tested],
    ['Marrow is installed for your user account', report.home_install],
  ].filter(([, found]) => found);
  const why = seatbeltWhyLine(doctor.seatbelt);
  out([
    `Marrow passive installer ${INSTALLER_ADAPTER_VERSION}`, `Root: ${report.root}${homeFolders().includes(realFolder(report.root)) ? ' (user-wide)' : ''}`, '',
    'No Marrow key is on this machine yet.', seatbeltLine(doctor.seatbelt), ...(why ? [why] : []), '',
    ...findings.map(([name, , line]) => (line ? `- ${line}` : `- ${name} (after the key, run doctor again)`)), ...(findings.length ? [''] : []),
    `Next step: ${KEYLESS_NEXT_STEP}`,
    ...(report.warnings.length ? ['', 'Warnings:', ...report.warnings.map((warning) => `- ${warning}`)] : []), '',
  ].join('\n'));
}

function printReport(report, sink) {
  const out = typeof sink === 'function' ? sink : (text) => process.stdout.write(text);
  out(`Marrow passive installer\n`);
  out(`Root: ${report.root}${homeFolders().includes(realFolder(report.root)) ? ' (user-wide)' : ''}\n`);
  out(`Mode: ${report.mode}\n`);
  out(`Write mode: ${report.writeMode}\n\n`);
  if (report.home_install) out(report.home_install);

  if (report.activation?.requested) {
    out('Activation:\n');
    out(`- agent: ${report.activation.agent_id || 'none resolved'}${report.activation.agent_id_source ? ` (${report.activation.agent_id_source})` : ''}\n`);
    if (report.activation.exact_fix) out(`- exact fix: ${report.activation.exact_fix}\n`);
    out(`- self-test server confirmed: ${report.activation.server_confirmed ? 'yes' : 'no'}\n`);
    out(`- scope: ${report.activation.activation_scope}\n`);
    out(`- coverage verified: ${report.activation.coverage_verified ? 'yes' : 'no'}\n`);
    out(`- passive live in this process: ${report.activation.passive_live ? 'yes' : 'no'}\n`);
    out(`- reload required: ${report.activation.reload_required ? 'yes' : 'no'}\n`);
    if (report.activation.next_action) out(`- next action: ${report.activation.next_action}\n`);
    out('\n');
  }

  out('Detected:\n');
  for (const [key, value] of Object.entries(report.detected)) {
    out(`- ${key}: ${value ? 'yes' : 'no'}\n`);
  }

  // Identity decisions come first: a reset changes who the agent is to Marrow.
  const identityChanges = report.changes.filter((change) => change.identity_kept?.length || change.identity_record_invalid
    || (change.changed && change.identity_divergence?.length));
  if (identityChanges.length) {
    out('\nIdentity:\n');
    if (identityChanges.some((change) => change.identity_record_invalid)) out(`- ${IDENTITY_RECORD_INVALID_LINE}\n`);
    for (const change of identityChanges) {
      for (const kept of change.identity_kept || []) {
        out(kept.reason === 'pre_record'
          ? `- kept agent identity ${kept.value} (set before this installer recorded identities) in ${change.path}\n`
          : `- kept ${kept.field} ${kept.value} (recorded by this installer) in ${change.path}\n`);
      }
      for (const divergence of change.identity_divergence || []) {
        out(`- reset ${divergence.field} ${divergence.replaced} -> ${divergence.applied} in ${change.path}${divergence.via ? ` (${divergence.via})` : ''}\n`);
      }
    }
  }

  // Doctor only: a host whose counted Marrow plugin supplies its hooks and MCP server has nothing to write.
  const pluginSupplied = report.writeMode === 'doctor' ? pluginSuppliedHosts(report) : [];
  const pluginLabels = new Set(pluginSupplied.flatMap((entry) => entry.labels));
  out('\nPlanned changes:\n');
  for (const change of report.changes) {
    if (!change.applied && change.changed && !change.automatic_repair_suppressed && !change.hook_conflict && pluginLabels.has(change.label)) continue;
    const marker = change.automatic_repair_suppressed
      ? 'preserved unverified-ahead surface; repair suppressed'
      : change.hook_conflict ? 'preserved unmanaged owner file; review required'
      : change.applied ? 'wrote' : change.changed ? 'would write' : 'unchanged';
    out(`- ${marker}: ${change.label} (${change.path})${change.change_class ? ` [${change.change_class}]` : ''}\n`);
    if (change.changed && ['Grok native hooks', 'Codex native hooks'].includes(change.label)) {
      out(`  hook commands changed: re-review Marrow's hooks in ${change.label.split(' ')[0]} before relying on them\n`);
    }
    if (change.automatic_repair_suppressed && change.exact_fix) {
      out(`  exact verification: ${change.exact_fix}\n`);
    }
    if (change.hook_conflict && change.exact_fix) out(`  exact fix: ${change.exact_fix}\n`);
    for (const divergence of change.identity_divergence || []) {
      out(`  identity reset: ${divergence.field} ${divergence.replaced} -> ${divergence.applied}. If the previous value was intended, add it to ${divergence.field === 'MARROW_BASE_URL' ? 'MARROW_ALLOWED_BASE_URLS' : 'MARROW_ALLOWED_AGENT_IDS'} and rerun.\n`);
    }
  }
  for (const entry of pluginSupplied) {
    if (report.changes.some((change) => entry.labels.includes(change.label))) out(`- ${entry.host} hooks: supplied by the Marrow plugin (nothing to write)\n`);
  }
  const missing = groupMissingHosts(report.update_skipped);
  for (const [host, entries] of missing.hosts) {
    out(`- ${missingHooksLine(host)}\n`);
    out(`  not found: ${entries.map((entry) => `${entry.label} (${entry.path})`).join('; ')}\n`);
  }
  for (const skipped of missing.others) {
    out(`- left alone by update: ${skipped.label} (${skipped.path}) has no Marrow config; ${UPDATE_SKIPPED_FIX}\n`);
  }
  for (const skipped of report.skipped_hosts || []) {
    out(`- skipped: ${skipped.label} (${skipped.path}) [${skipped.reason}]\n`);
    out(`  ${skipped.message}\n`);
  }

  if (report.mcp_runtime) {
    const runtime = report.mcp_runtime;
    out('\nMCP local runtime:\n');
    out(`- hooks start: ${runtime.hooks_start === 'local_runtime' ? `the verified local copy of @getmarrow/mcp@${runtime.version} (${runtime.path})` : 'no verified local copy yet: Marrow hooks install the pinned copy on their next start; if npm or the registry cannot be reached they warn and let the action run, and any other failure holds it'}\n`);
    for (const filePath of runtime.legacy_npx_hooks || []) out(`- needs repair: ${filePath} still starts @getmarrow/mcp through npx\n`);
    // With a counted plugin and no installer hooks of its own to repair, the installer's hooks would run next to the plugin's.
    const pluginCounted = (report.doctor?.agent_plugins || []).some((plugin) => plugin.counted);
    if (runtime.needs_repair && pluginCounted && !(runtime.legacy_npx_hooks || []).length) out('- no installer repair is suggested here: a counted Marrow plugin runs its own launcher and hooks, and the installer\'s hooks would run next to them\n');
    else if (runtime.needs_repair) out('- repair: run npx -y @getmarrow/install@latest --repair (from a terminal outside the project, with --cwd <project folder>)\n');
    if (runtime.local_runtime_switch === 'ignored') out('- note: MARROW_LOCAL_RUNTIME=0 / --no-local-runtime are ignored; hooks never start npx\n');
    out(`- state: ${runtime.state}${runtime.reason ? ` (${runtime.reason})` : ''}\n`);
    if (runtime.removed_versions?.length) out(`- removed older versions: ${runtime.removed_versions.join(', ')}\n`);
  }
  if (report.owner_key_storage) {
    out(`\nAPI key for hosts opened outside this terminal: ${report.owner_key_storage.state}${report.owner_key_storage.path ? ` (${report.owner_key_storage.path})` : ''}\n`);
  }
  out('\nLocal session loop guard:\n');
  out(`- configured: ${report.loop_guard_configured ? 'yes' : 'no'}\n`);
  out(`- isolated self-test passed: ${report.loop_guard_self_tested ? 'yes' : 'no'}\n`);
  out(`- observed in a reloaded host: ${report.loop_guard_observed ? 'yes' : 'no'}\n`);
  if (!report.loop_guard_observed && (report.skipped_hosts || []).some((skipped) => skipped.reason === WINDOWS_HOOK_SKIP_REASON)) {
    // Native Windows (F-2c): no native hooks were written, so there is no hook to restart or trust.
    out(`- next: no native hooks were written on native Windows (see skipped above); wrap protected commands with npx @getmarrow/install run -- <command>. ${WINDOWS_PLUGIN_ROUTE}\n`);
  } else if (!report.loop_guard_observed) {
    out('- next: restart the host and complete its hook trust/review step before relying on live enforcement\n');
  }

  out('\nSelf-test:\n');
  const toolProfile = report.selfTest.mcp_tool_profile || report.toolProfile;
  if (toolProfile) {
    out(`- configured tool profile: ${toolProfile.configured_profile}\n`);
    out(`- effective tool profile: ${toolProfile.effective_profile}\n`);
    out(`- expected visible tools: ${toolProfile.expected_visible_count == null ? 'complete catalog (awaiting reloaded MCP count)' : toolProfile.expected_visible_count}\n`);
    out(`- actual visible tools: ${toolProfile.actual_visible_count == null ? 'unavailable until process reload' : toolProfile.actual_visible_count}\n`);
    out(`- visible tool names: ${toolProfile.visibility_live ? toolProfile.visible_tool_names.join(', ') : 'unavailable until process reload'}\n`);
    out(`- profile live: ${toolProfile.visibility_live ? 'yes' : 'no'}\n`);
    const projection = toolProfile.backend_entitlement_projection;
    const availability = projection?.primary_tool_availability;
    if (projection?.evidence_state === 'available' && availability?.entitlement_evidence?.state === 'available') {
      out(`- backend-projected entitled tools: ${availability.counts.entitled}\n`);
      out(`- backend-projected upgrade-required tools: ${availability.counts.upgrade_required}\n`);
      out(`- backend projection source: ${projection.source}; authorizes calls: no\n`);
    } else {
      out(`- backend-projected tools in your plan: unavailable (source: ${projection?.source || 'backend_projection_not_provided'}; non-authorizing)\n`);
    }
  }
  if (report.selfTest.skipped) {
    out(`- skipped: ${report.selfTest.reason}\n`);
    if (report.selfTest.exact_fix) out(`- exact fix: ${report.selfTest.exact_fix}\n`);
  } else {
    out(`- active: ${report.selfTest.active ? 'yes' : 'no'}\n`);
    out(`- decision_id: ${report.selfTest.decision_id}\n`);
    out(`- decision committed (trusted closure): ${report.selfTest.decision_committed ? 'yes' : 'no'}\n`);
    out(`- health: ${report.selfTest.health || 'unknown'}\n`);
    out(`- one-call runtime: ${report.selfTest.runtime_active ? 'active' : 'not verified'}\n`);
    if (report.selfTest.error) out(`- error: ${report.selfTest.error}\n`);
    if (report.selfTest.next_action) out(`- next action: ${report.selfTest.next_action}\n`);
    const update = report.selfTest.client_update;
    const notification = update?.notification_state || update?.notification;
    if (update && (update.update_available === true || update.version_status === 'unknown' || notification === 'unknown' || notification === 'version_unknown' || notification === 'security_required')) {
      out('\nMarrow client update:\n');
      out(`- priority: ${notification === 'security_required' ? 'security_required' : notification === 'recommended' ? 'recommended' : update.version_status === 'unknown' || notification === 'unknown' || notification === 'version_unknown' ? 'version_unknown' : update.priority || 'recommended'}\n`);
      out(`- installed: ${update.installed_version || update.current_version || 'unknown'}\n`);
      out(`- latest: ${update.latest_version || 'unknown'}\n`);
      out('- automatic notification: yes\n');
      out('- automatic local mutation: no; operator policy applies\n');
      if (update.owner_notice) out(`- tell owner: ${update.owner_notice}\n`);
      if (update.agent_instruction) out(`- agent instruction: ${update.agent_instruction}\n`);
      if (update.update_command || update.exact_update_command || update.auto_update_command) {
        out(`- update: ${update.auto_update_command || update.update_command || update.exact_update_command}\n`);
      }
      if (update.verification_command || update.exact_verification_command) out(`- verify: ${update.verification_command || update.exact_verification_command}\n`);
    }
    if (report.selfTest.first_value_signal) {
      out('\nFirst value:\n');
      const valueMoment = report.selfTest.install_value_moment;
      if (valueMoment) {
        out(`- ${valueMoment.headline}\n`);
        out('- First proof:\n');
        for (const proof of valueMoment.proof) out(`  - ${proof}\n`);
        out(`- ${valueMoment.fleet_signal}\n`);
        out(`- Try this now: ${valueMoment.try_this_now}\n`);
        out(`- Expected: ${valueMoment.expected_response}\n`);
      } else {
        out(`- ${report.selfTest.first_value_signal.headline}\n`);
        out(`- First useful lesson: ${report.selfTest.first_value_signal.first_lesson}\n`);
        if (report.selfTest.first_value_signal.value_proof.length) {
          out(`- Proof: ${report.selfTest.first_value_signal.value_proof.join('; ')}\n`);
        }
        out(`- Next: ${report.selfTest.first_value_signal.next_action}\n`);
      }
    }
    if (report.selfTest.token_value_proof) {
      const proof = report.selfTest.token_value_proof;
      const observed = proof.observed || {};
      const savings = proof.savings || {};
      const tokens = observed.tokens || {};
      out('\nToken value proof:\n');
      out(`- passive capture: ${proof.enabled ? 'on' : 'unknown'}\n`);
      out(`- model calls observed: ${observed.model_calls || 0}\n`);
      out(`- tokens observed: ${tokens.total || 0}\n`);
      out(`- estimated tokens saved: ${savings.estimated_tokens_saved || 0}\n`);
      if (savings.confidence) out(`- confidence: ${savings.confidence}\n`);
      if (proof.proof_line) out(`- proof: ${proof.proof_line}\n`);
      if (proof.exact_next_action) out(`- next: ${proof.exact_next_action}\n`);
    }
  }

  if (report.harnessReload && report.writeMode !== 'doctor') {
    out('\nHarness reload:\n');
    out(`- required: ${report.harnessReload.required ? 'yes' : 'no'}\n`);
    out(`- live in this process: ${report.harnessReload.live_in_this_process ? 'yes' : 'no'}\n`);
    if (report.harnessReload.required && report.harnessReload.instruction) out(`- restart: ${report.harnessReload.instruction}\n`);
    if (report.harnessReload.required && report.harnessReload.prove_command) out(`- prove after restart: ${report.harnessReload.prove_command}\n`);
  }
  if (report.firstCapture) {
    out('\nFirst capture:\n');
    out(`- client: ${report.firstCapture.client}\n`);
    out(`- capability: ${report.firstCapture.capability_level}\n`);
    if (report.firstCapture.command) out(`- command: ${report.firstCapture.command}\n`);
    out(`- ${report.firstCapture.instruction}\n`);
  }

  if (report.remediation) {
    out('\nRemediation:\n');
    out(`- attempted: ${report.remediation.attempted ? 'yes' : 'no'}\n`);
    out(`- fixed config: ${report.remediation.fixedConfig ? 'yes' : 'no'}\n`);
    out(`- self-test passed: ${report.remediation.selfTestPassed ? 'yes' : 'no'}\n`);
    if (report.remediation.message) out(`- result: ${report.remediation.message}\n`);
  }

  if (report.sdkDependency?.required) {
    out('\nSDK dependency:\n');
    out(`- @getmarrow/sdk: ${report.sdkDependency.present ? 'present' : report.sdkDependency.ahead_unverified ? 'newer version requires verification' : 'missing'}\n`);
    if (report.sdkDependency.install_command) out(`- exact fix: ${report.sdkDependency.install_command}\n`);
    if (report.sdkDependency.warning) out(`- warning: ${report.sdkDependency.warning}\n`);
  }

  if (report.hermes?.detected) {
    out('\nHermes:\n');
    out(`- MCP server entry: ${report.hermes.state}${report.hermes.config_path ? ` (${report.hermes.config_path})` : ''}\n`);
    if (report.hermes.undo?.length) {
      out(`- undo (no backup is kept because the file holds other servers' credentials; values redacted): in ${report.hermes.config_path} under mcp_servers.marrow\n`);
      for (const step of report.hermes.undo) {
        if (step.change === 'replaced') {
          out('  replace these lines:\n');
          for (const line of step.lines) out(`    ${line}\n`);
          out('  with the original lines:\n');
          for (const line of step.replaced) out(`    ${line}\n`);
        } else {
          out('  remove these added lines:\n');
          for (const line of step.lines) out(`    ${line}\n`);
        }
      }
    }
    if (report.hermes.key_source) out(`- API key source for the Hermes MCP server: ${report.hermes.key_source}\n`);
    if (report.hermes.owner_key_storage) out(`- ~/.marrow/env key storage: ${report.hermes.owner_key_storage.state}\n`);
    if (report.hermes.restart) out(`- restart: ${report.hermes.restart}\n`);
    if (report.hermes.exact_fix) out(`- exact fix: ${report.hermes.exact_fix}\n`);
  }

  out('\nAutomatic controller:\n');
  out(`- state: ${report.controller?.active ? 'active' : report.controller?.state || 'unavailable'}\n`);
  if (report.controller?.installer_version) out(`- installer version: ${report.controller.installer_version}\n`);
  if (report.controller?.restarted) out(`- restarted: ${report.controller.restarted.from_versions.join(', ')} -> ${report.controller.restarted.to_version}\n`);
  if (report.controller?.started_at) out(`- started: ${report.controller.started_at}\n`);
  if (report.controller?.reason) out(`- reason: ${report.controller.reason}\n`);
  if (report.controller?.exact_fix) out(`- exact fix: ${report.controller.exact_fix}\n`);

  if (report.lifecycle_spool_auto_drain?.attempted) {
    const ad = report.lifecycle_spool_auto_drain;
    out('\nLifecycle spool:\n');
    if (ad.drained > 0) {
      const remaining = ad.after.pending || ad.after.failed
        ? ` (${ad.after.failed} failed, ${ad.after.pending} pending remaining)`
        : ' (spool clear)';
      out(`- lifecycle spool auto-drained: ${ad.drained} event(s) delivered${remaining}\n`);
    } else if (!ad.ok) {
      out(`- lifecycle spool auto-drain: deferred (${ad.timed_out ? 'timed out' : 'will retry later'})\n`);
    } else {
      out(`- lifecycle spool auto-drain: checked (${ad.after.failed} failed, ${ad.after.pending} pending remaining)\n`);
    }
  }

  if (report.writeMode === 'doctor') {
    const liveHere = !report.harnessReload?.required
      && report.doctor.mcpProcesses?.healthy !== false
      && report.doctor.mcpConfigurations?.healthy !== false;
    const activeLabel = report.doctor.active && liveHere
      ? 'yes'
      : report.doctor.active
        ? 'server confirmed, restart required'
        : 'no';
    out('\nDoctor:\n');
    // A counted Marrow plugin with no key yet runs the seatbelt alone.
    // A key entry that is blank or unusable is a failure, never "no key yet".
    const seatbeltOnly = activeLabel === 'no' && pluginSupplied.length > 0 && !(report.doctor.key_problems || []).length
      && report.doctor.missingEnv.includes('MARROW_API_KEY') && report.doctor.seatbelt?.mode === 'seatbelt';
    out(`- Marrow active: ${seatbeltOnly ? 'seatbelt only (no key yet)' : activeLabel}\n`);
    out(`${seatbeltLine(report.doctor.seatbelt)}\n`);
    const seatbeltWhy = seatbeltWhyLine(report.doctor.seatbelt);
    if (seatbeltWhy) out(`${seatbeltWhy}\n`);
    out(`- missing env: ${report.doctor.missingEnv.length ? report.doctor.missingEnv.join(', ') : 'none'}\n`);
    if (report.doctor.envHints.length) out(`- possible env files: ${report.doctor.envHints.join(', ')}\n`);
    const missingHooks = report.doctor.missingHooks.filter((label) => !pluginLabels.has(label));
    out(`- missing hooks/config: ${missingHooks.length ? missingHooks.join('; ') : 'none'}\n`);
    for (const problem of report.doctor.key_problems || []) out(`- key problem: ${problem.summary}\n`);
    for (const host of groupMissingHosts(report.doctor.hooks_missing_hosts).hosts.keys()) out(`- ${doctorMissingHooksLine(host)}\n`);
    for (const entry of report.doctor.mcp_config_host_unknown || []) out(`- MCP config (host unknown): ${entry.file} carries no Marrow server entry. No host marker (.claude, CLAUDE.md, .cursor, .codex, ...) names a host for it, so doctor counts it as no host's coverage.\n`);
    for (const skipped of report.doctor.skipped_hosts || []) out(`- ${skipped.host} coverage: not configured (${skipped.reason}). ${skipped.message}\n`);
    const plugins = report.doctor.agent_plugins || [];
    if (!plugins.length) out('- agent plugins: none\n');
    for (const plugin of plugins) out(`- agent plugin: ${plugin.summary}\n`);
    for (const duplicate of report.doctor.duplicate_hooks || []) out(`- duplicate hooks: ${duplicate}\n`);
    for (const stale of report.doctor.stale_hooks || []) out(`- stale hooks: ${stale.file} (${stale.events.join(', ')}): ${stale.reason} Fix: ${stale.exact_fix}\n`);
    out(`- loop guard configured: ${report.doctor.loop_guard_configured ? 'yes' : 'no'}\n`);
    out(`- loop guard isolated self-test: ${report.doctor.loop_guard_self_tested ? 'passed' : 'not passed'}\n`);
    out(`- loop guard observed after reload/trust: ${report.doctor.loop_guard_observed ? 'yes' : 'no'}\n`);
    if (report.doctor.mcpProcesses?.available) {
      const processes = report.doctor.mcpProcesses;
      out(`- MCP process versions: ${processes.active_versions.length ? processes.active_versions.join(', ') : processes.active_processes ? 'unknown' : 'none'}\n`);
      out(`- stale/mixed/version-unknown MCP clients: ${processes.healthy ? 'no' : 'yes'}\n`);
      if (processes.ahead_unverified_versions.length) out(`- unverified-ahead MCP clients: ${processes.ahead_unverified_versions.join(', ')}\n`);
      if (processes.automatic_repair_suppressed) out('- automatic MCP process repair: suppressed pending official registry verification\n');
    }
    if (report.doctor.mcpConfigurations) {
      const configurations = report.doctor.mcpConfigurations;
      out(`- configured MCP versions: ${configurations.configured_versions.length ? configurations.configured_versions.join(', ') : 'none pinned'}\n`);
      out(`- stale/mixed/version-unknown MCP configuration: ${configurations.healthy ? 'no' : 'yes'}\n`);
      if (configurations.ahead_unverified_versions.length) out(`- unverified-ahead MCP configuration: ${configurations.ahead_unverified_versions.join(', ')}\n`);
      if (configurations.automatic_repair_suppressed) out('- automatic MCP configuration repair: suppressed pending official registry verification\n');
    }
    if (report.doctor.lifecycle_spool?.attention_required) {
      const sp = report.doctor.lifecycle_spool;
      const quarantineHint = sp.auth_failed > 0
        ? ` (for retired-agent auth-rejected dead letters, run: ${sp.quarantine_dead_fix || LIFECYCLE_SPOOL_QUARANTINE_DEAD_FIX})`
        : '';
      out(`- lifecycle spool backlog: ${sp.failed} failed${sp.auth_failed ? ` (${sp.auth_failed} auth-rejected)` : ''}, ${sp.pending} pending (max file ${sp.max_file_events}/${sp.capacity}). Fix: ${sp.exact_fix}${quarantineHint}\n`);
    }
    if (report.doctor.recommendedFix) out(`- recommended fix: ${report.doctor.recommendedFix}\n`);
    if (report.doctor.mcp_update_required) {
      out(`- restart once after update: ${report.doctor.restart_instruction}\n`);
      out(`- verify after restart: ${report.doctor.verification_command}\n`);
    }
    out(`- live health: ${report.doctor.healthCommand}\n`);
    const settingsRead = report.doctor.claude_settings;
    if (settingsRead) {
      const stateWords = { read: 'read', missing: 'not found', too_large: 'too large, not read' };
      out(`- Claude Code settings read: ${settingsRead.files.map((file) => `${file.label} (${stateWords[file.state] || 'unreadable'})`).join(', ')}\n`);
      const hooks = settingsRead.user_hooks;
      if (hooks && hooks.state === 'read') {
        out(`- Claude Code user-level hooks (~/.claude/settings.json): ${hooks.current + hooks.other_version} of ${hooks.expected} configured${hooks.other_version ? ` (other version: ${hooks.other_version})` : ''}\n`);
      }
    }
  }

  if (report.writeMode === 'dry-run') {
    out('\nRun with --yes to write these changes.\n');
  }

  if (report.warnings.length > 0) {
    out('\nWarnings:\n');
    for (const warning of report.warnings) {
      out(`- ${warning}\n`);
    }
  }
}

// The local controller directory is keyed by project and this id. It never leaves the machine.
// Hermes passes only PATH, HOME and locale variables to an MCP server, plus its env block.
// When neither the entry nor $HERMES_HOME/.env carries the key, the Marrow MCP server reads
// it from the owner-only ~/.marrow/env, which is written here (mode 600) only if absent.
function hermesWiringReport(detection, changes, options, planMode, selfTest = null) {
  const paths = detection.paths || {};
  if (!detection.hermes) return { detected: false, state: 'not_detected' };
  if (planMode && !['mcp', 'both'].includes(planMode)) return { detected: true, state: 'skipped_for_mode', config_path: paths.hermesConfig };
  const mcpTargetVersion = options.mcpTargetVersion || MCP_ADAPTER_VERSION;
  const blockOptions = { mcpPackageSpec: `@getmarrow/mcp@${mcpTargetVersion}`, keyReference: hermesEnvHasKey(paths.hermesEnv) };
  const change = (changes || []).find((entry) => entry.label === HERMES_WRITE_LABEL);
  if (!detection.hermesConfig && !detection.hermesHomeExists && !change) {
    return {
      detected: true,
      state: 'config_not_found',
      config_path: paths.hermesConfig,
      exact_fix: `Run Hermes once so it creates ${paths.hermesConfig}, then rerun this command, or add this block to it:\n${hermesManualBlock(blockOptions)}`,
    };
  }
  if (!change) {
    return {
      detected: true,
      state: 'refused',
      config_path: paths.hermesConfig,
      exact_fix: `Marrow left ${paths.hermesConfig} unchanged because its path is not a direct, regular owner file. Add this block under mcp_servers by hand, then restart Hermes:\n${hermesManualBlock(blockOptions)}`,
    };
  }
  if (change.hook_conflict) {
    return { detected: true, state: 'refused', config_path: change.path, reason: change.conflict_reason || null, exact_fix: change.exact_fix };
  }
  if (change.automatic_repair_suppressed) {
    return { detected: true, state: 'preserved_unverified_ahead', config_path: change.path, exact_fix: change.exact_fix };
  }
  if (change.hosted_entry_preserved) {
    return { detected: true, state: 'hosted_entry_preserved', config_path: change.path };
  }
  const state = change.applied ? 'configured' : change.changed ? 'would_configure' : 'already_configured';
  let keySource = 'owner_env_file';
  let keyStorage = null;
  const current = safeRead(change.path);
  const entryKeys = hermesMarrowEnvKeyNames(current);
  if (entryKeys.includes('MARROW_API_KEY') || entryKeys.includes('MARROW_KEY')) {
    keySource = /MARROW_API_KEY:\s*["']?\$\{MARROW_API_KEY\}/.test(current) ? 'hermes_env_reference' : 'hermes_entry';
  } else if (state !== 'would_configure' && options.yes && !options.dryRun && !options.doctor && !options.keyFromArg) {
    const keyWorked = selfTest
      ? (selfTest.skipped ? options.selfTest === false : selfTestVerdict(selfTest).passed)
      : options.selfTest === false;
    if (keyWorked) {
      keyStorage = ensureOwnerApiKey(options.home || detection.home, options.apiKey);
    }
  }
  return {
    detected: true,
    state,
    config_path: change.path,
    undo: state === 'configured' ? change.undo || [] : null,
    key_source: keySource,
    ...(keyStorage ? { owner_key_storage: { state: keyStorage.state, path: keyStorage.path } } : {}),
    restart: state === 'configured' ? 'Restart Hermes so it loads the Marrow MCP server.' : null,
  };
}

// Refreshes ALL existing Marrow-managed home-level configs (~/.claude/settings.json, ~/.claude.json,
// ~/.cursor/mcp.json, ~/.cursor/hooks.json, ~/.codex/hooks.json, ~/.windsurf/hooks.json,
// ~/.gemini/settings.json, ~/.mcp.json, ~/.gemini/config/mcp_config.json, ~/.gemini/config/hooks.json,
// ~/.gemini/antigravity/mcp_config.json, ~/.grok/hooks/marrow.json, ~/.hermes/config.yaml,
// ~/CLAUDE.md, ~/AGENTS.md) ONLY when each file already exists as a safe regular file containing
// Marrow blocks/entries.
function refreshHomeManagedConfigs(home, options = {}) {
  if (!home || options.skipHomeConfigs === true) return [];
  const resolvedHome = path.resolve(home);
  let realHome;
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const checkPlatform = options.hookPlatform || process.platform;
  try {
    const stat = fs.lstatSync(resolvedHome);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
    if (checkPlatform !== 'win32' && process.platform !== 'win32') {
      if (uid !== null && stat.uid !== uid) return [];
      if ((stat.mode & 0o002) !== 0) return [];
    }
    realHome = fs.realpathSync(resolvedHome);
  } catch {
    return [];
  }
  const handled = new Set(
    (Array.isArray(options.alreadyHandledPaths) ? options.alreadyHandledPaths : [])
      .filter(Boolean)
      .map((entry) => {
        try {
          return fs.realpathSync(entry);
        } catch {
          return path.resolve(entry);
        }
      }),
  );
  const wasHandled = (filePath) => {
    const resolved = path.resolve(filePath);
    if (handled.has(resolved)) return true;
    try {
      return handled.has(fs.realpathSync(resolved));
    } catch {
      return false;
    }
  };
  const safeHomePathOk = (filePath, { requirePrivateDir = false } = {}) => {
    const resolved = path.resolve(filePath);
    if (resolved === resolvedHome || !resolved.startsWith(`${resolvedHome}${path.sep}`)) return false;
    const relParent = path.relative(resolvedHome, path.dirname(resolved));
    let current = resolvedHome;
    for (const segment of relParent.split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      if (requirePrivateDir) {
        if (!privateDirOk(current, checkPlatform)) return false;
      } else {
        try {
          const stat = fs.lstatSync(current);
          if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
          if (checkPlatform !== 'win32' && process.platform !== 'win32') {
            if (uid !== null && stat.uid !== uid) return false;
            if ((stat.mode & 0o002) !== 0) return false;
          }
        } catch {
          return false;
        }
      }
      try {
        const realCurrent = fs.realpathSync(current);
        if (!realCurrent.startsWith(`${realHome}${path.sep}`)) return false;
      } catch {
        return false;
      }
    }
    return true;
  };
  const safeFileText = (filePath, maxBytes = 2 * 1024 * 1024, { requirePrivateDir = false } = {}) => {
    if (!safeHomePathOk(filePath, { requirePrivateDir })) return null;
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return null;
      if (checkPlatform !== 'win32' && process.platform !== 'win32') {
        if (uid !== null && stat.uid !== uid) return null;
        if ((stat.mode & 0o002) !== 0) return null;
      }
      return fs.readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
  };
  const target = executableMcpTarget(options);
  const mcpTargetVersion = target.version;
  const mcpTargetIntegrity = target.integrity;
  const hookPlatform = options.hookPlatform || process.platform;
  const hostApprovals = hostApprovalHooksSupported(mcpTargetVersion);
  const homeWinNodePath = hookPlatform === 'win32'
    ? resolveWindowsNodePath({ windowsNodePath: options.windowsNodePath })
    : null;
  const localize = (text, filePath) => localizeHookSettingsText(text, mcpTargetVersion, {
    platform: hookPlatform,
    integrity: mcpTargetIntegrity,
    previousText: filePath ? safeRead(filePath) : null,
    nodePath: homeWinNodePath,
  });
  const retarget = (value) => retargetMcpPackageSpec(value, mcpTargetVersion);
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const explicitAgentId = options.agentIdFromArg === true;
  const agentId = explicitAgentId ? String(options.agentId || '').trim() : '';
  const mcpConfigOptions = {
    agentId,
    baseUrl,
    toolProfile: options.toolProfile,
    derivedAgentIds: derivedAgentIdsFor(resolvedHome),
    allowlist: options.identityAllowlist || identityAllowlist(),
    identityRecord: readIdentityRecord(resolvedHome),
    preRecordScope: { homeScope: true, home: resolvedHome },
    explicitAgentId: explicitAgentId && Boolean(agentId),
    mcpVersion: mcpTargetVersion,
    mcpIntegrity: mcpTargetIntegrity,
    hookPlatform,
    home: resolvedHome,
  };
  const homeDetection = detectEnvironment(resolvedHome, {
    ...process.env,
    HOME: resolvedHome,
    USERPROFILE: resolvedHome,
  });
  const writes = [];
  const addMcpConfig = (filePath, label, extra = {}) => {
    if (wasHandled(filePath)) return;
    const raw = safeFileText(filePath);
    if (!raw || !MARROW_MANAGED_TEXT_RE.test(raw)) return;
    const { defaultClient, ...writeExtra } = extra;
    const write = { type: 'json-transform', path: filePath, root: resolvedHome, label, identityDivergence: [], identityKept: [], ...writeExtra };
    write.transform = (targetPath) => {
      write.identityDivergence = [];
      write.identityKept = [];
      write.identityRecordInvalid = false;
      return retarget(upsertMcpServerConfig(targetPath, {
        ...mcpConfigOptions,
        ...(defaultClient ? { defaultClient } : {}),
        onDivergence: (divergence) => write.identityDivergence.push(divergence),
        onKept: (kept) => write.identityKept.push(kept),
        onRecordInvalid: () => { write.identityRecordInvalid = true; },
        onApplied: (appliedId) => { write.appliedAgentId = appliedId; },
      }));
    };
    writes.push(write);
  };

  // 1. ~/.claude/settings.json (only when not owned by a Claude Code plugin)
  const homeClaudeSettings = path.join(resolvedHome, '.claude', 'settings.json');
  if (options.skipClaudeSettings !== true && !wasHandled(homeClaudeSettings) && !windowsHookWriteSkipped(homeDetection, 'claude-code')) {
    const raw = safeFileText(homeClaudeSettings);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      writes.push({
        type: 'json-transform',
        path: homeClaudeSettings,
        root: resolvedHome,
        label: 'Home Claude Code MCP passive hooks',
        transform: (filePath) => localize(retarget(upsertClaudeHooks(filePath, { hostApprovals })), filePath),
      });
    }
  }

  // 2. ~/.claude.json (only when it already holds a marrow MCP server entry)
  const homeClaudeJson = path.join(resolvedHome, '.claude.json');
  if (!wasHandled(homeClaudeJson)) {
    const raw = safeFileText(homeClaudeJson, 5 * 1024 * 1024);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      writes.push({
        type: 'json-transform',
        path: homeClaudeJson,
        root: resolvedHome,
        label: 'Home Claude Code MCP config',
        transform: (filePath) => retarget(upsertClaudeJsonMcpServers(filePath, mcpConfigOptions)),
      });
    }
  }

  // 3. ~/.cursor/mcp.json, ~/.mcp.json, ~/.gemini/config/mcp_config.json, ~/.gemini/antigravity/mcp_config.json,
  // ~/.openclaw/openclaw.json, ~/.pi/agent/mcp.json
  addMcpConfig(path.join(resolvedHome, '.cursor', 'mcp.json'), 'Home Cursor MCP server config');
  addMcpConfig(path.join(resolvedHome, '.mcp.json'), 'Home MCP server config');
  addMcpConfig(path.join(resolvedHome, '.gemini', 'config', 'mcp_config.json'), 'Home Antigravity MCP server config', { mode: 0o600, defaultClient: 'antigravity' });
  addMcpConfig(path.join(resolvedHome, '.gemini', 'antigravity', 'mcp_config.json'), 'Home Antigravity IDE MCP server config', { mode: 0o600, defaultClient: 'antigravity' });
  addMcpConfig(path.join(resolvedHome, '.openclaw', 'openclaw.json'), 'Home OpenClaw MCP server config', { mode: 0o600, defaultClient: 'openclaw' });
  addMcpConfig(path.join(resolvedHome, '.pi', 'agent', 'mcp.json'), 'Home Pi MCP server config', { mode: 0o600, defaultClient: 'pi' });

  const homeOpencode = path.join(resolvedHome, '.config', 'opencode', 'opencode.json');
  if (!wasHandled(homeOpencode)) {
    const raw = safeFileText(homeOpencode);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      const opencodeWrite = {
        type: 'json-transform',
        path: homeOpencode,
        root: resolvedHome,
        mode: 0o600,
        label: 'Home OpenCode MCP server config',
        identityDivergence: [],
        identityKept: [],
      };
      opencodeWrite.transform = (filePath) => {
        opencodeWrite.identityDivergence = [];
        opencodeWrite.identityKept = [];
        opencodeWrite.identityRecordInvalid = false;
        return retarget(upsertOpenCodeMcpConfig(filePath, {
          ...mcpConfigOptions,
          onDivergence: (divergence) => opencodeWrite.identityDivergence.push(divergence),
          onKept: (kept) => opencodeWrite.identityKept.push(kept),
          onRecordInvalid: () => { opencodeWrite.identityRecordInvalid = true; },
          onApplied: (appliedId) => { opencodeWrite.appliedAgentId = appliedId; },
        }));
      };
      writes.push(opencodeWrite);
    }
  }
  const homeZed = path.join(resolvedHome, '.config', 'zed', 'settings.json');
  if (!wasHandled(homeZed)) {
    const raw = safeFileText(homeZed);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      const zedWrite = {
        type: 'jsonc-transform',
        path: homeZed,
        root: resolvedHome,
        mode: 0o600,
        label: 'Home Zed MCP context server config',
        identityDivergence: [],
        identityKept: [],
        conflict_fix: (reason) => `Marrow left ${homeZed} unchanged (${reason}).`,
      };
      zedWrite.transform = (before) => {
        zedWrite.identityDivergence = [];
        zedWrite.identityKept = [];
        zedWrite.identityRecordInvalid = false;
        return planZedSettingsWrite(before, homeZed, {
          ...mcpConfigOptions,
          onDivergence: (divergence) => zedWrite.identityDivergence.push(divergence),
          onKept: (kept) => zedWrite.identityKept.push(kept),
          onRecordInvalid: () => { zedWrite.identityRecordInvalid = true; },
          onApplied: (appliedId) => { zedWrite.appliedAgentId = appliedId; },
        }).plan;
      };
      writes.push(zedWrite);
    }
  }
  const homeContinue = path.join(resolvedHome, '.continue', 'mcpServers', 'marrow.yaml');
  if (!wasHandled(homeContinue)) {
    const raw = safeFileText(homeContinue);
    if (raw && isMarrowContinueYaml(raw)) {
      const existingContinueEnv = parseContinueMcpEnv(raw);
      const continueWrite = {
        type: 'owned-yaml',
        path: homeContinue,
        root: resolvedHome,
        mode: 0o600,
        label: 'Home Continue.dev MCP server config',
        identityDivergence: [],
        identityKept: [],
        isManaged: isMarrowContinueYaml,
        conflict_fix: `Marrow left ${homeContinue} unchanged.`,
      };
      const resolvedContinue = resolveTrustedAgentId(
        homeContinue,
        existingContinueEnv.MARROW_FLEET_AGENT_ID,
        {
          ...mcpConfigOptions,
          yaml: true,
          onDivergence: (divergence) => continueWrite.identityDivergence.push(divergence),
          onKept: (kept) => continueWrite.identityKept.push(kept),
          onRecordInvalid: () => { continueWrite.identityRecordInvalid = true; },
        },
      );
      continueWrite.appliedAgentId = resolvedContinue.recordAgentId ?? resolvedContinue.keptAgentId;
      continueWrite.content = continueMcpYaml({
        version: mcpTargetVersion,
        baseUrl,
        agentId: resolvedContinue.keptAgentId,
        toolProfile: resolveToolProfile(options.toolProfile).configured_profile,
        existingEnv: existingContinueEnv,
      });
      writes.push(continueWrite);
    }
  }

  // 3b. ~/.cursor/hooks.json, ~/.codex/hooks.json, ~/.windsurf/hooks.json, ~/.gemini/settings.json
  const homeHookConfigs = [
    {
      filePath: path.join(resolvedHome, '.cursor', 'hooks.json'),
      host: 'cursor',
      label: 'Home Cursor native hooks',
      transform: (filePath) => localize(retarget(upsertCursorHooks(filePath, { hostApprovals })), filePath),
    },
    {
      filePath: path.join(resolvedHome, '.codex', 'hooks.json'),
      host: 'codex',
      label: 'Home Codex native hooks',
      transform: (filePath) => localize(retarget(upsertCodexHooks(filePath)), filePath),
    },
    {
      filePath: path.join(resolvedHome, '.windsurf', 'hooks.json'),
      host: 'windsurf',
      label: 'Home Windsurf native hooks',
      transform: (filePath) => localize(retarget(upsertWindsurfHooks(filePath)), filePath),
    },
    {
      filePath: path.join(resolvedHome, '.gemini', 'settings.json'),
      host: 'gemini',
      label: 'Home Gemini CLI native hooks',
      transform: (filePath) => localize(retarget(upsertGeminiHooks(filePath, { hostApprovals })), filePath),
    },
  ];
  for (const entry of homeHookConfigs) {
    if (wasHandled(entry.filePath) || windowsHookWriteSkipped(homeDetection, entry.host)) continue;
    const raw = safeFileText(entry.filePath);
    if (!raw || !MARROW_MANAGED_TEXT_RE.test(raw)) continue;
    writes.push({
      type: 'json-transform',
      path: entry.filePath,
      root: resolvedHome,
      label: entry.label,
      transform: entry.transform,
    });
  }

  // 4. ~/.gemini/config/hooks.json
  const homeGeminiHooks = path.join(resolvedHome, '.gemini', 'config', 'hooks.json');
  if (!wasHandled(homeGeminiHooks) && !windowsHookWriteSkipped(homeDetection, 'antigravity')) {
    const raw = safeFileText(homeGeminiHooks);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      writes.push({
        type: 'json-transform',
        path: homeGeminiHooks,
        root: resolvedHome,
        mode: 0o600,
        label: 'Home Antigravity CLI native hooks',
        transform: (filePath) => localize(retarget(upsertAntigravityHooks(filePath)), filePath),
      });
    }
  }

  // 5. ~/.grok/hooks/marrow.json
  const homeGrokHooks = path.join(resolvedHome, '.grok', 'hooks', 'marrow.json');
  if (!wasHandled(homeGrokHooks) && !grokHooksSkipped(homeDetection)) {
    const raw = safeFileText(homeGrokHooks);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      writes.push({
        type: 'managed-json-transform',
        path: homeGrokHooks,
        root: resolvedHome,
        label: 'Grok native hooks',
        isManaged: managedGrokHooksFile,
        conflict_fix: 'Preserve or move the unmanaged owner Grok hook file after owner review, then rerun npx @getmarrow/install --repair.',
        transform: (filePath) => localize(retarget(upsertGrokHooks(filePath)), filePath),
      });
    }
  }

  // 6. ~/.hermes/config.yaml
  const homeHermes = hermesPaths(resolvedHome, process.env);
  if (!wasHandled(homeHermes.config) && hermesTargetIsSafe(homeDetection)) {
    const raw = safeFileText(homeHermes.config);
    if (raw && MARROW_MANAGED_TEXT_RE.test(raw)) {
      writes.push({
        type: 'yaml-transform',
        path: homeHermes.config,
        root: homeHermes.home,
        label: HERMES_WRITE_LABEL,
        transform: (before) => planHermesMcpConfig(before, {
          mcpPackageSpec: `@getmarrow/mcp@${mcpTargetVersion}`,
          keyReference: hermesEnvHasKey(homeHermes.env),
        }),
        conflict_fix: (reason) => `Marrow left ${homeHermes.config} unchanged because it could not be edited safely (${reason}). Add this block under mcp_servers by hand, then restart Hermes:\n${hermesManualBlock({ mcpPackageSpec: `@getmarrow/mcp@${mcpTargetVersion}`, keyReference: hermesEnvHasKey(homeHermes.env) })}`,
      });
    }
  }

  // 7. ~/CLAUDE.md and ~/AGENTS.md (only when they already contain a Marrow managed block)
  for (const [fileName, label] of [['CLAUDE.md', 'Home Claude agent instructions'], ['AGENTS.md', 'Home agent instructions']]) {
    const mdPath = path.join(resolvedHome, fileName);
    if (wasHandled(mdPath)) continue;
    const raw = safeFileText(mdPath);
    if (raw && marrowManagedBlockInText(raw)) {
      writes.push({
        type: 'md-block',
        path: mdPath,
        root: resolvedHome,
        label,
        block: retarget(passiveInstructions({ hostApprovals })),
      });
    }
  }

  if (writes.length === 0) return [];
  const winCfg = hookPlatform === 'win32' && homeWinNodePath
    ? runtimeConfig(mcpTargetVersion, { integrity: mcpTargetIntegrity })
    : null;
  if (winCfg) {
    try {
      writeWindowsLauncher(resolvedHome, winCfg);
      for (const [kind, sub] of [
        ['cursor-mcp-guard', 'cursor-pre-action-hook'],
        ['windsurf-pre', 'windsurf-pre-action-hook'],
        ['windsurf-telemetry', 'windsurf-hook'],
        ['windsurf-telemetry', 'windsurf-session-hook'],
        ...(hostApprovals ? [['gemini-pre-guard', 'gemini-pre-action-hook'], ['gemini-context-guard', 'gemini-context-hook']] : [['gemini-pre', 'gemini-pre-action-hook']]),
        ['gemini-telemetry', 'gemini-hook'],
        ['gemini-telemetry', 'gemini-session-hook'],
        ['grok-pre-guard', 'grok-pre-action-hook'],
      ]) {
        writeWindowsShim(resolvedHome, kind, winCfg, sub);
      }
    } catch {
      // best-effort launcher sync for home refresh
    }
  }
  const appliedChanges = [];
  for (const write of writes) {
    try {
      const single = applyPlan({
        root: write.root || resolvedHome,
        writes: [write],
        mcp_target_version: mcpTargetVersion,
        identityRecordHome: resolvedHome,
        ...(homeDetection.platform === 'win32' ? { platform: 'win32' } : {}),
      }, { yes: true, dryRun: false, doctor: false });
      appliedChanges.push(...single);
    } catch {
      // Skip any home file that fails strict safety validation (e.g. unsafe permissions or symlink)
      // without aborting the rest of the update.
    }
  }
  return appliedChanges;
}

// Refreshes other managed project roots recorded in ~/.marrow/managed-roots.json during update/repair,
// pruning missing/deleted directories cleanly from the registry.
function refreshManagedRoots(home, currentRoot, options = {}) {
  const result = { refreshed_roots: [], pruned_roots: [], changes: [] };
  if (!home) return result;
  const recorded = readManagedRoots(home);
  if (recorded.length === 0) return result;
  const kept = [];
  for (const entry of recorded) {
    const normalized = normalizeManagedRoot(entry);
    if (!normalized) result.pruned_roots.push(entry);
    else kept.push(normalized);
  }
  if (result.pruned_roots.length > 0) {
    try {
      writeManagedRoots(home, kept);
    } catch {
      // best-effort prune write
    }
  }
  const currentReal = currentRoot ? realFolder(currentRoot) : null;
  const homeReal = realFolder(home);
  const visited = new Set([currentReal, homeReal].filter(Boolean));
  for (const otherRoot of kept) {
    const otherReal = realFolder(otherRoot);
    if (visited.has(otherReal)) continue;
    visited.add(otherReal);
    if (marrowManagedRootFiles(otherRoot).length === 0) continue;
    try {
      const otherDetection = detectEnvironment(otherRoot, {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
      });
      if (realFolder(otherDetection.root) !== otherReal) continue;
      const explicitAgentId = options.agentIdFromArg === true;
      const otherPlan = buildPlan(otherDetection, {
        ...options,
        agentId: explicitAgentId ? options.agentId : '',
        cwd: otherRoot,
        home,
        update: true,
        updateOnly: true,
        skipHomeConfigs: true,
        skipManagedRoots: true,
      });
      const otherChanges = applyPlan(otherPlan, { yes: true, dryRun: false, doctor: false });
      result.refreshed_roots.push({
        root: otherRoot,
        changed_files: otherChanges.filter((c) => c.applied).map((c) => c.path),
      });
      result.changes.push(...otherChanges);
    } catch (error) {
      result.refreshed_roots.push({
        root: otherRoot,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

// The local MCP runtime for the target version: installed (or kept) on a write run of the
// command, otherwise only an existing verified copy is used. Hooks start nothing else.
function resolveMcpRuntime(detection, options, mcpTarget) {
  const home = options.home || detection.home;
  const version = mcpTarget.version;
  const integrity = mcpTarget.integrity || (version === MCP_ADAPTER_VERSION ? MCP_ADAPTER_INTEGRITY : null);
  if (!integrity) return { state: 'skipped', reason: 'no_verified_integrity', version };
  const install = options.mcpLocalRuntime === true && options.yes && !options.dryRun && !options.doctor && options.maintenance !== true;
  if (install) {
    return ensureMcpRuntime({
      home,
      version,
      integrity,
      installVersion: INSTALLER_ADAPTER_VERSION,
      sdk: { version: SDK_ADAPTER_VERSION, integrity: SDK_ADAPTER_INTEGRITY },
      ...(options.hookPlatform ? { platform: options.hookPlatform } : {}),
      ...(typeof options.mcpRuntimeInstall === 'function' ? { npmInstall: options.mcpRuntimeInstall } : {}),
      ...(options.mcpRuntimeNode ? { nodePath: options.mcpRuntimeNode } : {}),
      // One line on stderr before npm runs, so the wait is never silent (stdout stays clean
      // for --json).
      onProgress: typeof options.mcpRuntimeProgress === 'function' ? options.mcpRuntimeProgress : (text) => process.stderr.write(text),
    });
  }
  return verifyMcpRuntime(home, version, integrity, options.hookPlatform ? { platform: options.hookPlatform } : {}) || { state: 'absent', version };
}

// Managed hook files that still start @getmarrow/mcp through npx (written by 0.1.68 or earlier,
// or by hand): each needs a repair, which rewrites it in the local runtime form.
function legacyNpxHookFiles(detection) {
  const paths = detection.paths || {};
  return [paths.claudeSettings, paths.codexHooks, paths.cursorHooks, paths.windsurfHooks, paths.geminiSettings,
    paths.antigravityHooks, paths.grokHooks, paths.clinePreToolUseHook, paths.clinePostToolUseHook, paths.clineTaskCancelHook]
    .filter((filePath, index, all) => filePath && all.indexOf(filePath) === index && hookTextUsesNpx(safeRead(filePath)))
    // The Marrow MCP server entry too (F-I1): npx there would start a copy planted in the project.
    .concat([paths.mcpJson, paths.cursorMcp, paths.antigravityMcp, paths.antigravityIdeMcp].filter((filePath, index, all) => filePath && all.indexOf(filePath) === index
      && mcpServerUsesNpx(safeJsonObject(filePath))));
}

// The controller's maintenance rewrites managed hooks for the pinned MCP, always in the local
// runtime form; it only verifies the copy (maintenance never installs one).
function maintenanceMcpRuntime(detection, options = {}) {
  const runtime = resolveMcpRuntime(detection, { ...options, maintenance: true, yes: false }, executableMcpTarget(options));
  return runtime.version && ['present', 'installed', 'verified'].includes(runtime.state) ? runtime : null;
}

function mcpRuntimeReport(runtime, { legacyNpxHooks = [], switchIgnored = false } = {}) {
  if (!runtime) return null;
  const verified = Boolean(runtime.directory && ['present', 'installed', 'verified'].includes(runtime.state));
  return {
    state: runtime.state,
    version: runtime.version || null,
    path: runtime.directory || null,
    ...(runtime.reason ? { reason: runtime.reason } : {}),
    ...(runtime.min_version ? { min_version: runtime.min_version } : {}),
    ...(runtime.message ? { message: runtime.message } : {}),
    ...(runtime.removed_versions?.length ? { removed_versions: runtime.removed_versions } : {}),
    ...(runtime.pruned_caches ? { pruned_caches: runtime.pruned_caches } : {}),
    // Hooks never start npx: without a verified copy they install the pinned one themselves on
    // their next start, and pre-action hooks hold the call only when that fails.
    hooks_start: verified ? 'local_runtime' : 'self_heal_on_next_start',
    ...(legacyNpxHooks.length ? { legacy_npx_hooks: legacyNpxHooks } : {}),
    needs_repair: !verified || legacyNpxHooks.length > 0,
    ...(switchIgnored ? { local_runtime_switch: 'ignored' } : {}),
  };
}

const LIFECYCLE_SPOOL_MAX_FILES = 128;
const LIFECYCLE_SPOOL_MAX_DIR_ENTRIES = 1024;
const LIFECYCLE_SPOOL_MAX_BYTES = 2 * 1024 * 1024;
const LIFECYCLE_SPOOL_CAPACITY = 1000;
const LIFECYCLE_SPOOL_NEAR_CAPACITY = 800;
const LIFECYCLE_SPOOL_FILE_RE = /^mcp-[A-Za-z0-9._-]+\.json$/;
const LIFECYCLE_SPOOL_DRAIN_FIX = 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool';
const LIFECYCLE_SPOOL_QUARANTINE_DEAD_FIX = 'npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool --quarantine-dead';
const LIFECYCLE_SPOOL_AUTO_DRAIN_TIMEOUT_MS = 8_000;
const LIFECYCLE_SPOOL_AUTO_DRAIN_MAX_BUFFER = 64 * 1024;
const CONTROLLER_SPOOL_AUTO_DRAIN_COOLDOWN_MS = 15 * 60_000;

// Read-only, bounded inspection of ~/.marrow/spool/mcp-*.json for doctor and update.
// Respects owner-only permissions and symlink safety; never mutates spool files or prints event payloads.
function inspectLifecycleSpool(home, options = {}) {
  const empty = {
    inspected: false,
    files: 0,
    pending: 0,
    failed: 0,
    auth_failed: 0,
    server_owned: 0,
    total_events: 0,
    max_file_events: 0,
    capacity: LIFECYCLE_SPOOL_CAPACITY,
    near_capacity_files: 0,
    skipped_files: 0,
    attention_required: false,
    exact_fix: null,
    quarantine_dead_fix: null,
  };
  if (!home) return empty;
  const resolvedHome = path.resolve(home);
  const marrowDir = path.join(resolvedHome, '.marrow');
  const spoolDir = path.join(marrowDir, 'spool');
  const checkPlatform = options.platform || process.platform;
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  let realHome;
  try {
    const homeStat = fs.lstatSync(resolvedHome);
    if (!homeStat.isDirectory() || homeStat.isSymbolicLink()) return empty;
    if (checkPlatform !== 'win32' && process.platform !== 'win32') {
      if (uid !== null && homeStat.uid !== uid) return empty;
      if ((homeStat.mode & 0o022) !== 0) return empty;
    }
    realHome = fs.realpathSync(resolvedHome);
    const marrowStat = fs.lstatSync(marrowDir);
    if (!marrowStat.isDirectory() || marrowStat.isSymbolicLink()) return empty;
    if (checkPlatform !== 'win32' && process.platform !== 'win32') {
      if (uid !== null && marrowStat.uid !== uid) return empty;
      if ((marrowStat.mode & 0o022) !== 0) return empty;
    }
    if (!fs.realpathSync(marrowDir).startsWith(`${realHome}${path.sep}`)) return empty;
    const spoolStat = fs.lstatSync(spoolDir);
    if (!spoolStat.isDirectory() || spoolStat.isSymbolicLink()) return empty;
    if (checkPlatform !== 'win32' && process.platform !== 'win32') {
      if (uid !== null && spoolStat.uid !== uid) return empty;
      if ((spoolStat.mode & 0o077) !== 0) return empty;
    }
    if (!fs.realpathSync(spoolDir).startsWith(`${realHome}${path.sep}`)) return empty;
  } catch {
    return empty;
  }

  let entries;
  try {
    entries = fs.readdirSync(spoolDir).slice(0, LIFECYCLE_SPOOL_MAX_DIR_ENTRIES);
  } catch {
    return empty;
  }

  const candidates = entries
    .filter((name) => LIFECYCLE_SPOOL_FILE_RE.test(name))
    .sort()
    .slice(0, LIFECYCLE_SPOOL_MAX_FILES);

  let files = 0;
  let pending = 0;
  let failed = 0;
  let authFailed = 0;
  let serverOwned = 0;
  let totalEvents = 0;
  let maxFileEvents = 0;
  let nearCapacityFiles = 0;
  let skippedFiles = 0;

  for (const name of candidates) {
    const filePath = path.join(spoolDir, name);
    let fd = -1;
    try {
      fd = fs.openSync(
        filePath,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
      );
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > LIFECYCLE_SPOOL_MAX_BYTES) {
        skippedFiles += 1;
        continue;
      }
      if (checkPlatform !== 'win32' && process.platform !== 'win32') {
        if (uid !== null && stat.uid !== uid) {
          skippedFiles += 1;
          continue;
        }
        if ((stat.mode & 0o077) !== 0) {
          skippedFiles += 1;
          continue;
        }
      }
      const maxRead = LIFECYCLE_SPOOL_MAX_BYTES + 1;
      const chunks = [];
      let totalRead = 0;
      const buf = Buffer.allocUnsafe(Math.min(65536, maxRead));
      while (totalRead < maxRead) {
        const bytesRead = fs.readSync(fd, buf, 0, Math.min(buf.length, maxRead - totalRead), null);
        if (bytesRead <= 0) break;
        chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
        totalRead += bytesRead;
      }
      if (totalRead > LIFECYCLE_SPOOL_MAX_BYTES) {
        skippedFiles += 1;
        continue;
      }
      const parsed = JSON.parse(Buffer.concat(chunks, totalRead).toString('utf8'));
      const rows = Array.isArray(parsed) ? parsed : null;
      if (!rows) {
        skippedFiles += 1;
        continue;
      }
      files += 1;
      const count = rows.length;
      totalEvents += count;
      if (count > maxFileEvents) maxFileEvents = count;
      if (count >= LIFECYCLE_SPOOL_NEAR_CAPACITY) nearCapacityFiles += 1;
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        if (row.delivery_state === 'dead_letter') {
          if (row.server_owned === true || row.last_status === 409) {
            serverOwned += 1;
          } else {
            failed += 1;
            if (row.last_status === 401 || row.last_status === 403 || row.retry_reason === 'authentication_rejected') {
              authFailed += 1;
            }
          }
        } else {
          pending += 1;
        }
      }
    } catch {
      skippedFiles += 1;
    } finally {
      if (fd >= 0) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    }
  }

  const attentionRequired = failed > 0 || nearCapacityFiles > 0;
  return {
    inspected: true,
    files,
    pending,
    failed,
    auth_failed: authFailed,
    server_owned: serverOwned,
    total_events: totalEvents,
    max_file_events: maxFileEvents,
    capacity: LIFECYCLE_SPOOL_CAPACITY,
    near_capacity_files: nearCapacityFiles,
    skipped_files: skippedFiles,
    attention_required: attentionRequired,
    exact_fix: attentionRequired ? LIFECYCLE_SPOOL_DRAIN_FIX : null,
    quarantine_dead_fix: authFailed > 0 ? LIFECYCLE_SPOOL_QUARANTINE_DEAD_FIX : null,
  };
}

function spoolBacklogWarning(spool) {
  if (!spool || !spool.attention_required) return null;
  const parts = [];
  if (spool.failed > 0) {
    parts.push(`${spool.failed} failed${spool.auth_failed > 0 ? ` (${spool.auth_failed} auth-rejected)` : ''}`);
  }
  if (spool.pending > 0) {
    parts.push(`${spool.pending} pending`);
  }
  if (spool.near_capacity_files > 0) {
    parts.push(`spool near capacity (${spool.max_file_events}/${spool.capacity} events)`);
  }
  const quarantineHint = spool.auth_failed > 0
    ? ` (for retired-agent auth-rejected dead letters, run: ${spool.quarantine_dead_fix || LIFECYCLE_SPOOL_QUARANTINE_DEAD_FIX})`
    : '';
  return `Lifecycle spool backlog needs attention: ${parts.join(', ')}. Fix: ${LIFECYCLE_SPOOL_DRAIN_FIX}${quarantineHint}`;
}

function verifiedLocalMcpBin({
  home = null,
  version = MCP_ADAPTER_VERSION,
  integrity = null,
  mcpRuntime = null,
  platform = process.platform,
} = {}) {
  const safeRegularFile = (filePath, rootDir = null) => {
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) return false;
      if (rootDir) {
        const realRoot = fs.realpathSync(rootDir);
        const realBin = fs.realpathSync(filePath);
        if (!realBin.startsWith(`${realRoot}${path.sep}`)) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
  if (mcpRuntime && ['present', 'installed', 'verified'].includes(mcpRuntime.state)
    && (!version || mcpRuntime.version === version)
    && typeof mcpRuntime.bin === 'string' && mcpRuntime.bin
    && safeRegularFile(mcpRuntime.bin, mcpRuntime.directory || null)) {
    return { bin: mcpRuntime.bin, version: mcpRuntime.version || version || null };
  }
  if (home && version) {
    const expectedIntegrity = integrity || (version === MCP_ADAPTER_VERSION ? MCP_ADAPTER_INTEGRITY : null);
    const verified = expectedIntegrity ? verifyMcpRuntime(home, version, expectedIntegrity, { platform }) : null;
    if (verified && typeof verified.bin === 'string' && verified.bin
      && safeRegularFile(verified.bin, verified.directory || null)) {
      return { bin: verified.bin, version: verified.version || version };
    }
  }
  return null;
}

// Non-fatal, bounded automatic `marrow-mcp drain-spool` via the verified local MCP runtime only.
// Never uses npx or shell interpolation, never passes --quarantine-dead, and never leaks secrets.
function autoDrainLifecycleSpool(options = {}) {
  const home = options.home ? path.resolve(options.home) : null;
  const inspectOpts = options.platform ? { platform: options.platform } : {};
  const before = options.spoolBefore || (home ? inspectLifecycleSpool(home, inspectOpts) : inspectLifecycleSpool(null));
  const mode = options.mode === 'controller' ? 'controller' : 'setup';
  const runtimeVersionChanged = options.runtimeVersionChanged === true;
  const recoverableFailed = Math.max(0, (before.failed || 0) - (before.auth_failed || 0));
  const hasBacklog = mode === 'controller'
    ? (before.pending > 0 || recoverableFailed > 0 || (runtimeVersionChanged && before.failed > 0))
    : (before.pending > 0 || before.failed > 0);
  const skipped = (reason) => ({
    attempted: false,
    skipped_reason: reason,
    ok: false,
    timed_out: false,
    drained: 0,
    before: { pending: before.pending, failed: before.failed, auth_failed: before.auth_failed },
    after: { pending: before.pending, failed: before.failed, auth_failed: before.auth_failed },
    spool: before,
  });
  if (!home || !hasBacklog) return skipped('no_backlog');

  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) return skipped('no_credentials');

  let safeBaseUrl = '';
  if (options.baseUrl !== undefined && options.baseUrl !== null && String(options.baseUrl).trim() !== '') {
    try {
      safeBaseUrl = assertSafeBaseUrl(String(options.baseUrl).trim(), 'MARROW_BASE_URL');
    } catch {
      return skipped('unsafe_base_url');
    }
  }

  const targetVersion = options.mcpTarget?.version || options.mcpRuntime?.version || MCP_ADAPTER_VERSION;
  const targetIntegrity = options.mcpTarget?.integrity || null;
  const runtimePlatform = options.hookPlatform || options.platform || process.platform;
  const local = verifiedLocalMcpBin({
    home,
    version: targetVersion,
    integrity: targetIntegrity,
    mcpRuntime: options.mcpRuntime || null,
    platform: runtimePlatform,
  });
  if (!local) return skipped('local_runtime_unavailable');

  const command = options.execPath || process.execPath;
  const args = [local.bin, 'drain-spool'];
  const timeout = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : LIFECYCLE_SPOOL_AUTO_DRAIN_TIMEOUT_MS;
  const agentId = String(options.agentId || '').trim();
  const childEnv = {
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
    ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    ...(process.env.NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS } : {}),
    ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}),
    ...(process.env.HTTP_PROXY ? { HTTP_PROXY: process.env.HTTP_PROXY } : {}),
    ...(process.env.NO_PROXY ? { NO_PROXY: process.env.NO_PROXY } : {}),
    HOME: home,
    USERPROFILE: home,
    MARROW_API_KEY: apiKey,
    ...(safeBaseUrl ? { MARROW_BASE_URL: safeBaseUrl } : {}),
    ...(agentId ? { MARROW_FLEET_AGENT_ID: agentId } : {}),
  };
  const invocation = {
    command,
    args,
    cwd: home,
    env: childEnv,
    encoding: 'utf8',
    timeout,
    maxBuffer: LIFECYCLE_SPOOL_AUTO_DRAIN_MAX_BUFFER,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };

  let result = null;
  let errorCode = null;
  let timedOut = false;
  try {
    result = typeof options.runner === 'function'
      ? options.runner(invocation)
      : spawnSync(command, args, {
        cwd: invocation.cwd,
        env: invocation.env,
        encoding: invocation.encoding,
        timeout: invocation.timeout,
        maxBuffer: invocation.maxBuffer,
        shell: false,
        windowsHide: true,
        stdio: invocation.stdio,
      });
  } catch (error) {
    timedOut = error?.code === 'ETIMEDOUT';
    errorCode = timedOut ? 'timeout' : 'spawn_error';
  }

  let parsed = null;
  if (result && typeof result.stdout === 'string' && result.stdout.trim()) {
    try {
      const candidate = JSON.parse(result.stdout.trim());
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) parsed = candidate;
    } catch {
      parsed = null;
    }
  }

  if (!errorCode && result) {
    if (result.error) {
      timedOut = result.error.code === 'ETIMEDOUT';
      errorCode = timedOut ? 'timeout' : 'spawn_error';
    } else if (result.signal) {
      timedOut = result.signal === 'SIGTERM' || result.signal === 'SIGKILL';
      errorCode = timedOut ? 'timeout' : 'terminated';
    } else if (result.status !== 0 && !(parsed && typeof parsed.lifecycle_spool === 'object')) {
      errorCode = 'nonzero_exit';
    }
  } else if (!errorCode && !result) {
    errorCode = 'spawn_error';
  }

  const after = inspectLifecycleSpool(home, inspectOpts);
  const reportedDrained = Number.isInteger(parsed?.lifecycle_spool?.drained) && parsed.lifecycle_spool.drained >= 0
    ? parsed.lifecycle_spool.drained
    : Number.isInteger(parsed?.drained) && parsed.drained >= 0
    ? parsed.drained
    : null;
  const observedDrained = Math.max(0, (before.pending + before.failed) - (after.pending + after.failed));
  const drained = reportedDrained !== null ? reportedDrained : observedDrained;
  const ok = !errorCode;

  return {
    attempted: true,
    ok,
    timed_out: timedOut,
    drained,
    before: { pending: before.pending, failed: before.failed, auth_failed: before.auth_failed },
    after: { pending: after.pending, failed: after.failed, auth_failed: after.auth_failed },
    runtime_version: local.version,
    ...(errorCode ? { error: errorCode } : {}),
    spool: after,
  };
}

function localControllerAgentId(root, client, configuredAgentId = '') {
  return String(configuredAgentId || '').trim() || stableAgentId(root, client);
}

async function install(options) {
  // Only a configured agent id is sent to Marrow. The controller keeps a local identity for its
  // state directory, which is never sent.
  const configuredAgentId = String(options.agentId || '').trim();
  if (options.activate && (options.yes !== true || options.dryRun || options.doctor)) {
    throw new Error('activate requires write mode (--yes) because hooks must be installed during this run');
  }
  if (options.activate && options.selfTest === false) {
    throw new Error('activate requires the server self-test');
  }
  if (options.activate && !String(options.apiKey || '').trim()) {
    throw new Error('activation requires MARROW_API_KEY from the process environment or trusted secret storage');
  }
  if (options.repair && options.yes !== true && !options.dryRun && !options.doctor) {
    throw new Error('repair requires explicit write authorization (--yes)');
  }
  options.toolProfile = resolveToolProfile(options.toolProfile === undefined
    ? process.env.MARROW_TOOL_PROFILE
    : options.toolProfile);
  const detection = detectEnvironment(options.cwd, {
    ...process.env,
    HOME: options.home || options.cwd,
    USERPROFILE: options.home || options.cwd,
  });
  if (options.repair || options.update) assertUpdateTargetsManagedRoot(detection);
  const client = detectedClient(detection);
  options.client = client;
  options.agentId = configuredAgentId;
  const controllerIdentityAgentId = localControllerAgentId(detection.root, client, configuredAgentId);
  const observedMcpProcesses = inspectMcpProcesses({ commands: options.processCommands });
  const observedMcpConfigurations = inspectMcpConfigurations(detection, { paths: options.mcpConfigPaths });
  const registryMetadata = await readMcpRegistryMetadata(options);
  const latestTargetOperation = Boolean(options.doctor || options.repair || options.update);
  const mcpTarget = resolveMcpTargetVersion({
    currentVersions: latestTargetOperation ? [
      ...observedMcpProcesses.active_versions,
      ...observedMcpConfigurations.configured_versions,
    ] : [],
    registryMetadata: latestTargetOperation ? registryMetadata : null,
  });
  options.mcpTarget = mcpTarget;
  options.mcpTargetVersion = mcpTarget.version;
  // A maintenance pass keeps the project's hooks in the form its install chose.
  const mcpRuntime = options.maintenance === true
    ? maintenanceMcpRuntime(detection, options) || { state: 'absent', version: mcpTarget.version }
    : resolveMcpRuntime(detection, options, mcpTarget);
  options.mcpRuntime = mcpRuntime.version && ['present', 'installed', 'verified'].includes(mcpRuntime.state) ? mcpRuntime : null;
  const plan = buildPlan(detection, options);
  const writeMode = options.doctor ? 'doctor' : options.dryRun ? 'dry-run' : options.repair ? 'repair' : options.yes ? 'write' : 'dry-run';
  const changes = applyPlan(plan, options);
  const isWritePass = Boolean(options.yes && !options.dryRun && !options.doctor && options.maintenance !== true);
  const homeConfigChanges = isWritePass && (options.update || options.repair) && options.skipHomeConfigs !== true
    ? refreshHomeManagedConfigs(detection.home, {
      ...options,
      mcpTarget,
      alreadyHandledPaths: changes.map((change) => change.path),
    })
    : [];
  const managedRootsRefresh = isWritePass && (options.update || options.repair) && options.skipManagedRoots !== true
    ? refreshManagedRoots(detection.home, detection.root, {
      ...options,
      mcpTarget,
    })
    : { refreshed_roots: [], pruned_roots: [], changes: [] };
  if (isWritePass && (options.update || options.repair) && mcpRuntime?.state === 'verified' && compatibleMcpTargetVersion(mcpTarget.version)) {
    try {
      writeMinRuntimeVersion(detection.home, mcpTarget.version, options.hookPlatform ? { platform: options.hookPlatform } : {});
    } catch {
      // best-effort floor sync when local runtime was already verified
    }
  }
  if (isWritePass && options.skipManagedRoots !== true) {
    recordManagedRoot(detection.home, detection.root);
  }
  let profile = activationProfile(detection, plan, changes, client);
  const localControl = localControlEvidence({
    apiKey: options.apiKey,
    home: options.controlHome || options.home || detection.home,
  });
  const loopGuardConfigured = profile.capability_level === 'native_hooks'
    && profile.configuration_complete === true;
  const loopGuardSelfTest = options.loopGuardSelfTest === true && !options.dryRun
    ? runLoopGuardSelfTest(options)
    : {
      attempted: false,
      passed: false,
      isolated: true,
      mcp_version: mcpTarget.version,
      live_hook_observed: false,
    };
  profile = {
    ...profile,
    loop_guard_configured: loopGuardConfigured,
    loop_guard_self_tested: loopGuardSelfTest.passed === true,
    loop_guard_observed: false,
    loop_guard_enabled: localControl.enabled === true,
  };
  options.activation = options.activate ? {
    harness: client,
    agent_id: configuredAgentId || null,
    install_surface: plan.mode,
    mode: options.governanceMode || 'passive',
    hooks_installed: changes
      .filter((change) => change.changed && change.applied && /hook|runtime|rule|instruction|config/i.test(change.label))
      .map((change) => change.label)
      .slice(0, 20),
    capture_verified: false,
    configuration_complete: changes.every((change) => change.applied || change.already_present),
    evidence_authority: 'client_self_reported',
    coverage_verified: false,
    passive_live: false,
    adapter_version: profile.adapter_version,
    capability_level: profile.capability_level,
    config_fingerprint: profile.config_fingerprint,
    expected_hooks: profile.expected_hooks,
    observed_hooks: profile.observed_hooks,
    complete: profile.complete,
    intervention_verified: false,
    closure_verified: false,
  } : null;
  const sdkDependency = inspectSdkDependency(detection, { sdkMode: plan.mode === 'sdk' || plan.mode === 'both' });
  const envHints = options.apiKey ? [] : findLikelyEnvFiles(detection);
  const mcpProcesses = inspectMcpProcesses({
    commands: options.processCommands,
    expectedTarget: mcpTarget,
  });
  const mcpConfigurations = inspectMcpConfigurations(detection, {
    paths: options.mcpConfigPaths,
    expectedTarget: mcpTarget,
  });
  const aheadUnverifiedVersions = [...new Set([
    ...mcpProcesses.ahead_unverified_versions,
    ...mcpConfigurations.ahead_unverified_versions,
    ...changes.flatMap((change) => change.ahead_unverified_versions || []),
  ])].sort((left, right) => compareMcpVersions(left, right));
  const automaticMcpRepairSuppressed = aheadUnverifiedVersions.length > 0;
  const registryVerificationAction = automaticMcpRepairSuppressed
    ? mcpRegistryVerificationAction(aheadUnverifiedVersions)
    : null;
  const mcpUpdateRequired = !automaticMcpRepairSuppressed
    && (!mcpConfigurations.healthy || (!options.update && !mcpProcesses.healthy));
  if (automaticMcpRepairSuppressed) {
    profile = {
      ...profile,
      configuration_complete: false,
      complete: false,
      automatic_repair_suppressed: true,
      ahead_unverified_versions: aheadUnverifiedVersions,
      exact_fix: registryVerificationAction,
    };
  }
  let selfTest;
  try {
    selfTest = await runSelfTest(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.activate) throw new Error(`Marrow activation failed: ${message}`);
    selfTest = {
      skipped: false,
      active: false,
      error: message,
      ...(error && error.keyBinding === 'unbound' ? { key_binding: 'unbound' } : {}),
      mcp_tool_profile: initialToolProfileReport(options.toolProfile),
    };
  }
  selfTest = alignMcpRecommendationVersions(
    selfTest,
    mcpTarget.version,
    '',
    registryVerificationAction,
  );
  // An unbound key has no single agent to activate; the self-test still verified the account,
  // and the report carries the exact fix instead of failing the one-command install.
  if (options.activate && !selfTest.activation_verified && !selfTest.activation_identity_unresolved) {
    throw new Error('Marrow activation failed: server confirmation was not returned');
  }
  const hermes = hermesWiringReport(detection, changes, options, plan.mode, selfTest);
  // Doctor only: Marrow's agent plugins at the host's own install location (src/agent-plugins.js).
  const agentPlugins = options.doctor ? detectAgentPlugins({ home: detection.home, env: process.env, project: detection.root }) : [];
  const pluginHookLabels = new Set(agentPlugins.filter((plugin) => plugin.counted).map((plugin) => plugin.hook_label));
  // Doctor only: the keyless seatbelt's status from the pinned MCP (null = could not check).
  const seatbeltRefusal = {};
  const seatbeltStatus = options.doctor ? await readSeatbeltStatus(options, seatbeltRefusal) : null;
  const countedPlugins = agentPlugins.filter((plugin) => plugin.counted);
  // Doctor, no usable key: "no key yet" is said only when nothing is stored anywhere. A key entry that is present
  // but blank, or an owner env file that cannot be used, is a failure with its own fix.
  const keyState = options.doctor && !options.apiKey ? ownerKeyStoreState(detection.home, process.env) : null;
  const keyProblems = keyState && keyState.state !== 'key' ? keyState.problems : [];
  const pluginCoversKeyFix = countedPlugins.length > 0 && !uncoveredHostWrites(changes, detection.paths, countedPlugins);
  // The doctor that has nothing stored anywhere, and no plugin to supply the key fix, may print the short keyless report.
  const keylessDoctor = keyState?.state === 'none' && !pluginCoversKeyFix;
  const keyFix = keyProblems.length ? keyProblemFix(keyProblems, keyState.homeWritable, pluginCoversKeyFix ? countedPlugins : null) : null;
  // The skipped self-test's own hint ends in `activate`, which would put the installer's hooks next to the plugin's.
  if (selfTest.skipped && selfTest.exact_fix && !options.apiKey && options.doctor && pluginCoversKeyFix) {
    selfTest = { ...selfTest, exact_fix: keyFix || pluginKeyFix(countedPlugins) };
  }
  // A host whose Marrow plugin supplies the hooks is not missing them.
  const hooksMissingHosts = (plan.absent_hosts || []).filter((entry) => !(plan.absent_hosts || []).some((other) => other.host === entry.host && pluginHookLabels.has(other.label)));
  // Doctor only: a Codex hooks file that still carries the look-ahead matcher Codex rejects.
  const staleCodexEvents = options.doctor ? staleCodexHookEvents(detection.paths.codexHooks) : [];
  const staleHooks = staleCodexEvents.length ? [{
    host: 'codex',
    file: detection.paths.codexHooks,
    events: staleCodexEvents,
    reason: 'Marrow\'s Codex tool hooks still use the old look-ahead matcher. Codex rejects it, so no Codex tool call is checked.',
    exact_fix: STALE_CODEX_HOOKS_FIX,
  }] : [];
  const duplicateHooks = agentPlugins.filter((plugin) => plugin.counted && installerHooksPresent(detection, plugin.host))
    .map((plugin) => `${plugin.name}: the Marrow plugin and this project's installer hooks (${plugin.host === 'codex' ? detection.paths.codexHooks : detection.paths.claudeSettings}) both run, so every action is checked and recorded twice. Keep one: \`npx @getmarrow/install uninstall\` previews removing the installer's copy from this project and \`npx @getmarrow/install uninstall --yes\` removes it; or \`${plugin.remove_plugin}\` removes the plugin.`);
  const plannedHarnessReload = harnessReloadPlan(detection, options.doctor ? [] : changes);
  const updateNeedsRestart = Boolean(options.update
    && !automaticMcpRepairSuppressed
    && (plannedHarnessReload.required || (mcpConfigurations.healthy && !mcpProcesses.healthy)));
  const harnessReload = options.doctor && mcpUpdateRequired
    ? {
      ...plannedHarnessReload,
      required: true,
      live_in_this_process: false,
      instruction: INSTALLER_RESTART_INSTRUCTION,
      prove_command: INSTALLER_DOCTOR_COMMAND,
    }
    : updateNeedsRestart
    ? {
      ...plannedHarnessReload,
      required: true,
      live_in_this_process: false,
      instruction: INSTALLER_RESTART_INSTRUCTION,
      prove_command: INSTALLER_DOCTOR_COMMAND,
    }
    : plannedHarnessReload;
  const updateAwaitingRestart = Boolean(options.update
    && updateNeedsRestart
    && mcpConfigurations.healthy
    && !mcpProcesses.healthy
    && !automaticMcpRepairSuppressed);
  const reportedMcpProcesses = updateAwaitingRestart
    ? {
      ...mcpProcesses,
      update_completed: true,
      awaiting_restart: true,
      exact_fix: null,
    }
    : mcpProcesses;
  if (harnessReload.required && selfTest.mcp_tool_profile) {
    selfTest.mcp_tool_profile = {
      ...selfTest.mcp_tool_profile,
      visible_tool_count: null,
      actual_visible_count: null,
      visible_tool_names: [],
      visibility_live: false,
      reload_required: true,
    };
  }
  const changedConfig = changes.some((change) => change.applied);
  const selfTestPassed = Boolean(!selfTest.skipped && selfTest.active && !selfTest.error);
  const controllerPlatform = options.controllerPlatform || process.platform;
  let controller = await controllerStatus({
    root: detection.root,
    identityAgentId: controllerIdentityAgentId,
    platform: controllerPlatform,
  });
  const shouldEnsureController = options.controller !== false
    && localControl.enabled
    && controllerSupportedPlatform(controllerPlatform)
    && Boolean(options.apiKey)
    && selfTestPassed
    && !options.dryRun
    && !options.doctor
    && (options.yes || options.activate || options.repair);
  if (shouldEnsureController) {
    try {
      controller = await ensureCurrentGovernanceController({
        apiKey: options.apiKey,
        baseUrl: options.baseUrl,
        agentId: configuredAgentId,
        identityAgentId: controllerIdentityAgentId,
        client,
        root: detection.root,
        mode: plan.mode,
        profile: options.governanceMode || 'default',
        policy: options.governancePolicy || 'warn',
        platform: controllerPlatform,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      controller = {
        active: false,
        state: 'error',
        exact_fix: 'Run npx @getmarrow/install controller ensure after correcting the reported local controller error.',
        error: message,
      };
      if (options.activate) throw new Error(`Marrow activation failed: local controller did not start: ${message}`);
    }
  }
  // Only a controller that is simply not running is expected while the owner has disabled
  // local control. Unsafe state, an unverified or unresponsive process, and unsupported
  // platforms keep their exact fix.
  if (localControl.state === 'disabled'
    && controllerSupportedPlatform(controllerPlatform)
    && ['stopped', 'stale'].includes(controller.state)) {
    controller = {
      ...controller,
      required: false,
      exact_fix: null,
      reason: 'Local control is disabled by the owner, so the controller is intentionally not started. It starts again on the next install or update after npx @getmarrow/install control enable.',
    };
  }
  const remediation = options.repair
    ? {
      attempted: true,
      fixedConfig: changedConfig,
      selfTestPassed,
      automaticMcpRepairSuppressed,
      message: automaticMcpRepairSuppressed
        ? registryVerificationAction
        : options.update && harnessReload.required
        ? 'Managed Marrow configuration is synchronized. Running MCP processes are unchanged; complete the Harness reload steps below before treating the update as live.'
        : selfTestPassed
        ? selfTest.health === 'healthy'
          ? 'I fixed Marrow passive config, one-call runtime is active, and self-test passed.'
          : `I fixed Marrow passive config and self-test passed; status is ${selfTest.health || 'unknown'}${selfTest.next_action ? `. Next action: ${selfTest.next_action}` : ''}.`
        : selfTest.skipped
        ? `Config repair ran, but self-test skipped: ${selfTest.reason}.`
        : `Config repair ran, but self-test failed: ${selfTest.error || 'unknown error'}.`,
    }
    : null;
  // INS-6: warnings for risky local configurations (names, labels and counts only; see src/risk-warnings.js).
  const claudeSettings = claudeSettingsFacts({ home: detection.home, root: detection.root, userHooks: claudeHookCounts });
  const riskList = riskWarnings({
    settings: claudeSettings,
    env: process.env,
    keyPresent: Boolean(String(options.apiKey || '').trim()),
    localControl,
    selfTest,
    agentId: configuredAgentId,
  });
  const inspectSpoolOpts = options.platform ? { platform: options.platform } : {};
  let lifecycleSpool = (options.doctor || options.update || options.repair || isWritePass)
    ? inspectLifecycleSpool(detection.home, inspectSpoolOpts)
    : null;
  let lifecycleSpoolAutoDrain = null;
  if (isWritePass && lifecycleSpool && (lifecycleSpool.pending > 0 || lifecycleSpool.failed > 0)) {
    const drainOutcome = autoDrainLifecycleSpool({
      home: detection.home,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      agentId: configuredAgentId,
      mcpRuntime: options.mcpRuntime,
      mcpTarget,
      spoolBefore: lifecycleSpool,
      mode: 'setup',
      platform: options.platform,
      hookPlatform: options.hookPlatform,
      execPath: options.spoolDrainExecPath,
      timeoutMs: options.spoolDrainTimeoutMs,
      runner: options.spoolDrainRunner,
    });
    lifecycleSpool = drainOutcome.spool;
    if (drainOutcome.attempted) {
      const { spool: _spool, ...summary } = drainOutcome;
      lifecycleSpoolAutoDrain = summary;
    }
  }
  const shouldExposeLifecycleSpool = Boolean(
    lifecycleSpool && (options.doctor || options.update || options.repair || lifecycleSpool.attention_required || lifecycleSpoolAutoDrain),
  );
  const lifecycleSpoolWarn = spoolBacklogWarning(shouldExposeLifecycleSpool ? lifecycleSpool : null);
  const report = {
    root: detection.root,
    adapterProvenance: adapterProvenanceForMcpTarget(mcpTarget),
    mode: plan.mode,
    writeMode,
    ...(options.doctor ? homeInstallNote(detection.root, detection.home, INSTALLER_DOCTOR_COMMAND) : {}),
    toolProfile: selfTest.mcp_tool_profile || initialToolProfileReport(options.toolProfile),
    detected: {
      node: detection.node,
      python: detection.python,
      claudeCode: detection.claudeCode,
      cursor: detection.cursor,
      cline: detection.cline,
      windsurf: detection.windsurf,
      gemini: detection.gemini,
      antigravity: detection.antigravity,
      antigravityIde: detection.antigravityIde,
      grok: detection.grok,
      codex: detection.codex,
      hermes: detection.hermes,
      openclaw: detection.openclaw,
      pi: detection.pi,
      vscode: detection.vscode,
      opencode: detection.opencode,
      rooCode: detection.rooCode,
      kiloCode: detection.kiloCode,
      zed: detection.zed,
      continueDev: detection.continueDev,
      mcpConfig: detection.mcpConfig,
    },
    activation: {
      requested: options.activate,
      agent_id: selfTest.agent_id || configuredAgentId || null,
      agent_id_source: configuredAgentId ? 'configured' : selfTest.agent_id_source || 'unresolved',
      server_confirmed: Boolean(selfTest.activation_verified),
      ...(selfTest.activation_identity_unresolved ? { exact_fix: selfTest.activation_exact_fix } : {}),
      activation_scope: selfTest.activation_scope || null,
      coverage_verified: false,
      passive_live: false,
      reload_required: Boolean(options.activate),
      next_action: selfTest.activation_next_action || null,
      receipt: selfTest.activation_receipt || null,
      profile,
    },
    loop_guard_configured: loopGuardConfigured,
    loop_guard_self_tested: loopGuardSelfTest.passed === true,
    loop_guard_observed: false,
    loop_guard: loopGuardSelfTest,
    harnessReload,
    firstCapture: firstCapturePath(detection),
    hermes,
    mcp_runtime: mcpRuntimeReport(mcpRuntime, { legacyNpxHooks: legacyNpxHookFiles(detection), switchIgnored: options.localRuntimeSwitchIgnored === true }),
    changes,
    ...(homeConfigChanges.length ? { home_config_changes: homeConfigChanges } : {}),
    ...(managedRootsRefresh.refreshed_roots.length || managedRootsRefresh.pruned_roots.length
      ? { managed_roots_refresh: { refreshed_roots: managedRootsRefresh.refreshed_roots, pruned_roots: managedRootsRefresh.pruned_roots } }
      : {}),
    ...(plan.update_skipped ? { update_skipped: plan.update_skipped } : {}),
    ...(plan.skipped_hosts ? { skipped_hosts: plan.skipped_hosts } : {}),
    risk_warnings: riskList,
    ...(lifecycleSpoolAutoDrain ? { lifecycle_spool_auto_drain: lifecycleSpoolAutoDrain } : {}),
    doctor: {
      claude_settings: claudeSettings,
      ...(plan.skipped_hosts ? { skipped_hosts: plan.skipped_hosts } : {}),
      ...(hooksMissingHosts.length ? { hooks_missing_hosts: hooksMissingHosts } : {}),
      active: Boolean(!selfTest.skipped && selfTest.active),
      ...(options.doctor ? { seatbelt: seatbeltReport(seatbeltStatus, seatbeltRefusal) } : {}),
      missingEnv: options.apiKey ? [] : ['MARROW_API_KEY'],
      envHints,
      // A host whose Marrow plugin supplies the hooks is not missing them (doctor reports it instead).
      missingHooks: changes.filter((change) => change.changed && !pluginHookLabels.has(change.label)).map((change) => change.label),
      agent_plugins: agentPlugins.map((plugin) => ({ host: plugin.host, counted: plugin.counted, version: plugin.version || null, path: plugin.path || null, hooks: plugin.events || [], summary: describeAgentPlugin(plugin) })),
      ...(keyProblems.length ? { key_problems: keyProblems.map((problem) => ({ state: problem.state === 'empty' ? 'key_empty' : 'key_unusable', source: problem.source, ...(problem.state === 'empty' ? { key_name: problem.name } : {}), summary: keyProblemLine(problem) })) } : {}),
      ...(plan.absent_mcp_config ? { mcp_config_host_unknown: plan.absent_mcp_config.map((entry) => ({ label: entry.label, file: path.relative(detection.root, entry.path) })) } : {}),
      duplicate_hooks: duplicateHooks,
      stale_hooks: staleHooks,
      mcpProcesses: reportedMcpProcesses,
      mcpConfigurations,
      ...(shouldExposeLifecycleSpool ? { lifecycle_spool: lifecycleSpool } : {}),
      ahead_unverified_versions: aheadUnverifiedVersions,
      automatic_mcp_repair_suppressed: automaticMcpRepairSuppressed,
      registry_verification_action: registryVerificationAction,
      mcp_update_required: mcpUpdateRequired,
      restart_required: mcpUpdateRequired || updateAwaitingRestart,
      restart_instruction: mcpUpdateRequired || updateAwaitingRestart ? INSTALLER_RESTART_INSTRUCTION : null,
      verification_command: mcpUpdateRequired || updateAwaitingRestart ? INSTALLER_DOCTOR_COMMAND : null,
      loop_guard_configured: loopGuardConfigured,
      loop_guard_self_tested: loopGuardSelfTest.passed === true,
      loop_guard_observed: false,
      recommendedFix: registryVerificationAction
        || (updateAwaitingRestart ? INSTALLER_RESTART_INSTRUCTION : null)
        || mcpProcesses.exact_fix || mcpConfigurations.exact_fix || (!options.apiKey
        ? keyProblems.length
          ? keyFix
        : pluginCoversKeyFix
          ? `${envHints.length ? `MARROW_API_KEY was found in a likely env file at ${envHints[0]}. ` : ''}${pluginKeyFix(countedPlugins)}`
        : envHints.length
          ? `MARROW_API_KEY was found in a likely env file at ${envHints[0]}. Load that key from trusted secret storage, export only MARROW_API_KEY, then run npx @getmarrow/install --repair.`
          : 'Set MARROW_API_KEY, then run npx @getmarrow/install --repair.'
        : controller.exact_fix || selfTest.recommended_fix || null),
      healthCommand: 'npx -y --package=@getmarrow/mcp@latest marrow-mcp ping',
    },
    remediation,
    sdkDependency,
    controller,
    local_control: localControl,
    selfTest,
    warnings: [
      ...riskList.map((entry) => entry.text),
      ...(options.keyFromArg
        ? ['Avoid --key in shared shells because command-line arguments can be visible in process listings. Prefer MARROW_API_KEY in your environment or secret manager.']
        : []),
      ...(mcpProcesses.ahead_unverified
        ? ['Registry-unverified ahead Marrow MCP clients are active. Automatic repair is suppressed; run the exact registry verification action before owner-directed replacement.']
        : !mcpProcesses.healthy && options.update && !options.doctor
        ? [staleProcessSummaryLine(mcpProcesses)].filter(Boolean)
        : !mcpProcesses.healthy && !options.update && !options.doctor
        ? [`Stale, mixed, or version-unknown Marrow MCP clients are active. Run ${INSTALLER_UPDATE_COMMAND}; the installer will report the one required restart and later doctor verification.`]
        : []),
      ...(mcpConfigurations.ahead_unverified || changes.some((change) => change.automatic_repair_suppressed)
        ? ['Registry-unverified ahead Marrow MCP configuration was preserved. It was not copied into other managed targets, and automatic repair is suppressed for that surface.']
        : !mcpConfigurations.healthy && !options.update && !options.doctor
        ? [`Stale, mixed, or version-unknown Marrow MCP versions remain in the detected workspace. Run ${INSTALLER_UPDATE_COMMAND} once to synchronize its managed surfaces.`]
        : []),
      ...(lifecycleSpoolWarn ? [lifecycleSpoolWarn] : []),
    ],
  };
  if (keylessDoctor) KEYLESS_DOCTOR_REPORTS.add(report);
  return report;
}

function activationFailureFix(message, configuredAgentId = '') {
  return identityRefusalFix(message, configuredAgentId) || INSTALLER_DOCTOR_COMMAND;
}

function installCommandFor(options) {
  return options.update ? INSTALLER_UPDATE_COMMAND : 'npx -y @getmarrow/install@latest activate';
}

// Static text: it never echoes a key, a command line or a path. The stored-file form comes first
// because a key typed on a command line lands in shell history.
function missingKeyMessage(options) {
  const command = installCommandFor(options);
  return `Marrow needs your API key. Nothing was written. Create a key at https://getmarrow.ai/signup, save it as MARROW_API_KEY=your_key in the owner-only file ~/.marrow/env, then run chmod 700 ~/.marrow && chmod 600 ~/.marrow/env, then run: ${command}  (fallback: MARROW_API_KEY=your_key ${command})`;
}

// One summary for the one-command paths (first install and update). The full report goes to a
// private log file. Nothing here prints the API key.
// One verdict for the self-test, used by the summary and by key storage: it passed only when it
// ran, raised no error, found the account active and Marrow committed the closure.
function selfTestVerdict(selfTest = {}) {
  const untrusted = !selfTest.skipped && !selfTest.error && Boolean(selfTest.active) && selfTest.decision_committed !== true;
  const failed = !selfTest.skipped && (Boolean(selfTest.error) || !selfTest.active || untrusted);
  return { untrusted, failed, passed: !selfTest.skipped && !failed };
}

function installSummaryLines(report, options) {
  const selfTest = report.selfTest || {};
  const activation = report.activation || {};
  const lines = [];
  const { untrusted, failed: selfTestFailed } = selfTestVerdict(selfTest);
  if (selfTest.skipped) {
    lines.push(`Marrow ${INSTALLER_ADAPTER_VERSION}: configuration updated; self-test skipped (${selfTest.reason}).${selfTest.exact_fix ? ` Fix: ${selfTest.exact_fix}` : ''}`);
  } else if (untrusted) {
    lines.push(`Marrow ${INSTALLER_ADAPTER_VERSION}: self-test decision ${selfTest.decision_id} was recorded without trusted closure (committed was not true). Fix: ${INSTALLER_DOCTOR_COMMAND}`);
  } else if (selfTestFailed) {
    const fix = identityRefusalFix(selfTest.error, activation.agent_id_source === 'configured' ? activation.agent_id : '')
      || report.doctor?.recommendedFix || INSTALLER_DOCTOR_COMMAND;
    lines.push(`Marrow ${INSTALLER_ADAPTER_VERSION}: self-test failed: ${selfTest.error || 'Marrow reported this account as inactive'}. Fix: ${fix}`);
  } else {
    const agent = activation.agent_id
      ? `; agent ${activation.agent_id} (${activation.agent_id_source === 'configured' ? 'configured' : 'resolved by Marrow'})`
      : '';
    lines.push(`Marrow ${INSTALLER_ADAPTER_VERSION}: healthy. Self-test decision ${selfTest.decision_id} committed${agent}.`);
  }
  if (activation.exact_fix) lines.push(`Activation: ${activation.exact_fix}`);
  const apiKey = report.api_key || {};
  if (apiKey.source === 'owner_env_file' && apiKey.path) lines.push(`API key: read from ${apiKey.path}.`);
  if (apiKey.owner_files_disagree) {
    lines.push('Warning: ~/.marrow/env.local and ~/.marrow/env hold different Marrow keys. env.local takes precedence for the installer, hooks and the MCP server; keep only the intended key.');
  }
  const controller = report.controller || {};
  if (controller.restarted) {
    lines.push(`Controller restarted: ${controller.restarted.from_versions.join(', ')} -> ${controller.restarted.to_version}.`);
  } else if (controller.active && controller.changed) {
    lines.push('Controller started.');
  } else if (report.local_control?.state === 'disabled') {
    lines.push('Local control is disabled by the owner, so the controller was left stopped.');
  } else if (options.controller !== false && !controller.active && controller.exact_fix && controller.required !== false) {
    lines.push(`Controller: ${controller.state}. Fix: ${controller.exact_fix}`);
  }
  const hermes = report.hermes || {};
  if (hermes.state === 'configured') {
    lines.push(`Hermes: added the Marrow MCP server to ${hermes.config_path}; the undo steps are in the full report. Restart Hermes to load it.`);
  } else if (hermes.state === 'already_configured') {
    lines.push('Hermes: the Marrow MCP server is already configured.');
  } else if (hermes.state === 'refused' || hermes.state === 'config_not_found' || hermes.state === 'preserved_unverified_ahead') {
    lines.push(`Hermes: ${hermes.config_path || 'config.yaml'} was not changed. The exact block to add is in the full report.`);
  }
  const ownerKey = report.owner_key_storage || {};
  if (ownerKey.state === 'written') {
    lines.push(`Saved your API key in ${ownerKey.path} (only you can read it), so Claude Code finds it when opened from the desktop app, an IDE or a new terminal.`);
  } else if (ownerKey.state === 'different_key_present') {
    lines.push(`Note: ${ownerKey.path} holds a different Marrow key, and Claude Code uses that one when opened outside this terminal. To use this key there, remove that key from the file and run npx @getmarrow/install again.`);
  } else if (ownerKey.state && !['present', 'no_key'].includes(ownerKey.state)) {
    lines.push(`Note: your API key was not saved for Claude Code opened outside this terminal (${ownerKey.path || '~/.marrow/env'} is not a private owner-only file).`);
  }
  if (hermes.owner_key_storage?.state === 'written') {
    lines.push('Stored your API key in ~/.marrow/env (mode 600) so the Hermes MCP server can read it; Hermes passes no other environment to MCP servers.');
  } else if (hermes.owner_key_storage?.state === 'different_key_present') {
    lines.push('Note: ~/.marrow/env already holds a different Marrow key; the Hermes MCP server will use that one.');
  }
  if ((report.changes || []).some((change) => change.identity_record_invalid)) lines.push(`Note: ${IDENTITY_RECORD_INVALID_LINE}.`);
  for (const change of report.changes || []) {
    for (const kept of change.identity_kept || []) {
      lines.push(kept.reason === 'pre_record'
        ? `Kept agent identity ${kept.value} (set before this installer recorded identities) in ${change.path}.`
        : `Kept agent identity ${kept.value} (recorded by this installer) in ${change.path}.`);
    }
  }
  for (const skipped of report.skipped_hosts || []) lines.push(`Skipped ${skipped.label}: ${skipped.message}`);
  const missingHosts = groupMissingHosts(report.update_skipped);
  for (const host of missingHosts.hosts.keys()) lines.push(missingHooksLine(host));
  if (missingHosts.others.length) {
    lines.push(`Update left ${missingHosts.others.length} file(s) alone that have no Marrow config (${missingHosts.others.map((skipped) => skipped.label).join(', ')}); ${UPDATE_SKIPPED_FIX}.`);
  }
  const divergences = (report.changes || []).flatMap((change) => (change.identity_divergence || []).map((divergence) => ({ ...divergence, path: change.path })));
  if (divergences.length) {
    lines.push(`MCP config identity reset: ${divergences.map((divergence) => `${divergence.field} in ${divergence.path}`).join('; ')}. Details and the allowlist fix are in the full report.`);
  }
  for (const warning of report.risk_warnings || []) lines.push(`Warning: ${warning.text}`);
  if (report.mcp_runtime?.reason === 'downgrade_blocked' && report.mcp_runtime.message) {
    lines.push(`Warning: ${report.mcp_runtime.message}`);
  }
  const staleProcessLine = staleProcessSummaryLine(report.doctor?.mcpProcesses);
  if (staleProcessLine) lines.push(`Warning: ${staleProcessLine}`);
  if (report.lifecycle_spool_auto_drain?.attempted && report.lifecycle_spool_auto_drain.drained > 0) {
    const ad = report.lifecycle_spool_auto_drain;
    const remaining = ad.after.pending || ad.after.failed
      ? ` (${ad.after.failed} failed, ${ad.after.pending} pending remaining)`
      : '';
    lines.push(`Lifecycle spool auto-drained: ${ad.drained} event(s) delivered${remaining}.`);
  }
  const spoolWarn = spoolBacklogWarning(report.doctor?.lifecycle_spool);
  if (spoolWarn) lines.push(`Warning: ${spoolWarn}`);
  const reload = report.harnessReload || {};
  if (reload.required && reload.instruction && hermes.state !== 'configured') lines.push(`Restart: ${reload.instruction}`);
  else if (reload.required && reload.clients?.some((entry) => entry.client !== 'hermes')) {
    lines.push(`Restart: ${reload.clients.filter((entry) => entry.client !== 'hermes').map((entry) => entry.restart).join(' ')}`);
  }
  return { lines, selfTestFailed };
}

// Runs after a Claude Code plugin update succeeds: refreshes non-Claude host configs in this
// project and in home, refreshes other recorded managed roots, updates/prunes cached runtimes and
// old plugin/_npx caches, and warns about any stale running marrow-mcp processes — while NEVER
// writing duplicate Claude settings hooks or opening key files (~/.marrow/env).
function runPostPluginUpdate(options, updatePath, { out = (line) => process.stdout.write(`${line}\n`) } = {}) {
  const home = path.resolve(updatePath.home || options.home || options.cwd);
  const project = path.resolve(updatePath.project || options.cwd || home);
  const mcpTarget = options.mcpTarget || executableMcpTarget(options);
  const detection = detectEnvironment(project, {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
  });

  // 1. Refresh non-Claude host configs in the current project (never write Claude settings hooks next to a plugin).
  let projectChanges = [];
  const projectNonClaudeManaged = marrowManagedRootFiles(detection.root)
    .filter((rel) => rel !== path.join('.claude', 'settings.json'));
  if (projectNonClaudeManaged.length > 0) {
    try {
      const explicitAgentId = options.agentIdFromArg === true;
      const plan = buildPlan(detection, {
        ...options,
        agentId: explicitAgentId ? options.agentId : '',
        cwd: detection.root,
        home,
        update: true,
        updateOnly: true,
        skipClaudeSettings: true,
        skipHomeConfigs: true,
        mcpTarget,
      });
      projectChanges = applyPlan(plan, { yes: true, dryRun: false, doctor: false });
    } catch {
      // Do not fail the completed plugin update on an unrelated host file error.
    }
  }

  // 2. Refresh all existing Marrow-managed home-level non-Claude configs (~/.claude.json, ~/.cursor/mcp.json, etc.).
  const homeChanges = refreshHomeManagedConfigs(home, {
    ...options,
    skipClaudeSettings: true,
    mcpTarget,
    alreadyHandledPaths: projectChanges.map((change) => change.path),
  });

  // 3. Refresh other recorded managed roots from ~/.marrow/managed-roots.json (skipping Claude settings next to user plugin).
  const managedRoots = refreshManagedRoots(home, detection.root, {
    ...options,
    skipClaudeSettings: updatePath.scope === 'user',
    mcpTarget,
  });
  if (projectNonClaudeManaged.length > 0) {
    recordManagedRoot(home, detection.root);
  }

  // 4. Prune older plugin caches and older _npx caches, and update/prune ~/.marrow/runtime/mcp if present or used.
  const hasLocalRuntimeDir = (() => {
    try {
      const stat = fs.lstatSync(path.join(home, '.marrow', 'runtime', 'mcp'));
      return stat.isDirectory() && !stat.isSymbolicLink();
    } catch {
      return false;
    }
  })();
  let runtimeResult = null;
  const nonClaudePresent = projectChanges.length > 0 || homeChanges.length > 0 || managedRoots.changes.length > 0;
  if (hasLocalRuntimeDir || nonClaudePresent) {
    runtimeResult = resolveMcpRuntime(detection, { ...options, home, yes: true, dryRun: false, doctor: false }, mcpTarget);
    if (runtimeResult && (runtimeResult.state === 'installed' || runtimeResult.state === 'present')) {
      removeOtherRuntimes(home, mcpTarget.version, options.hookPlatform ? { platform: options.hookPlatform } : {});
    }
  } else {
    if (compatibleMcpTargetVersion(mcpTarget.version)) {
      try {
        writeMinRuntimeVersion(home, mcpTarget.version, options.hookPlatform ? { platform: options.hookPlatform } : {});
      } catch {
        // best-effort floor advance after verified plugin update
      }
    }
    pruneOldHostPluginCaches(home);
    pruneOldNpxCaches(home, { mcpVersion: mcpTarget.version, installVersion: INSTALLER_ADAPTER_VERSION });
  }

  const updatedPaths = [
    ...projectChanges.filter((c) => c.applied).map((c) => c.path),
    ...homeChanges.filter((c) => c.applied).map((c) => c.path),
    ...managedRoots.changes.filter((c) => c.applied).map((c) => c.path),
  ];
  if (updatedPaths.length > 0) {
    out(`Refreshed ${updatedPaths.length} non-Claude Marrow config file(s) to @getmarrow/mcp@${mcpTarget.version}.`);
  }
  if (runtimeResult?.removed_versions?.length) {
    out(`Removed older cached MCP runtime(s): ${runtimeResult.removed_versions.join(', ')}.`);
  }
  if (runtimeResult?.reason === 'downgrade_blocked' && runtimeResult.message) {
    out(`Warning: ${runtimeResult.message}`);
  }

  // 5. Always inspect running marrow-mcp processes and warn on stale PIDs/versions.
  const procs = inspectMcpProcesses({
    commands: options.processCommands,
    expectedTarget: mcpTarget,
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.psRunner ? { psRunner: options.psRunner } : {}),
    ...(options.procRoot ? { procRoot: options.procRoot } : {}),
  });
  const staleLine = staleProcessSummaryLine(procs);
  if (staleLine) out(`Warning: ${staleLine}`);
  let lifecycleSpool = inspectLifecycleSpool(home, options.platform ? { platform: options.platform } : {});
  let lifecycleSpoolAutoDrain = null;
  if (String(options.apiKey || '').trim() && (lifecycleSpool.pending > 0 || lifecycleSpool.failed > 0)) {
    const drainOutcome = autoDrainLifecycleSpool({
      home,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      agentId: options.agentId,
      mcpRuntime: runtimeResult,
      mcpTarget,
      spoolBefore: lifecycleSpool,
      mode: 'setup',
      platform: options.platform,
      hookPlatform: options.hookPlatform,
      execPath: options.spoolDrainExecPath,
      timeoutMs: options.spoolDrainTimeoutMs,
      runner: options.spoolDrainRunner,
    });
    lifecycleSpool = drainOutcome.spool;
    if (drainOutcome.attempted) {
      const { spool: _spool, ...summary } = drainOutcome;
      lifecycleSpoolAutoDrain = summary;
      if (summary.drained > 0) {
        const remaining = summary.after.pending || summary.after.failed
          ? ` (${summary.after.failed} failed, ${summary.after.pending} pending remaining)`
          : '';
        out(`Lifecycle spool auto-drained: ${summary.drained} event(s) delivered${remaining}.`);
      }
    }
  }
  const spoolWarn = spoolBacklogWarning(lifecycleSpool);
  if (spoolWarn) out(`Warning: ${spoolWarn}`);
  return { projectChanges, homeChanges, managedRoots, runtimeResult, mcpProcesses: procs, lifecycleSpool, ...(lifecycleSpoolAutoDrain ? { lifecycleSpoolAutoDrain } : {}) };
}

function writeInstallLog(home, text) {
  const directory = path.join(home, '.marrow', 'logs');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Object.assign(new Error('unsafe log directory'), { code: 'UNSAFE_LOG_DIRECTORY' });
  fs.chmodSync(directory, 0o700);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(directory, `install-${stamp}-${process.pid}.log`);
  fs.writeFileSync(filePath, text, { flag: 'wx', mode: 0o600 });
  return filePath;
}

// Where the key may go, decided once for every installer flow (install, activate, update, doctor and the
// self-test), by where the key that is sent came from: `ownerKey` is given only when that key is the
// owner-file key. A key read from the owner file reaches only the default endpoint or one that same file
// names or lists: a URL that only the environment or --base-url names cannot move it, whatever --key
// said, and with neither the file's own URL is used. Whatever the source, a URL that is not https
// (loopback may be http) stops the run before any network call.
function enforceKeyEndpoint(options, ownerKey) {
  if (ownerKey && ownerKey.apiKey) {
    const decision = ownerKeyBaseUrl({ candidate: options.baseUrlSource ? options.baseUrl : '', ownerValues: ownerKey.endpoint, fileName: ownerKey.fileName, source: options.baseUrlSource || undefined });
    options.baseUrl = decision.baseUrl;
    emitNoticeOnce(decision.notice);
  }
  options.baseUrl = assertSafeBaseUrl(options.baseUrl, options.baseUrlSource === 'the --base-url option' ? '--base-url' : 'MARROW_BASE_URL');
  return options;
}

// `seams.terminal` is a test seam only (as control disable's options.terminal): bin/marrow-install.js passes argv alone.
async function runCli(argv, seams = {}) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(usage());
    return;
  }
  if (options.uninstall) {
    // The same owner terminal test as control disable, before anything is read or changed (preview included).
    assertUninstallOwnerTerminal(seams && seams.terminal);
    const report = await uninstall(options);
    if (options.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else printUninstallReport(report);
    return;
  }
  // `update` and `--repair` update the install kind that is there (a plugin through its host CLI) and never add a second copy.
  const updatePath = options.update && !options.dryRun && !options.doctor ? runUpdatePath(options) : null;
  if (updatePath?.done) {
    // Only run the non-Claude/runtime/process follow-through when a plugin update actually succeeded;
    // refusals and unknown states still exit immediately with zero changes.
    if (updatePath.kind === 'plugin' && (!process.exitCode || process.exitCode === 0)) {
      runPostPluginUpdate(options, updatePath);
    }
    return;
  }
  if (options.yes && !options.dryRun && !options.doctor && !(await confirmUserWide(options))) { process.exitCode = 3; return; }
  // An empty or whitespace-only key from any source (environment, --key, owner file) is missing.
  options.apiKey = String(options.apiKey || '').trim();
  const stored = readOwnerKeyDetail(options.home);
  stored.apiKey = String(stored.apiKey || '').trim();
  const keyInfo = { source: options.apiKey ? 'environment' : null, path: null, owner_files_disagree: stored.conflict };
  if (!options.apiKey && stored.apiKey) {
    options.apiKey = stored.apiKey;
    keyInfo.source = 'owner_env_file';
    keyInfo.path = stored.source;
  }
  enforceKeyEndpoint(options, keyInfo.source === 'owner_env_file' ? stored : null);
  const oneCommand = Boolean((options.activate || options.update) && !options.dryRun && !options.doctor);
  // Any write run without a key stops here, before anything is written: hooks installed with no
  // key would deny protected actions on the next harness start. Previews, doctor and uninstall
  // are not write runs.
  const writeRun = Boolean(options.yes && !options.dryRun && !options.doctor);
  if ((oneCommand || writeRun) && !options.apiKey) {
    // An update aimed at an unmanaged directory is refused first; it needs no key to answer.
    if (options.update) {
      assertUpdateTargetsManagedRoot(detectEnvironment(options.cwd, {
        ...process.env,
        HOME: options.home || options.cwd,
        USERPROFILE: options.home || options.cwd,
      }));
    }
    process.stdout.write(`${missingKeyMessage(options)}\n`);
    process.exitCode = 2;
    return;
  }
  let report;
  try {
    report = await install(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!oneCommand || options.json || !/^Marrow activation failed/.test(message)) throw error;
    process.stderr.write(`Marrow ${INSTALLER_ADAPTER_VERSION}: ${message}. Fix: ${activationFailureFix(message, String(options.agentId || '').trim())}\n`);
    process.exitCode = 1;
    return;
  }
  // Claude Code opened from the desktop app, an IDE or a new terminal has no MARROW_API_KEY.
  // The MCP server and hooks read ~/.marrow/env, so a first install stores a key that came
  // from the environment there (owner-only), once the self-test passed by the same verdict the
  // summary prints (never on an untrusted closure), with --json and --verbose too.
  const keyWorked = report.selfTest ? selfTestVerdict(report.selfTest).passed : false;
  if (options.activate && !options.update && keyInfo.source === 'environment' && !options.keyFromArg && keyWorked) {
    try {
      const stored = ensureOwnerApiKey(options.home, options.apiKey);
      report.owner_key_storage = { state: stored.state, path: stored.path };
    } catch {
      report.owner_key_storage = { state: 'not_written', path: null };
    }
  }
  if (options.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return;
  }
  if (!oneCommand || options.verbose) {
    const plainDoctor = argv.length === 1 || (argv.length === 2 && argv[1] === '--self-test');
    if (plainDoctor && argv[0] === 'doctor' && KEYLESS_DOCTOR_REPORTS.has(report)) printKeylessDoctor(report);
    else printReport(report);
    return;
  }
  report.api_key = keyInfo;
  const { lines, selfTestFailed } = installSummaryLines(report, options);
  let full = '';
  printReport(report, (text) => { full += text; });
  let logPath = null;
  let logError = null;
  try {
    logPath = writeInstallLog(options.home, full);
  } catch (error) {
    logPath = null;
    // F-a: the error code only (EACCES, ENOSPC, ...): never the message text, which can carry other paths.
    logError = error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(error.code) ? error.code : 'UNKNOWN';
  }
  process.stdout.write(`${[...lines, ...(updatePath ? settingsUpdateSummary(updatePath) : [])].join('\n')}\n`);
  if (logPath) process.stdout.write(`Full report: ${logPath}\n`);
  else process.stdout.write(`\nThe install log was not written to ~/.marrow/logs (${logError}); the full report follows.\n${full}`);
  if (selfTestFailed) process.exitCode = 1;
}

module.exports = {
  argumentLabel,
  enforceKeyEndpoint,
  maintenanceMcpRuntime,
  parseArgs,
  detectEnvironment,
  detectGeminiCli,
  detectAntigravityCli,
  executableOnPath,
  assertSafeGrokHookTarget,
  exactExecutableFile,
  clineHookContract,
  upsertAntigravityHooks,
  withoutMarrowAntigravityHooks,
  confirmUserWide, findUp,
  buildPlan,
  applyPlan,
  install,
  runSelfTest,
  runLoopGuardSelfTest,
  loopGuardInvocation,
  runCli,
  passiveInstructions,
  passiveRuntimeSource,
  inspectSdkDependency,
  inspectLifecycleSpool,
  spoolBacklogWarning,
  autoDrainLifecycleSpool,
  CONTROLLER_SPOOL_AUTO_DRAIN_COOLDOWN_MS,
  LIFECYCLE_SPOOL_AUTO_DRAIN_TIMEOUT_MS,
  inspectMcpProcesses,
  inspectMcpConfigurations,
  staleProcessSummaryLine,
  managedRootsPath,
  normalizeManagedRoot,
  readManagedRoots,
  writeManagedRoots,
  recordManagedRoot,
  refreshHomeManagedConfigs,
  refreshManagedRoots,
  runPostPluginUpdate,
  upsertClaudeJsonMcpServers,
  buildInstallValueMoment,
  buildTokenValueProof,
  stableAgentId,
  detectedClient,
  localControllerAgentId,
  identityAllowlist,
  activationProfile,
  claudeNativeHookFingerprint,
  codexNativeHookFingerprint,
  hostApprovalHooksSupported,
  uninstall,
  printUninstallReport,
  CURSOR_PRE_TOOL_USE_HOST_APPROVAL_MATCHER,
  GEMINI_PRE_ACTION_GUARD_COMMAND,
  GEMINI_CONTEXT_HOOK_COMMAND,
  MCP_PERMISSION_REQUEST_HOOK_COMMAND,
  cursorNativeHookFingerprint,
  clineNativeHookFingerprint,
  windsurfNativeHookFingerprint,
  geminiNativeHookFingerprint,
  grokNativeHookFingerprint,
  GROK_CONTEXT_HOOK_COMMAND,
  GROK_PRE_ACTION_HOOK_COMMAND,
  GROK_ACTION_RESULT_HOOK_COMMAND,
  GROK_SESSION_END_HOOK_COMMAND,
  GROK_NATIVE_HOOK_MATCHER,
  NATIVE_HOOK_MATCHER,
  CODEX_NATIVE_HOOK_MATCHER,
  CURSOR_NATIVE_HOOK_MATCHER,
  GEMINI_NATIVE_HOOK_MATCHER,
  printReport,
  printKeylessDoctor,
  KEYLESS_DOCTOR_REPORTS,
  installSummaryLines,
  buildMcpToolProfileReport,
  resolveMcpTargetVersion,
  resolveToolProfile,
  PRIMARY_TOOL_NAMES,
  ADAPTER_PROVENANCE,
  HARNESS_CAPABILITY_REGISTRY,
  defaultHarnessInstallMatrix,
  harnessReloadPlan,
  firstCapturePath,
};
