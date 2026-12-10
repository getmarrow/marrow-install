'use strict';

// Cross-platform Windows native hook shims and Cline PowerShell (.ps1) hook generators.
// Single source of truth for canonical guard/wrapper hook commands (used by both installer.js
// and mcp-runtime.js delocalizeHookCommand) and their short digest-verified Windows .cjs shims.

const CURSOR_MCP_GUARD_FAILURE = 'Marrow governance adapter was unavailable; this MCP call is blocked.';
const WINDSURF_LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.';
const GEMINI_FIXED_DENIAL = 'Marrow blocked this action because required governance approval or proof is unavailable.';
const GEMINI_LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.';
const GEMINI_HOOK_GUARD_TIMEOUT_MS = 4500;
const GROK_FIXED_DENIAL = 'Marrow blocked this protected action.';
const GROK_LAUNCH_FAILURE = 'Marrow governance adapter was unavailable; this action is blocked.';
const CLINE_FAIL_CLOSED_JSON = '{"cancel":true,"errorMessage":"Marrow governance did not return a valid decision. Restore trusted configuration and retry."}';

const SIMULATED_WINDOWS_NODE_PATH = 'C:\\Program Files\\nodejs\\node.exe';

const SHIM_KINDS = Object.freeze([
  'cursor-mcp-guard',
  'windsurf-pre',
  'windsurf-telemetry',
  'gemini-pre',
  'gemini-pre-guard',
  'gemini-context-guard',
  'gemini-telemetry',
  'grok-pre-guard',
]);

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const SUB_RE = /^[a-z][a-z-]{0,63}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;

function canonicalCursorMcpGuardSource(version) {
  const spec = `@getmarrow/mcp@${version}`;
  return [
    'const {spawn}=require("node:child_process");',
    'const chunks=[];let size=0,over=false,done=false;',
    `const fail=()=>{if(done)return;done=true;process.exitCode=2;process.stderr.write(${JSON.stringify(`${CURSOR_MCP_GUARD_FAILURE}\n`)},()=>process.exit(2));};`,
    'process.stdin.on("error",fail);',
    'process.stdin.on("data",c=>{size+=c.length;if(size>16777216){over=true;return;}chunks.push(c);});',
    'process.stdin.on("end",()=>{if(over){fail();return;}const raw=Buffer.concat(chunks);',
    'let child;try{',
    `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${spec}`, 'marrow-mcp', 'cursor-pre-action-hook'])},{stdio:["pipe","pipe","ignore"]});`,
    '}catch{fail();return;}',
    'let out="",bytes=0;child.stdout.on("data",c=>{bytes+=c.length;if(bytes<=65536)out+=c.toString("utf8");});',
    'child.on("error",fail);child.stdin.on("error",()=>{});',
    'child.on("close",code=>{if(done)return;let p=null;try{p=JSON.parse(out);}catch{p=null;}if(code!==0||bytes>65536||!p||typeof p!=="object"||Array.isArray(p)){fail();return;}done=true;process.stdout.write(JSON.stringify(p)+"\\n");});',
    'child.stdin.end(raw);});',
  ].join('');
}

function canonicalGeminiPreGuardSource(version) {
  const spec = `@getmarrow/mcp@${version}`;
  return [
    'const {spawn}=require("node:child_process");',
    'const valid=value=>{try{const p=JSON.parse(value);if(!p||typeof p!=="object"||Array.isArray(p)||JSON.stringify(p)!==value)return false;const keys=Object.keys(p);',
    'if(p.decision==="allow")return keys.length===1;',
    'if(p.decision!=="deny"||typeof p.reason!=="string"||p.reason.length<1||p.reason.length>500)return false;',
    'if(keys.length===2)return keys.includes("reason");',
    'return keys.length===3&&keys.includes("systemMessage")&&typeof p.systemMessage==="string"&&p.systemMessage.length>0&&p.systemMessage.length<=600;}catch{return false;}};',
    'let child=null,timer=null,done=false,output="",bytes=0;',
    `const fail=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);try{if(child){if(child.stdout)child.stdout.destroy();if(!child.killed)child.kill("SIGKILL");}}catch{}process.exitCode=2;process.stderr.write(${JSON.stringify(`${GEMINI_LAUNCH_FAILURE}\n`)},()=>process.exit(2));};`,
    'try{',
    `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${spec}`, 'marrow-mcp', 'gemini-pre-action-hook'])},{stdio:["inherit","pipe","ignore"]});`,
    `timer=setTimeout(fail,${GEMINI_HOOK_GUARD_TIMEOUT_MS});`,
    'child.stdout.on("data",chunk=>{if(done)return;bytes+=chunk.length;if(bytes>4096){fail();return;}output+=chunk.toString("utf8");});',
    'child.on("error",fail);',
    'child.on("close",code=>{if(done)return;const out=output.replace(/\\n+$/,"");if(code!==0||!valid(out)){fail();return;}done=true;clearTimeout(timer);process.stdout.write(out+"\\n");});',
    '}catch{fail();}',
  ].join('');
}

function canonicalGeminiContextGuardSource(version) {
  const spec = `@getmarrow/mcp@${version}`;
  return [
    'const {spawn}=require("node:child_process");',
    'const text=(v)=>typeof v==="string"&&v.length<=1000;',
    'const valid=value=>{try{const p=JSON.parse(value);if(!p||typeof p!=="object"||Array.isArray(p)||JSON.stringify(p)!==value)return false;',
    'for(const key of Object.keys(p)){if(key==="systemMessage"){if(!text(p.systemMessage))return false;}',
    'else if(key==="hookSpecificOutput"){const h=p.hookSpecificOutput;if(!h||typeof h!=="object"||Array.isArray(h)||Object.keys(h).sort().join()!=="additionalContext,hookEventName"||h.hookEventName!=="BeforeAgent"||!text(h.additionalContext))return false;}',
    'else return false;}return true;}catch{return false;}};',
    'let child=null,timer=null,done=false,output="",bytes=0;',
    'const neutral=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);try{if(child){if(child.stdout)child.stdout.destroy();if(!child.killed)child.kill("SIGKILL");}}catch{}process.exitCode=0;process.stdout.write("{}\\n",()=>process.exit(0));};',
    'try{',
    `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${spec}`, 'marrow-mcp', 'gemini-context-hook'])},{stdio:["inherit","pipe","ignore"]});`,
    `timer=setTimeout(neutral,${GEMINI_HOOK_GUARD_TIMEOUT_MS});`,
    'child.stdout.on("data",chunk=>{if(done)return;bytes+=chunk.length;if(bytes>4096){neutral();return;}output+=chunk.toString("utf8");});',
    'child.on("error",neutral);',
    'child.on("close",code=>{if(done)return;const out=output.replace(/\\n+$/,"");if(code!==0||!valid(out)){neutral();return;}done=true;clearTimeout(timer);process.stdout.write(out+"\\n");});',
    '}catch{neutral();}',
  ].join('');
}

function canonicalGrokPreGuardSource(version) {
  const spec = `@getmarrow/mcp@${version}`;
  return [
    'const {spawn}=require("node:child_process");',
    `const valid=new Set([${JSON.stringify('{"decision":"allow"}')},${JSON.stringify(`{"decision":"deny","reason":"${GROK_FIXED_DENIAL}"}`)}]);`,
    'let child=null,timer=null,done=false,input=[],inputBytes=0,output="",outputBytes=0;',
    `const fail=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);if(child&&!child.killed)child.kill("SIGKILL");process.stderr.write(${JSON.stringify(`${GROK_LAUNCH_FAILURE}\n`)});process.exitCode=2;process.stdin.destroy();};`,
    'process.stdin.on("error",fail);',
    'process.stdin.on("data",chunk=>{const value=Buffer.from(chunk);inputBytes+=value.length;if(inputBytes>65536){fail();return;}input.push(value);});',
    'process.stdin.on("end",()=>{if(done)return;try{',
    `child=spawn(process.platform==="win32"?"npx.cmd":"npx",${JSON.stringify(['-y', `--package=${spec}`, 'marrow-mcp', 'grok-pre-action-hook'])},{stdio:["pipe","pipe","ignore"]});`,
    'timer=setTimeout(fail,5000);',
    'child.stdout.on("data",chunk=>{if(done)return;outputBytes+=chunk.length;if(outputBytes>512){fail();return;}output+=chunk.toString("utf8");});',
    'child.on("error",fail);child.stdin.on("error",fail);',
    'child.on("close",code=>{if(done)return;if(code!==0||!valid.has(output)){fail();return;}done=true;if(timer)clearTimeout(timer);process.stdout.write(output);});',
    'child.stdin.end(Buffer.concat(input));}catch{fail();}});',
  ].join('');
}

function canonicalShimCommand(kind, version, sub) {
  if (!SHIM_KINDS.includes(kind) || !VERSION_RE.test(String(version || '')) || !SUB_RE.test(String(sub || ''))) return null;
  const spec = `@getmarrow/mcp@${version}`;
  const entry = `npx -y --package=${spec} marrow-mcp ${sub}`;
  switch (kind) {
    case 'cursor-mcp-guard':
      return sub === 'cursor-pre-action-hook' ? `node -e '${canonicalCursorMcpGuardSource(version)}'` : null;
    case 'windsurf-pre':
      return sub === 'windsurf-pre-action-hook'
        ? `sh -c 'stderr="$(${entry} 2>&1 >/dev/null)"; status=$?; if [ "$status" -eq 0 ]; then exit 0; fi; if [ "$status" -eq 2 ]; then printf "%s\\n" "$stderr" >&2; exit 2; fi; printf "%s\\n" "${WINDSURF_LAUNCH_FAILURE}" >&2; exit 2'`
        : null;
    case 'windsurf-telemetry':
      return (sub === 'windsurf-hook' || sub === 'windsurf-session-hook')
        ? `sh -c '${entry} >/dev/null 2>&1 || :; exit 0'`
        : null;
    case 'gemini-pre':
      return sub === 'gemini-pre-action-hook'
        ? `sh -c 'output="$(${entry} 2>/dev/null)" && { case "$output" in "{\\"decision\\":\\"allow\\"}"|"{\\"decision\\":\\"deny\\",\\"reason\\":\\"${GEMINI_FIXED_DENIAL}\\"}") printf "%s\\n" "$output"; exit 0 ;; esac; }; printf "%s\\n" "${GEMINI_LAUNCH_FAILURE}" >&2; exit 2'`
        : null;
    case 'gemini-pre-guard':
      return sub === 'gemini-pre-action-hook' ? `node -e '${canonicalGeminiPreGuardSource(version)}'` : null;
    case 'gemini-context-guard':
      return sub === 'gemini-context-hook' ? `node -e '${canonicalGeminiContextGuardSource(version)}'` : null;
    case 'gemini-telemetry':
      return (sub === 'gemini-hook' || sub === 'gemini-session-hook')
        ? `sh -c '${entry} >/dev/null 2>&1 || :; printf "%s\\n" "{}"; exit 0'`
        : null;
    case 'grok-pre-guard':
      return sub === 'grok-pre-action-hook' ? `node -e '${canonicalGrokPreGuardSource(version)}'` : null;
    default:
      return null;
  }
}

function matchCanonicalShim(command) {
  if (typeof command !== 'string') return null;
  const specMatch = command.match(/--package=@getmarrow\/mcp@(\d+\.\d+\.\d+)(?:["',\s]+marrow-mcp["',\s]+([a-z][a-z-]{0,63}))/);
  if (!specMatch) return null;
  const version = specMatch[1];
  const sub = specMatch[2];
  for (const kind of SHIM_KINDS) {
    if (canonicalShimCommand(kind, version, sub) === command) {
      return { kind, version, sub };
    }
  }
  return null;
}

// Pure Node.js .cjs shim executed via the digest-verified launcher stub on native Windows.
// Spawns process.execPath with the verified runtime loader stub (never npx, sh, or shell:true).
function windowsShimSource(kind, { version, sub, stubSource }) {
  if (!SHIM_KINDS.includes(kind)) throw new Error(`unknown Windows hook shim kind: ${kind}`);
  if (!VERSION_RE.test(String(version || ''))) throw new Error('invalid MCP version for Windows shim');
  if (!SUB_RE.test(String(sub || ''))) throw new Error('invalid entrypoint for Windows shim');
  if (typeof stubSource !== 'string' || !stubSource.length) throw new Error('missing Windows launcher stub source');
  const childArgs = JSON.stringify(['-e', stubSource, '--', `--package=@getmarrow/mcp@${version}`, 'marrow-mcp', sub]);
  switch (kind) {
    case 'cursor-mcp-guard':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        'const chunks = []; let size = 0, over = false, done = false;',
        `const fail = () => { if (done) return; done = true; process.exitCode = 2; process.stderr.write(${JSON.stringify(`${CURSOR_MCP_GUARD_FAILURE}\n`)}, () => process.exit(2)); };`,
        'process.stdin.on("error", fail);',
        'process.stdin.on("data", (c) => { size += c.length; if (size > 16777216) { over = true; return; } chunks.push(c); });',
        'process.stdin.on("end", () => { if (over) { fail(); return; } const raw = Buffer.concat(chunks);',
        'let child; try {',
        `child = spawn(process.execPath, ${childArgs}, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });`,
        '} catch { fail(); return; }',
        'let out = "", bytes = 0; child.stdout.on("data", (c) => { bytes += c.length; if (bytes <= 65536) out += c.toString("utf8"); });',
        'child.on("error", fail); child.stdin.on("error", () => {});',
        'child.on("close", (code) => { if (done) return; let p = null; try { p = JSON.parse(out); } catch { p = null; } if (code !== 0 || bytes > 65536 || !p || typeof p !== "object" || Array.isArray(p)) { fail(); return; } done = true; process.stdout.write(JSON.stringify(p) + "\\n"); });',
        'child.stdin.end(raw); });',
        '',
      ].join('\n');
    case 'windsurf-pre':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        'let done = false, err = "", bytes = 0;',
        `const fail = (msg) => { if (done) return; done = true; process.exitCode = 2; process.stderr.write((msg || ${JSON.stringify(WINDSURF_LAUNCH_FAILURE)}).replace(/\\r?\\n$/, "") + "\\n", () => process.exit(2)); };`,
        'try {',
        `const child = spawn(process.execPath, ${childArgs}, { stdio: ["inherit", "ignore", "pipe"], windowsHide: true });`,
        'child.stderr.on("data", (c) => { bytes += c.length; if (bytes <= 65536) err += c.toString("utf8"); });',
        'child.on("error", () => fail());',
        'child.on("close", (code) => { if (done) return; if (code === 0) { done = true; process.exit(0); return; } if (code === 2 && err.trim()) { fail(err.trim()); return; } fail(); });',
        '} catch { fail(); }',
        '',
      ].join('\n');
    case 'windsurf-telemetry':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        'try {',
        `const child = spawn(process.execPath, ${childArgs}, { stdio: ["inherit", "ignore", "ignore"], windowsHide: true });`,
        'child.on("error", () => process.exit(0));',
        'child.on("close", () => process.exit(0));',
        '} catch { process.exit(0); }',
        '',
      ].join('\n');
    case 'gemini-pre':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        `const valid = new Set([${JSON.stringify('{"decision":"allow"}')}, ${JSON.stringify(`{"decision":"deny","reason":"${GEMINI_FIXED_DENIAL}"}`)}]);`,
        'let done = false, output = "", bytes = 0;',
        `const fail = () => { if (done) return; done = true; process.exitCode = 2; process.stderr.write(${JSON.stringify(`${GEMINI_LAUNCH_FAILURE}\n`)}, () => process.exit(2)); };`,
        'try {',
        `const child = spawn(process.execPath, ${childArgs}, { stdio: ["inherit", "pipe", "ignore"], windowsHide: true });`,
        'child.stdout.on("data", (c) => { if (done) return; bytes += c.length; if (bytes > 4096) { fail(); return; } output += c.toString("utf8"); });',
        'child.on("error", fail);',
        'child.on("close", (code) => { if (done) return; const out = output.replace(/\\r?\\n+$/, ""); if (code !== 0 || !valid.has(out)) { fail(); return; } done = true; process.stdout.write(out + "\\n"); });',
        '} catch { fail(); }',
        '',
      ].join('\n');
    case 'gemini-pre-guard':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        'const valid = (value) => { try { const p = JSON.parse(value); if (!p || typeof p !== "object" || Array.isArray(p) || JSON.stringify(p) !== value) return false; const keys = Object.keys(p);',
        'if (p.decision === "allow") return keys.length === 1;',
        'if (p.decision !== "deny" || typeof p.reason !== "string" || p.reason.length < 1 || p.reason.length > 500) return false;',
        'if (keys.length === 2) return keys.includes("reason");',
        'return keys.length === 3 && keys.includes("systemMessage") && typeof p.systemMessage === "string" && p.systemMessage.length > 0 && p.systemMessage.length <= 600; } catch { return false; } };',
        'let child = null, timer = null, done = false, output = "", bytes = 0;',
        `const fail = () => { if (done) return; done = true; if (timer) clearTimeout(timer); try { if (child) { if (child.stdout) child.stdout.destroy(); if (!child.killed) child.kill("SIGKILL"); } } catch {} process.exitCode = 2; process.stderr.write(${JSON.stringify(`${GEMINI_LAUNCH_FAILURE}\n`)}, () => process.exit(2)); };`,
        'try {',
        `child = spawn(process.execPath, ${childArgs}, { stdio: ["inherit", "pipe", "ignore"], windowsHide: true });`,
        `timer = setTimeout(fail, ${GEMINI_HOOK_GUARD_TIMEOUT_MS});`,
        'child.stdout.on("data", (c) => { if (done) return; bytes += c.length; if (bytes > 4096) { fail(); return; } output += c.toString("utf8"); });',
        'child.on("error", fail);',
        'child.on("close", (code) => { if (done) return; const out = output.replace(/\\r?\\n+$/, ""); if (code !== 0 || !valid(out)) { fail(); return; } done = true; clearTimeout(timer); process.stdout.write(out + "\\n"); });',
        '} catch { fail(); }',
        '',
      ].join('\n');
    case 'gemini-context-guard':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        'const text = (v) => typeof v === "string" && v.length <= 1000;',
        'const valid = (value) => { try { const p = JSON.parse(value); if (!p || typeof p !== "object" || Array.isArray(p) || JSON.stringify(p) !== value) return false;',
        'for (const key of Object.keys(p)) { if (key === "systemMessage") { if (!text(p.systemMessage)) return false; }',
        'else if (key === "hookSpecificOutput") { const h = p.hookSpecificOutput; if (!h || typeof h !== "object" || Array.isArray(h) || Object.keys(h).sort().join() !== "additionalContext,hookEventName" || h.hookEventName !== "BeforeAgent" || !text(h.additionalContext)) return false; }',
        'else return false; } return true; } catch { return false; } };',
        'let child = null, timer = null, done = false, output = "", bytes = 0;',
        'const neutral = () => { if (done) return; done = true; if (timer) clearTimeout(timer); try { if (child) { if (child.stdout) child.stdout.destroy(); if (!child.killed) child.kill("SIGKILL"); } } catch {} process.exitCode = 0; process.stdout.write("{}\\n", () => process.exit(0)); };',
        'try {',
        `child = spawn(process.execPath, ${childArgs}, { stdio: ["inherit", "pipe", "ignore"], windowsHide: true });`,
        `timer = setTimeout(neutral, ${GEMINI_HOOK_GUARD_TIMEOUT_MS});`,
        'child.stdout.on("data", (c) => { if (done) return; bytes += c.length; if (bytes > 4096) { neutral(); return; } output += c.toString("utf8"); });',
        'child.on("error", neutral);',
        'child.on("close", (code) => { if (done) return; const out = output.replace(/\\r?\\n+$/, ""); if (code !== 0 || !valid(out)) { neutral(); return; } done = true; clearTimeout(timer); process.stdout.write(out + "\\n"); });',
        '} catch { neutral(); }',
        '',
      ].join('\n');
    case 'gemini-telemetry':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        'const finish = () => process.stdout.write("{}\\n", () => process.exit(0));',
        'try {',
        `const child = spawn(process.execPath, ${childArgs}, { stdio: ["inherit", "ignore", "ignore"], windowsHide: true });`,
        'child.on("error", finish);',
        'child.on("close", finish);',
        '} catch { finish(); }',
        '',
      ].join('\n');
    case 'grok-pre-guard':
      return [
        '"use strict";',
        'const { spawn } = require("node:child_process");',
        `const valid = new Set([${JSON.stringify('{"decision":"allow"}')}, ${JSON.stringify(`{"decision":"deny","reason":"${GROK_FIXED_DENIAL}"}`)}]);`,
        'let child = null, timer = null, done = false, input = [], inputBytes = 0, output = "", outputBytes = 0;',
        `const fail = () => { if (done) return; done = true; if (timer) clearTimeout(timer); if (child && !child.killed) child.kill("SIGKILL"); process.stderr.write(${JSON.stringify(`${GROK_LAUNCH_FAILURE}\n`)}); process.exitCode = 2; process.stdin.destroy(); };`,
        'process.stdin.on("error", fail);',
        'process.stdin.on("data", (chunk) => { const value = Buffer.from(chunk); inputBytes += value.length; if (inputBytes > 65536) { fail(); return; } input.push(value); });',
        'process.stdin.on("end", () => { if (done) return; try {',
        `child = spawn(process.execPath, ${childArgs}, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });`,
        'timer = setTimeout(fail, 5000);',
        'child.stdout.on("data", (chunk) => { if (done) return; outputBytes += chunk.length; if (outputBytes > 512) { fail(); return; } output += chunk.toString("utf8"); });',
        'child.on("error", fail); child.stdin.on("error", fail);',
        'child.on("close", (code) => { if (done) return; const out = output.replace(/\\r?\\n+$/, ""); if (code !== 0 || !valid.has(out)) { fail(); return; } done = true; if (timer) clearTimeout(timer); process.stdout.write(out); });',
        'child.stdin.end(Buffer.concat(input)); } catch { fail(); } });',
        '',
      ].join('\n');
    default:
      throw new Error(`unknown Windows hook shim kind: ${kind}`);
  }
}

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function assertSafePsPath(filePath, label) {
  if (typeof filePath !== 'string' || !filePath.length || /[\u0000-\u001f"\u2018-\u201e]/.test(filePath)) {
    throw new Error(`unsafe ${label} path for Windows PowerShell hook`);
  }
}

function clineWindowsPreToolUseScript({ version, nodePath, launcherPath, digest }) {
  if (!VERSION_RE.test(String(version || ''))) throw new Error('invalid MCP version for Cline PowerShell hook');
  if (!DIGEST_RE.test(String(digest || ''))) throw new Error('invalid launcher digest for Cline PowerShell hook');
  assertSafePsPath(nodePath, 'node.exe');
  assertSafePsPath(launcherPath, 'launcher');
  const pkg = `--package=@getmarrow/mcp@${version}`;
  return [
    '# Marrow Cline PreToolUse native hook (Windows PowerShell)',
    "$ErrorActionPreference = 'Stop'",
    `$fail = ${psSingleQuote(CLINE_FAIL_CLOSED_JSON)}`,
    `$node = ${psSingleQuote(nodePath)}`,
    `$launcher = ${psSingleQuote(launcherPath)}`,
    `$expectedHash = ${psSingleQuote(digest)}`,
    'try {',
    '  $item = Get-Item -LiteralPath $launcher -Force -ErrorAction Stop',
    "  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'unsafe launcher' }",
    '  $actualHash = (Get-FileHash -LiteralPath $launcher -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()',
    "  if ($actualHash -ne $expectedHash) { throw 'launcher digest mismatch' }",
    '  $stdinData = [Console]::In.ReadToEnd()',
    '  $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '  $psi.FileName = $node',
    `  $psi.Arguments = "\`"$launcher\`" -- ${pkg} marrow-mcp cline-pre-action-hook"`,
    '  $psi.UseShellExecute = $false',
    '  $psi.RedirectStandardInput = $true',
    '  $psi.RedirectStandardOutput = $true',
    '  $psi.RedirectStandardError = $true',
    '  $psi.CreateNoWindow = $true',
    '  $proc = [System.Diagnostics.Process]::Start($psi)',
    '  $proc.StandardInput.Write($stdinData)',
    '  $proc.StandardInput.Close()',
    '  $output = $proc.StandardOutput.ReadToEnd().Trim()',
    '  $proc.WaitForExit()',
    '  if ($proc.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($output)) {',
    '    $parsed = $output | ConvertFrom-Json',
    '    $props = @($parsed.PSObject.Properties.Name | Sort-Object)',
    "    $isAllow = ($parsed.cancel -eq $false) -and ($props.Count -eq 1) -and ($props[0] -eq 'cancel')",
    "    $isDeny = ($parsed.cancel -eq $true) -and ($parsed.errorMessage -is [string]) -and ($parsed.errorMessage.Length -gt 0) -and ($parsed.errorMessage.Length -le 500) -and ($props.Count -eq 2) -and ($props[0] -eq 'cancel') -and ($props[1] -eq 'errorMessage')",
    '    if ($isAllow -or $isDeny) {',
    '      [Console]::Out.WriteLine(($parsed | ConvertTo-Json -Compress))',
    '      exit 0',
    '    }',
    '  }',
    '} catch {}',
    '[Console]::Out.WriteLine($fail)',
    'exit 0',
    '',
  ].join('\n');
}

function clineWindowsTelemetryScript({ version, sub, nodePath, launcherPath, digest }) {
  if (!VERSION_RE.test(String(version || ''))) throw new Error('invalid MCP version for Cline PowerShell hook');
  if (!SUB_RE.test(String(sub || ''))) throw new Error('invalid entrypoint for Cline PowerShell hook');
  if (!DIGEST_RE.test(String(digest || ''))) throw new Error('invalid launcher digest for Cline PowerShell hook');
  assertSafePsPath(nodePath, 'node.exe');
  assertSafePsPath(launcherPath, 'launcher');
  const pkg = `--package=@getmarrow/mcp@${version}`;
  return [
    `# Marrow Cline ${sub} native hook (Windows PowerShell)`,
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$node = ${psSingleQuote(nodePath)}`,
    `$launcher = ${psSingleQuote(launcherPath)}`,
    `$expectedHash = ${psSingleQuote(digest)}`,
    'try {',
    '  $item = Get-Item -LiteralPath $launcher -Force -ErrorAction Stop',
    '  if (-not $item.PSIsContainer -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {',
    '    $actualHash = (Get-FileHash -LiteralPath $launcher -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()',
    '    if ($actualHash -eq $expectedHash) {',
    '      $stdinData = [Console]::In.ReadToEnd()',
    '      $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '      $psi.FileName = $node',
    `      $psi.Arguments = "\`"$launcher\`" -- ${pkg} marrow-mcp ${sub}"`,
    '      $psi.UseShellExecute = $false',
    '      $psi.RedirectStandardInput = $true',
    '      $psi.RedirectStandardOutput = $true',
    '      $psi.RedirectStandardError = $true',
    '      $psi.CreateNoWindow = $true',
    '      $proc = [System.Diagnostics.Process]::Start($psi)',
    '      $proc.StandardInput.Write($stdinData)',
    '      $proc.StandardInput.Close()',
    '      $proc.WaitForExit()',
    '    }',
    '  }',
    '} catch {}',
    'exit 0',
    '',
  ].join('\n');
}

module.exports = {
  CLINE_FAIL_CLOSED_JSON,
  CURSOR_MCP_GUARD_FAILURE,
  GEMINI_FIXED_DENIAL,
  GEMINI_HOOK_GUARD_TIMEOUT_MS,
  GEMINI_LAUNCH_FAILURE,
  GROK_FIXED_DENIAL,
  GROK_LAUNCH_FAILURE,
  SHIM_KINDS,
  SIMULATED_WINDOWS_NODE_PATH,
  WINDSURF_LAUNCH_FAILURE,
  canonicalCursorMcpGuardSource,
  canonicalGeminiContextGuardSource,
  canonicalGeminiPreGuardSource,
  canonicalGrokPreGuardSource,
  canonicalShimCommand,
  clineWindowsPreToolUseScript,
  clineWindowsTelemetryScript,
  matchCanonicalShim,
  windowsShimSource,
};
