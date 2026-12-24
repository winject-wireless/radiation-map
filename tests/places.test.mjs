import test from "node:test";
import assert from "node:assert/strict";
import { placeTilesAlong, stretches, stretchAt } from "../src/places.mjs";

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
