// Browser test of Settings and privacy on a phone-sized screen, against tools/dev-server.js with the real rules.
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-settings.js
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
const problems = [];
const results = [];
async function phone(label) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(`[${label}] console: ${m.text()}`); });
  return p;
}
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name}`); } catch (err) {
    results.push({ name, ok: false }); console.log(`  FAIL ${name}\n       ${err.message.split('\n').slice(0, 5).join('\n       ')}`);
  }
}
const shot = (p, n) => p.screenshot({ path: path.join(ART, `${n}.png`) });
const call = (p, m, u, b) => p.evaluate(async ([m, u, b]) => { const { api } = await import('/js/api.js'); try { return await api(m, u, b); } catch (e) { return { error: e.message, status: e.status }; } }, [m, u, b]);
async function signup(p, email, username, name) {
  await p.goto(`${BASE}/login?mode=register`);
  await p.fill('.auth-form input[name=email]', email); await p.fill('.auth-form input[name=password]', 'rahsia123');
  await p.fill('.auth-form input[name=username]', username); await p.fill('.auth-form input[name=displayName]', name);
  await p.click('.auth-form button[type=submit]');
  await p.waitForSelector(`.me-card >> text=${name}`, { state: 'attached' });
  await p.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
}
const saved = (p) => p.waitForSelector('#toast >> text=Saved');

let code = 0;
try {
  const a = await phone('ana'); const b = await phone('ben');
  await step('open Settings and privacy from Profile (phone)', async () => {
    await signup(a, 'ana@example.test', 'ana', 'Ana'); await signup(b, 'ben@example.test', 'ben', 'Ben');
    await call(a, 'POST', '/api/users/ben/follow'); await call(b, 'POST', '/api/users/ana/follow');
    await a.click('.tabbar a.nav-profile');
    await a.click('.p-settings');
    await a.waitForSelector('h1 >> text=Settings and privacy');
    const groups = await a.$$eval('.set-group > h2', (x) => x.map((n) => n.textContent));
    assert.deepEqual(groups, ['Account', 'Privacy', 'Notifications', 'Content and activity', 'Display and storage', 'Support and about', 'Login']);
    assert.match(await a.textContent('.set-foot'), /© \d{4} Veramuthutimrayan \/ KerjaSempoi · Hak cipta terpelihara\.\s*ver \d+\.\d+/);
    assert.equal(await a.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no sideways scroll');
    await shot(a, 'st01-settings');
  });
  await step('Direct messages: No one blocks new messages; Friends allows them again', async () => {
    await a.click('a.set-row[href="/settings/messages"]');
    await a.click('.set-choice label:has-text("No one")');
    await saved(a);
    await shot(a, 'st02-messages');
    const r = await call(b, 'POST', '/api/messages/ana', { body: 'hello' });
    assert.equal(r.status, 403);
    await b.goto(`${BASE}/messages/ana`);
    await b.waitForSelector("text=This account doesn't accept messages.");
    await a.click('.set-choice label:has-text("Friends")');
    await saved(a);
    await b.waitForTimeout(1500);
    assert.ok(!(await call(b, 'POST', '/api/messages/ana', { body: 'hello again' })).error);
  });
  await step('Notifications: turning Hi5s off is saved (rules test covers delivery)', async () => {
    await a.goto(`${BASE}/settings/notifications`);
    await a.click('.set-toggle:has-text("Hi5s")');
    await saved(a);
    await shot(a, 'st03-notifications');
    assert.equal(await a.isChecked('input[name=likes]'), false);
    await a.reload();
    assert.equal(await a.isChecked('input[name=likes]'), false, 'kept after reload');
  });
  await step('Defaults for new posts are used by the upload form', async () => {
    await a.goto(`${BASE}/settings/posts`);
    await a.click('.set-choice label:has-text("Fans")');
    await saved(a);
    await a.waitForSelector('#toast >> text=Saved', { state: 'detached', timeout: 8000 }).catch(() => {});
    await a.click('.set-toggle:has-text("Allow comments")');
    await saved(a);
    assert.equal(await a.isChecked('input[name=comments]'), false, 'switch shows off');
    await shot(a, 'st04-posts');
    await a.goto(`${BASE}/upload`);
    await a.waitForSelector('select[name=privacy]');
    await a.waitForFunction(() => document.querySelector('select[name=privacy]').value === 'followers');
    assert.equal(await a.isChecked('input[name=allowComments]'), false);
  });
  await step('Account page: details, password reset link, delete is there', async () => {
    await a.goto(`${BASE}/settings/account`);
    await a.waitForSelector('text=ana@example.test');
    await a.click('.acc-reset');
    await a.waitForSelector('#toast >> text=Link sent to ana@example.test');
    assert.equal(await a.locator('[data-act=delete]').count(), 1);
    await shot(a, 'st05-account');
  });
  await step('Time and well-being, Free up space, Theme, Spread my profile', async () => {
    await a.goto(`${BASE}/settings/wellbeing`);
    await a.click('.set-choice label:has-text("After 15 minutes")');
    assert.equal(await a.evaluate(() => localStorage.getItem('vemy-break-minutes')), '15');
    await shot(a, 'st06-wellbeing');
    await a.goto(`${BASE}/settings/storage`);
    await a.waitForSelector('text=Unsent drafts');
    await shot(a, 'st07-storage');
    await a.goto(`${BASE}/settings`);
    await a.click('button.set-row:has-text("Theme")');
    await a.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await a.waitForSelector('button.set-row:has-text("Light")');
    await shot(a, 'st08-settings-light');
    await a.click('button.set-row:has-text("Theme")');
    await a.click('button.set-row:has-text("Spread my profile")');
    await a.waitForSelector('.share-url input[value$="/@ana"]');
    await a.keyboard.press('Escape');
  });
  await step('Change username from Edit profile: profile moves, old link gone, next change in 30 days', async () => {
    await b.goto(`${BASE}/@ben`);
    await b.click('.p-actions button:has-text("Edit profile"), button:has-text("Edit profile")');
    await b.click('.ep-uname');
    await b.waitForSelector('.change-username input[name=username]');
    await b.fill('.change-username input[name=username]', 'ben.baru');
    await shot(b, 'st09-username');
    await b.click('.change-username .btn-primary');
    await b.waitForURL(`${BASE}/@ben.baru`);
    await b.waitForSelector('#toast >> text=Your username is now @ben.baru');
    assert.equal((await call(a, 'GET', '/api/users/ben')).status, 404);
    await b.goto(`${BASE}/settings/account`);
    await b.waitForSelector('.acc-username >> text=@ben.baru');
    await b.waitForSelector('.acc-username >> text=You can change it again on');
    await b.click('.acc-username');
    assert.equal(await b.isDisabled('.change-username input[name=username]'), true);
    await shot(b, 'st10-username-wait');
    await b.keyboard.press('Escape');
  });
  await step('Log out from Settings; no browser errors', async () => {
    await a.click('button.set-row:has-text("Log out")');
    await a.waitForURL(`${BASE}/`);
    assert.deepEqual(problems, []);
  });
} catch (err) { console.log('Aborted:', err.message); code = 1; } finally {
  const failed = results.filter((r) => !r.ok);
  if (problems.length) console.log('Browser problems:\n  ' + problems.join('\n  '));
  console.log(`\n${results.length - failed.length}/${results.length} steps passed. Screenshots: test/artifacts/`);
  await browser.close(); srv.close();
  process.exit(failed.length || code ? 1 : 0);
}
