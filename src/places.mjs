import { decodeLines, decodePoints } from "./mvt.mjs?v=borders";
import { mercator, unproject } from "./terrain.mjs?v=gain";
import { openFreeMapTile } from "./obstacles.mjs?v=gain";
import { TileStore } from "./tiles.mjs?v=beams";

// Names of places from OpenStreetMap through OpenFreeMap (OpenMapTiles "place" layer). A
// barangay is a village, suburb or quarter there, or else a hamlet or neighbourhood, which
// are mostly parts of one. A town is a town or city. The "boundary" layer has the borders
// between them as lines without names, so a stretch of the link belongs to the nearest
// place on its own side of them. Where borders are missing that is a guess.
export const PLACE_Z = 12; // towns and borders
export const DETAIL_Z = 14; // barangays: most of those in a city are only here
// These tiles are large in a city, up to 0.5 MB. So only those within this many metres of the
// link are read, and a link that needs more than DETAIL_MAX takes the barangays of PLACE_Z.
const DETAIL_REACH = 1000,
  DETAIL_MAX = 32;
export const LEVELS = {
  city: "town",
  town: "town",
  village: "barangay",
  hamlet: "barangay",
  suburb: "barangay",
  neighbourhood: "barangay",
  quarter: "barangay",
};
const MINOR = new Set(["hamlet", "neighbourhood"]);
// Furthest a place can be from the link and still name a stretch of it, in metres.
export const REACH = { barangay: 3000, town: 15000 };
// Highest admin_level of the borders that separate places of a level. Cities and
// municipalities are 6 in the Philippines; where they are 7 or 8, only the larger areas
// around them separate towns.
const WALLS = { barangay: 11, town: 6 };

// Places of one tile as { name, level, minor, lon, lat }; empty for a tile without any.
export function placeTile(bytes, z, x, y) {
  if (!bytes) return [];
  const n = 2 ** z;
  return decodePoints(bytes, "place", ["name", "class"])
    .filter((p) => typeof p.name === "string" && p.name && LEVELS[p.class])
    .map((p) => ({
      name: p.name,
      level: LEVELS[p.class],
      minor: MINOR.has(p.class),
      ...unproject((x + p.x / 4096) / n, (y + p.y / 4096) / n),
    }));
}
// Borders of one tile as { admin, line }, line being a list of points with lon and lat.
export function borderTile(bytes, z, x, y) {
  if (!bytes) return [];
  const n = 2 ** z;
  return decodeLines(bytes, "boundary", "admin_level").flatMap(({ value, lines }) =>
    lines.map((flat) => ({
      admin: value,
      line: Array.from({ length: flat.length / 2 }, (_, i) =>
        unproject((x + flat[2 * i] / 4096) / n, (y + flat[2 * i + 1] / 4096) / n),
      ),
    })),
  );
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
// Tiles within some metres of a path, as [x, y] pairs.
export function detailTiles(points, z = DETAIL_Z, reach = DETAIL_REACH) {
  const n = 2 ** z,
    keys = new Set();
  for (const p of points) {
    const { u, v } = mercator(p),
      pad = reach / (40075017 * Math.cos((p.lat * Math.PI) / 180));
    for (let x = Math.floor((u - pad) * n); x <= Math.floor((u + pad) * n); x++)
      for (let y = Math.floor((v - pad) * n); y <= Math.floor((v + pad) * n); y++)
        if (y >= 0 && y < n) keys.add(((x + n) % n) + "/" + y);
  }
  return [...keys].map((k) => k.split("/").map(Number));
}
const store = new TileStore(
  async (z, x, y) => {
    const bytes = await openFreeMapTile(z, x, y);
    return {
      places: placeTile(bytes, z, x, y),
      borders: z === PLACE_Z ? borderTile(bytes, z, x, y) : [],
    };
  },
  { max: 256 },
);
async function loadTiles(z, tiles) {
  const loaded = await Promise.all(tiles.map(([x, y]) => store.load(z, x, y)));
  return {
    places: loaded.flatMap((t) => t.places),
    borders: loaded.flatMap((t) => t.borders),
  };
}
// { places, borders } around a path, or throws when a tile cannot be read. Without the
// detailed tiles the barangays are those of PLACE_Z.
export async function loadPlaces(points) {
  const tiles = detailTiles(points),
    [{ places, borders }, detail] = await Promise.all([
      loadTiles(PLACE_Z, placeTilesAlong(points)),
      tiles.length <= DETAIL_MAX ? loadTiles(DETAIL_Z, tiles).catch(() => null) : null,
    ]);
  return {
    places: detail
      ? [
          ...places.filter((p) => p.level === "town"),
          ...detail.places.filter((p) => p.level === "barangay"),
        ]
      : places,
    borders,
  };
}
// Border lines [x0, y0, x1, y1] in square cells of some size, to find those near a line fast.
class Walls {
  constructor(lines, size) {
    this.size = size;
    this.cells = new Map();
    for (const line of lines) {
      const [x0, y0, x1, y1] = line.map((v) => Math.floor(v / size));
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++)
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
          const key = x + "/" + y;
          if (!this.cells.has(key)) this.cells.set(key, []);
          this.cells.get(key).push(line);
        }
    }
  }
  // Whether the line from a to b, both [x, y], crosses a wall.
  between(a, b) {
    if (!this.cells.size) return false;
    const [[ax, ay], [bx, by]] = a[0] <= b[0] ? [a, b] : [b, a],
      { size } = this,
      slope = bx > ax ? (by - ay) / (bx - ax) : 0,
      last = Math.floor(bx / size);
    for (let x = Math.floor(ax / size); x <= last; x++) {
      // The part of the line in this column, a little longer against rounding.
      const y0 = bx > ax ? ay + (Math.max(ax, x * size) - ax) * slope : ay,
        y1 = bx > ax ? ay + (Math.min(bx, (x + 1) * size) - ax) * slope : by,
        top = Math.floor((Math.max(y0, y1) + 0.01) / size);
      for (let y = Math.floor((Math.min(y0, y1) - 0.01) / size); y <= top; y++)
        for (const wall of this.cells.get(x + "/" + y) ?? [])
          if (crosses(ax, ay, bx, by, wall)) return true;
    }
    return false;
  }
}
function crosses(ax, ay, bx, by, [x0, y0, x1, y1]) {
  const side = (px, py) => (bx - ax) * (py - ay) - (by - ay) * (px - ax) >= 0,
    across = (px, py) => (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0) >= 0;
  return side(x0, y0) !== side(x1, y1) && across(ax, ay) !== across(bx, by);
}
// Places of a level on the same side of the walls as a section of the path, which itself
// crosses none: those seen from it without a wall between. When there is none, also those
// seen from other places found so, because an area can bend around a corner.
function sameSide(section, places, level, walls) {
  const seen = (from, list) => list.filter((q) => from.some((p) => !walls.between(p, q.at))),
    own = (list) => list.filter((q) => q.level === level),
    enough = (list) => list.some((q) => !q.minor),
    // Some points are enough to look from.
    some = (list, count) => list.filter((_, i) => i % Math.ceil(list.length / count) === 0),
    views = [...some(section, 8), section.at(-1)];
  let found = seen(views, own(places));
  if (enough(found)) return found;
  let next = seen(views, places),
    rest = places;
  found = own(next);
  while (next.length && !enough(found)) {
    const known = new Set(next);
    rest = rest.filter((q) => !known.has(q));
    next = seen(some(next, 16).map((q) => q.at), rest);
    found.push(...own(next));
  }
  return found;
}
// Stretches of a path with the place they belong to. points have lat, lon and d (metres
// along the path). Returns { barangay: [...], town: [...] }, each stretch { from, to, name }
// with from and to as distances along the path. A stretch with no place within REACH on its
// side of the borders is left out.
export function stretches(points, places, borders = []) {
  const out = { barangay: [], town: [] };
  if (points.length < 2) return out;
  const middle = points[points.length >> 1],
    east = Math.cos((middle.lat * Math.PI) / 180) * 111320,
    north = 110540,
    at = (p) => [((p.lon - middle.lon + 540) % 360 - 180) * east, (p.lat - middle.lat) * north],
    path = points.map(at),
    spots = places.map((p) => ({ ...p, at: at(p) }));
  for (const level of Object.keys(out)) {
    const reach = REACH[level],
      walls = new Walls(
        borders
          .filter((b) => b.admin <= WALLS[level])
          .flatMap(({ line }) => {
            const flat = line.map(at);
            return flat.slice(1).map((q, i) => [...flat[i], ...q]);
          }),
        500,
      );
    let last = null;
    for (let start = 0, end; start < path.length; start = end) {
      end = start + 1;
      while (end < path.length && !walls.between(path[end - 1], path[end])) end++;
      const section = path.slice(start, end),
        near = (q) => section.some(([x, y]) => (q.at[0] - x) ** 2 + (q.at[1] - y) ** 2 < reach ** 2),
        list = sameSide(section, spots.filter(near), level, walls);
      section.forEach(([x, y], k) => {
        const i = start + k,
          p = points[i];
        let best = null,
          nearest = Infinity;
        for (const q of list) {
          const d = (q.at[0] - x) ** 2 + (q.at[1] - y) ** 2;
          if (d >= reach ** 2 || (best && q.minor && !best.minor)) continue;
          if (d < nearest || (best.minor && !q.minor)) [nearest, best] = [d, q];
        }
        // A stretch reaches halfway to the samples next to it.
        const from = i ? (points[i - 1].d + p.d) / 2 : p.d,
          to = i < points.length - 1 ? (p.d + points[i + 1].d) / 2 : p.d;
        if (!best) last = null;
        else if (last?.place === best) last.to = to;
        else {
          last = { place: best, from, to, name: best.name };
          out[level].push(last);
        }
      });
    }
    for (const s of out[level]) delete s.place;
  }
  return out;
}
// The stretch holding distance d, or undefined.
export const stretchAt = (list, d) => list.find((s) => d >= s.from && d <= s.to);
