import {
  altitude,
  distance,
  link,
  interpolate,
  R,
  C,
  knifeLoss,
} from "./rf.mjs?v=ground-1";
import { BLOCKED, INCOMPLETE, MISSING, VALID } from "./coverage-map.mjs?v=ground-1";
import { mercator, unproject } from "./terrain.mjs?v=ground-1";
import { obstructionSampler } from "./obstacles.mjs?v=ground-1";

// Each invocation reduces a terrain profile to its worst normalized obstruction.
// Frequencies and EIRP budgets stay in the shared CPU model.
const shader = `
@group(0) @binding(0) var<storage,read> heights:array<f32>;
@group(0) @binding(1) var<storage,read> rays:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> result:array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x;
 if(i>=arrayLength(&result)){return;}
 let ray=rays[2u*i];
 let data=rays[2u*i+1u];
 let n=u32(ray.y);
 var worst=-1e20;
 for(var j=1u;j<n;j++){
  let t=f32(j)/ray.y;
  let q=ray.z*t*(1.0-t);
  let h=heights[u32(ray.x)+j-1u];
  let obstruction=h+q*ray.w-mix(data.x,data.y,t);
  worst=max(worst,obstruction*sqrt(2.0/q));
 }
 result[i]=worst;
}`;
export async function accelerator() {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const pipeline = await device.createComputePipelineAsync({
    layout: "auto",
    compute: {
      module: device.createShaderModule({ code: shader }),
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
    const bytes = rays.byteLength / 8;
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
      pass.dispatchWorkgroups(Math.ceil(bytes / 256));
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
export function reduceCPU(samples, rays) {
  const result = new Float64Array(rays.length / 8).fill(-Infinity);
  for (let i = 0; i < result.length; i++) {
    const [start, n, d, curve, z0, z1] = rays.subarray(i * 8, i * 8 + 6);
    for (let j = 1; j < n; j++) {
      const t = j / n,
        q = d * t * (1 - t);
      result[i] = Math.max(
        result[i],
        (samples[start + j - 1] + q * curve - z0 - (z1 - z0) * t) *
          Math.sqrt(2 / q),
      );
    }
  }
  return result;
}
const BATCH = 4096,
  MAX_SEGMENTS = 4096, // same limit as the point link profile
  MAX_SAMPLES = 2 ** 22;
// Calculates both directions from origin a to candidate radio b at each position.
// positions holds Web Mercator u, v pairs. ground(u, v) returns elevation there, NaN when
// missing. onBatch(start, { state, outgoing, incoming, loss }, engine) receives consecutive
// results. States are defined in coverage-map.mjs.
export async function calculate(config, ground, gpu, onBatch) {
  const { a, b, positions, step, opts, layers } = config;
  const start0 = mercator(a);
  const h0 = ground(start0.u, start0.v);
  if (!Number.isFinite(h0)) throw Error("Elevation unavailable at origin");
  if (altitude(a, h0) < h0) throw Error("Origin below terrain");
  const obstacle = layers ? obstructionSampler(layers) : null;
  // Missing tiles at the ends count too: the ground there depends on them.
  obstacle?.(start0.u, start0.v);
  const originMissed = !!obstacle?.missed;
  const total = positions.length / 2;
  const samples = new Float32Array(MAX_SAMPLES);
  const rays = new Float64Array(BATCH * 8);
  if (opts.model !== "terrain") gpu = null;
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
      if (d < 1) continue;
      const h = ground(u1, v1);
      if (!Number.isFinite(h)) continue;
      if (obstacle) {
        obstacle.missed = originMissed;
        obstacle(u1, v1);
      }
      if (altitude(p, h) < h) {
        // Trees that are not loaded yet may lower this ground. Such a cell stays open.
        if (!obstacle?.missed) blocked.push(i - first);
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
        const height = ground(u, v) + (obstacle ? Math.abs(obstacle(u, v)) : 0);
        if (!Number.isFinite(height)) break;
        samples[count++] = height;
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
          0,
          0,
        ],
        cells.length * 8,
      );
      cells.push({ i: i - first, p, h, d, missed: !!obstacle?.missed });
    }
    const packed = rays.subarray(0, cells.length * 8),
      heights = samples.subarray(0, count);
    let peaks;
    if (gpu && cells.length) {
      try {
        peaks = await gpu(heights, new Float32Array(packed));
      } catch {
        gpu = null;
      }
    }
    peaks ??= reduceCPU(heights, packed);
    const size = i - first,
      state = new Uint8Array(size).fill(MISSING),
      outgoing = new Float32Array(size).fill(NaN),
      incoming = new Float32Array(size).fill(NaN),
      loss = new Float32Array(size).fill(NaN);
    for (const i of blocked) state[i] = BLOCKED;
    cells.forEach(({ i, p, h, d, missed }, j) => {
      const { ab, ba } = link(
        [
          { h: h0, d: 0 },
          { h, d },
        ],
        a,
        p,
        { model: "free", k: opts.k },
      );
      const da = knifeLoss(peaks[j] * Math.sqrt(ab.frequency / C)),
        db = knifeLoss(peaks[j] * Math.sqrt(ba.frequency / C));
      state[i] = missed ? INCOMPLETE : VALID;
      outgoing[i] = ab.rx - da;
      incoming[i] = ba.rx - db;
      loss[i] = ab.loss + da;
    });
    onBatch(
      first,
      { state, outgoing, incoming, loss },
      gpu ? "WebGPU + CPU" : "CPU",
    );
  }
}
