---
title: "Agent Teams"
nav_label: "Teams"
emoji: "👥"
weight: 90
doc_url: "https://code.claude.com/docs/en/agent-teams"
when_to_use: "When you need a **coordination layer** — a lead reviewing output from code agents and deciding what to merge. Teams shine for parallel exploration, competing hypotheses, cross-layer changes. The lead's context acts as a **natural check on scope creep** — unlike subagents, teammates don't go unchecked. Experimental."
context_tags:
  - { label: "Trigger", value: "User requests team creation" }
  - { label: "Context", value: "Independent + peer-to-peer messaging" }
  - { label: "Key", value: "Coordinated parallel work, shared task list" }
---

## Setup

| Setting | Action |
|---------|--------|
| `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | Enable in env or settings.json (=1) |

## Architecture

| Role | Description |
|------|-------------|
| Team lead | Main session: spawns teammates, coordinates work |
| Teammates | Separate Claude instances, each with own context |
| Task list | Shared across team; teammates self-claim pending tasks |
| Mailbox | Direct messaging between any teammates |

## Display Modes

| Mode | Detail |
|------|--------|
| in-process | All in one terminal; `⇧↓` to cycle teammates |
| tmux / iTerm2 | Split panes, one per teammate |
| `--teammate-mode` | Override per-session |

## Coordination

| Primitive | Effect |
|-----------|--------|
| message | Send to one specific teammate by name |
| broadcast | Send to all teammates (costly — use sparingly) |
| Plan approval | Require teammates to plan before implementing |

## [Quality Hooks](https://code.claude.com/docs/en/hooks-guide)

| Hook | Trigger |
|------|---------|
| `TeammateIdle` | Runs when teammate about to go idle; exit 2 to keep working |
| `TaskCreated` | Runs on task creation; exit 2 to prevent |
| `TaskCompleted` | Runs on task completion; exit 2 to block |
