// Longley-Rice: the Irregular Terrain Model (ITM) of NTIA, point-to-point mode.
//
// Ported to JavaScript on 2026-12-23 from the official C++ version by NTIA,
// https://github.com/NTIA/itm at commit 62168e6. Changes: only the reference attenuation is
// calculated, without the variability by climate, time, location and situation, and the
// effective Earth radius is an input. NTIA provides the original "AS IS", without warranty.
// tests/itm.test.mjs compares this file with results of the original.
//
// The formulas and constants are those of the original, with its function names.
const GAMMA_A = 157e-9, // curvature of the actual Earth in 1/m, as the model has it
  // Average land, the same as in diffraction.mjs.
  EPSILON = 22,
  SIGMA = 0.003,
  dim = (x, y) => Math.max(0, x - y);

const abs = ([re, im]) => Math.hypot(re, im),
  divide = ([a, b], [c, d]) => {
    const q = c * c + d * d;
    return [(a * c + b * d) / q, (b * c - a * d) / q];
  },
  squareRoot = (z) => {
    const re = Math.sqrt((abs(z) + z[0]) / 2);
    return [re, z[1] / (2 * re)]; // for a positive real part
  };
function groundImpedance(mhz, vertical, epsilon, sigma) {
  const ground = [epsilon, (18000 * sigma) / mhz],
    z = squareRoot([ground[0] - 1, ground[1]]);
  return vertical ? divide(z, ground) : z;
}

// Heights z are evenly spaced by `spacing` metres, from the first to the second antenna.
function linearLeastSquaresFit(z, spacing, from, to) {
  const n = z.length - 1;
  let start = Math.trunc(dim(from / spacing, 0)),
    end = n - Math.trunc(dim(n, to / spacing));
  if (end <= start) {
    start = Math.trunc(dim(start, 1));
    end = n - Math.trunc(dim(n, end + 1));
  }
  const length = end - start;
  let middle = -0.5 * length;
  const last = end + middle;
  let sum = 0.5 * (z[start] + z[end]),
    scaled = 0.5 * (z[start] - z[end]) * middle;
  for (let i = 2; i <= length; i++) {
    start++;
    middle++;
    sum += z[start];
    scaled += z[start] * middle;
  }
  sum /= length;
  scaled = (scaled * 12) / ((length * length + 2) * length);
  return [sum - scaled * last, sum + scaled * (n - last)];
}
// Terrain irregularity: the range between the 10% and 90% heights around a fitted line.
function computeDeltaH(z, spacing, from, to) {
  const np = z.length - 1;
  let start = from / spacing,
    end = to / spacing;
  if (end - start < 2) return 0;
  const p10 = Math.min(Math.max(4, Math.trunc(0.1 * (end - start + 8))), 25),
    n = 10 * p10 - 5,
    p90 = n - p10,
    stride = (end - start) / (n - 1),
    s = [];
  let i = Math.trunc(start);
  start -= i + 1;
  for (let j = 0; j < n; j++) {
    while (start > 0 && i + 1 < np) {
      start--;
      i++;
    }
    s.push(z[i + 1] + (z[i + 1] - z[i]) * start);
    start += stride;
  }
  const [first, last] = linearLeastSquaresFit(s, 1, 0, n - 1),
    slope = (last - first) / (n - 1),
    sorted = s.map((h, j) => h - first - slope * j).sort((a, b) => b - a);
  return (sorted[p10 - 1] - sorted[p90]) / (1 - 0.8 * Math.exp(-(to - from) / 50e3));
}
function findHorizons(z, spacing, ae, h) {
  const n = z.length - 1,
    d = n * spacing,
    a = z[0] + h[0],
    b = z[n] + h[1],
    theta = [(b - a) / d - d / (2 * ae), (a - b) / d - d / (2 * ae)],
    reach = [d, d];
  let near = 0,
    far = d;
  for (let i = 1; i < n; i++) {
    // Added up like the original: later steps round these distances to whole samples.
    near += spacing;
    far -= spacing;
    const fromA = (z[i] - a) / near - near / (2 * ae),
      fromB = (z[i] - b) / far - far / (2 * ae);
    if (fromA > theta[0]) [theta[0], reach[0]] = [fromA, near];
    if (fromB > theta[1]) [theta[1], reach[1]] = [fromB, far];
  }
  return { theta, reach };
}
// What the model needs to know of the terrain: horizon angles in radians, horizon distances,
// effective antenna heights and terrain irregularity in metres.
function quickPfl(z, spacing, ae, h) {
  const n = z.length - 1,
    d = n * spacing,
    { theta, reach } = findHorizons(z, spacing, ae, h),
    from = Math.min(15 * h[0], 0.1 * reach[0]),
    to = d - Math.min(15 * h[1], 0.1 * reach[1]),
    deltaH = computeDeltaH(z, spacing, from, to);
  let he;
  if (reach[0] + reach[1] > 1.5 * d) {
    // Line of sight: horizons as over average terrain of this irregularity.
    const [a, b] = linearLeastSquaresFit(z, spacing, from, to),
      horizon = (h) =>
        Math.sqrt(2 * h * ae) * Math.exp(-0.07 * Math.sqrt(deltaH / Math.max(h, 5)));
    he = [h[0] + dim(z[0], a), h[1] + dim(z[n], b)];
    let both = horizon(he[0]) + horizon(he[1]);
    if (both <= d) he = he.map((h) => h * (d / both) ** 2);
    for (const i of [0, 1]) {
      const smooth = Math.sqrt(2 * he[i] * ae);
      reach[i] = horizon(he[i]);
      theta[i] = (0.65 * deltaH * (smooth / reach[i] - 1) - 2 * he[i]) / smooth;
    }
  } else {
    const [a] = linearLeastSquaresFit(z, spacing, from, 0.9 * reach[0]),
      [, b] = linearLeastSquaresFit(z, spacing, d - 0.9 * reach[1], to);
    he = [h[0] + dim(z[0], a), h[1] + dim(z[n], b)];
  }
  return { d, theta, reach, he, deltaH };
}

const terrainRoughness = (d, deltaH) => deltaH * (1 - 0.8 * Math.exp(-d / 50e3)),
  sigmaH = (deltaH) => 0.78 * deltaH * Math.exp(-0.5 * deltaH ** 0.25),
  fresnelIntegral = (v2) =>
    v2 < 5.76
      ? 6.02 + 9.11 * Math.sqrt(v2) - 1.27 * v2
      : 12.953 + 10 * Math.log10(v2);

function heightFunction(x, K) {
  if (x < 200) {
    const w = -Math.log(K);
    if (K < 1e-5 || x * w ** 3 > 5495) return x > 1 ? 17.372 * Math.log(x) - 117 : -117;
    return (2.5e-5 * x ** 2) / K - 8.686 * w - 15;
  }
  const high = 0.05751 * x - 4.343 * Math.log(x);
  if (x >= 2000) return high;
  const w = 0.0134 * x * Math.exp(-0.005 * x);
  return (1 - w) * high + w * (17.372 * Math.log(x) - 117);
}
function smoothEarthDiffraction(d, { mhz, ae, thetaLos, reach, he, impedance }) {
  const theta = d / ae - thetaLos,
    radii = [
      (d - reach[0] - reach[1]) / theta,
      (0.5 * reach[0] ** 2) / he[0],
      (0.5 * reach[1] ** 2) / he[1],
    ],
    km = [(radii[0] * theta) / 1000, reach[0] / 1000, reach[1] / 1000],
    C0 = radii.map((a) => (((4 / 3) * 6370e3) / a) ** (1 / 3)),
    K = C0.map((c) => (0.017778 * c * mhz ** (-1 / 3)) / abs(impedance)),
    x = km.map((d, i) => (1.607 - K[i]) * C0[i] ** 2 * mhz ** (1 / 3) * d),
    total = x[0] + x[1] + x[2];
  return (
    0.05751 * total -
    10 * Math.log10(total) -
    heightFunction(x[1], K[1]) -
    heightFunction(x[2], K[2]) -
    20
  );
}
function knifeEdgeDiffraction(d, { mhz, ae, thetaLos, reach }) {
  const theta = d / ae - thetaLos,
    beyond = d - reach[0] - reach[1],
    v = (r) => (0.0795775 * (mhz / 47.7) * theta ** 2 * r * beyond) / (beyond + r);
  return fresnelIntegral(v(reach[0])) + fresnelIntegral(v(reach[1]));
}
function diffractionLoss(d, path) {
  const { mhz, ae, h, he, reach, deltaH, thetaLos, smooth } = path,
    sigma = sigmaH(terrainRoughness(smooth, deltaH)),
    clutter = Math.min(15, 5 * Math.log10(1 + 1e-5 * h[0] * h[1] * mhz * sigma)),
    product = h[0] * h[1],
    term = Math.sqrt(1 + (he[0] * he[1] - product) / (product + 10)),
    q =
      (term + (-thetaLos * ae + reach[0] + reach[1]) / d) *
      Math.min((terrainRoughness(d, deltaH) * mhz) / 47.7, 6283.2),
    w = 25.1 / (25.1 + Math.sqrt(q));
  return w * smoothEarthDiffraction(d, path) + (1 - w) * knifeEdgeDiffraction(d, path) + clutter;
}
function lineOfSightLoss(d, { mhz, he, deltaH, smooth, impedance: [re, im] }, slope, start) {
  const wave = mhz / 47.7,
    both = he[0] + he[1],
    sin = both / Math.hypot(d, both),
    rough = Math.exp(
      -Math.min(10, wave * sigmaH(terrainRoughness(d, deltaH)) * sin),
    );
  let reflected = divide([sin - re, -im], [sin + re, im]).map((x) => x * rough);
  const q = reflected[0] ** 2 + reflected[1] ** 2;
  if (q < 0.25 || q < sin) reflected = reflected.map((x) => x * Math.sqrt(sin / q));
  let phase = (wave * 2 * he[0] * he[1]) / d;
  if (phase > Math.PI / 2) phase = Math.PI - (Math.PI / 2) ** 2 / phase;
  const twoRay =
      -10 *
      Math.log10(
        (Math.cos(phase) + reflected[0]) ** 2 + (reflected[1] - Math.sin(phase)) ** 2,
      ),
    w = 1 / (1 + (mhz * deltaH) / Math.max(10e3, smooth));
  return w * twoRay + (1 - w) * (slope * d + start);
}

export function h0Function(r, eta) {
  const curve = (j) =>
    10 *
    Math.log10(
      1 + [25, 80, 177, 395, 705][j] / r ** 4 + [24, 45, 68, 80, 105][j] / r ** 2,
    );
  eta = Math.min(Math.max(eta, 1), 5);
  const i = Math.trunc(eta),
    q = eta - i;
  return q ? (1 - q) * curve(i - 1) + q * curve(i) : curve(i - 1);
}
// before: the H0 of the previous call, below 0 for the first one. Returns the loss and H0.
function troposcatterLoss(d, { mhz, ae, theta, thetaLos, reach, he, ns }, before) {
  const wave = mhz / 47.7;
  let H0 = before;
  if (!(before > 15)) {
    let ad = reach[0] - reach[1],
      rr = he[1] / he[0];
    if (ad < 0) {
      ad = -ad;
      rr = 1 / rr;
    }
    const angle = theta[0] + theta[1] + d / ae,
      r1 = 2 * wave * angle * he[0],
      r2 = 2 * wave * angle * he[1];
    if (r1 < 0.2 && r2 < 0.2) return [1001, before];
    let s = (d - ad) / (d + ad);
    const q = Math.min(Math.max(0.1, rr / s), 10);
    s = Math.max(0.1, s);
    const crossing = ((d - ad) * (d + ad) * angle * 0.25) / d,
      eta =
        (crossing / 1.7556e3) *
        (1 +
          (0.031 - ns * 2.32e-3 + ns ** 2 * 5.67e-6) *
            Math.exp(-(Math.min(1.7, crossing / 8e3) ** 6))),
      H00 = (h0Function(r1, eta) + h0Function(r2, eta)) / 2,
      delta = Math.min(
        H00,
        6 * (0.6 - Math.log10(Math.max(eta, 1))) * Math.log10(s) * Math.log10(q),
      );
    H0 = Math.max(H00 + delta, 0);
    if (eta < 1)
      H0 =
        eta * H0 +
        (1 - eta) *
          10 *
          Math.log10(
            (((1 + Math.SQRT2 / r1) * (1 + Math.SQRT2 / r2)) ** 2 * (r1 + r2)) /
              (r1 + r2 + 2 * Math.SQRT2),
          );
    if (H0 > 15 && before >= 0) H0 = before;
  }
  const th = d / ae - thetaLos,
    td = th * d,
    [a, b, c] =
      td <= 10e3
        ? [133.4, 0.332e-3, -10]
        : td <= 70e3
          ? [104.6, 0.212e-3, -2.5]
          : [71.8, 0.157e-3, 5];
  return [
    a +
      b * td +
      c * Math.log10(td) +
      10 * Math.log10(wave * 47.7 * th ** 4) -
      0.1 * (ns - 301) * Math.exp(-td / 40e3) +
      H0,
    H0,
  ];
}

// Loss above free space in dB over a path, or null outside the limits of the model: 1 to
// 2000 km, 20 MHz to 20 GHz, antennas 0.5 to 3000 m above ground, k about 1.12 to 1.76.
// heights: ground in metres, evenly spaced by `spacing` metres. h: antenna heights above the
// ends. ae: effective Earth radius in metres.
// Returns { loss, mode, unusual }. mode: "sight", "diffraction" or "scatter". unusual: the
// path is outside the range the model was made for, so the loss is less certain.
export function longleyRice(
  heights,
  spacing,
  h,
  hz,
  ae,
  { vertical = true, epsilon = EPSILON, sigma = SIGMA } = {},
) {
  const mhz = hz / 1e6,
    // The model has one refractivity for the Earth radius and for scatter.
    ns = 179.3 * Math.log((1 - 1 / (ae * GAMMA_A)) / 0.04665),
    length = (heights.length - 1) * spacing;
  if (
    heights.length < 3 ||
    !(length >= 1e3 && length <= 2000e3) ||
    !(mhz >= 20 && mhz <= 20000) ||
    !h.every((h) => h >= 0.5 && h <= 3000) ||
    !(ns >= 150 && ns <= 400)
  )
    return null;
  const impedance = groundImpedance(mhz, vertical, epsilon, sigma);
  if (impedance[0] <= Math.abs(impedance[1])) return null;
  const terrain = quickPfl(heights, spacing, ae, h),
    { d, theta, reach, he } = terrain,
    smooth = he.map((h) => Math.sqrt(2 * h * ae)),
    both = reach[0] + reach[1],
    path = {
      ...terrain,
      mhz,
      ae,
      h,
      ns,
      impedance,
      smooth: smooth[0] + smooth[1],
      thetaLos: -Math.max(theta[0] + theta[1], -both / ae),
    },
    scale = (ae ** 2 / mhz) ** (1 / 3),
    unusual =
      ns < 250 ||
      mhz < 40 ||
      mhz > 10000 ||
      d > 1000e3 ||
      d < Math.abs(he[0] - he[1]) / 0.2 ||
      [0, 1].some(
        (i) =>
          h[i] < 1 ||
          h[i] > 1000 ||
          Math.abs(theta[i]) > 0.2 ||
          reach[i] < 0.1 * smooth[i] ||
          reach[i] > 3 * smooth[i],
      ),
    answer = (loss, mode) =>
      Number.isFinite(loss) ? { loss: Math.max(0, loss), mode, unusual } : null;

  // Diffraction is a straight line through the losses at two distances beyond the horizon.
  const d3 = Math.max(path.smooth, both + 5 * scale),
    d4 = d3 + 10 * scale,
    a3 = diffractionLoss(d3, path),
    slope = (diffractionLoss(d4, path) - a3) / (d4 - d3),
    start = a3 - slope * d3;

  if (d < path.smooth) {
    const end = path.smooth,
      atEnd = end * slope + start,
      sight = (d) => lineOfSightLoss(d, path, slope, start);
    let d0 = 0.04 * mhz * he[0] * he[1],
      d1;
    if (start >= 0) {
      d0 = Math.min(d0, 0.5 * both);
      d1 = d0 + 0.25 * (both - d0);
    } else d1 = Math.max(-start / slope, 0.25 * both);
    const a1 = sight(d1);
    let k1 = 0,
      k2 = 0,
      fitted = false;
    if (d0 < d1) {
      const a0 = sight(d0),
        q = Math.log(end / d0);
      k2 = Math.max(
        0,
        ((end - d0) * (a1 - a0) - (d1 - d0) * (atEnd - a0)) /
          ((end - d0) * Math.log(d1 / d0) - (d1 - d0) * q),
      );
      fitted = start > 0 || k2 > 0;
      if (fitted) {
        k1 = (atEnd - a0 - k2 * q) / (end - d0);
        if (k1 < 0) {
          k1 = 0;
          k2 = dim(atEnd, a0) / q;
          if (k2 === 0) k1 = slope;
        }
      }
    }
    if (!fitted) {
      k1 = dim(atEnd, a1) / (end - d1) || slope;
      k2 = 0;
    }
    return answer(atEnd - k1 * (end - d) - k2 * Math.log(end / d), "sight");
  }

  const d5 = both + 200e3,
    d6 = both + 400e3,
    [a6, H0] = troposcatterLoss(d6, path, -1),
    [a5] = troposcatterLoss(d5, path, H0);
  if (a5 < 1000) {
    const slow = (a6 - a5) / 200e3,
      change = Math.max(
        path.smooth,
        both + 1.088 * scale * Math.log(mhz),
        (a5 - start - slow * d5) / (slope - slow),
      );
    if (d > change) return answer(slope * change + start + slow * (d - change), "scatter");
  }
  return answer(slope * d + start, "diffraction");
}
