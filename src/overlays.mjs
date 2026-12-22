import { TILE_ENDPOINT, decodeElevation } from "./terrain.mjs?v=review-1";
import { canopyHeight } from "./obstacles.mjs?v=review-1";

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
export function canopyPixels(dst, r, z, x, y, size) {
  const n = 2 ** z;
  for (let row = 0; row < size; row++) {
    const lat = latitude((y + (row + 0.5) / size) / n);
    for (let col = 0; col < size; col++) {
      const lon = ((x + (col + 0.5) / size) / n) * 360 - 180;
      const h = canopyHeight({ lat, lon }, r);
      if (h > 0) paintPixel(dst, 4 * (row * size + col), h, ramps.vegetation);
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
export function registerOverlays(lib, layers) {
  lib.addProtocol("rfheight", async ({ url }, { signal }) => {
    const [name, z, x, y] = url.slice("rfheight://".length).split("/");
    const size = name === "elevation" ? 512 : 256;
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
      if (layers.canopy)
        canopyPixels(img.data, layers.canopy, +z, +x, +y, size);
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
    if ((trees && !canopy) || map.getSource(name)) continue;
    map.addSource(name, {
      type: "raster",
      tiles: ["rfheight://" + name + "/{z}/{x}/{y}"],
      tileSize: trees ? 256 : 512,
      maxzoom: trees ? 19 : 12,
      ...(trees
        ? {
            bounds: canopyBounds(canopy),
            attribution:
              '<a href="https://datasets.wri.org/datasets/meta-tree-canopy-height">Meta / WRI canopy</a>',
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
