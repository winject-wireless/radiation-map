import test from "node:test";
import assert from "node:assert/strict";
import { decodeBuildings } from "../src/mvt.mjs";
import { TileStore } from "../src/tiles.mjs";
import {
  Obstacles,
  CANOPY_SERVER,
  buildingTile,
  canopyServer,
  canopyTileUrl,
  obstructionSampler,
} from "../src/obstacles.mjs";
import { treePixels } from "../src/overlays.mjs";
import { mercator } from "../src/terrain.mjs";

// Small protobuf writer for vector tile fixtures.
const varint = (n) => {
  const out = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128);
  return [...out, n];
};
const block = (field, bytes) => [
  ...varint(field * 8 + 2),
  ...varint(bytes.length),
  ...bytes,
];
const number = (field, n) => [...varint(field * 8), ...varint(n)];
const string = (field, s) => block(field, [...new TextEncoder().encode(s)]);
const zigzag = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
function rings(list) {
  const out = [];
  let x = 0,
    y = 0;
  for (const ring of list) {
    ring.forEach(([px, py], i) => {
      if (i === 0) out.push(9);
      if (i === 1) out.push(((ring.length - 1) << 3) | 2);
      out.push(zigzag(px - x), zigzag(py - y));
      [x, y] = [px, py];
    });
    out.push(15);
  }
  return out.flatMap(varint);
}
const outer = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const hole = (x, y, s) => outer(x, y, s).reverse();
const layer = (name, geometry) =>
  block(3, [
    ...number(15, 2),
    ...string(1, name),
    ...block(2, [
      ...block(2, [0, 0]),
      ...number(3, 3),
      ...block(4, rings(geometry)),
    ]),
    ...string(3, "render_height"),
    ...block(4, number(5, 12)),
    ...number(5, 4096),
  ]);

test("Vector tile buildings split into polygons with holes and heights", () => {
  const bytes = Uint8Array.from([
    ...layer("water", [outer(0, 0, 4000)]),
    ...layer("building", [
      outer(100, 100, 300),
      hole(200, 200, 100),
      outer(3000, 3000, 50),
    ]),
  ]);
  const found = decodeBuildings(bytes.buffer);
  assert.deepEqual(
    found.map((b) => [b.height, b.rings.length]),
    [
      [12, 2],
      [12, 1],
    ],
  );
  const height = (x, y) =>
    obstructionSampler({ buildings: new Map([["5/7", buildingTile(found)]]) })(
      (5 + x / 4096) / 2 ** 14,
      (7 + y / 4096) / 2 ** 14,
    );
  assert.equal(height(150, 150), 12);
  assert.equal(height(250, 250), 0); // courtyard
  assert.equal(height(3020, 3020), 12);
  assert.equal(height(1000, 1000), 0);
  assert.throws(() => decodeBuildings(bytes.slice(0, 40).buffer));
});
test("Tile store shares requests, limits concurrency and remembers failures", async () => {
  let active = 0,
    peak = 0,
    calls = 0;
  const store = new TileStore(
    async (z, x) => {
      calls++;
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      if (x === 3) throw Error("offline");
      return x === 4 ? null : "tile " + x;
    },
    { parallel: 2, jobMax: 6 },
  );
  const wanted = [0, 1, 2, 3, 4, 0].map((x) => store.load(1, x, 0));
  await Promise.allSettled(wanted);
  assert.equal(calls, 5);
  assert.equal(peak, 2);
  const list = [0, 1, 3, 4, 5].map((x) => [x, 0]);
  const got = store.select(1, list);
  assert.deepEqual([...got.tiles.keys()], ["0/0", "1/0"]); // 4 is known to be empty
  assert.equal(got.failed, 1);
  assert.deepEqual(got.wanted.map((w) => w.x), [5]);
  store.retryMs = 0;
  assert.deepEqual(store.select(1, list).wanted.map((w) => w.x), [3, 5]);
  const tooMany = Array.from({ length: 7 }, (_, x) => [x, 0]);
  const limited = store.select(1, tooMany); // the first six are still used
  assert.equal(limited.failed, 1);
  assert.deepEqual([...limited.ready], ["0/0", "1/0", "2/0", "4/0"]);
  assert.deepEqual([...limited.absent], ["3/0", "5/0", "6/0"]);
});
test("Obstacles load once around a path, honour switches and prefer an import", async () => {
  const requests = [];
  const store = (name, tile) =>
    new TileStore(async (z, x, y) => {
      requests.push(name + " " + z + "/" + x + "/" + y);
      return tile;
    });
  const obstacles = new Obstacles({
    buildings: store("buildings", buildingTile([])),
    trees: store("trees", new Uint8Array(512 * 512).fill(9)),
    surface: store("surface", null),
  });
  const path = [
    { lat: 0.001, lon: 0.001 },
    { lat: 0.001, lon: 0.004 },
  ];
  const first = obstacles.path(path);
  assert.equal(first.wanted.length, 3);
  await obstacles.load(first.wanted);
  assert.deepEqual(requests, [
    "buildings 14/8192/8191",
    "trees 13/4096/4095",
    "surface 12/2048/2047",
  ]);
  const { layers, wanted, failed } = obstacles.path(path);
  assert.deepEqual([wanted, failed], [[], []]);
  const { u, v } = mercator(path[0]);
  assert.equal(obstructionSampler(layers)(u, v), -9);
  obstacles.canopy = {
    west: 0, east: 0.005, south: 0, north: 0.005, width: 1, height: 1, data: [20],
  };
  const imported = obstacles.path(path);
  assert.equal(imported.layers.trees, undefined);
  assert.equal(obstructionSampler(imported.layers)(u, v), -20);
  // Outside the import the tiles are used again.
  const longer = obstacles.path([path[0], { lat: 0.001, lon: 0.02 }]);
  const beyond = mercator({ lat: 0.001, lon: 0.02 });
  assert.equal(obstructionSampler(longer.layers)(beyond.u, beyond.v), -9);
  obstacles.use.trees = obstacles.use.buildings = false;
  assert.deepEqual(obstacles.path(path).layers, { absent: {} });
  assert.equal(obstacles.active, false);
});
test("Another canopy server is used for new tiles and starts without old ones", () => {
  const custom = "https://tiles.example/titiler";
  for (const text of ["", "/", "/cog", "/cog/tiles/WebMercatorQuad/", "/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png"])
    assert.equal(canopyServer(" " + custom + text + " "), custom);
  assert.equal(canopyServer("https://titiler.xyz/"), "https://titiler.xyz");
  assert.equal(canopyServer("http://localhost:8000"), "http://localhost:8000");
  assert.equal(canopyServer("  "), CANOPY_SERVER);
  for (const text of ["titiler.xyz", "ftp://a.b", "https://u:p@a.b", "https://a.b/?token=1", "https://"])
    assert.equal(canopyServer(text), null);
  const url = new URL(canopyTileUrl(13, 6914, 3875, custom));
  assert.equal(url.origin + url.pathname, custom + "/cog/tiles/WebMercatorQuad/13/6914/3875.png");
  assert.equal(url.searchParams.get("tilesize"), "512");
  assert.equal(url.searchParams.get("scale"), "2");
  const obstacles = new Obstacles(),
    { trees, buildings } = obstacles.stores;
  assert.equal(obstacles.useServer(CANOPY_SERVER), false);
  assert.equal(obstacles.stores.trees, trees);
  assert.equal(obstacles.useServer(custom), true);
  assert.notEqual(obstacles.stores.trees, trees);
  assert.equal(obstacles.stores.buildings, buildings);
});
test("A wrong canopy server fails, a file missing in the bucket is empty", async (t) => {
  const answer = (detail, status) => {
    t.mock.method(globalThis, "fetch", async () => new Response(detail, { status }));
    return new Obstacles().stores.trees.load(13, 1, 1);
  };
  assert.equal(await answer("HTTP response code: 404", 404), null);
  assert.equal(await answer("HTTP response code: 404", 500), null);
  await assert.rejects(answer("Not Found", 404), /HTTP 404/);
});
test("Canopy requests use the zoom 7 file and deep map tiles crop their ancestor", () => {
  const url = decodeURIComponent(canopyTileUrl(13, 6914, 3875));
  assert.match(url, /WebMercatorQuad\/13\/6914\/3875\.png\?tilesize=512&url=/);
  assert.match(url, /10m_p95\/chm\/1323300\.tif$/);
  assert.ok(
    url.startsWith(
      "https://therooftoppri.nz/meta-vegetation-titiler/cog/tiles/WebMercatorQuad/",
    ),
  );
  const tile = new Uint8Array(512 * 512);
  tile[256 * 512 + 256] = 15; // first pixel of the south-east quarter
  const pixels = new Uint8ClampedArray(4 * 512 * 512);
  treePixels(pixels, tile, 14, 1, 1, 512);
  assert.deepEqual([...pixels.slice(0, 4)], [19, 165, 86, 255]);
  assert.equal(pixels[4 * 2 + 3], 0);
});
