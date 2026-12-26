# Coordinate precision

OpenLiDARViewer keeps positions on georeferenced scans at millimetre-class
precision for a normal survey scan. Measurement is for visual inspection, not
survey-grade output, unless you have validated the workflow against
survey-grade data and procedures.

The method, the code paths and the tests behind this page are in
[methods/coordinate-precision.md](methods/coordinate-precision.md).

## How positions are held

A file stores coordinates in its own CRS, often in the millions of metres.
When a scan loads, the viewer picks a local origin near the scan, subtracts it
at full (64-bit) precision, and keeps the small remainder as a 32-bit float.
The origin itself stays at full precision.

Point inspection adds the origin back and reports world coordinates to the
millimetre. Measurements between two points on the same scan are taken from the
local positions, and both ends share one origin, so the distance stays precise.

Annotations are stored against the scan, so they stay in place when a session
is reloaded or when streaming refines the view.

## Units

Distances are shown in metres when the scan's linear unit is known. A scan in
international feet or US survey feet is converted to metres before display
(1 international foot is 0.3048 m; 1 US survey foot is 1200/3937 m).

## Wide scans

A 32-bit float has a fixed number of significant digits. The further a point
sits from the local origin, the larger the smallest step between positions it
can hold. On a small scan this step is far below a millimetre. On a very wide
scan it can reach centimetres.

The viewer measures this step and grades it:

| Grade | Worst-case step | What it means |
|---|---|---|
| Fine | 1 mm or less | No coarser than the millimetre quantization of the file itself. |
| Coarse | over 1 mm, up to 10 mm | Coarser than the file, still inside a 1 cm accuracy class. |
| Unusable | over 10 mm | The step alone uses up a 1 cm accuracy budget. |
| Unknown | no linear unit | The step has no length, so it is not graded. |

On a metre grid the step stays fine while the scan reaches less than about
16 km from its origin, and passes 10 mm at about 131 km:

| Extent | Worst-case step | Grade |
|---|---|---|
| 1 km | 0.06 mm | Fine |
| 10 km | 0.98 mm | Fine |
| 20 km | 1.95 mm | Coarse |
| 100 km | 7.81 mm | Coarse |
| 200 km | 15.63 mm | Unusable |

A tile placed in a shared project frame is graded by its distance from the
project anchor, not by its own size.

## What you see

The Scan Report shows an In-memory resolution row with the worst-case and
typical step and the grade. A grade other than Fine shows as a warning. The
Advanced report adds the axis, distance and origin the figure was computed
from. With no known linear unit, the step is shown in source units and not
graded. The streaming Scan Report does not show these rows yet, but terrain
deliverables still measure the step on streamed scans.

A measured figure whose positions cannot carry it within 1 cm along the axes
it uses is withheld, with the reason, in the Measure panel, the scene labels
and every export. A figure along a finely held axis of the same scan is still
given. To measure it, load a smaller tile of the source, or a COPC file.

## Files that store 32-bit coordinates

A binary PLY or PCD, a single-precision E57, a PNTS tile, a glTF and some EPT
datasets can store each coordinate as a 32-bit float. At easting 400000 such a
file stores positions 0.031 m apart, and at northing 3200000 0.25 m apart. OLV
reads the step at the coordinates the file holds, per axis, and uses the coarser of that step and the in-memory one when
it decides whether a measured figure can be given. A figure withheld for this
reason says that the file stores 32-bit coordinates: a smaller tile of it holds
the same steps, so measure on a version with 64-bit or scaled integer
coordinates (LAS, LAZ, COPC, a PLY with `double` coordinates).

A step over 1 mm is shown as Stored position step on the Project ready card and
in the Scan Report, as a warning over 10 mm. Coordinates of a few hundred
metres are stored in steps under 0.1 mm, so a local scan is measured as finely
as its points allow, and so is a file stored about a survey origin that it declares
(RTC_CENTER, a pose, a node translation).

Terrain analysis reads the same step, taking the coarsest of the scans in the
run. When it passes 10 mm on any axis the surface is graded Preview at best, its
exports are marked exploratory, and the reason states the step in the scan's
unit and in metres. The terrain products list grades Measurements as Preview
too, because figures along a coarse axis are withheld. The DEM README, the
GeoTIFF metadata
(`SOURCE_COORDINATE_STEP`), the JSON provenance and the terrain report state it
too. The run and the export are not refused, because a smaller tile of the file
holds the same steps. On a Web Mercator scan the metres are ground metres at the
scan's latitude.

A converted or quick export of such a scan states a source step over 1 mm: in
the LAS text description, in the comment lines of XYZ, ASC, PLY and OBJ, in the
text file beside a CSV, and in the summary of the Export panel. The scale of a
LAS file does not show it: a LAS at 0.001 m scale can hold points 0.25 m apart.
The app reads this text back from a LAS, LAZ, XYZ, ASC, PLY or OBJ file and
applies the same limits. It does not read the text file beside a CSV, so a
reopened CSV is not limited by the step. The text of a source on Web Mercator,
World Mercator, PDC Mercator, Mercator 41 or another Mercator grid more than 1%
off true scale at the scan gives the step in grid units, because the ground size
of a unit varies with latitude.

In both cases the axis named is the one in the source file, which on a Y-up
source is not the axis of the output. In degrees the metres are the largest the
step can be on the ground. With no known unit the step is given in units, without
metres, and the 10 mm limit is applied to the number.

## When a deliverable is refused

Terrain deliverables are refused when the worst-case in-memory step is above
10 mm.
That covers the contour map PDF, the four contour vector formats, the DTM
raster, the deliverable package and the terrain intelligence report. The
refusal states the measured step, the axis and distance it came from, and the
10 mm budget.

To get the deliverable, tile the dataset into smaller extents, or load it as
COPC so each region streams near its own local origin, and run the deliverable
per tile.

A scan with no known linear unit is not refused by this rule. Metric claims on
such a scan are blocked earlier, by the unit check.

## LAS export

A LAS export keeps the source file's scale and offset where they can hold the
data. Records come back unchanged out to a distance from the origin set by the
scale: 1,024 m at a scale of 0.0001, 16,384 m at 0.001, and 131,072 m at 0.01.
Past that distance the scale and offset are still written, and the file's text
description says how many steps the records can differ from the source.

## Limits

- Reprojection happens only on export, never for display. X and Y are
  transformed and Z is unchanged. A move into or out of NAD27 is refused.
  Scans in different CRSs are shown at the offsets they have on disk; to align
  them, use a tool such as PDAL, GDAL or PROJ.
- On a scan in degrees, every measurement except a height is marked "not a
  distance" and withheld from exports, and Auto-classify refuses to run.
  Terrain analysis runs at the ground scale for the scan's latitude and refuses
  a scan beyond ±89°. No geodesic distance is computed.
- The vertical reference is shown and written to LAS 1.4 and DEM GeoTIFFs where
  EPSG has a code for it. A depth-positive-down reference is refused by the
  elevation workflows. No geoid model is applied, so ellipsoidal and
  orthometric heights are not converted into each other.
- Wide-scan quantization is measured, graded and refused past 10 mm, but not
  removed. Positions stay 32-bit floats.
