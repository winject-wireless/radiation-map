import test from "node:test";
import assert from "node:assert/strict";
import { calculate } from "../src/coverage.mjs";
import {
  BLOCKED,
  INCOMPLETE,
  MISSING,
  VALID,
} from "../src/coverage-map.mjs";
import { link, profilePoints } from "../src/rf.mjs";
const a = {
  lat: 0,
  lon: 0,
  agl: 12,
  txPower: 30,
  gain: 4,
  lnaGain: 12,
  freq: 915,
  sensitivity: -120,
};
const b = { ...a, agl: 30, txPower: 17, gain: 5, lnaGain: 0, freq: 2450, sensitivity: -90 };
const sample = (p) => (Math.abs(p.lon - 0.002) < 0.0005 ? 90 : 10);
// Ground lookup by Web Mercator position, as the engine expects.
const at = (fn) => (u, v) =>
  fn({
    lon: u * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI,
  });
const place = (p) => {
  const { u, v } = mercator(p);
  return [u, v];
};
const config = {
  a,
  b,
  positions: Float64Array.from([
    ...place({ lat: -0.003, lon: 0.004 }),
    ...place({ lat: 0.001, lon: 0.007 }),
  ]),
  opts: { model: "terrain", k: 4 / 3 },
  step: 20,
};
// Runs the engine and returns its single batch.
async function run(changes, ground, gpu = null) {
  const batches = [];
  await calculate({ ...config, ...changes }, ground, gpu, (start, r, engine) =>
    batches.push({ start, engine, ...r }),
  );
  assert.equal(batches.length, 1);
  return batches[0];
}
test("Coverage matches point model including diffraction and EIRP", async () => {
  const p = { ...b, lat: 0.001, lon: 0.007 };
  const path = profilePoints(a, p, 20).map((q) => ({ ...q, h: sample(q) }));
  const { ab, ba } = link(path, a, p, config.opts);
  assert.ok(ab.diff > 0);
  const result = await run({}, at(sample), async () => {
    throw Error("device lost");
  });
  assert.equal(result.engine, "CPU");
  assert.deepEqual([...result.state], [VALID, VALID]);
  for (const [name, expected] of [
    ["outgoing", ab.rx],
    ["incoming", ba.rx],
    ["loss", ab.loss],
  ])
    assert.ok(Math.abs(result[name][1] - expected) < 0.0001, name);
});
test("Missing terrain, blocked antennas and missing obstacles are told apart", async () => {
  const missing = await run({}, at((p) => (p.lon > 0.005 ? NaN : 10)));
  assert.deepEqual([...missing.state], [VALID, MISSING]);
  assert.ok(Number.isNaN(missing.outgoing[1]));
  const low = { ...b, reference: "AMSL", agl: 20 };
  const blocked = await run({ b: low }, at((p) => (p.lon > 0.005 ? 50 : 10)));
  assert.deepEqual([...blocked.state], [VALID, BLOCKED]);
  // The path to the first cell stays south of the equator, the other one north of it.
  const buildings = new Map(),
    absent = { buildings: new Set(["8192/8191"]) };
  const partial = await run({ layers: { buildings, absent } }, () => 10);
  assert.deepEqual([...partial.state], [VALID, INCOMPLETE]);
});
test("Long runs arrive in consecutive batches", async () => {
  const positions = new Float64Array(2 * 5000);
  for (let i = 0; i < 5000; i++)
    positions.set(place({ lat: 0.001, lon: 0.001 + i * 1e-6 }), 2 * i);
  let next = 0;
  await calculate({ ...config, positions }, () => 10, null, (start, r) => {
    assert.equal(start, next);
    next += r.state.length;
  });
  assert.equal(next, 5000);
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
    beamH: 60,
    beamV: 30,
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
  const grid = await run({ a: origin, b: target, layers }, () => 10);
  assert.ok(Math.abs(grid.outgoing[1] - result.ab.rx) < 0.0001);
  assert.ok(Math.abs(grid.incoming[1] - result.ba.rx) < 0.0001);
  assert.equal(link(path, origin, { ...target, agl: 5 }), null);
});
test("Half-power beam angle and omnidirectional default", () => {
  assert.equal(beamLoss(a, b, 0), 0);
  assert.ok(
    Math.abs(
      beamLoss(
        { ...a, beamH: 60, beamV: 20, azimuth: 60, tilt: 0 },
        { lat: 0, lon: 1 },
        0,
      ) - 3,
    ) < 1e-8,
  );
});
test("Coverage turns a following antenna like the selected link", async () => {
  const beams = { beamH: 20, beamV: 8, azimuth: 200, tilt: 40 },
    peer = { both: true, at: null },
    third = { both: true, at: { lat: 0.01, lon: 0.007, z: 400 } },
    flat = () => 10;
  for (const [trackA, trackB] of [
    [peer, peer],
    [third, peer],
    [peer, third],
    [{ ...third, both: false }, { ...peer, both: false }],
    [null, null],
  ]) {
    const origin = { ...a, ...beams, track: trackA },
      target = { ...b, ...beams, track: trackB, lat: 0.001, lon: 0.007 },
      path = profilePoints(origin, target, 20).map((p) => ({ ...p, h: 10 })),
      { ab, ba } = link(path, origin, target),
      grid = await run({ a: origin, b: { ...target, lat: 5, lon: 5 } }, flat);
    assert.equal(ab.pattern < 1e-9, trackA === peer && trackB === peer);
    assert.ok(Math.abs(grid.outgoing[1] - ab.rx) < 0.0001);
    assert.ok(Math.abs(grid.incoming[1] - ba.rx) < 0.0001);
  }
});
