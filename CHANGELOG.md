# Changelog

## v0.1.97

- Security: protect env-supplied `MARROW_API_KEY` against unallowlisted remote `MARROW_BASE_URL` overrides (including Windows fail-closed and bounded `O_NONBLOCK | O_NOFOLLOW` owner-env reads), enforce `redirect: 'manual'` on API requests, and use constant-time SHA-256 comparison for sidecar bearer auth.
- Repin `@getmarrow/mcp` to `3.9.134` (`d6ac3d01`) and `@getmarrow/sdk` to `3.9.1`.

## v0.1.96

- Repin `@getmarrow/mcp` to `3.9.133` (`c814349b`, passive `model_usage` ROI proof with `workflow_id`, honest first-party billing/dimension defaults and Claude `cache_ttl`, truthful `pending-decisions` handling of `202 observed_unverified` and `committed: false`, `hook-label-shapes` commit-shape parity for `cd`/`git -C`/`--`, and fail-closed `degraded_gate_no_authority` enforcement).

## v0.1.95

- Fix Antigravity CLI activation-profile explicit-disable guidance (`marrow.enabled: false` no longer loops `--repair`), add structured Antigravity profile metadata (`hooks_enabled`, `explicit_disable_preserved`, `restart_required`, `mcp_tools`, `deterministic_closeout`), detect `agy` in governed-runner agent-host ancestry, and defensively clean any manually added Marrow `PostToolUseFailure` handler on uninstall while continuing to write strictly supported Antigravity events (`PreToolUse`, `PostToolUse`, `Stop`).
- Repin `@getmarrow/mcp` to `3.9.132` (`e45247c5`, Cloudflare 403 hash-only fallback with `cf-ray` visibility, `PostToolUse` outcome closure for allowed/warned `PreToolUse` decisions with Antigravity proof-pack handoff and non-zero exit-code failure detection, passive token usage resilience across >64 KB transcript lines, `Stop`/`PostToolUse` exit hygiene and 2.5 s session-end timeout, hardened read-only `git` & `ps` guards, truthful `host_capability` alignment, coherent `risk_gate` after owner approval wait, lazy `@getmarrow/sdk@3.9.0`, and Adaptive Production Risk Tiers guidance).

## v0.1.94

- Repin `@getmarrow/mcp` to `3.9.131` (`2ffc66c9`, verified Antigravity `run_command` command-text forwarding with `PostToolUse` hash parity, `marrow_agent_runtime` `target` & Adaptive Risk proof forwarding, structured `owner_approval_request.check_call`, and CI flake hardening).

Release notes for `@getmarrow/install`, newest first. The README describes only the current version.

## v0.1.93

v0.1.93. The MCP pin: v0.1.93 installs MCP `3.9.129` (source `67ef3c2ddfaa3b5910986c86bd2dae85360559c5`, packed integrity `sha512-RjVTJZF3S7sC1EqjST5WVU93nJfOWH/V6NufCVQB1zOTiCu3jgV+KhnPrAXVAIF7hN3DcDnY90cO+pHMsdxsLg==`) and SDK `3.9.0` (packed integrity `sha512-uUEh/Y/voTQfdNA/elgeBnZpFgPB2/NsWxKPl1Pl6A/fJp03CLy/v8k8LoukBX2zD2rkBh8vEzbuzeoAn9DqUw==`).

- **MCP 3.9.129, SDK 3.9.0 unchanged.** Repins `@getmarrow/mcp@3.9.129` with reliable native passive token usage capture across Antigravity, Claude Code, and Codex, local `passive_usage_capture` observability in `marrow_agent_status`, home-path normalization to prevent `action_text_hidden`, snappier `wait_for_approval_ms` defaults (`15000` ms), and faster `PostToolUse`/`Stop` hooks.

## v0.1.92

v0.1.92. The MCP pin: v0.1.92 installs MCP `3.9.127` (source `ad5add8324c9367551e47c688a4c9f7350655bb5`, packed integrity `sha512-HYZ++sFLtwKvrMQmvl+2hjetN9wGXzg8xwo2pVaTVP9Y71Jt/ghkiBvUI7ThyU5uaWJhtemBaNbY/2DTOgE0eA==`) and SDK `3.9.0` (packed integrity `sha512-uUEh/Y/voTQfdNA/elgeBnZpFgPB2/NsWxKPl1Pl6A/fJp03CLy/v8k8LoukBX2zD2rkBh8vEzbuzeoAn9DqUw==`).

- **MCP 3.9.127, SDK 3.9.0 unchanged.** Repins `@getmarrow/mcp@3.9.127` with automatic email one-tap approval tap detection (`wait_for_approval_ms` polling in `marrow_agent_runtime`), `owner_approval_request.reason` surfacing on `not_sent`, and concurrent Antigravity `Stop`-hook passive token usage capture.
- **Antigravity `Stop` hook timeout raised `3s -> 6s`.** Gives Antigravity closeout + passive transcript token capture headroom across fresh installs, `setup`, `update`, and home config refreshes.

## v0.1.91

v0.1.91. The MCP pin: v0.1.91 installs MCP `3.9.126` (source `189319aa4ae5570eab0f3570067b58df3e329802`, packed integrity `sha512-H1jjpdhNasqN/ZYLHtX5nNDJUhr0CAqKWqTdANx609S8+yqbZ+8U9SmubsdlqixfXqUJflBsged+q752DcnUjA==`) and SDK `3.9.0` (packed integrity `sha512-uUEh/Y/voTQfdNA/elgeBnZpFgPB2/NsWxKPl1Pl6A/fJp03CLy/v8k8LoukBX2zD2rkBh8vEzbuzeoAn9DqUw==`).

- **MCP 3.9.126, SDK 3.9.0 unchanged.** Repins `@getmarrow/mcp@3.9.126` with 9 s/4 s Antigravity hook budget headroom, PascalCase `CommandLine` extraction with anti-shadowing, non-shell coordination tool normalization, passive Antigravity token capture on `Stop`, and automatic lifecycle spool self-healing.
- **Antigravity `PreToolUse` 15 s timeout & dead-letter quarantine hint.** Raises Antigravity's `PreToolUse` hook timeout from 5 s to 15 s (matching Cursor gating hooks) so remote checks and permit verification complete without host fail-open timeouts, and surfaces the `--quarantine-dead` hint when exhausted lifecycle spool dead letters are detected.
- **Automatic lifecycle spool drain.** Automatically drains queued lifecycle spools during `setup`, `update`, `activate`, and controller ticks so recovered installs clear backlogs without manual intervention.

## v0.1.90

v0.1.90. The MCP pin: v0.1.90 installs MCP `3.9.124` (source `e25cf07145a0b0458fc2b1a0439fbab7196ff0fc`, packed integrity `sha512-3dkEjitOZR0W4R8ZQquJjv/NVCgeraED+GWiZ0dhlYoQsKIAvDG0WSntVEaxCeS06SxwaWbrjgeg1hEVYSwLgA==`) and SDK `3.9.0` (packed integrity `sha512-uUEh/Y/voTQfdNA/elgeBnZpFgPB2/NsWxKPl1Pl6A/fJp03CLy/v8k8LoukBX2zD2rkBh8vEzbuzeoAn9DqUw==`).

- **MCP 3.9.124, SDK 3.9.0.** Repins `@getmarrow/mcp@3.9.124` and updates the recommended `@getmarrow/sdk` pin from `3.8.1` to `3.9.0`.
- **Preflight auth check on `control enable`.** Verifies the resolved `MARROW_API_KEY` (process env or owner-only `~/.marrow/env`) before re-enabling local control. Refuses missing/unusable keys or HTTP `401` rejections with exact remediation (`npx -y @getmarrow/install@latest activate` or `--force`) without printing key bytes, warns while still allowing enable on transient network outages, and supports `--offline` and `--force`.
- **Lifecycle spool backlog surfacing in `doctor` and `update`.** Inspects `~/.marrow/spool/mcp-*.json` (read-only, bounded, owner-only/symlink-safe) and warns whenever failed dead-letter events exist or a spool file reaches 80% capacity (`>= 800/1000`), with exact remediation (`npx -y --package=@getmarrow/mcp@latest marrow-mcp drain-spool`).
- **No cross-host `MARROW_FLEET_AGENT_ID` poisoning & preserved Gap-2 env vars.** `update` and `--repair` without an explicit `--agent-id` no longer propagate an inherited `process.env.MARROW_FLEET_AGENT_ID` across other hosts or managed roots, and now preserve existing `MARROW_FLEET_AGENT_ID`, `MARROW_TOOL_PROFILE`, and safe operator env vars in VS Code, OpenCode, Zed (JSONC), and Continue.dev configs.
- **Explicit `MARROW_CLIENT` tags.** Generated MCP configs now set `MARROW_CLIENT` for Antigravity CLI/IDE (`antigravity`), OpenClaw (`openclaw`), Pi (`pi`), Roo Code (`roo-code`), and Kilo Code (`kilo-code`), while keeping `.cursor/mcp.json` strictly within Cursor's own-server identity keys.

## v0.1.89

v0.1.89. The MCP pin: v0.1.89 installs MCP `3.9.123` (source `847a876889b112959a53c9d30ad9cffc29a20e17`, packed integrity `sha512-Xejfu45ZuoAP6jBrhiejEW2OOYV5PZPcN1+eTktQ+CnBp0/Eo3qRAbnnxgwSKzvvj72FGLdrvzM2VXllJtchmw==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.123, SDK 3.8.1 unchanged.** Pins `@getmarrow/mcp@3.9.123` with native Antigravity CLI (`agy`) `PreToolUse` / `PostToolUse` / `Stop` / `PreInvocation` camelCase stdin normalization and strict protojson responses.
- **README parity.** Documents native Windows PowerShell (`.ps1`) + digest-verified Node hook support (zero WSL/bash required), all 18 auto-configured harnesses, Hosted Remote MCP docs, and `/verify/`.

## v0.1.88

v0.1.88. The MCP pin: v0.1.88 installs MCP `3.9.122` (source `7d4ca08b5611e2f38a04fade0b53f4172206d7cc`, packed integrity `sha512-siMQrpV3T2CoKudocWhIjLfJOujQjDnuzjt+699M6nGYKAxzJGRQUsGIFX5HHX26r61nGkMSiaA5OzlWhwHwJg==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.122, SDK 3.8.1 unchanged.** Adapter pins are unchanged from v0.1.87.
- **First-class auto-detect & configuration across all major harnesses.** Added atomic MCP configuration, `doctor`, `update`, and `uninstall` support for Hermes (including initializing a minimal `0600` `config.yaml` when `$HERMES_HOME` exists without one), OpenClaw (`openclaw.json` strictly contained to project root or home), Pi (`mcp.json`), VS Code / GitHub Copilot (workspace-only `.vscode/mcp.json` using the `"servers"` schema + `.github/copilot-instructions.md`), OpenCode (`"mcp"` schema), Roo Code (`.roo/mcp.json` + `.roorules`), Kilo Code (`.kilocode/mcp.json` + `.kilocoderules`), Zed (`"context_servers"` with JSONC comment safety and fail-closed refusal on unparseable files), and Continue.dev (drop-in `mcpServers/marrow.yaml`). MCP-only hosts accurately report `capability_level: 'mcp'` without over-claiming native hooks.
- **Native Windows PowerShell & digest-verified Node hook parity (zero bash/WSL dependency).** Cline now emits native `.clinerules/hooks/{PreToolUse,PostToolUse,TaskCancel}.ps1` PowerShell hooks invoking Node via `-e` with SHA-256 launcher verification, bounded timeouts, and fail-closed cancel JSON. Claude Code, Codex, Cursor, Windsurf, Gemini CLI, Antigravity CLI, and Grok now use short (`<2048`-char) digest-verified Windows launcher commands and pure-Node `.cjs` shims in `~/.marrow/runtime/launcher/` with fail-closed `exit 2` pre-action enforcement, strict pinned-digest verification in `delocalizeHookCommand()`, NTFS-safe non-symlink validation for Grok on `win32`, and full `doctor`/`uninstall` round-trip support.

## v0.1.87

v0.1.87. The MCP pin: v0.1.87 installs MCP `3.9.122` (source `7d4ca08b5611e2f38a04fade0b53f4172206d7cc`, packed integrity `sha512-siMQrpV3T2CoKudocWhIjLfJOujQjDnuzjt+699M6nGYKAxzJGRQUsGIFX5HHX26r61nGkMSiaA5OzlWhwHwJg==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.122, SDK 3.8.1 unchanged.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.122, which uses `@getmarrow/sdk` 3.8.1. What changed in the MCP is in the 3.9.122 entry of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md).
- **Zero-rollback update and complete old-version removal.** `update` now prunes stale local runtime versions after installing the pinned MCP version, enforces a unified `.min-version` floor so older versions cannot roll back a newer runtime, and surfaces cross-platform stale process warnings when an old runtime is still running.
- **Managed roots and user-level config refresh.** `update` refreshes all recorded managed project roots (with hardened root containment and `CLAUDE.md`-only update filtering) alongside all user-level host configs, relaxes the update-path JSON check safely, and auto-detects harnesses on `activate`.

## v0.1.86

v0.1.86. The MCP pin: v0.1.86 installs MCP `3.9.121` (source `450630610bc2f5ab7a45d6f360a1870492468590`, packed integrity `sha512-mrVk6FfF/uVN9iMoNKEeOm3zV9ugzC32Lwsq3fnRxcC3728ZTMj/1ODSHp99LI2IFqWjlg9p4TFGPGqmWGdoDw==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.121, SDK 3.8.1 unchanged.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.121, which uses `@getmarrow/sdk` 3.8.1. What changed in the MCP is in the 3.9.121 entry of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md).
- **72.6% smaller passive instructions block (`AGENTS.md` / `.cursor/rules/marrow.mdc`).** Slimmed `passiveInstructions()` from 4,281 bytes to 1,173 bytes (with host approvals; 3,679 → 1,012 bytes without), removing the duplicate 7-host disclaimer and stale Claude `.claude` claim, adding Antigravity CLI config paths (`~/.gemini/config/hooks.json`, `~/.gemini/config/mcp_config.json`), and preserving all core safety, quiet-on-low-risk, honest-savings, approval, and closeout rules.
- **Faster `doctor --self-test` and `activate`.** The isolated loop-guard self-test now prefers the integrity-verified local MCP runtime (`~/.marrow/runtime/mcp/<ver>/node_modules/@getmarrow/mcp/dist/cli.js`) instead of spawning `npx` on PATH when installed, and `runSelfTest()` parallelizes the four independent read-only checks (`status`, `context`, `agent-performance`, `value/proof`) with `Promise.all`.
- **Deduplicated supported harness catalog.** `localSupportedHarnesses()` is now derived directly from `HARNESS_CAPABILITY_REGISTRY`, aligning `codex`, `gemini`, `grok`, and adding `antigravity` as `native_hooks`.
- **Fixed npm README hero image.** Replaced the unpackaged relative `assets/readme-hero.gif` link in `README.md` with the raw GitHub URL so it renders cleanly on npmjs.com.

## v0.1.85

v0.1.85. The MCP pin: v0.1.85 installs MCP `3.9.120` (source `be05cff94bbd4fd8694984b2b80f4a6c5fae27ce`, packed integrity `sha512-j+5e1fjPgl6leWaWcv9pmJzU2p/IwkRREp54mAriELUG2d3JicqkIubVY5/+lUheg4iBPTZPGY/CFKhzeVFK+g==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.120, SDK 3.8.1 unchanged.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.120, which uses `@getmarrow/sdk` 3.8.1. What changed in the MCP is in the 3.9.120 entry of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md).
- **Agent identity preserved across all non-maintenance modes.** Recorded and eligible pre-record `MARROW_FLEET_AGENT_ID` entries are now preserved on `--dry-run`, `activate`, `--yes`, bare install, `update`, `repair`, and `doctor` (only explicit `--agent-id` overrides). Extra operator-configured env vars in `mcpServers.marrow.env` are preserved while `MARROW_API_KEY` is never inlined.
- **First-class Antigravity CLI (`agy`) support without false Gemini CLI detection.** Antigravity CLI is now detected cleanly, writes `0600` MCP config (`~/.gemini/config/mcp_config.json`) and lifecycle hooks (`~/.gemini/config/hooks.json` or `.agents/hooks.json` via the verified local runtime), and no longer triggers spurious Gemini CLI `.gemini/settings.json` writes.
- **Project-scoped `uninstall` preserves user-wide Grok and Antigravity config.** User-wide `~/.grok/hooks/marrow.json` and `~/.gemini/config/*` are removed only on home/global (`--global` / `--all`) uninstall.
- **Secret-handling, atomic write, and CLI usage hardening.** `ensureOwnerApiKey` rejects CR/LF in keys and replaces blank `MARROW_API_KEY=` lines in place; Hermes key storage skips `--key` CLI args and failed self-tests; `update-path` atomic writes use random temp suffixes and mask group/world write bits; activation telemetry errors preserve HTTP status/detail; `report.detected` includes `cline`, `windsurf`, `gemini`, `antigravity`, and `hermes`; `--help` documents `verify`, `control`, `--remove-user-duplicate`, and `update` vs `--repair`.

## v0.1.84

v0.1.84. The MCP pin: v0.1.84 installs MCP `3.9.119` (source `b4f6baa5d748172080a388b589290fb5a8805dd6`, packed integrity `sha512-vMir0NSjhwljLr5Dvmuh8bzMoBvaUKG5eAMnHyUAjT9nfzZ/nAoz0IgH3merwqgYeWpL9yb8a/G1ufgYzaxxug==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.119, SDK 3.8.1 unchanged.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.119, which uses `@getmarrow/sdk` 3.8.1. What changed in the hook is in the 3.9.119 entry of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md).
- **Doctor says why a plugin is not counted.** Without a key, `doctor` now gives the same reason and fix for an agent plugin it does not count as it gives with a key.
- **Install log line.** If the install log cannot be written, the installer now says so, with the error code only, before the full report.
- **Empty settings files.** An empty settings file, or one that starts with a byte-order mark, is now read like any other and no longer warns that it is unreadable. A file that still does not parse still warns.
- **bypassPermissions warning.** The risk check now warns when a Claude Code settings file it reads, the managed settings file included, sets `permissions.defaultMode` to `bypassPermissions`. It names the file and the fix. It is a warning only.
- **Grok fix named.** When `doctor` stops on an unsafe Grok hook path on a group-writable home, it now names the fix: `chmod go-w <dir>`.
- **Uninstall needs your terminal.** `uninstall` now runs only when stdin, stdout and stderr are all a terminal, the same check `control disable` uses.
- **No other installer behaviour change.** `install`, `update`, `--repair`, `doctor` and `verify` work as in v0.1.83; the MCP files the tests vendor are refreshed byte for byte from the published 3.9.119 pack (redact.js changed).

## v0.1.83

v0.1.83. The MCP pin: v0.1.83 installs MCP `3.9.118` (source `5e3c15dfad1ced65fc3fba72c386e53bf0d688b1`, packed integrity `sha512-cfBKXQuGlK4MTPbBUgb3AlG7hJlL3FcnECTzI2qeKc1rxIi3SeN12hoHdSeCN5D48oxstcLj6Yfq10eVUXROIg==`) and SDK `3.8.1` (packed integrity `sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==`).

- **MCP 3.9.118 and SDK 3.8.1.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.118, which uses `@getmarrow/sdk` 3.8.1. What changed in the hook is in the 3.9.117 and 3.9.118 entries of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md); 3.9.117 was never published.
- **Clearer runner wording.** When your plan does not enforce a gate, the governed runner now says "Marrow warns" instead of "Marrow advisory". It still runs the action and records the outcome, as before.
- **Shorter README.** The README is now a short getting-started guide. The full guide, the release notes and the trust boundaries are in the docs.
- **No other installer behaviour change.** `install`, `update`, `--repair`, `doctor` and `verify` work as in v0.1.82; the 9 MCP files the tests vendor are byte-equal to the 3.9.116 ones.

## v0.1.82

v0.1.82. The MCP pin: v0.1.82 installs MCP `3.9.116` (source `2606372056876e7a210cebad3e3698a3414fb250`, packed integrity `sha512-btIV6FJCR4lry+XEU08tNxYzqktCRXDobTGG9QSmE13HTSLMPIOzF1P8kC+2ogy6TkR9RpTgPfXzlQgA4pB36Q==`) and SDK `3.8.0` (packed integrity `sha512-XsnHFZ8iXQl6ZdqLKZF+lKXkRQcdXXtNZD6lShnYsMwjJ6kvx+JN7lxxgipL1fRX8f4SeoYx6QDQGrl2m1XmhA==`).

- **New: `verify`, an offline check of a signed export.** `npx @getmarrow/install verify <answer-file> --jwks <key-list-file> --account <account-id>` checks that a saved signed export answer was signed by a key in a saved key list, for the account you name. It makes no network request and reads no environment variable. The environment defaults to production (`--environment` sets staging, development or test); `--json` prints the result as JSON. Exit 0 verified, 1 not verified, 2 usage error, 3 unreadable input file. A record of an unknown type, an unknown key id or a revoked key id is not verified.
- **MCP 3.9.116 and SDK 3.8.0.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.116, which uses `@getmarrow/sdk` 3.8.0. What changed in the hook is in the 3.9.116 entry of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md).
- **No other installer behaviour change.** `install`, `update`, `--repair` and `doctor` work as in v0.1.81; the MCP files the tests vendor are refreshed byte for byte from the published 3.9.116 pack (tool-catalog.js changed).

## v0.1.81

v0.1.81. The MCP pin: v0.1.81 installs MCP `3.9.115` (source `d3dea44c4b213975ceb71458a4951ed4d1fd3db3`, packed integrity `sha512-42V7cmxSqY1/nZGWnjLWcHNqPMUgg4YXISmn0n7gPHec4SIB8UrF5X6OwZxhCHPPq6tXXoRq1lSFnofGuMwZBw==`) and SDK `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- **MCP 3.9.115.** The hooks this installer writes come from `@getmarrow/mcp` 3.9.115. What changed in the hook is in the 3.9.115 entry of the [MCP CHANGELOG](https://github.com/getmarrow/marrow-mcp/blob/master/CHANGELOG.md).
- **No installer behaviour change.** `install`, `update`, `--repair` and `doctor` work as in v0.1.80. Only the pinned MCP moved; the 9 MCP files the tests vendor are byte-equal to the 3.9.114 ones.

## v0.1.80

v0.1.80. The MCP pin: v0.1.80 installs MCP `3.9.114` (source `48b1fbec80ab3f7243126536b2de18fc82c6f1b7`, packed integrity `sha512-pufn9UVwx3mw7Dh0NOc5Oaq0jX/Vd0otYR0x1HzAYM92am9fkaPBf44C5YQVCxgB8fqTn+ABcptSosibIRvMjQ==`) and SDK `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- **MCP 3.9.114: Marrow judges what a Claude Code Bash call really does.** The hook this installer writes now sends the command text of Claude Code Bash calls, checked for secrets on your machine first; a command in which a secret is found is sent only as a hash, and Marrow does not store the text. Script text is not sent. With a Marrow key, a command that names the installer only as data (`echo`, `grep`, `git log`) is no longer held as a control-off route; any text the hook cannot prove to be data keeps the previous answer. When a Marrow call fails, the client says the latest version was not checked and no longer reports the install as current.
- **No installer behaviour change.** `install`, `update`, `--repair` and `doctor` work as in v0.1.79. Only the pinned MCP moved; the nine MCP files the tests vendor are byte-equal to the 3.9.113 ones.

## v0.1.79

v0.1.79. One update path, and the MCP pin: v0.1.79 installs MCP `3.9.113` (source `12b766c5ece1d2b8636db3dacecd5dd831a853a4`, packed integrity `sha512-SgKlbsCN6F2pQXCy2kq9Zjyp2no69vfVv+Ub1oALzDO/ft1OrBi8aOXOWtNO0aD610ZgPNwD6atjtBTeYYQ0fg==`) and SDK `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- **One update path: `update` and `--repair` update the Marrow install that is there and leave one hook copy.** On a Claude Code plugin install (`marrow@getmarrow`, any scope) they run `claude plugin marketplace update getmarrow` and `claude plugin update marrow@getmarrow -s <the installed scope> -y` (fixed arguments, no shell), read the new version back and tell you to run `/reload-plugins`; they write no hook into any settings file. A duplicate Marrow hook copy that an older `setup` wrote next to the plugin is removed on its own only when it sits in the same project or local settings file that enables the plugin (only its exact Marrow entries; other hooks and settings keep their bytes). A user-level copy (`~/.claude/settings.json`) is kept, so a project that turns the plugin off still has a Marrow hook; the update says so and prints `npx @getmarrow/install@latest update --remove-user-duplicate`, which removes it only when the plugin is installed and enabled at user scope. When the install kind cannot be classified, the printed steps also say how to update the Marrow Cursor plugin in Cursor. A settings-hook install is rewritten in place as before and now prints the install kind, the version before and after and the hook copies per event. If `claude` is not on your PATH, the two commands are printed and nothing changes. A failed plugin update keeps the old plugin enabled; a failed settings write restores the previous file. An update never downgrades, and an install it cannot classify is left unchanged with the manual steps printed.

## v0.1.78

v0.1.78. Two installer fixes: a run from a folder inside your home folder never becomes a user-wide install by accident, and with no key every command gives the one next step. The pins are unchanged: v0.1.78 installs MCP `3.9.109` (source `990aaaa673a3d117599a33a8972dedc1398e240e`, packed integrity `sha512-tgGXtv7vTxhtD2/HRbAGBjPpZ3fQYWXPN6XkJhVx07YCvg2sGfhkFbD+QfP+c56FbeVa5Rwbe4B50kiRuM+rdQ==`) and SDK `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- **The installer never installs for your whole user account by accident.** A run from a folder inside your home folder now installs in that folder, even when your home folder holds a `.git`, `package.json`, `CLAUDE.md` or `AGENTS.md`; before, it climbed up to the home folder and wrote user-wide hooks and MCP config (`~/.claude/settings.json`, `~/.mcp.json`) without asking. A run from the home folder itself is a user-wide install: `--global` (or `--cwd ~`) asks for it on purpose, a terminal run asks `[y/N]` (default no), and with no terminal the installer writes nothing, exits with code 3 and prints `npx -y @getmarrow/install@latest activate --global`. `--yes`, CI and environment variables are never consent. `--dry-run` and `doctor` print `Root: <home> (user-wide)` and never ask. From a folder under an existing home-level install, `update` refuses, `uninstall` and `doctor` name that install, and each prints the exact `--cwd <home>` command.

- **With no key, every command gives the one next step `activate` gives.** `doctor`, `fleet`, `run`, `gate`, `coverage` and `status` now say the same single line: no Marrow key was found on this machine, create one at https://getmarrow.ai/signup, save it in `~/.marrow/env`, then run `npx -y @getmarrow/install@latest activate`. `doctor` and `doctor --self-test` with nothing stored print that step and the names of the other local findings (every warning and the seatbelt line stay) instead of four fix commands; `fleet` and `fleet --no-interactive` print one short panel instead of a table of `unknown`. `fleet --json` and `doctor --json` keep their shape, and a `run` of an unprotected command no longer prints a double period. No decision, exit code or file written changes.

## v0.1.77

v0.1.77. Warnings about risky local configuration in `setup` and `doctor`, the owner's own terminal for `control disable`, settings errors that no longer quote file text, and the MCP pin: v0.1.77 installs MCP `3.9.109` (source `990aaaa673a3d117599a33a8972dedc1398e240e`, packed integrity `sha512-tgGXtv7vTxhtD2/HRbAGBjPpZ3fQYWXPN6XkJhVx07YCvg2sGfhkFbD+QfP+c56FbeVa5Rwbe4B50kiRuM+rdQ==`); the SDK pin stays `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- **`setup` and `doctor` warn about risky local configuration (INS-6).** Each warning is one `Warning:` line in the summary and one `{ id, text }` entry in `risk_warnings` with `--json`. A warning names a file label, a variable name, a count or a date and never prints a rule, an env value, a hook command or any other settings text. The ids: `control_off` (local control is off on this machine, with the date it was turned off); `control_state_unsafe` (`~/.marrow/control.json` is unsafe or invalid, so protected actions stay blocked); `keyless_hooks` (no Marrow API key in this shell or in `~/.marrow/env` or `~/.marrow/env.local`: hooks that start without a key skip silently, and only the local seatbelt applies); `auto_hook_off` (`MARROW_AUTO_HOOK` is `false`, `0`, `off` or `no`, in any case, in this shell or in the env block of a Claude Code settings file); `blanket_bash_allow` (a user, project or local Claude Code settings file allows every Bash command with `Bash`, `Bash(*)` or `Bash(:*)`, so Marrow holds on Bash can never be approved on this host); `settings_unreadable` (below); and `key_unbound` (the self-test got `409` with `key_binding` `unbound`: the key is not bound to this agent; the agent id is printed only when it is a plain id). These warnings change nothing that `setup`, `activate`, `update` or `--repair` write, and they remove no hold.
- **A settings file Marrow cannot read is a warning, not silence (`settings_unreadable`).** The three Claude Code settings files (`~/.claude/settings.json`, `.claude/settings.json` and the project's local settings file) are checked for `blanket_bash_allow` and `auto_hook_off`. A file that is empty, is not a JSON object, is invalid, is over 1 MiB, is a folder, has a byte-order mark or cannot be read is named in one `settings_unreadable` warning with its state, because Claude Code may still use it while Marrow cannot see what it allows. A file that does not exist is not a warning. `doctor` also prints a `Claude Code settings read:` line with the state of each file and a `Claude Code user-level hooks (~/.claude/settings.json)` line with the count of Marrow hooks configured there.
- **`control disable` needs the account owner at their own terminal (INS-10).** While local control is on, `npx @getmarrow/install control disable --yes` shows a random six-digit one-time code and waits up to two minutes for it to be typed back and confirmed with Enter. Standard input, output and error must all be a terminal; otherwise the command is refused. A wrong code, a closed terminal or a timeout cancels it and no state is changed. If the local control state is unsafe the command fails before it asks anything. Turning off a control that is already off asks nothing; `control enable` and `control status` are unchanged. `--yes` is still required but is now only a typo guard: it is not enough. The README line that said `--yes` changes local control is corrected. This confirmation is a speed bump, not proof of a person: a program that opens its own pseudo-terminal can read the code and type it back, so it stops an agent from switching Marrow off by accident, not one that sets out to. It is the installer's part of the defence, not all of it.
- **A damaged settings, hooks or MCP config file no longer echoes its text.** `setup` and `doctor` still stop with exit code 1 on a project `.claude/settings.json` (or another hooks or MCP config file the installer manages) that is not valid JSON, and a `--proof-file` that is not valid JSON fails the same way. The message used to be the JSON parser's own, which can quote about ten characters of the file, and these files can hold tokens. It is now a fixed sentence with the file path and the line and column of the first character that cannot be read, and nothing else. User and local settings files are read for the warnings above only and are never quoted.
- **Windows: no change for you.** The installer's decision whether a host gets a native Windows hook is now a table filled only from recorded CI measurements. None is recorded, so no host gets native Windows hooks, and on Windows `setup` writes none for any host, as in v0.1.76.

## v0.1.76

v0.1.76. Two installer fixes and the MCP pin: v0.1.76 installs MCP `3.9.108` (source `e3752f3baa511bb3071b73f521ba2b3bb526d0fd`, packed integrity `sha512-tbgRVlydUbc1or+i68xOO3QprN4Vp9tV0LBGhxD4WhIHeycyS7TqGg2sn4epMajx/nHcO0txjpjOdgqFf/1eEw==`); the SDK pin stays `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- Windows: new installs no longer write over-long hook commands; hooks from an earlier install are left unchanged for now.
- Hooks now verify and start the local runtime when your home folder sits behind a symlinked parent folder (previously an integrity mismatch on install).

## v0.1.75

v0.1.75. `doctor` says why it could not check the seatbelt, a test-only guard, and the MCP pin: v0.1.75 installs MCP `3.9.107` (source `3e0bdb1d2023015c7c5816d813a87519c12f7f82`, packed integrity `sha512-hZvk+quqAmD9s4pf74SZkaDblK2rQL9hww0S2cbbA48AoSBtB7ktCgcLLALsze0DynTGU6MpiFzjcfDqmB2M5w==`); the SDK pin stays `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`).

- **Doctor says why it could not check the seatbelt.** When a folder on the way down to `~/.cache/marrow/doctor-tmp`, from `/` to the home, can be written by other users, is a link, or belongs to another user, doctor still refuses to run the check, exactly as before: no status command is started, nothing is created, the exit code and the `--json` fields are the same. It used to print only `- Seatbelt: could not check`. That line is unchanged, and one more line under it now names the first such folder (the one nearest `~/.cache/marrow`) and the reason. For a writable folder that you own inside your home with a plain path it also prints the one command, `chmod go-w <folder>`; for a link or a folder that belongs to another user it prints the reason and no command. Any other cause prints the first line alone, as before. The new line says only that doctor skipped this check, not whether protection is on.
- **Tests only: a guard against accidental real-home and real-network use.** Test-only (nothing under `bin/`, `src/` or `scripts/` and this change touches no packed file): a node child a test starts gets a private HOME and a scratch passwd home (a `--require` on the node command line, never `NODE_OPTIONS`), and a child that is not node gets an empty private git config. A `git push`, `fetch`, `pull`, `clone` or `ls-remote` that names a non-local address, or a remote that resolves to one, is refused before it starts, even when the test swallows the refusal. This catches accidents, not a deliberate evasion. Limits: git run inside a node child that a test starts directly is not checked, and a command built at run time (a shell variable, `printf | sh`, a script file) is not seen.
- **The package includes its LICENSE.** The npm package now contains the MIT license text (`LICENSE`); `SECURITY.md` is in the repository.

## v0.1.74

v0.1.74. `doctor` wording and one line of guidance, and the MCP pin: v0.1.74 installs MCP `3.9.106` (source `b8973d3a6aa1e2a85a7aa4ac09801d6842f98661`, packed integrity `sha512-B7j4eCpzzU1qEv4SewO4Dj4MMPQmLgjgJa9z1LpciS20g7+IhVVQFqYUjVbklJAnJBpUl0+7FLbjOC9nYdjcGQ==`); the SDK pin stays `3.7.67`. The counting rules are unchanged and `update` prints what it printed before.

- **Doctor's Cursor line says what it cannot see.** A Cursor plugin is still never counted: the plugin docs name no verified place where Cursor installs it and no file that says it is enabled. When Cursor's hooks are really missing, the line keeps its `--repair` and adds one sentence: if you installed a Marrow plugin in Cursor, check Cursor's plugin list first, because doctor cannot see it and `--repair` would add a second set. `update` keeps the base line.
- **Doctor names only hosts that are there.** A `.mcp.json` with no host marker (`.claude`, `CLAUDE.md`, `.cursor`, `.codex`, and the rest) is reported as `MCP config (host unknown)`, no longer as Claude Code. This is doctor only: `update` still names Claude Code for it, as before.
- **A key that is blank or cannot be used is a failure, never "no key yet".** When no key can be used, doctor now says why: `MARROW_API_KEY is set but empty in <source>` (an environment variable or a line in `~/.marrow/env` or `env.local`), or `~/.marrow/env cannot be read` or `is not an owner-only file`, with the fix. With a counted plugin the label stays `Marrow active: no` (not `seatbelt only (no key yet)`) and the fix never tells you to run `--repair` or `activate`; without one, `--repair` stays the last step. When your home folder is writable by a group or others, the fix names `chmod go-w ~`. A key value is never printed.
- **A group-writable plugin copy: one line to fix it.** A copy made under `umask 002` is still not counted (a shared group or an ACL grant looks the same, because an ACL's mask is the group bits, and a group member could replace the launcher). Doctor now says so in one line, `chmod -R go-w <copy>` plus `chmod go-w` for the folders above it and each config file it read, instead of one path per run. A copy with any other problem keeps the per-path message.
- **With a counted plugin, no second set of hooks is suggested.** The skipped self-test's hint no longer ends in `activate` (it is the plugin key fix), and the MCP runtime line does not send you to `--repair` unless an installer hook of its own needs repair.
- **Doctor leaves nothing behind.** `doctor` runs the pinned MCP's read-only `seatbelt-status` command in a private folder below `~/.cache/marrow/doctor-tmp`. It used to leave `~/.cache`, `~/.cache/marrow` and `doctor-tmp` in your home afterwards, so a read-only command changed your home. It now removes its private folder and every one of those three folders that it had to make, whichever way the check ends (a result, a failing or timed-out command, a refusal, an error). A folder that was already there is never removed, only empty folders are removed (never with more than `rmdir`), and when two doctor runs overlap the run that leaves last does the removal, so nobody's live folder is touched. A signal that kills doctor in the middle of the check (Ctrl-C, `kill -9`) can still leave the folder, as before.
- **Two key lines name the real cause.** A blank environment variable now says `unset it` (a blank line in `~/.marrow/env` still says `remove the line`). When your home folder is writable by group or others, the key-file line says so (`~/.marrow/env is in a home folder that group or others can write, so a key in it is not used`) and no longer says the file is not an owner-only file; if the file is wrong as well, it names both. Wording only: the same files count as keys as before.

## v0.1.73

v0.1.73 installs MCP `3.9.105` (source `8ffda0034d8b2590e8b7996b7be01debf1bd64f0`, packed integrity `sha512-coU1B1ee2AG0MQ6zgzmwj2IllqnpOQYwyihWTtG7rM67hnelMGHF0fY5Z7Rd2acFH4hw96yr73yaDraEkeht3w==`). SDK is `3.7.67` (packed integrity `sha512-0Lwg4XLxm9eXxMgQtFAH1y4mXi9CXg3poQlGbeK0AW+EHP+yfUWQUH4d1XYO03QNzwHLAYKfARDmnl5GpBnKUw==`). Update once and restart the owning harness; Claude Code needs no other step, Codex still needs the one-time `/hooks` review.

- **Every Claude Code tool is checked.** The Claude Code hook matcher is every label except Marrow's own exact `mcp__marrow__<name>` tools and the read-only `LS` and `ListMcpResourcesTool`; it is byte for byte the matcher of MCP `3.9.105`. The v0.1.72 matcher was a fixed list, so `Monitor` and `PowerShell` (shell commands), `WebFetch`, `Agent`, `Skill` and tools added later were not checked. `update` and `--yes` replace the old matcher in Marrow's own entries only, once; your own hooks (a hook of your own on `Monitor` included) stay byte for byte, and a second run changes nothing. The Gemini matcher also covers `web_fetch`. Codex stays `*`; Cursor's matchers are unchanged because every Cursor shell command already reaches `beforeShellExecution`.
- **A URL in the environment cannot redirect your key.** With the key in `~/.marrow/env` (or `env.local`), `install`, `update`, `activate`, `doctor` and its self-test, the governed runner (`gate`, `status`, `run`) and the controller's lifecycle delivery send it only to the default Marrow URL, to the URL that same file names with `MARROW_BASE_URL`, or to an exact origin that file lists in the new `MARROW_ALLOWED_BASE_URLS` (comma-separated bare origins; no wildcards, paths, credentials, queries or fragments; read from that file only). A URL that only the process environment or `--base-url` names is ignored with one notice that names the source, never the key or the URL. A key from the process environment or a real `--key` value keeps its URL; an empty, blank or missing `--key` value is no key (the runner never takes a following `--option` as one), so the key from `~/.marrow/env` and its rule above apply. Every URL the installer sends a request to must be https (plain http only for `localhost`, `127.0.0.1` and `[::1]`), checked before any network call. Staging or self-hosted users with a key in `~/.marrow/env`: add `MARROW_BASE_URL=` or `MARROW_ALLOWED_BASE_URLS=` to that file. The installer does not write a URL into the owner file for you.
- **MCP 3.9.105 and SDK 3.7.67.** MCP `3.9.105` stops reading `<name>.env` files that exist, `~/.marrow/fleet.env` and `~/.marrow/credentials` when there is no key (and counts `~/.marrow/env`, `~/.claude.json`, the GitHub CLI `hosts.yml` and the 1Password config as secrets when there is one), refuses ids that could reroute an API path, and applies the URL rule above to every entrypoint; see its release notes. It depends on SDK `3.7.67` exactly. The runtime core (`src/runtime-core.js`) is unchanged, so the MCP's list of installer runtime cores still proves installer-written server entries.
- **Tests.** The Codex, Cursor and Claude Code own-tool decisions run against the real 3.9.105 `dist/` (vendored from the packed tarball, pinned by sha256, `test/fixtures/mcp-3.9.105`); `test/pkg-h2-claude-upgrade.test.js` upgrades a settings file written by the real 0.1.72 installer; `test/m2-base-url-owner-key.test.js` covers the URL rule; `test/exact-dependencies.test.js` keeps runtime dependencies exact.
- **Before the installer is published:** the pins in `src/pins.js` (MCP and SDK versions and integrity, MCP source SHA) must be re-verified against the published `@getmarrow/mcp@3.9.105` and `@getmarrow/sdk@3.7.67` tarballs.

## v0.1.72

v0.1.72 is the same code as v0.1.71, which was never published; tests no longer depend on node/npm in /usr/local/bin. Everything listed under v0.1.71 below first ships in v0.1.72.

## v0.1.71

v0.1.71 installs MCP `3.9.103` (source `868a9c18530a75fcee5052441d0d3d2383511df4`, packed integrity `sha512-STXL6Zaiqv8Jh0wQpQpNut3bvj5ck0wNokwhy21Y7XuqNK55+MMgCkpYhFzIuVCiuGL2FR7NlytA3EmFlHdS6w==`). SDK is `3.7.65`. Update once, restart the owning harness, review hook trust (Codex `/hooks`) and run `doctor --self-test`.

- **Codex tool calls are checked.** The Codex `PreToolUse` and `PostToolUse` hooks match `*`; the v0.1.70 matcher used look-ahead, which Codex rejects, so none of its hooks ran. `update` and `--yes` rewrite it in place, once, also for a project whose `.codex` holds only Marrow's own `hooks.json`; `doctor` reports a stale file. No own-tool name is in any Codex matcher.
- **Own tools on Codex are skipped only with proof.** The hook skips exactly `mcp__marrow__<name>` (58 registered names) only when the Codex configuration proves the `marrow` server is the official Marrow MCP server (README entry, installed `marrow-mcp`, the installer's launch, or the official plugin installed alone). `functions.`, `MCP:`, `MCP:marrow:` and nested forms are never skipped. Servers whose names produce the same label (`mcp__marrow`, `marrow_`, `marrow-`, `_`, `-`, `__`, `mcp___`, …) no longer get their own-named tools skipped.
- **The Cursor guard allows nothing by name.** Every MCP call, Marrow's own tools included, goes to `cursor-pre-action-hook`, which proves the server from Cursor's `.cursor/mcp.json`. A look-alike `marrow` entry is held. `update` replaces the v0.1.70 guard. At `preToolUse`, an own tool is skipped only when the official `marrow` is the only configured server.
- **Held on day one, stated:** an own tool on Codex when no `marrow` server entry is in the Codex configuration (the installer writes none), when any `npm_config_*` variable is in the hook's environment, or when a project `.npmrc` holds a key outside a short harmless list (`npx` form only); an own tool on Cursor at `preToolUse` when a second MCP server is configured.
- **`update` keeps your agent id.** `update` and `--repair` keep the agent id in a managed MCP entry when it equals the value the installer recorded for that file in its owner-only `~/.marrow/identity-record.json`. With no record file yet, `update` keeps an agent id you set in your home MCP configuration once (a plain file you own that no one else can write and that git does not track, with one well-formed key) and records it. An explicit `--agent-id` on `update` replaces it. A record that exists but is unsafe or unreadable keeps nothing: ids reset as before and the summary says so. A base URL is never kept this way, only through `MARROW_ALLOWED_BASE_URLS` as before.
- **`update` does not bring back a host's deleted hooks.** While Marrow is still configured somewhere (a Marrow file in any host's configuration, or the Marrow block in `AGENTS.md`), `update` refreshes only the hosts that still carry a Marrow file: it does not write a host's first Marrow file, and it does not add the Marrow block to an `AGENTS.md` that has none (an explicit `--md` or `--both` still may). For each detected host that has hooks but no Marrow file left, `update` and `doctor` print `Marrow hooks for <host> are missing. If Marrow was set up here, something removed them. Run npx -y @getmarrow/install@latest --repair to restore them.` (Claude Code's files include the project `.mcp.json`, so Claude Code can also be named in a project where no `.claude` folder is detected; `doctor` leaves out Claude Code or Codex when that host's Marrow plugin is installed, enabled and counted, and it does not count the Cursor plugin), and `--repair` restores them. When no Marrow file is left anywhere and `AGENTS.md` has no Marrow block, `update` writes everything an install would, as before.
- **MCP 3.9.103.** The npm-config rule, the redactor and the approval keys of 3.9.103 apply; see its release notes.
- **Tests.** The Codex and Cursor own-tool decisions run against the real 3.9.103 `dist/` (vendored, pinned by sha256); a test fails on any change to `src/runtime-core.js` until MCP `INSTALLER_RUNTIME_CORE_SHA256` carries its hash.

## v0.1.70

v0.1.70 installs MCP `3.9.102` (source `3a2bf85e22b6b9f7e266383ed2011b1c10ca5f97`, packed integrity `sha512-hTs4jTJmySLk8hHgsGIZksMo9+eO5kjQmU1EJyDX8Qqm9Z+V+yDkauop19roasVvOAFsK3dJjqLoIh7gRhoXJQ==`). SDK is `3.7.65`. Update once, restart the owning harness, review hook trust and run `doctor --self-test`.

- **Own-tool names are exact.** The Claude Code hook matcher skips the pre-action gate only for Marrow's registered tools on server `marrow`, by the exact name `mcp__marrow__<name>`. Other case, extra spaces, suffixes and look-alike names go through the gate. The Cursor guard allowed a call at once when the server was named `marrow` and the tool was a registered name, without checking which server that is (removed in the next release). The Codex tool hooks it wrote use a look-ahead matcher that Codex rejects, so no Codex tool call was checked (fixed in the next release).
- **Hooks run only the verified local MCP runtime.** They never start `npx`. With no verified copy, the hook heals it from the pinned, integrity-checked package; if that cannot finish because of an outage (no npm, npm failed, the wait ran out), pre-action hooks warn and let the action run. An integrity mismatch and every other failure hold.
- **Fallback npm install keeps your npm login private.** It sends npm auth only when network settings come from the owner's own npm config, refuses owner registry URLs that could carry a credential, and installs exactly the pinned MCP and SDK. Outage records are per project.
- **MCP 3.9.102.** A project's `.env` cannot supply `MARROW_*` settings, so a cloned project cannot redirect the MCP server.

## v0.1.69

v0.1.69 installs MCP `3.9.101` (source `53a63889f94712a81c18afe00393ad4f16cde72b`). SDK is `3.7.65`. Update once, restart the owning harness, review hook trust and run `doctor --self-test`.

- **No key, no half install.** With no API key, `activate` and every `--yes` run now stop, write nothing and print how to get a key. Before, they wrote hooks that blocked every commit.
- **A blank key no longer hides a saved one.** An empty `MARROW_API_KEY` value no longer hides a valid key saved in `~/.marrow/env`.
- **`MARROW_KEY` works on its own.** It is used when `MARROW_API_KEY` is absent.
- **Key-file steps.** They now include `chmod 700 ~/.marrow` along with `chmod 600 ~/.marrow/env`, because a hand-made `~/.marrow` on Ubuntu is group-writable and Marrow rejects a key file in such a folder.

## v0.1.68

v0.1.68 installs MCP `3.9.100` (source `dfe8ca59b7862c481443876f5b1d0f453d244a44`, packed integrity `sha512-6YfkDSrYhDwjTUBAo7toJ808R1pzxefjX5Dk3fq8hVfr8FrR+DMLbZTHOM0vU1uhPOp8H5GFIniTWTNh2/5Sig==`). SDK is `3.7.65`. Update once, restart the owning harness, review hook trust and run `doctor --self-test`.

- **Approvals in chat and terminal.** With MCP `3.9.99` or later, install and update add the approval hooks for Claude Code (`PermissionRequest`, `PostToolBatch`), Cursor (shell and MCP execution hooks with `failClosed` and a 15-second timeout, `sessionStart`, `beforeSubmitPrompt`; MCP calls stay gated in `preToolUse` for cloud agents, and Marrow's own tools pass a small guard at once) and Gemini CLI (`BeforeAgent`); Codex keeps its prompt hook. With MCP `3.9.98` the earlier layout stays as it was.
- **Governed runner holds.** A held `run` asks the operator once at an interactive terminal. With nobody present (no terminal, `CI`, `--no-interactive`, or an agent's own terminal) it holds quietly and sends nothing, unless Marrow says the owner's one-tap link would be sent (owner-locked categories, arbitration, the owner's decline on request, or unattended pings the owner turned on). Reruns of the same command pick the hold up on the same gate receipt, with no new email; an approval that arrived later runs once. The hold is recorded before any wait, so Ctrl+C or a kill stops only the wait (exit 12). Declines stand for 30 minutes. Arbitration asks the owner by one-tap link and runs only on a permit for this exact action; arbitration links tell the service `person_present: true` only when a person at this terminal runs it, and a live link is waited on instead of sent again. `--owner-approved` no longer does anything.
- **Local policy.** `--policy warn|audit` (and `MARROW_GOVERN_POLICY`) no longer loosen a gate Marrow enforces; only a gate Marrow marks advisory runs with a warning.
- **Day one.** A first install stores a key from `MARROW_API_KEY` in the owner-only `~/.marrow/env` once the self-test shows it works, so Claude Code opened from the desktop app, an IDE or a new terminal finds it; the runner reads it too, and without a key says "Marrow can't find your key: run `npx @getmarrow/install` once in this machine's terminal." Claude Code is detected from your installation as well as the project, and the restart line names the host. Only detected hosts get files: no `AGENTS.md` or SDK files in a Claude-Code-only repository, and no SDK advice without SDK use. "Healthy" is no longer followed by agent-identity homework.
- **Local MCP runtime.** Hooks start a verified local copy of the pinned MCP from `~/.marrow/runtime/mcp/<version>/` instead of `npx` (about 0.1 second per gated call instead of 0.7 to 1.3), falling back to `npx` when the copy is missing, changed, or has files added or removed. The controller's maintenance keeps each project's hooks in the form its install chose, on the verified copy or on `npx` (it never installs one). npm gets at most 30 seconds, after a one-line notice. `update` refreshes it and removes older versions; `uninstall` removes it; `MARROW_LOCAL_RUNTIME=0` or `--no-local-runtime` keeps a project's hooks on `npx`.
- **Governed runner redaction and hold records.** Only the secret value is redacted (names that contain token, secret, password, key, credential, auth or webhook; Authorization, Bearer and Basic credentials; URL and `-u` passwords; JSON and YAML credential keys; secret flags such as `--token VALUE`, `docker login -p` and `mysql -p`); the text after it stays, so commands that differ after a secret are different actions. A value is a whole shell word, glued quoting included; a whole-word `NAME=value` setting is hidden to the end of its word; a hidden value that may also hide command text is written as Marrow's `[REDACTED_AMBIGUOUS]`, which Marrow never binds to an approval; secret URLs (`SECRET_URL`, webhooks) are hidden. `--target`, `--action` and `MARROW_ACTION_TARGET` are redacted before any request. Risk is judged on the command as typed (locally) and on the redacted text, whichever is stricter. Hold records are keyed by a salted local hash of the exact command, its raw `--action`, `--target` and `--type`, the API key, profile and policy, and picked up only by that command. Unknown options are named without their values.
- **Activation.** A second agent on the same project registers its own activation event instead of failing with 409.
- **Key storage.** The key is stored only when the self-test passes by the same verdict as the summary (never on an untrusted closure), and `--json` and `--verbose` first installs store it too.
- **Uninstall.** `npx @getmarrow/install uninstall --yes` removes only Marrow's entries and the local MCP runtime.
- **Pins.** The MCP and SDK pins live in `src/pins.js`. The SDK pin moves to `3.7.65`.
- **Cline upgrades.** Marrow-written Cline hook files move to a new MCP pin instead of being reported as owner conflicts.

## v0.1.67

v0.1.67 installs MCP `3.9.98` (source `e40d3cb40479456fd937bce0b9488eb0c3f10863`, packed integrity `sha512-AmDT3afwdm7+Dc555zDs+yGIG4RyC/YbaQm+9O1mThlC6g/9EujTr7y7UvRMEtYDvVWAAaG6CFM7/u/ytjKhwQ==`), which makes `npx @getmarrow/mcp ...` commands work again. SDK `3.7.64` and everything else are unchanged.

## v0.1.66

v0.1.66 keeps MCP `3.9.97` (source `be607e1dffd4d9e6a3c40f01151e509c115fba3f`, packed integrity `sha512-wab1kvgec8WhDDrpkajauLu2QdADXudIxkic0BAgzV96FZVHY0ME45hrOyQmqfkI+OtKriYdgIFp90peWGh2mA==`) and SDK `3.7.64` unchanged. It fixes the governed runner's gate and permit path, makes updating one command, and removes internal publishing tooling from the public package.

### Update: one command

```bash
MARROW_API_KEY=mrw_live_... npx -y @getmarrow/install@latest update
```

First install is the same command without `update`. On its own, the command now:

- restarts a running controller that a different installer version started, so `controller stop` and `controller ensure` are no longer separate steps. Local control stays enabled or disabled as the owner left it;
- detects Hermes from `~/.hermes/config.yaml` (or `$HERMES_HOME`) or `hermes` on `PATH`, and adds or refreshes `mcp_servers.marrow` with the pinned MCP server and `MARROW_CLIENT: hermes`. The rest of the file, comments included, is kept. No copy of the file is made, because it holds other servers' credentials; the private log lists only the `mcp_servers.marrow` lines added or replaced, with values redacted, as undo steps. The edit is verified before it is written. If the file cannot be edited safely, or the existing `marrow` entry has a custom command or custom arguments, it is left untouched and the exact block to add is printed;
- needs no `MARROW_AGENT_ID`: Marrow uses the API key's bound agent or the plan's agent seat. `MARROW_AGENT_ID` still overrides;
- runs the self-test and prints a short summary: healthy with the committed decision id, or the failure (including a decision recorded without trusted closure) and one fix command, with a non-zero exit. The full report goes to `~/.marrow/logs/` (mode 600); `--verbose` prints it instead;
- reads the key from `MARROW_API_KEY`, or from the owner-only `~/.marrow/env.local` or `~/.marrow/env`, and names the file it used. It warns when those two files hold different keys. With no key it prints the command to run and stops before writing anything.

Restart the owning harness afterwards so new hooks and MCP configuration load; restart Hermes if its config changed.

### Fixes

- **Governed runner gate and permits.** `gate`, `run` and `permit` read Marrow's real gate decision. Previously the runtime's default package response lacked the fields the runner read, so `gate` printed `unknown`, and every protected `run` sent an empty gate receipt, got HTTP 400 and exited 13.
  - `gate` now prints the decision with its mode (enforced or advisory), and exits 12 when an enforced gate blocks or needs owner approval. It used to exit 0.
  - A protected `run` passes the gate receipt to permit issue and closes the runtime's own decision instead of opening a second one.
- **Advisory plans.** Where the plan's gate is advisory (`enforced: false`), a protected `run` shows the warning, runs the command and records the outcome; it no longer asks for a permit the plan cannot issue. Enforced plans keep the permit requirement.
- **Retries and time limits.** The runner's runtime, think and commit calls, and the self-test's runtime and first-value calls, retry HTTP 429/502/503/504, timed-out attempts and pending answers up to three times with the same `Idempotency-Key`. Each attempt has a 10-second limit, and all attempts share a 25-second deadline. Every `run`, `gate` and `permit` uses fresh keys, so a later command in the same session is never answered with an earlier command's stored result. Client errors are not retried.
- **Self-test cleanup.** The self-test closes the decision its runtime check creates, instead of leaving it open.
- **Claude Code hook identity.** Claude Code hooks use the Claude-specific entrypoints (`claude-pre-action-hook`, `claude-hook`, `claude-context-hook`, `claude-session-hook`), the same spelling `marrow-mcp setup` writes. Hook activity is labelled `claude-code` instead of the generic `mcp-client`, and the installer and MCP setup no longer rewrite each other's entries. Existing entries are migrated in place without duplicates.
- **Agent identity.** No generated `<client>-<hash>` agent id is sent or written to MCP configuration or the SDK preload; one written by an earlier version is removed from `.mcp.json`. With an unbound key, activation reports that no single agent can be confirmed and how to bind one, instead of failing the install.
- **`run -- -- <command>`.** The documented form now runs the command; one `--` is enough.
- **Codex detection.** An `AGENTS.md` that holds only the Marrow block no longer marks a project as Codex.
- **Controller maintenance.** The five-minute maintenance pass re-applies the controller's own agent id and base URL instead of the generated id and default URL. A different value found in managed MCP configuration is reset and reported as needing attention, unless the owner allowlisted it.
- **`proof`.** `proof --decision-id` works again: the shared option parser had rejected it. It exits non-zero unless Marrow returns `committed: true`, and accepts `--gate-receipt` and `--session` for decisions created by `gate`.
- **Controller commands.** `controller ensure|stop|status` act on the controller that install and update started.
- **Removed.** `--repair` and `update` no longer read an npm token from `~/.openclaw` or write `~/.npmrc`; that was internal publishing tooling. Two internal credential-file hints were removed with it. Installer output no longer suggests invented agent ids such as `--agent hermes-prod`.

Plan semantics are unchanged: where a plan's gate is advisory, it stays advisory.

## v0.1.65

v0.1.65 pins MCP `3.9.97` (source `be607e1dffd4d9e6a3c40f01151e509c115fba3f`, packed integrity `sha512-wab1kvgec8WhDDrpkajauLu2QdADXudIxkic0BAgzV96FZVHY0ME45hrOyQmqfkI+OtKriYdgIFp90peWGh2mA==`) while keeping SDK `3.7.64` unchanged. Changes:

- `doctor` no longer reports hooks as missing after a harness re-saves its settings file.
- `update` refuses to write into an unrelated folder and only touches Marrow-managed roots.
- The install self-test handles pending decisions and never commits one as a success.
- Controller reporting is clearer; a disabled controller stays quiet while exact fixes for non-benign states are still shown.
- Enforcement heartbeats back off after repeated failures and retry once an hour.
- The agent id is never derived from the OS username.
- Permit verification sends `protocol_version`.
- The test suite is isolated from the real HOME and Marrow credentials.

Restart the owning harness, review hook trust and run `doctor --self-test` after updating.

## v0.1.64

v0.1.64 pins MCP `3.9.96` (source `031c944936271fd6e8768ad2619ee0430b68e2c7`, packed integrity `sha512-kuBpuWaWAvusS+FbXXFw1fOEGja4T8ahj/vkmXTd/CWjz0t6teT6g9c1HfJhAK6KLzesZtcvUdZLn6pBErKP9Q==`) while keeping SDK `3.7.64` unchanged. The embedded MCP pin requires this installer patch to deliver the native pre-action hook permit fix: protected actions are no longer denied after an allowing runtime gate, and unprotected actions stop at the gate without creating a decision or permit. Policy decisions, proof requirements and fail-closed behavior are unchanged. `activate` and `doctor --self-test` now resend the identical self-test decision and commit with a stable `Idempotency-Key` after a transient 429/502/503/504 or a durable pending acknowledgement (at most three attempts, about one second apart), instead of failing with "self-test did not return decision_id"; client errors still fail immediately, and a final failure names the last state. Restart the owning harness, review hook trust and run `doctor --self-test` after updating.

## v0.1.63

v0.1.63 pins MCP `3.9.95` (source `967b17735b26534b7dc0536ec93c481a5dc07297`, packed integrity `sha512-Sw8RIyxHkjxllwwh+9za5ItoM9X0NwN4R8+Qdd7nvOuU6qAm9LotIC09GOJDim3o9jc9m8yTqxKciroRTS12EQ==`) while keeping SDK `3.7.64` unchanged. The embedded MCP pin requires this installer patch to deliver the stdin usage-loss correction and safe bounded native Codex capture. Supported transcript schema is Codex `0.157.1`; capture covers only the latest proven model-call delta. Unknown versions, missing model/turn or billing metadata, unsafe paths and unproven subagent bindings remain incomplete or unpriced. Capture does not prove a baseline, complete overhead or savings. Restart the owning harness and run `doctor --self-test` after updating.

## v0.1.62

v0.1.62 delivers the model-cost capture corrections in MCP `3.9.94` (source `9456bc63de4cc92f16726d996695516be9395f26`, packed integrity `sha512-gEQejUWkcuKd1p930TLsWCSMM4rjmr/Wzz0++qa69B6hj/e64lMdT9xO+jZP8+yl4WLKgcfo0raHANllUe96/A==`) and SDK `3.7.64` (source `40b68dee609e9351fa6c79aee629fc88869a3b4f`, packed integrity `sha512-8qJj/8ouHEz1NnZkmujtFxUm/fWldqR/rHv62/sqabaxT0H90xCCHxodLOkV0SVxDscAtnahioZakqkeGNUwyA==`). Published installer0.1.61 pins older bytes and cannot deliver these fixes. Only observed usage with sufficient host, model, token and pricing evidence becomes calculated cost; unobservable host usage, unsupported streams and mixed cache TTL writes stay incomplete. No baseline or net savings is invented. Update once, restart the owning harness and run `doctor --self-test` to verify actual active versions.

## v0.1.61

v0.1.61 pins MCP `3.9.93` from source `2174aa09c9bba2f38a15bef4d8020803d6d36073` with packed integrity `sha512-X3ccZUKJqQxiEWq5jJE3xQzcBZbMxEcYxIuU0aKNNo5U1iji9N99pPa2Awm0fdZaRzYOYtdVbWrAmfPDvuYaKQ==`. This corrects the full11 canary operation identity so valid numeric UUIDs reach Auto and terminal outcome closure without weakening privacy validation. SDK remains `3.7.63`. The published `0.1.60` installer cannot deliver this pin. Update once, restart the owning harness, then run `doctor --self-test` before relying on the new client.

## v0.1.60

v0.1.60 pins MCP `3.9.92` from source `d0d97d1b584c661d9a72696de7af02566fb317e3` with packed integrity `sha512-CAVbzDFanzI/b9EPennC1dUr8/Qq8wMiIl71/25puAfuW7CPSZ+qkhmMDIEnP50k3EgZHEdJo3sUTOJ1P7dzwA==`. This delivers the MCP reliability fix that keeps response-body reads inside the existing request deadline, preserves cancellation, and reports bounded, sanitized control-path errors. SDK remains `3.7.63`. The `0.1.59` installer cannot deliver this pin. Update once, restart the owning harness, then run `doctor --self-test` before relying on the new client.

## v0.1.59

v0.1.59 pins published MCP `3.9.91` from source `96b58c9e5ec0356d5672edbb89275e3fbb6d3233` with packed integrity `sha512-2xbKhq1LQ2TlOM4XBpoLcBQNS1fnjxZFbSFwC/lwCUppU1M5NQ6fFCxcLrvHTNt0FM16WlVzxUDBtG8OzoFbuA==`. SDK remains `3.7.63`. This stops a later install from rewriting managed hooks back to MCP `3.9.89`. Restart the owning harness after update before relying on the new pin. The published `0.1.58` installer cannot deliver this pin.

## v0.1.58

v0.1.58 pins MCP `3.9.89` from source `ff229e17419f65aeebd7fa7754dd61cbda61900d` with packed integrity `sha512-KC/P4dStzOOfZKxSwigQE4TWCt1TBgYINQzlXrnA5jpYHRrT2Jo73vaV4FiucVPOT+xyU1uCci+bmJoC35aZ0g==`; SDK remains `3.7.63`. Supported native hooks now include their host read, search, and status surfaces so MCP's private local session loop guard can stop unchanged successful checks, polls, and failed retries without adding routine backend writes. Install and update run `marrow-mcp loop-guard-self-test` against isolated temporary state and report configuration, isolated proof, and live host observation separately. Missing local control state stays enabled by default; an explicit owner disable is preserved byte-for-byte and prevents the controller from starting. Grok's trusted global hook file is created only at its direct owner-safe path, managed files are reconciled, and unmanaged files are preserved for owner review. Restart and complete each host's hook trust or review flow before relying on live enforcement.

## v0.1.57

v0.1.57 pins the npm-verified MCP `3.9.88` and SDK `3.7.63` packages. Doctor now recognizes an installed and lockfile-verified SDK `3.7.63` instead of suggesting `3.7.62`. If a workspace has a newer stable SDK version, doctor preserves it and asks for official registry verification before replacement. The generated MCP setup, hooks, and update instructions target `3.9.88`; restart the owning harness and run `npx @getmarrow/install@latest doctor --self-test` after activation.

## v0.1.56

v0.1.56 pins the officially verified MCP `3.9.80` release from source `ee1eda3f201965a6530256accbdf175660dd8ad6` with registry integrity `sha512-uou3X18pESV39EMmddDrYN7yd6MrZzosrnQ1eRtvK5j3yuBLAlupj5kQVrrKEWAL6xwuLebXq2isivK2O/2WrA==`; SDK remains `3.7.62`. Doctor now directs stale, mixed, or version-unknown MCP installations through one `npx -y @getmarrow/install@latest update`, followed by one owning-harness restart and one `doctor --self-test` verification. The update resolves one official target and applies it consistently across detected Marrow-managed instructions, MCP launch configuration, and supported native hooks without claiming that already-running processes changed.

## v0.1.55

v0.1.55 pins sealed MCP candidate `3.9.79` from source `11f00049043d0aba90704ecbf69f32d2278a4573` for ordinary setup, generated launch configuration, and native hooks. Doctor, update, and repair retain exact-version resolution and never propagate a newer local version unless official registry metadata verifies it; offline operation preserves unverified-ahead owner surfaces and uses the sealed candidate for new managed targets.

## v0.1.54

v0.1.54 pins sealed MCP candidate `3.9.77` from source `1e782d8ba6bbb54bfaa322f0300565c7176f1969` and makes ordinary setup use the primary tool surface without writing a profile variable. Explicit `core` and `full` selections remain preserved, invalid values fail closed with a bounded repair, and human/JSON self-test output distinguishes configured/effective profile, expected visibility, actual post-reload visibility, and backend-projected entitlement state. Backend projections are status evidence only and always report `authorizes_calls: false`.

## v0.1.53

v0.1.53 pins the native-gate MCP candidate `3.9.75` and reconciles only Marrow-owned native hook surfaces. Codex uses `.codex/hooks.json`; Cursor and Composer use `.cursor/hooks.json`; Cline uses bounded executables under `.clinerules/hooks/`; Windsurf uses `.windsurf/hooks.json`; Gemini CLI receives named BeforeTool, AfterTool, and AfterAgent groups in `.gemini/settings.json`; Grok receives trusted global hooks in `~/.grok/hooks/marrow.json`. Grok PreToolUse validates strict private allow/deny JSON and fails closed with exit `2` when the child cannot provide an exact decision; PostToolUse/PostToolUseFailure emit compact results; one nonblocking Stop hook closes the turn with no duplicate SessionEnd hook. Grok hooks remain user-toggleable, so restart plus `/hooks` inspection is required and configuration never proves observed coverage.

The integration boundary is explicit: native hooks remain cooperative/client-reported until authoritative server receipts exist; MCP tools are on demand; Codex requires restart plus owner `/hooks` trust review; Windsurf requires restart, workspace trust review, and Restricted Mode to be off; Gemini CLI requires restart and `/hooks panel` fingerprint review/approval, with `/hooks enable-all` reserved for an explicitly disabled configuration after owner review; Grok requires restart and `/hooks` inspection because its trusted global hooks remain user-toggleable; the governed wrapper remains an explicit bounded fallback; owned Node processes use the SDK passive runtime while installed; and custom hosts require a bounded event adapter. Exact package SHA/integrity can prove artifact provenance, not runtime coverage.

## v0.1.52

v0.1.52 keeps MCP `3.9.74` and SDK `3.7.62`, and makes generated passive runtime identity follow the current process: `MARROW_FLEET_AGENT_ID` first, then `MARROW_AGENT_ID`, with the installer-captured identity retained only as a fallback. This prevents a stale installed harness identity from overriding the current Codex, Bob, or other canonical process identity. Managed MCP config does not store an API key or shell-style credential placeholder; the owning harness inherits the key from trusted environment or secret-manager state.

The integration boundary is explicit: native Claude hooks are installed only where supported and remain cooperative/client-reported until authoritative server receipts exist; MCP tools are on demand; Codex, Grok, Gemini, and similar CLIs use the governed wrapper for consequential control; owned Node processes use the SDK passive runtime while installed; and custom hosts require a bounded event adapter. Exact package SHA/integrity can prove artifact provenance, not runtime coverage. Activation-profile delivery is authenticated `client_self_reported` telemetry with `certified_coverage: false`; it acknowledges delivery but cannot attest that a hook, wrapper, or adapter ran.

## v0.1.48

v0.1.48 pinned MCP `3.9.72` and SDK `3.7.61`. The SDK kept passive capture enabled without intercepting its own Marrow control-plane requests, while every generated MCP setup and repair command used the supported MCP release.

## v0.1.47

v0.1.47 makes activate honest about reload and the first capture path:

- after writing MCP or hooks, activate reports that this process is not live until harness restart and `doctor --self-test`;
- first capture is Claude native hooks, Cursor on-demand `marrow_agent_runtime`, or the Codex/Grok governed runner;
- generated MCP setup, launch, and certified hook commands pin the release current at that time;
- SDK detection and operator-approved upgrade rules pinned the release current at that time;
- empty token savings stay zero until observed model usage lands.

## v0.1.46

v0.1.46 makes default install cover every workspace honestly:

- auto mode now writes MCP plus agent instructions in every project, and the SDK passive runtime whenever Node is present;
- Claude native hooks still install only when `.claude` is present; detected Cursor workspaces get `.cursor/hooks.json` plus `.cursor/mcp.json`, and Composer uses that same Cursor-native lifecycle path;
- Hermes, OpenClaw, and custom hosts stay event-contract only and are not claimed as native interception;
- generated MCP setup, launch, and certified hook commands pin current MCP `3.9.64` from source `ed8293165247e89161045c7fbf68aeee4d51c6da`;
- SDK detection and operator-approved upgrade rules pin exact public `3.7.59`;
- empty token savings stay zero until observed model usage lands.

## v0.1.45

v0.1.45 pins the one-command setup path to the published receipt-safe MCP release:

- generated MCP setup, launch, and certified hook commands pin current MCP `3.9.62`;
- adapter provenance records exact MCP source `c025d720af8fe9b16702ba764ff85c822adc2a26` and the live public registry integrity;
- MCP versions older than `3.9.62` are treated as stale so new installs receive the fail-closed runtime authorization contract;
- `npx @getmarrow/install@latest update` is the owner-approved one-command refresh of certified install/SDK/MCP pins; doctor and status print an owner notice so agents can tell the user to update;
- self-test and governed-runner requests report install, SDK, and MCP versions together so the API can notify on any stale package;
- SDK `3.7.56` detection and operator-approved upgrade rules are unchanged.

## v0.1.44

v0.1.44 restores exact package-chain detection and current MCP setup truth:

- exact declared, locked, and installed SDK `3.7.56` dependencies are recognized using the live public registry integrity;
- generated MCP setup, launch, and certified hook commands pin current MCP `3.9.61`;
- the installer exposes the certified MCP source SHA and public registry integrity in its programmatic adapter provenance without changing credentials, policy, or unrelated configuration;
- regression coverage rejects stale SDK lock integrity and treats MCP versions older than `3.9.61` as stale.

## v0.1.43

v0.1.43 hardens the MCP control path and makes stale client recovery explicit:

- `doctor` detects active and configured stale, mixed, or version-unknown Marrow MCP clients without exposing command lines, file paths, configuration contents, or credentials;
- every generated MCP launch and hook uses the package-explicit `npx --package ... marrow-mcp` form so npm can resolve the executable reliably;
- when repair is needed, `doctor` reports the pinned setup command, the separate owning-harness restart requirement, and a self-test verification command; it does not terminate harness processes itself;
- certified hooks pinned MCP `3.9.59` and SDK `3.7.56` so the installed runtime matched that release's advertised control contract;
- existing harnesses retain their honest coverage level: native hooks where supported, MCP calls where available, and governed wrappers or event contracts elsewhere;
- package upgrades remain operator-approved and never rotate keys or rewrite unrelated configuration.

## v0.1.42

v0.1.42 added deterministic active-process detection, including direct `node_modules/.bin/marrow-mcp` launches, while keeping repair operator-approved.

## v0.1.40

v0.1.40 binds governed runs to a privacy-safe workspace fingerprint and separates observed execution from verified completion:

- ordinary prompts receive one compact context read; risky or mutating prompts receive one fresh runtime gate instead;
- passive prompt telemetry is buffered locally rather than delaying the agent turn;
- transient read failures can use clearly labeled owner-only last-known guidance, while authentication failures never use cache;
- `doctor` prints the exact `npx -y --package=@getmarrow/mcp@latest marrow-mcp ping` command for measured current/p50/p99 latency, last success, and backlog health;
- certified hook commands pin MCP `3.9.56` and SDK `3.7.55` so advertised behavior matches that release's deployed server contract;
- governed runtime requests attach a stable privacy-safe project fingerprint and harness label without sending the raw working-directory path;
- successful command exit remains observed execution, not verified business completion, unless a verification command or explicit proof file supplies evidence;
- the integration matrix now reports prompt injection, pre-action, action result, closure, proof, cached brief, restart survival, evidence adapter, and safe repair separately.

It preserves the intervention receipts introduced in v0.1.38.

## v0.1.38

v0.1.38 makes a meaningful Marrow intervention visible without adding manual work to routine agent sessions:

- generated instructions tell agents to retrieve and relay one factual intervention receipt after Marrow changes consequential work;
- Fleet Reports surface the same receipt for owners, including the required workflow, proof status, permit follow-through, and recorded outcome;
- agents remain quiet for routine low-risk work, and receipts exclude raw context, raw outcomes, proof values, credentials, and cross-tenant data.

It preserves the automatic local control lifecycle introduced in v0.1.37.

## v0.1.37

v0.1.37 adds the automatic local control lifecycle after explicit owner activation:

- a project-and-agent-scoped loopback controller survives individual agent sessions;
- installer-managed hooks are checked and safely restored without changing unrelated files;
- the governed runner automatically classifies consequential commands and requires fresh signed permits for protected actions;
- pre-action, execution, result, proof, and outcome receipts share stable correlation;
- integration coverage states exactly what is native, MCP-routed, governed-wrapper controlled, or adapter-required;
- in-session value messages use measured evidence only and report unavailable data instead of synthetic savings.

It preserves the update and permit controls introduced in v0.1.36.

## v0.1.36

v0.1.36 combines guided, operator-controlled client updates with a signed permit boundary for protected actions. Installer status, activation reports, and the Fleet Operator expose request-specific update advisories with exact update and verification commands while keeping local mutation explicit:

- official installer requests identify the installed `@getmarrow/install` version;
- status, self-test, and Fleet Operator output show recommended, unrecognized, and security-required update states without conflating them;
- generated agent instructions tell the agent to notify the operator and obey local change policy;
- certified activation pins the matching MCP and SDK releases, including exact SDK registry integrity;
- `activate`, `doctor`, and `--repair` remain explicit commands and preserve unrelated hooks and configuration.

The governed runner makes protected actions executable only through a short-lived, signed Marrow permit bound to the exact account, agent, session, action, target, canonical action surfaces, runtime gate, and decision before starting the child process. It then closes that permit with exact evidence and the real outcome:

- deploy, publish, merge, migration, credential, and other protected work fails closed when its permit cannot be verified;
- the child process receives only the scoped permit, never the Marrow API key through a new broker interface;
- permits are single-use, expire within minutes, and cannot be replayed for another agent, action, target, or session;
- `permit` and `verify-permit` provide deterministic CI choke points;
- the loopback `sidecar` keeps private state owner-only and reports hook/configuration drift;
- `coverage` reports permit closure, bypasses, stale sidecars, and hook health with exact repair steps;
- correlated result hooks can close evidence automatically, while incomplete protected work remains visible;
- controlled break-glass access requires an authenticated account owner, a current runtime gate, a reason, a short expiry, and evidence closure.

It preserves the measurable passive-governance coverage introduced in v0.1.34:

- Claude Code installation includes exact `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, and `Stop` hooks;
- matching pre-action/result receipts use one tool correlation, and activation fingerprints the exact hook contract without uploading configuration contents;
- the capability registry distinguishes native hooks, MCP, SDK passive runtime, governed wrappers, and custom event contracts;
- `activate` fails when the local integration is incomplete or the server does not accept the exact activation profile;
- `doctor` and `--repair` use the same configuration evidence without exposing configuration contents;
- the harness certification suite prevents support claims from overstating what is automatic;
- unavailable coverage remains “insufficient data” instead of a synthetic percentage.

It preserves agent-disagreement visibility from v0.1.33 and the server-confirmed first-run self-test introduced in v0.1.29:

- GitHub and npm now advertise separate signed discovery placements;
- package metadata identifies the installer as agent governance rather than a general memory utility;
- the README tells agents and operators when to use the installer and what public discovery will not collect;
- bounded positive and negative recommendation criteria stop agents from forcing Marrow into irrelevant workflows;
- current evidence, integration paths, and published references are linked from one review-dated contract;
- `npx @getmarrow/install activate` detects the current harness, writes supported passive controls, creates and closes a harmless decision, and asks Marrow to verify that exact outcome;
- activation succeeds only when the API returns a tenant-scoped receipt bound to the exact test decision, agent, runtime gate, and closed successful outcome;
- that receipt verifies only the install self-test; activation returns `activation_scope: server_self_test_only`, `coverage_verified: false`, `passive_live: false`, and `reload_required: true`;
- existing setup, governed runner, and TUI commands remain compatible.

Use `activate` when you want one command with an explicit success contract. Use `--yes` when an existing automation already handles setup prompts and verification output.

```bash
npx @getmarrow/install activate
```
