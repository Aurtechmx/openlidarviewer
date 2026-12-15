# Known limitations: OpenLiDARViewer 0.7.3-alpha.1

**This is a development cut on the way to v0.7.3.** It has no tag, no DOI
and no publication date. It starts as a copy of the v0.7.2 document and
carries the live figures of the tree; the published record of v0.7.2 is
[KNOWN_LIMITATIONS_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/KNOWN_LIMITATIONS_v0.7.2.md) and does not change.

## Data and formats

### Withheld points

Terrain analysis, both volume tools, the profile tools, point density,
elevation comparison and feature extraction leave Withheld points out. Each
records how many points it read, left out and analysed. Fill unclassified
points and Compare ground methods leave them out of the ground they build.

Auto-classify, registration, measurement, the health check and the Process
Studio spacing probe read Withheld points like any other return. Overlap points
are always kept. Where the flags cannot be read, as on a voxel-reduced load,
the Withheld count is recorded as unknown. Producers generally set Withheld on
overlap points culled in flight-line merging, so on conforming files the two
groups of tools above read different point sets.

### Flags after clipping and downsampling

Clipping keeps the classification flags. Voxel downsampling leaves them
undefined, because one centroid can stand for both Withheld and ordinary
returns. A reduced-view LAS export writes the flag byte as zero; the
source-faithful export reads the file again and keeps the flags. An EPT
dataset with no `ClassFlags` dimension in its binary schema has no flags,
which reads as absent rather than as zero.

### Class names when the point format is unknown

LAS, LAZ and COPC declare a point format, so their class names are exact. PLY,
E57, PCD, point lists, EPT and 3D Tiles declare none. For them, the codes whose
meaning differs between the legacy and extended tables (8 and 10 to 22) show
both readings. A profile legend that mixes sources of both tables does the
same.

### Clear classes and Auto-classify

Clear classes and Auto-classify change the working classes in the viewer, not
the file. Reopening the scan brings back the file's classes unless a session
saved afterwards restores them. Streaming COPC and EPT scans cannot be cleared
or auto-classified.

Undo keeps at most 50 steps or 128 MB per scan, dropping the oldest first.
Restore earlier classes brings back the codes held before the first clear or
auto-classify, hand edits included, so it can differ from the file.

Auto-classify finds ground, vegetation and buildings only, with buildings from
a height and roughness heuristic. It does not find wires, poles, water, bridges
or noise, and its result is not survey-grade.

The classification provenance written into LAS, XYZ and ASC files is text that
most GIS tools do not show. The measurement CSV carries only the "Classes
edited in app" line, and the PNG image carries none. Hand edits are stated for
the whole file, not per point.

The quick CSV carries no CRS code; the quick XYZ does, in its `# crs:` line. A
geographic quick CSV names its columns `lon`, `lat` and `z`, so it reopens as
degrees, but its CRS reopens as unknown.

### Truncated files

A LAS, PTX or PTS file that ends early opens with the records it holds and
reads "Truncated: N of M points read". A truncated LAZ is not marked partial.
A PTS with no count line has no declared total to compare against.

In a PTX, a short block followed by a valid block header ends at that header,
and the file reads as partial. Reading stops at the first short block whose
following lines cannot be read as a header, and the rest of the file is not
read.

### PTS and PTX colour and intensity

In a PTS or PTX file, RGB 0,0,0 is read as no colour, as the format defines.
Black in other formats stays black. A PTS whose colour values are all whole
numbers up to 1 is read as 0 to 255, with a warning; there is no setting to
choose the other reading. A PTS whose rows switch between the six-column
(x y z r g b) and seven-column (x y z intensity r g b) layouts is refused with
the point named.

PTX records without RGB in a file where others have it are marked as having no
colour. PLY and LAS 1.2 then drop colour for the whole file unless you allow a
reduced copy; LAS 1.4 keeps it. PTS and PTX intensity is drawn shifted or
scaled where the display needs it. The measured values are kept for ASC and
LAS 1.4, and LAS 1.2 needs a reduced copy.

### Point lists (XYZ, CSV, ASC, TXT)

A point list that names no columns is read as x, y and z from its first three
columns, so a leading id column cannot be detected. A header the viewer cannot
map, or a first line of words that could be a title, is read by position with
a warning that names the line. A first line of numbers only is read as a
record.

A unit in a column name (`x_ft`, `elevation_m`) is not read; the file is
refused. Two comment or `# columns:` lines that map the columns differently
are refused with both lines named. After rows of data, a `# columns:` line or a
header row that reads the columns in another order or meaning is refused with
the line named; a repeated identical header is skipped. Appended OpenLiDARViewer
XYZ exports whose parts declare different coordinate systems, vertical
coordinate systems or vertical units are refused; split the file and open each
part on its own. A change of column meaning with no header line cannot be
detected.

Projected x and y are chosen before longitude and latitude, and only by column
name, so projected values under `lon` and `lat` are read as given. A longitude
and latitude pair is recorded as degrees with an unknown CRS and no datum. A
file that names no columns is never recorded as degrees.

Records with empty tab fields that fit neither the header nor the first record
are refused. A file with no header whose records all have an empty field is
refused too.

### Compressed LAS and archives

A `.las.gz` is decompressed in the browser and held whole, so one whose LAS is
larger than 1 GiB is refused. Extract it and open the LAS, which streams from
disk. A gzip file holding anything other than LAS or LAZ, and files inside zip
or tar archives, are not opened.

### E57 files

An E57 is decoded whole in memory under a 2,000,000,000-byte ceiling, so a file
of about 900 MB or more is refused on every device. A smaller file that does
not fit the device's memory opens as a strided sample, and the scan report says
so. Convert larger E57 files to LAS, LAZ or COPC.

A scan stored only in spherical coordinates is converted and placed by its
pose. A scan with neither complete Cartesian nor complete spherical coordinates
is skipped with a warning. Its records stay in the declared total, so the cloud
reads as part of the file.

### E57 intensity, missing values and time

E57 intensity is normalised to 0 to 65535 per scan and is not calibrated
reflectance. A float field with no limits is scaled when every value lies from
0 to 1 and kept raw otherwise. Where the 16-bit scale cannot hold the measured
values, LAS 1.4 keeps them in a `source_intensity` field and LAS 1.2 needs a
reduced copy.

Colour or intensity that a file flags invalid, or that only some merged scans
carry, is masked per point. LAS 1.4 marks it in `intensity_valid` and
`rgb_valid` fields. LAS 1.2, PLY and OBJ drop the channel for the whole file
after you allow a reduced copy. Classification missing from some merged scans
becomes class 0. Return numbers and normals that only some scans carry are
dropped.

Per-point time becomes adjusted standard GPS time only for scans that declare
an acquisition start. Other scans get GPS time 0 marked invalid and keep their
offsets in a `time_offset_s` field. Their point source ID is then the scan
number. ASC, XYZ, CSV, PLY and OBJ have no time column, so exporting a file
with point time to them needs a reduced copy. This also applies to LAS, LAZ and
COPC files with GPS time.

### PLY vertex properties

A PLY opens with position, colour, normals, intensity and classification. An
alpha below fully opaque, and any other vertex property (a custom scalar, a
list, texture coordinates), is not kept. The open names it, and every export
is refused until you allow a reduced copy. Intensity or classification values
outside the store's range are kept only by LAS 1.4, as extra bytes.

### glTF, GLB and PLY loader limits

A glTF or GLB is refused when its node graph repeats a node or is deeper than
256 levels, when zero-filled accessors would pass 96 MB, or when it would pass
the vertex cap. It is also refused when its selected scene is empty, or when it
uses GPU instancing (EXT_mesh_gpu_instancing). Export it again with the
instances expanded to separate mesh nodes.

A skinned mesh opens in its file pose, and animations are not played. It is
refused when a vertex uses more than four joints, its weights or inverse bind
matrices are invalid, its joint hierarchy is not a tree, or the skinned mesh is
Draco-compressed.

A PLY is refused when its header is longer than 64 KiB, an element has records
but no properties, or its body cannot be read through the last vertex. An
ASCII PLY is refused when a body line holds more or fewer values than its
element declares, or the body holds more or fewer records than the header.

### Draco-compressed glTF and GLB

Measurements inherit the position quantisation step the Draco exporter chose,
and the app does not report that step. Only positions, normals and vertex colours are decoded, so every
decoded vertex opens, used by a triangle or not.

A compressed primitive is always decoded, even when the file also carries an
uncompressed copy. Decoding cannot be cancelled, and the decoder's working memory is not bounded
by the app. Draco 3D Tiles point tiles (PNTS) and meshopt-compressed glTF are
refused.

### PTX registrations

A PTX whose registration transform is not affine, or whose rotation is singular
or nearly so, is refused as a whole with the block named. Correct the transform
in the scanner software and export again. A transform that cannot be parsed
loads that block in scanner coordinates with a warning.

### Fixed caps on E57, PCD, EPT, COPC and remote URLs

A file past one of these caps is refused, or its hierarchy is read only up to
the cap, with the cap named.

- E57: an XML section above 64 MiB, deeper than 256 levels, or with more than
  200,000 elements or 400,000 attributes. A file of about 8,000 scans fits.
- PCD: invalid SIZE or COUNT entries, a binary body shorter than its POINTS,
  header keys not at the start of a line, and coordinates that cannot be read
  at full precision. An ascii body with fewer rows than POINTS opens as
  truncated, and one with more rows opens with all of them and a warning. An
  ascii x, y, z, intensity or label value that is not a whole number token
  (`6ft`, `6,125`) is excluded with a warning; colour values are read as the
  PCD reader gives them. Alpha in a packed `rgba` field is not kept.
- EPT: a hierarchy above 2,000,000 nodes is read up to that point, and a schema
  above 64 attributes is refused. An X, Y or Z scale of zero or less, and
  bounds that do not overlap the root cube, are refused.
- COPC: a hierarchy entry for a data node larger than 128 MiB is dropped.
- Remote URLs: single-label hosts, private-network suffixes and private,
  loopback or reserved IP literals are refused. A public name whose DNS points
  at a private address is not refused, because the address is not known before
  the request.

### Streamed sources

Only one streamed source (COPC, EPT or 3D Tiles) is open at a time. Opening one
closes the open stream and every static layer, and opening a static file closes
the stream. A local LAS or LAZ too large for memory streams from disk. It
replaces an open stream but keeps the static layers.

Analyse this area reads a COPC scan only. The scan must be open alone, in a
projected CRS with a known length unit, and not on Web Mercator. An area that
needs more than 100,000 nodes is refused, and an unreadable node marks the
result incomplete.

On a streamed scan, the Scan QA report leaves out its Scan quality section. See
[streaming.md](../streaming.md) for streaming in general.

### Storage history

The scan report's Storage history row tests a fixed set of candidate earlier
storage grids. "None detected" means no candidate fitted, not that no earlier
grid exists. It cannot tell international and US survey feet apart, and its
p-values are model figures, not calibrated probabilities.

It needs a resident LAS or LAZ and reads "not tested" on voxel-reduced,
streamed or other formats. A supported grid does not say who made the file or
whether it was edited.

### A small room can read as an object

Scan type detection looks at shape, not size, so a room about as tall as it is
wide can open in the Object scan panel. Set Treat scan as to Interior to get
the space report and floor plan.

### GeoTIFF formats the image layer reads

The image layer reads classic TIFF and BigTIFF in either byte order, with strips or tiles and chunky or planar layout. Samples must be 8-bit or 16-bit integers or 32-bit floating point, in grey, RGB or palette colour (palette only at 8 bits), with or without alpha, and 1 to 5 samples per pixel. A grey image whose second and third samples are unspecified extras, as GDAL writes multi-band rasters, is drawn with samples 1, 2 and 3 as red, green and blue. 16-bit and floating-point images are drawn with one linear stretch shared by the colour bands, from the 0.5th to the 99.5th percentile of their valid values, and the Layers row gives the two limits; NaN and NoData pixels are transparent. The stretch is for display only, and no value is read from the image. Uncompressed, LZW and Deflate data are read, with or without the horizontal predictor, and floating-point data with the floating-point predictor. JPEG tiles are read in grey or YCbCr colour and WebP tiles in RGB or RGBA, decoded by the browser's image decoder; JPEG in RGB colour or in separate planes is refused. Old-style JPEG, LERC and ZSTD compression, other bit depths and sample types, other colour models and tiles larger than 4096 pixels are refused with the reason.

### GeoTIFF size

The layer draws the largest image in the file, full resolution or an overview, that has at most 33,554,432 pixels and at most 8192 pixels on each side. A file with no image that small is refused and the message suggests adding overviews. When an overview is drawn, the Layers row says "(overview)". An image that cannot be placed is previewed from an image of at most 4,194,304 pixels.

### GeoTIFF placement and coordinate systems

An image is placed over the scan only when it has georeferencing (ModelTransformation, or a tie point with pixel scale), declares a CRS, is in a projected CRS, and has the same horizontal CRS as the active scan, which must be Z-up. Images are not reprojected. An image in degrees, in another CRS, without georeferencing or with no scan open is shown on its own with the reason, not over the scan. A rotated or sheared transform is drawn through its four corners, so it keeps its footprint. When the active scan or its CRS changes, the image is placed again, or hidden with the reason.

### Image layer behaviour

One image layer is shown at a time; opening another placed image replaces it. The image file is not stored in a session file. A review package carries it only when the author ticks Image layer, and only up to 512 MiB; the recipient sees it once a scan from the package is open, at the opacity the author left. It sits under the points and takes no clicks, so measuring and selecting land on points. Transparency comes from an alpha band, a NoData tag (a pixel is transparent when every colour band equals the NoData value) or an internal mask; a JPEG-compressed mask is not read.

### Flight path

Show flight path draws one path at a time from a CSV file with a header row naming X, Y and Z (or easting, northing and altitude), read up to 1,000,000 rows. The coordinates must already be in the active scan's coordinate system and units; nothing is reprojected, and no datum or unit conversion is applied. A path whose extent misses the scan's is drawn and flagged. Rows are joined in file order with no time or speed check; the path breaks at a row whose X, Y or Z cannot be read and where a segment column changes value. It is not drawn over a Y-up scan or a scan in geographic coordinates. The path is not saved in a session or a review package, takes no clicks, and enters no measurement, terrain run or count.

## Coordinates and units

### No reprojection between scans

Scans must share a coordinate reference system to be compared or analysed
together; the viewer refuses rather than approximating. Reproject, in the Export
panel and the batch converter, changes only the X and Y of an exported file.

Assign EPSG accepts codes from the EPSG v12.029 tables and the built-in
registry. A newer code is refused as unknown, and an assignment applies no
datum transformation.

### Depth, geocentric, Web Mercator and polar frames

Every elevation workflow refuses a depth-positive-down vertical reference, and
every metric workflow refuses a geocentric CRS. Neither is converted, and
Reproject refuses a geocentric source or target.

Measure and the scan report treat Web Mercator as grid units and withhold
lengths, areas, grades and volumes. Change detection refuses it. Terrain
analysis scales it by the WGS 84 ground scale at the scan's latitude and states
the error this leaves. It refuses when that error passes 1%; zoom in so less is
loaded, or reproject to UTM.

Terrain analysis refuses a geographic scan beyond ±89° latitude. Reproject it to
a polar CRS such as EPSG:3413 or EPSG:3031.

### Local frames

Two layers naming the same local engineering CRS are not combined, because a
shared name does not show a shared origin. Set the same CRS on each layer to
combine them. WKT with no readable horizontal or local CRS counts as no
declared CRS.

### CRS corrections and overrides

A CRS override for a local file is stored under the file's whole-file SHA-256
and applied automatically only to a file with the same SHA-256. The checksum is
computed in the background, so a stored override takes effect only once that
finishes. A match by file name, an older record or a sampled fingerprint is
offered as a suggestion only.

If the checksum cannot be computed, the override applies to this session only.
While the browser holds any stored correction, such a file is held as
unverified, and terrain runs and Compare refuse it. Retry checksum, Confirm
header CRS or a chosen CRS releases it.

A remote source is never hashed, so its override is matched on name, point
count, extent, position and a sampled fingerprint. A CRS choice the browser
cannot store applies to the session only.

### Units

When the horizontal unit is unknown, measurement rows, the profile tools and
the PDF say the unit is unverified. A projected EPSG code with no stated unit
takes the unit its code defines; a code in another unit is treated as unknown,
not metres.

When no vertical unit is declared, features disagree. The Scan Report keeps
heights in source units, while Measure, the lasso volume and terrain analysis
assume the horizontal unit and say so.

A declared vertical unit that cannot be read is never replaced. Measure and
every export withhold heights and every figure built on them, and exports keep
plan figures only. WKT units are read by their conversion factor, and a name
that disagrees with its factor is noted.

A vertical unit other than metre, foot or US survey foot (a centimetre or yard
height) refuses LAS conversion, because no LAS key can state it. LAS 1.2 also
refuses such a horizontal unit. The contour DXF, contour SVG and map sheet
label those coordinates as source units.

Assign and Reproject keep the height unit of a source that declares none. XYZ
and ASC write it with the word "assumed"; LAS writes it with no such note.

### Imperial readouts

The imperial display uses the international foot and labels it "ft", also on a
scan in US survey feet, so 5,000 US survey feet read as 5000.01 ft. Only the
volume base level and the profile's Highest and Lowest elevations follow US
survey feet. Use the metric figure or the source coordinates when you need the
survey-foot value.

### Grid north

The compass, the Measurements bearing, hillshade and aspect azimuths, the
profile sheet plan strip and the contour SVG and PNG are relative to grid
north. On a projected CRS that differs from true north by the meridian
convergence: up to about 3° in a standard UTM zone and about 6° in the widened
zones.

The bearing reads, for example, "042° grid". With no CRS or a local frame it
reads "(local axes)", and a geographic CRS shows no bearing. A map sheet whose
CRS has no projection definition in OLV keeps a Grid N arrow.

### Longitude and latitude exports

KML, measurement GeoJSON, contour GeoJSON and building-footprint GeoJSON are
written without a datum transformation.

- WGS 84 is exported unchanged.
- NAD83 is exported as if it were WGS 84, and each file says positions are
  approximate, about 1 to 2 m.
- ETRS89, RGF93, GDA94, GDA2020 and NZGD2000 are also exported as WGS 84, with
  the datum and the size of the difference named. At epoch 2026.75 that is
  about 0.9 m for ETRS89, 0.4 m for GDA2020, 2.0 m for GDA94 and 1 m for
  NZGD2000, growing every year.
- British National Grid, CH1903+ and S-JTSK use an approximate Helmert shift
  and carry no datum note.
- NAD27, unlisted datums and projected CRS with no datum are refused. Without
  grids, NAD27 would be tens of metres wrong (34.6 m at 100 W, 40 N). Reproject
  NAD27 to WGS 84 with PROJ, GDAL or PDAL using NADCON or NTv2 grids, then open
  the result.
- Coordinates outside -90 to 90 latitude or -180 to 180 longitude are refused.

Only the contour GeoJSON splits lines at the 180° meridian. Other exports write
a measurement that crosses it with no geometry and a stated reason. Measure each
side separately to map it. A purely vertical measurement is also exported with
no geometry.

### Heights in GeoJSON and KML

OLV has no geoid model. The measurement GeoJSON writes 3D positions only when
heights are already WGS 84 ellipsoidal heights in metres (EPSG:4979). Otherwise
it writes 2D positions and keeps source heights in `elevations_source`.

The site KML writes absolute altitude only for EGM96 heights in metres and
clamps other heights to ground. Apply a geoid model yourself (for NAVD88,
GEOID18) if you need ellipsoidal heights.

### Position precision and multi-layer mounting

Positions are held as 32-bit floats around a local origin, so on very wide
scans the step between positions grows (about 16 mm at 200 km). A figure whose
error bound passes 10 mm is withheld in the panel and every export. Load a
smaller tile, or COPC, to keep each region near its own origin.

Multi-layer mounting is enabled for layers that declare the same projected CRS.
Display precision does not depend on distance, and picking and distance use
64-bit floats. The analysis paths store placed coordinates in 32-bit floats, so a placement
whose step would pass 1 mm is refused. On a metre grid that is a reach of
16,384 m. Exported coordinates are exact to under 1 mm within a 16 km extent.

LAS export keeps the source scale and offset when it can. Each integer record
matches the source within 16,384 m at a 1 mm scale, 1,024 m at 0.1 mm, and past
100 km at 1 cm. Beyond that a record can differ by a few steps. Reprojected,
voxel-reduced, streamed and non-LAS exports are re-quantised at 1 mm, and the
provenance text gives the reason.

The scan report's Draw precision bound row describes one camera view of the
active static cloud only. It is a diagnostic and never stops a draw; see
[draw-precision-contract.md](../architecture/draw-precision-contract.md).

## Measurements and volumes

### Measurements with more than one scan open

Each measurement is exported with the coordinate system, units and up axis of
the scan it was taken on. Measurements on scans with different frames are
refused together, with a message naming the scans and their CRS. Nothing is
converted between frames; export one scan's measurements at a time. A measurement whose
scan or frame cannot be resolved is withheld rather than borrowing the active
scan's. A measurement in a session file with a point that is not three numbers
is not restored, and the restore message names it.

The PDF report, the site KML and the saved findings describe the active scan
only and state how many measurements were left out. The integrity report
refuses measurements from two scans. Make the owning scan active to report its
measurements. The site KML is written only while one scan is open.

A geographic, Web Mercator or geocentric frame refuses lengths, areas, grades
and volumes. A geocentric or depth-positive-down frame also refuses heights.
The source digest is written only when one scan owns every measurement in the
file. A session saved with one scan and restored with two open places each
measurement through the scan it matches. When that scan cannot be identified,
close the other scans and export again.

### Area rings far from planar

An Area ring whose vertices sit further from their best-fit plane than a
quarter of its radius (about 14° of tilt), or whose edges touch or overlap,
reports no area, only a perimeter. A slightly uneven ring reports its plane
area, which is a lower bound on the draped surface.

### Volumes

The polygon Volume tool, the lasso volume and the stockpile breakdown integrate
an area-weighted grid of cell median heights. Empty cells inside the covered
extent are interpolated; cells outside it are left out. Above 25% interpolated
a volume is low-confidence, and above 50% it is withheld.

The figure can still be biased. A step inside one cell can read high by up to
one cell width times the step, and points clustered on one side of a sloping
cell shift the median. The ± band is a diagnostic, not a confidence interval;
it covered the true volume in about 60% of synthetic trials against a nominal
68%. See [volume-known-answer-baseline.json](../validation/volume-known-answer-baseline.json).

The lasso base is lowest ground: the 5th percentile of the heights inside the
footprint. The footprint is the lasso laid flat at that height, so in an oblique
view it is shifted from the outline drawn on screen. Draw in plan view for a
footprint that matches the outline.

On a voxel-reduced cloud a volume cannot leave out noise or Withheld points,
because centroids carry no flags, and the result says so. A high noise return
can move such a figure a long way. A cloud reduced only by a stride is filtered
as usual.

A volume restored from a session whose figures are inconsistent keeps its
outline, but its figures are withheld until you draw it again. The record
stores no unit, so a unit change between save and reopen is not detected.

### Point density

The Analyse density reads the loaded sample, while the Scan Report divides the
declared count by the sampled footprint, so they differ by about the stride
factor. Each states its basis. The ground density assumes the stride is
uniform across the scan.

### Object angular coverage

When the object report measures a strided subset, angular coverage is counted
on that subset and can read much lower than on every loaded point. The panel
and the PDF say so.

### Measurement labels in the view

The overlay draws at most 400 measurement labels per frame, nearest the screen
centre first, and says when some are left out. The list and the exports are not
limited. Zoom or pan to bring other labels into view.

### Tabular precision

Tabular exports write three decimals. A nonzero value below 0.0005 keeps three
significant digits, so it is never written as 0.

### The reference plane

The View panel's reference plane is a drawing, not a surface. Nothing snaps to
it, and a three-point plane takes each pick's noise straight into its tilt.
"Use scan minimum" takes the lowest bounding-box corner, which is often noise,
and on a stream it is the header's minimum. Automatic grid spacing suits the
view centre, so far lines in a low view fade out, and the grid stops at 100
major lines either side of the centre.

The plane is not drawn when the open layers share no datum, including a mounted
multi-tile project. It is removed when the scan closes and is kept only in a
saved session.

### Reload at higher density

Reload at higher density clears the layer's saved findings, and it stops if
those change while the file decodes. Start it again afterwards. Measurements
and annotations are carried over.

## Terrain and change

### The ground filter loses ground on curved terrain

The ground filter tests each return against an opened surface that cuts through
convex ground, so ground on curves is rejected. On five synthetic scenes the
shipped settings kept 69.0% of the ground on the rolling scene, with precision
of 99.67% or higher everywhere. The only false ground calls were 30 low
blunders.

| Scene | Recall | Precision |
| --- | --- | --- |
| Plane with buildings | 100.0% | 100.0% |
| Rolling with buildings | 69.0% | 100.0% |
| Ridge with buildings | 91.9% | 100.0% |
| Plane with low blunders | 98.6% | 99.7% |
| Plane with gap | 100.0% | 100.0% |

These are synthetic scenes from this project's own generator, not survey data.
For that reason a terrain run whose ground came from the filter, not the
producer's class 2, is graded Preview, not Good. Runs on the producer's class 2
keep Good. Under the study settings used for comparison, the filter agreed with
PDAL's `filters.smrf` on 73.94% of PDAL's ground returns. That is agreement, not
accuracy. The figures and the PDAL comparison are in
[results-ground-filter-truth.json](../../validation/cross-implementation/pdal-pipeline/results-ground-filter-truth.json)
and [cross-implementation.md](../validation/cross-implementation.md).

### Hold-out statistics

The hold-out RMSE describes a surface rebuilt from the training returns on the
delivered grid, not the delivered cells themselves. The measured-cell
reliability interval is narrower than its nominal 95%, because its tolerance
comes from the same spatially correlated residuals. A withheld return outside
the grid is counted as uncovered. The boundary share measures the survey edge
and does not depend on sampling density.

### Terrain runs and the clip box

With a clip box on, a terrain run reads only the loaded points the clip keeps,
which on a sample or stream are a sample of the file. Analyse the clip box from
the file reads every point, but only for a Keep inside clip on one streamed
COPC scan in a projected CRS, up to 2,000,000 points. Under a clip, Withheld
points whose flags were lost at load are not left out.

### When a terrain result comes back

The Analyse panel holds one terrain result. It comes back current, with its
exports, only when the classes, the clip box and the coordinate system are
unchanged. Otherwise it comes back stale, and Flow Pulse and Terrain Access
maps built on it refuse tracing and export. Run Analyse again.

### Sun shading

Sun shading works on loaded scans only, in a frame not in degrees, with a
readable height unit. It is a display aid: it exaggerates relief, gets coarser
on very large scans, and is not saved in a session.

### Flow Pulse

Flow Pulse is topographic D8 routing, not a rainfall-runoff, infiltration or
flood model. Accumulation counts cells, not water. Its peak flow is a
rational-method estimate that assumes uniform, constant rain and one runoff
coefficient, with no timing or channel hydraulics. Above 0.8 km² it is
indicative only, and a catchment reaching the survey edge gives a lower bound.

Paths may cross interpolated ground, flat cells are reported unresolved, and
there is no click-to-pulse on the live scan. Without a horizontal scale, areas
and peak flow are withheld. A geographic frame with an unknown latitude and
grids above 4,000,000 cells are refused. Export refuses on a stale result. See
[terrain-flow-pulse.md](../terrain-flow-pulse.md).

Rainfall intensity runs from 1 to 200 mm/h. The drainage sheet's catchment
study needs a Priority-Flood run with complete coverage and a known horizontal
scale. The drainage overlay stays on the scan after the lab closes and is hidden
while its terrain result is out of date. It is removed when the scan closes, the
coordinate system changes, classes the run read are edited, or a new terrain
result lands.

### Terrain Access

Terrain Access is a geometry screening, never a safety guarantee. It does not
model soil, traction, rollover, weather or vegetation, and it never calls a
route safe or passable. Vehicle length is recorded but not enforced: clearance
is width only. It has had no field or vehicle trial, and its routes are checked
only against a second implementation in this project.

Lengths and steps are in metres and grades in degrees. Grades are
conservative, so a small steep feature can block a route. Under the
default exploratory policy, cells with substituted neighbours or no above-ground
return are allowed and marked estimated. The conservative policy blocks them,
which can leave no route on a patchy grid. On a sampled terrain the obstruction
limit is always marked estimated.

A minimum terrain confidence blocks cells only under the block policy; under
penalize it is only reported. The obstruction surface leaves out ASPRS noise
(classes 7 and 18).

A run refuses by name when the units do not resolve, the grid passes 1,000,000
cells, or the above-ground surface is missing, misaligned or stale. It also
refuses when the terrain may have changed since the profile was applied. Its
overlay follows the same lifetime as the Flow Pulse overlay. See
[terrain-access.md](../terrain-access.md).

### Routing tools without a background worker

Both tools run in a background worker with a Cancel button. Where the browser or
an embedding frame cannot start a worker, they run on the page thread with no
Cancel, and a large grid can freeze the page. Neither has been benchmarked on a
phone or tablet.

### Observatory

Observatory is a preview. An E57 scan with no pose gives no scanner station,
and a file with no posed scan cannot be run. It has no per-cell no-return
evidence, so acquisition coverage is incomplete. Suggested station positions
are not checked for reachability.
The voxel edge and region cannot be edited; a refused run asks for a smaller
area or a lower-density load. Per-point evidence colouring is not connected to
the shipped workflow.

### Contours

The finest contour interval is 0.5 in the vertical unit (m or ft). A scan with
no multiple of 0.5 between its lowest and highest ground gets no contour lines,
though its DTM is still built. Contour Studio exports are marked as previews
when the terrain check grades the data as caution, and the panel gives the
reason.

### Change detection

The app has no general registration tool. Two epochs that declare the same
horizontal CRS are compared as supplied, so real misregistration appears as
change. Epochs without a common CRS are aligned only when the relief constrains
the fit, and a plane or single ridge is refused. An accepted fit applies yaw and
a horizontal shift, not the fitted height.

No vertical offset between epochs is estimated, so a datum difference or sensor
bias shows as change everywhere. Check the difference over stable ground: a
non-zero mean there is bias. An accepted alignment on noisy relief is not proof
that the surface constrained it.

An alignment pairs points only within three mean point spacings. It is
withheld when under half the sampled points find a partner or the residual
passes 0.75 spacings. Its residuals are fit statistics, not registration
uncertainty.

The level of detection follows Wheaton et al. (2010) and is a lower bound,
because registration uncertainty is not measured. Each epoch term is a hold-out
RMSE that includes the epoch's own bias, not checkpoint accuracy. The threshold
is at least 0.1 m and is labelled incomplete. With no term known it is a fixed
0.1 m labelled "assumed, not measured". Only cells with
measured ground in both epochs are differenced, and grids that do not match
exactly are refused rather than resampled. The shared cell is at least twice
the mean point spacing of the sparser epoch. Under dense vegetation, cells that
lack a ground return in either epoch are left out.

### Comparison in a review package

The comparison section records the Compare result as it was run; it is not computed again. Uncertainty is stated per cell (1σ) only when the level of detection was propagated with every term known; otherwise it reads Unquantified and names the missing terms. Gain, loss, net and comparable area are withheld, with the reason, when the scans are in different frames, the surfaces are not on one grid, the horizontal unit is not known, the grid is in degrees, the scans could not be confirmed to share one frame, or no cell has heights in both scans. The difference raster is included only when the quantities are stated. Acquisition dates are the ones the author enters; a file's creation date is not used as one.

### Checkpoint input

Checkpoints are compared with the terrain from the current terrain run, so terrain analysis must run first. Terrain in a geographic CRS, with no world position, or with a horizontal unit other than metres, international feet or US survey feet is refused, as is terrain whose height unit differs from its horizontal unit, and a Y-up scan. X, Y and Z must already be in the terrain's horizontal CRS and unit, with heights in the scan's vertical frame; no datum or unit conversion is applied. The file needs a header row, and is read up to 100,000 checkpoints.

### Checkpoint placement

Each checkpoint reads the height of the terrain cell that contains it, with no interpolation between cells. A checkpoint outside the grid is listed as outside and is not counted among the eligible checkpoints. An independent checkpoint over a cell with no height stays in the eligible count, so it lowers the share within tolerance, but never enters a figure as zero. An interpolated cell's height comes from nearby measured cells, so its difference describes the interpolation as well as the ground; the results say how many checkpoints fall on such cells.

### Checkpoint statistics

Only checkpoints whose usage is independent enter the figures. Control, registration, parameter-tuning and manual-correction points are listed with their differences but left out, and so is a point whose usage cannot be read. The figures need at least 20 independent checkpoints with a height, pooled and per stratum; a stratum below that is listed with no figure. Repeated checkpoint IDs, or a reference uncertainty that cannot be read, give no figure. The figures describe this terrain at these checkpoints. They are not a survey accuracy class.

## Exports and sheets

### Report digests and signatures

The integrity report's digest is an unkeyed SHA-256: it catches accidental
edits, but anyone can recompute it, and it does not show who made the report.
A source-file check shows only that a file has that SHA-256. A report with no
digest, or made from several sources, cannot be checked.

"Sign this report" detects changes after signing and links reports signed by
one key. It does not show who holds the key, when it was signed, which file it
came from, or that the figures are right. The key lives in one browser profile,
and clearing site data deletes it.

### LAS export

LAS 1.4 writes the CRS as WKT only for the CRS OLV stores and for a scan's own
valid WKT. Stored CRS are the WGS 84, NAD83, NAD83(2011), NAD27 and ETRS89 UTM
zones, the GDA94 and GDA2020 MGA zones, and the built-in national grids and
geographic CRS. Other EPSG codes, including State Plane and EPSG:3794, are refused
for LAS 1.4; write them as LAS 1.2 with GeoTIFF keys. A vertical code outside
the supported table is also refused for LAS 1.4.

Class codes whose meaning differs between LAS 1.2 and 1.4 are written unchanged
and listed in the report, except key-point and overlap, which map to flags.
LAS 1.2 refuses the losses below until you tick the matching option:

- class numbers that change meaning, and the LAS 1.4 overlap flag;
- scan angles beyond 90° and nonzero scanner channels (other angles are stored
  as whole degrees);
- return numbers above 5, which are written as 5;
- near-infrared, extra bytes, waveform references and 16-bit colour.

A reduced display view exported without "convert at full resolution" writes
scan angle, user data, scanner channel, scan direction and edge of flight line
as 0, and says so. A streamed COPC or EPT export writes what its loaded chunks
hold and does not name the fields they lack. LAS 1.2 cannot keep the
return-numbers-generated flag, and that flag is not read from a streamed COPC.

A return number of 0 is written as 1, with a warning. LAS 1.4 writes heights
with a unit but no vertical datum only when the unit is the one a WKT reader
assumes; otherwise it refuses, because no datum is invented. A source whose
point format is unknown has its class codes written unchanged. Most
readers do not show the text area where LAS records these conversions.

### Up axis

The converter writes coordinates in their stored axis order. A local Y-up model
is rotated to Z-up only when you tick that option. A PLY or OBJ under a CRS is
assumed to store easting, northing and height in X, Y and Z.

A glTF or GLB under a CRS is not analysed or measured, and the panel says how to
reconcile its axes. A local Z-up PLY with no CRS is measured along Y until a CRS
is assigned. Layers with different up axes are not analysed together.

Assigning, replacing or clearing a CRS re-reads measurements and re-cuts their
profiles and volumes. A reopened session re-cuts a profile or volume cut along
another axis, and withholds it until the layer's points are there.

### Digests some exports cannot carry

- Streamed scans record "not available for streamed sources" for the source
  digest, except Analyse this area on a local COPC file.
- A scan opened without its file (a session restore, a link) records that the
  original bytes are not held.
- Point CSV and measurement CSV carry the digest and CRS origin in a
  `.provenance.txt` sidecar, not in the CSV itself.
- GeoTIFF rasters carry band names and units only; the package README holds the
  digests.
- A figure PNG of several layers, and a terrain analysis over several sources,
  carry no single source digest.
- The batch converter records the CRS the file declares, not one set in the app.
- The session file carries no digest.

### Vertical CRS in rasters and LAS files

DTM and DSM GeoTIFFs carry a vertical CRS only when it can be written as an EPSG
code in the height unit. Otherwise it is left off and the README gives the
reason. A borrowed height unit becomes part of a written vertical CRS. Heights
in a unit other than metre, foot or US survey foot are written with no vertical
CRS or band unit.

### What a streamed scan exports

| Source | Written | Refused when |
| --- | --- | --- |
| Local LAS or LAZ streamed from disk | Every point, or every point the clip keeps | More than fits in 1 GiB of records; a LAZ chunk table the reader cannot use |
| COPC alone, with Convert at full resolution ticked | Every point in a Keep inside clip box | No clip or Keep outside; more than 1 GiB of records; more than 100,000 nodes |
| EPT, 3D Tiles, or COPC beside another scan | The display sample, labelled as one | Not read again from the source |

The 1 GiB cap is about 35,791,394 points for 30-byte records. A refused or
failed read writes nothing, and no partial crop is written. Streamed scans
cannot be written as LAZ; LAS 1.4, LAS 1.2, XYZ and ASC can.

### Returns export

A returns export of a streamed scan holds the points loaded when the section was
read, and a section whose CSV would pass 1 GiB is refused. Where intensity was
rescaled for display and the measured values were not kept, the display value
goes in an `intensity_display` column instead.

### Image exports

Figure exports and the orthographic PNG are held to 8192 px on the longer edge
and 16,777,216 pixels in all, so large requests are scaled down. The PNG marks
a pixel transparent when no drawn point covers it, so gaps in a sparse cloud
are transparent; a larger point size closes them. The view flashes black and
white while it exports.

### Export languages

The Light and Dark sheets, the terrain and Contour Studio reports, the drainage
sheet and the space and object reports can be written in Spanish, Portuguese,
French or German. Classic sheets, the scan report, other reports and every data
file are in English, as is the app itself. A report sentence with no
translation is written in English, and the report says so.

### Sheet styles and layout

If the Figtree font cannot load, sheets are drawn in Helvetica. The chosen style
is not saved in a session file. The profile plan strip needs a terrain run on
the same scan, and a corridor above 400,000 returns is thinned. Classic sheets
draw no measurements, and the Classic profile sheet is A3 landscape only.

The Light and Dark map sheets print the scale taken up to two significant
figures, so the scan can be up to a tenth smaller than the frame allows. A scan
with no known unit prints no ratio. The map sheet lists only measurements on
the analysed scan. The white background and lines-only choice exist for the
Light map sheet and Light profile set only.

The scan report prints on Letter only. The terrain report, Contour Studio PDF,
space and object reports, floor plan and saved findings report have one fixed
orientation. On a Light or Dark profile set the line is drawn at a standard
scale and can stop short of the frame.

### Reproduction pack

The reproduction pack's metrics match exactly only under the Node version in
`.nvmrc`. Another Node version can change the last digits.

### Ground points input

The export reads a scan opened from a local LAS or LAZ file, record by record and in full. A file that ends before its declared record count is refused. The file must name a projected CRS with a known horizontal unit; a file without a CRS, in degrees, or with an unknown unit is refused. Only returns classified 2 (ground) in the file are used, without checking the classification, and withheld and synthetic returns are left out. A file with no class 2 returns is refused. When the file defines its CRS by WKT with no EPSG code, the metadata carries that WKT. The spacing must be a whole number of the file's coordinate steps on both axes. One export keeps at most 10,000,000 rows; a spacing that would keep more is refused.

### What ground points rows mean

Each row is one observed return from the file, the eligible return nearest its cell centre. A cell with no eligible return has no row, and no value is interpolated. The row count at a spacing describes output size only and is not an estimate of terrain accuracy. A vertical datum that the file does not record is written as `unknown`.

## Sessions

### Session caps

Opening a session refuses a file with more than 512 frame layers, more than
20,000 measurements, or more than 64 MiB. It also refuses more than 100,000
saved views, annotations, layer groups or profile samples, or more than
1,000,000 points in one measurement. Ids are capped at 256 characters, layer
and coordinate system names at 1,024, and annotation titles at 512. The editor
refuses to save a note above 1,000,000 characters. These caps bound what a
crafted file can start; they are not measured limits of the viewer.

Nothing is cut to fit, and Save session refuses to write a file that would not
open. Split a large project into several sessions. An analysis history above
4 MB is left out.

### Class changes in a session

A session restores class changes only onto the same file loaded the same way:
the same SHA-256, point count, load basis and loaded positions. A display sample
on a device with another point budget loads other points, so the changes are
not applied.

Class data is limited to 32 MiB per session. Past that, the save leaves the
largest scans' class data out and names them; export those scans as LAS
instead. Close scan and Replace do not go ahead after such a save. The recovery
journal, undo history and Auto-classify caveats are not kept. v0.7.1 and earlier
ignore saved class changes.

Where the session or the open file has no SHA-256, changes go to the active
scan only, after a strong match or your choice. On any mismatch nothing is
applied to that scan, and the restore notice gives the reason. Malformed or
oversized class data is refused whole, and the rest of the session still opens.
Derived classes are restored only when this viewer has the classifier they name.

A scan that already has class changes made since it opened keeps them. After a
restore, Undo brings back the file's own codes. Derived classes restored under
another coordinate system are marked out of date. Class changes for a file that
is not open are held until it opens, but only in this page: a reload forgets
them, and changes saved without a SHA-256 are not held. A full-resolution export
still refuses while the classes differ from the file.

### Work held for a scan that is not open

Work for a scan that is not open at import is held until it opens. After a
reload it is offered again only while recovery is on and the copy fits the
journal (4 MB, or 512 KB in the local storage fallback). Copies expire after
seven days, and closing every scan forgets held work.

Nothing is placed after a reload until you choose Restore previous work, and
the source is checked again first. Work that names a scan still not open, or a
file open twice, stays held. Work that names two scans needs both open. A copy
found after a reload is not written into a new session until it is restored.

A streamed scan is matched to held work by name, point count (within 0.5%) and
extent (within 1%). That does not prove it is the same file, so you are asked
before anything is placed, unless the browser holds the file and its SHA-256
matches. 3D Tiles and LAS or LAZ streamed from disk are not checked.

### Coordinate system in a session

A session restores a coordinate system only when its author confirmed it, and
only for the rest of this visit unless you choose Keep. It replaces a different
CRS or unit in the file only when the open scan strongly matches the session's
scan. A projected CRS over a file that declares a geographic one, or the
reverse, is not applied. Any other conflict of CRS, unit or up axis refuses the
whole session. The analysis
history check is an unkeyed hash, so a pass does not show the file is unaltered
or who wrote it.

### Review package size and format

A package is one uncompressed ZIP. A package over 4 GiB is refused when it is made, with the advice to leave the scans out and send them separately. When a package is opened, ZIP64 and multi-part archives are refused, as are archives with more than 10,000 files, a `review.json` larger than 4 MiB, or any file not listed in the manifest. A packaged file other than a scan is read into memory and is refused above 512 MiB. A package made in a newer format version than this build reads is refused.

### Scans and review packages

A scan opens from a package only after its whole-file SHA-256 matches the one the package records. A copy that does not match is not opened, and its findings are not placed on it. A file that cannot be read is reported as unreadable, not as a different file. A scan that the package records without a whole-file SHA-256 opens without a hash check, and the panel says so. A remote scan is identified by its address and the fingerprint of its head and root page, and its ETag when it has one, not by a whole-file SHA-256; it is never included in the package, and the reader opens it from its address. Scans are included only when they were opened from a local file and have a whole-file SHA-256.

### What a review package leaves out

Only the ticked findings are packaged; other annotations stay out of the packaged session. A finding with no recorded camera, in a session with none, has no saved view. An attachment whose bytes are not held in the session, or no longer match the SHA-256 recorded when it was attached, is left out and named on the finding. A comparison whose two scans are not both among the package's sources is left out, and so is an image layer over 512 MiB. Each of these is listed in the preview before the package is downloaded.

### Attachments

Attachments are PNG, JPEG, WebP or PDF files, recognised by their first bytes, up to 50 MB each and 20 per annotation. A file name is cut at 200 characters. The bytes are kept in memory while the scan is open and are cleared when it closes. A saved session file, and work the recovery journal keeps across a page reload, hold only each attachment's name, type, size and SHA-256, so a reopened session lists the file as "(not held)" until it is attached again or the session is opened from a review package. PDFs open in a new browser tab, or download when the browser blocks the tab.

## Browsers and hosting

### Browsers and operating systems

The app runs in Safari 16.4 (iOS and iPadOS 16.4), Chrome and Edge 98, and
Firefox 114 or later, with the full layout from Chrome 111 and Firefox 121.
Chromium, Firefox and WebKit run the end-to-end suite on Linux. Windows runs a
Chromium start-up check and part of the unit tests. macOS, Android and ChromeOS
browsers, and real touch devices, are not tested.

- A software renderer (llvmpipe, SwiftShader, Microsoft Basic Render Driver) is
  not detected, so a machine without graphics acceleration runs slowly.
- A lost WebGPU device needs a reload.
- A trackpad pinch in Safari on macOS has not been checked on a device.
- A Windows 2-in-1 or ChromeOS convertible used by touch keeps the smaller
  desktop controls.
- CSV files have no byte-order mark, so Excel can garble accented names; use
  Data > From Text.
- Downloads inside in-app browsers may not save; open the app in Safari or
  Chrome to export.

### Safari and a new deploy

When part of the app fails to load in Safari, the page is not reloaded on its
own, because Safari does not name the missing file. A notice offers Retry, and
a reload is offered after a failed retry, saying what it would discard. A Safari tab left open
across a new deploy needs an explicit reload to get the new version.

### Idle drawing

For 3.5 seconds after the last requested frame the render loop wakes every
250 ms. After that an idle visible scene still draws one frame every 1.75 seconds, and a change
that does not request a frame can take that long to appear. On a machine
without GPU rendering an idle large cloud still uses some CPU. Nothing is drawn
while the page is hidden.

### Embedding

The viewer starts in a frame only when the parent is on its own origin or on
the build-time `OLV_EMBED_ORIGINS` list, which is empty by default. Firefox does
not report framing origins, so there a viewer framed by an unlisted site starts
in full and only its message bridge ignores that site. A visitor's
`?embedParent=` or `?embedOrigins=` can only narrow the list. Hosts that can send
headers should also set `frame-ancestors`. A `load-file` message is capped at
256 MiB; see [usage.md](../usage.md).

## Source code

### Two large modules

`src/main.ts` is 4,019 lines and `src/render/Viewer.ts` is 5,870, as recorded in
`docs/validation/monolith-size-baseline.json`. A lint fails the build when
either grows past that baseline, so raising it is a visible edit to that file.
