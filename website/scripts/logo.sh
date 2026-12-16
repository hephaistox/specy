#!/usr/bin/env bash
# Specy.ai ASCII logo for terminal use (MOTD, CI banners, shell startup).
# Brand: coral #F65E5E (ANSI 256-color 203) for brackets + S, white for PECY.AI.
# Usage:  ./scripts/logo.sh           # colored
#         NO_COLOR=1 ./scripts/logo.sh  # plain

if [ -n "${NO_COLOR:-}" ] || [ ! -t 1 ] && [ -z "${FORCE_COLOR:-}" ]; then
    C=""; W=""; R=""
else
    C=$'\033[38;5;203m'   # coral, closest 256-color to #F65E5E
    W=$'\033[97m'         # bright white
    R=$'\033[0m'
fi

printf '%s\n' \
"${C}███${R}  ${C}████${R}   ${W}███ ${R} ${W}████${R} ${W}████${R} ${W}█   █${R} ${W}  ${R} ${W} ███ ${R} ${W}███${R}  ${C}███${R}" \
"${C}█  ${R}  ${C}█   ${R}   ${W}█  █${R} ${W}█   ${R} ${W}█   ${R} ${W}█   █${R} ${W}  ${R} ${W}█   █${R} ${W} █ ${R}  ${C}  █${R}" \
"${C}█  ${R}  ${C}███ ${R}   ${W}███ ${R} ${W}███ ${R} ${W}█   ${R} ${W} ███ ${R} ${W}  ${R} ${W}█████${R} ${W} █ ${R}  ${C}  █${R}" \
"${C}█  ${R}  ${C}   █${R}   ${W}█   ${R} ${W}█   ${R} ${W}█   ${R} ${W}  █  ${R} ${W}  ${R} ${W}█   █${R} ${W} █ ${R}  ${C}  █${R}" \
"${C}███${R}  ${C}███ ${R}   ${W}█   ${R} ${W}████${R} ${W}████${R} ${W}  █  ${R} ${W}██${R} ${W}█   █${R} ${W}███${R}  ${C}███${R}"
