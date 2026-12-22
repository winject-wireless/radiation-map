// Index small OSM footprints in ~110 m latitude bins, independent of map zoom.
export function buildings(elements) {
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
  return { bins, count };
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
export function canopyHeight(p, r) {
  const x = r.mercator ? (p.lon * 20037508.342789244) / 180 : p.lon;
  const y = r.mercator
    ? 6378137 * Math.asinh(Math.tan((p.lat * Math.PI) / 180))
    : p.lat;
  const col = Math.floor(((x - r.west) * r.width) / (r.east - r.west));
  const row = Math.floor(((r.north - y) * r.height) / (r.north - r.south));
  if (col < 0 || row < 0 || col >= r.width || row >= r.height) return 0;
  const h = r.data[row * r.width + col];
  return h !== r.nodata && h > 0 && h < 150 ? h : 0;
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
export async function loadCanopy(file) {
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
  const width = image.getWidth(),
    height = image.getHeight();
  if (width * height > 64000000)
    throw Error("Clip canopy to 64 million pixels or less.");
  const [west, south, east, north] = image.getBoundingBox();
  const [dx, dy] = image.getResolution();
  if (!(dx > 0 && dy < 0) || image.fileDirectory.ModelTransformation)
    throw Error("Use a north-up unrotated raster.");
  const [data] = await image.readRasters({ samples: [0] });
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
