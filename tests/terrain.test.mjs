import test from "node:test";
import assert from "node:assert/strict";
import {
  Terrain,
  mercator,
  terrainSampler,
  tilePosition,
} from "../src/terrain.mjs";
import { INCOMPLETE, VALID, coverageShape } from "../src/coverage-map.mjs";
import { calculate } from "../src/coverage.mjs";

const height = (x, y) => (x % 100) + (y % 100) / 100;
function stub() {
  const terrain = new Terrain();
  // Same caching as load(), without the network or an image decoder.
  terrain.load = async (x, y, z = 12) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    const data = new Float32Array(512 * 512).fill(height(x, y));
    terrain.tiles.set(z + "/" + x + "/" + y, data);
    while (terrain.tiles.size > 48)
      terrain.tiles.delete(terrain.tiles.keys().next().value);
    return data;
  };
  return terrain;
}
function boxTiles(w, s, e, n) {
  const a = tilePosition({ lat: n, lon: w }),
    b = tilePosition({ lat: s, lon: e }),
    tiles = [];
  for (let x = Math.floor(a.x); x <= b.x; x++)
    for (let y = Math.floor(a.y); y <= b.y; y++) tiles.push([x, y]);
  return tiles;
}
test("Concurrent terrain jobs keep their tiles when the shared cache evicts them", async () => {
  const terrain = stub();
  const path = Array.from({ length: 400 }, (_, i) => ({
    lat: 60 + i * 0.0018,
    lon: 10 + i * 0.0035,
  }));
  const [link, area] = await Promise.all([
    terrain.prepare(path),
    terrain.collect(boxTiles(9.78, 59.89, 10.22, 60.11)),
  ]);
  assert.ok(link.size + area.size > 48 && terrain.tiles.size <= 48);
  for (const [points, tiles] of [
    [path, link],
    [[{ lat: 59.9, lon: 9.8 }, { lat: 60.1, lon: 10.2 }], area],
  ])
    for (const p of points) {
      const { x, y } = tilePosition(p);
      const expected = Math.fround(height(Math.floor(x), Math.floor(y)));
      const { u, v } = mercator(p);
      assert.equal(terrainSampler(tiles)(u, v), expected);
    }
});
test("A job loads the most important tiles and leaves out the rest", async () => {
  const tiles = boxTiles(18, 67, 22, 69);
  assert.ok(tiles.length > 128);
  const loaded = await stub().collect(tiles);
  assert.deepEqual(
    [...loaded.keys()].sort(),
    tiles.slice(0, 128).map((t) => t.join("/")).sort(),
  );
});
test("A wide area around a long link has elevation at both ends, on the link and around it", async () => {
  for (const lat of [9.65, 60])
    for (const [dLat, dLon] of [[1.35, 0], [0, 1.37], [-0.95, 0.97]])
      for (const radius of [3000, 75000, 150000]) {
        const a = { lat, lon: 123.87 },
          b = { lat: lat + dLat, lon: a.lon + dLon },
          shape = coverageShape(a, b, radius, [1, 2, 4]),
          { tiles, wide, absent, sharpLink } = await stub().area(shape),
          sample = terrainSampler(tiles, wide),
          at = (p) => {
            const { u, v } = mercator(p);
            return sample(u, v);
          };
        assert.ok(tiles.size + wide.tiles.size <= 128);
        assert.equal(tiles.size + absent.length, shape.tiles(12).length);
        // The link has the sharpest elevation, unless the area says otherwise.
        let coarse = 0;
        for (let i = 0; i <= 1000; i++) {
          sample.missed = 0;
          assert.ok(
            Number.isFinite(at({ lat: a.lat + (dLat * i) / 1000, lon: a.lon + (dLon * i) / 1000 })),
          );
          if (sample.missed) coarse++;
          if (i === 0 || i === 1000) assert.equal(sample.missed, 0);
        }
        if (sharpLink) assert.ok(coarse <= 1); // a clipped corner of a tile
        assert.ok(sharpLink || lat === 60);
        const { u0, u1, v0, v1 } = shape.outer;
        for (let i = 0; i <= 40; i++)
          for (let j = 0; j <= 40; j++) {
            const u = u0 + ((u1 - u0) * i) / 40,
              v = v0 + ((v1 - v0) * j) / 40;
            if (shape.inside(2, u, v)) assert.ok(Number.isFinite(sample(u, v)));
          }
      }
});
test("An area within the tile limit uses the sharpest elevation only", async () => {
  const a = { lat: 9.65, lon: 123.87 },
    shape = coverageShape(a, { lat: 9.62, lon: 123.84 }, 3000, [1, 2, 4]),
    { tiles, wide, absent } = await stub().area(shape);
  assert.equal(wide, null);
  assert.deepEqual(absent, []);
  assert.equal(tiles.size, shape.tiles(12).length);
});
test("Coverage over coarser elevation has a value but stays open for a later run", async () => {
  const flat = new Float32Array(512 * 512).fill(5),
    wide = { z: 9, tiles: new Map([["256/255", flat]]) },
    a = { lat: 0.01, lon: 0.01, agl: 20, reference: "AGL", freq: 915, txPower: 20, gain: 0, lnaGain: 0, antenna: "isotropic" },
    near = mercator({ lat: 0.02, lon: 0.03 }),
    far = mercator({ lat: 0.02, lon: 0.2 }),
    config = {
      a,
      b: { ...a },
      positions: Float64Array.of(near.u, near.v, far.u, far.v, near.u, near.v),
      step: 90,
      opts: { model: "terrain", k: 4 / 3 },
    };
  let result;
  const run = (tiles) =>
    calculate(config, terrainSampler(tiles, wide), null, (_, r) => (result = r));
  await run(new Map([["2048/2047", flat]]));
  assert.deepEqual([...result.state], [VALID, INCOMPLETE, VALID]);
  assert.ok(result.outgoing.every(Number.isFinite));
  assert.ok(result.rough[1] > 8 && result.rough[0] === 0 && result.rough[2] === 0);
  const before = result.rough[1];
  await run(new Map([["2048/2047", flat], ["2049/2047", flat]]));
  assert.ok(result.rough[1] > 0 && result.rough[1] < before);
  // All cells depend on the height of the origin, so it is never coarse.
  await assert.rejects(run(new Map()), /Elevation unavailable at origin/);
});
test("An area tells when a very long link has coarser elevation too", async () => {
  const a = { lat: 60, lon: 20 },
    area = (b) => stub().area(coverageShape(a, b, 3000, [1, 2, 4]));
  assert.equal((await area({ lat: 63, lon: 26 })).sharpLink, false);
  assert.equal((await area({ lat: 60.5, lon: 21 })).sharpLink, true);
});
