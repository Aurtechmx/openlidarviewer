# Known limitations: OpenLiDARViewer 0.7.3-alpha.1

**This is a development cut on the way to v0.7.3.** It has no tag, no DOI
and no publication date, and its figures follow the current source. The
published record of v0.7.2 is
[KNOWN_LIMITATIONS_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/KNOWN_LIMITATIONS_v0.7.2.md) and does not change.

This page lists what the measured values do not show and what this release
does not do. Every cap, refusal and format rule is in
[limitations.md](../limitations.md#detailed-limits); the refusals and caps of
each file format are in
[supported-formats.md](../supported-formats.md#format-limits-and-refusals).

## What the measured values do not show

### Ground from the ground filter

The ground filter rejects ground on curves: on a synthetic rolling scene it
kept 69.0% of the ground. Its figures come from synthetic scenes, not survey
data, so a terrain run whose ground came from the filter is graded Preview, not
Good; runs on the producer's class 2 keep Good. The figures and a comparison
with PDAL's `filters.smrf` (agreement, not accuracy) are in
[results-ground-filter-truth.json](../../validation/cross-implementation/pdal-pipeline/results-ground-filter-truth.json)
and [cross-implementation.md](../validation/cross-implementation.md).

Auto-classify finds ground, vegetation and buildings only, with buildings from
a height and roughness heuristic. Its result is not survey-grade.

### Hold-out statistics

The hold-out RMSE describes a surface rebuilt from the training returns on the
delivered grid, not the delivered cells themselves. The measured-cell
reliability interval is a diagnostic: a Wilson interval set at a nominal 95%. On
synthetic scenes it held the true share in 350 of 600 held-out trials (58%) and
476 of 500 development trials (95%), so it is narrower than nominal. The
protocol and results are in
[holdout-interval-coverage-protocol.json](../validation/holdout-interval-coverage-protocol.json)
and `docs/validation/evidence/holdout-interval-coverage-*.json`.

### Volumes

A step inside one cell can shift the volume high or low by up to one cell width
times the step along its length, and points clustered on one side of a sloping
cell shift its median height. With a known base the ± band is a 68% interval for
independent height noise and curvature inside a cell: it covered the true volume
in 1,203 of 1,800 held-out synthetic trials (66.8%) against a nominal 68.3%, and
in 123 to 150 of 200 on each of nine surfaces. It leaves out spatially
correlated noise and steps or creases inside a cell, and its base-height term is
a heuristic, so with the fitted base of the lasso and polygon tools it is a
diagnostic. See
[volume-band-curvature-results.json](../validation/volume-band-curvature-results.json).

### Change detection

The app has no general registration tool. Epochs in the same horizontal CRS are
compared as supplied, so misregistration shows as change. No vertical offset
between epochs is removed unless the user asks, so by default a datum
difference or sensor bias shows as change everywhere. A comparison run with a
Keep-inside clip box over ground the user marks stable gives the median, NMAD
and mean difference there when at least 30 cells are measured in both epochs.
Remove the stable-ground offset (off by default) subtracts that median from
every compared cell and computes the classes and totals again. The app does not
test whether that ground is stable, and its NMAD does not enter the level of
detection.

The level of detection follows Wheaton et al. (2010) without a term for
registration, which is not measured. Each epoch term is a hold-out
RMSE, including the epoch's own bias, not checkpoint accuracy. A cell height is
the median of its returns, not the height at the cell centre. On a slope, two
surveys that sample different parts of the cells can therefore show a gain or
loss with no change of the ground. On a 0.15 slope sampled at every 0.25 m, a
shift of 0.19 m between the samples gives 28 mm in every cell.

### Checkpoints

The checkpoint figures describe this terrain at these checkpoints and are not a
survey accuracy class. The pooled figures include checkpoints on interpolated
cells, whose differences describe the interpolation as well as the ground; the
dialog adds the figures over measured cells when 20 or more checkpoints lie on
them. The coordinate system and vertical reference of a checkpoint CSV are not
read, and for LandXML a projection or zone confirmed wrongly is not detected.
See [checkpoints.md](../methods/checkpoints.md).

### Reference terrain, line of sight and terrain checks

A difference from a reference terrain compares two surfaces and is not an
accuracy figure for either. The raster must have the cell size, cell edges,
coordinate system and vertical reference of the terrain, because nothing is
resampled. Line of sight is experimental: it uses one height per grid cell,
leaves out Earth curvature and refraction, and has not been compared with
observations. In Inspect terrain, level 0 means no reason was found, not that
the surface is verified, and the height step search has been tested on made
grids only. A repeated analysis or a terrain replay that matches shows that the
result repeats, not that it is accurate.

### Interiors and floor plans

Floor plans are experimental, for orientation, and not for construction. The
settings that fit the walls were chosen on one scanned two-storey building.
Compared with a model of that building, 91 to 92% of the drawn wall area lay
within 10 cm of a wall, and 84 to 88% of the wall length was drawn. Of its 42
doors and windows, 21 were found, and 13 openings were drawn where the model has
none. Other buildings can give other figures, so the confidence of such a plan
reads Unrated.

Levels are counted from the heights where points gather. A mezzanine, a dropped
ceiling or high racks can count as a level, and floors less than 2.2 m apart
count as one. An interior with no clear ceiling and a second floor-like surface
gets no level buttons. A walled courtyard within about 0.4 m of the floor can be
listed as a room. The cases are in
[usage.md](../usage.md#space-and-object-scans).

### Coordinates

Positions are 32-bit floats around a local origin, so their step grows on wide
scans (about 16 mm at 200 km). A figure whose error bound passes 10 mm is
withheld in the panel and every export. Multi-layer mounting is enabled for layers
that declare the same projected CRS, and a placement whose 32-bit step would
pass 1 mm is refused.

KML and GeoJSON exports apply the EPSG transformation to WGS 84 that PROJ
9.8.1 selects for the scan's datum at each point, and state the code and
published accuracy, 1 to 8 m. Except NAD83 to WGS 84 (2) and (3), for the
western Aleutian Islands and Hawaii, these are null transformations: the
coordinates are unchanged and differ from WGS 84 by about 1 to 2 m, more each
year for a datum fixed to its plate. A point outside every area of use is not
transformed, and the export says so. Scans on British National Grid, CH1903+ /
LV95 and S-JTSK / Krovak East North take one fixed shift at every point. The
export names it with its published accuracy, 1 or 2 m in the country it is made
for; elsewhere the accuracy is not known. OLV has no geoid model.

Measure gives no lengths, areas or volumes on Web Mercator, World Mercator
(EPSG:3395), PDC Mercator (EPSG:3832) and Mercator 41 (EPSG:3994). Mercator
grids made for one area, such as EPSG:3000 to 3002, are measured. Any other, the
Caspian Sea grid (EPSG:3388) included, is measured only where its scale at the
scan is within 1% of true scale. A GeoTIFF that names its Mercator conversion by
code alone is not recognised and is measured as it is, so compare a known
distance first.

Compass, hillshade, sun shading and aspect azimuths are measured from grid north. The view cube, Sun shading and the Relief (hillshade) tile state the
angle to true north at the scan centre, and a distance bearing gives its bearing
from true north beside the grid one. A geographic, local or unknown CRS, a Y-up
scan, a projected CRS with neither a projection definition in OLV nor a WKT
whose projection OLV reads, a unit in the file that contradicts the EPSG code,
or a place that cannot be in the UTM zone gets no figure, with the reason.

### Up axis of PLY and OBJ files

A PLY or OBJ with no coordinate system does not state which axis is up, so OLV
reads it from the points. A wall scanned without ground can be read on its side.
A tree, a pole or a smooth object without ground, or a room square to the axes
whose narrow side is less than about 1.6 times its height, can stay unclear, and
Y is then used. A narrow corridor or a closet square to the axes can be read on
its side or stay unclear. Check the Up axis row of Layer Health before you measure, and set
the axis under Coordinate system when it is wrong.

### Storage history

The scan report's Storage history row tests a fixed set of earlier storage
grids. "None detected" means none fitted, not that no earlier grid exists, and
its p-values are model figures, not calibrated probabilities.

### Flow Pulse and Terrain Access

Flow Pulse is topographic D8 routing, not a rainfall-runoff, infiltration or
flood model; its peak flow is a rational-method estimate. Terrain Access is a
geometry screening, never a safety guarantee, and it never calls a route safe
or passable. See [terrain-flow-pulse.md](../terrain-flow-pulse.md) and
[terrain-access.md](../terrain-access.md).

## What this release does not do

- An image is not reprojected when either CRS has no definition in OLV, when
  OLV does not know its datum, as for CH1903+ / LV95 (EPSG:2056) and S-JTSK /
  Krovak East North (EPSG:5514), or when OLV carries no transformation for the
  datum pair: NAD27 or CGCS2000
  against another datum, NAD83 against NAD83(2011), and NAD83, NAD83(2011) or
  GDA94 against a datum other than WGS 84 (or GDA2020 for GDA94). Against
  WGS 84 most of the transformations are null, so the datum difference, about
  1 to 2 m, stays in the image. Between GDA94 and GDA2020 the distortion model
  is not applied.
- Only one streamed source is open at a time. A COPC, EPT or 3D Tiles source
  closes the static layers. A large local LAS or LAZ streamed from disk keeps
  them, but is not lined up with them, and a terrain run does not read it.
- Check a receipt, Repeat analysis, Analyse by boundary, Read from the file and
  Open editable copy work on a COPC scan. Analyse by boundary also needs it to
  be in a WGS 84 UTM zone. On EPT and 3D Tiles they are refused
  or not offered.
- An editable copy holds a clip of the scan, has to fit in the memory of the
  device, and is lost when the tab closes unless it is saved or exported.
- The Inspect card lists Extra Bytes for LAS, LAZ and COPC points, not for a
  large LAS or LAZ streamed from disk, EPT or 3D Tiles.
- The terrain replay of a review package compares heights exactly. Browsers can
  round the last digit differently, so a difference found in another browser
  does not by itself show that the inputs were changed.
- An image layer opened from a web address must be in the scan's coordinate
  system, and is not saved in a session or a review package.
- Some areas and volumes whose boundary passes through or winds round a pole are
  written with no geometry in the GeoJSON and KML exports. The cases are in
  [limitations.md](../limitations.md#longitude-and-latitude-exports).
- Flow Pulse and Terrain Access have not been benchmarked on a phone or
  tablet.
- Observatory is a preview. No-return evidence comes only from structured
  scan grids that are even in angle, and no maximum range is read, so a no-return ray never marks
  space as empty. A grid whose columns with returns fit more than one angular step gives none. A
  direction that an E57 file stores without a range is not read.
- Classic sheets, the scan report, any report not listed under Language in
  [usage.md](../usage.md#sheet-options), every data file and the app itself are
  in English.
- The automated tests do not cover macOS, Android or ChromeOS browsers, or real
  touch devices.

## Source code

`src/main.ts` is 3,686 lines and `src/render/Viewer.ts` is 5,427, as recorded
in `docs/validation/monolith-size-baseline.json`.
