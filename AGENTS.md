# Development instructions

Read [DESIGN.md](DESIGN.md) and [README.md](README.md) before starting work. This repository contains an initial static preview; continue the MVP in milestone order unless the maintainer explicitly changes the scope.

- Preserve the core bidirectional model: both stations can transmit and receive, both positions can move, and either station can be the coverage origin.
- Prefer a browser-first TypeScript implementation with worker-based CPU reference calculations. A CPU/WASM fallback is required even if WebGPU is added.
- Keep terrain sampling, coordinate/height conversions, antenna pattern evaluation, propagation models and radio budgets in testable modules independent of UI.
- Units must be explicit; use dBm for received/transmitted absolute power, dBi for absolute gain, dB for losses, Hz for engine frequency, degrees/metres for external geospatial inputs, and declared coordinate/vertical-datum conventions.
- Preserve raw model numerics independent from heatmap interpolation. Clearly distinguish native terrain resolution, terrain tile pixel spacing, output grid spacing, no-data and model validity.
- Preserve original, responsive design. Do not clone a proprietary interface or reuse proprietary engine code/shaders.
- Validate analytical cases and reference fixtures before claiming a model or backend is accurate. Do not introduce a GPU-only algorithm without parity tests and CPU fallback.
- Keep the UI responsive during computation; support cancellation and guard against stale results. Start with small test regions; do not download the global archive as a build dependency.
- Honor terrain and dependency licenses, include attribution, and ask the maintainer before selecting a project license.
- Never commit secrets, user telemetry, massive terrain archives, downloaded individual tile caches or generated build artifacts. Telemetry integrations should be read-only and local by default.
- Document implementation deviations, known limitations, commands and test results. A predicted coverage result is not a safety assurance.
