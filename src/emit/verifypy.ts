/**
 * `verify.py`, written into every output folder: an auditor re-verifies the
 * certificate with Python and the duckdb package alone, no synthy, no Node.
 * It reads manifest.json, questions.json and certificate.json, checks every
 * file against the SHA-256 the certificate recorded, loads the tables with the
 * types the manifest gives, asks each question and compares the answer with
 * the declared one by the certificate's rule. It shares no code with synthy.
 *
 * Kept as text here so the browser's zip carries it too; test/verifypy.test.ts
 * runs it whenever a Python with duckdb is at hand (CI installs one).
 */
export const VERIFY_PY = String.raw`#!/usr/bin/env python3
"""Re-verify a synthy certificate with DuckDB alone.

    pip install duckdb
    python verify.py [FOLDER] [--json] [--ignore-digests]

FOLDER is the output folder (default: the one this script is in). Each table
file must match the SHA-256 recorded in certificate.json, and every hard
question must give its expected answer. Exit 0 when both hold, 1 when either
fails, 2 when the folder cannot be read.

Written by specy-synthy; output format 1 (https://specy.ai/schemas/synthy-manifest/1.json).
"""
import hashlib
import json
import math
import os
import sys

TYPES = {"string": "VARCHAR", "uuid": "VARCHAR", "json": "VARCHAR", "int": "BIGINT",
         "decimal": "DOUBLE", "boolean": "BOOLEAN", "date": "DATE", "datetime": "TIMESTAMP"}


class Unreadable(Exception):
    pass


def literal(s):
    return "'" + str(s).replace("'", "''") + "'"


def ident(s):
    return '"' + str(s).replace('"', '""') + '"'


def read_json(folder, name, required=True):
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        if required:
            raise Unreadable(name + " not found in " + folder)
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def check_digests(folder, recorded):
    """[(file, problem)] for every recorded file that is missing or changed."""
    problems = []
    for name in sorted(recorded):
        path = os.path.join(folder, name)
        if not os.path.exists(path):
            problems.append((name, "missing"))
        elif sha256_of(path) != recorded[name]:
            problems.append((name, "changed since it was certified"))
    return problems


def load_tables(con, folder, manifest):
    fmt = manifest.get("format") or "csv"
    for t in manifest["tables"]:
        name = t["name"]
        path = os.path.join(folder, name + "." + fmt)
        cols = "{" + ", ".join(literal(c["name"]) + ": " + literal(TYPES[c["type"]]) for c in t["columns"]) + "}"
        if fmt == "csv":
            source = ("read_csv(" + literal(path) + ", header = true, columns = " + cols
                      + ", nullstr = '', timestampformat = '%Y-%m-%d %H:%M:%S')")
        elif fmt == "json":
            source = ("read_json(" + literal(path) + ", format = 'array', columns = " + cols
                      + ", dateformat = '%Y-%m-%d', timestampformat = '%Y-%m-%d %H:%M:%S')")
        elif fmt == "parquet":
            source = "read_parquet(" + literal(path) + ")"
        else:
            raise Unreadable("tables stored as " + str(fmt) + " are not known to this script")
        con.execute("CREATE TABLE " + ident(name) + " AS SELECT * FROM " + source)


def allowed_deviation(q):
    tol = q.get("tolerance")
    e = q["expected"]
    if not tol or isinstance(e, bool) or not isinstance(e, (int, float)):
        return 1e-9
    return max(1e-9, tol.get("absolute") or 0, (tol.get("relative") or 0) * abs(e))


def as_text(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return "null" if v is None else str(v)


def same(observed, expected, allowed):
    """The certificate's rule: numbers within the allowed deviation (1e-9 unless a tolerance says more), the rest as text."""
    if isinstance(expected, bool):
        return as_text(observed) == as_text(expected)
    if isinstance(expected, (int, float)):
        try:
            x = float(observed) if observed is not None else math.nan
        except (TypeError, ValueError):
            x = math.nan
        if allowed > 1e-9:
            return abs(x - expected) <= allowed
        return abs(x - expected) < 1e-9 or x == expected
    return as_text(observed) == expected


def verify(folder, ignore_digests=False):
    import duckdb

    manifest = read_json(folder, "manifest.json")
    if manifest.get("tool") != "specy-synthy":
        raise Unreadable("manifest.json was not written by specy-synthy")
    schema = manifest.get("$schema", "")
    if schema and not schema.rstrip("/").endswith("/1.json"):
        raise Unreadable("manifest.json is format " + schema + "; this script reads format 1")
    questions = read_json(folder, "questions.json")
    if isinstance(questions, dict):
        questions = questions.get("questions", [])
    certificate = read_json(folder, "certificate.json", required=False) or {}
    recorded = certificate.get("files") or {}
    digests = check_digests(folder, recorded)

    con = duckdb.connect(":memory:")
    load_tables(con, folder, manifest)
    # the questions read these tables and nothing else, whoever edited questions.json
    con.execute("SET enable_external_access = false")
    con.execute("SET lock_configuration = true")
    results = []
    for q in questions:
        r = {"id": q["id"], "tier": q["tier"], "description": q["description"], "expected": q["expected"]}
        try:
            row = con.execute(q["sql"]).fetchone()
            observed = row[0] if row else None
            r["observed"] = observed
            r["passed"] = same(observed, q["expected"], allowed_deviation(q))
        except Exception as e:  # a question the engine refuses fails, and says why
            r["observed"] = None
            r["passed"] = False
            r["error"] = str(e).splitlines()[0]
        results.append(r)

    summary = {}
    for tier in ("hard", "advisory", "plausibility"):
        of_tier = [r for r in results if r["tier"] == tier]
        summary[tier] = {"total": len(of_tier), "passed": sum(1 for r in of_tier if r["passed"])}
    answers_hold = summary["hard"]["passed"] == summary["hard"]["total"]
    files_hold = not digests or ignore_digests
    return {
        "ok": answers_hold and files_hold,
        "engine": "duckdb " + duckdb.__version__ + " (python " + sys.version.split()[0] + ")",
        "folder": os.path.abspath(folder),
        "files": {"recorded": len(recorded), "problems": [{"file": f, "problem": p} for f, p in digests]},
        "summary": summary,
        "certificateSaid": certificate.get("passed"),
        "results": results,
    }


def report(v):
    out = sys.stderr
    print("synthy certificate re-verified with " + v["engine"], file=out)
    files = v["files"]
    if files["recorded"]:
        bad = len(files["problems"])
        print("  files: " + str(files["recorded"] - bad) + " of " + str(files["recorded"]) + " match the certificate's SHA-256", file=out)
        for p in files["problems"]:
            print("  CHANGED " + p["file"] + ": " + p["problem"], file=out)
    else:
        print("  files: no digests recorded (certificate.json missing, or written before synthy 0.9)", file=out)
    s = v["summary"]
    print("  " + " · ".join(t + " " + str(s[t]["passed"]) + "/" + str(s[t]["total"]) for t in ("hard", "advisory", "plausibility")), file=out)
    for r in v["results"]:
        if not r["passed"]:
            label = "FAIL" if r["tier"] == "hard" else "note"
            print("  " + label + " " + r["id"] + " [" + r["tier"] + "] " + r["description"], file=out)
            print("       expected " + json.dumps(r["expected"]) + ", observed " + json.dumps(r["observed"], default=str)
                  + (" (" + r["error"] + ")" if r.get("error") else ""), file=out)
    print("PASSED" if v["ok"] else "FAILED", file=out)


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    flags = set(a for a in argv if a.startswith("--"))
    unknown = flags - {"--json", "--ignore-digests", "--help"}
    if "--help" in flags or unknown or len(args) > 1:
        print(__doc__.strip(), file=sys.stderr)
        return 0 if "--help" in flags and not unknown else 2
    folder = args[0] if args else os.path.dirname(os.path.abspath(__file__))
    try:
        v = verify(folder, ignore_digests="--ignore-digests" in flags)
    except ImportError:
        print("verify.py needs DuckDB for Python: pip install duckdb", file=sys.stderr)
        return 2
    except (Unreadable, OSError, ValueError, KeyError) as e:
        print("cannot verify " + folder + ": " + str(e), file=sys.stderr)
        return 2
    if "--json" in flags:
        print(json.dumps(v, indent=2, default=str))
    report(v)
    return 0 if v["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
`;
