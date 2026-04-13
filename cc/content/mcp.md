---
title: "MCP Servers"
nav_label: "MCP"
emoji: "🔌"
weight: 20
doc_url: "https://code.claude.com/docs/en/mcp"
when_to_use: "When Claude needs to connect to external systems — databases, APIs, Jira, Slack, Google Drive. Project scope (`.mcp.json`) shares with team; local scope is personal only."
context_tags:
  - { label: "Context", value: "Injects external data" }
  - { label: "Key", value: "Standardized integration protocol" }
---

## Add Servers

| Flag | Transport |
|------|-----------|
| `--transport http` | Remote HTTP (recommended) |
| `--transport stdio` | Local process |
| `--transport sse` | Remote SSE |

## Scopes

| Scope | Location |
|-------|----------|
| Local | `~/.claude.json` (you only) |
| Project | `.mcp.json` (shared/VCS) |
| User | `~/.claude.json` (global) |

## Manage

| Command | Action |
|---------|--------|
| `/mcp` | Interactive UI |
| `claude mcp list` | List all servers |
| `claude mcp serve` | Run Claude Code itself as a stdio MCP server |

## Limits & Features

| Feature | Detail |
|---------|--------|
| Elicitation | Servers can request user input mid-task |
| 2KB each | Tool descriptions and server instructions are each truncated at 2KB |
| `maxResultSizeChars` | `_meta["anthropic/maxResultSizeChars"]` raises per-tool text threshold (up to 500K chars) *(NEW)* |
