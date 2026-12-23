// Loss from terrain, roofs and trees on a path, on top of free space.
//
// Diffraction is the delta-Bullington method of ITU-R P.526 (also P.1812), which accounts
// for several obstacles and for the curved ground. It runs twice: over the solid profile
// (ground and roofs) and over the top profile (with trees). Trees let a part of the signal
// through, by the Weissberger model for the metres of canopy on the path.
//
// Far beyond the horizon the air scatters more signal over the obstacles than bends around
// them. This is the troposcatter part of ITU-R P.1812, combined with the diffraction as there.
// Low antennas get less of it, see lowAntennaLoss().
//
// The work per profile point does not depend on frequency or radios. reduceProfiles() does
// it on the CPU and SHADER on the GPU, with the same numbers. obstruction() does the rest.

import { h0Function } from "./itm.mjs?v=troposcatter";

// A ray is one path: first sample, number of segments, length d in m, d / (2 k R),
// antenna altitudes at both ends, ground elevations at both ends, reach at both
// frequencies (see treeReach), 0, 0. Samples are pairs (solid, top) of elevations in m for
// the points between the ends, evenly spaced.
export const RAY = 12;
// Result per ray: 5 numbers for the solid profile, 5 for the top profile, then the metres of
// trees on the path at both frequencies. The 5 numbers: worst obstruction x sqrt(2 / q),
// steepest slope seen from each end, and the smooth surface below each end.
export const RESULT = 12;
const NONE = -1e20, // no point between the ends. The shader has the number itself: printed
  // from here it would be a whole number too long for WGSL.
  CLEAR = -0.78; // no diffraction loss below this parameter

// Trees count from where they begin to cause diffraction loss, a little below the ray.
export const treeReach = (hz) => CLEAR * Math.sqrt(299792458 / hz);

export const SHADER = `
@group(0) @binding(0) var<storage,read> samples:array<vec2f>;
@group(0) @binding(1) var<storage,read> rays:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> result:array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x;
 if(i*${RESULT}u>=arrayLength(&result)){return;}
 let ray=rays[3u*i];
 let ends=rays[3u*i+1u];
 let reach=rays[3u*i+2u].xy;
 let start=u32(ray.x);
 let n=u32(ray.y);
 let d=ray.z;
 let z=ends.xy;
 let g=ends.zw;
 var solid=array<f32,3>(-1e20,-1e20,-1e20);
 for(var part=0u;part<2u;part++){
  var worst=-1e20;
  var slopeA=-1e20;
  var slopeB=-1e20;
  var height=-1e20;
  var riseA=-1e20;
  var riseB=-1e20;
  var v1=0.0;
  var v2=0.0;
  var last=0.0;
  for(var j=1u;j<=n;j++){
   let t=f32(j)/ray.y;
   var h=g.y-g.x;
   if(j<n){
    h=samples[start+j-1u][part]-g.x;
    let q=d*t*(1.0-t);
    let up=h+g.x+q*ray.w;
    worst=max(worst,(up-mix(z.x,z.y,t))*sqrt(2.0/q));
    slopeA=max(slopeA,(up-z.x)/(d*t));
    slopeB=max(slopeB,(up-z.y)/(d*(1.0-t)));
    let above=h+g.x-mix(z.x,z.y,t);
    height=max(height,above);
    riseA=max(riseA,above/t);
    riseB=max(riseB,above/(1.0-t));
   }
   let before=f32(j-1u)/ray.y;
   v1+=(h+last)/ray.y;
   v2+=(h*(2.0*t+before)+last*(t+2.0*before))/ray.y;
   last=h;
  }
  var a=2.0*v1-v2;
  var b=v2-v1;
  if(height>0.0){
   a-=height*riseA/(riseA+riseB);
   b-=height*riseB/(riseA+riseB);
  }
  let at=i*${RESULT}u+part*5u;
  result[at]=worst;
  result[at+1u]=slopeA;
  result[at+2u]=slopeB;
  result[at+3u]=min(a,0.0)+g.x;
  result[at+4u]=min(b,g.y-g.x)+g.x;
  if(part==0u){solid=array<f32,3>(worst,slopeA,slopeB);}
 }
 let direct=(z.y-z.x)/d;
 var bend=d;
 if(solid[1]>=direct){bend=(z.y-z.x+solid[2]*d)/(solid[1]+solid[2]);}
 var trees=vec2u(0u);
 for(var j=1u;j<n;j++){
  let s=samples[start+j-1u];
  if(s.y<=s.x){continue;}
  let t=f32(j)/ray.y;
  let q=d*t*(1.0-t);
  var path=mix(z.x,z.y,t);
  if(solid[1]>=direct){
   path=select(z.y+solid[2]*d*(1.0-t),z.x+solid[1]*d*t,d*t<=bend);
  }
  let over=(s.y+q*ray.w-path)*sqrt(2.0/q);
  trees+=select(vec2u(0u),vec2u(1u),vec2f(over)>reach);
 }
 result[i*${RESULT}u+10u]=f32(trees.x)*d/ray.y;
 result[i*${RESULT}u+11u]=f32(trees.y)*d/ray.y;
}`;
// The same calculation. Keep both in step, line by line.
export function reduceProfiles(samples, rays) {
  const count = rays.length / RAY,
    result = new Float64Array(count * RESULT);
  for (let i = 0; i < count; i++) {
    const [start, n, d, curve, zA, zB, gA, gB, reachA, reachB] = rays.subarray(
        i * RAY,
        i * RAY + 10,
      ),
      out = i * RESULT;
    for (let part = 0; part < 2; part++) {
      let worst = NONE,
        slopeA = NONE,
        slopeB = NONE,
        height = NONE,
        riseA = NONE,
        riseB = NONE,
        v1 = 0,
        v2 = 0,
        last = 0;
      for (let j = 1; j <= n; j++) {
        const t = j / n;
        let h = gB - gA;
        if (j < n) {
          const z = samples[2 * (start + j - 1) + part],
            q = d * t * (1 - t),
            up = z + q * curve,
            line = zA + (zB - zA) * t,
            above = z - line;
          h = z - gA;
          worst = Math.max(worst, (up - line) * Math.sqrt(2 / q));
          slopeA = Math.max(slopeA, (up - zA) / (d * t));
          slopeB = Math.max(slopeB, (up - zB) / (d * (1 - t)));
          height = Math.max(height, above);
          riseA = Math.max(riseA, above / t);
          riseB = Math.max(riseB, above / (1 - t));
        }
        const before = (j - 1) / n;
        v1 += (h + last) / n;
        v2 += (h * (2 * t + before) + last * (t + 2 * before)) / n;
        last = h;
      }
      // Straight line fitted to the profile, lowered under obstacles above the direct line.
      let a = 2 * v1 - v2,
        b = v2 - v1;
      if (height > 0) {
        a -= (height * riseA) / (riseA + riseB);
        b -= (height * riseB) / (riseA + riseB);
      }
      const at = out + part * 5;
      result[at] = worst;
      result[at + 1] = slopeA;
      result[at + 2] = slopeB;
      result[at + 3] = Math.min(a, 0) + gA;
      result[at + 4] = Math.min(b, gB - gA) + gA;
    }
    // Trees on the ray, which bends over solid obstacles at the Bullington point.
    const slopeA = result[out + 1],
      slopeB = result[out + 2],
      bent = slopeA >= (zB - zA) / d,
      bend = bent ? (zB - zA + slopeB * d) / (slopeA + slopeB) : d;
    let treesA = 0,
      treesB = 0;
    for (let j = 1; j < n; j++) {
      const solid = samples[2 * (start + j - 1)],
        top = samples[2 * (start + j - 1) + 1];
      if (top <= solid) continue;
      const t = j / n,
        q = d * t * (1 - t),
        path = !bent
          ? zA + (zB - zA) * t
          : d * t <= bend
            ? zA + slopeA * d * t
            : zB + slopeB * d * (1 - t),
        over = (top + q * curve - path) * Math.sqrt(2 / q);
      if (over > reachA) treesA++;
      if (over > reachB) treesB++;
    }
    result[out + 10] = (treesA * d) / n;
    result[out + 11] = (treesB * d) / n;
  }
  return result;
}

// ITU-R P.526 single knife edge.
export function knifeLoss(v) {
  return v <= CLEAR
    ? 0
    : 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
}
// Bullington loss from the knife-edge loss and the path length in m.
const bullington = (edge, d) => edge + (1 - Math.exp(-edge / 6)) * (10 + 0.02e-3 * d);

// Smallest clearance in m between the ray and a smooth curved Earth, and its distance from
// the first antenna. For paths within the horizon. h1, h2: antenna heights, ae: Earth radius.
function smoothClearance(d, h1, h2, ae) {
  const c = (h1 - h2) / (h1 + h2),
    m = (d * d) / (4 * ae * (h1 + h2)),
    x = Math.max(-1, Math.min(1, 1.5 * c * Math.sqrt((3 * m) / (m + 1) ** 3))),
    b =
      2 *
      Math.sqrt((m + 1) / (3 * m)) *
      Math.cos(Math.PI / 3 + Math.acos(x) / 3),
    d1 = (d / 2) * (1 + b),
    d2 = d - d1;
  return {
    d1,
    d2,
    clear: ((h1 - d1 ** 2 / (2 * ae)) * d2 + (h2 - d2 ** 2 / (2 * ae)) * d1) / d,
  };
}
// First term of the residue series over average land, vertical polarization.
function firstTerm(d, h1, h2, ae, hz) {
  const f = hz / 1e9,
    a = ae / 1000,
    epsilon = 22,
    s = (18 * 0.003) / f, // conductivity 0.003 S/m
    K =
      0.036 *
      (a * f) ** (-1 / 3) *
      ((epsilon - 1) ** 2 + s * s) ** -0.25 *
      Math.sqrt(epsilon ** 2 + s * s),
    beta = (1 + 1.6 * K ** 2 + 0.67 * K ** 4) / (1 + 4.5 * K ** 2 + 1.53 * K ** 4),
    X = (21.88 * beta * (f / a ** 2) ** (1 / 3) * d) / 1000,
    F =
      X >= 1.6
        ? 11 + 10 * Math.log10(X) - 17.6 * X
        : -20 * Math.log10(X) - 5.6488 * X ** 1.425,
    G = (h) => {
      const B = beta * 0.9575 * beta * (f ** 2 / a) ** (1 / 3) * h;
      return Math.max(
        2 + 20 * Math.log10(K),
        B > 2
          ? 17.6 * Math.sqrt(B - 1.1) - 5 * Math.log10(B - 1.1) - 8
          : 20 * Math.log10(B + 0.1 * B ** 3),
      );
    };
  return -F - G(h1) - G(h2);
}
// What the ground adds to the Bullington loss: spherical-Earth loss above the Bullington
// loss of the same smooth path. Matters for low antennas.
function groundLoss(d, h1, h2, ae, hz) {
  const w = 299792458 / hz,
    horizon = Math.sqrt(2 * ae) * (Math.sqrt(h1) + Math.sqrt(h2));
  let sphere, v;
  if (d < horizon) {
    const { d1, d2, clear } = smoothClearance(d, h1, h2, ae),
      needed = 0.552 * Math.sqrt((d1 * d2 * w) / d);
    if (clear > needed) return 0;
    const reduced = 0.5 * (d / (Math.sqrt(h1) + Math.sqrt(h2))) ** 2;
    sphere = (1 - clear / needed) * Math.max(0, firstTerm(d, h1, h2, reduced, hz));
    v = -clear * Math.sqrt((2 * d) / (w * d1 * d2));
  } else {
    sphere = firstTerm(d, h1, h2, ae, hz);
    const s1 = d / (2 * ae) - Math.sqrt((2 * h1) / ae),
      s2 = d / (2 * ae) - Math.sqrt((2 * h2) / ae),
      at = (h2 - h1 + s2 * d) / (s1 + s2);
    v =
      (h1 + s1 * at - (h1 * (d - at) + h2 * at) / d) *
      Math.sqrt((2 * d) / (w * at * (d - at)));
  }
  return Math.max(0, sphere - bullington(knifeLoss(v), d));
}
// Sea-level refractivity of the air in N-units by latitude. P.1812 reads it from a world map.
// This is a straight line between the reference atmospheres of ITU-R P.835 (low, middle and
// high latitude, mean of summer and winter). Deserts are lower, humid coasts can be higher.
const AIR = [
  [15, 374],
  [35, 331],
  [60, 320],
];
export function refractivity(lat) {
  const x = Math.abs(lat);
  if (x <= AIR[0][0]) return AIR[0][1];
  for (let i = 1; i < AIR.length; i++) {
    const [[x0, n0], [x1, n1]] = [AIR[i - 1], AIR[i]];
    if (x < x1) return n0 + ((n1 - n0) * (x - x0)) / (x1 - x0);
  }
  return AIR.at(-1)[1];
}
// Troposcatter loss of ITU-R P.1812 for half of the time, in dB above free space, which
// takes the distance out of it. angle: between the rays from both antennas to their horizons,
// in rad. air: refractivity in N-units.
export function scatterLoss(angle, hz, air) {
  const f = hz / 1e9;
  return (
    190.1 - 92.45 + 5 * Math.log10(f) - 2.5 * Math.log10(f / 2) ** 2 + 573 * angle - 0.15 * air
  );
}
// What low antennas lose at scatter, in dB: near the horizon the ground takes away the signal
// at grazing angles. P.1812 leaves it out, so scatter would start at full strength right behind
// the horizon. This is the frequency gain function of NBS Technical Note 101 as Longley-Rice has
// it, without its small correction for unequal paths. crossing: height in m where the rays meet.
export function lowAntennaLoss(angle, crossing, heights, hz, air) {
  const [r1, r2] = heights.map((h) => ((4 * Math.PI * hz) / 299792458) * angle * h),
    eta =
      (crossing / 1755.6) *
      (1 +
        (0.031 - air * 2.32e-3 + air ** 2 * 5.67e-6) *
          Math.exp(-(Math.min(1.7, crossing / 8e3) ** 6))),
    high = (h0Function(r1, eta) + h0Function(r2, eta)) / 2;
  if (eta >= 1) return high;
  const low =
    10 *
    Math.log10(
      (((1 + Math.SQRT2 / r1) * (1 + Math.SQRT2 / r2)) ** 2 * (r1 + r2)) /
        (r1 + r2 + 2 * Math.SQRT2),
    );
  return Math.max(0, eta * high + (1 - eta) * low);
}
// Loss in dB for the 5 numbers of one profile: with scatter, by diffraction only, and whether
// most of the signal is scattered. Without path.air there is no scatter.
function terrainLoss(r, at, path, hz) {
  const { d, zA, zB, air } = path,
    bent = diffraction(r, at, path, hz),
    // Angles of both rays above the direct line. The slopes include the curved ground.
    up = r[at + 1] - (zB - zA) / d,
    down = r[at + 2] + (zB - zA) / d;
  if (!air || !(up > 0 && down > 0)) return { loss: bent, bent, scattered: false };
  const angle = up + down,
    scatter =
      scatterLoss(angle, hz, air) +
      lowAntennaLoss(angle, (d * up * down) / angle, smoothHeights(r, at, path), hz, air),
    best = Math.min(bent, scatter);
  return {
    loss: best - 5 * Math.log10(1 + 10 ** (-0.2 * Math.abs(bent - scatter))),
    bent,
    scattered: scatter < bent,
  };
}
// Antenna heights above the smooth surface. One on the ground still has about a centimetre.
const smoothHeights = (r, at, { zA, zB }) => [
  Math.max(0.01, zA - r[at + 3]),
  Math.max(0.01, zB - r[at + 4]),
];
// Delta-Bullington loss in dB for the 5 numbers of one profile.
function diffraction(r, at, path, hz) {
  const { d, zA, zB, ae } = path;
  const w = 299792458 / hz,
    slopeA = r[at + 1],
    slopeB = r[at + 2];
  let v = r[at] / Math.sqrt(w);
  if (slopeA >= (zB - zA) / d) {
    const x = (zB - zA + slopeB * d) / (slopeA + slopeB);
    v =
      (zA + slopeA * x - (zA * (d - x) + zB * x) / d) *
      Math.sqrt((2 * d) / (w * x * (d - x)));
  }
  const [h1, h2] = smoothHeights(r, at, path);
  return bullington(knifeLoss(v), d) + groundLoss(d, h1, h2, ae, hz);
}
// Weissberger's modified exponential decay for trees in leaf, in dB. Made for 230 MHz to
// 95 GHz and up to 400 m. Deeper woods lose more than that, so the way over them counts.
export function foliageLoss(depth, hz) {
  const f = (hz / 1e9) ** 0.284;
  return depth < 14 ? 0.45 * f * depth : 1.33 * f * depth ** 0.588;
}
// Losses in dB above free space at one frequency from the result of ray i. second: use the
// second frequency of the ray. path: { d, zA, zB, ae, air }, air from refractivity().
// Returns { solid, trees, depth, scattered, bent }: loss of ground and roofs with scatter in
// the air, what trees add, the metres of trees on the path, whether scatter carries most, and
// the loss of ground and roofs by diffraction only.
// Signals over and through the trees add up in power. The sum lies between no trees (thin
// canopy) and solid trees (deep canopy).
export function obstruction(result, i, path, hz, second = false) {
  const at = i * RESULT,
    { loss: solid, bent, scattered } = terrainLoss(result, at, path, hz),
    depth = result[at + (second ? 11 : 10)];
  if (!(depth > 0)) return { solid, trees: 0, depth: 0, scattered, bent };
  const over = 10 ** (Math.min(0, solid - terrainLoss(result, at + 5, path, hz).loss) / 10),
    through = 10 ** (-foliageLoss(depth, hz) / 10);
  return {
    solid,
    trees: -10 * Math.log10(over + through * (1 - over)) || 0,
    depth,
    scattered,
    bent,
  };
}
