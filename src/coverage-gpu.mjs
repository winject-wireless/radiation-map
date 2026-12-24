// Traces the paths of coverage cells on the GPU: samples terrain, buildings and trees, and
// reduces each profile. The same as pathTracer() in coverage.mjs with reduceProfiles() in
// diffraction.mjs, keep them in step. coverage.mjs compares both before it trusts a GPU.
import { mercator } from "./terrain.mjs?v=beams";
import { BUILDING_Z, CANOPY_Z } from "./obstacles.mjs?v=places";
import { SURFACE_Z } from "./surface.mjs?v=beams";
import { RESULT } from "./diffraction.mjs?v=beams";

// Positions count in pixels of zoom 13 tiles, the sharpest raster. The shader has them as whole
// pixels plus a part, relative to the origin, because 32-bit floats are too coarse for the world.
export const WORLD = 2 ** 22;
// A path is one cell: way to it in world pixels (east, south, bend), number of segments, length
// d in m, d / (2 k R), antenna altitudes at both ends, ground elevations at both ends, reach
// at both frequencies (see treeReach).
export const PATH = 12;
// Result per path: RESULT numbers of reduceProfiles(), how much coarse or missing data the path
// crossed, and 1 where it has no elevation.
export const TRACE = RESULT + 2;
export const MAX_CELLS = 65536; // of one run() call

// The shader marks each path it has finished with these instead of 0 and 1. A phone can stop a
// dispatch half way without any error, and the rest of the buffer is 0 then, which would
// look like a valid profile with about 12 dB too much loss.
const DONE = 1,
  NO_GROUND = 2;
// Replaces the marks by 0 and 1, see TRACE. Throws when a path has none.
export function finished(result) {
  for (let i = RESULT + 1; i < result.length; i += TRACE) {
    if (result[i] !== DONE && result[i] !== NO_GROUND) throw Error("GPU stopped early");
    result[i] -= DONE;
  }
  return result;
}

const TILE_Z = 12,
  ABSENT = 1, // in a grid of tiles: 0 for nothing there, else the number of the tile + 2
  NO_DATA = -1e6; // elevation, as shaders may not rely on NaN
const SHADER = `
struct Grid { box:vec4i, start:u32, shift:u32, spare:vec2u }
struct Params { origin:vec2i, part:vec2f, wideShift:u32, wideMissed:f32, spare:vec2u, grids:array<Grid,5> }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var<storage,read> places:array<u32>;
@group(0) @binding(2) var<storage,read> sharp:array<f32>;
@group(0) @binding(3) var<storage,read> wide:array<f32>;
@group(0) @binding(4) var<storage,read> trees:array<u32>;
@group(0) @binding(5) var<storage,read> buildings:array<u32>;
@group(0) @binding(6) var<storage,read> paths:array<vec4f>;
@group(0) @binding(7) var<storage,read_write> result:array<f32>;
struct Sample { height:vec2f, missed:f32, found:bool }
// Number of the tile + 2 at a world pixel, see ABSENT.
fn tileAt(layer:u32, p:vec2i)->u32 {
 let box=params.grids[layer].box;
 let at=(p>>vec2u(params.grids[layer].shift))-box.xy;
 if(any(at<vec2i(0))||any(at>=box.zw)){return 0u;}
 return places[params.grids[layer].start+u32(at.y*box.z+at.x)];
}
fn point(i:u32)->vec2f { return vec2f(bitcast<f32>(buildings[i]),bitcast<f32>(buildings[i+1u])); }
fn roofAt(tile:u32, p:vec2f)->f32 {
 let head=6u*tile;
 let heights=buildings[head];
 let firstRing=buildings[head+1u];
 let firstPoint=buildings[head+2u];
 let points=buildings[head+3u];
 let firstItem=buildings[head+4u];
 let items=buildings[head+5u];
 let bin=vec2u(p*128.0);
 let xy=p*4096.0;
 let cell=firstItem+bin.y*128u+bin.x;
 var roof=0.0;
 for(var k=buildings[cell];k<buildings[cell+1u];k++){
  let b=buildings[items+k];
  let height=bitcast<f32>(buildings[heights+b]);
  if(height<=roof){continue;}
  var hit=false;
  for(var r=buildings[firstRing+b];r<buildings[firstRing+b+1u];r++){
   let first=buildings[firstPoint+r];
   let end=buildings[firstPoint+r+1u];
   if(end<=first){continue;}
   var last=point(points+2u*(end-1u));
   for(var i=first;i<end;i++){
    let here=point(points+2u*i);
    if((here.y>xy.y)!=(last.y>xy.y)&&
     xy.x<((last.x-here.x)*(xy.y-here.y))/(last.y-here.y)+here.x){hit=!hit;}
    last=here;
   }
  }
  if(hit){roof=height;}
 }
 return roof;
}
// Elevation with roofs, and with trees too, at part t of a path.
fn sampleAt(way:vec3f, t:f32)->Sample {
 let away=params.part+vec2f(way.x*t,way.y*t+way.z*t*(1.0-t));
 let whole=floor(away);
 let p=params.origin+vec2i(whole);
 var missed=0.0;
 var ground=${NO_DATA.toFixed(1)};
 let tile=tileAt(0u,p);
 if(tile>1u){
  let px=vec2u((p>>vec2u(1u))&vec2i(511));
  ground=sharp[(tile-2u)*262144u+px.y*512u+px.x];
 }
 if(ground==${NO_DATA.toFixed(1)}){
  let other=tileAt(1u,p);
  missed=params.wideMissed;
  if(other>1u){
   let px=vec2u((p>>vec2u(params.wideShift))&vec2i(511));
   ground=wide[(other-2u)*262144u+px.y*512u+px.x];
  }
  if(ground==${NO_DATA.toFixed(1)}){return Sample(vec2f(0.0),0.0,false);}
 }
 var gone=tileAt(4u,p)==${ABSENT}u;
 var roof=0.0;
 let block=tileAt(2u,p);
 if(block>1u){roof=roofAt(block-2u,(vec2f(p&vec2i(255))+away-whole)/256.0);}
 var tree=0.0;
 let wood=tileAt(3u,p);
 if(wood>1u){
  let px=vec2u(p&vec2i(511));
  let at=(wood-2u)*262144u+px.y*512u+px.x;
  tree=f32((trees[at/4u]>>(8u*(at%4u)))&255u);
 }
 gone=gone||block==${ABSENT}u||wood==${ABSENT}u;
 return Sample(ground+vec2f(roof,max(roof,tree)),missed+select(0.0,1.0,gone),true);
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x;
 if(3u*i>=arrayLength(&paths)){return;}
 let way=paths[3u*i];
 let first=paths[3u*i+1u];
 let g=paths[3u*i+2u].xy;
 let reach=paths[3u*i+2u].zw;
 let count=way.w;
 let n=u32(count);
 let d=first.x;
 let curve=first.y;
 let z=first.zw;
 let out=i*${TRACE}u;
 // Solid profile (ground and roofs) in x, top profile (with trees) in y.
 var worst=vec2f(-1e20);
 var slopeA=vec2f(-1e20);
 var slopeB=vec2f(-1e20);
 var height=vec2f(-1e20);
 var riseA=vec2f(-1e20);
 var riseB=vec2f(-1e20);
 var v1=vec2f(0.0);
 var v2=vec2f(0.0);
 var last=vec2f(0.0);
 var missed=0.0;
 var wooded=false;
 for(var j=1u;j<=n;j++){
  let t=f32(j)/count;
  var h=vec2f(g.y-g.x);
  if(j<n){
   let s=sampleAt(way.xyz,t);
   if(!s.found){result[out+${RESULT + 1}u]=${NO_GROUND}.0;return;}
   missed+=s.missed;
   wooded=wooded||s.height.y>s.height.x;
   h=s.height-g.x;
   let q=d*t*(1.0-t);
   let above=s.height-mix(z.x,z.y,t);
   let up=s.height+q*curve;
   worst=max(worst,(above+q*curve)*sqrt(2.0/q));
   slopeA=max(slopeA,(up-z.x)/(d*t));
   slopeB=max(slopeB,(up-z.y)/(d*(1.0-t)));
   height=max(height,above);
   riseA=max(riseA,above/t);
   riseB=max(riseB,above/(1.0-t));
  }
  let before=f32(j-1u)/count;
  v1+=(h+last)/count;
  v2+=(h*(2.0*t+before)+last*(t+2.0*before))/count;
  last=h;
 }
 var a=2.0*v1-v2;
 var b=v2-v1;
 let lower=height>vec2f(0.0);
 a-=select(vec2f(0.0),height*riseA/(riseA+riseB),lower);
 b-=select(vec2f(0.0),height*riseB/(riseA+riseB),lower);
 a=min(a,vec2f(0.0))+g.x;
 b=min(b,vec2f(g.y-g.x))+g.x;
 for(var part=0u;part<2u;part++){
  let at=out+5u*part;
  result[at]=worst[part];
  result[at+1u]=slopeA[part];
  result[at+2u]=slopeB[part];
  result[at+3u]=a[part];
  result[at+4u]=b[part];
 }
 var depth=vec2u(0u);
 if(wooded){
  let bent=slopeA.x>=(z.y-z.x)/d;
  let bend=select(d,(z.y-z.x+slopeB.x*d)/(slopeA.x+slopeB.x),bent);
  for(var j=1u;j<n;j++){
   let t=f32(j)/count;
   let s=sampleAt(way.xyz,t).height;
   if(s.y<=s.x){continue;}
   let q=d*t*(1.0-t);
   var path=mix(z.x,z.y,t);
   if(bent){path=select(z.y+slopeB.x*d*(1.0-t),z.x+slopeA.x*d*t,d*t<=bend);}
   let over=(s.y+q*curve-path)*sqrt(2.0/q);
   depth+=select(vec2u(0u),vec2u(1u),vec2f(over)>reach);
  }
 }
 result[out+10u]=f32(depth.x)*d/count;
 result[out+11u]=f32(depth.y)*d/count;
 result[out+${RESULT}u]=missed;
 result[out+${RESULT + 1}u]=${DONE}.0;
}`;

// Lookup table for the tiles of one layer, a rectangle around them. tiles: map by "x/y". unique:
// the different tiles in it, as flat ones are shared.
function placeTiles(tiles, unique, absent, z, start) {
  const at = (key) => key.split("/").map(Number),
    all = [...(tiles?.keys() ?? []), ...(absent ?? [])].map(at);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (const [x, y] of all) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  if (!all.length) x0 = y0 = 0;
  const [w, h] = [x1 - x0 + 1, y1 - y0 + 1].map((n) => (all.length ? n : 0)),
    cells = new Uint32Array(w * h),
    put = (key, value) => {
      const [x, y] = at(key);
      cells[(y - y0) * w + x - x0] = value;
    };
  for (const key of absent ?? []) put(key, ABSENT);
  const numbers = new Map(unique.map((tile, i) => [tile, i + 2]));
  // A tile that is known to be empty counts as nothing there.
  for (const [key, tile] of tiles ?? []) put(key, numbers.get(tile) ?? 0);
  return { cells, head: [x0, y0, w, h, start, 22 - z, 0, 0] };
}
const different = (tiles) => [...new Set(tiles?.values())].filter(Boolean);
// All building tiles in one array: 6 offsets per tile, then the data of each.
function packBuildings(tiles) {
  const names = ["height", "firstRing", "firstPoint", "points", "firstItem", "items"],
    parts = tiles.flatMap((tile) => names.map((name) => tile[name]));
  let at = parts.length;
  const out = new Uint32Array(parts.reduce((sum, p) => sum + p.length, at));
  parts.forEach((part, i) => {
    out[i] = at;
    out.set(new Uint32Array(part.buffer, part.byteOffset, part.length), at);
    at += part.length;
  });
  return out;
}
const withoutNaN = (dem) =>
  dem.some(Number.isNaN) ? dem.map((h) => (Number.isNaN(h) ? NO_DATA : h)) : dem;

// How long one dispatch should take. Longer ones make the desktop stutter, and drivers stop
// those of some seconds.
const TARGET_MS = 60,
  SAMPLES_MIN = 2 ** 18,
  SAMPLES_MAX = 2 ** 28;
// A tracer for the tiles of a coverage run. Throws the reason, for the user, when this device
// cannot do it. An imported canopy raster stays on the CPU. name: of the GPU. samples: how many path
// segments the next run() should have. run(paths) resolves with TRACE numbers per path. Calls
// can overlap, so the GPU has work while the CPU prepares more.
export async function gpuTracer({ a, tiles, wide, layers }) {
  if (layers?.canopy) throw Error("not used with an imported canopy file");
  if (!globalThis.navigator?.gpu) throw Error("this browser has no WebGPU here");
  const adapter = await navigator.gpu.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter) throw Error("the browser offers none, check its graphics acceleration setting");
  const { u, v } = mercator(a),
    whole = [u, v].map((x) => Math.floor(x * WORLD)),
    absent = layers?.absent ?? {},
    grids = [],
    [sharp, coarse, blocks, woods] = [
      tiles,
      wide?.tiles,
      layers?.buildings,
      layers?.trees,
    ].map(different);
  let used = 0;
  for (const args of [
    [tiles, sharp, null, TILE_Z],
    [wide?.tiles, coarse, null, wide?.z ?? 0],
    [layers?.buildings, blocks, absent.buildings, BUILDING_Z],
    [layers?.trees, woods, absent.trees, CANOPY_Z],
    [null, [], absent.surface, SURFACE_Z],
  ]) {
    const grid = placeTiles(...args, used);
    used += grid.cells.length;
    grids.push(grid);
  }
  const data = [
      grids.map((g) => g.cells),
      sharp.map(withoutNaN),
      coarse.map(withoutNaN),
      woods,
      [packBuildings(blocks)],
    ],
    largest = Math.max(
      ...data.map((parts) => parts.reduce((sum, part) => sum + part.byteLength, 0)),
    );
  if (largest > Math.min(adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize))
    throw Error("too little memory for this area");
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  const U = GPUBufferUsage;
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  const params = new ArrayBuffer(32 + 32 * grids.length);
  new Int32Array(params, 0, 2).set(whole);
  new Float32Array(params, 8, 2).set([u * WORLD - whole[0], v * WORLD - whole[1]]);
  new Uint32Array(params, 16, 1)[0] = 13 - (wide?.z ?? 13);
  new Float32Array(params, 20, 1)[0] = wide ? 2 ** (TILE_Z - wide.z) : 0;
  grids.forEach(({ head }, i) => new Int32Array(params, 32 + 32 * i, 8).set(head));
  const upload = (parts, usage) => {
    const size = parts.reduce((sum, part) => sum + part.byteLength, 0),
      buffer = device.createBuffer({ size: Math.max(16, size), usage: usage | U.COPY_DST });
    let at = 0;
    for (const part of parts) {
      if (part.byteLength) device.queue.writeBuffer(buffer, at, part);
      at += part.byteLength;
    }
    return buffer;
  };
  const fixed = [
      upload([new Uint8Array(params)], U.UNIFORM),
      ...data.map((parts) => upload(parts, U.STORAGE)),
    ],
    pipeline = await device.createComputePipelineAsync({
      layout: "auto",
      compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: "main" },
    }),
    errors = [await device.popErrorScope(), await device.popErrorScope()].filter(Boolean);
  if (errors.length) {
    device.destroy();
    throw Error(errors[0].message);
  }
  let free = 0; // when the GPU finished its last work
  const { vendor, architecture, description } = adapter.info ?? {};
  const tracer = {
    name: description || [vendor, architecture].filter(Boolean).join(" ") || "unknown",
    waited: 0, // ms calculate() had nothing to do but wait for the GPU
    samples: 2 ** 21,
    async run(paths) {
      const count = paths.length / PATH,
        bytes = count * TRACE * 4,
        segments = paths.reduce((sum, x, i) => (i % PATH === 3 ? sum + x : sum), 0),
        input = upload([paths], U.STORAGE),
        out = device.createBuffer({ size: bytes, usage: U.STORAGE | U.COPY_SRC }),
        read = device.createBuffer({ size: bytes, usage: U.MAP_READ | U.COPY_DST });
      try {
        device.pushErrorScope("validation");
        const group = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [...fixed, input, out].map((buffer, binding) => ({
              binding,
              resource: { buffer },
            })),
          }),
          encoder = device.createCommandEncoder(),
          pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(count / 64));
        pass.end();
        encoder.copyBufferToBuffer(out, 0, read, 0, bytes);
        const submitted = performance.now();
        device.queue.submit([encoder.finish()]);
        const problem = device.popErrorScope();
        await read.mapAsync(GPUMapMode.READ);
        const now = performance.now(),
          ms = now - Math.max(submitted, free);
        free = now;
        if (await problem) throw Error("GPU validation failed");
        // Only a full batch tells whether a larger one is fine.
        if (ms > TARGET_MS || segments > tracer.samples / 2)
          tracer.samples = Math.max(
            SAMPLES_MIN,
            Math.min(
              SAMPLES_MAX,
              tracer.samples * Math.max(0.25, Math.min(2, TARGET_MS / Math.max(ms, 1))),
            ),
          );
        return finished(new Float32Array(read.getMappedRange().slice(0)));
      } finally {
        for (const buffer of [input, out, read]) buffer.destroy();
      }
    },
    destroy: () => device.destroy(),
  };
  return tracer;
}
