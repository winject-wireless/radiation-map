import test from "node:test";
import assert from "node:assert/strict";
import {
  RAY,
  foliageLoss,
  knifeLoss,
  lowAntennaLoss,
  obstruction,
  reduceProfiles,
  refractivity,
  scatterLoss,
  treeReach,
} from "../src/diffraction.mjs";

const C = 299792458,
  AE = (6371008.8 * 4) / 3,
  near = (x, y, limit) => assert.ok(Math.abs(x - y) <= limit, x + " is not " + y);
// Loss over a path of n segments. ground and trees (height above ground) take t from 0 to 1.
function loss({ d, n = 1000, ground = () => 0, trees = () => 0, a, b, hz = 915e6, air }) {
  const samples = new Float32Array(2 * (n - 1));
  for (let j = 1; j < n; j++) {
    const h = ground(j / n);
    samples.set([h, h + trees(j / n)], 2 * (j - 1));
  }
  const ray = new Float64Array(RAY),
    [zA, zB] = [ground(0) + a, ground(1) + b];
  ray.set([0, n, d, d / (2 * AE), zA, zB, ground(0), ground(1), treeReach(hz), treeReach(hz)]);
  return obstruction(reduceProfiles(samples, ray), 0, { d, zA, zB, ae: AE, air }, hz);
}
test("Knife edge has its known values", () => {
  near(knifeLoss(0), 6.02, 0.02);
  near(knifeLoss(1), 13.9, 0.15);
  near(knifeLoss(2.4), 20.5, 0.2);
  assert.equal(knifeLoss(-0.78), 0);
});
test("A single edge gives the Bullington loss of P.526", () => {
  // 60 m above the line in the middle of 4 km, antennas 100 m above ground.
  const d = 4000,
    w = C / 915e6,
    v = (60 + d / 4 * (d / (2 * AE))) * Math.sqrt((2 * d) / (w * 2000 * 2000)),
    edge = knifeLoss(v),
    found = loss({ d, a: 100, b: 100, ground: (t) => (t === 0.5 ? 160 : 0) });
  near(found.solid, edge + (1 - Math.exp(-edge / 6)) * 10.08, 0.01);
});
test("Low antennas over flat ground lose what the reflected ray takes away", () => {
  // Plane earth: 40 log d - 20 log(h1 h2), against free space.
  for (const [d, h] of [
    [2000, 2],
    [3000, 3],
    [1500, 1.5],
  ]) {
    const plane = 40 * Math.log10(d) - 40 * Math.log10(h),
      free = 20 * Math.log10((4 * Math.PI * d * 915e6) / C);
    near(loss({ d, a: h, b: h }).solid, plane - free, 3);
  }
  assert.equal(loss({ d: 2000, a: 80, b: 80 }).solid, 0);
});
test("More obstacles and more height never give less loss", () => {
  const ridge = (at) => (t) => (Math.abs(t - at) < 0.002 ? 50 : 0),
    path = { d: 5000, a: 10, b: 10 },
    one = loss({ ...path, ground: ridge(0.3) }).solid,
    two = loss({ ...path, ground: (t) => Math.max(ridge(0.3)(t), ridge(0.7)(t)) }).solid;
  assert.ok(two > one + 1, two + " after " + one);
  let last = -1;
  for (let h = 0; h <= 60; h += 2) {
    const { solid } = loss({ ...path, ground: (t) => (t === 0.5 ? h : 0) });
    assert.ok(solid >= last - 0.6, h + " m");
    last = solid;
  }
});
test("Trees lie between no trees and solid trees, by their depth", () => {
  near(foliageLoss(14, 1e9), 6.3, 0.05);
  near(foliageLoss(100, 1e9), 19.95, 0.05);
  const path = { d: 4000, a: 20, b: 20 },
    wood = (metres, height = 40) => (t) =>
      Math.abs(t - 0.5) * 4000 <= metres / 2 ? height : 0,
    solid = (metres) => loss({ ...path, ground: wood(metres) }).solid,
    open = loss(path).solid;
  let last = 0;
  for (const metres of [4, 12, 40, 100, 400, 1500]) {
    const found = loss({ ...path, trees: wood(metres) });
    near(found.solid, open, 1e-9);
    near(found.depth, metres, 9);
    assert.ok(found.trees > last && found.solid + found.trees <= solid(metres) + 1e-6);
    last = found.trees;
  }
  // A line of trees takes a few dB, a deep wood is as good as solid.
  assert.ok(loss({ ...path, trees: wood(12) }).trees < 7);
  near(loss({ ...path, trees: wood(1500) }).trees + open, solid(1500), 0.5);
  // Trees well below the ray do not matter.
  assert.deepEqual(loss({ ...path, trees: wood(400, 4) }).trees, 0);
});
test("Trees on a hill count where the ray passes over it", () => {
  const hill = (t) => 60 * Math.max(0, 1 - Math.abs(t - 0.5) * 10),
    path = { d: 4000, a: 5, b: 5, ground: hill };
  const { trees, depth } = loss({
    ...path,
    trees: (t) => (Math.abs(t - 0.5) < 0.01 ? 15 : 0),
  });
  // Going over them costs 2.1 dB, through them more. So they add nearly those 2.1 dB.
  near(depth, 80, 9);
  assert.ok(trees > 1.9 && trees < 2.13);
  // Inside the hill there are no trees to pass, only those above its ridge line.
  assert.equal(loss({ ...path, trees: (t) => (Math.abs(t - 0.5) > 0.49 ? 1 : 0) }).trees, 0);
});
test("The loss is the same in both directions", () => {
  const ground = (t) => 30 * Math.sin(9 * t) + 20 * t,
    trees = (t) => (Math.sin(60 * t) > 0 ? 12 : 0),
    out = loss({ d: 7000, a: 8, b: 25, ground, trees }),
    back = loss({
      d: 7000,
      a: 25,
      b: 8,
      ground: (t) => ground(1 - t),
      trees: (t) => trees(1 - t),
    });
  near(out.solid, back.solid, 1e-3);
  near(out.trees, back.trees, 0.05);
});
test("Scatter has the value of the P.1812 validation data", () => {
  // Path b2iseac of https://github.com/eeveetza/Py1812, 1% of the time. The time term is not
  // part of scatterLoss().
  const f = 0.0953,
    free = 92.45 + 20 * Math.log10(f * 235.1),
    time = 10.125 * Math.log10(50) ** 0.7;
  near(free + scatterLoss(7.673515171e-3, f * 1e9, 326.079979) - time, 148.4453017, 1e-4);
});
test("Refractivity follows the reference atmospheres by latitude", () => {
  assert.equal(refractivity(0), 374);
  assert.equal(refractivity(-9), 374);
  near(refractivity(25), 352.5, 1e-9);
  assert.equal(refractivity(-35), 331);
  assert.equal(refractivity(80), 320);
});
test("Scatter carries the signal far beyond the horizon only", () => {
  const sea = (d, air = 374) => loss({ d, a: 400, b: 10, air });
  // Within the horizon there is none.
  assert.deepEqual(sea(60e3), { ...sea(60e3, 0), scattered: false });
  // The angle between the horizon rays: path length less both horizons, over the radius.
  const d = 200e3,
    angle = (d - Math.sqrt(2 * AE * 400) - Math.sqrt(2 * AE * 10)) / AE,
    far = sea(d);
  assert.equal(far.scattered, true);
  // Little is lost at these antenna heights.
  const low = far.solid - scatterLoss(angle, 915e6, 374);
  assert.ok(low > 0 && low < 4, low + " dB");
  assert.equal(far.bent, sea(d, 0).solid);
  assert.ok(sea(d, 0).solid > far.solid + 40);
  // A steep hill nearby leaves no way for scatter.
  const hill = { d: 5000, a: 5, b: 5, ground: (t) => (Math.abs(t - 0.5) < 0.05 ? 200 : 0) };
  near(loss({ ...hill, air: 374 }).solid, loss(hill).solid, 0.01);
  assert.equal(loss({ ...hill, air: 374 }).scattered, false);
});
test("An island does not make the signal behind it stronger than over open sea", () => {
  // 195 km from a hill, with and without a ridge of 800 m. Diffraction alone has the ridge ahead.
  const path = { d: 195e3, a: 400, b: 10 },
    ridge = (t) => 800 * Math.max(0, 1 - Math.abs(t - 0.88) / 0.02);
  assert.ok(loss({ ...path, ground: ridge }).solid < loss(path).solid - 20);
  assert.ok(loss({ ...path, ground: ridge, air: 374 }).solid > loss({ ...path, air: 374 }).solid);
});
test("Low antennas lose scatter near the horizon, high ones do not", () => {
  const lost = (angle, h) => lowAntennaLoss(angle, 500, [h, h], 915e6, 374);
  assert.ok(lost(0.01, 400) < 0.5);
  assert.ok(lost(0.01, 10) < 5);
  assert.ok(lost(0.01, 2) > lost(0.01, 10) + 5);
  assert.ok(lost(1e-4, 2) > 60);
});
test("The signal does not get stronger across the horizon", () => {
  for (const hz of [20e6, 145e6, 433e6, 915e6, 5.8e9])
    for (const [a, b] of [
      [1, 1],
      [2, 2],
      [10, 10],
      [400, 2],
    ]) {
      let last = 0;
      for (let d = 2000; d < 300e3; d *= 1.03) {
        const total = loss({ d, n: 300, a, b, hz, air: 374 }).solid + 20 * Math.log10(d);
        assert.ok(total > last - 0.2, [hz, a, b, d].join(" "));
        last = total;
      }
    }
});
test("A small bump on a short path does not bring scatter", () => {
  for (const hz of [145e6, 915e6])
    for (const d of [4000, 8000, 11000]) {
      const path = { d, a: 2, b: 2, hz, ground: (t) => (Math.abs(t - 0.5) * d < 10 ? 3 : 0) },
        found = loss({ ...path, air: 374 });
      assert.equal(found.scattered, false);
      near(found.solid, loss(path).solid, 0.1);
    }
});
