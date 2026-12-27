// Local stand-in for Firebase (Spark) + Cloudinary, so the whole site can run and be browser-tested
// without any cloud account:
//  - the static site from public/ with the same security headers as firebase.json (CSP included),
//  - a fake Firebase browser SDK (tools/fake-firebase-client.js) whose every Firestore read, query
//    and write is checked here by the real firestore.rules (tools/rules-engine.js),
//  - a fake Cloudinary upload API + delivery URLs (covers and MP3s made with ffmpeg),
//    applying the same limits the unsigned upload preset is set up with (SETUP.md).
// Nothing here is deployed. Run: npm run dev   (then open http://127.0.0.1:5050)
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Backend } from './secure-db.js';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PRESET = { name: (fs.readFileSync(path.join(ROOT, 'public/js/config.js'), 'utf8').match(/uploadPreset:\s*'([^']+)'/) || [])[1] || 'vemy_unsigned', folder: 'vemy/', videoFormats: ['mp4', 'webm', 'mov', 'mp3', 'm4a', 'aac', 'wav', 'ogg'], imageFormats: ['jpg', 'png', 'webp'], maxBytes: 100 * 1024 * 1024, maxSeconds: 180 };

export async function startDevServer({ port = 0, autoVerify = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vemy-spark-'));
  const backend = new Backend({ rulesText: fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8'), indexesFile: path.join(ROOT, 'firestore.indexes.json') });

  // ---------------- fake Auth ----------------
  const users = new Map(); // uid -> { email, password, emailVerified, provider }
  const tokens = new Map(); // token -> uid
  const outbox = []; // emails "sent" (verification / reset)
  const session = (uid) => {
    const u = users.get(uid);
    const token = crypto.randomBytes(18).toString('hex');
    tokens.set(token, uid);
    return { uid, email: u.email, emailVerified: u.emailVerified, token, authTime: Date.now(), displayName: u.displayName || null };
  };
  const who = (req) => {
    const uid = tokens.get(String(req.get('Authorization') || '').replace(/^Bearer /, ''));
    const u = uid && users.get(uid);
    return u ? { uid, token: { email: u.email, email_verified: u.emailVerified, firebase: { sign_in_provider: u.provider } } } : null;
  };
  // Firebase uids are 28 letters/digits (never '_', which the rules use as a separator in ids).
  const newUid = () => Array.from(crypto.randomBytes(28), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');
  const byEmail = (email) => [...users].find(([, u]) => u.email === String(email).toLowerCase())?.[0];

  const app = express();
  const hosting = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8')).hosting;
  const global = hosting.headers.find((h) => h.source === '**').headers;
  // Same headers as Firebase Hosting, minus upgrade-insecure-requests (the dev server is plain http).
  app.use((_req, res, next) => {
    for (const h of global) res.set(h.key, h.key === 'Content-Security-Policy' ? h.value.replace(/;\s*upgrade-insecure-requests/, '') : h.value);
    next();
  });
  app.get('/__/firebase/init.json', (_req, res) => res.json({ projectId: 'demo-vemy', apiKey: 'fake', authDomain: '127.0.0.1', appId: '1:1:web:1' }));
  app.get('/vendor/firebase.js', (_req, res) => res.type('text/javascript').sendFile(path.join(HERE, 'fake-firebase-client.js')));
  app.get('/js/config.js', (_req, res) => {
    const src = fs.readFileSync(path.join(ROOT, 'public/js/config.js'), 'utf8')
      .replace(/cloudName:\s*'[^']*'/, "cloudName: 'demo', apiBase: '/__cloudinary', deliveryBase: '/__res'");
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(src);
  });

  const fake = express.Router();
  fake.use(express.json({ limit: '16mb' }));
  fake.post('/auth/signup', (req, res) => {
    const email = String(req.body.email || '').toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ code: 'auth/invalid-email' });
    if (byEmail(email)) return res.status(400).json({ code: 'auth/email-already-in-use' });
    if (String(req.body.password || '').length < 6) return res.status(400).json({ code: 'auth/weak-password' });
    const uid = newUid();
    users.set(uid, { email, password: req.body.password, emailVerified: autoVerify, provider: 'password' });
    res.json(session(uid));
  });
  fake.post('/auth/login', (req, res) => {
    const uid = byEmail(req.body.email);
    if (!uid || users.get(uid).password !== req.body.password) return res.status(400).json({ code: 'auth/invalid-credential' });
    res.json(session(uid));
  });
  fake.post('/auth/provider', (req, res) => {
    const email = String(req.body.email || `user${crypto.randomInt(1e6)}@gmail.example`).toLowerCase();
    let uid = byEmail(email);
    if (!uid) { uid = newUid(); users.set(uid, { email, password: null, emailVerified: true, provider: 'google.com', displayName: req.body.displayName || 'Google User' }); }
    res.json(session(uid));
  });
  fake.post('/auth/state', (req, res) => { const a = who(req); if (!a) return res.status(401).json({ code: 'auth/user-token-expired' }); res.json({ emailVerified: users.get(a.uid).emailVerified }); });
  fake.post('/auth/send-verification', (req, res) => {
    const a = who(req);
    if (!a) return res.status(401).json({ code: 'auth/user-token-expired' });
    outbox.push({ type: 'verify', email: a.token.email, at: Date.now() });
    if (autoVerify) users.get(a.uid).emailVerified = true;
    res.json({ ok: true });
  });
  fake.post('/auth/reset', (req, res) => { outbox.push({ type: 'reset', email: String(req.body.email || '').toLowerCase(), at: Date.now() }); res.json({ ok: true }); });
  fake.post('/auth/delete', (req, res) => {
    const a = who(req);
    if (a) { users.delete(a.uid); for (const [t, u] of tokens) if (u === a.uid) tokens.delete(t); }
    res.json({ ok: true });
  });

  // ---------------- fake Firestore (rules enforced) ----------------
  const fsErr = (res, e) => {
    if (e.code === 'permission-denied') { if (process.env.LOG_DENIES) console.log('DENIED', e.message); return res.status(403).json({ code: 'permission-denied', message: e.message }); }
    if (e.code === 'failed-precondition') return res.status(400).json({ code: 'failed-precondition', message: e.message });
    console.error(e);
    return res.status(500).json({ code: 'internal', message: e.message });
  };
  const decode = (db, v) => {
    if (Array.isArray(v)) return v.map((x) => decode(db, x));
    if (v && typeof v === 'object') {
      if (v.__fv === 'inc') return db.FV.increment(v.v);
      if (v.__fv === 'now') return db.FV.serverTimestamp();
      if (v.__fv === 'del') return db.FV.deleteField();
      if (v.__fv === 'union') return db.FV.arrayUnion(...decode(db, v.v));
      if ('__ts' in v || '__bytes' in v) return v;
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(db, x)]));
    }
    return v;
  };
  const buildQuery = (db, b) => {
    let q = b.group ? db.collectionGroup(b.group) : db.collection(b.path);
    for (const [f, op, v] of b.wheres || []) q = q.where(f, op, v);
    for (const [f, d] of b.orders || []) q = q.orderBy(f, d);
    if (b.after) q = q.startAfter(...b.after);
    if (b.lim) q = q.limit(b.lim);
    if (b.last) q = q.limitToLast(b.last);
    return q;
  };
  const rawOf = (p) => { const d = backend.store.docs.get(p); return d === undefined ? null : structuredClone(d); };
  fake.post('/fs/get', async (req, res) => {
    try { const s = await backend.as(who(req)).doc(req.body.path).get(); res.json({ data: s.exists ? rawOf(req.body.path) : null }); } catch (e) { fsErr(res, e); }
  });
  fake.post('/fs/query', async (req, res) => {
    try { const s = await buildQuery(backend.as(who(req)), req.body).get(); res.json({ docs: s.docs.map((d) => ({ path: d.ref.path, data: rawOf(d.ref.path) })) }); } catch (e) { fsErr(res, e); }
  });
  fake.post('/fs/count', async (req, res) => {
    try { const s = await buildQuery(backend.as(who(req)), req.body).count().get(); res.json({ count: s.data().count }); } catch (e) { fsErr(res, e); }
  });
  fake.post('/fs/commit', async (req, res) => {
    const db = backend.as(who(req));
    const b = db.batch();
    for (const op of req.body.ops || []) {
      const ref = db.doc(op.path);
      if (op.kind === 'set') b.set(ref, decode(db, op.data), op.opts); else if (op.kind === 'update') b.update(ref, decode(db, op.data)); else b.delete(ref);
    }
    try { await b.commit(); res.json({ ok: true }); } catch (e) { fsErr(res, e); }
  });
  app.use('/__fake', fake);

  // ---------------- fake Cloudinary ----------------
  const mediaDir = path.join(tmp, 'cloudinary');
  const assets = new Map(); // `${type}/${publicId}` -> { file, format, mime, deleteToken, at }
  const upload = multer({ storage: multer.diskStorage({ destination: (_r, _f, cb) => { fs.mkdirSync(path.join(tmp, 'in'), { recursive: true }); cb(null, path.join(tmp, 'in')); } }), limits: { fileSize: PRESET.maxBytes + 1, files: 1 } });
  const cerr = (res, status, message) => res.status(status).json({ error: { message } });
  const probe = async (file) => {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file]);
    const j = JSON.parse(stdout);
    const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
    let duration = Number(j.format?.duration) || 0;
    if (!duration) {
      // Browser recordings (MediaRecorder WebM) carry no duration in the header: decode to measure it.
      const r = await run('ffmpeg', ['-v', 'info', '-i', file, '-f', 'null', '-'], { maxBuffer: 1 << 24 }).catch((e) => e);
      const t = [...String(r.stderr || '').matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
      if (t) duration = Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]);
    }
    return { duration, width: v.width || 0, height: v.height || 0, audio: (j.streams || []).some((s) => s.codec_type === 'audio') };
  };
  app.post('/__cloudinary/v1_1/:cloud/:type/upload', (req, res) => {
    upload.single('file')(req, res, async (err) => {
      if (err) return cerr(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'File size too large. Maximum is 104857600.' : err.message);
      let f = req.file;
      try {
        const { type } = req.params;
        if (req.body.upload_preset !== PRESET.name) return cerr(res, 400, 'Upload preset not found');
        // like the real service: unsigned uploads may only send these parameters
        const UNSIGNED_OK = ['upload_preset', 'callback', 'public_id', 'folder', 'asset_folder', 'tags', 'context', 'metadata', 'face_coordinates',
          'custom_coordinates', 'source', 'filename_override', 'manifest_transformation', 'manifest_json', 'template', 'template_vars', 'regions', 'public_id_prefix'];
        const extra = Object.keys(req.body).filter((k) => !UNSIGNED_OK.includes(k) && k !== 'file');
        if (extra.length) return cerr(res, 400, `${extra[0].replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())} parameter is not allowed when using unsigned upload. Only ${UNSIGNED_OK.join(',')} upload parameters are allowed.`);
        if (!f && /^https?:\/\//.test(String(req.body.file || ''))) {
          // like Cloudinary: an upload from a link fetches the file from that address
          const rr = await fetch(req.body.file).catch(() => null);
          if (!rr?.ok) return cerr(res, 400, 'Resource not found - ' + req.body.file);
          const tmpf = path.join(tmp, `remote-${crypto.randomBytes(6).toString('hex')}`);
          fs.writeFileSync(tmpf, Buffer.from(await rr.arrayBuffer()));
          f = { path: tmpf, mimetype: rr.headers.get('content-type') || 'application/octet-stream', size: fs.statSync(tmpf).size };
          delete req.body.file;
        }
        if (!f) return cerr(res, 400, 'Missing required parameter - file');
        const publicId = String(req.body.public_id || '');
        if (!publicId.startsWith(PRESET.folder) || !/^[A-Za-z0-9_\-/]{1,200}$/.test(publicId) || publicId.includes('..')) return cerr(res, 400, 'Invalid public_id');
        const ext = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg' }[String(f.mimetype).split(';')[0]];
        const allowed = type === 'video' ? PRESET.videoFormats : PRESET.imageFormats;
        if (!ext || !allowed.includes(ext)) return cerr(res, 400, `File format not allowed`);
        if (assets.has(`${type}/${publicId}`)) return cerr(res, 400, 'Resource already exists'); // preset: overwrite off
        const info = type === 'video' ? await probe(f.path).catch(() => null) : { duration: 0, width: 0, height: 0 };
        if (!info || (type === 'video' && !info.duration)) return cerr(res, 400, 'Invalid video file');
        if (type === 'video' && info.duration > PRESET.maxSeconds + 0.5) return cerr(res, 400, `Video is too long (maximum ${PRESET.maxSeconds} seconds)`);
        const dest = path.join(mediaDir, type, `${publicId}.${ext}`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(f.path, dest);
        const deleteToken = crypto.randomBytes(16).toString('hex');
        assets.set(`${type}/${publicId}`, { file: dest, format: ext, mime: f.mimetype, deleteToken, at: Date.now(), audio: info.audio });
        res.json({ public_id: publicId, resource_type: type, format: ext, bytes: f.size, duration: info.duration || undefined, width: info.width, height: info.height, delete_token: deleteToken, secure_url: `/__res/demo/${type}/upload/${publicId}.${ext}`, tags: String(req.body.tags || '').split(',') });
      } catch (e) { console.error(e); cerr(res, 500, 'Upload failed'); } finally { if (f && fs.existsSync(f.path)) fs.rmSync(f.path, { force: true }); }
    });
  });
  app.post('/__cloudinary/v1_1/:cloud/delete_by_token', multer().none(), (req, res) => {
    for (const [k, a] of assets) {
      if (a.deleteToken === req.body.token) {
        if (Date.now() - a.at > 10 * 60_000) return cerr(res, 400, 'Stale delete token');
        assets.delete(k); fs.rmSync(a.file, { force: true }); return res.json({ result: 'ok' });
      }
    }
    cerr(res, 400, 'Invalid token');
  });
  // Delivery: /__res/<cloud>/<video|image>/upload/[transformations/]<public_id>.<ext>
  const derived = new Map();
  const sim = { failSmallCopy: false };
  app.get(/^\/__res\/[^/]+\/(video|image)\/upload\/(.+)\.([a-z0-9]+)$/, async (req, res) => {
    const [type, rest, ext] = [req.params[0], decodeURIComponent(req.params[1]), req.params[2]];
    const i = rest.indexOf('vemy/');
    if (i < 0) return res.sendStatus(404);
    const tr = rest.slice(0, i).replace(/\/$/, '');
    // tests can make the phone-sized copy "still processing", like Cloudinary's 423 for a new long video
    if (sim.failSmallCopy && type === 'video' && tr.includes('w_720')) return res.status(423).send('Processing');
    const a = assets.get(`${type}/${rest.slice(i)}`);
    if (!a) return res.sendStatus(404);
    try {
      if (type === 'video' && (ext === 'jpg' || ext === 'mp3')) {
        const key = `${a.file}|${tr}|${ext}`;
        if (!derived.has(key)) {
          const out = path.join(tmp, 'derived', `${crypto.createHash('sha1').update(key).digest('hex')}.${ext}`);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          const so = Number((tr.match(/so_([\d.]+)/) || [])[1] || 0);
          derived.set(key, (ext === 'jpg'
            ? run('ffmpeg', ['-v', 'error', '-y', '-ss', String(so), '-i', a.file, '-frames:v', '1', '-vf', 'scale=480:-2', out])
              .catch(() => run('ffmpeg', ['-v', 'error', '-y', '-i', a.file, '-frames:v', '1', '-vf', 'scale=480:-2', out]))
            : run('ffmpeg', ['-v', 'error', '-y', '-i', a.file, '-vn', '-c:a', 'libmp3lame', '-b:a', '96k', out])).then(() => out));
        }
        const out = await derived.get(key);
        return res.type(ext === 'jpg' ? 'image/jpeg' : 'audio/mpeg').sendFile(out);
      }
      // Videos and images: the original bytes (the real service would transcode/resize).
      res.type(a.mime).sendFile(a.file);
    } catch { res.sendStatus(404); }
  });

  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  // Browser tests skip the on-phone nudity check (a 5 MB model) unless a test turns it back on;
  // test/e2e-media.js runs the real model in its own step.
  // files the tests offer "on the web" (for uploads from a link)
  app.get('/__test/file/:name', (req, res) => { const f = path.join(tmp, 'testfiles', path.basename(req.params.name)); if (!fs.existsSync(f)) return res.sendStatus(404); res.type(path.extname(f)).sendFile(f); });
  app.get('/__test/safety-pass.js', (_req, res) => res.type('js').send('globalThis.__vemySafetyTest = globalThis.__vemySafetyTest || "pass";'));
  app.get('*', (_req, res) => res.type('html').send(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace('<head>', '<head><script src="/__test/safety-pass.js"></script>')));

  const server = await new Promise((r) => { const s = app.listen(port, '127.0.0.1', () => r(s)); });
  return {
    base: `http://127.0.0.1:${server.address().port}`, backend, users, outbox, assets, tmp, sim,
    verify(email) { const uid = byEmail(email); if (uid) users.get(uid).emailVerified = true; return !!uid; },
    makeAdmin(username) { const u = backend.store.docs.get(`usernames/${username.toLowerCase()}`); if (!u) return false; backend.store.docs.get(`users/${u.uid}`).role = 'admin'; return true; },
    close() { server.closeAllConnections?.(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await startDevServer({ port: Number(process.env.PORT) || 5050, autoVerify: process.env.VERIFY !== 'manual' });
  console.log(`Vemy (local Firebase Spark + Cloudinary stand-in) at ${s.base}`);
}
