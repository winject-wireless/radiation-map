import { BeamLayer, signalRange, stem } from "./beams.mjs?v=gain";
import * as views from "./profile-view.mjs?v=profile";
import { initInsets } from "./insets.mjs?v=insets";
import { initMarquee } from "./marquee.mjs?v=marquee";
import { setText } from "./icons.mjs?v=icons";
import {
  CoverageMap,
  INCOMPLETE,
  VALID,
  coverageShape,
  gridLevels,
  quality,
} from "./coverage-map.mjs?v=gain";
import {
  clearCoverages,
  dropCoverage,
  findCoverage,
  keepCoverage,
} from "./coverage-store.mjs?v=borders";
import {
  metaTile,
  registerOverlays,
  installOverlays,
  elevationAt,
  viewHeights,
  setElevationColors,
  canopyRamp,
  canopyBounds,
} from "./overlays.mjs?v=gain";
import { FULL_SCALE, MIN_SPAN, autoLimits, scaleLabels } from "./elevation.mjs?v=colors";
import { gradient, packedColors } from "./colors.mjs?v=colors";
import {
  CoveragePool,
  gpuWorkers,
  mapBytes,
  shareFlat,
  workerCount,
} from "./coverage-pool.mjs?v=beams";
import {
  Obstacles,
  CANOPY_SERVER,
  CANOPY_Z,
  canopyServer,
  loadCanopy,
  groundTiles,
  obstructionSampler,
} from "./obstacles.mjs?v=gain";
import { Completion } from "./completion.mjs?v=beams";
import { loadPlaces, stretches, stretchAt } from "./places.mjs?v=borders";
import { initTabs, initLowerTabs } from "./tabs.mjs?v=tablet";
import { watchUpdates } from "./update.mjs?v=update";
const obstacles = new Obstacles();
import { basemapStyle, loadEsriStyle, worldImageryTile } from "./basemaps.mjs?v=beams";
import {
  R,
  C,
  distance,
  aim,
  altitude,
  bearing,
  profilePoints,
  link,
  antennaGain,
  eirp,
  receiveGain,
  hasBeam,
  clamp,
} from "./rf.mjs?v=gain";
import {
  Terrain,
  TILE_ENDPOINT,
  mercator,
  terrainSampler,
} from "./terrain.mjs?v=gain";
import {
  cleanStations,
  cleanView,
  clearWorkspace,
  readWorkspace,
  stores,
  writeWorkspace,
} from "./workspace.mjs?v=share";
import { History } from "./history.mjs?v=share";
import { decodeLink, shareLink, sharedPart } from "./share.mjs?v=share";
const $ = (id) => document.getElementById(id),
  f = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : "—"),
  terrain = new Terrain();
const stations = [
  {
    lat: 9.651,
    lon: 123.873,
    agl: 20,
    txPower: 29,
  },
  {
    lat: 9.62,
    lon: 123.837,
    agl: 40,
    txPower: 19,
  },
];
stations.forEach((station, i) =>
  Object.assign(station, {
    name: "AB"[i],
    reference: "AGL",
    antenna: "isotropic", // or "directional" with the settings below
    beamH: 30,
    beamV: 30,
    azimuth: 0,
    tilt: 0,
    follow: "", // name of the station the antenna is aimed at
    followAxes: "both", // or "azimuth"
    gain: 2,
    lnaGain: 0,
    sensitivity: -120,
  }),
);
const heightFields = [["agl", "Height (m)", 0, 10000, 1]];
// One antenna per station, used for TX and RX.
const gainFields = [["gain", "Gain (dBi)", -30, 60, 0.1]],
  beamFields = [
    ["beamH", "H beam ° (0 = all)", 0, 360, 0.1, "Full horizontal half-power beamwidth. 0 has no horizontal roll-off."],
    ["beamV", "V beam ° (0 = all)", 0, 180, 0.1, "Full vertical half-power beamwidth. 0 has no vertical roll-off."],
  ],
  aimFields = [
    ["azimuth", "Azimuth (°)", 0, 360, 0.1],
    ["tilt", "Elevation (°)", -90, 90, 0.1],
  ],
  antennaFields = [...gainFields, ...beamFields, ...aimFields];
const txFields = [["txPower", "TX power (dBm)", -50, 70, 0.1]];
const rxFields = [
  ["lnaGain", "LNA gain (dB)", 0, 60, 0.1],
  ["sensitivity", "RX threshold (dBm)", -160, 0, 1],
];
// Inputs of the last visit, see saveWorkspace.
const saved = readWorkspace(),
  PAIRS = ["origin", "candidate", "from", "to"],
  DEFAULTS = structuredClone(stations),
  LIMITS = [
    ["lat", -85, 85],
    ["lon", -180, 180],
    ...[...heightFields, ...antennaFields, ...txFields, ...rxFields].map(([key, , min, max]) => [key, min, max]),
  ],
  cleaned = (list) => cleanStations(list, structuredClone(DEFAULTS), LIMITS);
stations.splice(0, Infinity, ...cleaned(saved.stations));
let map,
  markers = [],
  lastResult = null,
  revision = 0,
  job = 0,
  coverage = null,
  timer,
  contourSource;
let pin = null,
  unplaced = null, // station just added, dropped again if its placement is cancelled
  auto = false,
  refresh,
  pool;
const HINT = "Drag a point or select its pin to place it.",
  ESRI_ERROR = "Esri World Imagery unavailable here. Try another basemap.";
const pointName = (i) => stations[i].name;
// Names stay with their station, so removing C does not rename D.
function freeName() {
  for (let i = 0; ; i++) {
    const name = i < 26 ? String.fromCharCode(65 + i) : "S" + (i + 1);
    if (!stations.some((s) => s.name === name)) return name;
  }
}
const pair = () => [+$("from").value, +$("to").value];
const names = () => pair().map(pointName);
function syncPair(left, right) {
  if ($(left).value === $(right).value)
    $(right).value = $(left).value === "0" ? "1" : "0";
}
function updateDirections() {
  const [a, b] = names();
  $("dirAB").textContent = a + " → " + b + " · RX at " + b;
  $("dirBA").textContent = b + " → " + a + " · RX at " + a;
}
// The origin and the candidate can follow a station. Others keep their choice for when they
// become one of them.
const canFollow = (i) => i === +$("origin").value || i === +$("candidate").value;
// Index of the station that the directional antenna of station i follows, or -1.
const followed = (i) =>
  canFollow(i) && stations[i].antenna === "directional"
    ? stations.findIndex((s) => s.name === stations[i].follow)
    : -1;
// Moving or changing station i changes the coverage.
const inCoverage = (i) =>
  [+$("origin").value, +$("candidate").value].some(
    (j) => j === i || followed(j) === i,
  );
// Ground elevation (u, v) => metres along points, with what obstacles.path() returns. Uses
// the tiles loaded so far.
async function groundAlong(points) {
  const tiles = await terrain.prepare(points),
    found = obstacles.path(points);
  return { ...found, ground: terrainSampler(groundTiles(tiles, found.layers)) };
}
// Antenna altitude in metres, NaN without elevation data. Missing tiles are added to the
// list missing. Without a list they are loaded first.
async function antennaAltitude(station, missing) {
  if (station.reference === "AMSL") return station.agl;
  if (!missing) await obstacles.load(obstacles.path([station]).wanted);
  const { ground, wanted } = await groundAlong([station]);
  missing?.push(...wanted);
  const { u, v } = mercator(station);
  return altitude(station, ground(u, v));
}
// Station i for a link or a coverage run. A station that follows another one is aimed at the
// place of that one, in coverage too. So the grid shows the beam of the origin in that
// direction, and a candidate that turns to the followed station from every cell.
// missing is as in antennaAltitude().
async function radio(i, missing) {
  const target = followed(i),
    both = stations[i].followAxes === "both",
    s = { ...stations[i], freq: frequency(), track: null };
  // Without a beam the direction has no effect, so the elevation there is not needed.
  if (target < 0 || !hasBeam(s)) return s;
  const at = { ...stations[target] },
    z = both ? await antennaAltitude(at, missing) : 0;
  if (!Number.isFinite(z)) throw Error("Elevation unavailable at " + at.name);
  s.track = { both, at: { lat: at.lat, lon: at.lon, z } };
  return s;
}
// Shows where a following antenna points. Its fields are read-only then, and get the entered
// angles back afterwards.
async function updateAim() {
  const id = readingRevision,
    current = () => id === readingRevision,
    { k } = options();
  for (let i = 0; i < stations.length; i++) {
    const target = followed(i);
    if (target < 0) {
      showAim(i, stations[i], false);
      continue;
    }
    const find = async () => {
      const at = { ...stations[target] },
        own = { ...stations[i], track: { both: stations[i].followAxes === "both", at } },
        wanted = [],
        [z, zAt] = await Promise.all([own, at].map((s) => antennaAltitude(s, wanted)));
      at.z = zAt;
      return { angles: aim(own, z, k), wanted };
    };
    const { angles, wanted } = await find();
    if (!current()) return;
    showAim(i, angles, true);
    if (wanted.length)
      completion.run(find, wanted, current).then(
        (found) => found && showAim(i, found.angles, true),
        () => {}, // keeps the first angles
      );
  }
}
function showAim(i, angles, following) {
  const s = stations[i];
  if (following && Number.isFinite(angles.azimuth + angles.tilt)) aims.set(s, angles);
  else aims.delete(s);
  updateBeams();
  for (const [key, digits, follows] of [
    ["azimuth", 1, following],
    ["tilt", 2, following && s.followAxes === "both"],
  ]) {
    const el = document.querySelector(`[data-radio="${i}"][data-key="${key}"]`);
    if (follows)
      el.value = Number.isFinite(angles[key]) ? +angles[key].toFixed(digits) % 360 : "";
    else if (el.disabled) el.value = s[key];
    el.disabled = follows;
  }
}
// Beam and direction show for a directional antenna only. The origin and candidate have the
// choice of all other stations to follow.
function updateAntennaControls() {
  [...$("stations").children].forEach((card, i) => {
    card.querySelector('[data-key="antenna"]').value = stations[i].antenna;
    card.querySelector(".directional").hidden = stations[i].antenna !== "directional";
    card.querySelector(".follow").hidden = !canFollow(i);
    const list = card.querySelector('[data-key="follow"]');
    list.replaceChildren(
      new Option("Not following", ""),
      ...stations.filter((_, j) => j !== i).map((s) => new Option(s.name, s.name)),
    );
    list.value = stations[i].follow;
    const axes = card.querySelector('[data-key="followAxes"]');
    axes.value = stations[i].followAxes;
    axes.disabled = !stations[i].follow;
  });
}
// Exact link with each station's own height, power and beam. result is null when
// unavailable, below lists the stations with an AMSL height under the ground. Obstacles use
// the tiles loaded so far, wanted lists the missing ones.
async function pointLink(i, j) {
  const opts = options(),
    missing = [],
    [a, b] = await Promise.all([radio(i, missing), radio(j, missing)]),
    d = distance(a, b);
  if (d < 1) return { result: null, wanted: [], failed: [] };
  const p = profilePoints(a, b, step());
  const { ground, layers, wanted, failed } = await groundAlong(p);
  const obstacle = obstructionSampler(layers);
  for (const x of p) {
    const { u, v } = mercator(x);
    x.h = ground(u, v);
    x.obstacle = obstacle(u, v);
    x.roof = obstacle.roof;
  }
  return {
    result: link(p, a, b, opts),
    below: [[i, a, p[0].h], [j, b, p.at(-1).h]]
      .filter(([, s, h]) => altitude(s, h) < h)
      .map(([at, s, h]) => ({ name: pointName(at), height: s.agl, ground: h })),
    wanted: [...missing, ...wanted],
    failed,
  };
}
const completion = new Completion((wanted) => obstacles.load(wanted), {
  onChange: showObstacleStatus,
});
let linkFailed = []; // layers with missing tiles on the selected link
function showObstacleStatus() {
  setText($("obstacleStatus"), completion.busy
    ? "Loading buildings and canopy…"
    : linkFailed.length
      ? "⚠ Some " + linkFailed.join(" and ") + " data is unavailable."
      : "Loads automatically around links and coverage.");
}
// Calculates a link with the tiles loaded so far, and again once the missing ones are here.
// show(found, loading) runs for each result while current() is true.
async function showLink(i, j, current, show) {
  const calculate = () => pointLink(i, j),
    first = await calculate();
  if (!current()) return;
  const loading = first.wanted.length > 0;
  show(first, loading);
  if (!loading) return;
  // Not awaited, so other links show their first result meanwhile.
  return {
    done: completion.run(calculate, first.wanted, current).then((found) => {
      if (!found) return;
      if (found.wanted.length && !found.failed.length) found.failed = ["obstacle"];
      show(found, false);
    }),
  };
}
// RSSI at every station, straight from the origin. Independent of the coverage grid
// and its candidate settings.
let readingRevision = 0;
async function updateReadings() {
  const id = ++readingRevision,
    current = () => id === readingRevision,
    origin = +$("origin").value;
  updateGrounds().catch(() => {});
  updateAim().catch(() => {}); // without elevation the readings show no data
  for (let i = 0; i < stations.length; i++) {
    if (i === origin) {
      showReading(i, "origin");
      continue;
    }
    const show = ({ result, below, failed }, loading) =>
      showReading(
        i,
        !result && below?.length
          ? below.map((s) => s.name).join(" and ") + " below ground"
          : "← " +
              pointName(origin) +
              // Two models: one per line, after the name.
              (result?.ab.itm ? "\n" : " ") +
              (result
                ? estimates(result.ab, "rx", "\n") + " dBm" + (loading ? " …" : failed.length ? " ⚠" : "")
                : "no data"),
      );
    const noData = () => current() && show({ result: null });
    const rest = await showLink(origin, i, current, show).catch(noData);
    if (!current()) return;
    rest?.done.catch(noData);
  }
}
function showReading(i, text) {
  setText($("reading" + i), text);
  const badge = markers[i]?.getElement().querySelector("small");
  if (badge) setText(badge, text);
}
function appendStation(i) {
  for (const id of ["origin", "candidate", "from", "to"]) {
    $(id).add(new Option(pointName(i), String(i)));
  }

  const name = pointName(i);
  const inputs = (fields) =>
    fields
      .map(
        ([key, label, min, max, step, title = ""]) =>
          `<label title="${title}">${label}<input autocomplete="off" type="number" data-radio="${i}" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${stations[i][key]}"></label>`,
      )
      .join("");
  const d = document.createElement("article");
  d.className = "station";
  d.innerHTML =
    `<div class="location"><span class="point ${name}">${name}</span><label><output id="reading${i}"></output><input autocomplete="off" readonly id="loc${i}" aria-label="Point ${name} coordinates"></label>
  <button class="pin" id="pin${i}" title="Pin point ${name} on map" aria-label="Pin point ${name}" aria-pressed="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/></svg></button>
  <button class="pin" id="duplicate${i}" title="Add a station with the settings of ${name}" aria-label="Duplicate ${name}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M15 9V6.5A2.5 2.5 0 0 0 12.5 4h-6A2.5 2.5 0 0 0 4 6.5v6A2.5 2.5 0 0 0 6.5 15H9"/></svg></button>${i > 1 ? `<button class="pin danger" id="remove${i}" title="Remove ${name}" aria-label="Remove ${name}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5h6V7"/></svg></button>` : ""}</div>
  <details><summary>Radio settings</summary><div class="station-body"><div class="fieldrow"><label>Reference<select autocomplete="off" data-radio="${i}" data-key="reference"><option>AGL</option><option>AMSL</option></select></label>${inputs(heightFields)}</div>
  <fieldset><legend>Antenna</legend><div class="fieldrow"><label title="Isotropic: the full gain in every direction. Directional: a beam with a width and a direction, and the gain that follows from it.">Type<select autocomplete="off" data-radio="${i}" data-key="antenna"><option value="isotropic">Isotropic</option><option value="directional">Directional</option></select></label>${inputs(gainFields)}</div>
  <div class="directional"><div class="fieldrow">${inputs(beamFields)}</div>
  <div class="fieldrow follow"><label title="Keeps this antenna aimed at another station">Follow station<select autocomplete="off" data-radio="${i}" data-key="follow"></select></label><label>Follow with<select autocomplete="off" data-radio="${i}" data-key="followAxes"><option value="both">Both axes</option><option value="azimuth">Azimuth only</option></select></label></div>
  <div class="fieldrow">${inputs(aimFields)}</div></div></fieldset>
  <fieldset><legend>TX <output id="eirp${i}" title="Peak EIRP: TX power plus antenna gain"></output></legend><div class="fieldrow">${inputs(txFields)}</div></fieldset>
  <fieldset><legend>RX <output id="receiveGain${i}" title="Antenna gain plus LNA gain"></output></legend><div class="fieldrow">${inputs(rxFields)}</div></fieldset>
</div></details>`;
  $("stations").append(d);
  $("pin" + i).onclick = () => (pin === i ? cancelPin() : arm(i));
  $("duplicate" + i).onclick = () => addStation(stations[i]);
  if (i > 1) $("remove" + i).onclick = () => removeStation(i);
  const field = (key) => d.querySelector(`[data-key="${key}"]`);
  field("reference").value = stations[i].reference;
  if (stations[i].reference === "AMSL") field("agl").min = -500;
  updateAntennaControls();
  updateMarker(i);
  updateBudget(i);
  if (map && !markers[i]) addMarker(i);
}
function updateBudget(i) {
  // Read-only with the gain of the pattern for a directional antenna. The entered one is kept.
  const field = document.querySelector(`[data-radio="${i}"][data-key="gain"]`),
    derived = stations[i].antenna === "directional";
  field.disabled = derived;
  field.value = derived ? +antennaGain(stations[i]).toFixed(1) : stations[i].gain;
  field.closest("label").title = derived
    ? "Peak gain of the pattern with these beamwidths, without losses"
    : "Gain in every direction";
  $("eirp" + i).textContent = "EIRP " + f(eirp(stations[i])) + " dBm";
  $("receiveGain" + i).textContent = "Gain " + f(receiveGain(stations[i])) + " dB";
}
// New station with the given settings, at the map center until it is placed.
function addStation(settings) {
  const { lat, lng } = map?.getCenter() ?? { lat: 9.64, lng: 123.855 },
    i = stations.length;
  stations.push({ ...settings, name: freeName(), lat, lon: lng });
  appendStation(i);
  arm(i);
  unplaced = stations[i];
  updateReadings();
}
// A and B always exist. Later stations shift down one index, so cards and lists are rebuilt.
function removeStation(i) {
  arm(null);
  const lists = ["origin", "candidate", "from", "to"],
    chosen = lists.map((id) => stations[+$(id).value]),
    open = [...$("stations").querySelectorAll("details")].map((d) => d.open),
    affectsCoverage = inCoverage(i);
  const [removed] = stations.splice(i, 1);
  for (const s of stations) if (s.follow === removed.name) s.follow = "";
  markers.splice(i, 1)[0]?.remove();
  open.splice(i, 1);
  for (const id of lists) $(id).replaceChildren();
  $("stations").replaceChildren();
  stations.forEach((_, j) => appendStation(j));
  $("stations")
    .querySelectorAll("details")
    .forEach((d, j) => (d.open = open[j]));
  lists.forEach((id, k) => {
    // A removed choice falls back to A, or to B when its partner list already uses A.
    const kept = stations.indexOf(chosen[k]);
    const fallback = chosen[k ^ 1] === stations[0] ? 1 : 0;
    $(id).value = String(kept >= 0 ? kept : fallback);
  });
  updateAntennaControls();
  updateDirections();
  updateReadings();
  if (chosen.slice(2).includes(removed)) resetResult("Updating link…");
  schedule(affectsCoverage);
}
// Cards and lists of all stations. pairs has the chosen index for each list.
function buildStations(pairs) {
  for (const id of PAIRS) $(id).replaceChildren();
  $("stations").replaceChildren();
  stations.forEach((_, i) => appendStation(i));
  $("candidate").value = $("to").value = "1";
  for (const id of PAIRS) {
    const i = pairs?.[id];
    if (Number.isInteger(i) && stations[i]) $(id).value = String(i);
  }
  syncPair("origin", "candidate");
  syncPair("from", "to");
  updateAntennaControls();
}
function stationInputs() {
  buildStations(saved.pairs);
  if ($("from").value !== "0" || $("to").value !== "1") updateDirections();
  $("addStation").onclick = () =>
    addStation({
      ...stations[1],
      reference: "AGL",
      agl: 10,
      antenna: "isotropic",
      follow: "",
    });
  $("stations").addEventListener("change", (e) => {
    const t = e.target;
    if (!t.dataset.radio) return;
    const station = stations[+t.dataset.radio],
      key = t.dataset.key;
    if (t.tagName === "SELECT") {
      station[key] = t.value;
      if (key === "reference") {
        const height = t.closest("article").querySelector('[data-key="agl"]');
        height.min = t.value === "AMSL" ? -500 : 0;
        height.value = station.agl = Math.max(+height.min, station.agl);
      } else updateAntennaControls();
    } else if (Number.isFinite(t.valueAsNumber))
      station[key] = clamp(t.valueAsNumber, +t.min, +t.max);
    t.value = station[key];
    updateBudget(+t.dataset.radio);
    schedule(inCoverage(+t.dataset.radio));
  });
}
function cancelPin() {
  const i = stations.indexOf(unplaced);
  if (i >= 0) removeStation(i);
  else arm(null);
}
function arm(i) {
  if (unplaced) remember(); // it stays where it is now
  pin = i;
  unplaced = null;
  for (let j = 0; j < stations.length; j++)
    $("pin" + j).setAttribute("aria-pressed", String(j === i));
  $("pinNotice").hidden = i === null;
  $("map").classList.toggle("pinning", i !== null);
  if (i !== null) {
    $("pinText").textContent = "Click map to place " + pointName(i);
    if (getComputedStyle($("tabbar")).display !== "none")
      $("map").scrollIntoView({ block: "center" });
  }
}
function updateMarker(i) {
  const { lat, lon } = stations[i];
  markers[i]?.setLngLat([lon, lat]);
  $("loc" + i).value = lat.toFixed(6) + ", " + lon.toFixed(6);
}
function movePoint(i, p, dragging = false) {
  stations[i].lat = clamp(p.lat, -85, 85);
  stations[i].lon = clamp(p.lng, -180, 180);
  updateMarker(i);
  schedule(inCoverage(i), dragging);
}
// Show the value that is really used: out-of-range input is clamped, blank input gets the default.
function normalizeNumber(id) {
  const el = $(id),
    n = el.valueAsNumber;
  el.value = Number.isFinite(n) ? clamp(n, +el.min, el.max === "" ? Infinity : +el.max) : el.defaultValue;
}
function frequency() {
  return clamp(Number($("frequency").value) || 915, 20, 20000);
}
function options() {
  return {
    model: $("model").value,
    k: clamp(Number($("kfactor").value) || 4 / 3, 0.5, 4),
  };
}
function step() {
  return obstacles.active
    ? 5
    : clamp(Number($("step").value) || 30, 10, 300);
}
function lineData() {
  return {
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: pair().map((i) => [stations[i].lon, stations[i].lat]),
    },
    properties: {},
  };
}
// 3D pattern of every directional antenna.
const beamLayer = new BeamLayer(),
  aims = new WeakMap(); // station that follows another one -> its last direction
const grounds = new WeakMap(); // station with an AMSL height -> ground elevation there
// Antenna height above ground in metres, 0 while the ground of an AMSL height is not known.
const aboveGround = (s) =>
  s.reference === "AMSL" ? Math.max(0, s.agl - (grounds.get(s) ?? s.agl)) : s.agl;
async function updateGrounds() {
  for (const s of stations.filter((s) => s.reference === "AMSL")) {
    const { lat, lon } = s,
      { ground } = await groundAlong([{ lat, lon }]),
      { u, v } = mercator({ lat, lon }),
      z = ground(u, v);
    // A newer call follows when the station has moved on.
    if (Number.isFinite(z) && s.lat === lat && s.lon === lon) grounds.set(s, z);
  }
  updateBeams();
}
// The points float at the height of their antennas, with a line down to the ground.
beamLayer.onFrame = (lift) =>
  stations.forEach((s, i) => {
    if (!markers[i]) return;
    const [x, y] = lift(s, aboveGround(s)),
      old = markers[i].getOffset(),
      { length, turn } = stem([x, y], map.getPitch()),
      { style } = markers[i].getElement();
    style.setProperty("--stem", length.toFixed(1) + "px");
    style.setProperty("--turn", turn.toFixed(1) + "deg");
    if (Math.hypot(x - old.x, y - old.y) >= 0.05) markers[i].setOffset([x, y]);
  });
const peakOf = (s) => (followed(stations.indexOf(s)) >= 0 && aims.get(s)) || s;
function updateBeams() {
  const directional = stations.filter(hasBeam),
    level = -$("beamsEdge").value, // dBm, the slider goes from 0 down to -100
    size = (s) => signalRange(eirp(s), level, frequency() * 1e6),
    metres = (d) => (d < 1000 ? f(d, d < 10 ? 1 : 0) + " m" : f(d / 1000, d < 1e5 ? 1 : 0) + " km");
  $("beamsEdgeValue").textContent = (level || 0) + " dBm";
  $("beamsEdge").setAttribute("aria-valuetext", (level || 0) + " dBm");
  $("beamsReach").textContent = directional.map((s) => s.name + " " + metres(size(s))).join(" · ");
  $("beamsTool").hidden = !directional.length;
  beamLayer.opacity = +$("beamsAlpha").value / 100;
  beamLayer.update(
    $("beams").checked
      ? directional.map((s) => ({
          lat: s.lat,
          lon: s.lon,
          beamH: s.beamH,
          beamV: s.beamV,
          peak: peakOf(s),
          size: size(s),
          height: aboveGround(s),
        }))
      : [],
  );
}
function updateLine() {
  updateBeams();
  if (map?.getSource("radio-link")) {
    map.getSource("radio-link").setData(lineData());
    map.setPaintProperty(
      "radio-link",
      "line-color",
      lastResult ? (lastResult.ab.blocked ? "#e5a74b" : "#39ca89") : "#70b3fa",
    );
  }
}
function stopJob() {
  ++job;
  clearTimeout(refresh);
  pool?.stop();
  pool = null;
  $("run").disabled = false;
  $("cancel").hidden = true;
  $("progress").hidden = true;
}
function refreshCoverage(dragging = false) {
  // Only moving a candidate that is not followed keeps earlier results. Outdated ones also
  // go when automatic updates are off, after Cancel.
  if (coverageMap && coverageMap.key !== coverageKey()) {
    removeRaster();
    if (!auto) $("mapNote").textContent = HINT;
  }
  if (!auto) return;
  stopJob();
  $("mapNote").textContent = "Coverage update pending…";
  $("cancel").hidden = false;
  if (!dragging) refresh = setTimeout(runCoverage, 250);
}
function schedule(affectsCoverage = true, dragging = false) {
  revision++;
  updateLine();
  // Throttle, not debounce: the link must keep updating during a continuous drag.
  timer ||= setTimeout(() => {
    timer = 0;
    recompute();
  }, 60);
  if (affectsCoverage) refreshCoverage(dragging);
  if (!dragging) remember();
}
async function recompute() {
  const id = ++revision,
    ends = pair().map((i) => stations[i]),
    d = distance(...ends);
  updateReadings();
  $("distance").textContent = f(d / 1000, 2) + " km";
  $("linkStatus").textContent = "Sampling terrain…";
  if (d < 1) {
    resetResult("Stations must be at least 1 m apart");
    return;
  }
  try {
    const rest = await showLink(...pair(), () => id === revision, showSelectedLink);
    await rest?.done;
  } catch (e) {
    if (id === revision) resetResult(e.message || "Terrain unavailable");
  }
}
function showSelectedLink({ result, below, failed }, loading) {
  if (!result) {
    resetResult(
      below?.length
        ? below
            .map((s) => `${s.name} is at ${f(s.height)} m AMSL, below its ground at ${f(s.ground)} m`)
            .join(". ") + ". Raise it or use AGL."
        : "Missing elevation",
      below?.length ? "Station below ground" : undefined,
    );
    return;
  }
  lastResult = result;
  renderResult(result);
  updateLine();
  if (loading) $("linkStatus").textContent = "Loading buildings and canopy…";
  else {
    if (failed.length)
      setText($("linkStatus"), "⚠ Missing " + failed.join(" and ") + " on part of the path");
    linkFailed = failed;
    showObstacleStatus();
  }
  $("systemStatus").textContent =
    "Terrain z12 · " + result.g.points.length + " samples · link CPU";
}
// A line breaks between two values, not between a name, its number and its unit.
const unbroken = (text) => text.replace(/ (?=[-+]?\d|\(\d|gain\b|dBm?\b|m\b)/g, "\u00a0");
function resetResult(msg, ground = "Terrain unavailable") {
  lastResult = null;
  linkFailed = [];
  showObstacleStatus();
  $("linkStatus").textContent = msg;
  for (const d of ["AB", "BA"]) {
    $("rx" + d).innerHTML = "— <small>dBm</small>";
    $("rx" + d).className = "value";
    $("margin" + d).textContent = "Margin — dB";
    $("margin" + d).className = "margin";
    $("budget" + d).textContent = "EIRP —";
    $("loss" + d).textContent = "Path loss —";
    $("itm" + d).textContent = "";
    showAngles(d, null, null);
  }
  $("los").textContent = "—";
  $("los").className = "value smallvalue";
  $("clearance").textContent = "60% Fresnel clearance —";
  $("ground").textContent = ground;
  drawProfile();
  updateLine();
}
// Antenna pointing angles in degrees, null when unknown.
function showAngles(dir, azimuth, elevation) {
  const known = azimuth !== null,
    rise = Math.round(elevation * 100) / 100 || 0, // never -0
    compass = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  $("az" + dir).textContent = known
    ? f((Math.round(azimuth * 10) % 3600) / 10) + "° " + compass[Math.round(azimuth / 45) % 8]
    : "—";
  $("el" + dir).textContent = known
    ? (rise > 0 ? "+" : "") + f(rise, 2) + "°"
    : "—";
  $("azNeedle" + dir).setAttribute("transform", `rotate(${azimuth ?? 0})`);
  $("elNeedle" + dir).setAttribute("transform", `rotate(${-(elevation ?? 0)})`);
}
// Value of one direction, with the names of the models if there are two. The first one is the
// model of the coverage map.
const MODELS = ["ITU", "L–R"];
function estimates(q, key, between = " · ") {
  const values = [q, q.itm].filter(Boolean).map((x) => signed(x[key], key));
  return values.length < 2 ? values[0] : values.map((x, i) => MODELS[i] + " " + x).join(between);
}
const signed = (x, key) => (key === "margin" && x >= 0 ? "+" : "") + f(x);
function renderResult(res) {
  const [from, to] = pair().map((i) => stations[i]);
  showAngles("AB", bearing(from, to), res.ab.elevation);
  showAngles("BA", bearing(to, from), res.ba.elevation);
  for (const [dir, q, tx, rx] of [
    ["AB", res.ab, from, to],
    ["BA", res.ba, to, from],
  ]) {
    const enough = q.margin >= 0,
      agreed = !q.itm || q.itm.margin >= 0 === enough,
      verdict = agreed ? (enough ? "good" : "bad") : "warn";
    $("rx" + dir).innerHTML =
      estimates(q, "rx").replace(/[A-Z][^ ]*/g, "<small>$&</small>") + " <small>dBm</small>";
    $("rx" + dir).className = "value " + verdict;
    $("margin" + dir).textContent = "Margin " + estimates(q, "margin") + " dB";
    $("margin" + dir).className = "margin " + verdict;
    $("budget" + dir).textContent =
      unbroken("EIRP " + f(eirp(tx)) + " dBm · RX gain " + f(receiveGain(rx)) + " dB");
    setText($("itm" + dir),
      q.itm === undefined
        ? ""
        : q.itm
          ? unbroken("L–R (Longley–Rice): path " + f(q.itm.loss) + " dB · terrain " + f(q.itm.diff) + " dB") +
            (q.itm.unusual ? " · ⚠ outside its usual range" : "")
          : "Longley–Rice: not valid for this path");
    $("loss" + dir).textContent =
      unbroken((q.itm ? "ITU: path " : "Path ") +
      f(q.loss) +
      " dB · terrain " +
      f(q.diff) +
      " dB" +
      (q.scattered ? " (mostly scatter in the air)" : "") +
      (q.depth ? " · trees " + f(q.trees) + " dB (" + f(q.depth, 0) + " m)" : "") +
      (q.pattern ? " · beam " + f(q.pattern) + " dB" : ""));
  }
  $("los").textContent = res.ab.blocked ? "Obstructed" : "Clear LOS";
  $("los").className = "value smallvalue " + (res.ab.blocked ? "warn" : "good");
  $("clearance").textContent =
    "60% Fresnel clearance " +
    f(Math.min(res.ab.clear60, res.ba.clear60)) +
    " m";
  $("ground").textContent =
    names()[0] +
    " " +
    f(res.g.points[0].h, 0) +
    " m · " +
    names()[1] +
    " " +
    f(res.g.points.at(-1).h, 0) +
    " m ground";
  $("linkStatus").textContent = "Model estimate · not measured";
  drawProfile();
  showPlaces(res.g.points);
}
// What the last coverage run used, in the footer.
function showCompute(cells, gpu, workers, ms) {
  $("computeStatus").textContent = [
    cells.toLocaleString("en") + " cells in " + f(ms / 1000) + " s",
    workers + (workers === 1 ? " worker" : " workers"),
    gpu,
  ].join(" · ");
}
// Barangay and town names along the selected link, loaded once per link. found is null
// until they are here, then { barangay, town } stretches, or false when they cannot be read.
let places = { key: "", found: null };
const placesKey = (points) =>
  [points.length, ...[points[0], points.at(-1)].flatMap((p) => [p.lat.toFixed(5), p.lon.toFixed(5)])].join("/");
async function showPlaces(points) {
  const key = placesKey(points);
  if (places.key === key) return;
  places = { key, found: null };
  try {
    // Nearest place per sample is enough at some hundred samples.
    const stride = Math.ceil(points.length / 600),
      coarse = points.filter((_, i) => i % stride === 0 || i === points.length - 1),
      { places: near, borders } = await loadPlaces(points),
      found = stretches(coarse, near, borders);
    if (places.key === key) places.found = found;
  } catch {
    if (places.key === key) places.found = false;
  }
  drawProfile();
}
// Left and right margin of the profile plot in CSS pixels.
const PROFILE_LEFT = 48,
  PROFILE_RIGHT = 14;
let probe = null, // place under the cursor on the profile, 0 to 1 along the link, or null
  probeMarker;
// Sample of the profile under the cursor, also shown on the map.
function probePoint() {
  const p = lastResult?.g.points,
    point = p && probe !== null ? p[Math.round(probe * (p.length - 1))] : null;
  if (!point) probeMarker?.remove();
  else if (map) {
    if (!probeMarker) {
      const el = document.createElement("div");
      el.className = "probe";
      el.append(document.createElement("small"));
      probeMarker = new maplibregl.Marker({ element: el });
    }
    probeMarker.getElement().firstChild.textContent = f(point.d / 1000, 2) + " km";
    probeMarker.setLngLat([point.lon, point.lat]).addTo(map);
  }
  return point;
}
let view = views.FULL, // part of the link shown in the profile
  viewLink = ""; // the link it belongs to
const fingers = new Map(); // pointers on the profile: id -> place across the plot
function profileAt(e) {
  const { left, width } = $("profile").getBoundingClientRect();
  return (e.clientX - left - PROFILE_LEFT) / Math.max(1, width - PROFILE_LEFT - PROFILE_RIGHT);
}
// At least 8 samples stay visible.
const smallestView = () => Math.min(1, 8 / Math.max(8, (lastResult?.g.points.length ?? 1) - 1));
function setView(next) {
  view = next;
  drawProfile();
}
function moveProbe(e) {
  probe = clamp(views.fraction(view, clamp(profileAt(e), 0, 1)), 0, 1);
  drawProfile();
}
$("profile").addEventListener("pointerdown", (e) => {
  fingers.set(e.pointerId, profileAt(e));
  if (fingers.size > 1) probe = null;
  // A mouse keeps dragging the zoomed profile outside of it.
  if (e.pointerType === "mouse") $("profile").setPointerCapture(e.pointerId);
  if (fingers.size === 1) moveProbe(e);
});
$("profile").addEventListener("pointermove", (e) => {
  if (!fingers.has(e.pointerId)) return moveProbe(e);
  const before = [...fingers.values()],
    at = profileAt(e);
  fingers.set(e.pointerId, at);
  if (fingers.size === 2)
    setView(views.pinch(view, before, [...fingers.values()], smallestView()));
  else if (fingers.size === 1) {
    if (e.pointerType === "mouse") view = views.pan(view, at - before[0]);
    moveProbe(e);
  }
});
for (const type of ["pointerup", "pointercancel"])
  $("profile").addEventListener(type, (e) => fingers.delete(e.pointerId));
$("profile").addEventListener("pointerleave", (e) => {
  fingers.delete(e.pointerId);
  probe = null;
  drawProfile();
});
// Two fingers belong to the profile, one finger up or down still scrolls the panel.
for (const type of ["touchstart", "touchmove"])
  $("profile").addEventListener(
    type,
    (e) => {
      if (e.touches.length > 1 && e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
$("profile").addEventListener(
  "wheel",
  (e) => {
    if (!lastResult) return;
    const unit = e.deltaMode === 1 ? 16 : 1, // lines or pixels
      sideways = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) && e.deltaX;
    // Nothing left to zoom out of: let the page scroll.
    if (views.isFull(view) && (sideways || e.deltaY >= 0)) return;
    e.preventDefault();
    view = sideways
      ? views.pan(view, (-sideways * unit) / $("profile").clientWidth)
      : views.zoom(view, Math.exp((-e.deltaY * unit) / 300), clamp(profileAt(e), 0, 1), smallestView());
    moveProbe(e);
  },
  { passive: false },
);
$("profile").addEventListener("dblclick", () => setView(views.FULL));
$("profileReset").onclick = () => setView(views.FULL);
// Two rows under the profile name the barangay and the town of each stretch of the link.
const PLACE_ROWS = 2,
  PLACE_ROW = 14,
  PLACE_NAMES = ["barangay", "town"];
// Text cut with an ellipsis to fit width, "" when not even a few letters fit.
function fitted(c, text, width) {
  if (c.measureText(text).width <= width) return text;
  let n = text.length;
  while (n > 2 && c.measureText(text.slice(0, n) + "…").width > width) n--;
  return n > 2 ? text.slice(0, n) + "…" : "";
}
function drawPlaces(c, { left, right, y, xx, start, end }) {
  const found = lastResult && places.key === placesKey(lastResult.g.points) ? places.found : null;
  c.save();
  c.font = "10px system-ui";
  c.textBaseline = "middle";
  PLACE_NAMES.forEach((level, row) => {
    const top = y + row * PLACE_ROW,
      list = found ? found[level] : [];
    c.fillStyle = "#93a4b5";
    c.textAlign = "left";
    c.fillText(level === "town" ? "Town" : "Barangay", 4, top + PLACE_ROW / 2, left - 8);
    c.save();
    c.beginPath();
    c.rect(left, top, right - left, PLACE_ROW - 1);
    c.clip();
    c.fillStyle = "#17212c";
    c.fillRect(left, top, right - left, PLACE_ROW - 1);
    list.forEach((s, i) => {
      const x0 = xx(Math.max(s.from, start)),
        x1 = xx(Math.min(s.to, end));
      if (x1 <= x0) return;
      c.fillStyle = i % 2 ? "#26394b" : "#2f4a5f";
      c.fillRect(x0, top, x1 - x0, PLACE_ROW - 1);
      const name = fitted(c, s.name, x1 - x0 - 6);
      if (!name) return;
      c.fillStyle = "#dbe6f0";
      c.fillText(name, x0 + 3, top + PLACE_ROW / 2);
    });
    if (!found && row === 0) {
      c.fillStyle = "#93a4b5";
      c.fillText(found === false ? "Places unavailable" : "Loading places…", left + 4, top + PLACE_ROW / 2);
    }
    c.restore();
  });
  c.restore();
}
// Height above sea level of the highest top (ground, roof or canopy) in view.
function drawPeak(c, { x, y, peak, left, right, top }) {
  const kind = peak.obstacle > 0 ? "roof" : peak.obstacle < 0 ? "trees" : "ground",
    text = "top " + Math.round(peak.h + Math.abs(peak.obstacle)) + " m" + (peak.obstacle ? " (" + kind + ")" : ""),
    width = c.measureText(text).width + 8,
    at = Math.max(left + 2, Math.min(x - width / 2, right - width - 2)),
    above = y - 18 >= top - 12;
  c.save();
  c.beginPath();
  c.arc(x, y, 2.5, 0, 2 * Math.PI);
  c.fillStyle = "#ffffff";
  c.fill();
  c.fillStyle = "#102030d0";
  c.fillRect(at, above ? y - 17 : y + 4, width, 13);
  c.fillStyle = "#ffffff";
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.fillText(text, at + 4, above ? y - 7 : y + 14);
  c.restore();
}
function drawProfile() {
  // Another link starts with all of it.
  if (viewLink !== names().join("-")) {
    viewLink = names().join("-");
    view = views.FULL;
  }
  $("profileReset").hidden = views.isFull(view) || !lastResult || $("profile").hidden;
  const point = probePoint();
  const canvas = $("profile"),
    w = canvas.clientWidth,
    h = canvas.clientHeight,
    pr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, w * pr);
  canvas.height = Math.max(1, h * pr);
  const c = canvas.getContext("2d");
  c.scale(pr, pr);
  c.clearRect(0, 0, w, h);
  if (!lastResult) {
    c.fillStyle = "#93a4b5";
    c.font = "12px system-ui";
    c.fillText("No terrain profile available", 12, 25);
    return;
  }
  const res = lastResult,
    { g } = res,
    p = g.points,
    wave = C / Math.min(res.ab.frequency, res.ba.frequency),
    lower = p.map(
      (x) =>
        x.line - 0.6 * Math.sqrt(Math.max(0, (wave * x.d * (g.d - x.d)) / g.d)),
    ),
    ys = p.map((x) => x.h + x.bulge),
    // Samples in view and one more on each side; the height scale fits them.
    first = Math.max(0, Math.floor(view.from * (p.length - 1))),
    last = Math.min(p.length - 1, Math.ceil(view.to * (p.length - 1))),
    seen = p.slice(first, last + 1),
    lines = [p[first].line, p[last].line],
    min = Math.min(...ys.slice(first, last + 1), ...lower.slice(first, last + 1), ...lines) - 5,
    max = Math.max(...seen.map((x) => x.h + x.bulge + Math.abs(x.obstacle)), ...lines) + 5,
    left = PROFILE_LEFT,
    right = w - PROFILE_RIGHT,
    top = 16, // room for the LOS labels
    bottom = h - 23 - PLACE_ROWS * PLACE_ROW,
    start = view.from * g.d,
    end = view.to * g.d,
    xx = (d) => left + ((right - left) * (d - start)) / (end - start),
    km = (d) => f(d / 1000, end - start < 2000 ? 3 : 2) + " km",
    yy = (z) => bottom - ((bottom - top) * (z - min)) / (max - min);
  c.font = "11px system-ui";
  c.strokeStyle = "#2b3846";
  c.fillStyle = "#93a4b5";
  for (let i = 0; i <= 4; i++) {
    let z = min + ((max - min) * i) / 4,
      y = yy(z);
    c.beginPath();
    c.moveTo(left, y);
    c.lineTo(right, y);
    c.stroke();
    c.fillText(Math.round(z) + " m", 4, y + 3);
  }
  c.save();
  c.beginPath();
  c.rect(left, 0, right - left, bottom);
  c.clip();
  c.beginPath();
  c.moveTo(xx(0), bottom);
  p.forEach((x, i) => c.lineTo(xx(x.d), yy(ys[i])));
  c.lineTo(xx(g.d), bottom);
  c.closePath();
  c.fillStyle = "#4c775a66";
  c.fill();
  c.beginPath();
  p.forEach((x, i) =>
    i ? c.lineTo(xx(x.d), yy(ys[i])) : c.moveTo(xx(x.d), yy(ys[i])),
  );
  c.strokeStyle = "#8eb889";
  c.stroke();
  c.beginPath();
  p.forEach((x, i) => {
    if (!x.obstacle) return;
    const y = yy(ys[i] + Math.abs(x.obstacle)),
      width = Math.max(1, (xx(g.d) - xx(0)) / (p.length - 1));
    c.fillStyle = x.obstacle > 0 ? "#ffae56" : "#52cf83";
    c.fillRect(xx(x.d) - width / 2, y, width, yy(ys[i]) - y);
  });
  c.moveTo(xx(0), yy(g.zA));
  c.lineTo(xx(g.d), yy(g.zB));
  c.strokeStyle = "#62b5ff";
  c.lineWidth = 1.6;
  c.stroke();
  c.beginPath();
  p.forEach((x, i) =>
    i ? c.lineTo(xx(x.d), yy(lower[i])) : c.moveTo(xx(x.d), yy(lower[i])),
  );
  c.strokeStyle = "#e4bc73";
  c.setLineDash([4, 3]);
  c.stroke();
  c.setLineDash([]);
  c.restore();
  const whole = (n) => Math.round(n) || 0, // no negative zero
    // Height of the line of sight above sea level, like the ground heights. The plot
    // raises the ground by the curvature of the Earth instead of bending the line.
    los = (share) => {
      const line = g.zA + (g.zB - g.zA) * share;
      return { height: line - p[Math.round(share * (p.length - 1))].bulge, y: yy(line) };
    };
  c.fillStyle = "#93a4b5";
  const axis = h - 8;
  c.fillText((view.from > 0 ? "" : names()[0] + " · ") + (view.from > 0 ? km(start) : "0 km"), left, axis);
  c.textAlign = "right";
  c.fillText((view.to < 1 ? "" : names()[1] + " · ") + km(end), right, axis);
  drawPlaces(c, { left, right, y: bottom + 2, xx, start, end });
  const shown = seen.filter((x) => x.d >= start && x.d <= end),
    peak = shown.reduce((a, x) => (x.h + Math.abs(x.obstacle) > a.h + Math.abs(a.obstacle) ? x : a), shown[0]);
  if (!point && peak)
    drawPeak(c, { x: xx(peak.d), y: yy(peak.h + Math.abs(peak.obstacle) + peak.bulge), peak, left, right, top });
  if (!point) {
    c.fillStyle = "#62b5ff";
    for (const [share, x, align] of [
      [view.from, left + 4, "left"],
      [view.to, right - 4, "right"],
    ]) {
      const { height, y } = los(share);
      c.textAlign = align;
      c.fillText("LOS " + whole(height) + " m", x, y - 5);
    }
    return;
  }
  c.textAlign = "left";
  const x = xx(point.d);
  c.beginPath();
  c.moveTo(x, top);
  c.lineTo(x, bottom);
  c.strokeStyle = "#ffffffb0";
  c.lineWidth = 1;
  c.stroke();
  c.beginPath();
  c.arc(x, yy(point.h + point.bulge), 4, 0, 2 * Math.PI);
  c.fillStyle = "#ff5fa2";
  c.fill();
  c.beginPath();
  c.arc(x, yy(point.line), 3, 0, 2 * Math.PI);
  c.fillStyle = "#62b5ff";
  c.fill();
  // Clearance is from the line of sight down to the ground, roof or canopy; top is the
  // height of that surface above sea level.
  const kind = point.obstacle > 0 ? "roof" : "trees",
    found = places.key === placesKey(lastResult.g.points) ? places.found : null,
    named = PLACE_NAMES.map((level) => found && stretchAt(found[level], point.d)?.name).filter(Boolean),
    rows = [
      km(point.d) +
        " · ground " +
        whole(point.h) +
        " m" +
        (point.obstacle
          ? " · top " + whole(point.h + Math.abs(point.obstacle)) + " m (" + kind + " " + whole(Math.abs(point.obstacle)) + " m)"
          : "") +
        " · LOS " +
        whole(point.line - point.bulge) +
        " m · clearance " +
        whole(point.clear) +
        " m",
      ...(named.length ? [named.join(" · ")] : []),
    ],
    width = Math.max(...rows.map((t) => c.measureText(t).width)) + 12,
    box = 5 + rows.length * 13,
    at = Math.max(4, Math.min(x + 8 + width > right ? x - 8 - width : x + 8, right - width));
  c.fillStyle = "#102030ed";
  c.fillRect(at, bottom - box - 2, width, box);
  c.fillStyle = "#ffffff";
  rows.forEach((t, i) => c.fillText(t, at + 6, bottom - box + 11 + i * 13));
}
function setVisibility(id, visible) {
  if (map?.getLayer(id))
    map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
}
let activeBasemap = "liberty", // set from the saved inputs below
  basemapRevision = 0;
function applyBasemap(name, style) {
  // setTerrain throws while a style is loading, and there is no terrain to drop then.
  if (map.getTerrain()) map.setTerrain(null);
  if ($("mapNote").textContent === ESRI_ERROR) $("mapNote").textContent = HINT;
  activeBasemap = name;
  map.setStyle(style, { diff: false });
  $("basemap").value = name;
}
function chooseBasemap() {
  const name = $("basemap").value;
  basemapRevision++;
  if (!map) {
    $("basemap").value = activeBasemap;
    return;
  }
  if (name === "esri") {
    $("basemap").value = activeBasemap;
    $("esriKey").value = "";
    $("esriDialog").showModal();
    return;
  }
  applyBasemap(name, basemapStyle(name));
}
async function submitEsri(event) {
  event.preventDefault();
  const key = $("esriKey").value.trim();
  if (!key) return;
  $("esriKey").value = "";
  $("esriDialog").close();
  const revision = ++basemapRevision;
  $("mapNote").textContent = "Connecting to ArcGIS imagery…";
  try {
    const style = await loadEsriStyle(key);
    if (revision !== basemapRevision) return;
    applyBasemap("esri", style);
    $("mapNote").textContent =
      "ArcGIS imagery · resolution varies by location.";
  } catch (e) {
    if (revision !== basemapRevision) return;
    $("basemap").value = activeBasemap;
    $("mapNote").textContent = e.message;
  }
}
function installLayers() {
  if (!map) return;
  try {
    const satellite =
      activeBasemap === "satellite" || activeBasemap.startsWith("esri");
    if (!map.getSource("terrain-dem"))
      map.addSource("terrain-dem", {
        type: "raster-dem",
        tiles: [TILE_ENDPOINT],
        tileSize: 512,
        encoding: "terrarium",
        maxzoom: 12,
        attribution:
          '<a href="https://mapterhorn.com/attribution">Mapterhorn terrain sources</a>',
      });
    if (!map.getLayer("terrain-shade")) {
      const layer = map.getStyle().layers?.find((l) => l.type === "symbol");
      map.addLayer(
        {
          id: "terrain-shade",
          type: "hillshade",
          source: "terrain-dem",
          paint: { "hillshade-exaggeration": 0.3 },
        },
        layer?.id,
      );
    }
    installOverlays(map, obstacles.canopy);
    if (contourSource && !map.getSource("contour-dem")) {
      map.addSource("contour-dem", {
        type: "vector",
        tiles: [
          contourSource.contourProtocolUrl({
            thresholds: {
              11: [100, 500],
              12: [50, 250],
              14: [20, 100],
              15: [10, 50],
            },
            elevationKey: "ele",
            levelKey: "level",
            contourLayer: "contours",
            overzoom: 1,
          }),
        ],
        minzoom: 11,
        maxzoom: 15,
      });
      map.addLayer({
        id: "elevation-contours",
        type: "line",
        source: "contour-dem",
        "source-layer": "contours",
        minzoom: 11,
        paint: {
          "line-color": satellite ? "#f1ddb0" : "#886448",
          "line-opacity": 0.7,
          "line-width": ["match", ["get", "level"], 1, 1.25, 0.55],
        },
        layout: { "line-join": "round" },
      });
      map.addLayer({
        id: "elevation-labels",
        type: "symbol",
        source: "contour-dem",
        "source-layer": "contours",
        minzoom: 12,
        filter: [">", ["get", "level"], 0],
        layout: {
          "symbol-placement": "line",
          "text-size": 10,
          "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
          "text-font": ["Noto Sans Regular"],
        },
        paint: {
          "text-color": satellite ? "#fff3e1" : "#6d523a",
          "text-halo-color": satellite ? "#28231f" : "#fff3e1",
          "text-halo-width": 1.3,
        },
      });
    }
    if (!map.getSource("radio-link"))
      map.addSource("radio-link", { type: "geojson", data: lineData() });
    if (!map.getLayer("radio-link"))
      map.addLayer({
        id: "radio-link",
        type: "line",
        source: "radio-link",
        paint: {
          "line-color": "#70b3fa",
          "line-width": 3,
          "line-dasharray": [2, 2],
        },
      });
    if (!map.getLayer(beamLayer.id)) map.addLayer(beamLayer);
    updateLine();
    applyToggles();
    if (coverage) addCoverage(coverage);
    zoomStatus();
  } catch (e) {
    $("mapNote").textContent = "Overlay setup: " + e.message;
  }
}
function applyToggles() {
  syncSurfaces();
  updateAutoLimits();
  setVisibility("terrain-shade", $("shade").checked);
  setVisibility("elevation-contours", $("contours").checked);
  setVisibility("elevation-labels", $("contours").checked);
  setVisibility("coverage-raster", $("coverageVisible").checked);
  if (map?.getSource("terrain-dem")) {
    try {
      map.setTerrain(
        $("terrain3d").checked
          ? { source: "terrain-dem", exaggeration: 1 }
          : null,
      );
    } catch (e) {
      $("mapNote").textContent = "3D terrain unavailable";
    }
  }
}
function zoomStatus() {
  const z = map?.getZoom();
  $("zoomStatus").textContent = Number.isFinite(z)
    ? "Map z" +
      z.toFixed(1) +
      " · DEM z≤12" +
      (activeBasemap === "satellite"
        ? " · imagery z≤13"
        : activeBasemap.startsWith("esri")
          ? " · Esri imagery"
          : "") +
      " · contours " +
      (z >= 11 && $("contours").checked ? "on" : "off")
    : "Map unavailable";
}
function addMarker(i) {
  let el = document.createElement("div");
  el.className = "marker " + (i > 1 ? "extra" : i ? "b" : "a");
  el.textContent = pointName(i);
  el.append(document.createElement("small"));
  let marker = new maplibregl.Marker({
    element: el,
    draggable: true,
    pitchAlignment: "map",
    rotationAlignment: "viewport",
    subpixelPositioning: true,
  })
    .setLngLat([stations[i].lon, stations[i].lat])
    .addTo(map);
  // Look the index up on each event: removing a station shifts later ones.
  const move = (dragging) =>
    movePoint(markers.indexOf(marker), marker.getLngLat(), dragging);
  marker.on("dragstart", () => {
    arm(null);
    // MapLibre ends a drag on mouseup inside the map only, not over panels covering it.
    addEventListener(
      "mouseup",
      ({ target, clientX, clientY }) => {
        const container = map.getCanvasContainer();
        if (!container.contains(target))
          container.dispatchEvent(
            new MouseEvent("mouseup", { clientX, clientY, bubbles: true }),
          );
      },
      { once: true, capture: true },
    );
  });
  marker.on("drag", () => move(true));
  marker.on("dragend", () => move(false));
  markers[i] = marker;
}

function initMap() {
  if (!window.maplibregl) {
    $("mapFallback").textContent =
      "Map library could not load. Check your connection; coordinate controls remain available.";
    return;
  }
  try {
    if (window.mlcontour) {
      contourSource = new window.mlcontour.DemSource({
        url: TILE_ENDPOINT,
        encoding: "terrarium",
        maxzoom: 12,
        worker: true,
        cacheSize: 60,
        timeoutMs: 10000,
      });
      contourSource.setupMaplibre(window.maplibregl);
    } else {
      $("contours").disabled = true;
      $("contours").checked = false;
      $("mapNote").textContent =
        "Contour renderer unavailable; map and RF calculations still work.";
    }
    $("basemap").value = activeBasemap;
    registerOverlays(maplibregl, obstacles);
    maplibregl.addProtocol("esri-world", (request, abort) =>
      worldImageryTile(request, abort),
    );
    map = new maplibregl.Map({
      container: "map",
      style: basemapStyle(activeBasemap),
      ...cleanView(saved.view, { center: [123.855, 9.64], zoom: 11.8 }),
      maxZoom: 19,
      renderWorldCopies: false,
      attributionControl: false,
    });
    // Credits stay behind the (i) button until it is tapped, at every width.
    const credits = new maplibregl.AttributionControl({ compact: true });
    map.addControl(credits, "bottom-right");
    const closeCredits = () => {
      credits._container?.removeAttribute("open");
      credits._container?.classList.remove("maplibregl-compact-show");
    };
    closeCredits();
    map.once("load", closeCredits);
    map.addControl(new maplibregl.NavigationControl(), "top-right");
    map.addControl(
      new maplibregl.ScaleControl({ unit: "metric" }),
      "bottom-right",
    );
    map.on("style.load", installLayers);
    const updateDownload = () => {
      $("getTrees").href = metaTile(map.getCenter());
    };
    updateDownload();
    map.on("moveend", updateDownload);
    map.on("moveend", updateAutoLimits);
    map.on("mousemove", inspectSurface);
    map.on("click", inspectSurface);
    map.on("zoom", zoomStatus);
    // Undoes the flattening of the markers for their labels, see style.css.
    const upright = () =>
      map
        .getContainer()
        .style.setProperty("--upright", 1 / Math.cos((map.getPitch() * Math.PI) / 180));
    map.on("pitch", upright);
    upright();
    map.on("load", () => {
      zoomStatus();
      $("systemStatus").textContent = "Map ready · global DEM z12";
    });
    map.on("error", (event) => {
      // A newer coverage image replaced one that was still loading.
      if (event.sourceId === "coverage-raster") return;
      if (event.sourceId === "esri-world") {
        $("mapNote").textContent = ESRI_ERROR;
        return;
      }
      if (!map.isStyleLoaded())
        $("mapNote").textContent = "Map tiles loading or unavailable.";
    });
    map.on("data", (event) => {
      if (
        event.sourceId === "esri-world" &&
        event.tile?.state === "loaded" &&
        $("mapNote").textContent === ESRI_ERROR
      )
        $("mapNote").textContent = HINT;
    });
    stations.forEach((_, i) => addMarker(i));
    updateBeams();
    updateReadings();
    map.on("click", (e) => {
      if (pin === null || e.originalEvent?.target?.closest?.(".marker")) return;
      const i = pin;
      arm(null);
      movePoint(i, e.lngLat);
    });
  } catch (e) {
    $("mapNote").textContent = "Map unavailable: " + e.message;
  }
}
function addCoverage(data) {
  if (!map?.getSource("radio-link")) return;
  try {
    const { w, s, east, n } = data.bounds;
    const { canvas } = data,
      coordinates = [
        [w, n],
        [east, n],
        [east, s],
        [w, s],
      ],
      source = map.getSource("coverage-raster");
    if (source && map.getLayer("coverage-raster") && source.canvas === canvas) {
      source.setCoordinates(coordinates);
      // Reads the canvas once.
      source.play();
      source.pause();
      return;
    }
    if (map.getLayer("coverage-raster")) map.removeLayer("coverage-raster");
    if (source) map.removeSource("coverage-raster");
    map.addSource("coverage-raster", { type: "canvas", canvas, coordinates, animate: false });
    map.addLayer(
      {
        id: "coverage-raster",
        type: "raster",
        source: "coverage-raster",
        paint: {
          "raster-opacity": +$("coverageAlpha").value / 100,
          "raster-resampling": "nearest",
          "raster-fade-duration": 0,
        },
      },
      map.getLayer("radio-link") ? "radio-link" : undefined,
    );
    setVisibility("coverage-raster", $("coverageVisible").checked);
  } catch (e) {
    $("mapNote").textContent = "Coverage layer: " + e.message;
  }
}
// Zoom 14 tiles around the area. Listing more blocks the page for seconds, and a run loads
// only the 128 closest ones anyway.
const MAX_TILES = 1e6;
let coverageMap = null,
  canopyId = 0; // changes with the imported canopy
// Everything the drawn cells depend on: cell values, and the size and grids of the area. The
// candidate location counts only when the beam of the origin follows it. Sensitivity only
// affects margins.
function coverageKey() {
  const values = (i) => {
      const s = stations[i],
        beam = hasBeam(s),
        at = beam ? stations[followed(i)] : null;
      return [
        s.agl,
        s.reference,
        eirp(s),
        receiveGain(s),
        beam ? [s.beamH, s.beamV, s.azimuth, s.tilt] : null,
        at ? s.followAxes : null,
        at ? [at.lat, at.lon, at.agl, at.reference] : null,
      ];
    },
    [from, to] = [+$("origin").value, +$("candidate").value],
    origin = stations[from];
  return JSON.stringify([
    origin.lat,
    origin.lon,
    values(from),
    values(to),
    frequency(),
    options(),
    step(),
    $("gridMin").value,
    coverageScales(),
    coverageRadius(),
    obstacles.use,
    obstacles.server,
    canopyId,
  ]);
}
function removeRaster() {
  coverageMap = null;
  coverage = null;
  $("legend").hidden = true;
  if (map?.getLayer("coverage-raster")) map.removeLayer("coverage-raster");
  if (map?.getSource("coverage-raster")) map.removeSource("coverage-raster");
}
// Keeps the results for the next visit. An imported canopy is not kept, so results with it
// could not be used.
async function storeCoverage() {
  const map = coverageMap;
  if (!map?.extent || canopyId) return;
  const { unsaved } = map;
  map.unsaved = false;
  const kept = await keepCoverage(map.key, map, unsaved);
  if (!kept && unsaved && map === coverageMap && !pool)
    $("computeStatus").textContent += " · not kept for a reload";
}
// Coverage of the last visit, if it was made from the same inputs.
async function restoreCoverage() {
  const key = coverageKey(),
    id = job,
    data = await findCoverage(key);
  // The user was faster.
  if (!data || coverageMap || id !== job || key !== coverageKey()) return;
  coverageMap = CoverageMap.from(data);
  coverageMap.key = key;
  renderCoverage();
  const b = stations[+$("candidate").value],
    complete = data.finished.startsWith([b.lat, b.lon, coverageRadius(), ""].join());
  // Not continued by itself: a run too large for the device would end the page again and again.
  auto = complete && saved.live === true;
  $("computeStatus").textContent = "Coverage kept from " + new Date(data.time).toLocaleString();
  $("mapNote").textContent = complete ? emptyCoverage() : "Coverage is unfinished. Calculate continues it.";
}
// Why a finished coverage shows nothing on the map, or "". Cells with the candidate antenna
// under the ground stay transparent, and an AMSL height can be too low for the whole area.
function emptyCoverage() {
  for (const chunks of coverageMap.levels.values())
    for (const { state } of chunks.values())
      if (state.includes(VALID) || state.includes(INCOMPLETE)) return "";
  const { name, reference, agl } = stations[+$("candidate").value];
  return reference === "AMSL"
    ? `No coverage: ${name} at ${f(agl)} m AMSL is below the ground everywhere here. Raise it or use AGL.`
    : "No coverage: no elevation data here.";
}
function clearCoverage() {
  auto = false;
  stopJob();
  removeRaster();
  dropCoverage(coverageKey());
  $("mapNote").textContent = HINT;
}
function renderCoverage() {
  if (!coverageMap) return;
  const metric = $("metric").value,
    rssi = metric === "in" || metric === "out",
    sensitivity = (id) => stations[+$(id).value].sensitivity,
    atOrigin = sensitivity("origin"),
    atCandidate = sensitivity("candidate");
  const [title, unit, min, max, value] = {
    min: [
      "Minimum bidirectional margin",
      "dB",
      -20,
      30,
      (c, k) => Math.min(c.outgoing[k] - atCandidate, c.incoming[k] - atOrigin),
    ],
    loss: ["Path loss", "dB", 70, 160, (c, k) => c.loss[k]],
    quality: ["Coverage quality", "%", 0, 100, (c, k, scale) => 100 / scale],
    out: [
      "Origin → candidate RSSI",
      "dBm",
      $("rssiMin").valueAsNumber,
      $("rssiMax").valueAsNumber,
      (c, k) => c.outgoing[k],
    ],
    in: [
      "Candidate → origin RSSI",
      "dBm",
      $("rssiMin").valueAsNumber,
      $("rssiMax").valueAsNumber,
      (c, k) => c.incoming[k],
    ],
  }[metric];
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
    $("scaleError").hidden = false;
    return;
  }
  $("scaleError").hidden = true;
  const threshold = rssi ? $("rssiThreshold").valueAsNumber : NaN;
  const palette = $("coverageColors").value,
    colors = packedColors(palette, 256, metric === "loss");
  const drawn = coverageMap.render(
    (chunk, k, scale) => {
      const v = value(chunk, k, scale);
      if (v < threshold) return 0;
      return colors[Math.round(clamp((v - min) / (max - min), 0, 1) * 255)];
    },
    [metric, palette, min, max, threshold, atOrigin, atCandidate].join(),
  );
  if (!drawn) return;
  const { pixels, width, height, bounds, changed } = drawn;
  // A canvas goes to the map as it is. Encoding a large picture blocked the page for seconds.
  let canvas = coverage?.canvas;
  if (canvas?.width !== width || canvas.height !== height) {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
  }
  canvas
    .getContext("2d")
    .putImageData(
      new ImageData(new Uint8ClampedArray(pixels.buffer), width, height),
      0,
      0,
      changed.x,
      changed.y,
      changed.width,
      changed.height,
    );
  coverage = { canvas, bounds };
  addCoverage(coverage);
  $("legend").hidden = !!emptyCoverage(); // the note tells why
  $("legendTitle").textContent = title;
  $("legendMin").textContent = min + " " + unit;
  $("legendMax").textContent = max + " " + unit;
  Object.assign($("legend").querySelector(".gradient").style, {
    backgroundImage: gradient(palette),
    transform: metric === "loss" ? "scaleX(-1)" : "",
  });
}
function updateScaleControls() {
  $("rssiScale").hidden = !["in", "out"].includes($("metric").value);
}
for (const id of ["rssiMin", "rssiMax", "rssiThreshold"])
  $(id).onchange = () => {
    if ($(id).valueAsNumber === 0) $(id).value = "0"; // not "-0"
    renderCoverage();
  };
$("metric").addEventListener("change", updateScaleControls);
// Start from the markup defaults, not from what the browser puts back into the form. Then
// apply the inputs of the last visit.
for (const el of document.querySelectorAll("input,select")) {
  if (el.tagName === "SELECT")
    el.selectedIndex = Math.max(
      0,
      [...el.options].findIndex((o) => o.defaultSelected),
    );
  else if (el.type === "checkbox") el.checked = el.defaultChecked;
  else el.value = el.defaultValue;
}
// Inputs with a fixed id, except stations, imported files and the ArcGIS key.
const SETTINGS = [
    ...["metric", "radius", "levels", "gridMin", "gridMax"],
    ...["coverageColors", "rssiMin", "rssiMax", "rssiThreshold"],
    ...["useBuildings", "useTrees", "canopyServer", "frequency", "model", "step", "kfactor"],
  ],
  // How the map looks. Not part of undo.
  DISPLAY = [
    ...["basemap", "shade", "contours", "terrain3d", "coverageVisible", "coverageAlpha"],
    ...["beams", "beamsAlpha", "beamsEdge"],
    ...["elevation", "elevationAlpha", "vegetation", "vegetationAlpha"],
    ...["elevationColors", "elevationLimits", "elevationMin", "elevationMax"],
  ],
  FIELDS = [...SETTINGS, ...DISPLAY],
  // A link leaves the canopy server out: it can be a private one, and a link must not send
  // the map requests of whoever opens it to another server.
  SHARED = FIELDS.filter((id) => id !== "canopyServer");
// Puts saved values into the form. Invalid ones are skipped.
function fillFields(values, ids) {
  for (const id of ids) {
    const el = $(id),
      value = values?.[id];
    if (el.type === "checkbox") {
      if (typeof value === "boolean" && !el.disabled) el.checked = value;
    } else if (typeof value !== "string") continue;
    else if (el.tagName === "SELECT") {
      if ([...el.options].some((o) => o.value === value)) el.value = value;
    } else {
      el.value = value;
      if (el.min) normalizeNumber(id);
    }
  }
}
fillFields(saved.fields, FIELDS);
activeBasemap = $("basemap").value;
obstacles.use = { buildings: $("useBuildings").checked, trees: $("useTrees").checked };
applyCanopyServer();
$("run").disabled = false;
updateScaleControls();
// Uses the entered canopy server, or the default if it is empty or not an address. Tells
// whether the server changed.
function applyCanopyServer() {
  const server = canopyServer($("canopyServer").value);
  setText(
    $("canopyServerStatus"),
    server
      ? "Optional. Empty uses the default server."
      : "⚠ Start the address with https:// and leave out login and parameters. Using the default server.",
  );
  return obstacles.useServer(server ?? CANOPY_SERVER);
}
// Cell sizes in multiples of the finest grid. Shows the sizes really used.
function coverageScales() {
  for (const id of ["gridMin", "gridMax", "levels"]) normalizeNumber(id);
  const finest = $("gridMin").valueAsNumber;
  if ($("gridMax").valueAsNumber < finest) $("gridMax").value = finest;
  $("levels").value = Math.round($("levels").valueAsNumber);
  const scales = gridLevels(
    finest,
    $("gridMax").valueAsNumber,
    $("levels").valueAsNumber,
  );
  $("gridHint").textContent =
    "Cells " +
    scales.map((scale) => scale * finest).join(" / ") +
    " m, from the link outward";
  return scales;
}
// Semi-minor axis of the inner ellipse in metres.
function coverageRadius() {
  return Math.max(+$("radius").value || 3, 0.001) * 1000;
}
async function runCoverage() {
  stopJob();
  auto = true;
  const id = job,
    [origin, candidate] = [+$("origin").value, +$("candidate").value],
    radios = Promise.all([radio(origin), radio(candidate)]),
    opts = options(),
    scales = coverageScales(),
    radius = coverageRadius(),
    key = coverageKey();
  $("run").disabled = true;
  $("cancel").hidden = false;
  $("progress").hidden = false;
  $("progress").value = 0;
  $("mapNote").textContent = "Loading terrain";
  function fail(message) {
    if (id !== job) return;
    stopJob();
    if (coverageMap?.unsaved) storeCoverage();
    $("mapNote").textContent = message;
  }
  try {
    const [a, b] = await radios;
    if (id !== job) return;
    const shape = coverageShape(a, b, radius, scales),
      { u0, u1, v0, v1 } = shape.outer;
    if (u0 < 0 || u1 > 1 || v0 < 0 || v1 > 1)
      throw Error("Area crosses supported map bounds.");
    if ((u1 - u0) * (v1 - v0) * 4 ** 14 > MAX_TILES)
      throw Error("Area too large. Use a smaller radius or a shorter link.");
    const { tiles, wide, absent: noGround } = await terrain.area(shape);
    if (id !== job) return;
    const { wanted } = obstacles.area(shape);
    if (wanted.length)
      await obstacles.load(wanted, (done) => {
        if (id !== job) return;
        $("progress").value = done;
        $("mapNote").textContent =
          "Loading buildings and canopy · " + Math.round(done * 100) + "%";
      });
    if (id !== job) return;
    const { layers, failed, ready } = obstacles.area(shape);
    for (const place of tiles.keys()) ready.add("elevation/" + place);
    if (coverageMap?.key !== key) {
      removeRaster();
      coverageMap = new CoverageMap(a, +$("gridMin").value);
      coverageMap.key = key;
    }
    const target = coverageMap,
      { absent } = target;
    // Coarser elevation can come at a sharper zoom than in an earlier run.
    for (let z = 0; z < 12; z++)
      (z <= (wide?.z ?? 12) ? ready : absent).add("wide zoom/" + z);
    // Repeat incomplete cells only when a tile they may have missed is here now. Tiles stay
    // listed: a run can be interrupted, or cover only part of the cells that need one. The
    // same run again has nothing to add.
    const run = [b.lat, b.lon, radius, ...[...ready].sort()].join(),
      retry = run !== target.finished && [...absent].some((tile) => ready.has(tile));
    for (const [name, places] of Object.entries({ ...layers.absent, elevation: noGround }))
      for (const place of places) absent.add(name + "/" + place);
    const passes = target.plan(shape, retry),
      total = passes.reduce((sum, p) => sum + p.cells.length / 2, 0);
    let finished = 0,
      engines = new Set(),
      workers = 0,
      left = passes.map((p) => p.cells.length / 2),
      drawnAt = performance.now(),
      pause = 500; // ms between drawings, longer when they are slow
    const finish = () => {
      target.finished = run;
      renderCoverage();
      if (total)
        showCompute(
          total,
          opts.model === "terrain" ? mine.gpuText(engines.has("WebGPU")) : "GPU not needed",
          workers,
          performance.now() - began,
        );
      stopJob();
      storeCoverage();
      $("mapNote").textContent = emptyCoverage();
    };
    if (!total && !target.extent)
      throw Error("No grid point in this area. Use a finer grid or a larger radius.");
    if (!total) return finish();
    // The workers take the ground only, not how it was made.
    const ground = shareFlat(groundTiles(tiles, layers)),
      coarse = wide && { ...wide, tiles: shareFlat(wide.tiles) },
      covers = obstacles.active
        ? { ...layers, surface: null, trees: layers.trees && shareFlat(layers.trees) }
        : null,
      setup = {
        a,
        b,
        opts,
        step: step(),
        layers: covers,
        tiles: ground,
        wide: coarse,
      },
      bytes =
        mapBytes(ground, coarse?.tiles, covers?.buildings, covers?.trees) +
        (covers?.canopy?.data?.byteLength ?? 0),
      count = workerCount({
        bytes,
        cores: navigator.hardwareConcurrency,
        memory: navigator.deviceMemory,
      }),
      began = performance.now(),
      mine = new CoveragePool(
        () =>
          new Worker(new URL("./coverage-worker.mjs?v=gain", import.meta.url), {
            type: "module",
          }),
        count,
        gpuWorkers(bytes),
      );
    pool = mine;
    mine
      .run(setup, passes, (pass, start, result, used) => {
        if (id !== job) return;
        workers = mine.workers.length;
        const { scale } = passes[pass],
          size = result.state.length;
        target.merge(passes[pass], start, result);
        target.unsaved = true;
        left[pass] -= size;
        // Show each finished level, and long ones on the way.
        const now = performance.now();
        if (!left[pass] || now - drawnAt > pause) {
          renderCoverage();
          drawnAt = performance.now();
          pause = Math.max(500, 10 * (drawnAt - now));
        }
        finished += size;
        engines.add(used);
        $("progress").value = finished / total;
        $("mapNote").textContent =
          [...engines].sort().reverse().join(" + ") +
          " (" +
          workers +
          " workers) · QL" +
          quality(scale) +
          " · " +
          Math.round((finished / total) * 100) +
          "%";
      })
      .then(() => {
        if (id === job) finish();
      })
      .catch((e) => fail(e.message));
  } catch (e) {
    fail(e.message);
  }
}
$("pinCancel").onclick = cancelPin;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") cancelPin();
});
$("profileToggle").onclick = () => {
  const hide = !$("profile").hidden;
  $("profile").hidden = hide;
  $("profileToggle").setAttribute("aria-expanded", String(!hide));
  if (!hide) drawProfile();
};
new ResizeObserver(() => {
  map?.resize();
  drawProfile();
}).observe($("map"));
stationInputs();
initInsets(document.querySelector("header .brand"));
// A panel that was hidden has no width yet: draw the profile once it shows.
initTabs(() => requestAnimationFrame(drawProfile));
initLowerTabs(() => requestAnimationFrame(() => { map?.resize(); drawProfile(); }));
// A new deploy while this page stays open: offer the reload, never force it.
watchUpdates((reload) => {
  const bar = document.createElement("div"),
    reloadBtn = document.createElement("button"),
    later = document.createElement("button");
  bar.className = "update-bar";
  bar.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = "A new version is available.";
  reloadBtn.type = later.type = "button";
  reloadBtn.className = "primary";
  reloadBtn.textContent = "Reload";
  later.textContent = "Later";
  reloadBtn.onclick = reload;
  later.onclick = () => bar.remove();
  bar.append(text, reloadBtn, later);
  document.querySelector("header").after(bar);
});
for (const [a, b] of [
  ["from", "to"],
  ["to", "from"],
  ["origin", "candidate"],
  ["candidate", "origin"],
]) {
  $(a).onchange = () => {
    syncPair(a, b);
    if (a === "origin" || a === "candidate") {
      // Choosing the origin as candidate changes the origin too.
      updateAntennaControls();
      schedule();
    } else {
      updateDirections();
      resetResult("Updating link…");
      schedule(false);
    }
  };
}
// What the user entered, without results and imported files. ids are the fields to include.
function inputs(ids) {
  const fields = {};
  for (const id of ids) {
    const el = $(id);
    if (el.type === "checkbox") {
      if (!el.disabled) fields[id] = el.checked;
    } else fields[id] = el.value;
  }
  // The field shows a fixed 5 m while obstacles are used.
  if ($("step").disabled) fields.step = previousStep;
  // Esri HD needs its key again, so the next visit starts with the default map.
  if ("basemap" in fields) fields.basemap = activeBasemap === "esri" ? "liberty" : activeBasemap;
  return {
    stations,
    pairs: Object.fromEntries(PAIRS.map((id) => [id, +$(id).value])),
    fields,
  };
}
const mapView = () =>
  map
    ? {
        center: map.getCenter().toArray(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      }
    : saved.view;
// Replaces the stations, and the fields in ids, while the app runs.
function applyInputs(state, ids) {
  arm(null);
  const before = names().join(),
    known = new Map(stations.map((s) => [s.name, s])),
    cards = [...$("stations").children].map((card, i) => [
      stations[i].name,
      { open: card.querySelector("details").open, reading: $("reading" + i).textContent },
    ]),
    shown = new Map(cards);
  // A station that stays is the same object, so its aim and ground elevation stay known.
  stations.splice(
    0,
    Infinity,
    ...cleaned(state.stations).map((s) => Object.assign(known.get(s.name) ?? {}, s)),
  );
  for (const marker of markers.splice(0)) marker?.remove();
  $("step").disabled = false; // obstaclesChanged() sets it again
  fillFields({ step: previousStep, ...state.fields }, ["step", ...ids]);
  buildStations(state.pairs);
  [...$("stations").children].forEach((card, i) => {
    const old = shown.get(stations[i].name);
    if (!old) return;
    card.querySelector("details").open = old.open;
    showReading(i, old.reading);
  });
  updateDirections();
  if (names().join() !== before) resetResult("Updating link…");
  obstacles.use = { buildings: $("useBuildings").checked, trees: $("useTrees").checked };
  if (applyCanopyServer()) refreshTrees();
  updateScaleControls();
  obstaclesChanged();
  renderCoverage(); // the results can stay while the display changes
}
// Undo and redo. Every change of the stations and settings is one step, a drag too.
let past = null, // set at the end, once the form is ready
  noting = 0;
const snapshot = () => JSON.stringify(inputs(SETTINGS));
// Soon, so that one action which changes several inputs is one step.
function remember() {
  noting ||= setTimeout(record);
}
function record() {
  clearTimeout(noting);
  noting = 0;
  // A new station counts once it is placed.
  if (past && !unplaced) past.record(snapshot());
  showHistory();
}
function showHistory() {
  $("undo").disabled = !past?.canUndo;
  $("redo").disabled = !past?.canRedo;
}
function travel(direction) {
  if (unplaced) {
    cancelPin();
    return;
  }
  record();
  const state = past[direction]();
  if (state) applyInputs(JSON.parse(state), SETTINGS);
  showHistory();
}
$("undo").onclick = () => travel("undo");
$("redo").onclick = () => travel("redo");
document.addEventListener("change", remember);
// Text being typed has the undo of the browser. It becomes a step when the field is left.
let typing = false;
document.addEventListener("input", (e) => {
  typing = e.target.matches('input:not([type="checkbox"], [type="range"], [type="file"])');
});
for (const type of ["change", "focusout"]) document.addEventListener(type, () => (typing = false));
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || typing || document.querySelector("dialog[open]"))
    return;
  const key = e.key.toLowerCase(),
    direction = key === "y" || (key === "z" && e.shiftKey) ? "redo" : key === "z" ? "undo" : null;
  if (!direction) return;
  e.preventDefault();
  travel(direction);
});
// Inputs from a link. One step of undo leads back to the own ones.
function loadLink(text) {
  const state = decodeLink(text),
    { view } = state;
  record();
  if (state.fields?.basemap === "esri") state.fields.basemap = "liberty"; // needs a key
  applyInputs(state, SHARED);
  const name = $("basemap").value;
  if (!map) activeBasemap = name;
  else if (name !== activeBasemap) {
    basemapRevision++;
    applyBasemap(name, basemapStyle(name));
  }
  applyToggles();
  zoomStatus();
  $("beamsAlpha").oninput();
  $("coverageAlpha").oninput();
  const target = cleanView(view, null);
  if (!map) saved.view = target ?? saved.view;
  else if (target) map.jumpTo(target);
  else $("fit").click();
  record();
  $("mapNote").textContent = past.canUndo ? "Link loaded. Undo brings your own inputs back." : "Link loaded.";
}
// Opened with a link, or a link pasted into the address bar of the open app.
function openSharedPage() {
  const part = sharedPart(location.hash);
  if (part === null) return;
  // Without the inputs in the address, a reload continues with later changes.
  history.replaceState(history.state, "", location.pathname + location.search);
  try {
    loadLink(part);
  } catch (e) {
    $("mapNote").textContent = e.message;
  }
}
window.addEventListener("hashchange", openSharedPage);
$("share").onclick = () => {
  $("shareLink").value = shareLink({ ...inputs(SHARED), view: mapView() }, location.href);
  $("loadLink").value = $("shareStatus").textContent = $("loadStatus").textContent = "";
  $("shareSend").hidden = !navigator.share;
  $("shareDialog").showModal();
};
$("shareCopy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("shareLink").value);
    $("shareStatus").textContent = "Link copied.";
  } catch {
    $("shareLink").select();
    $("shareStatus").textContent = "Select the link and copy it.";
  }
};
$("shareSend").onclick = () =>
  navigator.share({ title: "Radiation Map", url: $("shareLink").value }).catch((e) => {
    if (e.name !== "AbortError") $("shareStatus").textContent = "Sharing failed. Copy the link instead.";
  });
$("shareClose").onclick = () => $("shareDialog").close();
$("loadForm").onsubmit = (e) => {
  e.preventDefault();
  try {
    loadLink($("loadLink").value);
    $("shareDialog").close();
  } catch (error) {
    setText($("loadStatus"), "⚠ " + error.message);
  }
};
// Keeps everything the user entered for the next visit.
function saveWorkspace(to = stores()) {
  // Take over a number still being typed. Leaving the field triggers its change event.
  const typing = document.activeElement;
  if (typing?.type === "number") {
    typing.blur();
    typing.focus({ preventScroll: true });
  }
  const state = inputs(FIELDS);
  Object.assign(state, {
    fields: { ...saved.fields, ...state.fields },
    view: mapView(),
    live: auto, // coverage follows changes
  });
  writeWorkspace(state, to);
}
let keepInputs = true;
window.addEventListener("pagehide", (e) => {
  if (keepInputs) {
    // A tab closed in the background must not replace the inputs used last in another tab.
    // It has saved its own already, when it was hidden.
    saveWorkspace(
      document.visibilityState === "hidden" ? stores(["sessionStorage"]) : stores(),
    );
    if (coverageMap?.unsaved) storeCoverage(); // the finished part of a run
  }
  if (!e.persisted) stopJob();
});
// Mobile browsers can close a page in the background without another event.
document.addEventListener("visibilitychange", () => {
  if (keepInputs && document.visibilityState === "hidden") {
    saveWorkspace();
    if (coverageMap?.unsaved) storeCoverage();
  }
});
$("reset").onclick = async () => {
  if (!confirm("Remove all stations and settings, and start with the defaults?")) return;
  keepInputs = false;
  clearWorkspace();
  stopJob();
  await clearCoverages();
  location.reload();
};

$("fit").onclick = () => {
  if (!map) return;
  map.resize();
  const bounds = new maplibregl.LngLatBounds();
  stations.forEach((s) => bounds.extend([s.lon, s.lat]));
  const el = map.getContainer();
  map.fitBounds(bounds, {
    padding: Math.max(
      12,
      Math.min(70, Math.floor(Math.min(el.clientWidth, el.clientHeight) / 5)),
    ),
    maxZoom: 16,
  });
};
$("basemap").onchange = chooseBasemap;
$("esriForm")?.addEventListener("submit", submitEsri);
$("esriCancel")?.addEventListener("click", () => {
  $("esriKey").value = "";
  $("esriDialog").close();
});
$("esriDialog")?.addEventListener("close", () => {
  $("esriKey").value = "";
});
for (const id of ["shade", "contours", "terrain3d", "coverageVisible"])
  $(id).onchange = () => {
    applyToggles();
    zoomStatus();
  };
$("beams").onchange = $("beamsEdge").oninput = updateBeams;
const showBeamOpacity = () => ($("beamsOpacity").textContent = $("beamsAlpha").value + "%");
$("beamsAlpha").oninput = () => {
  showBeamOpacity();
  updateBeams();
};
showBeamOpacity();
const showCoverageOpacity = () => ($("coverageOpacity").textContent = $("coverageAlpha").value + "%");
$("coverageAlpha").oninput = () => {
  showCoverageOpacity();
  if (map?.getLayer("coverage-raster"))
    map.setPaintProperty("coverage-raster", "raster-opacity", +$("coverageAlpha").value / 100);
};
showCoverageOpacity();
for (const id of ["model", "step", "kfactor", "frequency"])
  $(id).onchange = () => {
    if (id !== "model") normalizeNumber(id);
    schedule();
  };
for (const id of ["radius", "gridMin", "gridMax", "levels"])
  $(id).onchange = () => {
    if (id === "radius") normalizeNumber(id);
    coverageScales();
    refreshCoverage();
  };
$("metric").onchange = $("coverageColors").onchange = renderCoverage; // all displays come from the same results
coverageScales();
$("run").onclick = runCoverage;
$("clear").onclick = clearCoverage;
$("cancel").onclick = () => {
  auto = false;
  stopJob();
  renderCoverage(); // keep what is finished, the next run continues from it
  if (coverageMap?.unsaved) storeCoverage();
  $("mapNote").textContent = "Coverage cancelled";
};
window.addEventListener("resize", drawProfile);
window.addEventListener("load", initMap, { once: true });
if (document.readyState === "complete") initMap();
recompute();

let canopyRevision = 0,
  previousStep = $("step").value;
function obstaclesChanged() {
  if (!$("step").disabled) previousStep = $("step").value;
  $("step").disabled = obstacles.active;
  $("step").value = obstacles.active ? 5 : previousStep;
  $("obstacleKey").hidden = !obstacles.active;
  schedule();
}
for (const [id, name] of [
  ["useBuildings", "buildings"],
  ["useTrees", "trees"],
])
  $(id).onchange = () => {
    obstacles.use[name] = $(id).checked;
    obstaclesChanged();
  };
obstaclesChanged();
$("canopyServer").onchange = async () => {
  if (!applyCanopyServer()) return;
  refreshTrees();
  obstaclesChanged();
  const { server } = obstacles;
  if (server === CANOPY_SERVER) return;
  const status = $("canopyServerStatus");
  status.textContent = "Checking the server…";
  // A tile on Bohol that has trees.
  const message = await obstacles.stores.trees.load(CANOPY_Z, 6914, 3875).then(
    (tile) => (tile ? "Server works." : "⚠ The server cannot find the Meta canopy files."),
    (e) =>
      "⚠ " +
      (e instanceof TypeError
        ? "No answer. The server must be reachable and allow requests from this page (CORS)."
        : e.message),
  );
  if (server === obstacles.server) setText(status, message);
};
$("canopy").onchange = async (e) => {
  const id = ++canopyRevision,
    file = e.target.files[0];
  if (!file) return;
  $("canopy").value = "";
  $("treeProgress").textContent = $("treeStatus").textContent =
    "Reading canopy…";
  try {
    const raster = await loadCanopy(
      file,
      map?.getCenter() ?? { lng: 123.855, lat: 9.64 },
      (fraction) => {
        if (id !== canopyRevision) throw Error("Cancelled");
        $("treeStatus").textContent =
          "Reading canopy " + Math.round(fraction * 100) + "%";
        $("treeProgress").textContent = $("treeStatus").textContent;
      },
    );
    if (id !== canopyRevision) return;
    obstacles.canopy = raster;
    canopyId = id;
    $("vegetation").checked = true;
    refreshTrees();
    $("treeProgress").textContent = "";
    $("treeStatus").textContent =
      raster.width +
      " × " +
      raster.height +
      " · Meta v2 tiles are used outside this window";
    obstaclesChanged();
  } catch (error) {
    if (id !== canopyRevision) return;
    $("treeProgress").textContent = error.message;
    $("treeStatus").textContent =
      error.message + (obstacles.canopy ? " · Previous canopy retained" : "");
  }
};
$("clearCanopy").onclick = () => {
  canopyRevision++;
  obstacles.canopy = null;
  canopyId = 0;
  refreshTrees();
  $("treeProgress").textContent = "";
  $("treeStatus").textContent = "Optional. North-up EPSG:4326 or 3857";
  obstaclesChanged();
};

let viewLimits = null, // [min, max] for the map view, null before the first ones
  limitsMode = $("elevationLimits").value,
  limitsRun = 0,
  paintedElevation = "";
// Heights that divide the colors, or null for invalid manual limits.
function elevationScale() {
  const mode = $("elevationLimits").value;
  if (mode === "auto") return viewLimits ?? FULL_SCALE;
  if (mode === "full") return FULL_SCALE;
  const limits = [$("elevationMin").valueAsNumber, $("elevationMax").valueAsNumber];
  return limits[1] - limits[0] >= MIN_SPAN ? limits : null;
}
function showElevationColors() {
  limitsMode = $("elevationLimits").value;
  $("elevationRange").hidden = limitsMode !== "manual";
  const palette = $("elevationColors").value;
  let scale = elevationScale();
  $("elevationError").hidden = !!scale;
  if (!scale) {
    if (paintedElevation) return; // keep the last valid colors
    scale = FULL_SCALE;
  }
  const key = [palette, scale].join();
  if (key === paintedElevation) return;
  paintedElevation = key;
  showScale("elevation", gradient(palette), scaleLabels(scale));
  setElevationColors(map, scale, palette);
}
async function updateAutoLimits() {
  const run = ++limitsRun;
  if (!map || !$("elevation").checked || $("elevationLimits").value !== "auto") return;
  const limits = autoLimits(await viewHeights(map));
  if (run !== limitsRun || !limits) return;
  viewLimits = limits;
  showElevationColors();
}
function showScale(id, background, labels) {
  const scale = $(id + "Scale");
  scale.style.backgroundImage = background;
  scale.replaceChildren(
    ...labels.map((text) => Object.assign(document.createElement("span"), { textContent: text })),
  );
}
function syncSurfaces() {
  showElevationColors();
  for (const id of ["elevation", "vegetation"]) {
    setVisibility(id, $(id).checked);
    if (map?.getLayer(id))
      map.setPaintProperty(id, "raster-opacity", +$(id + "Alpha").value / 100);
    $(id + "Value").textContent = "";
  }
}
function refreshTrees() {
  $("fitTrees").disabled = $("clearCanopy").disabled = !obstacles.canopy;
  $("openTrees").textContent = obstacles.canopy
    ? "Replace GeoTIFF"
    : "Import 1 m GeoTIFF";
  if (!map?.getLayer("terrain-shade")) return;
  if (map.getLayer("vegetation")) map.removeLayer("vegetation");
  if (map.getSource("vegetation")) map.removeSource("vegetation");
  installOverlays(map, obstacles.canopy);
  syncSurfaces();
}
let inspected = 0;
function inspectSurface({ lngLat }) {
  if (!$("surfaceTools").open) return;
  if ($("elevation").checked) {
    const id = ++inspected;
    elevationAt(lngLat, map.getZoom()).then((h) => {
      if (id === inspected && $("elevation").checked)
        $("elevationValue").textContent = Number.isFinite(h) ? f(h) + " m" : "—";
    });
  }
  if ($("vegetation").checked) {
    const h = obstacles.treeHeightAt({ lon: lngLat.lng, lat: lngLat.lat });
    $("vegetationValue").textContent = h > 0 ? f(h) + " m" : "—";
  }
}
showScale(
  "vegetation",
  "linear-gradient(to right," + canopyRamp.map(([, ...c]) => `rgb(${c.join()})`).join() + ")",
  canopyRamp.map(([h], i) => h + (i === canopyRamp.length - 1 ? "+ m" : "")),
);
for (const id of ["elevation", "vegetation"]) {
  $(id).onchange = () => {
    syncSurfaces();
    updateAutoLimits();
  };
  $(id + "Alpha").oninput = syncSurfaces;
}
$("elevationColors").onchange = showElevationColors;
$("elevationLimits").onchange = () => {
  // Manual limits start from the automatic ones, to keep a view while the map moves.
  if ($("elevationLimits").value === "manual" && limitsMode === "auto" && viewLimits)
    [$("elevationMin").value, $("elevationMax").value] = viewLimits;
  showElevationColors();
  updateAutoLimits();
};
for (const id of ["elevationMin", "elevationMax"])
  $(id).onchange = () => {
    normalizeNumber(id);
    showElevationColors();
  };
showElevationColors();
$("openTrees").onclick = () => $("canopy").click();
$("fitTrees").onclick = () => {
  if (obstacles.canopy && map)
    map.fitBounds(canopyBounds(obstacles.canopy), { padding: 40, maxZoom: 19 });
};
initMarquee($("footer"), $("footerTrack"));
// The form is ready: undo starts here, and a link is applied on top of the own inputs.
past = new History(snapshot());
showHistory();
openSharedPage();
restoreCoverage();
