# Terrain field-validation harness

Compares OLV's terrain outputs on real, DOI-cited airborne LiDAR with independent implementations and, on two datasets, with surveyed checkpoints. The synthetic cross-implementation checks under `validation/cross-implementation/` cover surfaces with a closed-form answer; this harness covers real ground that OLV did not generate.

## What runs where

- `datasets/manifest.json`: the source clouds (seven acquisitions, from USGS 3DEP White Sands to the Coconino survey), each with its DOI/source, CRS, vertical datum, and the sha256 of the file the crops were cut from. The raw clouds are not committed (they are 36 MB–1.7 GB); the crops are.
- `crops/*.crop.json` + `crops/*.f32`: a frozen boundary crop: its bounds, the grid, and the packed ground points OLV reads. Each crop names its acquisition with the manifest's `sourceId`.
- `references/*.asc`: the independent reference grids over the same crop.
- `tests/terrainFieldValidation.test.ts`: drives OLV's real terrain core headless and compares. Skips when a reference is absent; the references are committed, so it runs in CI with no PDAL/GDAL/scipy and no raw cloud present.
- `scripts/terrain-field/generate-*.mjs`: the reproduction record (exact PDAL/scipy/GDAL commands). Not run in CI.

`sourceId` is local to this harness and is not a `datasetId` in `validation/datasets/dataset-register.yaml`. The register requires a named licence and a digest of the fetched bytes, and three acquisitions have neither recorded: the raw StREAM Lab, Hyytiälä and Pangandaran clouds have no sha256, and the Zenodo terms of the last two were never resolved to a named licence. `npm run lint:terrain-field-ids` (in the release gate) fails if a crop uses `datasetId` or cites a handle that no manifest record declares.

## Building the DEM package from a crop

```
npm run dem:package -- sl-field release/dem-package/sl-field
```

builds the full DEM package for one committed crop (`sl-field`, `whitesands-dune` or `estonia-tava`) with the same terrain core, sensitivity ensemble and package assembly as the application. The DTM is built from the class-2 returns and the DSM and CHM from all returns. The command writes the ZIP, its entries under `package/`, and under `oracle/` the files the three independent Python readers check, then runs those readers with `--check`. The package README and passport record the source-tree build, the crop file's SHA-256, the manifest's frame and the source credit. The output directory must be inside the repository (`release/` is git-ignored). `tests/demPackageDriver.test.ts` builds the smallest crop on every test run; the Python readers run only from this command.

## The White Sands leg (bare-earth dunes)

A 100 × 100 m interior crop of USGS 3DEP LPC over gypsum dunes, NAD83(2011) / UTM 13N + NAVD88, class-2 ground only (46,451 returns, 2.2 m of relief around 1237 m). Two comparisons:

| Leg | Reference | What it proves | Result |
|---|---|---|---|
| Gridding correctness | scipy `binned_statistic_2d` mean, the same point-in-cell operation, a separate codebase | OLV bins and averages real UTM coordinates and NAVD88 elevations correctly | max 0.13 mm, RMSE 0.05 mm |
| Independent standard tool | PDAL `writers.gdal` mean, a different aggregation (radial ~1.41 m window) | OLV agrees with a mainstream geospatial tool within the data's own accuracy | RMSE 3.1 cm, 99 % within 10 cm |

The gridding leg agrees to fractions of a millimetre because both compute the same quantity. The PDAL leg differs by method: `writers.gdal` averages points within a radius of each cell centre, so it departs from a point-in-cell mean by the local slope across the window, most on steep dune cells (max ~19 cm). The tolerance for that leg is USGS 3DEP's stated ~10 cm vertical accuracy, taken from the specification, not from the observed result.

Both references grid the same committed ground points to the same grid with their own code, so agreement tests OLV's cell assignment, edge handling and elevation range on national mapping data, not on a fixture OLV wrote.

## Reproducing

See the header of `scripts/terrain-field/generate-whitesands-reference.mjs` for the exact commands. The bounds and grid are frozen in `crops/whitesands-dune.crop.json`; `SHA256SUMS` pins every committed fixture. Tool versions behind the committed references: GDAL 3.13.1, scipy 1.17.1, numpy 2.4.6.

## The StREAM Lab leg (survey-classified riparian drone data)

A 40 × 40 m riparian crop of the VT StREAM Lab drone survey (OpenTopography DOI 10.5069/G9NZ85W7), decimated deterministically 1:160 to ~8 pts/m². The survey classified it into ground, high vegetation and unclassified, so OLV's classifier can be checked against a published classification.

| Leg | What it checks | Result |
|---|---|---|
| Ground classification | OLV `deriveClassification` (with the crop's RGB + return counts, the cues the survey classifier had) vs the survey's class 2 | ground recall 0.976, vegetation precision 0.976 |
| DTM on survey ground | OLV vs the scipy point-in-cell mean on the survey's class-2 returns | max 0.09 mm, RMSE 0.03 mm |

Ground precision is not reported: the survey leaves ambiguous near-ground returns Unclassified and OLV assigns them to ground, so ground precision against the survey's class 2 would measure a difference in definitions, not an error. The results support two statements: OLV finds the survey's ground (recall 0.976), and nearly every point OLV calls vegetation is vegetation in the survey too (precision 0.976). The DTM leg repeats the White Sands point-in-cell check on dense drone data in a different UTM zone.

### Against the survey team's own published DTM

`references/sl-field__published-dtm.asc` is the 0.1 m DTM the survey team published with the point cloud (OpenTopography DOI 10.5069/G9NZ85W7), aggregated by mean onto the crop's 1 m grid. Unlike the scipy grid above, which computes the same statistic and agrees to 3.4 × 10⁻⁵ m, it shares no code or method with OLV.

| | |
|---|---|
| Cells measured by both | 1,071 of 1,600 |
| Mean difference | +0.0153 m |
| RMSE | 0.0716 m |
| Within 0.10 m | 91.3 % |

This is agreement between two products, not accuracy against surveyed ground; neither surface is a check shot. The products also differ in three ways:

- Density: the committed crop is decimated 1:160 (about 8 pts/m² against the survey's 1,295), so the published product saw 160 times more ground.
- Method: their DTM interpolates a continuous surface at 0.1 m; OLV takes the mean of the ground returns in each 1 m cell.
- Coverage: their DTM fills all 1,600 cells by interpolating voids and the stream channel (interpolated bathymetry, not measured bed). Only cells where both have a value are compared.

Restricting to open ground under 0.5 m of canopy gives RMSE 0.0734 m, so the difference does not come from canopy.

## The Estonia leg (Lambert Conformal Conic national survey)

A 100 × 100 m interior crop of the Estonian Land Board 2020 national LiDAR (tile 568539, Zenodo DOI 10.5281/zenodo.19232743, CC BY 4.0). Its coordinate system is L-EST97 / Lambert Conformal Conic (EPSG:3301) with an EH2000 vertical datum, a second projection family beside the Transverse Mercator (UTM) White Sands and StREAM Lab crops, so it checks that OLV grids LCC eastings and northings correctly. Flat boreal plain, ~1.6 m of relief, 12,571 class-2 ground returns.

`crops/estonia-tava.prj` is the EPSG:3301 definition from `projinfo EPSG:3301 -o WKT1_GDAL --single-line` (PROJ 9.9.0, EPSG dataset v13.102). The application has no definition for this code, so `npm run dem:package` writes this file as the `.prj` of each ASCII grid.

| Leg | Reference | What it proves | Result |
|---|---|---|---|
| Gridding correctness | scipy `binned_statistic_2d` mean | OLV bins and averages real LCC coordinates correctly | max 0.04 mm, RMSE 0.01 mm |

## The Marsh Island leg: absolute accuracy against independent surveyed checkpoints

This leg compares OLV with independent surveyed ground truth: the USGS Marsh Island / New Bedford MA UAS survey (Over et al. 2024, DOI 10.5066/P19TLXVG, CC0 / public domain) ships 104 RTK check shots (Emlid RS3) that are separate from the aerial control points. The classified point cloud's Z and the checkpoints are both NAVD88 orthometric in NAD83(2011) UTM 19N, so no vertical-datum conversion is needed.

OLV grids the committed class-2 ground with the production `rasterizeDtm` (point-in-cell mean), and each checkpoint is compared to the DTM cell it falls in. Matching protocol, fixed before the accuracy was computed: nearest cell, no interpolation; a checkpoint whose cell has no classified ground is rejected; a residual over 1 m is a gross outlier (a check shot above the bare-earth surface) reported separately on a physical 1 m threshold.

| Metric | OLV DTM vs checkpoints |
|---|---|
| N used / rejected | 101 / 3 (no classified ground) |
| RMSE | 2.8 cm |
| MAE | 2.3 cm |
| median \|err\| | 1.8 cm |
| signed bias | −0.2 cm |
| max \|err\| | 8.2 cm |

The bounds the test asserts come from the accuracy budget (RTK ~2 cm plus a UAS bare-earth product's ~10 cm class), not from these figures.

## The Coconino leg: absolute accuracy in steep, forested terrain

Marsh Island is flat coastal marsh; this leg tests bare-earth extraction under canopy. Source is the USGS AZ Coconino B1 2019 airborne LiDAR (Atlantic project 19049; NGTOC task order 140G0219F0247), public domain via the USGS 3D Elevation Program. Its aerial-accuracy checkpoints (NVA + VVA, project-report Tables 8/9) are held separate from the 12 LiDAR Control Points, so they are an independent vertical-accuracy set, not reused for calibration. Checkpoints are reprojected from UTM 12N to the tile CRS (NAD83(2011) / Conus Albers, EPSG:6350); tile Z and checkpoint Z are both NAVD88 orthometric (Geoid12B), so no vertical-datum conversion is needed.

The checkpoints are sparse (1 to 2 per 1 km tile across the whole ~50×110 km project), so a given tile usually holds none. The checkpoint universe is 57 project tiles. Of the 121 accuracy checkpoints in the project report, 60 fall inside a downloaded tile's header bounds and enter the universe; 2 of those, both VVA, have no classified ground in their 1 m DTM cell and are rejected; the remaining 58 checkpoints (38 NVA + 20 VVA) are the evaluated subset every figure below is computed over. `coconino-eligibility.json` carries the state and the reason for all 121, one entry each. Membership and rejection are both decided before any residual is computed, and no checkpoint is removed for the size of its error.

| Metric | OLV DTM vs USGS aerial checkpoints |
|---|---|
| N in universe / rejected / used | 60 / 2 / 58 (38 NVA + 20 VVA, 57 project tiles) |
| pooled RMSEz (1 m cell) | 11.11 cm |
| NVA RMSEz | 5.75 cm; 95% confidence is 1.96 × that, inside the 30 cm class |
| VVA 95th percentile | 20.18 cm, inside the 60 cm class |
| largest single residual | 70.07 cm (BR11, a VVA point over sparse forest ground; reported, not removed) |

Each checkpoint is gridded with the production `rasterizeDtm` at 1.0 m (the USGS 3DEP QL2 bare-earth DEM resolution) and compared to the cell it falls in: nearest cell, no interpolation. The bound the test asserts is the USGS accuracy class for the checkpoint's type (NVA 0.30 m, VVA 0.60 m), applied as the statistical statement that class is written as, not as a per-checkpoint tolerance. Both rejections are VVA and the rejection rule is the absence of a ground return, which is the condition the VVA class exists to test, so read the VVA figures as conditional on the bare-earth surface reaching the checkpoint at all. The sample meets the USGS minimums of ≥20 NVA and ≥12 per stratum. The determination stays E3, because third-party checkpoints found after the fact cannot meet the repository's preregistration requirement (`coconino-validation-summary.json`). The slope/aspect leg below uses tile `w1407n1486`, which is not among the 57.

To add tiles, run `scripts/terrain-field/coconino-ingest-tiles.py`, then regenerate the artifacts with `COCONINO_WRITE=1 npx vitest run tests/coconinoArtifacts.test.ts`. That test fails whenever the published numbers and the measurement disagree.

## The Coconino slope/aspect leg (real steep terrain)

The other slope/aspect cross-checks use a synthetic analytic DEM and flat White Sands. This leg uses real steep ground: a 150 × 150 m crop of the same Coconino tile with 40 m of relief, local slopes to ~45° in conifer forest, gridded to a 1 m point-in-cell DTM. OLV's `hornSlopeAspect` is compared two ways on that DTM (`tests/coconinoSlopeAspect.test.ts`):

| Reference | What it proves | Result |
|---|---|---|
| NumPy Horn, same convention, separate codebase, 735 frozen interior cells | the implementation on steep real ground | max 3e-8 (slope), 1e-7 rad (aspect) |
| gdaldem 3.13.1 `slope -alg Horn`: a different tool | OLV agrees with a mainstream tool on real steep terrain | max 0.013°, mean 0.003° over 19,834 cells |

It adds real terrain to the slope cross-implementation evidence. It does not raise the claim above E4: it measures agreement between implementations, not accuracy against surveyed truth. Reproduction: `scripts/terrain-field/generate-coconino-slope-reference.md`.

## Related checks

These tests use the same comparators (`src/validation/terrainMetrics.ts`) and crops:

| Test | What it checks |
|---|---|
| `tests/terrainMetrics.test.ts` | MAE, RMSE, median absolute error, signed bias, max, coverage and rejection fractions, and a circular aspect comparator (359° and 1° are 2° apart) |
| `tests/terrainFieldValidation.test.ts` | Thinning White Sands ground from 1:1 to 1:64 lowers coverage from 1.00 to 0.19 and raises RMSE to ~3.4 cm |
| `tests/terrainBoundary.test.ts` | Slope/aspect at least 1 cell inside an artificial crop edge matches the full surface exactly; only the edge ring carries the kernel's clamp error |
| `tests/evidenceMonotonicity.test.ts` | A derived product never ranks above its source on the readiness, product-grade, coverage and export-evidence ladders; resident-only or sampled data never counts as full |
| `tests/processPlanInvariants.test.ts` | Less coverage or lost unit trust only weakens a ProcessPlan verdict, and the evaluator is idempotent |
| `tests/failClosedCounterfactuals.test.ts` | Each guard is paired with the one fact that would let the product through; a missing fact reads as closed |
| `tests/terrainPipelineBenchmark.test.ts` | Points → DTM → slope/aspect → contours on the real crop is byte-identical across two runs; stage times are logged, not asserted |
| `tests/evidenceReEval.test.ts` | Re-running an assessment never raises a level, and a cross-check without a matching reference stays pending |

## Running it

```
npm run validate:terrain
```

runs every leg against the committed references and prints one verdict:

- `PASS`: every declared leg ran and agreed.
- `REVIEW`: nothing disagreed, but a leg was skipped because its reference or crop fixture was absent, so coverage was partial.
- `FAIL`: a leg disagreed with its reference.

The legs live in the harness test files and use the production terrain core. The command exits non-zero only on FAIL. `--json` prints the machine-readable report and `--out PATH` also writes it. The verdict rule is defined in `src/validation/terrainReport.ts`.

## Boundaries

This checks OLV's DTM gridding against independent implementations on three real datasets in two projection families (UTM on White Sands and StREAM Lab, Lambert Conformal Conic on Estonia), and OLV's ground classification against a real survey classification. Absolute vertical accuracy is measured against surveyed checkpoints on two datasets, Marsh Island and Coconino; the Coconino determination stays E3 (see the Coconino leg). Not covered: the StREAM Lab published 0.1 m CHM as a raster reference, ground extraction under the Hyytiälä forest canopy, and coastal ground and structure classification on the Pangandaran dataset.
