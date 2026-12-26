/* see-it-run engine: runs a circuit (a function split into modules) and records every step.
   The same file runs in the page and in node (cases.mjs), so what was checked is what the user sees. */
(function (root) {
'use strict';
const QA = {};
const PY = l => /^(python|py)$/i.test(l || '');
const JSISH = l => /^(javascript|js|jsx|typescript|ts|tsx)$/i.test(l || '');

class QAError extends Error {
  constructor(type, msg) { super(msg === undefined ? '' : String(msg)); this.name = type; this.qa = true; }
}
QA.QAError = QAError;

/* ---------- values ---------- */
function clone(v, seen) {
  if (v === null || typeof v !== 'object') return v;
  seen = seen || new Map();
  if (seen.has(v)) return seen.get(v);
  let o;
  if (Array.isArray(v)) { o = []; seen.set(v, o); v.forEach((x, i) => { o[i] = clone(x, seen); }); return o; }
  if (v instanceof Set) { o = new Set(); seen.set(v, o); v.forEach(x => o.add(clone(x, seen))); return o; }
  if (v instanceof Map) { o = new Map(); seen.set(v, o); v.forEach((x, k) => o.set(clone(k, seen), clone(x, seen))); return o; }
  if (v instanceof Date) return new Date(+v);
  if (v instanceof Error) return v;
  o = {}; seen.set(v, o);
  for (const k of Object.keys(v)) Object.defineProperty(o, k, { value: clone(v[k], seen), enumerable: true, writable: true, configurable: true });
  return o;
}
QA.clone = clone;

function str(s, py) {
  if (!py) return JSON.stringify(s);
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let r = q;
  for (const c of s) r += c === '\\' ? '\\\\' : c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : c === q ? '\\' + c : c;
  return r + q;
}
function repr(v, lang, depth) {
  const py = PY(lang), d = depth || 0, sub = x => repr(x, lang, d + 1);
  if (v === undefined) return py ? 'None' : 'undefined';
  if (v === null) return py ? 'None' : 'null';
  if (typeof v === 'boolean') return py ? (v ? 'True' : 'False') : String(v);
  if (typeof v === 'number') return py ? (Number.isNaN(v) ? 'nan' : v === Infinity ? 'inf' : v === -Infinity ? '-inf' : String(v)) : Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return str(v, py);
  if (typeof v !== 'object') return String(v);
  if (d > 8) return '…';
  if (Array.isArray(v)) return '[' + Array.from(v, sub).join(', ') + ']';
  if (v instanceof Set) return v.size ? '{' + [...v].map(sub).join(', ') + '}' : (py ? 'set()' : 'Set{}');
  if (v instanceof Map) return '{' + [...v].map(([k, x]) => sub(k) + ': ' + sub(x)).join(', ') + '}';
  if (v instanceof Date) return Number.isNaN(+v) ? 'Invalid Date' : v.toISOString();
  if (v instanceof Error) return v.name + '(' + str(v.message, py) + ')';
  const ks = Object.keys(v);
  return '{' + ks.map(k => (JSISH(lang) && /^[A-Za-z_$][\w$]*$/.test(k) ? k : str(k, py)) + ': ' + sub(v[k])).join(', ') + '}';
}
QA.repr = repr;

function same(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b);
    return a === b || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (a instanceof Date || b instanceof Date) return +a === +b;
  if (a instanceof Set || b instanceof Set) return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every(x => [...b].some(y => same(x, y)));
  if (a instanceof Map && b instanceof Map) return a.size === b.size && [...a].every(([k, x]) => b.has(k) && same(x, b.get(k)));
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
}
QA.same = same;

/* JSON cannot carry undefined, NaN, Infinity, Set, Map or Date: tag them for the checkers */
QA.encode = function enc(v) {
  if (v === undefined) return { $undefined: 1 };
  if (typeof v === 'number' && !Number.isFinite(v)) return { $num: String(v) };
  if (typeof v === 'bigint') return { $big: String(v) };
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return Array.from(v, enc);
  if (v instanceof Set) return { $set: [...v].map(enc) };
  if (v instanceof Map) return { $map: [...v].map(p => p.map(enc)) };
  if (v instanceof Date) return { $date: Number.isNaN(+v) ? null : v.toISOString() };
  const o = {}; for (const k of Object.keys(v)) o[k] = enc(v[k]); return o;
};
QA.decode = function dec(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(dec);
  if ('$undefined' in v) return undefined;
  if ('$num' in v) return Number(v.$num);
  if ('$big' in v) return BigInt(v.$big);
  if ('$set' in v) return new Set(v.$set.map(dec));
  if ('$map' in v) return new Map(v.$map.map(p => p.map(dec)));
  if ('$date' in v) return new Date(v.$date === null ? NaN : v.$date);
  const o = {}; for (const k of Object.keys(v)) o[k] = dec(v[k]); return o;
};

/* ---------- reading typed values (JSON, Python and JS literals; never eval) ---------- */
QA.parse = function (text) {
  let i = 0; const s = String(text);
  const bad = m => { throw new Error(m + (i < s.length ? ` near "${s.slice(i, i + 12)}"` : ' at the end')); };
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const words = { None: null, null: null, undefined: undefined, True: true, true: true, False: false, false: false, NaN: NaN, nan: NaN, Infinity: Infinity, inf: Infinity };
  function list(end) {
    const r = []; i++; ws();
    while (s[i] !== end) { r.push(val()); ws(); if (s[i] === ',') { i++; ws(); } else if (s[i] !== end) bad(`Expected , or ${end}`); }
    i++; return r;
  }
  function quoted() {
    const q = s[i++]; let r = '';
    while (s[i] !== q) {
      if (i >= s.length) bad('Missing closing quote');
      if (s[i] === '\\') {
        const c = s[++i]; i++;
        if (c === 'u') { const h = s.slice(i, i + 4); if (!/^[0-9a-f]{4}$/i.test(h)) bad('Bad \\u escape'); r += String.fromCharCode(parseInt(h, 16)); i += 4; }
        else r += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' })[c] ?? c ?? '';
      } else r += s[i++];
    }
    i++; return r;
  }
  function val() {
    ws(); const c = s[i];
    if (c === undefined) bad('Value is missing');
    if (c === '[') return list(']');
    if (c === '(') return list(')');
    if (c === '"' || c === "'") return quoted();
    if (c === '{') {
      const o = {}; i++; ws();
      while (s[i] !== '}') {
        let k;
        if (s[i] === '"' || s[i] === "'") k = quoted();
        else { const m = /^[\w$.-]+/.exec(s.slice(i)); if (!m) bad('Expected a key'); k = m[0]; i += k.length; }
        ws(); if (s[i] !== ':') bad('Expected :'); i++;
        Object.defineProperty(o, k, { value: val(), enumerable: true, writable: true, configurable: true });
        ws(); if (s[i] === ',') { i++; ws(); } else if (s[i] !== '}') bad('Expected , or }');
      }
      i++; return o;
    }
    let m = /^[+-]?(\d[\d_]*\.?\d*|\.\d+)([eE][+-]?\d+)?(?![\w.])/.exec(s.slice(i));
    if (m) { i += m[0].length; return Number(m[0].replace(/_/g, '')); }
    m = /^-?[A-Za-z]+/.exec(s.slice(i));
    if (m) {
      const neg = m[0][0] === '-', w = neg ? m[0].slice(1) : m[0];
      if (Object.prototype.hasOwnProperty.call(words, w) && (!neg || typeof words[w] === 'number')) { i += m[0].length; return neg ? -words[w] : words[w]; }
      bad('Text needs quotes');
    }
    bad('Unexpected character');
  }
  const v = val(); ws(); if (i < s.length) bad('Unexpected extra text');
  return v;
};
/* a text parameter may be typed without quotes; None/null still means "no value" */
QA.parseField = function (text, type) {
  if (/^str/.test(type || '')) {
    const t = text.trim();
    if (/^(None|null|undefined)$/.test(t)) return QA.parse(t);
    if (/^(['"])[\s\S]*\1$/.test(t) && t.length > 1) return QA.parse(t);
    return text;
  }
  if (/^long/.test(type || '') && /^\s*[+-]?\d+[lL]?\s*$/.test(text)) return BigInt(text.trim().replace(/^\+|[lL]$/g, ''));
  return QA.parse(text);
};
/* JSON has no 64-bit integers: turn the values of "long" parameters into BigInt */
QA.typed = (values, params) => {
  const o = { ...values };
  for (const p of params) if (/^long/.test(p.type || '') && (Number.isInteger(o[p.name]) || /^-?\d+$/.test(o[p.name]))) o[p.name] = BigInt(o[p.name]);
  return o;
};
/* types: str int long float bool list dict any, plus "?" when None/null is allowed */
QA.fits = function (v, type) {
  if (!type || /^any/.test(type)) return true;
  if (v === null || v === undefined) return type.endsWith('?');
  const t = type.replace('?', '');
  return t === 'str' ? typeof v === 'string'
    : t === 'int' ? Number.isInteger(v)
    : t === 'long' ? typeof v === 'bigint' && BigInt.asIntN(64, v) === v
    : t === 'float' ? typeof v === 'number'
    : t === 'bool' ? typeof v === 'boolean'
    : t === 'list' ? Array.isArray(v)
    : t === 'dict' ? typeof v === 'object' && !Array.isArray(v) : true;
};

/* ---------- random dummy values ---------- */
QA.generator = function (seed) {
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const G = {
    random: r,
    int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
    float: (lo, hi, dec) => Number((lo + r() * (hi - lo)).toFixed(dec === undefined ? 2 : dec)),
    long: (lo, hi) => BigInt(lo) + (BigInt(Math.floor(r() * 2 ** 32)) * 4294967296n + BigInt(Math.floor(r() * 2 ** 32))) % (BigInt(hi) - BigInt(lo) + 1n),
    bool: p => r() < (p === undefined ? 0.5 : p),
    pick: xs => xs[Math.floor(r() * xs.length)],
    list: (lo, hi, fn) => Array.from({ length: G.int(lo, hi) }, (_, i) => fn(i)),
    word: () => G.pick(['lamp', 'chair', 'mug', 'book', 'plant', 'desk', 'clock', 'pen', 'sofa', 'rug']),
    name: () => G.pick(['Maria', 'Nikos', 'Aisha', 'Tom', 'Zoë', 'Chen', 'Lena', 'Omar']),
    email: () => G.name().toLowerCase().replace('ë', 'e') + G.int(1, 99) + '@example.com',
  };
  return G;
};

/* ---------- helpers for module code ---------- */
function pyRound(x, n) {
  n = n || 0;
  if (!Number.isFinite(x) || Math.abs(x) >= 1e21) return x;
  if (n < 0) { const p = 10 ** -n, q = x / p, f = Math.floor(q), d = q - f; return (d > 0.5 || (d === 0.5 && f % 2) ? f + 1 : f) * p; }
  const ax = Math.abs(x), full = ax.toFixed(100), dot = full.indexOf('.');
  const tail = full.slice(dot + 1 + n);
  let r = ax.toFixed(n);
  if (/^50*$/.test(tail)) { const down = full.slice(0, n ? dot + 1 + n : dot); if ('02468'.includes(down[down.length - 1])) r = down; }
  return x < 0 ? -Number(r) : Number(r);
}
QA.T = {
  error: (type, msg) => new QAError(type, msg),
  round: pyRound,                                   // Python 3 round(): ties go to even
  floordiv: (a, b) => { if (b === 0) throw new QAError('ZeroDivisionError'); return Math.floor(a / b); },
  mod: (a, b) => { if (b === 0) throw new QAError('ZeroDivisionError'); return a - b * Math.floor(a / b); },
  div: (a, b) => { if (b === 0) throw new QAError('ZeroDivisionError'); return a / b; },
  get: (o, k) => { if (o === null || typeof o !== 'object' || !Object.prototype.hasOwnProperty.call(o, k)) throw new QAError('KeyError', repr(k, 'python')); return o[k]; },
  truthy: v => !(v === null || v === undefined || v === false || v === 0 || v === 0n || v === '' || (Array.isArray(v) && !v.length) || ((v instanceof Set || v instanceof Map) && !v.size) || (typeof v === 'object' && v.constructor === Object && !Object.keys(v).length)),
  // whole numbers of Java, C#, Go, Kotlin, Swift, Rust and C: fixed size, division drops the decimals
  i8: x => Math.trunc(x) << 24 >> 24, i16: x => Math.trunc(x) << 16 >> 16, i32: x => x | 0, u32: x => x >>> 0,
  imul: Math.imul,                                  // 32-bit multiply; a * b is inexact for large results
  idiv: (a, b, type, msg) => { if (b == 0) throw new QAError(type || 'ArithmeticException', msg === undefined ? '/ by zero' : msg); return typeof a === 'bigint' ? BigInt.asIntN(64, a / b) : (a / b) | 0; },
  irem: (a, b, type, msg) => { if (b == 0) throw new QAError(type || 'ArithmeticException', msg === undefined ? '/ by zero' : msg); return typeof a === 'bigint' ? a % b : (a % b) | 0; },
  i64: x => BigInt.asIntN(64, BigInt(x)), u64: x => BigInt.asUintN(64, BigInt(x)),   // 64-bit values are BigInt
  toInt: x => typeof x === 'bigint' ? Number(BigInt.asIntN(32, x)) : Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))),  // Java (int) cast
  f32: Math.fround,
  same, clone,
};

/* ---------- structure ---------- */
const ENDS = { return: 1, raise: 1, break: 1, continue: 1 };
/* every nested sequence of a block as [key, sequence] */
QA.parts = b => b.kind === 'if' ? [['yes', b.yes || []], ['no', b.no || []]]
  : b.kind === 'switch' ? Object.entries(b.cases || {})
  : b.kind === 'loop' || b.kind === 'group' ? [['body', b.body || []]]
  : b.kind === 'try' ? [['body', b.body || []], ['catch', b.handler || []], ['finally', b.finally || []]] : [];
/* true when flow never continues past this block */
const ends = QA.ends = b => !!ENDS[b.kind]
  || ((b.kind === 'if' || b.kind === 'switch') && QA.parts(b).length > 0 && QA.parts(b).every(p => endsSeq(p[1])))
  || (b.kind === 'group' && endsSeq(b.body || []))
  || (b.kind === 'try' && (endsSeq(b.finally || []) || (endsSeq(b.body || []) && endsSeq(b.handler || []))));
const endsSeq = QA.endsSeq = seq => seq.some(ends);

QA.walk = function (seq, fn, path) {
  for (const b of seq) { fn(b, path || []); for (const [k, s] of QA.parts(b)) QA.walk(s, fn, (path || []).concat([[b, k]])); }
};
/* returns a list of problems; adds the implicit end when the function can run off its last line */
QA.prepare = function (c) {
  const errs = [], ids = new Set(), fnNeeds = { step: ['run'], if: ['test'], switch: ['pick', 'cases'], call: ['args', 'dummy', 'target'], return: ['value'], raise: ['error'] };
  if (!Array.isArray(c.flow) || !c.flow.length) return ['circuit.flow must be a non-empty list of modules'];
  if (typeof c.dummy !== 'function') errs.push('circuit.dummy(G) is missing: it must return a valid random value for every parameter');
  QA.walk(c.flow, (b, path) => {
    const at = `module "${b.id || b.title || '?'}"`;
    if (!b.id || /[#>]/.test(b.id) || b.id.startsWith('__')) errs.push(`${at}: needs an id without # or > and not starting with __`);
    if (ids.has(b.id)) errs.push(`${at}: id is used twice`);
    ids.add(b.id);
    if (!['step', 'if', 'switch', 'call', 'loop', 'try', 'group', 'return', 'raise', 'break', 'continue'].includes(b.kind)) errs.push(`${at}: unknown kind "${b.kind}"`);
    for (const f of fnNeeds[b.kind] || []) if (b[f] === undefined) errs.push(`${at}: kind "${b.kind}" needs "${f}"`);
    if (b.kind === 'loop' && !b.each && !b.while) errs.push(`${at}: a loop needs "each" or "while"`);
    if (['loop', 'group', 'try'].includes(b.kind) && !(b.body || []).length) errs.push(`${at}: "body" is empty`);
    if ((b.kind === 'break' || b.kind === 'continue') && !path.some(p => p[0].kind === 'loop')) errs.push(`${at}: "${b.kind}" outside a loop`);
    if (b.framework && !['name', 'does', 'from'].every(f => typeof b.framework[f] === 'string' && b.framework[f].trim())) errs.push(`${at}: "framework" needs "name", "does" and "from" (the file and line, or documentation page, it was read in)`);
    if (!b.title) errs.push(`${at}: needs a title`);
    else if (b.title.length > 34) errs.push(`${at}: title is ${b.title.length} characters, keep it to 34`);
    for (const [k, s] of QA.parts(b)) { const i = s.findIndex(ends); if (i >= 0 && i < s.length - 1) errs.push(`${at}: modules after "${s[i].id}" in "${k}" can never run`); }
  });
  const i = c.flow.findIndex(ends);
  if (i >= 0 && i < c.flow.length - 1) errs.push(`modules after "${c.flow[i].id}" can never run`);
  if (i < 0) c.flow.push({ id: '__end', kind: 'return', title: 'End of function', value: () => undefined, implicit: true });
  return errs;
};

const exact = (a, b) => {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const p = Object.getPrototypeOf(a); if (p !== Object.getPrototypeOf(b) || (p !== Array.prototype && p !== Object.prototype)) return false;
  const k = Object.keys(a); return k.length === Object.keys(b).length && k.every(x => x in b && exact(a[x], b[x]));
};
/* what the user chose for a sub-function: one answer, or a list with one answer per time it runs (the last one repeats) */
const answer = (o, n) => { const a = Array.isArray(o) ? o[Math.min(n, o.length - 1)] : o; return a && a.mode !== 'dummy' ? a : null; };
QA.checkOverrides = function (circuit, overrides) {
  const errs = [], calls = {};
  QA.walk(circuit.flow, (b, path) => { if (b.kind === 'call') calls[b.id] = path.some(p => p[0].kind === 'loop'); });
  for (const [id, o] of Object.entries(overrides || {})) {
    if (!(id in calls)) { errs.push(`override "${id}" is not the id of a call module`); continue; }
    if (Array.isArray(o) && !calls[id]) errs.push(`override "${id}": a list of answers only makes sense inside a loop`);
    if (Array.isArray(o) && !o.length) errs.push(`override "${id}": the list of answers is empty`);
    for (const a of [].concat(o)) if (!a || !(a.mode === 'dummy' || a.mode === 'throw' || (a.mode === 'value' && 'value' in a))) errs.push(`override "${id}": ${JSON.stringify(a)} must have mode "value" (with a value), "throw" or "dummy"`);
  }
  return errs;
};

/* ---------- running ---------- */
QA.run = function (circuit, values, opts) {
  opts = opts || {};
  const max = opts.maxSteps || 1500, over = opts.overrides || {}, T = QA.T;
  const input = clone(values), s = Object.assign({}, input);
  const steps = [], calls = [], ran = {}; let via = ['__in>' + circuit.flow[0].id]; const rounds = [];
  const LIMIT = { t: 'limit' }, NEXT = { t: 'next' };
  let last = {};   // unchanged values are shared between steps, so long loops stay fast
  const visible = () => { const o = {}; for (const k of Object.keys(s)) if (k[0] !== '_' && s[k] !== undefined && typeof s[k] !== 'function') o[k] = k in last && exact(last[k], s[k]) ? last[k] : clone(s[k]); return o; };
  last = visible();
  const open = b => {
    if (steps.length >= max) throw LIMIT;
    const r = { id: b.id, kind: b.kind, via, before: last, rounds: rounds.map(x => ({ ...x })) };
    via = []; steps.push(r); return r;
  };
  const close = r => {
    r.after = visible();
    r.changed = Object.keys(r.after).filter(k => !(k in r.before) || r.before[k] !== r.after[k] && !same(r.before[k], r.after[k]) || typeof r.before[k] !== typeof r.after[k]);
    last = r.after;
  };
  const fail = (r, e) => {
    if (e === LIMIT) throw e;
    close(r); r.error = e instanceof Error ? e : new QAError('Error', String(e));
    return { t: 'raise', error: r.error };
  };
  function seq(list) {
    let prev = null;
    for (const b of list) { if (prev) via.push(prev.id + '>' + b.id); const r = block(b); if (r.t !== 'next') return r; prev = b; }
    return NEXT;
  }
  function branch(b, key) {
    via.push(b.id + '#' + key);
    const list = QA.parts(b).find(p => p[0] === key)[1], r = seq(list);
    if (r.t === 'next') via.push(b.id + '#' + key + ':end');
    return r;
  }
  function block(b) {
    if (b.kind === 'group') return branch(b, 'body');
    if (b.kind === 'try') {
      let r = branch(b, 'body');
      if (r.t === 'raise' && b.handler && (!b.catches || b.catches(r.error, s, T))) {
        if (b.as) s[b.as] = r.error;
        via = []; r = branch(b, 'catch');
      }
      if ((b.finally || []).length) { const f = branch(b, 'finally'); if (f.t !== 'next') r = f; }
      return r;
    }
    if (b.kind === 'loop') {
      let items = null, n = 0;
      if (b.each) {
        try { const src = b.each(s, T); if (src === null || src === undefined || typeof src[Symbol.iterator] !== 'function') throw new TypeError('value cannot be looped over'); items = Array.from(src); } catch (e) { const r = open(b); return fail(r, e); }
      }
      for (;;) {
        const r = open(b); let go;
        try {
          go = items ? n < items.length : !!b.while(s, T);
          if (go && items && b.as) { if (Array.isArray(b.as)) b.as.forEach((k, i) => { s[k] = items[n][i]; }); else s[b.as] = items[n]; }
        } catch (e) { return fail(r, e); }
        r.branch = go ? 'body' : 'done'; r.round = n + 1; r.of = items ? items.length : null; close(r);
        if (!go) { via.push(b.id + '#done'); return NEXT; }
        rounds.push({ id: b.id, n: n + 1, of: r.of });
        const x = branch(b, 'body'); rounds.pop(); n++;
        if (x.t === 'break') { via = []; return NEXT; }
        if (x.t === 'continue') { via = []; continue; }
        if (x.t !== 'next') return x;
      }
    }
    const r = open(b);
    try {
      switch (b.kind) {
        case 'step': b.run(s, T); close(r); return NEXT;
        case 'if': r.branch = b.test(s, T) ? 'yes' : 'no'; break;
        case 'switch': r.branch = String(b.pick(s, T)); if (!Object.prototype.hasOwnProperty.call(b.cases, r.branch)) throw new Error(`no case "${r.branch}" in module ${b.id}`); break;
        case 'call': {
          r.args = clone(b.args(s, T)); ran[b.id] = (ran[b.id] || 0) + 1; const o = answer(over[b.id], ran[b.id] - 1), log = { id: b.id, target: b.target, jsTarget: b.jsTarget, async: !!b.async, args: r.args }; calls.push(log);
          r.source = o ? 'yours' : 'dummy';
          try {
            if (o && o.mode === 'throw') throw new QAError(o.type || 'Error', o.message);
            r.ret = o ? clone(o.value) : b.dummy(r.args, s, T);
          } catch (e) { if (e instanceof QAError) log.error = { type: e.name, message: e.message }; throw e; }
          log.ret = clone(r.ret);
          if (b.assign) b.assign(s, r.ret, T); else if (b.writes && b.writes[0]) s[b.writes[0]] = r.ret;
          r.ret = clone(r.ret); close(r); return NEXT;
        }
        case 'return': { const v = b.value(s, T); r.out = clone(v); r.live = v; close(r); return { t: 'return', value: r.out }; }
        case 'raise': throw b.error(s, T);
        default: close(r); return { t: b.kind };
      }
      close(r);
    } catch (e) { return fail(r, e); }
    return branch(b, r.branch);
  }
  let out;
  try { out = seq(circuit.flow); } catch (e) { if (e !== LIMIT) throw e; out = { t: 'limit' }; }
  steps.forEach(r => { if (!r.after) { r.after = r.before; r.changed = []; } delete r.live; });
  return { steps, calls, outcome: out, inputsAfter: input };
};

root.QA = QA;
if (typeof module !== 'undefined' && module.exports) module.exports = QA;
})(typeof window !== 'undefined' ? window : globalThis);
