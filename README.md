# Radiation Map

**Interactive geographic RF propagation simulator for moving radios and ground-station planning.**

Radiation Map is a planned browser-based companion to [Radiators](https://github.com/winject-wireless/radiators). It will predict received signal power at both ends of a radio link, visualize coverage over actual terrain, and compare candidate ground-station positions as a rover or drone moves.

## Scope

- Interactive, movable ground, rover and airborne stations with independently configurable radios, antenna heights and orientation.
- Bidirectional point-to-point link budgets: received power, link margin, losses and Fresnel clearance.
- Ground-centric and vehicle-centric coverage: uplink, downlink and minimum bidirectional link margin.
- Native 30 m global terrain where available, with independently configurable output resolution, optional higher-resolution tiles and offline operation.
- Full spherical antenna gain patterns with frequency and orientation, including future integration with Radiators/openEMS.
- Waypoint playback, ground-station candidate comparison and eventual live telemetry.
- CPU/WebAssembly for interactive links; optional WebGPU acceleration for area coverage.

## Project status

Design stage. No simulation engine or web application is implemented yet. The roadmap, architecture and validation requirements are in [DESIGN.md](DESIGN.md).

## Planned stack

TypeScript, MapLibre GL JS, Mapterhorn terrain tiles (Terrarium WebP), PMTiles, NTIA Longley–Rice ITM (C++/WASM), and optional WebGPU/WGSL. Initial calculations will include free-space path loss and terrain diffraction before more complex models are validated.

## References

- [Mapterhorn terrain data](https://mapterhorn.com/data-access/)
- [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/)
- [PMTiles](https://docs.protomaps.com/pmtiles/)
- [NTIA ITM](https://github.com/NTIA/itm)
- [ITU-R propagation recommendations](https://www.itu.int/rec/R-REC-P/en)
- [Radiators](https://github.com/winject-wireless/radiators)

## License

Project license has not yet been selected. Public repository visibility is not itself an open-source license. Third-party software and data remain subject to their respective terms and attribution requirements.

## Limitations

Results are engineering estimates rather than measurements. Coarse terrain grids omit narrow obstacles, clutter and local multipath. Predictions must be independently validated before being relied on for operational or safety-critical communications.
