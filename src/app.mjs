import {
  metaTile,
  registerOverlays,
  installOverlays,
  elevationAt,
  ramps,
  canopyBounds,
} from "./overlays.mjs?v=review-1";
import {
  buildings,
  loadCanopy,
  canopyHeight,
  obstruction,
  partialLayers,
} from "./obstacles.mjs?v=review-1";
const layers = {};
import { basemapStyle, loadEsriStyle, worldImageryTile } from "./basemaps.mjs?v=review-1";
import {
  R,
  C,
  rad,
  distance,
  profilePoints,
  link,
  clamp,
} from "./rf.mjs?v=stations-2";
import { Terrain, TILE_ENDPOINT } from "./terrain.mjs?v=review-1";
const $ = (id) => document.getElementById(id),
  f = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : "—"),
  terrain = new Terrain();
const stations = [
  {
    lat: 9.651,
    lon: 123.873,
    agl: 20,
    eirp: 31,
    sensitivity: -120,
  },
  {
    lat: 9.62,
    lon: 123.837,
    agl: 40,
    eirp: 21,
    sensitivity: -120,
  },
];
stations.forEach((station, i) =>
  Object.assign(station, {
    name: "AB"[i],
    reference: "AGL",
    beam: 0,
    azimuth: 0,
    tilt: 0,
  }),
);
const fields = [
  ["agl", "Height (m)", 0, 10000, 1],
  ["eirp", "EIRP (dBm)", -50, 70, 1],
  ["beam", "Beamwidth ° (0 omni)", 0, 360, 1],
  ["azimuth", "Azimuth (°)", 0, 360, 1],
  ["tilt", "Elevation (°)", -90, 90, 1],
  ["sensitivity", "RX threshold (dBm)", -160, 0, 1],
];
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
  worker;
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
// Exact link with each station's own height, power and beam. Null when unavailable.
async function pointLink(i, j) {
  const a = { ...stations[i], freq: frequency() },
    b = { ...stations[j], freq: frequency() },
    opts = options(),
    d = distance(a, b);
  if (d < 1 || d > 120000) return null;
  const p = profilePoints(a, b, step());
  const tiles = await terrain.prepare(p);
  for (const x of p) {
    x.h = terrain.sample(x, tiles);
    x.obstacle = obstruction(x, layers);
  }
  return link(p, a, b, opts);
}
let readingRevision = 0;
async function updateReadings() {
  const id = ++readingRevision,
    origin = +$("origin").value,
    candidate = +$("candidate").value;
  for (let i = 0; i < stations.length; i++) {
    let reading = "";
    if (rawCoverage) {
      const from = i === origin ? candidate : origin;
      const result = await pointLink(from, i).catch(() => null);
      if (id !== readingRevision) return;
      reading =
        "← " +
        pointName(from) +
        " " +
        (result ? f(result.ab.rx) + " dBm" : "no data");
    }
    $("reading" + i).textContent = reading;
    const badge = markers[i]?.getElement().querySelector("small");
    if (badge) badge.textContent = reading;
  }
}
function appendStation(i) {
  for (const id of ["origin", "candidate", "from", "to"]) {
    $(id).add(new Option(pointName(i), String(i)));
  }

  const name = pointName(i);
  const d = document.createElement("article");
  d.className = "station";
  d.innerHTML =
    `<div class="location"><span class="point ${name}">${name}</span><label>Location <output id="reading${i}"></output><input autocomplete="off" readonly id="loc${i}" aria-label="Point ${name} coordinates"></label>
  <button class="pin" id="pin${i}" title="Pin point ${name} on map" aria-label="Pin point ${name}" aria-pressed="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/></svg></button></div>
  <details><summary>Radio settings · ${name}</summary><div class="station-body"><div class="fieldrow"><label>Reference<select autocomplete="off" data-radio="${i}" data-key="reference"><option>AGL</option><option>AMSL</option></select></label>` +
    fields
      .map(
        ([key, label, min, max, step]) =>
          `<label>${label}<input autocomplete="off" type="number" data-radio="${i}" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${stations[i][key]}"></label>`,
      )
      .join("") +
    `</div>${i > 1 ? `<button class="remove" id="remove${i}">Remove station ${name}</button>` : ""}</div></details>`;
  $("stations").append(d);
  $("pin" + i).onclick = () => (pin === i ? cancelPin() : arm(i));
  if (i > 1) $("remove" + i).onclick = () => removeStation(i);
  const field = (key) => d.querySelector(`[data-key="${key}"]`);
  field("reference").value = stations[i].reference;
  if (stations[i].reference === "AMSL") field("agl").min = -500;
  updateMarker(i);
  if (map && !markers[i]) addMarker(i);
}
// A and B always exist. Later stations shift down one index, so cards and lists are rebuilt.
function removeStation(i) {
  arm(null);
  const lists = ["origin", "candidate", "from", "to"],
    chosen = lists.map((id) => stations[+$(id).value]),
    open = [...$("stations").querySelectorAll("details")].map((d) => d.open);
  const [removed] = stations.splice(i, 1);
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
  updateDirections();
  updateReadings();
  if (chosen.slice(2).includes(removed)) resetResult("Updating link…");
  schedule(chosen.slice(0, 2).includes(removed));
}
function stationInputs() {
  stations.forEach((_, i) => appendStation(i));
  $("candidate").value = $("to").value = "1";
  $("addStation").onclick = () => {
    const pos = map?.getCenter() ?? { lat: 9.64, lng: 123.855 };
    const i = stations.length;
    stations.push({
      ...stations[1],
      name: freeName(),
      reference: "AGL",
      agl: 10,
      beam: 0,
      lat: pos.lat,
      lon: pos.lng,
    });
    appendStation(i);
    arm(i);
    unplaced = stations[i];
    updateReadings();
  };
  $("stations").addEventListener("change", (e) => {
    const t = e.target;
    if (!t.dataset.radio) return;
    const station = stations[+t.dataset.radio],
      key = t.dataset.key;
    if (t.tagName === "SELECT") {
      station[key] = t.value;
      const height = t.closest("article").querySelector('[data-key="agl"]');
      height.min = t.value === "AMSL" ? -500 : 0;
      height.value = station.agl = Math.max(+height.min, station.agl);
    } else if (Number.isFinite(t.valueAsNumber))
      station[key] = clamp(t.valueAsNumber, +t.min, +t.max);
    t.value = station[key];
    schedule(
      [+$("origin").value, +$("candidate").value].includes(+t.dataset.radio),
    );
  });
}
function cancelPin() {
  const i = stations.indexOf(unplaced);
  if (i >= 0) removeStation(i);
  else arm(null);
}
function arm(i) {
  pin = i;
  unplaced = null;
  for (let j = 0; j < stations.length; j++)
    $("pin" + j).setAttribute("aria-pressed", String(j === i));
  $("pinNotice").hidden = i === null;
  $("map").classList.toggle("pinning", i !== null);
  if (i !== null) {
    $("pinText").textContent = "Click map to place " + pointName(i);
    if (matchMedia("(max-width:660px)").matches)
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
  schedule(i === +$("origin").value, dragging);
}
// Show the value that is really used: out-of-range input is clamped, blank input gets the default.
function normalizeNumber(id) {
  const el = $(id),
    n = el.valueAsNumber;
  el.value = Number.isFinite(n) ? clamp(n, +el.min, +el.max) : el.defaultValue;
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
  return layers.buildings || layers.canopy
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
function updateLine() {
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
  worker?.terminate();
  worker = null;
  $("run").disabled = false;
  $("cancel").hidden = true;
  $("progress").hidden = true;
}
function refreshCoverage(dragging = false) {
  if (!auto) return;
  stopJob();
  removeRaster();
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
}
async function recompute() {
  const id = ++revision,
    ends = pair().map((i) => stations[i]),
    d = distance(...ends);
  updateReadings();
  $("distance").textContent = f(d / 1000, 2) + " km";
  $("linkStatus").textContent = "Sampling terrain…";
  if (d < 1 || d > 120000) {
    resetResult("Preview supports links from 1 m to 120 km");
    return;
  }
  try {
    const result = await pointLink(...pair());
    if (id !== revision) return;
    if (!result) {
      resetResult("Missing elevation or station below terrain");
      return;
    }
    lastResult = result;
    renderResult(result);
    updateLine();
    const partial = partialLayers(ends, layers);
    if (partial.length)
      $("linkStatus").textContent =
        "⚠ Path leaves loaded " + partial.join(" and ") + " · not measured";
    $("systemStatus").textContent =
      "Terrain z12 · " + result.g.points.length + " samples · link CPU";
  } catch (e) {
    if (id === revision) resetResult(e.message || "Terrain unavailable");
  }
}
function resetResult(msg) {
  lastResult = null;
  $("linkStatus").textContent = msg;
  for (const d of ["AB", "BA"]) {
    $("rx" + d).innerHTML = "— <small>dBm</small>";
    $("rx" + d).className = "value";
    $("margin" + d).textContent = "Margin — dB";
    $("margin" + d).className = "margin";
    $("loss" + d).textContent = "Path loss —";
  }
  $("los").textContent = "—";
  $("los").className = "value smallvalue";
  $("clearance").textContent = "60% Fresnel clearance —";
  $("ground").textContent = "Terrain unavailable";
  drawProfile();
  updateLine();
}
function renderResult(res) {
  for (const [dir, q] of [
    ["AB", res.ab],
    ["BA", res.ba],
  ]) {
    $("rx" + dir).innerHTML = f(q.rx) + " <small>dBm</small>";
    $("rx" + dir).className = "value " + (q.margin >= 0 ? "good" : "bad");
    $("margin" + dir).textContent =
      "Margin " + (q.margin >= 0 ? "+" : "") + f(q.margin) + " dB";
    $("margin" + dir).className = "margin " + (q.margin >= 0 ? "good" : "bad");
    $("loss" + dir).textContent =
      "Path " +
      f(q.loss) +
      " dB · diffraction " +
      f(q.diff) +
      " dB" +
      (q.pattern ? " · beam " + f(q.pattern) + " dB" : "");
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
}
function drawProfile() {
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
    min = Math.min(...ys, ...lower, g.zA, g.zB) - 5,
    max =
      Math.max(...ys.map((y, i) => y + Math.abs(p[i].obstacle)), g.zA, g.zB) +
      5,
    left = 48,
    right = w - 14,
    top = 10,
    bottom = h - 23,
    xx = (d) => left + ((right - left) * d) / g.d,
    yy = (z) => bottom - ((bottom - top) * (z - min)) / (max - min);
  c.font = "10px system-ui";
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
  c.beginPath();
  c.moveTo(left, bottom);
  p.forEach((x, i) => c.lineTo(xx(x.d), yy(ys[i])));
  c.lineTo(right, bottom);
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
      width = Math.max(1, (right - left) / (p.length - 1));
    c.fillStyle = x.obstacle > 0 ? "#ffae56" : "#52cf83";
    c.fillRect(xx(x.d) - width / 2, y, width, yy(ys[i]) - y);
  });
  c.moveTo(left, yy(g.zA));
  c.lineTo(right, yy(g.zB));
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
  c.fillStyle = "#93a4b5";
  c.fillText(names()[0] + " · 0 km", left, bottom + 15);
  c.textAlign = "right";
  c.fillText(names()[1] + " · " + f(g.d / 1000, 2) + " km", right, bottom + 15);
  c.textAlign = "left";
}
function setVisibility(id, visible) {
  if (map?.getLayer(id))
    map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
}
let activeBasemap = "liberty",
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
    installOverlays(map, layers.canopy);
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
  let marker = new maplibregl.Marker({ element: el, draggable: true })
    .setLngLat([stations[i].lon, stations[i].lat])
    .addTo(map);
  // Look the index up on each event: removing a station shifts later ones.
  const move = (dragging) =>
    movePoint(markers.indexOf(marker), marker.getLngLat(), dragging);
  marker.on("dragstart", () => arm(null));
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
    registerOverlays(maplibregl, layers);
    maplibregl.addProtocol("esri-world", (request, abort) =>
      worldImageryTile(request, abort),
    );
    map = new maplibregl.Map({
      container: "map",
      style: basemapStyle(activeBasemap),
      center: [123.855, 9.64],
      zoom: 11.8,
      maxZoom: 19,
      renderWorldCopies: false,
    });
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
    map.on("mousemove", inspectSurface);
    map.on("click", inspectSurface);
    map.on("zoom", zoomStatus);
    map.on("load", () => {
      zoomStatus();
      $("systemStatus").textContent = "Map ready · global DEM z12";
    });
    map.on("error", (event) => {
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
    if (map.getLayer("coverage-raster")) map.removeLayer("coverage-raster");
    if (map.getSource("coverage-raster")) map.removeSource("coverage-raster");
    const { w, s, east, n } = data.bounds;
    map.addSource("coverage-raster", {
      type: "image",
      url: data.url,
      coordinates: [
        [w, n],
        [east, n],
        [east, s],
        [w, s],
      ],
    });
    map.addLayer(
      {
        id: "coverage-raster",
        type: "raster",
        source: "coverage-raster",
        paint: {
          "raster-opacity": 0.68,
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
function palette(value, min, max, invert = false) {
  let t = clamp((value - min) / (max - min), 0, 1);
  if (invert) t = 1 - t;
  let colors = [
      [113, 48, 160],
      [228, 96, 91],
      [251, 210, 111],
      [91, 218, 157],
    ],
    p = t * 3,
    i = Math.min(2, Math.floor(p)),
    u = p - i;
  return colors[i].map((v, j) => Math.round(v + (colors[i + 1][j] - v) * u));
}
let rawCoverage = null;
function removeRaster() {
  rawCoverage = null;
  updateReadings();
  coverage = null;
  $("legend").hidden = true;
  if (map?.getLayer("coverage-raster")) map.removeLayer("coverage-raster");
  if (map?.getSource("coverage-raster")) map.removeSource("coverage-raster");
}
function clearCoverage() {
  auto = false;
  stopJob();
  removeRaster();
  $("mapNote").textContent = HINT;
}
function renderCoverage() {
  if (!rawCoverage) return;
  const { values, num, bounds, origin, metric, limits } = rawCoverage;
  const rssi = metric === "in" || metric === "out";
  const min = rssi ? $("rssiMin").valueAsNumber : limits[0];
  const max = rssi ? $("rssiMax").valueAsNumber : limits[1];
  const threshold = $("rssiThreshold").valueAsNumber;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
    $("scaleError").hidden = false;
    return;
  }
  $("scaleError").hidden = true;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = num;
  const c = canvas.getContext("2d"),
    img = c.createImageData(num, num);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (
      !Number.isFinite(v) ||
      (rssi && Number.isFinite(threshold) && v < threshold)
    )
      continue;
    img.data.set(palette(v, min, max, metric === "loss"), 4 * i);
    img.data[4 * i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  coverage = { url: canvas.toDataURL(), bounds, origin };
  addCoverage(coverage);
  $("legend").hidden = false;
  $("legendTitle").textContent = limits[2];
  $("legendMin").textContent = min + " " + limits[3];
  $("legendMax").textContent = max + " " + limits[3];
  $("legend").querySelector(".gradient").style.transform =
    metric === "loss" ? "scaleX(-1)" : "";
}
function updateScaleControls() {
  $("rssiScale").hidden = !["in", "out"].includes($("metric").value);
}
for (const id of ["rssiMin", "rssiMax", "rssiThreshold"])
  $(id).onchange = renderCoverage;
$("metric").addEventListener("change", updateScaleControls);
// Restore markup defaults before reading any settings, including on a cache-bypassing reload.
for (const el of document.querySelectorAll("input,select")) {
  if (el.tagName === "SELECT")
    el.selectedIndex = Math.max(
      0,
      [...el.options].findIndex((o) => o.defaultSelected),
    );
  else if (el.type === "checkbox") el.checked = el.defaultChecked;
  else el.value = el.defaultValue;
}
$("run").disabled = false;
updateScaleControls();
async function runCoverage() {
  stopJob();
  removeRaster();
  auto = true;
  const id = job,
    origin = +$("origin").value,
    a = { ...stations[origin], freq: frequency() },
    b = { ...stations[+$("candidate").value], freq: frequency() };
  const radius = clamp(+$("radius").value || 3, 0.25, 12) * 1000,
    num = Math.ceil((2 * radius) / +$("grid").value);
  $("radius").value = radius / 1000;
  const dl = ((radius / R) * 180) / Math.PI,
    dx = dl / Math.cos(rad(a.lat));
  const bounds = {
    w: a.lon - dx,
    s: a.lat - dl,
    east: a.lon + dx,
    n: a.lat + dl,
  };
  const metric = $("metric").value,
    opts = options();
  const limits =
    metric === "min"
      ? [-20, 30, "Minimum bidirectional margin", "dB"]
      : metric === "loss"
        ? [70, 160, "Path loss", "dB"]
        : [
            $("rssiMin").valueAsNumber,
            $("rssiMax").valueAsNumber,
            metric === "out"
              ? "Origin → candidate RSSI"
              : "Candidate → origin RSSI",
            "dBm",
          ];
  $("run").disabled = true;
  $("cancel").hidden = false;
  $("progress").hidden = false;
  $("progress").value = 0;
  $("mapNote").textContent =
    "Loading terrain · " + (num * num).toLocaleString() + " cells";
  function fail(message) {
    if (id !== job) return;
    stopJob();
    $("mapNote").textContent = message;
  }
  try {
    if (bounds.w < -180 || bounds.east > 180 || bounds.n > 85 || bounds.s < -85)
      throw Error("Area crosses supported map bounds.");
    const tiles = await terrain.prepareBox(
      bounds.w,
      bounds.s,
      bounds.east,
      bounds.n,
    );
    if (id !== job) return;
    worker = new Worker(
      new URL("./coverage-worker.mjs?v=review-1", import.meta.url),
      {
        type: "module",
      },
    );
    worker.onerror = (e) => fail(e.message || "Coverage worker unavailable");
    worker.onmessage = ({ data }) => {
      if (id !== job) return;
      if (data.error) return fail(data.error);
      if (data.progress !== undefined) {
        $("progress").value = data.progress;
        $("mapNote").textContent =
          data.engine + " · " + Math.round(data.progress * 100) + "%";
        return;
      }
      try {
        const { valid, invalid, engine, values } = data;
        if (!valid) return fail("No valid terrain samples. Check connection.");
        rawCoverage = {
          values,
          num,
          bounds,
          origin,
          metric,
          limits,
        };
        updateReadings();
        renderCoverage();
        const partial = partialLayers(
          [
            { lon: bounds.w, lat: bounds.s },
            { lon: bounds.east, lat: bounds.n },
          ],
          layers,
        );
        $("mapNote").textContent =
          engine +
          " · " +
          valid.toLocaleString() +
          " cells · " +
          ((2 * radius) / num).toFixed(1) +
          " m · " +
          invalid +
          " unavailable" +
          (partial.length
            ? " · ⚠ " + partial.join(" and ") + " cover only part of this area"
            : "");
        stopJob();
      } catch (e) {
        fail(e.message);
      }
    };
    worker.postMessage({
      a,
      b,
      opts,
      metric,
      radius,
      num,
      bounds,
      step: step(),
      layers: layers.buildings || layers.canopy ? layers : null,
      tiles,
    });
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
  $("profileToggle").textContent = "Terrain profile " + (hide ? "＋" : "−");
  if (!hide) drawProfile();
};
new ResizeObserver(() => {
  map?.resize();
  drawProfile();
}).observe($("map"));
stationInputs();
for (const [a, b] of [
  ["from", "to"],
  ["to", "from"],
  ["origin", "candidate"],
  ["candidate", "origin"],
]) {
  $(a).onchange = () => {
    syncPair(a, b);
    if (a === "origin" || a === "candidate") refreshCoverage();
    else {
      updateDirections();
      resetResult("Updating link…");
      schedule(false);
    }
  };
}
window.addEventListener("pagehide", (e) => {
  if (!e.persisted) stopJob();
});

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
for (const id of ["model", "step", "kfactor", "frequency"])
  $(id).onchange = () => {
    if (id !== "model") normalizeNumber(id);
    schedule();
  };
for (const id of ["metric", "radius", "grid"])
  $(id).onchange = () => {
    if (id === "radius") normalizeNumber(id);
    refreshCoverage();
  };
$("run").onclick = runCoverage;
$("clear").onclick = clearCoverage;
$("cancel").onclick = () => {
  clearCoverage();
  $("mapNote").textContent = "Coverage cancelled";
};
window.addEventListener("resize", drawProfile);
window.addEventListener("load", initMap, { once: true });
if (document.readyState === "complete") initMap();
recompute();

let osmRequest,
  canopyRevision = 0,
  previousStep;
function layersChanged() {
  if (!$("step").disabled) previousStep = $("step").value;
  $("step").disabled = !!(layers.buildings || layers.canopy);
  $("step").value = $("step").disabled ? 5 : previousStep;
  $("obstacleKey").hidden = !layers.buildings && !layers.canopy;
  schedule();
}
$("loadOSM").onclick = async () => {
  const origin = { ...stations[+$("origin").value] };
  const radius = clamp(+$("radius").value || 3, 0.25, 12);
  const dy = (((radius * 1000) / R) * 180) / Math.PI,
    dx = dy / Math.cos(rad(origin.lat));
  const box = [
    origin.lat - dy,
    origin.lon - dx,
    origin.lat + dy,
    origin.lon + dx,
  ];
  osmRequest?.abort();
  const controller = (osmRequest = new AbortController());
  $("osmStatus").textContent = "Loading buildings…";
  try {
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      body: new URLSearchParams({
        data:
          '[out:json][timeout:25];way["building"](' +
          box.join(",") +
          ");out geom;",
      }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]),
    });
    if (!response.ok) throw Error("Overpass HTTP " + response.status);
    const json = await response.json();
    if (controller !== osmRequest) return;
    if (json.remark || !Array.isArray(json.elements))
      throw Error("Incomplete data. Try a smaller radius.");
    layers.buildings = buildings(json.elements, {
      s: box[0],
      w: box[1],
      n: box[2],
      east: box[3],
    });
    $("osmStatus").textContent =
      layers.buildings.count +
      " buildings · " +
      radius +
      " km around " +
      origin.lat.toFixed(4) +
      ", " +
      origin.lon.toFixed(4) +
      ". Reload after moving.";
    layersChanged();
  } catch (e) {
    if (controller === osmRequest)
      $("osmStatus").textContent =
        e.message + (layers.buildings ? " · Previous area retained" : "");
  }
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
    layers.canopy = raster;
    refreshTrees();
    $("treeProgress").textContent = "";
    $("treeStatus").textContent =
      raster.width +
      " × " +
      raster.height +
      " · outside this window treated as terrain only";
    layersChanged();
  } catch (error) {
    if (id !== canopyRevision) return;
    $("treeProgress").textContent = error.message;
    $("treeStatus").textContent =
      error.message + (layers.canopy ? " · Previous canopy retained" : "");
  }
};
$("clearLayers").onclick = () => {
  osmRequest?.abort();
  osmRequest = null;
  canopyRevision++;
  delete layers.buildings;
  delete layers.canopy;
  refreshTrees();
  $("treeProgress").textContent = "";
  $("canopy").value = "";
  $("osmStatus").textContent = "Uses coverage radius. Sends area to Overpass.";
  $("treeStatus").textContent = "North-up EPSG:4326 or 3857";
  layersChanged();
};

function syncSurfaces() {
  for (const id of ["elevation", "vegetation"]) {
    setVisibility(id, $(id).checked);
    if (map?.getLayer(id))
      map.setPaintProperty(id, "raster-opacity", +$(id + "Alpha").value / 100);
    $(id + "Value").textContent = "";
  }
}
function refreshTrees() {
  $("vegetation").checked = !!layers.canopy;
  $("fitTrees").disabled = $("vegetation").disabled = !layers.canopy;
  $("openTrees").textContent = layers.canopy
    ? "Replace GeoTIFF"
    : "Import canopy GeoTIFF";
  if (!map?.getLayer("terrain-shade")) return;
  if (map.getLayer("vegetation")) map.removeLayer("vegetation");
  if (map.getSource("vegetation")) map.removeSource("vegetation");
  installOverlays(map, layers.canopy);
  syncSurfaces();
}
function inspectSurface({ lngLat }) {
  if (!$("surfaceTools").open) return;
  if ($("elevation").checked) {
    const h = elevationAt(lngLat);
    $("elevationValue").textContent = Number.isFinite(h) ? f(h) + " m" : "—";
  }
  if (layers.canopy && $("vegetation").checked) {
    const h = canopyHeight({ lon: lngLat.lng, lat: lngLat.lat }, layers.canopy);
    $("vegetationValue").textContent = h > 0 ? f(h) + " m" : "—";
  }
}
for (const [id, ramp] of Object.entries(ramps)) {
  const scale = $(id + "Scale");
  scale.style.backgroundImage =
    "linear-gradient(to right," +
    ramp.map(([, r, g, b]) => "rgb(" + [r, g, b].join(",") + ")").join(",") +
    ")";
  for (const [h] of ramp) {
    const label = document.createElement("span");
    label.textContent = h + (h === ramp.at(-1)[0] ? "+ m" : "");
    scale.append(label);
  }
  $(id).onchange = syncSurfaces;
  $(id + "Alpha").oninput = syncSurfaces;
}
$("openTrees").onclick = () => $("canopy").click();
$("fitTrees").onclick = () => {
  if (layers.canopy && map)
    map.fitBounds(canopyBounds(layers.canopy), { padding: 40, maxZoom: 19 });
};
