---
title: "Config & Env"
nav_label: "Config"
emoji: "⚙️"
weight: 60
doc_url: "https://code.claude.com/docs/en/settings"
when_to_use: "To customize Claude Code's behavior globally or per-project. Settings cascade: managed > user > project > local. Env vars override everything."
context_tags:
  - { label: "Context", value: "Loaded at startup" }
  - { label: "Key", value: "Cascading settings hierarchy" }
---

## [Config Files](https://code.claude.com/docs/en/claude-directory)

| File | Purpose |
|------|---------|
| `~/.claude/settings.json` | User settings |
| `.claude/settings.json` | Project (shared) |
| `.claude/settings.local.json` | Local only |
| `~/.claude.json` | OAuth, MCP, state |
| `.mcp.json` | Project MCP servers |
| `managed-settings.d/` | Drop-in policy fragments |

## Key Settings

| Setting | Effect |
|---------|--------|
| `modelOverrides` | Map model picker → custom IDs |
| `autoMemoryDirectory` | Custom memory dir |
| `worktree.sparsePaths` | Sparse checkout dirs |
| `sandbox.failIfUnavailable` | Exit if sandbox fails |
| `hooks: if` | [Conditional hooks](https://code.claude.com/docs/en/hooks-guide) (permission rule syntax) |
| `Monitor` tool | Stream events from background scripts *(NEW)* |
| `PermissionDenied` | Hook: auto-mode denial *(NEW)* |
| `showThinkingSummaries` | Opt-in (off by default now) *(NEW)* |
| `allowedChannelPlugins` | Admin channel plugin allowlist |
| `hooks: "defer"` | Pause headless → resume later |
| `disableSkillShellExec` | Block `` !`cmd` `` in skills/plugins *(NEW)* |
| `forceRemoteSettingsRefresh` | Fail-closed: block startup until fresh *(NEW)* |
| `refreshInterval` | Re-run custom status line every N sec *(NEW)* |

## [Key Env Vars](https://code.claude.com/docs/en/env-vars)

| Variable | Effect |
|----------|--------|
| `ANTHROPIC_API_KEY` | API key |
| `ANTHROPIC_MODEL` | Model override |
| `CLAUDE_CODE_EFFORT_LEVEL` | low/medium/high/max/auto |
| `MAX_THINKING_TOKENS` | 0=off |
| `ANTHROPIC_CUSTOM_MODEL_OPTION` | Custom `/model` entry |
| `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` | Strip creds from Bash, hooks, MCP subprocesses; Linux isolates PID namespace *(NEW)* |
| `CLAUDE_CODE_SCRIPT_CAPS` | JSON caps for specific script invocations when env scrubbing is enabled *(NEW)* |
| `CLAUDE_CODE_PERFORCE_MODE` | Enable Perforce-aware write protection with `p4 edit` hint *(NEW)* |
| `CLAUDE_STREAM_IDLE_TIMEOUT_MS` | Streaming watchdog (def 90s) |
| `CLAUDE_CODE_NO_FLICKER` | Alt-screen rendering (=1) *(NEW)* |
| `MCP_CONNECTION_NONBLOCKING` | Skip MCP wait in `-p` *(NEW)* |
| `CLAUDE_CODE_USE_MANTLE` | Use Mantle for Bedrock (=1) *(NEW)* |
| `CLAUDE_CODE_CERT_STORE` | Comma-separated TLS CA sources: `bundled`, `system` (default: both) *(NEW)* |
| `CLAUDECODE` | Detect CC shell (=1) |
