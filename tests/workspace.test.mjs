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
  antenna: "isotropic",
  follow: "",
  followAxes: "both",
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
    { ...defaults[1], txPower: 10, antenna: "directional", follow: "D", followAxes: "azimuth" },
    { ...defaults[1], name: "D", lon: 124, follow: "A" },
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
test("Separate TX and RX gains of an older version become one antenna gain", () => {
  const gains = [...limits, ["gain", -30, 60]],
    before = defaults.map((s) => ({ ...s, gain: 2 })),
    old = defaults.map((s, i) => ({ ...s, txGain: [8, 90][i], rxGain: 5 }));
  assert.deepEqual(
    cleanStations(old, before, gains).map((s) => s.gain),
    [8, 60],
  );
  // The new value wins, and nothing saved gives the default.
  assert.equal(cleanStations([{ ...old[0], gain: 3 }, old[1]], before, gains)[0].gain, 3);
  assert.equal(cleanStations(defaults, before, gains)[0].gain, 2);
});
test("An older single beamwidth applies to both planes", () => {
  const beams = [...limits, ["beamH", 0, 360], ["beamV", 0, 180]],
    before = defaults.map((s) => ({ ...s, beamH: 0, beamV: 0 })),
    old = defaults.map((s, i) => ({ ...s, antenna: undefined, beam: [30, 200][i] })),
    widths = (saved) => cleanStations(saved, before, beams).map((s) => [s.beamH, s.beamV]);
  assert.deepEqual(widths(old), [[30, 30], [200, 180]]);
  assert.deepEqual(widths([{ ...old[0], beamH: 60, beamV: 7 }, defaults[1]]), [[60, 7], [0, 0]]);
});
test("Inputs without an antenna type are directional if they have a beamwidth", () => {
  const beams = [...limits, ["beamH", 0, 360], ["beamV", 0, 180]],
    before = defaults.map((s) => ({ ...s, beamH: 30, beamV: 30 })),
    clean = (...changes) =>
      cleanStations(
        defaults.map((s, i) => ({ ...s, antenna: undefined, ...changes[i] })),
        before,
        beams,
      ).map((s) => [s.antenna, s.beamH, s.beamV]);
  assert.deepEqual(clean({ beam: 0 }, { beam: 12 }), [["isotropic", 30, 30], ["directional", 12, 12]]);
  assert.deepEqual(clean({ beamH: 0, beamV: 0 }, { beamH: 0, beamV: 9 }), [
    ["isotropic", 30, 30],
    ["directional", 0, 9],
  ]);
  // A saved type keeps its values, an unknown one counts as missing.
  assert.deepEqual(
    clean({ antenna: "isotropic", beamH: 5, beamV: 6 }, { antenna: "directional", beamH: 0, beamV: 0 }),
    [["isotropic", 5, 6], ["directional", 0, 0]],
  );
  // The earlier name of isotropic.
  assert.deepEqual(clean({ antenna: "ideal", beamH: 5, beamV: 6 }, {})[0], ["isotropic", 5, 6]);
  assert.deepEqual(clean({ antenna: "x", beamH: 5, beamV: 6 }, {}), [
    ["directional", 5, 6],
    ["isotropic", 30, 30],
  ]);
});
test("A station follows only another saved station", () => {
  const follow = (...values) =>
    cleanStations(
      defaults.map((s, i) => ({ ...s, follow: values[i] })),
      defaults,
      limits,
    ).map((s) => s.follow);
  assert.deepEqual(follow("B", "A"), ["B", "A"]);
  assert.deepEqual(follow("A", "C"), ["", ""]);
  assert.deepEqual(follow(undefined, { name: "A" }), ["", ""]);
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
