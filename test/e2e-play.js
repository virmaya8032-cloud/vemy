// Browser end-to-end test of Play Together (Video Relay, Continue the Story, Two Truths One Lie, Close-up Guess, Challenge & Vote, Our Story,
// sharing consent, Watch Together) against tools/dev-server.js with the real firestore.rules.
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-play.js
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startDevServer } from '../tools/dev-server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = !!process.env.MOBILE; // run every person on a phone-sized screen
const ART = path.join(HERE, MOBILE ? 'artifacts-mobile' : 'artifacts');
fs.mkdirSync(ART, { recursive: true });
const ffmpeg = (args, out) => {
  if (fs.existsSync(out)) return out;
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', ...args, out]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return out;
};
const clip = ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=duration=3:size=360x640:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-c:v', 'libvpx', '-b:v', '500k', '-c:a', 'libopus', '-shortest'], path.join(ART, 'clip3s.webm'));

const srv = await startDevServer({ autoVerify: true });
const BASE = srv.base;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const problems = [];
const results = [];
const pages = [];
function watch(page, label) {
  page.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  if (process.env.DEBUG) page.on('response', (r) => { if (r.status() === 403) console.log('   [403]', label, r.request().method(), r.url().slice(0, 200), (r.request().postData() || '').slice(0, 300)); });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (process.env.DEBUG) console.log('   [dbg]', label, t.slice(0, 400));
    if (/status of 4\d\d|ERR_INTERNET_DISCONNECTED|Failed to fetch|Network error/.test(t)) return;
    problems.push(`[${label}] console: ${t}`);
  });
}
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (err) {
    results.push({ name, ok: false, error: err.message.split('\n')[0] });
    console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 6).join('\n       ')}`);
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(ART, `PFAILED-${results.length}-${i}.png`) }).catch(() => {});
  }
}
async function person(viewport = { width: 1366, height: 900 }, extra = {}) {
  if (MOBILE) { viewport = { width: 390, height: 844 }; extra = { isMobile: true, hasTouch: true, ...extra }; }
  const ctx = await browser.newContext({ viewport, colorScheme: 'dark', permissions: ['camera', 'microphone'], acceptDownloads: true, ...extra });
  const p = await ctx.newPage();
  pages.push(p);
  return p;
}
async function shot(p, n, at = null) {
  if (at) { await p.locator(at).first().evaluate((e) => e.scrollIntoView({ block: 'center' })); await p.waitForTimeout(500); }
  return p.screenshot({ path: path.join(ART, `${n}.png`) });
}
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
  await p.waitForSelector(`.me-card >> text=${name}`, { state: "attached" });
  await p.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
}
async function choose(p, sel, file) {
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click(sel)]);
  await chooser.setFiles(file);
}
async function createRoom(p, activity, title, { story } = {}) {
  await p.goto(`${BASE}/play`);
  await p.click(`.activity-card[data-k=${activity}]`);
  await p.click('.play-create');
  await p.waitForSelector('.new-room form');
  await p.fill('.new-room input[name=title]', title);
  if (story) await p.fill('.new-room textarea[name=story]', story);
  await p.selectOption('.new-room select[name=src]', { label: 'Circle: Family' });
  await p.waitForSelector('.who-list label:has-text("Ben")');
  await p.check('.who-list label:has-text("Ben") input');
  await p.check('.who-list label:has-text("Cai") input');
  if (title === 'Dance relay') await shot(p, 's02-create-room');
  await p.click('.new-room .btn-primary');
  await p.waitForURL(/\/play\/[\w-]+$/);
  return p.url().split('/').pop();
}
async function acceptBoth(id, b, c) {
  for (const p of [b, c]) {
    await p.goto(`${BASE}/play/${id}`);
    await p.click('.host-ctl button:has-text("Accept")');
    await p.waitForSelector('.host-ctl button:has-text("Leave room")');
  }
}
async function confirmClick(p, sel) { await p.click(sel); await p.click(sel.replace(/:has-text\("([^"]+)"\)/, ':has-text("Confirm")')); }

let code = 0;
try {
  const a = await person(); watch(a, 'ana');
  const b = await person(); watch(b, 'ben');
  const c = await person(); watch(c, 'cai');
  let relay;
  await step('setup and lobby: Play Together screen', async () => {
    await signup(a, 'ana@example.test', 'ana', 'Ana');
    await signup(b, 'ben@example.test', 'ben', 'Ben');
    await signup(c, 'cai@example.test', 'cai', 'Cai');
    const fam = (await call(a, 'POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
    await wait(a, 5500);
    const inv = (await call(a, 'POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
    await call(b, 'POST', `/api/invites/${fam}/${inv.id}/accept`);
    await call(c, 'POST', `/api/invites/${fam}/${inv.id}/accept`);
    await a.goto(`${BASE}/`);
    if (MOBILE) await a.click('.tabbar a[data-nav="/play"]'); else await a.click('.side-nav a[data-nav="/play"]');
    await a.waitForSelector('h1 >> text=Play Together');
    assert.equal(await a.textContent('.play-page > p.muted'), 'Choose an activity with friends');
    assert.deepEqual(await a.$$eval('.activity-card strong', (x) => x.map((n) => n.textContent.replace(' ✓', ''))), ['Video Relay', 'Continue the Story', 'Two Truths, One Lie', 'Close-up Guess', 'Challenge & Vote']);
    assert.deepEqual(await a.$$eval('.play-page section h2', (x) => x.map((n) => n.textContent)), ['Invitations', 'Active rooms', 'Completed sessions']);
    await shot(a, 'p01-lobby');
  });

  await step('Video Relay: create, invite, accept, start; organiser records the opening clip', async () => {
    relay = await createRoom(a, 'relay', 'Dance relay');
    await b.goto(`${BASE}/play`);
    await b.waitForSelector('.pl-inv .play-card >> text=Dance relay');
    await b.click('.pl-inv .pc-accept');
    await b.waitForURL(new RegExp(`/play/${relay}$`));
    await c.goto(`${BASE}/play/${relay}`);
    await c.click('.host-ctl button:has-text("Accept")');
    await a.goto(`${BASE}/play/${relay}`);
    await a.click('.host-ctl button:has-text("Start")');
    await a.waitForSelector('.yt-title >> text=Your turn');
    await a.click('.cs-rec');
    await a.waitForSelector('.rec-box');
    await wait(a, 600);
    await a.click('.rec-go'); await wait(a, 2000); await a.click('.rec-go');
    await a.waitForSelector('.clip-submit .cf-ready:not([hidden])');
    await a.click('.cs-send');
    await a.waitForSelector('.up-audience >> text=Waiting for');
    assert.equal(doc(`rooms/${relay}`).turn, 1);
  });

  await step('next turn: last 3 seconds + last-frame guide; failed upload keeps the clip; retry; turn moves only after saving', async () => {
    await b.goto(`${BASE}/play/${relay}`);
    await b.waitForSelector('.yt-title >> text=Your turn');
    await b.waitForSelector('.relay-prev video');
    await b.waitForFunction(() => { const v = document.querySelector('.relay-prev video'); return v && Number.isFinite(v.duration) && v.currentTime >= Math.max(0, v.duration - 3.2); }, null, { timeout: 15000 });
    await b.click('.cs-rec');
    await b.waitForSelector('.rec-overlay');
    await wait(b, 800); await shot(b, 's04-record-overlay');
    await b.uncheck('.rec-ov');
    assert.equal(await b.locator('.rec-overlay').isHidden(), true);
    await b.keyboard.press('Escape');
    await choose(b, '.cs-file', clip);
    await b.waitForSelector('.clip-submit .cf-ready:not([hidden])');
    await b.context().setOffline(true);
    await b.click('.cs-send');
    await b.waitForSelector('.clip-submit .form-error >> text=retry');
    assert.equal(doc(`rooms/${relay}`).turn, 1, 'turn did not move');
    await b.context().setOffline(false);
    await b.reload();
    await b.waitForSelector('.cf-draft >> text=unsubmitted clip');
    await b.click('.cf-draft .d-use');
    await b.waitForSelector('.clip-submit .cf-ready:not([hidden])');
    await wait(b, 3200);
    await b.click('.cs-send');
    await b.waitForSelector('.up-audience >> text=Waiting for');
    assert.equal(doc(`rooms/${relay}`).turn, 2);
    await c.goto(`${BASE}/play/${relay}`);
    await c.waitForSelector('.yt-title >> text=Your turn');
    await shot(c, 'p02-relay-your-turn');
    await c.waitForSelector('.cs-file'); await c.locator('.clip-submit').scrollIntoViewIfNeeded(); await shot(c, 's03-your-turn-buttons');
  });

  await step('host skips the last turn explicitly -> Our Story with real sequential playback and a real exported file', async () => {
    await a.goto(`${BASE}/play/${relay}`);
    await confirmClick(a, '.host-ctl button:has-text("Skip turn")');
    await a.waitForSelector('.os-title >> text=Our Story');
    assert.equal(await a.textContent('.os-sub'), '2 clips · 1 turn skipped');
    await a.waitForSelector('.os-thumb >> nth=1');
    await a.click('.os-playall');
    await a.waitForFunction(() => { const v = document.querySelector('.os-main'); return v && v.currentTime > 0.3 && !v.paused; }, null, { timeout: 15000 });
    await a.waitForFunction(() => document.querySelector('.os-now')?.textContent.startsWith('Clip 2 of 2'), null, { timeout: 15000 });
    await a.click('.os-save');
    await a.waitForSelector('.os-out .cb-result >> text=One video file', { timeout: 30000 });
    await shot(a, 'p03-our-story'); await shot(a, 's05-our-story', '.os-playall');
  });

  await step('sharing consent: every contributor approves the exact version; a new request resets approvals; then publish', async () => {
    await a.click('.os-consent');
    await a.selectOption('.modal select[name=aud]', 'circle');
    await a.click('.modal .btn-primary');
    await a.waitForSelector('.consent-box >> text=Sharing request · version 1');
    await b.goto(`${BASE}/play/${relay}`);
    await b.click('.consent-box button:has-text("Approve version 1")');
    await b.waitForSelector('.consent-box button:has-text("I approve")');
    // a new request (different clips) asks everyone again
    await a.reload();
    await a.click('.os-consent');
    await a.uncheck('.modal input[name=cl] >> nth=1');
    await a.selectOption('.modal select[name=aud]', 'circle');
    await a.click('.modal .btn-primary');
    await a.waitForSelector('.consent-box >> text=version 2');
    assert.equal(Object.keys(doc(`rooms/${relay}`).consent).length, 0, 'approvals reset');
    await a.click('.os-consent');
    await a.selectOption('.modal select[name=aud]', 'circle');
    await a.click('.modal .btn-primary');
    await a.waitForSelector('.consent-box >> text=version 3');
    await a.click('.consent-box button:has-text("Approve version 3")');
    await b.reload();
    await b.click('.consent-box button:has-text("Approve version 3")');
    await a.reload();
    await a.waitForSelector('.consent-box >> text=Everyone approved');
    await shot(a, 's10-consent-approved', '.consent-box');
    await a.click('.os-save');
    await a.waitForSelector('.os-publish', { timeout: 30000 });
    await a.click('.os-publish');
    await a.waitForSelector('.up-preview:not([hidden])');
    await a.waitForSelector('.up-audience >> text=Audience: Circle - Family.');
    await a.check('input[name=rights]');
    await a.click('.up-post');
    await a.waitForURL(/\/video\/[\w-]+$/, { timeout: 30000 });
    const vid = doc(`videos/${a.url().split('/').pop()}`);
    assert.deepEqual([vid.roomId, vid.privacy], [relay, 'circle']);
  });

  await step('Watch Together: the host leads play/pause/clip; a member follows', async () => {
    await a.goto(`${BASE}/play/${relay}`);
    await a.click('.wt-go');
    await a.waitForSelector('.wt-state >> text=You are leading');
    await b.goto(`${BASE}/play/${relay}`);
    await b.click('.wt-go');
    await a.click('.os-thumb >> nth=1');
    await b.waitForFunction(() => document.querySelector('.os-now')?.textContent.startsWith('Clip 2 of 2'), null, { timeout: 15000 });
    await b.waitForSelector('.wt-state >> text=Following the host · playing');
    await b.locator('.wt-state').scrollIntoViewIfNeeded(); await shot(b, 's11-watch-together');
    await a.$eval('.os-main', (v) => v.pause());
    await b.waitForSelector('.wt-state >> text=paused', { timeout: 10000 });
    assert.equal(await b.$eval('.os-main', (v) => v.paused), true);
  });

  await step('Close-up Guess: the player saves the answer (secret), records; guessers see the clip without its last 2 seconds; hidden guesses; reveal; right guesses scored', async () => {
    await wait(a, 10_200);
    const g = await createRoom(a, 'closeup', 'What is it?');
    await acceptBoth(g, b, c);
    await a.goto(`${BASE}/play/${g}`);
    await a.click('.host-ctl button:has-text("Start")');
    await a.fill('.cu-ans input[name=a]', 'Coconut grater');
    await a.click('.cu-ans .btn-primary');
    await a.waitForSelector('.secret-prompt >> text=Coconut grater');
    await shot(a, 's06-closeup-player', '.secret-prompt');
    await b.goto(`${BASE}/play/${g}`);
    await b.waitForSelector('.guess-round');
    assert.ok(!(await b.textContent('.room-page')).includes('Coconut'), 'the answer is not on the guesser\'s page');
    await choose(a, '.cs-file', clip);
    await a.waitForSelector('.clip-submit .cf-ready:not([hidden])', { timeout: 20000 });
    await a.click('.cs-send');
    await a.waitForSelector('.act-clip video');
    await b.reload();
    await b.waitForSelector('.act-clip >> text=The last 2 seconds');
    // the guesser's player stops before the reveal
    const stop = await b.$eval('.act-clip video', async (v) => {
      await new Promise((r) => (v.readyState >= 1 ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
      const d = Number.isFinite(v.duration) ? v.duration : 4;
      v.muted = true; v.currentTime = Math.max(0, d - 2.5); await v.play().catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      return { t: v.currentTime, d };
    });
    assert.ok(stop.t < stop.d - 2 + 0.3, `stopped before the last 2 s (${JSON.stringify(stop)})`);
    await b.fill('.guess-form input[name=g]', 'a coconut grater');
    await b.click('.guess-form .btn-primary');
    await b.waitForSelector('.guess-form >> text=Your guess (you can change it)');
    await c.goto(`${BASE}/play/${g}`);
    await c.fill('.guess-form input[name=g]', 'Hair brush');
    await c.click('.guess-form .btn-primary');
    await c.waitForSelector('.guess-form >> text=Your guess (you can change it)');
    assert.ok(!(await c.textContent('.room-page')).includes('coconut'), 'other guesses hidden');
    await shot(c, 's07-closeup-guesser', '.guess-form');
    await a.reload();
    await a.click('button:has-text("Close round & reveal answer")');
    await b.reload();
    await b.waitForSelector('.gr-round h3 >> text=Coconut grater');
    await b.waitForSelector('.gr-guesses li:has-text("coconut") >> text=✓ right');
    await b.waitForSelector('.score-board >> text=Ben');
    await shot(b, 's08-closeup-results', '.gr-round');
    await a.reload();
    await a.click('button:has-text("Next round")');
    await a.waitForSelector('.guess-round h2 >> text=Ben films something close up');
  });

  await step('Two Truths, One Lie: the player picks the lie, records; others pick 1-3 (hidden); reveal with who fooled whom', async () => {
    await wait(a, 10_200);
    const g = await createRoom(a, 'truths', 'Family secrets');
    await acceptBoth(g, b, c);
    await a.goto(`${BASE}/play/${g}`);
    await a.click('.host-ctl button:has-text("Start")');
    await a.click('.tt-n[data-n="3"]');
    await a.waitForSelector('.secret-prompt >> text=statement 3');
    await choose(a, '.cs-file', clip);
    await a.waitForSelector('.clip-submit .cf-ready:not([hidden])', { timeout: 20000 });
    await a.click('.cs-send');
    await a.waitForSelector('.act-clip video');
    for (const [p, n] of [[b, '3'], [c, '1']]) {
      await p.goto(`${BASE}/play/${g}`);
      await p.click(`.tt-g[data-n="${n}"]`);
      await p.waitForSelector(`.tt-g[data-n="${n}"][aria-pressed=true]`);
    }
    await shot(c, 's09-truths-vote', '.tt-vote');
    await a.reload();
    await a.click('button:has-text("Close round & reveal answer")');
    await c.reload();
    await c.waitForSelector('.gr-round h3 >> text=lie was statement 3');
    await c.waitForSelector('text=fooled 1 of 2');
    const board = await c.textContent('.score-board');
    assert.match(board, /Ana · 1 point/); assert.match(board, /Ben · 1 point/);
    await shot(c, 's10-truths-results', '.gr-round');
  });

  await step('Challenge & Vote: the challenge, everyone sends a clip, host opens voting, votes (not for yourself), results with the winner, then Our Story', async () => {
    await wait(a, 10_200);
    await a.goto(`${BASE}/play`);
    await a.click('.activity-card[data-k=challenge]');
    await a.click('.play-create');
    await a.waitForSelector('.new-room form');
    await a.click('.ch-ideas .chip >> nth=0');
    assert.match(await a.inputValue('.new-room textarea[name=story]'), /fried egg/);
    const g = await createRoom(a, 'challenge', 'Egg challenge', { story: 'Decorate a fried egg as beautifully as you can' });
    await acceptBoth(g, b, c);
    await a.goto(`${BASE}/play/${g}`);
    await a.click('.host-ctl button:has-text("Start")');
    await a.waitForSelector('.challenge >> text=fried egg');
    assert.equal(await a.locator('.ch-host button:has-text("Start voting")').isDisabled(), true, 'needs 2 clips');
    for (const p of [b, c]) {
      await p.goto(`${BASE}/play/${g}`);
      await choose(p, '.cs-file', clip);
      await p.waitForSelector('.clip-submit .cf-ready:not([hidden])', { timeout: 20000 });
      await p.click('.cs-send');
      await p.waitForSelector('.secret-prompt >> text=Your clip is in');
    }
    await shot(c, 's11-challenge-sent', '.challenge');
    await a.reload();
    await a.click('.ch-host button:has-text("Start voting")');
    await a.waitForSelector('.ch-card');
    assert.equal(await a.locator('.ch-card').count(), 2);
    await a.click('.ch-card:has-text("Cai") button:has-text("Vote")');
    await a.waitForSelector('.ch-card:has-text("Cai") button:has-text("Your vote")');
    await b.reload();
    assert.equal(await b.locator('.ch-card:has-text("Ben") button').count(), 0, 'no vote button on your own clip');
    await b.click('.ch-card:has-text("Cai") button:has-text("Vote")');
    await c.reload();
    await c.click('.ch-card:has-text("Ben") button:has-text("Vote")');
    await shot(c, 's12-challenge-voting', '.ch-grid');
    await a.reload();
    await a.click('.challenge button:has-text("Show the results")');
    await b.reload();
    await b.waitForSelector('.ch-card.winner >> text=Cai');
    assert.match(await b.textContent('.ch-card.winner'), /2 votes/);
    await shot(b, 's13-challenge-results', '.ch-grid');
    await confirmClick(a, '.host-ctl button:has-text("End session")');
    await a.waitForSelector('.our-story');
  });

  await step('Continue the Story: story idea, earlier chapters as context, host ends, Our Story', async () => {
    await wait(a, 10_200);
    const s = await createRoom(a, 'story', 'The lost cat', { story: 'A cat goes missing on Hari Raya morning' });
    await acceptBoth(s, b, c);
    await a.goto(`${BASE}/play/${s}`);
    await a.click('.host-ctl button:has-text("Start")');
    await choose(a, '.cs-file', clip);
    await a.click('.cs-send');
    await a.waitForSelector('.up-audience >> text=Waiting for');
    await b.goto(`${BASE}/play/${s}`);
    await b.waitForSelector('.sp-idea >> text=A cat goes missing');
    await b.waitForSelector('.chapter-list video'); await wait(b, 800);
    await shot(b, 's09-story-chapters', '.sp-idea');
    await choose(b, '.cs-file', clip);
    await b.click('.cs-send');
    await b.waitForSelector('.up-audience >> text=Waiting for');
    await a.reload();
    await confirmClick(a, '.host-ctl button:has-text("End session")');
    await a.waitForSelector('.os-sub >> text=2 clips');
    await shot(a, 's12-story-our-story', '.os-thumb');
  });

  await step('mobile: Play reachable, lobby fits; no browser errors', async () => {
    const m = await person({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
    watch(m, 'mobile');
    await signup(m, 'dee@example.test', 'dee', 'Dee');
    await m.goto(`${BASE}/`);
    await m.click('.tabbar a[data-nav="/play"]');
    await m.waitForSelector('h1 >> text=Play Together');
    assert.ok(await m.$eval('.tabbar a[data-nav="/play"]', (x) => x.classList.contains('on')), 'Play tab highlighted');
    await m.click('.m-messages');
    await m.waitForURL(/\/messages/);
    await m.goBack();
    await m.waitForSelector('h1 >> text=Play Together');
    const sizes = await m.$$eval('.tabbar a', (x) => x.map((n) => Math.round(n.getBoundingClientRect().width)));
    assert.ok(sizes.every((w) => w >= 44), `every tab at least 44px wide: ${sizes}`);
    assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await shot(m, 'p05-mobile-lobby');
    assert.deepEqual(problems, []);
  });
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
