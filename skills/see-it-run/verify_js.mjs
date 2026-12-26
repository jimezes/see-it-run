/* usage: node verify_js.mjs DATA.json CASES.json [ADAPTERS.mjs]
   Runs the REAL JS/TS function source on every case, with sub-functions replaced by the circuit's
   dummy values, and compares result, errors, sub-function calls and changed inputs. */
import fs from 'node:fs';
import nodeModule, { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const QA = createRequire(import.meta.url)('./engine.js');
const [dataPath, casesPath, adaptersPath] = process.argv.slice(2);
const D = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const { cases } = JSON.parse(fs.readFileSync(casesPath, 'utf8'));
const A = adaptersPath ? await import(pathToFileURL(path.resolve(adaptersPath)).href) : {};
const name = D.function.split('.').pop();

// for other languages this is the JavaScript translation, not the original
const X = D.useTranslation ? D.translation : null;
let src = D.source.trim().replace(/^export\s+(default\s+)?/, '');
let code;
if (X) code = `${X.source}\n;const __f = ${X.name};`;
else if (/^(async\s+)?function\b/.test(src)) code = `const __f = ${src.replace(/;\s*$/, '')};`;
else if (/^(const|let|var)\s/.test(src)) code = `${src}\n;const __f = ${name};`;
else {
  src = src.replace(/^((public|private|protected|static|override|readonly)\s+)+/, '');
  code = new RegExp(`^${name.replace(/\$/g, '\\$')}\\s*(:[^=]+)?=[^=]`).test(src) ? `const ${src}\n;const __f = ${name};` : `const __f = ({ ${src} })[${JSON.stringify(name)}];`;
}
if (!X && /^(ts|tsx|typescript)$/i.test(D.language)) code = nodeModule.stripTypeScriptTypes(code, { mode: 'transform' });

const BLOCKED = ['fetch', 'process', 'require', 'XMLHttpRequest', 'WebSocket'];
const RAN = X ? 'translation' : 'real code', failures = [];
for (const c of cases) {
  const log = [], queue = c.calls.slice();
  const replay = target => (...args) => {
    log.push({ target, args: QA.clone(args) });
    const i = queue.findIndex(q => q.target === target);
    if (i < 0) throw new Error(`${RAN} called ${target}() more often than the circuit`);
    const [q] = queue.splice(i, 1);
    const give = () => {
      if (q.error) { if (A.makeError) throw A.makeError(q.error.type, q.error.message); const e = new Error(q.error.message); e.name = q.error.type; throw e; }
      const v = QA.decode(q.ret); return A.makeReturn ? A.makeReturn(target, v) : v;
    };
    return q.async ? new Promise((ok, no) => { try { ok(give()); } catch (e) { no(e); } }) : give();
  };
  const names = { ...(X ? { T: QA.T } : {}), ...Object.fromEntries(BLOCKED.map(b => [b, undefined])), ...(typeof A.globals === 'function' ? A.globals(replay) : A.globals || {}) };
  for (const t of new Set(cases.flatMap(x => x.calls.map(y => y.target)))) {
    const parts = t.split('.');
    if (parts[0] === 'this' || D.params.some(p => p.name === parts[0])) continue; // supplied by the adapter's args()/self()
    let o = names; parts.slice(0, -1).forEach(p => { o = o[p] = { ...(o[p] || {}) }; });
    o[parts.at(-1)] = replay(t);
  }
  let got, args;
  try {
    const f = new Function(...Object.keys(names), `"use strict";\n${code}\nreturn __f;`)(...Object.values(names));
    const values = QA.decode(c.values);
    args = A.args ? A.args(values, replay) : D.params.map(p => values[p.name]);
    const self = A.self ? A.self(values, replay) : undefined;
    let r = f.apply(self, args);
    if (r && typeof r.then === 'function') r = await r;
    if (r && typeof r !== 'string' && !Array.isArray(r) && typeof r.next === 'function') r = [...r];
    got = { t: 'return', value: A.dump ? A.dump(r) : r };
  } catch (e) { got = { t: 'raise', type: e?.name ?? 'Error', message: e?.message ?? String(e) }; }
  const why = [], want = c.outcome, L = 'js';
  if (want.t !== got.t) why.push(`circuit: ${want.t} ${want.t === 'raise' ? want.error.type + ': ' + want.error.message : QA.repr(QA.decode(want.value), L)}; ${RAN}: ${got.t} ${got.t === 'raise' ? got.type + ': ' + got.message : QA.repr(got.value, L)}`);
  else if (got.t === 'return') {
    const w = QA.decode(want.value);
    if (!QA.same(w, got.value) || (w === undefined) !== (got.value === undefined)) why.push(`circuit returned ${QA.repr(w, L)}, ${RAN} returned ${QA.repr(got.value, L)}`);
  } else if (want.error.type !== got.type || (want.error.own && want.error.message && want.error.message !== got.message)) why.push(`circuit raised ${want.error.type}: ${want.error.message}; ${RAN} raised ${got.type}: ${got.message}`);
  const wl = c.calls.map(x => [x.target, QA.decode(x.args)]), gl = log.map(x => [x.target, x.args]);
  if (!QA.same(wl, gl)) why.push(`sub-function calls differ. circuit: ${QA.repr(wl, L)}; ${RAN}: ${QA.repr(gl, L)}`);
  if (!A.args && !why.length && !QA.same(D.params.map(p => QA.decode(c.inputsAfter)[p.name]), args)) why.push(`inputs end up different. circuit: ${QA.repr(QA.decode(c.inputsAfter), L)}; ${RAN}: ${QA.repr(args, L)}`);
  if (why.length) failures.push({ name: c.name, values: QA.repr(QA.decode(c.values), L), why });
}
console.log(JSON.stringify({ total: cases.length, failures }));
