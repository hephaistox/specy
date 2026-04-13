---
title: "Skills"
nav_label: "Skills"
emoji: "🔧"
weight: 70
doc_url: "https://code.claude.com/docs/en/skills"
when_to_use: "Skills are specialized instructions that may not always be relevant. Use them when you want to **sometimes provide your primary agent with a relevant skillset** — repeatable SOPs to apply across sessions. Description always loaded; full body loads only when invoked. Survives compaction (5K tokens each, 25K combined)."
context_tags:
  - { label: "Trigger", value: "Auto-triggered by AI or manual" }
  - { label: "Context", value: "Shared, progressively loaded" }
  - { label: "Key", value: "Token-efficient, automatic activation" }
---

## Built-in Skills

| Command | Action |
|---------|--------|
| `/simplify` | Code review (3 parallel agents) |
| `/batch` | Large parallel changes (5–30 worktrees) |
| `/debug [desc]` | Troubleshoot from debug log |
| `/loop [interval]` | Recurring scheduled task |
| `/claude-api` | Load API + SDK reference |

## Custom Skill Locations

| Path | Scope |
|------|-------|
| `.claude/skills/<name>/` | Project skills |
| `~/.claude/skills/<name>/` | Personal skills |

## [Skill Frontmatter](https://code.claude.com/docs/en/skills#frontmatter-reference)

| Key | Effect |
|-----|--------|
| `description` | Auto-invocation trigger |
| `allowed-tools` | Skip permission prompts |
| `model` | Override model for skill |
| `effort` | Override effort level |
| `paths: [globs]` | Path-specific (YAML list) *(NEW)* |
| `context: fork` | Run in subagent (fresh context) |
| `$ARGUMENTS` | User input placeholder |
| `${CLAUDE_SKILL_DIR}` | Skill's own directory |
| `` !`cmd` `` | Dynamic context injection |
| `plugin bin/` | [Ship executables for Bash tool](https://code.claude.com/docs/en/plugins) *(NEW)* |
