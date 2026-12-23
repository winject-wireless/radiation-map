import { TILE_ENDPOINT, decodeElevation } from "./terrain.mjs?v=canopy-server";
import {
  CANOPY_SIZE,
  CANOPY_Z,
  importedHeight,
} from "./obstacles.mjs?v=canopy-server";

export const ramps = {
  elevation: [
    [0, 36, 91, 156],
    [20, 69, 176, 193],
    [100, 136, 202, 117],
    [300, 238, 210, 110],
    [1000, 194, 124, 68],
    [3000, 151, 101, 115],
    [6000, 255, 255, 255],
  ],
  vegetation: [
    [0, 217, 247, 126],
    [5, 117, 210, 74],
    [15, 19, 165, 86],
    [30, 0, 104, 75],
    [50, 0, 50, 51],
  ],
};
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
      if (h > 0) paintPixel(dst, 4 * (row * size + col), h, ramps.vegetation);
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
      if (h > 0) paintPixel(dst, i, h, ramps.vegetation);
      else dst.fill(0, i, i + 4);
    }
  }
}
const demTiles = new Map();
export function elevationAt({ lat, lng }) {
  for (let z = 12; z >= 0; z--) {
    const n = 2 ** z,
      x = ((lng + 180) / 360) * n,
      y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
    const data = demTiles.get(z + "/" + Math.floor(x) + "/" + Math.floor(y));
    if (data)
      return data[Math.floor((y % 1) * 512) * 512 + Math.floor((x % 1) * 512)];
  }
  return NaN;
}
export function registerOverlays(lib, obstacles) {
  lib.addProtocol("rfheight", async ({ url }, { signal }) => {
    const [name, z, x, y] = url.slice("rfheight://".length).split("/");
    const size = 512;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    let img;
    if (name === "elevation") {
      const src = TILE_ENDPOINT.replace("{z}", z)
        .replace("{x}", x)
        .replace("{y}", y);
      const res = await fetch(src, { signal });
      if (!res.ok) throw Error("DEM tile HTTP " + res.status);
      const bitmap = await createImageBitmap(await res.blob(), {
        colorSpaceConversion: "none",
      });
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      signal.throwIfAborted();
      img = ctx.getImageData(0, 0, size, size);
      const d = img.data,
        heights = new Float32Array(size * size);
      for (let i = 0; i < d.length; i += 4) {
        const h = d[i + 3] ? decodeElevation(d[i], d[i + 1], d[i + 2]) : NaN;
        heights[i / 4] = h;
        paintPixel(d, i, h, ramps.elevation);
      }
      demTiles.set([z, x, y].join("/"), heights);
      if (demTiles.size > 32) demTiles.delete(demTiles.keys().next().value);
    } else {
      img = ctx.createImageData(size, size);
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
    }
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
      tiles: ["rfheight://" + name + "/{z}/{x}/{y}"],
      tileSize: 512,
      // An import can be finer than the canopy tiles.
      maxzoom: trees ? (canopy ? 18 : CANOPY_Z) : 12,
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
