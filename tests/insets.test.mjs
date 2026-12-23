import test from "node:test";
import assert from "node:assert/strict";
import { lostInset } from "../src/insets.mjs";

test("a page that comes back taller by a navigation bar leaves it free", () => {
  assert.equal(lostInset({ w: 428, h: 830 }, { w: 428, h: 883 }), 53);
});

test("other size changes are not a lost inset", () => {
  assert.equal(lostInset(null, { w: 428, h: 883 }), 0);
  assert.equal(lostInset({ w: 428, h: 830 }, { w: 428, h: 830 }), 0);
  assert.equal(lostInset({ w: 428, h: 883 }, { w: 428, h: 830 }), 0);
  assert.equal(lostInset({ w: 428, h: 400 }, { w: 428, h: 830 }), 0);
  assert.equal(lostInset({ w: 830, h: 375 }, { w: 428, h: 420 }), 0);
});
