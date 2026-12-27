// Changing @username: once every 30 days, the new name can never be held by two people,
// and the old name is released. Enforced by firestore.rules as well as the app.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let a; let b;
const DAY = 86_400_000;
before(async () => { a = await w.person('un_ana'); b = await w.person('un_ben'); });

test('change username: profile moves to the new name, old name is freed', async () => {
  const v = (await w.post(a, 'before rename')).video;
  const r = await a.call('POST', '/api/me/username', { username: '@Ana.Baru' });
  assert.equal(r.changed, true, r.error);
  assert.equal(r.user.username, 'Ana.Baru');
  assert.equal(w.raw.docs.get('usernames/ana.baru').uid, a.uid);
  assert.equal(w.raw.docs.get('usernames/un_ana'), undefined, 'old name released');
  assert.equal((await b.call('GET', '/api/users/ana.baru')).user.id, a.uid);
  assert.equal((await b.call('GET', '/api/users/un_ana')).status, 404);
  assert.equal((await b.call('GET', `/api/videos/${v.id}`)).video.author.username, 'Ana.Baru', 'old videos show the new name');
  assert.equal((await a.call('GET', '/api/auth/me')).user.username, 'Ana.Baru');
  const s = await a.call('GET', '/api/me/settings');
  assert.ok(s.account.usernameNextChange > Date.now() + 29 * DAY);
});

test('taken, invalid, and too soon are refused', async () => {
  assert.equal((await b.call('POST', '/api/me/username', { username: 'ANA.BARU' })).status, 409);
  assert.equal((await b.call('POST', '/api/me/username', { username: 'ab' })).status, 400);
  assert.equal((await b.call('POST', '/api/me/username', { username: 'no spaces' })).status, 400);
  const soon = await a.call('POST', '/api/me/username', { username: 'ana_lagi' });
  assert.equal(soon.status, 400);
  assert.match(soon.error, /once every 30 days/);
  // same name in different capitals is not a change of name, but still counts as a change
  advance(31 * DAY);
  const caps = await a.call('POST', '/api/me/username', { username: 'ana.baru' });
  assert.equal(caps.changed, true, caps.error);
  assert.equal(w.raw.docs.get('usernames/ana.baru').uid, a.uid);
  // the freed old name can be taken by someone else
  const r = await b.call('POST', '/api/me/username', { username: 'un_ana' });
  assert.equal(r.changed, true, r.error);
  assert.equal(w.raw.docs.get('usernames/un_ben'), undefined);
});

test('the rules refuse renames that skip the checks', async () => {
  advance(31 * DAY);
  const c = await w.person('un_cai');
  const at = c.db.FV.serverTimestamp();
  // taking someone else's name / not claiming the name / keeping the old one
  let x = c.db.batch();
  x.update(c.db.doc(`users/${c.uid}`), { username: 'ana.baru', usernameLower: 'ana.baru', usernameChangedAt: at });
  await denied(x.commit());
  await denied(c.db.doc(`users/${c.uid}`).update({ username: 'cai_new', usernameLower: 'cai_new', usernameChangedAt: at }));
  x = c.db.batch();
  x.set(c.db.doc('usernames/cai_new'), { uid: c.uid });
  x.update(c.db.doc(`users/${c.uid}`), { username: 'cai_new', usernameLower: 'cai_new', usernameChangedAt: at });
  await denied(x.commit());
  // mismatched lower-case, or a bad character
  x = c.db.batch();
  x.set(c.db.doc('usernames/cai_two'), { uid: c.uid }); x.delete(c.db.doc('usernames/un_cai'));
  x.update(c.db.doc(`users/${c.uid}`), { username: 'Cai_Three', usernameLower: 'cai_two', usernameChangedAt: at });
  await denied(x.commit());
  // releasing someone else's name
  await denied(c.db.doc('usernames/un_ana').delete());
  // done properly it works, then a second change straight away is refused
  x = c.db.batch();
  x.set(c.db.doc('usernames/cai_two'), { uid: c.uid }); x.delete(c.db.doc('usernames/un_cai'));
  x.update(c.db.doc(`users/${c.uid}`), { username: 'Cai_Two', usernameLower: 'cai_two', usernameChangedAt: at });
  await x.commit();
  advance(DAY);
  x = c.db.batch();
  x.set(c.db.doc('usernames/cai_3'), { uid: c.uid }); x.delete(c.db.doc('usernames/cai_two'));
  x.update(c.db.doc(`users/${c.uid}`), { username: 'cai_3', usernameLower: 'cai_3', usernameChangedAt: at });
  await denied(x.commit());
});

test('a name left behind by a deleted account, or already pointing at me, can be taken', async () => {
  advance(31 * DAY);
  const d = await w.person('un_dan');
  // leftovers from older versions, written directly to the store
  w.raw.docs.set('usernames/ghost_name', { uid: 'deletedUser000000000000000' });
  w.raw.docs.set('usernames/dan_mine', { uid: d.uid });
  const r = await d.call('POST', '/api/me/username', { username: 'ghost_name' });
  assert.equal(r.changed, true, r.error);
  assert.equal(w.raw.docs.get('usernames/ghost_name').uid, d.uid);
  advance(31 * DAY);
  const r2 = await d.call('POST', '/api/me/username', { username: 'dan_mine' });
  assert.equal(r2.changed, true, r2.error);
  assert.equal(w.raw.docs.get('usernames/ghost_name'), undefined);
  // a name held by a real account stays protected, with a clear message
  advance(31 * DAY);
  const taken = await d.call('POST', '/api/me/username', { username: 'ana.baru' });
  assert.equal(taken.status, 409);
  assert.match(taken.error, /already used by another account/);
  await denied(d.db.doc('usernames/cai_two').delete());
});
