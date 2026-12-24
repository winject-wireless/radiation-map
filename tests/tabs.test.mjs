import test from "node:test";
import assert from "node:assert/strict";
import { pressTab, readLower, readTabState } from "../src/tabs.mjs";

test("tab state falls back to the first tab, open", () => {
  for (const text of [null, "", "{", '{"tab":"nope"}', "42"])
    assert.deepEqual(readTabState(text), { tab: "points", open: true });
  assert.deepEqual(readTabState('{"tab":"link","open":false}'), { tab: "link", open: false });
});

test("another tab opens, the open tab folds, a folded tab opens", () => {
  assert.deepEqual(pressTab({ tab: "points", open: true }, "link"), { tab: "link", open: true });
  assert.deepEqual(pressTab({ tab: "link", open: true }, "link"), { tab: "link", open: false });
  assert.deepEqual(pressTab({ tab: "link", open: false }, "link"), { tab: "link", open: true });
  assert.deepEqual(pressTab({ tab: "link", open: false }, "points"), { tab: "points", open: true });
});

test("the terrain profile has a tab of its own", () => {
  assert.deepEqual(readTabState('{"tab":"terrain","open":true}'), { tab: "terrain", open: true });
});

test("the area under the map on wide screens shows the link unless told otherwise", () => {
  assert.equal(readLower("terrain"), "terrain");
  for (const text of [null, "", "points", "{"]) assert.equal(readLower(text), "link");
});
