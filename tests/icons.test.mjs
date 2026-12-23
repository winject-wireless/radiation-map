import test from "node:test";
import assert from "node:assert/strict";
import { splitWarnings } from "../src/icons.mjs";

test("warning glyphs split the text and swallow the space after them", () => {
  assert.deepEqual(splitWarnings("plain"), ["plain"]);
  assert.deepEqual(splitWarnings("⚠ Missing canopy"), ["", "Missing canopy"]);
  assert.deepEqual(splitWarnings("-80 dBm ⚠"), ["-80 dBm ", ""]);
  assert.deepEqual(splitWarnings("a · ⚠ b"), ["a · ", "b"]);
});
