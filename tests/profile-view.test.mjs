import test from "node:test";
import assert from "node:assert/strict";
import { FULL, fraction, isFull, pan, pinch, zoom } from "../src/profile-view.mjs";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("zooming keeps the place under the cursor", () => {
  const v = zoom(FULL, 4, 0.3, 0.01);
  near(v.to - v.from, 0.25);
  near(fraction(v, 0.3), 0.3);
  near(fraction(zoom(v, 2, 0.8, 0.01), 0.8), fraction(v, 0.8));
});

test("a view stays inside the link and between its limits", () => {
  assert.ok(isFull(zoom(FULL, 0.5, 0.5, 0.01)));
  const v = zoom(FULL, 1000, 0.5, 0.1);
  near(v.to - v.from, 0.1);
  assert.equal(pan(v, 100).from, 0);
  near(pan(v, -100).to, 1);
  assert.ok(isFull(pan(FULL, 0.4)));
});

test("panning moves the content with the hand", () => {
  const v = pan({ from: 0.4, to: 0.6 }, 0.5);
  near(v.from, 0.3);
  near(v.to, 0.5);
});

test("a pinch keeps the places under both fingers", () => {
  const v = { from: 0.2, to: 0.8 },
    w = pinch(v, [0.4, 0.6], [0.3, 0.8], 0.01);
  near(fraction(w, 0.3), fraction(v, 0.4));
  near(fraction(w, 0.8), fraction(v, 0.6));
});
