#!/usr/bin/env bash
# Sync the metamodel pages (/prd-metamodel, /sysreq-metamodel, /domain-metamodel, /architecture-metamodel) from the
# canonical sources in the sibling `skill` repo. For each metamodel:
#   - src/metamodels/<NAME>-METAMODEL.md → content/<slug>.md      (verbatim, behind front matter)
#                                        → content/<slug>-md.md   (companion page serving the verbatim
#                                          markdown at /<slug>.md through the `markdown` output format)
#   - specy-<X>-metamodel.svg            → assets/diagrams/<slug>.svg (web build, node anchors)
# Usage: ./scripts/sync-metamodels.sh [path-to-skill-repo]
set -euo pipefail

SITE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_DIR="${1:-$SITE_DIR/../skill}"
mkdir -p "$SITE_DIR/content" "$SITE_DIR/assets/diagrams"

# sync SLUG SRC_MD SRC_SVG DIAGRAM_BUILDER HEADING NOUN EXT DESCRIPTION
sync() {
  local slug="$1" src_md="$SKILL_DIR/$2" src_svg="$SKILL_DIR/$3" builder="$4" heading="$5" noun="$6" ext="$7" description="$8"
  local out_md="$SITE_DIR/content/$slug.md" out_raw="$SITE_DIR/content/$slug-md.md" out_svg="$SITE_DIR/assets/diagrams/$slug.svg"
  [ -f "$src_md" ]  || { echo "missing $src_md" >&2; exit 1; }
  [ -f "$src_svg" ] || { echo "missing $src_svg" >&2; exit 1; }

  {
  cat <<EOF
---
title: "$heading Building Blocks"
description: "$description"
layout: "metamodel"
url: "/$slug/"
markdownUrl: "/$slug.md"
metamodel:
  heading: "$heading"
  accent: "Building Blocks"
  noun: "$noun"
  ext: "$ext"
  diagram: "diagrams/$slug.svg"
  download: "specy-$slug.svg"
---
EOF
  cat "$src_md"
  } > "$out_md"

  # Companion page: no HTML output, hidden from lists and the sitemap. Its layout
  # (layouts/_default/metamodel-md.md) emits the .RawContent of the page above.
  cat > "$out_raw" <<EOF
---
title: "$heading Building Blocks (Markdown)"
url: "/$slug.md"
layout: "metamodel-md"
outputs: ["markdown"]
sourcePage: "/$slug"
sitemap:
  disable: true
build:
  list: never
---
EOF

  if [ "$builder" = "domain" ]; then
    python3 "$SITE_DIR/scripts/build-domain-metamodel-diagram.py" "$src_svg" "$out_svg"
  else
    python3 "$SITE_DIR/scripts/build-metamodel-diagram.py" "$src_svg" "$out_svg" "Specy $heading metamodel diagram"
  fi
  echo "synced: $out_md"
  echo "synced: $out_raw"
}

sync prd-metamodel src/metamodels/PRODUCT-REQ-METAMODEL.md specy-PRD-metamodel.svg generated \
  "Product Requirement" "a product requirement document" ".prd" \
  "The Specy PRD metamodel: every product concept, its relations and its constraints — from product, problem statement and personas down to features, user stories, releases and the traceability bridge to system requirements."
sync sysreq-metamodel src/metamodels/SYSTEM-REQ-METAMODEL.md specy-SysReq-metamodel.svg generated \
  "System Requirement" "a system requirement specification" ".sysreq" \
  "The Specy system requirement metamodel: EARS statements and patterns, requirement sets and scoping, non-functional requirements, and traceability to the domain model."
sync architecture-metamodel src/metamodels/SOFTWARE-ARCHITECTURE-METAMODEL.md specy-Arch-metamodel.svg generated \
  "Software Architecture" "a software architecture model" ".arch" \
  "The Specy software architecture metamodel: a C4-inspired structure of system, containers and components with typed interface contracts, ports and connectors, first-class channels and a lightweight deployment view."
sync domain-metamodel src/metamodels/DOMAIN-METAMODEL.md specy-DDD-metamodel.svg domain \
  "Domain-Driven Design" "a domain model" ".domain" \
  "The Specy DDD metamodel: every domain concept, its relations and its constraints — from organization and bounded context down to entities, events, properties and traceability."
