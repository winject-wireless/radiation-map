// Index small OSM footprints in ~110 m latitude bins, independent of map zoom.
export function buildings(elements, bounds) {
  const bins = new Map();
  let count = 0;
  for (const { geometry: ring, tags = {} } of elements) {
    if (!ring || ring.length < 4 || tags.building === "no") continue;
    const metres = /^([\d.]+)\s*m?$/.exec(tags.height || "");
    const height =
      Number(metres?.[1]) || Number(tags["building:levels"]) * 3 || 6;
    if (!(height > 0 && height < 1200)) continue;
    const xs = ring.map((p) => Math.floor(p.lon * 1000)),
      ys = ring.map((p) => Math.floor(p.lat * 1000));
    const west = Math.min(...xs),
      east = Math.max(...xs),
      south = Math.min(...ys),
      north = Math.max(...ys);
    const item = { ring, height };
    count++;
    for (let x = west; x <= east; x++)
      for (let y = south; y <= north; y++) {
        const key = x * 200000 + y;
        if (!bins.has(key)) bins.set(key, []);
        bins.get(key).push(item);
      }
  }
  return { bins, count, bounds };
}
function inside({ lon, lat }, ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j];
    if (
      a.lat > lat !== b.lat > lat &&
      lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon
    )
      hit = !hit;
  }
  return hit;
}
// Raster index of a point, or -1 outside the imported window.
function canopyCell(p, r) {
  const x = r.mercator ? (p.lon * 20037508.342789244) / 180 : p.lon;
  const y = r.mercator
    ? 6378137 * Math.asinh(Math.tan((p.lat * Math.PI) / 180))
    : p.lat;
  const col = Math.floor(((x - r.west) * r.width) / (r.east - r.west));
  const row = Math.floor(((r.north - y) * r.height) / (r.north - r.south));
  if (col < 0 || row < 0 || col >= r.width || row >= r.height) return -1;
  return row * r.width + col;
}
export function canopyHeight(p, r) {
  const cell = canopyCell(p, r);
  if (cell < 0) return 0;
  const h = r.data[cell];
  return h !== r.nodata && h > 0 && h < 150 ? h : 0;
}
// Obstacle layers that do not reach every given point. Layer extents are boxes,
// so link endpoints or opposite area corners are enough to test the whole shape.
export function partialLayers(points, layers) {
  const partial = [];
  const box = layers.buildings?.bounds,
    slack = 1e-9;
  if (
    box &&
    points.some(
      (p) =>
        p.lon < box.w - slack ||
        p.lon > box.east + slack ||
        p.lat < box.s - slack ||
        p.lat > box.n + slack,
    )
  )
    partial.push("buildings");
  if (layers.canopy && points.some((p) => canopyCell(p, layers.canopy) < 0))
    partial.push("canopy");
  return partial;
}
export function obstruction(p, layers) {
  let roof = 0;
  const matches = layers.buildings?.bins.get(
    Math.floor(p.lon * 1000) * 200000 + Math.floor(p.lat * 1000),
  );
  if (matches)
    for (const b of matches)
      if (inside(p, b.ring)) roof = Math.max(roof, b.height);
  const tree = layers.canopy ? canopyHeight(p, layers.canopy) : 0;
  if (roof === 0 && tree === 0) return 0;
  return roof >= tree ? roof : -tree; // sign identifies the visible surface in the profile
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
