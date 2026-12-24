import { packedColors } from "./colors.mjs?v=colors";
// Colors of the elevation layer. A scale lists the heights in metres, ascending, that divide
// the palette into equal parts.
export const FULL_SCALE = [0, 20, 100, 300, 1000, 3000, 6000];
// Closest limits that can be entered. The z12 samples have steps of 0.5 m.
export const MIN_SPAN = 0.5;
const STEPS = 1024;

// Returns height => packed RGBA, transparent without a height.
export function heightPainter(scale, name) {
  const colors = packedColors(name, STEPS),
    last = scale.length - 1;
  return (h) => {
    if (Number.isNaN(h)) return 0;
    if (h <= scale[0]) return colors[0];
    if (h >= scale[last]) return colors[STEPS - 1];
    let i = 1;
    while (h > scale[i]) i++;
    const t = (i - 1 + (h - scale[i - 1]) / (scale[i] - scale[i - 1])) / last;
    return colors[Math.round(t * (STEPS - 1))];
  };
}
// [min, max] around the middle 96 % of the heights, so that a single peak or pit does not take
// all the colors. Rounded outward, because each new pair paints the tiles again. At least 2 m,
// otherwise the steps of the samples on flat ground look like terrain. Null without heights.
export function autoLimits(heights) {
  const sorted = Float32Array.from(heights).filter(Number.isFinite).sort();
  if (!sorted.length) return null;
  const at = (part) => sorted[Math.round(part * (sorted.length - 1))],
    low = at(0.02),
    high = at(0.98);
  if (high - low < 2) {
    const min = Math.floor(((low + high) / 2) * 2) / 2 - 1;
    return [min, min + 2];
  }
  const step = Math.max(0.5, 10 ** Math.floor(Math.log10(high - low)) / 10);
  return [Math.floor(low / step) * step, Math.ceil(high / step) * step];
}
// Heights to write below the colors, evenly spaced like the scale.
export function scaleLabels(scale) {
  if (scale.length > 2) return scale.map((h, i) => h + (i === scale.length - 1 ? "+ m" : ""));
  const [min, max] = scale,
    span = max - min,
    digits = span >= 100 ? 0 : span >= 10 ? 1 : 2;
  return [0, 1, 2, 3, 4].map(
    (i) => Number((min + (span * i) / 4).toFixed(digits)) + (i === 4 ? " m" : ""),
  );
}
