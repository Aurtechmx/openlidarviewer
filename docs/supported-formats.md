# Supported formats

This page lists the formats the viewer reads and writes, and the limits of each.

## Import formats

| Format | Typical source | Notes |
|---|---|---|
| `LAS` | Drone / aerial LiDAR | Georeferenced; large coordinates kept precise |
| `LAZ` | Drone / aerial LiDAR | Compressed LAS, decoded in the browser |
| `E57` | Terrestrial laser scanners | ASTM E2807; coordinates, RGB, intensity, classification, normals; multi-scan files merged; acquisition grid preserved for structured scans; a file of about 900 MB or more is refused |
| `PLY` | Phone / mobile scans | Point clouds and meshes; RGB, normals, intensity and classification read; other vertex properties named on open and export |
| `OBJ` | Mesh scans, 3D tools | Mesh vertices used as points |
| `GLB` / `GLTF` | AR tools, mobile scans | Mesh vertices used as points; Draco-compressed files open with the decoded (quantised) positions |
| `XYZ` | Survey / generic export | Whitespace-delimited text; optional RGB |
| `CSV` | Survey / generic export | Comma-delimited text; optional RGB, intensity (`intensity` or `intensity_normalised`) and `classification` columns |
| `ASC` / `TXT` | Survey / generic export | Read as XYZ |
| `PCD` | Point Cloud Library | ASCII, binary, and binary-compressed; position, RGB, intensity, normals, labels; acquisition grid preserved when the header declares one |
| `PTX` | Terrestrial laser scanners | Multi-scan text; per-scan pose applied; scanner origin recorded; acquisition grid preserved per block |
| `PTS` | Terrestrial laser scanners | Whitespace-delimited text; optional header count; 3/4/6/7-column layouts; chunked reading |
| `PNTS` | 3D Tiles point tile | A single tile; magic-byte detected; `RTC_CENTER` applied; Draco refused |
| `tileset.json` | 3D Tiles 1.0 / 1.1 | Opened by URL; streamed against the camera like COPC and EPT; PNTS content only; explicit or implicit (quadtree / octree subtree) hierarchy; other `asset.version` values refused |
| `COPC` | Cloud-optimised LiDAR | `.copc.laz`; opened by progressive octree streaming: see [streaming.md](streaming.md) |
| `EPT` | Entwine Point Tile | `ept.json` manifest + hierarchy + tiles; binary and laszip tile decode; local and remote: see [streaming.md](streaming.md) |

## Plain-text point files

XYZ, CSV, ASC and TXT files give x, y and z on each line, with colour and intensity where the file has them.

Header names:

- A first line that names x, y and z, holds no number, or starts with a word (a title such as `Site A 2023`) is not read as a point.
- The height column can be named `elevation`, `height`, `altitude`, `elev`, `alt` or `h`. The position columns can be `easting` and `northing`, `lon` (or `long`, `lng`) and `lat`, or `e` and `n`. An exact `x`, `y` or `z` wins over these names, and the single letters come last.
- The position columns are read as a pair: `x` and `y`, or `easting` and `northing`, before `lon` and `lat`. The load warning names the columns left unread.
- Names may be separated by commas, semicolons, tabs or spaces, and may be quoted. In a tab-separated header a name may hold a space (`Point ID`), and an empty field between two tabs keeps the columns after it in place. Repeated tabs that only line the columns up are read as one separator when the header's name count, or a record with no empty field, shows it.
- The names may also sit in a comment line above the data, as CloudCompare (`//X Y Z R G B`), MATLAB (`% x y z`) and numpy (`# id x y z`) write them, when that line holds one name for each column. A metadata comment such as `# instrument: total station` between the names and the data does not change that.

Refused headers (the message names the columns found):

- a longitude or latitude beside an easting or northing, with no complete pair of either kind;
- two columns for one axis, such as `elevation` and `height`;
- some of x, y and z but not all three, so an id column is never read as x;
- a title line that names two axes or an exact `x`, `y` or `z`, such as `Profile x y`, when the data has as many columns (a title with one height word, such as `Site elevation survey`, is read as a title);
- a coordinate name with a unit, such as `altitude_ft`, `easting_m` or `Z (m)`, since no value is converted (convert the values, then name the columns x, y and z);
- longitude and latitude columns named with `_deg` (rename them `lon` and `lat`);
- no x, y or z, with an id, index, name, class, time, intensity or colour column among the first three, or a `# columns:` line that lists names without x, y and z;
- two comment lines, or a comment line and a `# columns:` line, that map the columns differently;
- more names than the first record has columns;
- repeated tabs where nothing shows whether they are one separator or empty fields.

A file that names no columns, or whose header holds names the viewer does not know at all, is read by position, as x, y and z from its first three columns. For an unknown header, and for a first line of words that could be a title or a header, the scan report carries a load warning that names the line and says columns 1 to 3 were read as x, y and z.

Values:

- Further down, a line with an empty or unreadable x, y or z is skipped, and the load warning lists its line numbers.
- Whole colour values from 0 to 255 are read as bytes. Fractions, values written as `1.0`, or a `# colour: 0-1` line before the data mean 0-1 colour.
- Longitude and latitude columns that hold degree values are exported at 7 decimals, and at 1e-7 degree steps in LAS, even when the file states no coordinate system; none is assigned.
- A `classification` column is read as the point classes when every value is a whole number from 0 to 255. An empty or `nan` class is read as class 0 (never classified), and the load warning gives the count. Any other value, such as `2.5` or `ground`, leaves the whole column unread, and the load warning names its line.
- An `intensity_normalised` column is read as intensity and stays marked as a display mapping, not a measured value, so a later XYZ or CSV export names it the same way.

Class origin. A `classification_origin` column, or the `# classification:` line of an OLV XYZ file, keeps the state of the classes:

- derived or cleared in OLV: kept marked so, with the classifier's id and version;
- reclassified by hand (`edited`, `+edited`, or `# classification: EDITED`): kept marked edited, so the next XYZ or CSV export says so again;
- producer classes kept by Fill unclassified (`+filled`, or `# classification: FILLED`): kept, so a LAS made from the reopened file says the producer classes were kept. In a file of appended rows this holds only when every row is `source` or `derived:<method>+filled`; rows from a whole-scan derive or a clear make the whole file derived;
- unknown (`unknown`, `unknown+edited`, or `# classification: ORIGIN UNKNOWN`): kept marked so, never as the producer's.

## Export targets

Point data: `LAS` 1.4 and 1.2 (either can be gzipped to `.las.gz`), `XYZ` and `ASC` through the batch converter and the Export tab, and `PLY`, `OBJ`, `XYZ` and `CSV` re-exports in real-world (global) coordinates. The quick `XYZ` re-export writes the `# crs:` header the converter writes, so it reopens with its coordinate system. The quick `CSV` starts with its header row and has no comment lines; it adds `classification_origin` when it writes classes, and `source_points` (the count the source declared, empty when unknown), `read_points`, `sample_points`, `kept_points` (rows written), `point_kind` (`source-records` or `voxel-centroids`) and `selection` when it holds part of the scan. A reopened CSV keeps that selection as history for the next export; rows appended from different exports, as CSV rows under one header or as OLV XYZ files in one file, are marked `mixed` with the source count empty. A full-resolution crop of a streamed COPC states the file's declared count in `source_points` and leaves `read_points` empty. `classification_origin` is `source`, `edited`, `cleared`, `derived:<method>` or `unknown` (classes an earlier OLV build changed without recording how), with `+filled` after Fill unclassified and `+edited` after hand edits; after a fill the kept producer rows read `source` unless points were edited by hand first. LAZ is not written. Images: `PNG` snapshots of the current view (orthographic RGB, height map, intensity, classification, depth, normal, contour with legend customisation). Reports: multi-page PDF technical reports (cover page, dataset summary, embedded image exports, annotations, measurements and technical notes; three built-in templates, including a cloud-derived Scan QA report). Working state (camera, render settings, colour mode, annotations, measurements, scan metadata) is saved to and reopened from the `.olvsession` JSON package.

### Point-cloud export

Coordinates are written in the source's own axis order: the scan's shape and the way the viewer displays it never move an exported point.

Full resolution:

- On a streamed COPC scan, full resolution reads every point inside a Keep inside clip box from the file, with its stored values. It is refused with no clip box, with Keep outside, when the box keeps no points, and when it keeps more points than fit in 1 GiB of the file's records; the refusal names that number. Without the tick, a streamed scan writes its display sample, which does not hold the file's stored Extra Bytes, so the export names those fields and needs "Allow a reduced copy without all stored source values".
- A LAS or LAZ file streamed from disk is read again from its file in parts, with every attribute and flag: every point the clip box keeps, or every point with no clip on. More points than fit in 1 GiB of the file's records are refused.
- Both reads show their progress on the status line with a Cancel button. With a clip on a streamed scan the kept count is known only once the file is written, so the summary states no count or size.
- A LAS export of a whole local file reads the source again to keep what the display load does not decode: the stored 16-bit RGB, near-infrared and extra bytes in LAS 1.4, and the scan angle, user data, scanner channel, scan direction and edge of flight line. A file over 750 MiB asks first. If you cancel that read, or its records do not match the loaded points, the export is refused and "Allow a reduced copy without all stored source values" appears with what the copy would lose. Tick it and export again to write the loaded points without those values.
- A reduced display view exported without full resolution writes those acquisition fields as 0, and the summary names them before you export.

LAS 1.2 holds less than LAS 1.4. When a LAS 1.2 write would lose information, the export is refused and names the checkbox that allows each loss. Each box appears once a refusal names it, and the ticks clear when you change the format or the scan.

| Loss | Checkbox |
|---|---|
| A class above 31 | Allow classes above 31 to wrap |
| A return number or number of returns above 5 | Allow returns above 5 to be clamped |
| A scan angle beyond 90 degrees, or a scanner channel | Allow scan angles to clip and scanner channels to be dropped |
| A class number whose meaning differs: class 10 (Rail) is reserved in LAS 1.2, and high noise (18) has no legacy class | Allow class numbers to change meaning |
| The overlap flag | Allow the overlap flag to be dropped |

With returns clamped, return 6 of 7 reads as 5 of 5; the export warns, the file's text area records it, and those returns are in none of the five header counts by return. A source that declares its return numbers generated keeps that declaration in LAS 1.4; LAS 1.2 cannot hold it and the export says so.

For a PLY, OBJ or glTF model with no coordinate system whose up axis is Y, tick "Rotate a local Y-up model to Z-up" to write (x, y, z) as (x, -z, y). The file's conversion record names the rotation. The option is refused for a scan that has, or is assigned, a CRS, and a glTF scan with a CRS is refused until its axes are reconciled.

An XYZ or ASC re-save states the height unit on a `# vertical-unit:` header line when the source declares one; a unit OLV only assumed is not written. With a known EPSG code it also writes a `.prj` sidecar, which names the horizontal CRS only. Assigning or reprojecting to an EPSG code writes OGC WKT1 (GDAL flavour), which QGIS and GDAL read. Keeping the coordinate system writes the source file's own WKT unchanged, or the EPSG definition when the file carries only a code. In ArcGIS, set the coordinate system by its EPSG code.

LAS 1.4 records the coordinate system as OGC WKT: the scan's own valid WKT, or else the WKT for the EPSG code, for the codes whose definition OLV stores: the WGS 84, NAD83, NAD83(2011), NAD27 and ETRS89 UTM zones, the GDA94 and GDA2020 MGA zones, and the national grids and geographic CRSs in its built-in list. For any other code a LAS 1.4 export is refused with a message naming the code; LAS 1.2 records that code as GeoTIFF keys instead. A vertical datum goes into the same WKT, in the unit of the heights (NAVD88 in US survey feet is written as NAVD88 height (ftUS)). If the vertical datum cannot be written there, or the heights have a unit but no datum and that unit differs from the horizontal one, LAS 1.4 is refused and LAS 1.2 is offered. Assign EPSG checks what kind of CRS the code names: a geographic code is written at 1e-7 degree steps and a projected code at 1 mm steps. A code OLV cannot identify, or a compound, geocentric or vertical code, is refused with its number in the message.

### Quick exports

The quick buttons under Points on screen write the loaded cloud as PLY, OBJ, XYZ or CSV, with only the points the clip box and the class, elevation and intensity filters keep.

- The quick XYZ opens with the same `# OpenLiDARViewer XYZ export` and `# crs:` lines the converter writes, with the vertical CRS and height unit when they are known. Reopening it restores the coordinate system, and a longitude and latitude file keeps 7 decimals every time it is saved again. A scan with no coordinate system writes `# crs: none recorded`.
- The quick CSV has its header row as the first line and no comment lines, so spreadsheet and GIS readers see one row per point. On a geographic coordinate system its coordinate columns are `lon`, `lat` and `z`. The CSV carries no coordinate system code, so use the XYZ when the code must travel with the file. It adds `classification_origin` when classes are written, and the selection columns `source_points`, `read_points`, `sample_points`, `kept_points`, `point_kind` and `selection` when it holds part of the scan (a clip box, a filter, a display sample or a truncated file). Their values are listed under [Export targets](supported-formats.md#export-targets). A colour or intensity the source flags invalid is an empty cell.
- A reopened CSV, LAS or XYZ keeps its earlier selection, so the next export repeats the original counts. Rows appended from different exports are marked `mixed`, and their counts are never added together.

### Longitude and latitude exports

The Site KML, the scan-area polygon, the measurement GeoJSON, the WGS 84 contour GeoJSON and the accepted building-footprint GeoJSON write longitude and latitude. OLV applies no datum shift when it writes them, so each export checks the datum first.

- A scan on NAD27, a geographic scan on a datum the viewer does not list, a scan with no EPSG code, or a projected scan whose definition names no datum, unless its EPSG code is on WGS 84, is refused. The export button shows the reason, such as "This scan is on NAD27", and points to PROJ, GDAL or PDAL with the NADCON or NTv2 grids for the transformation.
- NAD83, ETRS89, RGF93, GDA94, GDA2020 and NZGD2000 scans export, geographic or projected. The KML description and the GeoJSON metadata name the datum and the size of the difference from WGS 84 (about 1 to 2 m for NAD83, about 1 m for ETRS89, RGF93 and NZGD2000, about 2 m for GDA94 and about 0.4 m for GDA2020) instead of calling the coordinates WGS 84.
- A point with latitude outside -90 to 90, longitude outside -180 to 180, or a value that is not finite is refused. Longitudes are not wrapped.
- The WGS 84 contour GeoJSON is the exception for a projected scan whose contours cross the 180° meridian, such as a UTM zone 60 or zone 1 scan. Each line that crosses is split at 180° into a MultiLineString, as RFC 7946 section 3.1.9 asks, and the file's `antimeridianNote` says how many lines were split. The DXF and the source-CRS GeoJSON keep the projected coordinates.
- The measurement GeoJSON follows RFC 7946: positions are WGS 84 longitude and latitude, and the file has no `crs` member. The measured values in each feature's properties are the ones computed in the scan's own frame, the same figures as the CSV, and each feature's `crs` property names that frame.
- A height is written as a third coordinate only when the scan's heights are already WGS 84 ellipsoidal heights in metres. A sea-level height (NAVD88, MSL, EGM2008, EGM96) can differ from that by tens of metres and OLV applies no geoid model, so the positions are then 2D. Each feature's `elevations_source` and the collection's `vertical_reference` keep the source heights and their datum.
- A measurement with no shape in longitude and latitude, such as a vertical wall area or a purely vertical distance, is written with `geometry: null` and a `geometry_withheld` reason, and keeps its values. So is one that crosses the 180° meridian; measure each side separately to map it.
- A scan with a local or unknown coordinate system, a refused datum or a Y-up frame cannot be exported as GeoJSON. The GeoJSON button is greyed out with the reason, and the CSV stays available. With several scans open, the button checks the scan the measurements were taken on, not the active scan.
- A scan placed in a project frame shared with other loaded scans is refused because its own origin is not used. When its coordinate system would be refused on its own too, such as NAD27 or a projected CRS OLV has no definition for, the refusal gives that reason instead of asking you to open the scan on its own.
- Reproject in Export and the batch converter refuse a move into or out of NAD27, because OLV has no NAD27 shift. They transform X and Y and leave Z unchanged.

## Phone and mobile scan exports

OpenLiDARViewer opens exports from phone LiDAR and mobile scanning apps when they are saved as a supported format. `PLY`, `OBJ`, `GLB` (and self-contained `.gltf` with embedded buffers), `XYZ`, and `CSV` all work today. A `.gltf` that references an external `buffer.bin` needs to be exported as GLB or an embedded glTF instead. glTF vertex colours (COLOR_0) are read as linear light, as the glTF 2.0 specification defines them, and are encoded to sRGB for display; normals the file declares (NORMAL) are kept for the Normal colour mode and the point inspector. A GLB or glTF file with no coordinate system opens as local coordinates in metres, because the glTF 2.0 specification gives every distance in metres. PLY, OBJ, XYZ and CSV carry no unit of their own; when you know it, choose Local coordinates in metres or feet in the Inspector's coordinate system list. `USDZ` exports need conversion to a supported format first. Whether a given export opens depends on its format and file structure, on browser memory, and on how complete OLV's reader for that format is. Export formats and free-tier options differ between scanning apps and change over time, and some formats may need a paid plan, so check the app's own documentation.

## Terrestrial laser scanners (E57)

`E57` (ASTM E2807) is the standard exchange format for terrestrial laser scanners and is read directly in the browser: nothing is uploaded and no conversion step is needed.

The parser decodes Cartesian coordinates and, where present, RGB colour, intensity, classification and per-point surface normals. It applies each scan's recorded pose (rotation and translation), drops points the file flags as invalid, and keeps large global coordinates precise. Multi-scan E57 files are merged into a single cloud, and the file's generating software is read from the header and shown in the Scan Report. An E57 file that declares no coordinate metadata opens as local coordinates in metres, as ASTM E2807 defines its Cartesian coordinates. One that declares coordinate metadata opens with no coordinate system, and the metadata is shown as the file declares it.

E57 support is tested on the libE57Format sample set, not on survey-scanner exports. E57 files that use uncommon or non-standard schema features may not load.

## Drone LiDAR and other professional point clouds

Georeferenced drone LiDAR surveys in `LAS` and `LAZ` work today, including large UTM-scale coordinates.

`PCD` (the Point Cloud Library format) is read directly in the browser in its ASCII, binary, and binary-compressed variants, with position, RGB colour, intensity, surface normals, and labels decoded where the file carries them. Positions with 8-byte float or 32-bit integer axes are read at full precision. A missing intensity (`nan`) is kept as missing, not as 0. Labels of 0 to 255 become the classification; if any label is outside that range, the labels are kept as an Extra Bytes field named `label` that LAS 1.4 writes, and no label is used as a class.

`PTX` and `PTS`, the terrestrial laser-scanner text formats, are also read in the browser. PTX multi-scan files apply each scan's recorded pose matrix, merge every scan into one cloud, and record the scanner origin (shown in the Scan Report). PTS files read the optional leading point-count line and the standard 3-, 4-, 6-, and 7-column layouts.

## Large-scale and web formats

`COPC` (Cloud Optimized Point Cloud) `.copc.laz` files stream today: opened progressively through their octree hierarchy with partial range reads and bounded memory. A COPC file at a URL is read over HTTP range requests. The URL is checked before any request, and failures name the cause. Hosts on a local or private network are refused.

`EPT` (Entwine Point Tile) is a streaming source alongside COPC: a `ept.json` URL opens an EPT dataset progressively. A hierarchy of more than 2,000,000 nodes is read only up to that point, and the open reports it. Both `binary` and `laszip` tile dataTypes are supported. Remote EPT URLs get the same checks as remote COPC. See [streaming.md](streaming.md).

`3D Tiles` / `PNTS`: a single `.pnts` tile opens today. It is detected by its `pnts` magic bytes (so a tile saved under another name still opens, and a file that only borrows the extension is refused rather than read as a tile) and placed by its `RTC_CENTER`. Draco-compressed tiles are refused.

A whole `tileset.json` opens by URL when it falls within a narrow subset of the specification: a streamed 3D Tiles 1.0 or 1.1 tileset whose content is PNTS. It then streams as COPC and EPT do: only the tiles the view needs, within the point budget. A document declaring any other `asset.version` is refused by name.

A streamed tileset reports no source point total, because the format states none. The colour modes offered are the ones a point tile can fill: intensity, classification and returns are absent from the format and are not offered.

Both refinement modes (ADD and REPLACE) stream. A REPLACE parent is swapped for its children once all of them have loaded, so a parent at the edge of the view may stay at its coarse level.

Implicit tiling (a hierarchy described by a subdivision scheme and subtree files) opens, with the same refusals as a written-out tree. Quadtree and octree schemes are read, availability arrives as a constant or as a bitstream in an internal or external buffer, and subtree and buffer URLs pass the same origin and credential checks as tile content, including the directory-escape rule. The expansion is bounded: subtree levels, tiles per subtree, external buffers, available levels, subtree count, total expanded tiles and subtree bytes each have a ceiling that refuses by name. A sphere bounding volume on an implicit tile is refused, as is a tile declaring both `implicitTiling` and `children`. The older extension spellings are refused by name.

A tile whose content is a nested external `tileset.json` is followed, so a set split across several documents opens as one scene. The count of external documents, the nesting depth and the bytes of one document each have a ceiling that refuses by name, and a document that references itself, directly or around a cycle, is refused.

Other 3D Tiles content does not open. B3DM, I3DM, CMPT and glTF content are refused by name, because mesh tiles need a renderer this viewer does not have. Draco-compressed tiles are refused.

Both the single `content` and the 3D Tiles 1.1 `contents[]` array are read, and a tile whose entries are all point clouds streams all of them.

Content is selected by the URI extension. 3D Tiles 1.1 does not require a content URI to have a file extension, so a tileset that names its tiles without an extension is not opened even when every tile in it is PNTS.

## Notes

Format support depends on the device (browser memory, GPU capacity) and on the data: its size, how it was preprocessed, and how complete OLV's reader for that format is. Very large files may need downsampling, tiling, or conversion before they load smoothly.
