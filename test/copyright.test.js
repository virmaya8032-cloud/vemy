// Copyright process (Copyright Act 1987, Part VIB): notice -> removal within 48 h -> uploader told -> counter notice
// -> restore; repeat infringers suspended; only original sounds can be reused.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let owner; let up; let mod; let other; let v;
before(async () => {
  owner = await w.person('cr_owner'); up = await w.person('cr_up'); mod = await w.person('cr_mod'); other = await w.person('cr_other');
  w.makeAdmin(mod);
  v = (await w.post(up, 'my dance to a famous song', { othersMusic: true })).video;
});

test('a copyright notice reaches the admins; it needs the owner details and both statements', async () => {
  assert.equal((await owner.call('POST', '/api/copyright/notice', { videoId: v.id, name: 'Owner', email: 'x', work: 'My song' })).status, 400);
  assert.equal((await owner.call('POST', '/api/copyright/notice', { videoId: v.id, name: 'Owner Sdn Bhd', email: 'legal@owner.test', work: 'The song "Hari Ini" (2024)', goodFaith: true, accurate: false })).status, 400);
  const r = await owner.call('POST', '/api/copyright/notice', { videoId: v.id, name: 'Owner Sdn Bhd', email: 'legal@owner.test', work: 'The song "Hari Ini" (2024)', original: 'https://owner.test/hari-ini', goodFaith: true, accurate: true });
  assert.equal(r.status, 201, r.error);
  const list = (await mod.call('GET', '/api/admin/reports')).items.filter((x) => x.reason === 'copyright');
  assert.equal(list.length, 1);
  assert.match(list[0].details, /legal@owner\.test/);
  // ordinary people can't read notices
  await denied(other.db.collection('reports').get());
});

test('admin removes it: video hidden, uploader told (with a strike), counter notice, restore', async () => {
  const rep = (await mod.call('GET', '/api/admin/reports')).items.find((x) => x.reason === 'copyright');
  assert.equal((await other.call('POST', `/api/admin/copyright/${rep.id}/remove`)).status, 403);
  const res = await mod.call('POST', `/api/admin/copyright/${rep.id}/remove`);
  assert.equal(res.ok, true); assert.equal(res.strikes, 1); assert.equal(res.suspended, false);
  assert.equal(w.raw.docs.get(`videos/${v.id}`).hidden, true);
  assert.ok((await up.call('GET', '/api/notifications')).items.some((n) => n.type === 'copyright' && n.videoId === v.id));
  assert.equal((await other.call('GET', `/api/videos/${v.id}`)).status, 404);
  // only the uploader can send a counter notice, once
  assert.equal((await other.call('POST', '/api/copyright/counter', { videoId: v.id, name: 'X', statement: 'This is my own recording of the song.', sworn: true })).status, 404);
  assert.equal((await up.call('POST', '/api/copyright/counter', { videoId: v.id, name: 'Up Loader', statement: 'too short', sworn: true })).status, 400);
  assert.equal((await up.call('POST', '/api/copyright/counter', { videoId: v.id, name: 'Up Loader', statement: 'I have a licence from the label for this song.', sworn: true })).ok, true);
  assert.equal((await up.call('POST', '/api/copyright/counter', { videoId: v.id, name: 'Up Loader', statement: 'I have a licence from the label for this song.', sworn: true })).status, 400);
  await denied(other.db.collection('counterNotices').get());
  const cn = (await mod.call('GET', '/api/admin/counter-notices')).items;
  assert.equal(cn.length, 1);
  assert.equal((await mod.call('POST', `/api/admin/counter-notices/${cn[0].id}/restore`)).ok, true);
  assert.equal(w.raw.docs.get(`videos/${v.id}`).hidden, false);
});

test('three copyright removals suspend the account', async () => {
  for (let i = 2; i <= 3; i++) {
    advance(15_000);
    const x = (await w.post(up, `song clip ${i}`)).video;
    advance(15_000);
    await owner.call('POST', '/api/copyright/notice', { videoId: x.id, name: 'Owner Sdn Bhd', email: 'legal@owner.test', work: 'The song "Hari Ini" (2024)', goodFaith: true, accurate: true });
    const rep = (await mod.call('GET', '/api/admin/reports')).items.find((y) => y.reason === 'copyright' && y.targetId === x.id);
    const res = await mod.call('POST', `/api/admin/copyright/${rep.id}/remove`);
    assert.equal(res.strikes, i);
    assert.equal(res.suspended, i === 3);
  }
  assert.equal(w.raw.docs.get(`users/${up.uid}`).suspended, true);
  // nobody but an admin can add strikes or hand out a copyright notice
  await denied(other.db.doc(`users/${owner.uid}`).update({ copyrightStrikes: 5 }));
});

test('only original sounds can be reused; songs by others cannot', async () => {
  advance(15_000);
  const orig = (await w.post(other, 'my own beat', { sound: 'Cr beat' })).video;
  advance(15_000);
  const ok = await w.post(owner, 'dance', { soundId: orig.soundId });
  assert.equal(ok.status, 201, ok.error);
  advance(15_000);
  const song = (await w.post(other, 'with a famous song', { sound: 'Famous song', othersMusic: true })).video;
  assert.equal((await owner.call('GET', `/api/sounds/${song.soundId}`)).sound.reusable, false);
  advance(15_000);
  const no = await w.post(owner, 'dance 2', { soundId: song.soundId });
  assert.equal(no.status, 400);
  assert.match(no.error, /Only original sounds/);
});
