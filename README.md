# OpenLiDARViewer

**[Open the viewer](https://app.openlidarviewer.org/)** · [Website](https://openlidarviewer.org/) · [User guide](docs/USER_GUIDE.md) · [Formats](#formats--requirements) · [Run locally](#getting-started) · [Validation](#validation--reproducibility) · [Contribute](#contributing)

Inspect LiDAR scans in your browser, measure a cross-section and export terrain maps. Local files stay on your device.

<p align="center"><img src="docs/assets/olv-hero.jpg" alt="Ljubljana city centre in OpenLiDARViewer, coloured by class on the left and by elevation on the right" width="100%"></p>

[![CI](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/ci.yml)
[![DOI](https://img.shields.io/badge/DOI-10.5281%2Fzenodo.21544619-1682D4)](https://doi.org/10.5281/zenodo.21544619)
[![Latest release](https://img.shields.io/github/v/release/Aurtechmx/openlidarviewer?color=2F6BFF)](https://github.com/Aurtechmx/openlidarviewer/releases/latest)
[![License](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)

## Open a scan

Drop a file into the [viewer](https://app.openlidarviewer.org/), or choose **Launch a sample**. There is no account and nothing to install. To stream your own data, use **Open from URL** with a COPC file, `ept.json` or `tileset.json`. The [user guide](docs/USER_GUIDE.md) covers the first steps.

OpenLiDARViewer is for viewing and checking scans. It does not edit GIS data, and its measurements are not survey-grade. Terrain and contour exports say when they are previews, for example when only part of the scan was loaded.

## New in v0.7.3

v0.7.3 is in development on `main`. The latest published release is v0.7.2.

| | |
|---|---|
| ![A group of terrain cells outlined on a wooded slope, with the reason in the Inspect terrain panel](docs/screenshots/inspect-terrain.jpg) | ![A review package with its files, report and picture in the review panel](docs/screenshots/review-package.jpg) |
| **Inspect terrain** (preview) lists the parts of a terrain surface that most need a check, and gives the reason for each. | **Review packages** put a session, its findings and the scan report in one file for another person to open and check. |

- Draw GeoTIFF images on the scan's ground plane, up to four at once.
- Compare the terrain with surveyed checkpoints from a CSV or LandXML file: RMSE, NMAD and 95th percentile.
- Read cell counts and ground heights inside a boundary from a GeoJSON file (preview).
- Measure and draw one level of a building at a time, with an experimental floor plan.
- Export LAZ, and open a scan straight from a ZIP or tar archive.
- Attach photos and PDFs to an annotation.
- Distance, height, angle and box results agree with independent programs on the same points, within tolerances set beforehand.

v0.7.3 also corrects some v0.7.2 results, such as a length on one scan while another in feet was open. Read [the list](docs/releases/RELEASE_NOTES_v0.7.3-alpha.1.md#figures-and-refusals-that-differ-from-v072) before you compare figures from both versions. All changes are in the [release notes](docs/releases/RELEASE_NOTES_v0.7.3-alpha.1.md).

## Features

| Area | What you can do |
|---|---|
| Open | Drone LiDAR (LAS, LAZ), laser-scanner files (E57, PTX, PTS), phone scans (PLY, OBJ, GLB, glTF), text point lists and PCD |
| Stream | COPC, EPT and 3D Tiles datasets larger than memory, loading the parts in view |
| Navigate | Orbit, Walk, Fly and Pan, a view cube, saved views and a top-down Plan view |
| Measure | Distance, polyline, area, height, angle, slope, profile, box, volume and lasso volume, all editable |
| Terrain | A ground surface with a confidence for each cell, contours, slope and hillshade, drainage with Flow Pulse and routes with Terrain Access |
| Compare | Height change between two scans of the same place, with gain and loss volumes |
| Classify | Show, hide and count classes, paint corrections and write them to LAS |
| Report | Notes on the scan, PDF reports, map sheets and review packages |

[docs/FEATURES.md](docs/FEATURES.md) describes each area. [docs/ARCHITECTURE_OVERVIEW.md](docs/ARCHITECTURE_OVERVIEW.md) explains how the viewer works, and [docs/FAQ.md](docs/FAQ.md) answers common questions.

## Screenshots

| | |
|---|---|
| ![Ljubljana city centre in its survey colours](docs/screenshots/viewer-colour.jpg) | ![Measuring a distance](docs/screenshots/measure-distance.jpg) |
| Ljubljana's city centre, streamed in the colours recorded with the survey. | A 549.29 m distance across the Ljubljanica river. |
| ![Profile Workbench across the river](docs/screenshots/profile-workbench.jpg) | ![Drainage below the castle hill](docs/screenshots/flow-pulse-3d.jpg) |
| A 710.50 m profile from the streets, across the river, to the castle hill. | Drainage paths below Ljubljana's castle hill, traced by Flow Pulse. |
| ![Contours on a hillside](docs/screenshots/contours.jpg) | ![Contour map of the valley](docs/screenshots/contour-map.jpg) |
| Contours in 3D on a wooded valley's ground surface. | The contour map PNG of the same valley. Dashed lines are not on measured ground. |

[More screenshots](docs/screenshots.md), with the settings and point counts behind each one. The images show the GURS CLSS 2023 survey of Slovenia (© GURS. Surveying and Mapping Authority of the Republic of Slovenia, classified point cloud (CLSS), 2023, CC BY 4.0), tiles GKOT_462_101 and GKOT_433_100. The terrain analyses ran on the part of the scan loaded at the time, so the app marks them as previews.

## Formats & requirements

| Task | Formats and outputs |
|---|---|
| Open a local scan | LAS, LAZ, E57, PLY, OBJ, GLB, glTF, XYZ, CSV, ASC, TXT, PCD, PTX, PTS, a single 3D Tiles PNTS tile, or a ZIP or tar archive that holds one LAS, LAZ or COPC file |
| Stream | COPC, EPT, 3D Tiles PNTS or large LAS and LAZ indexed in the browser |
| Export points | LAS 1.2 or 1.4, LAZ, PLY, OBJ, XYZ, ASC, CSV |
| Hand over findings | PDF reports and sheets, PNG images, `.olvsession` sessions and `.olvreview` review packages |
| Export terrain | GeoTIFF and ASCII Grid in the DEM package, contour vectors in GeoJSON, DXF or SVG |

See the [format matrix](docs/supported-formats.md), [terrain export rules](docs/USER_GUIDE.md#analyse-the-terrain) and [system requirements](docs/FEATURES.md#formats--requirements). Use a browser with WebGL 2 and hardware acceleration. The viewer uses WebGPU when available.

## Getting started

**Self-host the built viewer.** From the [latest published release](https://github.com/Aurtechmx/openlidarviewer/releases/latest), choose the ZIP containing `-deploy-` and ending in `-root.zip`. Serve its contents from your site's root. When you upload a new version, leave the earlier release's `assets/` files on the server so that open tabs keep working. Choose the `-source-` ZIP for the source tree. The [release asset guide](docs/release/RELEASE_ASSETS.md) explains the checksums, manifest and test records.

**Develop on main.** Use the Node version in [.nvmrc](.nvmrc) and the npm version specified in [package.json](package.json). With nvm installed, run

```bash
git clone https://github.com/Aurtechmx/openlidarviewer.git
cd openlidarviewer
nvm install
npm ci
npm run dev
```

Open the local URL it prints. To build static files, run `npm run build`. See the [reproducibility guide](docs/governance/REPRODUCIBILITY.md#environment) for the release toolchain.

### Embed the viewer

For a self-hosted viewer at the root of the same origin as your page, use

```html
<iframe src="/?embed=1" title="LiDAR viewer" width="100%" height="600"></iframe>
```

The canvas starts empty. Use the [message bridge](docs/usage.md#embedding) to load a scan after the viewer signals readiness. Cross-origin hosting requires [explicit origin settings](docs/usage.md#embedding-origin-and-security). For the public app, [link to a dataset](docs/usage.md#opening-a-dataset-by-link) from your page.

## Limitations

OpenLiDARViewer is a viewer. It does not replace a GIS or a survey-grade processing tool. Measurement is for visual inspection, and analysis uses each scan in its own frame without reprojection. Large files are limited by browser memory and the GPU.

The open gaps of this release, and what its measured values do not show, are in [KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](docs/releases/KNOWN_LIMITATIONS_v0.7.3-alpha.1.md). Every cap, refusal and format rule is in [`docs/limitations.md`](docs/limitations.md).

## Validation & reproducibility

The current release is **v0.7.3-alpha.1**, a development cut on the way to v0.7.3; the latest published release is v0.7.2 ([release notes](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/RELEASE_NOTES_v0.7.2.md), [validation report](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/VALIDATION_REPORT_v0.7.2.md), [known limitations](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/KNOWN_LIMITATIONS_v0.7.2.md)). The dated history is in [CHANGELOG.md](CHANGELOG.md), and per-release records live in [`docs/releases/`](docs/releases/).

<details>
<summary>Build checks, test coverage and research software indicators</summary>

[![Clean clone](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/clean-clone.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/clean-clone.yml)
[![Benchmark portability](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/benchmark-portability.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/benchmark-portability.yml)
[![Security scan](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/security.yml/badge.svg)](https://github.com/Aurtechmx/openlidarviewer/actions/workflows/security.yml)
[![Coverage](https://img.shields.io/codecov/c/github/Aurtechmx/openlidarviewer?label=coverage&color=3fb950)](https://codecov.io/gh/Aurtechmx/openlidarviewer)
[![Core mutation score](https://img.shields.io/endpoint?style=flat&label=core%20mutation%20score&url=https%3A%2F%2Fbadge-api.stryker-mutator.io%2Fgithub.com%2FAurtechmx%2Fopenlidarviewer%2Fmain)](https://dashboard.stryker-mutator.io/reports/github.com/Aurtechmx/openlidarviewer/main)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Aurtechmx_openlidarviewer&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=Aurtechmx_openlidarviewer)
[![fair-software.eu](https://img.shields.io/badge/fair--software.eu-%E2%97%8F%20%20%E2%97%8F%20%20%E2%97%8B%20%20%E2%97%8F%20%20%E2%97%8B-orange)](https://fair-software.eu)

</details>

### Review the evidence

- [REVIEWER_QUICKSTART.md](docs/governance/REVIEWER_QUICKSTART.md): install and run the offline test suite from a clean clone.
- [VALIDATION_REPORT_v0.7.3-alpha.1.md](docs/releases/VALIDATION_REPORT_v0.7.3-alpha.1.md): what this release validates and what it does not.
- [KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](docs/releases/KNOWN_LIMITATIONS_v0.7.3-alpha.1.md): the documented limits of this release.
- [REPRODUCIBILITY.md](docs/governance/REPRODUCIBILITY.md): the pinned toolchain and the steps to reproduce the build, tests, and reported figures.
- [ARTIFACT_EVALUATION.md](docs/governance/ARTIFACT_EVALUATION.md): how to evaluate the artifact without special hardware or private data.
- [DATA_AVAILABILITY.md](docs/governance/DATA_AVAILABILITY.md): where the test fixtures and streamed sample datasets come from, and how they are licensed.

## Contributing

[Ask a question](https://github.com/Aurtechmx/openlidarviewer/discussions) · [Report a bug](https://github.com/Aurtechmx/openlidarviewer/issues/new?template=bug_report.yml) · [Share a scientific comparison](docs/collaboration/RESEARCH_COLLABORATION.md)

See [CONTRIBUTING.md](.github/CONTRIBUTING.md), the [security policy](.github/SECURITY.md), and the [code of conduct](.github/CODE_OF_CONDUCT.md). The code is strict TypeScript, tested with Vitest and Playwright.

## Acknowledgements

Built on [three.js](https://github.com/mrdoob/three.js) (rendering), [loaders.gl](https://github.com/visgl/loaders.gl) (format parsing), [proj4js](https://github.com/proj4js/proj4js) (CRS transforms), [pdf-lib](https://github.com/Hopding/pdf-lib) (reports), and [laz-perf](https://github.com/hobuinc/laz-perf) (LAZ decoding). Full licenses in [THIRD_PARTY_NOTICES.md](docs/project/THIRD_PARTY_NOTICES.md).

The streamed sample datasets are limited to sources with a confirmed open licence: the swisstopo and GURS national programmes, via FLAI. Providers and terms are listed in [docs/credits.md](docs/credits.md).

A. Ballesteros ([ORCID 0009-0003-3394-0699](https://orcid.org/0009-0003-3394-0699)) did the beta testing.

Format specifications OLV builds against (no conformance claimed): ASPRS (LAS/LAZ), the Khronos Group (glTF/GLB), ASTM (E57), and OGC / IOGP-EPSG (coordinate systems). The viewer relies on laz-perf, COPC and Entwine from Hobu, Inc.

## Citation & research collaboration

If you use OpenLiDARViewer in published work, cite the version you ran. Its DOI is in the [release notes for that version](https://github.com/Aurtechmx/openlidarviewer/releases); the DOI badge covers all versions. GitHub reads [CITATION.cff](CITATION.cff) from the default branch, which can describe a development build, so for an unpublished build record the full commit SHA.

Independent reproduction, surveyed-checkpoint datasets, cross-checks against reference tools and method comparisons are welcome. Open an issue or a discussion; details are in [docs/collaboration/RESEARCH_COLLABORATION.md](docs/collaboration/RESEARCH_COLLABORATION.md).

## License

OpenLiDARViewer v0.6.7 and later is licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only). See [LICENSE](LICENSE). Releases through v0.6.6 were distributed under the MIT License and remain available under those original terms.

OpenLiDARViewer is provided as is, without warranty of any kind; see sections 15 and 16 of the GNU AGPL.

Files you open are processed on your device and are not uploaded, and the app has no analytics or telemetry. See [PRIVACY.md](docs/governance/PRIVACY.md).

Commercial licensing may be available separately from Aur Technologies for eligible components and use cases such as closed-source embedding, OEM redistribution, or proprietary integration. See [LICENSING.md](LICENSING.md), [COMMERCIAL-LICENSING.md](docs/governance/COMMERCIAL-LICENSING.md), and [THIRD_PARTY_NOTICES.md](docs/project/THIRD_PARTY_NOTICES.md).

Developed by Aur Technologies ([aurtech.mx](https://aurtech.mx)).
