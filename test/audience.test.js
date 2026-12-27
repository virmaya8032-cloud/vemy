// Changing who can watch ANY post: Public <-> Fans / Circle / Only me, moving the file between Cloudinary
// and Firestore when needed. The post keeps its id, Hi5s and Says; the rules check every step.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, denied, advance as advance0 } from './harness.js';

// a pretend Cloudinary: downloads give MP4-looking bytes; uploads answer with a public id in the person's folder
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/image/upload/')) return new Response(new Uint8Array(50_000).fill(3), { status: 200 });
  if (u.endsWith('.jpg')) return new Response(new Uint8Array(20_000).fill(2), { status: 200 });
  const b = new Uint8Array(u.includes('w_720') ? 1_500_000 : 3_000_000).fill(5); b.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
  return new Response(b, { status: 200 });
};
let uploads = 0;
globalThis.XMLHttpRequest = class {
  open(m, url) { this.url = url; }
  send(fd) {
    const id = String(fd.get('public_id')); uploads++;
    this.status = 200; this.responseText = JSON.stringify({ public_id: id, format: 'mp4', duration: 6 });
    setTimeout(() => this.onload(), 0);
  }
  get upload() { return {}; }
};

const w = world();
let ana; let ben; let cid;
before(async () => {
  ana = await w.person('aud_ana'); ben = await w.person('aud_ben');
  cid = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
});

test('Public -> Circle -> Fans -> Only me -> Public, keeping the same post', async () => {
  const v = (await w.post(ana, 'my trip')).video;
  assert.equal(v.privateMedia, false);
  // a Hi5 that must survive the moves
  await ben.call('POST', `/api/videos/${v.id}/like`);
  let r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'circle', circleId: cid });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.id, v.id);
  assert.equal(r.video.privacy, 'circle');
  assert.equal(r.video.privateMedia, true, 'the file now lives in private storage');
  assert.equal(r.publicCopyLeft, true, 'the app is told the old public copy is still on Cloudinary');
  assert.equal(r.video.stats.likes, 1, 'Hi5s kept');
  const media = w.raw.docs.get(`vmedia/${v.id}`);
  assert.equal(media.bytes, 1_500_000, 'the smaller (720p) copy was taken');
  // Ben is not in the Circle: he can no longer see it
  assert.equal((await ben.call('GET', `/api/videos/${v.id}`)).status, 404);
  r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'followers' });
  assert.equal(r.video.privacy, 'followers'); assert.equal(r.video.circleId, null);
  r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'private' });
  assert.equal(r.video.privacy, 'private');
  const before = uploads;
  r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'public' });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.privacy, 'public'); assert.equal(r.video.privateMedia, false);
  assert.equal(uploads, before + 1, 'uploaded to Cloudinary');
  assert.equal(w.raw.docs.get(`vmedia/${v.id}`), undefined, 'the private copy was removed');
  assert.equal(r.video.stats.likes, 1);
  assert.equal((await ben.call('GET', `/api/videos/${v.id}`)).status, 200);
});

test('a Circle post can move to another Circle of mine, not to one I am not in', async () => {
  const v = (await w.post(ana, 'family only', { privacy: 'circle', circleId: cid })).video;
  const other = (await ana.call('POST', '/api/circles', { name: 'Work', kind: 'work' })).circle.id;
  assert.equal((await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'circle', circleId: other })).video.circleId, other);
  const bens = (await ben.call('POST', '/api/circles', { name: 'Ben only', kind: 'friends' })).circle.id;
  assert.equal((await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'circle', circleId: bens })).status, 403);
  // and straight to the database: refused too
  await denied(ana.db.collection('videos').doc(v.id).update({ circleId: bens }));
});

test('every audience to every other: Fans and Only-me posts can go to a Circle, and back to Public', async () => {
  for (const from of ['followers', 'private']) {
    const v = (await w.post(ana, `was ${from}`, { privacy: from })).video;
    assert.equal(v.circleId, null);
    let r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'circle', circleId: cid });
    assert.equal(r.status, 200, r.error);
    assert.equal(r.video.privacy, 'circle'); assert.equal(r.video.circleId, cid);
    advance0(31_000);
    r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'public' });
    assert.equal(r.status, 200, r.error);
    assert.equal(r.video.privacy, 'public'); assert.equal(r.video.circleId, null); assert.equal(r.video.privateMedia, false);
    advance0(31_000); // uploads are at least 20 s apart
    r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: from });
    assert.equal(r.status, 200, r.error);
    assert.equal(r.video.privacy, from);
    advance0(31_000);
  }
  // a Circle needs one I belong to
  advance0(31_000);
  const v = (await w.post(ana, 'no circle given', { privacy: 'followers' })).video;
  assert.ok(v, 'posted');
  const nc = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'circle' });
  assert.equal(nc.status, 400); assert.equal(nc.error, 'Choose a Circle.');
});

test('only the owner can change it; nobody can point a post at a file that is not theirs', async () => {
  const v = (await w.post(ana, 'mine')).video;
  assert.equal((await ben.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'private' })).status, 403);
  await denied(ben.db.collection('videos').doc(v.id).update({ privacy: 'private' }));
  const p = (await w.post(ana, 'private one', { privacy: 'private' })).video;
  await denied(ana.db.collection('videos').doc(p.id).update({ storage: 'cloudinary', privacy: 'public', publicId: `vemy/videos/${ben.uid}/stolen123`, format: 'mp4', small: false }));
  // a private file can't simply be flipped to Public in place (it must be uploaded to Cloudinary first)
  await denied(ana.db.collection('videos').doc(p.id).update({ privacy: 'public' }));
});

test('too big for private storage: a clear message, nothing changed', async () => {
  const v = (await w.post(ana, 'long one')).video;
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array(11 * 1024 * 1024), { status: 200 });
  try {
    const r = await ana.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'followers' });
    assert.equal(r.status, 413);
    assert.match(r.error, /up to 10 MB/);
  } finally { globalThis.fetch = real; }
  assert.equal((await ana.call('GET', `/api/videos/${v.id}`)).video.privacy, 'public');
});

test('edit the video itself again: a new file for the same post (Public and private), only by the owner', async () => {
  const pub = (await w.post(ana, 'public clip')).video;
  await ben.call('POST', `/api/videos/${pub.id}/like`);
  const file = new File([new Uint8Array(400_000).fill(9)], 'edited.mp4', { type: 'video/mp4' });
  let r = await ana.call('POST', `/api/videos/${pub.id}/media`, { file, duration: 7.5, width: 720, height: 1280 });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.id, pub.id); assert.equal(r.video.duration, 7.5); assert.equal(r.video.stats.likes, 1);
  assert.notEqual(w.raw.docs.get(`videos/${pub.id}`).publicId, `vemy/videos/${ana.uid}/clip000001`);
  const priv = (await w.post(ana, 'fans clip', { privacy: 'followers' })).video;
  const { advance } = await import('./harness.js'); advance(21_000);
  r = await ana.call('POST', `/api/videos/${priv.id}/media`, { file, duration: 5, width: 720, height: 1280, cover: new Uint8Array(3000).fill(1) });
  assert.equal(r.status, 200, r.error);
  assert.equal(w.raw.docs.get(`vmedia/${priv.id}`).bytes, 400_000, 'the new file is stored');
  assert.equal(r.video.mimeType, 'video/mp4');
  assert.equal((await ben.call('POST', `/api/videos/${pub.id}/media`, { file })).status, 403);
  // directly: nobody can point someone else's post at a new file
  await denied(ben.db.collection('videos').doc(pub.id).update({ publicId: `vemy/videos/${ben.uid}/xxxxxxxx`, format: 'mp4', small: false, duration: 3, width: 1, height: 1, coverOffset: 0 }));
});

test('edit the pictures of a photo post again (Public and private), only by the owner', async () => {
  advance0(31_000);
  const pub = (await ana.call('POST', '/api/videos', { photos: [1, 2].map((n) => ({ public_id: `vemy/photos/${ana.uid}/orig00000${n}`, width: 1080, height: 1350 })), caption: 'two photos' })).video;
  await ben.call('POST', `/api/videos/${pub.id}/like`);
  const pics = [new Uint8Array(120_000).fill(4), new Uint8Array(110_000).fill(5), new Uint8Array(100_000).fill(6)];
  let r = await ana.call('POST', `/api/videos/${pub.id}/photos`, { photos: pics, width: 1080, height: 1080 });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.id, pub.id); assert.equal(r.video.photoCount, 3); assert.equal(r.video.stats.likes, 1);
  assert.ok(!w.raw.docs.get(`videos/${pub.id}`).photos.includes(`vemy/photos/${ana.uid}/orig000001`), 'new pictures');
  advance0(21_000);
  const m = await ana.call('POST', '/api/vmedia', { mime: 'image/jpeg', photos: [new Uint8Array(90_000).fill(1)] });
  const priv = (await ana.call('POST', '/api/videos', { media: { id: m.id, mime: 'image/jpeg', kind: 'photos', count: 1, width: 800, height: 800 }, privacy: 'followers', caption: 'fans photo' })).video;
  advance0(21_000);
  r = await ana.call('POST', `/api/videos/${priv.id}/photos`, { photos: pics.slice(0, 2), width: 1080, height: 1350, cover: new Uint8Array(2000).fill(2) });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.photoCount, 2);
  assert.equal(w.raw.docs.get(`vmedia/${priv.id}`).chunks, 2);
  assert.equal((await ben.call('POST', `/api/videos/${pub.id}/photos`, { photos: pics })).status, 403);
  // straight to the database: nobody can point someone else's photo post at other pictures, and no video ids
  await denied(ben.db.collection('videos').doc(pub.id).update({ photos: [`vemy/photos/${ben.uid}/xxxxxxxx`], width: 1, height: 1 }));
  await denied(ana.db.collection('videos').doc(pub.id).update({ photos: [`vemy/videos/${ana.uid}/xxxxxxxx`], width: 1, height: 1 }));
  // videos still use "edit the video itself"
  const vid = (await w.post(ana, 'a video')).video;
  assert.equal((await ana.call('POST', `/api/videos/${vid.id}/photos`, { photos: pics })).status, 400);
});

test('Discover shows Public only; Fans go to Buddy, Circle to Circles, Only me to my own profile', async () => {
  const cai = await w.person('aud_cai');
  await cai.call('POST', '/api/users/aud_ana/follow');
  advance0(6000);
  const inv = (await ana.call('POST', `/api/circles/${cid}/invites`, { maxUses: 5 })).invite;
  const joined = await cai.call('POST', `/api/invites/${cid}/${inv.id}/accept`);
  assert.equal(joined.status, 200, joined.error);
  const made = {};
  for (const p of ['public', 'followers', 'circle', 'private']) {
    advance0(31_000);
    made[p] = (await w.post(ana, `feeds ${p}`, { privacy: p, ...(p === 'circle' ? { circleId: cid } : {}) })).video.id;
    assert.ok(made[p], p);
  }
  const ids = async (who, url) => (await who.call('GET', url)).items.map((v) => v.id);
  for (const who of [cai, ana]) {
    const fy = await ids(who, '/api/feed/foryou?count=20');
    assert.ok(fy.includes(made.public));
    for (const p of ['followers', 'circle', 'private']) assert.ok(!fy.includes(made[p]), `${p} must not be in Discover`);
  }
  const buddy = await ids(cai, '/api/feed/following?count=20');
  assert.ok(buddy.includes(made.followers)); assert.ok(!buddy.includes(made.circle)); assert.ok(!buddy.includes(made.private));
  const circles = await ids(cai, '/api/feed/circles?count=20');
  assert.ok(circles.includes(made.circle)); assert.ok(!circles.includes(made.followers)); assert.ok(!circles.includes(made.private));
  // after a change of audience it moves feeds too
  advance0(31_000);
  await ana.call('POST', `/api/videos/${made.public}/audience`, { privacy: 'followers' });
  assert.ok(!(await ids(cai, '/api/feed/foryou?count=20')).includes(made.public));
  assert.ok((await ids(cai, '/api/feed/following?count=20')).includes(made.public));
});

test('an admin can set any post to Public, Fans, Circle (the owner\'s) or Only me; others cannot', async () => {
  const boss = await w.person('aud_boss'); w.makeAdmin(boss);
  const eve = await w.person('aud_eve');
  advance0(31_000);
  const evesCircle = (await eve.call('POST', '/api/circles', { name: 'Eve family', kind: 'family' })).circle.id;
  advance0(31_000);
  const pub = (await w.post(eve, 'deepavali clip')).video;
  const ids = async (url) => (await ana.call('GET', url)).items.map((v) => v.id);
  assert.ok((await ids('/api/feed/foryou?count=20')).includes(pub.id));
  // Public -> Only me (file stays): off Discover at once; the owner still has it, the admin can open it
  let r = await boss.call('POST', `/api/admin/videos/${pub.id}/audience`, { privacy: 'private' });
  assert.equal(r.status, 200, r.error);
  assert.ok(!(await ids('/api/feed/foryou?count=20')).includes(pub.id));
  assert.equal((await eve.call('GET', `/api/videos/${pub.id}`)).video.privacy, 'private');
  assert.equal((await boss.call('GET', `/api/videos/${pub.id}`)).status, 200);
  assert.equal((await ana.call('GET', `/api/videos/${pub.id}`)).status, 404);
  // Only me -> Fans: the file moves to private storage, still the owner's
  r = await boss.call('POST', `/api/admin/videos/${pub.id}/audience`, { privacy: 'followers' });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.privacy, 'followers'); assert.equal(r.video.privateMedia, true);
  assert.equal(w.raw.docs.get(`vmedia/${pub.id}`).ownerId, eve.uid, 'the file stays the owner\'s');
  // -> a Circle the owner is in (not one only the admin is in)
  advance0(31_000);
  const bossCircle = (await boss.call('POST', '/api/circles', { name: 'Boss only', kind: 'friends' })).circle.id;
  assert.equal((await boss.call('POST', `/api/admin/videos/${pub.id}/audience`, { privacy: 'circle', circleId: bossCircle })).status, 403);
  r = await boss.call('POST', `/api/admin/videos/${pub.id}/audience`, { privacy: 'circle', circleId: evesCircle });
  assert.equal(r.status, 200, r.error); assert.equal(r.video.circleId, evesCircle);
  // the owner's Circles, for the admin's chooser
  assert.deepEqual((await boss.call('GET', `/api/admin/users/${eve.uid}/circles`)).items.map((x) => x.id), [evesCircle]);
  assert.equal((await ana.call('GET', `/api/admin/users/${eve.uid}/circles`)).status, 403);
  // -> Public again: uploaded into the OWNER's folder, back in Discover
  r = await boss.call('POST', `/api/admin/videos/${pub.id}/audience`, { privacy: 'public' });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.video.privateMedia, false);
  assert.match(w.raw.docs.get(`videos/${pub.id}`).publicId, new RegExp(`/videos/${eve.uid}/`));
  assert.ok((await ids('/api/feed/foryou?count=20')).includes(pub.id));
  // not an admin: refused, also straight to the database
  assert.equal((await ana.call('POST', `/api/admin/videos/${pub.id}/audience`, { privacy: 'private' })).status, 403);
  await denied(ana.db.collection('videos').doc(pub.id).update({ privacy: 'private' }));
  // even an admin can't sneak another field in with it
  await denied(boss.db.collection('videos').doc(pub.id).update({ privacy: 'private', caption: 'changed' }));
});
