// Watch Together, Voice Reply and Who's in it - the app's routes and the database rules.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let cai; let eve; let fam; let pub; let cv;
before(async () => {
  ana = await w.person('wt_ana'); ben = await w.person('wt_ben'); cai = await w.person('wt_cai'); eve = await w.person('wt_eve');
  fam = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
  for (const p of [ben, cai]) await p.call('POST', `/api/invites/${fam}/${inv.id}/accept`);
  pub = (await w.post(eve, 'public clip')).video;
  cv = (await w.post(ana, 'family clip', { privacy: 'circle', circleId: fam })).video;
  // ben and ana are friends (follow each other)
  await ana.call('POST', '/api/users/wt_ben/follow'); await ben.call('POST', '/api/users/wt_ana/follow');
});

test('Watch Together: invite, everyone in sync, chat, only members can see it', async () => {
  const people = await ana.call('GET', `/api/watch/people?video=${pub.id}`);
  assert.ok(people.circles.some((c) => c.people.some((p) => p.username === 'wt_ben')));
  assert.ok(people.friends.some((p) => p.username === 'wt_ben'));
  const r = await ana.call('POST', '/api/watch', { videoId: pub.id, invite: [ben.uid] });
  assert.equal(r.status, 201, r.error);
  // ben gets an invitation in Activity that opens the session
  const n = (await ben.call('GET', '/api/notifications')).items.find((x) => x.type === 'watch');
  assert.equal(n.watchId, r.id);
  const s = await ben.call('GET', `/api/watch/${r.id}`);
  assert.deepEqual([s.isHost, s.members.length, s.video.id], [false, 2, pub.id]);
  // anyone in the session can play / pause / jump
  assert.equal((await ben.call('POST', `/api/watch/${r.id}/state`, { playing: true, pos: 12.5 })).ok, true);
  const st = w.raw.docs.get(`watch/${r.id}`).state;
  assert.equal(st.playing, true); assert.equal(st.pos, 12.5);
  assert.equal((await ben.call('POST', `/api/watch/${r.id}/chat`, { text: 'Cantiknya!' })).status, 201);
  // outsiders: no session, no chat, no state changes
  assert.equal((await eve.call('GET', `/api/watch/${r.id}`)).status, 404);
  await denied(eve.db.doc(`watch/${r.id}`).get());
  await denied(eve.db.collection(`watch/${r.id}/chat`).get());
  await denied(eve.db.doc(`watch/${r.id}`).update({ state: { playing: false, pos: 0, by: eve.uid, at: eve.db.FV.serverTimestamp() } }));
  // a member can't pretend another person pressed pause, or switch the video (host only)
  await denied(ben.db.doc(`watch/${r.id}`).update({ state: { playing: false, pos: 0, by: ana.uid, at: ben.db.FV.serverTimestamp() } }));
  assert.equal((await ben.call('POST', `/api/watch/${r.id}/next`, { videoId: pub.id })).status, 403);
  // only the host ends it for everyone
  assert.equal((await ben.call('DELETE', `/api/watch/${r.id}`)).status, 403);
  assert.equal((await ana.call('DELETE', `/api/watch/${r.id}`)).ok, true);
  assert.equal(w.raw.docs.get(`watch/${r.id}`), undefined);
});

test('Watch Together: at most 8 people, sessions end after 2 hours, Circle videos stay in the Circle', async () => {
  advance(11_000);
  assert.equal((await ana.call('POST', '/api/watch', { videoId: pub.id, invite: Array.from({ length: 8 }, (_, i) => `x${i}`) })).status, 400);
  assert.equal((await ana.call('POST', '/api/watch', { videoId: cv.id, invite: [eve.uid] })).status, 403, 'outsider for a Circle video');
  const r = await ana.call('POST', '/api/watch', { videoId: cv.id, invite: [ben.uid, cai.uid] });
  assert.equal(r.status, 201, r.error);
  assert.equal((await cai.call('GET', `/api/watch/${r.id}`)).video.id, cv.id);
  advance(2 * 3_600_000 + 60_000);
  assert.equal((await ben.call('GET', `/api/watch/${r.id}`)).status, 404, 'over after 2 hours');
  await denied(ben.db.doc(`watch/${r.id}`).get());
  // forged sessions: longer than 2 h, or someone else as host
  advance(11_000);
  const base = { videoId: pub.id, circleId: null, members: [eve.uid, ben.uid], state: { playing: false, pos: 0, by: eve.uid, at: eve.db.FV.serverTimestamp() },
    here: { [eve.uid]: eve.db.FV.serverTimestamp() }, createdAt: eve.db.FV.serverTimestamp() };
  let b = eve.db.batch();
  b.set(eve.db.doc('watch/forged000001'), { ...base, hostId: eve.uid, expiresAt: eve.db.FV.ts(Date.now() + 24 * 3_600_000) });
  b.set(eve.db.doc(`users/${eve.uid}/private/limits`), { lastWatch: eve.db.FV.serverTimestamp() }, { merge: true });
  await denied(b.commit());
  b = eve.db.batch();
  b.set(eve.db.doc('watch/forged000002'), { ...base, hostId: ben.uid, expiresAt: eve.db.FV.ts(Date.now() + 3_600_000) });
  b.set(eve.db.doc(`users/${eve.uid}/private/limits`), { lastWatch: eve.db.FV.serverTimestamp() }, { merge: true });
  await denied(b.commit());
});

test('Voice Reply: Circle videos only, members hear it, ≤15 s, owner gets told', async () => {
  advance(6000);
  const audio = new Uint8Array(40_000).fill(3);
  const r = await ben.call('POST', `/api/videos/${cv.id}/voices`, { audio, mime: 'audio/webm', duration: 9.4 });
  assert.equal(r.status, 201, r.error);
  const list = await cai.call('GET', `/api/videos/${cv.id}/voices`);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].audio.length, 40_000);
  assert.equal(list.items[0].canDelete, false);
  assert.ok((await ana.call('GET', '/api/notifications')).items.some((n) => n.type === 'voice'));
  // not on public videos, not for outsiders, not too long
  assert.equal((await ben.call('POST', `/api/videos/${pub.id}/voices`, { audio, mime: 'audio/webm', duration: 3 })).status, 404);
  assert.equal((await eve.call('GET', `/api/videos/${cv.id}/voices`)).status, 404);
  await denied(eve.db.collection(`videos/${cv.id}/voices`).get());
  advance(6000);
  assert.equal((await ben.call('POST', `/api/videos/${cv.id}/voices`, { audio, mime: 'audio/webm', duration: 30 })).status, 400);
  assert.equal((await ben.call('POST', `/api/videos/${cv.id}/voices`, { audio: new Uint8Array(400_000), mime: 'audio/webm', duration: 10 })).status, 400);
  // the video's owner can remove any; others only their own
  assert.equal((await cai.call('DELETE', `/api/videos/${cv.id}/voices/${r.id}`)).status, 403);
  assert.equal((await ana.call('DELETE', `/api/videos/${cv.id}/voices/${r.id}`)).ok, true);
});

test('Voice Reply: listed 10 at a time, newest first, "Show more" gets the rest', async () => {
  const ids = [];
  for (let i = 0; i < 12; i++) {
    advance(6000);
    const r = await (i % 2 ? ben : cai).call('POST', `/api/videos/${cv.id}/voices`, { audio: new Uint8Array(1000).fill(i), mime: 'audio/webm', duration: 2 });
    assert.equal(r.status, 201, r.error);
    ids.push(r.id);
  }
  const p1 = await ana.call('GET', `/api/videos/${cv.id}/voices`);
  assert.equal(p1.items.length, 10);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.items[0].id, ids[11], 'newest first');
  const p2 = await ana.call('GET', `/api/videos/${cv.id}/voices?cursor=${p1.cursor}`);
  assert.deepEqual(p2.items.map((x) => x.id), [ids[1], ids[0]]);
  assert.equal(p2.hasMore, false);
  for (const id of ids) await ana.call('DELETE', `/api/videos/${cv.id}/voices/${id}`);
});

test("Who's in it: the poster tags Circle members, members tag themselves, see someone's videos", async () => {
  assert.equal((await ana.call('POST', `/api/videos/${cv.id}/tags`, { uid: ben.uid })).status, 201);
  assert.ok((await ben.call('GET', '/api/notifications')).items.some((n) => n.type === 'tag'));
  assert.equal((await cai.call('POST', `/api/videos/${cv.id}/tags`, { uid: ben.uid })).status, 403, 'only the poster tags others');
  assert.equal((await cai.call('POST', `/api/videos/${cv.id}/tags`, { uid: cai.uid })).status, 201, 'tag yourself');
  assert.equal((await ana.call('POST', `/api/videos/${cv.id}/tags`, { uid: eve.uid })).status, 400, 'not in the Circle');
  const t = await ben.call('GET', `/api/videos/${cv.id}/tags`);
  assert.deepEqual(t.tagged.map((p) => p.username).sort(), ['wt_ben', 'wt_cai']);
  const vids = await cai.call('GET', `/api/circles/${fam}/people/${ben.uid}/videos`);
  assert.deepEqual(vids.items.map((x) => x.id), [cv.id]);
  assert.equal((await eve.call('GET', `/api/circles/${fam}/people/${ben.uid}/videos`)).status, 404);
  // straight to the database: tagging an outsider, or on someone else's behalf
  await denied(ana.db.doc(`videos/${cv.id}/tags/${eve.uid}`).set({ uid: eve.uid, by: ana.uid, videoId: cv.id, circleId: fam, createdAt: ana.db.FV.serverTimestamp() }));
  await denied(cai.db.doc(`videos/${cv.id}/tags/${ana.uid}`).set({ uid: ana.uid, by: cai.uid, videoId: cv.id, circleId: fam, createdAt: cai.db.FV.serverTimestamp() }));
  // ben removes himself
  assert.equal((await ben.call('DELETE', `/api/videos/${cv.id}/tags/${ben.uid}`)).ok, true);
});

test('Profile: Public and Circles are separate; Circle posts only show to people in that Circle', async () => {
  const pubAna = (await w.post(ana, 'ana public')).video;
  const own = await ana.call('GET', '/api/users/wt_ana/videos?tab=videos');
  assert.ok(own.items.some((x) => x.id === pubAna.id));
  assert.ok(!own.items.some((x) => x.id === cv.id), 'Circle post not in Public');
  assert.ok((await ana.call('GET', '/api/users/wt_ana/videos?tab=circles')).items.some((x) => x.id === cv.id));
  const prof = await ana.call('GET', '/api/users/wt_ana?with=videos');
  assert.ok(!prof.videos.some((x) => x.id === cv.id));
  // a Circle member sees it under Circles, an outsider doesn't
  assert.deepEqual((await cai.call('GET', '/api/users/wt_ana/videos?tab=circles')).items.map((x) => x.id), [cv.id]);
  assert.deepEqual((await eve.call('GET', '/api/users/wt_ana/videos?tab=circles')).items, []);
  assert.ok(!(await eve.call('GET', '/api/users/wt_ana/videos?tab=videos')).items.some((x) => x.id === cv.id));
});

test('Home Circles feed: videos from every Circle I am in, labelled; nothing for outsiders', async () => {
  const mine = await cai.call('GET', '/api/feed/circles?count=10');
  assert.equal(mine.status ?? 200, 200);
  const it = mine.items.find((x) => x.id === cv.id);
  assert.ok(it, 'member sees the Circle video');
  assert.equal(it.circleName, 'Family');
  assert.ok(mine.items.every((x) => x.privacy === 'circle'));
  const out = await eve.call('GET', '/api/feed/circles');
  assert.deepEqual(out.items, []);
  assert.equal(out.circles, 0);
  // public videos never show up here
  assert.ok(!mine.items.some((x) => x.id === pub.id));
});

test('the owner can edit a Circle post (caption, Say, audience) from More; a stray category in the request is ignored', async () => {
  advance(6000);
  const r = await ana.call('PATCH', `/api/videos/${cv.id}`, { caption: 'Family dinner - edited', privacy: 'circle', allowComments: false, hideLikes: true, category: 'dance' });
  assert.equal(r.status ?? 200, 200, r.error);
  assert.equal(r.video.caption, 'Family dinner - edited');
  assert.equal(w.raw.docs.get(`videos/${cv.id}`).allowComments, false);
  assert.equal((await ana.call('PATCH', `/api/videos/${cv.id}`, { privacy: 'private' })).video.privacy, 'private');
  assert.equal((await ana.call('PATCH', `/api/videos/${cv.id}`, { privacy: 'circle' })).video.privacy, 'circle');
  // someone else can't
  assert.equal((await ben.call('PATCH', `/api/videos/${cv.id}`, { caption: 'hacked' })).status, 403);
});
