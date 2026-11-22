# Scorecard 20261116-02 — trainings @ e46db24

Tools: codegraph 4e3aa82+dirty · metamodels f98791d+dirty · skills 9b050f6+dirty · synthesis c746438+dirty · node v22.22.2 · claude 2.1.325 (Claude Code)

## 1. Structure (codegraph, no model call)

Model conforms: yes · module cycles: 2 · type cycles: 0

| layering rule | dependencies checked | violations |
|---|---:|---:|
| domain imports only domain | 330 | 0 |
| application never imports infra | 2468 | 5 |
| infra never imports web, api or handlers | 199 | 0 |

## 3. Domain extraction — codegraph-insights-cli

Run: claude-sonnet-5-5, 65 turns, 14 min, $3.84 at list price, skills 09e6d61f1ab6 · firewall: clean

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 | 0.0% | n/a |
| context | 4 | 5 | 4 | 100.0% | 80.0% |
| enum | 7 | 15 | 7 | 100.0% | 46.7% |
| event | 51 | 55 | 49 | 96.1% | 89.1% |
| interface | 0 | 22 | 0 | n/a | 0.0% |
| invariant | 7 | 22 | 1 | 14.3% | 4.5% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 55 | 45 | 93.8% | 81.8% |
| module | 5 | 5 | 0 | 0.0% | 0.0% |
| reaction | 0 | 1 | 0 | n/a | 0.0% |
| service | 1 | 4 | 0 | 0.0% | 0.0% |
| structure | 31 | 41 | 29 | 93.5% | 70.7% |
| subdomain | 0 | 8 | 0 | n/a | 0.0% |
| **all** | 159 | 237 | 139 | 87.4% | 58.6% |

Pairs found: construct agreement 100.0% · fields recall 92.9%, precision 80.5% · states recall 100.0%
Grammar errors: extracted 0, reference 302 · gaps not yet labelled: 118
Names changed with the code's name kept beside: 0 (0 the reference knows) · markers attached to nothing: 0
