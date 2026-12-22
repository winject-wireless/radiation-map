import { basemapStyle, loadEsriStyle } from "./basemaps.mjs?v=1";
import { R, C, rad, distance, profilePoints, link, clamp } from "./rf.mjs?v=eirp-1";
import { Terrain, TILE_ENDPOINT } from "./terrain.mjs";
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
const fields = [
  ["agl", "Height AGL (m)", 0, 10000, 1],
  ["eirp", "EIRP (dBm)", -50, 70, 1],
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
  auto = false,
  refresh,
  worker;
const pointName = (i) => (i ? "B" : "A");
function stationInputs() {
  for (let i = 0; i < 2; i++) {
    const name = pointName(i);
    const d = document.createElement("article");
    d.className = "station";
    d.innerHTML =
      `<div class="location"><span class="point ${name}">${name}</span><label>Location · ${name}<input readonly id="loc${i}" aria-label="Point ${name} coordinates"></label>
  <button class="pin" id="pin${i}" title="Pin point ${name} on map" aria-label="Pin point ${name}" aria-pressed="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/></svg></button></div>
  <details><summary>Radio settings · ${name}</summary><div class="station-body"><div class="fieldrow">` +
      fields
        .map(
          ([key, label, min, max, step]) =>
            `<label>${label}<input type="number" data-radio="${i}" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${stations[i][key]}"></label>`,
        )
        .join("") +
      `</div></div></details>`;
    $("stations").append(d);
    $("pin" + i).onclick = () => arm(pin === i ? null : i);
    updateMarker(i);
  }
  $("stations").addEventListener("change", (e) => {
    const t = e.target;
    if (!t.dataset.radio) return;
    const station = stations[+t.dataset.radio],
      key = t.dataset.key;
    if (t.tagName === "SELECT") station[key] = t.value;
    else if (Number.isFinite(t.valueAsNumber))
      station[key] = clamp(t.valueAsNumber, +t.min, +t.max);
    t.value = station[key];
    schedule();
  });
}
function arm(i) {
  pin = i;
  for (let j = 0; j < 2; j++)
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
function frequency() { return clamp(Number($("frequency").value) || 915, 20, 20000); }
function options() {
  return {
    model: $("model").value,
    k: clamp(Number($("kfactor").value) || 4 / 3, 0.5, 4),
  };
}
function step() {
  return clamp(Number($("step").value) || 30, 10, 300);
}
function lineData() {
  return {
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: stations.map((s) => [s.lon, s.lat]),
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
  lastResult = null;
  updateLine();
  clearTimeout(timer);
  timer = setTimeout(recompute, 100);
  if (affectsCoverage) refreshCoverage(dragging);
}
async function recompute() {
  const id = ++revision,
    a = { ...stations[0], freq: frequency() },
    b = { ...stations[1], freq: frequency() },
    opts = options();
  const d = distance(a, b);
  $("distance").textContent = f(d / 1000, 2) + " km";
  $("linkStatus").textContent = "Sampling terrain…";
  if (d < 1 || d > 120000) {
    resetResult("Preview supports links from 1 m to 120 km");
    return;
  }
  try {
    const p = profilePoints(a, b, step());
    await terrain.prepare(p);
    if (id !== revision) return;
    for (const x of p) x.h = terrain.sample(x);
    let result = link(p, a, b, opts);
    if (!result) {
      resetResult("Elevation unavailable for one or more samples");
      return;
    }
    lastResult = result;
    renderResult(result);
    updateLine();
    $("systemStatus").textContent =
      "Terrain z12 · " + p.length + " samples · link CPU";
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
      "Path " + f(q.loss) + " dB · diffraction " + f(q.diff) + " dB";
  }
  $("los").textContent = res.ab.blocked ? "Obstructed" : "Clear LOS";
  $("los").className = "value smallvalue " + (res.ab.blocked ? "warn" : "good");
  $("clearance").textContent =
    "60% Fresnel clearance " +
    f(Math.min(res.ab.clear60, res.ba.clear60)) +
    " m";
  $("ground").textContent =
    "A " +
    f(res.g.points[0].h, 0) +
    " m · B " +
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
    max = Math.max(...ys, g.zA, g.zB) + 5,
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
  c.fillText("A · 0 km", left, bottom + 15);
  c.textAlign = "right";
  c.fillText("B · " + f(g.d / 1000, 2) + " km", right, bottom + 15);
  c.textAlign = "left";
}
function setVisibility(id, visible) {
  if (map?.getLayer(id))
    map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
}
let activeBasemap = "liberty",
  basemapRevision = 0;
function applyBasemap(name, style) {
  map.setTerrain(null);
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
    const satellite = activeBasemap === "satellite" || activeBasemap === "esri";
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
        : activeBasemap === "esri"
          ? " · Esri imagery"
          : "") +
      " · contours " +
      (z >= 11 && $("contours").checked ? "on" : "off")
    : "Map unavailable";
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
    map.on("zoom", zoomStatus);
    map.on("load", () => {
      zoomStatus();
      $("systemStatus").textContent = "Map ready · global DEM z12";
    });
    map.on("error", () => {
      if (!map.isStyleLoaded())
        $("mapNote").textContent = "Map tiles loading or unavailable.";
    });
    for (let i = 0; i < 2; i++) {
      let el = document.createElement("div");
      el.className = "marker " + (i ? "b" : "a");
      el.textContent = i ? "B" : "A";
      let marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([stations[i].lon, stations[i].lat])
        .addTo(map);
      marker.on("dragstart", () => arm(null));
      marker.on("drag", () => movePoint(i, marker.getLngLat(), true));
      marker.on("dragend", () => movePoint(i, marker.getLngLat()));
      markers.push(marker);
    }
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
  coverage = null;
  $("legend").hidden = true;
  if (map?.getLayer("coverage-raster")) map.removeLayer("coverage-raster");
  if (map?.getSource("coverage-raster")) map.removeSource("coverage-raster");
}
function clearCoverage() {
  auto = false;
  stopJob();
  removeRaster();
  $("mapNote").textContent = "Drag a point or select its pin to place it.";
}
function renderCoverage() {
  if (!rawCoverage) return;
  const {values,num,bounds,origin,metric,limits} = rawCoverage;
  const rssi = metric === "in" || metric === "out";
  const min = rssi ? $("rssiMin").valueAsNumber : limits[0];
  const max = rssi ? $("rssiMax").valueAsNumber : limits[1];
  const threshold = $("rssiThreshold").valueAsNumber;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
    $("scaleError").hidden = false; return;
  }
  $("scaleError").hidden = true;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = num;
  const c = canvas.getContext("2d"), img = c.createImageData(num,num);
  for(let i=0;i<values.length;i++){
    const v=values[i];
    if(!Number.isFinite(v) || (rssi && Number.isFinite(threshold) && v<threshold)) continue;
    img.data.set(palette(v,min,max,metric==="loss"),4*i);
    img.data[4*i+3]=255;
  }
  c.putImageData(img,0,0);
  coverage={url:canvas.toDataURL(),bounds,origin};
  addCoverage(coverage);
  $("legend").hidden=false;
  $("legendTitle").textContent=limits[2];
  $("legendMin").textContent=min+" "+limits[3];
  $("legendMax").textContent=max+" "+limits[3];
  $("legend").querySelector(".gradient").style.transform=metric==="loss"?"scaleX(-1)":"";
}
function updateScaleControls(){
  $("rssiScale").hidden = !["in","out"].includes($("metric").value);
}
for(const id of ["rssiMin","rssiMax","rssiThreshold"]) $(id).onchange=renderCoverage;
$("metric").addEventListener("change",updateScaleControls);
updateScaleControls();
async function runCoverage() {
  stopJob();
  removeRaster();
  auto = true;
  const id = job,
    origin = +$("origin").value,
    a = { ...stations[origin], freq: frequency() },
    b = { ...stations[1 - origin], freq: frequency() };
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
            -140,
            -70,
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
    await terrain.prepareBox(bounds.w, bounds.s, bounds.east, bounds.n);
    if (id !== job) return;
    worker = new Worker(new URL("./coverage-worker.mjs?v=eirp-1", import.meta.url), {
      type: "module",
    });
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
        rawCoverage = {values,num,bounds,origin,metric,limits};
        renderCoverage();
        $("mapNote").textContent =
          engine +
          " · " +
          valid.toLocaleString() +
          " cells · " +
          ((2 * radius) / num).toFixed(1) +
          " m · " +
          invalid +
          " unavailable";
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
      tiles: terrain.tiles,
    });
  } catch (e) {
    fail(e.message);
  }
}
$("pinCancel").onclick = () => arm(null);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") arm(null);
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
$("fit").onclick = () => {
  if (!map) return;
  map.resize();
  const bounds = new maplibregl.LngLatBounds();
  stations.forEach(s => bounds.extend([s.lon,s.lat]));
  const el = map.getContainer();
  map.fitBounds(bounds,{padding:Math.max(12,Math.min(70,Math.floor(Math.min(el.clientWidth,el.clientHeight)/5))),maxZoom:16});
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
  $(id).onchange = () => schedule();
for (const id of ["origin", "metric", "radius", "grid"])
  $(id).onchange = () => refreshCoverage();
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

$("help").onclick=()=> $("modelHelp").showModal();
