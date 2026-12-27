// Discover shows every Public video newest first (by date and time); scrolling loads the older ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './harness.js';

test('Discover: newest first, then older as you scroll, with no repeats or gaps', async () => {
  const w = world();
  const ana = await w.person('fo_ana'); const ben = await w.person('fo_ben'); const viewer = await w.person('fo_view');
  const posted = [];
  for (let i = 0; i < 9; i++) posted.push((await w.post(i % 2 ? ben : ana, `clip ${i}`)).video.id); // w.post moves the clock on 31 s each time
  // popular old videos do not jump ahead of new ones
  w.raw.docs.get(`videos/${posted[0]}`).likes = 999; w.raw.docs.get(`videos/${posted[0]}`).views = 99999;
  const seen = [];
  let cursor = 0; let more = true;
  while (more) {
    const r = await viewer.call('GET', `/api/feed/foryou?count=4&cursor=${cursor}`);
    assert.equal(r.status, 200, r.error);
    seen.push(...r.items.map((v) => v.id));
    more = r.hasMore && r.items.length > 0; cursor = r.cursor;
  }
  assert.deepEqual(seen, [...posted].reverse(), 'newest first, every video once');
  // a guest sees the same order
  const g = await w.anon().call('GET', '/api/feed/foryou?count=3');
  assert.deepEqual(g.items.map((v) => v.id), [...posted].reverse().slice(0, 3));
});
