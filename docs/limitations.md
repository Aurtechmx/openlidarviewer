# Current limitations

OpenLiDARViewer is a viewer for inspecting and documenting point clouds. It does not replace full GIS, photogrammetry or survey-grade processing tools.

## Files and memory

- Large files are limited by browser memory and GPU performance. A cloud above the point budget loads at reduced density and says so in the status toast.
- Streaming. A COPC file, local or on a CORS-enabled host, and an EPT dataset on a CORS-enabled host stream progressively. A very large uncompressed LAS, or a chunked LAZ, is indexed into browser storage and streamed the same way. That index is a cache the browser may clear, and an index made by v0.7.2 or earlier is built again. When storage is too small an evenly spread sample of the file opens instead, labelled as a sample. One streamed source is open at a time.
- LAZ speed is bounded by the decoder. Fast load lowers the memory peak of a large LAZ but does not make it proportionally faster.
- E57 covers common terrestrial-scanner files (Cartesian or spherical coordinates with colour, intensity, classification, normals and return numbers). A file of about 900 MB or more is refused; convert it to LAS, LAZ or COPC. A scan with no complete coordinate triple is skipped with a warning. Uncommon schema features may not load.
- Meshes. OBJ and glTF are shown as their vertices; faces and materials are not drawn. A glTF must be GLB or self-contained. A Draco-compressed glTF opens with the decoded positions, which are quantised by the compression; a meshopt-compressed glTF opens with the positions its streams decode to. Positions stored as integers (KHR_mesh_quantization) or rounded by the meshopt EXPONENTIAL filter are no finer than their stored step, which the Project ready card and the scan report state.
- Other formats may need conversion first. See [supported-formats.md](supported-formats.md).
- Remote URLs that point at private or local network hosts are refused.

## Measurement and terrain

- Measurement is for visual inspection and is not survey-grade. Measurements are kept in this browser's recovery journal, while recovery is on, for up to seven days, and offered again when the same scan reopens (see [Work held for a scan that is not open](#work-held-for-a-scan-that-is-not-open)). Work on 3D Tiles is not kept for recovery, because a tileset states no point count to recognise it by; Save session keeps it. Save session writes the only copy that moves to another browser or device.
- Terrain products (DTM, DSM, canopy height, slope, hillshade, contours, DEM export) carry a Good, Preview, Limited or Blocked verdict. Confidence is a data-quality estimate, not a survey certification. Treat results as deliverable-ready only when the verdict is Good, and validate Preview and Limited results independently. See [terrain-intelligence.md](terrain-intelligence.md) and [validation/terrain-validation-matrix.md](validation/terrain-validation-matrix.md).
- Volumes are area-weighted per cell. With a known base the ± band is a 68% interval for independent height noise and curvature inside a cell. With the fitted base of the lasso and polygon tools it is a diagnostic, not a confidence interval.
- Noise and Withheld points. Epoch change and the volume tools leave out ASPRS noise classes 7 and 18 and Withheld points, and state the counts. A voxel-reduced cloud keeps them in centroids of their own, and the counts are of those centroids. A volume saved by an earlier version on a voxel-reduced cloud was measured without either exclusion and says so when restored. The DSM and canopy height keep returns classed as noise, because the DSM is the highest return per cell. The Analyse panel gives the maximum height without them when they change an above-ground height, the colours of the canopy tile end at that maximum when it is lower, and the DEM package can leave them out. Neither can tell noise apart on a scan with no classes or with classes 0 and 1 only.
- Classification colouring needs classification values in the file, and many scans have none. Auto-classify scan derives ground, vegetation and buildings by a heuristic; the result is labelled derived everywhere, is not survey-grade, and is refused on a scan in degrees. Its ground support figure rates the ground surface only, not the vegetation or building classes. Save session stores the derived and edited classes of a loaded scan when they fit in the file. A LAS export at display resolution also keeps them. There is no side-by-side view of derived classes against the file's own: Restore earlier classes and Undo switch between them.
- Precision. Positions are held as 32-bit floats around a local origin. This is sub-millimetre for a normal survey scan and coarser over very wide extents; the Scan Report states the figure and terrain deliverables are declined above a 10 mm step. On such a scan a measured figure that the step cannot give within 1 cm is withheld with the reason. See [coordinate-precision.md](coordinate-precision.md).

## Coordinate systems

The viewer reads the CRS, vertical datum and units from the file and uses them for measurement, density and export metadata. Metric figures are withheld when the unit is unknown, and area and volume are refused on a geographic-degree grid.

Terrain analysis on Web Mercator data (such as USGS EPT) is scaled for latitude and refused when the scan is too large for one scale to hold; load a smaller area or reproject to a local projected CRS. Terrain analysis refuses World Mercator (EPSG:3395), PDC Mercator (EPSG:3832), Mercator 41 (EPSG:3994) and any other Mercator grid more than 1% off true scale at the scan; reproject them. Scans beyond ±89° latitude, depth-down vertical references and geocentric CRS are refused.

Point reprojection happens only on export. It changes X and Y to a chosen EPSG code, leaves Z and its vertical reference unchanged, and refuses NAD27, codes OLV has no projection definition for, a source whose stated unit contradicts its EPSG code, and a scan most of whose points cannot be in the UTM zone, or in the degree range, of the source code. Measurement, terrain analysis and epoch comparison work in the source coordinates, and a comparison across different datums is blocked.

## Display

WebGPU support varies by browser; the viewer falls back to WebGL 2. Eye Dome Lighting is a screen-space depth cue, not physical lighting, and is off by default on the WebGL 2 fallback and on mobile.

## Detailed limits

Every cap, refusal and format rule, with the reason where one applies.

### Data and formats

#### Withheld points and flags

Terrain analysis, volumes, profiles, point density, elevation comparison and
its alignment, feature extraction, Compare ground methods, the reference
plane's Use scan minimum, the health check's duplicate and outlier rows, the
Process Studio spacing probe and measurement snapping leave Withheld points out
and say how many they left out where they report a figure. The spacing probe scales its density correction to the
kept count; when only a sample is loaded, it estimates that count from the
share of loaded points kept. Auto-classify and Fill unclassified points leave
them out of the ground surface and still give them a class. A snap never lands
on a Withheld point, and a Withheld point does not count toward a measurement's
support grade. A measurement point, placed or dragged, never lands on a
Withheld point in any snap mode. When the point under the cursor is Withheld
and no snap target is found, the pick takes the nearest point under the cursor
that is not Withheld; where there is none, nothing is placed or moved and the
hint says so.
Overlap points are always kept.

Voxel downsampling keeps noise (class 7 or 18), Withheld and other points of
one voxel in separate centroids. Each centroid takes the class and flags of its
first point, so its Synthetic, Key-point and Overlap flags may not hold for the
other points it averages. An EPT dataset with no `ClassFlags` dimension has no
flags.

#### Classes

PLY, E57, PCD, point lists, EPT and 3D Tiles declare no point format, so class
codes 8 and 10 to 22, whose meaning differs between the legacy and extended
tables, show both readings. A profile legend that mixes sources of both tables
does the same.

Clear classes and Auto-classify change the working classes in the viewer, not
the file. Streaming COPC and EPT scans cannot be cleared or auto-classified.
Undo keeps at most 50 steps or 128 MB per scan. Restore earlier classes brings
back the codes held before the first clear or auto-classify, hand edits
included, so it can differ from the file.

Auto-classify finds ground, vegetation and buildings only, with buildings from
a height and roughness heuristic. It does not find wires, poles, water, bridges
or noise, and its result is not survey-grade.

#### Truncated files

A LAS, PTX or PTS file that ends early opens with the records it holds and reads
"Truncated: N of M points read". A truncated LAZ is refused. So is a LAZ that
declares more points than its chunks hold, has a chunk over 50 million points,
or has an empty chunk before others that the decoder would misread. In point
formats 0 to 3 a chunk stores no point count, so a header count about ten too
high, or some hundreds on a surface without noise, can pass and adds that many
invented points. A LAZ written to a pipe is refused when its last
8 bytes do not give the offset of its chunk table. A LAZ under a fiftieth of the
size of its uncompressed points is also refused when they would fill more than
4.8 GB of memory once decoded. A PTS with no count line has no declared total to
compare against. A PTX stops at the first short block it cannot recover from,
and the rest of the file is not read.

#### Colour, intensity and time

In a PTS or PTX file, RGB 0,0,0 is read as no colour. A PTS whose colour values
are all whole numbers up to 1 is read as 0 to 255, with no setting for the other
reading. E57 intensity is normalised per scan and is not
calibrated reflectance. E57 point time is adjusted standard GPS time only for
scans that declare an acquisition start; other scans get GPS time 0 marked
invalid.

E57 classification missing from some merged scans becomes class 0, and return
numbers and normals that only some scans carry are dropped. PLY vertex
properties other than position, colour, normals, intensity and classification
are not kept. A channel that only some points carry, or that an export format
cannot hold, needs a reduced copy in any format but LAS 1.4.

#### Point lists (XYZ, CSV, ASC, TXT)

A point list that names no columns, or a header the viewer cannot map, is read
as x, y and z from its first three columns. A leading id column is detected
only when it is a whole number that starts at 0 or 1 and counts up by 1 on
every row; an id column with gaps, starting at another value, or written with a
decimal point, is read as x. A real x written as whole numbers that start at 0
or 1 and step by exactly 1 on every row of a file with four or more columns is
read as an id, and the load warning says so. A file with colour values in
columns 4 to 6 on every row, and not in columns 5 to 7, is read as x, y, z, red,
green, blue, also with a load warning, so an id, x, y, z list with more columns
can be read that way when its z values and the next two columns all fit one of
the two colour ranges (whole numbers from 0 to 255, or 0 to 1). A first line that names
the columns settles both cases. A change of column meaning with no header line
is not detected.

A unit in a column name is read only when x, y and z all name metres or US
survey feet; bare `ft` is refused, since the international and US survey foot
cannot be told apart. Projected x and y are chosen before longitude and
latitude by column name only. Projected values under `lon` and `lat` are read as
given, with a load warning. A longitude and latitude pair is recorded as degrees with an unknown
CRS and no datum. See
[supported-formats.md](supported-formats.md#plain-text-point-files).

#### Archives and large files

A `.las.gz`, a deflated scan inside a `.zip` (ZIP64 included) and a `.tar.gz`
are decompressed in memory up to 1 GiB. Past that size the scan is decompressed
into browser storage and opened from there, as a large LAS dropped from disk is.
The free browser storage must hold the scan and its streaming index together,
also for a scan that opens without an index, and leave a fifth of itself or
256 MiB unused, whichever is larger. When it cannot, the archive is refused, and
the extracted file can be opened. Past 1 GiB, an archive that decompresses to
more than 64 GiB, or to more than 200 times its compressed size, is refused.
Where the browser gives a page no such storage, as in some private windows, the
1 GiB limit stands. The stored copy is deleted when the scan closes; one left by
a closed tab or a crash is deleted the next time the app starts. A scan stored
without compression is read in place at any size. A ZIP or tar archive opens
only when it holds exactly one LAS, LAZ or COPC file. Split ZIP archives are not
opened. A tar archive is refused when
that file is a link, device or FIFO, when the archive holds a sparse file, or
when a global pax header sets the size, name or link target of every entry.

An E57 is decoded whole in memory under a 2,000,000,000-byte ceiling, so a file
of about 900 MB or more is refused on every device. A smaller file that does not
fit the device's memory opens as a strided sample. Convert larger E57 files to
LAS, LAZ or COPC. An E57 scan with neither complete Cartesian nor complete
spherical coordinates is skipped with a warning.

#### Meshes, Draco and PTX registrations

A glTF or GLB with GPU instancing opens every instance of a mesh as points, and
each instance counts against the vertex limit. A skinned mesh with instances is
refused; export it again with the instances expanded. Per-instance colours,
texture coordinates and attributes that start with an underscore are named and
not kept; any other attribute the format does not define refuses the file. A
skinned mesh opens in its file pose, without animation. When a transform leaves
a normal no direction, such as a scale of 0, the normals of the whole cloud are
not kept, and a load warning says so.

Measurements on a Draco-compressed glTF, GLB or PNTS tile inherit the exporter's
position quantisation step. On a streamed tileset the stated step is the largest
of the tiles decoded so far, and it can grow as more tiles load. For glTF, only
positions, normals and vertex colours are decoded, and every decoded vertex
opens, used by a triangle or not.
Cancel stops a decode like any other load. The app does not limit the decoder's
memory for a glTF. A Draco PNTS tile has two limits, one on its decoded size and
one on the decoder's memory, and a tile past either is refused. So is a tile
whose Draco stream has a different point count from the tile, carries Draco
metadata, or is not a point cloud of bitstream version 2.0 to 2.3. A single
`.pnts` file is also refused when its stream holds an attribute that neither its
feature table nor its batch table names.

The Draco tiles of a streamed tileset decode in a background worker. If the
worker stops on a tile, that tile stays hidden and a new worker decodes the
rest. Retry missing tiles gives the tile one more try in a worker, unless the
last replacement is in use. A tile that stops a second worker stays hidden until
the tileset is opened again, and is still counted among the missing tiles. After
three replacements, or where the worker cannot be loaded, the tiles decode on
the page's main thread, and a tile that would stop a worker can then stop the
page too.

A single `.pnts` file opens with its points and not its batch table: a load
warning names the batch-table properties, extras and batch ids that are not kept,
whether they are Draco-compressed or not. A streamed tileset does not read the
batch table or batch ids, and gives no such warning.

Meshopt data in a glTF has no checksum. A stream the decoder rejects, or one that
decodes to a value or index glTF does not allow, refuses the file, but a damaged
stream that still decodes to allowed values opens with wrong positions and no
warning. The stored position step of integer positions is one stored unit; an
encoder that rounded more coarsely before storing them is not detected.

A PTX whose registration transform is not affine, or whose rotation is singular
or nearly so, is refused; correct it in the scanner software. A transform that
cannot be parsed loads that block in scanner coordinates with a warning.

#### Fixed caps on E57, PCD, EPT, COPC and remote URLs

A file past one of these caps is refused, or its hierarchy is read only up to
the cap, with the cap named. E57 XML and PCD headers have fixed caps. An EPT
hierarchy is read up to 2,000,000 nodes. A COPC hierarchy entry for a data node larger than 128 MiB is dropped.
When the header records of a COPC file run past 1 MiB, or the read past the
first 16 KiB fails, only the first 16 KiB of the file are read for them. The
coordinate system, Extra Bytes names, missing-sample flags and class
descriptions further on are left out, and the Export panel and the written file
say so. The Coordinate system section says that the header counts more records
than could be read. It says the same, beside a coordinate system that was read,
when the header counts more records than the file holds.
Remote URLs to single-label hosts, private-network suffixes and private,
loopback or reserved IP literals are refused. A public name whose DNS points at
a private address is not refused, because the address is not known before the
request.

#### Streamed sources

Only one streamed source (COPC, EPT or 3D Tiles) is open at a time, and it
cannot share the view with static layers. A local LAS or LAZ too large for
memory streams from disk; it replaces an open stream but keeps the static
layers.

A tile that fails to load is tried up to four times, with a growing wait between
attempts. After that it stays missing until Retry missing tiles is pressed in the
streaming panel or the browser reports that it is back online; each gives it four
more tries. A tile that loads but cannot be drawn follows the same rule. The same retry reads again the COPC and EPT hierarchy pages that did
not load. It is not offered for a COPC page that is damaged, for a
hierarchy page that contradicts the others, or when the file on the server changed since it was opened.
A COPC tile answered with another ETag, modification date or file size has the
same four tries, so a host whose servers name one unchanged file differently can
leave tiles missing. A tileset with a `tileset.json` or subtree file that does not load is
not opened. Copy view link is off while a streamed scan is shown.

Binary EPT tiles decode on the page's main thread, so a large tile can delay a
frame.

Analyse this area reads a COPC scan only, open alone, in a projected CRS with a
known length unit and not on Web Mercator, World Mercator, PDC Mercator,
Mercator 41 or another Mercator grid refused at the scan. An area that needs more than 100,000 nodes is refused, and an
unreadable node marks the result incomplete.

A gap in the hierarchy of a COPC file counts for the whole file, wherever it
lies. A gap is a page that did not load, an entry that is not valid or is too
large, a page or a node listed twice or under a page of another key, two
nodes with overlapping byte ranges, or node counts that do not add up to the header's. The file does
not say where the points of most gaps would lie. So a clip box export at full
resolution, an editable copy, and a profile read from the file are refused even
when the gap is far from the box or the line, and an area is marked incomplete.

On a streamed scan the Scan QA
report's Scan quality section is built from what the source declares, not from
every point. It reads how the classification codes
arose from the declaration OpenLiDARViewer writes into its own LAS files, for
COPC files and LAS or LAZ files streamed from disk. EPT datasets and 3D Tiles
tilesets hold no declaration, and their codes are stated as the producer's, as
for a LAS from another writer. A crop exported from a streamed scan states
how its codes arose, as an export of the whole file does; when the
declaration could not be read from the file, they are marked of unknown
origin. On a 3D Tiles tileset the section lists colour only
when the loaded tiles carry it. See
[streaming.md](streaming.md).

#### Tile index

A tile index (`.vpc`) is a preview. It is read up to 8 MiB, 10,000 tiles and 10,000 files, and only local files you choose are used; a web address or a path outside the folder of the index is refused. Counts and bounds come from the file headers, and the rectangles do not show that a tile is covered by points or that the survey is complete. One tile opens at a time, and no figure or export covers several tiles. A tile can be ready although its coordinate system was not confirmed; the tile then says so. A coordinate system given only as PROJJSON is not read. Two files over 1 GiB with the same name, size, time, point count and bounds are not compared whole: a file linked by hand is then counted on its own, and a tile chosen again is not marked open. The index and its links last until the page closes.

#### Storage history

The scan report's Storage history row tests a fixed set of earlier storage
grids. "None detected" means none fitted, not that no earlier grid exists. It cannot tell international and US survey feet apart, and its
p-values are model figures, not calibrated probabilities. It reads "not tested"
on anything but a resident LAS or LAZ, and when points lie so far from the load
origin that two neighbouring stored integers load as the same position (from
16.4 km at a 0.001 scale). A supported grid does not say who made the file or
whether it was edited.

#### Scan type

Scan type detection looks at shape, not size, so a room about as tall as it is
wide can open in the Object scan panel. Set Treat scan as to Interior to get
the space report and floor plan.

#### GeoTIFF image layer and flight path

An image is placed on a Z-up scan in a projected CRS. An image in the scan's
horizontal CRS is placed as it is. An image in another CRS with an EPSG code OLV
defines is reprojected onto the scan's CRS with nearest-neighbour resampling,
which moves each pixel by up to half a pixel, up to 16,777,216 output pixels
and 8192 pixels a side. Between GDA94 and GDA2020 it applies EPSG:8048, the
conformal 7-parameter Helmert with a stated accuracy of 0.01 m, without the
distortion model. Between British National Grid and WGS 84 or ETRS89 it applies
the Helmert shift EPSG:1314, and the layer info names it with its published
accuracy, 2 m in Great Britain and the Isle of Man. Between WGS 84 and a datum in the table under
[Longitude and latitude exports](#longitude-and-latitude-exports) it applies,
at each point, the EPSG transformation PROJ 9.8.1 selects there or its
inverse, and the layer info names each one with its published accuracy. The
null transformations leave longitude and latitude unchanged, so the datum
difference stays in the image. The geocentric translations for NAD83 in Hawaii
(EPSG:1252, 4 m) and the Aleutian Islands west of 172.54° W (EPSG:1251, 8 m) move positions by
about 0.7 m and 0.9 m. A NAD83 image that lies partly or wholly outside the
area of use of every NAD83 to WGS 84 transformation, as in Puerto Rico, is
refused; for the other datums the layer info says where no transformation
applies. It is refused with the reason when it needs a datum transformation OLV
does not carry (NAD27 or CGCS2000 against another datum; NAD83 against NAD83(2011); NAD83, NAD83(2011) or GDA94
against any datum other than WGS 84 and, for GDA94, GDA2020), when OLV does not
know the datum of one of them, as for CH1903+ / LV95 (EPSG:2056) and S-JTSK /
Krovak East North (EPSG:5514), or when the transform fails. Up to four image layers are
shown at once. Each is drawn whole up to 33,554,432 pixels and 8192 pixels a
side, or in windows when the file is tiled and in the scan's CRS, or comes from
a web address. Together they hold at most 67,108,864 decoded pixels, reprojected
copies counted. A layer whose copy reprojected for a new scan CRS would pass
that is hidden with the reason. A layer opened in the scan's CRS and decoded
above 8,388,608 pixels is not reprojected when the scan's CRS changes; remove
it and open it again.
16-bit and floating-point images are stretched for display only. An overview
made before an internal mask was added can hold values from under the mask in
the pixels at its edge, and those values count in the stretch. A 16-bit alpha
band is read as 0 to 255 only by the rule in supported-formats.md. An image
drawn in windows is judged by the parts read when it opens, so an alpha value
over 255 elsewhere is then drawn opaque, and a 0 to 255 alpha stays transparent
when those parts hold no 255 and the file states no maximum. The image file
is not stored in a session, and a review package carries it only up to 512 MiB.
See
[supported-formats.md](supported-formats.md#geotiff-image-layer).

An image drawn in windows is not reprojected. Its reads, windows and textures
share 128 MiB with the other images drawn that way, so the resolution can be
coarser than the screen could show, and a large file without overviews is not
drawn until the view is close enough. An exported picture holds the windows
loaded for the view. A remote image needs a host that answers byte-range
requests and lets the site read Content-Range. Its directories and block tables
can take at most 32 MiB, and an image cut into tiles of a few pixels is refused.
It is not stored in a session or a review package.

A flight path CSV, up to 1,000,000 rows, must already be in the active scan's
coordinate system and units; nothing is converted. Rows are joined in file order
with no time or speed check. The path is not drawn over a Y-up or geographic
scan and enters no measurement or terrain run. See
[usage.md](usage.md#flight-path).

#### Find surveys for this area

The search covers the USGS 3DEP COPC collection on Microsoft Planetary Computer only. It compares outlines the catalogue states, not points, and gives no coverage share. An area with holes, in several parts or across 180 degrees of longitude is refused. A partial result does not show that an area has no survey.

### Coordinates and units

#### Coordinate systems

Scans must share a coordinate reference system to be compared or analysed
together; the viewer refuses rather than approximating. Reproject, in the Export
panel and the batch converter, changes only X and Y. Assign EPSG accepts codes
from the EPSG v12.029 tables and the built-in registry, refuses a newer code as
unknown, and applies no datum transformation.

Two layers naming the same local engineering CRS are not combined, because a
shared name does not show a shared origin; set the same CRS on each layer. WKT
with no readable horizontal or local CRS counts as no declared CRS.

#### Depth, geocentric, Web Mercator and polar frames

Every elevation workflow refuses a depth-positive-down vertical reference, and
every metric workflow refuses a geocentric CRS. Reproject refuses a geocentric
source or target, and a code it has no projection definition for. Measure and
the scan report treat Web Mercator, World Mercator (EPSG:3395), PDC Mercator
(EPSG:3832) and Mercator 41 (EPSG:3994) as grid units and withhold lengths,
areas, grades and volumes, and change detection refuses them. Mercator grids
made for one area, such as EPSG:3000 to 3002 and 5641, are measured as they are.
A Mercator with a central meridian, true-scale latitude or false origin of its
own, in WKT or in GeoTIFF keys, and the Caspian Sea grid (EPSG:3388) are
measured only where the grid scale at the scan is within 1% of true scale in
length and in area. Elsewhere, and where the parameters or the position of the
scan cannot be read, they are refused in the same way. A GeoTIFF that names its
Mercator conversion by code alone (key 3074), with no parameters, is not
recognised and is measured as it is: compare a known distance first.

On the refused grids the Profile Workbench axes, the dataset story, the
space and object report, feature candidates, the ground points spacing and the
observatory voxel edge give plan figures in source units or leave them out. The
space report gives no enclosed volume and the floor plan is refused. The capture
type is not read from density or area, the observatory gives no frontier area,
and a derived classification applies its metre thresholds in grid units and says
so. Heights keep the unit the file declares, except in the object report, which
is in source units throughout; the space report says when no height unit is
declared and the grid's is assumed.

Terrain analysis scales Web Mercator by the WGS 84 ground scale at the scan's
latitude and refuses when the error this leaves passes 1%; zoom in, or
reproject to UTM. It refuses the others. Reproject in the Export panel
converts World Mercator; it has no definition for EPSG:3832 or 3994, so convert
those with another tool. Terrain analysis refuses a geographic scan beyond ±89°
latitude; reproject it to a polar CRS such as EPSG:3413 or EPSG:3031.

#### CRS overrides

A CRS override for a local file applies automatically only to a file with the
same whole-file SHA-256, once the background checksum finishes; any weaker match
is a suggestion only. If the checksum cannot be computed, the override applies
to this session only, and while the browser holds any stored correction terrain
runs and Compare refuse the file until Retry checksum, Confirm header CRS or a
chosen CRS releases it. A remote source is never hashed; its override is matched
on name, point count, extent, position and a sampled fingerprint. A CRS choice
the browser cannot store applies to the session only.

#### Units

When the horizontal unit is unknown, measurements, profiles and the PDF mark it
unverified. A projected EPSG code with no stated unit takes the unit its code
defines; a code in another unit is treated as unknown, not metres.

With no declared vertical unit, the Scan Report keeps heights in source units,
while Measure, the lasso volume and terrain analysis assume the horizontal unit. A declared vertical unit that cannot be read is never replaced:
Measure and every export withhold heights and every figure built on them. A
vertical unit other than metre, foot or US survey foot refuses LAS conversion,
as does such a horizontal unit in LAS 1.2. The contour DXF, contour SVG and map
sheet label those coordinates as source units.

A vertical system written after the horizontal one in a WKT
(`PROJCS[...],VERTCS[...]`) gives the scan its vertical datum and height unit.
One with a `Vertical_Shift` other than 0 gives only its unit, and the vertical
datum reads as not declared. One that is cut short or given twice, or has a
shift and no unit, counts as a vertical unit that cannot be read.

On a scan in US survey feet, Height measurements, the volume base level and
the profile's figures, stations and exports read in US survey feet; distances,
areas and volumes do too when the horizontal unit is also US survey feet. A
scan with US survey foot heights over another horizontal unit reads those in
the international foot.

#### Grid north

The compass, hillshade, sun shading and aspect azimuths, the profile sheet plan
strip and the contour SVG and PNG arrow are relative to grid north, up to about
3° from true north in a standard UTM zone and about 6° in the widened zones.
The view cube's north face, the Sun from control and the Relief (hillshade)
tile state where true north lies from grid north at the scan centre, as in
"True north is 1.29° west of grid north at the scan centre." The contour SVG
and PNG and the profile sheet plan strip print the true-north angle, and the
Measurements bearing gives the bearing from true north beside the grid bearing,
as in "042° grid · 043° true · true N 1.29° W of grid". All of these need a
projected CRS with a projection definition in OLV, or a WKT whose projection
OLV reads, a Z-up scan, a unit in the file that agrees with the EPSG code, and
a place that can be in the UTM zone of the CRS (the Measurements bearing reads
a WKT only when the CRS also has an EPSG code); otherwise the panels say why no
figure is given, a local frame's bearing reads "(local axes)" and a geographic
CRS shows no bearing. When the unit or the zone is the reason, the bearing, the
map sheet, the contour SVG and PNG and the profile sheet give it in place of
the angle, as in "042° grid · true N unknown: unit and EPSG code disagree". The
angle is worked out from the projection at that point and agrees with PROJ to
0.001° at UTM zone centres and edges, the widened zones 32V and 33X, British
National Grid, Lambert-93, NZTM and Conus Albers (EPSG:5070 and 6350). For a
CRS with no definition in OLV the projection is read from its WKT for
transverse Mercator, Lambert conformal conic, oblique stereographic, Hotine
oblique Mercator, Lambert azimuthal equal area, Albers equal area,
Cassini-Soldner, Mercator, polar stereographic (variants A and B) and Krovak
East North. It agrees with PROJ 9.8.1 to 0.000001° for EPSG:2227 in US survey
feet (WKT1 and WKT2), for WKT2 of NZTM, Stereo70, CH1903+ / LV95, LAEA Europe
and Australian Albers, and for WKT1 (GDAL and ESRI) and WKT2 of EPSG:3413,
3031, 3995, 3976, 5041, 5042, 32661, 32761 and 5514. On a polar grid the angle
is the longitude from the central meridian, so it reaches 180°. Within 0.1° of
a pole no angle is given: it turns by degrees over a short way, and at the pole
it has no value. A scan's X is taken as easting and its Y as northing, whatever
axis order the WKT states. No angle is given when the WKT states axes in other
directions, such as south and west, or for EPSG:8044 and 8045, whose axes point
south and west, when the WKT states none. Polar grids whose axes both point
away from the pole keep their angle.

Krovak in its south and west orientated form (EPSG:5513), polar stereographic variant C,
modified Krovak and south-orientated transverse Mercator are not read from WKT,
and neither is a polar stereographic or Krovak WKT with a missing or unknown
parameter, or a polar stereographic WKT that gives a scale factor other than 1
beside a standard parallel.

#### Longitude and latitude exports

KML and GeoJSON exports apply the EPSG transformation to WGS 84 (EPSG:4326)
that PROJ 9.8.1 selects at each point, and the KML description and the
GeoJSON metadata name the one where the scan lies with its published accuracy:

| Source datum | Transformation | Accuracy |
|---|---|---|
| NAD83 | NAD83 to WGS 84 (1), EPSG:1188 | 4 m |
| NAD83, Hawaii | NAD83 to WGS 84 (3), EPSG:1252, geocentric translation | 4 m |
| NAD83, Aleutian Islands west of 172.54° W | NAD83 to WGS 84 (2), EPSG:1251, geocentric translation | 8 m |
| NAD83(2011) | NAD83(2011) to WGS 84 (1), EPSG:9774 | 2 m |
| ETRS89 | ETRS89 to WGS 84 (1), EPSG:1149 | 1 m |
| Slovenia 1996 (EPSG:3794) | Slovenia 1996 to WGS 84 (1), EPSG:15976 | 1 m |
| GDA94 | GDA94 to WGS 84 (1), EPSG:1150 | 3 m |
| GDA2020 | GDA2020 to WGS 84 (2), EPSG:8450 | 3 m |
| NZGD2000 | NZGD2000 to WGS 84 (1), EPSG:1565 | 1 m |
| RGF93 v1 | RGF93 v1 to WGS 84 (1), EPSG:1671 | 1 m |

All but EPSG:1252 and 1251 are null transformations, so the coordinates are
unchanged and differ from WGS 84 by about 1 to 2 m for NAD83 and, at epoch
2026.75, about 0.9 m for ETRS89, 0.4 m for GDA2020, 2.0 m for GDA94 and 1 m
for NZGD2000, growing every year. None is time-dependent. PROJ picks the
operation by its area of use and accuracy; a point outside every area of use
is not transformed. When no transformation applies where the scan lies, the
note says so and, for NAD83, names the geocentric translations that apply
elsewhere. The results agree with
PROJ 9.8.1 `cs2cs` to 1 mm at 35 geographic and 16 projected test points
([references](../validation/external-oracles/datum-wgs84/references/datum-to-wgs84.json)).

Three projected grids are shifted to WGS 84 by one transformation at every
point, and the note names it with its accuracy and the area it is published for:

| Source grid | Datum | Transformation | Accuracy |
|---|---|---|---|
| British National Grid (EPSG:27700) | OSGB36 | OSGB36 to WGS 84 (6), EPSG:1314, 7-parameter Helmert shift | 2 m in Great Britain and the Isle of Man |
| S-JTSK / Krovak East North (EPSG:5514) | S-JTSK | S-JTSK to WGS 84 (1), EPSG:1623, 7-parameter Helmert shift | 1 m in Czechia |
| CH1903+ / LV95 (EPSG:2056) | CH1903+ | CH1903+ to WGS 84 (1), EPSG:1676, geocentric translation | 1 m in Switzerland and Liechtenstein |

EPSG:5514 is also used in Slovakia, where EPSG publishes another
transformation. When the scan origin is outside the area named, the note says
that the accuracy is not known. Eastern Moravia and north-west Slovakia fall in
the boxes of both transformations; there the note gives no size for the
positions and says that the accuracy in Slovakia is not known. OLV carries no
OSTN15 or other grid file, so it cannot give the higher accuracy those files
allow.

NAD27, unlisted datums and projected CRS with no datum are refused; without
grids NAD27 would be tens of metres wrong (34.6 m at 100 W, 40 N). Reproject it
with PROJ, GDAL or PDAL using NADCON or NTv2 grids. A scan that cannot be in
the UTM zone it declares, such as a site grid near 0,0, is refused as well, and
so is one whose file states another unit than its EPSG code, such as feet or
yards under a code in metres or metres under a code in feet. A zone number that
is wrong by one is not detected, nor are foot coordinates that stay in the
range of the zone in a file that does not state its unit.

The contour GeoJSON and the measurement GeoJSON and KML split a line that
crosses the 180° meridian into parts at ±180°, with the end points there
interpolated. An area or volume that crosses it is split into polygons at
±180° (a MultiPolygon, or in KML a MultiGeometry of Polygons), with the
vertices there interpolated along the boundary; the measured area and volume
are unchanged. An area whose boundary encircles a pole is cut at 180° and
closed along ±180° and latitude 90° (or -90°), so it covers the pole on the
side that holds the measured area, the side bounded in the source frame. That
holds when the boundary reaches or crosses the equator. A vertex at a pole,
where the source frame holds the pole as one point, is written as two
vertices at the pole on the meridians of the edges that meet there. An edge
through a pole in such a frame gets a vertex at the pole, written the same
way on the meridians of the edge ends, with its height interpolated along the
edge. Those added edges are not measured. An edge counts as through a pole
when its ends are 180° of longitude apart and it runs along their meridians
to and from the pole, within a billionth of its length. An edge that passes
farther from a pole is written straight in longitude and latitude, so near
the pole it does not follow the edge as drawn. An area is written with no
geometry when its boundary winds round a pole more than once, which makes it
cross itself; passes through a pole more than once, at vertices or along
edges, through both poles, or through one pole while it encircles the other;
encircles or passes through a pole where the conversion to longitude and
latitude does not keep one orientation along it; or spans 360° of longitude
without encircling a pole. A measurement that
collapses to one position when rounded is also written with no geometry.

The outline of a scan that crosses 180° is not split. The site KML leaves it out
and says so, and the scan area export is refused.

OLV has no geoid model. The measurement GeoJSON writes 3D positions only for
WGS 84 ellipsoidal heights in metres (EPSG:4979). The site KML writes absolute
altitude only for EGM96 heights in metres and clamps other heights to ground.
Apply a geoid model yourself (for NAVD88, GEOID18) for ellipsoidal heights.
In Mexico, INEGI's
[GGM25](https://isgeoid.polimi.it/Geoid/America/Mexico/mexico25_g.html) (2025,
a 1 arc-minute grid, stated accuracy 10 cm inside Mexico) replaces GGM10.

#### Position precision and multi-layer mounting

Positions are 32-bit floats around a local origin, so their step grows on wide
scans (about 16 mm at 200 km). A figure whose error bound passes
10 mm is withheld in the panel and every export; load a smaller tile, or COPC.

A file that itself stores survey coordinates as 32-bit floats (a binary PLY or
PCD, a single-precision E57, a PNTS tile, a glTF, a binary EPT) holds them
centimetres to decimetres apart, 0.25 m at a northing of 3,200,000 m. Figures
along those axes are withheld by the same 10 mm limit, and a smaller tile of the
file does not help: measure on a version with 64-bit or scaled integer
coordinates. A terrain surface from such a scan is graded Preview at best and
its exports are marked exploratory. The report, the DEM README and the GeoTIFF
metadata state the step. A LAS, LAZ, XYZ, ASC, PLY or OBJ export, and the text
file beside a CSV, state it as text. The app reads that text back from the LAS,
LAZ, XYZ, ASC, PLY or OBJ file and applies the same limits, on both ground axes
at the stated step. It does not read the file beside a CSV, so a measurement or
a terrain run on that CSV is not limited by it.

Multi-layer mounting is enabled for layers that declare the same projected CRS.
Analysis stores placed coordinates in 32-bit floats, so a placement whose step
would pass 1 mm (a reach of 16,384 m on a metre grid) is refused. Exported
coordinates are exact to under 1 mm within a 16 km extent.

LAS export keeps the source scale and offset when it can. Records match the
source within 16,384 m at a 1 mm scale, 1,024 m at 0.1 mm and past 100 km at
1 cm; beyond that a record can differ by a few steps. Reprojected,
voxel-reduced, streamed and non-LAS exports are re-quantised at 1 mm. The scan
report's Draw precision bound row is a diagnostic for one camera view; see
[draw-precision-contract.md](architecture/draw-precision-contract.md).

### Measurements and volumes

#### Measurements with more than one scan open

Measurements on scans with different frames are refused together, and nothing
is converted; export one scan's measurements at a time, with that scan active.
A measurement whose scan or frame cannot be resolved is withheld. The PDF report
and saved findings cover the active scan only, also beside a streamed scan, and
leave out a measurement picked across two scans. The integrity report refuses
measurements from two scans. The site KML needs one scan open, or one
loaded scan beside a streamed one, and leaves out measurements, annotations and
saved views made on another; a message counts them. The source digest is written
only when one scan owns every measurement in the file.

A volume or a profile reads the scan it is drawn on and the shown, unlocked scans
in one frame with it. When there is none, or its points are on scans in different
frames, it has no cut and fill or no chart. Its row says why, except when all
open scans are in one frame and every one is hidden or locked.

A geographic frame refuses lengths, areas, grades and volumes, and a
depth-positive-down frame also refuses heights.

#### Area rings far from planar

An Area ring whose vertices sit further from their best-fit plane than a quarter
of its radius (about 14° of tilt), or whose edges touch or overlap, reports no
area, only a perimeter. A slightly uneven ring reports its plane area, a lower
bound on the draped surface.

#### Volumes

The polygon Volume tool, the lasso volume and the stockpile breakdown integrate
an area-weighted grid of cell median heights. Empty cells inside the covered
extent are interpolated; cells outside it are left out. Above 25% interpolated a
volume is low-confidence, and above 50% it is withheld.

A step inside one cell can shift the volume either way, high or low, by up to
one cell width times the step along its length, and points clustered on one side
of a sloping cell shift the median. Each cell
height takes out the local curvature of the surface, which a plain median
reads high on a cap and low in a bowl. With a known base the ± band is a 68%
interval for independent height noise and curvature inside a cell: it covered
the true volume in 1,203 of 1,800 held-out synthetic trials (66.8%) against a
nominal 68.3%, inside the frozen acceptance range, and in 123 to 150 of 200 on
each of nine surfaces. It leaves out spatially correlated noise and steps or
creases inside a cell, and its base-height term is a heuristic, so with the
fitted base of the lasso and polygon tools it is a diagnostic. See
[volume-band-curvature-results.json](validation/volume-band-curvature-results.json).

The lasso base is the 5th percentile of the heights inside the footprint, and in
an oblique view the footprint is shifted from the drawn outline; draw in plan
view. That percentile counts points, not area, so on a slope a side sampled more
densely pulls the base toward its own height and changes the fill; a result
states an equal-area base when the estimated change is 5% of the fill or more
and sampling noise does not explain it. A scan void over the low part of a
footprint can also raise that statement, and small density differences can go
unstated. On a regular grid of points the ± band's
surface term does not cover the shift of the cell medians. A volume saved by an earlier version on a voxel-reduced cloud was
measured without noise or Withheld filtering and says so when restored; draw it
again to apply both. A restored volume
withholds its figures when they are inconsistent or the scan's units differ from
the saved ones; draw it again. A volume saved without its units, or while the
scan's unit was unknown, is restored as saved. On a scan whose unit is unknown
the units are compared once you choose a CRS.

#### Density, coverage, labels and decimals

The Analyse density reads the loaded sample, while the Scan Report divides the
declared count by the sampled footprint, so they differ by about the stride
factor. The ground density assumes the stride is uniform. On a strided subset, the
object report's angular coverage can read much lower than on every loaded
point.

The overlay draws a capped number of measurement labels per frame, nearest the
screen centre first; zoom or pan to see others. Tabular exports write three
decimals, and a nonzero value below 0.0005 keeps three significant digits.

#### The reference plane

The reference plane is a drawing, not a surface, and nothing snaps to it. A
three-point plane takes each pick's noise into its tilt. "Use scan minimum"
leaves out only points classed as noise or flagged Withheld, so an unclassified
stray return can still set it. On a streamed scan it sets nothing; pick a point
or type the elevation.
Far lines in a low view fade out, and the grid stops at 100 major lines either
side of the centre. The plane is not drawn when the open layers share no datum,
such as tiles with one horizontal CRS and no vertical datum, and it is kept only
in a saved session.

#### Reload at higher density

Reload at higher density clears the layer's saved findings, and it stops if
those change while the file decodes. Measurements, annotations, the shape being
drawn and the open card of a new annotation are carried over.

### Terrain and change

#### The ground filter loses ground on curved terrain

The ground filter tests each return against an opened surface that cuts through
convex ground, so ground on curves is rejected: on a synthetic rolling scene it
kept 69.0% of the ground. Its figures come from synthetic scenes, not survey
data, so a terrain run whose ground came from the filter is graded Preview, not
Good; runs on the producer's class 2 keep Good. The figures and a comparison
with PDAL's `filters.smrf` (agreement, not accuracy) are in
[results-ground-filter-truth.json](../validation/cross-implementation/pdal-pipeline/results-ground-filter-truth.json)
and [cross-implementation.md](validation/cross-implementation.md).

#### Hold-out statistics

The hold-out RMSE describes a surface rebuilt from the training returns on the
delivered grid, not the delivered cells themselves. The measured-cell
reliability interval is a diagnostic: a Wilson interval set at a nominal 95%,
computed at the effective sample size of the spatially correlated hold-out
residuals. On synthetic scenes it held the true share in 350 of 600
held-out trials (58%)
and 476 of 500 development trials (95%). Variation in residual scale across a
whole scan does not show within one scan, so the interval is narrower than
nominal. The protocol and results are in
[holdout-interval-coverage-protocol.json](validation/holdout-interval-coverage-protocol.json)
and `docs/validation/evidence/holdout-interval-coverage-*.json`. A withheld return outside
the grid is counted as uncovered. The boundary share measures the survey edge
and does not depend on sampling density.

#### Terrain runs and results

With a clip box on, a terrain run reads only the loaded points the clip keeps,
which on a sample or stream are a sample of the file. Analyse the clip box from
the file reads every point only for a Keep inside clip on one streamed COPC scan
in a projected CRS, up to 2,000,000 points. Under a clip, Withheld points whose
flags were lost at load are not left out.

The Analyse panel holds one terrain result, stale once the classes, the clip box
or the coordinate system change. Flow Pulse and Terrain Access
refuse tracing and export on a stale result. Their overlays are hidden while
the result is stale, and removed when the scan closes, the coordinate system
changes, classes the run read are edited, or a new result lands. Without a background worker they run on the page
in short steps, and Cancel stops the run and keeps the result from before. The
steps have not been benchmarked on a phone or tablet.

Sun shading is a display aid for loaded scans with a readable height unit, not
in degrees. It exaggerates relief and gets coarser on very large scans.

#### Inspect terrain

Inspect terrain ranks where to check first. Level 0 means no reason was found, not that the surface is verified, and a residual shows how well neighbouring points predict a cell, not survey accuracy. An inspection covers the points the terrain run read. Sensitivity is left out until it is run. The height step search has been tested on made grids only. A terrace, a wall or a kerb gives the same result as an error in the data.

#### Repeat analysis

Repeat analysis works on COPC scans and complete area receipts, and reads checkpoints from CSV only. Partial and sampled receipts are refused. A receipt that records a whole-file hash can be repeated on a local file only. A receipt written by version 0.7.2 on a page served over plain HTTP has no fingerprint and cannot be repeated. A matching repeat shows the same result from the same file and says nothing about accuracy. The checks cover no density, accuracy or quality figure, since an area receipt states none. Checkpoints are compared only when heights and horizontal positions are in the same known unit, and the reference system of the checkpoint file is not checked.

#### Check a receipt

A match covers the checks in the list and nothing else in the receipt. The SHA-256 of the whole scan file is not computed, and the coordinate system and units are not compared with those of the scan; both are listed as not checked. The scan is identified by the fingerprint of its header and first node list. Repeat analysis compares all three when the receipt states them.

#### Open reference terrain

The raster must have the cell size and cell edges of the terrain, in the same projected coordinate system and on the same vertical reference. Nothing is resampled, reprojected or moved between vertical datums or epochs, and the cell size of the terrain cannot be set. A file that does not state its vertical reference is not compared, and neither the coordinate system nor the vertical reference can be entered by hand, so an Esri ASCII Grid needs a .prj with a vertical system. When only one of the scan and the file names a geoid model, or they name different ones, they are not compared. An EPSG code such as 5703 does not state the model. A .prj can name it for an .asc file. A GeoTIFF must name it itself, since a .prj beside one is not used. A file without an EPSG code is matched by its definition for transverse Mercator, Lambert conformal conic, Albers and oblique stereographic systems with a known datum; others are refused.

The file does not say which of its cells are measured, so its support is unknown. A surface model from a DEM package that keeps noise states nothing about its surface, so it is compared as bare earth if you say it is. The difference is not an accuracy figure for either surface. Save difference writes the figures and the difference raster to a ZIP. They are not saved in the session. The file is named with its SHA-256; that of its .prj is not recorded. Up to 16 million cells and 512 MiB are read at once.

#### Analyse by boundary

Analyse by boundary reads one polygon without holes, in longitude and latitude on WGS 84, on a COPC scan in a WGS 84 UTM zone in metres. No datum shift is applied, and a boundary that leaves the scan's zone or hemisphere is refused. The summary counts whole cells by their centre and is not weighted by the part of a cell inside. It is not an accuracy statement and is not saved in the session. A report series can print it, and a review package can carry its figures.

#### A profile read from the file

Read from the file states what was read, not how accurate the points are. It works on one streamed COPC scan with Z up, on a projected grid with a known unit. It is refused when the coordinates are in degrees or in a geocentric frame, on a world or ocean-wide Mercator grid, on EPT and 3D Tiles, when another point layer is open, when the hierarchy of the file could not be read whole, when a node cannot be read, and when the corridor crosses more than 65,535 nodes or holds more than 4,000,000 returns. The cost is estimated from the hierarchy before anything is read. One profile is held at a time, and only while its workbench is open. When it is let go, the chart of the loaded points from before the read comes back. The returns are not saved in the session.

#### Line of sight along a profile

Line of sight is experimental. It has not been compared with observations, and no accuracy is stated. It uses a straight line and one height per grid cell: Earth curvature, refraction and detail smaller than a cell are left out. A cell with no measured height gives an unknown result. It checks one line, reads at most 1,000,000 cells, and is not available on phone widths. It does not map the area visible from a point.

#### Flow Pulse

Flow Pulse is topographic D8 routing, not a rainfall-runoff, infiltration or
flood model. Accumulation counts cells, not water. Its peak flow is a
rational-method estimate that assumes uniform, constant rain and one runoff
coefficient, with no timing or channel hydraulics. Above 0.8 km² it is
indicative only, and a catchment reaching the survey edge gives a lower bound.
Paths may cross interpolated ground and flat cells are reported unresolved.
Without a horizontal scale, areas and peak flow are withheld. Grids above 4,000,000 cells are refused. See
[terrain-flow-pulse.md](terrain-flow-pulse.md).

#### Terrain Access

Terrain Access is a geometry screening, never a safety guarantee. It does not
model soil, traction, rollover, weather or vegetation, and it never calls a
route safe or passable. Vehicle length is recorded but not enforced: clearance
is width only. Grades are conservative, so a small steep feature can block a
route, and the conservative policy can leave no route on a patchy grid. On a
sampled terrain the obstruction limit is always marked estimated. Grids above
1,000,000 cells are refused. The refusals are listed in
[terrain-access.md](terrain-access.md).

#### Observatory

Observatory is a preview. An E57 scan with no pose gives no scanner station, and
a file with no posed scan cannot run. No-return evidence comes only from a
structured scan grid whose records the file marks as direction only (E57
invalid state 1) or as no return (PTX); other files carry none, and the panel
says so. No maximum range is read from the file, so a no-return ray marks a
direction and never marks a voxel as empty. Acquisition coverage is not
complete. Suggested station positions are not
checked for reachability. The region cannot be edited. Per-point evidence
colouring is not connected to the shipped workflow.

#### Contours

The finest contour interval is 0.1 in the vertical unit (m or ft). Intervals of
0.1 and 0.25 need a measured surface RMSE, and an interval finer than twice the
RMSE is unavailable. A scan with no offered interval between its lowest and
highest ground gets no contour lines. Contour Studio exports are previews when
the terrain check grades the data as caution. See
[contour-studio.md](contour-studio.md).

#### Change detection

The app has no general registration tool. Epochs in the same horizontal CRS are
compared as supplied, so misregistration shows as change. Epochs without a
common CRS are aligned only when the relief constrains the fit; a plane or
single ridge is refused. An accepted fit applies yaw and a horizontal shift, not
the fitted height, and is withheld when under half the sampled points
find a partner within three mean point spacings, or the residual passes 0.75
spacings. Its residuals are fit statistics, not registration uncertainty, and
acceptance on noisy relief does not prove the surface constrained it.

No vertical offset between epochs is removed unless the user asks, so by
default a datum difference or sensor bias shows as change everywhere. A
comparison run with a Keep-inside clip box on states the median, NMAD (1.4826 x
the median absolute deviation) and mean difference, after minus before, over
the cells in the box that both epochs measured. The box marks ground the user
calls stable; its height range is not used. A median beyond the level of
detection is reported as an offset that suggests a datum difference or sensor
bias. The check itself subtracts nothing and gives no figures below 30 cells.
It reads the user's claim of stability; it does not test it.

With 30 or more cells, Compare elevation offers Remove the stable-ground offset,
off by default. Turned on, it subtracts the stable-ground median from every
compared cell and recomputes the classes, volumes and totals from the corrected
grid. The result, the difference raster and its metadata, and a review
package's comparison then come from the corrected grid and state the offset and
the number of stable cells it came from; a package made without it records no
correction. The check's own figures are from the uncorrected difference. The
level of detection keeps its own terms, and registration uncertainty is not
measured: the NMAD over the box is not an independent estimate of it and enters
neither the threshold nor the volume band. A box that holds real change biases
the correction by the change it holds.

Compare states the UTC days each scan was recorded, read from its per-point
GPS time, as the days of the 0.1 % and 99.9 % quantiles of the point times,
and warns when the Before scan's median time is later than the After scan's.
It swaps nothing and changes no figure. Only Adjusted Standard GPS Time gives a
date: GPS Week Time holds no week number, so a scan that stores it, or has no
GPS time, is not checked and the result says why. Times that are not finite,
flagged invalid or exactly 0 are skipped, and a scan whose times all lie within
one week of 0 is read as week time. Times that give dates before 1980 or
in the future, as milliseconds and GPS seconds without the 1e9 offset do, are
not used. The LAS header's file creation date is not
used. GPS time is converted to UTC with the leap-second table through
2017-01-01. Above 262,144 usable times per scan, the dates and medians come
from an even sample of them.

The level of detection follows Wheaton et al. (2010) and is a lower bound,
because registration uncertainty is not measured. Each epoch term is a hold-out
RMSE, including the epoch's own bias, not checkpoint accuracy. The threshold
is at least 0.1 m and labelled incomplete, or a fixed 0.1 m labelled "assumed,
not measured" when no term is known. Only cells with measured ground in both
epochs are differenced, so cells under dense vegetation can drop out. Grids
that do not match exactly are refused, not resampled, and the shared cell is at
least twice the mean point spacing of the sparser epoch. A change equal to the
level of detection reads as unchanged, and so does one beyond it by less than
the single-precision rounding of the two heights: about 0.02 mm for heights
within 100 m of the height origin when both scans load near it, and about
0.05 mm when the stable-ground offset is also removed. A scan loaded far from
its own heights has a coarser rounding. In a file that stores its heights as
32-bit floats, a change equal to the level can still read as a gain or a loss.

A review package records the Compare result as run. Per-cell uncertainty reads
Unquantified unless every level-of-detection term is known. Gain, loss, net,
comparable area and the difference raster are withheld when the scans are not
in one confirmed frame and grid, the horizontal unit is unknown or in degrees,
or no cell is shared. Acquisition dates are the ones the author enters; the
recording dates read from GPS time and the survey order line are packaged
beside them.

#### Checkpoints

Checkpoints are compared with the current terrain run, each with the height of
the cell that contains it, with no interpolation and no datum
conversion. Units are converted for LandXML points only. Only
independent checkpoints enter the figures, which need at least 20 with a
height, pooled and per stratum. A checkpoint over a cell with no height lowers
the share within tolerance. No share is given when the ID of an independent
checkpoint on the terrain, with or without a height, repeats, is also listed
with another usage, or is on a line whose usage cannot be read. The accuracy
figures apply the same rule to the checkpoints with a height only, so they can
be given when the share is not. The file needs a header row and decimals
written with a point; one whose first line holds values is refused. The pooled figures include checkpoints on
interpolated cells, whose differences describe the interpolation as well as the
ground. Each row says which kind of cell it is, and the dialog also shows a
figure over measured cells only when it has at least 20 checkpoints; that
figure covers only those checkpoints and is not written to the results CSV.
Cells are interpolated where the scan has no ground returns, so the gap between
the two figures is not a measure of interpolation error. The figures describe
this terrain at these checkpoints and are not a survey accuracy class. See
[checkpoints.md](methods/checkpoints.md). Building the CSV and summary ZIP of
100,000 checkpoints holds the page for about half a second.

Review on scan draws markers only when the scan names its coordinate system. The coordinate system and vertical reference of a checkpoint CSV are not read, so an offset between two vertical references shows in every difference. Checkpoint markers are drawn through the scan, so a marker can show in front of points that are nearer.

From LandXML only the points in `CgPoints` are read. Surfaces, breaklines, alignments and survey observations are left out and listed, and references between points are not resolved. Horizontal datums and vertical references are recognised by name. The name of a projection or zone is shown and not checked, so a wrong confirmation of it is not detected.

### Exports and sheets

#### Report series

A report series holds up to 50 items of the active scan, and the last zone summary only. Maps need a current terrain result of that scan and are not made on Web Mercator. Pictures show the points loaded and the layers on screen, have no scale and carry no accuracy figure. A saved view gives its camera, not its display settings. Attached files are not printed. The Classic style is not offered. Characters the PDF font does not have, such as Cyrillic or Chinese, are printed as "?", and the page and the dialog say so.

#### Report digests and signatures

The integrity report's digest is an unkeyed SHA-256: anyone can recompute it,
and it does not show who made the report. A source-file check shows only that a
file has that SHA-256. A report with no digest, or from several sources, cannot
be checked.

"Sign this report" detects changes after signing and links reports signed by one
key. It does not show who holds the key, when it was signed, which file it came
from, or that the figures are right. The key lives in one browser profile, and
clearing site data deletes it.

#### Digests and provenance some exports cannot carry

- Streamed scans record no source digest, except Analyse this area on a local
  COPC file. Scans opened without their file record that the bytes are not held.
- Point and measurement CSVs carry the digest and CRS only in a
  `.provenance.txt` sidecar.
- A figure PNG of several layers, and a terrain analysis over several sources,
  carry no single source digest. The session file carries no digest of its own
  contents.
- The batch converter records the CRS the file declares, not one set in the app.
- Classification provenance in LAS, XYZ and ASC is text that most GIS tools do
  not show, and hand edits are stated for the whole file, not per point.
- Point-list, ground-points and profile returns CSVs, and the CSVs inside
  analysis packages, have no UTF-8 byte-order mark; import them as UTF-8 text.

#### LAS export

LAS 1.4 writes the CRS as WKT from the scan's own valid WKT or from its EPSG
code. OLV holds the WKT of 5,230 projected codes, State Plane and national grids
included, and of a short list of geographic codes. It refuses other codes:
deprecated ones except EPSG:25838, those in units other than metres, feet or US
survey feet, and 84 whose projection or axes WKT1 cannot hold unchanged, such as
the Colombian urban grids, NAD27 / Michigan, S-JTSK / Krovak (EPSG:5513) and the
Gusterberg grid (EPSG:8044). A code whose unit the file contradicts is refused
too. Write these as LAS 1.2 with GeoTIFF keys. LAS 1.4 also refuses a vertical
code outside the
supported table, and heights with a unit but no datum unless the unit is the
one a WKT reader assumes, because no datum is invented.

Class codes whose meaning differs between LAS 1.2 and 1.4 are written unchanged,
except key-point and overlap. LAS 1.2 refuses each loss until you tick its
option, then stores scan angles as whole degrees and returns above 5 as 5. It
cannot keep the return-numbers-generated flag. See
[supported-formats.md](supported-formats.md#point-cloud-export).

A LAZ export writes the whole LAS file in memory first and compresses it in a
background worker, so the LAS file and its compressed copy are held at the same
time. A LAZ of point format 6, 7 or 8 needs a reader with LASzip 1.4 support
(layered compression); older LAZ readers open formats 0 to 3 only.

A reduced display view exported without "convert at full resolution" writes scan
angle, user data, scanner channel, scan direction and edge of flight line as 0.
A field that only some loaded chunks of a streamed scan carry is left out. A return number of 0 is written as 1. Most readers do not show the
text area where LAS records these conversions.

A class description record (LASF_Spec record 0) that is not the standard 4,096
bytes, or the 4,080 of LAS 1.2, is not read, and its bytes are not written to a
derived file. The Export panel and the written LAS file say so; the information
loss list does not count it. In a LAS file made by an earlier version from such
a source, the class names can be wrong.

#### Information loss list

The list covers the converter's LAS, XYZ and ASC outputs, not the quick PLY,
OBJ, XYZ and CSV buttons. It does not look at LAS header records other than the
coordinate system, class descriptions and extra bytes, or at rounding made when
a source is read into 32-bit positions. It does not count the metres that the
E57 and glTF specifications give when an output leaves the unit out, or a
coordinate system name that is another spelling, or a part, of the name of its
EPSG code. LAS 1.4 holds return numbers up to 15 and scan angles in steps of 0.006 degrees up to
180; a value written otherwise is listed. Before a file is read, the batch
converter lists losses only for LAS and LAZ. Counts are per field, so one point
can be counted in several. A check reads the file, and the conversion after it
reads the file again.

#### Up axis

The converter rotates a local Y-up model to Z-up only when you tick that option.
A PLY or OBJ under a CRS is assumed to store easting, northing and height in X,
Y and Z. A glTF or GLB under a CRS is not analysed or measured until its axes
are reconciled. A local Z-up PLY with no CRS is measured along Y until a CRS is
assigned. Layers with different up axes are not analysed together.

#### Vertical CRS in rasters

DTM and DSM GeoTIFFs carry a vertical CRS only when it can be written as an EPSG
code in the height unit; otherwise the README gives the reason. A geoid model
the scan names is written in the name of the vertical CRS. It is left out when
OLV does not recognise its name, when it is a global gravity model such as
EGM2008 on another datum, or when the scan's vertical name states more than the
datum and that model, such as a second model, an epoch or a local adjustment. A
borrowed height unit becomes part of a written vertical CRS. Heights in a unit
other than metre, foot or US survey foot get no vertical CRS or band unit.

#### What a streamed scan exports

EPT, 3D Tiles, and COPC beside another scan export only the display sample. A
LAS export of a COPC or EPT display sample writes scan angle, user data, scan
direction and edge of flight line as 0, and in LAS 1.4 the scanner channel too;
LAS 1.2 has no field for it. The export names each of these fields the source
has: all of them for COPC, and for EPT the ones its schema declares, so an EPT
that declares none gets no notice. A full read of a local LAS or LAZ streamed
from disk, or of a COPC open alone in a Keep inside clip box, is refused above
1 GiB of records (about 35,791,394 points for 30-byte records), and a COPC read
above 100,000 nodes. An editable copy of a clip is refused above the point
budget of the device, and above the memory limit of one load or 2 GB, whichever
is lower. Its memory is estimated as 100 MB plus 60 bytes per point and 7 bytes
per byte of the point record, set above the peaks measured in Node
([benchmarks.md](benchmarks.md#editable-copy-memory)); graphics buffers are not
counted. A refused or failed read writes nothing. See
[supported-formats.md](supported-formats.md#point-cloud-export). A returns
export of a streamed scan holds only the loaded points, unless the corridor was
read from the file, and one whose CSV would pass 1 GiB is refused. Where measured intensity was not kept, a returns export
writes the display value in an `intensity_display` column.

#### Images, sheets and reports

Figure exports and the orthographic PNG are held to 8192 px on the longer edge
and 16,777,216 pixels in all, so large requests are scaled down. Gaps in a
sparse cloud are transparent; a larger point size closes them.

Classic sheets, the scan report, any report not listed under Language in
[usage.md](usage.md#sheet-options), every data file and the app itself are in
English, and a report sentence with no translation is written in English. A
profile corridor above 400,000 returns is thinned. Classic sheets
draw no measurements. Map sheet scales are rounded to two significant figures,
so the scan can be up to a tenth smaller than the frame allows, and a scan with
no known unit prints no ratio. Other sheet limits are in
[usage.md](usage.md#sheet-options). The reproduction pack's metrics match
exactly only under the Node version in `.nvmrc`.

#### Ground points export

The export reads only a scan opened from a local LAS or LAZ file that names a
projected CRS with a known horizontal unit, and takes its class 2 returns as
given. It uses the CRS named in the file, not one set in the Inspector; when the
two differ, the dialog and the files say so. Each row is one observed return; a
cell with no eligible return has no row, and nothing is interpolated. The row
count describes output size only, not terrain accuracy. One export keeps at most
10,000,000 rows. A vertical datum the file does not record is written as
`unknown`. See [ground-points.md](methods/ground-points.md).

### Sessions and review packages

#### Session caps

Opening a session refuses a file of more than 64 MiB, or with more than 512
frame layers, 20,000 measurements, 100,000 saved views, annotations, layer
groups or profile samples, 1,000,000 points in one measurement or 1,000,000
positions in one flight path. Text fields have length caps, and the editor
refuses to save a note above 1,000,000 characters (see
[usage.md](usage.md#session-files)). Nothing is cut to fit: Save session
refuses to write a file that would not open, so split a large project
into several sessions. An analysis history above 4 MB is left out of the file.

#### Class changes in a session

Class changes are restored only onto the same file loaded the same way: the same
SHA-256, point count, load basis and loaded positions. The positions are not
compared on a full load of a file with rows 0 0 0 beside points at projected
coordinates, which v0.7.2 held about zero. A display sample on a device with
another point budget loads other points, so nothing is applied. Class data is
limited to 32 MiB per session; past that, the largest scans' class data is left
out (export those scans as LAS). Class changes for a file that is not open are
held in this page only. A full-resolution export refuses while the classes
differ from the file. OLV 0.7.1 and earlier ignore saved class changes. The
matching rules are in [usage.md](usage.md#session-files).

#### Work held for a scan that is not open

Work for a scan that is not open is held until it opens. When the last loaded
scan is removed while a streamed scan, or the preview of a large LAS or LAZ,
stays open, the measurements, annotations and saved views on it are held too,
with those on loaded scans removed before it, and a message names the files.
When one of several loaded scans is removed, its work stays in the lists.
Sessions and recovery copies leave it out until its file is open again, and the
question before it is replaced or closed says how many items that is. Work on a
scan whose file could not be identified is not held: it stays listed and is left
out of sessions. After a reload it is offered again only while recovery is
on and the copy fits the journal (4 MB, or 512 KB in the local storage
fallback). Copies expire after seven days. Work on 3D Tiles is not kept for
recovery, and a message says so; Save session keeps it. Closing every scan keeps
held work. The journal has room for five copies in all. They hold work that
waits to be restored, work of other tabs, work held for scans that are not open,
and work on the open scans. Work that finds no place is not kept, and a message
says so. In local storage the copies share 512 KB; work that does not fit beside
the copies that have to stay is not kept, and the message says that it is too
large for the storage of the browser. A copy leaves out the flight path and
names it. A clip box held for a scan that is not open is stored only while a
loaded scan is open. The last few seconds before a crash or reload may be
missing. With one scan open, the offer closes when the page already holds
everything in the copy. An offer of work kept for a scan that was not open
closes when nothing in it is left to place on an open scan. When the scan an
offer is for is removed, the notice asks to open its file again, or offers saved
work that matches a scan that stays open. Several copies for one scan are
offered one after another, the newest first, each once until another scan opens.
Work that waited for the scan is offered after the work saved on it, unless it
holds a later state of the same item. With several scans open, an older copy of
work that is already on the page can be among them; restoring it asks before it
replaces the work on the page. When the copy also has the record of a terrain
analysis that the page does not have, the offer stays until you restore or
discard it; the analysis itself has to be run again. The offer after a reload
names the scans that measurements, annotations and views are on. It is matched
to the scan the session was saved on, so open that one last. Work naming two
scans needs both open. Work that two open scans match stays held when nothing
shows that they are copies of one file.

A measurement that stays in the list after its scan is closed or replaced reads
in source units marked unit unverified. Its heights, grades, boxes and volumes
are withheld with the reason, its profile chart shows local heights, it has no
support grade, and it is not sampled again on the points of another scan. A
measurement picked on several scans gives no figure while one of them is not
open.

Measurements, annotations and saved views placed on the preview of a large LAS
or LAZ are held for that file when its index does not complete, and closing
every scan keeps them. A shape still being drawn on the preview is finished
and held with them when it has enough points, all on the preview; otherwise it
is cleared, and a message says so. When the same file opens, they are placed after you confirm it
is the same file; if you decline, they stay held. The recovery journal keeps
the saved views with the other held work. It leaves the views out when the
entry would pass its size limit, and the recovery notice says how many. While
the index is built, the journal stores the work on the preview in a copy of its
own, which takes one of the five places, and offers it when the same file opens
after a reload. That copy leaves out the camera and the clip box set on the
preview, a shape still being drawn, an open annotation card, and a measurement
with points on both the preview and another scan. Nothing is stored while a
scan is being put in the scene or while a question about the open waits for an
answer; work from that time is stored after it. Undo does not bring back a
measurement deleted on the preview once a cancel, a failed index or a sample
has ended the preview, nor work that is held for a removed scan. Save session
leaves held work out while the open scan has no recorded identity, as with a
streamed scan alone, and a message says so and names the file to open.

Beside a static layer, work picked on a LAS or LAZ streamed from disk belongs
to the streamed scan. A session keeps it. Measurement exports and reports leave
it out until the other scans are closed. The active loaded scan keeps its own
coordinate system and units in its measurements, lasso volumes, terrain runs,
point files and reports. The state strip, the colour bar and the full-cloud
check use those of the streamed scan. A terrain run reads the loaded scans
only. The two scans are not placed in one frame, so a measurement with points
on both states no figure, and a saved session leaves it out and says so.
Importing that session with only the streamed scan open places the streamed
scan's work. The other scan's work and saved views are held for it, and its
coordinate system and view are not applied.

The camera and the clip box each belong to the scan they were set on: the
streamed scan if one is open at the time, else the active layer. A camera moved
to an annotation, a measurement or a result belongs to the scan of that item,
one that focused a picked point to the scan of the point, and one a saved view
restores to the scan of the view. It stays on that scan while you orbit, pan or
zoom, until you make another layer active, frame the scans, choose a standard
view, or go to an item or a point of another scan. A clip box you resize, with
its handles or its bounds, stays on its scan while that scan is open. Fit to
scan puts it on the current scan, and so does the first resize after its own
scan is removed beside other loaded scans. When the last loaded scan is removed
beside a streamed one, a streamed scan is replaced beside a loaded one, or a
preview ends before its file is open, a clip box you set on the scan that leaves
is taken out and held for its file, and a message says so. It comes back when
that file opens again, unless another box is set. One box is held; a later one
takes its place, and the message says so. The box fitted when a scan opens goes
on the scan that is current when you first turn it on or resize it. A clip box
made from a box measurement belongs to the scan its corners were picked on. With
corners on two scans it moves only when both move alike; else it stays, and a
message says so. A saved view keeps the scan of its camera and the scan of its
clip box, and so does a session file. A view made on a COPC or EPT records that
scan by its name, point count and content fingerprint. A view made on 3D Tiles
records none, because a tileset states no point count and has no content
fingerprint. A view saved while either scan is closed records the current scan
for it. A session file records the closed scan for the clip box, and for a
camera that went to a place on it. When that scan could not be identified, both
are left out, and a message says so for the clip box; with no streamed scan open
they stay when the active layer is drawn from the same origin. A file keeps only
the first scan of a clip box with corners on two. A clip box you set and turned
off is kept in the session file and not in a saved view. A session saved by OLV
0.7.2 or earlier has no record of such a box. An annotation whose pin is moved
to a point of another scan belongs to that scan, and so does the camera view
saved with it. When that scan is then drawn from another origin, the view moves
with it. A new annotation placed on that scan saves its own view. When the pin
is moved while the scan of the annotation is closed, the annotation belongs to
the scan of the new point, and Undo gives it back to the closed scan.

The camera and the clip box of a file that records no scan for them belong to
the scan its summary names, which is the streamed scan if one was open. A camera
or clip box on a scan that is not open is applied when an open layer shares the
frame of that scan; otherwise it is not applied, and the import names the scan.
A saved session keeps the clip box of a scan that is not open, on or off, also
one held when its scan left, and a camera that went to a place on such a scan.
With a streamed scan alone both are left out, and a message says so for the clip
box, unless they are on a removed layer of the streamed file. A session holds
one clip box: when the open scan has its own, that one is written, and a notice
says the other is left out. The coordinate system and the filters belong to the
summary's scan. The reference plane and the flight path belong to the loaded
scan that was active, or to the streamed scan when it was open alone. A
coordinate system set by hand on any other open scan is left out of the file,
and the message about the save names that scan. A view waits until the scan of
its camera and the scan of its clip box are both open. Going to a listed view of
a scan that is not open moves nothing when no open scan is drawn from the same
origin, and a message names the file to open. A view of a closed layer is left
out of a saved session, with a notice, when the layers that remain cannot place
it.

A session is matched to its own scan among the open ones, whether that scan is
active or beside a streamed one. When only another file of that name is open, the
import says so and the session waits. One session waits at a time, and the import
that replaces it names it.

Importing a session replaces work an earlier import left waiting for a scan,
after asking. The import says how many items it replaced. A shape being drawn
stays open. It is cleared, with a message, when the coordinate system of the
session moves the scans it has points on apart. Work that was placed on a
preview or on a removed scan stays held, except a measurement or annotation the
file holds in another state, such as a note retitled since the save: the import
asks before it replaces that one too. Importing the same file again brings back
items deleted since the first import.

A session saved by OLV 0.7.2 or earlier does not record the scan of a view. Its
views, camera and clip box are read as those of the scan its summary names, or
of an open layer that shares that scan's frame. A view made on a static layer
beside a streamed scan is therefore placed as a view of the streamed scan, and
can be off by the distance between the two origins. When the streamed scan is not
open, these views are left out and the import says so.

In such a file, a measurement made while a scan was streamed beside layers may
not say which of them it is on. It is placed only when the same scans are open in
the same order, where it reads as work of the active layer; else it is left out
and the import says so. The same holds for a note that names no file.

A session imported with no scan open waits for its scan. Until a scan opens, Save
session and the recovery copy are refused; the imported file keeps the work,
without edits made since. When the scan opens as a loaded scan, the session is
applied with those edits. If another scan opens first, they wait with the session
until its scan opens. Closing the page drops them, and so does importing another
session, which asks first. That question offers no save.
A streamed scan that opens first clears the session, except when the session
names it as the scan an unsaved copy was made from: the session then waits for
the copy. That scan is known by its content fingerprint when both the session
and the scan have one, else by its file name. Session work edited before a scan
opens as a streamed scan is not kept; a question counts it before the scan opens.
When the work is edited while the index of a large LAS or LAZ is built, the
question is asked again before the streamed scan opens, and Cancel ends the open
and discards the index just built. A profile resampled over the preview is not
counted as an edit.
The session is applied to the copy as it was saved, so an item deleted meanwhile
comes back, and the question counts it.

A streamed scan is matched to held work by name, point count (within 0.5%) and
extent (within 1%), which does not prove it is the same file, so you are asked
first unless the browser holds the file and its SHA-256 matches. Work placed on
a preview is also matched by name, declared point count and a fingerprint of
the start and end of the file, because the finished scan of a truncated file,
or of one with no usable header bounds, states another count or extent. 3D
Tiles are not checked, and LAS or LAZ streamed from disk is checked only
against work placed on the same file: on its preview, on the file loaded as a
layer, or, beside a static layer, on the streamed scan.

#### Coordinate system in a session

A session restores a coordinate system only when its author confirmed it, and
only for this visit unless you choose Keep. It replaces a different CRS or unit
in the file only when the open scan strongly matches the session's scan. With
several scans open it applies to the session's scan alone. A
projected CRS over a file that declares a geographic one, or the reverse, is not
applied; any other conflict of CRS, unit or up axis refuses the whole session.

A coordinate system picked for a layer, or carried by a session, can change where
that layer is drawn among the others. Its measurements, annotations, saved views
and a shape being drawn on it keep their survey positions and move with it. A
measurement with points on that layer and on another does not move; a message
counts them. A shape being drawn on layers that moved apart is cleared, with a
message.

#### Review packages and attachments

A package over 4 GiB is refused; leave the scans out and send them separately.
Only scans opened from a local file with a whole-file SHA-256 are included. A
copy of a scan recorded without one cannot be checked and opens as it is. A 3D
Tiles tileset is recorded by its address only, so nothing in the package can
confirm that it is the same data. Unheld or mismatched attachments, a comparison
whose scans are not both in the package, and an image layer over 512 MiB are
left out and listed in the preview.

Terrain replay inputs are offered only for a complete analysis of an area, and
hold at most 2,000,000 points, margin included. They put point coordinates in
the package. A replay repeats one terrain with the same methods and compares it
with its receipt; it does not show that the terrain is accurate, that the points
came from the scan, or who made the package. Heights are compared exactly, and
browsers can round the last digit of a calculation differently, so a difference
in height found in another browser than the author's does not by itself show that
the inputs were changed.

Attachments are PNG, JPEG, WebP or PDF, up to 50 MiB each and 20 per
annotation. Their bytes are held only while the scan is open or its work is held
after a preview, or after the last loaded scan was removed beside a streamed
one, and a session file keeps only their name, type, size and SHA-256. See
[usage.md](usage.md#review-packages).

### Browsers and hosting

#### Browsers and operating systems

The app runs in Safari 16.4 (iOS and iPadOS 16.4), Chrome and Edge 98, and
Firefox 114 or later, with the full layout from Chrome 111 and Firefox 121.
The automated tests run on Linux in Chromium, Firefox and WebKit, with a start-up
test in Chromium on Windows. They do not cover macOS, Android or ChromeOS
browsers, or real touch devices.

- The point budget is the same on a software renderer, so large scans run
  slowly. A browser that masks the renderer name gives no notice.
- A lost WebGPU device needs a reload.
- A trackpad pinch in Safari on macOS has not been checked on a device.
- Measurement points and notes are placed on the scan with a mouse, pen or
  touch. There is no keyboard way to place them.
- A Windows 2-in-1 or ChromeOS convertible used by touch keeps the smaller
  desktop controls.
- Downloads inside in-app browsers may not save. An in-app browser the user
  agent does not name shows no notice.
- When part of the app fails to load in Safari, the page is not reloaded on its
  own.
- A tab that stays in front is checked for a new deploy every 30 to 35
  minutes, so it can run an older version for that long.
- An idle scene draws one frame every 1.75 seconds, so some changes take that
  long to appear. Without GPU rendering an idle large cloud still uses some CPU.

#### Embedding

The viewer starts in a frame only when the parent is on its own origin or on the
build-time `OLV_EMBED_ORIGINS` list, empty by default. Firefox does not report
framing origins. In a build with origins on that list, a viewer framed by an
unlisted site therefore starts in full there, and only its message bridge
ignores that site; with an empty list it does not start. Hosts that can send
headers should also set `frame-ancestors`. A `load-file` message is capped at 256 MiB; see
[usage.md](usage.md#embedding-origin-and-security).

## Not in scope

Full GIS layers and analysis, photogrammetry, survey-grade measurement, vertical-datum transformation, and editing point positions or attributes other than class are left to dedicated tools.

The open gaps of this release, and what its measured values do not show, are in [KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](releases/KNOWN_LIMITATIONS_v0.7.3-alpha.1.md).

## Reporting issues

If something does not work as described, please open an issue. See [CONTRIBUTING.md](../.github/CONTRIBUTING.md).
