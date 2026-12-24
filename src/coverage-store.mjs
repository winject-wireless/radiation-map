// Calculated coverage kept in this browser (IndexedDB), so a reload shows it again. A result
// is found only by exactly the inputs it was made from, and by the model below.
//
// Fingerprint of the files that decide the cell values. tests/coverage-store.test.mjs fails
// with the new value after a change there, so results of an older model are not shown.
export const MODEL = "b6c54fabb045";
export const MODEL_FILES = [
  ...["rf", "diffraction", "terrain", "tiles", "surface", "mvt", "obstacles"],
  ...["coverage", "coverage-gpu", "coverage-worker", "coverage-map"],
];
const LIMIT = 256 * 2 ** 20, // bytes of all results together
  COUNT = 3; // tabs with different inputs, and the last ones used
const id = (key) => MODEL + " " + key;

// Keys to drop: results of another model, and the oldest ones over the limits.
export function outdated(entries, { limit = LIMIT, count = COUNT, model = MODEL } = {}) {
  let bytes = 0,
    kept = 0;
  return [...entries]
    .sort((a, b) => b.time - a.time)
    .filter((e) => {
      if (e.model !== model || kept === count || bytes + e.bytes > limit) return true;
      kept++;
      bytes += e.bytes;
      return false;
    })
    .map((e) => e.id);
}

let opened;
function database() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("radiation-map-coverage", 1);
    // The cells apart from the rest, so that a run without new cells need not write them.
    request.onupgradeneeded = () => {
      request.result.createObjectStore("info", { keyPath: "id" });
      request.result.createObjectStore("cells");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
  return opened;
}
// use(info, cells) queues requests and may return one. Resolves with its result once all is
// written. Transactions run in the order of the calls.
async function transact(mode, use) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const t = db.transaction(["info", "cells"], mode),
      request = use(t.objectStore("info"), t.objectStore("cells"));
    t.oncomplete = () => resolve(request?.result);
    t.onabort = () => reject(t.error);
    // Does not wait for the page, which may be closing. Only for writing: Chromium can end a
    // committed reading transaction before its request.
    if (mode === "readwrite") t.commit?.();
  });
}
const drop = (ids) =>
  transact("readwrite", (info, cells) => {
    for (const i of ids) info.delete(i), cells.delete(i);
  });

// Keeps a CoverageMap under its inputs. changed: it has cells that are not stored yet. False
// when it is too large or the browser refuses.
export async function keepCoverage(key, map, changed = true) {
  const { cells, bytes, ...rest } = map.save(),
    write = () =>
      transact("readwrite", (info, all) => {
        info.put({ ...rest, id: id(key), model: MODEL, bytes, time: Date.now() });
        if (changed) all.put(cells, id(key));
      });
  try {
    if (bytes > LIMIT) {
      await drop([id(key)]); // an earlier, smaller part
      return false;
    }
    try {
      await write();
    } catch (e) {
      if (e?.name !== "QuotaExceededError" || !changed) throw e;
      await clearCoverages(); // make room
      await write();
    }
    await drop(outdated(await transact("readonly", (info) => info.getAll())));
    return true;
  } catch {
    return false; // blocked or full, the app works without it
  }
}
// What save() gave for these inputs, or null.
export async function findCoverage(key) {
  try {
    const info = await transact("readonly", (store) => store.get(id(key))),
      cells = info && (await transact("readonly", (_, store) => store.get(id(key))));
    return cells ? { ...info, cells } : null;
  } catch {
    return null;
  }
}
export const dropCoverage = (key) => drop([id(key)]).catch(() => {});
export const clearCoverages = () =>
  transact("readwrite", (info, cells) => {
    info.clear();
    cells.clear();
  }).catch(() => {});
