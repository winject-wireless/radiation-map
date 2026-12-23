import test from "node:test";
import assert from "node:assert/strict";
import { NUMBERS, beamMesh, direction, placed, rise, signalRange, stem, toScreen } from "../src/beams.mjs";
import { beamLoss, deg, fspl } from "../src/rf.mjs";

const near = (a, b, limit = 1e-9) => assert.ok(Math.abs(a - b) <= limit, `${a} is not ${b}`);

test("directions follow azimuth and tilt", () => {
  const is = (d, e) => d.forEach((x, i) => near(x, e[i]));
  is(direction(0, 0, { azimuth: 0, tilt: 0 }), [0, 1, 0]);
  is(direction(0, 0, { azimuth: 90, tilt: 0 }), [1, 0, 0]);
  is(direction(90, 0, { azimuth: 0, tilt: 0 }), [1, 0, 0]);
  is(direction(0, 0, { azimuth: 45, tilt: 90 }), [0, 0, 1]);
  is(direction(0, 30, { azimuth: 0, tilt: 60 }), [0, 0, 1]);
});

test("the drawn pattern is the pattern of the links", () => {
  const a = { lat: 0, lon: 0, antenna: "directional" };
  for (const [beamH, beamV, azimuth, tilt] of [
    [30, 30, 0, 0],
    [10, 60, 200, -12],
    [0, 20, 45, 30],
    [60, 0, 300, 5],
    [1, 1, 123, 45],
    [360, 180, 10, 0],
  ]) {
    const s = { ...a, beamH, beamV, azimuth, tilt },
      { vertices } = beamMesh(s, s);
    for (let i = 0; i < vertices.length; i += 7 * NUMBERS) {
      const [e, n, u] = vertices.subarray(i, i + 3),
        r = Math.hypot(e, n, u),
        loss = vertices[i + 6];
      near(r, 10 ** (-loss / 20), 1e-5);
      // Close to straight up or down the bearing has no meaning in single precision.
      if (Math.hypot(e, n) < 0.01 * r) continue;
      // From the equator, a place 90 degrees away has exactly this bearing.
      const az = Math.atan2(e, n),
        b = { lat: deg(Math.asin(Math.cos(az))), lon: Math.sin(az) < 0 ? -90 : 90 };
      near(beamLoss(s, b, deg(Math.asin(u / r))), loss, 0.02);
    }
  }
});

test("a mesh has finite values and valid corners, also for extreme beams", () => {
  for (const beamH of [0, 0.1, 30, 360])
    for (const beamV of [0, 0.1, 30, 180]) {
      const { vertices, triangles } = beamMesh({ beamH, beamV }, { azimuth: 10, tilt: 90 });
      assert.ok(vertices.every(Number.isFinite));
      assert.ok(Math.max(...triangles) === vertices.length / NUMBERS - 1);
    }
});

test("placing moves, scales and points north up the map", () => {
  const one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    m = placed(one, [0.5, 0.25, 0.125], 2);
  [2, 0, 0, 0, 0, -2, 0, 0, 0, 0, 2, 0, 0.5, 0.25, 0.125, 1].forEach((x, i) => near(m[i], x));
});

test("the edge of a beam has the chosen signal in free space", () => {
  const range = signalRange(31, -30, 915e6);
  near(range, 29.25, 0.05);
  near(31 - fspl(range, 915e6), -30);
  near(signalRange(31, -50, 915e6) / range, 10);
  // 10 dB off the peak, the surface is where the weaker signal has the same level.
  near(31 - 10 - fspl(range * 10 ** (-10 / 20), 915e6), -30);
});

test("a place on the screen counts from the top left", () => {
  const one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  assert.deepEqual(toScreen(one, [0, 0, 0], 200, 100), [100, 50]);
  assert.deepEqual(toScreen(one, [1, 1, 0], 200, 100), [200, 0]);
  assert.equal(toScreen(one.with(15, -1), [0, 0, 0], 200, 100), null);
});

test("a raised point leaves the middle of a view from above, and its line leads back", () => {
  // Camera at height 1 looking down: the depth is 1 - z.
  const above = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0, 0, 0, 1],
    way = (x, y, z) => rise(above, [x, y, 0], [x, y, z], 200, 200);
  way(0.1, 0, 0.75).forEach((v, i) => near(v, [30, 0][i]));
  way(0, 0, 0.75).forEach((v) => near(v, 0));
  // At the camera and above it the point stays where it is at 4/5 of the height.
  for (const z of [0.8, 1, 3]) way(0.1, 0, z).forEach((v, i) => near(v, [40, 0][i]));
  for (const [x, y] of [[30, -40], [-30, -40], [30, 40], [0, -50]]) {
    const { length, turn } = stem([x, y], 0),
      a = (turn * Math.PI) / 180;
    near(length, 50);
    near(x - length * Math.sin(a), 0); // clockwise from down is to the left
    near(y + length * Math.cos(a), 0);
  }
  near(stem([0, -10], 60).length, 20);
});
