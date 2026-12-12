# OpenLiDARViewer

<p align="center"><img src="docs/assets/olv-hero.png" alt="OpenLiDARViewer: local-first point-cloud exploration in the browser" width="100%"></p>

A browser-native LiDAR and point-cloud viewer for fast local inspection, 3D navigation, measurement, and terrain analysis. Local files are not uploaded.

[![CI](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/ci.yml)
[![Clean clone](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/clean-clone.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/clean-clone.yml)
[![Benchmark portability](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/benchmark-portability.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/benchmark-portability.yml)

[![Security scan](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/security.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/security.yml)
[![Coverage](https://img.shields.io/codecov/c/github/Aurtechmx/openlidarviewer?label=coverage&color=3fb950)](https://codecov.io/gh/Aurtechmx/openlidarviewer)
[![Core mutation score](https://img.shields.io/endpoint?style=flat&label=core%20mutation%20score&url=https%3A%2F%2Fbadge-api.stryker-mutator.io%2Fgithub.com%2FAurtechmx%2Fopenlidarviewer%2Fmain)](https://dashboard.stryker-mutator.io/reports/github.com/Aurtechmx/openlidarviewer/main)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Aurtechmx_openlidarviewer&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=Aurtechmx_openlidarviewer)

[![DOI](https://img.shields.io/badge/DOI-10.5281%2Fzenodo.21544619-1682D4)](https://doi.org/10.5281/zenodo.21544619)
[![fair-software.eu](https://img.shields.io/badge/fair--software.eu-%E2%97%8F%20%20%E2%97%8F%20%20%E2%97%8B%20%20%E2%97%8F%20%20%E2%97%8B-orange)](https://fair-software.eu)
[![Latest release](https://img.shields.io/github/v/release/Aurtechmx/openlidarviewer?color=2F6BFF)](https://github.com/Aurtechmx/openlidarviewer/releases/latest)
[![License](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)

## Open a file in the hosted app

The hosted app needs no install or account. Open [app.openlidarviewer.org](https://app.openlidarviewer.org/), then drag a `.las`, `.laz`, or `.copc.laz` file onto the page, or enter a remote COPC, `ept.json` or `tileset.json` URL in the Open from URL field. The cloud opens in the browser tab, and a local file is read on your device without being uploaded.

If you are new, the [User guide](docs/USER_GUIDE.md) covers opening and measuring a scan. It also covers terrain analysis, comparing two scans and sharing your work. Full documentation, the format matrix, and the scientific validation record live at the [docs site](https://openlidarviewer.org/).

## What it is

OpenLiDARViewer opens LiDAR and point-cloud datasets straight in the browser. You inspect a scan, navigate it in 3D, change how it is coloured, measure, run terrain analysis and export the results, with no desktop GIS to set up. Files are read and rendered locally, so there is no server to upload to.

It is a viewer and inspection tool; GIS editing and survey-grade processing are out of scope. Each result states the data it was computed from, and terrain and contour exports are gated on the evidence behind them.

## Features

- Inspect point-cloud datasets in the browser, with no install and no upload.
- Open drone LiDAR (LAS, LAZ) and terrestrial laser-scanner data (E57, PTX, PTS). Phone and mobile scan exports (PLY, OBJ, GLB/GLTF, XYZ, CSV) and Point Cloud Library (PCD) files open too.
- Stream large COPC and EPT datasets progressively, octree node by octree node, with bounded memory and no full-file load.
- Navigate game-style: Orbit, Walk, Fly, and Pan modes with WASD and mouse-look, plus Top / Iso / Oblique / Planar camera presets.
- Measure distance, polyline, area, height, angle, slope, cross-section profile, and volume cut/fill, with editable points and JSON session export/import.
- Run a confidence-aware DTM and contour pipeline: ground classification, gridded DTM with hold-out RMSE, surface models, and evidence-gated contour and DEM export.
- Click any point to read its coordinates, intensity, classification, GPS time and colour. The scan report summarises the dataset, and findings can be annotated and composed into multi-page PDF reports.
- Switch interface themes (Blue / Field / High contrast), drive everything from a command palette (`Cmd-K`), and work one-handed on mobile.

OpenLiDARViewer does not claim survey-grade measurement or support for every LiDAR format. See [Limitations](#limitations).

The full feature list, by area, is in [docs/FEATURES.md](docs/FEATURES.md). How the viewer works is in [docs/ARCHITECTURE_OVERVIEW.md](docs/ARCHITECTURE_OVERVIEW.md), and common questions are in [docs/FAQ.md](docs/FAQ.md).

## Screenshots

| | |
|---|---|
| ![Autzen scan coloured by elevation](docs/screenshots/viewer-elevation.jpg) | ![Flow Pulse on a Slovenian valley](docs/screenshots/flow-pulse.jpg) |
| The Autzen COPC scan streamed in the browser and coloured by elevation. | Flow Pulse traces the path water takes downhill from a picked cell, on the map and in 3D. |
| ![Profile Workbench across a wooded valley](docs/screenshots/profile-workbench.jpg) | ![Contours on a hillside](docs/screenshots/contours.jpg) |
| A 717 m profile across a wooded valley, with every return in the strip along the line. | Contours in 3D on the ground surface, with bolder index lines. |
| ![Buildings with contours and flow paths](docs/screenshots/classes-contours-flow.jpg) | ![Measuring a distance](docs/screenshots/measure-distance.jpg) |
| Buildings shown on their own, with the terrain contours and flow paths left on screen. | A ground distance measured across Autzen, with run, rise and grade. |

The Slovenia images use tile GKOT_433_100 from the GURS CLSS 2023 survey (© GURS, CC BY 4.0), streamed from the built-in catalogue. Its analyses ran on the part of the scan loaded at the time, so the app marks them as previews. More in [`docs/screenshots.md`](docs/screenshots.md).

## Formats & requirements

| | Formats |
|---|---|
| Import | `LAS`, `LAZ`, `E57`, `PLY`, `OBJ`, `GLB`, `GLTF`, `XYZ`, `CSV`, `PCD`, `PTX`, `PTS` |
| Stream | COPC (`.copc.laz`), EPT (`ept.json`), 3D Tiles PNTS (`tileset.json`), very large LAS and LAZ indexed in the browser |
| Export | `LAS` (1.2 / 1.4), `PLY`, `OBJ`, `XYZ`, `CSV`, `PNG` snapshots |

A browser with WebGL 2.0 and hardware acceleration is required; WebGPU is used where available. The format matrix is in [`docs/supported-formats.md`](docs/supported-formats.md), and system requirements and mobile support are in [docs/FEATURES.md](docs/FEATURES.md#formats--requirements).

## Getting started

```bash
git clone https://github.com/Aurtechmx/openlidarviewer.git
cd openlidarviewer
npm install
npm run dev
```

Open the local URL it prints, then drop a scan onto the page or press "Launch a sample". `npm run build` writes plain static files for any host. A walkthrough is in [`docs/usage.md`](docs/usage.md).

## Limitations

OpenLiDARViewer is a viewer. It does not replace a GIS or a survey-grade processing tool. Measurement is for visual inspection, and analysis uses each scan in its own frame without reprojection. Large files are limited by browser memory and the GPU.

The documented limits of this release are in [KNOWN_LIMITATIONS_v0.7.2-alpha.1.md](docs/releases/KNOWN_LIMITATIONS_v0.7.2-alpha.1.md), with a summary in [`docs/limitations.md`](docs/limitations.md).

## Validation & reproducibility

The current release is **v0.7.2-alpha.1**, a development cut on the way to v0.7.2, released on 2026-12-12 with version DOI [10.5281/zenodo.25102988](https://doi.org/10.5281/zenodo.25102988). The v0.7.1 records are on its tag ([release notes](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/RELEASE_NOTES_v0.7.1.md), [validation report](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/VALIDATION_REPORT_v0.7.1.md), [known limitations](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/KNOWN_LIMITATIONS_v0.7.1.md)). The dated history is in [CHANGELOG.md](CHANGELOG.md), and per-release records live in [`docs/releases/`](docs/releases/).

For reviewers:

- [REVIEWER_QUICKSTART.md](docs/governance/REVIEWER_QUICKSTART.md): install and run the offline test suite from a clean clone.
- [VALIDATION_REPORT_v0.7.2-alpha.1.md](docs/releases/VALIDATION_REPORT_v0.7.2-alpha.1.md): what this release validates and what it does not.
- [KNOWN_LIMITATIONS_v0.7.2-alpha.1.md](docs/releases/KNOWN_LIMITATIONS_v0.7.2-alpha.1.md): the documented limits of this release.
- [REPRODUCIBILITY.md](docs/governance/REPRODUCIBILITY.md): the pinned toolchain and the steps to reproduce the build, tests, and reported figures.
- [ARTIFACT_EVALUATION.md](docs/governance/ARTIFACT_EVALUATION.md): how to evaluate the artifact without special hardware or private data.
- [DATA_AVAILABILITY.md](docs/governance/DATA_AVAILABILITY.md): where the test fixtures and streamed sample datasets come from, and how they are licensed.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](.github/CONTRIBUTING.md), the [security policy](.github/SECURITY.md), and the [code of conduct](.github/CODE_OF_CONDUCT.md). The codebase is strict TypeScript with Vitest unit tests and Playwright end-to-end tests, and modules are kept behind explicit boundaries.

## Acknowledgements

Built on [three.js](https://github.com/mrdoob/three.js) (rendering), [loaders.gl](https://github.com/visgl/loaders.gl) (format parsing), [proj4js](https://github.com/proj4js/proj4js) (CRS transforms), [pdf-lib](https://github.com/Hopding/pdf-lib) (reports), and [laz-perf](https://github.com/hobuinc/laz-perf) (LAZ decoding). Full licenses in [THIRD_PARTY_NOTICES.md](docs/project/THIRD_PARTY_NOTICES.md).

The streamed sample datasets are limited to sources with a confirmed open licence: [USGS 3DEP](https://www.usgs.gov/3d-elevation-program) (public domain) and the swisstopo and GURS national programmes (via FLAI). Providers and terms are listed in [docs/credits.md](docs/credits.md).

A. Ballesteros ([ORCID 0009-0003-3394-0699](https://orcid.org/0009-0003-3394-0699)) did the beta testing.

Format specifications OLV builds against (no conformance claimed): ASPRS (LAS/LAZ), the Khronos Group (glTF/GLB), ASTM (E57), and OGC / IOGP-EPSG (coordinate systems). The viewer relies on laz-perf, COPC and Entwine from Hobu, Inc.

## Citation & research collaboration

OpenLiDARViewer v0.6.7 and later is licensed under AGPL-3.0-only. If the software, its validation framework, algorithms or documentation helped your work, please cite it. GitHub's "Cite this repository" button reads [CITATION.cff](CITATION.cff) and gives the current reference, including BibTeX.

Independent reproduction, surveyed-checkpoint datasets, cross-checks against reference tools and method comparisons are welcome. Open an issue or a discussion; details are in [docs/collaboration/RESEARCH_COLLABORATION.md](docs/collaboration/RESEARCH_COLLABORATION.md).

## License

OpenLiDARViewer v0.6.7 and later is licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only). See [LICENSE](LICENSE). Releases through v0.6.6 were distributed under the MIT License and remain available under those original terms.

OpenLiDARViewer is provided as is, without warranty of any kind; see sections 15 and 16 of the GNU AGPL.

Files you open are processed on your device and are not uploaded, and the app has no analytics or telemetry. See [PRIVACY.md](docs/governance/PRIVACY.md).

Commercial licensing may be available separately from Aur Technologies for eligible components and use cases such as closed-source embedding, OEM redistribution, or proprietary integration. See [LICENSING.md](LICENSING.md), [COMMERCIAL-LICENSING.md](docs/governance/COMMERCIAL-LICENSING.md), and [THIRD_PARTY_NOTICES.md](docs/project/THIRD_PARTY_NOTICES.md).

If you use OpenLiDARViewer in research, a [CITATION.cff](CITATION.cff) is included. Developed by Aur Technologies ([aurtech.mx](https://aurtech.mx)).
