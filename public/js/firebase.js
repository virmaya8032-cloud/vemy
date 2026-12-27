// Firebase in the browser: configuration, sign-in state and live Firestore listeners.
// On Firebase Hosting the project's web config comes from the reserved /__/firebase/init.json URL.
import * as F from '/vendor/firebase.js';
import { CONFIG } from './config.js';

function sessionStorage_get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorage_del(k) { try { sessionStorage.removeItem(k); } catch { /* unavailable */ } }

let ready = null;
export function fb() {
  ready ??= (async () => {
    let cfg = await fetch('/__/firebase/init.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    cfg ??= await fetch('/firebase-config.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!cfg) throw new Error('Firebase is not configured for this site.');
    // Sign in through this site's own address (Firebase Hosting serves /__/auth/handler on it).
    // With the default ...firebaseapp.com address, iPhones (Safari, apps added to the Home Screen and
    // in-app browsers such as WhatsApp's) lose the sign-in halfway: "missing initial state".
    if (CONFIG.signInOnThisSite !== false && /\.(web\.app|firebaseapp\.com)$/.test(location.hostname)) cfg = { ...cfg, authDomain: location.host };
    const app = F.initializeApp(cfg);
    const auth = F.getAuth(app);
    const db = F.getFirestore(app);
    // coming back from a redirect sign-in (Home Screen app / in-app browser): complete it
    let redirectError = null;
    if (sessionStorage_get('vemy-redirect')) {
      sessionStorage_del('vemy-redirect');
      await F.getRedirectResult?.(auth).catch((e) => { redirectError = e; });
    }
    await new Promise((resolve) => { const stop = F.onAuthStateChanged(auth, () => { stop(); resolve(); }); });
    if (redirectError) setTimeout(() => window.dispatchEvent(new CustomEvent('vemy-signin-error', { detail: redirectError })), 0);
    return { app, auth, db, cfg, F };
  })();
  return ready;
}

/** Who is signed in, as the in-browser backend needs it. */
export async function sessionInfo() {
  const { auth } = await fb();
  const u = auth.currentUser;
  if (!u) return { uid: null };
  const t = await u.getIdTokenResult().catch(() => null);
  return { uid: u.uid, email: u.email, emailVerified: !!u.emailVerified, authTime: t?.authTime ? Date.parse(t.authTime) : null };
}

export async function sendVerification() {
  const { auth, F: f } = await fb();
  if (auth.currentUser && !auth.currentUser.emailVerified) await f.sendEmailVerification(auth.currentUser);
}
/** Reload the user so a just-clicked verification link is noticed. */
export async function refreshUser() {
  const { auth } = await fb();
  await auth.currentUser?.reload?.();
  await auth.currentUser?.getIdToken?.(true);
}

const plain = (v) => {
  if (v && typeof v === 'object') {
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (Array.isArray(v)) return v.map(plain);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
};

/** Live listeners (timestamps arrive as epoch ms). Each resolves to an unsubscribe function. */
export async function watchDoc(path, cb, onError) {
  const { db, F: f } = await fb();
  return f.onSnapshot(f.doc(db, path), (s) => cb(s.exists() ? { id: s.id, ...plain(s.data()) } : null), onError || ((e) => console.warn('watch', path, e.code)));
}
export async function watchQuery(build, cb, onError) {
  const { db, F: f } = await fb();
  return f.onSnapshot(build(db, f), (s) => cb(
    s.docs.map((d) => ({ id: d.id, ...plain(d.data({ serverTimestamps: 'estimate' })) })),
    s.docChanges().map((ch) => ({ type: ch.type, doc: { id: ch.doc.id, data: () => plain(ch.doc.data({ serverTimestamps: 'estimate' })) } })),
  ), onError || ((e) => console.warn('watch query', e.code)));
}
