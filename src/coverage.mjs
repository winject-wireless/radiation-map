import {
  altitude,
  distance,
  link,
  interpolate,
  R,
} from "./rf.mjs?v=troposcatter";
import {
  RAY,
  RESULT,
  SHADER,
  obstruction,
  reduceProfiles,
  refractivity,
  treeReach,
} from "./diffraction.mjs?v=troposcatter";
import { BLOCKED, INCOMPLETE, MISSING, VALID } from "./coverage-map.mjs?v=troposcatter";
import { mercator, unproject } from "./terrain.mjs?v=troposcatter";
import { obstructionSampler } from "./obstacles.mjs?v=troposcatter";

// Reduces terrain profiles on the GPU like reduceProfiles(). Frequencies and EIRP budgets stay
// in the shared CPU model. null without WebGPU.
export async function accelerator() {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const pipeline = await device.createComputePipelineAsync({
    layout: "auto",
    compute: {
      module: device.createShaderModule({ code: SHADER }),
      entryPoint: "main",
    },
  });
  return async (samples, rays) => {
    const buffers = [];
    function alloc(size, usage) {
      const b = device.createBuffer({ size, usage });
      buffers.push(b);
      return b;
    }
    const U = GPUBufferUsage;
    function upload(data) {
      const b = alloc(Math.max(4, data.byteLength), U.STORAGE | U.COPY_DST);
      if (data.length) device.queue.writeBuffer(b, 0, data);
      return b;
    }
    const count = rays.length / RAY,
      bytes = count * RESULT * 4;
    device.pushErrorScope("validation");
    let popped = false;
    try {
      const out = alloc(bytes, U.STORAGE | U.COPY_SRC),
        read = alloc(bytes, U.MAP_READ | U.COPY_DST);
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [upload(samples), upload(rays), out].map(
          (buffer, binding) => ({ binding, resource: { buffer } }),
        ),
      });
      const cmd = device.createCommandEncoder(),
        pass = cmd.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
      pass.end();
      cmd.copyBufferToBuffer(out, 0, read, 0, bytes);
      device.queue.submit([cmd.finish()]);
      popped = true;
      if (await device.popErrorScope()) throw Error("GPU validation failed");
      await read.mapAsync(GPUMapMode.READ);
      const data = new Float32Array(read.getMappedRange().slice(0));
      read.unmap();
      return data;
    } finally {
      if (!popped) await device.popErrorScope();
      for (const b of buffers) b.destroy();
    }
  };
}
// Whether GPU results give the losses of the CPU, for up to 64 rays of a batch. Browsers and
// drivers differ, so each run checks its own. Rounding may move a point of trees across the
// limit, so single rays may differ. Without scatter, which would hide errors behind the horizon.
function agrees(result, samples, rays, k, hz) {
  const count = rays.length / RAY,
    every = Math.ceil(count / 64);
  let checked = 0,
    off = 0;
  for (let i = 0; i < count; i += every) {
    const ray = rays.subarray(i * RAY, (i + 1) * RAY),
      path = { d: ray[2], zA: ray[4], zB: ray[5], ae: R * k },
      own = obstruction(reduceProfiles(samples, ray), 0, path, hz),
      other = obstruction(result, i, path, hz);
    checked++;
    if (!(Math.abs(own.solid + own.trees - other.solid - other.trees) < 0.5)) off++;
  }
  return off <= checked / 20;
}
const BATCH = 4096,
  MAX_SEGMENTS = 4096, // same limit as the point link profile
  MAX_SAMPLES = 2 ** 22,
  buffers = {};
// Calculates both directions from origin a to candidate radio b at each position.
// positions holds Web Mercator u, v pairs. ground(u, v) returns elevation there, NaN when
// missing, and sets ground.missed to the relative pixel width where it is coarser than usual.
// onBatch(start, { state, outgoing, incoming, loss, rough }, engine) receives consecutive
// results. States are defined in coverage-map.mjs. rough grows with the part of a path that has
// coarser elevation or no obstacle tile, to compare results of the same cell.
export async function calculate(config, ground, gpu, onBatch) {
  const { a, b, positions, step, opts, layers } = config;
  const start0 = mercator(a);
  ground.missed = 0;
  const h0 = ground(start0.u, start0.v);
  // Every cell depends on this height, so coarser elevation is not enough.
  if (!Number.isFinite(h0) || ground.missed) throw Error("Elevation unavailable at origin");
  if (altitude(a, h0) < h0) throw Error("Origin below terrain");
  const obstacle = layers ? obstructionSampler(layers) : null;
  // Missing tiles at the ends count too: the ground there depends on them.
  obstacle?.(start0.u, start0.v);
  const originMissed = !!obstacle?.missed;
  let rough = 0;
  const note = () => {
    if (ground.missed) rough += ground.missed;
    if (obstacle?.missed) rough++;
    ground.missed = 0;
    if (obstacle) obstacle.missed = false;
  };
  const total = positions.length / 2,
    reach = [a, b].map((s) => treeReach(s.freq * 1e6));
  // Kept between calls: a worker calculates many chunks, and 32 MB each would only be garbage.
  const samples = (buffers.samples ??= new Float32Array(2 * MAX_SAMPLES));
  const rays = (buffers.rays ??= new Float64Array(BATCH * RAY));
  if (opts.model !== "terrain") gpu = null;
  let trusted = false;
  for (let i = 0; i < total; ) {
    const first = i,
      cells = [],
      blocked = [];
    let count = 0;
    for (; i < total && i - first < BATCH; i++) {
      const u1 = positions[2 * i],
        v1 = positions[2 * i + 1],
        p = { ...b, ...unproject(u1, v1) },
        d = distance(a, p);
      const segments =
        opts.model === "terrain"
          ? Math.max(1, Math.min(MAX_SEGMENTS, Math.ceil(d / step)))
          : 1;
      if (count + segments > MAX_SAMPLES) break;
      if (d < 1) {
        blocked.push(i - first); // on the origin itself, there is no link to calculate
        continue;
      }
      rough = originMissed ? 1 : 0;
      ground.missed = 0;
      const h = ground(u1, v1);
      if (!Number.isFinite(h)) continue;
      if (obstacle) {
        obstacle.missed = false;
        obstacle(u1, v1);
      }
      note();
      if (altitude(p, h) < h) {
        // Trees or sharper elevation not loaded yet may lower this ground. Such a cell stays open.
        if (!rough) blocked.push(i - first);
        continue;
      }
      const start = count;
      // Points are evenly spaced in latitude. A quadratic through the exact Mercator rows
      // of both ends and the middle stays within 5 mm over 12 km and about 1 m over 70 km.
      const bend = 4 * mercator(interpolate(a, p, 0.5)).v - 2 * (start0.v + v1);
      for (let j = 1; j < segments; j++) {
        const t = j / segments,
          u = start0.u + (u1 - start0.u) * t,
          v = start0.v + (v1 - start0.v) * t + bend * t * (1 - t);
        const z = ground(u, v),
          top = obstacle ? Math.abs(obstacle(u, v)) : 0;
        if (!Number.isFinite(z + top)) break;
        note();
        samples[2 * count] = z + (obstacle ? obstacle.roof : 0);
        samples[2 * count + 1] = z + top;
        count++;
      }
      if (count - start !== segments - 1) {
        count = start;
        continue;
      }
      rays.set(
        [
          start,
          segments,
          d,
          d / (2 * R * opts.k),
          altitude(a, h0),
          altitude(p, h),
          h0,
          h,
          reach[0],
          reach[1],
        ],
        cells.length * RAY,
      );
      cells.push({ i: i - first, p, h, d, rough });
    }
    const packed = rays.subarray(0, cells.length * RAY),
      heights = samples.subarray(0, 2 * count);
    let reduced;
    if (gpu && cells.length) {
      try {
        reduced = await gpu(heights, new Float32Array(packed));
        trusted ||= agrees(reduced, heights, packed, opts.k, a.freq * 1e6);
        if (!trusted) throw Error("GPU results differ");
      } catch {
        gpu = null;
        reduced = null;
      }
    }
    reduced ??= reduceProfiles(heights, packed);
    const size = i - first,
      state = new Uint8Array(size).fill(MISSING),
      outgoing = new Float32Array(size).fill(NaN),
      incoming = new Float32Array(size).fill(NaN),
      loss = new Float32Array(size).fill(NaN),
      roughness = new Float32Array(size);
    for (const i of blocked) state[i] = BLOCKED;
    cells.forEach(({ i, p, h, d, rough }, j) => {
      const { ab, ba } = link(
        [
          { h: h0, d: 0 },
          { h, d },
        ],
        a,
        p,
        { model: "free", k: opts.k },
      );
      const path = {
          d,
          zA: altitude(a, h0),
          zB: altitude(p, h),
          ae: R * opts.k,
          air: refractivity((a.lat + p.lat) / 2),
        },
        extra = (hz, second) => {
          if (opts.model !== "terrain") return 0;
          const { solid, trees } = obstruction(reduced, j, path, hz, second);
          return solid + trees;
        },
        da = extra(ab.frequency, false),
        db = extra(ba.frequency, true);
      state[i] = rough ? INCOMPLETE : VALID;
      roughness[i] = rough;
      outgoing[i] = ab.rx - da;
      incoming[i] = ba.rx - db;
      loss[i] = ab.loss + da;
    });
    onBatch(
      first,
      { state, outgoing, incoming, loss, rough: roughness },
      gpu ? "WebGPU + CPU" : "CPU",
    );
  }
}
