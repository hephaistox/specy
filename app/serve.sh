#!/usr/bin/env bash
# Serve the Specy Domain Navigator prototype.
# Every response carries `Cache-Control: no-cache`: the browser revalidates
# each file on every load (a cheap 304 when unchanged), so an edited script,
# model or vendor bundle is never mixed with a stale cached copy.
#
# The two small APIs the app boots from (see app.js) are served here too:
#   GET /api/models              → { tenant, files: [{ org, name, kind, size, uploadedAt }] }
#   GET /api/models/local/<name> → the file (text/plain)
#   GET /api/models/local/<dir>/<file> → a file a .synth scenario reads (word lists, grammars, givens:
#                                    .txt .json .csv .yaml .yml .jsonl), relative to this folder, in a
#                                    visible sub-folder (trainings.vocab/program-titles.txt); read-only
#   GET /api/me                  → a local developer, no sign-out
#   GET /api/stubs/<stem>        → { stem, files: [{ name, path, size, sha256 }] }: the stubs written for
#                                    <stem>.domain (OPERATION_SEMANTICS.md §11), <stem>.stubs/*.ts of this folder;
#                                    each file itself is served at its path; read-only
# listing every .domain / .sysreq / .arch / .synth of this folder under the one local
# organization "local" — the same contract the hosted Worker (hosting/) serves
# from the files published for a tenant.
# Generations (instances of a model, GENERATION-METAMODEL.md):
#   GET /api/generations         → { tenant, generations: [{ name, title, kind, model: { id, file, digest, sha256 },
#                                    size, path, createdAt, etag }] }, every *.generation.json of this folder and
#                                    of its sub-folders one level down (hidden folders and node_modules skipped)
#   GET /api/generations/<path>  → that file (application/json) with its ETag (the SHA-256 of its bytes, quoted);
#                                    only a path the listing names
#   PUT /api/generations/<stem>.generations/<name>.generation.json → writes it, and nothing else:
#       - from this machine only (a loopback address);
#       - <stem>.domain is a model of this folder; <stem>.generations is created when missing, directly here,
#         and is refused when it is a symlink or not a folder; the file, when it exists, is a plain file;
#       - the body (Content-Length required, MAX_GENERATION_BYTES at most) is a JSON object whose `name` is
#         <name> and whose `synthetic` is true;
#       - written to a temporary file in the same folder, then renamed over the target (atomic);
#       - `If-None-Match: *` writes only a new file: 412 when it exists (the page asks before overwriting);
#         `If-Match: <etag>` overwrites only the file as it was read: 412 when it changed since, or is gone.
#       → 201 (created) or 200 (replaced) with { ok, created, entry } and the new ETag; 4xx with
#         { ok: false, error, reason } otherwise (reason "exists" | "changed" for a 412).
cd "$(dirname "$0")"
PORT="${1:-8347}"
echo "Specy Domain Navigator → http://0.0.0.0:${PORT}"
exec python3 - "$PORT" <<'PY'
import datetime
import hashlib
import http.server
import ipaddress
import json
import os
import re
import sys
import tempfile
import threading
import urllib.parse

ORG = "local"
TENANT = {"id": ORG, "name": "Local files"}
ME = {"user": {"name": "Local developer", "email": "dev@example.com", "role": "admin"}, "tenant": TENANT, "logoutUrl": None}
MODEL_NAME = re.compile(r"^[A-Za-z0-9._-]+\.(domain|arch|sysreq|synth)$")
# what a scenario reads beside it: one or more visible folders, then a file of a data extension
SCENARIO_INPUT = re.compile(r"^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)+[A-Za-z0-9_-][A-Za-z0-9._-]*\.(txt|json|csv|ya?ml|jsonl)$")


STUB_NAME = re.compile(r"^[A-Za-z0-9._-]+\.ts$")
STEM_NAME = re.compile(r"^[A-Za-z0-9._-]+$")


def list_stubs(stem):
    # the stubs written for a model of this folder: <stem>.stubs/*.ts next to <stem>.domain
    folder = stem + ".stubs"
    if not STEM_NAME.match(stem) or not is_model(stem + ".domain") or not os.path.isdir(folder):
        return []
    out = []
    for name in sorted(os.listdir(folder)):
        p = os.path.join(folder, name)
        if STUB_NAME.match(name) and os.path.isfile(p):
            with open(p, "rb") as f:
                data = f.read()
            out.append({"name": name, "path": folder + "/" + name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    return out


def is_model(name):
    # Cloud-sync conflict copies (`x_<device>_<date>_Conflict.domain`) are
    # leftovers next to the real file, not a model to load twice.
    return bool(MODEL_NAME.match(name)) and "_Conflict." not in name and os.path.isfile(name)


def is_scenario_input(path):
    return bool(SCENARIO_INPUT.match(path)) and ".." not in path.split("/") and os.path.isfile(path)


def list_models():
    files = []
    for name in sorted(os.listdir(".")):
        if not is_model(name):
            continue
        st = os.stat(name)
        files.append({
            "org": ORG,
            "name": name,
            "kind": MODEL_NAME.match(name).group(1),
            "size": st.st_size,
            "uploadedAt": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat(),
        })
    return files


GENERATION_SUFFIX = ".generation.json"
_generation_entries = {}   # path → ((mtime, size), entry): a file is read again only when it changes


def etag_of(data):
    return '"' + hashlib.sha256(data).hexdigest() + '"'


def generation_entry(path):
    st = os.stat(path)
    stamp = (st.st_mtime_ns, st.st_size)
    hit = _generation_entries.get(path)
    if hit and hit[0] == stamp:
        return hit[1]
    try:
        with open(path, "rb") as f:
            data = f.read()
        doc = json.loads(data.decode("utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    if not isinstance(doc, dict):
        return None
    model = doc.get("model") if isinstance(doc.get("model"), dict) else {}
    entry = {
        "name": doc.get("name") or os.path.basename(path)[: -len(GENERATION_SUFFIX)],
        "title": doc.get("title"),
        "kind": doc.get("kind"),
        "model": {k: model[k] for k in ("id", "file", "digest", "sha256") if k in model},
        "size": st.st_size,
        "path": path,
        "createdAt": doc.get("createdAt"),
        "etag": etag_of(data),
    }
    _generation_entries[path] = (stamp, entry)
    return entry


def list_generations():
    paths = []
    for name in sorted(os.listdir(".")):
        if name.startswith("."):
            continue
        if name.endswith(GENERATION_SUFFIX) and os.path.isfile(name):
            paths.append(name)
        elif os.path.isdir(name) and name != "node_modules":
            try:
                subs = sorted(os.listdir(name))
            except OSError:
                continue
            for sub in subs:
                p = name + "/" + sub
                if sub.endswith(GENERATION_SUFFIX) and not sub.startswith(".") and os.path.isfile(p):
                    paths.append(p)
    return [e for e in (generation_entry(p) for p in paths) if e]


MAX_GENERATION_BYTES = 20 * 1024 * 1024
GENERATION_NAME = r"[A-Za-z0-9][A-Za-z0-9._-]*"
WRITABLE_GENERATION = re.compile(r"^([A-Za-z0-9._-]+)\.generations/(" + GENERATION_NAME + r")\.generation\.json$")


class Refused(Exception):
    def __init__(self, status, message, reason=None):
        super().__init__(message)
        self.status = status
        self.reason = reason


_writing = threading.Lock()   # one write at a time: the If-Match test and the rename are one step


def write_generation(path, body, create_only, if_match=None):
    """Writes one generation file of the only shape this server writes; raises Refused otherwise."""
    with _writing:
        return _write_generation(path, body, create_only, if_match)


def _write_generation(path, body, create_only, if_match):
    m = WRITABLE_GENERATION.match(path)
    if not m or ".." in path.split("/"):
        raise Refused(403, "only <model>.generations/<name>.generation.json can be written")
    stem, name = m.group(1), m.group(2)
    if not is_model(stem + ".domain"):
        raise Refused(403, f"no model {stem}.domain in this folder")
    try:
        doc = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:
        raise Refused(400, f"the body is not JSON: {e}")
    if not isinstance(doc, dict):
        raise Refused(400, "a generation is a JSON object")
    if doc.get("name") != name:
        raise Refused(400, f"its name must be the file's stem, {name}")
    if doc.get("synthetic") is not True:
        raise Refused(400, "a generation is synthetic: \"synthetic\": true")
    folder = stem + ".generations"
    if os.path.islink(folder) or (os.path.exists(folder) and not os.path.isdir(folder)):
        raise Refused(403, f"{folder} is not a plain folder")
    target = folder + "/" + name + GENERATION_SUFFIX
    if os.path.islink(target) or (os.path.exists(target) and not os.path.isfile(target)):
        raise Refused(403, f"{target} is not a plain file")
    existed = os.path.exists(target)
    if existed and create_only:
        raise Refused(412, f"{target} exists", "exists")
    if if_match is not None:
        if not existed:
            raise Refused(412, f"{target} is gone since it was read", "changed")
        with open(target, "rb") as f:
            if etag_of(f.read()) != if_match:
                raise Refused(412, f"{target} changed since it was read", "changed")
    if not os.path.isdir(folder):
        os.mkdir(folder)
    fd, tmp = tempfile.mkstemp(dir=folder, prefix="." + name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(body)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, target)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    return not existed, generation_entry(target)


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def guess_type(self, path):
        if path.endswith((".domain", ".arch", ".sysreq", ".synth", ".txt")):
            return "text/plain; charset=utf-8"
        return super().guess_type(path)

    def send_json(self, obj, status=200, etag=None):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if etag:
            self.send_header("ETag", etag)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/models":
            return self.send_json({"tenant": TENANT, "files": list_models()})
        if path == "/api/me":
            return self.send_json(ME)
        if path.startswith("/api/stubs/"):
            stem = urllib.parse.unquote(path[len("/api/stubs/"):])
            return self.send_json({"stem": stem, "files": list_stubs(stem)})
        if path == "/api/generations":
            return self.send_json({"tenant": TENANT, "generations": list_generations()})
        if path.startswith("/api/generations/"):
            name = urllib.parse.unquote(path[len("/api/generations/"):])
            if name not in {e["path"] for e in list_generations()}:
                self.send_error(404)
                return
            with open(name, "rb") as f:   # the bytes and their ETag, read once
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("ETag", etag_of(data))
            self.end_headers()
            self.wfile.write(data)
            return
        m = re.match(r"^/api/models/([^/]+)/(.+)$", path)
        if m:
            name = urllib.parse.unquote(m.group(2))
            if m.group(1) != ORG or not (is_model(name) if "/" not in name else is_scenario_input(name)):
                self.send_error(404)
                return
            self.path = "/" + urllib.parse.quote(name)
        super().do_GET()

    def do_PUT(self):
        path = urllib.parse.urlsplit(self.path).path
        if not path.startswith("/api/generations/"):
            return self.send_json({"ok": False, "error": "nothing to write here"}, 405)
        try:
            if not ipaddress.ip_address(self.client_address[0].split("%")[0]).is_loopback:
                raise Refused(403, "generations are written from this machine only")
            length = self.headers.get("Content-Length")
            if length is None or not length.isdigit():
                raise Refused(411, "Content-Length is required")
            if int(length) > MAX_GENERATION_BYTES:
                # read and dropped, within a bound, so that the client hears the answer rather than a reset
                left = int(length) if int(length) <= 4 * MAX_GENERATION_BYTES else 0
                while left > 0:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        break
                    left -= len(chunk)
                raise Refused(413, f"a generation is {MAX_GENERATION_BYTES // (1024 * 1024)} MB at most")
            body = self.rfile.read(int(length))
            if_match = self.headers.get("If-Match")
            created, entry = write_generation(urllib.parse.unquote(path[len("/api/generations/"):]), body,
                                              self.headers.get("If-None-Match", "").strip() == "*",
                                              if_match.strip() if if_match else None)
        except Refused as e:
            self.close_connection = True   # an unread body never reaches the next request
            return self.send_json({"ok": False, "error": str(e), "reason": e.reason}, e.status)
        except OSError as e:
            return self.send_json({"ok": False, "error": f"could not write: {e.strerror}"}, 500)
        return self.send_json({"ok": True, "created": created, "entry": entry}, 201 if created else 200, entry and entry.get("etag"))


http.server.ThreadingHTTPServer(("0.0.0.0", int(sys.argv[1])), Handler).serve_forever()
PY
