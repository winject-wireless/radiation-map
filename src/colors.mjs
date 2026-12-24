// Color palettes for the map layers, as evenly spaced stops from the lowest to the highest value.
export const PALETTES = {
  signal: [
    [113, 48, 160],
    [228, 96, 91],
    [251, 210, 111],
    [91, 218, 157],
  ],
  terrain: [
    [36, 91, 156],
    [69, 176, 193],
    [136, 202, 117],
    [238, 210, 110],
    [194, 124, 68],
    [151, 101, 115],
    [255, 255, 255],
  ],
  // Turbo: the most different colors, so the smallest steps stay visible.
  rainbow: [
    [48, 18, 59],
    [69, 89, 203],
    [62, 155, 254],
    [25, 213, 205],
    [70, 248, 132],
    [164, 252, 60],
    [225, 221, 55],
    [254, 164, 49],
    [240, 91, 18],
    [195, 37, 3],
    [122, 4, 3],
  ],
  // Even steps in brightness, also for color-blind users.
  viridis: [
    [68, 1, 84],
    [72, 36, 117],
    [65, 68, 135],
    [53, 95, 141],
    [42, 120, 142],
    [33, 145, 140],
    [34, 168, 132],
    [68, 191, 112],
    [122, 209, 81],
    [189, 223, 38],
    [253, 231, 37],
  ],
  gray: [
    [0, 0, 0],
    [255, 255, 255],
  ],
};
// [r, g, b] at t from 0 to 1.
export function colorAt(name, t) {
  const stops = PALETTES[name],
    p = Math.max(0, Math.min(1, t)) * (stops.length - 1),
    i = Math.min(stops.length - 2, Math.floor(p));
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * (p - i)));
}
// Packed opaque RGBA in even steps, so that a pixel is one array write.
export function packedColors(name, steps, invert = false) {
  const colors = new Uint32Array(steps),
    bytes = new Uint8Array(colors.buffer);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    bytes.set([...colorAt(name, invert ? 1 - t : t), 255], 4 * i);
  }
  return colors;
}
export const gradient = (name) =>
  "linear-gradient(to right," + PALETTES[name].map((c) => `rgb(${c.join()})`).join() + ")";
