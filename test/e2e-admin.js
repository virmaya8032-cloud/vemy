// Browser test of the admin panel: Dashboard charts, Unsure list, Posts search + bulk actions, Users,
// Safety stats and Announcements, on a phone and on a computer, against tools/dev-server.js.
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-admin.js
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startDevServer } from '../tools/dev-server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = path.join(HERE, 'artifacts');
fs.mkdirSync(ART, { recursive: true });
const srv = await startDevServer({ autoVerify: true });
const BASE = srv.base;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true });
const problems = []; const results = [];
async function open(label, phone = true) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' } : { viewport: { width: 1366, height: 900 }, colorScheme: 'dark' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(`[${label}] console: ${m.text()}`); });
  return p;
}
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (err) {
    results.push({ name, ok: false }); console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 6).join('\n       ')}`);
  }
}
const shot = (p, n) => p.screenshot({ path: path.join(ART, `${n}.png`), fullPage: false });
const doc = (k) => { const d = srv.backend.store.docs.get(k); return d && structuredClone(d); };
const call = (p, m, u, b) => p.evaluate(async ([m, u, b]) => { const { api } = await import('/js/api.js'); try { return await api(m, u, b); } catch (e) { return { error: e.message, status: e.status }; } }, [m, u, b]);
async function signup(p, username) {
  await p.goto(`${BASE}/login?mode=register`);
  await p.fill('.auth-form input[name=email]', `${username}@example.test`); await p.fill('.auth-form input[name=password]', 'rahsia123');
  await p.fill('.auth-form input[name=username]', username); await p.fill('.auth-form input[name=displayName]', username.toUpperCase());
  await p.click('.auth-form button[type=submit]');
  await p.waitForSelector(`.me-card >> text=${username.toUpperCase()}`, { state: 'attached' });
  await p.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
}
const uidOf = (name) => doc(`usernames/${name}`).uid;
let n = 0;
const post = async (p, name, caption) => {
  await new Promise((r) => { setTimeout(r, 0); });
  srv.backend.store.docs.delete(`users/${uidOf(name)}/private/limits`); // no waiting between test posts
  return (await call(p, 'POST', '/api/videos', { upload: { public_id: `vemy/videos/${uidOf(name)}/adm${String(++n).padStart(6, '0')}`, format: 'mp4', duration: 4, width: 540, height: 960 }, caption, privacy: 'public' })).video;
};

let code = 0;
try {
  const adm = await open('admin', true); const ali = await open('ali'); const bob = await open('bob');
  let cats = []; let unsure; let top;
  await step('setup: three accounts, posts, a report and an unsure post', async () => {
    await signup(adm, 'boss'); await signup(ali, 'ali'); await signup(bob, 'bob');
    srv.backend.store.docs.get(`users/${uidOf('boss')}`).role = 'admin';
    await adm.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
    cats = [await post(ali, 'ali', 'sleepy cat #cats'), await post(ali, 'ali', 'cat jumps #cats')];
    unsure = await post(bob, 'bob', 'family dinner');
    top = await post(bob, 'bob', 'most watched clip');
    srv.backend.store.docs.get(`videos/${top.id}`).views = 999;
    const r = await call(bob, 'POST', '/api/reports', { targetType: 'video', targetId: cats[0].id, reason: 'spam' });
    assert.ok(r.ok, r.error);
    srv.backend.store.docs.delete(`users/${uidOf('bob')}/private/limits`);
    assert.ok((await call(bob, 'POST', '/api/safety/blocked', { kind: 'check', videoId: unsure.id })).ok);
  });

  await step('Dashboard opens first: totals, three 30-day charts with a readout, most watched this week', async () => {
    await adm.goto(`${BASE}/admin`);
    await adm.waitForSelector('.chart-svg');
    assert.equal(await adm.locator('figure.chart').count(), 3);
    assert.match(await adm.textContent('.chart-grid-3'), /New accounts.*Uploads.*Reports/s);
    await adm.locator('.chart-grid-3 figure').nth(1).locator('.chart-col').last().click();
    assert.match(await adm.locator('.chart-grid-3 figure').nth(1).locator('.chart-read').textContent(), /: \d+ posts/);
    assert.match(await adm.textContent('.top-list li:first-child'), /most watched clip/);
    // nothing sticks out sideways on a phone
    assert.ok(await adm.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll');
    await shot(adm, 'a01-admin-dashboard-phone');
  });

  await step('Unsure: the post is listed blurred; OK takes it off', async () => {
    await adm.goto(`${BASE}/admin?tab=unsure`);
    await adm.waitForSelector('.mon-card >> text=@bob');
    assert.equal(await adm.locator('.mon-card .mon-th.blur').count(), 1);
    await shot(adm, 'a02-admin-unsure');
    await adm.click('.mon-card .u-ok');
    await adm.waitForSelector('#toast >> text=Taken off the list');
    await adm.waitForSelector('.empty-state >> text=All checked');
    assert.equal(doc(`videos/${unsure.id}`).hidden, false);
  });

  await step('Posts: #hashtag search, select all, bulk Hide, then Reported filter', async () => {
    await adm.goto(`${BASE}/admin?tab=posts`);
    await adm.fill('.adm-find input', '#cats');
    await adm.click('.adm-find button');
    await adm.waitForFunction(() => document.querySelectorAll('.mon-tile.pick').length === 2);
    await adm.check('.bulk-all input');
    assert.match(await adm.textContent('.bulk-n'), /2 selected/);
    await shot(adm, 'a03-admin-posts-selected');
    await adm.click('.b-hide');
    await adm.waitForSelector('#toast >> text=Hidden: 2 posts');
    for (const v of cats) assert.equal(doc(`videos/${v.id}`).hidden, true);
    // hiding settles the open reports on those posts; a new report shows under Reported
    srv.backend.store.docs.delete(`users/${uidOf('ali')}/private/limits`);
    assert.ok((await call(ali, 'POST', '/api/reports', { targetType: 'video', targetId: top.id, reason: 'hate' })).ok);
    await adm.goto(`${BASE}/admin?tab=posts&filter=reported`);
    await adm.waitForSelector('.mon-tile.pick');
    assert.equal(await adm.locator('.mon-tile.pick').count(), 1);
  });

  await step('Users: search, open a person, give Verified; email search explained', async () => {
    await adm.goto(`${BASE}/admin?tab=people`);
    assert.match(await adm.textContent('.admin-body'), /search by email is not possible/);
    await adm.fill('.adm-find input', 'al');
    await adm.click('.adm-find button');
    await adm.waitForSelector('.user-row >> text=@ali');
    await adm.click('.user-row:has-text("@ali")');
    await adm.waitForSelector('.person-head >> text=@ali');
    assert.match(await adm.textContent('.person .kpis'), /Reports about them\s*1/);
    await shot(adm, 'a04-admin-person');
    await adm.click('.person-acts button:has-text("Give Verified")');
    await adm.waitForSelector('#toast >> text=Verified given');
    assert.equal(doc(`users/${uidOf('ali')}`).verified, true);
  });

  await step('Safety stats on a computer: numbers, reasons, most reported', async () => {
    const pc = await open('admin-pc', false);
    await signup(pc, 'boss2');
    srv.backend.store.docs.get(`users/${uidOf('boss2')}`).role = 'admin';
    await pc.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
    await pc.goto(`${BASE}/admin?tab=safety`);
    await pc.waitForSelector('.rank-row');
    assert.match(await pc.textContent('.chart-grid-2'), /Spam or scam\s*1/);
    assert.match(await pc.textContent('.top-rep'), /@(ali|bob)/);
    await shot(pc, 'a05-admin-safety-desktop');
    await pc.goto(`${BASE}/admin`);
    await pc.waitForSelector('.chart-svg');
    await shot(pc, 'a06-admin-dashboard-desktop');
    await pc.context().close();
  });

  await step('Announce: confirm, send, and it shows in everyone\'s Inbox from Vemy', async () => {
    await adm.goto(`${BASE}/admin?tab=announce`);
    await adm.fill('.announce-form textarea', 'New masks are here! Try them in Create.');
    await adm.click('.ann-send');
    assert.match(await adm.textContent('.ann-send'), /Confirm/);
    await adm.click('.ann-send');
    await adm.waitForSelector('#toast >> text=Announcement sent');
    await adm.waitForSelector('.ann-item >> text=New masks are here');
    await shot(adm, 'a07-admin-announce');
    await ali.goto(`${BASE}/inbox`);
    await ali.waitForSelector('.notif >> text=New masks are here! Try them in Create.');
    assert.match(await ali.textContent('.notif:has-text("New masks") .n-main strong'), /Vemy/);
    await shot(ali, 'a08-inbox-announcement');
  });

  await step('not an admin: the panel stays closed', async () => {
    await bob.goto(`${BASE}/admin?tab=people`);
    await bob.waitForSelector('text=Moderators only');
    assert.deepEqual(problems, []);
  });
} catch (e) {
  console.error(e); code = 1;
} finally {
  const failed = results.filter((r) => !r.ok).length;
  if (problems.length) { console.log('\nPage problems:'); for (const x of problems.slice(0, 20)) console.log('  ', x); }
  console.log(`\n${results.length - failed}/${results.length} steps passed. Screenshots: test/artifacts/`);
  if (failed || problems.length) code = 1;
  await browser.close();
  await srv.close?.();
  process.exit(code);
}
