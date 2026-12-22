import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { longleyRice } from "../src/itm.mjs";
import { R, link, profilePoints } from "../src/rf.mjs";

const AE = (R * 4) / 3,
  near = (x, y, limit) => assert.ok(Math.abs(x - y) <= limit, x + " is not " + y),
  reference = JSON.parse(readFileSync(new URL("./itm-reference.json", import.meta.url)));

test("Longley-Rice agrees with the official NTIA code", () => {
  for (const c of reference) {
    const heights = Array.from(
        { length: c.n + 1 },
        (_, i) =>
          c.base +
          c.height * Math.sin((3 * c.waves * i) / c.n) ** 2 +
          c.height * 0.1 * Math.sin(0.7 * i),
      ),
      ae = 1 / (157e-9 * (1 - 0.04665 * Math.exp(c.ns / 179.3))),
      found = longleyRice(heights, c.spacing, c.h, c.mhz * 1e6, ae, c);
    near(found.loss, c.loss, 1e-5);
    assert.equal(found.mode, c.mode);
    assert.equal(found.unusual, c.unusual);
  }
  // The cases reach every part of the model.
  for (const mode of ["sight", "diffraction", "scatter"])
    assert.ok(reference.some((c) => c.mode === mode), mode);
  assert.ok(reference.some((c) => c.unusual) && reference.some((c) => !c.unusual));
});
test("Longley-Rice gives no result outside its limits", () => {
  const flat = Array(101).fill(0),
    loss = ({ spacing = 50, h = [5, 5], hz = 915e6, ae = AE }) =>
      longleyRice(flat, spacing, h, hz, ae);
  assert.ok(loss({}).loss > 0);
  assert.equal(loss({ spacing: 9 }), null);
  assert.equal(loss({ h: [0.4, 5] }), null);
  assert.equal(loss({ h: [5, 3001] }), null);
  assert.equal(loss({ hz: 19e6 }), null);
  assert.equal(loss({ ae: R }), null);
  assert.equal(loss({ ae: 4 * R }), null);
});

const a = { lat: 9.65, lon: 123.85, agl: 5, txPower: 20, gain: 13, lnaGain: 0, freq: 915, sensitivity: -75 },
  b = { ...a, lon: 124.2, txPower: 18, sensitivity: -130 },
  path = (from, to, height, extra = {}) => {
    const points = profilePoints(from, to, 30),
      d = points.at(-1).d;
    return points.map((p) => ({
      ...p,
      h: height * Math.max(0, 1 - Math.abs(p.d / d - 0.5) * 5),
      ...(Math.abs(p.d / d - 0.5) < 0.02 && extra),
    }));
  };
test("A link over a mountain has a second estimate in both directions", () => {
  const { ab, ba } = link(path(a, b, 800), a, b);
  for (const q of [ab, ba]) {
    // It takes the place of the diffraction loss and nothing else.
    near(q.rx - q.itm.rx, q.itm.diff - q.diff, 1e-9);
    near(q.margin - q.itm.margin, q.itm.diff - q.diff, 1e-9);
    near(q.itm.loss, q.free + q.itm.diff + q.trees, 1e-9);
  }
  near(ab.itm.loss, ba.itm.loss, 1e-9);
  near(ab.itm.rx - ba.itm.rx, 2, 1e-9);
});
test("Only paths blocked by ground or roofs have a second estimate", () => {
  const high = { ...a, agl: 100 },
    itm = (profile, options, from = high, to = { ...b, agl: 100 }) =>
      link(profile, from, to, options).ab.itm;
  assert.equal(itm(path(a, b, 10)), undefined);
  assert.equal(itm(path(a, b, 800), { model: "free" }), undefined);
  // Negative obstacles are trees, which let part of the signal through.
  assert.equal(itm(path(a, b, 10, { obstacle: -200, roof: 0 })), undefined);
  assert.ok(itm(path(a, b, 10, { obstacle: 200, roof: 200 })).loss > 0);
  // Blocked, but too short for the model.
  const close = { ...b, lon: 123.857 };
  assert.equal(itm(path(a, close, 100), {}, a, close), null);
});
