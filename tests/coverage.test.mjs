import test from "node:test";
import assert from "node:assert/strict";
import { calculate } from "../src/coverage.mjs";
import { link, profilePoints, alignCandidate } from "../src/rf.mjs";
const a = {
  lat: 0,
  lon: 0,
  agl: 12,
  power: 30,
  freq: 915,
  sensitivity: -120,
  cable: 1,
  gain: 5,
  pattern: "beam",
  yaw: 20,
  pitch: 4,
  beamwidth: 45,
};
const b = { ...a, agl: 30, power: 18, freq: 2450, sensitivity: -90 };
const sample = (p) => (Math.abs(p.lon - 0.002) < 0.0005 ? 90 : 10);
const config = {
  a,
  b,
  bounds: { w: -0.01, east: 0.01, s: -0.01, n: 0.01 },
  radius: 1100,
  num: 10,
  opts: { model: "terrain", k: 4 / 3 },
  tracking: true,
  step: 20,
};
for (const metric of ["in", "out", "min", "loss"])
  test(
    "Coverage matches point model including diffraction and tracking · " +
      metric,
    async () => {
      const p = { ...b, lat: 0.001, lon: 0.007 };
      const path = profilePoints(a, p, 20).map((q) => ({ ...q, h: sample(q) }));
      const { ab, ba } = link(
        path,
        a,
        alignCandidate(p, a, sample(p), sample(a)),
        config.opts,
      );
      const expected = {
        in: ba.rx,
        out: ab.rx,
        min: Math.min(ab.margin, ba.margin),
        loss: ab.loss,
      };
      assert.ok(ab.diff > 0);
      const result = await calculate(
        { ...config, metric },
        sample,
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
    (p) => (p.lon > 0.001 ? NaN : 10),
    null,
    () => {},
  );
  assert.ok(r.invalid > 0 && Number.isNaN(r.values[48]));
});
