---
title: "Memory & Files"
nav_label: "Memory"
emoji: "📁"
weight: 40
doc_url: "https://code.claude.com/docs/en/memory"
when_to_use: "To give Claude persistent instructions across sessions. `CLAUDE.md` is your \"project brain\" — it **survives compaction** and is loaded every session. Use rules for filetype-specific memory."
context_tags:
  - { label: "Context", value: "Always in context, survives compaction" }
  - { label: "Key", value: "Persistent project knowledge" }
---

## [CLAUDE.md](https://code.claude.com/docs/en/memory) Locations

| Path | Scope |
|------|-------|
| `./CLAUDE.md` | Project (team-shared) |
| `./CLAUDE.local.md` | Local personal project notes (gitignored) |
| `~/.claude/CLAUDE.md` | Personal (all projects) |
| `/etc/claude-code/CLAUDE.md` | Managed policy (Linux/WSL, org-wide) |

## [Rules & Import](https://code.claude.com/docs/en/memory#organize-rules-with-claude/rules/)

| Path / Syntax | Purpose |
|---------------|---------|
| `.claude/rules/*.md` | Project rules |
| `~/.claude/rules/*.md` | User rules |
| `paths:` frontmatter | Path-specific rules |
| `@path/to/file` | Import in CLAUDE.md |

## Auto Memory

| Path | Detail |
|------|--------|
| `~/.claude/projects/<proj>/memory/` | `MEMORY.md` auto-loads at startup (first 25KB or 200 lines); topic files load on demand |
