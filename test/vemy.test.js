// Vemy additions: audiences (Followers / Circle / Only me) with media held in Firestore, Circles and
// invitations, reposts, reactions, hidden like counts, viewing history and the owner admin account.
// Every call runs through the real firestore.rules (see harness.js).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let cai; let dee; let eve;

before(async () => {
  ana = await w.person('ana');
  ben = await w.person('ben');
  cai = await w.person('cai');
  dee = await w.person('dee');
  eve = await w.person('eve');
});

const mediaOf = (p, id, part = 'video') => p.call('GET', `/api/vmedia/${id}/${part}`);

test('Only me: real privacy - the post, its media and thumbnail are unreadable to others', async () => {
  const bytes = new Uint8Array(2_500_000).map((_, i) => i % 251);
  const r = await w.post(ana, 'just for me', { privacy: 'private', bytes });
  assert.equal(r.status, 201, r.error);
  const id = r.video.id;
  assert.equal(r.video.privateMedia, true);
  assert.equal(r.video.videoUrl, null);
  const own = await mediaOf(ana, id);
  assert.equal(own.status, 200);
  assert.deepEqual(own.bytes, bytes, 'reassembled from 3 chunks byte-for-byte');
  assert.equal((await mediaOf(ben, id)).status, 404);
  assert.equal((await mediaOf(ben, id, 'cover')).status, 404);
  assert.equal((await w.anon().call('GET', `/api/vmedia/${id}/video`)).status, 404);
  assert.equal((await ben.call('GET', `/api/videos/${id}`)).status, 404);
  // straight to Firestore
  await denied(ben.db.doc(`vmedia/${id}/chunks/0`).get());
  await denied(ben.db.doc(`vmedia/${id}/chunks/cover`).get());
  await denied(ben.db.doc(`vmedia/${id}`).get());
  await denied(ben.db.doc(`videos/${id}`).get());
  await denied(ben.db.collection('comments').where('videoId', '==', id).get());
  // cannot be switched to Public (media lives in Firestore), can't be reposted or reacted to by others
  assert.equal((await ana.call('PATCH', `/api/videos/${id}`, { privacy: 'public' })).status, 400);
  await denied(ana.db.doc(`videos/${id}`).update({ privacy: 'public' }));
  assert.equal((await ben.call('POST', `/api/videos/${id}/reactions`, { emoji: 'love' })).status, 404);
});

test('private media limits: 10 MB cap, owner-only chunk writes, no edits after posting', async () => {
  advance(31_000);
  const big = new Uint8Array(10 * 1024 * 1024 + 1);
  const r = await ana.call('POST', '/api/vmedia', { bytes: big, mime: 'video/webm' });
  assert.equal(r.status, 413);
  assert.match(r.error, /10 MB/);
  // header straight to Firestore with a fake size, or someone else's id
  const d = ana.db;
  await denied(d.doc('vmedia/fake1').set({ ownerId: ana.uid, mime: 'video/webm', bytes: 50 * 1024 * 1024, chunks: 60, coverBytes: 0, createdAt: d.FV.serverTimestamp() }));
  await denied(d.doc('vmedia/fake2').set({ ownerId: ben.uid, mime: 'video/webm', bytes: 10, chunks: 1, coverBytes: 0, createdAt: d.FV.serverTimestamp() }));
  // a rate-limited, valid upload; then a stranger tries to add/replace chunks
  advance(21_000);
  const ok = await ana.call('POST', '/api/vmedia', { bytes: new Uint8Array(1000), mime: 'video/webm' });
  assert.equal(ok.status, 201);
  await denied(ben.db.doc(`vmedia/${ok.id}/chunks/0`).set({ d: ben.db.FV.bytes(new Uint8Array(10)) }));
  await denied(ana.db.doc(`vmedia/${ok.id}/chunks/99`).set({ d: ana.db.FV.bytes(new Uint8Array(10)) }));
  // a second upload within 20 s is refused
  const quick = await ana.call('POST', '/api/vmedia', { bytes: new Uint8Array(1000), mime: 'video/webm' });
  assert.equal(quick.status, 429);
  // after posting, the media is frozen
  advance(31_000);
  const post = await ana.call('POST', '/api/videos', { media: { id: ok.id, mime: 'video/webm', duration: 3, width: 1, height: 1 }, privacy: 'private', caption: 'x' });
  assert.equal(post.status, 201, post.error);
  await denied(ana.db.doc(`vmedia/${ok.id}/chunks/0`).set({ d: ana.db.FV.bytes(new Uint8Array(10)) }));
  // someone else cannot post a video that uses Ana's media
  advance(21_000);
  const other = await ana.call('POST', '/api/vmedia', { bytes: new Uint8Array(1000), mime: 'video/webm' });
  advance(31_000);
  const steal = await ben.call('POST', '/api/videos', { media: { id: other.id, mime: 'video/webm', duration: 3 }, privacy: 'private', caption: 'mine now' });
  assert.equal(steal.status, 403);
});

test('Followers: only followers see the post, its media and comments; unfollowing ends access', async () => {
  const r = await w.post(ana, 'followers only #secret', { privacy: 'followers' });
  assert.equal(r.status, 201, r.error);
  const id = r.video.id;
  assert.equal((await ben.call('GET', `/api/videos/${id}`)).status, 404);
  await ben.call('POST', '/api/users/ana/follow');
  assert.equal((await ben.call('GET', `/api/videos/${id}`)).status, 200);
  assert.equal((await mediaOf(ben, id)).status, 200);
  advance(4000);
  assert.equal((await ben.call('POST', `/api/videos/${id}/comments`, { body: 'nice' })).status, 201);
  // profile and Following feed include it for followers
  assert.ok((await ben.call('GET', '/api/users/ana/videos?tab=videos')).items.some((v) => v.id === id));
  assert.ok((await ben.call('GET', '/api/feed/following')).items.some((v) => v.id === id));
  // not for others, not in public feeds, not in hashtags/search
  assert.ok(!(await cai.call('GET', '/api/users/ana/videos?tab=videos')).items.some((v) => v.id === id));
  assert.ok(!(await cai.call('GET', '/api/feed/foryou?count=20')).items.some((v) => v.id === id));
  assert.ok(!(await cai.call('GET', '/api/search?q=followers')).videos?.some?.((v) => v.id === id));
  assert.equal((await cai.call('GET', `/api/videos/${id}/comments`)).status, 404);
  await denied(cai.db.collection('comments').where('videoId', '==', id).where('parentId', '==', null).where('hidden', '==', false).orderBy('likes', 'desc').orderBy('createdAt', 'desc').get());
  // cannot be reposted (not public)
  assert.equal((await ben.call('POST', `/api/videos/${id}/repost`)).status, 403);
  await denied((async () => { const b = ben.db.batch(); b.set(ben.db.doc(`videos/${id}/reposts/${ben.uid}`), { uid: ben.uid, videoId: id, createdAt: ben.db.FV.serverTimestamp() }); b.update(ben.db.doc(`videos/${id}`), { reposts: ben.db.FV.increment(1) }); return b.commit(); })());
  // sending it in a DM gives the receiver nothing
  await cai.call('POST', '/api/users/ben/follow');
  await ben.call('POST', '/api/users/cai/follow');
  advance(2000);
  assert.equal((await ben.call('POST', '/api/messages/cai', { videoId: id })).status, 201);
  assert.equal((await cai.call('GET', `/api/videos/${id}`)).status, 404);
  assert.equal((await mediaOf(cai, id)).status, 404);
  // unfollowing removes access at once
  await ben.call('DELETE', '/api/users/ana/follow');
  assert.equal((await ben.call('GET', `/api/videos/${id}`)).status, 404);
  assert.equal((await mediaOf(ben, id)).status, 404);
});

let fam; let invite;
test('Circles: create, invite link, join, chronological circle feed, comments inherit access', async () => {
  const r = await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family', description: 'Us' });
  assert.equal(r.status, 201, r.error);
  fam = r.circle.id;
  const inv = await ana.call('POST', `/api/circles/${fam}/invites`, { days: 7, maxUses: 2 });
  assert.equal(inv.status, 201);
  invite = inv.invite;
  assert.match(invite.path, new RegExp(`^/join/${fam}/[A-Za-z0-9]{20,}$`));
  // the link shows the name only; it does not open the circle or any video
  const info = await ben.call('GET', `/api/invites/${fam}/${invite.id}`);
  assert.deepEqual([info.circleName, info.state, info.member], ['Family', 'ok', false]);
  await denied(ben.db.doc(`circles/${fam}`).get());
  assert.equal((await ben.call('GET', `/api/circles/${fam}/feed`)).status, 404);
  // join
  const j = await ben.call('POST', `/api/invites/${fam}/${invite.id}/accept`);
  assert.equal(j.joined, true, j.error);
  assert.equal((await ben.call('GET', '/api/circles')).items[0].name, 'Family');
  // posts
  const p1 = await w.post(ana, 'family 1', { privacy: 'circle', circleId: fam });
  assert.equal(p1.status, 201, p1.error);
  const p2 = await w.post(ben, 'family 2', { privacy: 'circle', circleId: fam });
  assert.equal(p2.status, 201, p2.error);
  const feed = await ben.call('GET', `/api/circles/${fam}/feed`);
  assert.deepEqual(feed.items.map((v) => v.caption), ['family 2', 'family 1'], 'newest first, members only');
  assert.equal((await mediaOf(ben, p1.video.id)).status, 200);
  assert.equal((await mediaOf(ben, p1.video.id, 'cover')).status, 200);
  advance(4000);
  assert.equal((await ben.call('POST', `/api/videos/${p1.video.id}/comments`, { body: 'love it' })).status, 201);
  assert.equal((await ben.call('POST', `/api/videos/${p1.video.id}/reactions`, { emoji: 'love' })).counts.love, 1);
  // outsiders get nothing
  for (const path of [`/api/videos/${p1.video.id}`, `/api/videos/${p1.video.id}/comments`, `/api/videos/${p1.video.id}/reactions`, `/api/vmedia/${p1.video.id}/video`]) {
    assert.equal((await cai.call('GET', path)).status, 404, path);
  }
  await denied(cai.db.collection('videos').where('circleId', '==', fam).where('privacy', '==', 'circle').where('hidden', '==', false).orderBy('createdAt', 'desc').get());
  await denied(cai.db.collection(`circles/${fam}/members`).get());
  // non-members cannot post into the circle
  const sneak = await w.post(cai, 'sneak', { privacy: 'circle', circleId: fam });
  assert.equal(sneak.status, 403);
  // not in public feeds
  assert.ok(!(await cai.call('GET', '/api/feed/foryou?count=20')).items.some((v) => v.circleId === fam));
});

test('invitations: usage limit, expiry, cancellation, and no forging', async () => {
  // 2 uses: ben used one, cai uses the second, dee is refused
  assert.equal((await cai.call('POST', `/api/invites/${fam}/${invite.id}/accept`)).joined, true);
  const full = await dee.call('POST', `/api/invites/${fam}/${invite.id}/accept`);
  assert.equal(full.status, 410);
  assert.match(full.error, /used up/);
  // forge membership / bump uses directly
  await denied(dee.db.doc(`circles/${fam}/members/${dee.uid}`).set({ uid: dee.uid, circleId: fam, role: 'member', joinedAt: dee.db.FV.serverTimestamp(), inviteId: invite.id }));
  await denied(dee.db.doc(`circles/${fam}/members/${dee.uid}`).set({ uid: dee.uid, circleId: fam, role: 'owner', joinedAt: dee.db.FV.serverTimestamp(), inviteId: null }));
  await denied(dee.db.doc(`circles/${fam}/invites/${invite.id}`).update({ maxUses: 99 }));
  await denied(dee.db.doc(`circles/${fam}/invites/${'X'.repeat(24)}`).set({ circleId: fam, circleName: 'Family', createdBy: dee.uid, expiresAt: dee.db.FV.ts(Date.now() + 86400000), maxUses: 5, uses: 0, revoked: false, createdAt: dee.db.FV.serverTimestamp(), lastJoiner: null }));
  // members (non-admin) cannot invite or list invites
  advance(6000);
  assert.equal((await ben.call('POST', `/api/circles/${fam}/invites`, {})).status, 403);
  await denied(ben.db.collection(`circles/${fam}/invites`).get());
  // expiry
  advance(6000);
  const short = (await ana.call('POST', `/api/circles/${fam}/invites`, { days: 1, maxUses: 5 })).invite;
  advance(25 * 3600_000);
  const late = await dee.call('POST', `/api/invites/${fam}/${short.id}/accept`);
  assert.equal(late.status, 410);
  assert.match(late.error, /expired/);
  // cancellation
  const fresh = (await ana.call('POST', `/api/circles/${fam}/invites`, { days: 7, maxUses: 5 })).invite;
  assert.equal((await ana.call('DELETE', `/api/circles/${fam}/invites/${fresh.id}`)).ok, true);
  const cancelled = await dee.call('POST', `/api/invites/${fam}/${fresh.id}/accept`);
  assert.equal(cancelled.status, 410);
  assert.match(cancelled.error, /cancelled/);
  // invitations can't be valid for more than 30 days
  advance(6000);
  await denied(ana.db.doc(`circles/${fam}/invites/${'Y'.repeat(24)}`).set({ circleId: fam, circleName: 'Family', createdBy: ana.uid, expiresAt: ana.db.FV.ts(Date.now() + 40 * 86400000), maxUses: 5, uses: 0, revoked: false, createdAt: ana.db.FV.serverTimestamp(), lastJoiner: null }));
});

test('roles: only the owner promotes; admins invite and remove members; removed members lose access and cannot rejoin', async () => {
  const cId = cai.uid;
  // ben (member) cannot remove cai or promote himself
  assert.equal((await ben.call('DELETE', `/api/circles/${fam}/members/${cId}`)).status, 403);
  await denied(ben.db.doc(`circles/${fam}/members/${ben.uid}`).update({ role: 'admin' }));
  // owner makes ben admin
  assert.equal((await ana.call('PATCH', `/api/circles/${fam}/members/${ben.uid}`, { role: 'admin' })).role, 'admin');
  // admin removes cai
  const p = await w.post(ana, 'after removal', { privacy: 'circle', circleId: fam });
  assert.equal((await cai.call('GET', `/api/videos/${p.video.id}`)).status, 200, 'member before removal');
  assert.equal((await ben.call('DELETE', `/api/circles/${fam}/members/${cId}`)).ok, true);
  assert.equal((await cai.call('GET', `/api/videos/${p.video.id}`)).status, 404, 'no access after removal');
  assert.equal((await mediaOf(cai, p.video.id)).status, 404);
  assert.equal((await cai.call('GET', `/api/circles/${fam}/feed`)).status, 404);
  // a still-valid link does not let a removed member back in
  advance(6000);
  const again = (await ana.call('POST', `/api/circles/${fam}/invites`, { days: 7, maxUses: 5 })).invite;
  const back = await cai.call('POST', `/api/invites/${fam}/${again.id}/accept`);
  assert.equal(back.status, 403);
  // admins cannot remove the owner or other admins; members can leave; the owner cannot
  assert.equal((await ben.call('DELETE', `/api/circles/${fam}/members/${ana.uid}`)).status, 403);
  assert.equal((await dee.call('POST', `/api/invites/${fam}/${again.id}/accept`)).joined, true);
  assert.equal((await dee.call('POST', `/api/circles/${fam}/leave`)).ok, true);
  assert.equal((await ana.call('POST', `/api/circles/${fam}/leave`)).status, 400);
});

test('deleting a Circle removes memberships; its posts are no longer visible to former members', async () => {
  const r = await ana.call('POST', '/api/circles', { name: 'Project X', kind: 'project' });
  assert.equal(r.status, 201, r.error);
  const cid = r.circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${cid}/invites`, {})).invite;
  await eve.call('POST', `/api/invites/${cid}/${inv.id}/accept`);
  const p = await w.post(ana, 'project post', { privacy: 'circle', circleId: cid });
  assert.equal((await eve.call('GET', `/api/videos/${p.video.id}`)).status, 200);
  assert.equal((await eve.call('DELETE', `/api/circles/${cid}`)).status, 403, 'members cannot delete');
  assert.equal((await ana.call('DELETE', `/api/circles/${cid}`)).ok, true);
  assert.equal((await eve.call('GET', `/api/videos/${p.video.id}`)).status, 404);
  assert.ok(!(await eve.call('GET', '/api/circles')).items.some((c) => c.id === cid));
});

test('reposts: public videos only, counted once, listed on the profile, notify the author', async () => {
  const v = (await w.post(dee, 'public one')).video.id;
  const r = await eve.call('POST', `/api/videos/${v}/repost`);
  assert.equal(r.video.viewer.reposted, true);
  assert.equal(r.video.stats.reposts, 1);
  assert.equal((await eve.call('POST', `/api/videos/${v}/repost`)).video.stats.reposts, 1, 'idempotent');
  assert.equal((await dee.call('POST', `/api/videos/${v}/repost`)).status, 400, 'not your own');
  assert.ok((await ana.call('GET', '/api/users/eve/videos?tab=reposts')).items.some((x) => x.id === v));
  assert.ok((await dee.call('GET', '/api/notifications')).items.some((n) => n.type === 'repost'));
  await denied(eve.db.doc(`videos/${v}`).update({ reposts: 50 }));
  assert.equal((await eve.call('DELETE', `/api/videos/${v}/repost`)).video.stats.reposts, 0);
});

test('reactions and hidden like counts', async () => {
  const v = (await w.post(dee, 'react to me', { hideLikes: true })).video.id;
  await eve.call('POST', `/api/videos/${v}/like`);
  assert.equal((await eve.call('GET', `/api/videos/${v}`)).video.stats.likes, null, 'hidden from others');
  assert.equal((await dee.call('GET', `/api/videos/${v}`)).video.stats.likes, 1, 'visible to the author');
  assert.equal((await eve.call('POST', `/api/videos/${v}/reactions`, { emoji: 'fire' })).counts.fire, 1);
  const s = await eve.call('POST', `/api/videos/${v}/reactions`, { emoji: 'clap' });
  assert.deepEqual([s.counts.fire, s.counts.clap, s.mine], [0, 1, 'clap'], 'one reaction per person');
  assert.equal((await eve.call('POST', `/api/videos/${v}/reactions`, { emoji: 'poop' })).status, 400);
  await denied(eve.db.doc(`videos/${v}/reactions/${dee.uid}`).set({ emoji: 'love', createdAt: eve.db.FV.serverTimestamp() }));
  assert.equal((await eve.call('DELETE', `/api/videos/${v}/reactions`)).mine, null);
});

test('viewing history is listed for its owner only', async () => {
  const v = (await w.post(dee, 'watch me')).video.id;
  await eve.call('POST', `/api/videos/${v}/view`, { watchedMs: 3000 });
  assert.ok((await eve.call('GET', '/api/users/eve/videos?tab=history')).items.some((x) => x.id === v));
  assert.equal((await dee.call('GET', '/api/users/eve/videos?tab=history')).status, 403);
});

test('the verified owner account is an admin (from the ID token), an unverified look-alike is not', async () => {
  const owner = await w.person('vemyowner', { email: 'vir8030@gmail.com' });
  assert.equal((await owner.call('GET', '/api/auth/me')).user.isAdmin, true);
  assert.equal((await owner.call('GET', '/api/admin/summary')).status, 200);
  const fake = await w.person('fakeowner', { email: 'vir8030@gmail.com', verified: false });
  assert.equal((await fake.call('GET', '/api/auth/me')).user.isAdmin, false);
  await denied(fake.db.collection('reports').where('status', '==', 'open').orderBy('createdAt', 'asc').get());
  const other = await w.person('other1', { email: 'someone@example.test' });
  assert.equal((await other.call('GET', '/api/admin/summary')).status, 403);
});

test('duplicate usernames are refused, case-insensitively', async () => {
  const x = await w.person('newcomer', { profile: false });
  const r = await x.call('POST', '/api/auth/profile', { username: 'ANA' });
  assert.equal(r.status, 409);
});
