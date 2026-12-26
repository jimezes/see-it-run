/* usage: node cases.cjs DATA.json CIRCUIT.js RANDOM_COUNT
   Checks the circuit's structure, runs it on every example and on random dummy values, prints JSON. */
const fs = require('fs');
const QA = require('./engine.js');
const [dataPath, circuitPath, count] = process.argv.slice(2);
const D = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const circuit = new Function(fs.readFileSync(circuitPath, 'utf8') + '\nreturn circuit;')();
const errors = QA.prepare(circuit), blocks = [];
QA.walk(circuit.flow, b => blocks.push({ id: b.id, kind: b.kind, lines: b.lines, jsLines: b.jsLines, title: b.title, implicit: !!b.implicit }));
const cases = [], hit = new Set(), wrong = [];
if (!errors.length) D.examples.forEach((x, i) => QA.checkOverrides(circuit, x.overrides).forEach(e => errors.push(`example ${i + 1}: ${e}`)));
if (!errors.length) {
  const add = (name, values, overrides) => {
    const r = QA.run(circuit, values, { overrides });
    if (!name.startsWith('random')) r.steps.forEach(s => hit.add(s.id));
    const o = r.outcome, e = o.error;
    cases.push({ name, values: QA.encode(values), inputsAfter: QA.encode(r.inputsAfter), vars: QA.encode(r.steps.at(-1).after), steps: r.steps.length,
      calls: r.calls.map(c => ({ ...c, target: D.useTranslation && c.jsTarget || c.target, args: QA.encode(c.args), ret: QA.encode(c.ret) })),
      outcome: { t: o.t, value: QA.encode(o.value), error: e && { type: e.name, message: e.message, own: !!e.qa } } });
  };
  D.examples.forEach((x, i) => add(`example ${i + 1} (${x.label})`, QA.typed(x.values, D.params), x.overrides));
  // expected results copied from the project's own tests
  D.examples.forEach((x, i) => { if (!x.expect) return; const o = cases[i].outcome, e = x.expect;
    const ok = 'error' in e ? o.t === 'raise' && o.error.type === e.error : o.t === 'return' && (QA.same(QA.decode(o.value), e.value) || QA.repr(QA.decode(o.value)) === QA.repr(e.value));
    if (!ok) wrong.push(`example ${i + 1} (${x.label}): ${x.expectFrom} expects ${JSON.stringify(e)}, the circuit gives ${JSON.stringify(o)}`); });
  for (let i = 0; i < Number(count); i++) add(`random ${i + 1}`, circuit.dummy(QA.generator(1000 + i)));
}
// measure which variables each module really reads, on the same inputs (the page shows them when a run fails)
const reads = {};
if (!errors.length) {
  const watch = (id, s) => { const own = new Set(), seen = reads[id] = reads[id] || new Set();
    return new Proxy(s, { get: (o, k) => { if (typeof k === 'string' && k[0] !== '_' && !own.has(k) && o[k] !== undefined && typeof o[k] !== 'function') seen.add(k); return o[k]; }, set: (o, k, v) => { own.add(k); o[k] = v; return true; } }); };
  const at = { run: 0, test: 0, pick: 0, each: 0, while: 0, args: 0, value: 0, error: 0 };
  QA.walk(circuit.flow, b => {
    if (b.kind === 'call' && b.framework) at.dummy = 1; else delete at.dummy;      // a plain call's dummy answer is made up, so what it looks at means nothing
    for (const f in at) if (typeof b[f] === 'function') { const real = b[f], i = at[f]; b[f] = (...a) => { a[i] = watch(b.id, a[i]); return real(...a); }; }
  });
  D.examples.forEach(x => QA.run(circuit, QA.typed(x.values, D.params), { overrides: x.overrides }));
  for (let i = 0; i < Number(count); i++) QA.run(circuit, circuit.dummy(QA.generator(1000 + i)));
}
const containers = new Set(['try', 'group']);
console.log(JSON.stringify({ reads: Object.fromEntries(Object.entries(reads).map(([k, v]) => [k, [...v]])), errors, blocks, cases, wrong, unreached: blocks.filter(b => !hit.has(b.id) && !containers.has(b.kind)).map(b => b.id) }));
