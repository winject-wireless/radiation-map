// The part of the link shown in the terrain profile, as fractions of its length:
// {from: 0, to: 1} is all of it. Positions "at" are 0 to 1 across the plot.
export const FULL = Object.freeze({ from: 0, to: 1 });

export const isFull = (v) => v.from <= 0 && v.to >= 1;
export const fraction = (v, at) => v.from + (v.to - v.from) * at;

// A view of the given width whose place `share` is at `at`, kept inside the link.
function place(span, share, at, minSpan) {
  const width = Math.min(1, Math.max(minSpan, span));
  if (width >= 1) return FULL;
  const from = Math.min(1 - width, Math.max(0, share - width * at));
  return { from, to: from + width };
}

// factor above 1 zooms in; the place under `at` stays there.
export const zoom = (v, factor, at, minSpan) =>
  place((v.to - v.from) / factor, fraction(v, at), at, minSpan);

// Moves the content by `by` plot widths (positive = to the right).
export const pan = (v, by) => place(v.to - v.from, v.from, by, 0);

// Two fingers moved from `before` to `now` (two positions each): the places under
// them follow, which zooms and pans at once.
export function pinch(v, before, now, minSpan) {
  const gap = ([a, b]) => Math.max(0.02, Math.abs(a - b)),
    middle = ([a, b]) => (a + b) / 2;
  return place(
    ((v.to - v.from) * gap(before)) / gap(now),
    fraction(v, middle(before)),
    middle(now),
    minSpan,
  );
}
