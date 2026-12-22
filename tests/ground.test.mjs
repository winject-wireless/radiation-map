import test from "node:test";
import assert from "node:assert/strict";
import { CANOPY_SHARE, groundTiles, obstructionSampler } from "../src/obstacles.mjs";
import { surfaceMask } from "../src/surface.mjs";
import { calculate } from "../src/coverage.mjs";
import { BLOCKED, INCOMPLETE, MISSING, VALID } from "../src/coverage-map.mjs";
import { mercator, terrainSampler } from "../src/terrain.mjs";

const box = (x0, y0, x1, y1) => [x0, y0, x1, y0, x1, y1, x0, y1],
  all = box(-80, -80, 4176, 4176),
  flat = (h) => new Float32Array(512 * 512).fill(h),
  canopy = (h) => new Uint8Array(512 * 512).fill(h),
  near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, a + " is not " + b);

test("Only elevation without a national terrain model counts as a surface model", () => {
  const mask = surfaceMask([
    { value: "swissalti3d", rings: [box(0, 0, 2048, 4096), box(800, 800, 1600, 1600)] },
    { value: "glo30", rings: [all] },
  ]);
  const at = (x, y) => mask[Math.floor(y / 8) * 512 + Math.floor(x / 8)];
  assert.equal(at(4, 4), 0);
  assert.equal(at(2044, 4092), 0);
  assert.equal(at(2052, 4), 1);
  assert.equal(at(4092, 4092), 1);
  assert.equal(at(1200, 1200), 1); // hole of the national model
  assert.equal(surfaceMask([{ value: "glo30", rings: [all] }]).indexOf(0), -1);
  assert.equal(
    surfaceMask([
      { value: "glo30", rings: [all] },
      { value: "nz", rings: [all] },
    ]),
    null,
  );
  assert.equal(surfaceMask([]), null);
});
test("Trees are taken out of a surface model once, bare ground stays", () => {
  const mask = new Uint8Array(512 * 512).fill(1);
  mask[0] = 0;
  const dem = flat(50);
  dem[1] = NaN;
  dem[2] = 3; // land near the sea
  dem[3] = -2; // already below it
  const tree = canopy(20);
  tree.fill(0, 256 * 512); // the southern half has none
  const layers = {
      surface: new Map([["7/9", mask]]),
      trees: new Map([["14/18", tree]]),
    },
    tiles = new Map([["7/9", dem]]),
    ground = groundTiles(tiles, layers).get("7/9");
  assert.deepEqual([...ground.slice(0, 4)], [50, NaN, 0, -2]);
  near(ground[10], 50 - CANOPY_SHARE * 20);
  // Two of the four rows around the edge have trees.
  near(ground[127 * 512 + 10], 50 - CANOPY_SHARE * 15);
  near(ground[128 * 512 + 10], 50 - CANOPY_SHARE * 5);
  assert.equal(ground[200 * 512 + 10], 50);
  assert.equal(ground[300], 50); // canopy tile 15/18 is not loaded
  assert.equal(dem[10], 50); // the shared cache is not changed
  assert.equal(groundTiles(tiles, layers).get("7/9"), ground);
  // A tile that arrives later is used.
  layers.trees.set("15/18", canopy(10));
  near(groundTiles(tiles, layers).get("7/9")[300], 50 - CANOPY_SHARE * 10);
  // Unknown or bare-ground source.
  assert.equal(groundTiles(tiles, { trees: layers.trees }), tiles);
  const other = { ...layers, surface: new Map([["7/8", mask]]) };
  assert.equal(groundTiles(tiles, other).get("7/9"), dem);
});
test("An imported canopy replaces the tiles inside its window for the ground too", () => {
  // Zoom 12 tile 2048/2047 starts at 0, 0 and spans 0.0879 degrees to the north and east.
  const layers = {
      surface: new Map([["2048/2047", new Uint8Array(512 * 512).fill(1)]]),
      trees: new Map([["4096/4095", canopy(10)]]),
      canopy: { west: 0, east: 0.01, south: 0, north: 0.01, width: 1, height: 1, data: [30] },
    },
    ground = terrainSampler(groundTiles(new Map([["2048/2047", flat(50)]]), layers)),
    at = (lat, lon) => {
      const { u, v } = mercator({ lat, lon });
      return ground(u, v);
    };
  near(at(0.005, 0.005), 50 - CANOPY_SHARE * 30);
  near(at(0.02, 0.02), 50 - CANOPY_SHARE * 10);
});
test("Cells whose ground may still change are calculated again", async () => {
  const radio = { agl: 10, reference: "AGL", freq: 9e8, txPower: 20, gain: 0, lnaGain: 0, threshold: -100, antenna: "isotropic", beamH: 0, beamV: 0, azimuth: 0, tilt: 0, track: null },
    a = { ...radio, lat: 0.01, lon: 0.01 },
    spot = mercator({ lat: 0.01, lon: 0.0101 }); // about 11 m away, so one segment
  const state = async (b, surface) => {
    let states;
    await calculate(
      {
        a,
        b,
        positions: Float64Array.of(spot.u, spot.v),
        step: 100,
        opts: { model: "terrain", k: 4 / 3 },
        layers: { absent: { surface } },
      },
      () => 50,
      null,
      (_, result) => (states = result.state),
    );
    return states[0];
  };
  const gone = new Set(["2048/2047"]),
    none = new Set(),
    low = { ...radio, reference: "AMSL", agl: 45 };
  assert.equal(await state(radio, none), VALID);
  assert.equal(await state(radio, gone), INCOMPLETE);
  assert.equal(await state(low, none), BLOCKED);
  assert.equal(await state(low, gone), MISSING);
  const sampler = obstructionSampler({ absent: { surface: gone } });
  assert.equal(sampler(spot.u, spot.v), 0);
  assert.equal(sampler.missed, true);
});
