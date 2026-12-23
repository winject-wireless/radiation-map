import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { calculate } from "../src/coverage.mjs";
import { CoveragePool, chunkSize, mapBytes, workerCount } from "../src/coverage-pool.mjs";
import { mercator, terrainSampler } from "../src/terrain.mjs";

const MB = 2 ** 20;
test("Workers: one core stays free, and the copies of the tiles must fit", () => {
  assert.equal(workerCount({ bytes: 10 * MB, cores: 8 }), 7);
  assert.equal(workerCount({ bytes: 10 * MB, cores: 32 }), 8);
  assert.equal(workerCount({ bytes: 10 * MB, cores: 1 }), 1);
  assert.equal(workerCount({ bytes: 190 * MB, cores: 8 }), 4);
  assert.equal(workerCount({ bytes: 900 * MB, cores: 8 }), 1);
  assert.equal(workerCount({ bytes: 50 * MB, cores: 8, memory: 2 }), 5);
  assert.equal(workerCount({ bytes: 0, cores: undefined }), 3);
  assert.equal(mapBytes(new Map([["a", new Float32Array(4)]]), null, undefined), 16);
  assert.equal(
    mapBytes(new Map([["a", { height: new Float32Array(2), bins: [[1]] }]])),
    8,
  );
});
test("Chunks are small enough to share out, and large enough to be worth a message", () => {
  assert.equal(chunkSize(100, 4), 1024);
  assert.equal(chunkSize(100000, 4), 3125);
  assert.equal(chunkSize(6e6, 7), 16384);
});

const a = { lat: 0, lon: 0, agl: 12, txPower: 30, gain: 4, lnaGain: 12, freq: 915, sensitivity: -120 };
const b = { ...a, agl: 30, txPower: 17, gain: 5, lnaGain: 0, freq: 2450, sensitivity: -90 };
const hill = (x, y) =>
  Float32Array.from({ length: 512 * 512 }, (_, i) => {
    const px = i % 512,
      py = (i / 512) | 0;
    return 20 + 30 * Math.sin((x * 512 + px) / 40) * Math.cos((y * 512 + py) / 55);
  });
const tiles = new Map();
for (const x of [2047, 2048]) for (const y of [2047, 2048]) tiles.set(x + "/" + y, hill(x, y));
const origin = mercator(a);
const positions = (cells) => {
  const out = new Float64Array(2 * cells);
  for (let i = 0; i < cells; i++) {
    out[2 * i] = origin.u + ((i % 70) - 35) * 2e-7;
    out[2 * i + 1] = origin.v + (((i / 70) | 0) - 20) * 2e-7;
  }
  return out;
};
const setup = { a, b, opts: { model: "terrain", k: 4 / 3 }, step: 20, layers: null, tiles, wide: null };
const worker = () => {
  const w = new Worker(new URL("./pool-worker-shim.mjs", import.meta.url));
  // Same events as in a browser.
  w.on("message", (data) => w.onmessage?.({ data }));
  w.on("error", (e) => w.onerror?.(e));
  const post = w.postMessage.bind(w);
  w.postMessage = (message) => post(message);
  w.terminate = w.terminate.bind(w);
  return w;
};
test("Workers together give the results of one calculation", async () => {
  const passes = [{ positions: positions(2500) }, { positions: positions(1500) }];
  const expected = passes.map(() => ({ state: [], loss: [], outgoing: [] }));
  for (const [i, { positions }] of passes.entries())
    await calculate({ a, b, opts: setup.opts, step: 20, positions }, terrainSampler(tiles), null, (_, r) => {
      expected[i].state.push(...r.state);
      expected[i].loss.push(...r.loss);
      expected[i].outgoing.push(...r.outgoing);
    });
  const got = passes.map((p) => ({
    state: new Array(p.positions.length / 2),
    loss: new Array(p.positions.length / 2),
    outgoing: new Array(p.positions.length / 2),
  }));
  const pool = new CoveragePool(worker, 3);
  const parts = new Set();
  try {
    await pool.run(setup, passes, (pass, start, r) => {
      parts.add(pass + "/" + start);
      for (let i = 0; i < r.state.length; i++)
        for (const key of ["state", "loss", "outgoing"]) got[pass][key][start + i] = r[key][i];
    });
  } finally {
    pool.stop();
  }
  assert.equal(pool.workers.length, 0);
  assert.ok(parts.size >= 4, "several chunks");
  assert.ok(expected[0].loss.some(Number.isFinite), "cells have results");
  for (const [i, { state, loss, outgoing }] of expected.entries()) {
    assert.deepEqual(got[i].state, state);
    assert.deepEqual(got[i].loss, loss);
    assert.deepEqual(got[i].outgoing, outgoing);
  }
});
test("An error in a worker rejects the run", async () => {
  const pool = new CoveragePool(worker, 2);
  try {
    // Origin outside the tiles: elevation unavailable.
    await assert.rejects(
      pool.run({ ...setup, tiles: new Map() }, [{ positions: positions(100) }], () => {}),
      /Elevation unavailable at origin/,
    );
  } finally {
    pool.stop();
  }
});
test("Nothing to calculate resolves without workers", async () => {
  const pool = new CoveragePool(() => assert.fail("no worker needed"), 4);
  await pool.run(setup, [], () => {});
  assert.equal(pool.workers.length, 0);
});
