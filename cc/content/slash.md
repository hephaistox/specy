---
title: "Slash Commands"
nav_label: "Commands"
emoji: "⚡"
weight: 30
doc_url: "https://code.claude.com/docs/en/commands"
when_to_use: "Specialized commands you invoke manually when you need quick, parameterized shortcuts. Use them when you specifically know you'll want to trigger something at certain moments. Top 3: `/compact`, `/context`, `/plan`."
context_tags:
  - { label: "Trigger", value: "Manual /command" }
  - { label: "Context", value: "Shared with main chat" }
  - { label: "Key", value: "Fast, user-controlled" }
---

## Session

| Command | Action |
|---------|--------|
| `/clear` | Clear conversation |
| `/compact [focus]` | [Compact context](https://code.claude.com/docs/en/context-window) |
| `/resume` | Resume/switch session |
| `/rename [name]` | Name current session |
| `/branch [name]` | Branch conversation (`/fork` alias) |
| `/cost` | Token usage (per-model + cache breakdown) *(NEW)* |
| `/context` | [Visualize context (grid)](https://code.claude.com/docs/en/context-window) |
| `/diff` | Interactive diff viewer |
| `/copy [N]` | Copy last (or Nth) response |
| `/rewind` | [Rewind conv / code checkpoint](https://code.claude.com/docs/en/checkpointing) |
| `/export` | Export conversation |

## Config

| Command | Action |
|---------|--------|
| `/config` | Open settings |
| `/model [model]` | Switch model |
| `/fast [on\|off]` | Toggle fast mode |
| `/theme` | Change color theme |
| `/permissions` | [View/update permissions](https://code.claude.com/docs/en/permissions) |
| `/effort [level]` | Set effort (low/medium/high/max/auto) |
| `/color [color]` | Set prompt-bar color |
| `/keybindings` | [Customize keyboard shortcuts](https://code.claude.com/docs/en/keybindings) |
| `/terminal-setup` | Configure terminal keybindings |

## Tools

| Command | Action |
|---------|--------|
| `/init` | Create CLAUDE.md |
| `/memory` | [Edit CLAUDE.md files, toggle auto memory, view entries](https://code.claude.com/docs/en/memory) |
| `/mcp` | [Manage MCP servers](https://code.claude.com/docs/en/mcp) |
| `/hooks` | [Manage hooks](https://code.claude.com/docs/en/hooks-guide) |
| `/skills` | [List available skills](https://code.claude.com/docs/en/skills) |
| `/agents` | [Manage agent configurations](https://code.claude.com/docs/en/sub-agents) *(NEW)* |
| `/chrome` | [Chrome integration](https://code.claude.com/docs/en/chrome) |
| `/reload-plugins` | [Hot-reload plugins](https://code.claude.com/docs/en/plugins) |
| `/add-dir <path>` | Add working directory |

## Special

| Command | Action |
|---------|--------|
| `/powerup` | Interactive feature lessons *(NEW)* |
| `/btw <question>` | Ask a side question without adding to the conversation |
| `/plan [desc]` | Plan mode (+ auto-start) |
| `/loop [interval]` | [Schedule recurring task](https://code.claude.com/docs/en/scheduled-tasks) |
| `/voice` | [Toggle push-to-talk voice dictation](https://code.claude.com/docs/en/voice-dictation) |
| `/doctor` | Diagnose installation |
| `/stats` | Usage streaks & prefs |
| `/insights` | Analyze sessions report |
| `/desktop` | [Continue in Desktop app](https://code.claude.com/docs/en/desktop) |
| `/remote-control` | [Bridge to claude.ai/code](https://code.claude.com/docs/en/remote-control) (`/rc`) |
| `/usage` | Plan limits & rate status |
| `/schedule` | [Cloud scheduled tasks](https://code.claude.com/docs/en/web-scheduled-tasks) |
| `/ultraplan <prompt>` | [Draft a plan in a browser session](https://code.claude.com/docs/en/ultraplan); auto-creates a default cloud environment if needed *(NEW)* |
| `/security-review` | Security analysis of changes |
| `/help` | Show help + commands |
| `/feedback` | Submit feedback (alias: `/bug`) |
| `/release-notes` | [Interactive version changelog](https://code.claude.com/docs/en/changelog) *(NEW)* |
| `/stickers` | Order stickers! |
