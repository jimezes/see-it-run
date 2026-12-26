---
name: see-it-run
description: Turn one function into an interactive circuit for testing it by hand. Generates a self-contained HTML page where the function's code is split into connected modules, values are typed in (or valid dummy values generated), sub-functions give back dummy or user-chosen values or errors, and the values travel through the circuit step by step. Use when the user runs /see-it-run or asks to test, QA, step through or play with a specific function visually, as a circuit, graph or diagram.
argument-hint: <function-name> [--project <path>] [--file <abs-path>]
license: MIT
compatibility: Needs an agent that can run commands, with Python 3.8+ and Node 22.13+. No packages to install.
---

# See a function run, as a circuit

![The function as a shell: values go in through its signature, the path lights up, the result leaves on the right](snapshot.png)

Target: **$ARGUMENTS**

(If the line above shows no function name, use the function the user asked for in their message.)

Output: `<parent-of-project>/<project-folder-name>-see-it-run/<function>.html`. This one offline file is the runnable result on every system: it opens with a double-click in any modern browser and needs nothing installed.

The page really runs: each module holds a small JavaScript translation of its source lines, so users can enter any value. The interface is already built. Your job is a **faithful circuit** and good dummy values. `build.py` then runs the real function against the circuit and refuses to build if they differ. Never edit the generated HTML or `template.html` for one function.

The page and the build scripts use no third-party libraries, only what the browser, Python and Node include. Keep it that way. If a library is ever needed, it must have the MIT license.

Helper files are in this skill's directory (written `$SKILL` below: the folder that holds this `SKILL.md`; use its real path in commands). **Read `$SKILL/examples/checkout.py`, `checkout.data.json` and `checkout.circuit.js` first**: they are a complete working example. For any language other than Python, JavaScript or TypeScript, also read `$SKILL/examples/java/`.

## 1. Find the function
- `--project` given → use it. Otherwise use the current directory if it is a project (`.git` or a manifest such as `package.json`, `pyproject.toml`, `composer.json`, `go.mod`). Otherwise, or with no function name, ask.
- `--file` given → look only there. Otherwise search for definitions, skipping `node_modules`, `.git`, virtualenvs, build output, `vendor`, `*-zoomin-functions`, `*-qa-functions` and `*-see-it-run`. `Class.method` is allowed.
- No match → say so and stop. Several → ask which one (give the absolute path and line of each).
- Read the whole function and everything it calls.

## 2. Split it into modules (`circuit.js`)
The circuit covers **this function only**. Every sub-function the project defines, and all I/O, network, database, clock, random and config access, becomes one `call` module that is never run. Pure built-ins (`len`, `round`, `split`) stay inside a module.

```js
const circuit = {
  dummy: G => ({ items: G.list(1, 4, () => ({ qty: G.int(0, 12) })), code: G.pick([null, 'SAVE10']) }),
  flow: [ /* modules, in order */ ],
};
```

`dummy(G)` returns a valid random value for every parameter. Choose ranges that reach **every** branch often, because these values also check the circuit. `G` has `int(lo,hi)`, `float(lo,hi,decimals)`, `bool(p)`, `pick(list)`, `list(min,max,fn)`, `word()`, `name()`, `email()`, `random()`.

Every module needs `id`, `kind`, `title` (plain words, at most 34 characters), `lines: [first, last]` (absolute file lines; the page frames exactly these lines while the module runs, so cover the whole statement and nothing else, and for a loop, `if` or `try` only its header). Also give `reads` and `writes` (variable names) and, if the title is not enough, a one-sentence `info`. The build also measures what each module reads, and the page shows those values when a run fails, so a `raise` belongs inside the `if` that decides it.

| kind | extra fields |
|---|---|
| `step` | `run: (s, T) => { s.total = … }` |
| `if` | `test: (s, T) => bool`, `yes: [...]`, `no: [...]` (either may be left out), optional `labels: {yes, no}` |
| `switch` | `pick: (s, T) => 'key'`, `cases: { key: [...], … }` (include the no-match case, may be `[]`) |
| `loop` | `each: (s, T) => list` + `as: 'item'` (or `['i','item']`), or `while: (s, T) => bool`; `body: [...]`; `forever: true` for `while True` |
| `call` | `target: 'name.as.called'`, `args: s => [...]`, `dummy: (args, s, T) => value`, `writes: ['x']` or `assign: (s, value) => {…}`, `async: true` if awaited, `errors: ['CouponError']` for errors the function handles or the call is known to raise (names in `catches` of a `try` around it are found by themselves) |
| `try` | `body`, `handler`, `finally`, `catches: e => e.name === 'KeyError'` (left out = catches all), `as: 'e'` |
| `group` | `body`: folds several related modules under one title |
| `return` / `raise` | `value: (s, T) => …` / `error: (s, T) => T.error('ValueError', 'message')` |
| `break` / `continue` | nothing |

Any module may also have `framework: { name: 'Laravel', does: '…', from: 'file:line or documentation page' }`. See "Framework steps".

Rules:
- `s` holds the live variables, under their real names. Names starting with `_` are hidden from the user.
- Keep it simple: one idea per module, and merge trivial neighbouring lines. Aim for 5–15 visible modules. Use `group` for long straight parts. Loops, groups, try blocks and branches start folded, so the page opens with the main path only, and they open by themselves when a value enters them.
- Translate exactly, including odd behaviour and bugs. The page must show what the code does, not what it should do. **If you notice a bug, keep it and tell the user.**
- JavaScript differs from other languages. For Python use `T.truthy(v)` for truthiness, `T.round`, `T.floordiv`, `T.mod`, `T.div` and `T.get(obj, key)` (raises KeyError), and throw `T.error(type, message)` for errors that built-ins would raise.
- Never write an unbounded loop inside a single module. The step limit only protects `loop` modules.
- `call` values are plain data. Represent an object by the fields the function uses, and convert in the adapters file.

### One run
The circuit is one run of one function. Everything outside it is a value coming in or an action going out:
- **Shared data that another thread or request may change**: an input. If it can change while the function waits, the waiting `call` gives back the new value (`assign`).
- **Starting a thread, waiting for a lock, sleeping**: a `call`. The code inside the new thread is another function.
- **Pointers and references**: two names for the same object or list work as in the original, because JavaScript does the same. Write a pointer into a buffer as the list plus a position, and raise the original's error for a null pointer. If the language leaves the result undefined, stop with an error and say so in `differences`.

### Framework steps
Frameworks do things that the code does not show. For every framework call or object in the function, look for:
- **Early stops**: validation, authorization, "not found" lookups, middleware that changes the input first.
- **Automatic conversions**: casts, accessors, mutators, serializers, default values.
- **Ignored or added data**: mass-assignment lists, hidden fields, global scopes, timestamps.
- **Side effects**: events, observers, queued jobs, signals, hooks, notifications.

Open the project's own configuration of it (model, form request, middleware) and the installed framework source. Never write a step from memory: `from` says where you read it. Then:
- Give the module `framework`. The page shows it in another colour, "done by Laravel", and says it is an AI's reading, not proof.
- `does` is one or two plain sentences on what happens, including how it can stop the function.
- If the step can stop the function, `dummy` must throw that error for the values that cause it, not always succeed. Add an example of each.
- For values whose handling you have not worked out, throw a plain `Error`. The page then says that the circuit cannot handle them.
- Leave out framework steps that make no difference to this function.

### Any other language: translate to JavaScript first
Never install or run a Java, PHP, Go, C#… environment. Write the **whole function** again as plain JavaScript in `<function>.translation.js`, and only that is run. Then build the circuit from the original, not from your translation, so that the comparison can catch mistakes in either.
- Stay as close to the original as possible: same names, order, structure and comments, ideally line for line. Do not improve, shorten or fix anything. Put constants and fields it needs above the function.
- `T` is available there too. Whole numbers of fixed size: `T.i32(a + b)`, `T.imul(a, b)`, `T.idiv(a, b)`, `T.irem(a, b)` (the last two raise ArithmeticException by default; pass another type and message as needed), `T.i8`, `T.i16`, `T.u32`, `T.toInt(x)` (cast), `T.f32`. 64-bit: use `BigInt` with `T.i64` / `T.u64`, parameter type `long`, and `G.long(lo, hi)`.
- Raise the original's error types with `T.error('NullPointerException', …)`, including those the language raises by itself: null access, bad index, failed parsing, division by zero.
- Check these one by one: integer division and overflow, `==` on objects or strings, null handling, `switch` fall-through, rounding, string length and sorting, map order, copy or reference, default values, truthiness (PHP `"0"`, Ruby `0`).
- In `data.json`: `"translation": { "file": "quote.translation.js", "name": "quote", "differences": ["…"] }`. List every place where JavaScript may still behave differently; the page shows it. Use `[]` only if there is none.
- Every module also needs `jsLines: [first, last]`, its lines in the translation file. If a call cannot be written the same way in JavaScript, add `jsTarget: 'fake.name'`.
- Search the project's own tests for this function and use their cases as examples, with `"expect": {"value": 220}` or `{"error": "TypeName"}` and `"expectFrom": "QuoteTest.java:12"`. This is the only check against the original's behaviour. Never invent an `expect`.
- When it builds, read the original and the translation side by side once more, line by line.

## 3. Data (`data.json`)
```json
{ "project": "my-app", "function": "checkout", "language": "python", "file": "/abs/file.py", "startLine": 16, "endLine": 42,
  "summary": "One plain sentence on what it does.",
  "params": [{ "name": "code", "type": "str?", "note": "coupon code, or None" }],
  "examples": [{ "label": "Coupon lookup fails", "edge": true, "note": "the discount stays 0",
    "values": { "code": "OLD" }, "overrides": { "lookup": { "mode": "throw", "type": "CouponError", "message": "expired" } } }] }
```
- The page is read by beginners. `summary`, `label`, `note`, module titles and `info` use plain words and no jargon. The last module's title is the headline of the result, so say what happened: "Refuse: not the creator (403)", not "Return response".
- `options`: the allowed values of a parameter that has a fixed set, such as `["proposal", "confirmed"]`. The page shows them as buttons. `bool` and `?` types get buttons by themselves.
- Parameters named `event.status`, `event.date_from` are grouped under "event". Put the most typical example first: the page opens with the function's code, these values filled in and nothing run yet. The first step (or play, or skip) turns the code into the circuit with an animation, and each press of “Next step” runs one more module.
- `type`: `str`, `int`, `long` (64-bit), `float`, `bool`, `list`, `dict` or `any`, plus `?` if empty (None/null) is allowed. Leave out `self`.
- At least 6 examples, at least 2 edge cases, and together they must reach every module. `overrides` sets what a `call` module gives back: `{"mode": "value", "value": …}` or `{"mode": "throw", …}`. For a `call` inside a loop, a list gives one answer per time it runs, and the last one repeats: `[{"mode": "throw", …}, {"mode": "dummy"}]` fails once, then works. Add such an example whenever the function retries.

## 4. Build and check
Work in the scratchpad or a new temporary folder. Needs Python 3.8+ and Node 22.13+ on Windows, macOS or Linux. Where `python3` does not exist (often Windows), use `python` or `py -3`. `--open` opens the finished page:
```
python3 $SKILL/build.py data.json circuit.js -o "<parent>/<project>-see-it-run/<function>.html" --project <root> [--python <venv python>] [--adapters file] --open
```
Python, JavaScript and TypeScript functions are run for real, on the examples plus 200 random inputs, with each `target` replaced by the circuit's dummy value. Result, errors, sub-function arguments and changed inputs must match, and for Python the final local variables too.

**Nothing real may be touched.** `build.py` runs all code through `sandbox.py`: no connections, no file changes, no other programs, and no environment variables such as API keys. This also holds while a file is imported. It uses the operating system's block on Linux and macOS, plus a guard inside Python and Node that also works on Windows. It tests the protection first and stops if it does not hold. Never work around this, and never run project code directly. 

- Every side effect must be a `call`. If an import is refused, use `STUB_MODULES`. Read the "blocked" warnings.
- Without the operating system's block (Windows), compiled Python packages such as numpy are refused: stub them, or use `--unchecked`.

**All values must be invented.** Never copy values from `.env`, databases, logs, exports or real customers into examples, `dummy` functions or overrides. Use `example.com` addresses and made-up keys such as `dummy-key`. The page contains the function's source: if that has a hardcoded key or password, warn the user and replace it in a copied `source`.

**On a mismatch fix the circuit. Never delete the example or narrow `dummy` to hide it.** Also read the warnings: "source lines in no module" often means skipped code.

Adapters are only needed when plain data is not enough:
- Python `adapters.py`: `STUB_MODULES = ["boto3"]`, `setup(module)`, `make_args(values, replay)` → `{param: object}` (including `self`), `make_return(target, value)`, `make_error(type, message)`, `dump(result)`.
- JS/TS `adapters.mjs`: exported `globals` (constants and pure helpers from the file; an object, or a function of `replay`), `args(values, replay)` → array, `self(values, replay)`, `makeReturn`, `makeError`, `dump`.
- `replay('db.query')` gives a stand-in for a method on a parameter or on `self`/`this`.

If a Python, JavaScript or TypeScript function truly cannot be run, add a `translation` as above and pass `--unchecked "reason"`. The page then says that it runs a translation.

In file names use only letters, digits, `.`, `_` and `-`, so they work on every system. If two functions share a name, use `<function>__<relative-path-with-_>.html`. Don't touch other files in the output folder.

## 5. Report
Give the absolute path (double-click to open), which sub-functions are replaced by dummy values, how many inputs matched the real function (or, for a translation, that the original was not run, how many project tests agreed, and the known differences), any module no example reaches, any framework steps (your reading, not proof), and any likely bug you saw in the function. If the function uses threads or shared data, say that this tests one run, not several together. A match means the circuit behaves like the code. It does not mean the code is correct.
