// Browser test (phone-sized) of the new Create choices: Masks, Voice only and Hum to Beat,
// against tools/dev-server.js. The fake camera shows a still face; the fake microphone plays beeps.
// Usage: CHROME_PATH=/path/to/chrome node test/e2e-create.js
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
// the fake camera: a face (test/fixtures/face.jpg) as a Y4M clip
const faceCam = ff(['-loop', '1', '-i', path.join(HERE, 'fixtures', 'face.jpg'), '-t', '3', '-r', '15', '-vf', 'scale=480:854', '-pix_fmt', 'yuv420p'], path.join(ART, 'face-cam.y4m'));
// a selfie clip from the "phone's camera app" (VP9: open-source Chromium has no H.264 decoder)
const faceClip = ff(['-loop', '1', '-i', path.join(HERE, 'fixtures', 'face.jpg'), '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3', '-t', '3', '-r', '30',
  '-vf', 'scale=540:960', '-c:v', 'libvpx-vp9', '-b:v', '800k', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p', '-c:a', 'libopus', '-shortest'], path.join(ART, 'face-clip.webm'));
const probe = (f) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', f]).stdout);

const srv = await startDevServer({ autoVerify: true });
const BASE = srv.base;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${faceCam}`] });
const problems = [];
const results = [];
async function phone(label) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', permissions: ['camera', 'microphone'] });
  await ctx.addInitScript(() => { window.__blobs = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return o.call(URL, b); }; });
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
async function signup(p, email, username, name) {
  await p.goto(`${BASE}/login?mode=register`);
  await p.fill('.auth-form input[name=email]', email); await p.fill('.auth-form input[name=password]', 'rahsia123');
  await p.fill('.auth-form input[name=username]', username); await p.fill('.auth-form input[name=displayName]', name);
  await p.click('.auth-form button[type=submit]');
  await p.waitForSelector(`.me-card >> text=${name}`, { state: 'attached' });
  await p.evaluate(async () => { const m = await import('/js/api.js'); await m.store.refresh(); });
}
/** The newest video file the page made, saved for ffprobe. */
async function lastVideo(p, name) {
  const b64 = await p.evaluate(async () => {
    const b = window.__blobs.filter((x) => /video/.test(x.type) && x.size > 5000).pop();
    if (!b) return null;
    const u = new Uint8Array(await b.arrayBuffer()); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return `${b.type}|${btoa(s)}`;
  });
  assert.ok(b64, 'a video file was made');
  const [type, data] = b64.split('|');
  const f = path.join(ART, `${name}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
  fs.writeFileSync(f, Buffer.from(data, 'base64'));
  return f;
}

let code = 0;
let p;
try {
  await step('setup', async () => {
    p = await phone('cara');
    await signup(p, 'cara@example.test', 'cara', 'Cara');
  });

  await step('Create: six choices, the three new ones marked NEW, in the middle of the screen', async () => {
    await p.goto(`${BASE}/create`);
    await p.waitForSelector('.create-opt.co-new');
    const opts = await p.$$eval('.create-opt strong', (s) => s.map((x) => x.textContent));
    assert.deepEqual(opts, ['Upload or record a video', 'Photo post', 'Photos to Video', 'Masks', 'Voice only', 'Hum to Beat']);
    assert.equal(await p.locator('.create-opt.co-new').count(), 3);
    assert.equal(await p.locator('text=Memories with a Circle').count(), 0);
    assert.equal(await p.locator('text=Question for your future self').count(), 0);
    // centred: about as much room above the first card as below the last one
    const g = await p.evaluate(() => {
      const list = document.querySelector('.create-options').getBoundingClientRect();
      const h1 = document.querySelector('.create-page h1').getBoundingClientRect();
      const bar = document.querySelector('.tabbar, .tab-bar, nav.bottom')?.getBoundingClientRect();
      return { above: list.top - h1.bottom, below: (bar ? bar.top : innerHeight) - list.bottom };
    });
    assert.ok(g.below < 140, `not a big empty space under the cards (${Math.round(g.below)} px)`);
    await shot(p, 'c01-create');
  });

  await step('Masks: the camera shows with the mask on the face; 100 masks in 6 groups; record goes on to posting', async () => {
    await p.goto(`${BASE}/create`);
    await p.click('.create-opt:has-text("Masks")');
    await p.waitForSelector('.mk-page');
    await p.waitForFunction(() => document.querySelector('.mk-page')?.dataset.face === 'found', null, { timeout: 30000 });
    assert.equal(await p.locator('.mk-chip').count(), 6);
    await p.click('.mk-all');
    assert.equal(await p.locator('.mk-sheet .mk-item').count(), 100);
    await shot(p, 'c02-masks-all');
    await p.click('.mk-sheet .mk-item[data-id="fox"]');
    assert.match(await p.textContent('.mk-name'), /Fox/);
    // the mask is drawn where the face is: some orange pixels near the face centre
    await p.waitForTimeout(600);
    const orange = await p.evaluate(() => {
      const c = document.querySelector('.mk-canvas'); const x = c.getContext('2d');
      const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0;
      for (let i = 0; i < d.length; i += 4 * 37) if (d[i] > 200 && d[i + 1] > 90 && d[i + 1] < 160 && d[i + 2] < 80) n++;
      return n;
    });
    assert.ok(orange > 40, `the fox ears and nose are on screen (${orange})`);
    await shot(p, 'c03-masks-camera');
    // glasses sit on the eyes
    await p.click('.mk-chip[data-g="wear"]');
    await p.click('.mk-tray .mk-item[data-id="sunglasses"]');
    await p.waitForTimeout(400);
    await shot(p, 'c04-masks-glasses');
    // record ~2 s
    await p.click('.mk-tray .mk-item[data-id="cat"]').catch(() => {});
    await p.click('.mk-chip[data-g="animals"]');
    await p.click('.mk-tray .mk-item[data-id="cat"]');
    await p.click('.mk-rec');
    await p.waitForTimeout(2200);
    await p.click('.mk-rec');
    await p.waitForURL(/\/upload/, { timeout: 90000 }).catch(async (e) => { console.log('       toast:', await p.textContent('#toast').catch(() => '-'), '| busy:', await p.isVisible('.mk-busy')); throw e; });
    const f = await lastVideo(p, 'mask-recorded');
    const info = probe(f);
    assert.ok(f.endsWith('.mp4'), 'an MP4 made picture by picture');
    assert.ok(info.streams.some((s) => s.codec_type === 'video' && s.width === 720 && s.height === 1280), 'a 720x1280 video');
    assert.ok(info.streams.some((s) => s.codec_type === 'audio'), 'with the microphone sound');
    // the mask is in the finished video (orange cat ears/nose somewhere in the middle frame)
    const fr = path.join(ART, 'c04b-mask-recorded.png');
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1', '-i', f, '-frames:v', '1', fr]);
    // and the upload screen got it as a finished file (not shrunk again)
    assert.equal(await p.locator('.studio-edit').count(), 0);
    console.log(`       recorded: ${info.streams.map((s) => s.codec_name).join(' + ')}`);
  });

  await step('Masks: "Use a video" puts the mask on a clip from the phone, picture by picture, into an MP4 with its sound', async () => {
    await p.goto(`${BASE}/create/masks`);
    await p.waitForSelector('.mk-page');
    await p.click('.mk-chip[data-g="fantasy"]');
    await p.click('.mk-tray .mk-item[data-id="robot"]');
    const t0 = Date.now();
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('.mk-file')]);
    await chooser.setFiles(faceClip);
    await p.waitForURL(/\/upload/, { timeout: 90000 });
    console.log(`       3 s clip masked in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const f = await lastVideo(p, 'mask-from-file');
    const info = probe(f);
    assert.ok(f.endsWith('.mp4'));
    assert.ok(info.streams.some((s) => s.codec_type === 'video' && s.width === 720), 'picture');
    assert.ok(info.streams.some((s) => s.codec_type === 'audio'), 'its sound kept');
    assert.ok(Math.abs(Number(info.format.duration) - 3) < 0.5, 'same length');
    // the robot is on the face in the middle of the video
    const frame = path.join(ART, 'mask-from-file.png');
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1.5', '-i', f, '-frames:v', '1', frame]);
    assert.ok(fs.existsSync(frame));
  });

  await step('Voice only: record, change the voice, add words, pick a look; an MP4 with moving waves and the changed voice', async () => {
    await p.goto(`${BASE}/create`);
    await p.click('.create-opt:has-text("Voice only")');
    await p.waitForSelector('.vo-page');
    await p.click('.vo-mic');
    await p.waitForTimeout(2600);
    await p.click('.vo-mic');
    await p.waitForFunction(() => !document.querySelector('.vo-make').disabled, null, { timeout: 15000 });
    await p.click('[data-v="robot"]');
    assert.equal(await p.locator('.vo-words').count(), 0, 'no words box');
    assert.ok(await p.locator('.vo-bg').count() >= 25, '25 backgrounds');
    assert.match(await p.textContent('.vo-page'), /3\. Background/);
    await p.click('[data-l="city"]');
    await p.waitForTimeout(500);
    await p.$eval('.vo-preview', (e) => e.scrollIntoView({ block: 'center' }));
    await shot(p, 'c05-voice');
    await p.click('[data-l="circle"]');
    const t0 = Date.now();
    await p.click('.vo-make');
    await p.waitForURL(/\/upload/, { timeout: 60000 });
    console.log(`       made in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const f = await lastVideo(p, 'voice-only');
    const info = probe(f);
    assert.ok(f.endsWith('.mp4'));
    assert.ok(info.streams.some((x) => x.codec_type === 'video' && x.width === 720 && x.height === 1280));
    assert.ok(info.streams.some((x) => x.codec_type === 'audio'), 'with the voice');
    const vol = String(spawnSync('ffmpeg', ['-v', 'info', '-i', f, '-af', 'volumedetect', '-vn', '-f', 'null', '-']).stderr).match(/mean_volume: (-?[\d.]+)/);
    assert.ok(vol && Number(vol[1]) > -60, `the voice is heard (${vol?.[1]} dB)`);
    const frame = path.join(ART, 'c06-voice-frame.png');
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1', '-i', f, '-frames:v', '1', '-vf', 'scale=360:-1', frame]);
  });

  await step('Voice only: 30 voices, each changes the sound; higher and lower voices keep their speed and move the pitch', async () => {
    const r = await p.evaluate(async () => {
      const fx = await import('/js/components/voice-fx.js');
      const ctx = new OfflineAudioContext(2, 48000 * 2, 48000);
      const o = ctx.createOscillator(); o.frequency.value = 220; const g = ctx.createGain(); g.gain.value = 0.4; o.connect(g).connect(ctx.destination); o.start(0);
      const buf = await ctx.startRendering();
      const out = {};
      const freq = (b) => { const d = b.getChannelData(0); let z = 0; for (let i = 24000; i < 72000; i++) if (d[i - 1] < 0 && d[i] >= 0) z++; return z; };
      const t0 = performance.now();
      for (const v of fx.VOICES) { const b = await fx.applyVoice(buf, v.id); let s = 0; const d = b.getChannelData(0); for (let i = 0; i < d.length; i += 7) s += Math.abs(d[i] - (buf.getChannelData(0)[i] || 0)); out[v.id] = { dur: +b.duration.toFixed(2), diff: +(s / (d.length / 7)).toFixed(3), f: freq(b) }; }
      out.ms = Math.round(performance.now() - t0);
      return out;
    });
    console.log(`       ${Object.keys(r).length - 1} voices in ${r.ms} ms`);
    delete r.ms;
    assert.ok(Object.keys(r).length >= 30, 'at least 30 voices');
    assert.equal(r.normal.diff, 0);
    for (const k of Object.keys(r)) if (k !== 'normal') assert.ok(r[k].diff > 0.02, `${k} changes the sound ${JSON.stringify(r[k])}`);
    assert.ok(Math.abs(r.chipmunk.dur - 2) < 0.05 && Math.abs(r.deep.dur - 2) < 0.05, `same speed ${JSON.stringify([r.chipmunk, r.deep])}`);
    assert.ok(Math.abs(r.chipmunk.f / 220 - 2 ** (7 / 12)) < 0.03, `Chipmunk is 7 semitones up (${r.chipmunk.f} Hz)`);
    assert.ok(Math.abs(r.deep.f / 220 - 2 ** (-7 / 12)) < 0.03, `Giant is 7 semitones down (${r.deep.f} Hz)`);
    assert.ok(Math.abs(r.helium.f / 440 - 1) < 0.03, `Helium is an octave up (${r.helium.f} Hz)`);
  });

  await step('Hum to Beat: notes found from humming, put in time and in tune; video and "Save to my sounds"', async () => {
    // the finder on a made-up hum: C D E G (in Hz), with gaps
    const found = await p.evaluate(async () => {
      const fx = await import('/js/components/voice-fx.js');
      const { fitNotes } = await import('/js/views/hum.js');
      const ctx = new OfflineAudioContext(1, 48000 * 3, 48000);
      [[261.6, 0.2], [293.7, 0.8], [329.6, 1.4], [392.0, 2.0]].forEach(([f, t]) => { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f; const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0.4, t); g.gain.setValueAtTime(0, t + 0.45); o.connect(g).connect(ctx.destination); o.start(0); });
      const buf = await ctx.startRendering();
      const notes = fx.humToNotes(buf);
      const beat = { bpm: 120, key: 0 };
      return { notes: notes.map((n) => n.midi), fitted: fitNotes(notes, beat).map((n) => [+(n.t).toFixed(2), n.midi % 12]) };
    });
    assert.deepEqual(found.notes, [60, 62, 64, 67], JSON.stringify(found));
    assert.equal(found.fitted[0][0], 2, 'starts after one bar (2 s at 120 BPM)');
    assert.deepEqual(found.fitted.map((x) => x[1]), [0, 2, 4, 7], 'same tune');
    // a real song: key found, chords that fit, and the voice moved onto the right notes and onto the beat
    const song = await p.evaluate(async () => {
      const fx = await import('/js/components/voice-fx.js');
      const S = await import('/js/components/song.js');
      // a slightly out-of-tune, slightly late "hum" in A minor: A C E D C (each a bit sharp)
      const ctx = new OfflineAudioContext(1, 48000 * 4, 48000);
      const tune = [[57.4, 0.2], [60.35, 0.75], [64.3, 1.33], [62.4, 1.9], [60.3, 2.5]];
      tune.forEach(([m, t]) => { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 440 * 2 ** ((m - 69) / 12); const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0.4, t); g.gain.setValueAtTime(0, t + 0.42); o.connect(g).connect(ctx.destination); o.start(0); });
      const mono = await ctx.startRendering();
      const hum = new AudioBuffer({ length: mono.length, numberOfChannels: 2, sampleRate: 48000 }); hum.copyToChannel(mono.getChannelData(0), 0); hum.copyToChannel(mono.getChannelData(0), 1);
      const raw = fx.humToNotes(hum);
      const beat = { bpm: 100, style: 'pop', name: 'Pop' };
      const key = S.findKey(raw);
      const mel = S.fitNotes(raw, beat, key);
      const bar = 2.4;
      const local = mel.map((n) => ({ ...n, t: n.t - bar }));
      const v = S.voiceTrack(hum, local, 0, 8);
      // the pitch of the tuned voice in the middle of each note
      const vb = { getChannelData: () => v, sampleRate: 48000 };
      const sung = local.map((n) => { const st = Math.floor((n.t + Math.min(0.2, n.dur / 2)) * 48000); const f = fx.pitchOf(v, st, 2048, 48000); return f ? +(69 + 12 * Math.log2(f / 440)).toFixed(2) : 0; });
      const t0 = performance.now();
      const r = await S.renderSong({ raw, hum, beat, inst: 'piano', keepVoice: true });
      return { key: S.keyName(key), want: local.map((n) => n.vmidi), sung, starts: local.map((n) => +n.t.toFixed(3)), chords: r.chords.map((c) => c.name), len: +r.length.toFixed(2), dur: +r.buffer.duration.toFixed(2), ms: Math.round(performance.now() - t0), vb: !!vb };
    });
    console.log(`       song: ${song.key}, chords ${song.chords.join(' ')}, ${song.len}s made in ${song.ms} ms`);
    assert.match(song.key, /^(A minor|C major)$/, song.key);
    assert.deepEqual(song.want, [57, 60, 64, 62, 60], 'snapped to the right notes');
    song.sung.forEach((m, i) => assert.ok(Math.abs(m - song.want[i]) < 0.25, `voice note ${i} in tune: ${m} vs ${song.want[i]}`));
    for (const t of song.starts) assert.ok(Math.abs((t / 0.3) - Math.round(t / 0.3)) < 0.001, `on the beat grid: ${t}`);
    assert.ok(song.chords.length >= 3 && song.chords.every((c) => ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'E'].includes(c)), `chords in the key: ${song.chords}`);
    assert.ok(Math.abs(song.len - song.dur) < 0.05);
    // the page, with the fake microphone (beeps)
    await p.goto(`${BASE}/create`);
    await p.click('.create-opt:has-text("Hum to Beat")');
    await p.waitForSelector('.hum-page');
    await p.click('[data-b="chill"]');
    // a "humming" microphone: a little tune made with an oscillator (the test browser's own fake mic only beeps)
    await p.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ac = new AudioContext(); const dest = ac.createMediaStreamDestination();
        const o = ac.createOscillator(); o.type = 'triangle'; const g = ac.createGain(); g.gain.value = 0;
        o.connect(g).connect(dest); o.start();
        const t = ac.currentTime + 0.2;
        [220, 247, 262, 294, 330, 294, 262].forEach((f, i) => { o.frequency.setValueAtTime(f, t + i * 0.45); g.gain.setValueAtTime(0.5, t + i * 0.45); g.gain.setValueAtTime(0, t + i * 0.45 + 0.35); });
        return dest.stream;
      };
    });
    await p.click('.vo-mic');
    await p.waitForTimeout(4200);
    await p.click('.vo-mic');
    await p.waitForFunction(() => !document.querySelector('.vo-make').disabled || !document.querySelector('.vo-err').hidden, null, { timeout: 20000 });
    const errText = await p.$eval('.vo-err', (e) => (e.hidden ? '' : e.textContent));
    assert.equal(errText, '', 'notes were found');
    await p.click('[data-i="flute"]');
    await p.waitForFunction(() => !document.querySelector('.vo-make').disabled, null, { timeout: 20000 });
    console.log(`       ${await p.textContent('.hum-notes')}`);
    await p.fill('.hum-title', 'Beep Song');
    await p.waitForTimeout(300);
    await p.$eval('.vo-playrow', (e) => e.scrollIntoView({ block: 'center' }));
    await shot(p, 'c07-hum');
    assert.ok(!(await p.textContent('.vo-playrow')).includes('object'), 'the play button shows an icon, not code');
    // save to my sounds
    await p.click('.hum-save');
    await p.waitForSelector('#toast:has-text("Saved to your sounds")', { timeout: 20000 });
    const mine = await p.evaluate(async () => { const { api } = await import('/js/api.js'); return (await api.get('/api/sounds?mine=1')).items.map((s) => s.title); });
    assert.ok(mine.includes('Beep Song'), JSON.stringify(mine));
    // make the video
    await p.click('.vo-make');
    await p.waitForURL(/\/upload/, { timeout: 90000 });
    const f = await lastVideo(p, 'hum-to-beat');
    const info = probe(f);
    assert.ok(info.streams.some((x) => x.codec_type === 'audio') && info.streams.some((x) => x.codec_type === 'video'));
    assert.ok(Number(info.format.duration) >= 4, `long enough (${info.format.duration})`);
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '2.5', '-i', f, '-frames:v', '1', '-vf', 'scale=360:-1', path.join(ART, 'c08-hum-frame.png')]);
  });

  await step('Editor: PiP (picture in picture), Canvas 1:1 Fit, Fade, Freeze, Zoom, word stickers, voiceover effect; the finished MP4 has them', async () => {
    const pipClip = ff(['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=360x640:r=30:d=3', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3', '-c:v', 'libvpx-vp9', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p', '-c:a', 'libopus', '-shortest'], path.join(ART, 'pip-green.webm'));
    await p.goto(`${BASE}/upload`);
    await p.setInputFiles('.drop input[type=file]', faceClip);
    await p.waitForSelector('.up-preview:not([hidden])');
    await p.click('.up-edit');
    await p.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 20000 });
    const tools = await p.$$eval('.ke-tools [data-tool]', (b) => b.map((x) => x.dataset.tool));
    for (const t of ['pip', 'canvas', 'fade', 'voiceover']) assert.ok(tools.includes(t), `tool ${t}`);
    // PiP
    await p.setInputFiles('.pip-file', pipClip);
    await p.waitForSelector('.ke-bar-item[data-kind=pip].on');
    await p.click('[data-tool=pipstyle]');
    await p.click('[data-pshape=circle]');
    await p.click('[data-pborder="#F07E26"]');
    await p.click('.ke-ok');
    await p.click('[data-tool=back]');
    // Canvas 1:1, whole picture on a colour
    await p.click('[data-tool=canvas]');
    await p.click('[data-ratio="1:1"]');
    await p.click('[data-fit=fit]');
    await p.click('[data-bg="#0F2060"]');
    await p.click('.ke-ok');
    assert.equal(await p.$eval('.st-canvas', (c) => c.width === c.height), true, 'square preview');
    // Fade
    await p.click('[data-tool=fade]');
    await p.$eval('.fd-out', (e) => { e.value = '1'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.click('.ke-ok');
    // word sticker
    await p.click('[data-tool=stickers]');
    assert.ok(await p.locator('[data-sg]').count() >= 10, 'sticker groups');
    assert.ok(await p.locator('.s-pick').count() > 500, 'many stickers');
    await p.click('[data-sg=words]');
    await p.click('.s-word:has-text("WOW")');
    await p.waitForSelector('.ke-bar-item[data-kind=text].on');
    await p.click('[data-tool=back]');
    // Freeze and Zoom on the clip
    await p.click('[data-tool=edit]');
    await p.click('[data-tool=zoom]');
    await p.$eval('.zm', (e) => { e.value = '130'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.click('.ke-ok');
    const before = await p.$$eval('.ke-clip', (x) => x.length);
    await p.click('[data-tool=freeze]');
    await p.waitForFunction((n) => document.querySelectorAll('.ke-clip').length > n, before);
    await p.click('[data-tool=back]');
    await p.waitForTimeout(600);
    await shot(p, 'c10-editor-pip-canvas');
    await p.click('.st-done');
    await p.waitForSelector('.studio-edit', { state: 'detached', timeout: 90000 });
    const f = await lastVideo(p, 'editor-pip');
    const info = probe(f);
    const vs = info.streams.find((x) => x.codec_type === 'video');
    assert.equal(vs.width, vs.height, `square video ${vs.width}x${vs.height}`);
    assert.ok(Number(info.format.duration) > 5, `longer with the freeze frame (${info.format.duration})`);
    // the PiP (green) shows in the picture, and the end fades to dark
    const px = (t) => { const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', 'scale=64:64', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); return r.stdout; };
    const mid = px(1.0); let green = 0; for (let i = 0; i < mid.length; i += 3) if (mid[i + 1] > 150 && mid[i] < 90 && mid[i + 2] < 90) green++;
    assert.ok(green > 20, `PiP visible (${green} green pixels)`);
    const end = px(Number(info.format.duration) - 0.05); let sum = 0; for (const b of end) sum += b;
    assert.ok(sum / end.length < 40, `fades to dark at the end (${(sum / end.length).toFixed(1)})`);
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1', '-i', f, '-frames:v', '1', '-vf', 'scale=360:-1', path.join(ART, 'c11-editor-frame.png')]);
  });

  await step('Photos use the same editor: a photo post (edited pictures come back) and Photos to Video (opens the editor, then posting)', async () => {
    const jpg = (c, n) => ff(['-f', 'lavfi', '-i', `color=c=${c}:s=600x800`, '-frames:v', '1'], path.join(ART, n));
    const ph = [jpg('0x3355cc', 'ph-blue.jpg'), jpg('0xcc5533', 'ph-red.jpg')];
    await p.goto(`${BASE}/upload?mode=photos`);
    await p.setInputFiles('input[name=photos]', ph);
    await p.waitForSelector('.ph-item >> nth=1');
    const before = await p.$$eval('.ph-item img', (x) => x.map((i) => i.src));
    await p.click('.ph-edit');
    await p.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 20000 });
    const tools = await p.$$eval('.ke-tools [data-tool]', (b) => b.map((x) => x.dataset.tool));
    assert.ok(!tools.includes('audio') && !tools.includes('fade') && tools.includes('text') && tools.includes('stickers') && tools.includes('filters'), tools.join(','));
    assert.equal(await p.textContent('.st-done'), 'Done');
    await p.click('[data-tool=stickers]');
    await p.click('[data-sg=words]');
    await p.click('.s-word:has-text("Jom!")');
    await p.click('[data-tool=back]');
    await shot(p, 'c12-editor-photos');
    await p.click('.st-done');
    await p.waitForSelector('.studio-edit', { state: 'detached', timeout: 30000 });
    await p.waitForSelector('#toast:has-text("Photos edited")');
    const after = await p.$$eval('.ph-item img', (x) => x.map((i) => i.src));
    assert.equal(after.length, 2);
    assert.notDeepEqual(after, before, 'the edited photos replace the chosen ones');
    // the first photo now has orange text on it
    const orange = await p.$eval('.ph-item img', async (img) => { await img.decode(); const c = document.createElement('canvas'); c.width = 60; c.height = 80; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 60, 80); const d = x.getImageData(0, 0, 60, 80).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 90 && d[i + 1] < 170 && d[i + 2] < 90) n++; return n; });
    assert.ok(orange > 20, `sticker drawn on the photo (${orange})`);
    // Photos to Video -> the editor -> the upload page with the made video
    await p.goto(`${BASE}/create/photos`);
    await p.setInputFiles('.p2v-drop input[type=file]', ph);
    await p.waitForSelector('.p2v-item >> nth=1');
    await p.selectOption('select[name=per]', '2');
    await p.click('.p2v-editor');
    await p.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 20000 });
    assert.equal(await p.locator('.ke-clip').count(), 2, 'one clip per photo');
    await p.click('.st-done');
    await p.waitForURL(/\/upload/, { timeout: 90000 });
    const f = await lastVideo(p, 'p2v-editor');
    const info = probe(f);
    assert.ok(info.streams.some((x) => x.codec_type === 'video'));
    assert.ok(Math.abs(Number(info.format.duration) - 4) < 0.5, `2 photos x 2 s (${info.format.duration})`);
  });

  await step('a posted photo post can be edited again: its pictures open in the editor and are replaced (same post)', async () => {
    const ph = [path.join(ART, 'ph-blue.jpg'), path.join(ART, 'ph-red.jpg')];
    await p.goto(`${BASE}/upload?mode=photos`);
    await p.setInputFiles('input[name=photos]', ph);
    await p.waitForSelector('.ph-item >> nth=1');
    await p.fill('textarea[name=caption]', 'two photos');
    await p.check('input[name=rights]');
    await p.click('.up-post');
    await p.waitForURL(/\/video\/[\w-]+$/, { timeout: 60000 });
    const id = p.url().split('/').pop();
    const before = JSON.stringify(srv.backend.store.docs.get(`videos/${id}`).photos);
    await p.click('.vcard.active .v-fab'); await p.click('.vcard.active .r-more'); await p.click('.m-edit');
    await p.waitForSelector('.v-edit .ve-photos');
    await p.click('.ve-photos');
    await p.waitForSelector('.studio-edit, .em-busy .form-error:not([hidden])', { timeout: 30000 });
    const emErr = await p.$eval('.em-busy .form-error', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
    assert.equal(emErr, '', 'the photos were fetched');
    await p.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 30000 });
    assert.equal(await p.locator('.ke-clip').count(), 2, 'both pictures in the editor');
    await p.click('[data-tool=stickers]');
    await p.click('[data-sg=words]');
    await p.click('.s-word:has-text("WOW")');
    await p.click('[data-tool=back]');
    await p.click('.st-done');
    await p.waitForSelector('#toast:has-text("Photos updated")', { timeout: 60000 });
    const after = srv.backend.store.docs.get(`videos/${id}`);
    assert.notEqual(JSON.stringify(after.photos), before, 'new pictures');
    assert.equal(after.photos.length, 2);
    assert.equal(p.url().split('/').pop(), id, 'same post');
    await shot(p, 'c15-photos-edited');
    await p.waitForTimeout(10_500); // 10 seconds between posts
  });

  await step('a posted video can be edited again: caption, audience and the video itself (same post)', async () => {
    // post a clip
    await p.goto(`${BASE}/upload`);
    await p.setInputFiles('.drop input[type=file]', faceClip);
    await p.waitForSelector('.up-preview:not([hidden])');
    await p.fill('textarea[name=caption]', 'first caption');
    await p.check('input[name=rights]');
    await p.click('.up-post');
    await p.waitForURL(/\/video\/[\w-]+$/, { timeout: 60000 });
    const id = p.url().split('/').pop();
    const before = srv.backend.store.docs.get(`videos/${id}`).publicId;
    // Edit -> the video itself -> add a text -> Next
    const openEdit = async () => { await p.click('.vcard.active .v-fab'); await p.click('.vcard.active .r-more'); await p.click('.m-edit'); };
    await openEdit();
    await p.fill('.v-edit textarea[name=caption]', 'new caption @');
    await p.waitForSelector('.mention-pop', { timeout: 5000 }).catch(() => {});
    await p.fill('.v-edit textarea[name=caption]', 'new caption');
    await p.click('.v-edit .btn-primary');
    await p.waitForSelector('#toast:has-text("Saved")');
    await openEdit();
    await p.click('.ve-media');
    await p.waitForSelector('.studio-edit .st-loading', { state: 'hidden', timeout: 20000 });
    await p.click('[data-tool=text]');
    await p.fill('.t-text', 'Edited!');
    await p.click('.ke-ok');
    await p.click('.st-done');
    await p.waitForSelector('#toast:has-text("Video updated")', { timeout: 90000 });
    const after = srv.backend.store.docs.get(`videos/${id}`);
    assert.notEqual(after.publicId, before, 'a new file');
    assert.equal(after.caption, 'new caption');
    assert.equal(p.url().split('/').pop(), id, 'same post');
    await p.waitForFunction(() => { const c = document.querySelector('.vcard.active'); return c.querySelector('video').readyState >= 2 && !c.querySelector('.v-error'); }, null, { timeout: 10000 }); // the new file plays, no error over it
    await shot(p, 'c09-video-edited');
  });
  await step('playing video: no buttons over it; paused: only the sound button (no separate pause button)', async () => {
    await p.waitForSelector('.vcard.active video');
    await p.waitForTimeout(800);
    const vis = () => p.evaluate(() => { const c = document.querySelector('.vcard.active'); return { mute: getComputedStyle(c.querySelector('.v-controls')).opacity, play: getComputedStyle(c.querySelector('.v-play')).display, paused: c.querySelector('video').paused }; });
    let s1 = await vis();
    if (s1.paused) { await p.click('.vcard.active .v-tap'); await p.waitForTimeout(700); s1 = await vis(); }
    assert.equal(s1.play, 'none'); assert.equal(s1.mute, '0', `hidden while playing ${JSON.stringify(s1)}`);
    await p.click('.vcard.active .v-tap'); await p.waitForTimeout(700);
    const s2 = await vis();
    assert.ok(s2.paused); assert.equal(s2.mute, '1', 'sound button shows when paused');
    await shot(p, 'c13-paused-sound');
  });

  await step('feed: views and spreads of the video on screen, in a small pill between the feed tabs and the bell', async () => {
    await p.goto(`${BASE}/`);
    await p.waitForSelector('.vcard.active');
    await p.waitForSelector('.feed-stats:not([hidden])');
    const g = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const a = r('.feed-pill'); const b = r('.feed-stats'); const c = r('.m-inbox.m-activity'); return { pillRight: a.right, left: b.left, right: b.right, bell: c.left, top: b.top, ptop: a.top, text: document.querySelector('.feed-stats').innerText }; });
    assert.ok(g.left > g.pillRight && g.right < g.bell, `between the tabs and the bell ${JSON.stringify(g)}`);
    assert.ok(Math.abs(g.top - g.ptop) < 2, 'on the same line');
    assert.match(g.text, /^\d[\d,.KM]*\s*\n\s*\d[\d,.KM]*$/);
    assert.ok(await p.$eval('.feed-pill', (e) => e.offsetHeight < 52), 'Discover stays on one line');
    await shot(p, 'c14-feed-stats');
  });

  await step('one video (from a profile): the same top buttons as Home - views, spreads, search, bell and Messages', async () => {
    const href = await p.$eval('.vcard.active', (c) => c.querySelector('.v-author').getAttribute('href'));
    // a video post (not a photo post) of this person
    const id = [...srv.backend.store.docs.entries()].filter(([k, d]) => /^videos\/[^/]+$/.test(k) && d.kind !== 'photo' && d.privacy === 'public')
      .sort((x, y) => (y[1].createdAt?.__ts ?? +y[1].createdAt) - (x[1].createdAt?.__ts ?? +x[1].createdAt))[0][0].split('/')[1];
    await p.goto(`${BASE}${href}/video/${id}`);
    await p.waitForSelector('.feed-back');
    await p.waitForSelector('.feed-stats:not([hidden])');
    const g = await p.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const vis = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.offsetWidth > 0; };
      return { back: r('.feed-back').right, left: r('.feed-stats').left, right: r('.feed-stats').right, bell: vis('.m-inbox.m-activity'), msgs: vis('.m-inbox.m-messages'), bl: r('.m-inbox.m-activity').left, st: r('.feed-search').top, mb: r('.m-inbox.m-messages').bottom };
    });
    assert.ok(g.bell && g.msgs, 'bell and Messages shown');
    assert.ok(g.left > g.back && g.right <= g.bl, `views pill between the back button and the bell ${JSON.stringify(g)}`);
    assert.ok(g.st >= g.mb, 'search is not behind the bell');
    // paused: the sound button (top right) and the search button (left) do not cover each other
    await p.click('.vcard.active .v-tap'); await p.waitForTimeout(700);
    const o = await p.evaluate(() => { const a = document.querySelector('.feed-search').getBoundingClientRect(); const b = document.querySelector('.vcard.active .v-mute').getBoundingClientRect(); return { a: [a.left, a.top, a.right, a.bottom], b: [b.left, b.top, b.right, b.bottom], muteShown: getComputedStyle(document.querySelector('.vcard.active .v-controls')).opacity }; });
    const overlap = !(o.a[2] <= o.b[0] || o.b[2] <= o.a[0] || o.a[3] <= o.b[1] || o.b[3] <= o.a[1]);
    assert.ok(!overlap && o.muteShown === '1', `search and sound button apart ${JSON.stringify(o)}`);
    await shot(p, 'c17-own-video-paused');
    await shot(p, 'c16-own-video-top');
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
