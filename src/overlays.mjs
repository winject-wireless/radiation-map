import { Terrain, tilePosition } from "./terrain.mjs?v=beams";
import { FULL_SCALE, heightPainter } from "./elevation.mjs?v=colors";
import {
  CANOPY_SIZE,
  CANOPY_Z,
  importedHeight,
} from "./obstacles.mjs?v=places";

// Canopy height in metres and its color.
export const canopyRamp = [
  [0, 217, 247, 126],
  [5, 117, 210, 74],
  [15, 19, 165, 86],
  [30, 0, 104, 75],
  [50, 0, 50, 51],
];
export function paintPixel(dst, i, h, ramp) {
  if (!Number.isFinite(h)) {
    dst[i + 3] = 0;
    return;
  }
  let j = 1;
  while (j < ramp.length - 1 && h > ramp[j][0]) j++;
  const a = ramp[j - 1],
    b = ramp[j],
    t = Math.max(0, Math.min(1, (h - a[0]) / (b[0] - a[0])));
  for (let k = 0; k < 3; k++) dst[i + k] = a[k + 1] + t * (b[k + 1] - a[k + 1]);
  dst[i + 3] = 255;
}
const latitude = (y) =>
  (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
export function canopyBounds(r) {
  if (!r.mercator) return [r.west, r.south, r.east, r.north];
  const half = 20037508.342789244;
  return [
    (r.west / half) * 180,
    latitude((1 - r.south / half) / 2),
    (r.east / half) * 180,
    latitude((1 - r.north / half) / 2),
  ];
}
// Paints one map tile: canopy tiles first, then the imported raster over its window.
export function treePixels(dst, tile, z, x, y, size) {
  // Beyond native zoom, tile is the native ancestor and only a part of it is drawn.
  const parts = 2 ** Math.max(0, z - CANOPY_Z),
    scale = CANOPY_SIZE / (size * parts),
    left = (x % parts) * size,
    top = (y % parts) * size;
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      const h =
        tile[
          Math.floor((top + row) * scale) * CANOPY_SIZE +
            Math.floor((left + col) * scale)
        ];
      if (h > 0) paintPixel(dst, 4 * (row * size + col), h, canopyRamp);
    }
}
export function canopyPixels(dst, r, z, x, y, size) {
  const n = 2 ** z;
  for (let row = 0; row < size; row++) {
    const v = (y + (row + 0.5) / size) / n;
    for (let col = 0; col < size; col++) {
      const h = importedHeight((x + (col + 0.5) / size) / n, v, r);
      if (Number.isNaN(h)) continue;
      const i = 4 * (row * size + col);
      if (h > 0) paintPixel(dst, i, h, canopyRamp);
      else dst.fill(0, i, i + 4);
    }
  }
}
const ELEVATION_TILES = ["rfheight://elevation/{z}/{x}/{y}"],
  ELEVATION_Z = 12;
// Tiles of the map layer. The link calculation has its own cache, so that moving the map does
// not push its tiles out.
const dem = new Terrain();
// Zoom of the elevation tiles that the map shows.
const elevationZoom = (zoom) => Math.max(0, Math.min(ELEVATION_Z, Math.round(zoom)));
// Heights at places { lng, lat } in the tiles of one zoom, NaN where there is none.
async function heightsAt(places, z) {
  const at = places.map(({ lng, lat }) => tilePosition({ lon: lng, lat }, z)),
    tiles = new Map(at.map(({ x, y }) => [Math.floor(x) + "/" + Math.floor(y), null]));
  await Promise.all(
    [...tiles.keys()].map(async (key) => tiles.set(key, await dem.load(...key.split("/").map(Number), z))),
  );
  return at.map(({ x, y }) => {
    const tile = tiles.get(Math.floor(x) + "/" + Math.floor(y));
    return tile ? tile[Math.floor((y % 1) * 512) * 512 + Math.floor((x % 1) * 512)] : NaN;
  });
}
export const elevationAt = async (place, zoom) => (await heightsAt([place], elevationZoom(zoom)))[0];
// Heights on a grid over the visible part of the map.
export async function viewHeights(map, grid = 64, maxTiles = 24) {
  const { clientWidth, clientHeight } = map.getContainer(),
    places = [];
  for (let i = 0; i < grid * grid; i++) {
    // On the plane at the height of the map center. map.unproject() would read the picture back
    // from the graphics card for each point while 3D terrain is on.
    const place = map.transform.screenPointToLocation({
      x: (((i % grid) + 0.5) / grid) * clientWidth,
      y: ((Math.floor(i / grid) + 0.5) / grid) * clientHeight,
    });
    if (Math.abs(place.lng) < 180 && Math.abs(place.lat) < 85) places.push(place);
  }
  let z = elevationZoom(map.getZoom());
  const count = () =>
    new Set(
      places.map(({ lng, lat }) => {
        const { x, y } = tilePosition({ lon: lng, lat }, z);
        return Math.floor(x) + "/" + Math.floor(y);
      }),
    ).size;
  while (z > 0 && count() > maxTiles) z--;
  return heightsAt(places, z);
}
let paintHeight = heightPainter(FULL_SCALE, "terrain");
// Sets the colors of the elevation layer. The tiles on the map stay until they are painted again.
export function setElevationColors(map, scale, palette) {
  paintHeight = heightPainter(scale, palette);
  map?.getSource("elevation")?.setTiles(ELEVATION_TILES);
}
export function registerOverlays(lib, obstacles) {
  lib.addProtocol("rfheight", async ({ url }, { signal }) => {
    const [name, z, x, y] = url.slice("rfheight://".length).split("/");
    const size = 512;
    if (name === "elevation") {
      const heights = await dem.load(+x, +y, +z);
      signal.throwIfAborted();
      if (!heights) throw Error("Elevation tile unavailable");
      const img = new ImageData(size, size),
        pixels = new Uint32Array(img.data.buffer);
      // With the colors of now: they can have changed while the tile was loading.
      for (let i = 0; i < pixels.length; i++) pixels[i] = paintHeight(heights[i]);
      return { data: await createImageBitmap(img) };
    }
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const img = ctx.createImageData(size, size);
    const up = Math.max(0, z - CANOPY_Z);
    // A failed tile must not hide an import that covers the same place.
    const tile = await obstacles.stores.trees
      .load(z - up, x >> up, y >> up)
      .catch((e) => {
        if (!obstacles.canopy) throw e;
      });
    signal.throwIfAborted();
    if (tile) treePixels(img.data, tile, +z, +x, +y, size);
    if (obstacles.canopy)
      canopyPixels(img.data, obstacles.canopy, +z, +x, +y, size);
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise((resolve) => c.toBlob(resolve));
    signal.throwIfAborted();
    return { data: await blob.arrayBuffer() };
  });
}

export function installOverlays(map, canopy) {
  const before = map.getLayer("terrain-shade") ? "terrain-shade" : undefined;
  for (const name of ["elevation", "vegetation"]) {
    const trees = name === "vegetation";
    if (map.getSource(name)) continue;
    map.addSource(name, {
      type: "raster",
      tiles: trees ? ["rfheight://vegetation/{z}/{x}/{y}"] : ELEVATION_TILES,
      tileSize: 512,
      // An import can be finer than the canopy tiles.
      maxzoom: trees ? (canopy ? 18 : CANOPY_Z) : ELEVATION_Z,
      ...(trees
        ? {
            minzoom: 8, // files are zoom 7, coarser views would need several per tile
            attribution:
              '<a href="https://registry.opendata.aws/dataforgood-fb-forestsv2/">Meta / WRI canopy v2 (CC BY 4.0)</a>',
          }
        : {
            attribution:
              '<a href="https://mapterhorn.com/attribution/">Mapterhorn terrain</a>',
          }),
    });
    map.addLayer(
      {
        id: name,
        type: "raster",
        source: name,
        layout: { visibility: "none" },
        paint: { "raster-resampling": "nearest", "raster-fade-duration": 0 },
      },
      before,
    );
  }
}

export function metaTile({ lng, lat }) {
  const x = Math.floor(512 * (((lng + 180) / 360) % 1));
  const y = Math.floor(
    256 * (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI),
  );
  let key = "";
  for (let i = 8; i >= 0; i--) key += ((x >> i) & 1) + 2 * ((y >> i) & 1);
  return (
    "https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/" +
    key +
    ".tif"
  );
}
