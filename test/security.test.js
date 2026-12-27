// Attacks: a signed-in (or anonymous) person talks to Firestore directly, skipping the app.
// Every one of these must be refused by firestore.rules.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let alice; let bob; let eve; let mod; let vid; let privVid; let cid;
const FV = () => eve.db.FV;
const ST = () => FV().serverTimestamp();

before(async () => {
  alice = await w.person('alice');
  bob = await w.person('bob');
  eve = await w.person('eve');
  mod = await w.person('mod');
  w.makeAdmin(mod);
  vid = (await w.post(alice, 'public video')).video.id;
  privVid = (await w.post(alice, 'secret', { privacy: 'private' })).video.id;
  advance(4000);
  cid = (await bob.call('POST', `/api/videos/${vid}/comments`, { body: 'hello' })).comment.id;
  await alice.call('POST', '/api/users/bob/follow');
  await bob.call('POST', '/api/users/alice/follow');
  advance(2000);
  await alice.call('POST', '/api/messages/bob', { body: 'private chat' });
});

test('accounts: no self-promotion to admin, no fake profiles, no username theft', async () => {
  const x = await w.person('newbie', { profile: false });
  const d = x.db;
  const base = { username: 'newbie', usernameLower: 'newbie', displayName: 'N', displayLower: 'n', bio: '', avatarId: null, verified: false, role: 'user', suspended: false, suspendedReason: '', followers: 0, following: 0, createdAt: d.FV.serverTimestamp() };
  const make = (patch) => { const b = d.batch(); b.set(d.doc('usernames/newbie'), { uid: x.uid }); b.set(d.doc(`users/${x.uid}`), { ...base, ...patch }); return b.commit(); };
  await denied(make({ role: 'admin' }));
  await denied(make({ verified: true }));
  await denied(make({ followers: 5000 }));
  await denied(d.doc(`users/${eve.uid}`).set(base)); // someone else's uid
  await denied(d.doc('usernames/alice').set({ uid: x.uid })); // taken username
  await denied(eve.db.doc('usernames/alice').delete());
  await denied(eve.db.doc(`users/${eve.uid}`).update({ role: 'admin' }));
  await denied(eve.db.doc(`users/${eve.uid}`).update({ verified: true }));
  await denied(eve.db.doc(`users/${eve.uid}`).update({ followers: 999 }));
  await denied(eve.db.doc(`users/${alice.uid}`).update({ bio: 'hacked' }));
  await denied(eve.db.doc(`users/${alice.uid}`).delete());
});

test('private data: limits, prefs, watch history and notifications of others are unreadable', async () => {
  for (const p of [`users/${alice.uid}/private/limits`, `users/${alice.uid}/private/prefs`, `users/${alice.uid}/watch/${vid}`, `users/${alice.uid}/notifications/x`]) {
    await denied(eve.db.doc(p).get());
  }
  await denied(eve.db.collection(`users/${alice.uid}/notifications`).get());
  await denied(eve.db.collection(`users/${alice.uid}/watch`).get());
});

test('rate limits cannot be reset or back-dated', async () => {
  const lim = eve.db.doc(`users/${eve.uid}/private/limits`);
  await denied(lim.set({ lastComment: eve.db.FV.ts(0) }, { merge: true }));
  await denied(lim.set({ postsToday: 0, postDay: Math.floor(Date.now() / 86_400_000) }, { merge: true }));
  await denied(lim.delete());
});

test('videos: no posting as others, outside your folder, with fake counters, or skipping limits', async () => {
  const good = () => ({
    ownerId: eve.uid, caption: 'x', category: 'food', soundTitle: '', soundId: null, publicId: `vemy/videos/${eve.uid}/abcdefgh`, format: 'mp4',
    duration: 5, width: 540, height: 960, coverOffset: 0, privacy: 'public', hidden: false, allowComments: true, allowRemix: true,
    remixOf: null, remixType: null, views: 0, completions: 0, likes: 0, comments: 0, favorites: 0, shares: 0, createdAt: ST(), hashtags: [], keywords: [],
  });
  const withLimits = (doc) => {
    const b = eve.db.batch();
    b.set(eve.db.collection('videos').doc(), doc);
    b.set(eve.db.doc(`users/${eve.uid}/private/limits`), { lastPost: ST(), postDay: Math.floor(Date.now() / 86_400_000), postsToday: 1 }, { merge: true });
    return b.commit();
  };
  advance(31_000);
  await denied(eve.db.collection('videos').doc().set(good())); // no rate-limit stamp
  await denied(withLimits({ ...good(), ownerId: alice.uid }));
  await denied(withLimits({ ...good(), publicId: `vemy/videos/${alice.uid}/abcdefgh` }));
  await denied(withLimits({ ...good(), publicId: 'other/folder/abcdefgh' }));
  await denied(withLimits({ ...good(), likes: 1000 }));
  await denied(withLimits({ ...good(), hidden: true }));
  await denied(withLimits({ ...good(), duration: 4000 }));
  await denied(withLimits({ ...good(), verified: true })); // unknown field
  await withLimits(good()); // the honest version works
});

test('videos: counters only move with the matching action, by exactly one', async () => {
  const v = eve.db.doc(`videos/${vid}`);
  await denied(v.update({ likes: eve.db.FV.increment(5) }));
  await denied(v.update({ likes: eve.db.FV.increment(1) })); // no like document
  await denied(v.update({ views: eve.db.FV.increment(100) }));
  await denied(v.update({ views: eve.db.FV.increment(1) })); // no watch stamp
  await denied(v.update({ shares: eve.db.FV.increment(1) }));
  await denied(v.update({ comments: eve.db.FV.increment(1), lastCommentId: cid }));
  await denied(v.update({ caption: 'hacked' }));
  await denied(v.update({ hidden: true })); // only moderators
  await denied(v.delete());
  // A like document without the counter, or two likes:
  await denied(eve.db.doc(`videos/${vid}/likes/${eve.uid}`).set({ uid: eve.uid, videoId: vid, createdAt: ST() }));
  await denied(eve.db.doc(`videos/${vid}/likes/${bob.uid}`).set({ uid: bob.uid, videoId: vid, createdAt: ST() }));
  await eve.call('POST', `/api/videos/${vid}/like`);
  const b = eve.db.batch();
  b.set(eve.db.doc(`videos/${vid}/likes/${eve.uid}`), { uid: eve.uid, videoId: vid, createdAt: ST() });
  b.update(v, { likes: eve.db.FV.increment(1) });
  await denied(b.commit()); // liking twice
  // Views: once per 10 seconds per person.
  await eve.call('POST', `/api/videos/${vid}/view`, {});
  const vb = eve.db.batch();
  vb.set(eve.db.doc(`users/${eve.uid}/watch/${vid}`), { lastAt: ST(), views: 9, ms: 0, completed: 0 });
  vb.update(v, { views: eve.db.FV.increment(1) });
  await denied(vb.commit());
});

test('private and hidden videos cannot be read; unfiltered queries are refused', async () => {
  await denied(eve.db.doc(`videos/${privVid}`).get());
  await denied(eve.db.collection('videos').get());
  await denied(eve.db.collection('videos').where('ownerId', '==', alice.uid).get());
  await denied(eve.db.collection('videos').where('privacy', '==', 'private').where('hidden', '==', false).get());
  const anon = w.anon();
  assert.ok((await anon.db.doc(`videos/${vid}`).get()).exists, 'public videos stay public');
});

test('comments: no impersonation, no hard deletes, no editing, no counter games', async () => {
  advance(4000);
  const mk = (data, counter = 1) => {
    const ref = eve.db.collection('comments').doc();
    const b = eve.db.batch();
    b.set(ref, { videoId: vid, uid: eve.uid, parentId: null, body: 'hi', likes: 0, replies: 0, deleted: false, hidden: false, createdAt: ST(), ...data });
    b.update(eve.db.doc(`videos/${vid}`), { comments: eve.db.FV.increment(counter), lastCommentId: ref.id });
    b.set(eve.db.doc(`users/${eve.uid}/private/limits`), { lastComment: ST() }, { merge: true });
    return b.commit();
  };
  await denied(mk({ uid: bob.uid }));
  await denied(mk({ likes: 50 }));
  await denied(mk({}, 2));
  await denied(mk({ body: 'x'.repeat(501) }));
  await denied(eve.db.doc(`comments/${cid}`).delete());
  await denied(eve.db.doc(`comments/${cid}`).update({ body: 'edited by eve' }));
  await denied(eve.db.doc(`comments/${cid}`).update({ hidden: true }));
  await denied(eve.db.doc(`comments/${cid}`).update({ likes: eve.db.FV.increment(10) }));
  await mk({}); // honest comment works
  advance(1000);
  await denied(mk({})); // within 3 seconds
});

test('follows: no fake followers, no following on behalf of others, no deleting others\' follows', async () => {
  await denied(eve.db.doc(`users/${alice.uid}`).update({ followers: eve.db.FV.increment(1) }));
  await denied(eve.db.doc(`follows/${bob.uid}_${eve.uid}`).set({ follower: bob.uid, followee: eve.uid, createdAt: ST() }));
  await denied(eve.db.doc(`follows/${eve.uid}_${alice.uid}`).set({ follower: eve.uid, followee: alice.uid, createdAt: ST() })); // no counters
  await denied(eve.db.doc(`follows/${alice.uid}_${bob.uid}`).delete());
});

test('direct messages: others\' chats are unreadable; no sending as others or to non-friends', async () => {
  const cidAB = [alice.uid, bob.uid].sort().join('_');
  await denied(eve.db.doc(`conversations/${cidAB}`).get());
  await denied(eve.db.collection(`conversations/${cidAB}/messages`).get());
  await denied(eve.db.collection('conversations').get());
  await denied(eve.db.collection('conversations').where('participants', 'array-contains', alice.uid).get());
  // Eve and Alice are not friends.
  const cidAE = [alice.uid, eve.uid].sort().join('_');
  const send = (data = {}) => {
    const m = eve.db.collection(`conversations/${cidAE}/messages`).doc();
    const b = eve.db.batch();
    b.set(m, { senderId: eve.uid, body: 'hi', videoId: null, createdAt: ST(), readAt: null, ...data });
    b.set(eve.db.doc(`conversations/${cidAE}`), { participants: cidAE.split('_'), lastMessageAt: ST(), last: { id: m.id, senderId: eve.uid, body: 'hi', videoId: null }, unread: { [alice.uid]: 1, [eve.uid]: 0 }, wrote: { [eve.uid]: true, [alice.uid]: false } });
    b.set(eve.db.doc(`users/${eve.uid}/private/limits`), { lastMessage: ST() }, { merge: true });
    return b.commit();
  };
  advance(2000);
  await denied(send());
  // Bob is Alice's friend: he may write, but not as Alice, not inflate her unread count, not edit messages.
  const msgs = await bob.db.collection(`conversations/${cidAB}/messages`).get();
  const aliceMsg = msgs.docs.find((d) => d.data().senderId === alice.uid);
  await denied(bob.db.doc(aliceMsg.ref.path).update({ body: 'changed' }));
  await denied(bob.db.doc(aliceMsg.ref.path).delete());
  await denied(bob.db.doc(`conversations/${cidAB}`).update({ [`unread.${alice.uid}`]: 50 }));
  const fake = bob.db.collection(`conversations/${cidAB}/messages`).doc();
  const fb = bob.db.batch();
  fb.set(fake, { senderId: alice.uid, body: 'I owe Bob money', videoId: null, createdAt: bob.db.FV.serverTimestamp(), readAt: null });
  await denied(fb.commit());
});

test('a like notification needs a real like, and cannot be sent twice', async () => {
  const nid = `like_${vid}_${bob.uid}`;
  const note = () => ({ actorId: bob.uid, type: 'like', videoId: vid, commentId: null, read: false, createdAt: bob.db.FV.serverTimestamp() });
  await denied(bob.db.doc(`users/${alice.uid}/notifications/${nid}`).set(note())); // bob has not liked
  await bob.call('POST', `/api/videos/${vid}/like`); // the app sends the notification
  assert.ok(w.raw.docs.has(`users/${alice.uid}/notifications/${nid}`));
  await denied(bob.db.doc(`users/${alice.uid}/notifications/${nid}`).set(note())); // a second copy
  await denied(bob.db.doc(`users/${alice.uid}/notifications/${nid}`).update({ read: true })); // only Alice marks read
});

test('notifications: fake follow / mention / actor are refused', async () => {
  await denied(eve.db.doc(`users/${alice.uid}/notifications/follow_${eve.uid}`).set({ actorId: eve.uid, type: 'follow', videoId: null, commentId: null, read: false, createdAt: ST() }));
  await denied(eve.db.doc(`users/${alice.uid}/notifications/follow_${bob.uid}`).set({ actorId: bob.uid, type: 'follow', videoId: null, commentId: null, read: false, createdAt: ST() }));
  await denied(eve.db.doc(`users/${alice.uid}/notifications/mention_${cid}`).set({ actorId: eve.uid, type: 'mention', videoId: vid, commentId: cid, read: false, createdAt: ST() }));
  await denied(eve.db.doc(`users/${alice.uid}/notifications/anything`).set({ actorId: eve.uid, type: 'system', videoId: null, commentId: null, read: false, createdAt: ST() }));
});

test('moderation data is admin-only; suspended accounts cannot write', async () => {
  advance(11_000);
  await bob.call('POST', '/api/reports', { targetType: 'user', targetId: eve.uid, reason: 'spam' });
  await denied(eve.db.collection('reports').where('status', '==', 'open').get());
  await denied(eve.db.doc(`reports/${bob.uid}_user_${eve.uid}`).update({ status: 'dismissed', resolvedAt: ST(), resolvedBy: eve.uid }));
  await denied(eve.db.collection('moderationLog').doc().set({ adminId: eve.uid, createdAt: ST() }));
  await denied(eve.db.doc(`reports/${bob.uid}_user_${alice.uid}`).set({ reporterId: bob.uid, targetType: 'user', targetId: alice.uid, targetUserId: alice.uid, reason: 'spam', details: '', snapshot: '', status: 'open', createdAt: ST() }));
  assert.ok((await mod.db.collection('reports').where('status', '==', 'open').get()).size >= 1, 'moderators can read them');
  await mod.call('POST', `/api/admin/users/${eve.uid}/suspend`, { reason: 'test' });
  await denied(eve.db.doc(`users/${eve.uid}`).update({ bio: 'still here' }));
  await denied(eve.db.doc(`users/${mod.uid}`).update({ suspended: true })); // and never on others
  await mod.call('POST', `/api/admin/users/${eve.uid}/unsuspend`);
});

test('blocks, sounds, hashtags, LIVE and unknown collections', async () => {
  await denied(eve.db.doc(`blocks/${alice.uid}_${eve.uid}`).set({ blocker: alice.uid, blocked: eve.uid, createdAt: ST() }));
  await denied(eve.db.collection('blocks').where('blocker', '==', alice.uid).get());
  await denied(eve.db.doc('sounds/x1').set({ ownerId: eve.uid, title: 'mine', titleLower: 'mine', publicId: 'x', duration: 1, sourceVideoId: vid, createdAt: ST() }));
  await denied(eve.db.doc('hashtags/ok').set({ name: 'ok', lastUsedAt: eve.db.FV.ts(0) }));
  await denied(eve.db.doc('hashtags/a b').set({ name: 'a b', lastUsedAt: ST() }));
  await denied(eve.db.doc('liveStreams/x').set({ hostId: eve.uid }));
  await denied(eve.db.doc('anything/x').set({ a: 1 }));
  await denied(eve.db.doc('anything/x').get());
});

test('anonymous visitors can browse public content but cannot write anything', async () => {
  const a = w.anon();
  assert.ok((await a.db.doc(`users/${alice.uid}`).get()).exists);
  await denied(a.db.doc(`videos/${vid}`).update({ views: a.db.FV.increment(1) }));
  await denied(a.db.doc('hashtags/x').set({ name: 'x', lastUsedAt: a.db.FV.serverTimestamp() }));
  await denied(a.db.doc(`users/${alice.uid}/notifications/x`).get());
});

test('a like mark can be removed alone only when the video was hidden by a moderator', async () => {
  const v = (await w.post(alice, 'to be hidden')).video.id;
  advance(1000);
  assert.equal((await bob.call('POST', `/api/videos/${v}/like`)).status, 200);
  await denied(bob.db.doc(`videos/${v}/likes/${bob.uid}`).delete()); // counter must move with it
  assert.equal((await mod.call('POST', `/api/admin/videos/${v}/hide`)).status, 200);
  await bob.db.doc(`videos/${v}/likes/${bob.uid}`).delete(); // cleanup allowed (e.g. account deletion)
  await denied(eve.db.doc(`videos/${v}/likes/${bob.uid}`).delete());
});
