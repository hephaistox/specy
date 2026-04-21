#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$SCRIPT_DIR/../diagram-engine/dist/specy-diagram-engine.js"
DST="$SCRIPT_DIR/static/js/specy-diagram-engine.js"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
DIM='\033[2m'
RESET='\033[0m'

echo -e "${BOLD}sync-diagram-engine${RESET}  syncing specy-diagram-engine.js from open-domains"
echo -e "${DIM}──────────────────────────────────────────────────${RESET}"
echo -e "  ${CYAN}src${RESET}  $SRC"
echo -e "  ${CYAN}dst${RESET}  $DST"
echo ""

if [[ ! -f "$SRC" ]]; then
    echo -e "${RED}✗ Error:${RESET} source file not found" >&2
    echo -e "  ${DIM}Expected: $SRC${RESET}" >&2
    echo -e "  ${DIM}Make sure the diagram-engine project is present in the parent folder and the dist has been built (npm run build).${RESET}" >&2
    exit 1
fi

SRC_SIZE=$(wc -c < "$SRC" | tr -d ' ')
SRC_MTIME=$(date -r "$SRC" "+%Y-%m-%d %H:%M:%S")
echo -e "${DIM}  source  ${SRC_SIZE} bytes, last modified ${SRC_MTIME}${RESET}"

if [[ -f "$DST" ]]; then
    DST_SIZE=$(wc -c < "$DST" | tr -d ' ')
    DST_MTIME=$(date -r "$DST" "+%Y-%m-%d %H:%M:%S")
    echo -e "${DIM}  dest    ${DST_SIZE} bytes, last modified ${DST_MTIME}${RESET}"
    if [[ "$SRC_SIZE" -eq "$DST_SIZE" ]] && diff -q "$SRC" "$DST" > /dev/null 2>&1; then
        echo ""
        echo -e "${YELLOW}⚡ Already up to date${RESET} — destination is identical to source, skipping copy."
        exit 0
    fi
else
    echo -e "${DIM}  dest    (does not exist yet)${RESET}"
fi

echo ""
cp "$SRC" "$DST"

DST_SIZE_AFTER=$(wc -c < "$DST" | tr -d ' ')
echo -e "${GREEN}✓ Done${RESET}  specy-diagram-engine.js copied successfully"
echo -e "  ${DIM}${DST_SIZE_AFTER} bytes written to $DST${RESET}"
