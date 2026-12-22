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

The initial static application includes a MapLibre map with OpenFreeMap basemaps, Mapterhorn relief, optional 3D terrain and elevation contours from global z12 DEM tiles. Draggable stations, AGL heights, isotropic EIRP and receiver sensitivity (0 dBi receive gain), bidirectional free-space or single-knife-edge estimates, Fresnel profiles and worker-based coverage grids are available. The maximum display zoom is 19; the global DEM used by the preview is capped at zoom 12, and its contours are derived from the existing elevation samples (not higher-resolution measurements). Contours appear at map zoom 11 and higher. Select **Mapterhorn (10 m)** in the map menu for Mapterhorn's global Sentinel-2 true-color imagery (10 m nominal source resolution, 512 px tiles, capped at z13 globally). The map can overzoom to z19 without adding image detail. Hillshade, contours, 3D terrain, radio links and coverage remain independent overlays; satellite imagery is never used as elevation input. The public tile endpoint does not require an API key; imagery usage remains subject to [source licenses and attribution](https://mapterhorn.com/attribution/). Click a calculated coverage cell to move the opposite station.

**Esri Satellite HD** is an optional, authenticated imagery basemap (actual source detail varies by area). Choose it from the map menu and enter an [ArcGIS Location Platform API key](https://developers.arcgis.com/maplibre-gl-js/access-tokens/create-an-api-key/) scoped to Basemaps and your site origin. Radiation Map does not persist or commit the key; the browser passes it to Esri's authenticated imagery service. The account holder is responsible for usage limits and any [charges](https://developers.arcgis.com/pricing/). The map uses the service-provided style and credits its imagery providers. No changes to DEM sampling or RF models. If the request fails, the previous basemap remains selected.

For local development, run `python -m http.server 8000` in the repository root and open http://localhost:8000/. Run `node --test tests/*.test.mjs` with Node.js 20 or newer. GitHub Pages publishes from main / root; the app has no build step.

This is an initial model preview. Longley–Rice/ITU-R model integration, true measured/simulated spherical pattern import, GPU acceleration, offline PMTiles and live telemetry are still planned. The current link geometry uses a local-path approximation, with 1 m–120 km link limits and batched area grids. Input frequency represents each radio's TX carrier, with the other radio assumed tuned appropriately. Missing terrain is shown as unavailable. The roadmap, architecture and validation requirements are in [DESIGN.md](DESIGN.md).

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
