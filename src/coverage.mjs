import {
  altitude,
  distance,
  link,
  interpolate,
  R,
} from "./rf.mjs?v=beams";
import {
  RAY,
  RESULT,
  obstruction,
  reduceProfiles,
  refractivity,
  treeReach,
} from "./diffraction.mjs?v=beams";
import { BLOCKED, INCOMPLETE, MISSING, VALID } from "./coverage-map.mjs?v=beams";
import { MAX_CELLS, PATH, TRACE, WORLD } from "./coverage-gpu.mjs?v=marked";
import { mercator, unproject } from "./terrain.mjs?v=beams";
import { obstructionSampler } from "./obstacles.mjs?v=places";

const BATCH = 4096, // cells
  MAX_SEGMENTS = 4096, // same limit as the point link profile
  MAX_SAMPLES = 2 ** 22,
  buffers = {};
// Reads and clears how much coarse or missing data the samplers met.
const missed = (ground, obstacle) => {
  const sum = (ground.missed || 0) + (obstacle?.missed ? 1 : 0);
  ground.missed = 0;
  if (obstacle) obstacle.missed = false;
  return sum;
};
// Returns (paths) => TRACE numbers per path, on the CPU. paths: see PATH in coverage-gpu.mjs,
// which has the same on the GPU. All paths together have at most MAX_SAMPLES segments.
export function pathTracer(a, ground, layers) {
  const start = mercator(a),
    obstacle = layers ? obstructionSampler(layers) : null,
    // Kept between calls: a worker calculates many chunks, and 32 MB each would only be garbage.
    samples = (buffers.samples ??= new Float32Array(2 * MAX_SAMPLES));
  return (paths) => {
    const count = paths.length / PATH,
      out = new Float64Array(count * TRACE),
      rays = new Float64Array(count * RAY);
    let filled = 0;
    for (let i = 0; i < count; i++) {
      const [east, south, bend, segments, ...rest] = paths.subarray(i * PATH, (i + 1) * PATH),
        first = filled;
      let rough = 0;
      missed(ground, obstacle);
      for (let j = 1; j < segments; j++) {
        const t = j / segments,
          u = start.u + (east / WORLD) * t,
          v = start.v + (south / WORLD) * t + (bend / WORLD) * t * (1 - t);
        const z = ground(u, v),
          top = obstacle ? Math.abs(obstacle(u, v)) : 0;
        if (!Number.isFinite(z + top)) break;
        if (ground.missed || obstacle?.missed) rough += missed(ground, obstacle);
        samples[2 * filled] = z + (obstacle ? obstacle.roof : 0);
        samples[2 * filled + 1] = z + top;
        filled++;
      }
      const complete = filled - first === segments - 1;
      if (!complete) filled = first;
      rays.set([first, complete ? segments : 1, ...rest], i * RAY);
      out[i * TRACE + RESULT] = rough;
      out[i * TRACE + RESULT + 1] = complete ? 0 : 1;
    }
    const reduced = reduceProfiles(samples.subarray(0, 2 * filled), rays);
    for (let i = 0; i < count; i++)
      out.set(reduced.subarray(i * RESULT, (i + 1) * RESULT), i * TRACE);
    return out;
  };
}
// Whether GPU results give the losses of the CPU, for up to `most` paths of a batch. Browsers and
// drivers differ, so each run checks its own. Rounding may move a point across the edge of a
// pixel, a roof or the limit for trees, so single paths may differ. Without scatter, which
// would hide errors behind the horizon.
function agrees(traced, paths, trace, k, hz, most = 64) {
  const count = paths.length / PATH,
    every = Math.ceil(count / most),
    picked = Array.from({ length: Math.ceil(count / every) }, (_, i) => i * every),
    some = new Float64Array(picked.length * PATH);
  picked.forEach((i, j) => some.set(paths.subarray(i * PATH, (i + 1) * PATH), j * PATH));
  const own = trace(some);
  let off = 0;
  picked.forEach((i, j) => {
    const gone = own[j * TRACE + RESULT + 1];
    if (gone !== traced[i * TRACE + RESULT + 1]) off++;
    if (gone) return;
    const [d, , zA, zB] = paths.subarray(i * PATH + 4, i * PATH + 8),
      path = { d, zA, zB, ae: R * k },
      [x, y] = [
        obstruction(own.subarray(j * TRACE), 0, path, hz),
        obstruction(traced.subarray(i * TRACE), 0, path, hz),
      ];
    if (!(Math.abs(x.solid + x.trees - y.solid - y.trees) < 0.5)) off++;
  });
  return off <= picked.length / 20;
}
// Calculates both directions from origin a to candidate radio b at each position.
// positions holds Web Mercator u, v pairs. ground(u, v) returns elevation there, NaN when
// missing, and sets ground.missed to the relative pixel width where it is coarser than usual.
// gpu: null, or a gpuTracer() for the same ground and layers. After an error, or results unlike
// those of the CPU, gpu.failed is set and the CPU does the rest.
// onBatch(start, { state, outgoing, incoming, loss, rough }, engine) receives consecutive
// results. States are defined in coverage-map.mjs. rough grows with the part of a path that has
// coarser elevation or no obstacle tile, to compare results of the same cell.
export async function calculate(config, ground, gpu, onBatch) {
  const { a, b, positions, step, opts, layers } = config,
    terrain = opts.model === "terrain";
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
  const total = positions.length / 2,
    trace = pathTracer(a, ground, layers),
    reach = [a, b].map((s) => treeReach(s.freq * 1e6));
  if (!terrain) gpu = null;
  // The cells from `first` on, as many as fit in the limits. paths: see PATH.
  function prepare(first, end, maxCells, maxSamples) {
    const cells = [],
      blocked = [],
      paths = [];
    let i = first,
      count = 0;
    for (; i < end && i - first < maxCells; i++) {
      const u1 = positions[2 * i],
        v1 = positions[2 * i + 1],
        p = { ...b, ...unproject(u1, v1) },
        d = distance(a, p);
      const segments = terrain
        ? Math.max(1, Math.min(MAX_SEGMENTS, Math.ceil(d / step)))
        : 1;
      if (cells.length && count + segments > maxSamples) break;
      if (d < 1) {
        blocked.push(i - first); // on the origin itself, there is no link to calculate
        continue;
      }
      ground.missed = 0;
      const h = ground(u1, v1);
      if (!Number.isFinite(h)) continue;
      if (obstacle) {
        obstacle.missed = false;
        obstacle(u1, v1);
      }
      const rough = (originMissed ? 1 : 0) + missed(ground, obstacle);
      if (altitude(p, h) < h) {
        // Trees or sharper elevation not loaded yet may lower this ground. Such a cell stays open.
        if (!rough) blocked.push(i - first);
        continue;
      }
      count += segments;
      cells.push({ i: i - first, p, h, d, rough });
      // Points are evenly spaced in latitude. A quadratic through the exact Mercator rows
      // of both ends and the middle stays within 5 mm over 12 km and about 1 m over 70 km.
      const bend = 4 * mercator(interpolate(a, p, 0.5)).v - 2 * (start0.v + v1);
      paths.push(
        (u1 - start0.u) * WORLD,
        (v1 - start0.v) * WORLD,
        bend * WORLD,
        segments,
        d,
        d / (2 * R * opts.k),
        altitude(a, h0),
        altitude(p, h),
        h0,
        h,
        reach[0],
        reach[1],
      );
    }
    return { first, end: i, cells, blocked, paths: Float64Array.from(paths) };
  }
  function finish({ first, end, cells, blocked }, traced, engine) {
    const size = end - first,
      state = new Uint8Array(size).fill(MISSING),
      outgoing = new Float32Array(size).fill(NaN),
      incoming = new Float32Array(size).fill(NaN),
      loss = new Float32Array(size).fill(NaN),
      roughness = new Float32Array(size);
    for (const i of blocked) state[i] = BLOCKED;
    cells.forEach(({ i, p, h, d, rough }, j) => {
      const at = j * TRACE;
      if (traced[at + RESULT + 1]) return; // no elevation on the way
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
        reduced = terrain && traced.subarray(at, at + RESULT),
        extra = (hz, second) => {
          if (!terrain) return 0;
          const { solid, trees } = obstruction(reduced, 0, path, hz, second);
          return solid + trees;
        },
        da = extra(ab.frequency, false),
        db = extra(ba.frequency, true);
      roughness[i] = rough + traced[at + RESULT];
      state[i] = roughness[i] ? INCOMPLETE : VALID;
      outgoing[i] = ab.rx - da;
      incoming[i] = ba.rx - db;
      loss[i] = ab.loss + da;
    });
    onBatch(first, { state, outgoing, incoming, loss, rough: roughness }, engine);
  }
  function onCpu(first, end) {
    while (first < end) {
      const batch = prepare(first, end, BATCH, MAX_SAMPLES);
      finish(batch, trace(batch.paths), "CPU");
      first = batch.end;
    }
  }
  // One batch runs on the GPU while the CPU finishes the last one and prepares the next.
  const running = [];
  async function collect() {
    const { batch, traced } = running.shift(),
      began = performance.now(),
      result = await traced;
    gpu.waited += performance.now() - began;
    if (!batch.cells.length) return finish(batch, [], "CPU");
    if (result && !gpu.failed) {
      const check = (most) => agrees(result, batch.paths, trace, opts.k, a.freq * 1e6, most);
      // A good first batch does not vouch for the later ones. A few paths are enough there, and
      // more when one of them differs.
      if ((gpu.trusted && check(8)) || check(64)) {
        gpu.trusted = true;
        return finish(batch, result, "WebGPU");
      }
    }
    gpu.failed = true;
    onCpu(batch.first, batch.end);
  }
  let next = 0;
  while (gpu && !gpu.failed && next < total) {
    const batch = prepare(next, total, MAX_CELLS, gpu.samples);
    next = batch.end;
    running.push({
      batch,
      traced: batch.cells.length
        ? gpu.run(Float32Array.from(batch.paths)).catch(() => null)
        : Promise.resolve(new Float32Array(0)),
    });
    // The first result decides whether the GPU is used at all.
    if (running.length > 2 || !gpu.trusted) await collect();
  }
  while (running.length) await collect();
  onCpu(next, total);
}
