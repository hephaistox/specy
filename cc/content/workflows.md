---
title: "Workflows & Tips"
nav_label: "Workflows"
emoji: "🧠"
weight: 50
doc_url: "https://code.claude.com/docs/en/common-workflows"
when_to_use: "When looking for the best pattern for a specific task. Plan mode for safe analysis, worktrees for parallel features, headless for CI."
context_tags:
  - { label: "Context", value: "Varies per workflow" }
  - { label: "Key", value: "Patterns for common tasks" }
---

## [Plan Mode](https://code.claude.com/docs/en/permission-modes)

| Command | Action |
|---------|--------|
| `⇧Tab` | Normal → Auto-Accept → Plan |
| `--permission-mode plan` | Start in plan mode |

## Thinking & Effort

| Command | Action |
|---------|--------|
| `⌥T` | Toggle thinking on/off |
| `"ultrathink"` | Max effort for turn |
| `Ctrl O` | See thinking (verbose) |
| `/effort` | ○ low · ◐ medium · ● high · ★ max |

## Auto Mode Denied

| Action | Detail |
|--------|--------|
| `/permissions` → Recent | Retry denied with `R` *(NEW)* |

## Git Worktrees

| Option | Action |
|--------|--------|
| `--worktree name` | Isolated branch per feature |
| `isolation: worktree` | Agent in own worktree |
| `sparsePaths` | Checkout only needed dirs |
| `workspace.git_worktree` | Status line JSON: linked worktree path *(NEW)* |
| `/batch` | Auto-creates worktrees |

## [Voice Mode](https://code.claude.com/docs/en/voice-dictation)

| Option | Action |
|--------|--------|
| `/voice` | Enable push-to-talk |
| `Space` (hold) | Record, release to send |
| 20 languages | EN, ES, FR, DE, CZ, PL… |

## [Context Management](https://code.claude.com/docs/en/context-window)

| Option | Action |
|--------|--------|
| `/context` | Usage + optimization tips |
| `/compact [focus]` | Compress with focus |
| Auto-compact | ~95% capacity (thrash detection: 3x) *(NEW)* |
| 1M context | Opus 4.6 (Max/Team/Ent) |
| `CLAUDE.md` | Survives compaction! |

## Session Power Moves

| Command | Action |
|---------|--------|
| `claude -c` | Continue last conv |
| `claude -r "name"` | Resume by name |
| `/btw question` | Side Q, no context cost |

## [SDK / Headless](https://code.claude.com/docs/en/headless)

| Command | Action |
|---------|--------|
| `claude -p "query"` | Non-interactive |
| `--output-format json` | Structured output |
| `--max-budget-usd 5` | Cost cap |
| `cat file \| claude -p` | Pipe input |

## Scheduling & Remote

| Command | Action |
|---------|--------|
| `/loop 5m msg` | Recurring task |
| `/rc` | Remote control (hostname prefix default) *(NEW)* |
| `/ultraplan` | Draft plan in browser, auto-create default cloud env if needed *(NEW)* |
| `--remote` | Web session on claude.ai |
