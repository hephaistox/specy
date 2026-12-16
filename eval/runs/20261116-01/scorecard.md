# Scorecard 20261116-01 — trainings @ e46db24

Tools: codegraph 4e3aa82+dirty · metamodels f98791d+dirty · skills 9b050f6+dirty · synthesis c746438+dirty · node v22.22.2 · claude 2.1.325 (Claude Code)

## 1. Structure (codegraph, no model call)

Model conforms: yes · module cycles: 2 · type cycles: 0

| layering rule | dependencies checked | violations |
|---|---:|---:|
| domain imports only domain | 330 | 0 |
| application never imports infra | 2468 | 5 |
| infra never imports web, api or handlers | 199 | 0 |

## 3. Domain extraction — codegraph-facts

Run: claude-sonnet-5-5, 55 turns, 14 min, $3.68 at list price · firewall: clean

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 | 0.0% | n/a |
| context | 4 | 5 | 4 | 100.0% | 80.0% |
| enum | 7 | 15 | 7 | 100.0% | 46.7% |
| event | 51 | 55 | 49 | 96.1% | 89.1% |
| interface | 0 | 21 | 0 | n/a | 0.0% |
| invariant | 7 | 23 | 1 | 14.3% | 4.3% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 55 | 47 | 97.9% | 85.5% |
| module | 5 | 5 | 0 | 0.0% | 0.0% |
| reaction | 0 | 1 | 0 | n/a | 0.0% |
| service | 1 | 11 | 0 | 0.0% | 0.0% |
| structure | 31 | 39 | 29 | 93.5% | 74.4% |
| subdomain | 0 | 9 | 0 | n/a | 0.0% |
| **all** | 159 | 243 | 141 | 88.7% | 58.0% |

Pairs found: construct agreement 97.4% · fields recall 92.6%, precision 80.4% · states recall 100.0%
Grammar errors: extracted 22, reference 302 · gaps not yet labelled: 122
Names changed with the code's name kept beside: 0 (0 the reference knows) · markers attached to nothing: 0

## 3. Domain extraction — codegraph-facts-cli

Run: claude-sonnet-5-5, 55 turns, 13 min, $3.24 at list price · firewall: clean

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 | 0.0% | n/a |
| context | 4 | 5 | 4 | 100.0% | 80.0% |
| enum | 7 | 16 | 7 | 100.0% | 43.8% |
| event | 51 | 55 | 49 | 96.1% | 89.1% |
| interface | 0 | 13 | 0 | n/a | 0.0% |
| invariant | 7 | 13 | 1 | 14.3% | 7.7% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 69 | 45 | 93.8% | 65.2% |
| module | 5 | 5 | 0 | 0.0% | 0.0% |
| reaction | 0 | 1 | 0 | n/a | 0.0% |
| service | 1 | 3 | 0 | 0.0% | 0.0% |
| structure | 31 | 39 | 30 | 96.8% | 76.9% |
| subdomain | 0 | 7 | 0 | n/a | 0.0% |
| **all** | 159 | 230 | 140 | 88.1% | 60.9% |

Pairs found: construct agreement 100.0% · fields recall 92.7%, precision 80.3% · states recall 100.0%
Grammar errors: extracted 0, reference 302 · gaps not yet labelled: 109
Names changed with the code's name kept beside: 0 (0 the reference knows) · markers attached to nothing: 0

## 3. Domain extraction — codegraph-insights-cli

Run: claude-sonnet-5-5, 67 turns, 17 min, $4.36 at list price · firewall: clean

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 | 0.0% | n/a |
| context | 4 | 4 | 4 | 100.0% | 100.0% |
| enum | 7 | 17 | 7 | 100.0% | 41.2% |
| event | 51 | 56 | 50 | 98.0% | 89.3% |
| interface | 0 | 21 | 0 | n/a | 0.0% |
| invariant | 7 | 16 | 1 | 14.3% | 6.3% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 58 | 47 | 97.9% | 81.0% |
| module | 5 | 6 | 1 | 20.0% | 16.7% |
| reaction | 0 | 1 | 0 | n/a | 0.0% |
| service | 1 | 6 | 1 | 100.0% | 16.7% |
| structure | 31 | 44 | 29 | 93.5% | 65.9% |
| subdomain | 0 | 8 | 0 | n/a | 0.0% |
| **all** | 159 | 241 | 144 | 90.6% | 59.8% |

Pairs found: construct agreement 84.2% · fields recall 92.1%, precision 80.3% · states recall 100.0%
Grammar errors: extracted 0, reference 302 · gaps not yet labelled: 124
Names changed with the code's name kept beside: 0 (0 the reference knows) · markers attached to nothing: 0

## 3. Domain extraction — skill-only

Run: claude-sonnet-5-5, 41 turns, 13 min, $3.18 at list price · firewall: clean

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 | 0.0% | n/a |
| context | 4 | 5 | 4 | 100.0% | 80.0% |
| enum | 7 | 13 | 7 | 100.0% | 53.8% |
| event | 51 | 56 | 50 | 98.0% | 89.3% |
| interface | 0 | 25 | 0 | n/a | 0.0% |
| invariant | 7 | 18 | 1 | 14.3% | 5.6% |
| machine | 4 | 5 | 4 | 100.0% | 80.0% |
| message | 48 | 57 | 47 | 97.9% | 82.5% |
| module | 5 | 5 | 0 | 0.0% | 0.0% |
| reaction | 0 | 1 | 0 | n/a | 0.0% |
| service | 1 | 9 | 1 | 100.0% | 11.1% |
| structure | 31 | 39 | 29 | 93.5% | 74.4% |
| subdomain | 0 | 6 | 0 | n/a | 0.0% |
| **all** | 159 | 239 | 143 | 89.9% | 59.8% |

Pairs found: construct agreement 100.0% · fields recall 91.6%, precision 80.0% · states recall 100.0%
Grammar errors: extracted 39, reference 302 · gaps not yet labelled: 112
Names changed with the code's name kept beside: 0 (0 the reference knows) · markers attached to nothing: 0

## 3. Domain extraction — skill-only-cli

Run: claude-sonnet-5-5, 46 turns, 12 min, $2.92 at list price · firewall: clean

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 | 0.0% | n/a |
| context | 4 | 5 | 4 | 100.0% | 80.0% |
| enum | 7 | 14 | 7 | 100.0% | 50.0% |
| event | 51 | 56 | 50 | 98.0% | 89.3% |
| interface | 0 | 22 | 0 | n/a | 0.0% |
| invariant | 7 | 23 | 1 | 14.3% | 4.3% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 71 | 47 | 97.9% | 66.2% |
| module | 5 | 5 | 0 | 0.0% | 0.0% |
| reaction | 0 | 1 | 0 | n/a | 0.0% |
| service | 1 | 5 | 0 | 0.0% | 0.0% |
| structure | 31 | 39 | 29 | 93.5% | 74.4% |
| subdomain | 0 | 8 | 0 | n/a | 0.0% |
| **all** | 159 | 253 | 142 | 89.3% | 56.1% |

Pairs found: construct agreement 100.0% · fields recall 76.2%, precision 66.7% · states recall 100.0%
Grammar errors: extracted 0, reference 302 · gaps not yet labelled: 128
Names changed with the code's name kept beside: 0 (0 the reference knows) · markers attached to nothing: 0
