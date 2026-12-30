import test from "node:test";
import assert from "node:assert/strict";
import { changed, ownFiles, watchUpdates } from "../src/update.mjs";

test("a new content hash on a loaded file means a new build", () => {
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

test("only changed content offers a reload, once and on demand", async (t) => {
  let check, reload, offers = 0, reloads = 0;
  const original = { location: globalThis.location, document: globalThis.document };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.location = { href: "https://example.org/map/", protocol: "https:", reload: () => reloads++ };
  globalThis.document = { readyState: "complete", addEventListener() {} };
  t.mock.method(globalThis, "setTimeout", () => {});
  t.mock.method(globalThis, "setInterval", (fn) => { check = fn; });
  t.mock.method(performance, "getEntriesByType", () => [{ name: "./app.mjs" }]);
  let body = "export default 1", tag = '"one"', type = "text/javascript";
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/")) return new Response("<html></html>", { headers: { "content-type": "text/html" } });
    return new Response(body, { headers: { etag: tag, "content-type": type } });
  });
  watchUpdates((fn) => { offers++; reload = fn; }, { gap: 0 });
  await check();
  tag = 'W/"two"';
  await check();
  type = "text/html";
  body = "<html>Sign in</html>";
  await check();
  assert.equal(offers, 0);
  type = "application/javascript";
  body = "export default 2";
  await Promise.all([check(), check()]);
  await check();
  assert.equal(offers, 1);
  assert.equal(reloads, 0);
  reload();
  assert.equal(reloads, 1);
});
