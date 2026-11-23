#!/usr/bin/env bash
# Copies the JSON Schemas the Specy tools publish to their $id on specy.ai:
#   https://specy.ai/schemas/<name>/1.json
# The files are owned by the sibling checkouts (metamodels for the model and scenario
# schemas, synthesis for its output formats); this site only serves them. Re-run after a
# schema changes, then deploy. The trailing number is the format's major version: a new
# major gets a new folder and the old one stays.
set -euo pipefail
cd "$(dirname "$0")/.."
METAMODELS="${SPECY_METAMODELS:-../metamodels}"
SYNTHY="${SYNTHY:-../synthesis}"
out=static/schemas
mkdir -p "$out"
copy() {
  local from="$1" name="$2"
  [ -f "$from" ] || { echo "missing: $from" >&2; exit 1; }
  local id
  id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("$id",""))' "$from")
  [ "$id" = "https://specy.ai/schemas/$name/1.json" ] || { echo "$from: \$id is '$id', expected https://specy.ai/schemas/$name/1.json" >&2; exit 1; }
  mkdir -p "$out/$name"
  cp "$from" "$out/$name/1.json"
  echo "  $out/$name/1.json  <-  $from"
}
for n in domain-model prd sysreq architecture synth-scenario generation acceptance; do copy "$METAMODELS/src/schemas/$n.schema.json" "$n"; done
for n in synthy-manifest synthy-questions synthy-certificate; do copy "$SYNTHY/schema/$n.schema.json" "$n"; done
