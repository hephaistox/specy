---
title: "CLI & Flags"
nav_label: "CLI"
emoji: "🖥️"
weight: 100
doc_url: "https://code.claude.com/docs/en/cli-reference"
when_to_use: "For launching, scripting, and composing Claude Code. Key patterns: `-p` for headless/CI, `-c` to continue, `--remote` for web, `--max-budget-usd` to cap costs."
context_tags:
  - { label: "Context", value: "New or resumed session" }
  - { label: "Key", value: "Unix-composable, scriptable" }
---

## Core Commands

| Command | Action |
|---------|--------|
| `claude` | Interactive |
| `claude "q"` | With prompt |
| `claude -p "q"` | [Headless](https://code.claude.com/docs/en/headless) |
| `claude -c` | Continue last |
| `claude -r "n"` | Resume |
| `claude update` | Update |

## Key Flags

| Flag | Effect |
|------|--------|
| `--model` | Set model |
| `-w` | Git worktree |
| `-n / --name` | Session name |
| `--add-dir` | Add dir |
| `--agent` | Use agent |
| `--allowedTools` | Pre-approve |
| `--allow-dangerously-skip-permissions` | Add bypassPermissions to `⇧Tab` cycle |
| `--output-format` | text/json/stream-json |
| `--json-schema` | Structured |
| `--max-turns` | Limit turns |
| `--max-budget-usd` | Cost cap |
| `--exclude-dynamic-system-prompt-sections` | Print mode: improve cross-user prompt caching *(NEW)* |
| `--verbose` | Verbose |
| `--bare` | Minimal mode (skips hooks/skills/plugins/MCP/auto-memory/CLAUDE.md) |
| `--channels` | [Permission relay / MCP push](https://code.claude.com/docs/en/channels) |
| `--remote` | [Create web session on claude.ai](https://code.claude.com/docs/en/claude-code-on-the-web) |
| `--remote-control / --rc` | [Interactive session with Remote Control enabled](https://code.claude.com/docs/en/remote-control) |
| `--effort` | low/medium/high/max |
| `--permission-mode` | [plan/default/…](https://code.claude.com/docs/en/permission-modes) |
| `--dangerously-skip-permissions` | [Skip all prompts](https://code.claude.com/docs/en/permissions) ⚠️ |
| `--chrome` | [Chrome](https://code.claude.com/docs/en/chrome) |
