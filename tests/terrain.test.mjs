import test from "node:test";
import assert from "node:assert/strict";
import {
  Terrain,
  mercator,
  terrainSampler,
  tilePosition,
} from "../src/terrain.mjs";

const height = (x, y) => (x % 100) + (y % 100) / 100;
function stub() {
  const terrain = new Terrain();
  // Same caching as load(), without the network or an image decoder.
  terrain.load = async (x, y) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    const data = new Float32Array(512 * 512).fill(height(x, y));
    terrain.tiles.set(x + "/" + y, data);
    while (terrain.tiles.size > 48)
      terrain.tiles.delete(terrain.tiles.keys().next().value);
    return data;
  };
  return terrain;
}
test("Concurrent terrain jobs keep their tiles when the shared cache evicts them", async () => {
  const terrain = stub();
  const path = Array.from({ length: 400 }, (_, i) => ({
    lat: 60 + i * 0.0018,
    lon: 10 + i * 0.0035,
  }));
  const [link, area] = await Promise.all([
    terrain.prepare(path),
    terrain.prepareBox(9.78, 59.89, 10.22, 60.11),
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
test("A 12 km radius works at 68 degrees and huge areas are refused", async () => {
  const box = (lat, km) => {
    const dy = km / 111.195,
      dx = dy / Math.cos((lat * Math.PI) / 180);
    return [20 - dx, lat - dy, 20 + dx, lat + dy];
  };
  assert.ok((await stub().prepareBox(...box(68, 12))).size > 48);
  await assert.rejects(stub().prepareBox(...box(80, 12)), /Reduce the radius/);
});
