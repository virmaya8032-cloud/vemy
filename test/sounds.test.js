// Sound library: people upload their own or free-to-use music; admins fill "Free music"; anyone can use them.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, denied } from './harness.js';

const w = world();
let ana; let ben; let mod;
const pid = (p, n) => `vemy/sounds/${p.uid}/song${n}abcdef`;
before(async () => {
  ana = await w.person('snd_ana'); ben = await w.person('snd_ben'); mod = await w.person('snd_mod');
  w.makeAdmin(mod);
});

test('uploading a sound needs a title, where it is from and the rights confirmation', async () => {
  assert.equal((await ana.call('POST', '/api/sounds/upload', { publicId: pid(ana, 1), title: 'My tune', license: 'own' })).status, 400, 'no confirmation');
  assert.equal((await ana.call('POST', '/api/sounds/upload', { publicId: pid(ana, 1), title: 'My tune', agree: true })).status, 400, 'no source');
  assert.equal((await ana.call('POST', '/api/sounds/upload', { publicId: pid(ana, 1), title: '', license: 'own', agree: true })).status, 400, 'no title');
  assert.equal((await ana.call('POST', '/api/sounds/upload', { publicId: pid(ben, 1), title: 'Not mine', license: 'own', agree: true })).status, 400, "someone else's upload");
  assert.equal((await ana.call('POST', '/api/sounds/upload', { publicId: pid(ana, 2), title: 'CC song', license: 'cc-by', agree: true })).status, 400, 'CC BY needs the artist');
  const r = await ana.call('POST', '/api/sounds/upload', { publicId: pid(ana, 1), title: 'My tune', artist: 'Ana', license: 'own', agree: true, duration: 42 });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.sound.reusable, true);
  assert.equal(r.sound.library, false);
  assert.match(r.sound.audioUrl, /sounds\/.*\.mp3$/);
});

test('only admins add to Free music; Free music lists only those', async () => {
  assert.equal((await ben.call('POST', '/api/sounds/upload', { publicId: pid(ben, 1), title: 'Sneaky', license: 'cc0', agree: true, library: true })).status, 403);
  const r = await mod.call('POST', '/api/sounds/upload', { publicId: pid(mod, 1), title: 'Sunny Day', artist: 'Free Artist', license: 'cc-by', agree: true, library: true, duration: 120 });
  assert.equal(r.status, 200, r.error);
  const free = await ben.call('GET', '/api/sounds?library=1');
  assert.deepEqual(free.items.map((s) => s.title), ['Sunny Day']);
  assert.equal(free.items[0].license, 'cc-by');
  assert.equal((await ben.call('GET', '/api/sounds?library=1&q=artist')).items.length, 1, 'search by artist');
  assert.equal((await ben.call('GET', '/api/sounds?library=1&q=zzz')).items.length, 0);
  // all uploaded sounds show in Sounds
  const all = await ben.call('GET', '/api/sounds');
  assert.ok(all.items.some((s) => s.title === 'My tune'));
  // direct writes: no one makes a library sound without being admin
  const raw = { ownerId: ben.uid, title: 'x', titleLower: 'x', artist: '', publicId: pid(ben, 3), duration: 1, createdAt: ben.db.FV.serverTimestamp(), reusable: true, kind: 'upload', license: 'own', library: true };
  await denied(ben.db.collection('sounds').doc('snd_sneaky').set(raw));
  await denied(ben.db.collection('sounds').doc('snd_sneaky2').set({ ...raw, library: false, publicId: pid(ana, 3) }));
  await ben.db.collection('sounds').doc('snd_ok').set({ ...raw, library: false }); // the same, as an ordinary upload, is allowed
});

test('anyone can use an uploaded sound in a video; owner or admin can delete it', async () => {
  const s = (await ana.call('GET', '/api/sounds?mine=1')).items[0];
  const v = await w.post(ben, 'dancing to ana', { soundId: s.id });
  assert.equal(v.status, 201, v.error);
  assert.equal((await ben.call('DELETE', `/api/sounds/${s.id}`)).status, 403);
  assert.equal((await ana.call('DELETE', `/api/sounds/${s.id}`)).ok, true);
  const free = (await ben.call('GET', '/api/sounds?library=1')).items[0];
  assert.equal((await mod.call('DELETE', `/api/sounds/${free.id}`)).ok, true);
  assert.equal((await ben.call('GET', '/api/sounds?library=1')).items.length, 0);
});

test('moods: up to 3 known moods per sound; owner or admin can change them; Free music filters by mood with counts', async () => {
  const r = await mod.call('POST', '/api/sounds/upload', { publicId: pid(mod, 7), title: 'Raya Morning', artist: 'X', license: 'cc0', agree: true, library: true, moods: ['raya', 'happy', 'bogus', 'raya', 'calm', 'sad'] });
  assert.deepEqual(r.sound.moods, ['raya', 'happy', 'calm']);
  await mod.call('POST', '/api/sounds/upload', { publicId: pid(mod, 8), title: 'Rain', license: 'cc0', agree: true, library: true, moods: ['calm'] });
  const raya = await ben.call('GET', '/api/sounds?library=1&mood=raya');
  assert.deepEqual(raya.items.map((s) => s.title), ['Raya Morning']);
  assert.equal((await ben.call('GET', '/api/sounds?library=1')).moodCounts.calm, 2);
  assert.equal((await ben.call('PATCH', `/api/sounds/${r.sound.id}`, { moods: ['sad'] })).status, 403);
  assert.deepEqual((await mod.call('PATCH', `/api/sounds/${r.sound.id}`, { moods: ['raya', 'merdeka'] })).moods, ['raya', 'merdeka']);
  await denied(ben.db.collection('sounds').doc(r.sound.id).update({ moods: ['sad'] }));
  await denied(mod.db.collection('sounds').doc(r.sound.id).update({ moods: ['not-a-mood'] }));
  assert.equal((await ben.call('GET', '/api/sounds?library=1&mood=merdeka')).items.length, 1);
});
