# specy-eval

An evaluation environment for codegraph and the Specy tools (the skills, the metamodels, synthesis),
run against a real application whose domain model is known.

The question each run answers: starting from the code alone, how much of the application's domain
model do the tools recover, and can an application rebuilt from that model behave like the original?

## The subject is never touched

A subject is an existing repository. The harness reads it once, through `git archive`, at the commit
named in `subjects/<name>/subject.json`. It never writes to it, and no stage runs inside it.

```
subjects/<name>/
  subject.json        which repository and commit, what is withheld, the firewall, the layering rules
  subject.lock        written by the snapshot: commit, tree, checksum, the tools' commits
  adjudication.json   the gap ledger: aliases a person confirmed, and the label of each gap judged
  source/             the tracked files of the commit, read-only, defused, without the answer key
  reference/          the answer key (the reference .domain and the documents that restate it)
runs/<run-id>/
  1-codegraph/        model, reports, facts, the plan and estimate of `explain`, summary.json
  3-domain/<arm>/     one extraction: work/, transcript.jsonl, agent.json, leak-audit.json, out/, score/
  scorecard.json|md
harness/              the scripts below; plain Node 22, no dependency
```

`source/` has no `.git`, no untracked file (secrets, backups), no document restating the model, and a
Wrangler configuration with no environment and no id of a deployed database.

## Running it

```bash
node harness/snapshot.mjs trainings                       # stage 0: source/, reference/, subject.lock
node harness/stage1-codegraph.mjs trainings <run-id>      # stage 1: structure, no model call
node harness/agent-stage.mjs trainings <run-id> 3-domain/skill-only \
     --prompt harness/prompts/domain-extract.md           # stage 3: one extraction arm, headless
node harness/score-domain.mjs --reference subjects/trainings/reference/trainings.domain \
     --extracted runs/<run-id>/3-domain/skill-only/out \
     --ledger subjects/trainings/adjudication.json \
     --out runs/<run-id>/3-domain/skill-only/score         # recall, precision, gaps
node harness/scorecard.mjs trainings <run-id>             # the run on one page
```

A run id is free text; `YYYYMMDD-NN` sorts well.

## The firewall

A stage agent is a headless Claude Code (`claude -p`) started in its own working folder with the Specy
plugin loaded from the skills checkout and none of the user's configuration: no user hooks, no user
`CLAUDE.md`, no MCP server, no provider key in its environment, no web tool. It runs in permission mode
`auto`. `--env KEY=VALUE` puts one variable back after that filter: a tool's home (`CODEGRAPH_HOME`), or
a fake provider key when the question is whether a skill spends without asking (a call made anyway then
fails instead of costing). `agent.json` keeps the names given, never the values.

This host has no OS sandbox the harness can use (no bubblewrap, user namespaces refused), so the
firewall is checked rather than enforced: `leak-audit.mjs` reads the run's transcript for any tool call
naming a forbidden path, and for any tool result containing a canary, a sentence that exists only in
the withheld documents. **A run whose audit is not clean does not count.**

## Reading a domain score

`score-domain.mjs` compares two models as inventories of named elements, by construct family
(structure, message, event, enum, machine, …): recall is the share of the reference the extraction
found, precision the share of the extraction the reference knows. For the pairs found it adds whether
the construct agrees (an aggregate found as an entity is found, with a mismatch), and the overlap of
fields, enum members and states.

The inventory reads tokens and braces, not the grammar, because a reference written for an older
grammar must still be countable. Whether a model is well formed is a separate number: the error count
of `specy validate`, reported for both sides.

A gap is not yet a defect. Each one is a tool miss, a stale reference, a reference ahead of the code,
or a naming difference; `adjudication.json` records that judgement once, and the next run reuses it:

```json
{
  "aliases": { "NameInTheExtraction": "NameInTheReference" },
  "fieldAliases": { "command": { "fieldInTheExtraction": "fieldInTheReference" } },
  "gaps": { "missing:aggregate:Name": "reference-ahead-of-code", "extra:value:Name": "reference-stale" },
  "conventions": { "childlessAggregateIsEntity": true }
}
```

`conventions` holds the modelling rules decided for the subject. `childlessAggregateIsEntity` reads a
reference aggregate with no child entity as an entity; an extraction is judged as it is written.

### Names

The name compared is the code's. A model sometimes has to name a thing otherwise than the code does
(a reserved word, a rule of the validator); the extraction skill then keeps the code's name beside the
model's, at the end of the declaration line:

```
mandatory : boolean  // source-name: required
```

The scorer matches `required`, and counts the rename apart (`renames` in `score.json`: how many were
declared, how many are names the reference knows, how many markers sit on a line that declares
nothing). A rename without a marker stays a miss and an extra. `field-gaps.json` lists, for each pair
found, the field and enum-value names only one side has: read it before trusting a field percentage.

A run made after a change to a tool keeps the change with it: `runs/<run-id>/run.json` says what
changed and which earlier run it reuses, `tool-changes/` holds the patch, and each arm's `agent.json`
carries the hash of the skills as the agent got them (`pluginSha256`).

## Host rules

The host is shared. Anything that starts a Workers runtime (the subject's test suite, `wrangler dev`)
runs one at a time; a full run of the subject's suite goes through its own `npm test`, which takes the
host-wide lock. The stages above start no runtime.
