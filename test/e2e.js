// Browser end-to-end test of the free-plan build (Firebase Spark + Cloudinary), against the local
// stand-in (tools/dev-server.js), where every Firestore call from the page is checked by the real
// firestore.rules. Usage: CHROME_PATH=/path/to/chrome node test/e2e.js
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startDevServer } from '../tools/dev-server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = path.join(HERE, 'artifacts');
fs.mkdirSync(ART, { recursive: true });
const ffmpeg = (args, out) => {
  if (fs.existsSync(out)) return out;
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', ...args, out]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return out;
};
// WebM fixtures (VP8/Opus plays in every Chromium build).
const fixture = ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=duration=6:size=540x960:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6',
  '-c:v', 'libvpx', '-b:v', '800k', '-c:a', 'libopus', '-shortest'], path.join(ART, 'fixture.webm'));
const tooLong = ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:size=64x112:rate=5:duration=190', '-c:v', 'libvpx', '-b:v', '20k'], path.join(ART, 'too-long.webm'));
const avatarPng = ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=256x256', '-frames:v', '1'], path.join(ART, 'avatar.png'));

const srv = await startDevServer({ autoVerify: false });
const BASE = srv.base;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const problems = [];
const results = [];
const pages = [];
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error('timed out waiting for condition'); };
function watch(page, label, expected = null) {
  page.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  // Expected refusals (rules saying no, a taken username) show up as 4xx resource errors; anything else is a problem.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && !(expected && expected.test(m.text()))) problems.push(`[${label}] console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 500) problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`); });
}
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (err) {
    results.push({ name, ok: false, error: err.message.split('\n')[0] });
    console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 6).join('\n       ')}`);
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(ART, `FAILED-${results.length}-${i}.png`) }).catch(() => {});
  }
}
async function person() {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage();
  pages.push(p);
  return p;
}
const shot = (p, n) => p.screenshot({ path: path.join(ART, `${n}.png`) });
const doc = (p) => { const d = srv.backend.store.docs.get(p); return d && structuredClone(d); };
/** Run raw Firebase SDK calls in the page, as an attacker with dev tools open would (devtools code is not subject to CSP). */
const attempt = (page, fn, args = {}) => page.evaluate(`(async () => {
  const F = await import('/vendor/firebase.js');
  const db = F.getFirestore();
  try { await (${fn.toString()})(F, db, ${JSON.stringify(args)}); return 'allowed'; } catch (e) { return e.code || e.message; }
})()`);

let code = 0;
try {
  const a = await person();
  watch(a, 'ana');
  let anaUid;

  await step('sign up with email: account, username, verification email sent, banner shown', async () => {
    await a.goto(`${BASE}/login?mode=register`);
    await a.fill('.auth-form input[name=email]', 'ana@example.test');
    await a.fill('.auth-form input[name=password]', 'rahsia123');
    await a.fill('.auth-form input[name=username]', 'ana.cooks');
    await a.fill('.auth-form input[name=displayName]', 'Ana Cooks');
    await a.click('.auth-form button[type=submit]');
    await a.waitForSelector('.me-card >> text=Ana Cooks');
    await a.waitForSelector('.verify-banner:not([hidden])');
    assert.ok(srv.outbox.some((m) => m.type === 'verify' && m.email === 'ana@example.test'), 'verification email sent');
    anaUid = doc('usernames/ana.cooks').uid;
    const u = doc(`users/${anaUid}`);
    assert.equal(u.role, 'user');
    assert.equal(u.followers, 0);
    await shot(a, '01-signed-up-unverified');
  });

  await step('unverified account cannot post (UI message, and the rules refuse a direct write)', async () => {
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', fixture);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForSelector('.form-error >> text=Verify your email');
    assert.equal(srv.assets.size, 0, 'nothing uploaded to Cloudinary');
    const r = await attempt(a, (F, db, x) => F.setDoc(F.doc(db, 'videos', 'x1'), { ownerId: x.anaUid }), { anaUid });
    assert.equal(r, 'permission-denied');
  });

  await step('"I\'ve verified" after clicking the link hides the banner', async () => {
    srv.verify('ana@example.test');
    await a.click('.verify-banner .vb-done');
    await a.waitForSelector('.verify-banner', { state: 'hidden' });
  });

  await step('a taken username keeps the form open and the half-made login is removed', async () => {
    const t = await person();
    watch(t, 'taken');
    await t.goto(`${BASE}/login?mode=register`);
    await t.fill('.auth-form input[name=email]', 'other@example.test');
    await t.fill('.auth-form input[name=password]', 'rahsia123');
    await t.fill('.auth-form input[name=username]', 'ANA.cooks');
    await t.click('.auth-form button[type=submit]');
    await t.waitForSelector('.auth-form .form-error >> text=taken');
    assert.ok(![...srv.users.values()].some((u) => u.email === 'other@example.test'), 'login removed');
    await t.fill('.auth-form input[name=username]', 'other.one');
    await t.click('.auth-form button[type=submit]');
    await t.waitForSelector('.me-card');
    await t.context().close();
  });

  await step('videos over 3 minutes are refused before upload', async () => {
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', tooLong);
    await a.waitForSelector('.form-error >> text=3 minutes');
    assert.equal(srv.assets.size, 0);
  });

  let videoId;
  await step('upload goes straight to Cloudinary (own folder), the post is saved in Firestore and plays', async () => {
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', fixture);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.fill('textarea[name=caption]', 'Nasi lemak pagi #sarapan #malaysia');
    const opts = await a.$$eval('select[name=privacy] option', (o) => o.map((x) => x.value));
    assert.deepEqual(opts, ['public', 'followers', 'circle', 'private']);
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    videoId = a.url().split('/').pop();
    await a.waitForFunction(() => { const v = document.querySelector('.vcard video'); return v && v.currentTime > 0.3; }, null, { timeout: 15000 });
    const v = doc(`videos/${videoId}`);
    assert.match(v.publicId, new RegExp(`^vemy/videos/${anaUid}/`));
    assert.equal(v.format, 'webm');
    assert.ok(v.duration > 5 && v.duration < 7);
    assert.deepEqual(v.hashtags.sort(), ['malaysia', 'sarapan']);
    assert.ok(doc(`hashtags/sarapan`));
    // straight after posting it plays the uploaded file; once the phone-sized MP4 is made, viewers get that
    assert.match(await a.$eval('.vcard video', (x) => x.currentSrc), new RegExp(`/__res/demo/video/upload/${v.publicId}\\.webm$`), 'the uploaded file first');
    for (let i = 0; i < 40 && doc(`videos/${videoId}`).small !== true; i++) await a.waitForTimeout(250);
    await a.reload();
    await a.waitForFunction(() => { const x = document.querySelector('.vcard video'); return x && x.currentTime > 0.3; }, null, { timeout: 15000 });
    const src = await a.$eval('.vcard video', (x) => x.currentSrc);
    assert.match(src, /\/__res\/demo\/video\/upload\/w_720,h_1280,c_limit,f_mp4,vc_h264,q_auto\/vemy\/videos\//, 'delivered as a phone-sized MP4 by Cloudinary');
    const cover = await fetch(`${BASE}/__res/demo/video/upload/so_0.0,w_480,c_limit,q_auto/${v.publicId}.jpg`);
    assert.equal(cover.headers.get('content-type'), 'image/jpeg');
    await shot(a, '02-posted');
  });

  await step('posting again within 30 s is refused (rate limit in the rules)', async () => {
    const r = await attempt(a, (F, db, x) => {
      const w = F.writeBatch(db);
      w.set(F.doc(db, 'videos', 'spam1'), { ownerId: x.anaUid, caption: 'spam', publicId: `vemy/videos/${x.anaUid}/spamclip01`, format: 'mp4', duration: 5 });
      return w.commit();
    }, { anaUid });
    assert.equal(r, 'permission-denied');
  });

  const b = await person();
  watch(b, 'ben');
  let benUid;
  await step('"Continue with Google" (verified automatically), then choose a username', async () => {
    await b.addInitScript(() => { window.__fakeProvider = { email: 'ben@gmail.example', displayName: 'Ben Lee' }; });
    await b.goto(`${BASE}/login`);
    await b.click('.auth-providers-inline .auth-provider[data-provider=google]');
    await b.waitForSelector('.auth-profile input[name=username]');
    await b.fill('.auth-profile input[name=username]', 'ben.lee');
    await b.click('.auth-profile button[type=submit]');
    await b.waitForSelector('.me-card >> text=Ben Lee');
    assert.ok(await b.locator('.verify-banner').isHidden());
    benUid = doc('usernames/ben.lee').uid;
  });

  await step('iPhone Home Screen app: Google sign-in goes by redirect and comes back signed in to the same page', async () => {
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const p = await m.newPage();
    await p.addInitScript(() => {
      window.__fakeProvider = { email: 'cik.siti@gmail.example', displayName: 'Siti' };
      Object.defineProperty(navigator, 'standalone', { get: () => true });
    });
    await p.goto(`${BASE}/login?next=/circles`);
    await p.click('.auth-providers-inline .auth-provider[data-provider=google]');
    const name = p.locator('.auth-profile input[name=username]:visible').first();
    await name.waitFor({ timeout: 15000 });
    assert.equal(await p.evaluate(() => sessionStorage.getItem('vemy-redirect')), null, 'redirect completed');
    await name.fill('siti');
    await p.locator('.auth-profile button[type=submit]:visible').first().click();
    for (let i = 0; i < 40 && !doc('usernames/siti'); i++) await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(ART, '20-redirect-signin.png') });
    assert.ok(doc('usernames/siti'), 'profile created after the redirect sign-in');
    await m.close();
  });

  await step('For You feed, like, comment, follow - counters move and the badge updates live', async () => {
    await b.goto(BASE);
    await b.waitForSelector('article.vcard.active');
    await b.waitForFunction(() => { const v = document.querySelector('article.vcard.active video'); return v && v.currentTime > 1.5; }, null, { timeout: 15000 });
    await b.click('article.vcard.active .r-like');
    await b.waitForSelector('article.vcard.active .r-like.on');
    await b.click('article.vcard.active .rail-follow');
    await b.click('article.vcard.active .r-comment');
    await b.fill('.c-form input', 'Sedapnya!');
    await b.press('.c-form input', 'Enter');
    await b.waitForSelector('.comment >> text=Sedapnya!');
    await b.keyboard.press('Escape');
    await b.click('.sidebar a[data-nav="/explore"]'); // leaving the video (in-app) records the view
    await until(() => doc(`videos/${videoId}`).views >= 1);
    await a.goto(`${BASE}/explore`);
    await a.waitForSelector('.nav-inbox .dot:not([hidden])', { timeout: 10000 });
    await a.goto(`${BASE}/inbox`);
    await a.waitForSelector('.notif >> text=gave your video a Hi5');
    await a.waitForSelector('.notif >> text=is now your fan');
    const v = doc(`videos/${videoId}`);
    assert.equal(v.likes, 1);
    assert.equal(v.comments, 1);
    assert.equal(doc(`users/${anaUid}`).followers, 1);
    assert.equal(doc(`users/${benUid}`).following, 1);
  });

  await step('cheating from the browser console is refused by the rules', async () => {
    const tries = {
      'set likes to 9999': (F, db, x) => F.updateDoc(F.doc(db, 'videos', x.videoId), { likes: 9999 }),
      'like count +1 without a like': (F, db, x) => F.updateDoc(F.doc(db, 'videos', x.videoId), { likes: F.increment(1) }),
      "edit someone else's caption": (F, db, x) => F.updateDoc(F.doc(db, 'videos', x.videoId), { caption: 'hacked' }),
      'make myself admin': (F, db, x) => F.updateDoc(F.doc(db, 'users', x.benUid), { role: 'admin' }),
      'give myself the verified badge': (F, db, x) => F.updateDoc(F.doc(db, 'users', x.benUid), { verified: true }),
      "inflate someone's followers": (F, db, x) => F.updateDoc(F.doc(db, 'users', x.anaUid), { followers: F.increment(5) }),
      'fake notification': (F, db, x) => F.setDoc(F.doc(db, 'users', x.anaUid, 'notifications', 'x'), { type: 'like', actorId: x.benUid, read: false, createdAt: F.serverTimestamp() }),
      "post a video in Ana's Cloudinary folder": (F, db, x) => F.setDoc(F.doc(db, 'videos', 'stolen'), { ownerId: x.benUid, publicId: `vemy/videos/${x.anaUid}/abcdefgh`, format: 'mp4', duration: 5 }),
      "read Ana's private data": (F, db, x) => F.getDoc(F.doc(db, 'users', x.anaUid, 'private', 'limits')),
      "read someone's notifications": (F, db, x) => F.getDocs(F.collection(db, 'users', x.anaUid, 'notifications')),
      'delete the video': (F, db, x) => F.deleteDoc(F.doc(db, 'videos', x.videoId)),
      'start a LIVE stream': (F, db, x) => F.setDoc(F.doc(db, 'liveStreams', 'l1'), { hostId: x.benUid, status: 'live' }),
      'write the moderation log': (F, db) => F.setDoc(F.doc(db, 'moderationLog', 'm1'), { action: 'x' }),
    };
    const out = {};
    for (const [k, fn] of Object.entries(tries)) out[k] = await attempt(b, fn, { videoId, anaUid, benUid });
    const allowed = Object.entries(out).filter(([, r]) => r !== 'permission-denied');
    assert.deepEqual(allowed, [], `allowed: ${JSON.stringify(allowed)}`);
    assert.equal(doc(`videos/${videoId}`).likes, 1);
  });

  await step('comment flood is throttled (3 s between comments)', async () => {
    await b.goto(`${BASE}/@ana.cooks/video/${videoId}`);
    await b.click('.vcard .r-comment');
    await b.waitForTimeout(3200); // the previous comment was less than 3 s ago
    await b.fill('.c-form input', 'satu');
    await b.press('.c-form input', 'Enter');
    await b.waitForSelector('.comment >> text=satu');
    await b.fill('.c-form input', 'dua');
    await b.press('.c-form input', 'Enter');
    await b.waitForSelector('#toast >> text=/wait|slow/i', { timeout: 5000 });
  });

  await step('direct messages: live delivery both ways and "Seen"', async () => {
    await a.goto(`${BASE}/@ben.lee`);
    await a.click('.p-follow');
    await a.waitForSelector('.p-message');
    await b.goto(`${BASE}/messages`);
    await a.click('.p-message');
    await a.waitForSelector('.dm-compose');
    await a.fill('.dm-compose input', 'Hai Ben!');
    await a.press('.dm-compose input', 'Enter');
    await a.waitForSelector('.dm-msg.mine >> text=Hai Ben!', { timeout: 10000 });
    await b.waitForSelector('.dm-conv.unread >> text=Ana Cooks', { timeout: 10000 });
    await b.click('.dm-conv');
    await b.waitForSelector('.dm-msg >> text=Hai Ben!');
    await a.waitForSelector('.dm-seen', { timeout: 10000 });
    await b.fill('.dm-compose input', 'Hai Ana!');
    await b.press('.dm-compose input', 'Enter');
    await a.waitForSelector('.dm-msg:not(.mine) >> text=Hai Ana!', { timeout: 10000 });
    await shot(a, '03-dm');
  });

  await step('LIVE is switched off: "coming soon" page, nothing to start', async () => {
    await b.goto(`${BASE}/live`);
    await b.waitForSelector('h2 >> text=LIVE is coming soon');
    await b.goto(`${BASE}/live/new`);
    await b.waitForSelector('h2 >> text=LIVE is coming soon');
    await shot(b, '04-live-off');
  });

  await step('Duet and Stitch are gone: the Spread sheet has no Duet or Stitch, and no video shows a Duet label', async () => {
    await b.goto(`${BASE}/@ana.cooks/video/${videoId}`);
    await b.click('.vcard .v-fab'); await b.click('.vcard .r-share');
    await b.waitForSelector('.share-opt[data-ch=copy_link]');
    assert.equal(await b.locator('.share-opt[data-ch=duet], .share-opt[data-ch=stitch]').count(), 0);
    assert.equal(await b.locator('.v-remix').count(), 0);
    await b.keyboard.press('Escape');
  });

  await step('trending, hashtag, search and the sound page (audio from Cloudinary)', async () => {
    await b.goto(`${BASE}/trending`);
    await b.waitForSelector('.trend-tags >> text=#sarapan');
    await b.goto(`${BASE}/search?q=nasi`);
    await b.waitForSelector('text=Nasi lemak pagi');
    await b.goto(`${BASE}/trending`);
    await b.click('.trend-sounds .sound-row');
    await b.waitForSelector('.sound-head h1');
    const audio = await b.$eval('audio', (x) => x.src).catch(() => null);
    if (audio) { const r = await fetch(audio); assert.equal(r.headers.get('content-type'), 'audio/mpeg'); }
  });

  await step('profile photo goes to Cloudinary (own avatars folder)', async () => {
    await a.goto(`${BASE}/@ana.cooks`);
    await a.click('.p-edit');
    await a.setInputFiles('input[name=avatar]', avatarPng);
    await a.click('.edit-profile .btn-primary, form .btn-primary >> text=Save');
    await until(() => /^vemy\/avatars\//.test(doc(`users/${anaUid}`).avatarId || ''));
    assert.match(doc(`users/${anaUid}`).avatarId, new RegExp(`^vemy/avatars/${anaUid}/`));
  });

  await step('report -> admin queue -> hide; hidden video disappears for others', async () => {
    await b.goto(`${BASE}/@ana.cooks/video/${videoId}`);
    await b.click('.vcard .v-fab'); await b.click('.vcard .r-share');
    await b.click('.share-opt[data-ch=report]');
    await b.check('.report-form input[value=spam]').catch(async () => b.check('.report-form input[name=reason] >> nth=0'));
    await b.click('.report-form .btn-primary');
    await until(() => [...srv.backend.store.docs.keys()].some((k) => k.startsWith('reports/')));
    // The owner makes Ana an admin in the Firebase console (role: "admin").
    srv.makeAdmin('ana.cooks');
    await a.goto(`${BASE}/admin?tab=open`);
    await a.waitForSelector('.report-card');
    await shot(a, '05-admin');
    await a.click('.report-card .rc-actions button >> text=Hide');
    await a.waitForSelector('#toast >> text=hidden');
    assert.equal(doc(`videos/${videoId}`).hidden, true);
    const c = await person();
    watch(c, 'visitor', /Video not found/);
    await c.goto(`${BASE}/@ana.cooks/video/${videoId}`);
    await c.waitForSelector('text=/not available|isn.t available|couldn.t find|not found/i');
    await c.context().close();
  });

  await step('delete account removes the profile, data and the login, then signs out', async () => {
    await b.goto(`${BASE}/@ben.lee`);
    await b.click('.p-edit');
    await b.click('.ep-delete');
    await b.fill('.delete-account input[name=confirm]', 'ben.lee');
    await b.check('.delete-account input[name=sure]');
    await b.click('.delete-account .btn-primary');
    await b.waitForSelector('.login-btn', { timeout: 15000 });
    assert.equal(doc(`users/${benUid}`), undefined);
    assert.equal(doc('usernames/ben.lee'), undefined);
    assert.ok(!srv.users.has(benUid), 'Firebase Auth login deleted');
    assert.equal(doc(`users/${anaUid}`).followers, 0, 'follow counts cleaned up');
  });

  await step('mobile layout and no browser errors (CSP included)', async () => {
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const mp = await m.newPage();
    watch(mp, 'mobile');
    const csp = [];
    mp.on('console', (msg) => { if (/Content Security Policy/i.test(msg.text())) csp.push(msg.text()); });
    await mp.goto(BASE);
    await mp.waitForSelector('article.vcard.active, .empty-state');
    await mp.screenshot({ path: path.join(ART, '06-mobile.png') });
    await m.close();
    assert.deepEqual(csp, []);
    assert.deepEqual(problems, []);
  });
} catch (err) {
  console.log('Aborted:', err.message);
  code = 1;
} finally {
  const failed = results.filter((r) => !r.ok);
  if (problems.length) console.log('Browser problems:\n  ' + problems.join('\n  '));
  console.log(`\n${results.length - failed.length}/${results.length} steps passed. Screenshots: test/artifacts/`);
  fs.writeFileSync(path.join(ART, 'e2e-results.json'), JSON.stringify({ results, problems }, null, 2));
  await browser.close();
  srv.close();
  process.exit(failed.length || code ? 1 : 0);
}
