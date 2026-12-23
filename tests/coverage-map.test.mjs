import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED,
  CoverageMap,
  INCOMPLETE,
  MISSING,
  VALID,
  coverageShape,
  gridLevels,
  quality,
} from "../src/coverage-map.mjs";
import { distance } from "../src/rf.mjs";
import { mercator, unproject } from "../src/terrain.mjs";
const origin = { lat: 9.65, lon: 123.85 },
  east = { lat: 9.65, lon: 123.9 },
  north = { lat: 9.69, lon: 123.86 };
const scales = [1, 2, 4];
// Completes every planned cell and returns the number of cells per cell size.
function fill(map, shape, state = VALID, value = 1, retry = false, rough = 0) {
  const counts = {};
  for (const pass of map.plan(shape, retry)) {
    const n = pass.cells.length / 2,
      values = new Float32Array(n).fill(value);
    map.merge(pass, 0, {
      state: new Uint8Array(n).fill(state),
      outgoing: values,
      incoming: values,
      loss: values,
      rough: new Float32Array(n).fill(rough),
    });
    counts[pass.scale] = n;
  }
  return counts;
}
test("Grid limits and level count give aligned cell sizes", () => {
  assert.deepEqual(gridLevels(90, 360, 3), [1, 2, 4]);
  assert.deepEqual(gridLevels(30, 480, 5), [1, 2, 4, 8, 16]);
  assert.deepEqual(gridLevels(90, 360, 2), [1, 4]);
  assert.deepEqual(gridLevels(90, 360, 1), [1]);
  assert.deepEqual(gridLevels(90, 90, 4), [1]); // equal limits leave one level
  assert.deepEqual(gridLevels(90, 180, 6), [1, 2]); // same multiple only once
  assert.deepEqual([1, 2, 3, 360].map(quality), [100, 50, 33, 0.28]);
});
test("The inner ellipse has the stations in its foci and the radius as semi-minor axis", () => {
  for (const candidate of [east, north, { lat: 60, lon: 10.4 }]) {
    const a = candidate.lat === 60 ? { lat: 60.1, lon: 10 } : origin,
      shape = coverageShape(a, candidate, 3000, scales),
      focal = distance(a, candidate) / 2,
      sum = 2 * Math.hypot(focal, 3000);
    let checked = 0;
    const { u0, u1, v0, v1 } = shape.outer;
    for (let i = 0; i <= 40; i++)
      for (let j = 0; j <= 40; j++) {
        const u = u0 + ((u1 - u0) * i) / 40,
          v = v0 + ((v1 - v0) * j) / 40,
          p = unproject(u, v),
          reach = (distance(a, p) + distance(p, candidate)) / sum;
        if (Math.abs(reach - 1) < 0.01) continue; // map scale varies within the area
        assert.equal(shape.inside(0, u, v), reach < 1);
        checked++;
      }
    assert.ok(checked > 1000);
  }
});
test("Zones are nested, end in a circle and collapse to circles without a link", () => {
  const { zones, inside } = coverageShape(origin, east, 3000, scales);
  assert.deepEqual(zones.map((z) => z.scale), scales);
  assert.ok(zones[0].a < zones[1].a && zones[1].a < zones[2].a);
  assert.ok(zones[0].b < zones[1].b && zones[1].b < zones[2].b);
  assert.ok(Math.abs(zones[2].a - zones[2].b) < 1e-6);
  for (const p of [origin, east]) {
    const { u, v } = mercator(p);
    for (const level of [0, 1, 2]) assert.ok(inside(level, u, v));
  }
  const alone = coverageShape(origin, origin, 3000, scales);
  for (const z of alone.zones) assert.ok(Math.abs(z.a - z.b) < 1e-6);
  assert.equal(coverageShape(origin, east, 3000, [1]).zones.length, 1);
});
test("Map tiles cover the outer zone, tiles of the link first", () => {
  const far = { lat: 9.9, lon: 124.3 },
    shape = coverageShape(origin, far, 3000, scales),
    tiles = shape.tiles(12),
    keys = tiles.map((t) => t.join("/")),
    { u0, u1, v0, v1 } = shape.outer;
  for (let i = 0; i <= 60; i++)
    for (let j = 0; j <= 60; j++) {
      const u = u0 + ((u1 - u0) * i) / 60,
        v = v0 + ((v1 - v0) * j) / 60;
      if (shape.inside(2, u, v))
        assert.ok(
          keys.includes(Math.floor(u * 4096) + "/" + Math.floor(v * 4096)),
        );
    }
  const place = (p) => {
    const { u, v } = mercator(p);
    return keys.indexOf(Math.floor(u * 4096) + "/" + Math.floor(v * 4096));
  };
  assert.ok(place(origin) < keys.length / 2 && place(far) < keys.length / 2);
});
test("Map tiles cover every path of a zone thinner than a tile", () => {
  for (const lat of [-35, 9.6, 60])
    for (const d of [0.004, 0.09, -0.5])
      for (const radius of [1, 20, 250])
        for (const z of [12, 14]) {
          const a = { lat, lon: 124 },
            b = { lat: lat + d, lon: 124 + 1.3 * Math.abs(d) },
            tiles = coverageShape(a, b, radius, [1]).tiles(z),
            keys = new Set(tiles.map((t) => t.join("/")));
          for (let i = 0; i <= 5000; i++) {
            const t = i / 5000,
              { u, v } = mercator({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
            assert.ok(keys.has(Math.floor(u * 2 ** z) + "/" + Math.floor(v * 2 ** z)));
          }
          // Not many more than a line needs.
          assert.ok(tiles.length <= 12 + (2.3 * Math.abs(d) * 2 ** z) / 360 / Math.cos((lat * Math.PI) / 180) * 1.6);
        }
});
test("Every place in a zone gets at least the quality of that zone", () => {
  const map = new CoverageMap(origin, 90),
    shape = coverageShape(origin, east, 3000, scales);
  fill(map, shape);
  const best = (u, v) =>
    map
      .scales()
      .find((s) =>
        map.has(
          s,
          Math.floor((u - map.u) / (map.cell * s)),
          Math.floor((v - map.v) / (map.cell * s)),
          false,
          [s],
        ),
      );
  const { u0, u1, v0, v1 } = shape.outer,
    margin = 0.93; // cells on a border may belong to either side
  const u = (u0 + u1) / 2,
    v = (v0 + v1) / 2;
  for (let i = -50; i <= 50; i++)
    for (let j = -50; j <= 50; j++) {
      const x = (i / 50) * (u1 - u),
        y = (j / 50) * (v1 - v);
      const level = scales.findIndex((_, n) => shape.inside(n, u + x / margin, v + y / margin));
      if (level >= 0) assert.ok(best(u + x, v + y) <= scales[level]);
    }
});
test("Cells under a finer level are never calculated, without gaps between levels", () => {
  // Levels of 2 and 3, or 3 and 5, do not line up with each other.
  for (const sizes of [scales, [1, 4], [1, 2, 3], [1, 2, 3, 5]]) {
    const map = new CoverageMap(origin, 90),
      shape = coverageShape(origin, north, 2000, sizes),
      fine = new Set(), // finest cells covered by the levels finer than the current one
      passes = map.plan(shape).reverse();
    assert.deepEqual(passes.map((p) => p.scale), sizes);
    let planned = 0;
    for (const { scale, cells } of passes) {
      const own = [];
      planned += cells.length / 2;
      for (let i = 0; i < cells.length; i += 2) {
        let visible = false;
        for (let x = 0; x < scale; x++)
          for (let y = 0; y < scale; y++) {
            const key = cells[i] * scale + x + "/" + (cells[i + 1] * scale + y);
            visible ||= !fine.has(key);
            own.push(key);
          }
        assert.ok(visible, "hidden cell of size " + scale);
      }
      for (const key of own) fine.add(key);
    }
    assert.ok(Math.abs(planned / shape.cells(90) - 1) < 0.1);
    const { u0, u1, v0, v1 } = shape.outer,
      last = sizes.length - 1,
      size = sizes[last] * map.cell;
    for (let y = Math.floor((v0 - map.v) / map.cell); y <= (v1 - map.v) / map.cell; y++)
      for (let x = Math.floor((u0 - map.u) / map.cell); x <= (u1 - map.u) / map.cell; x++) {
        // Places whose coarsest cell belongs to the shape must be covered by some level.
        const u = map.u + (Math.floor(x / sizes[last]) + 0.5) * size,
          v = map.v + (Math.floor(y / sizes[last]) + 0.5) * size;
        if (shape.inside(last, u, v)) assert.ok(fine.has(x + "/" + y), "gap");
      }
  }
});
test("Moving the candidate keeps results and calculates only improvements", () => {
  const map = new CoverageMap(origin, 90),
    first = coverageShape(origin, east, 3000, scales),
    second = coverageShape(origin, north, 3000, scales);
  fill(map, first, VALID, 1);
  assert.deepEqual(fill(map, first), {}); // nothing left to improve
  const fresh = fill(new CoverageMap(origin, 90), second),
    moved = fill(map, second, VALID, 2);
  assert.ok(moved[1] > 0 && moved[1] < 0.8 * fresh[1]);
  assert.ok(moved[4] < fresh[4]);
  // Results of the first run are still there, unchanged.
  const { u, v } = mercator(east),
    x = Math.floor((u - map.u) / map.cell),
    y = Math.floor((v - map.v) / map.cell),
    chunk = map.chunk(1, x, y);
  assert.equal(chunk.outgoing[(y - chunk.y) * 64 + x - chunk.x], 1);
  // Coarser limits later need no work where finer results exist.
  assert.equal(fill(map, coverageShape(origin, north, 3000, [2]))[2], undefined);
});
test("Planning a 1 m grid finds every cell of long thin and of tiny zones", () => {
  const near = { lat: origin.lat + 0.003, lon: origin.lon + 0.002 };
  for (const [candidate, radius, levels] of [
    [near, 1, [1]],
    [near, 20, [1, 5]],
    [origin, 1, [1]],
  ]) {
    const shape = coverageShape(origin, candidate, radius, levels),
      map = new CoverageMap(origin, 1),
      found = new Set();
    for (const { scale, cells } of map.plan(shape))
      for (let i = 0; scale === 1 && i < cells.length; i += 2)
        found.add(cells[i] + "/" + cells[i + 1]);
    const { u0, u1, v0, v1 } = shape.box(0),
      index = (value, start) => Math.floor((value - start) / map.cell);
    let expected = 0;
    for (let y = index(v0, map.v) - 2; y <= index(v1, map.v) + 2; y++)
      for (let x = index(u0, map.u) - 2; x <= index(u1, map.u) + 2; x++)
        if (shape.inside(0, map.u + (x + 0.5) * map.cell, map.v + (y + 0.5) * map.cell)) {
          assert.ok(found.has(x + "/" + y));
          expected++;
        }
    assert.ok(expected > 0);
    assert.equal(found.size, expected);
  }
  // About 100 km at 1 m: the box around it has billions of cells, the zone few.
  const far = { lat: origin.lat + 0.6, lon: origin.lon + 0.6 },
    shape = coverageShape(origin, far, 1, [1]),
    [pass] = new CoverageMap(origin, 1).plan(shape);
  assert.ok(Math.abs(pass.cells.length / 2 / shape.cells(1) - 1) < 0.1);
});
test("Incomplete cells are repeated on request, blocked never, missing always", () => {
  const shape = coverageShape(origin, east, 1000, [1]);
  for (const [state, normal, retry] of [
    [VALID, 0, 0],
    [BLOCKED, 0, 0],
    [INCOMPLETE, 0, 1],
    [MISSING, 1, 1],
  ]) {
    const map = new CoverageMap(origin, 90);
    fill(map, shape, state);
    assert.equal(map.plan(shape).length, normal);
    assert.equal(map.plan(shape, true).length, retry);
  }
  // Missing terrain keeps the value known before.
  const map = new CoverageMap(origin, 90);
  fill(map, shape, INCOMPLETE, 7);
  fill(map, shape, MISSING, NaN, true);
  assert.equal(map.plan(shape).length, 0);
});
test("Finer cells are drawn over coarser ones", () => {
  const map = new CoverageMap(origin, 90);
  const put = (scale, cells, state) => {
    const values = new Float32Array(state.length);
    map.merge({ scale, cells }, 0, {
      state,
      outgoing: values,
      incoming: values,
      loss: values,
      rough: values,
    });
  };
  put(1, [1, 0, 0, 1, 1, 1], [VALID, BLOCKED, MISSING]);
  put(2, [0, 0, -1, 0], [VALID, VALID]);
  const { pixels, width, height, bounds } = map.render((c, k, scale) => scale);
  assert.deepEqual([width, height], [4, 2]);
  assert.deepEqual([...pixels], [2, 2, 2, 1, 2, 2, 0, 2]);
  assert.ok(Math.abs(bounds.n - origin.lat) < 1e-9);
  const span = { lat: origin.lat, lon: bounds.w },
    end = { lat: origin.lat, lon: bounds.east };
  assert.ok(Math.abs(distance(span, end) - 360) < 0.5);
  const small = map.render((c, k, scale) => scale, undefined, 2);
  assert.deepEqual([small.width, small.height], [2, 1]);
});
test("A repeated cell keeps the result with more of its path known", () => {
  const map = new CoverageMap(origin, 90),
    shape = coverageShape(origin, east, 1000, [1]),
    value = () => {
      const { u, v } = mercator({ lat: 9.651, lon: 123.87 }),
        x = Math.floor((u - map.u) / map.cell),
        y = Math.floor((v - map.v) / map.cell),
        chunk = map.chunk(1, x, y);
      return chunk.loss[(y - chunk.y) * 64 + x - chunk.x];
    };
  fill(map, shape, INCOMPLETE, 7, false, 10);
  fill(map, shape, INCOMPLETE, 8, true, 40);
  assert.equal(value(), 7);
  fill(map, shape, INCOMPLETE, 9, true, 5);
  assert.equal(value(), 9);
  fill(map, shape, VALID, 10, true);
  assert.equal(value(), 10);
});
test("Painting only new cells gives the same picture as painting all", () => {
  const shape = coverageShape(origin, east, 1500, [1, 2, 4]),
    map = new CoverageMap(origin, 60),
    color = (c, k, scale) => Math.round(c.loss[k]) * 10 + scale,
    parts = [];
  for (const pass of map.plan(shape))
    for (let start = 0; start < pass.cells.length / 2; start += 97) parts.push({ pass, start });
  // Workers finish in any order.
  parts.sort((a, b) => ((a.start * 7919) % 613) - ((b.start * 7919) % 613));
  let last,
    painted = 0;
  parts.forEach(({ pass, start }, i) => {
    const n = Math.min(97, pass.cells.length / 2 - start),
      values = Float32Array.from({ length: n }, (_, j) => 1 + ((start + j) % 50));
    map.merge(pass, start, {
      state: Uint8Array.from({ length: n }, (_, j) => ((start + j) % 11 ? VALID : BLOCKED)),
      outgoing: values,
      incoming: values,
      loss: values,
      rough: new Float32Array(n),
    });
    if (i % 5) return;
    const { changed, width, height } = map.render(color, "a");
    if (last) assert.deepEqual([width, height], last);
    last = [width, height];
    painted += (changed.width * changed.height) / (width * height);
  });
  const kept = map.render(color, "a").pixels.slice();
  assert.equal(map.render(color, "a").changed.width, 0);
  assert.deepEqual(kept, map.render(color).pixels);
  assert.ok(kept.some((x) => x > 0));
  // Another key, for example another display, paints all again.
  assert.equal(map.render(color, "b").changed.width, last[0]);
});
