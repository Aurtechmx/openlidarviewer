# OpenLiDARViewer v0.7.3-alpha.1

**This is a development cut on the way to v0.7.3.** It has no tag, no DOI
and no publication date. v0.7.2 is the current published release; its notes are
[RELEASE_NOTES_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/RELEASE_NOTES_v0.7.2.md) and do not change.

These notes list what changed since v0.7.2. The license is AGPL-3.0-only;
releases through v0.6.6 remain available under MIT.

## Summary

v0.7.3 adds tools for checking a scan and for handing the check to another person. A review package puts a saved session, its findings and views, the scan report and other results into one file that a second person opens and verifies. New terrain tools list the cells that need a check, analyse the ground inside a boundary file, compare it with a reference raster or surveyed checkpoints, and repeat the analysis of an area. A profile can read every return from a streamed COPC file, and a clip of a streamed scan opens as an editable copy. GeoTIFF images are drawn under the scan, and LAS exports can be written as LAZ. In a building, each level can be measured and drawn by itself, and floor plans come from straight lines fitted to the walls.

Tools marked preview or experimental have limited scope or testing. Some figures differ from v0.7.2; the list is [below](#figures-and-refusals-that-differ-from-v072).

## What's new

### Review packages

- Create review package, on the Export tab or in the command palette, writes one `.olvreview` file with the saved session, the findings you tick, the saved view each one opens, and optional extras: the scan report, a picture, the scan files, image layers, a two-scan comparison and summaries of the analyses.
- Open review package, or a dropped `.olvreview` file, shows the report, findings and comparison before any scan is opened, and never changes the package.
- Each file is checked against its recorded SHA-256; one that does not match is listed and not shown. A scan recorded with a whole-file SHA-256 opens only when it matches; a copy of one recorded without it opens unchecked, and the panel says so. A remote scan is checked by the fingerprint of its head and root page and by its ETag, when the package holds them.
- Terrain replay inputs, off until ticked, hold the points and receipt of an area analysis, up to 2,000,000 points. The recipient computes the terrain again with no scan open and sees whether it matches. The option puts point coordinates in the package.
- A package is not encrypted. It carries the scan file names, every measurement a session can hold and, unless you untick them, the job details (client name included) and the flight path. The scan report lists every annotation on the active scan, ticked or not. See the [usage guide](../usage.md#review-packages).

### Attachments

- Attach file on the annotation card adds PNG, JPEG or WebP photos and PDFs, up to 50 MiB each and 20 per annotation. A review package carries the attachments of its findings unchanged, so a photo keeps the GPS position the camera stored in it.

### GeoTIFF images under the scan

- Open or drop a `.tif` file to draw it on the scan's ground plane, in 3D and in Plan view, up to four at once. Each has Show, Opacity, Fit and Remove in the Layers section.
- An image in another coordinate system is reprojected with nearest-neighbour resampling, which moves each pixel by up to half a pixel. The layer info names the datum transformation applied and its published accuracy. An image that cannot be placed opens on its own with the reason.
- A large tiled image in the scan's coordinate system is drawn in windows: only the tiles in view are read. Any other large image is shown from its largest overview that fits, and is refused when it has none.
- Open remote image layer (preview) opens a GeoTIFF from an https address and requests only the parts in view. The image must be in the scan's coordinate system. The address is not saved.
- The layouts that are read are in [supported-formats.md](../supported-formats.md#geotiff-image-layer).

### Terrain checks

- Inspect terrain (preview) lists the groups of cells that most need a check, with the reason for each, proposes a profile across a group and saves it as a finding. Height steps (preview) searches measured cells for sudden height changes. See [terrain-inspection.md](../methods/terrain-inspection.md).
- Analyse by boundary (preview) reads one polygon from a GeoJSON file, shows how much of the open COPC scan it would read, and gives the cell counts and heights inside it. The scan must be in a WGS 84 UTM zone. See [boundary-summary.md](../methods/boundary-summary.md).
- Open reference terrain (preview) subtracts a GeoTIFF or Esri ASCII Grid from the terrain on screen, in metres. The raster must have the cell size, cell edges, coordinate system and vertical reference of the terrain; nothing is resampled. Save difference (ZIP) writes the figures and a difference raster. It is not an accuracy figure for either surface. See [reference-terrain.md](../methods/reference-terrain.md).
- Repeat analysis (preview) builds the terrain of an analysed area again on its COPC scan, from the receipt in the DEM package and a small recipe file, and lists every check with both values. A match shows that the result repeats, not that it is accurate. See [repeat-analysis.md](../methods/repeat-analysis.md).
- Leave out classified noise (7, 18), off by default, writes the DSM and canopy height of the DEM package without returns classed as noise.

### Checkpoints

- Compare with checkpoints reads surveyed checkpoints from a CSV file, or survey points from a LandXML 1.2 file once you confirm the coordinate system, vertical reference and units. It gives RMSE, mean, median, NMAD and the 95th percentile of the differences, from 20 independent checkpoints up. A line with more values than the header has names is listed as not read.
- Review on scan (preview) lists every checkpoint beside the scan, largest difference first, and marks each one on it.
- Save results CSV writes one row per checkpoint. Save CSV and summary (ZIP) adds a JSON summary.
- The figures describe this terrain at these checkpoints and are not a survey accuracy class. The method is in [checkpoints.md](../methods/checkpoints.md).

### Profiles

- Read from the file (preview) reads every return in a profile's corridor from a streamed COPC scan and uses that read for the chart, the stations and the exports.
- Station returns shows the returns behind one station: the percentile, the returns used and left out, and the heights the value falls between.
- Line of sight (experimental) states whether a straight line between the two ends of a profile is clear, grazing, blocked or unknown over the terrain grid. See [profile-line-of-sight.md](../methods/profile-line-of-sight.md).
- The Profile Workbench gives the distance between two returns: select one and point at another. It states the length in the section, the length in 3D, and the parts along the line, across it and in height.

### Building interiors

- When an interior has more than one level, each gets a button in the Space panel that closes the clip box on it. The figures, the space report and the floor plan then cover that level, and the exported files carry its name. All levels puts back the earlier clip. The floor plan needs one level chosen.
- The floor plan (experimental) of a building with straight walls is drawn from lines fitted to the wall faces above most furniture. It shows doorways, windows, room areas, and the width and depth of rectangular rooms. A wall scanned from one side is drawn thin, because its thickness is unknown. When it lies between a room and another scanned space, the room's area is marked as an estimate. The sheet says when it covers part of a scan, such as the points inside a clip box.
- The sheet gives the share of wall-height points that fit no straight wall, the share of the scanned floor that the listed rooms hold, and the area of closed spaces with little or no scanned floor. The confidence of such a plan reads Unrated, and the plan is not for construction.
- The ceiling height of a room scanned a few degrees off level comes from planes fitted to its floor and ceiling. The panel gives their spacing, tilt and support.
- These figures and their limits are described in the [usage guide](../usage.md#space-and-object-scans).

### Streamed scans

- Open editable copy opens the points inside a Keep inside clip of a streamed COPC scan as a loaded scan whose classes can be edited. The copy exists only in memory until Save copy or an export writes it. See the [usage guide](../usage.md#open-an-editable-copy).
- Retry missing tiles, in the streaming panel, requests again what could not load, and runs once each time the browser reports that it is back online. The panel also says how many nodes in view are left out, and why.
- An image layer and a flight path are drawn over a streamed scan as over a loaded one.

### Finding and opening data

- Find surveys for this area (preview) searches US 3DEP COPC tiles by a polygon and survey dates, and draws the tiles over the area with the gaps hatched. Only the box and dates are sent, after you press Search. See [survey-area-search.md](../methods/survey-area-search.md).
- Open tile index (preview) lists the LAS, LAZ and COPC tiles of a local `.vpc` file from their headers and opens one at a time.
- A `.zip`, `.tar`, `.tar.gz` or `.tgz` that holds one LAS, LAZ or COPC file opens as that file, and records the name of the archive.
- Draco-compressed PNTS tiles, meshopt-compressed glTF and GLB files, and glTF files with GPU instancing open.
- PCD scanner fields such as ring, time and reflectivity are kept when the file opens and written as Extra Bytes by a LAS 1.4 export. A load warning names the fields that are not kept.
- `.xyzi`, `.xyzrgb`, `.xyzirgb` and `.xyzrgbi` files open, with columns in the order the extension gives.
- A point list whose column names state metres (`easting_m`) or US survey feet (`x_usft`) opens in that unit.
- The Inspect card lists the Extra Bytes fields of a picked LAS, LAZ or COPC point, such as amplitude or height above ground.
- A `.las.gz`, or a compressed scan in an archive, that expands to more than 1 GiB opens from browser storage, up to 64 GiB. The stored copy is deleted when the scan closes.
- A COPC file with many hierarchy pages opens in fewer round trips.

### Comparing two scans

- Compare elevation, run with a Keep inside clip box over ground you mark as stable, gives the median, NMAD and mean difference there, from 30 cells up. Remove the stable-ground offset, off by default, subtracts that median and computes the result again.
- When both scans carry absolute GPS time, it states the days each was recorded and warns when the Before scan is the later one.
- The result can go into a review package with a change map. Uncertainty reads Unquantified, with the missing terms named, unless every term is known.

### Exports and reports

- A LAS 1.4 or LAS 1.2 export can be written as `.laz`, on the Export tab and in the batch converter.
- Export ground points writes one class 2 return per grid cell, nearest the cell centre, as a CSV with metadata. The rules are in [ground-points.md](../methods/ground-points.md).
- Information loss (preview) lists each field a LAS, XYZ or ASC output changes. Stop on information loss, off by default, withholds a file that would lose a value.
- Report series (PDF, preview) makes one PDF with a page for each chosen finding and for the last zone summary, with maps to scale.
- The scan report prints on Letter, A4 or A3, in portrait or landscape.
- The GeoTIFFs of the DEM and Complete packages carry the SHA-256 of the source and of the input, and the origin of the coordinate system, as metadata items.
- A PNG figure in classification colour states in a text chunk when its classes were derived, cleared or edited in the app.
- Measurement, profile station and session log CSVs open in spreadsheet apps with accented names and symbols such as µ and ° intact.
- XYZ and ASC exports of local coordinates state the unit of x and y, and reopen with it.
- LAS 1.4 can be exported from the EPSG code alone for 5,230 projected coordinate systems, State Plane and national grids included.

### Observatory and Flow Pulse

- Observatory (preview) counts the no-return cells of a structured E57 or PTX grid as fired directions with no return. The panel states how many the file holds, and how many are not counted because the grid does not give their angles closely enough.
- A running Observatory job can be stopped with Cancel, and the voxel edge can be set from 0.05 to 10 m.
- Pick on the scan, in Flow Pulse, takes the start of a traced path or a catchment outlet from a click on the 3D scan.

### Measurements

- A lasso volume states an equal-area base when counting the footprint by area would change the fill by an estimated 5% or more. The base and the fill are unchanged.
- A setting in the Inspector's Rendering section limits the measurement labels drawn per frame, from 100 to 2,000.

### Views, sessions and the flight path

- A saved view brings back the colour mode of each layer, the lens and the clip box, and clears a filter or clip that was not on when it was saved.
- A session file also keeps the sheet style, sun shading, the flight path, and a clip box that was set and turned off.
- Show flight path draws a path from a CSV file over the scan. It is context only and enters no measurement, terrain run or count.

## Figures and refusals that differ from v0.7.2

- A LAS exported by v0.7.2 from a scan whose WKT gives one of ten vertical CRSs carries another datum's code in its GeoTIFF keys: EPSG:5740 and 7707 were written as 5701; 5786, 8357 and 9650 as 5705; 9245, 20034 and 20035 as 6647; 10918 as 5703; 10919 as 6360. LAS 1.2 holds no other vertical code. In LAS 1.4 the WKT record is right and the keys contradict it. Export these files again.
- With several scans open, a measurement, volume or profile is worked out from its own scan and the scans in one frame with it, in the units of its scan. v0.7.2 could take the points or the units of another open scan: beside a streamed scan in US survey feet, a 20.100 m line on a loaded scan read 6.1264 m. Measure again where scans in different coordinate systems were open together.
- A height, slope, profile, box, volume or angle picked across two scans whose heights are not in one frame gives no figure and says why. v0.7.2 read a height between two returns 150 m apart as 0.0 cm.
- The net grade of a profile in the Survey Summary and Technical Report is taken from the first to the last sampled station with ground. v0.7.2 left out the ground under a gap, so a line across a building could read -2.00% where it falls 4.88%. Export reports with such profiles again.
- A source EPSG typed for Reproject in the Export tab is used. v0.7.2 used the code of the scan whatever was typed, so check the files made with a typed source EPSG code.
- KML, GeoJSON, Scan area, the survey search and Reproject refuse a scan whose points cannot be in the UTM zone of its EPSG code, and one whose file states another unit than that code. v0.7.2 placed such a scan wrongly without a warning. True north is not stated for such a scan either.
- Reproject is refused for an EPSG code that OLV has no projection definition for, State Plane codes included. v0.7.2 wrote a scan with a declared height unit in its source coordinates, with a warning.
- When a scan holds no WKT and its unit contradicts its EPSG code, such as EPSG:2229 with a unit key of metres, LAS 1.4 and the difference raster are refused. The XYZ, ASC, DEM, Flow Pulse and Terrain Access exports are written without a `.prj`, and the reason is stated. A WKT in the file is still written, with its own unit.
- A scan in World Mercator (EPSG:3395), PDC Mercator (EPSG:3832) or Mercator 41 (EPSG:3994) gives no ground lengths, areas, slopes or volumes, and terrain analysis and Compare elevation refuse it. v0.7.2 gave grid figures as ground figures: at 60° N a World Mercator length read about twice the ground length. Mercator grids made for one area, such as EPSG:3000 to 3002, are measured. Any other Mercator grid, the Caspian Sea grid (EPSG:3388) included, is measured only where its scale at the scan is within 1% of true scale. A GeoTIFF that names its Mercator conversion by code alone is measured as it is. Reproject an EPSG:3395 scan to a local system such as UTM on the Export tab, and the other two with PROJ, GDAL or PDAL, then measure again.
- On a Web Mercator scan the dataset story, the capture card, the Profile Workbench and the space report give no plan figures in metres. v0.7.2 gave grid metres there. Web Mercator named only in Esri's spelling, with no EPSG code, is refused in the same way.
- A measured figure that a file's own 32-bit coordinates leave uncertain by more than 10 mm is withheld with the reason. On a file that stores projected coordinates as 32-bit floats, as some PLY, PCD, E57, PNTS and glTF files do, horizontal and 3D distances are withheld when the coordinates pass 131,072 m, unless the line runs along an axis stored in fine enough steps. Heights stay available.
- A terrain surface from a file whose 32-bit coordinates are stored in steps over 10 mm is graded Preview at best, and its exports are marked exploratory. v0.7.2 did not check that step.
- A point list of four or more columns with no usable header, whose first column is a whole number that counts up by 1 from 0 or 1, is read with that column as a point id and x, y and z from the next three. A list with colour in columns 4 to 6 only is read as x, y, z and colour. A load warning says which, and a first line that names the columns settles it. v0.7.2 read x from the first column.
- A scan whose WKT gives the vertical system after the horizontal one, `PROJCS[...],VERTCS[...]`, has its heights read in the vertical system's own unit. v0.7.2 read them in the horizontal unit, so metre heights on a US survey foot grid came out 0.3048 times their value.
- Compare elevation grids heights above a height shared by both scans, so the same change gives the same classes and volumes at any elevation, and a change equal to the level of detection counts as unchanged (`olv.change.dtm-difference@5`). Compare the two scans again before setting a new result beside a saved one.
- Compare elevation takes the level of detection from a hold-out on the cells of the two compared surfaces. v0.7.2 laid those cells from each scan's own corner, so the level could differ. Two scans that lie beside each other share no compared cell; v0.7.2 could report a volume where neither covered the ground of the other.
- The up axis of a PLY or OBJ with no coordinate system is read from its points, and you can change it under Coordinate system. v0.7.2 measured and navigated every such file along Y, so the heights, slopes, profiles and volumes of a Z-up one were wrong. Measure again on such files.
- Auto-classify and Fill unclassified points read height along the up axis of the scan. v0.7.2 always read the third coordinate as height, so on a glTF, GLB, PLY or OBJ stored Y up most of the ground came out as vegetation. Classes derived on such a scan and saved in a session by v0.7.2 are marked out of date when the session is opened. Run Auto-classify again on these scans.
- An interior scan with more than one level gets no ceiling height or enclosed volume until it is clipped to one. v0.7.2 measured from the lowest floor to the highest ceiling: 5.71 m and 639 m³ for two rooms of 3.0 m and 2.5 m that hold 436 m³.
- XYZ, ASC and CSV exports mark Withheld points in a `withheld` column, and the reopened file leaves them out of terrain, profiles and volumes. v0.7.2 wrote them as ordinary points.
- XYZ and ASC exports of depths with no EPSG code state `# vertical-axis: down` and reopen as depths. v0.7.2 reopened them as heights.
- The GeoTIFFs of a DEM or contour package carry no horizontal EPSG code when the unit in the file contradicts it, and the README names both units. With the code, GIS software read coordinates in US survey feet as metres.
- Observatory gives no area in square metres when the heights are in another unit than X and Y, and states the reason. v0.7.2 gave an area as if all three axes shared the horizontal unit.
- Classes derived before the coordinate system of a scan was changed stay out of terrain analysis after an XYZ, CSV or LAS export is opened again. v0.7.2 used them.
- Compare elevation matches vertical datums by EPSG code. It refuses two scans whose codes name different references, a scan whose vertical name and code disagree, depth codes, and two different geoid models on one datum. A datum it cannot confirm gives no figures.
- A saved session or review package keeps a remote scan's URL without its user name, password, fragment and query string, except an S3 `versionId`, so a key or token there is not written to the file. A scan behind a signed or keyed URL must be opened from its full URL again.
- Generalized contour lines do not cross where the traced lines do not. Some are therefore simplified less than the style sets, and the export states how many.
- `angle_deg` in measurement exports is rounded to three decimals, and Flow Pulse draws a cell whose estimated peak flow is exactly the 1 L/s line threshold.
- The public dataset list holds three COPC datasets. Channel Islands, San Francisco, Boulder and north Front Range, and Grand Canyon National Park are not in it. An EPT dataset opens from Open from URL.
- A reopened LAS, LAZ, XYZ, ASC, PLY or OBJ export that states a 32-bit source step is limited by that step, as its source was.
- Volumes take out the curvature of the surface inside each grid cell. v0.7.2 read a cap high and a bowl low. With a known base the ± band is a 68% interval for independent height noise and curvature inside a cell. With the fitted base of the lasso and polygon tools it is a diagnostic.
- Withheld points are left out of measurement snapping and picks, the ground surface of Auto-classify, and the Duplicate Points and Stray Outliers rows of the health check. On a scan reduced for display, volumes, terrain analysis, profiles and comparisons leave them out too.
- Terrain analysis, volumes, profiles and measurement picks leave out the Withheld points of a LAS or LAZ streamed from disk. v0.7.2 read them as ordinary points and gave their count as unknown, so check the figures of such a file that has Withheld points.
- A LAS or LAZ streamed from disk shows an intensity, colour or GPS time as missing when the file flags it as not measured. v0.7.2 showed the stored value, usually 0. The dark parts of 16-bit colour stay dark. Its index is built again the first time the file opens.

## Changes you may notice

- The distance, height, angle and box measurements and the P95 of residuals are at E4 (E3 in v0.7.2): they agree with independent programs on given points, within preregistered tolerances. This is agreement on the calculation, not field accuracy. The register holds 41 claims, 23 of them at E4 and none at E5. See [cross-implementation.md](../validation/cross-implementation.md).
- The view cube, Sun shading, the hillshade tile, map sheets and distance bearings state true north beside grid north on a projected scan, as in "true N 1.29° W of grid". Where it cannot be worked out, the view cube, Sun shading and the hillshade tile give the reason.
- KML and GeoJSON exports from a scan on NAD83, NAD83(2011), ETRS89, Slovenia 1996, GDA94, GDA2020, NZGD2000 or RGF93 v1 apply the EPSG transformation to WGS 84 at each point, and state its code and published accuracy. Exports from British National Grid, S-JTSK / Krovak East North and CH1903+ / LV95 name their shift and its accuracy.
- Lines and areas that cross the 180° meridian or surround a pole are split in GeoJSON and KML so that they draw correctly. Measured values are unchanged.
- On a scan in US survey feet, imperial figures read in US survey feet, labelled "US ft", on screen, in the profile exports and in the scan report. The station CSV columns end in `_usft`.
- Contour intervals of 0.1 and 0.25 (m or ft) are available on a surface with a measured RMSE.
- A session saved with a large LAS or LAZ streamed beside other layers opens its views and camera on that scan. In v0.7.2 they opened away from it.
- Recovery saves steady work at least every 5 seconds. v0.7.2 saved only after a pause of 3 seconds.
- Two tabs on one scan each keep their own work for recovery. In v0.7.2 the later save replaced the other.
- Closing a scan keeps session work that waits for another scan. v0.7.2 dropped it without a message.
- A scan opens when the browser blocks site data. In v0.7.2 no file opened.
- In embed mode the `ready` message is posted once the viewer has started, and a command sent earlier is ignored. `jump-camera` accepts a `projection`.
- Check a receipt compares more of the receipt and lists what it does not compare.
- Search by location shows a survey date only when the catalogue states one that can be read.
- A point CSV export is followed by a `.provenance.txt` file with the source file, SHA-256, coordinate system and selection.
- The public dataset catalogue adds "Ljubljana: GURS CLSS (2023)", Ljubljana's city centre.
- The first download inside another app's browser is followed by a notice that downloads may not save there and to open the page in Safari or Chrome.
- When the browser draws without the graphics card, a notice says that large scans will be slow and where to turn on hardware acceleration.
- A tab left open across a new deploy offers a reload that first says what it would discard.
- After Save session first, Close scan asks you to check that the file arrived before it discards the work, and replacing the open scan does the same. In v0.7.2 a blocked download lost the work. Both also ask when a measurement is still being drawn.
- MCAP and ROS bag recordings are refused with the step to take first.
- Close scan, and replacing the open scan, clear the measurements with no Undo. A scan removed from the Layers list while other loaded scans stay open leaves its measurements in the list. When the last loaded scan is removed beside a streamed one, its work is kept for the file.

## Fixes

These are the faults of v0.7.2 most likely to have affected a result or lost work. The full list is in [CHANGELOG.md](../../CHANGELOG.md).

- Point files that v0.7.2 misread are refused or read as written: a point list whose column order or coordinate system changes part-way, an ASCII PLY with the wrong number of values on a line, ASCII PCD values such as `6ft`, and OBJ records separated by tabs.
- A line of a comma-separated point list whose values a comma inside a number may have moved to the wrong columns is skipped and listed. v0.7.2 read it from the left, so a height written `100,75` came out as 100.
- A LAZ, COPC or EPT file of a very regular surface opens however strongly it is compressed, unless the decoded points of a LAZ would fill more than 4.8 GB of memory. v0.7.2 refused one whose points took less than a fiftieth of their full size.
- The contour SVG and PNG print the contour interval in the unit of the heights. v0.7.2 used the unit of the map, so check a sheet made from a scan whose map and heights are in different units.
- Longitude and latitude in a text list with no column names keep 7 decimals in point exports. v0.7.2 wrote 3, which moves a point by up to 79 m.
- The height GeoTIFF in the complete contour ZIP states no unit when the height unit is not known. v0.7.2 stated metres.
- The capture type card uses the coordinate system of the open scan. It used that of the scan opened before it, so its density and capture type could be false.
- A derived classification of a scan in feet states its cell size in metres. It printed feet as metres and gave a lower confidence.
- The Site KML writes the heading and tilt of each saved view. It wrote heading 0 and tilt 45 for all of them.
- Image exports started one after another run in turn. A second export could leave the scene in the wrong colours.
- A COPC file whose index leads to no readable points is refused, and the open scan stays. One whose index lists a node twice is reported as incomplete.
- The coordinate system, Extra Bytes and class descriptions of a COPC file are read when they lie past its first 16 KiB. A class description record of a non-standard size is not read as class names.
- A 3D Tiles set that keeps nested `tileset.json` files in subfolders loads its tiles from those folders. v0.7.2 refused such a set or loaded none of the nested tiles.
- Points whose GPS time or intensity the file flags as missing are drawn grey and do not move the colour range.
- Measurements, annotations and views placed on the preview of a large LAS or LAZ stay with the file when the index completes, when a sample opens in its place, and when you cancel.
- Edits made to an opened session while it waits for its scan are kept when a loaded scan opens. OLV asks before a large LAS or LAZ, or another session, replaces them. The session is applied even if its file was moved or changed after it was opened.
- Work on a LAS or LAZ streamed beside another scan is saved at its own survey coordinates.
- Clear all saved work and Clear recovery data also hold in other open tabs. In v0.7.2 a tab with a save under way could store the deleted work again.
- The scan report started from the command palette describes the scan that was open when you started it. In v0.7.2 it could describe one opened while the report engine was loading.
- An Observatory result is drawn at the place of the scan it was computed on, and ends when that scan is closed or its coordinate system changes.
- The work of a loaded scan that is removed beside a streamed one comes back at its survey position when its file opens again. v0.7.2 could save it under another file, at a wrong place, or drop it with no message.
- A stored copy that you restore from the recovery notice is deleted once the session on the page is stored. v0.7.2 deleted it first, so the work was lost when the page closed in between.
- A volume reopened on a scan with another unit keeps its outline, and its cut, fill and net are withheld with the reason.
- An edit of a profile's corridor width, percentile or sample count is kept when the list is redrawn.
- A LAS, LAZ or binary PLY whose header declares fewer points than the file holds says how many it left out. v0.7.2 opened part of the scan without a word. When such a file was streamed from disk, v0.7.2 exported the declared points as the full file; that export is refused until the count in the header is corrected. A low count can pass unseen in a LAZ of point formats 0 to 5, and in a LAS whose further points have other data after them or lie outside the extent in its header (see [limitations.md](../limitations.md#truncated-files)).
- The column names of a point list are followed in more cases: in a comment with a title or a point count below it or a label before it (`# Fields: x y z`), under several title lines, and in a table with a row index. v0.7.2 could read such files by position, which swapped x and y or took a time for x. A comment that lists columns under names the viewer does not read, such as `# time,x_coord,y_coord,z_coord`, is named in a load warning that says which columns were read as x, y and z.
- A text point file whose lines end in a carriage return alone opens with all its points. v0.7.2 opened it as one point.
- A PTS file whose names give another column order, and a compressed PCD whose block does not match its header, are refused. v0.7.2 opened both with wrong coordinates, intensity or colours.
- One colour outside 0 to 255 in a CSV, TXT, XYZ or PTS file does not change how the other colours are read. In v0.7.2 colours from 0 to 1 turned almost black.
- Clear recovery data reports a failure when the browser's database does not open. v0.7.2 reported success and left the work there.
- A click on Photometric witness in the Inspect card, or on Classes in the Data tab, is kept when the card or the tab is drawn again before the mouse button is released. In v0.7.2 it could do nothing in the first seconds after a scan opened.
- A click on a profile's chart opens the profile when the chart is drawn again before the mouse button is released, and dragging the corner of the chart resizes it without opening the workbench.
- The traced floor plan of a round room, or of a room turned away from the scan's axes, keeps more of its walls. v0.7.2 could lose most of them and give too small an overall size.
- Batch conversion works on a page served over plain HTTP, and its file list is locked while a conversion runs.
- Files saved from a streamed scan name each channel they leave out.
- Site KML, measurement files, their reports and Save view show the check of the source file while they wait for it, with a Cancel. v0.7.2 showed nothing.
- A view saved while a waiting session is checked against its scan is kept.
- An interior with a second floor-like surface and no clear ceiling reads "Not determined" for its storeys. v0.7.2 reported one.
- Closing a large LAS or LAZ while its preview is on screen stops the index build.
- Keyboard focus, dialogs and small-screen layouts are corrected in many places; the changelog lists each one.

## Known limits

- Repeat analysis, Check a receipt, Analyse by boundary, Read from the file and Open editable copy need a COPC scan. On EPT and 3D Tiles they are refused or not offered.
- A GeoTIFF is not reprojected when either coordinate system has no definition in OLV, when OLV carries no transformation for the pair of datums, or when it does not know the datum of one of them, as for CH1903+ / LV95 (EPSG:2056) and S-JTSK / Krovak East North (EPSG:5514).
- A review package is limited to 4 GiB; leave the scans out and send them separately for larger work.
- Attachment bytes are not stored in a session file; a reopened session lists them as not held.
- Floor plans are for orientation. On the one building compared with a model, 21 of 42 doors and windows were found and 13 openings were drawn where the model has none. A tall wardrobe can be drawn as a wall.
- A LAZ of point format 6, 7 or 8 needs a reader with LASzip 1.4 support.
- Ground points need a local LAS or LAZ file with class 2 ground returns that names a projected coordinate system in a known linear unit. A system set in the Inspector is not used.

[KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](KNOWN_LIMITATIONS_v0.7.3-alpha.1.md) lists the limits of this build, and the dated history is in [CHANGELOG.md](../../CHANGELOG.md).
