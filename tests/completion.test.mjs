import test from "node:test";
import assert from "node:assert/strict";
import { Completion } from "../src/completion.mjs";
import { TileStore } from "../src/tiles.mjs";

const loadAll = (wanted) =>
  Promise.allSettled(wanted.map(({ store, z, x, y }) => store.load(z, x, y)));
// Links of 4 tiles each on a cache of 6.
function setup(fetchTile = async () => 1) {
  const count = { fetched: 0, changes: [] },
    store = new TileStore(
      (...tile) => {
        count.fetched++;
        return fetchTile(...tile);
      },
      { max: 6, jobMax: 4, parallel: 2 },
    ),
    completion = new Completion(loadAll, {
      pauseMs: 1,
      onChange: () => count.changes.push(completion.busy),
    }),
    link = (y) => async () => store.select(1, [0, 1, 2, 3].map((x) => [x, y]));
  return { count, completion, link };
}
test("Links that do not fit the cache together all get complete, without loading again", async () => {
  const { count, completion, link } = setup(),
    links = [0, 1, 2, 3, 4].map(link),
    first = await Promise.all(links.map((calculate) => calculate()));
  const results = await Promise.all(
    links.map((calculate, i) => completion.run(calculate, first[i].wanted, () => true)),
  );
  for (const r of results) {
    assert.equal(r.wanted.length, 0);
    assert.equal(r.tiles.size, 4);
  }
  assert.equal(count.fetched, 20);
  assert.deepEqual(count.changes, [true, false]);
});
test("A failed tile ends the wait, an outdated calculation loads nothing", async () => {
  const { count, completion, link } = setup(async (z, x) => {
    if (x === 2) throw Error("down");
    return 1;
  });
  const { wanted } = await link(0)();
  assert.equal(await completion.run(link(0), wanted, () => false), null);
  assert.equal(count.fetched, 0);
  const result = await completion.run(link(0), wanted, () => true);
  assert.equal(result.wanted.length, 0);
  assert.equal(result.failed, 1);
  assert.equal(completion.busy, false);
});
test("A calculation that throws does not block the next one", async () => {
  const { completion, link } = setup(),
    { wanted } = await link(0)();
  const broken = completion.run(async () => { throw Error("no elevation"); }, wanted, () => true),
    next = completion.run(link(0), wanted, () => true);
  await assert.rejects(broken, /no elevation/);
  assert.equal((await next).tiles.size, 4);
  assert.equal(completion.busy, false);
});
test("Tiles that never stay loaded end after the last round", async () => {
  const completion = new Completion(async () => {}, { pauseMs: 0, rounds: 3 });
  let runs = 0;
  const result = await completion.run(async () => ({ wanted: [++runs] }), [0], () => true);
  assert.equal(runs, 3);
  assert.equal(result.wanted.length, 1);
});
