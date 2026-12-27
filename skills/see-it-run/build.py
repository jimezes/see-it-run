#!/usr/bin/env python3
"""Check a circuit against the real function and render the self-contained page.

usage: build.py DATA.json CIRCUIT.js -o OUT.html [--project ROOT] [--python PY] [--adapters FILE]
                [--random 200] [--unchecked "why the real function cannot be run"] [--open]

All code runs inside sandbox.py: no connections, no file changes, no keys. The build stops if that is not possible, or if the circuit and the real function disagree on any example or random input.
"""
import argparse, json, shutil, subprocess, sys, tempfile, webbrowser
from pathlib import Path

import sandbox

HERE = Path(__file__).resolve().parent
PROTECTION = set()
PY, JS = {"python", "py"}, {"javascript", "js", "jsx", "typescript", "ts", "tsx"}


def fail(msg):
    print(f"build.py: ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def warn(msg):
    print(f"build.py: warning: {msg}", file=sys.stderr)


def run_json(cmd, what):
    try:
        r, how = sandbox.run(cmd)  # never run project code any other way
    except sandbox.Unsafe as e:
        fail(f"{e}. Nothing was run.")
    except subprocess.TimeoutExpired:
        fail(f"{what} did not finish in 5 minutes (endless loop inside one module?)")
    for line in sorted({x[11:] for x in r.stderr.splitlines() if x.startswith("QA-BLOCKED ")}):
        warn(f"blocked while {what}: {line}. If the function does this, make it a 'call' module; if an import does it, tell the user")
    PROTECTION.add(how)
    if r.returncode:
        fail(f"{what} failed:\n{r.stderr[-3000:]}")
    return json.loads(r.stdout.strip().splitlines()[-1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data"); ap.add_argument("circuit")
    ap.add_argument("-o", "--out", required=True)
    ap.add_argument("--project"); ap.add_argument("--python", default=sys.executable)
    ap.add_argument("--adapters"); ap.add_argument("--random", type=int, default=200)
    ap.add_argument("--unchecked", metavar="REASON")
    ap.add_argument("--open", action="store_true", help="open the page in the default browser")
    a = ap.parse_args()
    for s in (sys.stdout, sys.stderr):
        s.reconfigure(encoding="utf-8", errors="replace")  # Windows consoles
    node = shutil.which("node") or fail("node is required")

    d = json.loads(Path(a.data).read_text(encoding="utf-8"))
    if not d.get("source"):
        if not all(d.get(k) for k in ("file", "startLine", "endLine")):
            fail("give file + startLine + endLine (preferred) or source")
        lines = Path(d["file"]).read_text(encoding="utf-8").splitlines()
        d["source"] = "\n".join(lines[d["startLine"] - 1:d["endLine"]])

    errs = [f"data.json: missing '{k}'" for k in ("function", "language", "startLine", "summary", "examples") if not d.get(k)]
    errs += ["data.json: 'params' must be a list"] if not isinstance(d.get("params"), list) else []
    if errs:
        fail("\n  - " + "\n  - ".join(errs))
    names = {p["name"] for p in d["params"]}
    errs += [f"data.json: options of '{p['name']}' must be a list" for p in d["params"] if not isinstance(p.get("options", []), list)]
    if len(d["examples"]) < 6:
        errs.append(f"need at least 6 examples, got {len(d['examples'])}")
    if sum(1 for e in d["examples"] if e.get("edge")) < 2:
        errs.append('need at least 2 examples with "edge": true')
    for i, e in enumerate(d["examples"], 1):
        if set(e.get("values", {})) != names:
            errs.append(f"example {i}: values {sorted(e.get('values', {}))} do not match params {sorted(names)}")
        if not e.get("label"):
            errs.append(f"example {i}: missing label")
    if errs:
        fail("\n  - " + "\n  - ".join(errs))

    lang, tr = d["language"].lower(), d.get("translation")
    if tr:
        tr["source"] = Path(a.data).resolve().parent.joinpath(tr["file"]).read_text(encoding="utf-8").rstrip()
        tr.setdefault("name", d["function"].split(".")[-1])
        if not isinstance(tr.get("differences"), list):
            fail("translation.differences is missing: list where the JavaScript can behave differently from the original, or [] if nowhere")
        d["useTranslation"] = bool(a.unchecked) or lang not in PY | JS
    elif lang not in PY | JS:
        fail(f"{d['language']} is not run directly: write a full JavaScript translation of the function and add 'translation' to data.json (see SKILL.md)")
    for i, e in enumerate(d["examples"], 1):
        if e.get("expect") and not e.get("expectFrom"):
            fail(f"example {i}: 'expect' needs 'expectFrom', the project test it was copied from")

    with tempfile.TemporaryDirectory() as td:
        data_f, cases_f = Path(td, "data.json"), Path(td, "cases.json")
        data_f.write_text(json.dumps(d), encoding="utf-8")
        res = run_json([node, HERE / "cases.cjs", data_f, a.circuit, a.random], "running the circuit")
        cases_f.write_text(json.dumps(res), encoding="utf-8")

        src = d["source"].rstrip().split("\n")
        start, end = d["startLine"], d["startLine"] + len(src) - 1
        errs, covered = list(res["errors"]), set()
        for b in res["blocks"]:
            ln = b.get("lines")
            if b["implicit"]:
                continue
            if not (isinstance(ln, list) and len(ln) == 2 and start <= ln[0] <= ln[1] <= end):
                errs.append(f"module \"{b['id']}\": lines {ln} must be [first, last] inside {start}-{end}")
            else:
                covered.update(range(ln[0], ln[1] + 1))
            jl, total = b.get("jsLines"), len(tr["source"].split("\n")) if tr else 0
            if tr and not (isinstance(jl, list) and len(jl) == 2 and 1 <= jl[0] <= jl[1] <= total):
                errs.append(f"module \"{b['id']}\": jsLines {jl} must be [first, last] inside 1-{total} of the translation")
        errs += [f"{c['name']}: stopped after {c['steps']} steps" for c in res["cases"] if c["outcome"]["t"] == "limit"]
        if errs:
            fail("\n  - " + "\n  - ".join(errs))
        loose = [n for n, t in enumerate(src, start) if n not in covered and t.strip(" \t{}();,") and not t.strip().startswith(("#", "//", "*", "/*", "@", '"""'))]
        if loose:
            warn(f"source lines in no module (fine for the signature and docstring, otherwise the circuit skips code): {loose}")
        if res["unreached"]:
            warn(f"modules no example reaches (add an example, or tell the user the code is unreachable): {res['unreached']}")

        errs += res["wrong"]
        if errs:
            fail("the translation does not give the results that the project's own tests expect:\n  - " + "\n  - ".join(errs))

        n_ex, how = len(d["examples"]), None
        d["reads"] = res["reads"]
        if lang in PY | JS and not a.unchecked:
            how = "real function"
            if lang in PY:
                project = a.project or fail("--project is needed to run the real Python function")
                cmd = [a.python, HERE / "verify_py.py", data_f, cases_f, "--project", project] + (["--adapters", a.adapters] if a.adapters else [])
            else:
                cmd = [node, HERE / "verify_js.mjs", data_f, cases_f] + ([a.adapters] if a.adapters else [])
        elif tr:
            how = "JavaScript translation"
            cmd = [node, HERE / "verify_js.mjs", data_f, cases_f] + ([a.adapters] if a.adapters else [])
        if how:
            v = run_json(cmd, f"running the {how}")
            if v["failures"]:
                shown = "\n".join(f"  {f['name']}  {f['values'][:300]}\n    " + "\n    ".join(w[:600] for w in f["why"]) for f in v["failures"][:6])
                fail(f"the circuit differs from the {how} on {len(v['failures'])} of {v['total']} inputs. Go back to the original code to see which is wrong; never change the examples.\n{shown}")
            d["check"] = {"ok": how == "real function", "examples": n_ex, "random": v["total"] - n_ex}
            if how != "real function":
                d["check"].update(translated=True, tests=sum(1 for e in d["examples"] if e.get("expect")), why=a.unchecked or "")
        else:
            d["check"] = {"ok": False, "why": a.unchecked}

    esc = lambda s: s.replace("</script", "<\\/script").replace("<!--", "<\\!--")
    if d.get("file"):
        d["file"] = Path(d["file"]).name  # the page may be shared, so leave out the user's folders
    parts = {
        "__QA_TITLE__": (d["function"] + " · QA circuit").replace("&", "&amp;").replace("<", "&lt;"),
        "/*__QA_ENGINE__*/": esc((HERE / "engine.js").read_text(encoding="utf-8")),
        "/*__QA_CIRCUIT__*/": "window.QA_CIRCUIT=(function(){\n" + esc(Path(a.circuit).read_text(encoding="utf-8")) + "\nreturn circuit;})();",
        "__QA_DATA__": json.dumps(d, ensure_ascii=False).replace("<", "\\u003c"),
    }
    html = (HERE / "template.html").read_text(encoding="utf-8")
    for k, v in parts.items():
        head, sep, tail = html.partition(k)
        if not sep:
            fail(f"template.html has no {k}")
        html = head + v + tail
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    c = d["check"]
    print(f"build.py: wrote {out.resolve()}")
    if c["ok"]:
        print(f"build.py: circuit matched the real function on {c['examples']} examples and {c['random']} random inputs")
    elif c.get("translated"):
        print(f"build.py: circuit matched the JavaScript translation on {c['examples']} examples and {c['random']} random inputs, and {c['tests']} results from the project's own tests")
        print(f"build.py: the original {d['language']} code was NOT run, so mistakes in the translation itself are possible")
    else:
        print(f"build.py: NOT checked against the real function: {c['why']}")
    print("build.py: ran without connections, file changes or keys, protected by: " + "; ".join(sorted(PROTECTION)))
    if a.open and not webbrowser.open(out.resolve().as_uri()):
        warn("could not open the browser; double-click the file instead")


if __name__ == "__main__":
    main()
