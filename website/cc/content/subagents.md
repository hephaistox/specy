---
title: "Subagents"
nav_label: "Subagents"
emoji: "🤖"
weight: 80
doc_url: "https://code.claude.com/docs/en/sub-agents"
when_to_use: "Subagents are specialized personas you offload work to — code reviewer, skeptic, testing specialist, architect. Use them to **keep your context clean** for isolated tasks that don't need context from others: \"run tests on this file\", \"refactor this function\". Results summarized back one-way; subagents cannot talk to each other. ⚠ Can burn tokens going down rabbit holes unchecked."
context_tags:
  - { label: "Trigger", value: "Dispatched by user/AI" }
  - { label: "Context", value: "Isolated context (fresh)" }
  - { label: "Key", value: "Independent execution, no context pollution" }
---

## [Built-in Agents](https://code.claude.com/docs/en/sub-agents)

| Agent | Role |
|-------|------|
| Explore | Fast read-only (Haiku) |
| Plan | Research for plan mode |
| General | Full tools, complex tasks |
| Bash | Terminal separate context |

## [Agent Frontmatter Fields](https://code.claude.com/docs/en/sub-agents#supported-frontmatter-fields)

| Key | Values / Effect |
|-----|----------------|
| `permissionMode` | default / acceptEdits / plan / dontAsk / bypassPermissions |
| `isolation: worktree` | Run in git worktree |
| `memory: user\|project\|local` | Persistent memory |
| `background: true` | Background task |
| `maxTurns` | Limit agentic turns |
| `initialPrompt` | Auto-submit first turn |
| `SendMessage` | Resume agents (replaces resume) |
| `@agent-name` | Mention named subagents |
