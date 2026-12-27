// "Keep for 7 / 30 days": Circle posts and Play sessions disappear for everyone when their time is up,
// and are then deleted by the app (Firestore TTL needs a paid plan, so the rules do the hiding).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let cai; let fam;
const DAY = 86_400_000;
before(async () => {
  ana = await w.person('ex_ana'); ben = await w.person('ex_ben'); cai = await w.person('ex_cai');
  fam = (await ana.call('POST', '/api/circles', { name: 'Keluarga', kind: 'family' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
  for (const p of [ben, cai]) assert.equal((await p.call('POST', `/api/invites/${fam}/${inv.id}/accept`)).joined, true);
});

test('Circle post kept for 7 days: visible before, gone for members after, then deleted', async () => {
  const r = await w.post(ana, 'seven days', { privacy: 'circle', circleId: fam, keepDays: 7 });
  assert.equal(r.status, 201, r.error);
  const id = r.video.id;
  assert.ok(r.video.expiresAt > Date.now() + 6 * DAY && r.video.expiresAt <= Date.now() + 7 * DAY + 60_000);
  const keep = await w.post(ana, 'forever', { privacy: 'circle', circleId: fam });
  assert.equal(keep.video.expiresAt, null);
  assert.equal((await ben.call('GET', `/api/videos/${id}`)).status, 200);
  assert.ok((await ben.call('GET', `/api/circles/${fam}/feed`)).items.some((v) => v.id === id));
  // a longer time than allowed, or on a public post, is refused by the rules
  advance(31_000);
  await denied(ana.db.doc('videos/forged000001').set({ ownerId: ana.uid, expiresAt: ana.db.FV.ts(Date.now() + 90 * DAY) }));

  advance(8 * DAY);
  // the database itself refuses the post and its file
  await denied(ben.db.doc(`videos/${id}`).get());
  await denied(ben.db.doc(`vmedia/${id}/chunks/0`).get());
  assert.equal((await ben.call('GET', `/api/videos/${id}`)).status, 404);
  // the Circle list leaves it out, and the member's app clears it away
  const feed = (await ben.call('GET', `/api/circles/${fam}/feed`)).items.map((v) => v.id);
  assert.ok(!feed.includes(id) && feed.includes(keep.video.id), 'expired post hidden, kept post stays');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.raw.docs.get(`videos/${id}`), undefined, 'post deleted');
  assert.equal(w.raw.docs.get(`vmedia/${id}`), undefined, 'file deleted');
  assert.ok(w.raw.docs.get(`videos/${keep.video.id}`), 'the other post is untouched');
});

test('the owner\'s daily clean-up removes expired posts nobody opened', async () => {
  const r = await w.post(ana, 'thirty days', { privacy: 'circle', circleId: fam, keepDays: 30 });
  advance(31 * DAY);
  const out = await ana.call('POST', '/api/me/cleanup');
  assert.equal(out.posts, 1);
  assert.equal(w.raw.docs.get(`videos/${r.video.id}`), undefined);
  // non-members can never clear someone else's post
  const s = await w.post(ana, 'week', { privacy: 'circle', circleId: fam, keepDays: 7 });
  const eve = await w.person('ex_eve');
  advance(8 * DAY);
  await denied(eve.db.doc(`videos/${s.video.id}`).delete());
});

test('Play session kept 7 days after the deadline, then gone for players and deleted by the host', async () => {
  advance(10_100);
  const r = await ana.call('POST', '/api/play/rooms', { activity: 'relay', title: 'Raya relay', circleId: fam, invited: [ben.uid, cai.uid], deadlineDays: 3, keepDays: 7 });
  assert.equal(r.status, 201, r.error);
  const id = r.id;
  for (const p of [ben, cai]) await p.call('POST', `/api/play/rooms/${id}/accept`);
  const v = await ben.call('GET', `/api/play/rooms/${id}`);
  assert.ok(v.expiresAt > Date.now() + 9 * DAY);
  advance(9 * DAY);
  assert.equal((await ben.call('GET', `/api/play/rooms/${id}`)).status, 200, 'still kept on day 9');
  advance(2 * DAY);
  await denied(ben.db.doc(`rooms/${id}`).get());
  assert.equal((await ben.call('GET', `/api/play/rooms/${id}`)).status, 404);
  assert.ok(!(await ben.call('GET', '/api/play')).active.some((x) => x.id === id));
  await ana.call('GET', '/api/play');
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(w.raw.docs.get(`rooms/${id}`), undefined, 'the host\'s app deleted it');
  // a keeping time beyond the limit is refused
  advance(10_100);
  await denied(ana.db.doc('rooms/forged000001').set({ hostId: ana.uid, expiresAt: ana.db.FV.ts(Date.now() + 200 * DAY) }));
});
