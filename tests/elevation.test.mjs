import test from "node:test";
import assert from "node:assert/strict";
import { PALETTES, colorAt, packedColors } from "../src/colors.mjs";
import { FULL_SCALE, autoLimits, heightPainter, scaleLabels } from "../src/elevation.mjs";

const rgba = (pixel) => [...new Uint8Array(Uint32Array.of(pixel).buffer)];

test("Palettes keep their stops and stay inside them", () => {
  for (const [name, stops] of Object.entries(PALETTES)) {
    stops.forEach((c, i) => assert.deepEqual(colorAt(name, i / (stops.length - 1)), c));
    assert.deepEqual(colorAt(name, -1), stops[0]);
    assert.deepEqual(colorAt(name, 2), stops.at(-1));
  }
  const up = packedColors("signal", 256),
    down = packedColors("signal", 256, true);
  assert.deepEqual(rgba(up[0]), [113, 48, 160, 255]);
  assert.equal(up[40], down[215]);
});
test("Full elevation scale keeps sea level visible and missing heights transparent", () => {
  const paint = heightPainter(FULL_SCALE, "terrain");
  assert.deepEqual(rgba(paint(0)), [36, 91, 156, 255]);
  assert.deepEqual(rgba(paint(-5)), [36, 91, 156, 255]);
  assert.deepEqual(rgba(paint(9000)), [255, 255, 255, 255]);
  assert.equal(paint(NaN), 0);
  rgba(paint(300)).forEach((v, i) => assert.ok(Math.abs(v - [238, 210, 110, 255][i]) <= 1));
});
test("Narrow limits give each 0.5 m step its own color", () => {
  const paint = heightPainter([10, 20], "rainbow"),
    colors = new Set(Array.from({ length: 21 }, (_, i) => paint(10 + i / 2)));
  assert.equal(colors.size, 21);
  assert.equal(paint(5), paint(10));
  assert.equal(paint(50), paint(20));
});
test("Automatic limits leave out single peaks, gaps and noise on flat ground", () => {
  const plain = Array.from({ length: 1000 }, (_, i) => 10 + i / 100);
  assert.deepEqual(autoLimits([...plain, 900, NaN]), [10, 20]);
  assert.deepEqual(autoLimits([0, 0, 0]), [-1, 1]);
  assert.deepEqual(autoLimits([3, 3.5]), [2, 4]);
  assert.deepEqual(autoLimits([NaN]), null);
  const [min, max] = autoLimits(Array.from({ length: 1000 }, (_, i) => i * 2));
  assert.ok(min <= 40 && max >= 1958 && max <= 2100);
});
test("Labels show the limits with enough digits", () => {
  assert.equal(scaleLabels(FULL_SCALE).at(-1), "6000+ m");
  assert.deepEqual(scaleLabels([0, 50]), ["0", "12.5", "25", "37.5", "50 m"]);
  assert.deepEqual(scaleLabels([2, 4]), ["2", "2.5", "3", "3.5", "4 m"]);
});
