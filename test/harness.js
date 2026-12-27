// Test harness: the browser backend (public/js/backend/routes.js) running in Node against the
// in-memory Firestore, with every read and write checked by the real firestore.rules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Backend } from '../tools/secure-db.js';
import { createBackend } from '../public/js/backend/routes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// A controllable clock (rate limits are time based).
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
export const advance = (ms) => { offset += ms; };

export function world() {
  const backend = new Backend({ rulesText: fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8'), indexesFile: path.join(ROOT, 'firestore.indexes.json') });
  let n = 0;
  async function person(username, { verified = true, profile = true, email = null } = {}) {
    const uid = `u${++n}x${Math.random().toString(36).slice(2, 10)}`;
    const auth = { uid, token: { email: email || `${username}@example.test`, email_verified: verified } };
    const db = backend.as(auth);
    const handle = createBackend({ db, session: () => ({ uid, emailVerified: verified, email: auth.token.email, authTime: Date.now() }) });
    const call = async (method, url, body) => {
      try { return { status: 200, ...(await handle(method, url, body)) }; } catch (e) {
        if (e.status) return { status: e.status, error: e.message, needsProfile: e.needsProfile };
        throw e;
      }
    };
    const p = { uid, auth, db, call, username };
    if (profile) {
      const r = await call('POST', '/api/auth/profile', { username, displayName: username.toUpperCase() });
      if (r.status !== 201) throw new Error(`profile ${username}: ${r.status} ${r.error}`);
    }
    return p;
  }
  const anon = () => {
    const db = backend.as(null);
    const handle = createBackend({ db, session: () => ({ uid: null }) });
    return { db, call: async (m, u, b) => { try { return { status: 200, ...(await handle(m, u, b)) }; } catch (e) { if (e.status) return { status: e.status, error: e.message }; throw e; } } };
  };
  let vidN = 0;
  async function post(p, caption, extra = {}) {
    advance(31_000);
    if (extra.privacy && extra.privacy !== 'public') {
      // Followers / Circle / Only me: media goes to Firestore (vmedia) first, then the post.
      const bytes = extra.bytes || new Uint8Array(1_000_000 + (++vidN)).fill(7);
      const m = await p.call('POST', '/api/vmedia', { bytes, mime: 'video/webm', cover: new Uint8Array(2000).fill(1) });
      if (m.status !== 201) return m;
      const { bytes: _b, ...rest } = extra;
      return p.call('POST', '/api/videos', { media: { id: m.id, mime: 'video/webm', duration: 6, width: 540, height: 960 }, caption, category: 'food', ...rest });
    }
    return p.call('POST', '/api/videos', {
      upload: { public_id: `vemy/videos/${p.uid}/clip${String(++vidN).padStart(6, '0')}`, format: 'mp4', duration: 6, width: 540, height: 960 },
      caption, category: 'food', ...extra,
    });
  }
  /** Make p an admin the way the owner would: in the Firebase console (bypasses rules). */
  const makeAdmin = (p) => { const d = backend.store.docs.get(`users/${p.uid}`); d.role = 'admin'; };
  return { backend, person, anon, post, makeAdmin, raw: backend.store };
}

/** Expect a direct database write to be refused by the rules. */
export async function denied(promise) {
  try { await promise; } catch (e) { if (e.code === 'permission-denied') return e.message; throw e; }
  throw new Error('expected permission-denied, but the write was allowed');
}
