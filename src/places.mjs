import { decodePoints } from "./mvt.mjs?v=places";
import { mercator, unproject } from "./terrain.mjs?v=beams";
import { openFreeMapTile } from "./obstacles.mjs?v=places";
import { TileStore } from "./tiles.mjs?v=beams";

// Names of places from OpenStreetMap through OpenFreeMap (OpenMapTiles "place" layer). A
// barangay is a village, hamlet, suburb or neighbourhood there; a town is a town or city.
// The tiles hold no borders, so a stretch of the link belongs to the NEAREST place of a
// level, which is a guess at the real boundary.
export const PLACE_Z = 12;
export const LEVELS = {
  city: "town",
  town: "town",
  village: "barangay",
  hamlet: "barangay",
  suburb: "barangay",
  neighbourhood: "barangay",
  quarter: "barangay",
};
// Furthest a place can be from the link and still name a stretch of it, in metres.
export const REACH = { barangay: 3000, town: 15000 };

// Places of one tile as { name, level, lon, lat }; null or empty for a tile without any.
export function placeTile(bytes, z, x, y) {
  if (!bytes) return [];
  const n = 2 ** z;
  return decodePoints(bytes, "place", ["name", "class"])
    .filter((p) => typeof p.name === "string" && p.name && LEVELS[p.class])
    .map((p) => ({
      name: p.name,
      level: LEVELS[p.class],
      ...unproject((x + p.x / 4096) / n, (y + p.y / 4096) / n),
    }));
}
// Tiles to read for a path (points with lat and lon): the ones it crosses and their
// neighbours, because the nearest place may be across a tile edge. Returns [x, y] pairs.
export function placeTilesAlong(points, z = PLACE_Z) {
  const n = 2 ** z,
    keys = new Set();
  for (const p of points) {
    const { u, v } = mercator(p),
      x = Math.floor(u * n),
      y = Math.floor(v * n);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        if (y + dy >= 0 && y + dy < n) keys.add(((x + dx + n) % n) + "/" + (y + dy));
  }
  return [...keys].map((k) => k.split("/").map(Number));
}
const store = new TileStore(async (z, x, y) => placeTile(await openFreeMapTile(z, x, y), z, x, y), {
  max: 256,
});
// Places around a path, or throws when a tile cannot be read.
export async function loadPlaces(points) {
  const tiles = await Promise.all(placeTilesAlong(points).map(([x, y]) => store.load(PLACE_Z, x, y)));
  return tiles.flat();
}
// Stretches of a path with the place they belong to. points have lat, lon and d (metres
// along the path). Returns { barangay: [...], town: [...] }, each stretch { from, to, name }
// with from and to as distances along the path; a stretch with no place within REACH is left
// out, and so is anything but the nearest place.
export function stretches(points, places) {
  const out = { barangay: [], town: [] };
  if (points.length < 2) return out;
  const middle = points[points.length >> 1],
    east = Math.cos((middle.lat * Math.PI) / 180) * 111320,
    north = 110540,
    at = (p) => [((p.lon - middle.lon + 540) % 360 - 180) * east, (p.lat - middle.lat) * north];
  for (const level of Object.keys(out)) {
    const list = places.filter((p) => p.level === level).map((p) => ({ name: p.name, at: at(p) })),
      reach = REACH[level] ** 2;
    let last = null;
    points.forEach((p, i) => {
      const [x, y] = at(p);
      let best = -1,
        nearest = reach;
      list.forEach((q, k) => {
        const d = (q.at[0] - x) ** 2 + (q.at[1] - y) ** 2;
        if (d < nearest) [nearest, best] = [d, k];
      });
      // A stretch reaches halfway to the samples next to it.
      const from = i ? (points[i - 1].d + p.d) / 2 : p.d,
        to = i < points.length - 1 ? (p.d + points[i + 1].d) / 2 : p.d;
      if (best < 0) last = null;
      else if (last?.id === best) last.to = to;
      else {
        last = { id: best, from, to, name: list[best].name };
        out[level].push(last);
      }
    });
    for (const s of out[level]) delete s.id;
  }
  return out;
}
// The stretch holding distance d, or undefined.
export const stretchAt = (list, d) => list.find((s) => d >= s.from && d <= s.to);
