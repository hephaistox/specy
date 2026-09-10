#!/usr/bin/env bash
# Sync the /domain-metamodel page from the canonical sources in the sibling `skill` repo:
#   - src/metamodels/DOMAIN-METAMODEL.md  → content/domain-metamodel.md (verbatim, behind front matter)
#   - specy-DDD-metamodel.svg             → assets/diagrams/domain-metamodel.svg (web build, node anchors)
# Usage: ./scripts/sync-domain-metamodel.sh [path-to-skill-repo]
set -euo pipefail

SITE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_DIR="${1:-$SITE_DIR/../skill}"
SRC_MD="$SKILL_DIR/src/metamodels/DOMAIN-METAMODEL.md"
SRC_SVG="$SKILL_DIR/specy-DDD-metamodel.svg"
OUT_MD="$SITE_DIR/content/domain-metamodel.md"
OUT_SVG="$SITE_DIR/assets/diagrams/domain-metamodel.svg"

[ -f "$SRC_MD" ]  || { echo "missing $SRC_MD" >&2; exit 1; }
[ -f "$SRC_SVG" ] || { echo "missing $SRC_SVG" >&2; exit 1; }

mkdir -p "$(dirname "$OUT_MD")" "$(dirname "$OUT_SVG")"

{
cat <<'EOF'
---
title: "Domain-Driven Design Metamodel"
description: "The Specy DDD metamodel: every domain concept, its relations and its constraints — from organization and bounded context down to entities, events, properties and traceability."
layout: "domain-metamodel"
url: "/domain-metamodel/"
---
EOF
cat "$SRC_MD"
} > "$OUT_MD"

python3 "$SITE_DIR/scripts/build-domain-metamodel-diagram.py" "$SRC_SVG" "$OUT_SVG"

echo "synced: $OUT_MD"
echo "synced: $OUT_SVG"
