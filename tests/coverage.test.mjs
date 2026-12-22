import test from "node:test";
import assert from "node:assert/strict";
import { calculate } from "../src/coverage.mjs";
import { link, profilePoints } from "../src/rf.mjs";
const a = {
  lat: 0,
  lon: 0,
  agl: 12,
  eirp: 34,
  freq: 915,
  sensitivity: -120,
};
const b = { ...a, agl: 30, eirp: 22, freq: 2450, sensitivity: -90 };
const sample = (p) => (Math.abs(p.lon - 0.002) < 0.0005 ? 90 : 10);
// Ground lookup by Web Mercator position, as the engine expects.
const at = (fn) => (u, v) =>
  fn({
    lon: u * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI,
  });
const config = {
  a,
  b,
  bounds: { w: -0.01, east: 0.01, s: -0.01, n: 0.01 },
  radius: 1100,
  num: 10,
  opts: { model: "terrain", k: 4 / 3 },
  step: 20,
};
for (const metric of ["in", "out", "min", "loss"])
  test(
    "Coverage matches point model including diffraction and EIRP · " + metric,
    async () => {
      const p = { ...b, lat: 0.001, lon: 0.007 };
      const path = profilePoints(a, p, 20).map((q) => ({ ...q, h: sample(q) }));
      const { ab, ba } = link(path, a, p, config.opts);
      const expected = {
        in: ba.rx,
        out: ab.rx,
        min: Math.min(ab.margin, ba.margin),
        loss: ab.loss,
      };
      assert.ok(ab.diff > 0);
      const result = await calculate(
        { ...config, metric },
        at(sample),
        async () => {
          throw Error("device lost");
        },
        () => {},
      );
      assert.equal(result.engine, "CPU");
      assert.ok(Math.abs(result.values[48] - expected[metric]) < 0.0001);
    },
  );
test("Missing terrain remains transparent", async () => {
  const r = await calculate(
    config,
    at((p) => (p.lon > 0.001 ? NaN : 10)),
    null,
    () => {},
  );
  assert.ok(r.invalid > 0 && Number.isNaN(r.values[48]));
});

import { buildingTile, obstructionSampler } from "../src/obstacles.mjs";
import { mercator } from "../src/terrain.mjs";
import { beamLoss } from "../src/rf.mjs";

// Longitude 0 to 0.01 at the equator lies in zoom 14 tiles 8192/8191 and 8192/8192.
const n = 2 ** 14,
  unit = (lon) => ((lon * n) / 360) * 4096;
const block = buildingTile([
  {
    height: 60,
    rings: [
      [unit(0.002), 0, unit(0.004), 0, unit(0.004), 4096, unit(0.002), 4096],
    ],
  },
]);
const layers = {
  buildings: new Map([
    ["8192/8191", block],
    ["8192/8192", block],
  ]),
  trees: new Map(),
  canopy: {
    west: 0,
    east: 0.01,
    north: 0.01,
    south: -0.01,
    width: 1,
    height: 1,
    data: [35],
  },
};
const surface = (p, l = layers) => {
  const { u, v } = mercator(p);
  return obstructionSampler(l)(u, v);
};
test("Overlapping obstacles take the taller surface, not the sum", () => {
  assert.equal(surface({ lat: 0, lon: 0.003 }), 60);
  assert.equal(surface({ lat: 0, lon: 0.006 }), -35);
  assert.equal(surface({ lat: 0, lon: -0.01 }), 0);
});
test("AMSL, beam and surface heights agree between coverage and selected link", async () => {
  const origin = {
    ...a,
    reference: "AMSL",
    agl: 25,
    beam: 60,
    azimuth: 70,
    tilt: 0,
  };
  const target = { ...b, reference: "AMSL", agl: 35, lat: 0.001, lon: 0.007 };
  const path = profilePoints(origin, target, 20).map((p) => ({
    ...p,
    h: 10,
    obstacle: surface(p),
  }));
  const result = link(path, origin, target);
  assert.equal(result.g.zA, 25);
  assert.equal(result.g.zB, 35);
  assert.ok(result.ab.blocked && result.ab.diff > 0 && result.ab.pattern > 0);
  const grid = await calculate(
    { ...config, a: origin, b: target, layers, metric: "min" },
    () => 10,
    null,
    () => {},
  );
  assert.ok(Math.abs(grid.outgoing[48] - result.ab.rx) < 0.0001);
  assert.ok(Math.abs(grid.incoming[48] - result.ba.rx) < 0.0001);
  assert.equal(link(path, origin, { ...target, agl: 5 }), null);
});
test("Half-power beam angle and omnidirectional default", () => {
  assert.equal(beamLoss(a, b, 0), 0);
  assert.ok(
    Math.abs(
      beamLoss(
        { ...a, beam: 60, azimuth: 60, tilt: 0 },
        { lat: 0, lon: 1 },
        0,
      ) - 3,
    ) < 1e-8,
  );
});
