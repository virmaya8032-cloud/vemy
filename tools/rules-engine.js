// A small interpreter for Cloud Firestore Security Rules (rules_version 2), used to test
// firestore.rules without the Firebase emulator. It supports the subset this project uses:
// nested match blocks with {var} / {var=**} segments, functions with let, allow statements,
// get/exists/getAfter/existsAfter (with Firestore's 10/20 call limits), maps, lists, sets,
// strings (matches/size/split/lower), timestamps/durations, `in`, `is`, map diff helpers.
// Evaluation errors make a rule false, like Firestore. It is a test tool, not a sandbox.

export class RuleError extends Error {}

// ---------------------------------------------------------------- values
export class Timestamp {
  constructor(ms) { this.ms = ms; }
  toMillis() { return this.ms; }
}
export class Duration { constructor(ms) { this.ms = ms; } }
export class RPath {
  constructor(segs) { this.segs = segs; }
  toString() { return this.segs.join('/'); }
}
class RSet { constructor(items) { this.items = items; } }

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Timestamp) && !(v instanceof Duration) && !(v instanceof RPath) && !(v instanceof RSet);
const listOf = (v) => (v instanceof RSet ? v.items : Array.isArray(v) ? v : null);
function eq(a, b) {
  if (a instanceof Timestamp && b instanceof Timestamp) return a.ms === b.ms;
  if (a instanceof Duration && b instanceof Duration) return a.ms === b.ms;
  if (a instanceof RPath && b instanceof RPath) return a.toString() === b.toString();
  const la = listOf(a); const lb = listOf(b);
  if (la && lb) {
    if (a instanceof RSet || b instanceof RSet) return la.length === lb.length && la.every((x) => lb.some((y) => eq(x, y)));
    return la.length === lb.length && la.every((x, i) => eq(x, lb[i]));
  }
  if (isMap(a) && isMap(b)) {
    const ka = Object.keys(a); const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && eq(a[k], b[k]));
  }
  if (a instanceof RBytes && b instanceof RBytes) return a.b64 === b.b64;
  return a === b;
}
function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (a instanceof Timestamp && b instanceof Timestamp) return a.ms - b.ms;
  if (a instanceof Duration && b instanceof Duration) return a.ms - b.ms;
  throw new RuleError(`cannot compare ${typeName(a)} and ${typeName(b)}`);
}
/** Bytes values (stored as { __bytes: base64 }). */
export class RBytes { constructor(b64) { this.b64 = b64; this.len = Buffer.from(b64, 'base64').length; } }
function typeName(v) {
  if (v === null) return 'null';
  if (v instanceof RBytes) return 'bytes';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (Array.isArray(v)) return 'list';
  if (v instanceof RSet) return 'set';
  if (v instanceof Timestamp) return 'timestamp';
  if (v instanceof Duration) return 'duration';
  if (v instanceof RPath) return 'path';
  return 'map';
}
/** Stored data -> rule values: {__ts: ms} markers become timestamps. */
export function toRuleValue(v) {
  if (v === undefined) return undefined;
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && '__ts' in v) return new Timestamp(v.__ts);
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && '__bytes' in v) return new RBytes(v.__bytes);
  if (Array.isArray(v)) return v.map(toRuleValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toRuleValue(x)]));
  return v;
}

// ---------------------------------------------------------------- tokenizer
const PUNCT = ['||', '&&', '==', '!=', '<=', '>=', '<', '>', '!', '+', '-', '*', '/', '%', '(', ')', '[', ']', '{', '}', ',', '.', ';', ':', '=', '?', '$'];
function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) { i = src.indexOf('*/', i + 2) + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      let s = '';
      while (src[j] !== c) {
        if (src[j] === '\\') { const n = src[j + 1]; s += n === 'n' ? '\n' : n === 't' ? '\t' : n; j += 2; } else { s += src[j]; j++; }
        if (j >= src.length) throw new Error('unterminated string');
      }
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = src.slice(i).match(/^\d+(\.\d+)?/);
      out.push({ t: 'num', v: Number(m[0]), float: !!m[1] });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = src.slice(i).match(/^[A-Za-z_][\w]*/);
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (!p) throw new Error(`unexpected character ${c} at ${i}`);
    out.push({ t: 'p', v: p });
    i += p.length;
  }
  out.push({ t: 'eof' });
  return out;
}

// ---------------------------------------------------------------- parser
export function parseRules(src) {
  const toks = tokenize(src);
  let k = 0;
  const peek = (o = 0) => toks[k + o];
  const isP = (v, o = 0) => peek(o).t === 'p' && peek(o).v === v;
  const isId = (v, o = 0) => peek(o).t === 'id' && peek(o).v === v;
  const expectP = (v) => { if (!isP(v)) throw new Error(`expected '${v}' but got ${JSON.stringify(peek())} near token ${k}`); return toks[k++]; };
  const expectId = (v) => { if (peek().t !== 'id' || (v && peek().v !== v)) throw new Error(`expected ${v || 'identifier'} near token ${k}: ${JSON.stringify(peek())}`); return toks[k++].v; };

  function parsePattern() {
    const segs = [];
    while (isP('/')) {
      k++;
      if (isP('{')) {
        k++;
        const name = expectId();
        let rec = false;
        if (isP('=')) { k++; expectP('*'); expectP('*'); rec = true; }
        expectP('}');
        segs.push({ v: name, rec });
      } else {
        segs.push({ lit: expectId() });
      }
    }
    return segs;
  }
  function parseBlock() {
    const block = { functions: {}, allows: [], matches: [] };
    expectP('{');
    while (!isP('}')) {
      if (isId('match')) {
        k++;
        const pattern = parsePattern();
        const inner = parseBlock();
        block.matches.push({ pattern, ...inner });
      } else if (isId('function')) {
        k++;
        const name = expectId();
        expectP('(');
        const params = [];
        while (!isP(')')) { params.push(expectId()); if (isP(',')) k++; }
        expectP(')');
        expectP('{');
        const lets = [];
        while (isId('let')) { k++; const n = expectId(); expectP('='); lets.push([n, parseExpr()]); expectP(';'); }
        expectId('return');
        const body = parseExpr();
        if (isP(';')) k++;
        expectP('}');
        block.functions[name] = { params, lets, body };
      } else if (isId('allow')) {
        k++;
        const methods = [];
        while (peek().t === 'id' && peek().v !== 'if') { methods.push(expectId()); if (isP(',')) k++; else break; }
        let cond = { k: 'lit', v: true };
        if (isP(':')) { k++; expectId('if'); cond = parseExpr(); }
        expectP(';');
        block.allows.push({ methods, cond });
      } else throw new Error(`unexpected ${JSON.stringify(peek())}`);
    }
    expectP('}');
    return block;
  }

  // expressions (lowest to highest precedence)
  function parseExpr() { return parseTernary(); }
  function parseTernary() {
    const c = parseOr();
    if (isP('?')) { k++; const a = parseExpr(); expectP(':'); const b = parseExpr(); return { k: 'tern', c, a, b }; }
    return c;
  }
  function parseOr() { let l = parseAnd(); while (isP('||')) { k++; l = { k: 'or', l, r: parseAnd() }; } return l; }
  function parseAnd() { let l = parseCmp(); while (isP('&&')) { k++; l = { k: 'and', l, r: parseCmp() }; } return l; }
  function parseCmp() {
    let l = parseAdd();
    for (;;) {
      if (['==', '!=', '<', '<=', '>', '>='].some((o) => isP(o))) { const op = toks[k++].v; l = { k: 'bin', op, l, r: parseAdd() }; } else if (isId('in')) { k++; l = { k: 'bin', op: 'in', l, r: parseAdd() }; } else if (isId('is')) { k++; l = { k: 'is', l, type: expectId() }; } else return l;
    }
  }
  function parseAdd() { let l = parseMul(); while (isP('+') || isP('-')) { const op = toks[k++].v; l = { k: 'bin', op, l, r: parseMul() }; } return l; }
  function parseMul() { let l = parseUnary(); while (isP('*') || (isP('/') && !isPathStart()) || isP('%')) { const op = toks[k++].v; l = { k: 'bin', op, l, r: parseUnary() }; } return l; }
  function isPathStart() { return false; }
  function parseUnary() {
    if (isP('!')) { k++; return { k: 'not', e: parseUnary() }; }
    if (isP('-')) { k++; return { k: 'neg', e: parseUnary() }; }
    return parsePostfix();
  }
  function parsePostfix() {
    let e = parsePrimary();
    for (;;) {
      if (isP('.')) {
        k++;
        const name = expectId();
        if (isP('(')) { k++; const args = parseArgs(')'); e = { k: 'method', obj: e, name, args }; } else e = { k: 'member', obj: e, name };
      } else if (isP('[')) {
        k++; const idx = parseExpr();
        if (isP(':')) { k++; const end = parseExpr(); expectP(']'); e = { k: 'slice', obj: e, idx, end }; } else { expectP(']'); e = { k: 'index', obj: e, idx }; }
      } else return e;
    }
  }
  function parseArgs(close) { const args = []; while (!isP(close)) { args.push(parseExpr()); if (isP(',')) k++; } expectP(close); return args; }
  function parsePrimary() {
    const t = peek();
    if (t.t === 'num') { k++; return { k: 'lit', v: t.v, float: t.float }; }
    if (t.t === 'str') { k++; return { k: 'lit', v: t.v }; }
    if (isP('(')) { k++; const e = parseExpr(); expectP(')'); return e; }
    if (isP('[')) { k++; return { k: 'list', items: parseArgs(']') }; }
    if (isP('{')) {
      k++;
      const entries = [];
      while (!isP('}')) { const key = peek().t === 'str' ? toks[k++].v : expectId(); expectP(':'); entries.push([key, parseExpr()]); if (isP(',')) k++; }
      expectP('}');
      return { k: 'map', entries };
    }
    if (isP('/')) {
      // path literal: /databases/$(database)/documents/users/$(uid)
      const segs = [];
      while (isP('/')) {
        k++;
        if (isP('$')) { k++; expectP('('); segs.push({ e: parseExpr() }); expectP(')'); } else if (isP('(')) { k++; segs.push({ e: parseExpr() }); expectP(')'); } else segs.push({ lit: expectId() });
      }
      return { k: 'path', segs };
    }
    if (t.t === 'id') {
      k++;
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (isP('(')) { k++; return { k: 'call', name: t.v, args: parseArgs(')') }; }
      return { k: 'var', name: t.v };
    }
    throw new Error(`unexpected token ${JSON.stringify(t)} at ${k}`);
  }

  if (isId('rules_version')) { k++; expectP('='); k++; expectP(';'); }
  expectId('service');
  expectId('cloud'); expectP('.'); expectId('firestore');
  const root = parseBlock();
  return root;
}

// ---------------------------------------------------------------- evaluation
const METHOD_GROUPS = { read: ['get', 'list'], write: ['create', 'update', 'delete'] };
const allowsMethod = (methods, m) => methods.some((x) => x === m || METHOD_GROUPS[x]?.includes(m));

export class RulesEngine {
  constructor(src) { this.root = parseRules(src); }

  /** All (block, vars, scopeChain) whose full pattern matches the document path. */
  _matches(docSegs, { groupOnly = false } = {}) {
    const out = [];
    const walk = (block, rest, vars, scopes, pattern, recursiveStart) => {
      for (const m of block.matches) {
        const tryMatch = (segs, i, v) => {
          // returns list of [remaining segments, vars]
          if (i === m.pattern.length) return [[segs, v]];
          const p = m.pattern[i];
          if (p.rec) {
            const res = [];
            for (let n = 0; n <= segs.length; n++) res.push(...tryMatch(segs.slice(n), i + 1, { ...v, [p.v]: new RPath(segs.slice(0, n)) }));
            return res;
          }
          if (!segs.length) return [];
          if (p.lit !== undefined) return p.lit === segs[0] ? tryMatch(segs.slice(1), i + 1, v) : [];
          return tryMatch(segs.slice(1), i + 1, { ...v, [p.v]: segs[0] });
        };
        for (const [remaining, v] of tryMatch(rest, 0, vars)) {
          const rec = recursiveStart || !!m.pattern[0]?.rec;
          const scope = [...scopes, m];
          if (!remaining.length) out.push({ block: m, vars: v, scopes: scope, recursive: !!rec });
          walk(m, remaining, v, scope, [...pattern, ...m.pattern], rec);
        }
      }
    };
    // The root block is "match /databases/{database}/documents".
    const full = ['databases', '(default)', 'documents', ...docSegs];
    walk(this.root, full, {}, [this.root], [], false);
    return groupOnly ? out.filter((x) => x.recursive) : out;
  }

  /**
   * ctx: { method, path (array of segments), auth, time (ms), resource (data or null),
   *        request (data for create/update), read(pathSegs, after) -> data|null, groupOnly }
   * Returns { allowed, reason }.
   */
  /** Diagnostics: which top-level "&&" term failed (1-based), for readable denial messages. */
  _firstFalse(cond, ctx, f) {
    const terms = [];
    const flat = (n) => { if (n.k === 'and') { flat(n.l); flat(n.r); } else terms.push(n); };
    flat(cond);
    if (terms.length < 2) return '';
    const counter = { seen: new Set(), limit: 1000 };
    for (let i = 0; i < terms.length; i++) {
      let v;
      try { v = this._eval(terms[i], this._env(ctx, f, counter)); } catch (e) { return ` (term ${i + 1}: ${e.message})`; }
      if (v !== true) return ` (term ${i + 1} of ${terms.length})`;
    }
    return '';
  }

  evaluate(ctx) {
    const found = this._matches(ctx.path, { groupOnly: ctx.groupOnly });
    const reasons = [];
    const counter = { seen: ctx.accessCache || new Set(), limit: ctx.batchSize > 1 ? 20 : 10 };
    for (const f of found) {
      for (const a of f.block.allows) {
        if (!allowsMethod(a.methods, ctx.method)) continue;
        try {
          const v = this._eval(a.cond, this._env(ctx, f, counter));
          if (v === true) return { allowed: true };
          reasons.push(`condition false${this._firstFalse(a.cond, ctx, f)}`);
        } catch (e) {
          reasons.push(`error: ${e.message}`);
        }
      }
    }
    return { allowed: false, reason: reasons.join('; ') || 'no matching allow' };
  }

  _env(ctx, f, counter) {
    const funcs = {};
    for (const s of f.scopes) Object.assign(funcs, s.functions);
    const time = new Timestamp(ctx.time);
    const docName = (segs) => new RPath(['databases', '(default)', 'documents', ...segs]);
    const resource = ctx.resource == null ? null : { data: toRuleValue(ctx.resource), id: ctx.path[ctx.path.length - 1], __name__: docName(ctx.path) };
    const request = {
      auth: ctx.auth ? { uid: ctx.auth.uid, token: toRuleValue(ctx.auth.token || {}) } : null,
      time,
      method: ctx.method,
      path: docName(ctx.path),
      resource: ctx.request === undefined ? null : { data: toRuleValue(ctx.request), id: ctx.path[ctx.path.length - 1], __name__: docName(ctx.path) },
    };
    return { vars: { ...f.vars, database: '(default)', request, resource }, funcs, ctx, counter };
  }

  _doc(env, pathVal, after) {
    if (!(pathVal instanceof RPath)) throw new RuleError('get() needs a path');
    const segs = pathVal.segs;
    // Repeated access to the same document is cached by Firestore and counted once.
    env.counter.seen.add(`${after ? 'after:' : ''}${segs.join('/')}`);
    if (env.counter.seen.size > env.counter.limit) throw new RuleError(`too many get/exists calls (limit ${env.counter.limit})`);
    const i = segs.indexOf('documents');
    const docSegs = segs.slice(i + 1);
    const data = env.ctx.read(docSegs, after);
    return data == null ? null : { data: toRuleValue(data), id: docSegs[docSegs.length - 1], __name__: pathVal };
  }

  _eval(n, env) {
    const ev = (x) => this._eval(x, env);
    switch (n.k) {
      case 'lit': return n.v;
      case 'list': return n.items.map(ev);
      case 'map': return Object.fromEntries(n.entries.map(([key, e]) => [key, ev(e)]));
      case 'path': return new RPath(n.segs.flatMap((s) => (s.lit !== undefined ? [s.lit] : String(ev(s.e) instanceof RPath ? ev(s.e).segs.join('/') : ev(s.e)).split('/'))));
      case 'var': {
        if (n.name in env.vars) return env.vars[n.name];
        if (['duration', 'timestamp', 'math', 'string', 'int', 'float'].includes(n.name)) return { __ns: n.name };
        throw new RuleError(`unknown variable ${n.name}`);
      }
      case 'tern': return ev(n.c) === true ? ev(n.a) : ev(n.b);
      case 'or': {
        let lerr = null;
        try { if (ev(n.l) === true) return true; } catch (e) { lerr = e; }
        const r = ev(n.r);
        if (r === true) return true;
        if (lerr) throw lerr;
        return false;
      }
      case 'and': {
        let l;
        try { l = ev(n.l); } catch (e) {
          let r;
          try { r = ev(n.r); } catch { throw e; }
          if (r === false) return false;
          throw e;
        }
        if (l !== true) return false;
        return ev(n.r) === true;
      }
      case 'not': { const v = ev(n.e); if (typeof v !== 'boolean') throw new RuleError('! needs bool'); return !v; }
      case 'neg': return -ev(n.e);
      case 'is': {
        const v = ev(n.l);
        const t = typeName(v);
        if (n.type === 'number') return t === 'int' || t === 'float';
        if (n.type === 'float') return t === 'float';
        if (n.type === 'list') return t === 'list';
        return t === n.type;
      }
      case 'bin': {
        const l = ev(n.l);
        const r = ev(n.r);
        switch (n.op) {
          case '==': return eq(l, r);
          case '!=': return !eq(l, r);
          case '<': return cmp(l, r) < 0;
          case '<=': return cmp(l, r) <= 0;
          case '>': return cmp(l, r) > 0;
          case '>=': return cmp(l, r) >= 0;
          case 'in': {
            if (isMap(r)) return typeof l === 'string' && l in r;
            const list = listOf(r);
            if (!list) throw new RuleError('in needs a list, set or map');
            return list.some((x) => eq(x, l));
          }
          case '+':
            if (typeof l === 'string' && typeof r === 'string') return l + r;
            if (typeof l === 'number' && typeof r === 'number') return l + r;
            if (Array.isArray(l) && Array.isArray(r)) return [...l, ...r];
            if (l instanceof Timestamp && r instanceof Duration) return new Timestamp(l.ms + r.ms);
            throw new RuleError(`bad + operands ${typeName(l)} ${typeName(r)}`);
          case '-':
            if (typeof l === 'number' && typeof r === 'number') return l - r;
            if (l instanceof Timestamp && r instanceof Duration) return new Timestamp(l.ms - r.ms);
            if (l instanceof Timestamp && r instanceof Timestamp) return new Duration(l.ms - r.ms);
            throw new RuleError('bad - operands');
          case '*': if (typeof l === 'number' && typeof r === 'number') return l * r; throw new RuleError('bad *');
          case '/': if (typeof l === 'number' && typeof r === 'number') { if (r === 0) throw new RuleError('divide by zero'); return Number.isInteger(l) && Number.isInteger(r) ? Math.trunc(l / r) : l / r; } throw new RuleError('bad /');
          case '%': if (typeof l === 'number' && typeof r === 'number') return l % r; throw new RuleError('bad %');
          default: throw new RuleError(`op ${n.op}`);
        }
      }
      case 'member': {
        const o = ev(n.obj);
        if (o === null || o === undefined) throw new RuleError(`null value has no field ${n.name}`);
        if (o.__ns) throw new RuleError(`${o.__ns}.${n.name} is not a value`);
        if (o instanceof Timestamp || o instanceof Duration) throw new RuleError('no fields on timestamps');
        if (!isMap(o)) throw new RuleError(`${typeName(o)} has no field ${n.name}`);
        if (!(n.name in o) || o[n.name] === undefined) throw new RuleError(`missing field ${n.name}`);
        return o[n.name];
      }
      case 'index': {
        const o = ev(n.obj);
        const i = ev(n.idx);
        if (Array.isArray(o)) { if (typeof i !== 'number' || i < 0 || i >= o.length) throw new RuleError('index out of range'); return o[i]; }
        if (isMap(o)) { if (typeof i !== 'string' || !(i in o)) throw new RuleError(`missing key ${i}`); return o[i]; }
        throw new RuleError('cannot index');
      }
      case 'slice': { // list[i:j] (as in Firestore rules)
        const o = ev(n.obj); const i = ev(n.idx); const j = ev(n.end);
        if (!Array.isArray(o) || typeof i !== 'number' || typeof j !== 'number') throw new RuleError('cannot slice');
        return o.slice(i, j);
      }
      case 'call': return this._call(n, env);
      case 'method': return this._method(n, env);
      default: throw new RuleError(`node ${n.k}`);
    }
  }

  _call(n, env) {
    const args = () => n.args.map((a) => this._eval(a, env));
    switch (n.name) {
      case 'get': { const d = this._doc(env, args()[0], false); if (!d) throw new RuleError('get() of a missing document'); return d; }
      case 'getAfter': { const d = this._doc(env, args()[0], true); if (!d) throw new RuleError('getAfter() of a missing document'); return d; }
      case 'exists': return !!this._doc(env, args()[0], false);
      case 'existsAfter': return !!this._doc(env, args()[0], true);
      case 'int': { const v = args()[0]; const x = typeof v === 'string' ? Number.parseInt(v, 10) : Math.trunc(v); if (!Number.isFinite(x)) throw new RuleError('bad int'); return x; }
      case 'float': return Number(args()[0]);
      case 'string': return String(args()[0]);
      case 'debug': return args()[0];
      default: {
        const fn = env.funcs[n.name];
        if (!fn) throw new RuleError(`unknown function ${n.name}`);
        const vals = args();
        const vars = { ...env.vars };
        fn.params.forEach((p, i) => { vars[p] = vals[i]; });
        const inner = { ...env, vars };
        for (const [name, e] of fn.lets) inner.vars[name] = this._eval(e, inner);
        return this._eval(fn.body, inner);
      }
    }
  }

  _method(n, env) {
    const objNode = n.obj;
    // namespaces: duration.value(), timestamp.value(), math.abs()
    if (objNode.k === 'var' && ['duration', 'timestamp', 'math'].includes(objNode.name) && !(objNode.name in env.vars)) {
      const a = n.args.map((x) => this._eval(x, env));
      if (objNode.name === 'duration' && n.name === 'value') {
        const unit = { w: 604800000, d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1, ns: 1e-6 }[a[1]];
        if (unit === undefined) throw new RuleError('bad duration unit');
        return new Duration(a[0] * unit);
      }
      if (objNode.name === 'timestamp' && n.name === 'value') return new Timestamp(a[0]);
      if (objNode.name === 'math' && n.name === 'abs') return Math.abs(a[0]);
      throw new RuleError(`unknown ${objNode.name}.${n.name}`);
    }
    const o = this._eval(objNode, env);
    const a = n.args.map((x) => this._eval(x, env));
    const list = listOf(o);
    if (typeof o === 'string') {
      switch (n.name) {
        case 'size': return o.length;
        case 'matches': return new RegExp(`^(?:${a[0]})$`, 'u').test(o);
        case 'lower': return o.toLowerCase();
        case 'upper': return o.toUpperCase();
        case 'split': return o.split(a[0]);
        case 'trim': return o.trim();
        default: throw new RuleError(`string.${n.name}`);
      }
    }
    if (list) {
      switch (n.name) {
        case 'size': return list.length;
        case 'hasAll': return (listOf(a[0]) || []).every((x) => list.some((y) => eq(x, y)));
        case 'hasAny': return (listOf(a[0]) || []).some((x) => list.some((y) => eq(x, y)));
        case 'hasOnly': return list.every((x) => (listOf(a[0]) || []).some((y) => eq(x, y)));
        case 'toSet': return new RSet([...list]);
        case 'join': return list.join(a[0]);
        case 'concat': return [...list, ...(listOf(a[0]) || [])];
        case 'removeAll': return list.filter((x) => !(listOf(a[0]) || []).some((y) => eq(x, y)));
        default: throw new RuleError(`list.${n.name}`);
      }
    }
    if (o instanceof RBytes) {
      if (n.name === 'size') return o.len;
      throw new RuleError(`bytes.${n.name}`);
    }
    if (o instanceof Timestamp) {
      if (n.name === 'toMillis') return o.ms;
      throw new RuleError(`timestamp.${n.name}`);
    }
    if (o instanceof Duration) {
      if (n.name === 'toMillis') return o.ms;
      throw new RuleError(`duration.${n.name}`);
    }
    if (isMap(o)) {
      switch (n.name) {
        case 'keys': return Object.keys(o).filter((k) => o[k] !== undefined);
        case 'values': return Object.values(o);
        case 'size': return Object.keys(o).length;
        case 'get': {
          const keys = Array.isArray(a[0]) ? a[0] : [a[0]];
          let cur = o;
          for (const key of keys) { if (!isMap(cur) || !(key in cur)) return a[1]; cur = cur[key]; }
          return cur;
        }
        case 'diff': {
          const other = a[0] || {};
          const ka = Object.keys(o); const kb = Object.keys(other);
          const added = ka.filter((k) => !(k in other));
          const removed = kb.filter((k) => !(k in o));
          const changed = ka.filter((k) => k in other && !eq(o[k], other[k]));
          return { __diff: true, added, removed, changed };
        }
        default:
          if (o.__diff) {
            if (n.name === 'affectedKeys') return new RSet([...o.added, ...o.removed, ...o.changed]);
            if (n.name === 'changedKeys') return new RSet(o.changed);
            if (n.name === 'addedKeys') return new RSet(o.added);
            if (n.name === 'removedKeys') return new RSet(o.removed);
          }
          throw new RuleError(`map.${n.name}`);
      }
    }
    if (o instanceof RPath) {
      if (n.name === 'split') return o.segs;
      throw new RuleError(`path.${n.name}`);
    }
    throw new RuleError(`cannot call ${n.name} on ${typeName(o)}`);
  }
}
