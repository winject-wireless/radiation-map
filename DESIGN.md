# Radiation Map — initial technical design

Status: implementation started. The initial static preview supports MapLibre/OpenFreeMap, Mapterhorn z12 terrain, contour rendering, two draggable radios, ideal gain/beam, free-space and approximate single-knife-edge propagation, terrain/Fresnel profiles, and CPU coverage. Remaining milestones and model validation requirements below are proposed.

## 1. Product goals

Give radio engineers a live view of received power at both ends of a moving terrestrial or airborne radio link. A coverage map is equally important: it must work in both directions so an operator can move a rover/drone and identify candidate ground-station locations that can serve that point, or assess a planned route.

The simulator must not be limited to LoRa, a single radio brand, or a fixed transmitter.

## 2. Core workflows

1. Create two radios on a map; configure position, frequency, power, receiver threshold, loss and antenna pattern.
2. Drag either radio; update the path, terrain profile, Fresnel clearance, uplink/downlink received power and margins without requiring a full coverage run.
3. Select either radio as the coverage origin. Configure candidate receiver/transmitter radio properties, antenna height, orientation strategy, range, grid spacing and propagation model.
4. Render uplink, downlink, path loss and minimum bidirectional margin as separate layers. Select locations on that map as candidate ground stations.
5. Compare candidates and eventually score their coverage across simulated vehicle routes; permit a fixed orientation or explicit tracking assumption.
6. Apply changes to antenna orientation and radio powers interactively. Add waypoint playback and optional read-only live telemetry at a later stage.

Ground-centric/vehicle-centric refers to coverage origin, not which radio is required to be transmitting.

## 3. Architecture

```text
TypeScript UI + MapLibre GL JS
  Project / station state + map / link profile / charts
  Terrain provider abstraction (XYZ, offline PMTiles, later local DEM)
  Tile cache -> numeric elevation sampler -> path profiles
  Propagation engine interface
    CPU worker / WASM (reference point-to-point implementation)
    Optional WebGPU compute (area / batch calculations)
  Antenna pattern sampler + radio link-budget calculation
  Results cache -> coverage raster + link readouts + export
```

Keep the propagation engine independent of the map and UI. Use workers, typed arrays, transferable buffers, cancellation/revision IDs and bounded caches. A CPU reference is mandatory; do not require a GPU or remote backend. Design the first iteration as a browser app suitable for static hosting; a local offline tile server is optional. Use appropriate cross-origin isolation only where needed for shared memory.

## 4. Terrain and tiles

Initial provider: Mapterhorn Terrain, based on Copernicus GLO-30 plus regional higher-resolution open elevation sources.

- XYZ: `https://tiles.mapterhorn.com/{z}/{x}/{y}.webp`
- TileJSON: `https://tiles.mapterhorn.com/tilejson.json`
- Global archive: `https://download.mapterhorn.com/planet.pmtiles` (z0–12, 331.16 GiB as listed for v0.0.13; verify before release).
- Tiles: lossless WebP, 512×512 pixels, Terrarium elevation encoding: h = 256R + G + B/256 − 32768 metres.
- Projection: EPSG:3857. At the equator, 512px z12 ~19.11 m/px; multiply by cos(latitude) for local ground spacing. This is resampled pixel spacing, not proof of 20 m native terrain data. Global baseline source is approximately 30 m.
- Native source detail, tile sampling spacing, output grid spacing and visual interpolation are separate settings and must be visibly distinguished.
- Tile provider must expose source, grid spacing, no-data state and vertical datum metadata when known. Do not silently assume missing inland data is zero. Water surface may be modeled at sea level if explicitly identified; bathymetry is not an RF ground-surface requirement.
- Handle missing hierarchy tiles deliberately; do not fetch entire planet to RAM. Cache encoded tiles and keep decoded Float32 numeric tiles in a bounded LRU. Consider IndexedDB and optional user-selected PMTiles archives; support HTTP Range reads.
- Preserve correct channel decoding, seams and interpolation; use geodesic distances or a suitable local metric projection for area calculations. Evaluate Earth curvature consistently with the selected model.
- Browser online provider should fetch and cache only needed tiles; use PMTiles region extraction for deliberate bulk acquisition. Follow provider licenses/attribution and usage guidance.
- Distinguish surface elevation (DSM) and bare-earth terrain (DTM). Do not add full canopy/building heights to a DSM as if it were a DTM. Surface/ground source choice must be explicit. Avoid relying on blended rendered terrain for operational altitude clearance.

See [data access](https://mapterhorn.com/data-access/), [FAQ and license guidance](https://mapterhorn.com/faq/), and [Copernicus DEM](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM).

## 5. Stations and radio configuration

A project holds one or more stations, one or more radios per station, active links, candidate settings and simulation settings. Use versioned JSON (schema and migration tested). A station includes stable ID, label, latitude/longitude in WGS84 degrees, height reference, antenna phase-centre offset, attitude (yaw/pitch/roll or quaternion). A radio includes TX frequency, RX frequency, TX power in dBm, RX sensitivity in dBm, TX/RX cable losses, antenna pattern ID and antenna mounting rotation. Optional bandwidth/noise figure/noise estimates enable SNR but the UI must not invent an SNR without inputs.

Height reference: explicit AGL or absolute altitude with datum; convert to a common vertical reference before calculating the link. A rover may follow sampled terrain; a drone may use altitude or local AGL. Ground elevation and antenna height are separate. Avoid mixing GNSS ellipsoidal height and orthometric DEM height.

Both stations are editable; neither is permanently a transmitter or receiver. For future MAVLink/MSP or other telemetry, use read-only state adapters, timestamps, coordinate/altitude conventions and stale-data detection. No control commands in initial scope.

## 6. Antenna patterns

Use full spherical directional gain G(f, theta, phi), preferably absolute realized gain in dBi. Frequency samples and angular grid, coordinate convention, boresight orientation, gain definition (realized vs directivity), polarization and units must be declared. If only normalized shape is supplied, require a separate peak gain; never add peak gain to absolute gain again. Support ideal isotropic, dipole and simple directional presets first; add an explicit Radiators/openEMS exchange schema and optional CSV/JSON import. SPLAT .az/.el and MSI cuts are approximate import formats, not exact spherical patterns. Defer vector polarization/multipath support until its basis is documented and validated.

Transform each link direction from world coordinates into each antenna's local coordinates using station attitude and mounting rotation; sample TX and RX gains independently for each frequency and direction. Interpolate in a physically specified manner and handle wrapping, poles, nulls and out-of-band cases. For blocked paths, use representative directions with a documented approximation (or model-provided horizon/departure directions); full multipath/complex polarization is outside MVP. Fixed and tracking antenna assumptions should be explicit for map candidates.

## 7. Link-budget engine

For A→B, all power/loss/gain terms in dB units:
```text
Pr_B = Pt_A + G_A(departure,f) + G_B(arrival,f)
       - L_path - L_tx,A - L_rx,B - L_other
Margin_B = Pr_B - sensitivity_B
```
Calculate B→A with corresponding frequency, gains, powers, cable losses and threshold. Use shared reciprocal propagation losses only when frequency, geometry and channel assumptions are the same. With different frequencies or configurations, independently compute losses. Count each loss term once, including mismatch/polarization only if not already in another term. Show nominal received power and uncertainty/fading assumptions separately. For both directions, report link metrics, loss breakdown, distance, first Fresnel clearance, LOS/obstruction state and model validity warnings.

Model choices (validate against reference implementations before release):
- Free-space path loss (analytical baseline); do not label blocked free-space estimates as measured performance.
- Terrain profile with Earth-curvature and ITU-R P.526 diffraction as a separate appropriate model/approximation; avoid double counting diffraction when using ITM.
- NTIA Longley–Rice ITM point-to-point for appropriate terrestrial links; document validity and warn outside it, especially short paths (NTIA overview describes distances above 1 km). Use official C++ source compiled to WASM as reference; compare CPU and GPU against it before GPU rollout. Implemented as a JavaScript port for link analysis instead of WASM, since the app has no build step. It is tested against results of the official C++ code.
- Optional two-ray ground reflection for suitable scenarios, with explicit ground electrical parameters; not a universal low-height model.
- Investigate ITU-R P.528 for aeronautical propagation and applicable low-altitude terrain-obstructed limitations. Do not treat terrestrial ITM as a guaranteed air-ground model. Defer model until independently validated.

## 8. Coverage maps

Coverage origin selectable per station. Candidate grid uses physical spacing (default ~30 m; 20 m optional distinct output samples, not additional native terrain information), candidate AGL and radio settings. Render path loss, A→candidate receive power/margin, candidate→A receive power/margin, and min(margin_up, margin_down), displaying no-data and out-of-model cells distinctly. Multiple station comparison uses the same candidate assumptions and comparable metrics. Support range/extent budgets, cancellation, progress and memory estimates; do not paint missing cells as valid.

Compute coarse preview during drag and refine when stable. Cache terrain path metrics apart from antenna/radio settings where physically separable. Changes to geometry, frequency/model or terrain source invalidate the relevant path results. Antenna rotation and TX power can be fast updates for the same representative paths. Route scoring: worst bidirectional margin, fraction of route above threshold, gaps; compare multiple candidates with identical assumptions. Keep link calculations fast even while coverage jobs run. Optional WebGPU target for large area jobs using a verified independent implementation, not proprietary shaders.

## 9. Interface

Responsive map-first workspace, original visual design:
- 2D/3D MapLibre map, movable radio markers, selectable coverage origin, direction/orientation controls, station list and map layers.
- Link inspector: live RX power at both ends, independent thresholds, margins, frequency, distance and model.
- Terrain/Fresnel profile panel; elevation/height editing and clear terrain/sampling/validity metadata.
- Candidate site comparison table with bidirectional margins.
- Time series on waypoint playback or live telemetry, measured vs predicted clearly labeled.
- Controls for terrain source, output spacing, preview/refine, CPU/GPU backend, cache settings, cancellation/progress, color scale, exports.
- No need to generate a full coverage map for individual link updates.

## 10. Milestones and acceptance tests

M0 — repository and design only; agree on license and interfaces.

M1 — runnable browser MVP: map, station editing, terrain provider, tile cache, numeric sampler, AGL/absolute height, path profile and free-space bidirectional link budget.
Acceptance: known RGB test vectors; tile boundary/negative elevation/no-data tests; height datum warnings; analytic FSPL test at 915 MHz/5 km (~105.66 dB); asymmetric TX powers yield distinct RX powers; same-frequency endpoint reversal preserves reciprocal modeled path loss.

M2 — terrain diffraction / reference ITM CPU/WASM, model selection, validated profile/Fresnel math and loss reporting.
Acceptance: flat path and known obstruction profiles; no duplicate loss counting; reference ITM fixtures and range warnings; cancellation; short paths and terrain-data errors handled without misleading outputs.

M3 — spherical patterns and attitude, Radiators exchange, real-time movement.
Acceptance: isotropic orientation invariant; directional pattern rotation/roll/null, absolute and relative gain tests; correct A/B angles and frequency behavior, azimuth seam/pole tests. Measure a 10–20 Hz link-update target on reference hardware (goal, not guarantee); keep map responsive.

M4 — reversible coverage, candidate selection, CPU batches, progressive preview/refinement, optional WebGPU.
Acceptance: each coverage mode agrees with independently computed point-to-point samples; symmetry/asymmetry cases; model-specific CPU/GPU parity tolerances with fixtures, memory limits and CPU fallback; cancelled/stale results cannot replace current inputs; no-data legend.

M5 — offline PMTiles/region extraction, exports/imports, route optimization and optional telemetry adapters.
Acceptance: cached/offline results reproduce online data at identical settings; disconnected/missing tiles visible; route score matches point samples; telemetry replay determinism; stale/faulted telemetry clearly flagged; no control output.

## 11. Risks and constraints

- Native terrain resolution and elevation errors miss small ridges/objects, especially near terminals. Add clutter or improved datasets only with clear source semantics.
- Models predict statistical engineering losses rather than exact instant RSSI; validate against field measurements. No assurance of safe flight or reliable command/control.
- High-resolution coverage increases compute and memory roughly with area divided by grid spacing squared. Limit ranges and budget memory on phones. Benchmark before promises about GPU performance.
- Copernicus data and Mapterhorn source licenses require attribution; review dependencies and choose a project license before making open-source claims.
- Do not copy proprietary software UI, WebGPU shaders, binaries or code. Implement independent architecture using lawful open-source components.
- Keep telemetry/project data local by default; explicitly opt in to any future upload/export. Do not commit terrain archives, raw telemetry, credentials or API keys.
