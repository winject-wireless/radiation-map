import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { MODEL, MODEL_FILES, outdated } from "../src/coverage-store.mjs";
import { CoverageMap, coverageShape, INCOMPLETE, VALID } from "../src/coverage-map.mjs";

test("Kept coverage belongs to the current model", () => {
  const hash = createHash("sha256");
  for (const name of MODEL_FILES)
    hash.update(
      readFileSync(new URL(`../src/${name}.mjs`, import.meta.url), "utf8")
        .replace(/\?v=[\w-]+/g, "")
        .replace(/^\s*\/\/.*$/gm, "")
        .replace(/\s+/g, " "),
    );
  const now = hash.digest("hex").slice(0, 12);
  assert.equal(MODEL, now, `Set MODEL in src/coverage-store.mjs to "${now}"`);
});
test("Oldest results, too many bytes and other models are dropped", () => {
  const entry = (id, time, bytes = 1, model = "m") => ({ id, time, bytes, model }),
    drop = (entries) => outdated(entries, { limit: 10, count: 2, model: "m" }).sort();
  assert.deepEqual(drop([entry("a", 1), entry("b", 3), entry("c", 2)]), ["a"]);
  assert.deepEqual(drop([entry("a", 1, 6), entry("b", 2, 6)]), ["a"]);
  assert.deepEqual(drop([entry("a", 2, 1, "old"), entry("b", 1)]), ["a"]);
  assert.deepEqual(drop([]), []);
});
test("A kept coverage is drawn the same and needs no cell again", () => {
  const origin = { lat: 9.65, lon: 123.85 },
    shape = coverageShape(origin, { lat: 9.65, lon: 123.9 }, 1000, [1, 2, 4]),
    map = new CoverageMap(origin, 90);
  for (const pass of map.plan(shape)) {
    const n = pass.cells.length / 2,
      values = Float32Array.from({ length: n }, (_, i) => -i % 200);
    map.merge(pass, 0, {
      state: new Uint8Array(n).map((_, i) => (i % 9 ? VALID : INCOMPLETE)),
      outgoing: values,
      incoming: values.map((v) => v - 1),
      loss: values.map((v) => v - 2),
      rough: values.map(() => 0.5),
    });
  }
  map.absent.add("trees/1/2");
  map.finished = "run";
  const saved = structuredClone(map.save()),
    back = CoverageMap.from(saved);
  assert.ok(saved.bytes > 0);
  assert.equal(back.finished, "run");
  assert.deepEqual(back.absent, map.absent);
  assert.deepEqual(back.scales(), [1, 2, 4]);
  for (const color of [
    (c, k) => 1 + Math.round(-c.outgoing[k]),
    (c, k) => 1 + Math.round(-c.incoming[k]),
    (c, k) => 3 + Math.round(-c.loss[k]),
    (c, k, scale) => scale, // the quality
  ]) {
    const [a, b] = [map, back].map((m) => m.render(color));
    assert.deepEqual(b.bounds, a.bounds);
    assert.deepEqual(b.pixels, a.pixels);
  }
  assert.equal(back.plan(shape).length, 0);
  assert.ok(back.plan(shape, true).length); // incomplete cells can still be repeated
});
