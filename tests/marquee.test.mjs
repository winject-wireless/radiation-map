import test from "node:test";
import assert from "node:assert/strict";
import { cycleSeconds, overflow } from "../src/marquee.mjs";

test("only content wider than the box moves", () => {
  assert.equal(overflow(300, 390), 0);
  assert.equal(overflow(390, 390), 0);
  assert.equal(overflow(1000.4, 390), 610);
});

test("a longer way takes longer, at the same speed", () => {
  assert.equal(cycleSeconds(0), 0);
  assert.ok(cycleSeconds(800) > cycleSeconds(400));
  assert.ok(Math.abs(cycleSeconds(800) / cycleSeconds(400) - 2) < 1e-9);
});
