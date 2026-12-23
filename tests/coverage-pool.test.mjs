import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { calculate } from "../src/coverage.mjs";
import {
  CoveragePool,
  chunkSize,
  gpuWorkers,
  mapBytes,
  shareFlat,
  workerCount,
} from "../src/coverage-pool.mjs";
import { mercator, terrainSampler } from "../src/terrain.mjs";

const MB = 2 ** 20;
test("Workers: one core stays free, and the copies of the tiles must fit", () => {
  assert.equal(workerCount({ bytes: 10 * MB, cores: 8 }), 7);
  assert.equal(workerCount({ bytes: 10 * MB, cores: 64 }), 32);
  assert.equal(workerCount({ bytes: 10 * MB, cores: 1 }), 1);
  // A long link with 16 cores: all but one of them.
  assert.equal(workerCount({ bytes: 210 * MB, cores: 16, memory: 8 }), 15);
  assert.equal(workerCount({ bytes: 200 * MB, cores: 16 }), 10);
  assert.equal(workerCount({ bytes: 5000 * MB, cores: 8, memory: 8 }), 1);
  assert.equal(workerCount({ bytes: 100 * MB, cores: 16, memory: 2 }), 10);
  assert.equal(workerCount({ bytes: 0, cores: undefined }), 3);
  assert.equal(mapBytes(new Map([["a", new Float32Array(4)]]), null, undefined), 16);
  assert.equal(
    mapBytes(new Map([["a", { height: new Float32Array(2), bins: [[1]] }]])),
    8,
  );
});
test("GPU workers: up to four, while their copies fit in graphics memory", () => {
  assert.equal(gpuWorkers(0), 4);
  assert.equal(gpuWorkers(210 * MB), 4);
  assert.equal(gpuWorkers(400 * MB), 2);
  assert.equal(gpuWorkers(3000 * MB), 1);
});
test("Flat tiles of the same height are one array, also after copying them", () => {
  const flat = (h) => new Float32Array(16).fill(h),
    hilly = Float32Array.from({ length: 16 }, (_, i) => i),
    tiles = new Map([["1/1", flat(0)], ["1/2", flat(0)], ["1/3", flat(5)], ["1/4", hilly], ["1/5", null]]),
    shared = shareFlat(tiles);
  assert.deepEqual(shared, tiles);
  assert.equal(shared.get("1/1"), shared.get("1/2"));
  assert.equal(shared.get("1/4"), hilly);
  assert.equal(mapBytes(shared), 3 * 64);
  assert.equal(mapBytes(structuredClone(shared)), 3 * 64);
  assert.equal(shareFlat(undefined).size, 0);
});
test("Chunks follow the speed of a worker and end together", () => {
  const left = 1e6;
  assert.equal(chunkSize({ rate: 0, all: 0, left }), 256);
  assert.equal(chunkSize({ rate: 0, all: 0, left, gpu: true }), 4096);
  assert.equal(chunkSize({ rate: 0, all: 0, left: 10 }), 10);
  // A quarter of a second each, whatever the speed.
  assert.equal(chunkSize({ rate: 1, all: 101, left }), 250);
  assert.equal(chunkSize({ rate: 100, all: 101, left }), 25000);
  // 100 ms of work left for all: a slow worker takes no more than its share.
  assert.equal(chunkSize({ rate: 1, all: 101, left: 10100 }), 100);
  assert.equal(chunkSize({ rate: 100, all: 101, left: 1 }), 1);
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
test("Stopping while workers start does not create more", async () => {
  let created = 0;
  const pool = new CoveragePool(() => (created++, worker()), 4);
  pool.run(setup, [{ positions: positions(5000) }], () => {});
  pool.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(created, 1);
  assert.equal(pool.workers.length, 0);
});
test("A worker that leaves the GPU gets small chunks until its own speed is known", async () => {
  // Two chunks on the GPU, 1000 cells per ms, then the CPU with 1 cell per ms.
  const chunks = [];
  const fake = () => {
    const w = {
      terminate() {},
      postMessage({ setup, chunk }) {
        if (setup) return queueMicrotask(() => w.onmessage({ data: { ready: true, gpu: true, note: "" } }));
        const cells = chunk.positions.length / 2,
          stays = chunks.length < 1;
        chunks.push({ cells, gpu: chunk.gpu });
        setTimeout(() =>
          w.onmessage({ data: { done: true, ms: chunk.gpu ? cells / 1000 : cells, gpu: stays } }),
        );
      },
    };
    return w;
  };
  await new CoveragePool(fake, 1).run(setup, [{ positions: positions(300000) }], () => {});
  const cpu = chunks.filter((c) => !c.gpu),
    gpu = chunks.filter((c) => c.gpu);
  assert.ok(gpu.some((c) => c.cells > 100000), "large chunk for the GPU");
  assert.ok(cpu.length > 2, "the rest on the CPU");
  assert.ok(cpu.every((c) => c.cells <= 256), "no GPU sized chunk without the GPU");
});
test("The GPU text tells a late start from a failure", () => {
  const text = (state, used = false) => Object.assign(new CoveragePool(null, 1), state).gpuText(used);
  assert.equal(text({ note: "nvidia", ready: true }, true), "GPU: nvidia");
  assert.equal(text({ note: "no WebGPU" }), "GPU off: no WebGPU");
  assert.match(text({}), /before it had started/);
  assert.match(text({ note: "nvidia", ready: true }), /before it had started/);
  assert.match(text({ note: "nvidia", ready: true, failed: true }), /nvidia failed/);
});
