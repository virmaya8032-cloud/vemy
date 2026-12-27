// Every main feature, run as real users through the browser backend, with firestore.rules enforced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
const counters = (id) => w.raw.docs.get(`videos/${id}`);

test('sign-up profile: username rules, uniqueness, me', async () => {
  const a = await w.person('alice.k');
  const me = await a.call('GET', '/api/auth/me');
  assert.equal(me.user.username, 'alice.k');
  const dup = await w.person('x', { profile: false });
  assert.equal((await dup.call('POST', '/api/auth/profile', { username: 'ALICE.K' })).status, 409);
  assert.equal((await dup.call('POST', '/api/auth/profile', { username: 'no spaces' })).status, 400);
  assert.equal((await dup.call('GET', '/api/notifications')).needsProfile, true);
  assert.equal((await dup.call('POST', '/api/auth/profile', { username: 'xavier' })).status, 201);
});

test('posting: Cloudinary id in own folder, sound, hashtags, 10 s spacing, no daily limit', async () => {
  const p = await w.person('poster');
  const r = await w.post(p, 'Roti canai #sarapan #Malaysia');
  assert.equal(r.status, 201, r.error);
  // a new video plays the uploaded file until its phone-sized copy is made, then the copy
  assert.match(r.video.videoUrl, /\/video\/upload\/vemy\/videos\/.+\.mp4$/, 'the uploaded file first');
  assert.match(r.video.smallUrl, /\/video\/upload\/w_720,h_1280,c_limit,f_mp4,vc_h264,q_auto\/vemy\/videos\/.+\.mp4$/, 'a phone-sized MP4 copy');
  const other = await w.person('poster_other');
  assert.equal((await other.call('POST', `/api/videos/${r.video.id}/small`)).status, 404, 'only the owner reports it');
  await denied(other.db.doc(`videos/${r.video.id}`).update({ small: true }));
  assert.equal((await p.call('POST', `/api/videos/${r.video.id}/small`)).ok, true);
  const after = (await other.call('GET', `/api/videos/${r.video.id}`)).video;
  assert.match(after.videoUrl, /w_720,h_1280/);
  assert.equal(after.smallUrl, null);
  assert.match(r.video.coverUrl, /so_0\.0,w_480/);
  assert.ok(r.video.soundId);
  assert.ok(w.raw.docs.get('hashtags/malaysia'));
  // Too soon after the last post.
  const quick = await p.call('POST', '/api/videos', { upload: { public_id: `vemy/videos/${p.uid}/again000001`, format: 'mp4', duration: 3, width: 1, height: 1 } });
  assert.equal(quick.status, 429);
  // 10 seconds later is fine, and there is no daily limit
  advance(10_500);
  assert.equal((await p.call('POST', '/api/videos', { upload: { public_id: `vemy/videos/${p.uid}/again000002`, format: 'mp4', duration: 3, width: 1, height: 1 } })).status, 201);
  for (let i = 0; i < 12; i++) assert.equal((await w.post(p, `post ${i}`)).status, 201);
});

test('unverified email cannot post, comment or message', async () => {
  const u = await w.person('unverified', { verified: false });
  assert.equal((await w.post(u, 'hi')).status, 403);
  const other = await w.person('other1');
  const v = (await w.post(other, 'open')).video;
  assert.equal((await u.call('POST', `/api/videos/${v.id}/comments`, { body: 'x' })).status, 403);
});

test('likes, saves, shares, views and the Liked/Saved tabs keep exact counters', async () => {
  const a = await w.person('lk_a');
  const b = await w.person('lk_b');
  const v = (await w.post(a, 'like me')).video;
  let r = await b.call('POST', `/api/videos/${v.id}/like`);
  assert.equal(r.video.stats.likes, 1);
  assert.equal(r.video.viewer.liked, true);
  await b.call('POST', `/api/videos/${v.id}/like`);
  assert.equal(counters(v.id).likes, 1, 'idempotent');
  await b.call('POST', `/api/videos/${v.id}/favorite`);
  await b.call('POST', `/api/videos/${v.id}/share`);
  await b.call('POST', `/api/videos/${v.id}/share`);
  await b.call('POST', `/api/videos/${v.id}/view`, { watchedMs: 4000, completed: true });
  await b.call('POST', `/api/videos/${v.id}/view`, { watchedMs: 4000, completed: true });
  advance(12_000);
  await b.call('POST', `/api/videos/${v.id}/view`, { watchedMs: 1000 });
  const c = counters(v.id);
  assert.deepEqual([c.likes, c.favorites, c.shares, c.views, c.completions], [1, 1, 1, 2, 1]);
  assert.equal((await b.call('GET', '/api/users/lk_b/videos?tab=liked')).items[0].id, v.id);
  assert.equal((await b.call('GET', '/api/users/lk_b/videos?tab=favorites')).items[0].id, v.id);
  assert.equal((await a.call('GET', '/api/users/lk_b/videos?tab=liked')).status, 403);
  assert.equal((await b.call('GET', '/api/users/lk_a')).stats.likes, 1);
  await b.call('DELETE', `/api/videos/${v.id}/like`);
  assert.equal(counters(v.id).likes, 0);
  assert.ok((await a.call('GET', '/api/notifications')).items.some((n) => n.type === 'like'));
});

test('comments: replies, likes, soft delete keeps counts right, comments off, 3 s spacing', async () => {
  const a = await w.person('cm_a');
  const b = await w.person('cm_b');
  const v = (await w.post(a, 'talk')).video;
  const c1 = (await b.call('POST', `/api/videos/${v.id}/comments`, { body: 'first!' })).comment;
  assert.equal((await b.call('POST', `/api/videos/${v.id}/comments`, { body: 'too fast' })).status, 403);
  advance(4000);
  const r1 = (await a.call('POST', `/api/videos/${v.id}/comments`, { body: 'thanks', parentId: c1.id })).comment;
  advance(4000);
  const r2 = (await b.call('POST', `/api/videos/${v.id}/comments`, { body: 'np', parentId: r1.id })).comment;
  assert.equal(r2.parentId, c1.id, 'threads stay one level deep');
  assert.equal((await a.call('POST', `/api/comments/${c1.id}/like`)).comment.likes, 1);
  const top = (await w.anon().call('GET', `/api/videos/${v.id}/comments`)).items;
  assert.equal(top.length, 1);
  assert.equal(top[0].replyCount, 2);
  assert.equal(counters(v.id).comments, 3);
  assert.ok((await b.call('GET', '/api/notifications')).items.some((n) => n.type === 'reply'));
  assert.equal((await b.call('DELETE', `/api/comments/${r1.id}`)).status, 403);
  assert.equal((await a.call('DELETE', `/api/comments/${r2.id}`)).status, 200, 'video owner can remove');
  assert.equal(counters(v.id).comments, 2);
  assert.equal(w.raw.docs.get(`comments/${c1.id}`).replies, 1);
  await a.call('PATCH', `/api/videos/${v.id}`, { allowComments: false });
  advance(4000);
  assert.equal((await b.call('POST', `/api/videos/${v.id}/comments`, { body: 'x' })).status, 403);
});

test('follows: counters, lists, following feed, private videos stay private', async () => {
  const a = await w.person('fo_a');
  const b = await w.person('fo_b');
  await b.call('POST', '/api/users/fo_a/follow');
  assert.equal(w.raw.docs.get(`users/${a.uid}`).followers, 1);
  assert.equal(w.raw.docs.get(`users/${b.uid}`).following, 1);
  assert.equal((await a.call('GET', '/api/users/fo_a/followers')).items[0].username, 'fo_b');
  const pub = (await w.post(a, 'for everyone')).video;
  const priv = (await w.post(a, 'just me', { privacy: 'private' })).video;
  assert.equal((await b.call('GET', `/api/videos/${priv.id}`)).status, 404);
  assert.equal((await a.call('GET', `/api/videos/${priv.id}`)).status, 200);
  const feed = (await b.call('GET', '/api/feed/following')).items.map((x) => x.id);
  assert.ok(feed.includes(pub.id) && !feed.includes(priv.id));
  // the app's first page asks with cursor=0, which means "newest first" (was returning nothing)
  assert.deepEqual((await b.call('GET', '/api/feed/following?count=5&cursor=0')).items.map((x) => x.id), feed.slice(0, 5));
  assert.equal((await b.call('GET', '/api/users/fo_a')).stats.videos, 1, 'others only count public videos');
  await b.call('DELETE', '/api/users/fo_a/follow');
  assert.equal(w.raw.docs.get(`users/${a.uid}`).followers, 0);
});

test('blocking: no follows, comments, likes or messages between the two', async () => {
  const a = await w.person('bl_a');
  const b = await w.person('bl_b');
  await a.call('POST', '/api/users/bl_b/follow');
  await b.call('POST', '/api/users/bl_a/follow');
  const v = (await w.post(a, 'hello')).video;
  await a.call('POST', '/api/users/bl_b/block');
  assert.equal(w.raw.docs.get(`users/${a.uid}`).followers, 0, 'block removed their follow');
  assert.equal(w.raw.docs.get(`users/${b.uid}`).following, 0);
  assert.equal((await b.call('POST', '/api/users/bl_a/follow')).status, 403);
  assert.equal((await b.call('POST', `/api/videos/${v.id}/like`)).status, 403);
  assert.equal((await b.call('POST', `/api/videos/${v.id}/comments`, { body: 'hey' })).status, 403);
  assert.equal((await b.call('POST', '/api/messages/bl_a', { body: 'hey' })).status, 403);
  assert.equal((await a.call('GET', '/api/me/blocks')).items[0].username, 'bl_b');
});

test('direct messages: friends only, unread counts, read receipts, replies after unfollow, unsend', async () => {
  const a = await w.person('dm_a');
  const b = await w.person('dm_b');
  assert.equal((await a.call('POST', '/api/messages/dm_b', { body: 'hi' })).status, 403);
  await a.call('POST', '/api/users/dm_b/follow');
  await b.call('POST', '/api/users/dm_a/follow');
  assert.equal((await a.call('POST', '/api/messages/dm_b', { body: 'hi b' })).status, 201);
  advance(1500);
  const v = (await w.post(a, 'look')).video;
  const share = await a.call('POST', '/api/messages/dm_b', { videoId: v.id });
  assert.equal(share.message.video.id, v.id);
  assert.equal((await b.call('GET', '/api/auth/me')).unreadMessages, 2);
  const thread = await b.call('GET', '/api/messages/dm_a');
  assert.equal(thread.items.length, 2);
  assert.equal((await b.call('GET', '/api/auth/me')).unreadMessages, 0);
  assert.ok((await a.call('GET', '/api/messages/dm_b')).items.every((m) => m.readAt));
  await b.call('DELETE', '/api/users/dm_a/follow');
  advance(1500);
  assert.equal((await b.call('POST', '/api/messages/dm_a', { body: 'still here' })).status, 201, 'a wrote first, b can reply');
  assert.equal((await b.call('DELETE', `/api/messages/dm_a/${share.message.id}`)).status, 403);
  assert.equal((await a.call('DELETE', `/api/messages/dm_b/${share.message.id}`)).status, 200);
  assert.deepEqual((await a.call('GET', '/api/messages')).items.map((x) => x.user.username), ['dm_b']);
});

test('sounds, no Duet/Stitch, trending, search, explore', async () => {
  const s = await w.person('sd_s');
  const t = await w.person('sd_t');
  const v = (await w.post(s, 'beat drop #viral', { sound: 'S beat' })).video;
  const used = await w.post(t, 'dancing #viral', { soundId: v.soundId });
  assert.equal(used.status, 201, used.error);
  assert.equal(used.video.sound, 'S beat');
  assert.equal((await t.call('GET', `/api/sounds/${v.soundId}`)).items.length, 2);
  assert.match((await t.call('GET', `/api/sounds/${v.soundId}`)).sound.audioUrl, /\.mp3$/);
  // Duet and Stitch were removed: asking for one just posts a normal video, linked to nothing, with no notification
  const duet = await w.post(t, 'duet', { remixType: 'duet', remixOf: v.id });
  assert.equal(duet.status, 201, duet.error);
  assert.equal(duet.video.remix, null);
  assert.ok(!(await s.call('GET', '/api/notifications')).items.some((n) => n.type === 'remix'));
  const tr = await w.anon().call('GET', '/api/trending');
  assert.ok(tr.hashtags.some((h) => h.name === 'viral'));
  assert.ok(tr.sounds.some((x) => x.id === v.soundId));
  assert.ok((await w.anon().call('GET', '/api/search?q=beat')).videos.some((x) => x.id === v.id));
  assert.ok((await w.anon().call('GET', '/api/search?q=sd_&type=users')).users.length >= 2);
  assert.ok((await w.anon().call('GET', '/api/explore?category=food')).items.length >= 1);
  assert.ok((await w.anon().call('GET', '/api/feed/foryou?count=10')).items.length >= 1);
  assert.ok((await w.anon().call('GET', '/api/search/suggest?q=vir')).items.some((x) => x.text === '#viral'));
});

test('reports and moderation: hide, suspend, log', async () => {
  const mod = await w.person('md_mod');
  w.makeAdmin(mod);
  const bad = await w.person('md_bad');
  const rep = await w.person('md_rep');
  const v = (await w.post(bad, 'spam spam')).video;
  assert.equal((await rep.call('POST', '/api/reports', { targetType: 'video', targetId: v.id, reason: 'spam' })).status, 201);
  advance(11_000);
  assert.equal((await rep.call('POST', '/api/reports', { targetType: 'video', targetId: v.id, reason: 'spam' })).duplicate, true);
  assert.equal((await rep.call('GET', '/api/admin/reports')).status, 403);
  assert.equal((await mod.call('GET', '/api/admin/summary')).openReports, 1);
  await mod.call('POST', `/api/admin/videos/${v.id}/hide`, { note: 'spam' });
  assert.equal((await rep.call('GET', `/api/videos/${v.id}`)).status, 404);
  assert.equal((await bad.call('GET', `/api/videos/${v.id}`)).video.viewer.hiddenByModerator, true);
  assert.equal((await mod.call('GET', '/api/admin/summary')).openReports, 0);
  await mod.call('POST', `/api/admin/users/${bad.uid}/suspend`, { reason: 'repeat spam' });
  assert.equal((await bad.call('GET', '/api/notifications')).status, 403);
  assert.equal((await w.post(bad, 'more spam')).status, 403);
  assert.equal((await rep.call('GET', '/api/users/md_bad')).status, 404);
  assert.ok((await mod.call('GET', '/api/admin/log')).items.some((l) => l.action === 'suspend_user'));
});

test('profile edit and account deletion', async () => {
  const z = await w.person('del_z');
  const y = await w.person('del_y');
  assert.equal((await z.call('PATCH', '/api/me', { displayName: 'Zed', bio: 'hi', avatarId: `vemy/avatars/${z.uid}/abcdef1` })).status, 200);
  assert.equal((await z.call('PATCH', '/api/me', { avatarId: `vemy/avatars/${y.uid}/abcdef1` })).status, 400, "someone else's photo folder");
  const yv = (await w.post(y, 'stay')).video;
  await z.call('POST', `/api/videos/${yv.id}/like`);
  await y.call('POST', '/api/users/del_z/follow');
  await z.call('POST', '/api/users/del_y/follow');
  assert.equal((await z.call('DELETE', '/api/me', { confirm: 'nope' })).status, 400);
  assert.equal((await z.call('DELETE', '/api/me', { confirm: 'del_z' })).status, 200);
  assert.equal((await y.call('GET', '/api/users/del_z')).status, 404);
  assert.equal(counters(yv.id).likes, 0);
  assert.equal(w.raw.docs.get(`users/${y.uid}`).followers, 0);
  assert.equal(w.raw.docs.get(`users/${y.uid}`).following, 0);
  assert.ok(!w.raw.docs.has('usernames/del_z'), 'username is free again');
});

test('LIVE is switched off', async () => {
  const p = await w.person('live_p');
  assert.equal((await p.call('POST', '/api/live', { title: 'x' })).status, 503);
  assert.deepEqual((await p.call('GET', '/api/live')).items, []);
});
