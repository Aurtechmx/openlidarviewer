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
| `GLB` / `GLTF` | AR tools, mobile scans | Mesh vertices used as points; Draco-compressed files open with the decoded (quantised) positions and state the position quantisation step |
| `XYZ` | Survey / generic export | Whitespace-delimited text; optional RGB |
| `CSV` | Survey / generic export | Comma-delimited text; optional RGB, intensity (`intensity` or `intensity_normalised`) and `classification` columns |
| `ASC` / `TXT` | Survey / generic export | Read as XYZ |
| `PCD` | Point Cloud Library | ASCII, binary, and binary-compressed; position, RGB, intensity, normals, labels; acquisition grid preserved when the header declares one |
| `PTX` | Terrestrial laser scanners | Multi-scan text; per-scan pose applied; scanner origin recorded; acquisition grid preserved per block |
| `PTS` | Terrestrial laser scanners | Whitespace-delimited text; optional header count; 3/4/6/7-column layouts; chunked reading |
| `PNTS` | 3D Tiles point tile | A single tile; magic-byte detected; `RTC_CENTER` applied; Draco-compressed tiles open with the decoded (quantised) positions and state the position quantisation step |
| `tileset.json` | 3D Tiles 1.0 / 1.1 | Opened by URL; streamed against the camera like COPC and EPT; PNTS content only; explicit or implicit (quadtree / octree subtree) hierarchy; other `asset.version` values refused |
| `COPC` | Cloud-optimised LiDAR | `.copc.laz`; opened by progressive octree streaming: see [streaming.md](streaming.md) |
| `EPT` | Entwine Point Tile | `ept.json` manifest + hierarchy + tiles; binary and laszip tile decode; local and remote: see [streaming.md](streaming.md) |
| `.las.gz` | Gzipped LAS | Opens as the LAS or LAZ it holds; decompressed in memory up to 1 GiB, and into browser storage past it |
| `.zip` | Zipped scan | Opens when it holds exactly one LAS, LAZ or COPC file, under that file's name; classic and ZIP64 archives are read; a stored file is read in place, including one over 4 GiB; a deflated one is decompressed in memory up to 1 GiB and into browser storage past it, in either format; a ZIP with no scan or several, split archives, encrypted entries or other compression methods is refused with what it holds |
| `.tar`, `.tar.gz`, `.tgz` | Tar archive | Opens when it holds exactly one LAS, LAZ or COPC file, under that file's name; ustar, pax and GNU headers are read, extended attributes and global pax headers included; the scan is read in place from a `.tar`, and a `.tar.gz` is read as it decompresses, holding only the scan's bytes, in memory for a tar up to 1 GiB and in browser storage past it; directories, macOS metadata and links, devices or FIFOs not named as a scan are ignored; an archive with no scan or several, a scan that is a link, a sparse file or a global pax header that sets the size, name or link target of every entry is refused with the reason |
| `.vpc` | Virtual point cloud index | Preview; lists local LAS, LAZ and COPC tiles from their headers and opens one at a time; nothing is fetched: see [usage.md](usage.md#tile-index) |

## Plain-text point files

XYZ, CSV, ASC and TXT files give x, y and z on each line, with colour and intensity where the file has them.

Header names:

- A first line that names x, y and z, holds no number, or starts with a word (a title such as `Site A 2023`) is not read as a point.
- The height column can be named `elevation`, `height`, `altitude`, `elev`, `alt` or `h`. The position columns can be `easting` and `northing`, `lon` (or `long`, `lng`) and `lat`, or `e` and `n`. An exact `x`, `y` or `z` wins over these names, and the single letters come last.
- The position columns are read as a pair: `x` and `y`, or `easting` and `northing`, before `lon` and `lat`. The load warning names the columns left unread.
- Names may be separated by commas, semicolons, tabs or spaces, and may be quoted. In a tab-separated header a name may hold a space (`Point ID`), and an empty field between two tabs keeps the columns after it in place. Repeated tabs that only line the columns up are read as one separator when the header's name count, or a record with no empty field, shows it.
- x, y and z that all name one unit, metres (`easting_m`, `X (m)`, `z [m]`) or US survey feet (`x_usft`), are read in that unit, horizontally and vertically, as local coordinates with no CRS. The scan report and exports name the column names as the source of the unit. No value is converted.
- The names may also sit in a comment line above the data, as CloudCompare (`//X Y Z R G B`), MATLAB (`% x y z`) and numpy (`# id x y z`) write them, when that line holds one name for each column. A metadata comment such as `# instrument: total station` between the names and the data does not change that.

Refused headers (the message names the columns found):

- a longitude or latitude beside an easting or northing, with no complete pair of either kind;
- two columns for one axis, such as `elevation` and `height`;
- some of x, y and z but not all three, so an id column is never read as x;
- a title line that names two axes or an exact `x`, `y` or `z`, such as `Profile x y`, when the data has as many columns (a title with one height word, such as `Site elevation survey`, is read as a title);
- coordinate names with bare `ft`, such as `x_ft`, since the international foot and the US survey foot cannot be told apart (name US survey feet `usft`, or convert the values to metres);
- coordinate names with mixed units, a unit other than metres or US survey feet, or a unit on only some of x, y and z, such as `x,y,height_m`, since no value is converted;
- a unit in the column names that disagrees with the unit of the file's `# crs:` or `# vertical-unit:` line;
- longitude and latitude columns named with `_deg` (rename them `lon` and `lat`);
- no x, y or z, with an id, index, name, class, time, intensity or colour column among the first three, or a `# columns:` line that lists names without x, y and z;
- two comment lines, or a comment line and a `# columns:` line, that map the columns differently;
- more names than the first record has columns;
- repeated tabs where nothing shows whether they are one separator or empty fields;
- a `# columns:` line or header row after data that changes the column order or meaning (the line is named; a repeated identical header is skipped);
- appended OpenLiDARViewer XYZ exports whose parts declare different coordinate systems, vertical coordinate systems or vertical units (split the file and open each part);
- records with empty tab fields that fit neither the header nor the first record, and a headerless file whose records all have an empty field.

A change of column meaning with no header line is not detected.

A file that names no columns, or whose header holds names the viewer does not know at all, is read by position, as x, y and z from its first three columns. For an unknown header, and for a first line of words that could be a title or a header, the scan report carries a load warning that names the line and says columns 1 to 3 were read as x, y and z.

When such a file has four or more columns and its first column is a whole number, written without a decimal point, that starts at 0 or 1 and counts up by 1 on every row (at least three rows, with no record skipped), that column is read as a point id: x, y and z come from columns 2 to 4, and colour from columns 5 to 7 when there are seven or more. The load warning says so. One row that breaks the count, or one skipped record, leaves the whole file read from columns 1 to 3.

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

Point data: `LAS` 1.4 and 1.2 (either can be written as `LAZ` or gzipped to `.las.gz`), `XYZ` and `ASC` through the batch converter and the Export tab, and `PLY`, `OBJ`, `XYZ` and `CSV` re-exports in real-world (global) coordinates. The quick `XYZ` re-export writes the `# crs:` header the converter writes, so it reopens with its coordinate system. The quick `CSV` starts with its header row and has no comment lines; it adds `classification_origin` when it writes classes, and `source_points` (the count the source declared, empty when unknown), `read_points`, `sample_points`, `kept_points` (rows written), `point_kind` (`source-records` or `voxel-centroids`) and `selection` when it holds part of the scan. A reopened CSV keeps that selection as history for the next export; rows appended from different exports, as CSV rows under one header or as OLV XYZ files in one file, are marked `mixed` with the source count empty. A full-resolution crop of a streamed COPC states the file's declared count in `source_points` and leaves `read_points` empty. `classification_origin` is `source`, `edited`, `cleared`, `derived:<method>` or `unknown` (classes an earlier OLV build changed without recording how, or whose record could not be read), with `+filled` after Fill unclassified and `+edited` after hand edits; after a fill the kept producer rows read `source` unless points were edited by hand first. Images: `PNG` snapshots of the current view (view capture, height map, intensity, classification, depth, normal, contour with legend customisation). Reports: multi-page PDF technical reports (cover page, dataset summary, embedded image exports, annotations, measurements and technical notes; three built-in templates, including a cloud-derived Scan QA report). Working state (camera, render settings, colour mode, annotations, measurements, scan metadata) is saved to and reopened from the `.olvsession` JSON package.

### Point-cloud export

Coordinates are written in the source's own axis order: the scan's shape and the way the viewer displays it never move an exported point.

Full resolution:

- On a streamed COPC scan, full resolution reads every point inside a Keep inside clip box from the file, with its stored values. It is refused with no clip box, with Keep outside, when the box keeps no points, and when it keeps more points than fit in 1 GiB of the file's records; the refusal names that number. Without the tick, a streamed scan writes its display sample, which does not hold the file's stored Extra Bytes, so the export names those fields and needs "Allow a reduced copy without all stored source values".
- A LAS or LAZ file streamed from disk is read again from its file in parts, with every attribute and flag: every point the clip box keeps, or every point with no clip on. More points than fit in 1 GiB of the file's records are refused.
- Both reads show their progress on the status line with a Cancel button. With a clip on a streamed scan the kept count is known only once the file is written, so the summary states no count or size.
- A LAS export of a whole local file reads the source again to keep what the display load does not decode: the stored 16-bit RGB, near-infrared and extra bytes in LAS 1.4, and the scan angle, user data, scanner channel, scan direction and edge of flight line. A file over 750 MiB asks first. If you cancel that read, or its records do not match the loaded points, the export is refused and "Allow a reduced copy without all stored source values" appears with what the copy would lose. Tick it and export again to write the loaded points without those values.
- The loaded points of a reduced display view, and of a streamed COPC or EPT scan, do not hold those acquisition fields. A LAS export of the loaded points writes them as 0. The summary names the ones the source has before you export, and the file records them; an EPT whose schema declares none gets no notice. For a COPC scan open on its own, full resolution inside a clip box keeps them.

| Streamed source | Written | Refused when |
| --- | --- | --- |
| Local LAS or LAZ streamed from disk | Every point, or every point the clip keeps | More than fits in 1 GiB of records; a LAZ chunk table the reader cannot use |
| COPC alone, with Convert at full resolution ticked | Every point in a Keep inside clip box | No clip or Keep outside; more than 1 GiB of records; more than 100,000 nodes |
| EPT, 3D Tiles, or COPC beside another scan | The display sample, labelled as one | Not read again from the source |

The 1 GiB cap is about 35,791,394 points for 30-byte records. A refused or failed read writes nothing, and no partial crop is written.

A LAZ export writes the LAS file the same choices make and compresses its point records with LASzip, in chunks of 50,000 points. The header fields, the CRS records and the extra-bytes description are the LAS file's, with the point format marked compressed and a `laszip encoded` VLR added. Point formats 0 to 3 are written with the LASzip point-wise compressor and formats 6 to 8 with the layered one. A LAS 1.4 file's long WKT EVLR follows the chunk table. In the batch converter, tick Write LAZ (.laz) to write each LAS output as LAZ.

LAS 1.2 holds less than LAS 1.4. When a LAS 1.2 write would lose information, the export is refused and names the checkbox that allows each loss. Each box appears once a refusal or a check names it. The ticks clear when you change the scan, its classes, the format, the source or output coordinate system, the clip, Stop on information loss or another option the file depends on, and when the list of losses changes (see [Information loss before a conversion](usage.md#information-loss-before-a-conversion)).

| Loss | Checkbox |
|---|---|
| A class above 31 | Allow classes above 31 to wrap |
| A return number or number of returns above 5 | Allow returns above 5 to be clamped |
| A scan angle beyond 90 degrees, or a scanner channel | Allow scan angles to clip and scanner channels to be dropped |
| A class number whose meaning differs: class 10 (Rail) is reserved in LAS 1.2, and high noise (18) has no legacy class | Allow class numbers to change meaning |
| The overlap flag | Allow the overlap flag to be dropped |
| Near-infrared, extra bytes, waveform references or 16-bit colour | Allow a reduced copy without all stored source values |

With returns clamped, return 6 of 7 reads as 5 of 5; the export warns, the file's text area records it, and those returns are in none of the five header counts by return. A source that declares its return numbers generated keeps that declaration in LAS 1.4; LAS 1.2 cannot hold it and the export says so.

For a PLY, OBJ or glTF model with no coordinate system whose up axis is Y, tick "Rotate a local Y-up model to Z-up" to write (x, y, z) as (x, -z, y). The file's conversion record names the rotation. The option is refused for a scan that has, or is assigned, a CRS, and a glTF scan with a CRS is refused until its axes are reconciled.

An XYZ or ASC re-save states the height unit on a `# vertical-unit:` header line when the source declares one; a unit OLV only assumed is not written. With a WKT to keep, or an EPSG code whose definition OLV stores, it also writes a `.prj` sidecar. A `.prj` written from an EPSG code names the horizontal CRS only. A `.prj` written from the source WKT with Keep holds the vertical CRS too when that WKT has one. When the file's unit contradicts the code, no `.prj` is written and the export report says why. Assigning or reprojecting to an EPSG code writes OGC WKT1 (GDAL flavour), which QGIS and GDAL read. Keeping the coordinate system writes the source file's own WKT unchanged, or the EPSG definition when the file carries only a code. In ArcGIS, set the coordinate system by its EPSG code.

LAS 1.4 records the coordinate system as OGC WKT: the scan's own valid WKT, or else the WKT for the EPSG code, for the codes whose definition OLV stores: the current EPSG projected CRSs in metres, feet or US survey feet whose projection and axes WKT1 can hold (UTM and MGA zones, State Plane on NAD83, NAD83(HARN), NAD83(NSRS2007) and NAD83(2011), and national grids), and the geographic CRSs in its built-in list. For any other code, or a code whose unit the file contradicts, a LAS 1.4 export is refused with a message naming the code; LAS 1.2 records that code as GeoTIFF keys. A vertical datum goes into the same WKT, in the unit of the heights (NAVD88 in US survey feet is written as NAVD88 height (ftUS)). If the vertical datum cannot be written there, or the heights have a unit but no datum and that unit differs from the horizontal one, LAS 1.4 is refused and LAS 1.2 is offered. Assign EPSG checks what kind of CRS the code names: a geographic code is written at 1e-7 degree steps and a projected code at 1 mm steps. A code OLV cannot identify, or a compound, geocentric or vertical code, is refused with its number in the message.

### Quick exports

The quick buttons under Points on screen write the loaded cloud as PLY, OBJ, XYZ or CSV, with only the points the clip box and the class, elevation and intensity filters keep.

- The quick XYZ opens with the same `# OpenLiDARViewer XYZ export` and `# crs:` lines the converter writes, with the vertical CRS and height unit when they are known. Reopening it restores the coordinate system, and a longitude and latitude file keeps 7 decimals every time it is saved again. A scan with no coordinate system writes `# crs: none recorded`.
- The quick CSV has its header row as the first line and no comment lines, so spreadsheet and GIS readers see one row per point. On a geographic coordinate system its coordinate columns are `lon`, `lat` and `z`. The CSV carries no coordinate system code; the `.provenance.txt` file written beside it does, and the XYZ carries it in the file. It adds `classification_origin` when classes are written, and the selection columns `source_points`, `read_points`, `sample_points`, `kept_points`, `point_kind` and `selection` when it holds part of the scan (a clip box, a filter, a display sample or a truncated file). Their values are listed under [Export targets](supported-formats.md#export-targets). A colour or intensity the source flags invalid is an empty cell.
- A reopened CSV, LAS or XYZ keeps its earlier selection, so the next export repeats the original counts. Rows appended from different exports are marked `mixed`, and their counts are never added together.

### Longitude and latitude exports

The Site KML, the scan-area polygon, the measurement GeoJSON, the WGS 84 contour GeoJSON and the accepted building-footprint GeoJSON write longitude and latitude. Each export checks the datum first, then applies to each point the EPSG transformation to WGS 84 that PROJ 9.8.1 selects where the point lies.

- A scan on NAD27, a geographic scan on a datum the viewer does not list, a scan with no EPSG code, or a projected scan whose definition names no datum, unless its EPSG code is on WGS 84, is refused. The export button shows the reason, such as "This scan is on NAD27", and points to PROJ, GDAL or PDAL with the NADCON or NTv2 grids for the transformation.
- NAD83, NAD83(2011), ETRS89, Slovenia 1996, RGF93, GDA94, GDA2020 and NZGD2000 scans export, geographic or projected. The KML description and the GeoJSON metadata name the transformation, its EPSG code and its published accuracy, from 1 m (ETRS89, RGF93, NZGD2000) to 8 m (NAD83 in the Aleutian Islands west of 172.54° W); the list is in [limitations.md](limitations.md#longitude-and-latitude-exports). NAD83 in Hawaii and in the Aleutian Islands west of 172.54° W is moved by a geocentric translation. The other transformations are null, so the coordinates are unchanged, and the note gives the size of the difference from WGS 84 (about 1 to 2 m for NAD83, about 1 m for ETRS89, RGF93 and NZGD2000, about 2 m for GDA94 and about 0.4 m for GDA2020). A point outside every area of use is unchanged. When no transformation applies at the scan origin, the note says so and, for NAD83, names the geocentric translations that apply elsewhere.
- A point with latitude outside -90 to 90, longitude outside -180 to 180, or a value that is not finite is refused. Longitudes are not wrapped.
- The WGS 84 contour GeoJSON is the exception for a projected scan whose contours cross the 180° meridian, such as a UTM zone 60 or zone 1 scan. Each line that crosses is split at 180° into a MultiLineString, as RFC 7946 section 3.1.9 asks, and the file's `antimeridianNote` says how many lines were split. The DXF and the source-CRS GeoJSON keep the projected coordinates.
- The measurement GeoJSON follows RFC 7946: positions are WGS 84 longitude and latitude, and the file has no `crs` member. The measured values in each feature's properties are the ones computed in the scan's own frame, the same figures as the CSV, and each feature's `crs` property names that frame.
- A height is written as a third coordinate only when the scan's heights are already WGS 84 ellipsoidal heights in metres. A sea-level height (NAVD88, MSL, EGM2008, EGM96) can differ from that by tens of metres and OLV applies no geoid model, so the positions are then 2D. Each feature's `elevations_source` and the collection's `vertical_reference` keep the source heights and their datum.
- A purely vertical measurement, with every point at one plan position, is written as a Point at that position with its heights in `elevations_source`. A measurement with no other shape in longitude and latitude, such as a vertical wall area, is written with `geometry: null` and a `geometry_withheld` reason, and keeps its values. So is an area or volume whose boundary winds round a pole more than once, passes through a pole more than once, at vertices or along edges, or through both poles, or passes through one pole while it encircles the other. An area or volume that crosses the 180° meridian is written as a MultiPolygon (in KML, a MultiGeometry of Polygons) split at ±180°. A line that crosses it is written as a MultiLineString (in KML, a MultiGeometry) split at ±180°, by the same rule as the contour GeoJSON. Each split shape has a `geometry_note` that says the vertices at 180° are interpolated and the measured values are unchanged. An area or volume whose part beyond 180° is narrower than the written precision is written as one Polygon cut there, and its `geometry_note` says so. An area or volume whose boundary encircles a pole is written cut at 180° and closed along ±180° and latitude 90° (or -90°), so it covers the pole on the side that holds the measured area, the side bounded in the source frame, whether or not the boundary reaches the equator. Its `geometry_note` says those edges are added and are not a measured boundary. A vertex at a pole, where the source frame holds the pole as one point, is written as two vertices at the pole on the meridians of the edges that meet there, joined by an added edge along latitude 90° (or -90°) that its `geometry_note` names. An edge through a pole in such a frame, with ends 180° of longitude apart, gets a vertex at the pole written the same way on the meridians of the edge ends, with its height interpolated along the edge; `elevations_source` lists the measured vertices only. An edge that misses a pole by more than a billionth of its length is written straight in longitude and latitude.
- A scan with a local or unknown coordinate system, a refused datum or a Y-up frame cannot be exported as GeoJSON. The GeoJSON button is greyed out with the reason, and the CSV stays available. With several scans open, the button checks the scan the measurements were taken on, not the active scan.
- A scan placed in a project frame shared with other loaded scans is refused because its own origin is not used. When its coordinate system would be refused on its own too, such as NAD27 or a projected CRS OLV has no definition for, the refusal gives that reason instead of asking you to open the scan on its own.
- Reproject in Export and the batch converter refuse a move into or out of NAD27, because OLV has no NAD27 shift. They also refuse a source or target EPSG code OLV has no projection definition for, such as a State Plane zone. They transform X and Y and leave Z unchanged.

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

`3D Tiles` / `PNTS`: a single `.pnts` tile opens today. It is detected by its `pnts` magic bytes (so a tile saved under another name still opens, and a file that only borrows the extension is refused rather than read as a tile) and placed by its `RTC_CENTER`. A Draco-compressed tile (`3DTILES_draco_point_compression`) opens with the decoded (quantised) positions, colour and normals, and states its position quantisation step. The stream's Draco header must declare `POINTS_LENGTH` points and be a bitstream version 2.0 to 2.3 point cloud, written with the sequential or kd-tree method and without Draco metadata; anything else is refused before decoding, as is a single tile whose stream holds an attribute that neither the feature table nor the batch table names. A single tile's batch-table properties, extras and batch ids are not kept, compressed or not, and the open names them.

A whole `tileset.json` opens by URL when it falls within a narrow subset of the specification: a streamed 3D Tiles 1.0 or 1.1 tileset whose content is PNTS. It then streams as COPC and EPT do: only the tiles the view needs, within the point budget. A document declaring any other `asset.version` is refused by name.

A streamed tileset reports no source point total, because the format states none. The colour modes offered are the ones a point tile can fill: intensity, classification and returns are absent from the format and are not offered.

Both refinement modes (ADD and REPLACE) stream. A REPLACE parent is swapped for its children once all of them have loaded, so a parent at the edge of the view may stay at its coarse level.

Implicit tiling (a hierarchy described by a subdivision scheme and subtree files) opens, with the same refusals as a written-out tree. Quadtree and octree schemes are read, availability arrives as a constant or as a bitstream in an internal or external buffer, and subtree and buffer URLs pass the same origin and credential checks as tile content, including the directory-escape rule. The expansion is bounded: subtree levels, tiles per subtree, external buffers, available levels, subtree count, total expanded tiles and subtree bytes each have a ceiling that refuses by name. A sphere bounding volume on an implicit tile is refused, as is a tile declaring both `implicitTiling` and `children`. The older extension spellings are refused by name.

A tile whose content is a nested external `tileset.json` is followed, so a set split across several documents opens as one scene. The count of external documents, the nesting depth and the bytes of one document each have a ceiling that refuses by name, and a document that references itself, directly or around a cycle, is refused.

Other 3D Tiles content does not open. B3DM, I3DM, CMPT and glTF content are refused by name, because mesh tiles need a renderer this viewer does not have. Draco-compressed point tiles stream, decoded in a background worker that closes with the tileset, and the scan report states the largest position quantisation step of the tiles decoded so far. A streamed tile's batch ids and batch table are not read, so Draco compression of batch-table properties does not stop it opening.

Both the single `content` and the 3D Tiles 1.1 `contents[]` array are read, and a tile whose entries are all point clouds streams all of them.

Content is selected by the URI extension. 3D Tiles 1.1 does not require a content URI to have a file extension, so a tileset that names its tiles without an extension is not opened even when every tile in it is PNTS.

## Reference terrain

Open reference terrain reads a one-band GeoTIFF or an Esri ASCII Grid as heights, to subtract it from the terrain on screen. It is a separate command: the same GeoTIFF opened in the usual way is an image layer, and the same ASCII grid is refused as a scan. The accepted files are in [methods/reference-terrain.md](methods/reference-terrain.md).

## GeoTIFF image layer

A `.tif` or `.tiff` opened beside a scan is drawn as an image layer under the points.

- Read: classic TIFF and BigTIFF, either byte order, strips or tiles, chunky or planar. Samples are 8-bit or 16-bit integers or 32-bit floats, 1 to 5 per pixel, in grey, RGB or 8-bit palette colour, with or without alpha. A grey image with unspecified extra samples, as GDAL writes multi-band rasters, is drawn with samples 1, 2 and 3 as red, green and blue.
- Compression: none, LZW, Deflate or PackBits, with or without the horizontal predictor (floating-point data also with the floating-point predictor), or browser-decoded JPEG tiles in grey or YCbCr and WebP tiles in RGB or RGBA.
- Refused with the reason: JPEG in RGB colour or separate planes, old-style JPEG, LERC and ZSTD compression, other bit depths, sample types and colour models, tiles larger than 4096 pixels, shared JPEG tables over 64 KiB, and a JPEG or WebP tile or strip whose picture is larger than its tile or strip rounded up to 16 pixels.
- Size: an image of at most 33,554,432 pixels and at most 8192 pixels on each side is drawn whole. A larger one stored in tiles, in the scan's CRS, is drawn in windows (below). For any other larger image the layer draws the largest overview within those limits, and the Layers row says "(overview)". A file with no image that small is refused, and the message says how to supply one. An image that cannot be placed is previewed from an image of at most 4,194,304 pixels.
- Values: 16-bit and floating-point images are drawn with one linear stretch shared by the colour bands, from the 0.5th to the 99.5th percentile of the values in pixels that are not transparent, with the two limits on the Layers row. The stretch is for display only.
- Placement: the image needs georeferencing (ModelTransformation, or a tie point with pixel scale), a declared CRS with an EPSG code, and a Z-up active scan in a projected CRS. An image in another CRS is reprojected onto the scan's CRS: each output pixel takes the nearest source pixel, which moves it by up to half a pixel, and the layer info says so. Between GDA94 and GDA2020 the image is moved by EPSG:8048, the conformal 7-parameter Helmert with a stated accuracy of 0.01 m, without the distortion model, and the layer info says so. Between WGS 84 and NAD83, NAD83(2011), ETRS89, Slovenia 1996, GDA94, GDA2020, NZGD2000 or RGF93 the image is moved by the EPSG transformation PROJ 9.8.1 selects at each point, and the layer info names it with its published accuracy (table in [limitations](limitations.md#longitude-and-latitude-exports)). Reprojection is refused when either CRS has no definition in OLV, when it needs a datum transformation OLV does not carry (NAD27 or CGCS2000 against another datum; NAD83 against NAD83(2011); NAD83, NAD83(2011) or GDA94 against any datum other than WGS 84 and, for GDA94, GDA2020), or when part of a NAD83 image lies outside the area of use of every NAD83 to WGS 84 transformation. Otherwise the image is shown on its own with the reason. When the active scan or its CRS changes, the image is placed again, or hidden with the reason.
- Drawn in windows: only the tiles in view are read, two windows at a time, in the coarsest resolution whose pixels are at most one screen pixel across. Windows are whole tiles, at least 256 pixels a side; a tile over 512 pixels a side is cut into windows of at most 512, and is decoded once for the windows read together. The resolution on screen stays until the next one is complete, and the Layers row says which one is wanted. Areas still loading are grey, and areas that could not be read are hatched until Retry is chosen. Reads, windows, textures and the mask tiles kept between reads (at most 4 MiB for an image) share 128 MiB for all layers, so on a large screen, or with several layers, a coarser resolution is drawn. When the file has none coarse enough for the view, the image is not drawn and the row says so. Tiles over 64 MiB decoded, and tiles whose decoding leaves no room for four windows, are not read this way: JPEG and WebP tiles of 4096 pixels are such tiles. A local file is drawn from its largest overview within the limits above when its tiles cannot be read this way, when windows could not show the whole image at its coarsest resolution, or when four layers like it would not leave room for four windows each. Such an image from a web address, or without such an overview, is drawn in windows, and other layers can keep it from being drawn until one is removed. An image drawn in windows is not reprojected.
- Stretch of an image drawn in windows: 16-bit and floating-point images take one stretch, by the percentiles above, from an overview of at most 524,288 pixels, or from the first window that shows a value when the file has no such overview. The stretch stays the same as the view moves. Restretch takes it again from the values in view, reading at most 524,288 pixels.
- From a web address: Open remote image layer, in the command palette, draws a GeoTIFF from an https address, always in windows, tiles or strips. Nothing is requested until you choose Open. The image must be in the scan's CRS. The host must answer byte-range requests, allow cross-origin requests from the site, and list Content-Range in Access-Control-Expose-Headers; a host that sends the whole file or hides that header is refused. Neighbouring strips and tiles, of the image or of its internal mask, are fetched in one request of at most 4 MiB. An image is refused when its directories and block tables take over 32 MiB, or when each part of it takes over 1,280 strips or tiles, or over 1,280 requests for a mask of its own size, as with tiles of a few pixels. Each request is sent without cookies, sign-in or referrer. The layer is named by its host. When the host's ETag, modification date or file size changes, the layer is removed with a message. When the host gives neither an ETag nor a modification date, the row says that the file version is not verifiable. The address is not written to a session or a review package, and the image is not opened again on its own.
- An image that does not meet the scan's extent is drawn at its own place, a message and its Layers row give the distance, and the camera stays on the scan. Fit shows the image.
- Transparency: an alpha band, a NoData tag (a pixel is transparent when every colour band holds the NoData value), or an internal mask stored uncompressed or with LZW, Deflate or PackBits. A mask of the drawn image's size stored another way is refused. In a 32-bit float image the NoData value is the 32-bit float nearest to the tag's number, and also the lowest or highest 32-bit float when the number is that limit written with fewer digits, such as -3.40282e+38. Any other value is drawn, however close it is. Tiles and strips the file leaves out hold the NoData value, or zero without a NoData tag, as GDAL reads them; in a 32-bit float image that value can be NaN or infinite. Pixels with a NaN or infinite colour value are transparent. An 8-bit or unsigned 16-bit alpha is drawn as partial transparency. A signed 16-bit or floating-point alpha is transparent at zero, negative and non-finite values and opaque at any other value. An overview without its own mask takes the full-resolution mask: a pixel is visible when any mask pixel it covers is, the rule of GDAL's AVERAGE mask overviews. When that mask cannot be read, has a strip or tile over 64 MiB, is not the size of the image, or would take over 1,280 requests for one window of an image from a web address, the image is drawn without it and the Layers row gives the reason. An overview made before the mask was added can hold values from under the mask in the pixels at its edge.
- Up to four image layers are shown at once, the last opened drawn on top, and they take no clicks. Together they hold at most 67,108,864 decoded pixels, reprojected copies counted; an image that would pass that is refused with the reason, and a layer whose copy reprojected for a new scan CRS would pass it is hidden with the reason. A layer opened in the scan's CRS and decoded above 8,388,608 pixels is not reprojected when the scan's CRS changes; remove it and open it again. The Layers rows are listed top first. The image files are not stored in a session. A review package carries them in the same order only when the author ticks Image layer, each up to 512 MiB, and the recipient sees them once a scan from the package is open.

## Format limits and refusals

Truncated files:

- A LAS, PTX or PTS file that ends early opens with the records it holds and reads "Truncated: N of M points read". A truncated LAZ is refused. A PTS with no count line has no declared total to compare against.
- In a PTX, a short block followed by a valid block header ends at that header, and the file reads as partial. Reading stops at the first short block whose following lines cannot be read as a header.

PTS and PTX:

- RGB 0,0,0 is read as no colour, as the format defines. Black in other formats stays black.
- A PTS whose colour values are all whole numbers up to 1 is read as 0 to 255, with a warning. A PTS whose rows switch between the six-column (x y z r g b) and seven-column (x y z intensity r g b) layouts is refused with the point named.
- PTX records without RGB in a file where others have it are marked as having no colour. PLY and LAS 1.2 then drop colour for the whole file unless you allow a reduced copy; LAS 1.4 keeps it.
- Intensity is drawn shifted or scaled where the display needs it. The measured values are kept for ASC and LAS 1.4, and LAS 1.2 needs a reduced copy.
- A PTX whose registration transform is not affine, or whose rotation is singular or nearly so, is refused as a whole with the block named. A transform that cannot be parsed loads that block in scanner coordinates with a warning.

E57:

- The file is decoded whole in memory under a 2,000,000,000-byte ceiling. A smaller file that does not fit the device's memory opens as a strided sample.
- An XML section above 64 MiB, deeper than 256 levels, or with more than 200,000 elements or 400,000 attributes is refused. A file of about 8,000 scans fits.
- A scan stored only in spherical coordinates is converted and placed by its pose. A scan with neither complete Cartesian nor complete spherical coordinates is skipped with a warning, and its records stay in the declared total.
- Intensity is normalised to 0 to 65535 per scan. A float field with no limits is scaled when every value lies from 0 to 1 and kept raw otherwise. Where 16 bits cannot hold the measured values, LAS 1.4 keeps them in a `source_intensity` field and LAS 1.2 needs a reduced copy.
- Colour or intensity that a file flags invalid, or that only some merged scans carry, is masked per point: LAS 1.4 marks it in `intensity_valid` and `rgb_valid`, and LAS 1.2, PLY and OBJ drop the channel for the whole file after you allow a reduced copy. Classification missing from some merged scans becomes class 0; return numbers and normals that only some scans carry are dropped.
- Point time becomes adjusted standard GPS time only for scans that declare an acquisition start. Other scans get GPS time 0 marked invalid, keep their offsets in `time_offset_s`, and take the scan number as point source ID. ASC, XYZ, CSV, PLY and OBJ have no time column, so exporting point time to them, from an E57 or from LAS, LAZ and COPC with GPS time, needs a reduced copy.

PLY:

- A PLY opens with position, colour, normals, intensity and classification. An alpha below fully opaque, and any other vertex property (a custom scalar, a list, texture coordinates), is not kept. The open names it, and every export is refused until you allow a reduced copy. Intensity or classification values outside the store's range are kept only by LAS 1.4, as extra bytes.
- Coordinates declared `float` in a binary body are 32-bit: at survey coordinates they are centimetres to decimetres apart, and a figure that such a step leaves uncertain by more than 10 mm is withheld, whatever its length (see [Coordinate precision](coordinate-precision.md#files-that-store-32-bit-coordinates)). The same applies to `F` 4 fields of a binary PCD. An ASCII body, or `double`, is read in full.
- Refused: a header longer than 64 KiB, an element with records but no properties, a body that cannot be read through the last vertex, and an ASCII body line holding more or fewer values than its element declares or a body holding more or fewer records than the header.

glTF and GLB:

- Refused: a node graph that repeats a node or is deeper than 256 levels, zero-filled accessors past 96 MB, a file past the vertex cap, and an empty selected scene.
- GPU instancing (`EXT_mesh_gpu_instancing`): a node's mesh opens once per instance, placed by the node's transform times the instance's translation, rotation and scale. Child nodes are placed once. Every instance counts against the vertex cap. Per-instance colours, texture coordinates and attributes that start with an underscore are named and not kept. Refused: a skinned mesh with instances, attribute counts that differ, any other attribute the format does not define, a transform that is not finite, and a rotation that is not of unit length. Export such a file again with the instances expanded to separate mesh nodes.
- When a node, instance or joint transform leaves a normal no direction, such as a scale of 0, the normals of the whole cloud are not kept, and a load warning says so.
- A skinned mesh opens in its file pose, and animations are not played. It is refused when a vertex uses more than four joints, its weights or inverse bind matrices are invalid, its joint hierarchy is not a tree, or the skinned mesh is Draco-compressed.
- Draco: only positions, normals and vertex colours are decoded, so every decoded vertex opens, used by a triangle or not. A compressed primitive is always decoded, even when the file also carries an uncompressed copy. Cancel stops a Draco decode like any other load. The decoder's working memory is not bounded by the app. Draco PNTS tiles are described under 3D Tiles above.
- Meshopt (`EXT_meshopt_compression`, `KHR_meshopt_compression`): every compressed buffer view is decoded, with the filters each extension defines, even when the file also carries uncompressed fallback data. The compressed views may decode to at most 40 bytes per vertex of the vertex cap in total. Refused: a compressed view whose settings contradict the specification, its buffer or the vertex data read from it, a stream that cannot be decoded, a decoded position, skin weight, bind matrix or instance transform that is NaN or infinite, and a compressed index that names no vertex.
- Stored position step: for positions stored as integers (`KHR_mesh_quantization`) or rounded by the meshopt EXPONENTIAL filter, the Project ready card and the scan report state the distance between neighbouring stored values in metres after the node and instance transforms, or after the skin for a skinned mesh. Only vertices that open as points count. When the step is not the same everywhere, the largest is stated and marked as the largest. It enters no accuracy figure.
- Positions stored as 32-bit floats, in a mesh or in instance translations, limit what can be measured, as described in [Coordinate precision](coordinate-precision.md#files-that-store-32-bit-coordinates). When that step is over 1 mm and coarser than the stored step above, it is the one stated.

PCD:

- Refused: invalid SIZE or COUNT entries, a binary body shorter than its POINTS, header keys not at the start of a line, and coordinates that cannot be read at full precision.
- An ascii body with fewer rows than POINTS opens as truncated, and one with more rows opens with all of them and a warning. An ascii x, y, z, intensity or label value that is not a whole number token (`6ft`, `6,125`) is excluded with a warning; colour values are read as the PCD reader gives them. Alpha in a packed `rgba` field is not kept.

EPT, COPC and remote URLs:

- EPT: a hierarchy above 2,000,000 nodes is read up to that point, and a schema above 64 attributes is refused. An X, Y or Z scale of zero or less, and bounds that do not overlap the root cube, are refused. A dataset with no `ClassFlags` dimension in its binary schema has no flags, which reads as absent rather than as zero.
- COPC: a hierarchy entry for a data node larger than 128 MiB is dropped.
- Remote URLs: single-label hosts, private-network suffixes and private, loopback or reserved IP literals are refused. A public name whose DNS points at a private address is not refused, because the address is not known before the request.

Archives:

- A `.las.gz` or a deflated scan inside a `.zip` larger than 1 GiB, and a `.tar.gz` whose tar is larger than 1 GiB, is decompressed into browser storage and opened from there. It is refused when the scan and its streaming index do not fit, past 64 GiB or 200 times the compressed size, or where the browser gives the page no storage. Extract the file and open the LAS, which streams from disk.
- A gzip file holding anything other than LAS, LAZ or a tar archive is not opened.
- A tar archive whose scan is a link, device or FIFO, that holds a sparse file, or whose global pax header sets the size, name or link target of every entry, is refused.

## Notes

Format support depends on the device (browser memory, GPU capacity) and on the data: its size, how it was preprocessed, and how complete OLV's reader for that format is. Very large files may need downsampling, tiling, or conversion before they load smoothly.
