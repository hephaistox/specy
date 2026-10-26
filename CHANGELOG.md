# Changelog

## 0.2.0 — 2026-10-26 · M1, harden and package

### Added
- `synthy starter <domain>` writes a feasible first scenario derived from the model
  (one population per entity, children per parent, six-month horizon).
- `--json` on `check`, `generate` and `verify`: one JSON document on stdout, logs on stderr.
- `generate --dry-run` (check with the plan, writes nothing) and `--format csv|json`
  (`<Table>.json` rows instead of CSV; `verify` reads either, the manifest records the format).
- Stable exit codes: 0 done, 1 the declarations cannot all hold (conflict, infeasible
  generation, failed certificate), 2 usage or input problem, 3 unexpected error.
- Parser pin: the domain JSON must come from `specy-domain` 1.1.0 or newer, which stamps
  `parser: { name, version }` on its output. Older or unknown output is refused (SYN-E021).
- Reference cycles through an optional reference (`Loan.schedule 0..1` while `Schedule.loanId`
  points back) are broken by deferring the optional side; the column is filled once both
  tables exist, from the inverse reference when one exists (SYN-W008). Cycles made only of
  mandatory references are still refused (SYN-E016).
- A machine's states match an enum field by name or by case (`Submitted` for `submitted`),
  and the column stores the enum literal. A machine with no covering enum field gets a
  synthetic `_state` column in every case, not only under a `mix` (SYN-W006).
- SYN-W009 when the scenario declares no population (a model of value types and enums only).
- Property tests for the apportionment core with fast-check; an examples test that runs
  check, generate and certify on all eleven specy-skill example domains; a CLI test;
  `scripts/bench.mjs`; `scripts/sync-fixtures.mjs`; GitHub Actions CI.

### Changed
- Performance: memoised type and constraint lookups, cached expression parsing, cheaper
  uuid formatting and log materialisation. 100 000 orders with lines, payments and logs
  (1.76 M rows) generate in about 5.6 s on an M-series laptop, down from 8.4 s.
- The scenario loader accepts an empty `populations` list; `check` warns instead.

### Fixed
- Question building crashed (`Cannot read properties of undefined (reading 'replace')`) on
  any machine whose state field could not be matched to an enum field.

## 0.1.0 — 2026-10-23 · M0 vertical slice, 2026-10-24 · M3 browser

- TypeScript engine, JSON scenario, DuckDB-wasm verification, CLI `check` / `generate` / `verify`.
- Exact curves in integer units, shares, mixes, rates, roll-ups, derived equalities,
  product invariants, state-machine walks with ordered timestamps, anchored randomness.
- Browser bundle (`window.Synthy`), `createBrowserEngine`, zip of the output folder,
  starter scenario, 50 000-row cap (SYN-E020); the Specy app's **Synthetic data** tab.
