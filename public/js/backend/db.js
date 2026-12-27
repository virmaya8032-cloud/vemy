// A small Admin-SDK-like wrapper over the Firebase browser SDK, so the app's data code reads the same
// in the browser and in the tests (tools/secure-db.js implements the same interface).
// Timestamps come back as epoch milliseconds; use db.FV.ts(ms) to query or write a timestamp.
import { fb } from '../firebase.js';

export async function browserDb() {
  const { db, auth, F } = await fb();
  const toPlain = (v) => {
    if (v && typeof v === 'object') {
      if (typeof v.toMillis === 'function') return v.toMillis();
      if (typeof v.toUint8Array === 'function') return v.toUint8Array();
      if (v instanceof Uint8Array) return v;
      if (Array.isArray(v)) return v.map(toPlain);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
    }
    return v;
  };
  const wrapErr = (e) => { const err = new Error(e.message); err.code = String(e.code || '').replace(/^firestore\//, ''); throw err; };
  class Snap {
    constructor(ref, s) { this.ref = ref; this.id = ref.id; this._s = s; }
    get exists() { return this._s.exists(); }
    data() { return this._s.exists() ? toPlain(this._s.data()) : undefined; }
  }
  class Ref {
    constructor(r) { this._r = r; this.id = r.id; this.path = r.path; }
    collection(name) { return new Q(F.collection(db, this.path, name)); }
    async get() { try { return new Snap(this, await F.getDoc(this._r)); } catch (e) { return wrapErr(e); } }
    set(data, opts) { return F.setDoc(this._r, data, opts || {}).catch(wrapErr); }
    update(data) { return F.updateDoc(this._r, data).catch(wrapErr); }
    delete() { return F.deleteDoc(this._r).catch(wrapErr); }
  }
  class Q {
    constructor(base, cons = []) { this._base = base; this._cons = cons; this.path = base.path; }
    _with(c) { return new Q(this._base, [...this._cons, c]); }
    doc(id) { return new Ref(id ? F.doc(this._base, id) : F.doc(this._base)); }
    where(f, op, v) { return this._with(F.where(f, op, v)); }
    orderBy(f, d) { return this._with(F.orderBy(f, d)); }
    limit(n) { return this._with(F.limit(n)); }
    limitToLast(n) { return this._with(F.limitToLast(n)); }
    startAfter(...v) { return this._with(F.startAfter(...v)); }
    _q() { return F.query(this._base, ...this._cons); }
    async get() {
      try {
        const s = await F.getDocs(this._q());
        const docs = s.docs.map((d) => new Snap(new Ref(d.ref), d));
        return { docs, size: docs.length, empty: !docs.length };
      } catch (e) { return wrapErr(e); }
    }
    count() { return { get: async () => { try { const s = await F.getCountFromServer(this._q()); return { data: () => s.data() }; } catch (e) { return wrapErr(e); } } }; }
  }
  return {
    get uid() { return auth.currentUser?.uid || null; },
    doc: (path) => new Ref(F.doc(db, path)),
    collection: (path) => new Q(F.collection(db, path)),
    collectionGroup: (id) => new Q(F.collectionGroup(db, id)),
    batch() {
      const b = F.writeBatch(db);
      let n = 0;
      return {
        set(ref, data, opts) { b.set(ref._r, data, opts || {}); n++; return this; },
        update(ref, data) { b.update(ref._r, data); n++; return this; },
        delete(ref) { b.delete(ref._r); n++; return this; },
        commit: () => (n ? b.commit().catch(wrapErr) : Promise.resolve()),
      };
    },
    async getAll(...refs) {
      return Promise.all(refs.map((r) => r.get().catch((e) => { if (e.code === 'permission-denied') return { ref: r, id: r.id, exists: false, data: () => undefined }; throw e; })));
    },
    FV: {
      increment: F.increment, serverTimestamp: F.serverTimestamp, deleteField: F.deleteField, arrayUnion: F.arrayUnion,
      // Firestore timestamps only go up to 31 Dec 9999 - clamp "no limit" values so queries never throw
      ts: (ms) => F.Timestamp.fromMillis(Math.max(-62135596800000, Math.min(253402300799999, ms))),
      bytes: (u8) => F.Bytes.fromUint8Array(u8),
    },
  };
}
