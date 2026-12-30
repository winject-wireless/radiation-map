import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generate } from "../tools/update-shell.mjs";
import { watchUpdates } from "../src/update.mjs";

test("worker matches all app assets (run node tools/update-shell.mjs after edits)", () => {
  assert.equal(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), generate());
});

function setup(t) {
  const sw = new EventTarget(), registration = new EventTarget(), page = new EventTarget();
  const state = { sw, registration, page, offers: 0, reloads: 0, checks: 0 };
  sw.register = async () => registration;
  registration.update = async () => { state.checks++; };
  const globals = {
    navigator: { serviceWorker: sw, onLine: true }, isSecureContext: true,
    location: { protocol: "https:", reload: () => state.reloads++ },
    document: page, window: page,
    setInterval(fn, ms) { state.tick = fn; assert.equal(ms, 60000); },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  watchUpdates(fn => { state.offers++; state.accept = fn; });
  return state;
}

test("first install, unchanged worker, offline and background checks stay silent", async t => {
  const s = setup(t);
  await Promise.resolve();
  s.registration.waiting = {};
  await s.tick();
  s.registration.waiting = null;
  s.sw.controller = s.registration.active = {};
  await s.tick();
  document.hidden = true;
  await s.tick();
  document.hidden = false;
  navigator.onLine = false;
  await s.tick();
  assert.equal(s.checks, 1);
  assert.equal(s.offers, 0);
});

test("only a waiting update prompts once and only accepting reloads", async t => {
  const s = setup(t);
  await Promise.resolve();
  s.sw.controller = s.registration.active = {};
  const worker = s.registration.installing = new EventTarget();
  s.registration.dispatchEvent(new Event("updatefound"));
  assert.equal(s.offers, 0);
  s.registration.installing = null;
  s.registration.waiting = worker;
  worker.dispatchEvent(new Event("statechange"));
  await s.tick();
  assert.equal(s.offers, 1);
  s.sw.dispatchEvent(new Event("controllerchange"));
  assert.equal(s.reloads, 0);
  let message;
  worker.postMessage = data => { message = data; };
  s.accept();
  assert.deepEqual(message, { type: "skip-waiting" });
  assert.equal(s.reloads, 0);
  s.sw.dispatchEvent(new Event("controllerchange"));
  assert.equal(s.reloads, 1);
});

test("worker stages verified files, serves versioned URLs and waits for approval", async () => {
  const { runInNewContext } = await import("node:vm");
  const { createHash } = await import("node:crypto");
  const scope = "https://example.org/radiation-map/";
  const handlers = {}, files = new Map(), deleted = [];
  let skips = 0, claimed = false;
  const cache = {
    async addAll(requests) {
      for (const request of requests) {
        const path = request.url.slice(scope.length);
        const data = readFileSync(new URL("../" + path, import.meta.url));
        assert.equal(request.integrity, "sha256-" + createHash("sha256").update(data).digest("base64"));
        files.set(request.url, path);
      }
    },
    match: key => files.get(key),
  };
  runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), {
    URL, Request,
    self: {
      registration: { scope },
      addEventListener(type, fn) { handlers[type] = fn; },
      skipWaiting() { skips++; },
      clients: { claim() { claimed = true; } },
    },
    caches: {
      open: async () => cache,
      keys: async () => ["radiation-map-shell-v1", "radiators"],
      delete: key => deleted.push(key),
    },
  });
  function dispatch(type, props = {}) {
    let task;
    const capture = promise => { task = promise; };
    handlers[type]({ waitUntil: capture, respondWith: capture, ...props });
    return task;
  }
  await dispatch("install");
  assert.equal(skips, 0);
  assert.equal(claimed, false);
  const get = path => dispatch("fetch", { request: new Request(scope + path) });
  assert.equal(await get("?station=A"), "index.html");
  assert.equal(await get("src/coverage-worker.mjs?v=gain"), "src/coverage-worker.mjs");
  assert.equal(get("tiles/1.png"), undefined);
  await dispatch("message", { data: { type: "skip-waiting" } });
  assert.equal(skips, 1);
  await dispatch("activate");
  assert.equal(claimed, true);
  assert.deepEqual(deleted, ["radiation-map-shell-v1"]);
});
