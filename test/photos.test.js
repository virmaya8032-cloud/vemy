// Photo posts: 1-10 pictures shown as a slideshow in the feed, with the same audiences as videos.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let eve; let fam;
const pid = (p, n) => `vemy/photos/${p.uid}/photo${String(n).padStart(6, '0')}`;
const pic = (n) => new Uint8Array(150_000 + n).fill(n);
before(async () => {
  ana = await w.person('ph_ana'); ben = await w.person('ph_ben'); eve = await w.person('ph_eve');
  fam = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
  await ben.call('POST', `/api/invites/${fam}/${inv.id}/accept`);
});

test('public photo post: up to 10 Cloudinary pictures, a slideshow of 3 s each', async () => {
  advance(31_000);
  const r = await ana.call('POST', '/api/videos', { photos: [1, 2, 3].map((n) => ({ public_id: pid(ana, n), width: 1080, height: 1350 })), caption: 'Cuti di Melaka #cuti', category: 'travel' });
  assert.equal(r.status, 201, r.error);
  const v = r.video;
  assert.equal(v.kind, 'photo');
  assert.equal(v.photoCount, 3);
  assert.equal(v.duration, 9);
  assert.equal(v.videoUrl, null);
  assert.match(v.photoUrls[0], /\/image\/upload\/w_1080,h_1920,c_limit,q_auto\/vemy\/photos\//);
  assert.match(v.coverUrl, /\/image\/upload\/w_480/);
  assert.equal(w.raw.docs.get(`videos/${v.id}`).soundId, null, 'no "original sound" for photos');
  assert.ok((await eve.call('GET', '/api/feed/foryou?count=10')).items.some((x) => x.id === v.id));
});

test('photo posts are checked: own folder only, 1-10 pictures, no sound or remix', async () => {
  advance(31_000);
  assert.equal((await ana.call('POST', '/api/videos', { photos: [{ public_id: pid(ben, 1) }], caption: 'x' })).status, 400);
  advance(31_000);
  assert.equal((await ana.call('POST', '/api/videos', { photos: Array.from({ length: 11 }, (_, i) => ({ public_id: pid(ana, i) })), caption: 'x' })).status, 400);
  advance(31_000);
  assert.equal((await ana.call('POST', '/api/videos', { photos: [{ public_id: pid(ana, 9) }], soundId: 'abcdefabcdef', caption: 'x' })).status, 400);
  // straight to the database: someone else's pictures, or a video id dressed up as photos
  advance(31_000);
  const base = {
    ownerId: ana.uid, caption: 'x', category: 'other', soundTitle: '', soundId: null, publicId: null, format: 'jpg', duration: 3, width: 1, height: 1, coverOffset: 0,
    privacy: 'public', hidden: false, allowComments: true, allowRemix: true, remixOf: null, remixType: null, views: 0, completions: 0, likes: 0, comments: 0,
    favorites: 0, shares: 0, createdAt: ana.db.FV.serverTimestamp(), hashtags: [], keywords: [], storage: 'cloudinary', circleId: null, kind: 'photo',
  };
  await denied(ana.db.doc('videos/forgedph0001').set({ ...base, photos: [pid(ben, 1)] }));
  await denied(ana.db.doc('videos/forgedph0002').set({ ...base, photos: [pid(ana, 1), 'vemy/videos/x/y'] }));
});

test('Circle photo post: pictures kept in Firestore, members see each one, others don\'t', async () => {
  advance(31_000);
  const m = await ana.call('POST', '/api/vmedia', { mime: 'image/jpeg', photos: [pic(1), pic(2)], cover: new Uint8Array(3000).fill(1) });
  assert.equal(m.status, 201, m.error);
  const r = await ana.call('POST', '/api/videos', { media: { id: m.id, mime: 'image/jpeg', kind: 'photos', count: 2, width: 1080, height: 1440 }, privacy: 'circle', circleId: fam, caption: 'family photos', keepDays: 7 });
  assert.equal(r.status, 201, r.error);
  assert.deepEqual([r.video.kind, r.video.photoCount, r.video.privateMedia, r.video.photoUrls], ['photo', 2, true, null]);
  const second = await ben.call('GET', `/api/vmedia/${m.id}/1`);
  assert.equal(second.mime, 'image/jpeg');
  assert.equal(second.bytes.length, 150_002);
  assert.equal((await ben.call('GET', `/api/vmedia/${m.id}/5`)).status, 404);
  assert.equal((await eve.call('GET', `/api/vmedia/${m.id}/0`)).status, 404);
  await denied(eve.db.doc(`vmedia/${m.id}/chunks/0`).get());
  // too big a picture, or too many, are refused
  advance(31_000);
  assert.equal((await ana.call('POST', '/api/vmedia', { mime: 'image/jpeg', photos: [new Uint8Array(950_000)] })).status, 400);
  advance(31_000);
  assert.equal((await ana.call('POST', '/api/vmedia', { mime: 'image/jpeg', photos: Array.from({ length: 11 }, (_, i) => pic(i)) })).status, 400);
});

test('an upload preset that adds its own folder (older "tiktik/" presets) still works - own folder only', async () => {
  advance(31_000);
  const own = await ana.call('POST', '/api/videos', { upload: { public_id: `tiktik/vemy/videos/${ana.uid}/presetclip01`, format: 'mp4', duration: 6, width: 540, height: 960 }, caption: 'preset folder' });
  assert.equal(own.status, 201, own.error);
  advance(31_000);
  const other = await ana.call('POST', '/api/videos', { upload: { public_id: `tiktik/vemy/videos/${ben.uid}/presetclip02`, format: 'mp4', duration: 6, width: 540, height: 960 }, caption: 'not mine' });
  assert.equal(other.status, 403);
});
