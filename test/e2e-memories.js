// Browser end-to-end test of the Memories features (Group Memories, Collaborative Memory Video,
// One Photo - Many Stories, Growing Memories, Questions for your future self, Moment Mosaic) and
// Interactive Story Points, against tools/dev-server.js (real firestore.rules, fake camera/mic).
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-memories.js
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
const clip = ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=duration=3:size=360x640:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-c:v', 'libvpx', '-b:v', '500k', '-c:a', 'libopus', '-shortest'], path.join(ART, 'clip3s.webm'));
const fixture = ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=duration=6:size=540x960:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6',
  '-c:v', 'libvpx', '-b:v', '800k', '-c:a', 'libopus', '-shortest'], path.join(ART, 'fixture.webm'));
const photo = (c, t) => ffmpeg(['-f', 'lavfi', '-i', `color=c=${c}:size=1200x900,drawtext=text='${t}':fontcolor=white:fontsize=110:x=(w-tw)/2:y=(h-th)/2`, '-frames:v', '1'], path.join(ART, `m-${c}.png`));
const pRed = photo('red', 'Kampung 1998');
const pGreen = photo('green', 'Chapter 1');
const pBlue = photo('blue', 'Chapter 2');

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
    if (/status of 4\d\d|net::ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(t) || (expected && expected.test(t))) return;
    problems.push(`[${label}] console: ${t}`);
  });
  page.on('dialog', (d) => d.accept(page.__prompt || 'Tok Wan'));
}
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (err) {
    results.push({ name, ok: false, error: err.message.split('\n')[0] });
    console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 6).join('\n       ')}`);
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(ART, `MFAILED-${results.length}-${i}.png`), fullPage: true }).catch(() => {});
  }
}
async function person(viewport = { width: 1366, height: 900 }) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'dark', permissions: ['camera', 'microphone'], acceptDownloads: true });
  const p = await ctx.newPage();
  pages.push(p);
  return p;
}
const shot = (p, n) => p.screenshot({ path: path.join(ART, `${n}.png`), fullPage: true });
const doc = (p) => { const d = srv.backend.store.docs.get(p); return d && structuredClone(d); };
const call = (p, method, url, body) => p.evaluate(async ([m, u, b]) => { const { api } = await import('/js/api.js'); return api(m, u, b); }, [method, url, body]);
const wait = (p, ms) => p.waitForTimeout(ms);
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
async function chooseFileIn(p, clickSel, file) {
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click(clickSel)]);
  await chooser.setFiles(file);
}
async function recordClip(p, scope, kind = 'video', seconds = 2) {
  await p.click(`${scope} .cf-rec-${kind}`);
  await p.waitForSelector('.rec-box');
  await wait(p, 600);
  await p.click('.rec-go');
  await wait(p, seconds * 1000);
  await p.click('.rec-go');
  await p.waitForSelector('.rec-box', { state: 'detached' });
  await p.waitForSelector(`${scope} .cf-ready:not([hidden])`);
}
async function newMemory(p, circleId, type, title, { pick = [] } = {}) {
  await p.goto(`${BASE}/circles/${circleId}`);
  await p.click('[data-tab=memories]');
  await p.click(`.memory-new a[href*="type=${type}"]`);
  await p.fill('.new-memory input[name=title]', title);
  for (const name of pick) await p.check(`.member-picks label:has-text("${name}") input`);
  await p.click('.new-memory .btn-primary');
  await p.waitForURL(/\/memories\/[\w-]+$/);
  return p.url().split('/').pop();
}

let code = 0;
try {
  const a = await person(); watch(a, 'ana');
  const b = await person(); watch(b, 'ben', /Hidden until the reveal|not available/);
  const c = await person(); watch(c, 'cai', /Hidden until the reveal|not available/);
  let fam;
  await step('setup: three people, one Circle', async () => {
    await signup(a, 'ana@example.test', 'ana', 'Ana');
    await signup(b, 'ben@example.test', 'ben', 'Ben');
    await signup(c, 'cai@example.test', 'cai', 'Cai');
    fam = (await call(a, 'POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
    await wait(a, 5500);
    const inv = (await call(a, 'POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
    await call(b, 'POST', `/api/invites/${fam}/${inv.id}/accept`);
    await call(c, 'POST', `/api/invites/${fam}/${inv.id}/accept`);
  });

  let g;
  await step('Group Memory: invite, record an answer with the camera, answers hidden until reveal', async () => {
    g = await newMemory(a, fam, 'group', 'Our funniest school memory', { pick: ['Ben', 'Cai'] });
    await b.goto(`${BASE}/memories/${g}`);
    await b.waitForSelector('h2 >> text=Your answer');
    await recordClip(b, '.my-answer');
    await b.click('.my-answer .cf-send');
    await b.waitForSelector('.my-answer >> text=Only you can see it until the reveal');
    assert.equal(doc(`projects/${g}`).status[await b.evaluate(async () => (await import('/js/api.js')).store.uid)], 'submitted');
    await shot(b, 'm01-group-my-answer');
    // Cai sees that Ben answered, not the answer
    await c.goto(`${BASE}/memories/${g}`);
    await c.waitForSelector('.participants .member-row:has-text("Ben") >> text=Answered');
    assert.equal(await c.locator('.answer-grid').count(), 0);
    const peek = await call(c, 'GET', `/api/memories/${g}/contribs/${doc(`usernames/ben`).uid}/media`).catch((e) => e.message);
    assert.match(String(peek), /Hidden until the reveal|not available/);
    await c.click('.g-decline');
    await c.waitForSelector('text=You declined.');
  });

  await step('failed upload keeps a draft on the device; retry after reload succeeds', async () => {
    await a.goto(`${BASE}/memories/${g}`);
    assert.equal(await a.locator('.g-reveal').isDisabled(), true, 'cannot reveal before everyone answered');
    await chooseFileIn(a, '.my-answer .cf-file', clip);
    await a.waitForSelector('.my-answer .cf-ready:not([hidden])');
    await a.context().setOffline(true);
    await a.click('.my-answer .cf-send');
    await a.waitForSelector('.my-answer .form-error >> text=retry');
    await a.context().setOffline(false);
    await a.reload();
    await a.waitForSelector('.cf-draft >> text=unsent');
    await a.click('.cf-draft .d-use');
    await a.waitForSelector('.my-answer .cf-ready:not([hidden])');
    await wait(a, 3200);
    await a.click('.my-answer .cf-send');
    await a.waitForSelector('.my-answer >> text=Only you can see it until the reveal');
  });

  await step('early reveal once everyone answered or declined; grid with individual and sequential playback', async () => {
    await a.reload();
    await a.waitForSelector('.g-reveal:not([disabled])');
    await a.click('.g-reveal');
    await a.waitForSelector('.answer-grid .contrib-card >> nth=1');
    await c.goto(`${BASE}/memories/${g}`);
    await c.waitForSelector('.answer-grid .contrib-card >> nth=1');
    await c.waitForFunction(() => [...document.querySelectorAll('.answer-grid video')].length === 2 && [...document.querySelectorAll('.answer-grid video')].every((v) => v.src.startsWith('blob:')), null, { timeout: 15000 });
    await c.click('.cb-play');
    await c.waitForSelector('.playlist >> text=Playlist (not a single video file)');
    await shot(c, 'm02-group-revealed');
    await c.keyboard.press('Escape');
    // consent: sharing outside the Circle needs Ana and Ben (Cai declined)
    await a.reload();
    await a.waitForSelector('.consent-box button:has-text("Allow sharing outside")[disabled]');
    await a.click('.consent-box button:has-text("I approve")');
    await b.goto(`${BASE}/memories/${g}`);
    await b.click('.consent-box button:has-text("I approve")');
    await a.reload();
    await a.click('.consent-box button:has-text("Allow sharing outside")');
    await a.waitForSelector('text=Everyone approved');
  });

  let collab;
  await step('Collaborative Memory Video: photos + clips, reorder, real combined video, finalise', async () => {
    await wait(a, 10_200);
    collab = await newMemory(a, fam, 'collab', 'Wedding day');
    await b.goto(`${BASE}/memories/${collab}`);
    await chooseFileIn(b, '.contrib-form .cf-file', pGreen);
    await b.fill('.contrib-form [name=caption]', 'Rings');
    await b.click('.contrib-form .cf-send');
    await b.waitForSelector('.contrib-card >> text=Rings');
    await c.goto(`${BASE}/memories/${collab}`);
    await chooseFileIn(c, '.contrib-form .cf-file', clip);
    await c.click('.contrib-form .cf-send');
    await c.waitForSelector('.contrib-card >> nth=1');
    await a.goto(`${BASE}/memories/${collab}`);
    await a.waitForSelector('text=2 contributions from 2 people');
    await a.click('.contrib-list li:nth-child(2) .up');
    await a.waitForFunction(() => document.querySelector('.contrib-list li:first-child .cc-head')?.textContent.includes('Cai'));
    await a.click('.cb-make');
    await a.waitForSelector('.cb-result video', { timeout: 30000 });
    assert.match(await a.textContent('.cb-result'), /Video file · [\d.]+ MB · 720×1280/);
    await shot(a, 'm03-collab-export');
    await a.click('button:has-text("Finalise")');
    await a.waitForSelector('text=finalised');
    await b.goto(`${BASE}/memories/${collab}`);
    assert.equal(await b.locator('.contrib-form').count(), 0, 'no more additions');
  });

  await step('One Photo, Many Stories: manual marker, recorded voice story, accessible list', async () => {
    await wait(a, 10_200);
    const ph = await newMemory(a, fam, 'photo', 'Kampung 1998');
    await chooseFileIn(a, '.contrib-form .cf-file', pRed);
    await a.click('.contrib-form .cf-send');
    await a.waitForSelector('.photo-stage img');
    a.__prompt = 'Tok Wan';
    await a.click('.ps-add');
    await a.click('.photo-stage', { position: { x: 200, y: 150 } });
    await a.waitForSelector('.ps-marker >> text=Tok Wan');
    await b.goto(`${BASE}/memories/${ph}`);
    await b.click('.ps-marker');
    await recordClip(b, '.marker-box', 'audio', 2);
    await b.click('.marker-box .cf-send');
    await b.waitForSelector('.ps-group:has-text("Tok Wan") audio');
    await c.goto(`${BASE}/memories/${ph}`);
    await c.waitForSelector('.ps-group h3 >> text=(1)');
    await c.click('.ps-marker');
    await c.waitForSelector('.marker-box audio');
    await shot(c, 'm04-photo-stories');
    await c.keyboard.press('Escape');
  });

  await step('Growing Memory: dated chapters, compare two, recap video', async () => {
    await wait(a, 10_200);
    const gr = await newMemory(a, fam, 'growing', 'Our mango tree');
    await a.fill('.ch-date', '2024-01-01');
    await chooseFileIn(a, '.contrib-form .cf-file', pGreen);
    await a.fill('.contrib-form [name=caption]', 'Planted');
    await a.click('.contrib-form .cf-send');
    await a.waitForSelector('.chapters .contrib-card >> text=Planted');
    await wait(a, 3200);
    await a.fill('.ch-date', '2026-06-01');
    await chooseFileIn(a, '.contrib-form .cf-file', pBlue);
    await a.fill('.contrib-form [name=caption]', 'First fruit');
    await a.click('.contrib-form .cf-send');
    await a.waitForSelector('.chapters .contrib-card >> text=First fruit');
    const firstDate = await a.textContent('.chapters li:first-child .cc-head small');
    assert.match(firstDate, /2024/);
    await a.check('.chapters li:nth-child(1) .cmp');
    await a.check('.chapters li:nth-child(2) .cmp');
    await a.click('.g-compare');
    await a.waitForSelector('.compare figure >> nth=1');
    await shot(a, 'm05-growing-compare');
    await a.keyboard.press('Escape');
    await a.click('.cb-make');
    await a.waitForSelector('.cb-result video, .combine-box .form-error:not([hidden])', { timeout: 30000 });
    const err = await a.$eval('.combine-box .form-error', (e) => (e.hidden ? '' : e.textContent));
    assert.equal(err, '', err);
  });

  await step('Question for your future self: private answer, calendar reminder, change date', async () => {
    await wait(a, 10_200);
    await a.goto(`${BASE}/memories/new?type=future`); // not linked from Create or Play any more
    await a.fill('.new-memory input[name=title]', 'What makes you happy?');
    await a.click('.new-memory .btn-primary');
    await a.waitForURL(/\/memories\/[\w-]+$/);
    const fid = a.url().split('/').pop();
    await recordClip(a, '.contrib-form');
    await a.click('.contrib-form .cf-send');
    await a.waitForSelector('text=is saved privately');
    const [dl] = await Promise.all([a.waitForEvent('download'), a.click('.f-ics')]);
    assert.equal(dl.suggestedFilename(), 'vemy-reminder.ics');
    await a.fill('.f-change input', '2027-12-31');
    await a.click('.f-save');
    await a.waitForSelector('text=Revisit on');
    assert.equal(new Date(doc(`projects/${fid}`).revisitAt.__ts).getFullYear(), 2027);
    const peek = await call(b, 'GET', `/api/memories/${fid}`).catch((e) => e.message);
    assert.match(String(peek), /not available/);
    await shot(a, 'm06-future');
  });

  await step('Moment Mosaic: voluntary responses shown as a mosaic', async () => {
    await wait(a, 10_200);
    const m = await newMemory(a, fam, 'mosaic', 'Show us the sky where you are today');
    await b.goto(`${BASE}/memories/${m}`);
    await chooseFileIn(b, '.contrib-form .cf-file', pBlue);
    await b.click('.contrib-form .cf-send');
    await b.waitForSelector('.mosaic-tile');
    await c.goto(`${BASE}/memories/${m}`);
    await c.waitForSelector('.mosaic-tile img');
    await c.click('.mosaic-tile');
    await c.waitForSelector('.modal .contrib-card img');
    await shot(c, 'm07-mosaic');
  });

  await step('Interactive Story Points: add a note at a moment; opening it pauses the video; list alternative', async () => {
    await a.goto(`${BASE}/upload`);
    await a.setInputFiles('.drop input[type=file]', fixture);
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.fill('textarea[name=caption]', 'Our trip');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    await a.waitForSelector('.sp-add');
    await a.click('.sp-add');
    await a.fill('.sp-form [name=caption]', 'This is where we stopped for durian');
    await a.click('.sp-form .btn-primary');
    await a.waitForSelector('.sp-item >> text=durian', { timeout: 15000 });
    const url = a.url();
    await c.goto(url);
    await c.waitForSelector('.sp-item >> text=durian');
    await c.waitForFunction(() => { const v = document.querySelector('.vcard video'); return v && v.currentTime > 0.3; }, null, { timeout: 15000 });
    await c.click('.sp-item');
    await c.waitForSelector('.sp-note >> text=durian');
    assert.equal(await c.$eval('.vcard video', (v) => v.paused), true, 'video paused');
    await shot(c, 'm08-story-point');
  });

  await step('no browser errors', async () => { assert.deepEqual(problems, []); });
} catch (err) {
  console.log('Aborted:', err.message);
  code = 1;
} finally {
  const failed = results.filter((r) => !r.ok);
  if (problems.length) console.log('Browser problems:\n  ' + problems.join('\n  '));
  console.log(`\n${results.length - failed.length}/${results.length} steps passed. Screenshots: test/artifacts/`);
  await browser.close();
  srv.close();
  process.exit(failed.length || code ? 1 : 0);
}
