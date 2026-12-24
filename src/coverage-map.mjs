import { R, interpolate } from "./rf.mjs?v=beams";
import { mercator, unproject } from "./terrain.mjs?v=beams";

const CIRCLE = 1.2, // outer circle radius relative to the inner semi-major axis
  CHUNK = 64,
  EARTH = 2 * Math.PI * R;
// Cell states. INCOMPLETE has a value, but its path crossed missing obstacle tiles or
// coarser elevation.
export const VALID = 1,
  INCOMPLETE = 2,
  BLOCKED = 3, // candidate antenna below terrain, or less than 1 m from the origin
  MISSING = 4; // no elevation data, tried again by the next run

// Cell sizes from the finest to the coarsest grid in equal ratios, as whole multiples of
// the finest so that cells line up: 90 m to 360 m in 3 levels gives [1, 2, 4]. Levels
// that round to the same multiple are merged, a single level uses the finest grid.
export function gridLevels(finest, coarsest, count) {
  const ratio = Math.max(1, coarsest / finest),
    last = Math.max(1, count - 1);
  return [
    ...new Set(
      Array.from({ length: count }, (_, i) => Math.round(ratio ** (i / last))),
    ),
  ];
}
// Quality of a cell size, percent of the finest grid, with two digits so that cells hundreds
// of times wider do not show as 0.
export const quality = (scale) => Number((100 / scale).toPrecision(2));

// Zones around a link, one per quality level. The best level fills an ellipse with origin
// and candidate in its foci and `radius` metres as semi-minor axis. The lowest fills a
// circle around the ellipse center. Levels between them grow in equal ratios. A single
// level has the ellipse only. The origin is inside every zone and all zones are convex,
// so a path from the origin to a cell never leaves the zone of that cell.
export function coverageShape(origin, candidate, radius, scales) {
  const p = mercator(origin),
    q = mercator(candidate),
    uc = (p.u + q.u) / 2,
    vc = (p.v + q.v) / 2,
    metres = EARTH / Math.cosh(Math.PI * (1 - 2 * vc)), // per Mercator unit at the center
    dx = (q.u - p.u) * metres,
    dy = (q.v - p.v) * metres,
    focal = Math.hypot(dx, dy) / 2,
    cos = focal ? dx / (2 * focal) : 1,
    sin = focal ? dy / (2 * focal) : 0,
    a = Math.hypot(focal, radius),
    circle = CIRCLE * a,
    last = scales.length - 1,
    zones = scales.map((scale, i) => ({
      scale,
      a: a * (circle / a) ** (last && i / last),
      b: radius * (circle / radius) ** (last && i / last),
    }));
  // Squared elliptical distance: 1 on the border of the zone.
  const reach = (level, u, v) => {
    const x = (u - uc) * metres,
      y = (v - vc) * metres;
    return (
      ((x * cos + y * sin) / zones[level].a) ** 2 +
      ((y * cos - x * sin) / zones[level].b) ** 2
    );
  };
  const box = (level) => {
    const { a, b } = zones[level],
      du = Math.hypot(a * cos, b * sin) / metres,
      dv = Math.hypot(a * sin, b * cos) / metres;
    return { u0: uc - du, u1: uc + du, v0: vc - dv, v1: vc + dv };
  };
  // West and east border of the zone at v, null where the zone does not reach. A long thin
  // zone fills little of its box, so cells are searched row by row.
  const row = (level, v) => {
    const { a, b } = zones[level],
      y = (v - vc) * metres,
      p = (cos / a) ** 2 + (sin / b) ** 2,
      q = p - (y / (a * b)) ** 2;
    if (q < 0) return null;
    const middle = (y * cos * sin * (1 / b ** 2 - 1 / a ** 2)) / p,
      half = Math.sqrt(q) / p;
    return [uc + (middle - half) / metres, uc + (middle + half) / metres];
  };
  // Smallest reach() in a rectangle. Exact, because a zone can be much thinner than a tile.
  // Outside the center it lies on an edge, where reach() is a parabola.
  const nearest = (level, west, east, north, south) => {
    const within = (value, low, high) => Math.max(low, Math.min(high, value));
    if (within(uc, west, east) === uc && within(vc, north, south) === vc) return 0;
    const { a, b } = zones[level],
      p = (cos / a) ** 2 + (sin / b) ** 2,
      q = (sin / a) ** 2 + (cos / b) ** 2,
      r = cos * sin * (1 / a ** 2 - 1 / b ** 2);
    return Math.min(
      ...[west, east].map((u) =>
        reach(level, u, within(vc - (r * (u - uc)) / q, north, south)),
      ),
      ...[north, south].map((v) =>
        reach(level, within(uc - (r * (v - vc)) / p, west, east), v),
      ),
    );
  };
  // Paths are straight in latitude and longitude, so they bend on the Mercator map, by up to
  // this much over the longest path. Tiles allow for it, a thin zone is narrower than that.
  const bend =
    (1.2 * (2 * zones[last].a) ** 2 * Math.abs(Math.sinh(Math.PI * (1 - 2 * vc)))) /
      (8 * R * metres) +
    1 / metres;
  // "x/y" of the map tiles on the link, both ends first, then from the origin on.
  const link = (z) => {
    const n = 2 ** z,
      steps = Math.ceil(64 * n * Math.hypot(q.u - p.u, q.v - p.v)) + 1,
      found = new Set();
    for (const i of [0, steps, ...Array(steps).keys()]) {
      const { u, v } = mercator(interpolate(origin, candidate, i / steps));
      found.add(Math.floor(u * n) + "/" + Math.floor(v * n));
    }
    return [...found];
  };
  return {
    zones,
    link,
    box,
    row,
    outer: box(last),
    // Approximate number of cells for a finest grid in metres. Each zone counts only the
    // area outside the next finer one.
    cells: (grid) =>
      zones.reduce((sum, { a, b, scale }, i) => {
        const finer = i ? zones[i - 1].a * zones[i - 1].b : 0;
        return sum + (Math.PI * (a * b - finer)) / (grid * scale) ** 2;
      }, 0),
    inside: (level, u, v) => reach(level, u, v) <= 1,
    // Map tiles touching the outer zone: the link, then those closest to the inner ellipse.
    // A tile limit costs the outer area first.
    tiles(z) {
      const n = 2 ** z,
        { u0, u1, v0, v1 } = box(last),
        found = [],
        first = new Map(link(z).map((key, i) => [key, i]));
      for (let x = Math.floor(u0 * n); x <= Math.floor(u1 * n); x++)
        for (let y = Math.floor((v0 - bend) * n); y <= Math.floor((v1 + bend) * n); y++) {
          const tile = [x / n, (x + 1) / n, y / n - bend, (y + 1) / n + bend];
          if (nearest(last, ...tile) <= 1)
            found.push({
              order: first.get(x + "/" + y) ?? Infinity,
              near: nearest(0, ...tile),
              tile: [x, y],
            });
        }
      return found
        .sort((s, t) => (s.order === t.order ? s.near - t.near : s.order - t.order))
        .map((f) => f.tile);
    },
  };
}

// Coverage of one origin, kept while the candidate moves. Each cell size has its own
// sparse grid on a Mercator lattice anchored at the origin, so results of different runs
// line up. Finer cells are drawn over coarser ones.
export class CoverageMap {
  constructor(origin, grid) {
    const { u, v } = mercator(origin);
    this.u = u;
    this.v = v;
    this.cell = (grid * Math.cosh(Math.PI * (1 - 2 * v))) / EARTH;
    this.levels = new Map(); // cell size in grid multiples -> chunks
    this.absent = new Set(); // obstacle and elevation tiles missing in earlier runs
    this.finished = ""; // what the last completed run was made from, set by the caller
    this.extent = null; // [west, north, east, south] in finest cells, of all results
    this.frame = null; // the same with the cells of the last plan
    this.picture = null; // see render()
  }
  // All results as plain data for structured cloning, and back. The arrays are not copied.
  save() {
    const { u, v, cell, absent, finished, extent } = this;
    let chunks = 0;
    const cells = [...this.levels].map(([scale, all]) => {
      chunks += all.size;
      return [
        scale,
        [...all].map(([key, { x, y, state, outgoing, incoming, loss, rough }]) => [
          key,
          { x, y, state, outgoing, incoming, loss, rough },
        ]),
      ];
    });
    return {
      ...{ u, v, cell, absent, finished, extent, cells },
      bytes: chunks * CHUNK * CHUNK * 17, // a state and four 32-bit numbers per cell
    };
  }
  static from({ u, v, cell, absent, finished, extent, cells }) {
    const map = Object.create(CoverageMap.prototype),
      levels = new Map(
        cells.map(([scale, all]) => [
          scale,
          new Map(all.map(([key, chunk]) => [key, { ...chunk, changed: true }])),
        ]),
      );
    return Object.assign(map, {
      ...{ u, v, cell, absent, finished, extent, levels },
      frame: null,
      picture: null,
    });
  }
  chunk(scale, x, y, create) {
    const key = Math.floor(x / CHUNK) + "/" + Math.floor(y / CHUNK);
    if (create && !this.levels.has(scale)) this.levels.set(scale, new Map());
    const chunks = this.levels.get(scale);
    let chunk = chunks?.get(key);
    if (!chunk && create) {
      const size = CHUNK * CHUNK;
      chunk = {
        x: Math.floor(x / CHUNK) * CHUNK,
        y: Math.floor(y / CHUNK) * CHUNK,
        state: new Uint8Array(size),
        outgoing: new Float32Array(size),
        incoming: new Float32Array(size),
        loss: new Float32Array(size),
        rough: new Float32Array(size),
        changed: true, // since it was drawn
      };
      chunks.set(key, chunk);
    }
    return chunk;
  }
  // Cell sizes present, finest first.
  scales() {
    return [...this.levels.keys()].sort((a, b) => a - b);
  }
  // True when a cell is known at its own size, or finer cells cover all of it.
  has(scale, x, y, retry, scales = this.scales()) {
    const chunk = this.chunk(scale, x, y),
      state = chunk ? chunk.state[(y - chunk.y) * CHUNK + x - chunk.x] : 0;
    if (state === VALID || state === BLOCKED || (state === INCOMPLETE && !retry))
      return true;
    const finer = scales.filter((s) => s < scale);
    if (!finer.length) return false;
    const next = finer.at(-1),
      ratio = scale / next;
    for (let i = Math.floor(x * ratio); i < (x + 1) * ratio; i++)
      for (let j = Math.floor(y * ratio); j < (y + 1) * ratio; j++)
        if (!this.has(next, i, j, retry, finer)) return false;
    return true;
  }
  // Cells of the shape whose quality can improve, the lowest level first. Cells that a
  // finer level of the same shape will cover completely are left out.
  // retry also repeats INCOMPLETE cells.
  plan(shape, retry = false) {
    const passes = [],
      f = (this.frame = [...(this.extent ?? [Infinity, Infinity, -Infinity, -Infinity])]),
      last = shape.zones.length - 1,
      known = this.scales();
    for (let level = last; level >= 0; level--) {
      const { scale } = shape.zones[level],
        size = this.cell * scale,
        finer = shape.zones[level - 1]?.scale,
        { v0, v1 } = shape.box(level),
        cells = [],
        positions = [];
      // True when the next finer level has every cell that touches this one. Zones are
      // convex, so the centers of the four outermost cells decide for all of them.
      const occluded = (x, y) => {
        const first = (i) => Math.floor((i * scale) / finer) + 0.5,
          last = (i) => Math.ceil(((i + 1) * scale) / finer) - 0.5,
          inside = (i, j) =>
            shape.inside(
              level - 1,
              this.u + i * this.cell * finer,
              this.v + j * this.cell * finer,
            );
        return (
          inside(first(x), first(y)) &&
          inside(last(x), first(y)) &&
          inside(first(x), last(y)) &&
          inside(last(x), last(y))
        );
      };
      for (let y = Math.floor((v0 - this.v) / size); y <= (v1 - this.v) / size; y++) {
        const v = this.v + (y + 0.5) * size,
          row = shape.row(level, v);
        if (!row) continue;
        const [west, east] = row.map((u) => (u - this.u) / size);
        for (let x = Math.floor(west) - 1; x <= east + 1; x++) {
          const u = this.u + (x + 0.5) * size;
          if (!shape.inside(level, u, v)) continue;
          if (finer && occluded(x, y)) continue;
          if (known.length && this.has(scale, x, y, retry, known)) continue;
          cells.push(x, y);
          f[0] = Math.min(f[0], x * scale);
          f[1] = Math.min(f[1], y * scale);
          f[2] = Math.max(f[2], (x + 1) * scale);
          f[3] = Math.max(f[3], (y + 1) * scale);
          positions.push(u, v);
        }
      }
      if (cells.length)
        passes.push({
          scale,
          cells: Int32Array.from(cells),
          positions: Float64Array.from(positions),
        });
    }
    return passes;
  }
  merge({ scale, cells }, start, { state, outgoing, incoming, loss, rough }) {
    this.extent ??= [Infinity, Infinity, -Infinity, -Infinity];
    const e = this.extent;
    let chunk;
    for (let i = 0; i < state.length; i++) {
      const x = cells[2 * (start + i)],
        y = cells[2 * (start + i) + 1];
      // Mostly the same chunk as for the last cell.
      if (!(x >= chunk?.x && x < chunk.x + CHUNK && y >= chunk.y && y < chunk.y + CHUNK))
        chunk = this.chunk(scale, x, y, true);
      const k = (y - chunk.y) * CHUNK + x - chunk.x;
      chunk.changed = true;
      // Missing terrain never replaces an earlier result.
      if (state[i] === MISSING && chunk.state[k]) continue;
      // Another candidate can leave more of the same path without its tiles.
      if (
        state[i] === INCOMPLETE &&
        chunk.state[k] === INCOMPLETE &&
        rough[i] > chunk.rough[k]
      )
        continue;
      chunk.state[k] = state[i];
      chunk.rough[k] = rough[i];
      chunk.outgoing[k] = outgoing[i];
      chunk.incoming[k] = incoming[i];
      chunk.loss[k] = loss[i];
      e[0] = Math.min(e[0], x * scale);
      e[1] = Math.min(e[1], y * scale);
      e[2] = Math.max(e[2], (x + 1) * scale);
      e[3] = Math.max(e[3], (y + 1) * scale);
    }
  }
  // Draws the best quality known at each place. color(chunk, index, scale) returns a packed
  // pixel, 0 for transparent. The picture is kept: with the same key, which stands for all that
  // color() depends on, only chunks with new results are drawn again. Returns the pixels, their
  // size and bounds, and the changed part as { x, y, width, height }.
  render(color, key, limit = 4096) {
    if (!this.extent) return null;
    // The area of a running calculation too, so that its picture keeps its size.
    const f = this.frame ?? this.extent,
      e = this.extent,
      west = Math.min(e[0], f[0]),
      north = Math.min(e[1], f[1]),
      east = Math.max(e[2], f[2]),
      south = Math.max(e[3], f[3]),
      step = Math.max(1, Math.ceil(Math.max(east - west, south - north) / limit)),
      width = Math.ceil((east - west) / step),
      height = Math.ceil((south - north) / step),
      place = [west, north, step, width, height].join();
    let p = this.picture;
    const fresh = !p || key === undefined || p.key !== key || p.place !== place;
    if (fresh) {
      const nw = unproject(this.u + west * this.cell, this.v + north * this.cell),
        se = unproject(
          this.u + (west + width * step) * this.cell,
          this.v + (north + height * step) * this.cell,
        );
      p = this.picture = {
        key,
        place,
        width,
        height,
        pixels: new Uint32Array(width * height),
        drawn: new Uint16Array(width * height), // cell size at each pixel, 0 for none
        bounds: { w: nw.lon, n: nw.lat, east: se.lon, s: se.lat },
      };
    }
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (const [scale, chunks] of this.levels)
      for (const chunk of chunks.values()) {
        if (!fresh && !chunk.changed) continue;
        chunk.changed = false;
        this.draw(p, chunk, scale, step, west, north, color);
        const at = (cell, from) => (cell * scale - from) / step;
        x0 = Math.min(x0, Math.max(0, Math.floor(at(chunk.x, west))));
        y0 = Math.min(y0, Math.max(0, Math.floor(at(chunk.y, north))));
        x1 = Math.max(x1, Math.min(width, Math.ceil(at(chunk.x + CHUNK, west)) + 1));
        y1 = Math.max(y1, Math.min(height, Math.ceil(at(chunk.y + CHUNK, north)) + 1));
      }
    const changed = fresh
      ? { x: 0, y: 0, width, height }
      : { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
    return { pixels: p.pixels, width, height, bounds: p.bounds, changed };
  }
  // Finer cells stay on top, whatever comes first.
  draw({ pixels, drawn, width, height }, chunk, scale, step, west, north, color) {
    const size = scale / step;
    for (let k = 0; k < chunk.state.length; k++) {
      const state = chunk.state[k];
      if (!state || state === MISSING) continue;
      const pixel = state === BLOCKED ? 0 : color(chunk, k, scale),
        x = ((chunk.x + (k % CHUNK)) * scale - west) / step,
        y = ((chunk.y + Math.floor(k / CHUNK)) * scale - north) / step,
        left = Math.floor(x),
        top = Math.floor(y),
        right = Math.min(width, Math.max(left + 1, Math.floor(x + size))),
        bottom = Math.min(height, Math.max(top + 1, Math.floor(y + size)));
      for (let row = top; row < bottom; row++)
        for (let i = row * width + left; i < row * width + right; i++) {
          if (drawn[i] && drawn[i] < scale) continue;
          drawn[i] = scale;
          pixels[i] = pixel;
        }
    }
  }
}
