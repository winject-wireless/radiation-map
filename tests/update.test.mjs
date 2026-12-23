import test from "node:test";
import assert from "node:assert/strict";
import { changed, ownFiles } from "../src/update.mjs";

test("a new validator on a loaded file means a new build", () => {
  const base = { a: '"1"', b: '"2"' };
  assert.equal(changed(base, { a: '"1"', b: '"2"' }), false);
  assert.equal(changed(base, { a: '"1"', b: '"3"' }), true);
});

test("a file that could not be read says nothing", () => {
  assert.equal(changed({ a: '"1"', b: null }, { a: null, b: '"9"' }), false);
  assert.equal(changed({ a: '"1"' }, { a: '"1"', late: '"x"' }), false);
});

test("only own pages, styles and modules are watched", () => {
  const here = "https://x.example/app/index.html#top";
  const urls = ownFiles(
    [
      { name: "https://x.example/app/src/app.mjs?v=1" },
      { name: "https://unpkg.com/maplibre-gl.js" },
      { name: "https://x.example/app/tile.png" },
      { name: "https://x.example/app/style.css?v=2" },
    ],
    here,
  );
  assert.deepEqual(urls, [
    "https://x.example/app/index.html",
    "https://x.example/app/src/app.mjs?v=1",
    "https://x.example/app/style.css?v=2",
  ]);
});
