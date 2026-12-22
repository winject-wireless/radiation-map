import { decodePolygons } from "./mvt.mjs?v=long-coverage";

// Same tiles as the elevation data, one mask cell per elevation pixel.
export const SURFACE_Z = 12;
const SIZE = 512,
  EXTENT = 4096,
  COVERAGE = "https://single-archive-tiles.mapterhorn.com/coverage/";
// Mapterhorn uses Copernicus GLO-30 where it has no national terrain model.
const SURFACE_MODEL = "glo30";

// Sets the cells with their center inside the polygon. Rings are flat x, y lists in tile
// units of 4096, holes included (even-odd rule).
function fill(mask, rings, value) {
  const rows = Array.from({ length: SIZE }, () => []),
    cell = (v) => (v * SIZE) / EXTENT - 0.5; // cell centers at whole numbers
  for (const ring of rings)
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const ax = cell(ring[i]),
        ay = cell(ring[i + 1]),
        bx = cell(ring[j]),
        by = cell(ring[j + 1]);
      if (ay === by) continue;
      const last = Math.min(SIZE, Math.ceil(Math.max(ay, by)));
      for (let y = Math.max(0, Math.ceil(Math.min(ay, by))); y < last; y++)
        rows[y].push(ax + ((bx - ax) * (y - ay)) / (by - ay));
    }
  rows.forEach((crossings, y) => {
    crossings.sort((a, b) => a - b);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil(crossings[k])),
        to = Math.min(SIZE, Math.ceil(crossings[k + 1]));
      if (to > from) mask.fill(value, y * SIZE + from, y * SIZE + to);
    }
  });
}
// 1 where the elevation is a surface model, which contains part of the tree height, 0 where
// it is bare ground. null when all of it is bare ground.
export function surfaceMask(polygons) {
  const mask = new Uint8Array(SIZE * SIZE);
  for (const p of polygons) if (p.value === SURFACE_MODEL) fill(mask, p.rings, 1);
  for (const p of polygons) if (p.value !== SURFACE_MODEL) fill(mask, p.rings, 0);
  return mask.includes(1) ? mask : null;
}
export async function fetchSurface(z, x, y) {
  const response = await fetch(COVERAGE + [z, x, y].join("/") + ".mvt", {
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw Error("Mapterhorn coverage HTTP " + response.status);
  return surfaceMask(decodePolygons(await response.arrayBuffer(), "coverage", "source"));
}
