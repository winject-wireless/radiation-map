import test from "node:test";
import assert from "node:assert/strict";
import { borderTile, detailTiles, placeTilesAlong, stretches, stretchAt } from "../src/places.mjs";

// A path due east along the equator, 100 m per sample.
const path = Array.from({ length: 101 }, (_, i) => ({ lat: 0, lon: (i * 100) / 111320, d: i * 100 }));
const place = (name, level, east, north = 0) => ({
  name,
  level,
  lon: east / 111320,
  lat: north / 110540,
});

test("each stretch takes the nearest place of its level", () => {
  const found = stretches(path, [
    place("A", "barangay", 2000, 500),
    place("B", "barangay", 7000, -500),
    place("Town", "town", 5000),
  ]);
  assert.deepEqual(found.barangay.map((s) => s.name), ["A", "B"]);
  assert.ok(Math.abs(found.barangay[0].to - 4500) <= 50);
  assert.ok(Math.abs(found.barangay[1].from - found.barangay[0].to) < 1e-9);
  assert.equal(found.town.length, 1);
  assert.equal(found.town[0].from, 0);
  assert.equal(found.town[0].to, 10000);
});

test("two places with one name are two stretches", () => {
  const found = stretches(path, [place("Poblacion", "barangay", 1000), place("Poblacion", "barangay", 9000)]);
  assert.equal(found.barangay.length, 2);
});

test("a place beyond its reach names nothing", () => {
  const found = stretches(path, [place("Far", "barangay", 5000, 4000), place("Far", "town", 5000, 20000)]);
  assert.deepEqual(found, { barangay: [], town: [] });
});

test("the stretch at a distance is found", () => {
  const { barangay } = stretches(path, [place("A", "barangay", 1000), place("B", "barangay", 8000)]);
  assert.equal(stretchAt(barangay, 100).name, "A");
  assert.equal(stretchAt(barangay, 9000).name, "B");
  assert.equal(stretchAt([], 5), undefined);
});

test("tiles around the path include the neighbours", () => {
  const tiles = placeTilesAlong([{ lat: 9.85, lon: 124.15 }]);
  assert.equal(tiles.length, 9);
  assert.ok(tiles.some(([x, y]) => x === 3460 && y === 1935));
});

// A border through points given in metres east and north.
const border = (admin, ...points) => ({
  admin,
  line: points.map(([east, north]) => ({ lon: east / 111320, lat: north / 110540 })),
});
test("a nearer place across a border names nothing beyond it", () => {
  const places = [place("Near", "town", 6500, 300), place("Far", "town", 14000)],
    names = (borders) => stretches(path, places, borders).town.map((s) => [s.name, Math.round(s.from)]);
  assert.deepEqual(names([]), [["Near", 0]]);
  assert.deepEqual(names([border(6, [7020, -20000], [7020, 20000])]), [["Near", 0], ["Far", 7050]]);
  // A barangay border does not separate towns.
  assert.deepEqual(names([border(10, [7020, -20000], [7020, 20000])]), [["Near", 0]]);
});
test("an area without a place of its own stays unnamed", () => {
  const walls = [4020, 6020].map((x) => border(10, [x, -9000], [x, 9000])),
    { barangay } = stretches(path, [place("A", "barangay", 3000), place("B", "barangay", 7000)], walls);
  assert.deepEqual(barangay.map((s) => [s.name, Math.round(s.from), Math.round(s.to)]), [
    ["A", 0, 4050],
    ["B", 6050, 10000],
  ]);
});
test("a border with an open end leaves one stretch", () => {
  const { barangay } = stretches(path, [place("A", "barangay", 5000, 900)], [border(10, [5020, -50], [5020, 50])]);
  assert.equal(barangay.length, 1);
});
test("a place around a corner of its area is found", () => {
  // The path is south of a wall that ends at 9 km; the town is behind it.
  const walls = [border(6, [-20000, 500], [9000, 500]), border(6, [2020, -9000], [2020, 500])],
    { town } = stretches(path.slice(0, 80), [
      place("West", "town", 0, -300),
      place("Behind", "town", 3000, 1500),
      place("Corner", "barangay", 9800, 600),
    ], walls);
  assert.deepEqual(town.map((s) => s.name), ["West", "Behind"]);
});
test("a hamlet names a stretch only without a village on its side", () => {
  const hamlet = { ...place("Hamlet", "barangay", 5000), minor: true };
  const names = (...places) => stretches(path.slice(40, 60), places).barangay.map((s) => s.name);
  assert.deepEqual(names(hamlet, place("Village", "barangay", 5000, 2000)), ["Village"]);
  assert.deepEqual(names(hamlet), ["Hamlet"]);
});
test("borders are read from a vector tile", () => {
  const bytes = (...parts) => parts.flat(),
    field = (n, body) => [n * 8 + 2, body.length, ...body],
    text = (s) => [...new TextEncoder().encode(s)],
    // MoveTo 0,0 then LineTo +2048,0 and 0,+2048 in zigzag varints; admin_level 6.
    geometry = [9, 0, 0, 18, 128, 32, 0, 0, 128, 32],
    feature = bytes([24, 2], field(2, [0, 0]), field(4, geometry)),
    layer = bytes(field(1, text("boundary")), field(2, feature), field(3, text("admin_level")), field(4, [40, 6]), [40, 128, 32]),
    [found, ...more] = borderTile(new Uint8Array(field(3, layer)).buffer, 1, 1, 0);
  assert.equal(more.length, 0);
  assert.equal(found.admin, 6);
  assert.deepEqual(found.line.map((p) => Math.round(p.lon)), [0, 90, 90]);
  assert.ok(Math.abs(found.line[2].lat - 66.51) < 0.01);
  assert.deepEqual(borderTile(null, 1, 1, 0), []);
});
test("detailed tiles are only those close to the path", () => {
  // 1 km around the middle of a tile of 2.4 km stays inside it, at its edge it does not.
  const lon = (x) => (x / 2 ** 14) * 360 - 180;
  assert.deepEqual(detailTiles([{ lat: -0.011, lon: lon(9000.5) }]), [[9000, 8192]]);
  assert.equal(detailTiles([{ lat: -0.011, lon: lon(9000.1) }]).length, 2);
});
