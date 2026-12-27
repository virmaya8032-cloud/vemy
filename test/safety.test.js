// Community safety: reports for sexual content / violence / child safety hide a post at once when enough
// different people report it; admins restore or remove with a strike (3 = suspended); child-safety suspensions
// keep everything as evidence.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let up; let r1; let r2; let r3; let mod;
before(async () => {
  up = await w.person('sf_up'); r1 = await w.person('sf_r1'); r2 = await w.person('sf_r2'); r3 = await w.person('sf_r3'); mod = await w.person('sf_mod');
  w.makeAdmin(mod);
});
const report = (p, v, reason) => { advance(11_000); return p.call('POST', '/api/reports', { targetType: 'video', targetId: v.id, reason }); };
const visible = async (v) => (await r3.call('GET', `/api/videos/${v.id}`)).status === 200;

test('three different people reporting sexual content hide it at once; one person cannot do it alone', async () => {
  const v = (await w.post(up, 'video one')).video;
  assert.equal((await report(r1, v, 'sexual')).hidden, false);
  assert.equal((await report(r1, v, 'sexual')).hidden, false, 'the same person again does not count');
  assert.equal(w.raw.docs.get(`videos/${v.id}`).flags, 1);
  assert.equal((await report(r2, v, 'violence')).hidden, false);
  assert.equal(await visible(v), true);
  assert.equal((await report(r3, v, 'sexual')).hidden, true);
  const d = w.raw.docs.get(`videos/${v.id}`);
  assert.equal(d.hidden, true); assert.equal(d.autoHidden, true);
  assert.equal(await visible(v), false);
  // other reasons (spam) don't count
  const v2 = (await w.post(up, 'video two')).video;
  for (const p of [r1, r2, r3]) await report(p, v2, 'spam');
  assert.equal(w.raw.docs.get(`videos/${v2.id}`).hidden, false);
});

test('child safety counts double; an admin report hides at once', async () => {
  const v = (await w.post(up, 'video three')).video;
  await report(r1, v, 'minor_safety');
  assert.equal(w.raw.docs.get(`videos/${v.id}`).hidden, false);
  await report(r2, v, 'minor_safety');
  assert.equal(w.raw.docs.get(`videos/${v.id}`).hidden, true);
  const v4 = (await w.post(up, 'video four')).video;
  assert.equal((await report(mod, v4, 'violence')).hidden, true);
});

test('flags cannot be faked: no hiding by writing the database directly, no flagging your own post', async () => {
  const v = (await w.post(up, 'video five')).video;
  await denied(r1.db.collection('videos').doc(v.id).update({ hidden: true, flags: 3, autoHidden: true }));
  // a flag must add exactly its points, together with the flag document
  const b = r1.db.batch();
  b.set(r1.db.collection('videos').doc(v.id).collection('flags').doc(r1.uid), { reason: 'sexual', createdAt: r1.db.FV.serverTimestamp() });
  b.update(r1.db.collection('videos').doc(v.id), { flags: 3, hidden: true, autoHidden: true });
  await denied(b.commit());
  assert.equal((await report(up, v, 'sexual')).status, 400, "can't report your own");
  assert.equal(w.raw.docs.get(`videos/${v.id}`).flags || 0, 0);
});

test('admin restores (flags cleared) or removes with a strike; 3 strikes suspend; the owner is told', async () => {
  const hidden = [...w.raw.docs.entries()].find(([k, d]) => k.startsWith('videos/') && d.caption === 'video one')[0].split('/')[1];
  assert.equal((await r1.call('POST', `/api/admin/videos/${hidden}/unhide`)).status, 403);
  assert.equal((await mod.call('POST', `/api/admin/videos/${hidden}/unhide`)).ok, true);
  const d = w.raw.docs.get(`videos/${hidden}`);
  assert.equal(d.hidden, false); assert.equal(d.flags, 0); assert.equal(d.autoHidden, false);
  for (let i = 1; i <= 3; i++) {
    const v = (await w.post(up, `bad ${i}`)).video;
    const res = await mod.call('POST', `/api/admin/videos/${v.id}/strike`, { reason: 'sexual' });
    assert.equal(res.strikes, i);
    assert.equal(res.suspended, i === 3);
    assert.equal(w.raw.docs.get(`videos/${v.id}`).hidden, true);
  }
  assert.equal(w.raw.docs.get(`users/${up.uid}`).suspended, true);
  const n = [...w.raw.docs.keys()].filter((k) => k.startsWith(`users/${up.uid}/notifications/guidelines_`));
  assert.equal(n.length, 3);
});

test('child safety: suspended, every post hidden and kept; the owner cannot delete them or the account', async () => {
  const bad = await w.person('sf_bad');
  const a = (await w.post(bad, 'p1')).video; const b = (await w.post(bad, 'p2')).video;
  assert.equal((await r1.call('POST', `/api/admin/users/${bad.uid}/safety-suspend`)).status, 403);
  const res = await mod.call('POST', `/api/admin/users/${bad.uid}/safety-suspend`);
  assert.equal(res.hiddenPosts, 2);
  for (const v of [a, b]) assert.equal(w.raw.docs.get(`videos/${v.id}`).hidden, true);
  await denied(bad.db.collection('videos').doc(a.id).delete());
  await denied(bad.db.collection('users').doc(bad.uid).delete());
  assert.ok(w.raw.docs.get(`videos/${a.id}`), 'still there');
  const log = (await mod.call('GET', '/api/admin/log')).items.map((l) => l.action);
  assert.ok(log.includes('safety_suspend'));
});

test('admin monitor: needs review (with reasons), pending count, new uploads, blocked uploads, strikes; admins only', async () => {
  const a = await w.person('mon_a'); const p1 = await w.person('mon_p1'); const p2 = await w.person('mon_p2'); const p3 = await w.person('mon_p3');
  const v = (await w.post(a, 'monitor me')).video;
  await report(p1, v, 'sexual'); await report(p2, v, 'sexual'); await report(p3, v, 'violence');
  for (const u of ['/api/admin/review', '/api/admin/pending', '/api/admin/uploads', '/api/admin/blocked', '/api/admin/strikes']) assert.equal((await p1.call('GET', u)).status, 403, u);
  const rev = (await mod.call('GET', '/api/admin/review')).items.find((x) => x.id === v.id);
  assert.deepEqual(rev.reasons, { sexual: 2, violence: 1 });
  assert.equal(rev.owner.username, 'mon_a');
  assert.ok((await mod.call('GET', '/api/admin/pending')).needsReview >= 1);
  const sum = await mod.call('GET', '/api/admin/summary');
  assert.ok(sum.needsReview >= 1 && sum.uploadsToday >= 1 && sum.strikesWeek >= 3);
  // flags can be read by admins only
  await denied(p1.db.collection('videos').doc(v.id).collection('flags').get());
  // new uploads: visible Public posts, newest first
  const v2 = (await w.post(a, 'fresh one')).video;
  assert.equal((await mod.call('GET', '/api/admin/uploads')).items[0].id, v2.id);
  // the phone check stopping an upload is logged (who and what kind only), not more than once every few seconds
  assert.equal((await p1.call('POST', '/api/safety/blocked', { kind: 'photo' })).ok, true);
  await p1.call('POST', '/api/safety/blocked', { kind: 'photo' });
  advance(6000);
  await p1.call('POST', '/api/safety/blocked', { kind: 'video' });
  const bl = (await mod.call('GET', '/api/admin/blocked')).items.filter((x) => x.user?.username === 'mon_p1');
  assert.deepEqual(bl.map((x) => x.kind), ['video', 'photo']);
  await denied(p1.db.collection('blockedUploads').get());
  // strikes list
  const st = (await mod.call('GET', '/api/admin/strikes')).items;
  assert.ok(st.some((x) => x.username === 'sf_up' && x.strikes === 3 && x.suspended));
});

test('people who reported are told the decision (removed or kept), without the reported picture', async () => {
  const o = await w.person('dec_o'); const x1 = await w.person('dec_x1'); const x2 = await w.person('dec_x2');
  const v = (await w.post(o, 'decide me')).video;
  await report(x1, v, 'spam'); await report(x2, v, 'harassment');
  assert.equal((await mod.call('POST', `/api/admin/videos/${v.id}/strike`, { reason: 'harassment' })).ok, true);
  for (const p of [x1, x2]) {
    const n = (await p.call('GET', '/api/notifications')).items.find((i) => i.type === 'report_actioned');
    assert.ok(n, 'told it was removed');
    assert.equal(n.coverUrl, null); assert.equal(n.videoId, null);
  }
  const v2 = (await w.post(o, 'fine post')).video;
  await report(x1, v2, 'spam');
  const rid = `${x1.uid}_video_${v2.id}`;
  assert.equal((await mod.call('POST', `/api/admin/reports/${rid}/dismiss`)).ok, true);
  assert.ok((await x1.call('GET', '/api/notifications')).items.some((i) => i.type === 'report_dismissed'));
  // nobody else can send these
  await denied(x2.db.collection('users').doc(x1.uid).collection('notifications').doc(`rptv_${v2.id}`)
    .set({ actorId: x2.uid, type: 'report_actioned', videoId: v2.id, commentId: null, read: false, createdAt: x2.db.FV.serverTimestamp() }));
});

test('a post the phone check was unsure about goes up and is listed for the admins to look at', async () => {
  const me = await w.person('sf_unsure'); const other = await w.person('sf_other');
  const v = (await w.post(me, 'family evening')).video;
  assert.equal((await me.call('POST', '/api/safety/blocked', { kind: 'check', videoId: v.id })).ok, true);
  const list = (await mod.call('GET', '/api/admin/blocked')).items;
  const it = list.find((x) => x.kind === 'check' && x.user?.id === me.uid);
  assert.ok(it, 'listed'); assert.match(it.url, new RegExp(`/video/${v.id}$`));
  assert.equal((await w.raw.docs.get(`videos/${v.id}`)).hidden, false, 'still posted');
  // nobody can put someone else's post on that list
  const b = other.db.batch();
  b.set(other.db.collection('blockedUploads').doc('x1'), { uid: other.uid, kind: 'check', videoId: v.id, createdAt: other.db.FV.serverTimestamp() });
  b.set(other.db.doc(`users/${other.uid}/private/limits`), { lastBlocked: other.db.FV.serverTimestamp() }, { merge: true });
  await denied(b.commit());
});
