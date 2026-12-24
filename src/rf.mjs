import { RAY, obstruction, reduceProfiles, refractivity, treeReach } from "./diffraction.mjs?v=beams";
import { longleyRice } from "./itm.mjs?v=beams";
export const R = 6371008.8,
  C = 299792458;
export const rad = (d) => (d * Math.PI) / 180,
  deg = (r) => (r * 180) / Math.PI;
export const clamp = (v, l, h) => Math.max(l, Math.min(h, v));
export function distance(a, b) {
  const p = rad(a.lat),
    q = rad(b.lat),
    dl = rad(b.lon - a.lon),
    dp = q - p;
  return (
    2 *
    R *
    Math.asin(
      Math.sqrt(
        clamp(
          Math.sin(dp / 2) ** 2 +
            Math.cos(p) * Math.cos(q) * Math.sin(dl / 2) ** 2,
          0,
          1,
        ),
      ),
    )
  );
}
export function bearing(a, b) {
  const p = rad(a.lat),
    q = rad(b.lat),
    d = rad(b.lon - a.lon);
  return (
    (deg(
      Math.atan2(
        Math.sin(d) * Math.cos(q),
        Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(d),
      ),
    ) +
      360) %
    360
  );
}
export function interpolate(a, b, t) {
  let dl = ((b.lon - a.lon + 540) % 360) - 180;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lon: ((a.lon + dl * t + 540) % 360) - 180,
  };
}
export function fspl(d, f) {
  if (!(d > 0 && f > 0)) return NaN;
  return 20 * Math.log10((4 * Math.PI * d * f) / C);
}
export function profilePoints(a, b, step) {
  let d = distance(a, b),
    n = clamp(Math.ceil(d / step), 1, 4096);
  return Array.from({ length: n + 1 }, (_, i) => ({
    ...interpolate(a, b, i / n),
    d: (d * i) / n,
  }));
}
export function altitude(s, h) {
  return s.reference === "AMSL" ? s.agl : h + s.agl;
}
// Elevation angle towards an antenna `rise` metres higher at ground distance d. The Earth
// curves away below the horizon, less so with refraction (k), which lowers both ends.
export function elevation(rise, d, k) {
  return deg(Math.atan2(rise, d) - d / (2 * k * R));
}
// Direction of the antenna peak of station s, antenna altitude z in metres, as { azimuth, tilt }
// in degrees. s.track turns the antenna towards a followed station: `at` is its antenna
// { lat, lon, z }. `both` includes elevation, otherwise the tilt of the station is kept. Two
// stations at one place have no direction.
export function aim(s, z, k) {
  const { azimuth, tilt, track } = s;
  if (!track) return { azimuth, tilt };
  const { at } = track,
    d = distance(s, at);
  if (d < 1) return { azimuth, tilt };
  return {
    azimuth: bearing(s, at),
    tilt: track.both ? elevation(at.z - z, d, k) : tilt,
  };
}
// False for an isotropic antenna, which has its full gain in every direction, and for a
// directional one without roll-off in both planes.
export function hasBeam(s) {
  return s.antenna !== "isotropic" && (s.beamH > 0 || s.beamV > 0);
}
// Pattern loss in dB of antenna a, with its peak at `peak`, towards b. beamH and beamV are
// full half-power widths in degrees in the horizontal and vertical plane of the antenna, 0
// for no roll-off in that plane. The whole pattern tilts with the antenna. Horizontal angles
// shrink with the cosine of the vertical one, like distances between meridians, so the loss
// does not jump where a direction passes straight above or below the antenna.
export function beamLoss(a, b, elevationAngle, peak = a) {
  if (!hasBeam(a)) return 0;
  const az = rad(bearing(a, b) - peak.azimuth),
    tilt = rad(peak.tilt),
    el = rad(elevationAngle),
    ahead = Math.cos(el) * Math.cos(az),
    up = Math.sin(el),
    side = Math.cos(el) * Math.sin(az);
  const forward = ahead * Math.cos(tilt) + up * Math.sin(tilt),
    level = Math.hypot(side, forward), // cosine of the vertical angle
    v = deg(Math.atan2(up * Math.cos(tilt) - ahead * Math.sin(tilt), level)),
    h = deg(Math.atan2(side, forward)) * level;
  return patternLoss(a, h, v);
}
// Loss in dB at h and v degrees off the peak in the two planes, at most 30.
export function patternLoss({ beamH, beamV }, h, v) {
  const part = (angle, width) => (width ? 12 * (angle / width) ** 2 : 0);
  return Math.min(30, part(h, beamH) + part(v, beamV));
}
// Peak gain in dBi of the pattern above without losses: the power of an isotropic antenna over
// the same power gathered in the beam. Integrates one quarter of the sphere, the others are the
// same. h is already scaled by the cosine of v, so dh dv is the solid angle. The 30 dB limit
// stands for unknown side lobes and is left out: as real power in all directions it would keep
// every narrow beam below 30 dBi.
export function directivity({ beamH, beamV }) {
  const N = 400,
    reach = (width, limit) => (width ? Math.min(limit, width * 2.5) : limit), // to -75 dB
    power = (angle, width) => (width ? 10 ** (-1.2 * (angle / width) ** 2) : 1),
    integral = (width, limit) => {
      const step = reach(width, limit) / N;
      let sum = 0;
      for (let i = 0; i < N; i++) sum += power((i + 0.5) * step, width);
      return sum * step;
    },
    dv = reach(beamV, 90) / N;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const v = (i + 0.5) * dv;
    sum += power(v, beamV) * integral(beamH, 180 * Math.cos(rad(v))) * dv;
  }
  return 10 * Math.log10(Math.PI / (sum * rad(1) ** 2));
}
const derived = []; // the last patterns, because coverage asks for the same ones in every cell
// Peak gain in dBi of the one antenna a station has, the same for TX and RX. A directional
// antenna has the gain of its pattern, others the entered one.
export function antennaGain(s) {
  if (s.antenna !== "directional") return s.gain;
  let found = derived.find((p) => p.beamH === s.beamH && p.beamV === s.beamV);
  if (!found) {
    found = { beamH: s.beamH, beamV: s.beamV, gain: directivity(s) };
    derived.unshift(found);
    derived.length = Math.min(derived.length, 16);
  }
  return found.gain;
}
// Radiated power towards the antenna peak, in dBm.
export function eirp(s) {
  return s.txPower + antennaGain(s);
}
// Gain in dB from the air to the receiver input: antenna, then LNA.
export function receiveGain(s) {
  return antennaGain(s) + s.lnaGain;
}
function geometry(profile, a, b, k) {
  const d = profile.at(-1).d;
  const zA = altitude(a, profile[0].h),
    zB = altitude(b, profile.at(-1).h);
  return {
    d,
    zA,
    zB,
    slant: Math.hypot(d, zB - zA),
    points: profile.map((p) => {
      const t = d ? p.d / d : 0,
        bulge = (p.d * (d - p.d)) / (2 * R * k),
        line = zA + (zB - zA) * t;
      return {
        ...p,
        bulge,
        line,
        clear: line - p.h - bulge - Math.abs(p.obstacle || 0),
      };
    }),
  };
}
// Loss above free space from a to b and back, see diffraction.mjs. points are evenly spaced
// with h (ground), obstacle (roof, or minus the height of a taller tree) and roof (0 or the
// roof below the tree).
function obstructions({ d, zA, zB, points }, a, b, k) {
  const samples = new Float32Array(2 * Math.max(0, points.length - 2)),
    [hzA, hzB] = [a.freq * 1e6, b.freq * 1e6];
  points.slice(1, -1).forEach((p, i) => {
    samples[2 * i] = p.h + (p.roof ?? Math.max(0, p.obstacle || 0));
    samples[2 * i + 1] = p.h + Math.abs(p.obstacle || 0);
  });
  const ray = new Float64Array(RAY);
  ray.set([0, points.length - 1, d, d / (2 * R * k), zA, zB, points[0].h, points.at(-1).h]);
  ray.set([treeReach(hzA), treeReach(hzB)], 8);
  const result = reduceProfiles(samples, ray),
    path = { d, zA, zB, ae: R * k, air: refractivity((a.lat + b.lat) / 2) };
  return [obstruction(result, 0, path, hzA), obstruction(result, 0, path, hzB, true)];
}
// The loss of the terrain by a second model where ground or roofs block the line of sight:
// undefined where they do not, null where that model does not apply. See itm.mjs. The loss
// of trees is not part of it. diffraction: the loss by the first model without scatter. Up to
// the horizon of a smooth Earth, Longley-Rice sees the terrain as roughness and misses a single
// roof or narrow ridge. It does not count there if it finds less loss than this diffraction.
function secondOpinion({ d, zA, zB, points }, hz, k, diffraction) {
  const solid = points.map((p, i) =>
    i && i < points.length - 1 ? p.h + (p.roof ?? Math.max(0, p.obstacle || 0)) : p.h,
  );
  if (!points.some((p, i) => i && i < points.length - 1 && solid[i] + p.bulge > p.line))
    return undefined;
  // Rounded, because the difference can fall just below a limit of the model.
  const heights = [zA - solid[0], zB - solid.at(-1)].map((h) => Math.round(h * 1e6) / 1e6),
    found = longleyRice(solid, d / (points.length - 1), heights, hz, R * k);
  return found?.mode === "sight" && found.loss < diffraction ? null : found;
}
function oneWay(g, a, b, extra, k, reverse) {
  const hz = a.freq * 1e6,
    w = C / hz;
  const start = reverse ? g.zB : g.zA,
    end = reverse ? g.zA : g.zB;
  let clear60 = Infinity,
    blocked = false;
  for (const p of g.points.slice(1, -1)) {
    const r = Math.sqrt((w * p.d * (g.d - p.d)) / g.d);
    if (r > 0) {
      clear60 = Math.min(clear60, p.clear - 0.6 * r);
      if (p.clear < 0) blocked = true;
    }
  }
  const free = fspl(g.slant, hz),
    { solid: diff, trees, depth, scattered, itm } = extra,
    loss = free + diff + trees;
  const el = elevation(end - start, g.d, k);
  const pattern =
    beamLoss(a, b, el, aim(a, start, k)) +
    beamLoss(b, a, elevation(start - end, g.d, k), aim(b, end, k));
  const rx = eirp(a) - loss - pattern + receiveGain(b),
    // The same link with the loss of the second model in place of diffraction and scatter.
    other = itm && {
      ...itm,
      rx: rx + diff - itm.loss,
      margin: rx + diff - itm.loss - b.sensitivity,
      diff: itm.loss,
      loss: free + itm.loss + trees,
    };
  return {
    rx,
    pattern,
    margin: rx - b.sensitivity,
    loss,
    free,
    diff, // ground and roofs: diffraction and scatter in the air
    scattered, // scatter carries more than diffraction
    trees, // added by trees
    depth, // metres of trees on the path
    itm: other, // rx, margin, loss and diff by Longley-Rice, see secondOpinion
    clear60,
    blocked,
    frequency: hz,
    elevation: el,
  };
}
export function link(profile, a, b, { model = "terrain", k = 4 / 3 } = {}) {
  if (
    profile.length < 2 ||
    profile.some((p) => !Number.isFinite(p.h)) ||
    distance(a, b) < 1 ||
    !(k > 0)
  )
    return null;
  const g = geometry(profile, a, b, k);
  if (g.zA < profile[0].h || g.zB < profile.at(-1).h) return null;
  const none = { solid: 0, trees: 0, depth: 0, scattered: false },
    [out, back] = model === "terrain" ? obstructions(g, a, b, k) : [none, none];
  if (model === "terrain") {
    out.itm = secondOpinion(g, a.freq * 1e6, k, out.bent);
    back.itm = a.freq === b.freq ? out.itm : secondOpinion(g, b.freq * 1e6, k, back.bent);
  }
  return {
    g,
    ab: oneWay(g, a, b, out, k, false),
    ba: oneWay(g, b, a, back, k, true),
  };
}
