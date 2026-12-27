// The database interface the app's browser code uses (see public/js/backend/db.js), implemented on the
// in-memory Firestore and checked against firestore.rules for one signed-in user - exactly what a
// browser would be allowed to do. Used by the Node tests and the local dev server.
import { FakeFirestore, FieldValue, clock } from './fake-firestore.js';
import { RulesEngine } from './rules-engine.js';

const fromStore = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if ('__ts' in v && Object.keys(v).length === 1) return v.__ts; // timestamps reach the app as epoch ms
    if ('__bytes' in v && Object.keys(v).length === 1) return new Uint8Array(Buffer.from(v.__bytes, 'base64'));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromStore(x)]));
  }
  if (Array.isArray(v)) return v.map(fromStore);
  return v;
};
const clone = (m) => new Map([...m].map(([k, v]) => [k, structuredClone(v)]));

export class Denied extends Error {
  constructor(msg) { super(`Missing or insufficient permissions. (${msg})`); this.code = 'permission-denied'; }
}

/** One shared store for all users. */
export class Backend {
  constructor({ rulesText, indexesFile }) {
    this.store = new FakeFirestore({ indexesFile });
    this.rules = new RulesEngine(rulesText);
    this.log = [];
  }
  /** A database handle acting as `auth` ({ uid, token }) or anonymous (null). */
  as(auth) { return new SecureDb(this, auth); }
}

class Snap {
  constructor(ref, raw) { this.ref = ref; this.id = ref.id; this._raw = raw; }
  get exists() { return this._raw !== undefined && this._raw !== null; }
  data() { return this.exists ? fromStore(structuredClone(this._raw)) : undefined; }
}

export class SecureDb {
  constructor(backend, auth) {
    this.b = backend;
    this.auth = auth;
    this.FV = {
      increment: FieldValue.increment, serverTimestamp: FieldValue.serverTimestamp, deleteField: FieldValue.delete,
      arrayUnion: FieldValue.arrayUnion, ts: (ms) => { if (!(ms >= -62135596800000 && ms <= 253402300799999)) throw Object.assign(new Error('Timestamp out of range'), { code: 'invalid-argument' }); return { __ts: ms }; },
      bytes: (u8) => ({ __bytes: Buffer.from(u8).toString('base64') }),
    };
  }
  get uid() { return this.auth?.uid || null; }
  doc(path) { return new Ref(this, path); }
  collection(path) { return new Q(this, { path }); }
  collectionGroup(id) { return new Q(this, { group: id }); }
  batch() { return new WriteBatch(this); }
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get().catch((e) => { if (e.code === 'permission-denied') return new Snap(r, undefined); throw e; }))); }

  _check(ctx) {
    const res = this.b.rules.evaluate({ auth: this.auth, time: ctx.time ?? Date.now(), ...ctx });
    this.b.log.push({ uid: this.uid, method: ctx.method, path: ctx.path.join('/'), allowed: res.allowed });
    if (!res.allowed) throw new Denied(`${ctx.method} ${ctx.path.join('/')}: ${res.reason}`);
  }
  async _get(ref) {
    const raw = this.b.store.docs.get(ref.path);
    const pre = this.b.store.docs;
    this._check({ method: 'get', path: ref.path.split('/'), resource: raw ?? null, read: (segs) => pre.get(segs.join('/')) ?? null });
    return new Snap(ref, raw);
  }
  async _query(q) {
    const fq = q._toFake(this.b.store);
    const res = await fq.get();
    const pre = this.b.store.docs;
    const read = (segs) => pre.get(segs.join('/')) ?? null;
    const collPath = q.group ? null : q.path.split('/');
    // "Rules are not filters": the rule must hold for any document the query could return, which we
    // approximate with a document built only from the query's equality constraints...
    const eqs = q.filters.filter((f) => ['==', 'in', 'array-contains'].includes(f.op));
    let synth = [{}];
    for (const f of eqs) {
      const vals = f.op === 'in' ? f.value : [f.op === 'array-contains' ? [f.value] : f.value];
      synth = synth.flatMap((d) => vals.map((v) => { const x = structuredClone(d); setDeep(x, f.field, v); return x; }));
    }
    for (const d of synth) {
      const path = q.group ? ['x', 'y', q.group, '__query__'] : [...collPath, '__query__'];
      this._check({ method: 'list', path, resource: d, read, groupOnly: !!q.group });
    }
    // ...and, as a sanity check, for every document it actually returns.
    for (const d of res.docs) {
      this._check({ method: 'list', path: d.ref.path.split('/'), resource: this.b.store.docs.get(d.ref.path), read, groupOnly: !!q.group });
    }
    return res.docs.map((d) => new Snap(new Ref(this, d.ref.path), this.b.store.docs.get(d.ref.path)));
  }

  async _commit(ops) {
    const now = Date.now();
    const pre = this.b.store.docs;
    const tmp = new FakeFirestore();
    tmp.docs = clone(pre);
    const prevNow = clock.now;
    clock.now = () => now;
    try {
      for (const op of ops) tmp._write({ path: op.path }, op.kind, op.data, op.opts || {});
    } finally { clock.now = prevNow; }
    const cache = new Set();
    for (const op of ops) {
      const before = pre.get(op.path);
      const method = op.kind === 'delete' ? 'delete' : before === undefined ? 'create' : 'update';
      this._check({
        method, time: now, path: op.path.split('/'), resource: before ?? null,
        request: method === 'delete' ? undefined : tmp.docs.get(op.path),
        read: (segs, after) => (after ? tmp.docs : pre).get(segs.join('/')) ?? null,
        batchSize: ops.length, accessCache: cache,
      });
    }
    this.b.store.docs = tmp.docs;
  }
}

function setDeep(obj, field, v) {
  const keys = field.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = (o[k] ??= {});
  o[keys[keys.length - 1]] = v;
}

class Ref {
  constructor(db, path) { this.db = db; this.path = path; this.id = path.split('/').pop(); }
  collection(name) { return new Q(this.db, { path: `${this.path}/${name}` }); }
  get parent() { return new Q(this.db, { path: this.path.split('/').slice(0, -1).join('/') }); }
  get() { return this.db._get(this); }
  set(data, opts) { return this.db._commit([{ path: this.path, kind: 'set', data, opts }]); }
  update(data) { return this.db._commit([{ path: this.path, kind: 'update', data }]); }
  delete() { return this.db._commit([{ path: this.path, kind: 'delete' }]); }
}

class Q {
  constructor(db, { path = null, group = null, filters = [], orders = [], lim = null, last = null, after = null }) {
    Object.assign(this, { db, path, group, filters, orders, lim, last, after });
  }
  _with(p) { return new Q(this.db, { ...this, ...p }); }
  doc(id) { return new Ref(this.db, `${this.path}/${id || Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12)}`); }
  where(field, op, value) { return this._with({ filters: [...this.filters, { field, op, value }] }); }
  orderBy(field, dir = 'asc') { return this._with({ orders: [...this.orders, { field, dir }] }); }
  limit(n) { return this._with({ lim: n }); }
  limitToLast(n) { return this._with({ last: n }); }
  startAfter(...v) { return this._with({ after: v }); }
  _toFake(store) {
    let q = this.group ? store.collectionGroup(this.group) : store.collection(this.path);
    for (const f of this.filters) q = q.where(f.field, f.op, f.value);
    for (const o of this.orders) q = q.orderBy(o.field, o.dir);
    if (this.after) q = q.startAfter(...this.after);
    if (this.lim) q = q.limit(this.lim);
    return q;
  }
  async get() {
    let docs = await this.db._query(this);
    if (this.last) docs = docs.slice(-this.last);
    return { docs, size: docs.length, empty: !docs.length };
  }
  count() { return { get: async () => { const s = await this.get(); return { data: () => ({ count: s.size }) }; } }; }
}

class WriteBatch {
  constructor(db) { this.db = db; this.ops = []; }
  set(ref, data, opts) { this.ops.push({ path: ref.path, kind: 'set', data, opts }); return this; }
  update(ref, data) { this.ops.push({ path: ref.path, kind: 'update', data }); return this; }
  delete(ref) { this.ops.push({ path: ref.path, kind: 'delete' }); return this; }
  commit() { return this.ops.length ? this.db._commit(this.ops) : Promise.resolve(); }
}
