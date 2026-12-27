// Browser end-to-end test of the Vemy additions: Photos to Video (real export), audiences with private
// media, Circles + invitation links/QR, removed members, expired links, reposts, reactions, theme,
// navigation and the version line. Runs against tools/dev-server.js (real firestore.rules).
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-vemy.js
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
const fixture = ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=duration=6:size=540x960:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6',
  '-c:v', 'libvpx', '-b:v', '800k', '-c:a', 'libopus', '-shortest'], path.join(ART, 'fixture.webm'));
const photos = ['red', 'green', 'blue'].map((c, i) => ffmpeg(['-f', 'lavfi', '-i', `color=c=${c}:size=1080x1350,drawtext=text='Photo ${i + 1}':fontcolor=white:fontsize=120:x=(w-tw)/2:y=(h-th)/2`, '-frames:v', '1'], path.join(ART, `photo-${c}.png`)));

const srv = await startDevServer({ autoVerify: true });
const BASE = srv.base;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const problems = [];
const results = [];
const pages = [];
function watch(page, label, expected = null) {
  page.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/status of 4\d\d/.test(t) || (expected && expected.test(t))) return;
    problems.push(`[${label}] console: ${t}`);
  });
  page.on('response', (r) => { if (r.status() >= 500) problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`); });
}
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (err) {
    results.push({ name, ok: false, error: err.message.split('\n')[0] });
    console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 6).join('\n       ')}`);
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(ART, `VFAILED-${results.length}-${i}.png`) }).catch(() => {});
  }
}
async function person(viewport = { width: 1366, height: 860 }, opts = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'dark', permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'], ...opts });
  const p = await ctx.newPage();
  pages.push(p);
  return p;
}
const shot = (p, n) => p.screenshot({ path: path.join(ART, `${n}.png`) });
const doc = (p) => { const d = srv.backend.store.docs.get(p); return d && structuredClone(d); };
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error('timed out waiting for condition'); };
const playing = (p, sel = '.vcard video') => p.waitForFunction((s) => { const v = document.querySelector(s); return v && v.currentTime > 0.3; }, sel, { timeout: 20000 });
async function signup(p, email, username, name) {
  await p.goto(`${BASE}/login?mode=register`);
  await p.fill('.auth-form input[name=email]', email);
  await p.fill('.auth-form input[name=password]', 'rahsia123');
  await p.fill('.auth-form input[name=username]', username);
  await p.fill('.auth-form input[name=displayName]', name);
  await p.click('.auth-form button[type=submit]');
  await p.waitForSelector(`.me-card >> text=${name}`);
  await p.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
  return doc(`usernames/${username}`).uid;
}

let code = 0;
// Posting is rate-limited by the rules (30 s between posts, 20 s between private uploads).
let lastPost = 0;
const postSpacing = async (p) => { const wait = lastPost + 31_000 - Date.now(); if (wait > 0) await p.waitForTimeout(wait); };
const posted = () => { lastPost = Date.now(); };
try {
  const a = await person(); watch(a, 'ana');
  const b = await person(); watch(b, 'ben', /Video not (found|available)/);
  const c = await person(); watch(c, 'cai', /Video not (found|available)|Circle not found/);
  let anaUid; let benUid;

  await step('branding: two colours only (copper orange on Aura blue / blue-white), Nunito font, navigation and version line', async () => {
    anaUid = await signup(a, 'ana@example.test', 'ana.cooks', 'Ana Cooks');
    benUid = await signup(b, 'ben@example.test', 'ben.lee', 'Ben Lee');
    await signup(c, 'cai@example.test', 'cai.wong', 'Cai Wong');
    await a.goto(`${BASE}/circles`);
    const labels = await a.$$eval('.side-nav > a', (x) => x.slice(0, 5).map((n) => n.textContent.trim()));
    assert.deepEqual(labels, ['Home', 'Circles', 'Play', 'Create', 'Messages']);
    await a.waitForSelector('.side-nav a.on');
    const active = await a.$eval('.side-nav a.on', (n) => ({ text: n.textContent.trim(), current: n.getAttribute('aria-current') }));
    assert.deepEqual(active, { text: 'Circles', current: 'page' });
    const style = await a.evaluate(() => { const s = getComputedStyle(document.documentElement); return { bg: getComputedStyle(document.body).backgroundColor, accent: s.getPropertyValue('--orange').trim(), second: s.getPropertyValue('--teal-hi').trim() }; });
    assert.equal(style.bg, 'rgb(33, 65, 180)');
    assert.match(await a.evaluate(() => getComputedStyle(document.body).backgroundImage), /aura-light\.svg.*radial-gradient/, 'blue backdrop with orange light trails');
    assert.equal(await a.evaluate(() => getComputedStyle(document.body).color), 'rgb(255, 196, 138)', 'bright-orange writing, not white');
    assert.deepEqual([style.accent, style.second], ['#F07E26', '#5B87BC']);
    // only two colours: every coloured value the theme uses is an orange or a blue (no red, yellow, purple, green)
    const off = await a.evaluate(() => {
      const bad = [];
      for (const sheet of document.styleSheets) {
        let rules; try { rules = sheet.cssRules; } catch { continue; }
        for (const r of rules) {
          for (const m of String(r.cssText).matchAll(/#([0-9a-f]{6})\b/gi)) {
            const n = parseInt(m[1], 16); const [R, G, B] = [n >> 16, (n >> 8) & 255, n & 255];
            const mx = Math.max(R, G, B); const mn = Math.min(R, G, B); const s = mx ? (mx - mn) / mx : 0;
            if (s < 0.25 || mx < 40) continue; // whites, greys, blacks
            let h = mx === R ? ((G - B) / (mx - mn)) % 6 : mx === G ? (B - R) / (mx - mn) + 2 : (R - G) / (mx - mn) + 4; h = (h * 60 + 360) % 360;
            if (!((h >= 15 && h <= 40) || (h >= 205 && h <= 240))) bad.push(`#${m[1]} (${Math.round(h)}°)`);
          }
        }
      }
      return [...new Set(bad)];
    });
    assert.deepEqual(off, [], 'colours other than orange and blue');
    const live = JSON.parse(fs.readFileSync(path.join(HERE, '../public/version.json'), 'utf8'));
    const foot = await a.$$eval('.side-foot p:not(.user-stats)', (ps) => ps.map((p) => p.textContent.trim()));
    assert.deepEqual(foot.slice(-3), ['Vemy: Video My & Yours', `© ${new Date().getFullYear()} Veramuthutimrayan / KerjaSempoi · Hak cipta terpelihara.`, `ver ${live.major}.${live.minor}`], 'version directly below copyright');
    assert.equal(await a.$$eval('.app-version-badge, [class*="badge"][class*="version"]', (x) => x.length), 0, 'no floating badge');
    assert.match(await a.evaluate(() => getComputedStyle(document.body).fontFamily), /^"?Nunito/);
    assert.ok(await a.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px Nunito'); }), 'Nunito font loaded');
    const logo = await a.$eval('.brand .logo-mark', (i) => ({ w: i.getBoundingClientRect().width, src: i.getAttribute('src') }));
    assert.equal(logo.src, '/icons/logo-app-96.png');
    assert.ok(logo.w >= 40);
    await shot(a, 'v01-circles-empty-dark');
    // light theme stays readable
    await a.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    const light = await a.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color }));
    assert.equal(light.bg, 'rgb(227, 234, 255)');
    assert.match(await a.evaluate(() => getComputedStyle(document.body).backgroundImage), /aura-light\.svg/, 'light mode keeps the orange light trails');
    assert.equal(light.text, 'rgb(21, 40, 101)');
    await shot(a, 'v02-light');
    await a.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  });

  let p2vId;
  await step('Photos to Video: reorder/remove, real export on the device, post to Followers', async () => {
    await a.goto(`${BASE}/create`);
    await a.click('a[href="/create/photos"]');
    await a.setInputFiles('.p2v-drop input[type=file]', photos);
    await a.waitForSelector('.p2v-item >> nth=2');
    await a.click('.p2v-item >> nth=0 >> .down'); // green, red, blue
    await a.click('.p2v-item >> nth=2 >> .rm'); // remove blue
    assert.equal(await a.locator('.p2v-item').count(), 2);
    await a.selectOption('.p2v-form select[name=per]', '2');
    await a.selectOption('.p2v-form select[name=beat]', 'chill');
    await a.fill('.p2v-form input[name=text]', 'Hari Raya 2026');
    assert.equal(srv.assets.size, 0, 'no photo uploaded');
    await a.click('.p2v-export');
    await a.waitForSelector('.p2v-result:not([hidden])', { timeout: 30000 });
    // Read the exported file's real duration (MediaRecorder WebM needs a seek to the end first).
    await a.$eval('.p2v-out', (v) => { v.muted = true; v.currentTime = 1e9; });
    await a.waitForFunction(() => { const v = document.querySelector('.p2v-out'); return v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0; }, null, { timeout: 15000 });
    const meta = await a.$eval('.p2v-out', (v) => ({ d: v.duration, w: v.videoWidth, h: v.videoHeight }));
    assert.ok(meta.d > 3 && meta.d < 6, `duration ${meta.d}`);
    assert.deepEqual([meta.w, meta.h], [720, 1280]);
    assert.match(await a.textContent('.p2v-meta'), /Exported video file · (WEBM|MP4) · [\d.]+ MB/);
    assert.equal(srv.assets.size, 0, 'still nothing uploaded');
    await shot(a, 'v03-photos-exported');
    await a.click('.p2v-post');
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.selectOption('select[name=privacy]', 'followers');
    await a.waitForSelector('.up-audience >> text=Audience: Fans.');
    await a.fill('textarea[name=caption]', 'Raya photos for followers');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    posted();
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    p2vId = a.url().split('/').pop();
    const v = doc(`videos/${p2vId}`);
    assert.deepEqual([v.privacy, v.storage, v.publicId], ['followers', 'fs', null]);
    assert.ok(doc(`vmedia/${p2vId}`).bytes > 1000);
    assert.ok(doc(`vmedia/${p2vId}/chunks/0`));
    assert.equal(srv.assets.size, 0, 'private video never sent to Cloudinary');
    await playing(a);
    await shot(a, 'v04-followers-post');
  });

  await step('Followers audience: blocked for non-followers, plays for followers (media from Firestore)', async () => {
    await b.goto(`${BASE}/@ana.cooks/video/${p2vId}`);
    await b.waitForSelector('text=/not available|isn.t available|couldn.t find|not found/i');
    await b.goto(`${BASE}/@ana.cooks`);
    await b.click('.p-follow');
    await b.waitForSelector('.p-follow >> text=/Fan ✓|Buddies ✓/');
    assert.deepEqual(await b.$$eval('.p-stat > span', (x) => x.map((n) => n.textContent.trim())), ['Buddy', 'Fans']);
    await b.goto(`${BASE}/@ana.cooks/video/${p2vId}`);
    await playing(b);
    const src = await b.$eval('.vcard video', (v) => v.currentSrc);
    assert.match(src, /^blob:|\/__pm\/[^/]+\/video$/, 'played from Vemy itself (streamed or blob), not a public link');
  });

  let famId; let inviteUrl;
  await step('Circles: create, invitation link + QR, join from the link', async () => {
    await a.goto(`${BASE}/circles`);
    await a.click('.c-new');
    await a.fill('.circle-form input[name=name]', 'Family');
    await a.selectOption('.circle-form select[name=kind]', 'family');
    await a.click('.circle-form .btn-primary');
    await a.waitForURL(/\/circles\/[\w-]+$/);
    famId = a.url().split('/').pop();
    await a.click('.c-invite');
    await a.selectOption('.invite-form select[name=maxUses]', '5');
    await a.click('.invite-form .btn-primary');
    await a.waitForSelector('.invite-qr img');
    inviteUrl = await a.inputValue('.inv-url');
    assert.match(inviteUrl, new RegExp(`/join/${famId}/[A-Za-z0-9]{20,}$`));
    assert.ok(!/token|key|secret|sig/i.test(new URL(inviteUrl).search), 'no media credentials in the link');
    await shot(a, 'v05-invite-qr');
    await a.keyboard.press('Escape');
    await b.goto(inviteUrl);
    await b.waitForSelector('h1 >> text=Join "Family"?');
    await b.click('.j-go');
    await b.waitForURL(new RegExp(`/circles/${famId}$`));
    await b.waitForSelector('h1 >> text=Family');
  });

  let circleVid; let pubId;
  await step('post to a Circle: chronological Circle feed for members, nothing for outsiders', async () => {
    await a.goto(`${BASE}/circles/${famId}`);
    await a.click('a >> text=Post to Circle');
    await a.click('.create-opt[href^="/upload"]');
    await a.waitForSelector('.up-circle:not([hidden])');
    await a.waitForSelector('.up-audience >> text=Audience: Circle - Family.');
    await a.setInputFiles('.drop input[type=file]', fixture);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.fill('textarea[name=caption]', 'Family dinner');
    await postSpacing(a);
    await a.check('input[name=rights]');
    await a.click('.up-post');
    posted();
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    circleVid = a.url().split('/').pop();
    assert.deepEqual([doc(`videos/${circleVid}`).privacy, doc(`videos/${circleVid}`).circleId], ['circle', famId]);
    await b.goto(`${BASE}/circles/${famId}`);
    await b.waitForSelector('.tile');
    await b.waitForFunction(() => document.querySelector('.tile img')?.src.startsWith('blob:'), null, { timeout: 15000 });
    await shot(b, 'v06-circle-feed');
    await b.click('.tile');
    await playing(b);
    // outsider
    await c.goto(`${BASE}/@ana.cooks/video/${circleVid}`);
    await c.waitForSelector('text=/not available|isn.t available|couldn.t find|not found/i');
    await c.goto(`${BASE}/circles/${famId}`);
    await c.waitForSelector('h2 >> text=Circle not available');
  });

  await step('Home feeds pill: Discover · Buddy · Circles; the Circles feed shows my Circles only, with the Circle name', async () => {
    await b.goto(`${BASE}/`);
    await b.waitForSelector('.feed-pill');
    assert.deepEqual(await b.$$eval('.feed-pill a', (x) => x.map((n) => n.getAttribute('aria-label'))), ['Discover', 'Buddy', 'Circles']);
    assert.equal(await b.getAttribute('.feed-pill .fp-foryou', 'aria-selected'), 'true', 'Discover opens first');
    await b.waitForSelector('.feed-pill .fp-new:not([hidden])', { timeout: 8000 });
    await b.click('.feed-pill .fp-circles');
    await b.waitForURL(/\/feed\/circles$/);
    await b.waitForSelector(`article.vcard[data-id="${circleVid}"] .vcard-circle >> text=Family`);
    assert.equal(await b.getAttribute('.feed-pill .fp-circles', 'aria-selected'), 'true');
    await shot(b, 'v06b-circles-feed');
    await c.goto(`${BASE}/feed/circles`);
    await c.waitForSelector('.feed-empty >> text=No Circle videos yet');
  });

  await step('Vemy button: counters + logo; the fan opens Circle, Watch, Share, More; double-tap loves; Send to Circle', async () => {
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', fixture);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.fill('textarea[name=caption]', 'Public one');
    await postSpacing(a);
    await a.check('input[name=rights]');
    await a.click('.up-post');
    posted();
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    const pub = a.url().split('/').pop();
    pubId = pub;
    await b.goto(`${BASE}/@ana.cooks/video/${pub}`);
    await playing(b);
    // no TikTok-style column: only the two counters and the Vemy button are on the video; no Repost anywhere
    assert.equal(await b.locator('.vcard .r-repost').count(), 0, 'Repost removed');
    assert.equal(await b.locator('.vcard .v-fan').isHidden(), true);
    // double-tap on the video = Hi5
    await b.dblclick('.vcard .v-tap');
    await b.waitForSelector('.vcard .r-like.on');
    // tap the Vemy button: the fan opens with the actions for a Public video
    await b.click('.vcard .v-fab');
    await b.waitForSelector('.vcard .v-fan:not([hidden]) .r-circle');
    const fan = await b.$$eval('.vcard .v-fan .fan-btn:not([hidden]) small', (x) => x.map((n) => n.textContent));
    assert.deepEqual(fan, ['Hi5 ✓', 'Say', 'Circle', 'Watch', 'Spread', 'More']);
    assert.equal(await b.$eval('.vcard .r-like.on .rail-ic', (n) => getComputedStyle(n).color), 'rgb(240, 126, 38)', 'Hi5 turns copper orange when given');
    await shot(b, 'v07-vemy-fan');
    // "Circle": send this video to a Circle with a note
    await b.click('.vcard .r-circle');
    await b.waitForSelector('.send-circle .sc-opt');
    await b.fill('.send-circle input[name=note]', 'Tengok ni!');
    await shot(b, 'v07-send-circle');
    await b.click('.send-circle .sc-send');
    await b.waitForSelector('#toast >> text=/Sent to/');
    await a.goto(`${BASE}/circles/${famId}`);
    await a.click('[data-tab=shared]');
    await a.waitForSelector('.shared-item >> text=Tengok ni!');
    await shot(a, 'v07b-circle-shared');
    // More: Save is in there now
    await b.click('.vcard .v-fab');
    await b.click('.vcard .r-more');
    assert.ok(await b.$eval('.v-more-list .r-fav', (n) => { const r = n.getBoundingClientRect(); const m = n.closest('.modal').getBoundingClientRect(); return r.height > 20 && r.top >= m.top && r.bottom <= m.bottom; }), 'More items are inside the window');
    assert.equal(await b.textContent('.v-more-list .r-fav'), ' Save', 'just "Save", no extra words');
    await b.click('.v-more-list .r-fav');
    await b.waitForSelector('#toast >> text=Saved');
    // tap turns it orange (menu stays open), tap again takes it off
    await b.waitForSelector('.v-more-list .r-fav.on');
    assert.equal(await b.$eval('.v-more-list .r-fav svg', (n) => getComputedStyle(n).color), 'rgb(240, 126, 38)');
    await b.click('.v-more-list .r-fav');
    await b.waitForSelector('.v-more-list .r-fav:not(.on)');
    await b.click('.v-more-list .r-fav');
    await b.waitForSelector('.v-more-list .r-fav.on');
    await b.keyboard.press('Escape');
    // Download: the saved file has the Vemy logo in the bottom-right corner
    await b.click('.vcard .v-fab');
    await b.click('.vcard .r-more');
    const [dl] = await Promise.all([b.waitForEvent('download', { timeout: 60000 }), b.click('.v-more-list .m-download')]);
    const dlPath = path.join(ART, 'download-with-logo.' + (dl.suggestedFilename().split('.').pop()));
    await dl.saveAs(dlPath);
    assert.match(dl.suggestedFilename(), /^vemy-ana\.cooks-.+\.(webm|mp4)$/);
    const frame = path.join(ART, 'download-frame.png');
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1', '-i', dlPath, '-frames:v', '1', frame]);
    const px = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', frame, '-vf', 'crop=iw*0.08:ih*0.05:iw*0.86:ih*0.92,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
    const [R, G, B] = px;
    assert.ok(G < 170 && !(G > 200 && B > 200), `the round Vemy logo covers the corner (got ${R},${G},${B})`);
    // a Circle video: Voice, Who's in and Watch instead of Circle / Share
    await b.goto(`${BASE}/@ana.cooks/video/${circleVid}`);
    await playing(b);
    await b.click('.vcard .v-fab');
    const cfan = await b.$$eval('.vcard .v-fan .fan-btn small', (x) => x.map((n) => n.textContent));
    assert.deepEqual(cfan.slice(1), ['Say', 'Voice', "Who's in", 'Watch', 'More']);
    await shot(b, 'v07c-circle-fan');
  });

  await step("Circle video: Who's in (tag) and Voice Reply", async () => {
    await a.goto(`${BASE}/@ana.cooks/video/${circleVid}`);
    await playing(a);
    await a.click('.vcard .v-fab');
    await a.click('.vcard .r-who');
    await a.click('.who-add .chip:has-text("Ben Lee")');
    await a.waitForSelector('.who-list >> text=Ben Lee');
    await shot(a, 'v08-whos-in');
    await a.click('.who-open:has-text("Ben Lee")');
    await a.waitForSelector(`.who-videos .tile[href$="/video/${circleVid}"]`);
    await a.keyboard.press('Escape');
    // Voice Reply: record (fake microphone) and play back
    await b.goto(`${BASE}/@ana.cooks/video/${circleVid}`);
    await playing(b);
    await b.click('.vcard .v-fab');
    await b.click('.vcard .r-voice');
    await b.click('.vr-rec');
    await b.click('.rec-go');
    await b.waitForTimeout(1500);
    await b.click('.rec-go');
    await b.waitForSelector('.vr-item:not(.sending) .vr-player');
    await shot(b, 'v08b-voice');
    await b.keyboard.press('Escape');
  });

  await step('Watch Together: invite from the Circle, both screens follow play / pause, chat', async () => {
    await a.goto(`${BASE}/@ana.cooks/video/${circleVid}`);
    await playing(a);
    await a.click('.vcard .v-fab');
    await a.click('.vcard .r-watch');
    await a.click('.wp-person:has-text("Ben Lee")');
    await a.click('.wp-go');
    await a.waitForURL(/\/watch\/[\w-]+$/);
    const sid = a.url().split('/').pop();
    await a.waitForFunction(() => document.querySelector('.wt-video')?.readyState >= 1);
    // ben opens the invitation from Activity
    await b.goto(`${BASE}/inbox`);
    await b.click(`a[href="/watch/${sid}"] >> nth=0`);
    await b.waitForFunction(() => document.querySelector('.wt-video')?.readyState >= 1);
    // ana presses play at 1 s: ben's video follows (the clip is only 6 s long)
    await a.evaluate(() => { const v = document.querySelector('.wt-video'); v.currentTime = 1; v.play(); });
    await b.waitForFunction(() => { const v = document.querySelector('.wt-video'); return !v.paused && v.currentTime >= 0.9; }, null, { timeout: 15000 });
    // ben pauses: ana's video pauses too
    await b.evaluate(() => document.querySelector('.wt-video').pause());
    await a.waitForFunction(() => document.querySelector('.wt-video').paused, null, { timeout: 15000 });
    await a.waitForFunction(() => /Ben paused/.test(document.querySelector('.wt-status').textContent), null, { timeout: 8000 });
    // chat both ways
    await b.fill('.wt-say input', 'Cantiknya!');
    await b.press('.wt-say input', 'Enter');
    await a.waitForSelector('.wt-chat >> text=Cantiknya!');
    await shot(a, 'v09-watch-together');
    await a.click('.wt-end');
    await b.waitForSelector('.wt-status >> text=This session has ended.');
  });

  await step('profile: leaf photo, photo album, Public and Circles kept apart', async () => {
    await a.setViewportSize({ width: 390, height: 844 });
    await a.goto(`${BASE}/@ana.cooks`);
    await a.waitForSelector('.p-leaf .avatar');
    await a.waitForSelector('.grid.album .tile.polaroid .pol-n');
    // album order: the newest post comes first with the biggest number, counting down to #1 (the first post)
    const nums = await a.$$eval('.p-grid .pol-moment', (x) => x.map((n) => Number(n.textContent.replace(/\D/g, ''))));
    assert.deepEqual(nums, nums.map((_, i) => nums.length - i));
    const labels = await a.$$eval('.p-grid .pol-n', (x) => x.map((n) => n.innerText.split('\n').map((l) => l.trim())));
    for (const [m, d] of labels) { assert.match(m, /^Moment \d{2,}$/); assert.match(d, /^\d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}$/); }
    const last = await a.$$eval('.p-grid .tile', (x) => x[0].getAttribute('href'));
    const newest = [...srv.backend.store.docs.entries()].filter(([k, d]) => /^videos\/[^/]+$/.test(k) && d.ownerId === anaUid && d.privacy !== 'circle')
      .sort((x, y) => (y[1].createdAt.__ts ?? +y[1].createdAt) - (x[1].createdAt.__ts ?? +x[1].createdAt))[0][0].split('/')[1];
    assert.ok(last.endsWith(newest), 'newest video is first, with the biggest number');
    // no white writing anywhere on the page
    const whites = await a.evaluate(() => [...document.querySelectorAll('body *')].filter((n) => n.childNodes.length && [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && getComputedStyle(n).color === 'rgb(255, 255, 255)').map((n) => n.className || n.tagName));
    assert.deepEqual(whites, [], 'white writing found');
    assert.equal(await a.locator(`.p-grid .tile[href$="/video/${circleVid}"]`).count(), 0, 'Circle post not under Public');
    const leaf = await a.$eval('.p-leaf', (n) => getComputedStyle(n).borderTopLeftRadius);
    assert.equal(leaf, '0px', 'leaf shape, not a circle');
    await a.waitForTimeout(400);
    await shot(a, 'v10-profile-public');
    await a.click('.p-seg a:has-text("Circles")');
    await a.waitForSelector(`.p-grid .tile[href$="/video/${circleVid}"] .pol-circle`);
    await a.waitForTimeout(400);
    await shot(a, 'v10b-profile-circles');
    await a.setViewportSize({ width: 1366, height: 860 });
    await b.goto(`${BASE}/@ana.cooks?tab=circles`);
    await b.waitForSelector(`.p-grid .tile[href$="/video/${circleVid}"]`);
    assert.equal(await b.locator('.p-seg a:has-text("Saved")').count(), 0, "Saved is only on your own profile");
    await c.goto(`${BASE}/@ana.cooks?tab=circles`);
    await c.waitForSelector('.p-grid .empty-state >> text=No Circle videos');
  });

  await step('copyright: declaration needed to post; notice -> admin removes within 48 h -> uploader told -> counter notice -> restore', async () => {
    // posting without the declaration is refused
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', fixture);
    await a.waitForSelector('.up-preview:not([hidden])');
    assert.equal(await a.$eval('input[name=rights]', (n) => n.required && !n.checked), true);
    assert.ok(await a.locator('.up-music-note >> text=Vemy does not license music for you').isVisible());
    // Copyright page with the agent
    await a.goto(`${BASE}/info/copyright`);
    await a.waitForSelector('.cr-agent >> text=Vemy Copyright Agent');
    // b reports Ana's video for copyright -> the notice form
    await b.goto(`${BASE}/@ana.cooks/video/${pubId}`);
    await b.click('.vcard .v-fab'); await b.click('.vcard .r-more');
    await b.click('.v-more-list .m-report');
    await b.click('.report-form input[value=copyright]');
    await b.waitForURL(/\/copyright\/notice\?video=/);
    await b.fill('.cr-notice input[name=name]', 'Ben Music Sdn Bhd');
    await b.fill('.cr-notice input[name=email]', 'legal@benmusic.test');
    await b.fill('.cr-notice textarea[name=work]', 'The song "Hari Raya Disco" (2024)');
    await b.check('.cr-notice input[name=goodFaith]'); await b.check('.cr-notice input[name=accurate]');
    await b.click('.cr-notice .btn-primary');
    await b.waitForSelector('#toast >> text=/within 48 hours/');
    // the admin (Cai) sees the notice with the 48-hour clock and removes the video
    srv.backend.store.docs.get(`users/${doc(`usernames/cai.wong`).uid}`).role = 'admin';
    await c.goto(`${BASE}/admin?tab=open`);
    await c.waitForSelector('.report-card >> text=Copyright notice');
    await c.waitForSelector('.rc-deadline >> text=/h left to act/');
    await shot(c, 'v11-copyright-admin');
    await c.click('.report-card button:has-text("Remove for copyright")');
    await c.waitForSelector('#toast >> text=/Video removed/');
    assert.equal(doc(`videos/${pubId}`).hidden, true);
    assert.equal(doc(`users/${anaUid}`).copyrightStrikes, 1);
    // Ana is told and sends a counter notice from Activity
    await a.goto(`${BASE}/inbox`);
    await a.click('.notif >> text=removed your video after a copyright notice');
    await a.waitForURL(/\/copyright\/counter\?video=/);
    await a.fill('.cr-counter input[name=name]', 'Ana Cooks');
    await a.fill('.cr-counter textarea[name=statement]', 'I composed and recorded this music myself.');
    await a.check('.cr-counter input[name=sworn]');
    await a.click('.cr-counter .btn-primary');
    await a.waitForSelector('#toast >> text=Counter notice sent');
    // the admin restores it
    await c.goto(`${BASE}/admin?tab=counter`);
    await c.click('.report-card .c-restore');
    await c.waitForSelector('#toast >> text=Video restored');
    assert.equal(doc(`videos/${pubId}`).hidden, false);
  });

  await step('More on your own post: Edit (caption, who can watch, Say) and Delete; others see Report instead', async () => {
    await b.goto(`${BASE}/@ana.cooks/video/${pubId}`);
    await b.click('.vcard .v-fab'); await b.click('.vcard .r-more');
    assert.equal(await b.locator('.v-more-list .m-edit, .v-more-list .m-delete').count(), 0, 'not on someone else\'s video');
    await b.keyboard.press('Escape');
    await a.goto(`${BASE}/@ana.cooks/video/${p2vId}`);
    await a.click('.vcard .v-fab'); await a.click('.vcard .r-more');
    await a.click('.v-more-list .m-edit');
    await a.fill('.v-edit textarea[name=caption]', 'Raya photos - edited #raya');
    await a.selectOption('.v-edit select[name=privacy]', 'private');
    await a.uncheck('.v-edit input[name=allowComments]');
    await a.click('.v-edit .btn-primary');
    await a.waitForSelector('#toast >> text=Saved');
    await a.waitForSelector('.vcard .v-caption >> text=Raya photos - edited');
    assert.deepEqual([doc(`videos/${p2vId}`).caption, doc(`videos/${p2vId}`).privacy, doc(`videos/${p2vId}`).allowComments], ['Raya photos - edited #raya', 'private', false]);
    // Delete: first tap arms it, second tap deletes, then back to the profile
    await a.click('.vcard .v-fab'); await a.click('.vcard .r-more');
    await a.click('.v-more-list .m-delete');
    await a.waitForSelector('.v-more-list .m-delete >> text=Tap again to delete');
    assert.ok(doc(`videos/${p2vId}`), 'not deleted on the first tap');
    await a.click('.v-more-list .m-delete');
    await a.waitForURL(/\/@ana\.cooks$/);
    await until(() => !doc(`videos/${p2vId}`));
  });

  await step('removed member loses access at once and cannot rejoin with the old link', async () => {
    await a.goto(`${BASE}/circles/${famId}`);
    await a.click('[data-tab=members]');
    await a.click('.member-row:has-text("Ben Lee") .m-remove');
    await a.click('.member-row:has-text("Ben Lee") .m-remove');
    await a.waitForSelector('#toast >> text=removed');
    await b.goto(`${BASE}/@ana.cooks/video/${circleVid}`);
    await b.waitForSelector('text=/not available|isn.t available|couldn.t find|not found/i');
    await b.goto(inviteUrl);
    await b.click('.j-go');
    await b.waitForSelector('.join-card .form-error >> text=/can.t join/');
  });

  await step('expired and cancelled invitations are refused', async () => {
    const [, , cid, iid] = new URL(inviteUrl).pathname.split('/');
    srv.backend.store.docs.get(`circles/${cid}/invites/${iid}`).expiresAt = { __ts: Date.now() - 1000 };
    await c.goto(inviteUrl);
    await c.waitForSelector('h1 >> text=can’t be used');
    await c.waitForSelector('text=expired');
    await shot(c, 'v08-expired-invite');
  });

  await step('mobile: bottom navigation Home · Circles · Create · Play · Profile, Messages at the top right; no browser/CSP errors', async () => {
    const m = await person({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
    watch(m, 'mobile');
    const csp = [];
    m.on('console', (msg) => { if (/Content Security Policy/i.test(msg.text())) csp.push(msg.text()); });
    await m.goto(`${BASE}/create`);
    const tabs = await m.$$eval('.tabbar a', (x) => x.map((n) => n.getAttribute('aria-label') || n.textContent.trim()));
    assert.deepEqual(tabs, ['Home', 'Circles', 'Create', 'Play', 'Profile']);
    assert.equal(await m.locator('.m-messages').isVisible(), true, 'Messages button at the top right');
    assert.equal(await m.locator('.m-activity').isVisible(), true, 'Activity (bell) button next to it');
    const tb = await m.$eval('.tabbar', (t) => { const r = t.getBoundingClientRect(); const p = t.querySelector('.tab-upload').getBoundingClientRect(); return [r.left + r.width / 2, p.left + p.width / 2]; });
    assert.ok(Math.abs(tb[0] - tb[1]) < 3, `+ is centred: ${tb}`);
    await m.screenshot({ path: path.join(ART, 'v09-mobile-create.png') });
    const overflow = await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    assert.equal(overflow, false, 'no horizontal scroll');
    await m.goto(`${BASE}/create/photos`);
    assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await m.screenshot({ path: path.join(ART, 'v10-mobile-photos.png') });
    // a video opened on a phone: full screen like Home (no Say panel under it), back chip to the profile, swipe for more
    await m.goto(`${BASE}/@ana.cooks/video/${pubId}`);
    await m.waitForSelector(`article.vcard[data-id="${pubId}"]`);
    await m.waitForSelector('.feed-back >> text=@ana.cooks');
    assert.equal(await m.locator('.vp-side').count(), 0, 'no Say / You may like panel');
    assert.equal(await m.locator('.feed-pill').isVisible(), false);
    // small Android (360 x 640) and iPhone SE (375 x 667): no sideways scrolling on the main pages
    for (const vp of [{ width: 360, height: 640 }, { width: 375, height: 667 }]) {
      await m.setViewportSize(vp);
      for (const u of ['/', '/circles', '/play', '/explore', '/@ana.cooks', '/create']) {
        await m.goto(`${BASE}${u}`);
        await m.waitForTimeout(600);
        assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `sideways scroll on ${u} at ${vp.width}px`);
      }
    }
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
  fs.writeFileSync(path.join(ART, 'e2e-vemy-results.json'), JSON.stringify({ results, problems }, null, 2));
  await browser.close();
  srv.close();
  process.exit(failed.length || code ? 1 : 0);
}
