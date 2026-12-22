import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanStations,
  cleanView,
  clearWorkspace,
  readWorkspace,
  writeWorkspace,
} from "../src/workspace.mjs";
const store = () => {
  const items = new Map();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  };
};
const blocked = {
  getItem() {
    throw Error("denied");
  },
  setItem() {
    throw Error("full");
  },
  removeItem() {
    throw Error("denied");
  },
};
const limits = [
  ["lat", -85, 85],
  ["lon", -180, 180],
  ["agl", 0, 10000],
  ["txPower", -50, 70],
];
const defaults = ["A", "B"].map((name) => ({
  name,
  reference: "AGL",
  lat: 9,
  lon: 123,
  agl: 20,
  txPower: 29,
}));
test("A tab reads its own inputs first, a new tab the last ones used", () => {
  const first = store(),
    second = store(),
    shared = store();
  writeWorkspace({ fields: { radius: "5" } }, [first, shared]);
  writeWorkspace({ fields: { radius: "7" } }, [second, shared]);
  assert.equal(readWorkspace([first, shared]).fields.radius, "5");
  assert.equal(readWorkspace([store(), shared]).fields.radius, "7");
  clearWorkspace([first, shared]);
  assert.deepEqual(readWorkspace([first, shared]), {});
});
test("Blocked, broken and outdated storage gives an empty workspace", () => {
  writeWorkspace({ fields: {} }, [blocked]);
  clearWorkspace([blocked]);
  assert.deepEqual(readWorkspace([blocked]), {});
  assert.deepEqual(readWorkspace([]), {});
  const broken = store();
  writeWorkspace({}, [broken]);
  const [key] = broken.items.keys();
  for (const text of ["{", "null", '{"version":0,"fields":{}}']) {
    broken.setItem(key, text);
    assert.deepEqual(readWorkspace([broken]), {});
  }
});
test("Saved stations survive a round trip, invalid values do not", () => {
  const saved = [
    { ...defaults[0], lat: 10.5, reference: "AMSL", agl: -120 },
    { ...defaults[1], txPower: 10 },
    { ...defaults[1], name: "D", lon: 124 },
  ];
  assert.deepEqual(
    cleanStations(JSON.parse(JSON.stringify(saved)), defaults, limits),
    saved,
  );
  const cleaned = cleanStations(
    [
      { name: "<b>", lat: 900, lon: "1", agl: -5, reference: "x" },
      null,
      { ...defaults[1], name: "<img src=x>" },
      { ...defaults[1], name: "A" },
      { ...defaults[1], name: "S27", extra: 1 },
    ],
    defaults,
    limits,
  );
  assert.deepEqual(cleaned, [
    { ...defaults[0], lat: 85, agl: 0 },
    defaults[1],
    { ...defaults[1], name: "S27" },
  ]);
  for (const bad of [undefined, null, "AB", [defaults[0]]])
    assert.equal(cleanStations(bad, defaults, limits), defaults);
});
test("An incomplete map position gives the default", () => {
  const view = { center: [10, 60], zoom: 9, bearing: 20, pitch: 0 },
    fallback = { center: [0, 0], zoom: 1 };
  assert.deepEqual(cleanView(view, fallback), view);
  for (const bad of [
    undefined,
    null,
    { ...view, zoom: null },
    { ...view, center: [10] },
    { ...view, center: [10, 95] },
  ])
    assert.equal(cleanView(bad, fallback), fallback);
});
