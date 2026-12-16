#!/usr/bin/env bash
# Sync the metamodel specification pages of the reference section from the canonical sources in the
# sibling `metamodels` repo (https://github.com/specy-ai/specy/tree/main/metamodels). For each layer (prd, sysreq, domain, architecture, data-operation, enterprise-architecture):
#   - src/metamodels/<NAME>-METAMODEL.md → content/reference/<layer>/metamodel.md    (verbatim, behind front matter)
#                                        → content/reference/<layer>/metamodel-md.md (companion page serving the verbatim
#                                          markdown at /reference/<layer>/metamodel.md through the `markdown` output format)
#   - <X>-metamodel.svg (repo root)      → assets/diagrams/<layer>-metamodel.svg (web build, node anchors; embedded by the
#                                          page and by the layer's overview through the metamodel-diagram shortcode)
# Usage: ./scripts/sync-metamodels.sh [path-to-metamodels-repo] [layer ...]   (every layer when none is named)
set -euo pipefail

SITE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
METAMODELS_DIR="${1:-${SPECY_METAMODELS:-$SITE_DIR/../metamodels}}"
ONLY=" ${*:2} "
GITHUB="https://github.com/specy-ai/specy/blob/main/metamodels/src/metamodels"
mkdir -p "$SITE_DIR/assets/diagrams"

# sync LAYER ALIAS_SLUGS SRC_MD SRC_SVG DIAGRAM_BUILDER TITLE DESCRIPTION   (ALIAS_SLUGS: comma-separated root slugs)
sync() {
  local layer="$1" src_md="$METAMODELS_DIR/src/metamodels/$3" src_svg="$METAMODELS_DIR/$4" builder="$5" title="$6" description="$7"
  local dir="$SITE_DIR/content/reference/$layer"
  local out_md="$dir/metamodel.md" out_raw="$dir/metamodel-md.md" out_svg="$SITE_DIR/assets/diagrams/$layer-metamodel.svg"
  local aliases="" slug
  [ "$ONLY" = "  " ] || [[ "$ONLY" == *" $layer "* ]] || return 0
  for slug in ${2//,/ }; do aliases="$aliases${aliases:+, }\"/$slug/\""; done
  [ -f "$src_md" ]  || { echo "missing $src_md" >&2; exit 1; }
  [ -f "$src_svg" ] || { echo "missing $src_svg" >&2; exit 1; }
  mkdir -p "$dir"

  {
  cat <<EOF
---
title: "$title"
description: "$description"
layout: "reference-metamodel"
aliases: [$aliases]
markdownUrl: "/reference/$layer/metamodel.md"
metamodel:
  layer: "$layer"
  file: "$3"
  source: "$GITHUB/$3"
  diagram: "diagrams/$layer-metamodel.svg"
  download: "specy-$layer-metamodel.svg"
---
EOF
  cat "$src_md"
  } > "$out_md"

  # Companion page: no HTML output, hidden from lists and the sitemap. Its layout
  # (layouts/_default/metamodel-md.md) emits the .RawContent of the page above.
  cat > "$out_raw" <<EOF
---
title: "$title (Markdown)"
url: "/reference/$layer/metamodel.md"
layout: "metamodel-md"
outputs: ["markdown"]
sourcePage: "/reference/$layer/metamodel"
sitemap:
  disable: true
build:
  list: never
---
EOF

  if [ "$builder" = "domain" ]; then
    python3 "$SITE_DIR/scripts/build-domain-metamodel-diagram.py" "$src_svg" "$out_svg"
  else
    python3 "$SITE_DIR/scripts/build-metamodel-diagram.py" "$src_svg" "$out_svg" "Specy $title diagram"
  fi
  echo "synced: $out_md"
  echo "synced: $out_raw"
}

sync prd prd-metamodel PRODUCT-REQ-METAMODEL.md specy-PRD-metamodel.svg generated \
  "PRD Metamodel" \
  "The Specy PRD metamodel, verbatim: every product concept, its relations and its constraints — from product, problem statement and personas down to features, user stories, releases and the traceability bridge to system requirements."
sync sysreq sysreq-metamodel SYSTEM-REQ-METAMODEL.md specy-SysReq-metamodel.svg generated \
  "SysReq Metamodel" \
  "The Specy system requirement metamodel, verbatim: EARS statements and patterns, requirement sets and scoping, non-functional requirements, and traceability to the domain model."
sync domain domain-metamodel DOMAIN-METAMODEL.md specy-DDD-metamodel.svg domain \
  "Domain Metamodel" \
  "The Specy DDD metamodel, verbatim: every domain concept, its relations and its constraints — from organization and bounded context down to entities, events, properties and traceability."
sync architecture architecture-metamodel SOFTWARE-ARCHITECTURE-METAMODEL.md specy-Arch-metamodel.svg generated \
  "Software Architecture Metamodel" \
  "The Specy software architecture metamodel, verbatim: level 0 — the organization's system landscape, with what each system masters, the dependencies between systems and the flows of domain concepts along them — above a C4-inspired structure of system, containers and components with typed interface contracts, ports and connectors, first-class channels and a deployment view of environments, nodes and resources."
sync data-operation data-operation-metamodel DATA-OPERATION-METAMODEL.md specy-DataOp-metamodel.svg generated \
  "Data & Operation Metamodel" \
  "The Specy Data & Operation metamodel, verbatim: the closed type language, structs with derived states, global bindings, operations with closed-world dependencies, contracts and call flows, strict and observed conformance levels, and traceability to the domain model."
sync enterprise-architecture enterprise-architecture-metamodel,ea-metamodel ENTERPRISE-ARCHITECTURE-METAMODEL.md EA-metamodel.svg generated \
  "Enterprise Architecture Metamodel" \
  "The Specy Enterprise Architecture metamodel, verbatim (draft): the enterprise scope that wraps the bounded-context models — strategy, organization, governance and transformation around the domain, system, data and deployment packages, the checks they enable and a mapping to ArchiMate."
