// Inputs kept in the browser, so a reload continues where the user left. A tab reads its
// own copy first. A new tab starts from the copy of the tab that was used last.
const KEY = "radiation-map-inputs";
export const VERSION = 1; // also of the links, see share.mjs
export const stores = (names = ["sessionStorage", "localStorage"]) =>
  names.flatMap((name) => {
    try {
      return globalThis[name] ? [globalThis[name]] : [];
    } catch {
      return []; // blocked by the browser
    }
  });
export function readWorkspace(from = stores()) {
  for (const store of from)
    try {
      const saved = JSON.parse(store.getItem(KEY));
      if (saved?.version === VERSION) return saved;
    } catch {
      // Unreadable copy, try the next one.
    }
  return {};
}
export function writeWorkspace(state, to = stores()) {
  const text = JSON.stringify({ ...state, version: VERSION });
  for (const store of to)
    try {
      store.setItem(KEY, text);
    } catch {
      // Full or blocked. The app works without it.
    }
}
export function clearWorkspace(from = stores()) {
  for (const store of from)
    try {
      store.removeItem(KEY);
    } catch {
      // Nothing was stored.
    }
}
// Saved stations with every value checked. limits lists [key, min, max]. A missing or
// invalid value takes the default of that station. A and B always exist. Inputs saved
// before the antenna was shared have a TX and an RX gain, the TX gain is kept. An older
// single beamwidth applies to both planes. Inputs without an antenna type are directional if
// they have a beamwidth. A station can only follow another saved one.
export function cleanStations(saved, defaults, limits) {
  if (!Array.isArray(saved) || saved.length < defaults.length) return defaults;
  const names = new Set(),
    stations = [];
  saved.forEach((s, i) => {
    const station = { ...defaults[Math.min(i, defaults.length - 1)] };
    if (i >= defaults.length) {
      if (!/^([A-Z]|S\d{1,6})$/.test(s?.name)) return;
      station.name = s.name;
    }
    if (names.has(station.name)) return;
    names.add(station.name);
    station.reference = s?.reference === "AMSL" ? "AMSL" : "AGL";
    station.follow = s?.follow;
    station.followAxes = s?.followAxes === "azimuth" ? "azimuth" : "both";
    const values = {
      ...s,
      gain: s?.gain ?? s?.txGain,
      beamH: s?.beamH ?? s?.beam,
      beamV: s?.beamV ?? s?.beam,
    };
    station.antenna = s?.antenna === "ideal" ? "isotropic" : s?.antenna; // earlier name
    if (!["isotropic", "directional"].includes(station.antenna)) {
      const beam = values.beamH > 0 || values.beamV > 0;
      station.antenna = beam ? "directional" : "isotropic";
      if (!beam) delete values.beamH, delete values.beamV; // 0 meant omnidirectional
    }
    for (const [key, min, max] of limits)
      if (Number.isFinite(values[key]))
        station[key] = Math.max(
          key === "agl" && station.reference === "AMSL" ? -500 : min,
          Math.min(max, values[key]),
        );
    stations.push(station);
  });
  for (const s of stations)
    if (s.follow === s.name || !names.has(s.follow)) s.follow = "";
  return stations;
}
// Map position in MapLibre options, or the default for anything incomplete.
export function cleanView(saved, fallback) {
  const { center, zoom, bearing, pitch } = saved ?? {},
    [lon, lat] = Array.isArray(center) ? center : [];
  return [lon, lat, zoom, bearing, pitch].every(Number.isFinite) &&
    Math.abs(lon) <= 180 &&
    Math.abs(lat) <= 85.06
    ? { center: [lon, lat], zoom, bearing, pitch }
    : fallback;
}
