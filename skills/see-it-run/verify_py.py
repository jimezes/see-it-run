#!/usr/bin/env python3
"""usage: verify_py.py DATA.json CASES.json --project ROOT [--adapters adapters.py]

Runs the REAL Python function on every case, with sub-functions replaced by the circuit's dummy
values, and compares result, exceptions, sub-function calls, changed inputs and final local variables. build.py
starts this inside sandbox.py, so nothing here can connect, change files or start programs.

adapters.py may define: STUB_MODULES, setup(module), make_args(values, replay) -> {param: value},
make_return(target, value), make_error(type, message), dump(obj).
"""
import argparse, asyncio, builtins, copy, dataclasses, datetime, decimal, importlib, importlib.util
import inspect, json, math, os, signal, sys, types
from pathlib import Path
from unittest import mock

def decode(v):
    if isinstance(v, list):
        return [decode(x) for x in v]
    if isinstance(v, dict):
        if "$undefined" in v:
            return None
        if "$num" in v:
            return float(v["$num"].replace("Infinity", "inf"))
        if "$set" in v:
            return {decode(x) for x in v["$set"]}
        if "$map" in v:
            return {decode(k): decode(x) for k, x in v["$map"]}
        if "$date" in v:
            return v["$date"] and datetime.datetime.fromisoformat(v["$date"].replace("Z", "+00:00"))
        return {k: decode(x) for k, x in v.items()}
    return v


def plain(v):
    if dataclasses.is_dataclass(v) and not isinstance(v, type):
        return {f.name: plain(getattr(v, f.name)) for f in dataclasses.fields(v)}
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    if isinstance(v, (set, frozenset)):
        return {plain(x) for x in v}
    return v


def same(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return (math.isnan(a) and math.isnan(b)) or a == b or math.isclose(a, b, rel_tol=1e-9)
    if isinstance(a, dict) and isinstance(b, dict):
        a, b = {str(k): x for k, x in a.items()}, {str(k): x for k, x in b.items()}
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(map(same, a, b))
    return a == b


def simple(v):
    """True for values the circuit can hold as they are (no custom objects)."""
    if isinstance(v, (list, set)):
        return all(map(simple, v))
    if isinstance(v, dict):
        return all(isinstance(k, (str, int)) and simple(x) for k, x in v.items())
    return v is None or isinstance(v, (bool, int, float, str))


def load(path, root):
    for p in (str(path.parent), str(root / "src"), str(root)):
        if p not in sys.path:
            sys.path.insert(0, p)
    parts = list(path.with_suffix("").parts)
    top = path.parent
    while (top / "__init__.py").exists():
        top = top.parent
    if top != path.parent:
        sys.path.insert(0, str(top))
        return importlib.import_module(".".join(parts[len(top.parts):]))
    spec = importlib.util.spec_from_file_location(path.stem, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[path.stem] = mod
    spec.loader.exec_module(mod)
    return mod


def resolve(o, dotted):
    for part in dotted.split("."):
        o = getattr(o, part)
    return o


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data"); ap.add_argument("cases")
    ap.add_argument("--project", required=True); ap.add_argument("--adapters")
    a = ap.parse_args()
    d = json.loads(Path(a.data).read_text(encoding="utf-8"))
    cases = json.loads(Path(a.cases).read_text(encoding="utf-8"))["cases"]
    sys.dont_write_bytecode = True

    ad = types.SimpleNamespace()
    if a.adapters:
        spec = importlib.util.spec_from_file_location("_qa_adapters", a.adapters)
        ad = importlib.util.module_from_spec(spec); spec.loader.exec_module(ad)
    for name in getattr(ad, "STUB_MODULES", []):
        parts = name.split(".")
        for i in range(1, len(parts) + 1):
            sys.modules.setdefault(".".join(parts[:i]), mock.MagicMock(name=".".join(parts[:i])))
    mod = load(Path(d["file"]).resolve(), Path(a.project).resolve())
    if hasattr(ad, "setup"):
        ad.setup(mod)
    func = resolve(mod, d["function"])
    names = [p["name"] for p in d["params"]]
    dump = getattr(ad, "dump", plain)
    targets = {c["target"] for x in cases for c in x["calls"]}

    def too_slow(*_):
        raise TimeoutError("real code ran for more than 5 seconds")
    if hasattr(signal, "SIGALRM"):
        signal.signal(signal.SIGALRM, too_slow)

    failures = []
    for case in cases:
        log, queue = [], list(case["calls"])

        def replay(target):
            def fake(*args, **kw):
                log.append([target, copy.deepcopy(plain(list(args) + list(kw.values())))])
                q = next((q for q in queue if q["target"] == target), None)
                if q is None:
                    raise AssertionError(f"real code called {target}() more often than the circuit")
                queue.remove(q)

                def give():
                    if q.get("error"):
                        t, m = q["error"]["type"], q["error"]["message"]
                        if hasattr(ad, "make_error"):
                            raise ad.make_error(t, m)
                        cls = getattr(mod, t, None) or getattr(builtins, t, None) or type(t, (Exception,), {})
                        raise cls(m)
                    v = decode(q["ret"])
                    return ad.make_return(target, v) if hasattr(ad, "make_return") else v
                if q["async"]:
                    async def later():
                        return give()
                    return later()
                return give()
            return fake

        values = decode(case["values"])
        args = ad.make_args(values, replay) if hasattr(ad, "make_args") else values
        patches = []
        for t in targets:
            owner, _, attr = t.rpartition(".")
            if t.split(".")[0] in (*names, "self", "cls"):
                continue  # a method of a parameter or of self: make_args supplies it through replay()
            patches.append(mock.patch.object(resolve(mod, owner) if owner else mod, attr, replay(t), create=True))
        code, final = inspect.unwrap(getattr(func, '__func__', func)).__code__, {}

        def watch(frame, event, arg):
            if event == 'return' and frame.f_code is code:
                final.clear()
                final.update(frame.f_locals)
        pos, kw = [], {}
        for p in inspect.signature(func).parameters.values():
            if p.name not in args:
                continue
            if p.kind is p.VAR_POSITIONAL:
                pos.extend(args[p.name])
            elif p.kind is p.VAR_KEYWORD:
                kw.update(args[p.name])
            elif p.kind is p.KEYWORD_ONLY:
                kw[p.name] = args[p.name]
            else:
                pos.append(args[p.name])
        for p in patches:
            p.start()
        try:
            if hasattr(signal, "SIGALRM"):
                signal.alarm(5)
            loop = (getattr(sys, '_qa_loop', None) or asyncio.new_event_loop()) if inspect.iscoroutinefunction(inspect.unwrap(func)) else None
            sys.setprofile(watch)
            r = func(*pos, **kw)
            if inspect.iscoroutine(r):
                r = loop.run_until_complete(r)
            elif isinstance(r, types.GeneratorType):
                r = list(r)
            got = ("return", dump(r))
        except Exception as e:  # noqa: BLE001 - every exception is an outcome to compare
            got = ("raise", type(e).__name__, str(e))
        finally:
            sys.setprofile(None)
            if hasattr(signal, "SIGALRM"):
                signal.alarm(0)
            for p in patches:
                p.stop()

        want, why = case["outcome"], []
        err = want.get("error") or {}
        w_txt = repr(decode(want.get("value"))) if want["t"] == "return" else f"{err.get('type')}: {err.get('message')}"
        g_txt = repr(got[1]) if got[0] == "return" else f"{got[1]}: {got[2]}"
        if want["t"] != got[0]:
            why.append(f"circuit: {want['t']} {w_txt}; real code: {got[0]} {g_txt}")
        elif got[0] == "return":
            if not same(decode(want.get("value")), got[1]):
                why.append(f"circuit returned {w_txt}, real code returned {g_txt}")
        elif err["type"] != got[1] or (err["own"] and err["message"] and err["message"] != got[2]):
            why.append(f"circuit raised {w_txt}; real code raised {g_txt}")
        wl = [[c["target"], decode(c["args"])] for c in case["calls"]]
        if not same(wl, log):
            why.append(f"sub-function calls differ. circuit: {wl!r}; real code: {log!r}")
        if not why and not hasattr(ad, "make_args") and not same(decode(case["inputsAfter"]), plain(values)):
            why.append(f"inputs end up different. circuit: {decode(case['inputsAfter'])!r}; real code: {values!r}")
        if not why:
            for k, v in decode(case["vars"]).items():
                real = plain(final.get(k))
                if k in final and simple(real) and simple(v) and not same(v, real):
                    why.append(f"variable {k} ends up different. circuit: {v!r}; real code: {real!r}")
        if why:
            failures.append({"name": case["name"], "values": repr(decode(case["values"])), "why": why})
    print("\n" + json.dumps({"total": len(cases), "failures": failures}))


if __name__ == "__main__":
    main()
