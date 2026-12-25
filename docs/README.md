# Documentation index

This page lists the main documents. The full set is in the directory listing.

## Start here

| Document | What it covers |
| --- | --- |
| [USER_GUIDE.md](USER_GUIDE.md) | Opening a scan in a browser tab, then measuring, terrain analysis, comparing scans, export and sessions. |
| [usage.md](usage.md) | Open, navigate, measure, annotate, inspect, export. |
| [supported-formats.md](supported-formats.md) | What loads, and the limits of each format. |
| [limitations.md](limitations.md) | What the viewer does not do, every cap and refusal rule, and when a GIS or survey package is needed instead. |

## Formats and loading

| Document | What it covers |
| --- | --- |
| [copc.md](copc.md) | Cloud Optimized Point Cloud: the format, the server requirements, the viewer's behaviour. |
| [streaming.md](streaming.md) | The shared COPC and EPT pipeline, eviction, pressure adaptation. |
| [public-lidar-catalog.md](public-lidar-catalog.md) | The vetted dataset picker in the empty state. |
| [credits.md](credits.md) | Where the sample datasets come from and under which licences. |

## Navigation and rendering

| Document | What it covers |
| --- | --- |
| [navigation.md](navigation.md) | The camera modes, keys, view cube, projections and Plan view. |
| [DESIGN_NOTES.md](DESIGN_NOTES.md) | Each interface decision tied to the need it serves and the cost it accepts. |
| [ux/PRINCIPLES.md](ux/PRINCIPLES.md) | Interface principles and house rules, with [ux/COMMUNITY_SPEC.md](ux/COMMUNITY_SPEC.md), the interface requirements built on them. |
| [mobile-browser-support.md](mobile-browser-support.md) | What works on phones and tablets, and what degrades. |

## Measurement and analysis

| Document | What it covers |
| --- | --- |
| [analysis-architecture.md](analysis-architecture.md) | How the analysis stack is layered, and what each layer is allowed to assume. |
| [coordinate-precision.md](coordinate-precision.md) | How precisely positions are held on georeferenced scans, and when a deliverable is refused. |
| [science/METHOD_REGISTRY.md](science/METHOD_REGISTRY.md) | Every analytical method, with its definition and its reference. |
| [architecture/project-spatial-frame.md](architecture/project-spatial-frame.md) | The authoritative frame that measurements are expressed in. |

## Terrain

| Document | What it covers |
| --- | --- |
| [terrain-intelligence.md](terrain-intelligence.md) | The terrain model, its confidence, Terrain Assessment and the terrain exports. |
| [terrain-flow-pulse.md](terrain-flow-pulse.md) | Where the ground sends water: paths, catchments, sinks and a rainfall estimate. Simulated, not a flood model. |
| [terrain-access.md](terrain-access.md) | Screening a route against limits you enter for a walker or vehicle. Never a safety rating. |
| [contour-studio.md](contour-studio.md) | Turning an analysed scan into a contour deliverable, and how its exports are gated. |
| [acquisition-grid.md](acquisition-grid.md) | The scanner grid kept beside the cloud, what each cell state means, and when the link between them is broken. |
| [validation/terrain-validation-matrix.md](validation/terrain-validation-matrix.md) | Which terrain products are validated, against what, to what tolerance. |

## Performance and limits

| Document | What it covers |
| --- | --- |
| [performance.md](performance.md) | What governs frame rate, and how the viewer adapts when a device runs short. |
| [benchmarks.md](benchmarks.md) | Field measurements from opening real scans. Not a formal benchmark suite. |
| [architecture/heavy-cloud-native.md](architecture/heavy-cloud-native.md) | How very large clouds are handled without loading them whole. |
| [project/CLAIMS_AND_LIMITATIONS.md](project/CLAIMS_AND_LIMITATIONS.md) | The claims the project makes, and the ones it does not. |
| [releases/KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](releases/KNOWN_LIMITATIONS_v0.7.3-alpha.1.md) | Known limitations as of the current release. |

## Scientific validation and evidence

The whole collection lives in [validation/](validation/), and these are the entry points.

| Document | What it covers |
| --- | --- |
| [validation/EVIDENCE_MODEL.md](validation/EVIDENCE_MODEL.md) | The E1 to E5 evidence ladder, and what a promotion requires. |
| [validation/METHOD_VERSIONS.md](validation/METHOD_VERSIONS.md) | Version history for each method, so an old figure stays attributable. |
| [validation/THREATS_TO_VALIDITY.md](validation/THREATS_TO_VALIDITY.md) | Where the validation could be wrong. |
| [validation/cross-implementation.md](validation/cross-implementation.md) | Agreement against independent implementations such as PDAL and GDAL. |
| [validation/zenodo-small-study.md](validation/zenodo-small-study.md) | One public phone scan opened through every LAZ and COPC path and compared with an independent reader. |
| [validation/cross-platform-reproducibility.md](validation/cross-platform-reproducibility.md) | Whether the same input gives the same number on a different machine. |
| [validation/claim-register.yaml](validation/claim-register.yaml) | The machine-readable register of claims and their evidence level. |
| [validation/defect-records.md](validation/defect-records.md) | Defects found by validation, kept on record after the fix. |

## Architecture and contributing

| Document | What it covers |
| --- | --- |
| [architecture.md](architecture.md) | The high-level map: one file per format, one file per concern. |
| [developer-manual.md](developer-manual.md) | The full developer reference: how to build, test, extend and ship the project. |
| [architecture/architecture-map.md](architecture/architecture-map.md) | Module-by-module layout with the boundaries that lint enforces. |
| [architecture/float64-transform.md](architecture/float64-transform.md) | The Float64 placement architecture, and why Float32 was not enough. |
| [disposal-contracts.md](disposal-contracts.md) | Who owns a GPU buffer or a worker, and who is obliged to release it. |
| [threat-model.md](threat-model.md) | The attack surface of a viewer with no server and no account. |
| [project/DEPENDENCIES.md](project/DEPENDENCIES.md) | Every runtime dependency, with the reason it is present. |
| [project/STABILITY_POLICY.md](project/STABILITY_POLICY.md) | What may change between versions, and what may not. |
| [project/SUPPORT.md](project/SUPPORT.md) | Where to ask, and what to include when you do. |
| [collaboration/RESEARCH_COLLABORATION.md](collaboration/RESEARCH_COLLABORATION.md) | Working with the project on research. |
| [AUTHORS.md](AUTHORS.md) | Who maintains the project. |
| [research-notes.md](research-notes.md) | The question the project started from, and what has come of it. |
| [screenshots.md](screenshots.md) | The reference images used across the docs and the README. |

## Method records

The developer and method detail behind some user pages: code paths, method ids,
digests and the tests that pin each rule.

| Document | What it covers |
| --- | --- |
| [methods/coordinate-precision.md](methods/coordinate-precision.md) | Coordinate spaces, the Float64 to Float32 narrow point, the precision grades and their derivation, and the test inventory. |
| [methods/terrain-intelligence.md](methods/terrain-intelligence.md) | The terrain pipeline file by file, the shared result contracts, the assessment rules and the terrain core cache key. |
| [methods/terrain-flow-pulse.md](methods/terrain-flow-pulse.md) | Priority-Flood and D8 detail, the depression inventory, registered method ids, the run record and field digest, and the package layout. |
| [methods/terrain-access.md](methods/terrain-access.md) | Step-height maths, the cost model, the A* tie-break, refusal codes, input digests and the export package. |
| [methods/boundary-summary.md](methods/boundary-summary.md) | GeoJSON boundary rules, placement on a UTM scan, which cells count and the summary figures. |
| [methods/reference-terrain.md](methods/reference-terrain.md) | Which GeoTIFF and Esri ASCII elevation rasters are read, what must agree and the difference figures. |
| [methods/survey-area-search.md](methods/survey-area-search.md) | Searching public US tiles by an outline and days: what is sent, the date rules and the exact outline comparison. |
| [methods/repeat-analysis.md](methods/repeat-analysis.md) | Repeat analysis: the recipe file, what is checked before and during a run, and the run record. |
| [methods/terrain-inspection.md](methods/terrain-inspection.md) | Inspect terrain: levels, counts, group rules, saved findings and the height step search. |
| [methods/checkpoints.md](methods/checkpoints.md) | Checkpoint CSV columns, LandXML survey points, containing-cell placement, statuses, usage rules and the figures. |
| [methods/profile-line-of-sight.md](methods/profile-line-of-sight.md) | The experimental line of sight along a profile: inputs, surfaces, the cell-by-cell trace, states and what it leaves out. |
| [methods/ground-points.md](methods/ground-points.md) | The ground points selection specification, metadata schema and reproducible fixture. |

## Release records

Every version keeps four documents: release notes, validation report,
reproducibility record, known limitations. The v0.4, v0.5 and v0.7 documents,
the current release's included, sit in [releases/](releases/); the v0.6 series is
in [releases/archive/](releases/archive/). The current set is linked below.

| Document | What it covers |
| --- | --- |
| [releases/RELEASE_NOTES_v0.7.3-alpha.1.md](releases/RELEASE_NOTES_v0.7.3-alpha.1.md) | What changed in the current release. |
| [releases/VALIDATION_REPORT_v0.7.3-alpha.1.md](releases/VALIDATION_REPORT_v0.7.3-alpha.1.md) | The evidence standing behind that release. |
| [releases/REPRODUCIBILITY_v0.7.3-alpha.1.md](releases/REPRODUCIBILITY_v0.7.3-alpha.1.md) | How to rebuild the release and reproduce its figures. |
| [RELEASE_NOTES_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/RELEASE_NOTES_v0.7.2.md) | The published v0.7.2 release. Its validation report, reproducibility record and known limitations sit beside it. |
| [RELEASE_NOTES_v0.7.1.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/RELEASE_NOTES_v0.7.1.md) | The published v0.7.1 release, on its tag. Its validation report, reproducibility record and known limitations sit beside it there. |
| [RELEASE_NOTES_v0.7.0.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.0/docs/releases/RELEASE_NOTES_v0.7.0.md) | The published v0.7.0 release, on its tag. |
| [release/RELEASE_ASSETS.md](release/RELEASE_ASSETS.md) | What ships with a release, and how each asset is produced. |
| [release/ERRATUM_v0.6.2.md](release/ERRATUM_v0.6.2.md) | A correction to a published release. |
