// An in-memory stand-in for the parts of the firebase-admin Firestore API this app uses.
// It deliberately copies Firestore's sharp edges so tests catch production failures:
//  - queries that need a composite index throw unless firestore.indexes.json declares it
//  - documents without an orderBy field are left out of results
//  - transactions must do all reads before any write
//  - `in` / `array-contains-any` take at most 30 values
import fs from 'node:fs';
import crypto from 'node:crypto';

const DELETE = Symbol('delete');
/** Server time used for serverTimestamp(); tests may pin it. Timestamps are stored as { __ts: ms }. */
export const clock = { now: () => Date.now() };
const isTs = (v) => v && typeof v === 'object' && !Array.isArray(v) && '__ts' in v && Object.keys(v).length === 1;
class Sentinel { constructor(kind, value) { this.kind = kind; this.value = value; } }
export const FieldValue = {
  increment: (n) => new Sentinel('inc', n),
  arrayUnion: (...v) => new Sentinel('union', v),
  arrayRemove: (...v) => new Sentinel('remove', v),
  delete: () => new Sentinel('delete'),
  serverTimestamp: () => new Sentinel('ts'),
};

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const getPath = (obj, field) => field.split('.').reduce((o, k) => (o && typeof o === 'object' && k in o ? o[k] : undefined), obj);
function setPath(obj, field, value) {
  const keys = field.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) { if (typeof o[k] !== 'object' || o[k] === null) o[k] = {}; o = o[k]; }
  const last = keys[keys.length - 1];
  if (value === DELETE) delete o[last]; else o[last] = value;
}
function applySentinel(current, v) {
  // like Firestore: field values (e.g. serverTimestamp) also work inside nested maps
  if (v && typeof v === 'object' && !(v instanceof Sentinel) && !Array.isArray(v) && !(v instanceof Uint8Array) && Object.values(v).some((x) => x instanceof Sentinel || (x && typeof x === 'object' && !Array.isArray(x)))) {
    const out = {};
    for (const [k, x] of Object.entries(v)) { const r = applySentinel(undefined, x); if (r !== DELETE) out[k] = r; }
    return out;
  }
  if (!(v instanceof Sentinel)) return clone(v);
  if (v.kind === 'inc') return (typeof current === 'number' ? current : 0) + v.value;
  if (v.kind === 'union') { const a = Array.isArray(current) ? [...current] : []; for (const x of v.value) if (!a.some((y) => JSON.stringify(y) === JSON.stringify(x))) a.push(x); return a; }
  if (v.kind === 'remove') return (Array.isArray(current) ? current : []).filter((y) => !v.value.some((x) => JSON.stringify(x) === JSON.stringify(y)));
  if (v.kind === 'delete') return DELETE;
  if (v.kind === 'ts') return { __ts: clock.now() };
  throw new Error('bad sentinel');
}
function cmp(a, b) {
  const rank = (x) => (x === null ? 0 : typeof x === 'boolean' ? 1 : typeof x === 'number' ? 2 : isTs(x) ? 2.5 : typeof x === 'string' ? 3 : 4);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (isTs(a)) return a.__ts - b.__ts;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
function validateData(data, where) {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) throw new Error(`Firestore rejects undefined values (field "${k}" in ${where}).`);
    if (v && typeof v === 'object' && !(v instanceof Sentinel) && !Array.isArray(v)) validateData(v, where);
  }
}

class DocSnapshot {
  constructor(ref, data) { this.ref = ref; this.id = ref.id; this._d = data; }
  get exists() { return this._d !== undefined; }
  data() { return clone(this._d); }
  get(field) { return clone(getPath(this._d, field)); }
}

export class FakeFirestore {
  constructor({ indexesFile } = {}) {
    this.docs = new Map(); // path -> data
    const cfg = indexesFile ? JSON.parse(fs.readFileSync(indexesFile, 'utf8')) : { indexes: [], fieldOverrides: [] };
    this.indexes = cfg.indexes || [];
    this.overrides = cfg.fieldOverrides || [];
    this.reads = 0;
    this.writes = 0;
  }
  collection(path) { return new CollectionRef(this, path); }
  collectionGroup(id) { return new Query(this, { group: id }); }
  doc(path) { const i = path.lastIndexOf('/'); return new DocRef(this, path.slice(0, i), path.slice(i + 1)); }
  batch() { return new Batch(this); }
  async getAll(...refs) { return refs.map((r) => this._read(r)); }
  async runTransaction(fn) {
    const t = new Transaction(this);
    const out = await fn(t);
    t._commit();
    return out;
  }
  _read(ref) { this.reads++; return new DocSnapshot(ref, clone(this.docs.get(ref.path))); }
  _write(ref, kind, data, opts = {}) {
    this.writes++;
    const cur = this.docs.get(ref.path);
    if (kind === 'delete') { this.docs.delete(ref.path); return; }
    validateData(data, ref.path);
    if (kind === 'create' && cur !== undefined) { const e = new Error(`6 ALREADY_EXISTS: ${ref.path}`); e.code = 6; throw e; }
    if (kind === 'update' && cur === undefined) { const e = new Error(`5 NOT_FOUND: ${ref.path}`); e.code = 5; throw e; }
    let next;
    if (kind === 'set' && !opts.merge) next = {};
    else next = clone(cur) || {};
    if (kind === 'update') {
      for (const [k, v] of Object.entries(data)) setPath(next, k, applySentinel(getPath(next, k), v));
    } else {
      const walk = (target, src) => {
        for (const [k, v] of Object.entries(src)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Sentinel) && opts.merge) {
            if (typeof target[k] !== 'object' || target[k] === null) target[k] = {};
            walk(target[k], v);
          } else {
            const val = applySentinel(target[k], v);
            if (val === DELETE) delete target[k]; else target[k] = val;
          }
        }
      };
      walk(next, data);
    }
    this.docs.set(ref.path, next);
  }

  /** Throw like Firestore when a query needs a composite index that is not declared. */
  _checkIndex(q) {
    const eq = [];
    const ineq = [];
    for (const f of q.filters) {
      if (['==', 'in', 'array-contains', 'array-contains-any'].includes(f.op)) eq.push(f);
      else ineq.push(f);
    }
    const orders = [...q.orders];
    if (ineq.length && !orders.some((o) => o.field === ineq[0].field)) orders.unshift({ field: ineq[0].field, dir: 'asc' });
    if (ineq.length && orders[0].field !== ineq[0].field) throw new Error(`Firestore: the first orderBy must be the inequality field "${ineq[0].field}".`);
    const eqFields = [...new Set(eq.map((f) => f.field))];
    if (q.group) {
      // Collection-group queries need collection-group single-field indexes, which are off by default.
      for (const f of [...eqFields, ...ineq.map((x) => x.field)]) {
        const ok = this.overrides.some((o) => o.collectionGroup === q.group && o.fieldPath === f && o.indexes.some((i) => i.queryScope === 'COLLECTION_GROUP'));
        if (!ok && !orders.length) throw new Error(`FAILED_PRECONDITION: collection group "${q.group}" needs a COLLECTION_GROUP single-field index on "${f}".`);
      }
    }
    if (!orders.length) return; // equality-only queries merge single-field indexes
    if (!eqFields.length && orders.length === 1) return;
    const scope = q.group ? 'COLLECTION_GROUP' : 'COLLECTION';
    const coll = q.group || q.path.split('/').pop();
    const want = [
      ...eqFields.map((f) => ({ f, kind: eq.find((x) => x.field === f).op.startsWith('array') ? 'CONTAINS' : 'EQ' })),
      ...orders.map((o) => ({ f: o.field, kind: o.dir === 'desc' ? 'DESCENDING' : 'ASCENDING' })),
    ];
    const ok = this.indexes.some((ix) => {
      if (ix.collectionGroup !== coll || (ix.queryScope || 'COLLECTION') !== scope) return false;
      const fields = ix.fields.filter((f) => f.fieldPath !== '__name__');
      if (fields.length !== want.length) return false;
      const head = fields.slice(0, eqFields.length);
      const tail = fields.slice(eqFields.length);
      const headOk = want.slice(0, eqFields.length).every((w) => head.some((h) => h.fieldPath === w.f
        && (w.kind === 'CONTAINS' ? h.arrayConfig === 'CONTAINS' : !!h.order)));
      const tailOk = want.slice(eqFields.length).every((w, i) => tail[i].fieldPath === w.f && tail[i].order === w.kind);
      return headOk && tailOk;
    });
    if (!ok) {
      throw Object.assign(new Error(`FAILED_PRECONDITION: The query requires an index (${scope} ${coll}: ${want.map((w) => `${w.f} ${w.kind}`)
        .join(', ')}).`), { code: 'failed-precondition' });
    }
  }
}

class DocRef {
  constructor(db, parentPath, id) { this.db = db; this.id = id; this.path = `${parentPath}/${id}`; this.parentPath = parentPath; }
  get parent() { return new CollectionRef(this.db, this.parentPath); }
  collection(name) { return new CollectionRef(this.db, `${this.path}/${name}`); }
  async get() { return this.db._read(this); }
  async set(data, opts) { this.db._write(this, 'set', data, opts); }
  async create(data) { this.db._write(this, 'create', data); }
  async update(data) { this.db._write(this, 'update', data); }
  async delete() { this.db._write(this, 'delete'); }
  isEqual(o) { return o.path === this.path; }
}

class Query {
  constructor(db, { path = null, group = null, filters = [], orders = [], lim = null, off = 0, after = null }) {
    Object.assign(this, { db, path, group, filters, orders, lim, off, after });
  }
  _with(p) { return new Query(this.db, { ...this, ...p, db: this.db }); }
  where(field, op, value) {
    if ((op === 'in' || op === 'array-contains-any' || op === 'not-in') && (!Array.isArray(value) || value.length > 30 || !value.length)) {
      throw new Error(`Firestore: '${op}' needs 1-30 values (got ${Array.isArray(value) ? value.length : typeof value}).`);
    }
    if (value === undefined) throw new Error(`Firestore: where("${field}") value is undefined.`);
    return this._with({ filters: [...this.filters, { field, op, value }] });
  }
  orderBy(field, dir = 'asc') { return this._with({ orders: [...this.orders, { field, dir }] }); }
  limit(n) { return this._with({ lim: n }); }
  offset(n) { return this._with({ off: n }); }
  startAfter(...v) { return this._with({ after: v }); }
  count() { return { get: async () => { const s = await this.get(); return { data: () => ({ count: s.size }) }; } }; }
  _matches(path) {
    if (this.group) {
      const parts = path.split('/');
      return parts.length % 2 === 0 && parts[parts.length - 2] === this.group;
    }
    const i = path.lastIndexOf('/');
    return path.slice(0, i) === this.path;
  }
  async get() {
    this.db._checkIndex(this);
    let rows = [];
    for (const [p, d] of this.db.docs) if (this._matches(p)) rows.push([p, d]);
    rows = rows.filter(([, d]) => this.filters.every((f) => {
      const v = getPath(d, f.field);
      if (v === undefined) return false;
      switch (f.op) {
        case '==': return JSON.stringify(v) === JSON.stringify(f.value);
        case '!=': return JSON.stringify(v) !== JSON.stringify(f.value) && v !== null;
        case '<': return cmp(v, f.value) < 0;
        case '<=': return cmp(v, f.value) <= 0;
        case '>': return cmp(v, f.value) > 0;
        case '>=': return cmp(v, f.value) >= 0;
        case 'in': return f.value.some((x) => JSON.stringify(x) === JSON.stringify(v));
        case 'not-in': return !f.value.some((x) => JSON.stringify(x) === JSON.stringify(v));
        case 'array-contains': return Array.isArray(v) && v.some((x) => JSON.stringify(x) === JSON.stringify(f.value));
        case 'array-contains-any': return Array.isArray(v) && v.some((x) => f.value.some((y) => JSON.stringify(x) === JSON.stringify(y)));
        default: throw new Error(`op ${f.op}`);
      }
    }));
    const orders = [...this.orders];
    const ineq = this.filters.find((f) => !['==', 'in', 'array-contains', 'array-contains-any'].includes(f.op));
    if (ineq && !orders.some((o) => o.field === ineq.field)) orders.unshift({ field: ineq.field, dir: 'asc' });
    rows = rows.filter(([, d]) => orders.every((o) => getPath(d, o.field) !== undefined));
    rows.sort(([pa, a], [pb, b]) => {
      for (const o of orders) {
        const c = cmp(getPath(a, o.field), getPath(b, o.field));
        if (c) return o.dir === 'desc' ? -c : c;
      }
      return pa < pb ? -1 : pa > pb ? 1 : 0;
    });
    if (this.after) {
      const vals = this.after[0] instanceof DocSnapshot ? orders.map((o) => this.after[0].get(o.field)) : this.after;
      rows = rows.filter(([, d]) => {
        for (let i = 0; i < vals.length; i++) {
          const c = cmp(getPath(d, orders[i].field), vals[i]);
          if (c) return orders[i].dir === 'desc' ? c < 0 : c > 0;
        }
        return false;
      });
    }
    rows = rows.slice(this.off, this.lim == null ? undefined : this.off + this.lim);
    this.db.reads += Math.max(1, rows.length);
    const docs = rows.map(([p, d]) => {
      const i = p.lastIndexOf('/');
      return new DocSnapshot(new DocRef(this.db, p.slice(0, i), p.slice(i + 1)), clone(d));
    });
    return { docs, empty: !docs.length, size: docs.length, forEach: (fn) => docs.forEach(fn) };
  }
}

class CollectionRef extends Query {
  constructor(db, path) { super(db, { path }); this.id = path.split('/').pop(); }
  doc(id) { return new DocRef(this.db, this.path, id || crypto.randomBytes(10).toString('base64url').replace(/[-_]/g, 'x')); }
  async add(data) { const r = this.doc(); await r.set(data); return r; }
}

class Batch {
  constructor(db) { this.db = db; this.ops = []; }
  set(ref, data, opts) { this.ops.push(() => this.db._write(ref, 'set', data, opts)); return this; }
  create(ref, data) { this.ops.push(() => this.db._write(ref, 'create', data)); return this; }
  update(ref, data) { this.ops.push(() => this.db._write(ref, 'update', data)); return this; }
  delete(ref) { this.ops.push(() => this.db._write(ref, 'delete')); return this; }
  async commit() {
    if (this.ops.length > 500) throw new Error('Firestore: a batch can hold at most 500 writes.');
    const snapshot = new Map(this.db.docs);
    try { for (const op of this.ops) op(); } catch (e) { this.db.docs = snapshot; throw e; }
  }
}

class Transaction {
  constructor(db) { this.db = db; this.ops = []; this.wrote = false; }
  async get(refOrQuery) {
    if (this.wrote) throw new Error('Firestore transactions require all reads to be executed before all writes.');
    return refOrQuery instanceof DocRef ? this.db._read(refOrQuery) : refOrQuery.get();
  }
  async getAll(...refs) { return Promise.all(refs.map((r) => this.get(r))); }
  set(ref, data, opts) { this.wrote = true; this.ops.push(() => this.db._write(ref, 'set', data, opts)); return this; }
  create(ref, data) { this.wrote = true; this.ops.push(() => this.db._write(ref, 'create', data)); return this; }
  update(ref, data) { this.wrote = true; this.ops.push(() => this.db._write(ref, 'update', data)); return this; }
  delete(ref) { this.wrote = true; this.ops.push(() => this.db._write(ref, 'delete')); return this; }
  _commit() {
    const snapshot = new Map(this.db.docs);
    try { for (const op of this.ops) op(); } catch (e) { this.db.docs = snapshot; throw e; }
  }
}
