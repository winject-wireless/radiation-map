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
export function knifeLoss(v) {
  return v <= -0.78
    ? 0
    : 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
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
export function beamLoss(a, b, elevationAngle) {
  if (!a.beam) return 0;
  const az = rad(bearing(a, b) - a.azimuth),
    tilt = rad(a.tilt),
    el = rad(elevationAngle);
  const angle = deg(
    Math.acos(
      clamp(
        Math.sin(tilt) * Math.sin(el) +
          Math.cos(tilt) * Math.cos(el) * Math.cos(az),
        -1,
        1,
      ),
    ),
  );
  return Math.min(30, 12 * (angle / a.beam) ** 2);
}
// Radiated power towards the antenna peak, in dBm.
export function eirp(s) {
  return s.txPower + s.txGain;
}
// Gain in dB from the air to the receiver input: antenna, then LNA.
export function receiveGain(s) {
  return s.rxGain + s.lnaGain;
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
function oneWay(g, a, b, model, k, reverse) {
  const hz = a.freq * 1e6,
    w = C / hz;
  const start = reverse ? g.zB : g.zA,
    end = reverse ? g.zA : g.zB;
  let v = -Infinity,
    clear60 = Infinity,
    blocked = false;
  for (const p of g.points.slice(1, -1)) {
    const r = Math.sqrt((w * p.d * (g.d - p.d)) / g.d);
    if (r > 0) {
      v = Math.max(v, (-Math.SQRT2 * p.clear) / r);
      clear60 = Math.min(clear60, p.clear - 0.6 * r);
      if (p.clear < 0) blocked = true;
    }
  }
  const free = fspl(g.slant, hz),
    diff = model === "terrain" ? knifeLoss(v) : 0,
    loss = free + diff;
  const el = elevation(end - start, g.d, k);
  const pattern =
    beamLoss(a, b, el) + beamLoss(b, a, elevation(start - end, g.d, k));
  const rx = eirp(a) - loss - pattern + receiveGain(b);
  return {
    rx,
    pattern,
    margin: rx - b.sensitivity,
    loss,
    free,
    diff,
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
  return {
    g,
    ab: oneWay(g, a, b, model, k, false),
    ba: oneWay(g, b, a, model, k, true),
  };
}
