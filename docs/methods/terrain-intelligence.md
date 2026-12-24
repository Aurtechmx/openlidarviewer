# Terrain Intelligence: method record

This is the developer and method record for Terrain Intelligence. The user
page is [terrain-intelligence.md](../terrain-intelligence.md).

This record covers the Terrain Intelligence stack under `src/terrain/`: the
confidence-aware DTM and contour pipeline (ground classification, a gridded
DTM with per-cell confidence, hold-out validation with confidence
calibration, surface models and evidence-graded contour export), the shared
type contracts in `TerrainContracts.ts`, and the informational Dataset
Intelligence card. The Analyse panel (`src/ui/AnalysePanel.ts`) shows the
results; its layout is on the user page.

Contour and DEM export follow Export Readiness (Surface Quality gated by a
known CRS and vertical datum), not Surface Quality alone. The panel speaks to
data quality and fitness for use, not survey certification (see
[What confidence means](#what-confidence-means-and-what-it-does-not)).

## Shared contracts and the Dataset Intelligence card

- Contracts (`TerrainContracts.ts`). Type contracts every stage reads
  (`TerrainPoint`, `TerrainCoverageMode`, and the result envelope; see
  [What every result states](#what-every-result-states)). Ground, contour,
  surface, validate and quality all import them.
- Dataset Intelligence card (`src/ui/DatasetIntelligenceCard.ts`,
  `src/terrain/datasetIntelligence.ts`). An Inspector card with Point
  Density, Terrain Complexity, Ground Visibility, Streaming Coverage and
  Terrain Confidence rows. It is informational and header-derived: a cheap
  summary from declared point count, bounding-box volume, optional
  resident-neighbour density and an optional terrain suggestion. It never
  classifies ground and renders `—` rather than a bucket when no signal is
  available.

## The pipeline

All stages are pure-data leaves (no DOM, no three.js), unit-tested, and
composed by `analyseContours` (`src/terrain/contour/analyseContours.ts`).

1. Ground classification (`ground/groundFilter.ts`). Simple Morphological
   Filter (SMRF core): a minimum-elevation grid with a low-percentile
   despike, progressive morphological opening with a slope-scaled threshold,
   then slope-scaled point classification. Where the source file already
   carries classification, non-ground classes can be excluded directly
   (`ground/classificationFilter.ts`).
2. Rasterisation (`ground/rasterizeDtm.ts`). Ground returns are aggregated
   onto a regular grid. Cells with no ground return stay `NaN`: no invented
   heights.
3. Per-cell confidence (`ground/cellConfidence.ts`). Every cell carries an
   elevation, a 0 to 100 confidence, coverage provenance and an
   interpolation distance. Void cells are filled by geodesic-distance
   propagation (`ground/geodesicFill.ts`, seeded by an IDW prefill from
   `ground/idwFill.ts`); slope for the roughness penalty uses Horn's method
   (`ground/terrainDerivatives.ts`); measured-cell confidence combines
   relative and absolute sample adequacy. A measured cell, an interpolated
   cell and an empty cell are always distinguishable downstream.
4. Validation and calibration (`validate/`). Hold-out cross-validation
   (`holdoutRmse.ts`) measures the vertical residual at withheld ground
   points. Ground classification is re-run on the training points only
   (`trainOnlyReclassify.ts`, same SMRF parameters as the main pass), so a
   withheld point never helps decide its own ground membership (classifying
   inside the fold removes the optimism of classifying before the split).
   `calibrateConfidence.ts` recalibrates the reported confidence; see
   [What confidence means](#what-confidence-means-and-what-it-does-not).
5. Evidence-graded contours (`contour/`). Marching-squares contouring,
   density-gated intervals, stitching, styling, confidence-aware smoothing,
   label placement, hypsometric colouring, and a shared feature model that
   exports to GeoJSON, SVG and DXF, with each run graded solid / dashed / gap
   by its supporting confidence.
6. Surface models (`surface/`). A DSM, a CHM, slope in degrees (Horn's
   method) and a hillshade (single-sun or multi-directional, with an
   adjustable sun azimuth/altitude) using the ESRI illumination model
   (`hillshade.ts`); see [How DSM and CHM are generated](#how-dsm-and-chm-are-generated).
   Empty cells stay nodata; nothing is synthesised where the DTM has no
   ground.
7. Trust overlays (`surface/coverageHeatmap.ts`, `surface/confidenceOverlay.ts`).
   The per-cell confidence drawn on the Analyse panel's 2D preview tile and on
   the 3D point cloud ("Coverage" / "Confidence" colour modes): the same
   strong / moderate / weak buckets (`gradeForConfidence`) as a traffic-light
   ramp and as exact Cividis stops for colour-blind-safe reading. Empty cells
   stay transparent (2D) or neutral grey (3D): a hole is never painted as a
   confidence.
8. Georeferenced DEM export (`export/`). The DTM, DSM and CHM are written as
   an Esri ASCII Grid (`demAsciiGrid.ts`) and a Float32 GeoTIFF
   (`demGeoTiff.ts`), bundled by `demPackage.ts` with a `.prj` sidecar (when
   WKT is available) and a README that records coverage, the quality-gate
   outcome and provenance. Empty cells are written as NODATA; CRS/datum
   warnings travel with the package. See [DEM rasters](#dem-rasters).
9. Cross-section profiles (`render/measure/`). A lower-percentile corridor
   estimator (`profileSampler.ts`) and a full-page PDF profile sheet
   (`profilePdf.ts`) with a scaled chart, station/elevation/grade table and
   civil summary. A station reads only corridor returns between the line
   ends; returns past either end are in the corridor but feed no station.

### DEM rasters

The DTM and DSM GeoTIFFs carry the vertical CRS as an EPSG code whose own
unit is the unit of the heights: NAVD88 heights in US survey feet are written
as EPSG:6360, in international feet as EPSG:8228 and in metres as EPSG:5703.
A file with a vertical CRS declares GeoTIFF 1.1 (GeoKey MinorRevision 1),
which GDAL reads as a compound CRS by default. Some sources give no such EPSG
code: no code in that unit, a code the writer has no unit for, an unknown
height unit, a code defined in a different unit, or a depth CRS. Then no
vertical CRS is written, the height unit is kept as the band unit (GDAL
UNITTYPE), and the README says why. The CHM is a height above ground and
carries no vertical CRS; it keeps the height unit as its band unit, for
example US survey foot on a feet scan.

Every raster declares one NoData value: -9999, unless a written height reads
back equal to it as a float32 or as three-place ASCII text. Then the package
uses the first of -99999, -999999 and -9999999 below every height, or the
most negative float32, and the README states it.

## What every result states

Terrain results carry the coverage envelope the analyser walked:

```ts
interface TerrainCoverageMeta {
  coverage: 'full' | 'resident-only' | 'sampled';
  sourcePointCount: number;
  analyzedPointCount: number;
  confidence: number; // 0..100
  warnings: ReadonlyArray<string>;
}
```

The analyser fills these only from data it has, so an analysis never implies
full-cloud certainty when only resident streaming nodes were walked. The
Dataset Intelligence card attaches a streaming caveat ("Analysis is based on
currently loaded data. Results may change as additional points stream.") to
any non-`full` row.

## How DSM and CHM are generated

The DSM (digital surface model) is the top surface (the highest return per
cell, including buildings and canopy), built by `surface/buildDsm.ts`. The CHM (canopy height model) is height above
ground, computed as CHM = DSM − DTM, so it reads ~0 over bare earth and
rises to the structure/canopy height over footprints. The DEM package
writes the measured DSM with its own coverage, so a cell with returns but
no ground still has a DSM value and no CHM value (`packageDsm` in
`surface/topSurface.ts`). A result saved without its top surface falls
back to DTM plus canopy height where both exist, and the package README
says which.

Returns classed as noise (7, 18) are left out of the ground filter and kept in
the DSM and CHM. `surface/noiseFreeSurface.ts` compares the DSM with the same
grid built without noise. The Analyse panel gives the maximum height without
noise, and the package README gives the noise returns read and the DSM cells
they change. With the surface policy `exclude-noise-7-18` (the default is
`all-returns`), the package writes the DSM
and CHM from the grid without noise: a cell that held only noise is NoData,
the DTM and evidence rasters are the same, both GeoTIFFs carry the metadata
items `SURFACE_POLICY` and `SURFACE_RETURNS`, `surface-policy.json` holds the
returns left out by class and the cells that changed or lost their top, and the
ZIP name ends in `-dem-noise-excluded`. The
registered DSM and CHM studies read every return and do not cover that output
when noise changed a cell. A scan with no classes, with classes 0 and 1 only,
or with any point that has no class has no such output, and the option says
why. When noise was read and the DSM cells it changes are known, the README
also counts the returns read with no class.

## Terrain Assessment

`src/terrain/contour/terrainAssessment.ts` reduces a full analysis to one
plain-language verdict shown above the detailed metrics. It is derived
entirely from the quality report, quality score, cell metrics, accuracy
standards and coverage, so it never disagrees with the numbers beneath it.
It has two separate axes:

- Surface Quality: is the terrain surface internally valid? Derived from
  surface metrics only (coverage, interpolation, edge risk, density, ground
  visibility, hold-out RMSE), independent of CRS and vertical datum. A dense,
  clean, well-covered scan with an unknown datum still has good Surface
  Quality.
- Export Readiness: is it georeferenced enough to hand off? Surface Quality,
  further gated by a known CRS and vertical datum.

Surface Quality has four statuses:

| Status | Meaning |
|---|---|
| Good | Surface is internally valid; suitable for terrain workflows. |
| Preview | Suitable for inspection and measurement; additional validation recommended before deliverable use. |
| Limited | Insufficient data quality for reliable terrain products. |
| Blocked | The quality gate blocked it, or there is no usable DTM at all. |

Surface Quality is derived in two passes. A baseline comes from the gate's
surface readiness (ready → Good, previewOnly → Preview, blocked / no usable
DTM → Blocked). Then a set of surface caps can only ever pull the status
*down*: high interpolation, resident-only or sampled coverage, high empty-cell
or edge-risk fractions, and low ground density or ground visibility each cap
the verdict below Good and stay visible in the supporting metrics. A further
"Limited" cap lowers an already weak surface when the score is very low,
several metrics rate poor, or the grid is severely gappy. CRS and vertical
datum do not enter this axis: they belong to Export Readiness.

Export Readiness then gates the Surface Quality verdict on georeferencing: a
Blocked surface blocks export; otherwise it reads Ready only when the surface
is Good and the CRS and vertical datum are both known, else Preview with a
reason naming the gap (a Good surface with no vertical datum reads
`Preview: vertical datum unknown`). DEM, contour and printable-map exports
key off Export Readiness: a good surface with an unknown datum can still be
inspected and measured, and the DEM/map deliverables carry a preliminary
caveat naming the georeferencing gap.

An unknown value is shown as "unknown" with an unknown rating, never as
`0/100`.

## Terrain complexity metrics

The terrain core computes two published complexity descriptors
(`src/terrain/complexity/`), summarised once per run with the heavy core in
the worker (or its main-thread fallback), not at scan attach:

- Vector Ruggedness Measure (VRM): Sappington, Longshore & Thompson
  (2007), *J. Wildl. Manage.* 71(5), doi:10.2193/2005-723. Each cell
  contributes a unit surface normal (decomposed from the existing Horn
  slope/aspect grids); over a moving window of n
  valid cells, VRM = 1 − R/n ∈ [0, 1]. Window: 3×3 cells (Sappington's
  neighbourhood), always stated with its ground-metre size. VRM is
  dimensionless and unit-independent: the same surface in feet or metres
  scores identically. Reported as median + IQR over valid cells, banded
  for display (Low / Moderate / High / Very High) with the numbers always
  alongside the label.
- Topographic Position Index (TPI) and the six-class slope position:
  Weiss (2001), ESRI User Conference poster. TPI is the cell's elevation
  minus its neighbourhood mean; classes come from TPI standardised to the
  neighbourhood SD, with tan(5°) splitting flat from mid-slope on the same
  rise/run slope the rest of the stack uses. Radius: chosen per grid to
  target a ~10 m neighbourhood, clamped to 2 to 10 cells, and the ACHIEVED
  radius is reported in cells and ground metres. TPI is expressed in the
  grid's own Z units (it scales linearly with Z; stdTPI and classes are
  unit-free); the unit is always stated. The summary reports the dominant
  class with its share of valid cells.

VRM is used because surface-area rugosity (Jenness 2004) and TRI-style
total-curvature measures score a smooth, steep plane as rugged. VRM is
slope-decoupled: a constant 45° plane scores ≈ 0 while an alternating surface
with the same face slope scores high. CI checks this with analytic fixtures
(`npm run repro`, metric M5), alongside a hand-computed TPI ridge-crest
check. The arc to chord ratio (Du Preez 2015) decouples slope differently and
is not implemented.

Both metrics carry the standard `TerrainCoverageMeta` fields. Their
confidence comes from data support only (valid-cell fraction × mean window
support, so border truncation and NoData holes lower it), and the summary
takes the more conservative of the two cores' envelopes. Cells with no
coverage are NoData: windows shrink, never wrap, and never invent a
neighbourhood.

When the scan-scaled ground density is below 4 pts/m², the summary attaches: *"point density N pts/m² is
below the ≥4 pts/m² reliability threshold reported for detailed
terrain/vegetation complexity (Münzinger et al. 2022,
doi:10.1016/j.ufug.2022.127637); treat complexity as indicative."* It is a
warning, never a block. LaRue et al. (doi:10.5281/zenodo.6463393) provide
the sensitivity evidence that lidar structural-complexity metrics degrade
with point density.

The Dataset Intelligence "Terrain Complexity" row is
backed by the real VRM band after a run (numeric median and IQR, window and
units in the hover or details; a dash until then). The Analyse panel adds a
derived-metrics line under the Terrain Assessment. The terrain report and
every export's provenance record the metric names, the window or radius in
cells and in ground units, the Z units, the Horn slope/aspect convention note,
the derived confidence and the caveats, worded the same way everywhere.

## Terrain core cache on this device

The heavy half of the pipeline (classification, ground filtering, DTM,
validation, calibration, gate, quality, surface) is computed once as a terrain
core and reused within the session. It is also written to the browser's
origin-private file system, in a directory named `olv-terrain-core`, and
restored from there when the same data is reopened after a reload.

An entry is keyed by a SHA-256 of the analysed position bytes, a
SHA-256 of the per-point classification, the exact core parameters (cell size,
CRS and vertical frame, unit factors, excluded classes, ground filter settings,
hold-out seed, aggregation, sample scale), and the method generation, which is
the `id@version` tag of every registered method whose output is baked into the
core. All four must match. Any mismatch, a failed integrity check on the stored
bytes, or an unreadable payload recomputes the core rather than serving what was
stored.

The key identifies the analysed input, not the file: a different sample of
the same file (stride, resident subset, class exclusion) recomputes.

The store holds at most 512 MiB across all entries. When a write does not fit,
the least recently used entries are removed until it does. Only cores whose
compute took at least one second are written; cheaper ones stay in memory for
the session and are recomputed afterwards. Nothing in this store reaches the
point-cloud tile caches or the source file, and nothing leaves the device.

## What the analysis was built from

A terrain run reads the points the viewer holds, and every artifact states
its coverage (`full`, `sampled` or `resident-only`) in an analysed-basis line.
Points flagged Withheld are left out of the surface and counted, and do not
turn a full read into a sample. When a Withheld-aware recovery rebuilds the
surface from the source file, the status says the source was read again at
the point budget, taking every Nth point, so the surface is still a sample.
When and how the USGS density reference and the accuracy wording are left
out (sample, drawn area, truncated file) is listed on the user page under
[What the analysis was built from](../terrain-intelligence.md#what-the-analysis-was-built-from).

## What confidence means (and what it does not)

The per-cell confidence is fitted to measured error in the scan. Hold-out
cross-validation (`validate/holdoutRmse.ts`) withholds a share of ground
returns and measures the vertical residual at those withheld points.
`validate/calibrateConfidence.ts` then fits a monotonic map from the
heuristic confidence to that measured reliability. On measured cells the
percentage is the fitted share of held-out points within the vertical
tolerance; on interpolated cells it is a model-based support score that is
not checked against measured error. An NVA/VVA-style
vertical statistic (1.96 x RMSEz on the internal hold-out, not ASPRS
checkpoints) is reported via
`validate/verticalAccuracy.ts`.

The blocked hold-out RMSE carries a 95% confidence interval from a bootstrap over
the scored blocks. With only one scored block, a disabled bootstrap, or no held-out
points, no interval is computed. The Analyse panel and the report then show
"Confidence interval unavailable" with that reason and keep the point RMSE. They do
not print the RMSE as both endpoints.

The measured-cell reliability (`validate/reliabilitySplit.ts`,
`olv.validation.reliability-wilson@2`) is the share of held-out residuals on
measured cells within the tolerance, which is the hold-out RMSE. Its Wilson
interval, set at a nominal 95%, is a diagnostic and uses an effective sample
size: the binomial variance
divided by the variance of the share, which sums the covariance of the
within-tolerance indicator over pairs of held-out points in distance classes
up to the first class with a non-positive sum, at most a quarter of the
shorter side of the area. Coverage was tested against a protocol fixed before
the method was written
([holdout-interval-coverage-protocol.json](../validation/holdout-interval-coverage-protocol.json)).
On its held-out synthetic scenes the interval held the true share in 350 of
600 trials (58%), short of the 559 required; on the development scenes, 476 of
500 (95%). The held-out scenes vary in residual scale across whole scans, which
one scan cannot show, so the interval is narrower than nominal there. The
hold-out RMSE itself is unchanged.

Confidence does not mean survey certification. It is a data-quality
estimate fitted to the returns the analyser walked. It does not stand
in for a licensed surveyor, a ground-control network, datum validation or
regulatory acceptance, all of which are out of scope. Treat terrain products
as preview unless you have independently validated them against survey-grade
data and procedures.

The DTM itself is not drawn as a surface in the scene; it appears as the 2D
preview tiles in the Analyse panel and as the exported rasters. For how each
terrain product is validated, see
[validation/terrain-validation-matrix.md](../validation/terrain-validation-matrix.md).
