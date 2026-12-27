// The app talks to "/api/..." as before; on the free plan those calls are answered in the browser by
// backend/routes.js, which reads and writes Firestore directly (protected by firestore.rules).
import { fb, sessionInfo, watchQuery, watchDoc } from './firebase.js';
import { browserDb } from './backend/db.js';
import { createBackend } from './backend/routes.js';

export class ApiError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

let backend = null;
let leaving = false; // requests cut off by leaving the page are not errors
addEventListener('pagehide', () => { leaving = true; });
addEventListener('beforeunload', () => { leaving = true; });
addEventListener('pageshow', () => { leaving = false; });
let session = { uid: null };
async function getBackend() {
  if (!backend) backend = (async () => createBackend({ db: await browserDb(), session: () => session }))();
  return backend;
}

// My own account, kept current by a live listener, so a request doesn't first have to read it from the server.
// Used only once the profile exists, and a read (GET) just after a change waits for the server instead, until the
// listener has caught up (so a new profile or an edit is never missed).
let liveMe = null; // { uid, doc, behindUntil } - doc: undefined until the first answer, null when there is no profile yet
let liveStop = null;
function watchMe(uid) {
  if (liveMe?.uid === uid) return;
  liveStop?.(); liveStop = null;
  liveMe = uid ? { uid, doc: undefined } : null;
  if (!uid) return;
  const mine = liveMe;
  watchDoc(`users/${uid}`, (d) => { if (liveMe === mine) { mine.doc = d; mine.behindUntil = 0; } }, () => { if (liveMe === mine) liveMe = null; })
    .then((stop) => { if (liveMe === mine) liveStop = stop; else stop(); })
    .catch(() => { if (liveMe === mine) liveMe = null; });
}

export async function api(method, url, body) {
  session = await sessionInfo().catch(() => ({ uid: null }));
  watchMe(session.uid);
  if (session.uid && liveMe?.uid === session.uid && liveMe.doc && (method !== 'GET' || !(Date.now() < (liveMe.behindUntil || 0)))) session = { ...session, me: liveMe.doc };
  const handle = await getBackend();
  try {
    const out = await handle(method, url, body);
    if (out && typeof out === 'object') delete out.status;
    if (method !== 'GET') {
      if (liveMe) liveMe.behindUntil = Date.now() + 2000; // the listener may not have this change yet
      for (const f of api.changeHandlers) { try { f(url); } catch { /* keep going */ } }
    }
    return out;
  } catch (e) {
    const status = e.status || 0;
    if (status === 401) store.requireLogin?.();
    if (e.needsProfile) store.requireProfile?.();
    if (!status && !leaving) console.error(e);
    throw new ApiError(status, status ? e.message : 'Something went wrong. Check your connection and try again.', { needsProfile: !!e.needsProfile, reauth: !!e.reauth });
  }
}
api.changeHandlers = new Set(); // notified after every successful change (POST/PATCH/DELETE)
api.get = (url) => api('GET', url);
api.post = (url, body) => api('POST', url, body ?? {});
api.patch = (url, body) => api('PATCH', url, body ?? {});
api.del = (url, body) => api('DELETE', url, body);

// ---- session store ----
const listeners = new Set();
let stops = [];
export const store = {
  me: null,
  uid: null,
  needsProfile: false,
  emailVerified: true,
  unread: 0,
  unreadMessages: 0,
  // sound on unless the person turned it off (remembered on this phone); see setMuted / the first-tap unmute in app.js
  muted: (() => { try { return localStorage.getItem('vemy-muted') === '1'; } catch { return false; } })(),
  autoMuted: false, // the browser blocked sound until the first tap; it comes on by itself then
  requireLogin: null,
  requireProfile: null,
  async refresh() {
    await fb().catch(() => null);
    const data = await api.get('/api/auth/me?counts=0').catch(() => ({ user: null }));
    this.me = data.user;
    this.uid = session.uid;
    this.needsProfile = !!data.needsProfile;
    this.emailVerified = data.user ? !!data.user.emailVerified : true;
    if (!data.user) { this.unread = 0; this.unreadMessages = 0; } // otherwise the live listeners below keep them current
    stops.forEach((s) => s());
    stops = [];
    if (this.me && this.uid) {
      // Unread badges update live.
      const uid = this.uid;
      watchQuery((db, f) => f.query(f.collection(db, 'users', uid, 'notifications'), f.where('read', '==', false), f.limit(99)),
        (docs) => { if (docs.length !== this.unread) this.set({ unread: docs.length }); }).then((s) => stops.push(s));
      watchQuery((db, f) => f.query(f.collection(db, 'conversations'), f.where('participants', 'array-contains', uid), f.orderBy('lastMessageAt', 'desc'), f.limit(100)),
        (docs) => { const n = docs.reduce((t, c) => t + Math.max(0, c.unread?.[uid] || 0), 0); if (n !== this.unreadMessages) this.set({ unreadMessages: n }); }).then((s) => stops.push(s));
    }
    this.emit();
  },
  set(patch) { Object.assign(this, patch); this.emit(); },
  /** The person's own choice (remembered). */
  setMuted(m) { try { localStorage.setItem('vemy-muted', m ? '1' : '0'); } catch { /* private mode */ } this.set({ muted: m, autoMuted: false }); },
  emit() { for (const fn of listeners) fn(this); },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
