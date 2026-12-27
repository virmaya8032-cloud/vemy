// Browser test (phone-sized screens) of photo posts, faster uploads, playback fallback and "keep for" periods,
// against tools/dev-server.js with the real firestore.rules.
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-media.js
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
const ff = (args, out) => { if (!fs.existsSync(out)) { const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', ...args, out]); if (r.status) throw new Error(String(r.stderr)); } return out; };
const photo = (n, color) => ff(['-f', 'lavfi', '-i', `color=c=${color}:s=1600x2000,drawbox=x=${200 * n}:y=300:w=500:h=500:color=white@0.9:t=fill`, '-frames:v', '1', '-q:v', '3'], path.join(ART, `photo${n}.jpg`));
const photos = [photo(1, 'red'), photo(2, 'green'), photo(3, 'blue')];
const song = ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'libmp3lame', '-b:a', '64k'], path.join(ART, 'my-song.mp3'));
// a "phone camera" clip: 1080x1920, high bit rate
// (VP9/WebM: the test browser is open-source Chromium, which has no H.264 decoder; phones' Chrome/Safari do)
const bigClip = ff(['-f', 'lavfi', '-i', 'testsrc2=duration=5:size=1080x1920:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=5',
  '-c:v', 'libvpx-vp9', '-b:v', '9M', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-shortest'], path.join(ART, 'phone1080.webm'));
const smallClip = ff(['-f', 'lavfi', '-i', 'testsrc2=duration=4:size=540x960:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=4',
  '-c:v', 'libvpx-vp9', '-b:v', '600k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-shortest'], path.join(ART, 'small540.webm'));
const probe = (f) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', f]).stdout).streams[0];

const srv = await startDevServer({ autoVerify: true });
const BASE = srv.base;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const problems = [];
const results = [];
async function phone(label) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', permissions: ['camera', 'microphone'] });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(`[${label}] console: ${m.text()}`); });
  return p;
}
async function step(name, fn) {
  if (process.env.ONLY && name !== 'setup' && !name.includes(process.env.ONLY)) return;
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (err) {
    results.push({ name, ok: false }); console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 6).join('\n       ')}`);
  }
}
const shot = (p, n) => p.screenshot({ path: path.join(ART, `${n}.png`) });
const doc = (p) => { const d = srv.backend.store.docs.get(p); return d && structuredClone(d); };
const call = (p, m, u, b) => p.evaluate(async ([m, u, b]) => { const { api } = await import('/js/api.js'); try { return await api(m, u, b); } catch (e) { return { error: e.message, status: e.status }; } }, [m, u, b]);
async function signup(p, email, username, name) {
  await p.goto(`${BASE}/login?mode=register`);
  await p.fill('.auth-form input[name=email]', email); await p.fill('.auth-form input[name=password]', 'rahsia123');
  await p.fill('.auth-form input[name=username]', username); await p.fill('.auth-form input[name=displayName]', name);
  await p.click('.auth-form button[type=submit]');
  await p.waitForSelector(`.me-card >> text=${name}`, { state: 'attached' });
  await p.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
}
const lastVideoId = (p) => p.url().split('/').pop();

let code = 0;
try {
  const a = await phone('ana'); const b = await phone('ben');
  let fam;
  await step('setup', async () => {
    await signup(a, 'ana@example.test', 'ana', 'Ana'); await signup(b, 'ben@example.test', 'ben', 'Ben');
    fam = (await call(a, 'POST', '/api/circles', { name: 'Keluarga', kind: 'family' })).circle.id;
    await a.waitForTimeout(5500);
    const inv = (await call(a, 'POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
    await call(b, 'POST', `/api/invites/${fam}/${inv.id}/accept`);
  });

  await step('photo post (Public): pick 3, reorder, post; swipe and auto-advance in the feed', async () => {
    await a.goto(`${BASE}/create`);
    await a.click('.create-opt:has-text("Photo post")');
    await a.waitForSelector('.up-mode [data-mode=photos][aria-selected=true]');
    await a.setInputFiles('input[name=photos]', photos);
    await a.waitForSelector('.ph-pick li >> nth=2');
    await a.click('.ph-pick li:nth-child(3) .ph-left'); // blue before green
    await a.fill('textarea[name=caption]', 'Cuti di Melaka #cuti');
    await shot(a, 'm01-photo-picker');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    const v = doc(`videos/${lastVideoId(a)}`);
    assert.deepEqual([v.kind, v.photos.length, v.duration, v.privacy], ['photo', 3, 9, 'public']);
    for (const id of v.photos) {
      const f = srv.assets.get(`image/${id}`).file;
      const d = probe(f);
      assert.ok(Math.max(d.width, d.height) <= 1080, `pictures made phone-sized (${d.width}x${d.height})`);
    }
    await a.goto(`${BASE}/`);
    await a.waitForSelector('article.vcard.active .vphotos img[src]');
    await a.waitForFunction(() => document.querySelector('article.vcard.active .ph-count')?.textContent === '2/3', null, { timeout: 8000 });
    await a.$eval('article.vcard.active .ph-track', (t) => t.scrollTo({ left: t.clientWidth * 2 }));
    await a.waitForFunction(() => document.querySelector('article.vcard.active .ph-count')?.textContent === '3/3', null, { timeout: 5000 });
    await shot(a, 'm02-photo-feed');
    await a.click('article.vcard.active .r-like');
    await a.waitForSelector('article.vcard.active .r-like.on');
  });

  await step('photo post (Circle, kept 7 days): stored privately, members see the pictures', async () => {
    await a.waitForTimeout(31_000);
    await a.goto(`${BASE}/upload?mode=photos`);
    await a.setInputFiles('input[name=photos]', photos.slice(0, 2));
    await a.waitForSelector('.ph-pick li >> nth=1');
    await a.selectOption('select[name=privacy]', 'circle');
    await a.waitForSelector('.up-keep:not([hidden])');
    await a.selectOption('select[name=keepDays]', '7');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    const id = lastVideoId(a);
    const v = doc(`videos/${id}`);
    assert.deepEqual([v.kind, v.photos, v.storage, v.privacy], ['photo', 2, 'fs', 'circle']);
    assert.ok(v.expiresAt);
    await b.goto(`${BASE}/@ana/video/${id}`);
    await b.waitForFunction(() => [...document.querySelectorAll('.vphotos img')].some((i) => i.src.startsWith('blob:') && i.naturalWidth > 0), null, { timeout: 15000 });
    await b.goto(`${BASE}/circles/${fam}`);
    await b.waitForSelector('.tile-badge >> text=7 days left');
    await shot(b, 'm03-circle-keep');
  });

  await step('big phone video is made smaller before upload (720p), and still plays', async () => {
    await a.waitForTimeout(31_000);
    const before = fs.statSync(bigClip).size;
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', bigClip);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.fill('textarea[name=caption]', 'from my phone');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForSelector('.progress-label >> text=/Preparing video/', { timeout: 10000 });
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 60000 });
    const v = doc(`videos/${lastVideoId(a)}`);
    const f = srv.assets.get(`video/${v.publicId}`).file;
    const after = fs.statSync(f).size;
    const d = probe(f);
    console.log(`       ${(before / 1e6).toFixed(1)} MB 1080x1920 -> ${(after / 1e6).toFixed(1)} MB ${d.width}x${d.height}`);
    assert.ok(after < before * 0.6, 'smaller');
    assert.ok(Math.max(d.width, d.height) <= 1280, 'phone-sized');
    await a.waitForFunction(() => { const x = document.querySelector('.vcard video'); return x && x.currentTime > 0.5; }, null, { timeout: 15000 });
    // the uploader's app gets the phone-sized copy made, then viewers are switched to it
    const id = lastVideoId(a);
    for (let i = 0; i < 40 && doc(`videos/${id}`).small !== true; i++) await a.waitForTimeout(250);
    assert.equal(doc(`videos/${id}`).small, true, 'phone-sized copy reported ready');
    await b.goto(`${BASE}/@ana/video/${id}`);
    await b.waitForFunction(() => { const x = document.querySelector('.vcard video'); return x && x.currentTime > 0.5 && x.src.includes('w_720'); }, null, { timeout: 15000 });
  });

  await step('a new video plays straight away from the uploaded file while its small copy is still being made', async () => {
    srv.sim.failSmallCopy = true;
    await a.waitForTimeout(31_000);
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', smallClip);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.fill('textarea[name=caption]', 'baru');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 60000 });
    const id = lastVideoId(a);
    await b.goto(`${BASE}/@ana/video/${id}`);
    const t0 = Date.now();
    await b.waitForFunction(() => { const x = document.querySelector('.vcard video'); return x && x.currentTime > 0.3 && !x.src.includes('w_720'); }, null, { timeout: 8000 });
    console.log(`       started in ${((Date.now() - t0) / 1000).toFixed(1)}s from the uploaded file`);
    assert.equal(doc(`videos/${id}`).small, false);
    // Cloudinary finishes: the uploader's app notices on its next try
    srv.sim.failSmallCopy = false;
    for (let i = 0; i < 60 && doc(`videos/${id}`).small !== true; i++) await a.waitForTimeout(250);
    assert.equal(doc(`videos/${id}`).small, true, 'reported ready after processing');
  });
  await step('older videos: if the small copy fails, the player plays the original instead', async () => {
    srv.sim.failSmallCopy = true;
    const old = [...srv.backend.store.docs.entries()].find(([k, v]) => k.startsWith('videos/') && v.small === true && v.caption === 'from my phone')[0].split('/')[1];
    const c = await phone('cai'); // a fresh browser, so the copy isn't already in its cache
    await c.goto(`${BASE}/@ana/video/${old}`);
    await c.waitForFunction(() => { const x = document.querySelector('.vcard video'); return x && x.currentTime > 0.5 && !x.src.includes('w_720'); }, null, { timeout: 20000 });
    srv.sim.failSmallCopy = false;
  });

  await step('Play turn on a phone: an iPhone .MOV is taken as it is (no format to choose), and the camera preview shows', async () => {
    const c = await phone('cai');
    await signup(c, 'cai@example.test', 'cai', 'Cai');
    const inv = (await call(a, 'POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
    await call(c, 'POST', `/api/invites/${fam}/${inv.id}/accept`);
    const ids = await Promise.all([b, c].map(async (x) => (await call(x, 'GET', '/api/auth/me')).user.id));
    await a.waitForTimeout(10_500);
    const room = await call(a, 'POST', '/api/play/rooms', { activity: 'relay', title: 'Phone test', circleId: fam, invited: ids, deadlineDays: 3 });
    assert.ok(room.id, room.error);
    for (const x of [b, c]) await call(x, 'POST', `/api/play/rooms/${room.id}/accept`);
    await a.goto(`${BASE}/play/${room.id}`);
    await a.click('.host-ctl button:has-text("Start")');
    await a.waitForSelector('.cs-file');
    // what an iPhone gives the browser: a .MOV file of type video/quicktime
    const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.click('.cs-file')]);
    await chooser.setFiles({ name: 'IMG_0001.MOV', mimeType: 'video/quicktime', buffer: fs.readFileSync(smallClip) });
    await a.waitForSelector('.cf-ready:not([hidden])', { timeout: 15000 });
    await shot(a, 'm05-play-mov-ready');
    await a.click('.cs-discard');
    // Record Video: the live camera preview is drawn (blank on iPhones before the fix)
    await a.click('.cs-rec');
    await a.waitForFunction(() => { const v = document.querySelector('.rec-preview'); return v && v.videoWidth > 0 && !v.paused && v.getBoundingClientRect().height > 100; }, null, { timeout: 15000 });
    assert.equal(await a.$eval('.rec-preview', (v) => v.muted && v.playsInline), true, 'muted + inline (needed by iPhone Safari)');
    await shot(a, 'm06-camera-preview');
    await a.click('.rec-go');
    await a.waitForTimeout(1500);
    await a.click('.rec-go');
    await a.waitForSelector('.cf-ready:not([hidden])', { timeout: 15000 });
  });

  await step('camera allowed but microphone refused: the camera still opens (recording without sound) with a clear note', async () => {
    const d = await phone('dee');
    await d.addInitScript(() => {
      const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (c) => (c && c.audio ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) : orig(c));
    });
    await signup(d, 'dee@example.test', 'dee', 'Dee');
    await d.goto(`${BASE}/upload`);
    await d.click('.up-record');
    await d.waitForFunction(() => { const v = document.querySelector('.studio-cam .cam-video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
    await d.waitForSelector('.studio-cam >> text=Microphone is off');
    await shot(d, 'm07-camera-no-mic');
  });

  await step("iPhone that won't start the camera picture by itself: 'Tap to start the camera' starts it; the phone camera app button is there", async () => {
    const e = await phone('eve');
    await e.addInitScript(() => {
      // like iOS in Low Power Mode / a Home Screen app: no autoplay, and play() needs a tap
      new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.querySelectorAll?.('video[autoplay]').forEach((v) => v.removeAttribute('autoplay'))))).observe(document, { childList: true, subtree: true });
      Object.defineProperty(HTMLMediaElement.prototype, 'autoplay', { set() {}, get() { return false; } });
      const play = HTMLMediaElement.prototype.play;
      window.tapped = false;
      document.addEventListener('click', (ev) => { if (ev.target.closest?.('.cam-tap')) window.tapped = true; }, true);
      HTMLMediaElement.prototype.play = function () { return this.srcObject && !window.tapped ? Promise.reject(new DOMException('blocked', 'NotAllowedError')) : play.call(this); };
      const setAttr = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (k, v) { if (k === 'autoplay' && this instanceof HTMLMediaElement) return; return setAttr.call(this, k, v); };
    });
    await signup(e, 'eve@example.test', 'eve', 'Eve');
    await e.goto(`${BASE}/upload`);
    await e.click('.up-record');
    await e.waitForSelector('.studio-cam .cam-tap', { timeout: 8000 });
    assert.equal(await e.$eval('.studio-cam .cam-video', (v) => v.paused), true, 'picture not started by itself');
    await shot(e, 'm08-tap-to-start');
    await e.click('.studio-cam .cam-tap');
    await e.waitForFunction(() => { const v = document.querySelector('.studio-cam .cam-video'); return v && !v.paused && v.videoWidth > 0; }, null, { timeout: 8000 });
    await e.waitForSelector('.studio-cam .cam-tap', { state: 'detached' });
    assert.match(await e.$eval('.cam-native input', (i) => `${i.type} ${i.accept} ${i.getAttribute('capture')}`), /file video\/\* (user|environment)/);
  });

  await step('iPhone: Record opens the phone camera straight away; the clip goes on to the editor', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
    const f = await ctx.newPage();
    f.on('pageerror', (e) => problems.push(`[fay] pageerror: ${e.message}`));
    await signup(f, 'fay@example.test', 'fay', 'Fay');
    await f.goto(`${BASE}/upload`);
    const [chooser] = await Promise.all([f.waitForEvent('filechooser', { timeout: 8000 }), f.click('.up-record')]);
    assert.equal(await chooser.element().getAttribute('capture'), 'user', 'front camera first (switch inside the camera app)');
    assert.equal(await f.locator('.studio-cam').count(), 0, 'no in-app camera screen on iPhone');
    await chooser.setFiles({ name: 'IMG_0002.MOV', mimeType: 'video/quicktime', buffer: fs.readFileSync(smallClip) });
    await f.waitForSelector('.studio-edit', { timeout: 15000 });
    await ctx.close();
  });

  await step('iPhone editor (no canvas filter in Safari): filters, adjust, stickers, text styles work and are in the finished video', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
    // Safari has no CanvasRenderingContext2D.filter: take it away so the iPhone way (WebGL colour matrices) is used
    await ctx.addInitScript(() => { delete CanvasRenderingContext2D.prototype.filter; });
    const g = await ctx.newPage();
    g.on('pageerror', (e) => problems.push(`[gia] pageerror: ${e.message}`));
    await signup(g, 'gia@example.test', 'gia', 'Gia');
    await g.goto(`${BASE}/upload`);
    const [chooser] = await Promise.all([g.waitForEvent('filechooser', { timeout: 8000 }), g.click('.up-record')]);
    await chooser.setFiles({ name: 'IMG_0003.MOV', mimeType: 'video/quicktime', buffer: fs.readFileSync(smallClip) });
    await g.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 15000 });
    await g.waitForTimeout(2300);
    // the screen keeps moving while the filter pictures are painted (they are drawn a few at a time)
    await g.evaluate(() => { window.__gap = 0; let last = performance.now(); window.__on = true; const t = () => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; if (window.__on) requestAnimationFrame(t); }; requestAnimationFrame(t); });
    await g.click('[data-tool=filters]');
    await g.waitForTimeout(1500);
    const gap = await g.evaluate(() => { window.__on = false; return Math.round(window.__gap); });
    console.log(`       longest screen pause while opening Filters: ${gap} ms`);
    assert.ok(gap < 400, `no freeze when opening Filters (${gap} ms)`);
    assert.equal(await g.evaluate(async () => (await import('/js/components/colour.js')).filterMode()), 'webgl');
    assert.equal(await g.locator('.studio-edit >> text=Filters need').count(), 0, 'no "Filters need Chrome" note');
    assert.ok(await g.locator('.f-list .st-thumb').count() >= 35, 'more filters');
    assert.ok(await g.locator('.e-list .st-thumb').count() >= 25, 'more effects');
    // every filter thumbnail is painted, and they look different from Normal
    const sums = await g.$$eval('.f-list canvas', (cs) => cs.map((c) => { const d = c.getContext('2d').getImageData(0, 0, 72, 128).data; let r = 0, gg = 0, b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; } return [r, gg, b].map((x) => Math.round(x / (d.length / 4))); }));
    const normal = sums[0];
    const normalSpread = await g.$eval('.f-list canvas', (c) => { const d = c.getContext('2d').getImageData(0, 0, 72, 128).data; let m = 0; for (let i = 0; i < d.length; i += 4) m = Math.max(m, Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2])); return m; });
    assert.ok(normalSpread > 100, `the Normal thumbnail shows the video picture (${normalSpread})`);
    const diffs = await g.$$eval('.f-list canvas', (cs) => { const px = cs.map((c) => c.getContext('2d').getImageData(0, 0, 72, 128).data); return px.slice(1).map((d) => { let t = 0; for (let i = 0; i < d.length; i += 4) t += Math.abs(d[i] - px[0][i]) + Math.abs(d[i + 1] - px[0][i + 1]) + Math.abs(d[i + 2] - px[0][i + 2]); return t / (d.length / 4); }); });
    const same = diffs.map((x, i) => [x, i]).filter(([x]) => x < 6);
    assert.equal(same.length, 0, `every filter thumbnail differs from Normal (${same.map(([x, i]) => `${i + 1}:${x.toFixed(1)}`)})`);
    const bwIdx = await g.$$eval('.f-list .st-thumb', (bs) => bs.findIndex((b) => b.dataset.id === 'bw'));
    const bw = sums[bwIdx];
    assert.ok(Math.abs(bw[0] - bw[1]) < 4 && Math.abs(bw[1] - bw[2]) < 4, `B&W thumbnail is grey (${bw})`);
    await shot(g, 'm10-iphone-filters');
    // pick B&W: the preview turns grey
    await g.click('.f-list .st-thumb[data-id=bw]');
    await g.waitForTimeout(400);
    const grey = await g.$eval('.st-canvas', (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let m = 0; for (let i = 0; i < d.length; i += 400) m = Math.max(m, Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2])); return m; });
    assert.ok(grey < 30, `preview is black & white (max colour difference ${grey})`);
    // strength 0 brings the colour back
    await g.$eval('.f-k', (i) => { i.value = '0'; i.dispatchEvent(new Event('input')); });
    await g.waitForTimeout(300);
    const colour = await g.$eval('.st-canvas', (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let m = 0; for (let i = 0; i < d.length; i += 400) m = Math.max(m, Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2])); return m; });
    assert.ok(colour > 80, `strength 0 shows the colours again (${colour})`);
    await g.$eval('.f-k', (i) => { i.value = '100'; i.dispatchEvent(new Event('input')); });
    await g.click('.ke-ok');
    // Adjust: tint and vignette sliders exist
    await g.click('[data-tool=adjust]');
    for (const id of ['bright', 'tint', 'vignette', 'grain']) assert.equal(await g.locator(`[data-adj=${id}]`).count(), 1, id);
    await g.$eval('[data-adj=vignette]', (i) => { i.value = '60'; i.dispatchEvent(new Event('input')); });
    await g.click('.ke-ok');
    // effects: thumbnails painted
    await g.click('[data-tool=effects]');
    await g.click('.e-list .st-thumb[data-id=neon]');
    await g.click('.ke-ok');
    // stickers
    await g.click('[data-tool=stickers]');
    await g.click('.s-pick >> nth=17');
    await g.waitForSelector('.ke-bar-item[data-kind=sticker].on');
    await g.click('[data-tool=anim]');
    await g.click('.t-anims [data-anim=bounce]');
    await g.click('.ke-ok');
    await g.click('[data-tool=back]');
    // text with a font, style and animation
    await g.click('[data-tool=text]');
    await g.fill('.t-text', 'Hello Vemy');
    await g.click('.t-styles [data-style=neon]');
    await g.click('.t-fonts [data-font=script]');
    assert.equal(await g.getAttribute('.t-fonts [data-font=script]', 'aria-checked'), 'true');
    await shot(g, 'm11-iphone-editor-text');
    await g.click('.ke-ok');
    await g.click('[data-tool=anim]');
    await g.click('.t-anims [data-anim=pop]');
    await g.click('.ke-ok');
    await g.waitForTimeout(500);
    await shot(g, 'm12-iphone-editor-timeline');
    // finish: the made video is black & white too
    await g.click('.st-done');
    await g.waitForSelector('.studio-edit', { state: 'detached', timeout: 30000 });
    const out = await g.waitForFunction(async () => {
      const v = [...document.querySelectorAll('video')].find((x) => x.src.startsWith('blob:') && x.videoWidth > 0);
      if (!v) return null;
      v.currentTime = 1.5; await new Promise((r) => { v.onseeked = r; setTimeout(r, 1500); });
      const c = document.createElement('canvas'); c.width = 90; c.height = 160; const x = c.getContext('2d'); x.drawImage(v, 0, 0, 90, 160);
      // the picture is grey; only the neon frame, text and sticker added on top have colour
      const d = x.getImageData(0, 0, 90, 160).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2]) > 60) n++;
      return n / (d.length / 4);
    }, null, { timeout: 20000 });
    const m = await out.jsonValue();
    assert.ok(m < 0.2, `finished video is black & white (${Math.round(m * 100)}% colourful pixels)`);
    await ctx.close();
  });

  await step('editor like KwaiCut: timeline under a centre line, add a photo and a clip, transitions, split, delete, trim by dragging; text added at the line, tap it to change, pinch to resize, stretch its bar; colours; sticker; sound effect, voiceover; upload a sound (file and link); the finished video has it all', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', permissions: ['microphone'],
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
    // keep every file the page makes, to check the finished video
    await ctx.addInitScript(() => { window.__blobs = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return o.call(URL, b); }; });
    const h = await ctx.newPage();
    h.on('pageerror', (e) => problems.push(`[hana] pageerror: ${e.message}`));
    await signup(h, 'hana@example.test', 'hana', 'Hana');
    srv.backend.store.docs.get(`users/${doc('usernames/hana').uid}`).role = 'admin'; // to add Free music from a link
    await h.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
    fs.mkdirSync(path.join(srv.tmp, 'testfiles'), { recursive: true });
    fs.copyFileSync(song, path.join(srv.tmp, 'testfiles', 'Sunny_Day.mp3'));
    await h.goto(`${BASE}/upload`);
    const [chooser] = await Promise.all([h.waitForEvent('filechooser', { timeout: 8000 }), h.click('.up-record')]);
    await chooser.setFiles({ name: 'IMG_0004.MOV', mimeType: 'video/quicktime', buffer: fs.readFileSync(smallClip) });
    await h.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 15000 });
    assert.equal(await h.locator('.ke-clip').count(), 1);
    const pps = async () => h.$eval('.ke-clip', (c) => c.getBoundingClientRect().width / 4); // the first clip is 4 s long
    // add a photo and another clip with the + at the end of the film strip
    await h.setInputFiles('.ke-add input', [photos[0], smallClip]);
    await h.waitForFunction(() => document.querySelectorAll('.ke-clip').length === 3, null, { timeout: 15000 });
    await h.waitForFunction(() => /\/ 00:11/.test(document.querySelector('.st-time').textContent), null, { timeout: 5000 });
    // transition: the small button between two clips
    await h.click('.ke-tr >> nth=0');
    await h.click('.cl-tr-list [data-tr=fade]');
    await h.click('.cl-tr-all');
    await h.click('.ke-ok');
    assert.equal(await h.locator('.ke-tr.on').count(), 2);
    await h.click('.st-play'); if (await h.getAttribute('.st-play', 'aria-label') === 'Pause') await h.click('.st-play');
    await shot(h, 'm13-editor-timeline');
    // scroll the timeline to 1.5 s (the centre line), select the first clip, split, delete the second half
    const p1 = await pps();
    await h.$eval('.ke-scroll', (s, x) => { s.scrollLeft = x; }, Math.round(1.5 * p1));
    await h.waitForTimeout(700);
    assert.match(await h.textContent('.st-time'), /^00:01/);
    await h.click('.ke-clip >> nth=0');
    await h.waitForSelector('[data-tool=split]');
    await h.click('[data-tool=split]');
    await h.waitForFunction(() => document.querySelectorAll('.ke-clip').length === 4);
    await h.click('[data-tool=del]');
    await h.waitForFunction(() => document.querySelectorAll('.ke-clip').length === 3);
    assert.equal(await h.$eval('.st-time', (e) => e.textContent.split('/')[1].trim()), '00:08', 'split off 2.5 s');
    // trim by dragging the end of a selected clip
    await h.click('.ke-clip >> nth=2');
    await h.locator('.ke-clip.on .ke-h.r').scrollIntoViewIfNeeded();
    await h.waitForTimeout(400);
    const hb = await h.locator('.ke-clip.on .ke-h.r').boundingBox();
    await h.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await h.mouse.down();
    await h.mouse.move(hb.x + hb.width / 2 - p1 * 1.2, hb.y + hb.height / 2, { steps: 6 }); await h.mouse.up();
    await h.waitForTimeout(400);
    assert.deepEqual(await h.$$eval('.ke-d', (x) => x.map((e) => e.textContent)), ['1.5s', '▣ 3.0s', '2.8s'], 'trimmed 1.2 s off the end of the last clip');
    await h.click('[data-tool=back]');
    // text: added at the centre line for 3 seconds, typed straight away
    await h.$eval('.ke-scroll', (s, x) => { s.scrollLeft = x; }, Math.round(0.5 * p1));
    await h.waitForTimeout(500);
    await h.click('[data-tool=text]');
    await h.waitForFunction(() => document.activeElement?.classList.contains('t-text'));
    await h.fill('.t-text', 'Hello');
    await h.click('.ke-ok');
    const bar0 = await h.$eval('.ke-bar-item[data-kind=text]', (b) => ({ w: b.getBoundingClientRect().width, t: b.textContent }));
    assert.match(bar0.t, /Hello/);
    assert.ok(Math.abs(bar0.w - 3 * p1) < 4, `the text shows for 3 s (${bar0.w} px)`);
    // tap the text on the preview to change it
    const box = await h.$eval('.st-canvas', (c) => { const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    await h.mouse.click(box.x + box.w * 0.5, box.y + box.h * 0.3);
    await h.waitForFunction(() => document.activeElement?.classList.contains('t-text'), null, { timeout: 5000 });
    await h.fill('.t-text', 'Hi Vemy');
    await h.click('.ke-ok');
    await h.waitForSelector('.ke-bar-item[data-kind=text] >> text=Hi Vemy');
    // pinch with two fingers: bigger and turned
    const before = Number((await h.getAttribute('.st-canvas', 'data-sel') || '56|0').split('|')[0]) || 56;
    await h.evaluate(({ x, y, w, hh }) => {
      const c = document.querySelector('.st-canvas');
      const ev = (type, id, px, py) => c.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: px, clientY: py, bubbles: true, pointerType: 'touch', isPrimary: id === 11 }));
      const cy = y + hh * 0.3; const cx = x + w * 0.5;
      ev('pointerdown', 11, cx - 20, cy); ev('pointerdown', 12, cx + 20, cy);
      ev('pointermove', 12, cx + 50, cy + 30);
      ev('pointerup', 12, cx + 50, cy + 30); ev('pointerup', 11, cx - 20, cy);
    }, { x: box.x, y: box.y, w: box.w, hh: box.h });
    const [after, rot] = (await h.getAttribute('.st-canvas', 'data-sel')).split('|').map(Number);
    assert.ok(after > before * 1.5 && rot !== 0, `pinch made the text bigger and turned it (${before} -> ${after}, ${rot})`);
    // colours
    await h.click('[data-tool=tstyle]');
    assert.ok(await h.locator('.t-color').count() >= 20, 'many colours');
    await h.click('.t-color[data-color="#FF3B30"]');
    assert.equal(await h.getAttribute('.t-color[data-color="#FF3B30"]', 'aria-checked'), 'true');
    await h.$eval('.t-pick', (i) => { i.value = '#00ff88'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await h.click('.ke-ok');
    // stretch the text's bar: drag its end
    await h.locator('.ke-bar-item.on .ke-h.r').scrollIntoViewIfNeeded();
    await h.waitForTimeout(400);
    const tb = await h.locator('.ke-bar-item.on .ke-h.r').boundingBox();
    await h.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2); await h.mouse.down();
    await h.mouse.move(tb.x + tb.width / 2 + p1 * 1.5, tb.y + tb.height / 2, { steps: 6 }); await h.mouse.up();
    const w2 = await h.$eval('.ke-bar-item[data-kind=text]', (b) => b.getBoundingClientRect().width);
    assert.ok(w2 > bar0.w + p1, `the text now shows longer (${bar0.w} -> ${w2})`);
    await shot(h, 'm14-editor-text');
    await h.click('[data-tool=back]');
    // sticker
    await h.click('[data-tool=stickers]');
    await h.click('.s-pick >> nth=3');
    await h.waitForSelector('.ke-bar-item[data-kind=sticker]');
    await h.click('[data-tool=back]');
    // audio: a sound effect and a voiceover at the centre line
    await h.click('[data-tool=audio]');
    await h.click('[data-sfx=clap]');
    await h.waitForSelector('#toast >> text=Clap added');
    await h.click('.au-rec');
    await h.waitForTimeout(1500);
    await h.click('.au-rec');
    await h.waitForSelector('#toast >> text=Voiceover added', { timeout: 8000 });
    assert.equal(await h.locator('.ke-bar-item[data-kind=audio]').count(), 2);
    // music: upload my own sound (file), and as admin add free music from a link
    await h.click('.m-pick');
    await h.waitForSelector('.studio-music');
    await h.click('.studio-music [data-tab=upload]');
    await h.setInputFiles('.mp-up input[type=file]', { name: 'my-song.mp3', mimeType: 'audio/mpeg', buffer: fs.readFileSync(song) });
    assert.equal(await h.inputValue('.mp-up input[name=title]'), 'my song');
    await h.selectOption('.mp-up select[name=license]', 'own');
    await h.check('.mp-up input[name=agree]');
    await h.click('.mp-up-go');
    await h.waitForSelector('.mp-mine .mp-row', { timeout: 10000 });
    await h.fill('.mp-up input[name=link]', `${BASE}/__test/file/Sunny_Day.mp3`);
    await h.dispatchEvent('.mp-up input[name=link]', 'change');
    assert.equal(await h.inputValue('.mp-up input[name=title]'), 'Sunny Day');
    await h.fill('.mp-up input[name=artist]', 'Free Artist');
    await h.selectOption('.mp-up select[name=license]', 'cc-by');
    await h.click('.mp-up [data-um=happy]'); await h.click('.mp-up [data-um=raya]');
    await h.check('.mp-up input[name=agree]');
    await h.click('.mp-up-go');
    await h.waitForSelector('#toast >> text=Added to Free music', { timeout: 10000 });
    await h.click('.studio-music [data-tab=free]');
    await h.waitForSelector('.mp-flist .mp-row >> text=Sunny Day');
    assert.ok(await h.locator('.mp-moods [data-mood]').count() >= 40, 'many moods');
    await h.click('.mp-moods [data-mood=raya]');
    await h.waitForSelector('.mp-flist .mp-row >> text=Sunny Day');
    assert.equal((await h.textContent('.mp-moods [data-mood=raya] .mp-mc')).trim(), '1');
    await h.waitForFunction(() => document.querySelectorAll('.mp-flist .mp-row').length === 1, null, { timeout: 5000 }); // Raya: only the uploaded track
    await h.click('.mp-moods [data-mood=sad]');
    await h.waitForSelector('.mp-flist .mp-row >> text=Rainy Window'); // a Vemy Beat with that mood
    await h.click('.mp-moods [data-mood=epic]');
    await h.waitForSelector('.mp-flist .mp-row >> text=Big Moment'); // a Vemy Beat with that mood
    await h.click('.mp-moods [data-mood=happy]');
    await h.waitForSelector('.mp-flist .mp-row >> text=Sunny Day');
    await shot(h, 'm15b-free-music-moods');
    await shot(h, 'm15-sound-upload');
    await h.click('.mp-flist .mp-row:has-text("Sunny Day") .mp-use');
    await h.waitForSelector('.studio-music', { state: 'detached' });
    assert.match(await h.textContent('.m-now'), /Sunny Day/);
    await h.click('.ke-ok');
    await h.waitForSelector('.ke-bar-item[data-kind=music]');
    await shot(h, 'm16-editor-audio');
    // finish: the made video is as long as the timeline, with sound
    await h.click('.st-done');
    await h.waitForSelector('.studio-edit', { state: 'detached', timeout: 40000 });
    await h.waitForFunction(() => [...document.querySelectorAll('video')].some((x) => x.src.startsWith('blob:')), null, { timeout: 20000 });
    const b64 = await h.evaluate(async () => {
      const blob = window.__blobs.filter((x) => /video/.test(x.type)).pop();
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const outFile = path.join(ART, 'editor-out.webm');
    fs.writeFileSync(outFile, Buffer.from(b64, 'base64'));
    const dec = spawnSync('ffmpeg', ['-v', 'info', '-i', outFile, '-f', 'null', '-']);
    const tm = [...String(dec.stderr).matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
    const dur = tm ? Number(tm[2]) * 60 + Number(tm[3]) : 0;
    assert.match(String(dec.stderr), /Audio:/, 'the finished video has sound');
    const vd = spawnSync('ffmpeg', ['-v', 'info', '-i', outFile, '-af', 'volumedetect', '-vn', '-f', 'null', '-']);
    const meanDb = Number((String(vd.stderr).match(/mean_volume: (-?[\d.]+) dB/) || [])[1]);
    console.log(`       finished video sound level: ${meanDb} dB`);
    assert.ok(meanDb > -45, `the sound is really there (clips, music, effects): ${meanDb} dB`);
    assert.ok(dur > 6.5 && dur < 8.5, `finished video is about 7.3 s (${dur})`);
    // the edited video is not made smaller again before upload (that doubled the waiting time)
    await h.fill('textarea[name=caption]', 'edited');
    await h.check('input[name=rights]');
    await h.click('.up-post');
    await h.waitForURL(/\/video\/[\w-]+$/, { timeout: 60000 });
    await ctx.close();
  });

  await step('iPhone rule "video with sound plays only from a tap": the editor shows Play (not a frozen screen), and Next creates the video without getting stuck', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
    // like Safari on iPhone: a media element may start with sound only inside a tap; once started that way it may play later
    await ctx.addInitScript(() => {
      let tapping = false;
      for (const ev of ['pointerdown', 'pointerup', 'click', 'touchend']) window.addEventListener(ev, () => { tapping = true; setTimeout(() => { tapping = false; }, 0); }, true);
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        // iPhone also pauses a muted video that is not in the page ("invisible autoplay")
        if (this instanceof HTMLVideoElement && !this.isConnected && !tapping) { window.__offpage = (window.__offpage || 0) + 1; return Promise.reject(new DOMException('invisible autoplay not allowed', 'NotAllowedError')); }
        if (this.muted || this.__blessed || tapping) { if (tapping) this.__blessed = true; return play.call(this); }
        window.__refused = (window.__refused || 0) + 1;
        return Promise.reject(new DOMException('The request is not allowed by the user agent', 'NotAllowedError'));
      };
      window.__blobs = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return o.call(URL, b); };
      // on iPhone a video routed through Web Audio stutters or stops: the editor must not do that
      window.__mes = 0; const mes = AudioContext.prototype.createMediaElementSource;
      AudioContext.prototype.createMediaElementSource = function (...a) { window.__mes++; return mes.apply(this, a); };
    });
    const q = await ctx.newPage();
    q.on('pageerror', (e) => problems.push(`[ivy] pageerror: ${e.message}`));
    if (process.env.DEBUG_EXPORT) q.on('console', (m) => console.log('   [ivy console]', m.text()));
    await signup(q, 'ivy@example.test', 'ivy', 'Ivy');
    await q.goto(`${BASE}/upload`);
    const [chooser] = await Promise.all([q.waitForEvent('filechooser', { timeout: 8000 }), q.click('.up-record')]);
    await chooser.setFiles({ name: 'IMG_0009.MOV', mimeType: 'video/quicktime', buffer: fs.readFileSync(smallClip) });
    await q.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 15000 });
    await q.waitForTimeout(800);
    assert.ok(await q.evaluate(() => window.__refused > 0), 'the phone refused to start the video by itself');
    assert.equal(await q.getAttribute('.st-play', 'aria-label'), 'Play', 'shows Play, not a stuck "playing" screen');
    // add a text so the video must be created, then Next (one tap)
    await q.click('[data-tool=text]');
    await q.fill('.t-text', 'Apa itu');
    await q.click('.ke-ok');
    // move along the timeline first (so creating the video starts with a real jump back to the start)
    await q.$eval('.ke-scroll', (el) => { el.scrollLeft = 120; });
    await q.waitForTimeout(800);
    const t0 = Date.now();
    await q.click('.st-done');
    await q.waitForSelector('.studio-edit', { state: 'detached', timeout: 30000 });
    const secs = (Date.now() - t0) / 1000;
    console.log(`       video created in ${secs.toFixed(1)} s (clip 4 s)`);
    assert.ok(secs < 12, 'created in about the length of the video');
    assert.ok(await q.evaluate(() => window.__blobs.some((b) => /video/.test(b.type) && b.size > 10000)), 'a video file was made');
    assert.ok(await q.evaluate(() => window.__blobs.some((b) => b.type === 'video/mp4' && b.size > 10000)), 'made picture by picture (MP4), without needing the phone to play the clip');
    // the file must be a proper MP4 that a video service (Cloudinary uses ffmpeg) accepts: full decode with no errors
    const mp4 = Buffer.from(await q.evaluate(async () => { const b = window.__blobs.filter((x) => x.type === 'video/mp4').pop(); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }), 'base64');
    const mp4File = path.join(ART, 'iphone-made.mp4'); fs.writeFileSync(mp4File, mp4);
    const streams = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', mp4File]).stdout);
    console.log(`       made: ${streams.streams.map((x) => x.codec_name).join(' + ')}, ${Number(streams.format.duration).toFixed(1)} s`);
    assert.ok(streams.streams.some((x) => x.codec_type === 'video' && x.width > 0), 'has a picture track');
    assert.ok(streams.streams.some((x) => x.codec_type === 'audio'), 'has a sound track');
    assert.ok(Math.abs(Number(streams.format.duration) - 4) < 0.6, 'about as long as the clip');
    const full = spawnSync('ffmpeg', ['-v', 'error', '-i', mp4File, '-f', 'null', '-']);
    assert.equal(String(full.stderr).trim(), '', 'decodes with no errors');
    assert.equal(await q.evaluate(() => window.__mes), 0, 'no video or music routed through Web Audio');
    assert.ok(!(await q.evaluate(() => window.__offpage)), 'the clips play inside the page (iPhone pauses hidden muted videos)');
    await ctx.close();
  });

  await step('safety check on the phone: the model runs here, normal pictures pass, nudity is stopped before upload', async () => {
    const p = await phone('ida');
    await signup(p, 'ida@example.test', 'ida', 'Ida');
    await p.goto(`${BASE}/upload`);
    const res = await p.evaluate(async ([b64, vb64]) => {
      delete globalThis.__vemySafetyTest; // the real model
      const m = await import('/js/components/safety-check.js');
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' });
      const t0 = performance.now();
      const r = await m.checkMedia({ images: [blob] });
      const P = (porn, hentai = 0) => [{ className: 'Porn', probability: porn }, { className: 'Hentai', probability: hentai }, { className: 'Neutral', probability: 1 - porn - hentai }];
      const t1 = performance.now();
      // the screen keeps drawing while the check runs: measure the longest pause between frames
      let gap = 0; let last = performance.now(); let on = true;
      const tick = () => { const n = performance.now(); gap = Math.max(gap, n - last); last = n; if (on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      const vr = await m.checkMedia({ video: new Blob([Uint8Array.from(atob(vb64), (c) => c.charCodeAt(0))], { type: 'video/webm' }) }).catch((e) => ({ err: e.message }));
      on = false;
      vr.gap = Math.round(gap);
      const vms = Math.round(performance.now() - t1);
      return { r, vr, vms, ms: Math.round(t1 - t0),
        v1: m.verdict([P(0.99)]).blocked, v2: m.verdict([P(0.4), P(0.1)]).blocked, v3: m.verdict([P(0.88), P(0.85), P(0.2), P(0.1), P(0.9), P(0.3)]).blocked, v4: m.verdict([[{ className: 'Sexy', probability: 0.95 }]]).blocked,
        v5: m.verdict([P(0.88), P(0.85), P(0.2), P(0.1), P(0.9), P(0.3)]).review };
    }, [fs.readFileSync(photos[0]).toString('base64'), fs.readFileSync(smallClip).toString('base64')]);
    console.log(`       model ran: ${res.r.ran} (${res.r.where}) in ${res.ms} ms (first load); a 4 s video checked in ${res.vms} ms`);
    assert.equal(res.r.where, 'worker', 'the check runs in a background worker (the screen does not freeze)');
    assert.equal(res.vr.ran, true); assert.equal(res.vr.blocked, false, 'a normal video passes');
    console.log(`       longest screen pause during the video check: ${res.vr.gap} ms`);
    assert.ok(res.vr.gap < 700, `the screen did not freeze during the check (${res.vr.gap} ms)`);
    assert.equal(res.r.ran, true, 'the model loaded and ran in the browser');
    assert.equal(res.r.blocked, false, 'a normal picture passes');
    assert.deepEqual([res.v1, res.v2, res.v3, res.v4], [true, false, false, false], 'only near-certain on most pictures is blocked; unsure goes to review; swimwear passes');
    assert.equal(res.v5, true, 'unsure: posted and sent to admins');
    // a video the check flags is not uploaded
    const before = [...srv.backend.store.docs.keys()].filter((k) => /^videos\/[^/]+$/.test(k)).length;
    const assetsBefore = srv.assets.size;
    await p.evaluate(() => { globalThis.__vemySafetyTest = 'block'; });
    await p.setInputFiles('.drop input[type=file]', smallClip);
    await p.waitForSelector('.up-preview:not([hidden])');
    await p.fill('textarea[name=caption]', 'should not post');
    await p.check('input[name=rights]');
    await p.click('.up-post');
    await p.waitForSelector('text=Community Guidelines don', { timeout: 15000 });
    await shot(p, 'm17-upload-blocked');
    const after = [...srv.backend.store.docs.keys()].filter((k) => /^videos\/[^/]+$/.test(k)).length;
    assert.equal(after, before, 'nothing was posted');
    assert.equal(srv.assets.size, assetsBefore, 'nothing was sent to Cloudinary');
    await p.context().close();
  });

  await step('admin monitor on a phone: reported post waits in Needs review (blurred), badge on Profile and a line in Inbox; Restore; New uploads, Blocked, Strikes', async () => {
    const o = await phone('kimi'); const r1 = await phone('leon'); const r2 = await phone('mona'); const r3 = await phone('nura'); const adm = await phone('jaya');
    for (const [p, n] of [[o, 'kimi'], [r1, 'leon'], [r2, 'mona'], [r3, 'nura'], [adm, 'jaya']]) await signup(p, `${n}@example.test`, n, n.toUpperCase());
    const kimUid = await o.evaluate(async () => (await import('/js/api.js')).store.uid);
    const v = (await call(o, 'POST', '/api/videos', { upload: { public_id: `vemy/videos/${kimUid}/monitor000001`, format: 'mp4', duration: 4, width: 540, height: 960 }, caption: 'report me', privacy: 'public' })).video;
    assert.ok(v?.id, 'posted');
    for (const [p, why] of [[r1, 'sexual'], [r2, 'sexual'], [r3, 'violence']]) await call(p, 'POST', '/api/reports', { targetType: 'video', targetId: v.id, reason: why });
    assert.equal(doc(`videos/${v.id}`).hidden, true, 'hidden at once after 3 reports');
    await call(r1, 'POST', '/api/safety/blocked', { kind: 'video' });
    srv.backend.store.docs.get(`users/${doc('usernames/jaya').uid}`).role = 'admin';
    await adm.goto(`${BASE}/inbox`);
    await adm.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
    await adm.reload();
    await adm.waitForSelector('.adm-line >> text=1 post waiting for your review', { timeout: 10000 });
    await adm.waitForSelector('.tabbar .nav-profile .adm-badge >> text=1');
    await shot(adm, 'm18-admin-inbox-badge');
    await adm.click('.adm-line');
    await adm.waitForSelector('.mon-card');
    assert.match(await adm.textContent('.mon-card'), /Sexual ×2/);
    assert.match(await adm.textContent('.mon-card'), /Violence ×1/);
    assert.equal(await adm.locator('.mon-card .mon-th.blur').count(), 1, 'blurred until tapped');
    await shot(adm, 'm19-admin-needs-review');
    await adm.click('.mon-card button:has-text("Restore")');
    await adm.waitForSelector('#toast >> text=Post restored');
    assert.equal(doc(`videos/${v.id}`).hidden, false);
    assert.equal(doc(`videos/${v.id}`).flags, 0);
    await adm.goto(`${BASE}/admin?tab=uploads`);
    await adm.waitForSelector('.mon-tile >> text=@kimi');
    await shot(adm, 'm20-admin-new-uploads');
    await adm.click('.mon-tile:has-text("@kimi") .mon-hide');
    await adm.waitForSelector('#toast >> text=Post hidden');
    assert.equal(doc(`videos/${v.id}`).hidden, true);
    await adm.click('.mon-tile:has-text("@kimi") .mon-hide');
    await adm.waitForSelector('#toast >> text=Post restored');
    await adm.goto(`${BASE}/admin?tab=blocked`);
    await adm.waitForSelector('.user-row >> text=@leon');
    await shot(adm, 'm21-admin-blocked');
    await adm.goto(`${BASE}/admin?tab=strikes`);
    await adm.waitForSelector('.admin-body .empty-state, .admin-body .user-row');
    for (const p of [o, r1, r2, r3, adm]) await p.context().close();
  });

  await step('Play: choose how long to keep the session', async () => {
    await a.goto(`${BASE}/play/new?activity=relay`);
    await a.waitForSelector('select[name=keep]');
    assert.deepEqual(await a.$$eval('select[name=keep] option', (o) => o.map((x) => x.value)), ['7', '30', '0']);
    assert.equal(await a.inputValue('select[name=keep]'), '30');
    assert.deepEqual(problems, []);
  });
} catch (err) { console.log('Aborted:', err.message); code = 1; } finally {
  const failed = results.filter((r) => !r.ok);
  if (problems.length) console.log('Browser problems:\n  ' + problems.join('\n  '));
  console.log(`\n${results.length - failed.length}/${results.length} steps passed. Screenshots: test/artifacts/`);
  await browser.close(); srv.close();
  process.exit(failed.length || code ? 1 : 0);
}
