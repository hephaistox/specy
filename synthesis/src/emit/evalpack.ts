/**
 * An evalpack: the certified data as a text-to-SQL test. Each hard question
 * that has a plain-language form (`ask`) and verified becomes an item: the
 * question for the agent (questions.jsonl), the gold SQL and answer for the
 * scorer (gold.jsonl, kept apart so an agent shown the folder's questions does
 * not see them), the schema the agent reads (schema.sql), and run.py, which
 * scores an agent's SQL with DuckDB alone.
 */
import type { Fact } from '../engine/facts.js';
import type { Manifest, ManifestColumn } from './dataset.js';
import { quoteIdent, sqlType } from './dataset.js';

/** aggregate: an answer read from the data (counts, sums). integrity: how many rows break a rule (0 in certified data). */
export type EvalCategory = 'aggregate' | 'integrity';

const AGGREGATES = new Set<Fact['kind']>(['row_count', 'category_count', 'category_count_period', 'curve_total', 'curve_period']);

export const evalCategory = (kind: Fact['kind']): EvalCategory => (AGGREGATES.has(kind) ? 'aggregate' : 'integrity');

export interface EvalItem {
    id: string;
    question: string;
    category: EvalCategory;
}

export interface GoldItem {
    id: string;
    sql: string;
    answer: number | string | boolean;
    /** How far a numeric answer may stray (half a unit of the last decimal of a sum); exact otherwise. */
    within?: number;
    kind: Fact['kind'];
    source: string;
}

function columnComment(c: ManifestColumn): string {
    const notes: string[] = [];
    if (c.role === 'identity') notes.push('identity');
    if (c.role === 'fk' && c.target) notes.push(`references ${c.target}`);
    if (c.role === 'state') notes.push('lifecycle state');
    if (c.path && c.path.length > 1) notes.push(`${c.path.join('.')}`);
    if (c.values?.length) notes.push(`one of ${c.values.map(v => `'${v}'`).join(', ')}`);
    return notes.length ? ` -- ${notes.join('; ')}` : '';
}

/**
 * The DDL an agent is shown: types as DuckDB loads them, with what the model
 * says of each column. No row counts: they would answer the counting questions.
 */
export function evalpackSchema(tables: Manifest['tables']): string {
    const parts = ['-- The tables of this evalpack, as load.sql creates them in DuckDB.', ''];
    for (const t of tables) {
        const cols = t.columns.map((c, i) => `    ${quoteIdent(c.name)} ${sqlType(c.type)}${c.nullable === false ? ' NOT NULL' : ''}${i < t.columns.length - 1 ? ',' : ''}${columnComment(c)}`);
        parts.push(...(t.entity && t.entity !== t.name ? [`-- rows of ${t.entity}`] : []), `CREATE TABLE ${quoteIdent(t.name)} (`, ...cols, ');', '');
    }
    return parts.join('\n');
}

export function evalpackReadme(m: { scenario?: string; seed: string; version: string; tables: Manifest['tables']; items: number; byCategory: Record<EvalCategory, number> }): string {
    return [
        '# synthy evalpack',
        '',
        `Text-to-SQL questions with gold answers, from data synthy generated and certified${m.scenario ? ` (scenario ${m.scenario}` : ' ('}seed ${m.seed}, specy-synthy ${m.version}).`,
        `${m.items} questions: ${m.byCategory.aggregate} aggregate (counts and sums read from the data), ${m.byCategory.integrity} integrity (how many rows break a rule of the model; 0 here, since the data is certified).`,
        'Every gold answer was re-computed with DuckDB when the pack was written; questions whose answer did not verify are left out.',
        '',
        '| File | For | Holds |',
        '|---|---|---|',
        '| `questions.jsonl` | the agent | `id`, `question`, `category` |',
        '| `schema.sql` | the agent | the tables, their types, and what the model says of each column |',
        '| `gold.jsonl` | the scorer | `id`, `sql`, `answer`, `within` (numeric tolerance), `kind`, `source` |',
        '| `*.csv`, `load.sql` | both | the data, loaded into DuckDB with its exact types |',
        '| `run.py` | the scorer | runs an agent\'s SQL and compares its first value with the gold answer |',
        '',
        '## Scoring an agent',
        '',
        '```sh',
        'pip install duckdb',
        'python run.py --gold                          # the harness checks itself: every gold SQL scores',
        'python run.py --predictions answers.jsonl     # one {"id": ..., "sql": ...} per line',
        'python run.py --agent "my-agent --model x"    # asks the command each question (JSON on stdin), reads SQL on stdout',
        '```',
        '',
        'An answer is correct when the first column of the first row of its result equals the gold answer:',
        'numbers within `within` (or 1e-9), anything else as text. run.py turns off DuckDB\'s file access before it runs',
        'an agent\'s SQL; still, run SQL you did not write in a sandbox.',
        '',
        '| Table | Rows |',
        '|---|---|',
        ...m.tables.map(t => `| ${t.name} | ${t.rows} |`),
        '',
    ].join('\n');
}

export const RUN_PY = String.raw`#!/usr/bin/env python3
"""Score a text-to-SQL agent on a synthy evalpack, with DuckDB alone.

    pip install duckdb
    python run.py --gold                          the harness checks itself
    python run.py --predictions answers.jsonl     one {"id": ..., "sql": ...} per line
    python run.py --agent "COMMAND"               COMMAND reads {"id", "question", "schema"} as JSON
                                                  on stdin and prints one SQL query on stdout
    options: --json (results on stdout), --save FILE (the agent's SQL, as --predictions reads it),
             --only aggregate|integrity

Exit 0 when every question scored, 1 otherwise, 2 when the pack cannot be read.
"""
import json
import math
import os
import shlex
import subprocess
import sys

TYPES = {"string": "VARCHAR", "uuid": "VARCHAR", "json": "VARCHAR", "int": "BIGINT",
         "decimal": "DOUBLE", "boolean": "BOOLEAN", "date": "DATE", "datetime": "TIMESTAMP"}
HERE = os.path.dirname(os.path.abspath(__file__))


def literal(s):
    return "'" + str(s).replace("'", "''") + "'"


def ident(s):
    return '"' + str(s).replace('"', '""') + '"'


def jsonl(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def connect():
    import duckdb
    with open(os.path.join(HERE, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    con = duckdb.connect(":memory:")
    for t in manifest["tables"]:
        cols = "{" + ", ".join(literal(c["name"]) + ": " + literal(TYPES[c["type"]]) for c in t["columns"]) + "}"
        con.execute("CREATE TABLE " + ident(t["name"]) + " AS SELECT * FROM read_csv("
                    + literal(os.path.join(HERE, t["name"] + ".csv")) + ", header = true, columns = " + cols
                    + ", nullstr = '', timestampformat = '%Y-%m-%d %H:%M:%S')")
    # the agent's SQL reads these tables and nothing else
    con.execute("SET enable_external_access = false")
    con.execute("SET lock_configuration = true")
    return con, "duckdb " + duckdb.__version__


def as_text(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return "null" if v is None else str(v)


def correct(observed, gold):
    answer = gold["answer"]
    if isinstance(answer, bool):
        return as_text(observed) == as_text(answer)
    if isinstance(answer, (int, float)):
        try:
            x = float(observed)
        except (TypeError, ValueError):
            return False
        return not math.isnan(x) and abs(x - answer) <= max(gold.get("within") or 0, 1e-9)
    return as_text(observed) == answer


def ask_agent(command, item, schema):
    payload = json.dumps({"id": item["id"], "question": item["question"], "schema": schema})
    r = subprocess.run(shlex.split(command), input=payload, capture_output=True, text=True, timeout=600)
    if r.returncode != 0:
        raise RuntimeError("the agent exited " + str(r.returncode) + ": " + r.stderr.strip()[:300])
    sql = r.stdout.strip()
    if sql.startswith("` + '```' + String.raw`"):  # a fenced answer: keep what is inside
        sql = "\n".join(l for l in sql.splitlines() if not l.startswith("` + '```' + String.raw`"))
    return sql


def main(argv):
    args = list(argv)
    flag = lambda name: name in args and (args.remove(name) or True)
    def value(name):
        if name not in args:
            return None
        i = args.index(name)
        if i + 1 >= len(args):
            raise SystemExit(name + " needs a value")
        v = args[i + 1]
        del args[i:i + 2]
        return v
    as_json, gold_only = flag("--json"), flag("--gold")
    predictions, command, save, only = value("--predictions"), value("--agent"), value("--save"), value("--only")
    if args or sum(1 for x in (gold_only, predictions, command) if x) != 1:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        items = jsonl("questions.jsonl")
        gold = {g["id"]: g for g in jsonl("gold.jsonl")}
        with open(os.path.join(HERE, "schema.sql"), encoding="utf-8") as f:
            schema = f.read()
        con, engine = connect()
    except ImportError:
        print("run.py needs DuckDB for Python: pip install duckdb", file=sys.stderr)
        return 2
    except (OSError, ValueError, KeyError) as e:
        print("cannot read the evalpack: " + str(e), file=sys.stderr)
        return 2
    if only:
        items = [i for i in items if i["category"] == only]
    given = {}
    if predictions:
        with open(predictions, encoding="utf-8") as f:
            given = {p["id"]: p["sql"] for p in (json.loads(l) for l in f if l.strip())}

    results = []
    for item in items:
        r = {"id": item["id"], "category": item["category"], "question": item["question"]}
        try:
            sql = gold[item["id"]]["sql"] if gold_only else given.get(item["id"]) if predictions else ask_agent(command, item, schema)
            r["sql"] = sql
            if not sql:
                raise RuntimeError("no SQL for this question")
            row = con.execute(sql).fetchone()
            r["observed"] = row[0] if row else None
            r["correct"] = correct(r["observed"], gold[item["id"]])
        except Exception as e:  # SQL that fails to run scores as wrong, with why
            r["correct"] = False
            r["error"] = str(e).splitlines()[0] if str(e) else type(e).__name__
        r["expected"] = gold[item["id"]]["answer"]
        results.append(r)

    if save:
        with open(save, "w", encoding="utf-8") as f:
            for r in results:
                f.write(json.dumps({"id": r["id"], "sql": r.get("sql")}) + "\n")
    summary = {}
    for cat in ("aggregate", "integrity"):
        of = [r for r in results if r["category"] == cat]
        summary[cat] = {"total": len(of), "correct": sum(1 for r in of if r["correct"])}
    total = len(results)
    right = sum(1 for r in results if r["correct"])
    if as_json:
        print(json.dumps({"engine": engine, "total": total, "correct": right, "summary": summary, "results": results}, indent=2, default=str))
    for r in results:
        if not r["correct"]:
            print("  wrong " + r["id"] + " [" + r["category"] + "] " + r["question"], file=sys.stderr)
            print("        expected " + json.dumps(r["expected"]) + ", got " + json.dumps(r.get("observed"), default=str)
                  + (" (" + r["error"] + ")" if r.get("error") else ""), file=sys.stderr)
    parts = [cat + " " + str(s["correct"]) + "/" + str(s["total"]) for cat, s in summary.items() if s["total"]]
    print("evalpack: " + str(right) + "/" + str(total) + " correct (" + ", ".join(parts) + ") with " + engine, file=sys.stderr)
    return 0 if right == total else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
`;
