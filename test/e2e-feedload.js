// Browser test: scrolling through a long feed keeps media only around the current video,
// so playback stays smooth after many videos (phones stall when too many <video>s hold media).
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startDevServer } from '../tools/dev-server.js';

const ART = path.join(path.dirname(fileURLToPath(import.meta.url)), 'artifacts');
fs.mkdirSync(ART, { recursive: true });
const clip = path.join(ART, 'feedclip.webm');
if (!fs.existsSync(clip)) spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=duration=6:size=360x640:rate=25', '-c:v', 'libvpx-vp9', '-b:v', '400k', '-deadline', 'realtime', clip]);
const srv = await startDevServer({ autoVerify: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
let ok = false;
const guard = setTimeout(() => { console.log('  FAIL timed out'); process.exit(1); }, 150_000);
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${srv.base}/login?mode=register`);
  await p.fill('.auth-form input[name=email]', 'ana@example.test'); await p.fill('.auth-form input[name=password]', 'rahsia123');
  await p.fill('.auth-form input[name=username]', 'ana'); await p.fill('.auth-form input[name=displayName]', 'Ana');
  await p.click('.auth-form button[type=submit]');
  await p.waitForSelector('.me-card >> text=Ana', { state: 'attached' });
  // one real upload, then 20 posts that reuse it (written straight into the local store)
  await p.goto(`${srv.base}/upload`);
  await p.setInputFiles('.drop input[type=file]', clip);
  await p.waitForSelector('.up-preview:not([hidden])');
  await p.fill('textarea[name=caption]', 'clip 0');
  await p.check('input[name=rights]');
  await p.click('.up-post');
  await p.waitForURL(/\/video\/[\w-]+$/, { timeout: 60000 });
  const id0 = p.url().split('/').pop();
  const base = srv.backend.store.docs.get(`videos/${id0}`);
  const shift = (c, d) => (c && '__ts' in c ? { __ts: c.__ts - d } : typeof c === 'number' ? c - d : c instanceof Date ? new Date(+c - d) : c && typeof c.toMillis === 'function' ? new c.constructor(c.toMillis() - d) : c);
  for (let i = 1; i <= 20; i++) srv.backend.store.docs.set(`videos/feed${String(i).padStart(8, '0')}`, { ...structuredClone(base), caption: `clip ${i}`, small: true, createdAt: shift(base.createdAt, i * 60_000) });
  await p.goto(`${srv.base}/`);
  console.log('  feed opened');
  await p.waitForSelector('article.vcard.active');
  // the video fills the phone screen; the like/comment buttons float over it (no dark strip beside it)
  const lay = await p.$eval('article.vcard.active', (c) => ({ stage: c.querySelector('.vstage').getBoundingClientRect().width, rail: getComputedStyle(c.querySelector('.vrail')).position, vw: innerWidth }));
  assert.equal(lay.rail, 'absolute', 'rail floats over the video');
  // Home uses the Aura backdrop like every page: no black behind the video, no white writing
  const look = await p.evaluate(() => ({ bg: getComputedStyle(document.querySelector('.feed-page')).backgroundImage, stage: getComputedStyle(document.querySelector('article.vcard.active .vstage')).backgroundColor,
    whites: [...document.querySelectorAll('.feed-page *')].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && getComputedStyle(n).color === 'rgb(255, 255, 255)').map((n) => n.className || n.tagName) }));
  assert.match(look.bg, /aura-light\.svg.*radial-gradient/);
  assert.equal(look.stage, 'rgb(11, 26, 82)', 'dark navy only while a cover loads');
  // swiping: the next videos already show their cover picture (no empty screen before the video loads)
  await p.waitForFunction(() => [...document.querySelectorAll('article.vcard')].slice(0, 5).every((c) => { const i = c.querySelector('.v-cover'); return i && i.complete && i.naturalWidth > 0; }), null, { timeout: 15000 });
  assert.deepEqual(look.whites, []);
  assert.ok(Math.abs(lay.stage - lay.vw) < 2, `video fills the width (${lay.stage} of ${lay.vw})`);
  // Light theme: the Home tab stays visible on the dark feed bar
  const homeColor = await p.$eval('.tabbar a.on', (a) => getComputedStyle(a).color);
  assert.notEqual(homeColor, 'rgb(0, 0, 0)', 'Home tab visible on the dark bar');
  await p.screenshot({ path: path.join(ART, 'fl01-phone-feed.png') });
  let maxHeld = 0;
  for (let i = 0; i < 18; i++) {
    await p.evaluate(() => { const a = document.querySelector('article.vcard.active'); (a?.nextElementSibling || a)?.scrollIntoView({ block: 'start' }); });
    await p.waitForTimeout(700);
    const held = await p.$$eval('article.vcard video', (vs) => vs.filter((v) => v.getAttribute('src')).length);
    maxHeld = Math.max(maxHeld, held);
  }
  const cards = await p.$$eval('article.vcard', (x) => x.length);
  await p.waitForFunction(() => { const v = document.querySelector('article.vcard.active video'); return v && v.currentTime > 0.3 && !v.paused; }, null, { timeout: 10000 });
  console.log(`  ${cards} cards in the feed, at most ${maxHeld} holding media at once; the current one plays`);
  assert.ok(cards >= 15, 'scrolled through a long feed');
  assert.ok(maxHeld <= 5, `media released for far-away cards (held ${maxHeld})`);
  assert.deepEqual(errors, []);
  // scrolling back up: an earlier video loads again and plays
  for (let i = 0; i < 6; i++) { await p.evaluate(() => { const a = document.querySelector('article.vcard.active'); (a?.previousElementSibling || a)?.scrollIntoView({ block: 'start' }); }); await p.waitForTimeout(500); }
  await p.waitForFunction(() => { const v = document.querySelector('article.vcard.active video'); return v && v.currentTime > 0.3 && !v.paused; }, null, { timeout: 10000 });
  ok = true;
  console.log('  ok   long feed: media kept only near the current video; going back plays again');
} catch (e) { console.log('  FAIL', e.message.split('\n').slice(0, 4).join('\n  ')); } finally {
  await browser.close(); srv.close(); process.exit(ok ? 0 : 1);
}
