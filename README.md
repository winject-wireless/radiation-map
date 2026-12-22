# Radiation Map

**Interactive geographic RF propagation simulator for moving radios and ground-station planning.**

Radiation Map is a browser-based companion to [Radiators](https://github.com/winject-wireless/radiators). It will predict received signal power at both ends of a radio link, visualize coverage over actual terrain, and compare candidate ground-station positions as a rover or drone moves.

## Scope

- Interactive, movable ground, rover and airborne stations with independently configurable radios, antenna heights and orientation.
- Bidirectional point-to-point link budgets: received power, link margin, losses and Fresnel clearance.
- Ground-centric and vehicle-centric coverage: uplink, downlink and minimum bidirectional link margin.
- Native 30 m global terrain where available, with independently configurable output resolution, optional higher-resolution tiles and offline operation.
- Full spherical antenna gain patterns with frequency and orientation, including future integration with Radiators/openEMS.
- Waypoint playback, ground-station candidate comparison and eventual live telemetry.
- CPU/WebAssembly for interactive links; optional WebGPU acceleration for area coverage.

## Project status

**[Open Radiation Map](https://winject-wireless.github.io/radiation-map/)** · preview release.

The initial static application includes a MapLibre map with OpenFreeMap basemaps, Mapterhorn relief, optional 3D terrain and elevation contours from global z12 DEM tiles. Draggable stations, AGL or AMSL heights, peak EIRP and receiver sensitivity (0 dBi receive gain), bidirectional free-space or single-knife-edge estimates, Fresnel profiles and worker-based coverage grids are available. The maximum display zoom is 19; the global DEM used by the preview is capped at zoom 12, and its contours are derived from the existing elevation samples (not higher-resolution measurements). Contours appear at map zoom 11 and higher. Select **Mapterhorn (10 m)** in the map menu for Mapterhorn's global Sentinel-2 true-color imagery (10 m nominal source resolution, 512 px tiles, capped at z13 globally). The map can overzoom to z19 without adding image detail. Hillshade, contours, 3D terrain, radio links and coverage remain independent overlays; satellite imagery is never used as elevation input. The public tile endpoint does not require an API key; imagery usage remains subject to [source licenses and attribution](https://mapterhorn.com/attribution/). Use the pin or drag a station to move it.

**Esri Satellite HD** is an optional, authenticated imagery basemap (actual source detail varies by area). Choose it from the map menu and enter an [ArcGIS Location Platform API key](https://developers.arcgis.com/maplibre-gl-js/access-tokens/create-an-api-key/) scoped to Basemaps and your site origin. Radiation Map does not persist or commit the key; the browser passes it to Esri's authenticated imagery service. The account holder is responsible for usage limits and any [charges](https://developers.arcgis.com/pricing/). The map uses the service-provided style and credits its imagery providers. No changes to DEM sampling or RF models. If the request fails, the previous basemap remains selected.

For local development, run `python -m http.server 8000` in the repository root and open http://localhost:8000/. Run `node --test tests/*.test.mjs` with Node.js 20 or newer. GitHub Pages publishes from main / root; the app has no build step.

This is an initial model preview. Longley–Rice/ITU-R model integration, true measured/simulated spherical pattern import, offline PMTiles and live telemetry are still planned. The current link geometry uses a local-path approximation, with 1 m–120 km link limits and batched area grids. Frequency is shared across all stations. Missing terrain is shown as unavailable. The roadmap, architecture and validation requirements are in [DESIGN.md](DESIGN.md).

## Planned stack

TypeScript, MapLibre GL JS, Mapterhorn terrain tiles (Terrarium WebP), PMTiles, NTIA Longley–Rice ITM (C++/WASM), and WebGPU/WGSL terrain reduction with CPU fallback. Initial calculations will include free-space path loss and terrain diffraction before more complex models are validated.

## References

- [Mapterhorn terrain and imagery data](https://mapterhorn.com/data-access/)
- [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/)
- [PMTiles](https://docs.protomaps.com/pmtiles/)
- [NTIA ITM](https://github.com/NTIA/itm)
- [ITU-R propagation recommendations](https://www.itu.int/rec/R-REC-P/en)
- [Radiators](https://github.com/winject-wireless/radiators)

## License

Project license has not yet been selected. Public repository visibility is not itself an open-source license. Third-party software and data remain subject to their respective terms and attribution requirements.

## Limitations

Results are engineering estimates rather than measurements. Coarse terrain grids omit narrow obstacles, clutter and local multipath. Predictions must be independently validated before being relied on for operational or safety-critical communications.

## Control points and coverage

Drag A or B, or press its location pin and click once to place it. Escape or Cancel exits placement. Ordinary clicks leave both coordinates unchanged. Choose either origin and calculate once to enable automatic refresh on origin release, placement or settings changes. Clear or Cancel stops automatic updates. Moving only the other point updates the link while preserving the coverage grid.

Coverage runs in a cancellable module worker. Terrain mode uses WebGPU when available for the worst-obstruction calculation, with CPU terrain sampling, directional gains and bidirectional budgets. Free-space mode uses the CPU. Device or shader failure falls back to CPU reduction. There is no cell-count rejection or automatic spacing increase. The preview retains its 0.25–12 km radius range, 10–300 m grid choices, terrain cache, map bounds and browser memory limits. Finer spacing does not increase native elevation detail. Run `node --test tests/*.test.mjs` for the reference and fallback comparisons.


## Stations and surface obstacles

- Add a station and click to place it. Choose any pair under Link analysis. AGL adds height to each local DEM sample. AMSL interprets the entered number as an absolute elevation in the DEM datum. Switching reference keeps the numeric value. Below-ground endpoints are unavailable.
- The coverage origin is fixed while the candidate radio is simulated at each grid point. While coverage is shown, every other marker reads the RSSI it receives from the origin, and the origin reads the RSSI from the selected candidate. These are exact point links with each station’s own settings, so they can differ from the grid color under a marker. No data means closer than 1 m, beyond 120 km, below terrain or missing elevation. Stations after A and B can be removed under their radio settings. Cancelling the first placement of a new station also removes it.
- Beamwidth 0 is omnidirectional. A positive value is full half-power beamwidth in degrees. Azimuth runs clockwise from north and positive elevation points up. The approximate reciprocal attenuation is 12 times the squared off-axis angle divided by squared beamwidth, capped at 30 dB per antenna. Peak receive gain is 0 dBi.
- Under Propagation, load OpenStreetMap building ways for the current origin and radius via Overpass. This sends the bounding box to a public service. Reload the area manually when moving outside it. The link and coverage status warn when loaded buildings or canopy do not reach the whole path or area. Height uses metres, then levels × 3 m, then a 6 m estimate. Multipolygon relations and roof shape are omitted. Data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
- Import a Meta/WRI canopy-height GeoTIFF locally. Use north-up EPSG:4326 or EPSG:3857, first band in metres. For files over 64 million pixels the app reads up to 8000 × 8000 pixels around the current map center. The GeoTIFF reader loads from jsDelivr. Missing canopy and areas outside the loaded window add zero height.
- The profile and terrain diffraction model add the taller sampled roof or canopy to the DEM, which may already contain some surface features. Sampling targets 5 m with either layer active, subject to 4096 intervals on the link plot. Narrow objects can be missed. Free space ignores obstruction losses. Tree penetration and reflections are unmodeled.
- Reloading resets the workspace, including imported data, on both ordinary and hard refresh. The default link recomputes. The app does not clear browser caches or other sites’ storage.

## Height layers and imagery

Open **Height layers** on the map to display Mapterhorn elevation and imported canopy height together or separately. Each layer has its own opacity and metre scale. Move the pointer or tap with the panel open to inspect values. Elevation uses the visible Terrarium tile up to z12. At wider views the map may show coarser samples than the RF engine. Transparent canopy pixels indicate zero or missing height. Visibility changes affect only the map. Use **Clear obstacles** to remove the imported data from the RF calculation.

To get canopy data, center the map on the area of interest, use **Download Meta tile at map center** and import the downloaded TIFF. [Meta/WRI canopy data](https://datasets.wri.org/datasets/meta-tree-canopy-height) uses a zoom-9 quadkey in the v1 AWS archive. A single tile can be hundreds of megabytes. Availability varies. One local window is active at a time. Reimport after panning to read another window.

**Esri World Imagery** uses the public raster endpoint without credentials. Availability, detail and usage rights depend on [Esri and its providers](https://goto.arcgisonline.com/maps/World_Imagery). The separate **Esri HD · API key** option remains available.

Verification included the Node tests, a Chromium smoke test with synthetic DEM and canopy tiles, basemap switching and reloads, and an import of a full-size Meta tile (132330020, 218 MB, 65536 × 65536 pixels) in Chromium.
