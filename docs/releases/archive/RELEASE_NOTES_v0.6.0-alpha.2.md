v0.6.0-alpha.2 is a stabilization release with no visible change from alpha.1.

This is a pre-release for evaluation — interfaces and internals may still change before v0.6.0, so pin the exact commit if you depend on current behaviour.

OpenLiDARViewer remains browser-native and local-first: local files stay on the user's device, and no account is required.

## Testing

Before this release, 161 of the 166 end-to-end specs ran under `continue-on-error`; only the smoke and mobile specs, about twelve tests, could block a build. Now 165 specs block. Only the real-WebGPU equivalence probe stays advisory, because it falls back when no WebGPU adapter is available.

## Fixes

* A zero or NaN cell size could make the Horn slope and aspect routine produce an infinite slope, which flowed into confidence grades, hold-out RMSE bands and terrain ruggedness. The degenerate-input guard now refuses it.

## Known limitations

* The authoritative project frame remains a tested foundation, not an active system, so cross-layer comparison, measurement and clipping stay experimental.
* Some budget-boundary "regions pulsing" may remain while a COPC streams; the anti-thrash option is unit-tested but off by default.
* The viewer does not reproject between coordinate systems — equal-CRS scans display together, mixed-CRS scans display in their own frames.
* Scientific evidence tops out at internal self-consistency (E3): synthetic known-truth checks, not cross-implementation or field-validated. This alpha does not claim survey-grade accuracy, standards compliance, or independent validation.

## Compatibility and scope

Runs in a modern Chromium-based browser (Chrome / Edge) with WebGPU; Firefox and Safari fall back to WebGL 2. Imports LAS, LAZ, E57, PLY, OBJ, GLB/GLTF, XYZ, PCD, PTX, PTS, and streams COPC and EPT. Everything from v0.6.0-alpha.1 remains available and behaves the same way; the changes here are internal.

## Deploy

Static files. Host on GitHub Pages, Netlify, a static CDN, or any conventional web host.

## Citing this release

Cite OpenLiDARViewer with the metadata in `CITATION.cff`:

* Version: 0.6.0-alpha.2
* Release date: 2026-07-21
* License: MIT

Live demo: [https://lidar.aurtech.mx/](https://lidar.aurtech.mx/)
GitHub: [https://github.com/Aurtechmx/openlidarviewer](https://github.com/Aurtechmx/openlidarviewer)

Open Source • Open Data • Open Exploration
