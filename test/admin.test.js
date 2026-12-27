// The admin panel: dashboard numbers, finding people and posts, the "Unsure" list, announcements and
// safety numbers. Every action is checked by the rules: only admins, only the allowed fields.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let mod; let ana; let ben; let cat;
before(async () => {
  mod = await w.person('ad_mod'); ana = await w.person('ad_ana'); ben = await w.person('ad_ben'); cat = await w.person('ad_cat');
  w.makeAdmin(mod);
});

test('dashboard: 30 days of new accounts, uploads and reports, and the week\'s most watched', async () => {
  const a = (await w.post(ana, 'sunset at the beach #holiday')).video;
  const b = (await w.post(ben, 'cooking rendang')).video;
  w.raw.docs.get(`videos/${a.id}`).views = 50; w.raw.docs.get(`videos/${b.id}`).views = 120;
  advance(11_000);
  await cat.call('POST', '/api/reports', { targetType: 'video', targetId: a.id, reason: 'spam' });
  const s = await mod.call('GET', '/api/admin/stats');
  assert.equal(s.status, 200, s.error);
  assert.equal(s.days.length, 30);
  const sum = (k) => s.days.reduce((x, d) => x + d[k], 0);
  assert.ok(sum('users') >= 4); assert.ok(sum('uploads') >= 2); assert.ok(sum('reports') >= 1);
  assert.ok(s.totals.users >= 4);
  assert.equal(s.top[0].id, b.id, 'most views first'); assert.equal(s.top[0].views, 120);
  assert.equal((await ana.call('GET', '/api/admin/stats')).status, 403, 'admins only');
});

test('users: search by username or name, one page per person, Verified / strikes / photo', async () => {
  const found = (await mod.call('GET', '/api/admin/people?q=ad_an')).items;
  assert.deepEqual(found.map((u) => u.username), ['ad_ana']);
  assert.ok((await mod.call('GET', '/api/admin/people?q=AD_B')).items.some((u) => u.username === 'ad_ben'), 'by name too');
  const d = await mod.call('GET', `/api/admin/people/${ana.uid}`);
  assert.equal(d.status, 200, d.error);
  assert.equal(d.user.username, 'ad_ana'); assert.ok(d.posts.length >= 1); assert.equal(d.reports.total, 1);
  assert.equal(d.reports.reasons.spam, 1);

  assert.equal((await mod.call('POST', `/api/admin/people/${ana.uid}/verified`, { verified: true })).verified, true);
  assert.equal(w.raw.docs.get(`users/${ana.uid}`).verified, true);
  w.raw.docs.get(`users/${ana.uid}`).guidelineStrikes = 2;
  assert.equal((await mod.call('POST', `/api/admin/people/${ana.uid}/clear-strikes`, { note: 'mistake' })).ok, true);
  assert.equal(w.raw.docs.get(`users/${ana.uid}`).guidelineStrikes, 0);
  w.raw.docs.get(`users/${ana.uid}`).avatarId = 'someavatar';
  assert.equal((await mod.call('POST', `/api/admin/people/${ana.uid}/reset-photo`)).ok, true);
  assert.equal(w.raw.docs.get(`users/${ana.uid}`).avatarId, null);
  const hist = (await mod.call('GET', `/api/admin/people/${ana.uid}`)).history.map((h) => h.action);
  for (const a of ['verify_user', 'clear_strikes', 'reset_avatar']) assert.ok(hist.includes(a), a);

  // not an admin: refused, by the app and by the rules
  assert.equal((await ben.call('POST', `/api/admin/people/${ana.uid}/verified`, { verified: true })).status, 403);
  await denied(ben.db.collection('users').doc(ana.uid).update({ avatarId: null }));
  // an admin can remove a photo, never put someone else's photo on an account
  await denied(mod.db.collection('users').doc(ana.uid).update({ avatarId: 'other' }));
});

test('posts: search by word, #hashtag, @person; filters; bulk hide and delete', async () => {
  const p1 = (await w.post(cat, 'my cat sleeping #cats')).video;
  const p2 = (await w.post(cat, 'cat eating #cats')).video;
  const p3 = (await w.post(ben, 'dog running')).video;
  const ids = async (qs) => (await mod.call('GET', `/api/admin/posts?${qs}`)).items.map((v) => v.id);
  assert.deepEqual((await ids('q=%23cats')).sort(), [p1.id, p2.id].sort());
  assert.ok((await ids('q=%40ad_cat')).includes(p1.id));
  assert.ok((await ids('q=dog')).includes(p3.id));
  for (const id of [p1.id, p2.id]) assert.equal((await mod.call('POST', `/api/admin/videos/${id}/hide`)).status, 200);
  assert.deepEqual((await ids('filter=hidden')).sort(), [p1.id, p2.id].sort());
  assert.ok(!(await ids('filter=public')).includes(p1.id));
  assert.ok((await ids('filter=reported')).length >= 1);
  for (const id of [p1.id, p2.id]) assert.equal((await mod.call('DELETE', `/api/admin/videos/${id}`)).status, 200);
  assert.deepEqual(await ids('q=%23cats'), []);
  assert.equal((await ben.call('GET', '/api/admin/posts')).status, 403);
});

test('unsure list: posts the phone check was unsure about; OK takes it off, Remove + strike removes it', async () => {
  const a = (await w.post(ben, 'family evening')).video;
  const b = (await w.post(ben, 'beach day')).video;
  advance(6000); await ben.call('POST', '/api/safety/blocked', { kind: 'check', videoId: a.id });
  advance(6000); await ben.call('POST', '/api/safety/blocked', { kind: 'check', videoId: b.id });
  let list = (await mod.call('GET', '/api/admin/unsure')).items;
  assert.deepEqual(list.map((x) => x.id).sort(), [a.id, b.id].sort());
  assert.ok((await mod.call('GET', '/api/admin/posts?filter=unsure')).items.some((x) => x.id === a.id));
  assert.equal((await mod.call('POST', `/api/admin/unsure/${a.id}/ok`)).ok, true);
  const s = await mod.call('POST', `/api/admin/videos/${b.id}/strike`, { reason: 'sexual' });
  assert.equal(s.status, 200, s.error);
  await mod.call('POST', `/api/admin/unsure/${b.id}/ok`, { removed: true });
  list = (await mod.call('GET', '/api/admin/unsure')).items;
  assert.deepEqual(list, []);
  assert.equal(w.raw.docs.get(`videos/${a.id}`).hidden, false, 'OK keeps the post up');
  // only admins can take things off the list
  advance(6000); await ben.call('POST', '/api/safety/blocked', { kind: 'check', videoId: a.id });
  const id = [...w.raw.docs.keys()].find((k) => k.startsWith('blockedUploads/') && w.raw.docs.get(k).videoId === a.id).split('/')[1];
  await denied(ben.db.collection('blockedUploads').doc(id).delete());
  assert.equal((await ben.call('POST', `/api/admin/unsure/${a.id}/ok`)).status, 403);
});

test('announcements reach everyone\'s Notifications, from Vemy; one a minute; admins only', async () => {
  advance(61_000);
  const r = await mod.call('POST', '/api/admin/announce', { text: 'Vemy will be updated tonight at 11 pm.' });
  assert.equal(r.status, 200, r.error);
  assert.ok(r.sent >= 3);
  for (const p of [ana, ben, cat]) {
    const n = (await p.call('GET', '/api/notifications')).items.find((x) => x.type === 'announce');
    assert.ok(n, `${p.username} got it`); assert.equal(n.announce, 'Vemy will be updated tonight at 11 pm.');
  }
  assert.equal((await mod.call('POST', '/api/admin/announce', { text: 'again too soon' })).status, 429);
  assert.equal((await mod.call('GET', '/api/admin/announcements')).items[0].sent, r.sent);
  assert.equal((await ana.call('POST', '/api/admin/announce', { text: 'fake news' })).status, 403);
  // nobody else can send an "announcement" notification directly
  const fake = ana.db.batch();
  fake.set(ana.db.doc(`users/${ben.uid}/notifications/announce_x`), { actorId: ana.uid, type: 'announce', announceId: 'x', videoId: null, commentId: null, read: false, createdAt: ana.db.FV.serverTimestamp() });
  await denied(fake.commit());
  await denied(ana.db.collection('announcements').doc('y').set({ text: 'hello there', adminId: ana.uid, adminUsername: 'ad_ana', createdAt: ana.db.FV.serverTimestamp(), sent: 0 }));
});

test('safety numbers: reports by reason, actions, most reported accounts', async () => {
  const v = (await w.post(cat, 'something')).video;
  advance(11_000); await ana.call('POST', '/api/reports', { targetType: 'video', targetId: v.id, reason: 'violence' });
  advance(11_000); await ben.call('POST', '/api/reports', { targetType: 'video', targetId: v.id, reason: 'hate' });
  const s = await mod.call('GET', '/api/admin/safety-stats');
  assert.equal(s.status, 200, s.error);
  assert.ok(s.reports30 >= 3);
  assert.equal(s.byReason.violence, 1);
  assert.ok(s.actions30.guidelines_remove >= 1);
  assert.equal(s.topReported[0].username, 'ad_cat');
  assert.equal((await ana.call('GET', '/api/admin/safety-stats')).status, 403);
});
