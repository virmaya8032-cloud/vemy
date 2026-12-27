// Settings and privacy: who can message me, which notifications I get, defaults for new posts.
// Every choice that affects other people is enforced by firestore.rules, not only by the app.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let a; let b; let c;
before(async () => {
  a = await w.person('set_a'); b = await w.person('set_b'); c = await w.person('set_c');
  for (const [x, y] of [[a, 'set_b'], [b, 'set_a']]) await x.call('POST', `/api/users/${y}/follow`);
});

test('defaults: everything on, Friends can message, Public posts', async () => {
  const s = await a.call('GET', '/api/me/settings');
  assert.equal(s.account.username, 'set_a');
  assert.equal(s.dmPolicy, 'friends');
  assert.ok(Object.values(s.notifications).every((x) => x === true));
  assert.deepEqual(s.defaults, { privacy: 'public', comments: true, remix: true });
});

test('Direct messages: "No one" stops new messages, also through the database directly', async () => {
  advance(10_000);
  assert.equal((await b.call('POST', '/api/messages/set_a', { body: 'hi' })).status, 201);
  assert.equal((await a.call('PATCH', '/api/me/settings', { dmPolicy: 'none' })).dmPolicy, 'none');
  advance(10_000);
  const r = await b.call('POST', '/api/messages/set_a', { body: 'again' });
  assert.equal(r.status, 403);
  assert.match(r.error, /doesn't accept messages/);
  const cid = [a.uid, b.uid].sort().join('_');
  const batch = b.db.batch();
  const mid = 'forced000001';
  batch.set(b.db.doc(`conversations/${cid}/messages/${mid}`), { senderId: b.uid, body: 'sneaky', videoId: null, createdAt: b.db.FV.serverTimestamp(), readAt: null });
  await denied(batch.commit());
  assert.equal((await b.call('GET', '/api/messages/set_a')).canMessage, false);
  // back to Friends
  await a.call('PATCH', '/api/me/settings', { dmPolicy: 'friends' });
  advance(10_000);
  assert.equal((await b.call('POST', '/api/messages/set_a', { body: 'ok now' })).status, 201);
  assert.equal((await a.call('PATCH', '/api/me/settings', { dmPolicy: 'everyone' })).status, 400);
});

test('Notifications: turned-off types are never created; the rest still arrive', async () => {
  await a.call('PATCH', '/api/me/settings', { notifications: { likes: false } });
  advance(31_000);
  const v = (await w.post(a, 'quiet likes')).video;
  await b.call('POST', `/api/videos/${v.id}/like`);
  await c.call('POST', `/api/videos/${v.id}/like`);
  let items = (await a.call('GET', '/api/notifications')).items;
  assert.ok(!items.some((n) => n.type === 'like' && n.videoId === v.id), 'no like notifications');
  // a hand-made notification is refused by the rules as well
  await denied(c.db.doc(`users/${a.uid}/notifications/like_${v.id}_${c.uid}`).set({ actorId: c.uid, type: 'like', videoId: v.id, commentId: null, read: false, createdAt: c.db.FV.serverTimestamp() }));
  advance(6000);
  await b.call('POST', `/api/videos/${v.id}/comments`, { body: 'nice' });
  items = (await a.call('GET', '/api/notifications')).items;
  assert.ok(items.some((n) => n.type === 'comment'), 'comments still arrive');
  const s = await a.call('PATCH', '/api/me/settings', { notifications: { likes: true, comments: false } });
  assert.equal(s.notifications.likes, true);
  assert.equal(s.notifications.comments, false);
  assert.equal((await a.call('PATCH', '/api/me/settings', { notifications: { nonsense: false } })).status, 400);
});

test('only I can change my privacy choices; my post defaults are private to me', async () => {
  await denied(b.db.doc(`users/${a.uid}`).update({ dmPolicy: 'none' }));
  await denied(b.db.doc(`users/${a.uid}`).update({ notifOff: ['follow'] }));
  await denied(a.db.doc(`users/${a.uid}`).update({ notifOff: ['made-up'] }));
  await denied(a.db.doc(`users/${a.uid}`).update({ dmPolicy: 'everyone' }));
  const s = await a.call('PATCH', '/api/me/settings', { defaults: { privacy: 'followers', comments: false, remix: false } });
  assert.deepEqual(s.defaults, { privacy: 'followers', comments: false, remix: false });
  await denied(b.db.doc(`users/${a.uid}/private/settings`).get());
  await denied(a.db.doc(`users/${a.uid}/private/settings`).set({ defaultPrivacy: 'everyone' }));
  assert.equal((await a.call('PATCH', '/api/me/settings', { defaults: { privacy: 'world' } })).status, 400);
  // account deletion removes the settings too
  await c.call('PATCH', '/api/me/settings', { defaults: { privacy: 'private' } });
  assert.ok(w.raw.docs.get(`users/${c.uid}/private/settings`));
  assert.equal((await c.call('DELETE', '/api/me', { confirm: 'set_c' })).ok, true);
  assert.equal(w.raw.docs.get(`users/${c.uid}/private/settings`), undefined);
});

test('"People you\'ve chatted with": only people I have written to can message me', async () => {
  const d = await w.person('set_d');
  for (const [x, y] of [[d, 'set_b'], [b, 'set_d']]) await x.call('POST', `/api/users/${y}/follow`);
  // b and d are friends, but d has never written to b
  assert.equal((await b.call('PATCH', '/api/me/settings', { dmPolicy: 'chatted' })).dmPolicy, 'chatted');
  advance(10_000);
  const r = await d.call('POST', '/api/messages/set_b', { body: 'hi b' });
  assert.equal(r.status, 403);
  assert.match(r.error, /already chatted/);
  // a has a chat where b wrote before, so a can still reply
  advance(10_000);
  assert.equal((await a.call('POST', '/api/messages/set_b', { body: 'reply in our old chat' })).status, 201);
  // once b writes to d, d can reply
  await b.call('PATCH', '/api/me/settings', { dmPolicy: 'friends' });
  advance(10_000);
  assert.equal((await b.call('POST', '/api/messages/set_d', { body: 'hello d' })).status, 201);
  await b.call('PATCH', '/api/me/settings', { dmPolicy: 'chatted' });
  advance(10_000);
  assert.equal((await d.call('POST', '/api/messages/set_b', { body: 'hi back' })).status, 201);
  await b.call('PATCH', '/api/me/settings', { dmPolicy: 'friends' });
});

test('turning a notification type off also clears the old ones from Activity', async () => {
  const e = await w.person('set_e');
  await b.call('POST', '/api/users/set_e/follow');
  assert.ok((await e.call('GET', '/api/notifications')).items.some((n) => n.type === 'follow'));
  await e.call('PATCH', '/api/me/settings', { notifications: { follows: false } });
  assert.ok(!(await e.call('GET', '/api/notifications')).items.some((n) => n.type === 'follow'), 'old follow notifications cleared');
});

test('Time and well-being: reminder choice and today\'s time are kept on the account, added up across devices', async () => {
  assert.equal((await b.call('PATCH', '/api/me/settings', { breakMinutes: 30 })).breakMinutes, 30);
  assert.equal((await b.call('GET', '/api/me/settings')).breakMinutes, 30);
  assert.equal((await b.call('PATCH', '/api/me/settings', { breakMinutes: 7 })).status, 400);
  // two devices report their minutes for the same day
  await b.call('POST', '/api/me/usage', { day: '2026-10-28', ms: 5 * 60_000 });
  await b.call('POST', '/api/me/usage', { day: '2026-10-28', ms: 3 * 60_000 });
  assert.equal((await b.call('GET', '/api/me/usage?day=2026-10-28')).ms, 8 * 60_000);
  // a new day starts again from zero
  await b.call('POST', '/api/me/usage', { day: '2026-10-29', ms: 60_000 });
  assert.equal((await b.call('GET', '/api/me/usage?day=2026-10-29')).ms, 60_000);
  assert.equal((await b.call('GET', '/api/me/usage?day=2026-10-28')).ms, 0);
  assert.equal((await b.call('POST', '/api/me/usage', { day: 'yesterday', ms: 1 })).status, 400);
  await denied(a.db.doc(`users/${b.uid}/private/usage`).get());
  await denied(b.db.doc(`users/${b.uid}/private/usage`).set({ day: '2026-10-29', ms: -5 }));
});
