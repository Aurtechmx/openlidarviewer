# Terrain Intelligence

Terrain Intelligence builds a bare-earth terrain model (DTM) from the ground
returns in a scan, says how far each part of it can be trusted, and offers
contours, surface models and georeferenced exports from it. It grades data
quality and fitness for use; it does not certify a survey.

The pipeline, its file map and its methods are in
[methods/terrain-intelligence.md](methods/terrain-intelligence.md).

## What the Analyse panel shows

Open the Analyse panel from the Analyse button in the tool dock. It shows, top
to bottom:

- a Terrain Assessment with two verdicts, Surface Quality and Export
  Readiness, a 0 to 100 quality score, a one-line reason and the supporting
  metrics;
- readiness indicators, the coverage mode and per-cell confidence;
- surface models: a DSM (digital surface model), canopy height (CHM), slope,
  and a hillshade with an adjustable sun and click-to-sample;
- exports: graded contours (GeoJSON, SVG, DXF), a printable map sheet, and a
  DEM package (Esri ASCII Grid and GeoTIFF).

DEM and contour exports follow Export Readiness, not Surface Quality alone.

The Inspector also has a Dataset Intelligence card with Point Density, Terrain
Complexity, Ground Visibility, Streaming Coverage and Terrain Confidence rows.
It is a quick summary from the file header and the loaded points. It does not
classify ground, and it shows a dash when it has no signal.

## How the DTM is built

1. Ground classification. A Simple Morphological Filter (SMRF) separates
   ground from non-ground returns. Where the file already carries
   classification, non-ground classes can be excluded directly.
2. Gridding. Ground returns are gathered onto a regular grid. A cell with no
   ground return stays empty: no height is invented.
3. Confidence. Each cell gets an elevation, a 0 to 100 confidence, where its
   value came from, and how far it was interpolated. Empty cells are filled
   from their neighbours, and a measured cell, an interpolated cell and an
   empty cell are always told apart.
4. Validation. A share of the ground returns is held out, and the DTM is
   checked against them. Ground classification is re-run without the held-out
   points, so a held-out point never helps decide whether it is ground.

## Surface models

The DSM is the top surface: the highest return in each cell, buildings and
canopy included. The canopy height model (CHM) is DSM minus DTM, so it reads
about 0 over bare earth. A cell with returns but no ground has a DSM value and
no CHM value. Slope and hillshade come from the same grid. Empty cells stay
empty in every product.

The DSM and CHM keep returns classed as noise (7, 18). When noise
changes an above-ground height, the Analyse panel gives the maximum without it.
The DEM package option Leave out classified noise (7, 18), off by default,
writes both without those returns.

The Coverage and Confidence colour modes paint the point cloud from the DTM's
per-cell confidence, as a traffic-light ramp or as a colour-blind-safe Cividis
ramp. An empty cell is never painted as a confidence.

## Terrain Assessment

Terrain Assessment gives one plain-language verdict, derived from the figures
below it, so it never disagrees with them. It has two separate axes.

Surface Quality asks whether the surface is internally valid. It uses
coverage, interpolation, edge risk, density, ground visibility and hold-out
error. It does not depend on the CRS or the vertical datum.

| Status | Meaning |
|---|---|
| Good | Surface is internally valid; suitable for terrain workflows. |
| Preview | Suitable for inspection and measurement; additional validation recommended before deliverable use. |
| Limited | Insufficient data quality for reliable terrain products. |
| Blocked | The quality gate blocked it, or there is no usable DTM at all. |

A baseline verdict comes from the surface checks; caps can only lower it. High
interpolation, sampled or partial coverage, many empty or edge cells, and low
ground density or visibility each keep the verdict below Good, and the
supporting metrics show which one did.

Export Readiness asks whether the result is georeferenced enough to hand off.
It reads Ready only when Surface Quality is Good and both the CRS and the
vertical datum are known. Otherwise it reads Preview with the reason, for
example "Preview: vertical datum unknown". A Blocked surface blocks export.
DEM and map deliverables made at Preview carry a caveat naming the gap.

An unknown value is shown as "unknown", never as 0/100.

## Terrain complexity

Each run also reports two published complexity measures:

- Vector Ruggedness Measure (VRM), from Sappington, Longshore and Thompson
  (2007). It runs from 0 to 1, does not depend on units, and does not score a
  smooth steep slope as rugged. It is shown as a median and spread with a Low,
  Moderate, High or Very High band, and the window size in ground metres.
- Topographic Position Index (TPI) and a six-class slope position, from Weiss
  (2001). TPI is in the grid's own height unit. The radius used is shown in
  cells and in ground metres.

Both state their coverage and a confidence from data support. When ground
density is below 4 points per square metre, the summary warns that complexity
is indicative (Münzinger et al. 2022). The warning blocks nothing.

The Dataset Intelligence Terrain Complexity row shows the VRM band after a
run. The terrain report and the export provenance give the metric names,
window sizes, units and caveats.

## Results are cached on this device

The heavy part of a terrain run is saved in the browser's private storage on
this device, up to 512 MiB, and reused when you reopen the same data. It is
recomputed whenever the analysed points, classes or settings differ. Nothing
in this store leaves the device.

## What the analysis was built from

A terrain run reads the points the viewer holds, so its basis is stated
wherever a result appears. The coverage is full, sampled (a display sample) or
resident-only (the streaming set in memory). Every result prints an analysed
basis line such as "2,899,049 of 47,170,656 points (display sample);
whole-dataset support not claimed". Points flagged Withheld are left out and
counted, and do not turn a full read into a sample.

The USGS ground-return density reference is not stated when the coverage is not
a full read, or when points are missing for a reason other than Withheld. The
Analyse panel, the contour map sheet, the terrain report and the export
provenance leave it out. The map sheet prints "not stated on a sample" in its
place, titles the accuracy block "Hold-out accuracy (preview)", and says the
figures come from a sample of the points.

A drawn-area run (Analyse this area, or Analyse the clip box from the file) is
not called a sample, because it reads every point in the area. The density
reference reads "not stated for a drawn area", and the Classic map sheet's
accuracy note reads "Figures are from the drawn area only".

On a truncated file whose points read were all analysed, the density reference
reads "not stated on a truncated file" and the note "Figures are from the
points read of a truncated file". When a sample of them was analysed, they read
"not stated on a sample of a truncated file" and "Figures are from a sample of
the points read of a truncated file". The Light and Dark map sheets read "not
stated, see analysed basis".

## What confidence means (and what it does not)

Per-cell confidence is calibrated against measured error rather than asserted. The
held-out ground returns give a measured vertical error, and the confidence is
adjusted to match it, so a cell's percentage reflects the chance that its
elevation is within the measured vertical tolerance. An NVA/VVA-style vertical
statistic (1.96 x RMSEz on the hold-out, not on ASPRS checkpoints) is reported
beside it.

The hold-out RMSE carries a 95% confidence interval. With only one scored
block, or no held-out points, no interval is computed. The panel and the report
then show "Confidence interval unavailable" with the reason, and keep the RMSE
itself.

Confidence is a data-quality estimate from the returns the analysis read,
and it is not a survey certification. It does not replace a licensed surveyor, a
ground-control network, datum validation or regulatory acceptance. Treat
terrain products as preview unless you have validated them against
survey-grade data and procedures.

## Limits

- Contours are drawn in the 3D scene as their own layer. The DTM itself is not
  drawn as a surface; it appears as 2D preview tiles in the Analyse panel and
  in the exported rasters.
- Hold-out figures are internal checks on withheld ground returns, not a
  survey accuracy statement.

For how each terrain product is validated, see
[validation/terrain-validation-matrix.md](validation/terrain-validation-matrix.md).
