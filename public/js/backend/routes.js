// The Vemy "API", running in the browser on Firestore (no server on the free plan).
// Views still call api.get('/api/...'); these handlers answer with the same JSON the old server sent.
// Every write is shaped to pass firestore.rules: counters move by one in the same batch as the
// document that justifies them, and rate-limit stamps go to users/{me}/private/limits.
import { cleanMoods } from '../moods.js';
import { media, uploadToCloudinary } from './cloudinary.js';
import { rankForYou } from './ranking.js';
import { CONFIG } from '../config.js';
import { registerMemories } from './memories.js';
import { registerPlay } from './play.js';
import { registerTogether } from './together.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
const bad = (m) => new HttpError(400, m);
const notFound = (m = 'Not found') => new HttpError(404, m);
const forbidden = (m) => new HttpError(403, m);

export const CATEGORIES = ['comedy', 'music', 'dance', 'food', 'sports', 'travel', 'gaming', 'tech', 'art', 'pets', 'other'];
const REPORT_REASONS = ['spam', 'harassment', 'hate', 'violence', 'sexual', 'minor_safety', 'self_harm', 'misinformation', 'intellectual_property', 'copyright', 'other'];
const COPYRIGHT_STRIKES = 3; // removals for copyright before an account is suspended
const GUIDELINE_STRIKES = 3; // removals for nudity, sex, violence etc. before an account is suspended
const FLAG_REASONS = ['sexual', 'violence', 'minor_safety']; // reports that count towards hiding a post at once
const FLAG_LIMIT = 3; // points (child safety counts 2) that hide a post until an admin looks
const USERNAME_RE = /^[a-z0-9_.]{3,24}$/i;
const HASHTAG_RE = /#([\p{L}\p{N}_]{1,50})/gu;
const MENTION_RE = /@([a-z0-9_.]{3,24})/gi;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const DAY = 86_400_000;
const concatBytes = (list) => { const out = new Uint8Array(list.reduce((n, x) => n + (x?.length || 0), 0)); let o = 0; for (const x of list) { if (x instanceof Uint8Array) { out.set(x, o); o += x.length; } } return out; };
export const AUDIENCES = ['public', 'followers', 'circle', 'private'];
export const REACTIONS = { love: '❤️', haha: '😂', wow: '😮', sad: '😢', clap: '👏', fire: '🔥' };
export const CIRCLE_KINDS = ['family', 'friends', 'project', 'other'];
// Followers / Circle / Only-me videos keep their media in Firestore (so the rules protect the file too).
export const PRIVATE_MEDIA = { maxBytes: 10 * 1024 * 1024, chunk: 900_000, maxCoverBytes: 300_000 };
const INVITE_RE = /^[A-Za-z0-9]{20,40}$/;

const cleanId = (v) => { const s = String(v ?? ''); if (!ID_RE.test(s)) throw notFound(); return s; };
const toInt = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');
const pairId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
export function keywordsOf(...texts) {
  const out = new Set();
  for (const t of texts) for (const w of String(t || '').toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}_]+/u)) if (w.length >= 2 && w.length <= 40) out.add(w);
  return [...out].slice(0, 60);
}
export const hashtagsOf = (c) => [...new Set([...String(c).matchAll(HASHTAG_RE)].map((m) => m[1].toLowerCase()))].filter((t) => !/[/#\s]/.test(t)).slice(0, 30);

/**
 * deps: { db (see backend/db.js), session(): { uid, emailVerified, authTime } }
 * Returns handle(method, url, body).
 */
export function createBackend({ db, session }) {
  const FV = db.FV;
  const users = db.collection('users');
  const videos = db.collection('videos');
  // Firestore timestamps only go up to 31 Dec 9999: clamp "no limit" values so a query never throws
  const ts = (ms) => FV.ts(Math.max(-62135596800000, Math.min(253402300799999, ms)));
  const isDenied = (e) => e?.code === 'permission-denied';

  // ---------------- caches (save reads on the free plan) ----------------
  const userCache = new Map(); // uid -> { at, doc }
  const userLoading = new Map(); // uid -> promise of a read already on its way (pages ask for the same people at once)
  async function getUsers(ids) {
    const out = new Map();
    const need = [];
    const waits = [];
    for (const id of new Set(ids.filter(Boolean))) {
      const c = userCache.get(id);
      if (c && Date.now() - c.at < 60_000) { if (c.doc) out.set(id, c.doc); } else if (userLoading.has(id)) waits.push(userLoading.get(id).then((doc) => { if (doc) out.set(id, doc); })); else need.push(id);
    }
    if (need.length) {
      const batch = db.getAll(...need.map((id) => users.doc(id)));
      need.forEach((id, i) => userLoading.set(id, batch.then((snaps) => (snaps[i].exists ? { id: snaps[i].id, ...snaps[i].data() } : null), () => null)));
      try {
        const snaps = await batch;
        snaps.forEach((s, i) => {
          const doc = s.exists ? { id: s.id, ...s.data() } : null;
          userCache.set(need[i], { at: Date.now(), doc });
          if (doc) out.set(need[i], doc);
        });
      } finally { need.forEach((id) => userLoading.delete(id)); }
    }
    await Promise.all(waits);
    return out;
  }
  const forget = (...ids) => ids.forEach((id) => userCache.delete(id));
  let myBlocks = null; // ids I blocked
  async function blockedByMe(me) {
    if (!me) return new Set();
    if (!myBlocks) myBlocks = new Set((await db.collection('blocks').where('blocker', '==', me).limit(500).get()).docs.map((d) => d.data().blocked));
    return myBlocks;
  }
  async function blockedEither(a, b) {
    if (!a || !b || a === b) return false;
    const [x, y] = await db.getAll(db.doc(`blocks/${a}_${b}`), db.doc(`blocks/${b}_${a}`));
    return x.exists || y.exists;
  }
  let myFollowing = null;
  async function followingIds(me) {
    if (!me) return new Set();
    if (!myFollowing) {
      myFollowing = db.collection('follows').where('follower', '==', me).limit(1000).get().then((s) => new Set(s.docs.map((d) => d.data().followee)));
      myFollowing.catch(() => { myFollowing = null; });
    }
    return myFollowing;
  }
  const follows = async (a, b) => !!a && !!b && (await db.doc(`follows/${a}_${b}`).get()).exists;

  const nameCache = new Map(); // username -> uid (usernames never move to another account)
  async function userByName(name, { fresh = false, retried = false } = {}) {
    const lower = String(name || '').toLowerCase();
    if (!USERNAME_RE.test(lower)) return null;
    let uid = nameCache.get(lower); // "fresh" re-reads the profile, not the username (it never changes owner while in use)
    if (uid instanceof Promise) uid = await uid;
    if (!uid) {
      const p = db.doc(`usernames/${lower}`).get().then((n) => (n.exists ? n.data().uid : null));
      nameCache.set(lower, p);
      uid = await p.catch(() => null);
      if (uid) nameCache.set(lower, uid); else { nameCache.delete(lower); return null; }
    }
    if (fresh) forget(uid);
    const u = (await getUsers([uid])).get(uid) || null;
    if (!u || u.usernameLower !== lower) {
      // the cached owner no longer has this name (renamed or deleted): look it up again, once
      nameCache.delete(lower);
      return retried ? null : userByName(name, { fresh, retried: true });
    }
    return u;
  }
  async function mustUser(name, opts) { const u = await userByName(name, opts); if (!u) throw notFound('User not found'); return u; }

  const serializeUser = (u) => ({ id: u.id, username: u.username, displayName: u.displayName, bio: u.bio || '', avatarUrl: media.avatar(u.avatarId), verified: !!u.verified });

  // ---------------- session ----------------
  // My own account document. It used to be read from the server before EVERY request (one extra round trip
  // each time, slow on a phone). In the app it now comes from a live listener (session().me, kept current by
  // Firestore - a suspension or a profile edit arrives at once); without one (tests) it is read as before.
  async function ctx() {
    const s = session();
    let me = null;
    if (s.uid) {
      if (s.me !== undefined) me = s.me ? { ...s.me } : null;
      else { const snap = await users.doc(s.uid).get(); me = snap.exists ? { id: snap.id, ...snap.data() } : null; }
      if (me) userCache.set(me.id, { at: Date.now(), doc: me });
    }
    return { ...s, me, suspended: !!me?.suspended };
  }
  function requireUser(c) {
    if (c.me && !c.me.suspended) return c.me;
    if (c.me?.suspended) throw forbidden('This account has been suspended for breaking the community guidelines.');
    if (c.uid) throw new HttpError(403, 'Choose a username to finish creating your account.', { needsProfile: true });
    throw new HttpError(401, 'Log in to continue.');
  }
  // Admin = role set in the Firebase console, or the verified owner account (the rules check the same, from the ID token).
  const isAdminCtx = (c) => !!c.me && (c.me.role === 'admin' || (!!c.emailVerified && (CONFIG.ownerEmails || []).includes(String(c.email || '').toLowerCase())));
  function requireVerified(c) {
    if (!c.emailVerified) throw forbidden('Verify your email address first - we sent you a link. (Google accounts are verified automatically.)');
  }

  // ---------------- videos ----------------
  /** Raw video docs -> API objects for this viewer. flags=false skips the per-video like/save/sound reads (grids). */
  async function hydrate(docs, viewer, { flags = true, admin = false } = {}) {
    const list = docs.map((d) => (d && typeof d.data === 'function' ? (d.exists === false ? null : { id: d.id, ...d.data() }) : d)).filter(Boolean);
    if (!list.length) return [];
    const [authors, blocked, following] = await Promise.all([getUsers(list.map((v) => v.ownerId)), blockedByMe(viewer), followingIds(viewer)]);
    const visible = list.filter((v) => {
      const a = authors.get(v.ownerId);
      if (!a) return false;
      if (admin) return true; // an admin opening a post to look after it: any post, whoever may watch it
      if (a.suspended) return false;
      if (isExpired(v)) { clearExpiredPost(v, viewer); return false; } // its time in the Circle is up
      if (v.ownerId === viewer) return true;
      // Firestore already refused anything this person may not see; Only-me posts stay with their owner.
      return !blocked.has(v.ownerId) && !v.hidden && v.privacy !== 'private';
    });
    let extra = [];
    if (flags && visible.length) {
      const refs = visible.flatMap((v) => [
        viewer ? videos.doc(v.id).collection('likes').doc(viewer) : null,
        viewer ? videos.doc(v.id).collection('favorites').doc(viewer) : null,
        v.soundId ? db.doc(`sounds/${v.soundId}`) : null,
        null, // (was the Duet/Stitch original)
        viewer && v.privacy === 'public' ? videos.doc(v.id).collection('reposts').doc(viewer) : null,
      ]);
      const real = refs.filter(Boolean);
      const snaps = real.length ? await db.getAll(...real) : [];
      const byPath = new Map(snaps.map((s, i) => [real[i].path, s]));
      extra = refs.map((r) => (r ? byPath.get(r.path) : null));
    }
    const N = 5;
    const remixOwners = flags ? await getUsers(visible.map((v, i) => extra[i * N + 3]?.data?.()?.ownerId)) : new Map();
    return visible.map((v, i) => {
      const a = authors.get(v.ownerId);
      const [liked, faved, sound, remixSrc, reposted] = flags ? extra.slice(i * N, i * N + N) : [];
      const fsMedia = v.storage === 'fs';
      const rs = remixSrc?.exists ? remixSrc.data() : null;
      const remixOk = rs && rs.privacy === 'public' && !rs.hidden;
      return {
        id: v.id,
        caption: v.caption || '',
        category: v.category || 'other',
        sound: (sound?.exists && sound.data().title) || v.soundTitle || `original sound - ${a.displayName}`,
        soundId: flags ? (sound?.exists ? v.soundId : null) : v.soundId || null,
        kind: v.kind === 'photo' ? 'photo' : 'video',
        // photo posts: Cloudinary pictures (Public), or how many pictures to fetch from Firestore (others)
        photoUrls: v.kind === 'photo' && !fsMedia ? (v.photos || []).map((id) => media.photo(id)) : null,
        photoCount: v.kind === 'photo' ? (fsMedia ? v.photos || 1 : (v.photos || []).length) : 0,
        // the phone-sized copy first, once Cloudinary has made it; until then the uploaded file
        // (a brand-new copy is made while the first viewer waits, which made new videos stall)
        videoUrl: fsMedia || v.kind === 'photo' ? null : v.small === false ? media.original(v.publicId, v.format) : media.video(v.publicId, v.format),
        videoUrlAlt: fsMedia || v.kind === 'photo' ? null : v.small === false ? media.video(v.publicId, v.format) : media.videoBasic(v.publicId, v.format),
        smallUrl: fsMedia || v.kind === 'photo' || v.small !== false ? null : media.video(v.publicId, v.format),
        coverUrl: fsMedia ? null : v.kind === 'photo' ? media.photoCover((v.photos || [])[0]) : media.cover(v.publicId, v.coverOffset),
        privateMedia: fsMedia, // media is fetched from Firestore (vmedia/{id}) with the same access checks as the post
        mimeType: fsMedia ? (v.format === 'mp4' ? 'video/mp4' : 'video/webm') : 'video/mp4',
        duration: v.duration || 0, width: v.width || 0, height: v.height || 0,
        privacy: v.privacy,
        circleId: v.circleId || null,
        fromRoom: !!v.roomId, fromProject: !!v.projectId, // made with others: the audience stays where all agreed
        expiresAt: v.expiresAt || null,
        hideLikes: !!v.hideLikes,
        allowComments: v.allowComments !== false,
        allowRemix: v.allowRemix !== false,
        hlsUrl: fsMedia || v.kind === 'photo' ? null : media.hls(v.publicId),
        qualities: [],
        processing: false,
        remix: null && v.remixType ? { type: v.remixType, videoId: remixOk ? v.remixOf : null, username: remixOk ? remixOwners.get(rs.ownerId)?.username || null : null } : null,
        createdAt: v.createdAt,
        author: serializeUser(a),
        stats: {
          views: v.views || 0,
          // "Hide like count": a display choice of the author (the number is still stored with the post).
          likes: v.hideLikes && v.ownerId !== viewer ? null : v.likes || 0,
          comments: v.comments || 0, favorites: v.favorites || 0, shares: v.shares || 0, reposts: v.reposts || 0,
        },
        viewer: {
          liked: !!liked?.exists, favorited: !!faved?.exists, reposted: !!reposted?.exists,
          followingAuthor: following.has(v.ownerId), isAuthor: v.ownerId === viewer, hiddenByModerator: v.ownerId === viewer && !!v.hidden,
        },
        _raw: v,
      };
    });
  }
  const strip = (l) => l.map(({ _raw, ...v }) => v);
  // ---------------- keep for 7 / 30 days ----------------
  const KEEP_DAYS = [7, 30];
  const PHOTO_SECONDS = 3; // each photo shows for 3 seconds before the next (swipe to move sooner)
  const MAX_PHOTOS = 10;
  const isExpired = (x) => !!x.expiresAt && x.expiresAt <= Date.now();
  const clearing = new Set();
  /** Remove an expired Circle post: its media first (the rules check the post while doing so), then the post. */
  function clearExpiredPost(v, viewer) {
    if (!viewer || clearing.has(v.id)) return Promise.resolve(false);
    clearing.add(v.id);
    return (async () => {
      if (v.storage === 'fs') await deleteVmedia(v.id);
      await videos.doc(v.id).delete();
      return true;
    })().catch(() => false);
  }
  async function rawVideo(id) {
    if (!ID_RE.test(String(id || ''))) return null;
    try { const s = await videos.doc(String(id)).get(); return s.exists ? { id: s.id, ...s.data() } : null; } catch (e) { if (isDenied(e)) return null; throw e; }
  }
  async function getVideo(id, viewer, opts) { const r = await rawVideo(id); return r ? (await hydrate([r], viewer, opts))[0] || null : null; }
  async function mustVideo(id, viewer, opts) { const v = await getVideo(id, viewer, opts); if (!v) throw notFound('Video not found'); return v; }
  const publicVideos = () => videos.where('privacy', '==', 'public').where('hidden', '==', false);


  // Videos on someone's profile: public ones, plus Followers-only ones when I follow them (all of them for me).
  async function profileVideos(ownerId, viewer) {
    if (ownerId === viewer) return (await videos.where('ownerId', '==', ownerId).orderBy('createdAt', 'desc').limit(300).get()).docs;
    const pub = (await publicVideos().where('ownerId', '==', ownerId).orderBy('createdAt', 'desc').limit(300).get()).docs;
    if (!viewer || !(await follows(viewer, ownerId))) return pub;
    const fol = (await videos.where('ownerId', '==', ownerId).where('privacy', '==', 'followers').where('hidden', '==', false).orderBy('createdAt', 'desc').limit(100).get()).docs;
    return [...pub, ...fol].sort((a, b) => b.data().createdAt - a.data().createdAt);
  }

  // Someone's Circle posts that I may see: all of mine; for others, only those in Circles we are both in.
  async function profileCircleVideos(ownerId, viewer) {
    if (!viewer) return [];
    if (ownerId === viewer) return (await videos.where('ownerId', '==', ownerId).orderBy('createdAt', 'desc').limit(300).get()).docs.filter((d) => d.data().privacy === 'circle');
    const mine = await db.collectionGroup('members').where('uid', '==', viewer).orderBy('joinedAt', 'desc').limit(30).get();
    const ids = mine.docs.map((d) => d.data().circleId);
    const theirs = await Promise.all(ids.map((cid) => db.doc(`circles/${cid}/members/${ownerId}`).get().then((x) => (x.exists ? cid : null)).catch(() => null)));
    const shared = theirs.filter(Boolean);
    const feeds = await Promise.all(shared.map((cid) => videos.where('circleId', '==', cid).where('privacy', '==', 'circle').where('hidden', '==', false)
      .orderBy('createdAt', 'desc').limit(60).get().then((x) => x.docs).catch(() => [])));
    return feeds.flat().filter((d) => d.data().ownerId === ownerId).sort((a, b) => b.data().createdAt - a.data().createdAt);
  }

  // ---------------- private media (Followers / Circle / Only me) ----------------
  async function deleteVmedia(id) {
    const h = await db.doc(`vmedia/${id}`).get().catch(() => null);
    if (!h?.exists) return;
    const n = h.data().chunks || 0;
    const b = db.batch();
    for (let i = 0; i < n; i++) b.delete(db.doc(`vmedia/${id}/chunks/${i}`));
    b.delete(db.doc(`vmedia/${id}/chunks/cover`));
    b.delete(db.doc(`vmedia/${id}`));
    await b.commit();
  }

  // ---------------- circles ----------------
  async function myMembership(cid, me) {
    if (!me || !ID_RE.test(String(cid || ''))) return null;
    const m = await db.doc(`circles/${cid}/members/${me}`).get().catch(() => null);
    return m?.exists ? m.data() : null;
  }
  async function myCircle(cid, me) {
    // membership and the Circle together (the Circle read simply fails for non-members)
    const [m, s] = await Promise.all([myMembership(cid, me), db.doc(`circles/${cid}`).get().catch(() => null)]);
    if (!m) return null;
    return s?.exists ? { id: s.id, ...s.data(), myRole: m.role } : null;
  }
  async function deleteCircle(cid, me) {
    const base = db.doc(`circles/${cid}`);
    for (const sub of ['shares', 'invites', 'banned']) {
      const s = await base.collection(sub).limit(400).get().catch(() => ({ docs: [] }));
      for (const part of chunk(s.docs, 400)) { const b = db.batch(); part.forEach((d) => b.delete(d.ref)); await b.commit(); }
    }
    const ms = (await base.collection('members').limit(500).get()).docs.filter((d) => d.id !== me);
    for (const part of chunk(ms, 400)) { const b = db.batch(); part.forEach((d) => b.delete(d.ref)); await b.commit(); }
    const b = db.batch();
    b.delete(db.doc(`circles/${cid}/members/${me}`));
    b.delete(base);
    await b.commit();
  }
  const serializeCircle = (c, extra = {}) => ({ id: c.id, name: c.name, kind: c.kind, description: c.description || '', ownerId: c.ownerId, createdAt: c.createdAt, ...extra });

  // ---------------- notifications (best effort; rules tie each one to a real action) ----------------
  async function notify(to, actor, type, { videoId = null, commentId = null, circleId = null, projectId = null, roomId = null, watchId = null, inviteId = null } = {}) {
    if (!to || to === actor) return;
    if ((await getUsers([to])).get(to)?.notifOff?.includes(type)) return; // they turned these off
    let turnId = null;
    if (type === 'turn') turnId = `turn_${roomId}_${(await db.doc(`rooms/${roomId}`).get().catch(() => null))?.data?.()?.turn}`;
    const id = type === 'cinvite' ? `cinvite_${circleId}_${actor}` : type === 'watch' ? `watch_${watchId}` : type === 'voice' ? `voice_${videoId}_${commentId}` : type === 'tag' ? `tag_${videoId}`
      : type === 'room' ? `room_${roomId}` : type === 'turn' ? turnId : type === 'memory' ? `memory_${projectId}` : type === 'like' ? `like_${videoId}_${actor}` : type === 'repost' ? `repost_${videoId}_${actor}`
      : type === 'join' ? `join_${circleId}_${actor}` : type === 'follow' ? `follow_${actor}`
      : type === 'remix' ? `remix_${videoId}` : type === 'copyright' ? `copyright_${videoId}` : type === 'guidelines' ? `guidelines_${videoId}` : type.startsWith('report_') ? (videoId ? `rptv_${videoId}` : `rptc_${commentId}`) : type === 'mention' && !commentId ? `mentionv_${videoId}` : `${type}_${commentId}`;
    const data = { actorId: actor, type, videoId, commentId, read: false, createdAt: FV.serverTimestamp() };
    if (circleId) data.circleId = circleId;
    if (projectId) data.projectId = projectId;
    if (roomId) data.roomId = roomId;
    if (watchId) data.watchId = watchId;
    if (inviteId) data.inviteId = inviteId;
    await db.doc(`users/${to}/notifications/${id}`).set(data).catch(() => {});
  }
  async function notifyMentions(text, actor, extra) {
    for (const n of new Set([...String(text).matchAll(MENTION_RE)].map((m) => m[1].toLowerCase()))) {
      const u = await userByName(n);
      if (u) await notify(u.id, actor, 'mention', extra);
    }
  }

  // rate-limit stamp for the same batch
  const stamp = (batch, me, field) => batch.set(db.doc(`users/${me}/private/limits`), { [field]: FV.serverTimestamp() }, { merge: true });

  // ======================================================================= routes
  const routes = [];
  const on = (method, pattern, fn) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, fn });
  };
  /** Call another route from inside a route (same person). */
  const routeCall = async (method, path, c, body) => {
    const u = new URL(path, 'http://local');
    for (const rt of routes) {
      if (rt.method !== method) continue;
      const m = u.pathname.match(rt.re);
      if (m) return rt.fn({ params: Object.fromEntries(rt.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])), query: Object.fromEntries(u.searchParams), body }, c);
    }
    throw notFound('Unknown API route');
  };

  on('GET', '/api/auth/config', async () => ({ inviteRequired: false, providers: CONFIG.providers || [] }));
  on('GET', '/api/auth/me', async (r, c) => {
    if (!c.me) return { user: null, needsProfile: !!c.uid, email: c.email || null };
    if (c.me.suspended) return { user: null, suspended: true };
    // The app asks without counts at start-up (its live listeners fill the badges a moment later),
    // which saves a whole round trip before the first page appears.
    if (r.query.counts === '0') return { user: { ...serializeUser(c.me), isAdmin: isAdminCtx(c), email: c.email || '', emailVerified: !!c.emailVerified } };
    const [unreadN, convs] = await Promise.all([
      users.doc(c.me.id).collection('notifications').where('read', '==', false).limit(99).count().get().then((s) => s.data().count).catch(() => 0),
      db.collection('conversations').where('participants', 'array-contains', c.me.id).orderBy('lastMessageAt', 'desc').limit(100).get().catch(() => ({ docs: [] })),
    ]);
    return {
      user: { ...serializeUser(c.me), isAdmin: isAdminCtx(c), email: c.email || '', emailVerified: !!c.emailVerified },
      unreadNotifications: unreadN,
      unreadMessages: convs.docs.reduce((n, d) => n + Math.max(0, d.data().unread?.[c.me.id] || 0), 0),
    };
  });

  // Pick a username after the first sign-in.
  on('POST', '/api/auth/profile', async (r, c) => {
    if (!c.uid) throw new HttpError(401, 'Log in to continue.');
    if (c.me) throw new HttpError(409, 'Your profile already exists.');
    const username = String(r.body?.username || '').trim();
    if (!USERNAME_RE.test(username)) throw bad('Username must be 3-24 characters: letters, numbers, _ or .');
    const displayName = String(r.body?.displayName || username).trim().slice(0, 40) || username;
    const lower = username.toLowerCase();
    if ((await db.doc(`usernames/${lower}`).get()).exists) throw new HttpError(409, 'That username is taken.');
    const b = db.batch();
    b.set(db.doc(`usernames/${lower}`), { uid: c.uid });
    b.set(users.doc(c.uid), {
      username, usernameLower: lower, displayName, displayLower: displayName.toLowerCase(), bio: '', avatarId: null,
      verified: false, role: 'user', suspended: false, suspendedReason: '', followers: 0, following: 0, createdAt: FV.serverTimestamp(),
    });
    try { await b.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(409, 'That username is taken.'); throw e; }
    forget(c.uid);
    const s = await users.doc(c.uid).get();
    return { status: 201, user: serializeUser({ id: s.id, ...s.data() }) };
  });

  on('GET', '/api/categories', async () => ({ categories: CATEGORIES }));

  // ---------------- feeds ----------------
  let fyPool = null;
  // Discover: every Public video, newest first (by date and time), then older ones as you scroll.
  // cursor = the time of the last video shown; exclude = videos already on screen (e.g. one opened from a link).
  on('GET', '/api/feed/foryou', async (r, c) => {
    const viewer = c.me?.id || null;
    const count = toInt(r.query.count, 6, 1, 20);
    const before = toInt(r.query.cursor, 0, 0, Number.MAX_SAFE_INTEGER) || Number.MAX_SAFE_INTEGER;
    const exclude = new Set(String(r.query.exclude || '').split(',').filter(Boolean));
    const items = [];
    let after = before; let more = true;
    // a few rounds at most: some videos may be hidden from this viewer (blocked, removed)
    for (let round = 0; round < 4 && items.length <= count && more; round++) {
      const s = await publicVideos().where('createdAt', '<', ts(Math.min(after, 8.64e15))).orderBy('createdAt', 'desc').limit(count * 2 + 1).get();
      const docs = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      more = docs.length === count * 2 + 1;
      if (!docs.length) break;
      after = +docs[docs.length - 1].createdAt;
      const shown = await hydrate(docs.filter((v) => !exclude.has(v.id)), viewer);
      for (const v of shown) if (items.length <= count && !items.some((x) => x.id === v.id)) items.push(v);
    }
    const page = items.slice(0, count);
    return { items: strip(page), hasMore: items.length > count || more, cursor: page.length ? +page[page.length - 1].createdAt : before };
  });

  on('GET', '/api/feed/following', async (r, c) => {
    const me = requireUser(c);
    const count = toInt(r.query.count, 6, 1, 20);
    const before = (toInt(r.query.cursor, 0, 0, Number.MAX_SAFE_INTEGER) || Number.MAX_SAFE_INTEGER);
    const ids = [...await followingIds(me.id)];
    let docs = [];
    for (const part of chunk(ids, 30)) {
      const s = await publicVideos().where('ownerId', 'in', part).where('createdAt', '<', ts(Math.min(before, 8.64e15))).orderBy('createdAt', 'desc').limit(count * 2).get();
      docs = docs.concat(s.docs.map((d) => ({ id: d.id, ...d.data() })));
    }
    // Followers-only posts of the people I follow (one small query each; the newest 20 follows on the free plan).
    const recent = (await db.collection('follows').where('follower', '==', me.id).orderBy('createdAt', 'desc').limit(20).get()).docs.map((d) => d.data().followee);
    for (const owner of recent) {
      const s = await videos.where('ownerId', '==', owner).where('privacy', '==', 'followers').where('hidden', '==', false)
        .where('createdAt', '<', ts(Math.min(before, 8.64e15))).orderBy('createdAt', 'desc').limit(count).get().catch(() => ({ docs: [] }));
      docs = docs.concat(s.docs.map((d) => ({ id: d.id, ...d.data() })));
    }
    docs.sort((a, b) => b.createdAt - a.createdAt);
    const items = await hydrate(docs.slice(0, count + 1), me.id);
    const page = items.slice(0, count);
    return { items: strip(page), hasMore: items.length > count, cursor: page.length ? page[page.length - 1].createdAt : before };
  });

  // Circles feed on Home: every Circle I am in, newest first, each video labelled with its Circle's name.
  // Only Circles I belong to are read (the rules check membership for every query as well).
  on('GET', '/api/feed/circles', async (r, c) => {
    const me = requireUser(c);
    const count = toInt(r.query.count, 6, 1, 20);
    const before = (toInt(r.query.cursor, 0, 0, Number.MAX_SAFE_INTEGER) || Number.MAX_SAFE_INTEGER);
    const mine = await db.collectionGroup('members').where('uid', '==', me.id).orderBy('joinedAt', 'desc').limit(30).get();
    const ids = mine.docs.map((d) => d.data().circleId);
    if (!ids.length) return { items: [], hasMore: false, cursor: before, circles: 0 };
    const [snaps, lists] = await Promise.all([
      db.getAll(...ids.map((id) => db.doc(`circles/${id}`))),
      Promise.all(ids.map((cid) => videos.where('circleId', '==', cid).where('privacy', '==', 'circle').where('hidden', '==', false)
        .where('createdAt', '<', ts(Math.min(before, 8.64e15))).orderBy('createdAt', 'desc').limit(count + 1).get()
        .then((x) => x.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []))),
    ]);
    const names = new Map(snaps.filter((x) => x.exists).map((x) => [x.id, x.data().name]));
    const all = lists.flat().filter((v) => names.has(v.circleId)).sort((a, b) => b.createdAt - a.createdAt);
    const items = await hydrate(all.slice(0, count), me.id);
    for (const it of items) it.circleName = names.get(it.circleId) || 'Circle';
    return { items: strip(items), hasMore: all.length > count, cursor: items.length ? items[items.length - 1].createdAt : before, circles: ids.length };
  });

  on('GET', '/api/explore', async (r, c) => {
    const category = String(r.query.category || 'all');
    const count = toInt(r.query.count, 24, 1, 60);
    const offset = toInt(r.query.cursor, 0, 0, 200);
    let q = publicVideos();
    if (category !== 'all' && CATEGORIES.includes(category)) q = q.where('category', '==', category);
    const s = await q.orderBy('likes', 'desc').limit(offset + count + 1).get();
    const slice = s.docs.slice(offset);
    const items = await hydrate(slice.slice(0, count), c.me?.id || null, { flags: false });
    return { items: strip(items), hasMore: slice.length > count && offset + count < 200, cursor: offset + count };
  });

  // ---------------- videos ----------------
  on('POST', '/api/videos', async (r, c) => {
    fyPool = null; // Discover shows the change straight away
    const me = requireUser(c);
    requireVerified(c);
    const b = r.body || {};
    // Photo posts: 1-10 pictures, on Cloudinary (Public) or in Firestore (everyone else), shown as a swipeable slideshow.
    const photoList = Array.isArray(b.photos) ? b.photos : null; // [{ public_id, width, height }] from Cloudinary
    const isPhoto = !!photoList || b.media?.kind === 'photos';
    const up = photoList ? { public_id: null, format: 'jpg' } : b.upload || {};
    const fsm = b.media || null; // { id, mime, duration, width, height } from POST /api/vmedia
    const privacy = AUDIENCES.includes(b.privacy) ? b.privacy : 'public';
    if (photoList) {
      if (privacy !== 'public') throw bad('Fans, Circle and Only-me photo posts are uploaded privately - use the app\'s Post button.');
      if (!photoList.length || photoList.length > MAX_PHOTOS) throw bad(`Choose 1 to ${MAX_PHOTOS} photos.`);
      for (const ph of photoList) if (!new RegExp(`^((tiktik|tiotik)/)?(vemy|tiktik|tiotik)/photos/${me.id}/[A-Za-z0-9_-]{6,80}$`).test(String(ph?.public_id || ''))) throw bad('A photo upload is not valid.');
    } else if (privacy === 'public' ? !up.public_id : !fsm?.id) throw bad('A video file is required.');
    if (isPhoto && b.soundId) throw bad('Photo posts cannot use a sound.');
    let circle = null;
    if (privacy === 'circle') {
      circle = await myCircle(cleanId(b.circleId), me.id);
      if (!circle) throw forbidden('Choose a Circle you belong to.');
    }
    const caption = String(b.caption || '').slice(0, 2200);
    const tags = hashtagsOf(caption);
    const sound = String(b.sound || '').trim().slice(0, 100);
    let soundId = b.soundId ? cleanId(b.soundId) : null;
    if (soundId) {
      const s = await db.doc(`sounds/${soundId}`).get();
      if (!s.exists) throw bad('That sound is no longer available.');
      // only original sounds can be reused: songs and sounds by others can't be passed on through Vemy
      if (s.data().reusable === false && s.data().ownerId !== me.id) throw bad("Only original sounds can be reused. Songs owned by others can't be shared through Vemy.");
      if (s.data().sourceVideoId) {
        const src = await rawVideo(s.data().sourceVideoId);
        if (!src || (src.privacy !== 'public' && src.ownerId !== me.id)) throw bad('That sound is no longer available.');
      }
    }
    let remixOf = null;
    const remixType = null; // Duet and Stitch were removed from Vemy
    if (remixType && privacy === 'circle') throw bad('Duets and Stitches can be posted publicly, to followers or only to you.');
    if (remixType) {
      const src = await rawVideo(b.remixOf);
      if (!src || src.privacy !== 'public' || src.hidden) throw bad('The original video is not available.');
      if (src.allowRemix === false && src.ownerId !== me.id) throw forbidden(`The creator turned off ${remixType === 'duet' ? 'Duets' : 'Stitches'} for this video.`);
      remixOf = src;
    }
    const limits = await db.doc(`users/${me.id}/private/limits`).get();
    const L = limits.exists ? limits.data() : {};
    if (L.lastPost && Date.now() - L.lastPost < 10_000) throw new HttpError(429, 'Please wait 10 seconds between posts.');
    const ref = fsm ? videos.doc(cleanId(fsm.id)) : videos.doc();
    const doc = {
      ownerId: me.id, caption, category: CATEGORIES.includes(b.category) ? b.category : 'other', soundTitle: sound, soundId: soundId || null,
      publicId: fsm || isPhoto ? null : up.public_id,
      format: isPhoto ? 'jpg' : fsm ? (fsm.mime === 'video/mp4' ? 'mp4' : 'webm') : ['mp4', 'webm', 'mov'].includes(up.format) ? up.format : 'mp4',
      duration: isPhoto ? (photoList ? photoList.length : toInt(fsm.count, 1, 1, MAX_PHOTOS)) * PHOTO_SECONDS
        : Math.min(180, Math.round((Number(fsm ? fsm.duration : up.duration) || Number(b.duration) || 1) * 100) / 100),
      width: toInt((photoList ? photoList[0] : fsm || up).width ?? b.width, 0, 0, 8192), height: toInt((photoList ? photoList[0] : fsm || up).height ?? b.height, 0, 0, 8192),
      ...(isPhoto ? { kind: 'photo', photos: photoList ? photoList.map((ph) => ph.public_id) : toInt(fsm.count, 1, 1, MAX_PHOTOS) } : {}),
      coverOffset: Math.max(0, Math.round((Number(b.coverOffset) || 0) * 10) / 10),
      privacy, hidden: false, storage: fsm ? 'fs' : 'cloudinary', circleId: circle ? circle.id : null,
      ...(!fsm && !isPhoto ? { small: false } : {}),
      hideLikes: b.hideLikes === true, reposts: 0,
      ...(b.projectId ? { projectId: cleanId(b.projectId) } : {}),
      ...(b.roomId ? { roomId: cleanId(b.roomId) } : {}),
      // Circle posts can be kept for 7 or 30 days (0 / missing = until deleted)
      ...(privacy === 'circle' && KEEP_DAYS.includes(Number(b.keepDays)) ? { expiresAt: ts(Date.now() + Number(b.keepDays) * DAY) } : {}),
      allowComments: b.allowComments !== false, allowRemix: b.allowRemix !== false,
      remixOf: remixOf?.id || null, remixType: remixOf ? remixType : null,
      views: 0, completions: 0, likes: 0, comments: 0, favorites: 0, shares: 0,
      createdAt: FV.serverTimestamp(), hashtags: tags, keywords: keywordsOf(caption, me.username, sound),
    };
    const write = async (day) => {
      const batch = db.batch();
      if (!soundId && !fsm && !isPhoto) {
        const sref = db.collection('sounds').doc();
        doc.soundId = sref.id;
        const title = (sound || `original sound - ${me.displayName}`).slice(0, 100);
        batch.set(sref, { ownerId: me.id, title, titleLower: title.toLowerCase(), publicId: up.public_id, duration: doc.duration, sourceVideoId: ref.id, createdAt: FV.serverTimestamp(), reusable: b.othersMusic !== true });
      }
      batch.set(ref, doc);
      batch.set(db.doc(`users/${me.id}/private/limits`), {
        lastPost: FV.serverTimestamp(), postDay: day, postsToday: L.postDay === day ? (L.postsToday || 0) + 1 : 1,
      }, { merge: true });
      if (privacy === 'public') for (const t of tags) batch.set(db.doc(`hashtags/${t}`), { name: t, lastUsedAt: FV.serverTimestamp() });
      await batch.commit();
    };
    const today = Math.floor(Date.now() / DAY);
    // (no daily limit on posts)
    try { await write(today); } catch (e) {
      if (!isDenied(e)) throw e;
      // The day may have just rolled over on the server clock; try once with the neighbouring day.
      try { await write(today + (Date.now() % DAY > DAY / 2 ? 1 : -1)); } catch (e2) { if (isDenied(e2)) throw forbidden('The post was refused (posting too often, or the upload is not valid).'); throw e2; }
    }
    // notifications go out in the background: the post is already saved
    if (privacy === 'public') notifyMentions(caption, me.id, { videoId: ref.id }).catch(() => {});
    if (remixOf) notify(remixOf.ownerId, me.id, 'remix', { videoId: ref.id }).catch(() => {});
    return { status: 201, video: strip([await mustVideo(ref.id, me.id)])[0] };
  });

  // admins can open any post (Only me, hidden, any Circle) to look after it; the database rules allow them too
  on('GET', '/api/videos/:id', async (r, c) => ({ video: strip([await mustVideo(r.params.id, c.me?.id || null, { admin: isAdminCtx(c) })])[0] }));

  on('PATCH', '/api/videos/:id', async (r, c) => {
    fyPool = null; // Discover shows the change straight away
    const me = requireUser(c);
    const v = await mustVideo(r.params.id, me.id);
    if (!v.viewer.isAuthor) throw forbidden('You can only edit your own videos.');
    const b = r.body || {};
    const patch = {};
    if (b.privacy !== undefined && b.privacy !== v.privacy) {
      const fsMedia = v._raw.storage === 'fs';
      if (!fsMedia && !['public', 'private'].includes(b.privacy)) {
        throw bad('This video is stored on the public media service, so it can only be Public or Only me. To share it with Followers or a Circle, post it again with that audience.');
      }
      if (fsMedia && !(['followers', 'private'].includes(b.privacy) || (b.privacy === 'circle' && v._raw.circleId))) {
        throw bad('Fans, Circle and Only-me videos cannot be made public. Post it again as Public instead.');
      }
      patch.privacy = b.privacy;
    }
    if (typeof b.hideLikes === 'boolean') patch.hideLikes = b.hideLikes;
    if (typeof b.allowComments === 'boolean') patch.allowComments = b.allowComments;
    if (typeof b.allowRemix === 'boolean') patch.allowRemix = b.allowRemix;
    if (b.caption !== undefined) {
      if (typeof b.caption !== 'string' || b.caption.length > 2200) throw bad('Caption must be text with a maximum of 2200 characters.');
      patch.caption = b.caption.trim();
      patch.hashtags = hashtagsOf(patch.caption);
      patch.keywords = keywordsOf(patch.caption, me.username, v._raw.soundTitle);
    }
    if (Object.keys(patch).length) await videos.doc(v.id).update(patch);
    if (patch.hashtags) for (const t of patch.hashtags) await db.doc(`hashtags/${t}`).set({ name: t, lastUsedAt: FV.serverTimestamp() }).catch(() => {});
    return { video: strip([await mustVideo(v.id, me.id)])[0] };
  });

  // Change who can watch ANY of your posts. When the file must move (Public files live on Cloudinary, everyone
  // else's in Firestore), it is copied across on this phone and the post keeps its id, Hi5s and Says.
  // Note: a Cloudinary file can't be deleted from the app (that needs the account's secret key), so when a
  // Public post becomes Fans / Circle the old public copy stays on Cloudinary under a hard-to-guess address
  // until an admin removes it from the Cloudinary console. The app says so before moving.
  // An admin can do the same for anyone's post (the file stays the owner's; a Circle must be one the owner is in).
  async function ownersCircle(cid, owner) {
    if (!ID_RE.test(String(cid || ''))) return null;
    const [m, s] = await Promise.all([db.doc(`circles/${cid}/members/${owner}`).get().catch(() => null), db.doc(`circles/${cid}`).get().catch(() => null)]);
    return m?.exists && s?.exists ? { id: s.id, ...s.data() } : null;
  }
  on('POST', '/api/videos/:id/audience', async (r, c) => {
    fyPool = null;
    const me = requireUser(c);
    requireVerified(c);
    const admin = isAdminCtx(c);
    const v = await mustVideo(r.params.id, me.id, { admin });
    const mine = v.viewer.isAuthor;
    if (!mine && !admin) throw forbidden('You can only edit your own videos.');
    const raw = v._raw;
    const owner = raw.ownerId; // the file always stays the owner's, also when an admin moves it
    const b = r.body || {};
    const to = AUDIENCES.includes(b.privacy) ? b.privacy : null;
    if (!to) throw bad('Choose who can watch.');
    let circle = null;
    if (to === 'circle') {
      if (!(b.circleId || raw.circleId)) throw bad('Choose a Circle.');
      const cid = cleanId(b.circleId || raw.circleId);
      circle = mine ? await myCircle(cid, me.id) : await ownersCircle(cid, owner);
      if (!circle) throw forbidden(mine ? 'Choose a Circle you belong to.' : "Choose one of the owner's Circles.");
    }
    if ((raw.roomId || raw.projectId) && to !== 'private' && !(to === raw.privacy && (to !== 'circle' || circle.id === raw.circleId))) {
      throw bad('This video was made together with others, so it can only stay where everyone agreed, or be Only me.');
    }
    const progress = typeof b.onProgress === 'function' ? b.onProgress : () => {};
    const fs = raw.storage === 'fs';
    const circleId = circle ? circle.id : null;
    const isPhoto = raw.kind === 'photo';
    // same place: just change the audience
    if ((!fs && ['public', 'private'].includes(to)) || (fs && to !== 'public')) {
      if (to === raw.privacy && circleId === (raw.circleId || null)) return { video: strip([v])[0] };
      await videos.doc(v.id).update({ privacy: to, circleId, ...(to === 'circle' ? {} : { expiresAt: FV.deleteField() }) });
      // nothing else changed: answer straight away instead of reading the whole video again (one wait less)
      const video = { ...strip([v])[0], privacy: to, circleId, ...(to === 'circle' ? {} : { expiresAt: null }) };
      return { video, moved: false };
    }
    const fetchBytes = async (url) => { const res = await fetch(url); if (!res.ok) throw new Error(`download failed (${res.status})`); return new Uint8Array(await res.arrayBuffer()); };
    if (!fs) {
      // Public (Cloudinary) -> Fans / Circle: copy the file into Firestore under the same id
      progress(0.02);
      let bytes = null; let mime = 'video/mp4'; let photos = null;
      if (isPhoto) {
        photos = [];
        for (const id of raw.photos || []) photos.push(await fetchBytes(media.photo(id).replace('w_1080,h_1920,c_limit,q_auto', 'w_1080,h_1920,c_limit,q_70')));
        if (photos.some((x) => x.length > PRIVATE_MEDIA.chunk)) throw bad('A photo is too large to move. Post it again with that audience instead.');
        bytes = concatBytes(photos); mime = 'image/jpeg';
      } else {
        for (const url of [media.video(raw.publicId, raw.format), media.original(raw.publicId, raw.format)]) {
          try { const x = await fetchBytes(url); if (!bytes || x.length < bytes.length) bytes = x; if (bytes.length <= PRIVATE_MEDIA.maxBytes) break; } catch { /* try the next copy */ }
        }
        if (!bytes) throw bad("The video file couldn't be downloaded to move it. Try again later.");
        if (bytes.length > PRIVATE_MEDIA.maxBytes) throw new HttpError(413, `This video is ${(bytes.length / 1048576).toFixed(1)} MB; Fans, Circle and Only-me videos can be up to ${PRIVATE_MEDIA.maxBytes / 1048576} MB on the free plan.`);
        mime = bytes[4] === 0x66 && bytes[5] === 0x74 ? 'video/mp4' : 'video/webm';
      }
      progress(0.4);
      let cover = null;
      if (!isPhoto) { try { cover = await fetchBytes(media.cover(raw.publicId, raw.coverOffset)); if (cover.length > PRIVATE_MEDIA.maxCoverBytes) cover = null; } catch { cover = null; } }
      const n = photos ? photos.length : Math.ceil(bytes.length / PRIVATE_MEDIA.chunk);
      const hb = db.batch();
      hb.set(db.doc(`vmedia/${v.id}`), { ownerId: owner, mime, bytes: bytes.length, chunks: n, coverBytes: cover ? cover.length : 0, createdAt: FV.serverTimestamp() });
      if (mine) stamp(hb, me.id, 'lastMedia'); // (an admin moving several posts doesn't wait 20 s each)
      try { await hb.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'Please wait 20 seconds between uploads, then try again.'); throw e; }
      try {
        const parts = Array.from({ length: n }, (_, i) => i); if (cover) parts.push('cover');
        let done = 0;
        const total = parts.length;
        const send = async () => { while (parts.length) { const i = parts.shift(); const data = i === 'cover' ? cover : photos ? photos[i] : bytes.subarray(i * PRIVATE_MEDIA.chunk, (i + 1) * PRIVATE_MEDIA.chunk); await db.doc(`vmedia/${v.id}/chunks/${i}`).set({ d: FV.bytes(data) }); progress(0.4 + (0.5 * ++done) / total); } };
        await Promise.all([send(), send(), send()]);
        await videos.doc(v.id).update({ storage: 'fs', publicId: null, privacy: to, circleId, small: FV.deleteField(), ...(isPhoto ? { photos: n } : { format: mime === 'video/mp4' ? 'mp4' : 'webm' }), ...(to === 'circle' ? {} : { expiresAt: FV.deleteField() }) });
      } catch (e) { await deleteVmedia(v.id).catch(() => {}); throw e; }
      progress(1);
      return { video: strip([await mustVideo(v.id, me.id, { admin })])[0], moved: true, publicCopyLeft: true };
    }
    // Fans / Circle / Only me (Firestore) -> Public: upload the file to Cloudinary, then remove the Firestore copy
    progress(0.02);
    const get = (part) => routeCall('GET', `/api/vmedia/${v.id}/${part}`, c);
    let patch;
    if (isPhoto) {
      const ids = [];
      for (let i = 0; i < (raw.photos || 1); i++) {
        const { bytes } = await get(String(i));
        const up = await uploadToCloudinary('photos', owner, new File([bytes], `photo${i}.jpg`, { type: 'image/jpeg' }));
        ids.push(up.public_id); progress(0.1 + (0.8 * (i + 1)) / (raw.photos || 1));
      }
      patch = { storage: 'cloudinary', photos: ids, publicId: null };
    } else {
      const { bytes, mime } = await get('video');
      const up = await uploadToCloudinary('videos', owner, new File([bytes], `video.${mime === 'video/mp4' ? 'mp4' : 'webm'}`, { type: mime }), (x) => progress(0.1 + x * 0.8));
      patch = { storage: 'cloudinary', publicId: up.public_id, format: ['mp4', 'webm', 'mov'].includes(up.format) ? up.format : 'mp4', small: false };
    }
    await videos.doc(v.id).update({ ...patch, privacy: 'public', circleId: null, expiresAt: FV.deleteField() });
    await deleteVmedia(v.id).catch(() => {});
    progress(1);
    return { video: strip([await mustVideo(v.id, me.id, { admin })])[0], moved: true };
  });

  // Edit the video itself again (after the editor made a new file): same post, id, Hi5s and Says.
  // body: { file: File, duration, width, height, cover?: Uint8Array (JPEG, private posts), onProgress? }
  on('POST', '/api/videos/:id/media', async (r, c) => {
    fyPool = null;
    const me = requireUser(c);
    requireVerified(c);
    const v = await mustVideo(r.params.id, me.id);
    if (!v.viewer.isAuthor) throw forbidden('You can only edit your own videos.');
    const raw = v._raw;
    if (raw.kind === 'photo') throw bad('Photo posts can change their caption and audience; to change the pictures, post them again.');
    if (raw.roomId || raw.projectId) throw bad('This video was made together with others, so its pictures and sound stay as everyone agreed.');
    const b = r.body || {};
    const file = b.file;
    if (!file || !file.size) throw bad('A video file is required.');
    const progress = typeof b.onProgress === 'function' ? b.onProgress : () => {};
    const dims = { duration: Math.min(180, Math.round((Number(b.duration) || raw.duration || 1) * 100) / 100), width: toInt(b.width, raw.width || 0, 0, 8192), height: toInt(b.height, raw.height || 0, 0, 8192), coverOffset: 0 };
    if (raw.storage === 'fs') {
      const mime = String(file.type || '').split(';')[0];
      if (!['video/mp4', 'video/webm'].includes(mime)) throw bad('Fans, Circle and Only-me videos must be MP4 or WebM.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > PRIVATE_MEDIA.maxBytes) throw new HttpError(413, `The edited video is ${(bytes.length / 1048576).toFixed(1)} MB; Fans, Circle and Only-me videos can be up to ${PRIVATE_MEDIA.maxBytes / 1048576} MB. Make it shorter.`);
      const cover = b.cover instanceof Uint8Array && b.cover.length <= PRIVATE_MEDIA.maxCoverBytes ? b.cover : null;
      const write = async (data, m, cov) => {
        await deleteVmedia(v.id);
        const n = Math.ceil(data.length / PRIVATE_MEDIA.chunk);
        const hb = db.batch();
        hb.set(db.doc(`vmedia/${v.id}`), { ownerId: me.id, mime: m, bytes: data.length, chunks: n, coverBytes: cov ? cov.length : 0, createdAt: FV.serverTimestamp() });
        stamp(hb, me.id, 'lastMedia');
        try { await hb.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'Please wait 20 seconds between uploads, then try again.'); throw e; }
        const parts = Array.from({ length: n }, (_, i) => i); if (cov) parts.push('cover');
        const total = parts.length; let done = 0;
        const send = async () => { while (parts.length) { const i = parts.shift(); await db.doc(`vmedia/${v.id}/chunks/${i}`).set({ d: FV.bytes(i === 'cover' ? cov : data.subarray(i * PRIVATE_MEDIA.chunk, (i + 1) * PRIVATE_MEDIA.chunk)) }); progress((0.9 * ++done) / total); } };
        await Promise.all([send(), send(), send()]);
      };
      try {
        await write(bytes, mime, cover);
        await videos.doc(v.id).update({ format: mime === 'video/mp4' ? 'mp4' : 'webm', ...dims });
      } catch (e) {
        throw new HttpError(e.status || 500, `${e.message} The video could not be saved; wait 20 seconds and save it again from the editor.`);
      }
    } else {
      const up = await uploadToCloudinary('videos', me.id, file, (x) => progress(x * 0.9));
      await videos.doc(v.id).update({ publicId: up.public_id, format: ['mp4', 'webm', 'mov'].includes(up.format) ? up.format : 'mp4', small: false, ...dims });
    }
    progress(1);
    return { video: strip([await mustVideo(v.id, me.id)])[0] };
  });

  // Edit the pictures of a photo post again (filters, text, stickers... in the editor): same post, Hi5s and Says.
  // body: { photos: Uint8Array[] (JPEG, each made small on the phone), width, height, cover?: Uint8Array, onProgress? }
  on('POST', '/api/videos/:id/photos', async (r, c) => {
    fyPool = null;
    const me = requireUser(c);
    requireVerified(c);
    const v = await mustVideo(r.params.id, me.id);
    if (!v.viewer.isAuthor) throw forbidden('You can only edit your own posts.');
    const raw = v._raw;
    if (raw.kind !== 'photo') throw bad('This post is a video; edit the video itself instead.');
    if (raw.roomId || raw.projectId) throw bad('This post was made together with others, so its pictures stay as everyone agreed.');
    const b = r.body || {};
    const pics = Array.isArray(b.photos) ? b.photos : [];
    if (!pics.length || pics.length > MAX_PHOTOS || pics.some((x) => !(x instanceof Uint8Array) || !x.length || x.length > PRIVATE_MEDIA.chunk)) {
      throw bad(`Choose 1 to ${MAX_PHOTOS} photos (each is made smaller automatically).`);
    }
    const progress = typeof b.onProgress === 'function' ? b.onProgress : () => {};
    const dims = { width: toInt(b.width, raw.width || 0, 0, 8192), height: toInt(b.height, raw.height || 0, 0, 8192) };
    if (raw.storage === 'fs') {
      const cover = b.cover instanceof Uint8Array && b.cover.length <= PRIVATE_MEDIA.maxCoverBytes ? b.cover : null;
      const all = concatBytes(pics);
      if (all.length > PRIVATE_MEDIA.maxBytes) throw new HttpError(413, `These photos are ${(all.length / 1048576).toFixed(1)} MB together; Fans, Circle and Only-me posts can be up to ${PRIVATE_MEDIA.maxBytes / 1048576} MB. Use fewer photos.`);
      await deleteVmedia(v.id);
      const hb = db.batch();
      hb.set(db.doc(`vmedia/${v.id}`), { ownerId: me.id, mime: 'image/jpeg', bytes: all.length, chunks: pics.length, coverBytes: cover ? cover.length : 0, createdAt: FV.serverTimestamp() });
      stamp(hb, me.id, 'lastMedia');
      try { await hb.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'Please wait 20 seconds between uploads, then try again.'); throw e; }
      const parts = pics.map((_, i) => i); if (cover) parts.push('cover');
      const total = parts.length; let done = 0;
      const send = async () => { while (parts.length) { const i = parts.shift(); await db.doc(`vmedia/${v.id}/chunks/${i}`).set({ d: FV.bytes(i === 'cover' ? cover : pics[i]) }); progress((0.9 * ++done) / total); } };
      try {
        await Promise.all([send(), send(), send()]);
        await videos.doc(v.id).update({ photos: pics.length, ...dims });
      } catch (e) { throw new HttpError(e.status || 500, `${e.message} The photos could not be saved; wait 20 seconds and save them again.`); }
    } else {
      const ids = [];
      for (let i = 0; i < pics.length; i++) {
        const up = await uploadToCloudinary('photos', me.id, new File([pics[i]], `photo-${i + 1}.jpg`, { type: 'image/jpeg' }), (x) => progress((0.9 * (i + x)) / pics.length));
        ids.push(up.public_id);
      }
      await videos.doc(v.id).update({ photos: ids, ...dims });
    }
    progress(1);
    return { video: strip([await mustVideo(v.id, me.id)])[0] };
  });

  on('DELETE', '/api/videos/:id', async (r, c) => {
    fyPool = null; // Discover shows the change straight away
    const me = requireUser(c);
    const v = await rawVideo(cleanId(r.params.id));
    if (!v) throw notFound('Video not found');
    if (v.ownerId !== me.id) throw forbidden('You can only delete your own videos.');
    // voice replies and tags of a Circle video go with it (removed first, while the rules can still check the video)
    for (const sub of ['voices', 'tags']) {
      const s = await videos.doc(v.id).collection(sub).limit(200).get().catch(() => ({ docs: [] }));
      await Promise.all(s.docs.map((d) => d.ref.delete().catch(() => {})));
    }
    await videos.doc(v.id).delete();
    if (v.storage === 'fs') await deleteVmedia(v.id).catch(() => {});
    await memories.deletePoints(v.id).catch(() => {});
    const own = await db.collection('sounds').where('sourceVideoId', '==', v.id).limit(5).get();
    for (const s of own.docs) if (s.data().ownerId === me.id) await s.ref.delete().catch(() => {});
    return { ok: true };
  });

  on('GET', '/api/videos/:id/related', async (r, c) => {
    const viewer = c.me?.id || null;
    const v = await mustVideo(r.params.id, viewer, { flags: false });
    const seen = new Map();
    const add = (s) => s.docs.forEach((d) => { if (d.id !== v.id) seen.set(d.id, { id: d.id, ...d.data() }); });
    add(await publicVideos().where('category', '==', v.category).limit(40).get());
    const tags = (v._raw.hashtags || []).slice(0, 10);
    if (tags.length) add(await publicVideos().where('hashtags', 'array-contains-any', tags).limit(40).get());
    const items = (await hydrate([...seen.values()], viewer, { flags: false })).sort((a, b) => b.stats.likes - a.stats.likes || b.createdAt - a.createdAt).slice(0, 12);
    return { items: strip(items) };
  });

  function toggle(sub, field, notifType) {
    return (want) => async (r, c) => {
      const me = requireUser(c);
      const v = await mustVideo(r.params.id, me.id, { flags: false });
      const mark = videos.doc(v.id).collection(sub).doc(me.id);
      const has = (await mark.get()).exists;
      if (has !== want) {
        const b = db.batch();
        if (want) b.set(mark, { uid: me.id, videoId: v.id, createdAt: FV.serverTimestamp() }); else b.delete(mark);
        b.update(videos.doc(v.id), { [field]: FV.increment(want ? 1 : -1) });
        try { await b.commit(); } catch (e) { if (isDenied(e)) throw forbidden("You can't do that on this video."); throw e; }
        if (want) {
          db.doc(`users/${me.id}/private/prefs`).set({ affinity: { [v.category]: FV.increment(1) } }, { merge: true }).catch(() => {});
          if (notifType) await notify(v.author.id, me.id, notifType, { videoId: v.id });
        }
      }
      return { video: strip([await mustVideo(v.id, me.id)])[0] };
    };
  }
  const likeT = toggle('likes', 'likes', 'like');
  const favT = toggle('favorites', 'favorites', null);
  on('POST', '/api/videos/:id/like', likeT(true));
  on('DELETE', '/api/videos/:id/like', likeT(false));
  on('POST', '/api/videos/:id/favorite', favT(true));
  on('DELETE', '/api/videos/:id/favorite', favT(false));

  on('POST', '/api/videos/:id/share', async (r, c) => {
    const viewer = c.me?.id || null;
    const v = await mustVideo(r.params.id, viewer, { flags: false });
    // Each signed-in person counts once per video.
    if (viewer && !c.me.suspended) {
      const mark = videos.doc(v.id).collection('shares').doc(viewer);
      if (!(await mark.get()).exists) {
        const b = db.batch();
        b.set(mark, { createdAt: FV.serverTimestamp() });
        b.update(videos.doc(v.id), { shares: FV.increment(1) });
        await b.commit().catch(() => {});
      }
    }
    return { video: strip([await mustVideo(v.id, viewer)])[0] };
  });

  on('POST', '/api/videos/:id/view', async (r, c) => {
    const viewer = c.me?.id || null;
    if (!viewer) return { ok: true }; // only signed-in views are counted on the free plan
    const v = await rawVideo(r.params.id);
    if (!v) return { ok: true };
    const w = db.doc(`users/${viewer}/watch/${v.id}`);
    const prev = await w.get();
    const p = prev.exists ? prev.data() : null;
    if (p && Date.now() - p.lastAt < 11_000) return { ok: true };
    const done = r.body?.completed ? 1 : 0;
    const b = db.batch();
    b.set(w, { lastAt: FV.serverTimestamp(), views: (p?.views || 0) + 1, ms: (p?.ms || 0) + toInt(r.body?.watchedMs, 0, 0, 3_600_000), completed: (p?.completed || 0) + done });
    b.update(videos.doc(v.id), { views: FV.increment(1), completions: FV.increment(done) });
    await b.commit().catch(() => {});
    if (done) db.doc(`users/${viewer}/private/prefs`).set({ affinity: { [v.category]: FV.increment(1) } }, { merge: true }).catch(() => {});
    return { ok: true };
  });

  // ---------------- comments ----------------
  async function serializeComments(docs, viewer) {
    const list = docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => !x.deleted);
    const [authors, blocked] = await Promise.all([getUsers(list.map((x) => x.uid)), blockedByMe(viewer)]);
    const shown = list.filter((x) => !x.hidden && authors.get(x.uid) && !authors.get(x.uid).suspended && !blocked.has(x.uid));
    const likes = viewer && shown.length ? await db.getAll(...shown.map((x) => db.doc(`comments/${x.id}/clikes/${viewer}`))) : [];
    return shown.map((x, i) => ({
      id: x.id, videoId: x.videoId, parentId: x.parentId, body: x.body, createdAt: x.createdAt, likes: x.likes || 0, liked: !!likes[i]?.exists,
      replyCount: x.replies || 0, isMine: x.uid === viewer, author: serializeUser(authors.get(x.uid)),
    }));
  }
  on('GET', '/api/videos/:id/comments', async (r, c) => {
    const viewer = c.me?.id || null;
    const vid = cleanId(r.params.id);
    const parent = r.query.parent ? cleanId(r.query.parent) : null;
    // the video and its comments are asked for at the same time (was one after the other)
    const q = parent
      ? db.collection('comments').where('videoId', '==', vid).where('parentId', '==', parent).where('hidden', '==', false).orderBy('createdAt', 'asc').limit(200).get()
      : db.collection('comments').where('videoId', '==', vid).where('parentId', '==', null).where('hidden', '==', false).orderBy('likes', 'desc').orderBy('createdAt', 'desc').limit(200).get();
    q.catch(() => {});
    const v = await mustVideo(vid, viewer, { flags: false });
    const s = await q;
    return { items: await serializeComments(s.docs, viewer), allowComments: v.allowComments };
  });
  on('POST', '/api/videos/:id/comments', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const v = await mustVideo(r.params.id, me.id, { flags: false });
    if (!v.allowComments && !v.viewer.isAuthor) throw forbidden('Say is turned off for this video.');
    const body = String(r.body?.body || '').trim();
    if (!body) throw bad('Say something first.');
    if (body.length > 500) throw bad('Keep it under 500 characters.');
    let parentId = r.body?.parentId ? cleanId(r.body.parentId) : null;
    let parent = null;
    if (parentId) {
      const p = await db.doc(`comments/${parentId}`).get().catch(() => null);
      if (!p?.exists || p.data().videoId !== v.id || p.data().hidden || p.data().deleted) throw bad('Reply target not found.');
      parent = { id: p.id, ...p.data() };
      if (parent.parentId) {
        const top = await db.doc(`comments/${parent.parentId}`).get();
        parent = { id: top.id, ...top.data(), replyTo: parent };
        parentId = top.id; // keep threads one level deep
      }
    }
    const ref = db.collection('comments').doc();
    const b = db.batch();
    b.set(ref, { videoId: v.id, uid: me.id, parentId, body, likes: 0, replies: 0, deleted: false, hidden: false, createdAt: FV.serverTimestamp() });
    b.update(videos.doc(v.id), { comments: FV.increment(1), lastCommentId: ref.id });
    if (parentId) b.update(db.doc(`comments/${parentId}`), { replies: FV.increment(1), lastReplyId: ref.id });
    stamp(b, me.id, 'lastComment');
    try { await b.commit(); } catch (e) {
      if (isDenied(e)) throw forbidden(await blockedEither(me.id, v.author.id) ? "You can't comment on this video." : 'Please wait a few seconds before commenting again.');
      throw e;
    }
    // notifications go out in the background: the comment is already saved, the writer doesn't wait for them
    Promise.all([
      notify(v.author.id, me.id, 'comment', { videoId: v.id, commentId: ref.id }),
      parent ? notify((parent.replyTo || parent).uid, me.id, 'reply', { videoId: v.id, commentId: ref.id }) : null,
      notifyMentions(body, me.id, { videoId: v.id, commentId: ref.id }),
    ]).catch(() => {});
    // the new comment as shown, from what we already know (no need to read it back)
    return { status: 201, comment: { id: ref.id, videoId: v.id, parentId, body, createdAt: Date.now(), likes: 0, liked: false, replyCount: 0, isMine: true, author: serializeUser(me) } };
  });
  on('DELETE', '/api/comments/:id', async (r, c) => {
    const me = requireUser(c);
    const s = await db.doc(`comments/${cleanId(r.params.id)}`).get().catch(() => null);
    if (!s?.exists || s.data().deleted) throw notFound('That was removed.');
    const x = { id: s.id, ...s.data() };
    const v = await rawVideo(x.videoId);
    if (x.uid !== me.id && v?.ownerId !== me.id) throw forbidden('Not allowed.');
    const b = db.batch();
    b.update(s.ref, { deleted: true, body: '' });
    b.update(videos.doc(x.videoId), { comments: FV.increment(-1), lastCommentId: x.id });
    if (x.parentId) b.update(db.doc(`comments/${x.parentId}`), { replies: FV.increment(-1), lastReplyId: x.id });
    await b.commit();
    return { ok: true };
  });
  for (const want of [true, false]) {
    on(want ? 'POST' : 'DELETE', '/api/comments/:id/like', async (r, c) => {
      const me = requireUser(c);
      const cref = db.doc(`comments/${cleanId(r.params.id)}`);
      const s = await cref.get().catch(() => null);
      if (!s?.exists) throw notFound('That was removed.');
      const mark = db.doc(`comments/${s.id}/clikes/${me.id}`);
      if ((await mark.get()).exists !== want) {
        const b = db.batch();
        if (want) b.set(mark, { uid: me.id, createdAt: FV.serverTimestamp() }); else b.delete(mark);
        b.update(cref, { likes: FV.increment(want ? 1 : -1) });
        await b.commit();
      }
      return { comment: (await serializeComments([await cref.get()], me.id))[0] };
    });
  }

  // ---------------- users ----------------
  on('GET', '/api/users/:username', async (r, c) => {
    const viewer = c.me?.id || null;
    // when the name's owner is already known, read the profile and its videos together (one round trip)
    const known = nameCache.get(String(r.params.username).toLowerCase());
    const extras = (uid) => Promise.all([profileVideos(uid, viewer), follows(viewer, uid), follows(uid, viewer), viewer ? db.doc(`blocks/${viewer}_${uid}`).get().then((x) => x.exists) : false]);
    const early = typeof known === 'string' ? extras(known).catch(() => null) : null;
    const u = await mustUser(r.params.username, { fresh: true });
    if (u.suspended && !isAdminCtx(c)) throw notFound('User not found');
    const isMe = u.id === viewer;
    const [docs, isFollowing, followsYou, iBlocked] = (early && known === u.id && (await early)) || await extras(u.id);
    const out = {
      user: serializeUser(u),
      stats: { followers: u.followers || 0, following: u.following || 0, likes: docs.reduce((n, d) => n + (d.data().likes || 0), 0), videos: docs.length },
      viewer: { isMe, isFollowing, followsYou, isBlocked: iBlocked },
    };
    // the Videos tab comes with the profile (the same videos were just read for the counts)
    if (r.query.with === 'videos' && !iBlocked) out.videos = strip(await hydrate(docs.filter((d) => d.data().privacy !== 'circle'), viewer, { flags: false }));
    return out;
  });
  on('GET', '/api/users/:username/videos', async (r, c) => {
    const viewer = c.me?.id || null;
    const u = await mustUser(r.params.username);
    const tab = String(r.query.tab || 'videos');
    let docs;
    if (tab === 'videos') {
      // everything outside Circles (Public, Followers, Only me) - Circle posts have their own tab
      docs = (await profileVideos(u.id, viewer)).filter((d) => d.data().privacy !== 'circle');
    } else if (tab === 'circles') {
      docs = await profileCircleVideos(u.id, viewer);
    } else if (tab === 'reposts') {
      const marks = await db.collectionGroup('reposts').where('uid', '==', u.id).orderBy('createdAt', 'desc').limit(100).get();
      docs = (await db.getAll(...marks.docs.map((d) => videos.doc(d.data().videoId)))).filter((x) => x.exists && x.data().privacy === 'public');
    } else if (tab === 'history') {
      if (u.id !== viewer) throw forbidden('Viewing history is private.');
      const w = await users.doc(u.id).collection('watch').orderBy('lastAt', 'desc').limit(60).get();
      docs = (await db.getAll(...w.docs.map((d) => videos.doc(d.id)))).filter((x) => x.exists);
    } else if (tab === 'liked' || tab === 'favorites') {
      if (u.id !== viewer) throw forbidden(`This user's ${tab} videos are private.`);
      const marks = await db.collectionGroup(tab === 'liked' ? 'likes' : 'favorites').where('uid', '==', u.id).orderBy('createdAt', 'desc').limit(100).get();
      docs = (await db.getAll(...marks.docs.map((d) => videos.doc(d.data().videoId)))).filter((s) => s.exists);
    } else throw bad('Unknown tab.');
    return { items: strip(await hydrate(docs, viewer, { flags: false })) };
  });
  for (const dir of ['followers', 'following']) {
    on('GET', `/api/users/:username/${dir}`, async (r, c) => {
      const viewer = c.me?.id || null;
      const u = await mustUser(r.params.username);
      const s = await db.collection('follows').where(dir === 'followers' ? 'followee' : 'follower', '==', u.id).orderBy('createdAt', 'desc').limit(200).get();
      const ids = s.docs.map((d) => d.data()[dir === 'followers' ? 'follower' : 'followee']);
      const people = await getUsers(ids);
      const mine = await followingIds(viewer);
      return { items: ids.filter((id) => people.get(id) && !people.get(id).suspended).map((id) => ({ ...serializeUser(people.get(id)), isFollowing: mine.has(id), isMe: id === viewer })) };
    });
  }

  async function setFollow(follower, followee, want, actor) {
    const ref = db.doc(`follows/${follower}_${followee}`);
    if ((await ref.get()).exists === want) return false;
    const b = db.batch();
    if (want) b.set(ref, { follower, followee, createdAt: FV.serverTimestamp() }); else b.delete(ref);
    if (actor === follower) {
      b.update(users.doc(followee), { followers: FV.increment(want ? 1 : -1) });
      b.update(users.doc(follower), { following: FV.increment(want ? 1 : -1), lastFollowee: followee });
    } else {
      // the followee removes a follower
      b.update(users.doc(followee), { followers: FV.increment(-1), lastFollower: follower });
      b.update(users.doc(follower), { following: FV.increment(-1) });
    }
    await b.commit();
    forget(follower, followee);
    myFollowing = null;
    return true;
  }
  on('POST', '/api/users/:username/follow', async (r, c) => {
    const me = requireUser(c);
    const u = await mustUser(r.params.username);
    if (u.id === me.id) throw bad("You can't be your own fan.");
    try {
      if (await setFollow(me.id, u.id, true, me.id)) await notify(u.id, me.id, 'follow');
    } catch (e) { if (isDenied(e)) throw forbidden("You can't be a fan of this account."); throw e; }
    return { following: true, followers: (await getUsers([u.id])).get(u.id)?.followers || 0 };
  });
  on('DELETE', '/api/users/:username/follow', async (r, c) => {
    const me = requireUser(c);
    const u = await mustUser(r.params.username);
    await setFollow(me.id, u.id, false, me.id);
    return { following: false, followers: (await getUsers([u.id])).get(u.id)?.followers || 0 };
  });
  on('GET', '/api/users', async (r, c) => {
    const viewer = c.me?.id || null;
    const s = await users.orderBy('followers', 'desc').limit(40).get();
    const [mine, blocked] = await Promise.all([followingIds(viewer), blockedByMe(viewer)]);
    return {
      items: s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((u) => u.id !== viewer && !u.suspended && !mine.has(u.id) && !blocked.has(u.id))
        .slice(0, 8).map((u) => ({ ...serializeUser(u), followers: u.followers || 0 })),
    };
  });

  on('POST', '/api/users/:username/block', async (r, c) => {
    const me = requireUser(c);
    const u = await mustUser(r.params.username);
    if (u.id === me.id) throw bad("You can't block yourself.");
    await db.doc(`blocks/${me.id}_${u.id}`).set({ blocker: me.id, blocked: u.id, createdAt: FV.serverTimestamp() });
    await setFollow(me.id, u.id, false, me.id).catch(() => {});
    await setFollow(u.id, me.id, false, me.id).catch(() => {});
    myBlocks = null;
    return { blocked: true };
  });
  on('DELETE', '/api/users/:username/block', async (r, c) => {
    const me = requireUser(c);
    const u = await mustUser(r.params.username);
    await db.doc(`blocks/${me.id}_${u.id}`).delete().catch(() => {});
    myBlocks = null;
    return { blocked: false };
  });
  on('GET', '/api/me/blocks', async (r, c) => {
    const me = requireUser(c);
    const s = await db.collection('blocks').where('blocker', '==', me.id).orderBy('createdAt', 'desc').limit(500).get();
    const ids = s.docs.map((d) => d.data().blocked);
    const people = await getUsers(ids);
    return { items: ids.filter((id) => people.get(id)).map((id) => serializeUser(people.get(id))) };
  });

  on('GET', '/api/reports/reasons', async () => ({ reasons: REPORT_REASONS }));
  on('POST', '/api/reports', async (r, c) => {
    const me = requireUser(c);
    const out = await fileReport(me, r.body);
    // Sexual content, violence and child safety also count towards hiding the post at once (see FLAG_LIMIT);
    // a report from an admin hides it straight away.
    if (r.body?.targetType === 'video' && FLAG_REASONS.includes(r.body?.reason)) out.hidden = await flagVideo(me, c, cleanId(r.body.targetId), r.body.reason);
    return out;
  });
  async function flagVideo(me, c, id, reason) {
    if (isAdminCtx(c)) {
      const v = await rawVideo(id);
      if (v && !v.hidden) { await videos.doc(id).update({ hidden: true }); fyPool = null; await moderate(me, 'hide_video', 'video', id, `Reported by an admin: ${reason}`, null); }
      return true;
    }
    for (let i = 0; i < 3; i++) {
      const v = await rawVideo(id);
      if (!v || v.ownerId === me.id) return false;
      const fref = videos.doc(id).collection('flags').doc(me.id);
      if ((await fref.get().catch(() => null))?.exists) return !!v.hidden;
      const flags = (v.flags || 0) + (reason === 'minor_safety' ? 2 : 1);
      const hide = flags >= FLAG_LIMIT;
      const upd = { flags };
      if (hide) { upd.hidden = true; upd.autoHidden = !v.hidden || !!v.autoHidden; } else { upd.hidden = !!v.hidden; upd.autoHidden = !!v.autoHidden; }
      const b = db.batch();
      b.set(fref, { reason, createdAt: FV.serverTimestamp() });
      b.update(videos.doc(id), upd);
      try { await b.commit(); if (hide) fyPool = null; return hide || !!v.hidden; } catch (e) { if (!isDenied(e)) throw e; } // someone flagged at the same moment: read again
    }
    return false;
  }
  async function fileReport(me, body) {
    const r = { body };
    const type = String(r.body?.targetType || '');
    const targetId = cleanId(r.body?.targetId);
    const reason = String(r.body?.reason || '');
    if (!REPORT_REASONS.includes(reason)) throw bad('Choose a reason for this report.');
    if (reason === 'copyright' && type !== 'video') throw bad('Copyright notices are for videos.');
    let ownerId;
    let snapshot;
    if (type === 'video') { const v = await mustVideo(targetId, me.id, { flags: false }); ownerId = v.author.id; snapshot = v.caption; } else if (type === 'comment') {
      const x = await db.doc(`comments/${targetId}`).get().catch(() => null);
      if (!x?.exists) throw notFound('That was removed.');
      ownerId = x.data().uid; snapshot = x.data().body;
    } else if (type === 'user') {
      const u = (await getUsers([targetId])).get(targetId);
      if (!u) throw notFound('User not found');
      ownerId = u.id; snapshot = `@${u.username} - ${u.displayName}${u.bio ? ` - ${u.bio}` : ''}`;
    } else throw bad('Unknown report type.');
    if (ownerId === me.id) throw bad("You can't report your own content.");
    const ref = db.doc(`reports/${me.id}_${type}_${targetId}`);
    const b = db.batch();
    b.set(ref, { reporterId: me.id, targetType: type, targetId, targetUserId: ownerId, reason, details: String(r.body?.details || '').trim().slice(0, reason === 'copyright' ? 1500 : 500), snapshot: String(snapshot).slice(0, 500), status: 'open', createdAt: FV.serverTimestamp() });
    stamp(b, me.id, 'lastReport');
    try { await b.commit(); } catch (e) {
      if (isDenied(e)) return { ok: true, duplicate: true }; // already reported (or reporting too fast)
      throw e;
    }
    return { status: 201, ok: true, duplicate: false };
  }

  // ----- The owner's app reports that Cloudinary has made the phone-sized copy
  on('POST', '/api/videos/:id/small', async (r, c) => {
    const me = requireUser(c);
    const v = await rawVideo(cleanId(r.params.id));
    if (!v || v.ownerId !== me.id) throw notFound('Video not found');
    if (v.small === false) await videos.doc(v.id).update({ small: true });
    return { ok: true };
  });

  // ----- Change username (once every 30 days; old links to the profile stop working)
  const USERNAME_DAYS = 30;
  on('POST', '/api/me/username', async (r, c) => {
    const me = requireUser(c);
    const name = String(r.body?.username || '').trim().replace(/^@/, '');
    if (!USERNAME_RE.test(name)) throw bad('Usernames use 3-24 letters, numbers, "_" or ".".');
    const lower = name.toLowerCase();
    if (name === me.username) return { user: serializeUser(me), changed: false };
    if (me.usernameChangedAt && Date.now() - me.usernameChangedAt < USERNAME_DAYS * DAY) {
      const next = new Date(me.usernameChangedAt + USERNAME_DAYS * DAY);
      throw bad(`You can change your username once every ${USERNAME_DAYS} days. Next change: ${next.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.`);
    }
    const oldLower = me.usernameLower || String(me.username || '').toLowerCase();
    const b = db.batch();
    if (lower !== oldLower) {
      // who holds the name now: nobody, me (left over from an older version), another account,
      // or an account that no longer exists (left behind by an older version's account deletion)
      const held = await db.doc(`usernames/${lower}`).get();
      const holder = held.exists ? held.data().uid : null;
      if (holder && holder !== me.id) {
        const owner = await users.doc(holder).get();
        if (owner.exists) throw new HttpError(409, `@${name} is already used by another account. Try a different username.`);
        await db.doc(`usernames/${lower}`).delete(); // free the name of the deleted account first
      }
      if (holder !== me.id) b.set(db.doc(`usernames/${lower}`), { uid: me.id });
      if (oldLower) b.delete(db.doc(`usernames/${oldLower}`));
    }
    b.update(users.doc(me.id), { username: name, usernameLower: lower, usernameChangedAt: FV.serverTimestamp() });
    try { await b.commit(); } catch (e) {
      if (isDenied(e)) throw new HttpError(409, 'That username was just taken, or you changed it less than 30 days ago.');
      throw e;
    }
    forget(me.id);
    nameCache.delete(oldLower); nameCache.delete(lower);
    const fresh = await users.doc(me.id).get();
    return { user: serializeUser({ id: me.id, ...fresh.data() }), changed: true };
  });

  // ----- Settings and privacy
  const NOTIF_GROUPS = { likes: ['like'], comments: ['comment', 'reply'], mentions: ['mention'], follows: ['follow'], reposts: ['repost', 'remix'],
    circles: ['join', 'voice', 'tag'], together: ['memory', 'room', 'turn', 'watch'] };
  const PRIVACIES = ['public', 'followers', 'circle', 'private'];
  async function readSettings(me) {
    const s = await db.doc(`users/${me.id}/private/settings`).get().catch(() => null);
    const d = s?.exists ? s.data() : {};
    const off = new Set(me.notifOff || []);
    return {
      dmPolicy: ['chatted', 'none'].includes(me.dmPolicy) ? me.dmPolicy : 'friends',
      breakMinutes: [15, 30, 45, 60, 90].includes(d.breakMinutes) ? d.breakMinutes : 0,
      notifications: Object.fromEntries(Object.entries(NOTIF_GROUPS).map(([k, types]) => [k, !types.some((t) => off.has(t))])),
      defaults: { privacy: PRIVACIES.includes(d.defaultPrivacy) ? d.defaultPrivacy : 'public', comments: d.defaultComments !== false, remix: d.defaultRemix !== false },
    };
  }
  on('GET', '/api/me/settings', async (r, c) => {
    const me = requireUser(c);
    return { account: { username: me.username, email: c.email || '', emailVerified: !!c.emailVerified, createdAt: me.createdAt || null,
      usernameNextChange: me.usernameChangedAt ? me.usernameChangedAt + USERNAME_DAYS * DAY : null }, ...(await readSettings(me)) };
  });
  // Expired Circle posts and Play sessions: the owner's app removes them (no paid server needed).
  on('POST', '/api/me/cleanup', async (r, c) => {
    const me = requireUser(c);
    let posts = 0;
    const mine = await videos.where('ownerId', '==', me.id).where('privacy', '==', 'circle').limit(300).get().catch(() => ({ docs: [] }));
    for (const d of mine.docs) {
      const v = { id: d.id, ...d.data() };
      if (isExpired(v) && await clearExpiredPost(v, me.id)) posts++;
    }
    const roomsCleared = await play.cleanupExpired(me.id).catch(() => 0);
    return { posts, rooms: roomsCleared };
  });
  // Time on Vemy, added up across devices. Each device sends what it counted since its last report.
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  on('GET', '/api/me/usage', async (r, c) => {
    const me = requireUser(c);
    const s = await db.doc(`users/${me.id}/private/usage`).get().catch(() => null);
    const d = s?.exists ? s.data() : null;
    const day = DAY_RE.test(r.query.day || '') ? r.query.day : null;
    return { day, ms: d && day && d.day === day ? d.ms : 0 };
  });
  on('POST', '/api/me/usage', async (r, c) => {
    const me = requireUser(c);
    const day = String(r.body?.day || '');
    const add = Math.round(Number(r.body?.ms));
    if (!DAY_RE.test(day) || !Number.isFinite(add) || add < 0 || add > 3_600_000) throw bad('Invalid usage report.');
    const ref = db.doc(`users/${me.id}/private/usage`);
    const s = await ref.get().catch(() => null);
    const prev = s?.exists && s.data().day === day ? s.data().ms : 0;
    const ms = Math.min(86_400_000, prev + add);
    await ref.set({ day, ms });
    return { day, ms };
  });
  // "I used Vemy today" - sent by the app at most once a day per device; only the time is kept.
  on('POST', '/api/me/active', async (r, c) => {
    const me = requireUser(c);
    try { await users.doc(me.id).update({ activeAt: FV.serverTimestamp() }); return { ok: true, marked: true }; } catch { /* maybe already marked within the hour */ }
    // refused: fine if I'm already counted today; if that mark was from just before midnight, the app tries again later
    const at = (await users.doc(me.id).get()).data()?.activeAt;
    return { ok: true, marked: !!at && at >= myToday() };
  });
  // How many people use Vemy: totals only, for everyone (signed in or not). Days follow Malaysia time.
  const myToday = () => { const MY = 8 * 3600_000; const t = Date.now() + MY; return t - (t % DAY) - MY; };
  on('GET', '/api/stats', async () => {
    const now = Date.now();
    const today = myToday();
    const n = async (q) => { try { return (await q.count().get()).data().count; } catch { return null; } };
    const [usersN, activeToday, active7, videosN] = await Promise.all([
      n(users), n(users.where('activeAt', '>=', ts(today))), n(users.where('activeAt', '>=', ts(today - 6 * DAY))), n(publicVideos()),
    ]);
    return { users: usersN, activeToday, active7, videos: videosN, at: now };
  });
  on('PATCH', '/api/me/settings', async (r, c) => {
    const me = requireUser(c);
    const b = r.body || {};
    const prof = {};
    if (b.dmPolicy !== undefined) {
      if (!['friends', 'chatted', 'none'].includes(b.dmPolicy)) throw bad('Choose Friends, People you\'ve chatted with, or No one.');
      prof.dmPolicy = b.dmPolicy;
    }
    if (b.notifications && typeof b.notifications === 'object') {
      const off = new Set(me.notifOff || []);
      for (const [k, on] of Object.entries(b.notifications)) {
        if (!NOTIF_GROUPS[k] || typeof on !== 'boolean') throw bad('Unknown notification setting.');
        for (const t of NOTIF_GROUPS[k]) { if (on) off.delete(t); else off.add(t); }
      }
      prof.notifOff = [...off].sort();
    }
    if (Object.keys(prof).length) await users.doc(me.id).update(prof);
    // turning a type off also clears the ones already in Activity
    const turnedOff = prof.notifOff ? prof.notifOff.filter((t) => !(me.notifOff || []).includes(t)) : [];
    if (turnedOff.length) {
      const old = await users.doc(me.id).collection('notifications').where('type', 'in', turnedOff).limit(450).get().catch(() => ({ docs: [] }));
      if (old.docs.length) { const bt = db.batch(); old.docs.forEach((d) => bt.delete(d.ref)); await bt.commit().catch(() => {}); }
    }
    if (b.breakMinutes !== undefined) {
      if (![0, 15, 30, 45, 60, 90].includes(b.breakMinutes)) throw bad('Choose a reminder time from the list.');
      await db.doc(`users/${me.id}/private/settings`).set({ breakMinutes: b.breakMinutes }, { merge: true });
    }
    if (b.defaults && typeof b.defaults === 'object') {
      const d = {};
      if (b.defaults.privacy !== undefined) { if (!PRIVACIES.includes(b.defaults.privacy)) throw bad('Unknown audience.'); d.defaultPrivacy = b.defaults.privacy; }
      if (b.defaults.comments !== undefined) { if (typeof b.defaults.comments !== 'boolean') throw bad('Say must be on or off.'); d.defaultComments = b.defaults.comments; }
      if (b.defaults.remix !== undefined) { if (typeof b.defaults.remix !== 'boolean') throw bad('Remix must be on or off.'); d.defaultRemix = b.defaults.remix; }
      if (Object.keys(d).length) await db.doc(`users/${me.id}/private/settings`).set(d, { merge: true });
    }
    forget(me.id);
    const fresh = await users.doc(me.id).get();
    return readSettings({ id: me.id, ...fresh.data() });
  });

  on('PATCH', '/api/me', async (r, c) => {
    const me = requireUser(c);
    const b = r.body || {};
    const patch = {};
    if (b.displayName !== undefined) {
      const n = String(b.displayName).trim().slice(0, 40);
      if (!n) throw bad('Name cannot be empty.');
      patch.displayName = n; patch.displayLower = n.toLowerCase();
    }
    if (b.bio !== undefined) patch.bio = String(b.bio).slice(0, 160);
    if (b.avatarId) patch.avatarId = String(b.avatarId);
    if (Object.keys(patch).length) {
      try { await users.doc(me.id).update(patch); } catch (e) { if (isDenied(e)) throw bad('That profile change is not allowed.'); throw e; }
    }
    forget(me.id);
    const s = await users.doc(me.id).get();
    return { user: serializeUser({ id: s.id, ...s.data() }) };
  });

  // Delete account: remove what this account can remove under the rules, then the profile.
  // (Media files stay in Cloudinary until a moderator cleans them up - the browser can't delete them.)
  on('DELETE', '/api/me', async (r, c) => {
    const me = requireUser(c);
    if (String(r.body?.confirm || '').trim().toLowerCase() !== me.username.toLowerCase()) throw bad('Type your username to confirm.');
    if (c.authTime && Date.now() - c.authTime > 5 * 60_000) throw new HttpError(401, 'For your security, log out and log in again, then delete your account.', { reauth: true });
    for (const sub of ['likes', 'favorites']) {
      const marks = await db.collectionGroup(sub).where('uid', '==', me.id).orderBy('createdAt', 'desc').limit(500).get();
      for (const m of marks.docs) {
        const vid = m.data().videoId;
        const exists = (await rawVideo(vid)) !== null;
        const b = db.batch();
        b.delete(m.ref);
        if (exists) b.update(videos.doc(vid), { [sub]: FV.increment(-1) });
        await b.commit().catch(() => {});
      }
    }
    for (const f of (await db.collection('follows').where('follower', '==', me.id).get()).docs) await setFollow(me.id, f.data().followee, false, me.id).catch(() => {});
    for (const f of (await db.collection('follows').where('followee', '==', me.id).get()).docs) await setFollow(f.data().follower, me.id, false, me.id).catch(() => {});
    for (const m of (await db.collectionGroup('reposts').where('uid', '==', me.id).orderBy('createdAt', 'desc').limit(500).get()).docs) {
      const vid = m.data().videoId;
      const b = db.batch();
      b.delete(m.ref);
      if ((await rawVideo(vid)) !== null) b.update(videos.doc(vid), { reposts: FV.increment(-1) });
      await b.commit().catch(() => {});
    }
    for (const m of (await db.collectionGroup('members').where('uid', '==', me.id).orderBy('joinedAt', 'desc').limit(200).get()).docs) {
      const d = m.data();
      if (d.role === 'owner') await deleteCircle(d.circleId, me.id).catch(() => {});
      else await m.ref.delete().catch(() => {});
    }
    await play.onAccountDelete(me.id).catch(() => {});
    for (const v of (await videos.where('ownerId', '==', me.id).get()).docs) {
      await v.ref.delete().catch(() => {});
      if (v.data().storage === 'fs') await deleteVmedia(v.id).catch(() => {});
    }
    for (const s of (await db.collection('sounds').where('ownerId', '==', me.id).get()).docs) await s.ref.delete().catch(() => {});
    for (const x of (await db.collection('blocks').where('blocker', '==', me.id).get()).docs) await x.ref.delete().catch(() => {});
    for (const sub of ['notifications', 'watch']) for (const x of (await users.doc(me.id).collection(sub).get()).docs) await x.ref.delete().catch(() => {});
    await db.doc(`users/${me.id}/private/prefs`).delete().catch(() => {});
    await db.doc(`users/${me.id}/private/settings`).delete().catch(() => {});
    await db.doc(`users/${me.id}/private/usage`).delete().catch(() => {});
    const b = db.batch();
    b.delete(users.doc(me.id));
    b.delete(db.doc(`usernames/${me.usernameLower}`));
    await b.commit();
    forget(me.id);
    return { ok: true, deleteAuth: true };
  });

  on('GET', '/api/notifications', async (r, c) => {
    const me = requireUser(c);
    const s = await users.doc(me.id).collection('notifications').orderBy('createdAt', 'desc').limit(100).get();
    const list = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    const actors = await getUsers(list.map((n) => n.actorId));
    const blocked = await blockedByMe(me.id);
    // one by one: a post that was removed (after a report) can no longer be read, and must not break the list
    const vids = await Promise.all([...new Set(list.map((n) => n.videoId).filter(Boolean))].map((id) => videos.doc(id).get().catch(() => null)));
    const vmap = new Map(vids.filter((x) => x?.exists).map((x) => [x.id, x.data()]));
    const cids = [...new Set(list.map((n) => n.commentId).filter(Boolean))];
    const cms = await Promise.all(cids.map((id) => db.doc(`comments/${id}`).get().catch(() => null)));
    const cmap = new Map(cms.filter((x) => x?.exists).map((x) => [x.id, x.data()]));
    const owners = await getUsers([...vmap.values()].map((v) => v.ownerId));
    const anns = await Promise.all([...new Set(list.filter((n) => n.type === 'announce').map((n) => n.announceId).filter(Boolean))].map((id) => db.doc(`announcements/${id}`).get().catch(() => null)));
    const annMap = new Map(anns.filter((x) => x?.exists).map((x) => [x.id, x.data().text]));
    return {
      items: list.filter((n) => actors.get(n.actorId) && !actors.get(n.actorId).suspended && !blocked.has(n.actorId)).map((n) => {
        const verdict = n.type.startsWith('report_'); // never show the reported picture or words again
        const v = n.videoId && !verdict ? vmap.get(n.videoId) : null;
        const cm = n.commentId && !verdict ? cmap.get(n.commentId) : null;
        return {
          id: n.id, type: n.type, read: !!n.read, createdAt: n.createdAt, videoId: v ? n.videoId : null, videoOwner: v ? owners.get(v.ownerId)?.username : null,
          coverUrl: v ? media.cover(v.publicId, v.coverOffset) : null, commentBody: cm && !cm.deleted ? cm.body : null,
          streamId: null, streamLive: false, actor: serializeUser(actors.get(n.actorId)), circleId: n.circleId || null, projectId: n.projectId || null, roomId: n.roomId || null, watchId: n.watchId || null,
          joinPath: n.type === 'cinvite' && n.circleId && n.inviteId ? `/join/${n.circleId}/${n.inviteId}` : null,
          announce: n.type === 'announce' ? (annMap.get(n.announceId) || '') : null,
        };
      }),
    };
  });
  on('POST', '/api/notifications/read', async (r, c) => {
    const me = requireUser(c);
    const s = await users.doc(me.id).collection('notifications').where('read', '==', false).limit(400).get();
    const b = db.batch();
    s.docs.forEach((d) => b.update(d.ref, { read: true }));
    await b.commit();
    return { ok: true };
  });

  on('GET', '/api/studio', async (r, c) => {
    const me = requireUser(c);
    const s = await videos.where('ownerId', '==', me.id).orderBy('createdAt', 'desc').limit(300).get();
    const items = (await hydrate(s.docs, me.id, { flags: false })).map((v) => ({
      ...v, analytics: { avgWatchMs: 0, completionRate: v._raw.views ? Math.min(1, (v._raw.completions || 0) / v._raw.views) : 0 },
    }));
    const totals = items.reduce((t, v) => ({ views: t.views + v.stats.views, likes: t.likes + v.stats.likes, comments: t.comments + v.stats.comments, shares: t.shares + v.stats.shares }), { views: 0, likes: 0, comments: 0, shares: 0 });
    return { items: strip(items), totals: { ...totals, followers: me.followers || 0, videos: items.length } };
  });

  // ---------------- sounds, trending, search ----------------
  async function soundRow(id, viewer) {
    const s = await db.doc(`sounds/${id}`).get().catch(() => null);
    if (!s?.exists) return null;
    const d = { id: s.id, ...s.data() };
    const owner = (await getUsers([d.ownerId])).get(d.ownerId);
    if (!owner || owner.suspended || (await blockedByMe(viewer)).has(d.ownerId)) return null;
    if (d.sourceVideoId) { const src = await rawVideo(d.sourceVideoId); if (!src || (src.privacy !== 'public' && src.ownerId !== viewer)) return null; }
    return { ...d, owner };
  }
  const serializeSound = (s, uses = 0) => ({
    id: s.id, title: s.title, artist: s.artist || '', license: s.license || '', kind: s.kind || 'video', library: s.library === true, moods: s.moods || [],
    reusable: s.reusable !== false, audioUrl: media.audio(s.publicId), duration: s.duration || 0, createdAt: s.createdAt,
    sourceVideoId: s.sourceVideoId || null, uses, author: serializeUser(s.owner),
  });
  on('GET', '/api/sounds', async (r, c) => {
    const viewer = c.me?.id || null;
    const q = String(r.query.q || '').trim().toLowerCase().slice(0, 60);
    const library = r.query.library === '1';
    let s;
    if (library) s = await db.collection('sounds').where('library', '==', true).orderBy('createdAt', 'desc').limit(400).get();
    else if (r.query.mine === '1' && viewer) s = await db.collection('sounds').where('ownerId', '==', viewer).where('kind', '==', 'upload').limit(50).get();
    else {
      s = q
        ? await db.collection('sounds').where('titleLower', '>=', q).where('titleLower', '<', `${q}`).orderBy('titleLower').limit(40).get()
        : await db.collection('sounds').orderBy('createdAt', 'desc').limit(40).get();
    }
    const items = [];
    const mood = String(r.query.mood || '');
    let docs = library && q ? s.docs.filter((d) => `${d.data().titleLower} ${String(d.data().artist || '').toLowerCase()}`.includes(q)) : s.docs;
    if (library && mood) docs = docs.filter((d) => (d.data().moods || []).includes(mood));
    for (const d of docs) { const x = await soundRow(d.id, viewer); if (x) items.push(serializeSound(x)); if (items.length >= (library ? 200 : 30)) break; }
    // how many tracks each mood has (for the category chips)
    const counts = {};
    if (library && !q) for (const d of s.docs) for (const m of d.data().moods || []) counts[m] = (counts[m] || 0) + 1;
    return { items, ...(library && !q ? { moodCounts: counts } : {}) };
  });
  // Upload a sound to the library: the person's own music or sound, or music that is free to use (royalty-free,
  // Creative Commons, public domain). Admins can put it in "Free music". The person confirms the right to share it.
  const LICENSES = ['own', 'royalty-free', 'cc0', 'cc-by', 'public-domain'];
  on('POST', '/api/sounds/upload', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const b = r.body || {};
    const publicId = String(b.publicId || '');
    if (!new RegExp(`^((tiktik|tiotik)/)?(vemy|tiktik|tiotik)/sounds/${me.id}/[A-Za-z0-9_-]{6,80}$`).test(publicId)) throw bad('The audio upload is not valid.');
    const title = String(b.title || '').trim().slice(0, 100);
    if (!title) throw bad('Give the sound a title.');
    const artist = String(b.artist || '').trim().slice(0, 80);
    const license = LICENSES.includes(b.license) ? b.license : null;
    if (!license) throw bad('Choose where the sound comes from.');
    if (b.agree !== true) throw bad('Confirm that you have the right to share this sound.');
    if (license === 'cc-by' && !artist) throw bad('Creative Commons Attribution music needs the artist name.');
    const library = b.library === true;
    if (library && !isAdminCtx(c)) throw forbidden('Only admins can add to Free music.');
    const duration = Math.max(0, Math.min(600, Number(b.duration) || 0));
    const mine = await db.collection('sounds').where('ownerId', '==', me.id).where('kind', '==', 'upload').limit(201).get();
    if (!isAdminCtx(c) && mine.size >= 50) throw bad('You can upload up to 50 sounds. Delete one you no longer use first.');
    const ref = db.collection('sounds').doc();
    const doc = { ownerId: me.id, title, titleLower: title.toLowerCase(), artist, publicId, duration, createdAt: FV.serverTimestamp(), reusable: true, kind: 'upload', license, library, moods: cleanMoods(b.moods) };
    await ref.set(doc);
    return { sound: serializeSound({ id: ref.id, ...doc, createdAt: Date.now(), owner: me }) };
  });
  on('PATCH', '/api/sounds/:id', async (r, c) => {
    const me = requireUser(c);
    const ref = db.doc(`sounds/${cleanId(r.params.id)}`);
    const s = await ref.get();
    if (!s.exists) throw notFound('This sound is not available.');
    if (s.data().kind !== 'upload') throw bad("Only uploaded sounds have moods.");
    if (s.data().ownerId !== me.id && !isAdminCtx(c)) throw forbidden('You can only change your own sounds.');
    const moods = cleanMoods(r.body?.moods);
    await ref.update({ moods });
    return { ok: true, moods };
  });
  on('DELETE', '/api/sounds/:id', async (r, c) => {
    const me = requireUser(c);
    const ref = db.doc(`sounds/${cleanId(r.params.id)}`);
    const s = await ref.get();
    if (!s.exists) throw notFound('This sound is not available.');
    if (s.data().ownerId !== me.id && !isAdminCtx(c)) throw forbidden('You can only delete your own sounds.');
    if (s.data().kind !== 'upload' && !isAdminCtx(c)) throw bad("A video's own sound goes when the video is deleted.");
    await ref.delete();
    return { ok: true };
  });
  on('GET', '/api/sounds/:id', async (r, c) => {
    const viewer = c.me?.id || null;
    const s = await soundRow(cleanId(r.params.id), viewer);
    if (!s) throw notFound('This sound is not available.');
    const vs = await publicVideos().where('soundId', '==', s.id).limit(100).get();
    const items = (await hydrate(vs.docs, viewer, { flags: false })).sort((a, b) => b.stats.likes - a.stats.likes || b.createdAt - a.createdAt).slice(0, 60);
    return { sound: serializeSound(s, items.length), items: strip(items) };
  });

  on('GET', '/api/trending', async (r, c) => {
    const viewer = c.me?.id || null;
    const now = Date.now();
    const since = now - 7 * DAY;
    const recent = await publicVideos().where('createdAt', '>', ts(since)).orderBy('createdAt', 'desc').limit(300).get();
    const vis = await hydrate(recent.docs, viewer, { flags: false });
    const hrs = (v) => (now - v.createdAt) / 3_600_000 + 2;
    const score = (v) => v.stats.likes * 2 + v.stats.comments * 3 + v.stats.shares * 4 + v.stats.favorites * 2 + v.stats.views * 0.2 + 1;
    const videosOut = [...vis].sort((a, b) => score(b) / hrs(b) ** 2 - score(a) / hrs(a) ** 2).slice(0, 24);
    const tagMap = new Map();
    const soundMap = new Map();
    for (const v of vis) {
      for (const t of v._raw.hashtags || []) { const e = tagMap.get(t) || { name: t, videos: 0, views: 0, score: 0 }; e.videos++; e.views += v.stats.views; e.score += score(v); tagMap.set(t, e); }
      if (v._raw.soundId) soundMap.set(v._raw.soundId, (soundMap.get(v._raw.soundId) || 0) + 1);
    }
    const hashtags = [...tagMap.values()].sort((a, b) => b.score - a.score).slice(0, 12).map(({ score: _s, ...h }) => h);
    const sounds = [];
    for (const [id, n] of [...soundMap].sort((a, b) => b[1] - a[1]).slice(0, 15)) { const s = await soundRow(id, viewer); if (s) sounds.push({ ...serializeSound(s, n), recentUses: n }); if (sounds.length >= 10) break; }
    const f = await db.collection('follows').where('createdAt', '>', ts(since)).limit(1000).get();
    const gained = new Map();
    for (const d of f.docs) gained.set(d.data().followee, (gained.get(d.data().followee) || 0) + 1);
    const top = [...gained].sort((a, b) => b[1] - a[1]).slice(0, 16);
    const people = await getUsers(top.map(([id]) => id));
    const [mine, blocked] = await Promise.all([followingIds(viewer), blockedByMe(viewer)]);
    const creators = top.filter(([id]) => people.get(id) && !people.get(id).suspended && !blocked.has(id)).slice(0, 8)
      .map(([id, n]) => ({ ...serializeUser(people.get(id)), followers: people.get(id).followers || 0, gained: n, isFollowing: mine.has(id), isMe: id === viewer }));
    return { videos: strip(videosOut), hashtags, sounds, creators };
  });

  async function searchUsers(q, viewer, n) {
    const lower = q.toLowerCase().replace(/^@/, '');
    if (!lower) return [];
    const [a, b] = await Promise.all([
      users.where('usernameLower', '>=', lower).where('usernameLower', '<', `${lower}`).orderBy('usernameLower').limit(n * 2).get(),
      users.where('displayLower', '>=', lower).where('displayLower', '<', `${lower}`).orderBy('displayLower').limit(n * 2).get(),
    ]);
    const map = new Map([...a.docs, ...b.docs].map((d) => [d.id, { id: d.id, ...d.data() }]));
    const [mine, blocked] = await Promise.all([followingIds(viewer), blockedByMe(viewer)]);
    return [...map.values()].filter((u) => !u.suspended && !blocked.has(u.id))
      .sort((x, y) => (y.usernameLower === lower) - (x.usernameLower === lower) || (y.followers || 0) - (x.followers || 0)).slice(0, n)
      .map((u) => ({ ...serializeUser(u), followers: u.followers || 0, isFollowing: mine.has(u.id), isMe: u.id === viewer }));
  }
  async function searchVideos(q, viewer, n) {
    const words = keywordsOf(q.replace(/^#/, '')).slice(0, 10);
    if (!words.length) return [];
    const [byWord, byTag] = await Promise.all([
      publicVideos().where('keywords', 'array-contains-any', words).limit(100).get(),
      publicVideos().where('hashtags', 'array-contains-any', words).limit(100).get(),
    ]);
    const map = new Map([...byWord.docs, ...byTag.docs].map((d) => [d.id, d]));
    const items = await hydrate([...map.values()], viewer, { flags: false });
    const hits = (v) => words.filter((w) => (v._raw.keywords || []).includes(w) || (v._raw.hashtags || []).includes(w)).length;
    return items.sort((a, b) => hits(b) - hits(a) || b.stats.likes - a.stats.likes).slice(0, n);
  }
  async function searchHashtags(q, n) {
    const lower = q.toLowerCase().replace(/^#/, '');
    if (!lower) return [];
    const s = await db.collection('hashtags').where('name', '>=', lower).where('name', '<', `${lower}`).orderBy('name').limit(n).get();
    // how many Public videos each has; one with none left (deleted, or no longer Public) isn't suggested
    const tags = await Promise.all(s.docs.map(async (d) => {
      const { name } = d.data();
      const videos = await count(publicVideos().where('hashtags', 'array-contains', name)).catch(() => null);
      return { name, videos };
    }));
    return tags.filter((t) => t.videos !== 0);
  }
  on('GET', '/api/search', async (r, c) => {
    const q = String(r.query.q || '').trim().slice(0, 100);
    const type = String(r.query.type || 'top');
    const viewer = c.me?.id || null;
    if (!q) return { users: [], videos: [], hashtags: [] };
    if (type === 'users') return { users: await searchUsers(q, viewer, 50) };
    if (type === 'videos') return { videos: strip(await searchVideos(q, viewer, 60)) };
    if (type === 'hashtags') return { hashtags: await searchHashtags(q, 50) };
    const [u, v, h] = await Promise.all([searchUsers(q, viewer, 4), searchVideos(q, viewer, 24), searchHashtags(q, 6)]);
    return { users: u, videos: strip(v), hashtags: h };
  });
  on('GET', '/api/search/suggest', async (r, c) => {
    const q = String(r.query.q || '').trim().slice(0, 50);
    if (!q) {
      const t = await db.collection('hashtags').orderBy('lastUsedAt', 'desc').limit(8).get();
      return { items: t.docs.map((d) => ({ kind: 'hashtag', text: `#${d.data().name}` })) };
    }
    const [tags, people] = await Promise.all([searchHashtags(q, 5), searchUsers(q, c.me?.id || null, 5)]);
    return { items: [...people.map((u) => ({ kind: 'user', text: u.username, displayName: u.displayName, avatarUrl: u.avatarUrl })), ...tags.map((t) => ({ kind: 'hashtag', text: `#${t.name}` }))].slice(0, 8) };
  });
  on('GET', '/api/hashtags/:name', async (r, c) => {
    const name = String(r.params.name).toLowerCase().slice(0, 50);
    const s = await publicVideos().where('hashtags', 'array-contains', name).limit(200).get();
    if (!s.size) throw notFound('Hashtag not found');
    const items = (await hydrate(s.docs, c.me?.id || null, { flags: false })).sort((a, b) => b.stats.likes - a.stats.likes || b.createdAt - a.createdAt);
    return { hashtag: { name, videos: items.length, views: items.reduce((n, v) => n + v.stats.views, 0) }, items: strip(items) };
  });

  // ---------------- direct messages ----------------
  async function cannotMessage(me, other) {
    if (other.id === me) return "You can't message yourself.";
    if (other.suspended) return 'This account is not available.';
    if (other.dmPolicy === 'none') return "This account doesn't accept messages.";
    const policy = other.dmPolicy === 'chatted' ? 'chatted' : 'friends';
    // all asked at once (they were one after the other)
    const [blocked, a, b, conv] = await Promise.all([
      blockedEither(me, other.id),
      policy === 'friends' ? follows(me, other.id) : false,
      policy === 'friends' ? follows(other.id, me) : false,
      db.doc(`conversations/${pairId(me, other.id)}`).get(),
    ]);
    if (blocked) return "You can't message this account.";
    if (a && b) return null;
    if (conv.exists && conv.data().wrote?.[other.id]) return null;
    return policy === 'chatted' ? 'This account only accepts messages from people it has already chatted with.'
      : 'You can message friends - people you follow who follow you back.';
  }
  async function serializeMessage(m, viewer) {
    let video = null;
    if (m.videoId) { const v = await getVideo(m.videoId, viewer, { flags: false }); video = v ? { id: v.id, coverUrl: v.coverUrl, caption: v.caption, author: { username: v.author.username } } : { unavailable: true }; }
    return { id: m.id, body: m.body, mine: m.senderId === viewer, createdAt: m.createdAt, readAt: m.readAt || null, video };
  }
  on('GET', '/api/messages', async (r, c) => {
    const me = requireUser(c);
    const s = await db.collection('conversations').where('participants', 'array-contains', me.id).orderBy('lastMessageAt', 'desc').limit(100).get();
    const list = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.last);
    const others = list.map((x) => x.participants.find((p) => p !== me.id));
    const people = await getUsers(others);
    const blocked = await blockedByMe(me.id);
    const items = list.map((x, i) => ({ x, o: people.get(others[i]) })).filter(({ o }) => o && !o.suspended && !blocked.has(o.id)).map(({ x, o }) => ({
      conversationId: x.id, user: serializeUser(o), unread: x.unread?.[me.id] || 0, lastAt: x.lastMessageAt,
      last: { body: x.last.body, mine: x.last.senderId === me.id, video: x.last.videoId ? { id: x.last.videoId } : null },
    }));
    return { items, unread: items.reduce((n, x) => n + x.unread, 0) };
  });
  async function markRead(cid, me, otherId) {
    const unread = await db.collection(`conversations/${cid}/messages`).where('senderId', '==', otherId).where('readAt', '==', null).limit(400).get();
    const conv = await db.doc(`conversations/${cid}`).get();
    if (!conv.exists) return 0;
    const b = db.batch();
    unread.docs.forEach((d) => b.update(d.ref, { readAt: FV.serverTimestamp() }));
    if (conv.data().unread?.[me]) b.update(db.doc(`conversations/${cid}`), { [`unread.${me}`]: 0 });
    await b.commit();
    return unread.size;
  }
  on('GET', '/api/messages/:username', async (r, c) => {
    const me = requireUser(c);
    const other = await mustUser(r.params.username, { fresh: true });
    const cid = pairId(me.id, other.id);
    const before = Number(r.query.before) || 8.64e15;
    // asked at the same time (were one after the other)
    const [blocked, ms, reason] = await Promise.all([
      blockedEither(me.id, other.id),
      db.collection(`conversations/${cid}/messages`).where('createdAt', '<', ts(before)).orderBy('createdAt', 'desc').limit(51).get(),
      cannotMessage(me.id, other),
    ]);
    if (blocked) throw forbidden("You can't message this account.");
    const items = ms.docs.map((d) => ({ id: d.id, ...d.data() }));
    markRead(cid, me.id, other.id).catch(() => {}); // in the background: the conversation opens without waiting
    return {
      conversationId: cid, user: serializeUser(other), items: await Promise.all(items.slice(0, 50).reverse().map((m) => serializeMessage(m, me.id))),
      hasMore: items.length > 50, canMessage: !reason, reason,
    };
  });
  on('POST', '/api/messages/:username/read', async (r, c) => {
    const me = requireUser(c);
    const other = await mustUser(r.params.username);
    return { marked: await markRead(pairId(me.id, other.id), me.id, other.id) };
  });
  on('POST', '/api/messages/:username', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const body = String(r.body?.body ?? '').trim();
    const videoId = r.body?.videoId ? cleanId(r.body.videoId) : null;
    if (!body && !videoId) throw bad('Write a message.');
    if (body.length > 1000) throw bad('Messages are limited to 1000 characters.');
    const other = await mustUser(r.params.username, { fresh: true }); // fresh: their message setting may have just changed
    const cid = pairId(me.id, other.id);
    const convRef = db.doc(`conversations/${cid}`);
    // the checks and the conversation are read at the same time (they were one after the other)
    const [reason, video, conv] = await Promise.all([
      cannotMessage(me.id, other),
      videoId ? getVideo(videoId, me.id, { flags: false }) : true,
      convRef.get(),
    ]);
    if (reason) throw forbidden(reason);
    if (!video) throw notFound('Video not found');
    const prev = conv.exists ? conv.data() : { unread: {}, wrote: {} };
    // the app may name the new message (so the message it already shows is the same one the live list brings)
    const wanted = typeof r.body?.clientId === 'string' && /^[A-Za-z0-9]{20}$/.test(r.body.clientId) ? r.body.clientId : null;
    const msgs = db.collection(`conversations/${cid}/messages`);
    const mref = wanted ? msgs.doc(wanted) : msgs.doc();
    const b = db.batch();
    b.set(mref, { senderId: me.id, body, videoId, createdAt: FV.serverTimestamp(), readAt: null });
    b.set(convRef, {
      participants: [me.id, other.id].sort(), lastMessageAt: FV.serverTimestamp(),
      last: { id: mref.id, senderId: me.id, body: body.slice(0, 120), videoId },
      unread: { [other.id]: (prev.unread?.[other.id] || 0) + 1, [me.id]: prev.unread?.[me.id] || 0 },
      wrote: { [me.id]: true, [other.id]: !!prev.wrote?.[other.id] },
    });
    stamp(b, me.id, 'lastMessage');
    try { await b.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'Slow down a little, then send again.'); throw e; }
    return { status: 201, conversationId: cid, message: await serializeMessage({ id: mref.id, senderId: me.id, body, videoId, createdAt: Date.now(), readAt: null }, me.id) };
  });
  on('DELETE', '/api/messages/:username/:id', async (r, c) => {
    const me = requireUser(c);
    const other = await mustUser(r.params.username);
    const ref = db.doc(`conversations/${pairId(me.id, other.id)}/messages/${cleanId(r.params.id)}`);
    const m = await ref.get();
    if (!m.exists) throw notFound('Message not found');
    if (m.data().senderId !== me.id) throw forbidden('You can only unsend your own messages.');
    await ref.delete();
    return { ok: true };
  });
  on('GET', '/api/messages-contacts', async (r, c) => {
    const me = requireUser(c);
    const ids = [...await followingIds(me.id)];
    const back = [];
    for (const part of chunk(ids, 50)) {
      const snaps = await db.getAll(...part.map((id) => db.doc(`follows/${id}_${me.id}`)));
      snaps.forEach((s, i) => { if (s.exists) back.push(part[i]); });
    }
    const people = await getUsers(back);
    const blocked = await blockedByMe(me.id);
    return { items: back.map((id) => people.get(id)).filter((u) => u && !u.suspended && !blocked.has(u.id)).sort((a, b) => a.displayName.localeCompare(b.displayName)).map(serializeUser) };
  });


  // ---------------- reposts & reactions ----------------
  async function setRepost(r, c, want) {
    const me = requireUser(c);
    const v = await mustVideo(r.params.id, me.id, { flags: false });
    if (want && v.privacy !== 'public') throw forbidden('Only public videos can be reposted.');
    if (want && v.viewer.isAuthor) throw bad("You can't repost your own video.");
    const mark = videos.doc(v.id).collection('reposts').doc(me.id);
    if ((await mark.get()).exists !== want) {
      const b = db.batch();
      if (want) b.set(mark, { uid: me.id, videoId: v.id, createdAt: FV.serverTimestamp() }); else b.delete(mark);
      b.update(videos.doc(v.id), { reposts: FV.increment(want ? 1 : -1) });
      try { await b.commit(); } catch (e) { if (isDenied(e)) throw forbidden("You can't repost this video."); throw e; }
      if (want) await notify(v.author.id, me.id, 'repost', { videoId: v.id });
    }
    return { video: strip([await mustVideo(v.id, me.id)])[0] };
  }
  on('POST', '/api/videos/:id/repost', (r, c) => setRepost(r, c, true));
  on('DELETE', '/api/videos/:id/repost', (r, c) => setRepost(r, c, false));

  async function reactionSummary(vid, viewer) {
    const col = videos.doc(vid).collection('reactions');
    const counts = {};
    await Promise.all(Object.keys(REACTIONS).map(async (k) => { counts[k] = (await col.where('emoji', '==', k).count().get()).data().count; }));
    const mine = viewer ? await col.doc(viewer).get() : null;
    return { counts, mine: mine?.exists ? mine.data().emoji : null, emojis: REACTIONS };
  }
  on('GET', '/api/videos/:id/reactions', async (r, c) => {
    const v = await mustVideo(r.params.id, c.me?.id || null, { flags: false });
    return reactionSummary(v.id, c.me?.id || null);
  });
  on('POST', '/api/videos/:id/reactions', async (r, c) => {
    const me = requireUser(c);
    const v = await mustVideo(r.params.id, me.id, { flags: false });
    const emoji = String(r.body?.emoji || '');
    if (!(emoji in REACTIONS)) throw bad('Unknown reaction.');
    try { await videos.doc(v.id).collection('reactions').doc(me.id).set({ emoji, createdAt: FV.serverTimestamp() }); } catch (e) {
      if (isDenied(e)) throw forbidden("You can't react to this video."); throw e;
    }
    return reactionSummary(v.id, me.id);
  });
  on('DELETE', '/api/videos/:id/reactions', async (r, c) => {
    const me = requireUser(c);
    const v = await mustVideo(r.params.id, me.id, { flags: false });
    await videos.doc(v.id).collection('reactions').doc(me.id).delete();
    return reactionSummary(v.id, me.id);
  });

  // ---------------- private media upload / playback ----------------
  // body: { bytes: Uint8Array, mime, cover: Uint8Array | null, onProgress(fraction) }. Returns { id } (the future video id).
  on('POST', '/api/vmedia', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const mime = String(r.body?.mime || '').split(';')[0];
    const bytes = mime === 'image/jpeg' && Array.isArray(r.body?.photos) ? concatBytes(r.body.photos) : r.body?.bytes;
    const cover = r.body?.cover || null;
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw bad('A video file is required.');
    if (!['video/mp4', 'video/webm', 'image/jpeg'].includes(mime)) throw bad('Fans, Circle and Only-me videos must be MP4 or WebM.');
    // photos: one picture per piece (each already made smaller than one piece on the phone)
    const pics = mime === 'image/jpeg' ? r.body?.photos : null;
    if (mime === 'image/jpeg' && (!Array.isArray(pics) || !pics.length || pics.length > MAX_PHOTOS || pics.some((x) => !(x instanceof Uint8Array) || !x.length || x.length > PRIVATE_MEDIA.chunk))) {
      throw bad(`Choose 1 to ${MAX_PHOTOS} photos (each is made smaller automatically).`);
    }
    if (bytes.length > PRIVATE_MEDIA.maxBytes) throw new HttpError(413, `Followers, Circle and Only-me videos can be up to ${PRIVATE_MEDIA.maxBytes / 1048576} MB on the free plan. Shorten the video, or post it as Public.`);
    if (cover && cover.length > PRIVATE_MEDIA.maxCoverBytes) throw bad('The cover image is too large.');
    const L = (await db.doc(`users/${me.id}/private/limits`).get()).data() || {};
    if (L.lastMedia && Date.now() - L.lastMedia < 20_000) throw new HttpError(429, 'Please wait 20 seconds between uploads.');
    const id = videos.doc().id;
    const n = pics ? pics.length : Math.ceil(bytes.length / PRIVATE_MEDIA.chunk);
    const b = db.batch();
    b.set(db.doc(`vmedia/${id}`), { ownerId: me.id, mime, bytes: bytes.length, chunks: n, coverBytes: cover ? cover.length : 0, createdAt: FV.serverTimestamp() });
    stamp(b, me.id, 'lastMedia');
    try { await b.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'Upload refused (too many uploads, or the file is too large).'); throw e; }
    const progress = typeof r.body?.onProgress === 'function' ? r.body.onProgress : () => {};
    try {
      // three pieces at a time (instead of one after another) - much faster on a phone connection
      const parts = Array.from({ length: n }, (_, i) => i);
      if (cover) parts.push('cover');
      let done = 0;
      const send = async () => {
        while (parts.length) {
          const i = parts.shift();
          if (r.body?.signal?.aborted) throw new HttpError(499, 'Upload cancelled.');
          const data = i === 'cover' ? cover : pics ? pics[i] : bytes.subarray(i * PRIVATE_MEDIA.chunk, (i + 1) * PRIVATE_MEDIA.chunk);
          await db.doc(`vmedia/${id}/chunks/${i}`).set({ d: FV.bytes(data) });
          progress(++done / (n + (cover ? 1 : 0)));
        }
      };
      await Promise.all([send(), send(), send()]);
    } catch (e) {
      await deleteVmedia(id).catch(() => {});
      throw e;
    }
    return { status: 201, id, chunks: n };
  });
  on('DELETE', '/api/vmedia/:id', async (r, c) => {
    const me = requireUser(c);
    const id = cleanId(r.params.id);
    const h = await db.doc(`vmedia/${id}`).get().catch(() => null);
    if (!h?.exists || h.data().ownerId !== me.id) throw notFound();
    if (await rawVideo(id)) throw bad('Delete the post instead.');
    await deleteVmedia(id);
    return { ok: true };
  });
  // Piece by piece, so playback can start before the whole file is here (the service worker joins the
  // pieces into one stream, see public/sw.js and private-media.js). Same rules as the whole file.
  // head: { mime, size, chunks, chunk } (chunk = bytes per piece; only the last piece is shorter).
  const vmediaHead = async (id) => {
    let h;
    try { h = await db.doc(`vmedia/${id}`).get(); } catch (e) { if (isDenied(e)) throw notFound('Video not available'); throw e; }
    if (!h.exists || h.data().mime === 'image/jpeg') throw notFound('Video not available');
    return h.data();
  };
  on('GET', '/api/vmedia/:id/stream/head', async (r) => {
    const head = await vmediaHead(cleanId(r.params.id));
    return { mime: head.mime, size: head.bytes, chunks: head.chunks, chunk: PRIVATE_MEDIA.chunk };
  });
  on('GET', '/api/vmedia/:id/stream/:i', async (r) => {
    const id = cleanId(r.params.id);
    const i = toInt(r.params.i, -1, -1, 1000);
    if (!(i >= 0) || String(i) !== r.params.i) throw notFound('Video not available');
    let s;
    try { s = await db.doc(`vmedia/${id}/chunks/${i}`).get(); } catch (e) { if (isDenied(e)) throw notFound('Video not available'); throw e; }
    if (!s.exists) throw notFound('Video not available');
    return { bytes: s.data().d };
  });
  // part: 'video' | 'cover'. Returns { bytes: Uint8Array, mime } - only if the rules let this person see the post.
  on('GET', '/api/vmedia/:id/:part', async (r, c) => {
    const id = cleanId(r.params.id);
    let h;
    try { h = await db.doc(`vmedia/${id}`).get(); } catch (e) { if (isDenied(e)) throw notFound('Video not available'); throw e; }
    if (!h.exists) throw notFound('Video not available');
    const head = h.data();
    if (r.params.part === 'cover') {
      if (!head.coverBytes) return { bytes: null, mime: 'image/jpeg' };
      const s = await db.doc(`vmedia/${id}/chunks/cover`).get();
      return { bytes: s.exists ? s.data().d : null, mime: 'image/jpeg' };
    }
    if (head.mime === 'image/jpeg') {
      // a photo post: part = the picture's number
      const i = toInt(r.params.part, -1, -1, MAX_PHOTOS);
      if (!(i >= 0 && i < head.chunks)) throw notFound('Photo not available');
      const s = await db.doc(`vmedia/${id}/chunks/${i}`).get();
      if (!s.exists) throw notFound('Photo not available');
      return { bytes: s.data().d, mime: 'image/jpeg' };
    }
    const parts = await db.getAll(...Array.from({ length: head.chunks }, (_, i) => db.doc(`vmedia/${id}/chunks/${i}`)));
    if (parts.some((p) => !p.exists)) throw notFound('Video not available');
    const out = new Uint8Array(head.bytes);
    let o = 0;
    for (const p of parts) { const d = p.data().d; out.set(d, o); o += d.length; }
    return { bytes: out, mime: head.mime };
  });

  // ---------------- circles ----------------
  on('GET', '/api/circles', async (r, c) => {
    const me = requireUser(c);
    const ms = await db.collectionGroup('members').where('uid', '==', me.id).orderBy('joinedAt', 'desc').limit(50).get();
    const snaps = ms.docs.length ? await db.getAll(...ms.docs.map((m) => db.doc(`circles/${m.data().circleId}`))) : [];
    // member counts for all Circles at once (they were read one after another)
    const counts = await Promise.all(snaps.map((x) => (x.exists ? db.collection(`circles/${x.id}/members`).count().get().then((n) => n.data().count).catch(() => 0) : 0)));
    const items = [];
    for (let i = 0; i < snaps.length; i++) {
      if (!snaps[i].exists) continue;
      items.push(serializeCircle({ id: snaps[i].id, ...snaps[i].data() }, { myRole: ms.docs[i].data().role, members: counts[i] }));
    }
    return { items, kinds: CIRCLE_KINDS };
  });
  const circleBody = (b) => {
    const name = String(b?.name || '').trim().slice(0, 40);
    if (!name) throw bad('Give the Circle a name.');
    const kind = CIRCLE_KINDS.includes(b?.kind) ? b.kind : 'other';
    return { name, kind, description: String(b?.description || '').trim().slice(0, 200) };
  };
  on('POST', '/api/circles', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const data = circleBody(r.body);
    const L = (await db.doc(`users/${me.id}/private/limits`).get()).data() || {};
    if (L.lastCircle && Date.now() - L.lastCircle < 10_000) throw new HttpError(429, 'Please wait a few seconds before creating another Circle.');
    const ref = db.collection('circles').doc();
    const b = db.batch();
    b.set(ref, { ...data, ownerId: me.id, createdAt: FV.serverTimestamp() });
    b.set(db.doc(`circles/${ref.id}/members/${me.id}`), { uid: me.id, circleId: ref.id, role: 'owner', joinedAt: FV.serverTimestamp(), inviteId: null });
    stamp(b, me.id, 'lastCircle');
    try { await b.commit(); } catch (e) { if (isDenied(e)) throw forbidden('The Circle could not be created. Try again in a moment.'); throw e; }
    return { status: 201, circle: serializeCircle({ id: ref.id, ...data, ownerId: me.id }, { myRole: 'owner', members: 1 }) };
  });
  async function mustCircle(c, id) {
    const me = requireUser(c);
    const circle = await myCircle(cleanId(id), me.id);
    if (!circle) throw notFound('Circle not found, or you are not a member.');
    return { me, circle, manager: ['owner', 'admin'].includes(circle.myRole) };
  }
  on('GET', '/api/circles/:id', async (r, c) => {
    const { me, circle, manager } = await mustCircle(c, r.params.id);
    const invQ = manager ? db.collection(`circles/${circle.id}/invites`).orderBy('createdAt', 'desc').limit(50).get() : null; // alongside the members
    invQ?.catch(() => {});
    const ms = await db.collection(`circles/${circle.id}/members`).orderBy('joinedAt', 'asc').limit(300).get();
    const people = await getUsers(ms.docs.map((d) => d.id));
    const members = ms.docs.filter((d) => people.get(d.id)).map((d) => ({ ...serializeUser(people.get(d.id)), role: d.data().role, joinedAt: d.data().joinedAt, isMe: d.id === me.id }));
    let invites = [];
    if (manager) {
      const s = await invQ;
      invites = s.docs.map((d) => ({ id: d.id, ...d.data() })).map((x) => ({
        id: x.id, expiresAt: x.expiresAt, maxUses: x.maxUses, uses: x.uses, revoked: x.revoked, createdAt: x.createdAt,
        active: !x.revoked && x.expiresAt > Date.now() && x.uses < x.maxUses, path: `/join/${circle.id}/${x.id}`,
      }));
    }
    return { circle: serializeCircle(circle, { myRole: circle.myRole, members: members.length }), members, invites, canManage: manager, isOwner: circle.myRole === 'owner' };
  });
  on('PATCH', '/api/circles/:id', async (r, c) => {
    const { circle, manager } = await mustCircle(c, r.params.id);
    if (!manager) throw forbidden('Only the owner and admins can edit this Circle.');
    const data = circleBody({ ...circle, ...r.body });
    await db.doc(`circles/${circle.id}`).update(data);
    return { circle: serializeCircle({ ...circle, ...data }, { myRole: circle.myRole }) };
  });
  on('DELETE', '/api/circles/:id', async (r, c) => {
    const { me, circle } = await mustCircle(c, r.params.id);
    if (circle.myRole !== 'owner') throw forbidden('Only the owner can delete this Circle.');
    await deleteCircle(circle.id, me.id);
    return { ok: true };
  });
  // ----- Send to Circle: Public videos shared into a Circle by its members, with a short note
  on('POST', '/api/circles/:id/shares', async (r, c) => {
    const { me, circle } = await mustCircle(c, r.params.id);
    requireVerified(c);
    const v = await rawVideo(cleanId(r.body?.videoId));
    if (!v || v.privacy !== 'public' || v.hidden) throw bad('Only Public videos can be sent to a Circle.');
    const note = String(r.body?.note || '').trim().slice(0, 150);
    const ref = db.doc(`circles/${circle.id}/shares/${v.id}_${me.id}`);
    if ((await ref.get().catch(() => null))?.exists) return { ok: true, already: true };
    const b = db.batch();
    b.set(ref, { uid: me.id, videoId: v.id, note, createdAt: FV.serverTimestamp() });
    stamp(b, me.id, 'lastShare');
    try { await b.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'Please wait a few seconds before sending another video.'); throw e; }
    return { status: 201, ok: true };
  });
  on('GET', '/api/circles/:id/shares', async (r, c) => {
    const { me, circle, manager } = await mustCircle(c, r.params.id);
    const s = await db.collection(`circles/${circle.id}/shares`).orderBy('createdAt', 'desc').limit(60).get();
    const rows = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    const [vids, people] = await Promise.all([
      (rows.length ? db.getAll(...rows.map((x) => videos.doc(x.videoId))) : Promise.resolve([])).then((snaps) => snaps.filter((x) => x.exists && x.data().privacy === 'public' && !x.data().hidden)),
      getUsers(rows.map((x) => x.uid)),
    ]);
    const hydrated = new Map((await hydrate(vids, me.id, { flags: false })).map((v) => [v.id, v]));
    const items = rows.filter((x) => hydrated.has(x.videoId) && people.get(x.uid)).map((x) => ({
      id: x.id, note: x.note || '', createdAt: x.createdAt, by: serializeUser(people.get(x.uid)),
      canRemove: x.uid === me.id || manager, video: strip([hydrated.get(x.videoId)])[0],
    }));
    return { items };
  });
  on('DELETE', '/api/circles/:id/shares/:sid', async (r, c) => {
    const { circle } = await mustCircle(c, r.params.id);
    try { await db.doc(`circles/${circle.id}/shares/${cleanId(r.params.sid)}`).delete(); } catch (e) { if (isDenied(e)) throw forbidden('Only the sender or the Circle\'s admins can remove this.'); throw e; }
    return { ok: true };
  });

  on('GET', '/api/circles/:id/feed', async (r, c) => {
    const { me, circle } = await mustCircle(c, r.params.id);
    const count = toInt(r.query.count, 12, 1, 30);
    const before = (toInt(r.query.cursor, 0, 0, Number.MAX_SAFE_INTEGER) || Number.MAX_SAFE_INTEGER);
    // Chronological, members' posts only - no outside recommendations.
    const s = await videos.where('circleId', '==', circle.id).where('privacy', '==', 'circle').where('hidden', '==', false)
      .where('createdAt', '<', ts(Math.min(before, 8.64e15))).orderBy('createdAt', 'desc').limit(count + 1).get();
    const items = await hydrate(s.docs.slice(0, count), me.id);
    return { items: strip(items), hasMore: s.docs.length > count, cursor: items.length ? items[items.length - 1].createdAt : before };
  });
  on('POST', '/api/circles/:id/invites', async (r, c) => {
    const { me, circle, manager } = await mustCircle(c, r.params.id);
    if (!manager) throw forbidden('Only the owner and admins can invite people.');
    const days = toInt(r.body?.days, 7, 1, 30);
    const maxUses = toInt(r.body?.maxUses, 10, 1, 50);
    const L = (await db.doc(`users/${me.id}/private/limits`).get()).data() || {};
    if (L.lastInvite && Date.now() - L.lastInvite < 5_000) throw new HttpError(429, 'Please wait a few seconds before creating another link.');
    const token = randomToken();
    const b = db.batch();
    b.set(db.doc(`circles/${circle.id}/invites/${token}`), {
      circleId: circle.id, circleName: circle.name, createdBy: me.id, expiresAt: ts(Date.now() + days * DAY - 60_000),
      maxUses, uses: 0, revoked: false, createdAt: FV.serverTimestamp(), lastJoiner: null,
    });
    stamp(b, me.id, 'lastInvite');
    await b.commit();
    return { status: 201, invite: { id: token, path: `/join/${circle.id}/${token}`, maxUses, days } };
  });
  // invite friends straight into a Circle: they get it in Notifications and join with one tap
  on('POST', '/api/circles/:id/invite-people', async (r, c) => {
    const { me, circle, manager } = await mustCircle(c, r.params.id);
    if (!manager) throw forbidden('Only the owner and admins can invite people.');
    const people = [...new Set((Array.isArray(r.body?.people) ? r.body.people : []).map(String))].filter((u) => u && u !== me.id).slice(0, 50);
    if (!people.length) throw bad('Choose who to invite.');
    for (const u of people) if (!(await follows(me.id, u)) || !(await follows(u, me.id))) throw bad('You can invite friends only (people who follow each other). Others can join with an invitation link.');
    const L = (await db.doc(`users/${me.id}/private/limits`).get()).data() || {};
    if (L.lastInvite && Date.now() - L.lastInvite < 5_000) throw new HttpError(429, 'Please wait a few seconds and try again.');
    const token = randomToken();
    const b = db.batch();
    b.set(db.doc(`circles/${circle.id}/invites/${token}`), {
      circleId: circle.id, circleName: circle.name, createdBy: me.id, expiresAt: ts(Date.now() + 7 * DAY - 60_000),
      maxUses: people.length, uses: 0, revoked: false, createdAt: FV.serverTimestamp(), lastJoiner: null,
    });
    stamp(b, me.id, 'lastInvite');
    await b.commit();
    let sent = 0;
    for (const u of people) {
      if (await myMembership(circle.id, u)) continue; // already in
      await notify(u, me.id, 'cinvite', { circleId: circle.id, inviteId: token });
      sent++;
    }
    return { sent };
  });
  on('DELETE', '/api/circles/:id/invites/:iid', async (r, c) => {
    const { circle, manager } = await mustCircle(c, r.params.id);
    if (!manager) throw forbidden('Only the owner and admins can cancel invitations.');
    await db.doc(`circles/${circle.id}/invites/${cleanId(r.params.iid)}`).update({ revoked: true });
    return { ok: true };
  });
  async function inviteInfo(cid, iid) {
    if (!ID_RE.test(cid) || !INVITE_RE.test(iid)) throw notFound('This invitation link is not valid.');
    const s = await db.doc(`circles/${cid}/invites/${iid}`).get();
    if (!s.exists) throw notFound('This invitation link is not valid.');
    const x = s.data();
    const state = x.revoked ? 'cancelled' : x.expiresAt <= Date.now() ? 'expired' : x.uses >= x.maxUses ? 'used up' : 'ok';
    return { x, state };
  }
  on('GET', '/api/invites/:cid/:iid', async (r, c) => {
    requireUser(c);
    const { x, state } = await inviteInfo(r.params.cid, r.params.iid);
    const member = !!(await myMembership(r.params.cid, c.me.id));
    return { circleName: x.circleName, state, member, expiresAt: x.expiresAt };
  });
  on('POST', '/api/invites/:cid/:iid/accept', async (r, c) => {
    const me = requireUser(c);
    const cid = r.params.cid;
    const iid = r.params.iid;
    const { x, state } = await inviteInfo(cid, iid);
    if (await myMembership(cid, me.id)) return { circleId: cid, already: true };
    if (state !== 'ok') throw new HttpError(410, `This invitation has ${state === 'used up' ? 'been used up' : state === 'expired' ? 'expired' : 'been cancelled'}. Ask for a new link.`);
    const b = db.batch();
    b.set(db.doc(`circles/${cid}/members/${me.id}`), { uid: me.id, circleId: cid, role: 'member', joinedAt: FV.serverTimestamp(), inviteId: iid });
    b.update(db.doc(`circles/${cid}/invites/${iid}`), { uses: FV.increment(1), lastJoiner: me.id });
    try { await b.commit(); } catch (e) {
      if (isDenied(e)) throw forbidden("You can't join this Circle with this link. Ask the owner for a new invitation.");
      throw e;
    }
    const circle = await db.doc(`circles/${cid}`).get().catch(() => null);
    if (circle?.exists) await notify(circle.data().ownerId, me.id, 'join', { circleId: cid });
    return { circleId: cid, joined: true, circleName: x.circleName };
  });
  on('POST', '/api/circles/:id/leave', async (r, c) => {
    const { me, circle } = await mustCircle(c, r.params.id);
    if (circle.myRole === 'owner') throw bad('The owner cannot leave. Delete the Circle instead (or make someone else owner in a future version).');
    await db.doc(`circles/${circle.id}/members/${me.id}`).delete();
    return { ok: true };
  });
  on('DELETE', '/api/circles/:id/members/:uid', async (r, c) => {
    const { me, circle, manager } = await mustCircle(c, r.params.id);
    const uid = cleanId(r.params.uid);
    if (uid === me.id) throw bad('Use "Leave Circle" instead.');
    if (!manager) throw forbidden('Only the owner and admins can remove people.');
    const target = await myMembership(circle.id, uid);
    if (!target) throw notFound('Not a member.');
    if (target.role !== 'member' && circle.myRole !== 'owner') throw forbidden('Only the owner can remove admins.');
    if (target.role === 'owner') throw forbidden('The owner cannot be removed.');
    const b = db.batch();
    b.delete(db.doc(`circles/${circle.id}/members/${uid}`));
    // Removed people can't come back with an old link.
    b.set(db.doc(`circles/${circle.id}/banned/${uid}`), { by: me.id, createdAt: FV.serverTimestamp() });
    await b.commit();
    return { ok: true };
  });
  on('PATCH', '/api/circles/:id/members/:uid', async (r, c) => {
    const { circle } = await mustCircle(c, r.params.id);
    if (circle.myRole !== 'owner') throw forbidden('Only the owner can change roles.');
    const role = r.body?.role === 'admin' ? 'admin' : 'member';
    const uid = cleanId(r.params.uid);
    const target = await myMembership(circle.id, uid);
    if (!target || target.role === 'owner') throw bad('That person is not a member.');
    await db.doc(`circles/${circle.id}/members/${uid}`).update({ role });
    return { ok: true, role };
  });

  // ---------------- Memories & story points (backend/memories.js) ----------------
  const memories = registerMemories({
    on, db, FV, ts, HttpError, bad, notFound, forbidden, requireUser, requireVerified, myMembership, getUsers, serializeUser,
    stamp, cleanId, isDenied, notify, toInt, videos, mustVideo, rawVideo, randomId: randomToken,
  });

  // ---------------- Play Together (backend/play.js) ----------------
  const play = registerPlay({
    on, db, FV, ts, HttpError, bad, notFound, forbidden, requireUser, requireVerified, myMembership, getUsers, serializeUser,
    stamp, cleanId, isDenied, notify, toInt, follows,
  });

  // ---------------- Watch Together, Voice Reply, Who's in it (backend/together.js) ----------------
  registerTogether({
    on, db, FV, ts, HttpError, bad, notFound, forbidden, requireUser, requireVerified, myMembership, getUsers, serializeUser,
    stamp, cleanId, isDenied, notify, follows, rawVideo, mustVideo, hydrate, strip,
  });

  // ---------------- LIVE (switched off on the free plan) ----------------
  on('GET', '/api/live', async () => ({ items: [], myLiveId: null, disabled: true }));
  const liveOff = async () => { throw new HttpError(503, 'LIVE is not available yet.'); };
  on('POST', '/api/live', liveOff);
  on('GET', '/api/live/:id', liveOff);

  // ---------------- moderation ----------------
  const requireAdmin = (c) => { const me = requireUser(c); if (!isAdminCtx(c)) throw forbidden('Admins only.'); return me; };
  async function moderate(me, action, type, id, note = '', reportStatus = 'actioned') {
    const b = db.batch();
    b.set(db.collection('moderationLog').doc(), { adminId: me.id, adminUsername: me.username, action, targetType: type, targetId: id, note: String(note || '').slice(0, 500), createdAt: FV.serverTimestamp() });
    let open = null;
    if (reportStatus) {
      open = await db.collection('reports').where('targetType', '==', type).where('targetId', '==', id).where('status', '==', 'open').get();
      open.docs.forEach((d) => b.update(d.ref, { status: reportStatus, resolvedAt: FV.serverTimestamp(), resolvedBy: me.id }));
    }
    await b.commit();
    // everyone who reported it is told the decision (posts and comments)
    if (open && (type === 'video' || type === 'comment')) {
      for (const d of open.docs) {
        await notify(d.data().reporterId, me.id, reportStatus === 'actioned' ? 'report_actioned' : 'report_dismissed', type === 'video' ? { videoId: id } : { commentId: id });
      }
    }
  }
  // ---------------- copyright (Copyright Act 1987, Part VIB) ----------------
  // Notice from a copyright owner -> admin removes within 48 hours -> uploader told, may send a counter notice
  // -> admin restores (no court action within 10 business days) or keeps it down. Repeat infringers are suspended.
  on('POST', '/api/copyright/notice', async (r, c) => {
    const me = requireUser(c);
    const b = r.body || {};
    const clean = (x, n) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const name = clean(b.name, 100); const email = clean(b.email, 120); const work = clean(b.work, 600); const where = clean(b.original, 300);
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || work.length < 10) throw bad('Fill in your name, email and the work you own.');
    if (b.goodFaith !== true || b.accurate !== true) throw bad('Please confirm both statements.');
    const details = `COPYRIGHT NOTICE\nOwner / authorised agent: ${name}\nEmail: ${email}\nWork: ${work}\nOriginal: ${where || '-'}\n`
      + 'Statements: good-faith belief the use is not authorised by the owner, its agent or the law; the notice is accurate and I am the owner or authorised to act for the owner.';
    return fileReport(me, { targetType: 'video', targetId: b.videoId, reason: 'copyright', details });
  });
  on('POST', '/api/copyright/counter', async (r, c) => {
    const me = requireUser(c);
    const b = r.body || {};
    const v = await rawVideo(cleanId(b.videoId));
    if (!v || v.ownerId !== me.id) throw notFound('Video not found.');
    if (!v.hidden) throw bad('This video is not removed.');
    const name = String(b.name || '').trim().slice(0, 100);
    const statement = String(b.statement || '').trim().slice(0, 1500);
    if (!name || statement.length < 20) throw bad('Write your full name and why the removal was a mistake (at least 20 characters).');
    if (b.sworn !== true) throw bad('Please confirm the statement.');
    try {
      await db.doc(`counterNotices/${me.id}_${v.id}`).set({ uid: me.id, videoId: v.id, name, statement, status: 'open', createdAt: FV.serverTimestamp() });
    } catch (e) { if (isDenied(e)) throw bad('You already sent a counter notice for this video.'); throw e; }
    return { ok: true };
  });
  on('POST', '/api/admin/copyright/:id/remove', async (r, c) => {
    const me = requireAdmin(c);
    const rep = await db.doc(`reports/${String(r.params.id)}`).get();
    if (!rep.exists || rep.data().reason !== 'copyright') throw notFound('Notice not found.');
    const v = await rawVideo(rep.data().targetId);
    if (!v) throw notFound('The video is already gone.');
    await videos.doc(v.id).update({ hidden: true });
    fyPool = null;
    await moderate(me, 'copyright_remove', 'video', v.id, `Copyright notice ${rep.id}`);
    const owner = (await getUsers([v.ownerId])).get(v.ownerId);
    const strikes = (owner?.copyrightStrikes || 0) + 1;
    const suspend = strikes >= COPYRIGHT_STRIKES && owner?.role !== 'admin';
    await users.doc(v.ownerId).update(suspend ? { copyrightStrikes: strikes, suspended: true, suspendedReason: `Repeated copyright removals (${strikes})` } : { copyrightStrikes: strikes });
    forget(v.ownerId);
    if (suspend) await moderate(me, 'suspend_user', 'user', v.ownerId, `Repeated copyright removals (${strikes})`, null);
    await notify(v.ownerId, me.id, 'copyright', { videoId: v.id });
    return { ok: true, strikes, suspended: suspend };
  });
  on('GET', '/api/admin/counter-notices', async (r, c) => {
    requireAdmin(c);
    const s = await db.collection('counterNotices').where('status', '==', 'open').orderBy('createdAt', 'asc').limit(100).get();
    const list = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    const people = await getUsers(list.map((x) => x.uid));
    return { items: list.map((x) => ({ id: x.id, videoId: x.videoId, name: x.name, statement: x.statement, createdAt: x.createdAt, user: people.get(x.uid) ? { username: people.get(x.uid).username } : null })) };
  });
  for (const [act, status] of [['restore', 'restored'], ['reject', 'rejected']]) {
    on('POST', `/api/admin/counter-notices/:id/${act}`, async (r, c) => {
      const me = requireAdmin(c);
      const ref = db.doc(`counterNotices/${String(r.params.id)}`);
      const x = await ref.get();
      if (!x.exists) throw notFound();
      if (status === 'restored') { await videos.doc(x.data().videoId).update({ hidden: false }); fyPool = null; }
      await ref.update({ status, resolvedAt: FV.serverTimestamp(), resolvedBy: me.id });
      await moderate(me, `counter_${act}`, 'video', x.data().videoId, `Counter notice ${x.id}`, null);
      return { ok: true };
    });
  }

  const count = async (q) => (await q.count().get()).data().count;
  on('GET', '/api/admin/summary', async (r, c) => {
    requireAdmin(c);
    return {
      openReports: await count(db.collection('reports').where('status', '==', 'open')),
      suspendedUsers: await count(users.where('suspended', '==', true)),
      hiddenVideos: await count(videos.where('hidden', '==', true)),
      hiddenComments: await count(db.collection('comments').where('hidden', '==', true)),
      ...(await monitorCounts()),
    };
  });
  // ---------------- admin monitor: what needs a decision, new uploads, blocked uploads, strikes ----------------
  const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const needsReview = () => videos.where('autoHidden', '==', true).where('hidden', '==', true);
  async function monitorCounts() {
    const week = (await db.collection('moderationLog').where('createdAt', '>=', ts(Date.now() - 7 * DAY)).limit(1000).get()).docs;
    return {
      needsReview: await count(needsReview()),
      uploadsToday: await count(videos.where('createdAt', '>=', ts(dayStart()))),
      blockedToday: await count(db.collection('blockedUploads').where('createdAt', '>=', ts(dayStart()))),
      strikesWeek: week.filter((d) => d.data().action === 'guidelines_remove').length,
    };
  }
  // the small number on the admin's Profile tab and the line at the top of Inbox
  on('GET', '/api/admin/pending', async (r, c) => { requireAdmin(c); return { needsReview: await count(needsReview()) }; });
  const videoCard = async (v, owner) => ({
    id: v.id, caption: v.caption || '', privacy: v.privacy, hidden: !!v.hidden, autoHidden: !!v.autoHidden, flags: v.flags || 0, createdAt: v.createdAt,
    storage: v.storage === 'fs' ? 'fs' : 'cloudinary', circleId: v.circleId || null,
    kind: v.kind || 'video',
    url: `/@${owner?.username || 'user'}/video/${v.id}`,
    videoUrl: v.publicId ? media.video(v.publicId, v.format) : null,
    coverUrl: v.publicId ? media.cover(v.publicId, v.coverOffset) : (v.kind === 'photo' && v.photos?.[0] ? media.photoCover(v.photos[0]) : null),
    owner: owner ? { id: owner.id, username: owner.username, suspended: !!owner.suspended, isAdmin: owner.role === 'admin', strikes: owner.guidelineStrikes || 0 } : null,
  });
  on('GET', '/api/admin/review', async (r, c) => {
    requireAdmin(c);
    const docs = (await needsReview().limit(200).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    const owners = await getUsers([...new Set(docs.map((v) => v.ownerId))]);
    const items = [];
    for (const v of docs) {
      const fl = (await videos.doc(v.id).collection('flags').get()).docs.map((d) => d.data());
      const reasons = {};
      for (const f of fl) reasons[f.reason] = (reasons[f.reason] || 0) + 1;
      const last = fl.reduce((m, f) => Math.max(m, f.createdAt || 0), 0);
      items.push({ ...(await videoCard(v, owners.get(v.ownerId))), reasons, flaggedAt: last || v.createdAt });
    }
    items.sort((a, b) => (b.reasons.minor_safety ? 1 : 0) - (a.reasons.minor_safety ? 1 : 0) || b.flaggedAt - a.flaggedAt);
    return { items };
  });
  on('GET', '/api/admin/uploads', async (r, c) => {
    requireAdmin(c);
    const docs = (await publicVideos().orderBy('createdAt', 'desc').limit(60).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    const owners = await getUsers([...new Set(docs.map((v) => v.ownerId))]);
    return { items: await Promise.all(docs.map((v) => videoCard(v, owners.get(v.ownerId)))) };
  });
  on('GET', '/api/admin/blocked', async (r, c) => {
    requireAdmin(c);
    const docs = (await db.collection('blockedUploads').orderBy('createdAt', 'desc').limit(100).get()).docs.map((d) => d.data());
    const people = await getUsers([...new Set(docs.map((x) => x.uid))]);
    return { items: docs.map((x) => ({ kind: x.kind, createdAt: x.createdAt, url: x.videoId && people.get(x.uid) ? `/@${people.get(x.uid).username}/video/${x.videoId}` : null, user: people.get(x.uid) ? { id: x.uid, username: people.get(x.uid).username, suspended: !!people.get(x.uid).suspended } : null })) };
  });
  on('GET', '/api/admin/strikes', async (r, c) => {
    requireAdmin(c);
    const s = await users.where('guidelineStrikes', '>', 0).orderBy('guidelineStrikes', 'desc').limit(100).get();
    return { items: s.docs.map((d) => ({ id: d.id, username: d.data().username, strikes: d.data().guidelineStrikes, suspended: !!d.data().suspended })) };
  });
  // The phone's safety check stopped an upload: kept for admins to spot accounts that keep trying.
  on('POST', '/api/safety/blocked', async (r, c) => {
    const me = requireUser(c);
    const kind = ['video', 'photo', 'avatar', 'check'].includes(r.body?.kind) ? r.body.kind : 'video';
    const videoId = kind === 'check' ? cleanId(r.body?.videoId) : null;
    const b = db.batch();
    b.set(db.collection('blockedUploads').doc(), { uid: me.id, kind, ...(videoId ? { videoId } : {}), createdAt: FV.serverTimestamp() });
    stamp(b, me.id, 'lastBlocked');
    try { await b.commit(); } catch (e) { if (!isDenied(e)) throw e; } // more than one a few seconds apart: one is enough
    return { ok: true };
  });
  on('GET', '/api/admin/reports', async (r, c) => {
    requireAdmin(c);
    const status = ['open', 'actioned', 'dismissed'].includes(r.query.status) ? r.query.status : 'open';
    const s = status === 'open'
      ? await db.collection('reports').where('status', '==', 'open').orderBy('createdAt', 'asc').limit(200).get()
      : await db.collection('reports').where('status', '==', status).orderBy('resolvedAt', 'desc').limit(200).get();
    const list = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    const people = await getUsers([...list.map((x) => x.reporterId), ...list.map((x) => x.targetUserId)]);
    const per = new Map();
    for (const x of list) if (x.status === 'open') per.set(`${x.targetType}:${x.targetId}`, (per.get(`${x.targetType}:${x.targetId}`) || 0) + 1);
    const items = [];
    for (const x of list) {
      let target = { exists: false };
      if (x.targetType === 'video') { const v = await rawVideo(x.targetId); if (v) target = { exists: true, hidden: !!v.hidden, autoHidden: !!v.autoHidden, url: `/@${people.get(v.ownerId)?.username || (await getUsers([v.ownerId])).get(v.ownerId)?.username}/video/${v.id}`, videoUrl: media.video(v.publicId, v.format), coverUrl: media.cover(v.publicId, v.coverOffset) }; }
      if (x.targetType === 'comment') { const cm = await db.doc(`comments/${x.targetId}`).get().catch(() => null); if (cm?.exists) target = { exists: true, hidden: !!cm.data().hidden, url: null, body: cm.data().body }; }
      if (x.targetType === 'user') { const u = (await getUsers([x.targetId])).get(x.targetId); if (u) target = { exists: true, suspended: !!u.suspended, url: `/@${u.username}` }; }
      const owner = people.get(x.targetUserId);
      items.push({
        id: x.id, targetType: x.targetType, targetId: x.targetId, reason: x.reason, details: x.details, snapshot: x.snapshot, status: x.status,
        createdAt: x.createdAt, resolvedAt: x.resolvedAt || null, openOnTarget: per.get(`${x.targetType}:${x.targetId}`) || 0,
        reporter: people.get(x.reporterId) ? { username: people.get(x.reporterId).username } : null,
        owner: owner ? { id: owner.id, username: owner.username, suspended: !!owner.suspended, isAdmin: owner.role === 'admin', strikes: owner.guidelineStrikes || 0 } : null, target,
      });
    }
    return { items };
  });
  on('POST', '/api/admin/reports/:id/dismiss', async (r, c) => {
    const me = requireAdmin(c);
    const rep = await db.doc(`reports/${String(r.params.id)}`).get();
    if (!rep.exists) throw notFound();
    await moderate(me, 'dismiss_reports', rep.data().targetType, rep.data().targetId, r.body?.note, 'dismissed');
    return { ok: true };
  });
  for (const [coll, type] of [['videos', 'video'], ['comments', 'comment']]) {
    for (const hide of [true, false]) {
      on('POST', `/api/admin/${coll}/:id/${hide ? 'hide' : 'unhide'}`, async (r, c) => {
        const me = requireAdmin(c);
        const id = cleanId(r.params.id);
        // restoring a post also clears its flags (people who flagged it can't flag it again)
        await db.doc(`${coll}/${id}`).update(type === 'video' ? (hide ? { hidden: true } : { hidden: false, flags: 0, autoHidden: false }) : { hidden: hide });
        if (type === 'video') fyPool = null;
        await moderate(me, `${hide ? 'hide' : 'unhide'}_${type}`, type, id, r.body?.note, hide ? 'actioned' : 'dismissed');
        return { ok: true, hidden: hide };
      });
    }
    on('DELETE', `/api/admin/${coll}/:id`, async (r, c) => {
      const me = requireAdmin(c);
      const id = cleanId(r.params.id);
      await moderate(me, `delete_${type}`, type, id, r.body?.note);
      if (type === 'video') await videos.doc(id).delete(); else await db.doc(`comments/${id}`).update({ hidden: true });
      return { ok: true };
    });
  }
  // Admin: set who can watch ANY post - Public, Fans, Circle (one the owner is in) or Only me (e.g. take it off
  // Discover). When the file has to move it is moved like the owner's own change would, and stays the owner's.
  // Written to the moderation log. The owner can change it again later; Hide is the stronger tool.
  on('POST', '/api/admin/videos/:id/audience', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    const v = await rawVideo(id);
    if (!v) throw notFound('The post is already gone.');
    const b = r.body || {};
    const to = AUDIENCES.includes(b.privacy) ? b.privacy : null;
    if (!to) throw bad('Choose who can watch.');
    const res = await routeCall('POST', `/api/videos/${id}/audience`, c, { privacy: to, circleId: b.circleId || null, onProgress: b.onProgress });
    if (to !== v.privacy || (to === 'circle' && res.video?.circleId !== v.circleId)) {
      await moderate(me, 'audience_video', 'video', id, String(b.note || `${v.privacy} -> ${to}`), null);
    }
    return { ok: true, privacy: res.video?.privacy || to, video: res.video, moved: !!res.moved };
  });
  // the Circles someone is in (an admin choosing a Circle for one of their posts)
  on('GET', '/api/admin/users/:id/circles', async (r, c) => {
    requireAdmin(c);
    const uid = cleanId(r.params.id);
    const mine = await db.collectionGroup('members').where('uid', '==', uid).orderBy('joinedAt', 'desc').limit(30).get(); // same index as the Circles feed
    const ids = mine.docs.map((d) => d.data().circleId).filter(Boolean);
    const snaps = ids.length ? await db.getAll(...ids.map((x) => db.doc(`circles/${x}`))) : [];
    return { items: snaps.filter((x) => x.exists).map((x) => ({ id: x.id, name: x.data().name || 'Circle' })) };
  });

  // Community Guidelines: remove a post and give its owner a strike (3 strikes = suspended); they are told why.
  on('POST', '/api/admin/videos/:id/strike', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    const v = await rawVideo(id);
    if (!v) throw notFound('The post is already gone.');
    const reason = FLAG_REASONS.includes(r.body?.reason) || ['hate', 'harassment', 'self_harm', 'other'].includes(r.body?.reason) ? r.body.reason : 'other';
    await videos.doc(id).update({ hidden: true });
    fyPool = null;
    const owner = (await getUsers([v.ownerId])).get(v.ownerId);
    const strikes = (owner?.guidelineStrikes || 0) + 1;
    const suspend = strikes >= GUIDELINE_STRIKES && owner?.role !== 'admin' && !owner?.suspended;
    await moderate(me, 'guidelines_remove', 'video', id, `Community Guidelines (${reason}) - strike ${strikes}`);
    await users.doc(v.ownerId).update(suspend ? { guidelineStrikes: strikes, suspended: true, suspendedReason: `Repeated Community Guidelines removals (${strikes})` } : { guidelineStrikes: strikes });
    forget(v.ownerId);
    if (suspend) await moderate(me, 'suspend_user', 'user', v.ownerId, `Repeated Community Guidelines removals (${strikes})`, null);
    await notify(v.ownerId, me.id, 'guidelines', { videoId: id });
    return { ok: true, strikes, suspended: suspend };
  });
  // Child safety: suspend at once and hide every post, WITHOUT deleting anything, so the evidence is kept for the
  // authorities (PDRM / MCMC). Nothing of this account can be deleted by its owner while suspended either.
  on('POST', '/api/admin/users/:id/safety-suspend', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    const u = (await getUsers([id])).get(id);
    if (!u) throw notFound();
    if (u.id === me.id || u.role === 'admin') throw bad('Admins cannot be suspended here.');
    await users.doc(id).update({ suspended: true, suspendedReason: 'Child safety - evidence kept for the authorities' });
    forget(id);
    const mine = await videos.where('ownerId', '==', id).get();
    for (const d of mine.docs) if (!d.data().hidden) await d.ref.update({ hidden: true });
    fyPool = null;
    await moderate(me, 'safety_suspend', 'user', id, `Child safety: account suspended, ${mine.size} posts hidden and kept (not deleted) as evidence.`);
    for (const d of mine.docs) await moderate(me, 'hide_video', 'video', d.id, 'Child safety: kept as evidence', 'actioned');
    return { ok: true, hiddenPosts: mine.size };
  });
  on('POST', '/api/admin/users/:id/suspend', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    const u = (await getUsers([id])).get(id);
    if (!u) throw notFound();
    if (u.id === me.id || u.role === 'admin') throw bad('Admins cannot be suspended here.');
    const reason = String(r.body?.reason || '').trim().slice(0, 300);
    if (!reason) throw bad('Give a reason for the suspension.');
    await users.doc(id).update({ suspended: true, suspendedReason: reason });
    forget(id);
    await moderate(me, 'suspend_user', 'user', id, reason);
    return { ok: true, suspended: true };
  });
  on('POST', '/api/admin/users/:id/unsuspend', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    await users.doc(id).update({ suspended: false, suspendedReason: '' });
    forget(id);
    await moderate(me, 'unsuspend_user', 'user', id, r.body?.note, null);
    return { ok: true, suspended: false };
  });
  on('GET', '/api/admin/users', async (r, c) => {
    requireAdmin(c);
    const s = await users.where('suspended', '==', true).limit(200).get();
    return { items: s.docs.map((d) => ({ ...serializeUser({ id: d.id, ...d.data() }), suspendedAt: null, suspendedReason: d.data().suspendedReason })) };
  });
  on('POST', '/api/admin/reset-link', async (r, c) => {
    requireAdmin(c);
    throw bad('Not available on the free plan. Ask the person to use "Forgot password?" on the log in screen.');
  });
  // ---------------- admin: dashboard, people, posts, unsure checks, announcements, safety numbers ----------------
  // A. Dashboard: new accounts, uploads and reports per day (30 days), totals, and this week's most watched posts
  on('GET', '/api/admin/stats', async (r, c) => {
    requireAdmin(c);
    const N = toInt(r.query.days, 30, 7, 60);
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const start = d0.getTime() - (N - 1) * DAY;
    const per = (coll, i) => count(coll.where('createdAt', '>=', ts(start + i * DAY)).where('createdAt', '<', ts(start + (i + 1) * DAY)));
    const idx = Array.from({ length: N }, (_, i) => i);
    const [u, v, rp] = await Promise.all([users, videos, db.collection('reports')].map((coll) => Promise.all(idx.map((i) => per(coll, i)))));
    const days = idx.map((i) => ({ day: start + i * DAY, users: u[i], uploads: v[i], reports: rp[i] }));
    const [totalUsers, totalVideos, publicVideosN, openReports] = await Promise.all([count(users), count(videos), count(videos.where('privacy', '==', 'public')), count(db.collection('reports').where('status', '==', 'open'))]);
    const week = (await videos.where('createdAt', '>=', ts(Date.now() - 7 * DAY)).limit(400).get()).docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((x) => x.privacy === 'public' && !x.hidden).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 10);
    const owners = await getUsers([...new Set(week.map((x) => x.ownerId))]);
    const top = await Promise.all(week.map(async (x) => ({ ...(await videoCard(x, owners.get(x.ownerId))), views: x.views || 0, likes: x.likes || 0 })));
    return { days, totals: { users: totalUsers, videos: totalVideos, publicVideos: publicVideosN, openReports }, top };
  });

  // B. People: search by username or name; one page per person with everything an admin needs
  on('GET', '/api/admin/people', async (r, c) => {
    requireAdmin(c);
    const q = String(r.query.q || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40);
    let list = [];
    if (!q) list = (await users.orderBy('createdAt', 'desc').limit(30).get()).docs;
    else {
      const [a, b] = await Promise.all([
        users.where('usernameLower', '>=', q).where('usernameLower', '<', `${q}`).limit(20).get(),
        users.where('displayLower', '>=', q).where('displayLower', '<', `${q}`).limit(20).get().catch(() => ({ docs: [] })),
      ]);
      const seen = new Map(); for (const d of [...a.docs, ...b.docs]) seen.set(d.id, d); list = [...seen.values()];
    }
    return { items: list.map((d) => ({ ...serializeUser({ id: d.id, ...d.data() }), createdAt: d.data().createdAt || null, suspended: !!d.data().suspended, strikes: d.data().guidelineStrikes || 0, isAdmin: d.data().role === 'admin' })) };
  });
  on('GET', '/api/admin/people/:id', async (r, c) => {
    requireAdmin(c);
    const id = cleanId(r.params.id);
    const s = await users.doc(id).get();
    if (!s.exists) throw notFound('Account not found');
    const u = { id, ...s.data() };
    const [posts, reports, copyright] = await Promise.all([
      videos.where('ownerId', '==', id).limit(100).get(),
      db.collection('reports').where('targetUserId', '==', id).limit(100).get().catch(() => ({ docs: [] })),
      db.collection('moderationLog').where('targetId', '==', id).limit(50).get().catch(() => ({ docs: [] })),
    ]);
    const items = posts.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const reasons = {};
    for (const d of reports.docs) reasons[d.data().reason] = (reasons[d.data().reason] || 0) + 1;
    return {
      user: { ...serializeUser(u), createdAt: u.createdAt || null, suspended: !!u.suspended, suspendedReason: u.suspendedReason || '', strikes: u.guidelineStrikes || 0, copyrightStrikes: u.copyrightStrikes || 0, verified: !!u.verified, isAdmin: u.role === 'admin', followers: u.followers || 0, following: u.following || 0, hasAvatar: !!u.avatarId },
      posts: await Promise.all(items.map(async (x) => ({ ...(await videoCard(x, u)), views: x.views || 0, likes: x.likes || 0 }))),
      reports: { total: reports.size, reasons, open: reports.docs.filter((d) => d.data().status === 'open').length },
      history: copyright.docs.map((d) => ({ action: d.data().action, note: d.data().note, createdAt: d.data().createdAt, admin: d.data().adminUsername })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    };
  });
  on('POST', '/api/admin/people/:id/verified', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    const on1 = r.body?.verified === true;
    const u = (await users.doc(id).get()).data();
    await users.doc(id).update({ verified: on1, suspended: !!u?.suspended });
    forget(id);
    await moderate(me, on1 ? 'verify_user' : 'unverify_user', 'user', id, '', null);
    return { ok: true, verified: on1 };
  });
  on('POST', '/api/admin/people/:id/clear-strikes', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    const u = (await users.doc(id).get()).data();
    await users.doc(id).update({ guidelineStrikes: 0, suspended: !!u?.suspended, verified: !!u?.verified });
    forget(id);
    await moderate(me, 'clear_strikes', 'user', id, String(r.body?.note || ''), null);
    return { ok: true };
  });
  on('POST', '/api/admin/people/:id/reset-photo', async (r, c) => {
    const me = requireAdmin(c);
    const id = cleanId(r.params.id);
    await users.doc(id).update({ avatarId: null });
    forget(id);
    await moderate(me, 'reset_avatar', 'user', id, '', null);
    return { ok: true };
  });

  // C. Posts: search by words, #hashtag or @person, filter, and act on many at once
  on('GET', '/api/admin/posts', async (r, c) => {
    requireAdmin(c);
    const q = String(r.query.q || '').trim().toLowerCase().slice(0, 60);
    const filter = ['all', 'public', 'hidden', 'reported', 'unsure'].includes(r.query.filter) ? r.query.filter : 'all';
    let docs;
    // posts with a report still open (any reason)
    const reportedIds = filter === 'reported'
      ? [...new Set((await db.collection('reports').where('status', '==', 'open').limit(500).get()).docs.map((d) => d.data()).filter((x) => x.targetType === 'video').map((x) => x.targetId))]
      : null;
    if (filter === 'unsure') {
      const ids = [...new Set((await db.collection('blockedUploads').where('kind', '==', 'check').limit(300).get()).docs.map((d) => d.data().videoId).filter(Boolean))];
      docs = ids.length ? (await db.getAll(...ids.slice(0, 150).map((id) => videos.doc(id)))).filter((d) => d.exists) : [];
    } else if (q.startsWith('@')) {
      const u = await userByName(q.slice(1));
      docs = u ? (await videos.where('ownerId', '==', u.id).limit(150).get()).docs : [];
    } else if (q.startsWith('#')) docs = (await videos.where('hashtags', 'array-contains', q.slice(1)).limit(150).get()).docs;
    else if (q) docs = (await videos.where('keywords', 'array-contains', q.split(/\s+/)[0]).limit(150).get()).docs;
    else if (filter === 'hidden') docs = (await videos.where('hidden', '==', true).limit(150).get()).docs;
    else if (filter === 'reported') {
      const ids = reportedIds.slice(0, 150);
      docs = ids.length ? (await db.getAll(...ids.map((id) => videos.doc(id)))).filter((d) => d.exists) : [];
    }
    else docs = (await videos.orderBy('createdAt', 'desc').limit(100).get()).docs;
    let list = docs.map((d) => ({ id: d.id, ...d.data() }));
    if (filter === 'public') list = list.filter((x) => x.privacy === 'public' && !x.hidden);
    if (filter === 'hidden') list = list.filter((x) => x.hidden);
    if (reportedIds) list = list.filter((x) => reportedIds.includes(x.id));
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const owners = await getUsers([...new Set(list.map((x) => x.ownerId))]);
    return { items: await Promise.all(list.slice(0, 120).map(async (x) => ({ ...(await videoCard(x, owners.get(x.ownerId))), views: x.views || 0, likes: x.likes || 0 }))) };
  });

  // D. Posts the phone check was unsure about: look, then OK (off the list) or Remove + strike
  on('GET', '/api/admin/unsure', async (r, c) => {
    requireAdmin(c);
    const docs = (await db.collection('blockedUploads').where('kind', '==', 'check').limit(200).get()).docs;
    const ids = [...new Set(docs.map((d) => d.data().videoId).filter(Boolean))];
    const vids = ids.length ? (await db.getAll(...ids.map((id) => videos.doc(id)))).filter((d) => d.exists).map((d) => ({ id: d.id, ...d.data() })) : [];
    const owners = await getUsers([...new Set(vids.map((x) => x.ownerId))]);
    const items = [];
    for (const x of vids) {
      const entries = docs.filter((d) => d.data().videoId === x.id);
      items.push({ ...(await videoCard(x, owners.get(x.ownerId))), checkIds: entries.map((d) => d.id), checkedAt: Math.max(...entries.map((d) => d.data().createdAt || 0)) });
    }
    items.sort((a, b) => b.checkedAt - a.checkedAt);
    return { items };
  });
  on('POST', '/api/admin/unsure/:vid/ok', async (r, c) => {
    const me = requireAdmin(c);
    const vid = cleanId(r.params.vid);
    const docs = (await db.collection('blockedUploads').where('kind', '==', 'check').where('videoId', '==', vid).limit(50).get()).docs;
    const b = db.batch(); for (const d of docs) b.delete(d.ref); await b.commit();
    // after "Remove + strike" the strike is already in the log; only a plain OK is logged here
    if (r.body?.removed !== true) await moderate(me, 'check_ok', 'video', vid, 'Phone check was unsure: looked, OK', null);
    return { ok: true };
  });

  // E. Announcements: one message to everyone, in their Notifications
  on('GET', '/api/admin/announcements', async (r, c) => {
    requireAdmin(c);
    const s = await db.collection('announcements').orderBy('createdAt', 'desc').limit(30).get();
    return { items: s.docs.map((d) => ({ id: d.id, ...d.data() })) };
  });
  on('POST', '/api/admin/announce', async (r, c) => {
    const me = requireAdmin(c);
    const text = String(r.body?.text || '').trim().slice(0, 500);
    if (text.length < 3) throw bad('Write the message.');
    const progress = typeof r.body?.onProgress === 'function' ? r.body.onProgress : () => {};
    const ref = db.collection('announcements').doc();
    const ab = db.batch();
    ab.set(ref, { text, adminId: me.id, adminUsername: me.username, createdAt: FV.serverTimestamp(), sent: 0 });
    stamp(ab, me.id, 'lastAnnounce');
    try { await ab.commit(); } catch (e) { if (isDenied(e)) throw new HttpError(429, 'One announcement a minute. Wait a moment and send again.'); throw e; }
    let sent = 0; let last = null; let total = await count(users);
    for (;;) {
      let q = users.orderBy('createdAt').limit(400);
      if (last) q = q.startAfter(last);
      const page = await q.get();
      if (!page.docs.length) break;
      // people who turned these off are skipped; someone who blocked this admin is refused by the rules, so a
      // refused group is sent again one by one and only those few are left out
      const to = page.docs.filter((d) => d.id !== me.id && !d.data().suspended && !(d.data().notifOff || []).includes('announce')).map((d) => d.id);
      const note = { actorId: me.id, type: 'announce', announceId: ref.id, videoId: null, commentId: null, read: false, createdAt: FV.serverTimestamp() };
      const b = db.batch();
      for (const id of to) b.set(db.doc(`users/${id}/notifications/announce_${ref.id}`), note);
      try { if (to.length) await b.commit(); sent += to.length; } catch (e) {
        if (!isDenied(e)) throw e;
        const res = await Promise.allSettled(to.map((id) => db.doc(`users/${id}/notifications/announce_${ref.id}`).set(note)));
        sent += res.filter((x) => x.status === 'fulfilled').length;
      }
      progress(Math.min(1, sent / Math.max(1, total)));
      last = page.docs[page.docs.length - 1];
      if (page.docs.length < 400) break;
    }
    await ref.update({ sent });
    await moderate(me, 'announce', 'announcement', ref.id, text.slice(0, 120), null);
    return { ok: true, sent };
  });

  // F. Safety and copyright numbers
  on('GET', '/api/admin/safety-stats', async (r, c) => {
    requireAdmin(c);
    const since = ts(Date.now() - 30 * DAY);
    const [recent, log, open, actioned, dismissed, counters] = await Promise.all([
      db.collection('reports').where('createdAt', '>=', since).limit(2000).get(),
      db.collection('moderationLog').where('createdAt', '>=', since).limit(2000).get(),
      count(db.collection('reports').where('status', '==', 'open')),
      count(db.collection('reports').where('status', '==', 'actioned')),
      count(db.collection('reports').where('status', '==', 'dismissed')),
      count(db.collection('counterNotices')).catch(() => 0),
    ]);
    const byReason = {}; const byUser = new Map();
    for (const d of recent.docs) { const x = d.data(); byReason[x.reason] = (byReason[x.reason] || 0) + 1; if (x.targetUserId) byUser.set(x.targetUserId, (byUser.get(x.targetUserId) || 0) + 1); }
    const actions = {};
    for (const d of log.docs) actions[d.data().action] = (actions[d.data().action] || 0) + 1;
    const topIds = [...byUser.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    const people = await getUsers(topIds.map(([id]) => id));
    return {
      reports30: recent.size, byReason, reports: { open, actioned, dismissed }, actions30: actions, counterNotices: counters,
      topReported: topIds.map(([id, n]) => ({ id, reports: n, username: people.get(id)?.username || '?', suspended: !!people.get(id)?.suspended, strikes: people.get(id)?.guidelineStrikes || 0 })),
    };
  });

  on('GET', '/api/admin/log', async (r, c) => {
    requireAdmin(c);
    const s = await db.collection('moderationLog').orderBy('createdAt', 'desc').limit(200).get();
    return { items: s.docs.map((d) => ({ id: d.id, action: d.data().action, targetType: d.data().targetType, targetId: d.data().targetId, note: d.data().note, createdAt: d.data().createdAt, admin: d.data().adminUsername })) };
  });

  // ======================================================================= dispatch
  return async function handle(method, url, body) {
    const u = new URL(url, 'http://local');
    for (const rt of routes) {
      if (rt.method !== method) continue;
      const m = u.pathname.match(rt.re);
      if (!m) continue;
      const params = Object.fromEntries(rt.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const c = await ctx();
      try {
        const out = await rt.fn({ params, query: Object.fromEntries(u.searchParams), body }, c);
        return out;
      } catch (e) {
        if (e instanceof HttpError) throw e;
        if (isDenied(e)) throw new HttpError(403, "You don't have permission to do that.");
        if (e?.code === 'failed-precondition') { console.error(e); throw new HttpError(503, 'This list is still being prepared. Try again in a few minutes.'); }
        throw e;
      }
    }
    throw notFound('Unknown API route');
  };
}
