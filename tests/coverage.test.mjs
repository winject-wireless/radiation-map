import test from "node:test";
import assert from "node:assert/strict";
import { calculate, pathTracer } from "../src/coverage.mjs";
import { TRACE, finished } from "../src/coverage-gpu.mjs";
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
  const result = await run({}, at(sample), {
    samples: 2 ** 20,
    run: async () => {
      throw Error("device lost");
    },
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
test("Coverage matches point model beyond the horizon, where scatter carries the signal", async () => {
  const from = { ...a, lat: 20 },
    p = { ...b, lat: 21, lon: 0.9 };
  const { ab, ba } = link(
    profilePoints(from, p, 200).map((q) => ({ ...q, h: 0 })),
    from,
    p,
    config.opts,
  );
  assert.ok(ab.scattered && ba.scattered);
  const positions = Float64Array.from(place(p)),
    result = await run({ a: from, positions, step: 200 }, () => 0);
  assert.ok(Math.abs(result.outgoing[0] - ab.rx) < 0.001);
  assert.ok(Math.abs(result.incoming[0] - ba.rx) < 0.001);
});
// A GPU that calculates like the CPU, with its results changed by change(array).
const fakeGpu = (ground, change = (r) => r) => {
  const trace = pathTracer(a, ground, null);
  return {
    samples: 2 ** 20,
    run: async (paths) => change(Float32Array.from(trace(Float64Array.from(paths)))),
  };
};
test("GPU results are used only when they agree with the CPU", async () => {
  const cpu = await run({}, at(sample));
  for (const [change, engine] of [
    [(r) => r, "WebGPU"],
    [(r) => r.map((x) => x * 0.5), "CPU"],
    [(r) => new Float32Array(r.length), "CPU"],
  ]) {
    const gpu = fakeGpu(at(sample), change),
      result = await run({}, at(sample), gpu);
    assert.equal(result.engine, engine);
    assert.equal(!!gpu.failed, engine === "CPU");
    result.outgoing.forEach((x, i) => assert.ok(Math.abs(x - cpu.outgoing[i]) < 0.01));
  }
});
test("A GPU lost during a run leaves the rest to the CPU, in order", async () => {
  const positions = new Float64Array(2 * 3000);
  for (let i = 0; i < 3000; i++)
    positions.set(place({ lat: 0.001, lon: 0.001 + i * 2e-6 }), 2 * i);
  const gpu = fakeGpu(at(sample)),
    works = gpu.run,
    engines = [],
    got = [],
    expected = [];
  gpu.samples = 5000;
  let calls = 0;
  gpu.run = async (paths) => {
    if (++calls === 4) throw Error("device lost");
    return works(paths);
  };
  await calculate({ ...config, positions }, at(sample), null, (_, r) => expected.push(...r.loss));
  await calculate({ ...config, positions }, at(sample), gpu, (start, r, engine) => {
    assert.equal(start, got.length);
    got.push(...r.loss);
    engines.push(engine);
  });
  assert.equal(got.length, 3000);
  got.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 0.01));
  assert.deepEqual([...new Set(engines)], ["WebGPU", "CPU"]);
});
test("A path the GPU did not finish is not taken for a result", () => {
  const result = new Float32Array(3 * TRACE);
  for (const [i, mark] of [1, 2, 1].entries()) result[(i + 1) * TRACE - 1] = mark;
  assert.deepEqual(
    [0, 1, 2].map((i) => finished(result.slice())[(i + 1) * TRACE - 1]),
    [0, 1, 0],
  );
  result[3 * TRACE - 1] = 0;
  assert.throws(() => finished(result), /stopped early/);
});
test("Wrong results after a good first batch are found too", async () => {
  const positions = new Float64Array(2 * 3000);
  for (let i = 0; i < 3000; i++)
    positions.set(place({ lat: 0.001, lon: 0.001 + i * 2e-6 }), 2 * i);
  const gpu = fakeGpu(at(sample)),
    works = gpu.run,
    got = [],
    expected = [];
  gpu.samples = 5000;
  let calls = 0;
  gpu.run = async (paths) => {
    const result = await works(paths);
    return ++calls === 4 ? result.fill(0) : result;
  };
  await calculate({ ...config, positions }, at(sample), null, (_, r) => expected.push(...r.loss));
  await calculate({ ...config, positions }, at(sample), gpu, (_, r) => got.push(...r.loss));
  assert.ok(gpu.failed && calls >= 4);
  got.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 0.01));
});
test("Scatter does not hide GPU errors behind the horizon", async () => {
  // Smooth surface 30 m too low.
  const gpu = fakeGpu(() => 0, (r) => r.map((x, i) => ([3, 4].includes(i % TRACE) ? x - 30 : x))),
    positions = Float64Array.from(place({ lat: 0.001, lon: 1.35 })),
    result = await run({ positions, step: 200 }, () => 0, gpu);
  assert.equal(result.engine, "CPU");
});
test("Missing terrain, blocked antennas and missing obstacles are told apart", async () => {
  const missing = await run({}, at((p) => (p.lon > 0.005 ? NaN : 10)));
  assert.deepEqual([...missing.state], [VALID, MISSING]);
  assert.ok(Number.isNaN(missing.outgoing[1]));
  const low = { ...b, reference: "AMSL", agl: 20 };
  const blocked = await run({ b: low }, at((p) => (p.lon > 0.005 ? 50 : 10)));
  assert.deepEqual([...blocked.state], [VALID, BLOCKED]);
  // Cells of a 1 m grid next to the origin have no link. They are not tried again.
  const here = mercator(a),
    close = await run({ positions: Float64Array.of(here.u + 1e-8, here.v) }, at(() => 10));
  assert.deepEqual([...close.state], [BLOCKED]);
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
test("A following antenna stays aimed at its station across the grid", async () => {
  const beams = { beamH: 20, beamV: 8, azimuth: 200, tilt: 40 },
    // Antennas of the stations followed by each end, above 10 m of flat ground.
    candidate = { lat: 0.001, lon: 0.007, z: 40 },
    origin = { lat: a.lat, lon: a.lon, z: 22 },
    third = { lat: 0.01, lon: 0.007, z: 400 };
  for (const [trackA, trackB] of [
    [{ both: true, at: candidate }, { both: true, at: origin }],
    [{ both: false, at: candidate }, null],
    [{ both: true, at: third }, null],
    [null, null],
  ]) {
    const from = { ...a, ...beams, track: trackA },
      radio = { ...b, ...beams, track: trackB },
      grid = await run({ a: from, b: { ...radio, lat: 5, lon: 5 } }, () => 10),
      // The first cell is off the direction to the candidate, the second at its place.
      cells = [{ lat: -0.003, lon: 0.004 }, candidate].map(({ lat, lon }) => {
        const p = { ...radio, lat, lon },
          path = profilePoints(from, p, 20).map((q) => ({ ...q, h: 10 }));
        return link(path, from, p);
      });
    cells.forEach(({ ab, ba }, i) => {
      assert.ok(Math.abs(grid.outgoing[i] - ab.rx) < 0.0001);
      assert.ok(Math.abs(grid.incoming[i] - ba.rx) < 0.0001);
    });
    if (trackB) {
      assert.ok(cells[1].ab.pattern < 1e-6);
      assert.ok(cells[0].ab.pattern > 20);
    }
  }
});
