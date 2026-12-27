// Browser stand-in for the Firebase SDK (same exports as public/vendor/firebase.js), used only by the
// local dev/test server. Every Firestore read, query and write goes to /__fake/fs/*, where the server
// runs it through the real firestore.rules for the signed-in user - so the browser app is tested
// against the same security a deployed site gets.
const KEY = 'fake-firebase-session';
async function call(url, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.currentUser) headers.Authorization = `Bearer ${auth.currentUser._s.token}`;
  const r = await fetch(`/__fake${url}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => null);
  if (!j) throw Object.assign(new Error('Network error'), { code: 'unavailable' });
  if (!r.ok) throw Object.assign(new Error(j.message || j.code || `HTTP ${r.status}`), { code: j.code || 'unknown' });
  return j;
}

export const initializeApp = (cfg) => ({ options: cfg });

// ---------------- Auth ----------------
const auth = { currentUser: null, listeners: new Set() };
function makeUser(s) {
  return {
    _s: s, uid: s.uid, email: s.email, displayName: s.displayName || null, emailVerified: !!s.emailVerified, providerData: [{ providerId: s.provider || 'password', email: s.email }],
    getIdToken: async () => s.token,
    getIdTokenResult: async () => ({ token: s.token, authTime: new Date(s.authTime).toUTCString(), claims: { email_verified: !!s.emailVerified } }),
    async reload() { const st = await call('/auth/state'); s.emailVerified = st.emailVerified; this.emailVerified = st.emailVerified; save(s); },
    async delete() {
      if (Date.now() - s.authTime > 5 * 60_000) throw Object.assign(new Error('auth/requires-recent-login'), { code: 'auth/requires-recent-login' });
      await call('/auth/delete'); setUser(null);
    },
  };
}
const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
function setUser(s) {
  if (s) save(s); else localStorage.removeItem(KEY);
  auth.currentUser = s ? makeUser(s) : null;
  for (const fn of auth.listeners) setTimeout(() => fn(auth.currentUser));
}
try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) auth.currentUser = makeUser(s); } catch { /* ignore */ }

export const getAuth = () => auth;
export function onAuthStateChanged(a, cb) { a.listeners.add(cb); setTimeout(() => cb(a.currentUser)); return () => a.listeners.delete(cb); }
export async function signInWithEmailAndPassword(_a, email, password) { setUser(await call('/auth/login', { email, password })); return { user: auth.currentUser }; }
export async function createUserWithEmailAndPassword(_a, email, password) { setUser(await call('/auth/signup', { email, password })); return { user: auth.currentUser }; }
export class GoogleAuthProvider { setCustomParameters() {} addScope() {} }
export class FacebookAuthProvider { setCustomParameters() {} addScope() {} }
export async function signInWithPopup() { setUser(await call('/auth/provider', window.__fakeProvider || {})); return { user: auth.currentUser }; }
// redirect sign-in: the stand-in signs in straight away and reloads, like returning from the provider
export async function signInWithRedirect() { setUser(await call('/auth/provider', window.__fakeProvider || {})); window.__fakeRedirected = true; location.reload(); return new Promise(() => {}); }
export async function getRedirectResult() { return auth.currentUser ? { user: auth.currentUser } : null; }
export async function sendPasswordResetEmail(_a, email) { await call('/auth/reset', { email }); }
export async function sendEmailVerification() { await call('/auth/send-verification'); }
export async function signOut() { setUser(null); }
export async function updateProfile() {}
export const browserLocalPersistence = {};
export async function setPersistence() {}
export async function reauthenticateWithPopup() {}
export async function reauthenticateWithCredential() {}
export const EmailAuthProvider = { credential: () => ({}) };

// ---------------- Firestore ----------------
export class Timestamp {
  constructor(ms) { this._ms = ms; }
  // like the real SDK: years 1-9999 only
  static fromMillis(ms) { if (!(ms >= -62135596800000 && ms <= 253402300799999)) throw Object.assign(new Error('Timestamp seconds out of range'), { code: 'invalid-argument' }); return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
  toMillis() { return this._ms; }
  toDate() { return new Date(this._ms); }
}
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
export class Bytes {
  constructor(u8) { this._u8 = u8; }
  static fromUint8Array(u8) { return new Bytes(new Uint8Array(u8)); }
  toUint8Array() { return this._u8; }
}
class FV { constructor(op, v) { this.__fv = op; this.v = v; } }
export const increment = (n) => new FV('inc', n);
export const serverTimestamp = () => new FV('now');
export const deleteField = () => new FV('del');
export const arrayUnion = (...items) => new FV('union', items);

const enc = (v) => {
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (v instanceof Bytes) return { __bytes: b64(v.toUint8Array()) };
  if (v instanceof FV) return { __fv: v.__fv, v: enc(v.v) };
  if (Array.isArray(v)) return v.map(enc);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]));
  return v;
};
const dec = (v) => {
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === 'object') {
    if ('__ts' in v && Object.keys(v).length === 1) return new Timestamp(v.__ts);
    if ('__bytes' in v && Object.keys(v).length === 1) return new Bytes(Uint8Array.from(atob(v.__bytes), (c) => c.charCodeAt(0)));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
  }
  return v;
};
const autoId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');

export const getFirestore = () => ({ kind: 'db' });
const join = (base, segs) => [base?.path, ...segs].filter(Boolean).join('/');
export function doc(base, ...segs) {
  const path = base.kind === 'db' ? segs.join('/') : join(base, segs.length ? segs : [autoId()]);
  return { kind: 'doc', path, id: path.split('/').pop() };
}
export function collection(base, ...segs) {
  const path = base.kind === 'db' ? segs.join('/') : join(base, segs);
  return { kind: 'col', path, id: path.split('/').pop() };
}
export const collectionGroup = (_db, id) => ({ kind: 'col', group: id });
export const where = (f, op, v) => ({ where: [f, op, enc(v)] });
export const orderBy = (f, d = 'asc') => ({ order: [f, d] });
export const limit = (n) => ({ lim: n });
export const limitToLast = (n) => ({ last: n });
export const startAfter = (...v) => ({ after: enc(v) });
export function query(base, ...cs) {
  const q = { kind: 'query', path: base.path || null, group: base.group || null, wheres: [...(base.wheres || [])], orders: [...(base.orders || [])], lim: base.lim ?? null, last: base.last ?? null, after: base.after ?? null };
  for (const c of cs) { if (c.where) q.wheres.push(c.where); if (c.order) q.orders.push(c.order); if (c.lim) q.lim = c.lim; if (c.last) q.last = c.last; if (c.after) q.after = c.after; }
  return q;
}
const asQuery = (t) => (t.kind === 'query' ? t : query(t));

class DocSnap {
  constructor(ref, data, meta) { this.ref = ref; this.id = ref.id; this._d = data; this.metadata = meta || {}; }
  exists() { return this._d != null; }
  data() { return this._d == null ? undefined : dec(structuredClone(this._d)); }
  get(f) { return this.data()?.[f]; }
}
export async function getDoc(ref) { const r = await call('/fs/get', { path: ref.path }); return new DocSnap(ref, r.data); }
export async function getDocs(q) {
  const r = await call('/fs/query', asQuery(q));
  const docs = r.docs.map((d) => new DocSnap({ kind: 'doc', path: d.path, id: d.path.split('/').pop() }, d.data));
  return { docs, size: docs.length, empty: !docs.length, forEach: (fn) => docs.forEach(fn) };
}
export async function getCountFromServer(q) { const r = await call('/fs/count', asQuery(q)); return { data: () => ({ count: r.count }) }; }

const commit = (ops) => call('/fs/commit', { ops });
export const setDoc = (ref, data, opts) => commit([{ kind: 'set', path: ref.path, data: enc(data), opts: opts || {} }]);
export const updateDoc = (ref, data) => commit([{ kind: 'update', path: ref.path, data: enc(data) }]);
export const deleteDoc = (ref) => commit([{ kind: 'delete', path: ref.path }]);
export function writeBatch() {
  const ops = [];
  return {
    set(ref, data, opts) { ops.push({ kind: 'set', path: ref.path, data: enc(data), opts: opts || {} }); return this; },
    update(ref, data) { ops.push({ kind: 'update', path: ref.path, data: enc(data) }); return this; },
    delete(ref) { ops.push({ kind: 'delete', path: ref.path }); return this; },
    commit: () => commit(ops),
  };
}

/** Listeners are polled (every 400 ms), each poll checked by the rules like a real listener. */
export function onSnapshot(target, cb, onError) {
  let stopped = false;
  let prev = null;
  const tick = async () => {
    if (stopped) return;
    try {
      if (target.kind === 'doc') {
        const r = await call('/fs/get', { path: target.path });
        const key = JSON.stringify(r.data);
        if (key !== prev) { prev = key; cb(new DocSnap(target, r.data)); }
      } else {
        const r = await call('/fs/query', asQuery(target));
        const next = new Map(r.docs.map((d) => [d.path, JSON.stringify(d.data)]));
        const old = prev || new Map();
        if (prev === null || next.size !== old.size || [...next].some(([p, s]) => old.get(p) !== s)) {
          const mk = (p, data) => new DocSnap({ kind: 'doc', path: p, id: p.split('/').pop() }, data);
          const changes = [];
          for (const d of r.docs) if (!old.has(d.path)) changes.push({ type: 'added', doc: mk(d.path, d.data) }); else if (old.get(d.path) !== next.get(d.path)) changes.push({ type: 'modified', doc: mk(d.path, d.data) });
          for (const [p, s] of old) if (!next.has(p)) changes.push({ type: 'removed', doc: mk(p, JSON.parse(s)) });
          prev = next;
          cb({ docs: r.docs.map((d) => mk(d.path, d.data)), size: r.docs.length, docChanges: () => changes });
        }
      }
    } catch (e) { onError?.(e); if (e.code === 'permission-denied') return; }
    if (!stopped) setTimeout(tick, 400);
  };
  tick();
  return () => { stopped = true; };
}
