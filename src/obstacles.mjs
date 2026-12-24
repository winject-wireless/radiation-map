import { mercator, tileFinder, tilePosition, unproject } from "./terrain.mjs?v=beams";
import { decodeBuildings } from "./mvt.mjs?v=places";
import { SURFACE_Z, fetchSurface } from "./surface.mjs?v=beams";
import { TileStore } from "./tiles.mjs?v=beams";

export const BUILDING_Z = 14,
  CANOPY_Z = 13, // native zoom of the 9.55 m raster at 512 px per tile
  CANOPY_SIZE = 512;
const EXTENT = 4096,
  BINS = 128;

// Packs footprints of one tile into typed arrays with a 128 x 128 lookup grid.
// Rings are flat x, y lists in tile units of 4096.
export function buildingTile(features) {
  const kept = features.filter((b) => b.height > 0 && b.height < 1200),
    height = Float32Array.from(kept, (b) => b.height),
    firstRing = [0],
    firstPoint = [0],
    points = [],
    bins = Array.from({ length: BINS * BINS }, () => []);
  const bin = (v) => Math.max(0, Math.min(BINS - 1, Math.floor((v * BINS) / EXTENT)));
  kept.forEach(({ rings }, i) => {
    let west = Infinity,
      east = -Infinity,
      north = Infinity,
      south = -Infinity;
    for (const ring of rings) {
      for (let k = 0; k < ring.length; k += 2) {
        points.push(ring[k], ring[k + 1]);
        west = Math.min(west, ring[k]);
        east = Math.max(east, ring[k]);
        north = Math.min(north, ring[k + 1]);
        south = Math.max(south, ring[k + 1]);
      }
      firstPoint.push(points.length / 2);
    }
    firstRing.push(firstPoint.length - 1);
    // Tiles repeat a margin of their neighbours. Those parts are found in the other tile.
    if (east < 0 || west >= EXTENT || south < 0 || north >= EXTENT) return;
    for (let y = bin(north); y <= bin(south); y++)
      for (let x = bin(west); x <= bin(east); x++) bins[y * BINS + x].push(i);
  });
  const firstItem = [0];
  for (const b of bins) firstItem.push(firstItem.at(-1) + b.length);
  return {
    height,
    firstRing: Uint32Array.from(firstRing),
    firstPoint: Uint32Array.from(firstPoint),
    points: Float32Array.from(points),
    firstItem: Uint32Array.from(firstItem),
    items: Uint32Array.from(bins.flat()),
  };
}
// Even-odd rule over all rings, so courtyards and multipolygons work.
function inside(tile, building, x, y) {
  const { firstRing, firstPoint, points } = tile;
  let hit = false;
  for (let r = firstRing[building]; r < firstRing[building + 1]; r++) {
    const start = firstPoint[r],
      end = firstPoint[r + 1];
    for (let i = start, j = end - 1; i < end; j = i++) {
      const ay = points[2 * i + 1],
        by = points[2 * j + 1];
      if (ay > y === by > y) continue;
      const ax = points[2 * i],
        bx = points[2 * j];
      if (x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
    }
  }
  return hit;
}
function roofHeight(tile, u, v) {
  const x = u * EXTENT,
    y = v * EXTENT,
    cell = Math.floor(v * BINS) * BINS + Math.floor(u * BINS);
  let roof = 0;
  for (let k = tile.firstItem[cell]; k < tile.firstItem[cell + 1]; k++) {
    const building = tile.items[k];
    if (tile.height[building] > roof && inside(tile, building, x, y))
      roof = tile.height[building];
  }
  return roof;
}
// Raster index of a Mercator position, or -1 outside the imported window.
const HALF = 20037508.342789244;
function canopyCell(u, v, r) {
  const x = r.mercator ? (2 * u - 1) * HALF : u * 360 - 180;
  const y = r.mercator
    ? (1 - 2 * v) * HALF
    : (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;
  const col = Math.floor(((x - r.west) * r.width) / (r.east - r.west));
  const row = Math.floor(((r.north - y) * r.height) / (r.north - r.south));
  if (col < 0 || row < 0 || col >= r.width || row >= r.height) return -1;
  return row * r.width + col;
}
// Height in an imported raster, or NaN outside its window.
export function importedHeight(u, v, r) {
  const cell = canopyCell(u, v, r);
  if (cell < 0) return NaN;
  const h = r.data[cell];
  return h !== r.nodata && h > 0 && h < 150 ? h : 0;
}
const treeHeight = (tile, x, y) =>
  tile[Math.floor(y * CANOPY_SIZE) * CANOPY_SIZE + Math.floor(x * CANOPY_SIZE)];
// Returns (u, v) => surface height above ground. layers: { buildings, trees, canopy }.
// buildings and trees map "x/y" to tiles, canopy is an imported raster that
// replaces the tree tiles inside its window. absent lists tiles that are not loaded:
// reading one of them sets .missed on the sampler. .roof is the roof height at the last
// position, also below a taller tree.
export function obstructionSampler({ buildings, trees, canopy, absent }) {
  const miss = () => (sampler.missed = true);
  const finder = (tiles, z, gone) =>
    tiles?.size || gone?.size ? tileFinder(tiles, z, gone, miss) : null;
  const findRoof = finder(buildings, BUILDING_Z, absent?.buildings),
    findTree = finder(trees, CANOPY_Z, absent?.trees),
    // The ground is not final where its kind of elevation data is unknown.
    checkSurface = absent?.surface?.size
      ? tileFinder(new Map(), SURFACE_Z, absent.surface, miss)
      : null;
  const sampler = (u, v) => {
    checkSurface?.(u, v);
    const roof = findRoof ? findRoof(u, v, roofHeight, 0) : 0;
    sampler.roof = roof;
    let tree = canopy ? importedHeight(u, v, canopy) : NaN;
    if (Number.isNaN(tree)) tree = findTree ? findTree(u, v, treeHeight, 0) : 0;
    if (roof === 0 && tree === 0) return 0;
    return roof >= tree ? roof : -tree; // sign identifies the visible surface in the profile
  };
  sampler.missed = false;
  return sampler;
}

// Part of the canopy height that Copernicus GLO-30 contains. Against bare-ground models it
// was 0.3 to 0.8 of the canopy used here (Taiwan, Puerto Rico, Switzerland, Japan, Florida),
// and 0.2 to 0.6 over Philippine mangroves, which stand near sea level. The low side leaves
// obstructions too high rather than too low.
export const CANOPY_SHARE = 0.4;
const DEM_SIZE = 512, // zoom 12, so one pixel spans 2 x 2 canopy cells
  HALF_TILE = DEM_SIZE / 2;
// Mean of the 4 x 4 canopy cells around each elevation pixel, about the 30 m of GLO-30.
// Stays inside the canopy tile, so the result does not depend on which neighbours are loaded.
function meanTrees(tile) {
  const rows = new Uint16Array(CANOPY_SIZE * HALF_TILE), // sums of 4 cells along each row
    out = new Float32Array(HALF_TILE * HALF_TILE),
    last = CANOPY_SIZE - 1;
  for (let y = 0; y < CANOPY_SIZE; y++)
    for (let col = 0; col < HALF_TILE; col++) {
      const at = y * CANOPY_SIZE,
        x = 2 * col;
      rows[y * HALF_TILE + col] =
        tile[at + Math.max(0, x - 1)] +
        tile[at + x] +
        tile[at + x + 1] +
        tile[at + Math.min(last, x + 2)];
    }
  for (let row = 0; row < HALF_TILE; row++)
    for (let col = 0; col < HALF_TILE; col++) {
      const y = 2 * row;
      out[row * HALF_TILE + col] =
        (rows[Math.max(0, y - 1) * HALF_TILE + col] +
          rows[y * HALF_TILE + col] +
          rows[(y + 1) * HALF_TILE + col] +
          rows[Math.min(last, y + 2) * HALF_TILE + col]) /
        16;
    }
  return out;
}
// The same from an imported raster, NaN when the pixel is outside its window.
function meanImported(u, v, canopy) {
  if (Number.isNaN(importedHeight(u, v, canopy))) return NaN;
  const cell = 1 / (2 ** CANOPY_Z * CANOPY_SIZE);
  let sum = 0,
    count = 0;
  for (let y = -1.5; y < 2; y++)
    for (let x = -1.5; x < 2; x++) {
      const h = importedHeight(u + x * cell, v + y * cell, canopy);
      if (Number.isNaN(h)) continue;
      sum += h;
      count++;
    }
  return count ? sum / count : NaN;
}
function lowerGround(dem, mask, quarters, canopy, x, y) {
  const out = dem.slice(),
    world = 2 ** SURFACE_Z * DEM_SIZE,
    means = quarters.map((tile) => tile && meanTrees(tile));
  for (let row = 0; row < DEM_SIZE; row++)
    for (let col = 0; col < DEM_SIZE; col++) {
      const i = row * DEM_SIZE + col;
      if (!mask[i]) continue;
      let tree = canopy
        ? meanImported(
            (x * DEM_SIZE + col + 0.5) / world,
            (y * DEM_SIZE + row + 0.5) / world,
            canopy,
          )
        : NaN;
      if (Number.isNaN(tree)) {
        const mean = means[2 * (row >= HALF_TILE) + (col >= HALF_TILE)];
        if (!mean) continue;
        tree = mean[(row % HALF_TILE) * HALF_TILE + (col % HALF_TILE)];
      }
      // Never moves land below sea level.
      if (tree > 0) out[i] = Math.max(dem[i] - CANOPY_SHARE * tree, Math.min(dem[i], 0));
    }
  return out;
}
const lowered = new WeakMap(); // elevation tile => last result and what it was made from
// Elevation tiles with the trees taken out where the source is a surface model. Obstacles are
// added on top of this ground, and heights above ground start from it. Without a canopy or
// source tile the elevation stays as it is.
export function groundTiles(tiles, { surface, trees, canopy }) {
  if (!surface?.size) return tiles;
  const out = new Map();
  for (const [key, dem] of tiles) {
    const mask = surface.get(key),
      [x, y] = key.split("/").map(Number),
      quarters = [0, 1, 2, 3].map((q) =>
        trees?.get(2 * x + (q & 1) + "/" + (2 * y + (q >> 1))),
      );
    if (!mask || !(canopy || quarters.some(Boolean))) {
      out.set(key, dem);
      continue;
    }
    const parts = [mask, canopy, ...quarters];
    let last = lowered.get(dem);
    if (!last?.parts.every((part, i) => part === parts[i])) {
      last = { parts, data: lowerGround(dem, mask, quarters, canopy, x, y) };
      lowered.set(dem, last);
    }
    out.set(key, last.data);
  }
  return out;
}

let buildingUrl;
// One OpenFreeMap vector tile (OpenMapTiles schema) as bytes, or null where there is none.
export async function openFreeMapTile(z, x, y) {
  buildingUrl ??= fetch("https://tiles.openfreemap.org/planet", {
    signal: AbortSignal.timeout(15000),
  })
    .then((r) => {
      if (!r.ok) throw Error("OpenFreeMap HTTP " + r.status);
      return r.json();
    })
    .then((json) => json.tiles[0]);
  let template;
  try {
    template = await buildingUrl;
  } catch (e) {
    buildingUrl = undefined;
    throw e;
  }
  const url = template.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw Error("OpenFreeMap HTTP " + response.status);
  return response.arrayBuffer();
}
// OpenStreetMap buildings. render_height is the tagged height, levels x 3.66 m, or 5 m
// when unknown.
async function fetchBuildings(z, x, y) {
  const bytes = await openFreeMapTile(z, x, y);
  return bytes && buildingTile(decodeBuildings(bytes));
}
// Meta / WRI CHMv2, 95th percentile canopy height in 9.55 m cells, in metres.
// The public bucket sends no CORS headers, so a TiTiler server reads it for us.
// The default is ours, see deploy/meta-vegetation-titiler. Any other TiTiler that may read
// the bucket works too, for example https://titiler.xyz.
export const CANOPY_SERVER = "https://therooftoppri.nz/meta-vegetation-titiler";
const CHM =
  "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3_10m_p95/chm/";
// Base address of an entered server, the default for an empty text, null if unusable. A
// full tile address is accepted too.
export function canopyServer(text) {
  if (!text.trim()) return CANOPY_SERVER;
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash)
    return null;
  return url.origin + url.pathname.replace(/(\/cog(\/tiles.*)?)?\/*$/, "");
}
export function canopyTileUrl(z, x, y, server = CANOPY_SERVER) {
  // Files are zoom 7 quadkeys.
  let key = "";
  for (let i = z - 1; i >= z - 7; i--)
    key += ((x >> i) & 1) + 2 * ((y >> i) & 1);
  return (
    server +
    "/cog/tiles/WebMercatorQuad/" +
    [z, x, y].join("/") +
    ".png?tilesize=" +
    CANOPY_SIZE +
    // Stock TiTiler takes one or the other, depending on its version. Ours takes both.
    (server === CANOPY_SERVER ? "" : "&scale=" + CANOPY_SIZE / 256) +
    "&url=" +
    encodeURIComponent(CHM + key + ".tif")
  );
}
async function fetchCanopy(server, z, x, y) {
  const response = await fetch(canopyTileUrl(z, x, y, server), {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    // Open ocean has no file. The answer names the 404 of the bucket, with status 404 from
    // our server and 500 from others. Any other 404 is a wrong server address.
    if (/response code: 404/.test(await response.text())) return null;
    throw Error("Canopy HTTP " + response.status);
  }
  const image = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: "none",
  });
  if (image.width !== CANOPY_SIZE || image.height !== CANOPY_SIZE)
    throw Error("Canopy tiles have " + image.width + " px instead of " + CANOPY_SIZE);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CANOPY_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  image.close();
  const rgba = ctx.getImageData(0, 0, CANOPY_SIZE, CANOPY_SIZE).data,
    heights = new Uint8Array(CANOPY_SIZE * CANOPY_SIZE);
  for (let i = 0; i < heights.length; i++) {
    const h = rgba[4 * i];
    if (rgba[4 * i + 3] === 255 && h < 150) heights[i] = h;
  }
  return heights;
}

function pathTiles(points, z) {
  const found = new Map();
  let lastX, lastY;
  for (const p of points) {
    const t = tilePosition(p, z),
      x = Math.floor(t.x),
      y = Math.floor(t.y);
    if (x === lastX && y === lastY) continue;
    lastX = x;
    lastY = y;
    found.set(x + "/" + y, [x, y]);
  }
  return [...found.values()];
}
const canopyStore = (server) =>
  new TileStore((z, x, y) => fetchCanopy(server, z, x, y), {
    max: 128,
    jobMax: 64,
    parallel: 4,
  });
// Buildings, tree canopy and the kind of elevation data for the model, loaded on demand
// around paths and areas.
export class Obstacles {
  constructor(stores) {
    this.stores = stores ?? {
      buildings: new TileStore(fetchBuildings),
      trees: canopyStore(CANOPY_SERVER),
      surface: new TileStore(fetchSurface),
    };
    this.use = { buildings: true, trees: true };
    this.canopy = null;
    this.server = CANOPY_SERVER;
  }
  // Starts with an empty store, so nothing of the previous server is kept.
  useServer(server) {
    if (server === this.server) return false;
    this.server = server;
    this.stores.trees = canopyStore(server);
    return true;
  }
  get active() {
    return this.use.buildings || this.use.trees;
  }
  // Layers available now, tiles still to load, and names of layers that failed.
  // ready lists the known tiles as "layer/x/y".
  select(addresses, corners) {
    const layers = { absent: {} },
      ready = new Set(),
      wanted = [],
      failed = [];
    const add = (name, z, label) => {
      const found = this.stores[name].select(z, addresses(z));
      layers[name] = found.tiles;
      layers.absent[name] = found.absent;
      for (const key of found.ready) ready.add(name + "/" + key);
      wanted.push(...found.wanted);
      if (found.failed) failed.push(label);
    };
    if (this.use.buildings) add("buildings", BUILDING_Z, "buildings");
    if (this.use.trees) {
      layers.canopy = this.canopy;
      // An import covering both ends of a line, or opposite corners of an area, covers it all.
      if (!this.canopy || corners.some((p) => !this.importCovers(p)))
        add("trees", CANOPY_Z, "canopy");
      add("surface", SURFACE_Z, "terrain source");
    }
    return { layers, wanted, failed, ready };
  }
  // Canopy height for the map readout, from the sharpest tile already loaded.
  treeHeightAt(p) {
    const { u, v } = mercator(p);
    const imported = this.canopy ? importedHeight(u, v, this.canopy) : NaN;
    if (!Number.isNaN(imported)) return imported;
    for (let z = CANOPY_Z; z >= 8; z--) {
      const x = u * 2 ** z,
        y = v * 2 ** z;
      const tile = this.stores.trees.tiles.get(
        [z, Math.floor(x), Math.floor(y)].join("/"),
      );
      if (tile) return treeHeight(tile, x % 1, y % 1);
    }
    return NaN;
  }
  importCovers(p) {
    const { u, v } = mercator(p);
    return canopyCell(u, v, this.canopy) >= 0;
  }
  path(points) {
    return this.select((z) => pathTiles(points, z), [points[0], points.at(-1)]);
  }
  // shape comes from coverageShape().
  area(shape) {
    const { u0, u1, v0, v1 } = shape.outer;
    return this.select(
      (z) => shape.tiles(z),
      [unproject(u0, v0), unproject(u1, v1)],
    );
  }
  // Failures are remembered by the stores and reported by the next select().
  async load(wanted, progress) {
    let done = 0;
    await Promise.allSettled(
      wanted.map(({ store, z, x, y }) =>
        store.load(z, x, y).finally(() => progress?.(++done / wanted.length)),
      ),
    );
  }
}
export function canopyWindow(image, center, mercator) {
  const width = image.getWidth(),
    height = image.getHeight();
  if (width * height <= 64000000) return [0, 0, width, height];
  const [west, south, east, north] = image.getBoundingBox();
  const x = mercator ? (center.lng * 20037508.342789244) / 180 : center.lng;
  const y = mercator
    ? 6378137 * Math.asinh(Math.tan((center.lat * Math.PI) / 180))
    : center.lat;
  const col = Math.floor((width * (x - west)) / (east - west));
  const row = Math.floor((height * (north - y)) / (north - south));
  if (col < 0 || row < 0 || col >= width || row >= height)
    throw Error("Center the map inside the canopy tile first.");
  return [
    Math.max(0, col - 4000),
    Math.max(0, row - 4000),
    Math.min(width, col + 4000),
    Math.min(height, row + 4000),
  ];
}
export async function loadCanopy(file, center, progress) {
  if (!globalThis.GeoTIFF)
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src =
        "https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js";
      script.onload = resolve;
      script.onerror = () => reject(Error("GeoTIFF reader unavailable"));
      document.head.append(script);
    });
  const tif = await GeoTIFF.fromBlob(file),
    image = await tif.getImage();
  const keys = image.getGeoKeys() || {},
    mercator = keys.ProjectedCSTypeGeoKey === 3857;
  if (
    !mercator &&
    (keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey !== 4326)
  )
    throw Error("Reproject to EPSG:4326 or 3857 first.");
  const [dx, dy] = image.getResolution();
  if (!(dx > 0 && dy < 0) || image.fileDirectory.ModelTransformation)
    throw Error("Use a north-up unrotated raster.");
  const [left, top, right, bottom] = canopyWindow(image, center, mercator);
  const width = right - left,
    height = bottom - top;
  const [x, , , y] = image.getBoundingBox();
  const west = x + left * dx,
    north = y + top * dy,
    east = x + right * dx,
    south = y + bottom * dy;
  // Meta's full tiles are stored in one-row strips. Bound concurrent decompression.
  const batch = Math.max(64, image.getTileHeight());
  let data;
  for (let row = top; row < bottom; row += batch) {
    const [chunk] = await image.readRasters({
      samples: [0],
      window: [left, row, right, Math.min(row + batch, bottom)],
    });
    data ??= new chunk.constructor(width * height);
    data.set(chunk, (row - top) * width);
    progress?.(Math.min(1, (row + batch - top) / height));
  }
  return {
    data,
    width,
    height,
    west,
    south,
    east,
    north,
    mercator,
    nodata: image.getGDALNoData(),
  };
}
