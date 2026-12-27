// "How many people use Vemy": totals for everyone; each person can only mark themself active (time only, once an hour).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, denied, advance } from './harness.js';

const w = world();

test('anyone (even signed out) sees totals; active counts follow /api/me/active', async () => {
  const a = await w.person('st_ana'); const b = await w.person('st_ben'); await w.person('st_cat');
  await w.post(a, 'hello');
  let s = await w.anon().call('GET', '/api/stats');
  assert.equal(s.status, 200, s.error);
  assert.equal(s.users, 3);
  assert.equal(s.activeToday, 0);
  assert.equal(s.videos, 1);
  assert.equal((await a.call('POST', '/api/me/active')).status, 200);
  assert.equal((await b.call('POST', '/api/me/active')).status, 200);
  assert.equal((await a.call('POST', '/api/me/active')).status, 200); // again within the hour: fine, counted once
  s = await w.anon().call('GET', '/api/stats');
  assert.equal(s.activeToday, 2);
  assert.equal(s.active7, 2);
  assert.equal((await w.anon().call('POST', '/api/me/active')).status, 401);
});

test('activeAt: only my own, only now, at most once an hour, nothing else with it', async () => {
  const d = await w.person('st_dan'); const e = await w.person('st_eve');
  const FV = d.db.FV;
  await denied(d.db.doc(`users/${e.uid}`).update({ activeAt: FV.serverTimestamp() })); // someone else
  await denied(d.db.doc(`users/${d.uid}`).update({ activeAt: FV.ts(Date.now() + 86_400_000) })); // a made-up time
  await denied(d.db.doc(`users/${d.uid}`).update({ activeAt: FV.serverTimestamp(), followers: 999 })); // sneaking more in
  await d.db.doc(`users/${d.uid}`).update({ activeAt: FV.serverTimestamp() });
  await denied(d.db.doc(`users/${d.uid}`).update({ activeAt: FV.serverTimestamp() })); // again within the hour
  advance(3_601_000);
  await d.db.doc(`users/${d.uid}`).update({ activeAt: FV.serverTimestamp() });
});

test('marked just before midnight (Malaysia): not counted the next day until it can be saved again', async () => {
  const f = await w.person('st_fay');
  const MY = 8 * 3600_000; const DAY = 86_400_000;
  advance(DAY - ((Date.now() + MY) % DAY) - 10 * 60_000); // 23:50
  assert.equal((await f.call('POST', '/api/me/active')).marked, true);
  advance(15 * 60_000); // 00:05 the next day, within the hour
  assert.equal((await f.call('POST', '/api/me/active')).marked, false);
  advance(3_601_000);
  assert.equal((await f.call('POST', '/api/me/active')).marked, true);
  assert.equal((await f.call('POST', '/api/me/active')).marked, true); // already counted today
  assert.equal((await w.anon().call('GET', '/api/stats')).activeToday, 1);
});

test('searching hashtags: the real number of Public videos; a hashtag with none is left out', async () => {
  const g = await w.person('st_gia');
  const v = (await w.post(g, 'one #rayaku')).video; await w.post(g, 'two #rayaku');
  const find = async () => (await w.anon().call('GET', '/api/search?q=rayaku')).hashtags;
  assert.deepEqual(await find(), [{ name: 'rayaku', videos: 2 }]);
  await g.call('POST', `/api/videos/${v.id}/audience`, { privacy: 'private' });
  assert.deepEqual(await find(), [{ name: 'rayaku', videos: 1 }]);
  const all = (await g.call('GET', '/api/search?q=two')).videos;
  await g.call('POST', `/api/videos/${all[0].id}/audience`, { privacy: 'private' });
  assert.deepEqual(await find(), []);
});
