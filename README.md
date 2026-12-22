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

The initial static application includes a MapLibre map with OpenFreeMap basemaps, Mapterhorn relief, optional 3D terrain and elevation contours from global z12 DEM tiles. Draggable stations, AGL or AMSL heights, TX power, antenna gain, LNA gain and receiver sensitivity, bidirectional free-space or single-knife-edge estimates, Fresnel profiles and worker-based coverage grids are available. The maximum display zoom is 19; the global DEM used by the preview is capped at zoom 12, and its contours are derived from the existing elevation samples (not higher-resolution measurements). Contours appear at map zoom 11 and higher. Select **Mapterhorn (10 m)** in the map menu for Mapterhorn's global Sentinel-2 true-color imagery (10 m nominal source resolution, 512 px tiles, capped at z13 globally). The map can overzoom to z19 without adding image detail. Hillshade, contours, 3D terrain, radio links and coverage remain independent overlays; satellite imagery is never used as elevation input. The public tile endpoint does not require an API key; imagery usage remains subject to [source licenses and attribution](https://mapterhorn.com/attribution/). Use the pin or drag a station to move it.

**Esri Satellite HD** is an optional, authenticated imagery basemap (actual source detail varies by area). Choose it from the map menu and enter an [ArcGIS Location Platform API key](https://developers.arcgis.com/maplibre-gl-js/access-tokens/create-an-api-key/) scoped to Basemaps and your site origin. Radiation Map does not persist or commit the key; the browser passes it to Esri's authenticated imagery service. The account holder is responsible for usage limits and any [charges](https://developers.arcgis.com/pricing/). The map uses the service-provided style and credits its imagery providers. No changes to DEM sampling or RF models. If the request fails, the previous basemap remains selected.

For local development, run `python -m http.server 8000` in the repository root and open http://localhost:8000/. Run `node --test tests/*.test.mjs` with Node.js 20 or newer. GitHub Pages publishes from main / root; the app has no build step.

This is an initial model preview. Longley–Rice/ITU-R model integration, true measured/simulated spherical pattern import, offline PMTiles and live telemetry are still planned. The current link geometry uses a local-path approximation, with links from 1 m and batched area grids. Frequency is shared across all stations. Missing terrain is shown as unavailable. The roadmap, architecture and validation requirements are in [DESIGN.md](DESIGN.md).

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

Drag A or B, or press its location pin and click once to place it. Escape or Cancel exits placement. Ordinary clicks leave both coordinates unchanged. Choose either origin and calculate once to enable automatic refresh when the origin or candidate is released or settings change. Clear removes the coverage. Cancel keeps the finished part. Both stop automatic updates.

Coverage is calculated where it matters for the link:

- The finest grid fills an ellipse with the origin and the candidate in its foci. Radius is its semi-minor axis. The coarsest grid fills a circle around the center of the ellipse, 1.2 times as wide as its long axis. Zones between them grow in equal ratios. Candidate and origin at the same place give circles. A single level fills only the ellipse. Each level calculates only the part that no finer level covers, so the area around the link stays empty until its own level is reached.
- Set the finest grid, the coarsest grid and the number of levels. The cell sizes between the limits are chosen in equal ratios, rounded to whole multiples of the finest grid so that cells line up. The sizes used are shown below the fields. Levels that would get the same size are merged.
- Results are kept while only the candidate moves, unless the beam of the origin follows it. This adds the new area and calculates only cells that are new or get a finer grid. A result is never replaced by a coarser one.
- Moving the origin, or changing the radius, the finest or coarsest grid, the levels, heights, power, gains, beams, frequency, the propagation settings or the obstacle layers, or moving a station that the beam of the origin follows, removes the earlier results and starts again. After Cancel they are removed too, but nothing is calculated until the next run.
- The Coverage quality display shows the grid behind each cell: 100 % is the finest, 50 % has cells twice as wide. Changing the display does not calculate anything.

Coverage runs in a cancellable module worker. Terrain mode uses WebGPU when available for the worst-obstruction calculation, with CPU terrain sampling, directional gains and bidirectional budgets. Free-space mode uses the CPU. Device or shader failure falls back to CPU reduction. So does a GPU whose losses differ from the CPU in a sample taken at the start of each quality level. A run is refused above about 6 million cells, or when its area is wider than about 2400 km (less far from the equator). The distance between origin and candidate has no fixed limit. The radius starts at 0.001 km (1 m) and has no fixed upper limit. The finest grid is 1–1000 m. The drawing has at most 4096 pixels per side, so a 1 m grid is drawn in full while the outer circle is up to about 4 km across, and coarser above that. Long links and large radii can exceed the tile limits of one run: 128 tiles of elevation, 128 of buildings and 64 of canopy. Near the equator and with several levels that is a radius of about 45 km for elevation, 15 km for canopy and 12 km for buildings around a single place, and less at higher latitudes. Tiles near the link are then loaded first, cells without elevation stay empty, and missing buildings or canopy are reported. At several hundred km the elevation at the origin itself can be left out, and the run stops with “Elevation unavailable at origin”. Finer spacing does not increase native elevation detail. Run `node --test tests/*.test.mjs` for the reference and fallback comparisons.


## Stations and surface obstacles

- Add a station and click to place it. **Duplicate** under the radio settings of a station adds one with the same height, antenna and radio settings, to be placed the same way. Choose any pair under Link analysis. AGL adds height to each local DEM sample. AMSL interprets the entered number as an absolute elevation in the DEM datum. Switching reference keeps the numeric value. Below-ground endpoints are unavailable.
- Every marker shows the RSSI received at that station directly from the origin. This is an exact point link with each station’s own settings. It does not use the coverage grid or the candidate, is shown without calculating coverage, and can differ from the grid color under a marker. “…” means buildings or canopy are still loading and “⚠” means some are unavailable. No data means closer than 1 m, below terrain or missing elevation. Links have no fixed length limit, but one link loads at most 128 elevation tiles, about 1050 to 1250 km near the equator depending on direction and less at higher latitudes. Its path is straight in latitude and longitude, not a great circle: at 50° latitude an east-west path is up to 0.3 km off over 120 km and 6 km off over 500 km.
- The coverage origin is fixed while the candidate radio is simulated at each grid point. Candidate settings affect only the grid, its location only the area. An origin that follows a station stays aimed at the place of that station while the grid is calculated, so the coverage shows its beam in that direction.
- Stations after A and B can be removed under their radio settings. Cancelling the first placement of a new or duplicated station also removes it.
- Link analysis shows the azimuth and elevation to aim each antenna at the other one. Azimuth is clockwise from true north, not magnetic north. Elevation follows the direct line and includes Earth curvature with the k-factor. The beam model uses the same angles.
- Each station has an isotropic or a directional antenna. Isotropic is the default: the full gain, and so the full EIRP, in every direction. Only the gain is entered, 0 dBi for a true isotropic radiator. Real antennas get gain by giving up directions, so high gains are optimistic there. Directional adds horizontal and vertical beamwidth, azimuth, elevation and, for the origin, following another station. These values are kept while the type is isotropic. Inputs saved before the type existed are directional if they had a beamwidth.
- The directional antenna of the origin can follow any other station, with azimuth and elevation or with azimuth only. Other stations use their entered angles, and keep their own choice for when they become the origin. The aimed angles are shown in the azimuth and elevation fields, which are read-only then. With azimuth only, the entered elevation stays in use. The entered angles return when following is turned off. The followed station does not need to be part of the analyzed link. Following is ideal, without mount limits or delay. Removing the followed station turns it off.
- The horizontal and vertical beamwidths are full half-power widths in degrees. 0 has no roll-off in that plane, so 0 in both is the same as isotropic and 0 horizontal with 10 vertical is a flat ring. Azimuth runs clockwise from north and positive elevation points up. The whole pattern tilts with the antenna, a ring too: tilted down in front it points up behind. The approximate reciprocal attenuation is 12 × ((h / horizontal width)² + (v / vertical width)²) dB, capped at 30 dB per antenna, where v is the vertical angle off the peak in the frame of the antenna and h the horizontal one times cos v, so that h fades out straight above and below. The gain of a directional antenna is the peak value, the beamwidths do not change it.
- Each station has one antenna for TX and RX, with one gain, beam and direction. EIRP = TX power + antenna gain of the sender. RSSI = EIRP − path, diffraction and beam losses + antenna gain and LNA gain of the receiver. Different TX and RX antennas at one station are not modeled.
- RSSI is the level at the receiver input, behind the LNA, and the RX threshold applies there too. The LNA therefore raises the margin by its full gain. A real LNA improves sensitivity only as far as its noise figure allows, which is not modeled. If the threshold already includes the LNA, for example from a radio module with a built-in one, leave the LNA gain at 0. Cable losses are not separate, subtract them from the gains.
- OpenStreetMap buildings and Meta tree canopy load automatically around the current links and, when coverage runs, its area. Turn either off under Propagation → Buildings & vegetation. The link is calculated at once with terrain and again when the tiles arrive. The status warns when some are missing. Failed tiles are retried on the next change after one minute.
- Buildings come from [OpenFreeMap](https://openfreemap.org) zoom 14 vector tiles ([OpenMapTiles](https://openmaptiles.org/schema/#building) schema). Height is the tagged height, levels × 3.66 m, or 5 m when unknown, which is most buildings in many areas. Roof shape and raised parts are not modeled. Data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
- Canopy is [Meta/WRI CHMv2](https://registry.opendata.aws/dataforgood-fb-forestsv2/) (CC BY 4.0), the 95th percentile height in 9.55 m cells. The public bucket does not allow browser access, so the tiles are read through a TiTiler server at `https://therooftoppri.nz/meta-vegetation-titiler/` that only serves these files (`deploy/meta-vegetation-titiler`, with its nginx and systemd setup). Set `TITILER` in `src/obstacles.mjs` to `https://titiler.xyz/cog/tiles/WebMercatorQuad/` to use the public server, which has no availability guarantee.
- For more detail, import a Meta/WRI canopy-height GeoTIFF locally. It replaces the automatic canopy inside its window. Use north-up EPSG:4326 or EPSG:3857, first band in metres. For files over 64 million pixels the app reads up to 8000 × 8000 pixels around the current map center. The GeoTIFF reader loads from jsDelivr.
- Move the cursor over the terrain profile, or drag on a touch screen, to see the distance, ground elevation and clearance there and the same place on the map. Clearance is from the line of sight to the ground, roof or canopy, with Earth curvature; negative means blocked.
- The profile and terrain diffraction model add the taller sampled roof or canopy to the DEM. Where the DEM is a surface model it already contains part of that height, see the next point. Turn the layers off to compare. Sampling targets 5 m with either layer active, subject to 4096 intervals on the link plot. Narrow objects can be missed. Free space ignores obstruction losses. Reflections are unmodeled.
- Terrain mode adds the delta-Bullington loss of [ITU-R P.526](https://www.itu.int/rec/R-REC-P.526/en) to free space. It covers several obstacles, and low antennas over curved ground of average land. It assumes vertical polarization and the ground of the whole path as land, also over water. Trees are partly transparent: the loss through them follows the Weissberger model for trees in leaf, by the metres of canopy the signal passes, and the power over and through them is added. So trees cost between nothing and as much as a solid obstacle. The model was made for 230 MHz to 95 GHz and up to 400 m of trees. Species, season, wet leaves and gaps inside a 10 m canopy cell are not known. The link shows this part as “trees”, with the metres.
- Mapterhorn uses Copernicus GLO-30, a surface model, where it has no national terrain model, for example in the Philippines. With Meta tree canopy on, the ground there is lowered by 40% of the mean canopy height around each elevation pixel, but land is not lowered below sea level. Mapterhorn’s [coverage tiles](https://mapterhorn.com/coverage/) tell where this applies. Heights above ground start from the lowered ground, so the profile can show a lower ground than the elevation layer on the map, which stays unchanged. The 40% is an estimate: GLO-30 contained 0.3 to 0.8 of the canopy height in samples with a bare-ground model (Taiwan, Puerto Rico, Switzerland, Japan, Florida) and 0.2 to 0.6 over Philippine mangroves. Expect errors of several metres under trees. Buildings in GLO-30 are not corrected.
- Stations, settings and the map position are kept in this browser and restored on reload. Coverage results, an imported GeoTIFF and the ArcGIS key are not kept. A reload continues with the inputs of that tab, a new tab with those used last. **Reset all inputs** returns to the defaults. The saved inputs, including station positions, stay on this device.

## Height layers and imagery

Open **Height layers** on the map to display Mapterhorn elevation and canopy height together or separately. Each layer has its own opacity and metre scale. Move the pointer or tap with the panel open to inspect values. Elevation uses the visible Terrarium tile up to z12. At wider views the map may show coarser samples than the RF engine. Transparent canopy pixels indicate zero or missing height. Visibility changes affect only the map. Use **Buildings & vegetation** to include or exclude data in the RF calculation. Canopy is drawn from map zoom 8.

To import 1 m canopy data, center the map on the area of interest, use **Download Meta tile at map center** and import the downloaded TIFF. [Meta/WRI canopy data](https://datasets.wri.org/datasets/meta-tree-canopy-height) uses a zoom-9 quadkey in the v1 AWS archive. A single tile can be hundreds of megabytes. Availability varies. One local window is active at a time. Reimport after panning to read another window.

**Esri World Imagery** uses the public raster endpoint without credentials. Availability, detail and usage rights depend on [Esri and its providers](https://goto.arcgisonline.com/maps/World_Imagery). The separate **Esri HD · API key** option remains available.

Verification included the Node tests, a Chromium smoke test with synthetic DEM and canopy tiles, basemap switching and reloads, and an import of a full-size Meta tile (132330020, 218 MB, 65536 × 65536 pixels) in Chromium.
