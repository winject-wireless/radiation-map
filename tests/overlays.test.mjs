import test from "node:test";
import assert from "node:assert/strict";
import { basemapStyle, worldImageryTile } from "../src/basemaps.mjs";
import { canopyWindow } from "../src/obstacles.mjs";
import {
  metaTile,
  canopyBounds,
  canopyPixels,
  ramps,
  paintPixel,
} from "../src/overlays.mjs";

test("World Imagery uses public Y/X tiles without credentials and retains credit", async () => {
  const source = basemapStyle("esri-public").sources["esri-world"];
  assert.equal(source.tiles[0], "esri-world://{z}/{y}/{x}");
  const { data } = await worldImageryTile(
    { url: "esri-world://18/5/7" },
    new AbortController(),
    async (url) => {
      assert.match(
        url,
        /World_Imagery\/MapServer\/tile\/18\/5\/7\?blankTile=false$/,
      );
      return new Response("tile");
    },
  );
  assert.equal(data.byteLength, 4);
  assert.match(source.attribution, /Esri/);
});
test("Missing deep World Imagery falls back to parents but outages are reported", async () => {
  const blocked = async () => {
    throw new TypeError("Failed to fetch");
  };
  const tile = (z, abort = new AbortController()) =>
    worldImageryTile({ url: `esri-world://${z}/1/1` }, abort, blocked);
  await assert.rejects(tile(19), { status: 404 });
  await assert.rejects(tile(10), (e) => e.status === undefined);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(tile(19, aborted), (e) => e.status === undefined);
});
test("Meta v1 quadkey and bounded import around center", () => {
  assert.match(metaTile({ lng: 123.855, lat: 9.64 }), /132330020.tif$/);
  const image = {
    getWidth: () => 65536,
    getHeight: () => 65536,
    getBoundingBox: () => [-1, -1, 1, 1],
  };
  assert.deepEqual(
    canopyWindow(image, { lat: 0, lng: 0 }, true),
    [28768, 28768, 36768, 36768],
  );
  assert.throws(() => canopyWindow(image, { lat: 10, lng: 1 }, true), /Center/);
});
test("Canopy tiles preserve north-up orientation and transparent gaps", () => {
  const r = {
    width: 2,
    height: 2,
    west: -180,
    east: 180,
    south: -86,
    north: 86,
    data: [15, 0, 255, 30],
    nodata: 255,
  };
  const dst = new Uint8ClampedArray(16);
  canopyPixels(dst, r, 0, 0, 0, 2);
  assert.deepEqual(
    [...dst],
    [19, 165, 86, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 104, 75, 255],
  );
  const half = 20037508.342789244;
  const bounds = canopyBounds({
    mercator: true,
    west: -half,
    east: half,
    south: -half,
    north: half,
  });
  assert.ok(Math.abs(bounds[3] - 85.051129) < 0.00001);
});
test("Elevation colors keep sea level visible and missing pixels transparent", () => {
  const d = new Uint8ClampedArray(4);
  paintPixel(d, 0, 0, ramps.elevation);
  assert.deepEqual([...d], [36, 91, 156, 255]);
  paintPixel(d, 0, NaN, ramps.elevation);
  assert.equal(d[3], 0);
});
