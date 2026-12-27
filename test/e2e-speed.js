// Browser test: the app opens fast the second time (its own files come from the service worker),
// and a new deploy (a changed version.json) throws the saved files away so nobody runs old code.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startDevServer } from '../tools/dev-server.js';

const srv = await startDevServer({ autoVerify: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
let ok = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'allow' });
  const p = await ctx.newPage();
  await p.goto(`${srv.base}/explore`);
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.waitForTimeout(1500);
  // second open: code and styles come from the saved files
  const fromSw = [];
  p.on('response', (r) => { if (/\/(css\/styles\.css|js\/app\.js|vendor\/firebase\.js)$/.test(new URL(r.url()).pathname)) fromSw.push(r.fromServiceWorker()); });
  await p.reload();
  await p.waitForSelector('#app > *');
  await p.waitForTimeout(500);
  assert.ok(fromSw.length >= 2 && fromSw.every(Boolean), `saved files used on the second open: ${fromSw}`);
  const key = () => p.evaluate(async () => (await (await caches.open('vemy-meta')).match('/__build'))?.text());
  const before = await key();
  assert.ok(before);
  // a new deploy: version.json changes -> saved files are dropped and fetched again
  await ctx.route('**/version.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ major: 1, minor: 99, build: 999, builtAt: 'new-deploy' }) }));
  await p.reload();
  await p.waitForSelector('#app > *');
  await p.waitForTimeout(500);
  const after = await key();
  assert.equal(after, '1.99.999.new-deploy');
  // nothing from another site or the API is ever saved
  const saved = await p.evaluate(async () => (await (await caches.open('vemy-static')).keys()).map((r) => r.url));
  const origin = new URL(srv.base).origin;
  assert.ok(saved.every((u) => u.startsWith(origin) && !u.includes('/api/') && !u.endsWith('version.json')), saved.join(' '));
  console.log(`  ok   second open uses saved files; a new deploy clears them (${before} -> ${after}); ${saved.length} files saved, none from the API`);
  ok = true;
} catch (e) {
  console.log('  FAIL', e.message);
} finally {
  await browser.close(); srv.close();
  process.exit(ok ? 0 : 1);
}
