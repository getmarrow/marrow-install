'use strict';

// Clean, zero-dependency config transformers for multi-harness MCP support:
// - VS Code / GitHub Copilot (.vscode/mcp.json -> "servers" schema)
// - OpenCode (opencode.json / ~/.config/opencode/opencode.json -> "mcp" schema)
// - Zed (.zed/settings.json / ~/.config/zed/settings.json -> "context_servers" schema with JSONC safety)
// - Continue.dev (.continue/mcpServers/marrow.yaml -> v1 drop-in YAML)

function stripJsonc(text) {
  let out = '';
  let i = 0;
  const len = text.length;
  let inString = false;
  while (i < len) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < len && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < len) {
        if (text[i] === '*' && text[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        if (text[i] === '\n') out += '\n';
        i += 1;
      }
      if (!closed) return { error: 'unterminated block comment' };
      continue;
    }
    out += ch;
    i += 1;
  }
  // Remove trailing commas outside strings (before } or ]).
  let clean = '';
  let j = 0;
  inString = false;
  while (j < out.length) {
    const ch = out[j];
    if (inString) {
      clean += ch;
      if (ch === '\\' && j + 1 < out.length) {
        clean += out[j + 1];
        j += 2;
        continue;
      }
      if (ch === '"') inString = false;
      j += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      clean += ch;
      j += 1;
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (out[k] === '}' || out[k] === ']') {
        j += 1;
        continue;
      }
    }
    clean += ch;
    j += 1;
  }
  return { text: clean };
}

function parseJsoncObject(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const trimmed = text.trim();
  if (!trimmed) return { object: {}, hasComments: false };
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'root is not a JSON object' };
    }
    return { object: parsed, hasComments: false };
  } catch {
    // Fall through to JSONC parsing.
  }
  const stripped = stripJsonc(text);
  if (stripped.error) return { error: stripped.error };
  try {
    const parsed = JSON.parse(stripped.text.trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'root is not a JSON object' };
    }
    return { object: parsed, hasComments: true };
  } catch {
    return { error: 'invalid JSONC syntax' };
  }
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalValue(value[key])]));
}

function deepEqual(left, right) {
  return JSON.stringify(canonicalValue(left)) === JSON.stringify(canonicalValue(right));
}

function upsertVscodeMcpObject(config, { launch, env }) {
  const base = config && typeof config === 'object' && !Array.isArray(config) ? { ...config } : {};
  const servers = base.servers && typeof base.servers === 'object' && !Array.isArray(base.servers)
    ? { ...base.servers }
    : {};
  servers.marrow = {
    type: 'stdio',
    command: launch.command,
    args: launch.args,
    env,
  };
  base.servers = servers;
  return base;
}

function withoutMarrowVscodeMcpServer(config, isOurEntry) {
  const servers = config?.servers;
  const entry = servers && typeof servers === 'object' && !Array.isArray(servers) ? servers.marrow : null;
  if (!entry) return { settings: config, removed: 0, kept: 0, custom: false };
  if (!isOurEntry(entry)) return { settings: config, removed: 0, kept: 1, custom: true };
  const nextServers = { ...servers };
  delete nextServers.marrow;
  const result = { ...config, servers: nextServers };
  if (Object.keys(nextServers).length === 0) delete result.servers;
  return { settings: result, removed: 1, kept: Object.keys(nextServers).length, custom: false };
}

function upsertOpenCodeMcpObject(config, { launch, env }) {
  const base = config && typeof config === 'object' && !Array.isArray(config) ? { ...config } : {};
  const mcp = base.mcp && typeof base.mcp === 'object' && !Array.isArray(base.mcp)
    ? { ...base.mcp }
    : {};
  mcp.marrow = {
    type: 'local',
    command: [launch.command, ...launch.args],
    enabled: true,
    environment: env,
  };
  base.mcp = mcp;
  return base;
}

function withoutMarrowOpenCodeMcpServer(config, isOurEntry) {
  const mcp = config?.mcp;
  const entry = mcp && typeof mcp === 'object' && !Array.isArray(mcp) ? mcp.marrow : null;
  if (!entry) return { settings: config, removed: 0, kept: 0, custom: false };
  const cmd = Array.isArray(entry.command) ? entry.command.map(String) : [];
  const ours = entry.type === 'local' && cmd.length >= 1 && isOurEntry({ command: cmd[0], args: cmd.slice(1) });
  if (!ours) return { settings: config, removed: 0, kept: 1, custom: true };
  const nextMcp = { ...mcp };
  delete nextMcp.marrow;
  const result = { ...config, mcp: nextMcp };
  if (Object.keys(nextMcp).length === 0) delete result.mcp;
  return { settings: result, removed: 1, kept: Object.keys(nextMcp).length, custom: false };
}

function zedManualBlock({ launch, env }) {
  return JSON.stringify({
    context_servers: {
      marrow: {
        command: {
          path: launch.command,
          args: launch.args,
          env,
        },
      },
    },
  }, null, 2);
}

// Surgically inserts `"context_servers": { ... }` before the final closing `}` of a JSONC object
// so existing user comments in Zed settings.json are preserved. Always verified by re-parsing.
function insertZedContextServersPreservingComments(rawText, desiredMarrow) {
  const closeIndex = rawText.lastIndexOf('}');
  if (closeIndex < 0) return null;
  const beforeClose = rawText.slice(0, closeIndex);
  const afterClose = rawText.slice(closeIndex);
  const strippedBefore = stripJsonc(beforeClose);
  if (strippedBefore.error) return null;
  const trimmedBefore = strippedBefore.text.trimEnd();
  const lastToken = trimmedBefore[trimmedBefore.length - 1];
  const emptyObj = lastToken === '{';
  const needsComma = !emptyObj && lastToken !== ',';
  const entryBlock = JSON.stringify({ marrow: desiredMarrow }, null, 2)
    .split('\n')
    .map((line, index) => (index === 0 ? line : `  ${line}`))
    .join('\n');
  const insertion = `  "context_servers": ${entryBlock}`;
  const trimmedRaw = beforeClose.replace(/[ \t]+$/, '');
  let head;
  if (needsComma) {
    // Place comma right after the last non-whitespace, non-comment character.
    const lines = beforeClose.split('\n');
    let placed = false;
    for (let idx = lines.length - 1; idx >= 0; idx -= 1) {
      const line = lines[idx];
      // Find comment start outside string on this line
      let inStr = false;
      let commentAt = -1;
      for (let c = 0; c < line.length; c += 1) {
        if (inStr) {
          if (line[c] === '\\') { c += 1; continue; }
          if (line[c] === '"') inStr = false;
        } else if (line[c] === '"') {
          inStr = true;
        } else if (line[c] === '/' && (line[c + 1] === '/' || line[c + 1] === '*')) {
          commentAt = c;
          break;
        }
      }
      const code = commentAt >= 0 ? line.slice(0, commentAt) : line;
      const tail = commentAt >= 0 ? line.slice(commentAt) : '';
      const trimmedCode = code.trimEnd();
      if (trimmedCode.length > 0 && trimmedCode !== '{') {
        const trailingWs = code.slice(trimmedCode.length);
        lines[idx] = `${trimmedCode},${trailingWs}${tail}`;
        placed = true;
        break;
      }
    }
    if (!placed) return null;
    head = lines.join('\n');
  } else {
    head = trimmedRaw;
  }
  const sep = head.endsWith('\n') ? '' : '\n';
  const candidate = `${head}${sep}${insertion}\n${afterClose}`;
  const verified = parseJsoncObject(candidate);
  if (verified.error || !deepEqual(verified.object?.context_servers?.marrow, desiredMarrow)) {
    return null;
  }
  return candidate;
}

function planZedContextServersConfig(beforeText, { launch, env }) {
  const parsed = parseJsoncObject(beforeText);
  if (parsed.error) return { action: 'refuse', reason: parsed.error };
  const desired = {
    command: {
      path: launch.command,
      args: launch.args,
      env,
    },
  };
  const existing = parsed.object.context_servers && typeof parsed.object.context_servers === 'object' && !Array.isArray(parsed.object.context_servers)
    ? parsed.object.context_servers
    : null;
  if (existing && deepEqual(existing.marrow, desired)) {
    return { action: 'unchanged' };
  }
  if (parsed.hasComments && parsed.object.context_servers === undefined && beforeText.trim()) {
    const preserved = insertZedContextServersPreservingComments(beforeText, desired);
    if (preserved) return { action: 'update', content: preserved };
  }
  const next = {
    ...parsed.object,
    context_servers: {
      ...(existing || {}),
      marrow: desired,
    },
  };
  return { action: 'update', content: `${JSON.stringify(next, null, 2)}\n` };
}

function withoutMarrowZedContextServer(beforeText, isOurEntry) {
  const parsed = parseJsoncObject(beforeText);
  if (parsed.error) return { error: parsed.error, removed: 0, kept: 0, custom: false };
  const servers = parsed.object.context_servers;
  const entry = servers && typeof servers === 'object' && !Array.isArray(servers) ? servers.marrow : null;
  if (!entry) return { settings: parsed.object, removed: 0, kept: 0, custom: false };
  const cmd = entry.command && typeof entry.command === 'object' && !Array.isArray(entry.command) ? entry.command : null;
  const ours = Boolean(cmd && typeof cmd.path === 'string' && isOurEntry({ command: cmd.path, args: Array.isArray(cmd.args) ? cmd.args : [] }));
  if (!ours) return { settings: parsed.object, removed: 0, kept: 1, custom: true };
  const nextServers = { ...servers };
  delete nextServers.marrow;
  const result = { ...parsed.object, context_servers: nextServers };
  if (Object.keys(nextServers).length === 0) delete result.context_servers;
  return { settings: result, removed: 1, kept: Object.keys(nextServers).length, custom: false };
}

const SAFE_CONTINUE_MCP_ENV_KEYS = Object.freeze([
  'MARROW_PASSIVE_TOKEN_USAGE',
  'MARROW_PASSIVE_VALUE_REPORT',
  'MARROW_VALUE_REPORT_PERIOD',
  'MARROW_AGENT_RUNTIME',
  'MARROW_WORKFLOW_GATE',
  'MARROW_REQUIRE_OUTCOME_CLOSURE',
  'MARROW_PASSIVE_BRIEF',
]);

const CONTINUE_ALLOWED_ENV_KEYS = new Set([
  'MARROW_BASE_URL',
  'MARROW_CLIENT',
  'MARROW_FLEET_AGENT_ID',
  'MARROW_TOOL_PROFILE',
  ...SAFE_CONTINUE_MCP_ENV_KEYS,
]);

const CONTINUE_ENV_LINE_RE = /^      ([A-Z_][A-Z0-9_]*): ("(?:[^"\\\n]|\\.)*")$/;

function parseContinueMcpEnv(text) {
  if (!isMarrowContinueYaml(text)) return {};
  const lines = String(text || '').replace(/\r\n/g, '\n').trimEnd().split('\n');
  const env = {};
  for (let i = 11; i < lines.length; i += 1) {
    const match = lines[i].match(CONTINUE_ENV_LINE_RE);
    if (!match || !CONTINUE_ALLOWED_ENV_KEYS.has(match[1])) continue;
    try {
      const parsed = JSON.parse(match[2]);
      if (typeof parsed === 'string') env[match[1]] = parsed;
    } catch {
      // Ignore malformed env line
    }
  }
  return env;
}

function continueMcpYaml({
  version,
  baseUrl,
  agentId = '',
  toolProfile = 'unset',
  existingEnv = null,
  explicitAgentId = false,
  preserveExistingAgentId = false,
}) {
  const existing = existingEnv && typeof existingEnv === 'object' && !Array.isArray(existingEnv) ? existingEnv : {};
  const trimmedAgentId = String(agentId || '').trim();
  const rawExistingAgentId = typeof existing.MARROW_FLEET_AGENT_ID === 'string' ? existing.MARROW_FLEET_AGENT_ID.trim() : '';
  const validExistingAgentId = rawExistingAgentId && !/^\$\{[^}]+\}$/.test(rawExistingAgentId) && !/[\r\n]/.test(rawExistingAgentId)
    ? rawExistingAgentId
    : '';
  const finalAgentId = explicitAgentId === true && trimmedAgentId
    ? trimmedAgentId
    : validExistingAgentId
      ? validExistingAgentId
      : (preserveExistingAgentId !== true && trimmedAgentId ? trimmedAgentId : '');
  const reqProfile = String(toolProfile || 'unset').trim() || 'unset';
  const rawExistingProfile = typeof existing.MARROW_TOOL_PROFILE === 'string' ? existing.MARROW_TOOL_PROFILE.trim() : '';
  const finalProfile = reqProfile !== 'unset'
    ? reqProfile
    : (rawExistingProfile && rawExistingProfile !== 'unset' && !/[\r\n]/.test(rawExistingProfile) ? rawExistingProfile : 'unset');
  const rawExistingClient = typeof existing.MARROW_CLIENT === 'string' ? existing.MARROW_CLIENT.trim() : '';
  const finalClient = rawExistingClient && !/[\r\n]/.test(rawExistingClient) ? rawExistingClient : 'continue';
  const envLines = [
    `      MARROW_BASE_URL: ${JSON.stringify(baseUrl)}`,
    `      MARROW_CLIENT: ${JSON.stringify(finalClient)}`,
  ];
  if (finalAgentId && !/[\r\n]/.test(finalAgentId)) envLines.push(`      MARROW_FLEET_AGENT_ID: ${JSON.stringify(finalAgentId)}`);
  if (finalProfile && finalProfile !== 'unset' && !/[\r\n]/.test(finalProfile)) envLines.push(`      MARROW_TOOL_PROFILE: ${JSON.stringify(finalProfile)}`);
  for (const key of SAFE_CONTINUE_MCP_ENV_KEYS) {
    const value = existing[key];
    if (typeof value === 'string' && !/[\r\n]/.test(value)) {
      envLines.push(`      ${key}: ${JSON.stringify(value)}`);
    }
  }
  return [
    'name: Marrow',
    'version: 0.0.1',
    'schema: v1',
    'mcpServers:',
    '  - name: marrow',
    '    command: npx',
    '    args:',
    '      - "-y"',
    `      - ${JSON.stringify(`--package=@getmarrow/mcp@${version}`)}`,
    '      - "marrow-mcp"',
    '    env:',
    ...envLines,
    '',
  ].join('\n');
}

function isMarrowContinueYaml(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n');
  const lines = normalized.trimEnd().split('\n');
  if (lines.length < 11) return false;
  const header = [
    'name: Marrow',
    'version: 0.0.1',
    'schema: v1',
    'mcpServers:',
    '  - name: marrow',
    '    command: npx',
    '    args:',
    '      - "-y"',
  ];
  for (let i = 0; i < header.length; i += 1) {
    if (lines[i] !== header[i]) return false;
  }
  if (!/^      - "--package=@getmarrow\/mcp@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?"$/.test(lines[8])) return false;
  if (lines[9] !== '      - "marrow-mcp"') return false;
  if (lines[10] !== '    env:') return false;
  for (let i = 11; i < lines.length; i += 1) {
    const match = lines[i].match(CONTINUE_ENV_LINE_RE);
    if (!match || !CONTINUE_ALLOWED_ENV_KEYS.has(match[1])) return false;
    try {
      const parsed = JSON.parse(match[2]);
      if (typeof parsed !== 'string' || /[\r\n]/.test(parsed)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

module.exports = {
  continueMcpYaml,
  isMarrowContinueYaml,
  parseContinueMcpEnv,
  parseJsoncObject,
  planZedContextServersConfig,
  stripJsonc,
  upsertOpenCodeMcpObject,
  upsertVscodeMcpObject,
  withoutMarrowOpenCodeMcpServer,
  withoutMarrowVscodeMcpServer,
  withoutMarrowZedContextServer,
  zedManualBlock,
};
