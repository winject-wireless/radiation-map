import {
  altitude,
  distance,
  link,
  interpolate,
  R,
  C,
  knifeLoss,
} from "./rf.mjs?v=stations-2";
import { mercator } from "./terrain.mjs?v=review-1";
import { obstructionSampler } from "./obstacles.mjs?v=review-1";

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
// ground(u, v) returns elevation at a Web Mercator position, NaN when missing.
export async function calculate(config, ground, gpu, progress) {
  const { num, a, b, bounds, radius, step, metric, opts } = config;
  const { w, east, n, s } = bounds;
  const values = new Float32Array(num * num).fill(NaN);
  const outgoing = new Float32Array(values.length).fill(NaN);
  const incoming = new Float32Array(values.length).fill(NaN);
  const start0 = mercator(a);
  const h0 = ground(start0.u, start0.v);
  if (!Number.isFinite(h0)) throw Error("Elevation unavailable at origin");
  if (altitude(a, h0) < h0) throw Error("Origin below terrain");
  let invalid = 0,
    valid = 0;
  const obstacle = config.layers ? obstructionSampler(config.layers) : null;
  const batch = 4096;
  const samples = new Float32Array(batch * Math.ceil(radius / step));
  const rays = new Float64Array(batch * 8);
  if (opts.model !== "terrain") gpu = null;
  for (let first = 0; first < values.length; first += batch) {
    const cells = [];
    let count = 0;
    const end = Math.min(first + batch, values.length);
    for (let i = first; i < end; i++) {
      let p = {
        ...b,
        lat: n - ((Math.floor(i / num) + 0.5) * (n - s)) / num,
        lon: w + (((i % num) + 0.5) * (east - w)) / num,
      };
      const d = distance(a, p);
      if (d > radius || d < 1) continue;
      const target = mercator(p);
      const h = ground(target.u, target.v);
      if (!Number.isFinite(h) || altitude(p, h) < h) {
        invalid++;
        continue;
      }
      const segments = opts.model === "terrain" ? Math.ceil(d / step) : 1;
      const start = count;
      // Points are evenly spaced in latitude. A quadratic through the exact Mercator
      // rows of both ends and the middle stays within 5 mm over a 12 km radius.
      const bend =
        4 * mercator(interpolate(a, p, 0.5)).v - 2 * (start0.v + target.v);
      for (let j = 1; j < segments; j++) {
        const t = j / segments,
          u = start0.u + (target.u - start0.u) * t,
          v = start0.v + (target.v - start0.v) * t + bend * t * (1 - t);
        const height = ground(u, v) + (obstacle ? Math.abs(obstacle(u, v)) : 0);
        if (!Number.isFinite(height)) break;
        samples[count++] = height;
      }
      if (count - start !== segments - 1) {
        invalid++;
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
      cells.push({ i, p, h, d });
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
    cells.forEach(({ i, p, h, d }, j) => {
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
      outgoing[i] = ab.rx - da;
      incoming[i] = ba.rx - db;
      values[i] =
        metric === "loss"
          ? ab.loss + da
          : metric === "out"
            ? ab.rx - da
            : metric === "in"
              ? ba.rx - db
              : Math.min(ab.margin - da, ba.margin - db);
      valid++;
    });
    progress(end / values.length, gpu ? "WebGPU + CPU" : "CPU");
  }
  return {
    values,
    outgoing,
    incoming,
    valid,
    invalid,
    engine: gpu ? "WebGPU + CPU" : "CPU",
  };
}
