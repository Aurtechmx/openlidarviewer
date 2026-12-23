# OpenLiDARViewer v0.7.3-alpha.1

**This is a development cut on the way to v0.7.3.** It has no tag, no DOI
and no publication date. v0.7.2 is the current published release; its notes are
[RELEASE_NOTES_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/RELEASE_NOTES_v0.7.2.md) and do not change.

These notes list what changed since v0.7.2. The license is AGPL-3.0-only;
releases through v0.6.6 remain available under MIT.

## Summary

This release adds review packages: one `.olvreview` file that carries a saved session, its findings with saved views, the scan report, attachments and an optional two-scan comparison. The review panel checks each file in a package against its recorded SHA-256; an included scan is checked when you open it, and a scan recorded with a whole-file SHA-256 opens from a package only when it matches; one recorded without it opens unchecked, and the panel says so. A GeoTIFF can be shown as an image layer under the scan. Two new outputs read the data directly: a ground points export with a published selection rule, and a comparison of surveyed checkpoints with the terrain.

## What's new

### Review packages

- Create review package, on the Export tab or in the command palette, writes an `.olvreview` file: a ZIP with a `review.json` manifest listing every file with its type, size and SHA-256.
- Choose the findings to include and the saved view each one opens: an existing saved view, or a new one from the finding's own camera and the current display settings.
- The saved session is always included. Add the scan report (PDF), a picture of the current view and, if ticked, the scan files.
- The packaged session keeps only the saved views that the ticked findings open; Include the other saved views keeps them all. It carries all measurements, layer and scan file names, and the camera and display settings, as the dialog states. The preview names the saved views left out.
- Each finding carries its note, its scan and, when linked to a measurement, the figure, 1σ and caveats as the author's viewer stated them.
- The package opens in the review panel before it is saved, with anything left out listed with the reason. Download package saves it as shown.
- Open review package, on the Export tab or in the command palette, or drop an `.olvreview` file on the viewer. The review panel shows the report, findings and comparison before any scan is opened, and never changes the package.
- A file whose bytes do not match its recorded SHA-256 is listed and not shown; the rest of the package stays readable.
- A scan opens only after its whole-file SHA-256 matches the one the package records, whether it comes from the package (Open included scan) or from your own copy (Open my copy or Use my copy). A different file is not opened. A scan recorded without a SHA-256 opens unchecked.
- Restore findings loads the packaged session, and Open saved view opens a finding with its camera and display settings.

### Attachments

- Attach file on the annotation card adds PNG, JPEG or WebP photos and PDFs, up to 50 MB each and 20 per annotation.
- The type is read from the file's first bytes, not its name.
- Photos open in a dialog; PDFs open in a new tab, or download if the browser blocks the tab.
- A review package carries the attachments of its findings, each checked against the SHA-256 recorded when it was attached.
- Image layer, in the package dialog, carries the GeoTIFF shown under the scan, up to 512 MiB. The recipient sees it under the scan once a scan from the package is open, at the author's opacity.

### GeoTIFF image layer

- Open or drop a `.tif` or `.tiff` file to draw it on the scan's ground plane, under the points, in 3D and in Plan view.
- An image in the active scan's horizontal CRS is placed as it is. An image in another CRS is reprojected onto the scan's CRS with nearest-neighbour resampling, which moves each pixel by up to half a pixel. An image that cannot be placed or reprojected opens on its own with the reason.
- A streamed scan takes image layers and a flight path as a loaded scan does.
- The Layers section row has Show, Opacity, Fit and Remove.
- Rotated or sheared georeferencing keeps the image's true footprint.
- Uncompressed, LZW, Deflate, PackBits, JPEG (grey or YCbCr) and WebP files are read, with 8-bit samples, or with 16-bit or floating-point samples drawn through a percentile stretch, in classic TIFF or BigTIFF, with transparency from an alpha band, a NoData value or an internal mask.
- A large image is shown from its largest overview that fits.

### Two-scan comparison in a package

- The result held in the Compare section can go into a review package under Two-scan comparison.
- The section states the two scans in epoch order, the acquisition dates the author enters, the level of detection and the share of comparable cells.
- It lists gain, loss and net above the level of detection, the net over every comparable cell with no threshold, and the largest gain and loss.
- A change map PNG, north up, shows change in steps of the level of detection. A cell is coloured as gain or loss only when the comparison counts it above the level of detection. The difference raster is included when the quantities are stated. A grid in degrees, or in an unknown horizontal unit, states no cell size in metres.
- Uncertainty reads Unquantified, with the missing terms named, unless every term of the level of detection is known.
- Compare elevation run with a Keep-inside clip box on states the median, NMAD and mean difference over the cells in the box, ground marked stable, and says when the median is beyond the level of detection. The check itself changes no figure and gives none below 30 cells; the result, the difference metadata and the package carry it.
- Remove the stable-ground offset, off by default, subtracts the stable-ground median from every compared cell and recomputes the classes, volumes and totals. The result, the raster metadata and the package state the offset removed.
- Compare elevation states the UTC days each scan was recorded, from its Adjusted Standard GPS time, and warns when the Before scan was recorded after the After scan. Nothing is swapped and no figure changes; a scan with GPS week time or no GPS time is not checked, with the reason.

### Ground points export

- Export ground points (Ground points (CSV) on the Export tab) reads the scan's local LAS or LAZ file in full.
- Each occupied grid cell keeps the class 2 ground return nearest its centre; withheld and synthetic returns are left out.
- Set the grid by spacing, or by a point budget that picks the smallest offered spacing that fits. A footprint can limit the area.
- Preview selection reads the file and states the counts; Save ZIP writes `ground-points.csv`, `metadata.json` and `README.md`.
- Coordinates are written in survey coordinates or in a local frame, with control rows for checking the conversion.
- The selection rules are in [ground-points.md](../methods/ground-points.md), with a metadata schema, a test fixture and a Python checker.

### Checkpoints

- Compare with checkpoints, in the command palette, reads surveyed checkpoints from a CSV file with a header row (comma, semicolon or tab).
- Columns are mapped by role (ID, X, Y, surveyed Z, usage, stratum, reference uncertainty), guessed from the header and open to change.
- Each checkpoint reads the height of the terrain cell that contains it, as terrain minus survey, with no interpolation between cells.
- Only independent checkpoints enter the figures: RMSE, mean with a 95 % interval, median, NMAD and the 95th percentile of |difference|.
- Save results CSV writes one row per checkpoint with its status, terrain height, difference, cell type and whether it entered the figures.
- When some checkpoints lie on interpolated cells, the dialog adds the same figures over the checkpoints on measured cells, if there are 20 or more.
- The method is in [checkpoints.md](../methods/checkpoints.md).

### Flight path

- Show flight path, in the command palette, draws a path from a CSV file over the scan in file order, as one line that stays visible above and below the points.
- The file names X, Y and Z (or easting, northing and altitude) and may name a segment column; the path breaks where the segment changes and at a row that cannot be read, and the dialog gives the line numbers.
- The coordinates are taken in the scan's coordinate system and units. A path that lies off the scan is drawn and flagged.
- The path is context only: it enters no measurement, terrain run or count.
- A session saves the path's name and the positions it drew and draws it again, over whichever scan is open, when the session is opened.
- A review package carries the path in its saved session and draws it again when its findings are restored.

### LAZ export

- Under Compression on the Export tab, a LAS 1.4 or LAS 1.2 export can be written as `.laz`.
- The LAZ holds the same point records, header fields, CRS records and extra bytes as the LAS file, compressed with LASzip for point formats 0 to 3 and 6 to 8.
- The compression runs in a background worker and loads only when a LAZ export starts.
- The batch converter writes each LAS output as LAZ when Write LAZ (.laz) is ticked.
- A unit test decodes every written LAZ with laz-perf and compares each point record with the LAS file's.

## Figures and refusals that differ from v0.7.2

- A LAS exported by v0.7.2 from a scan whose WKT gives one of ten vertical CRSs carries another datum's code in its GeoTIFF keys: EPSG:5740 and 7707 were written as 5701; 5786, 8357 and 9650 as 5705; 9245, 20034 and 20035 as 6647; 10918 as 5703; 10919 as 6360. LAS 1.2 holds no other vertical code. In LAS 1.4 the WKT record is right and the keys contradict it. Export these files again.
- The net grade of a profile in the Survey Summary and Technical Report is taken from the first to the last sampled station with ground. v0.7.2 left out the ground under a gap, so a line across a building could read -2.00% where it falls 4.88%. Export reports with such profiles again.
- Reproject is refused for an EPSG code that OLV has no projection definition for, State Plane codes included. v0.7.2 wrote a scan with a declared height unit in its source coordinates, with a warning.
- A scan in World Mercator (EPSG:3395), PDC Mercator (EPSG:3832) or Mercator 41 (EPSG:3994) gives no ground lengths, areas, slopes or volumes, and terrain analysis and Compare elevation refuse it. v0.7.2 gave grid figures as ground figures: at 60° N a World Mercator length read about twice the ground length. Reproject an EPSG:3395 scan to a local system such as UTM on the Export tab, and the other two with PROJ, GDAL or PDAL, then measure again.
- On a Web Mercator scan the dataset story, the capture card, the Profile Workbench and the space report give no plan figures in metres. v0.7.2 gave grid metres there. Web Mercator named only in Esri's spelling, with no EPSG code, is refused in the same way.
- A measured figure that a file's own 32-bit coordinates leave uncertain by more than 10 mm is withheld with the reason. A file that stores projected coordinates as 32-bit floats, as some PLY, PCD, E57, PNTS and glTF files do, gives no horizontal or 3D distance. Heights stay available.
- A terrain surface from a file whose 32-bit coordinates are stored in steps over 10 mm is graded Preview at best, and its exports are marked exploratory. v0.7.2 did not check that step.
- Compare elevation grids heights above a height shared by both scans, so the same change gives the same classes and volumes at any elevation, and a change equal to the level of detection counts as unchanged (`olv.change.dtm-difference@5`). Compare the two scans again before setting a new result beside a saved one.
- Compare elevation matches vertical datums by EPSG code. It refuses two scans whose codes name different references, a scan whose vertical name and code disagree, depth codes, and two different geoid models on one datum. A datum it cannot confirm gives no figures.
- A saved session or review package keeps a remote scan's URL without its user name, password, query string and fragment. A scan behind a signed or keyed URL must be opened from its full URL again.
- Generalized contour lines do not cross each other or themselves where the traced lines do not, so some are simplified less than the style sets, and the export states how many.
- `angle_deg` in measurement exports is rounded to three decimals, and Flow Pulse draws a cell whose estimated peak flow is exactly the 1 L/s line threshold.
- The public dataset list holds three COPC datasets. Channel Islands, San Francisco, Boulder and north Front Range, and Grand Canyon National Park are not in it. An EPT dataset opens from Open from URL.

## Changes you may notice

- A session saved with a large LAS or LAZ streamed beside other layers opens its saved views and camera on that scan. In v0.7.2 they opened away from it, by the distance between the two scans' origins.
- The distance, height, angle and box measurements and the P95 of residuals are at E4 (E3 in v0.7.2). On given points in five unit and axis frames, 20 distances, 15 heights, 18 angles and 56 box figures agree with PROJ 9.9.0, SpatiaLite 5.1.0, OGR (GDAL 3.13.3) and GNU Octave 11.3.0, and 27 P95 figures agree with R 4.6.1, six of them from 5,228 published USGS checkpoint residuals. All tolerances were preregistered. This is agreement on the calculation, not field accuracy. The register holds 41 claims, 23 of them at E4 and none at E5.
- Measurement GeoJSON states, for the distance, height, angle and box claims, which figures the comparison covers. Polyline totals, run, rise, slope and grade are outside it.
- On a projected CRS with a projection definition in OLV, the Measurements distance bearing gives the bearing from true north and where true north lies at the segment, as in "042° grid · 043° true · true N 1.29° W of grid", in the panel, the labels and the scan report.
- The north face of the view cube (its tooltip), the Sun from control under Sun shading and the Relief (hillshade) tile state where true north lies from grid north at the scan centre, as in "True north is 1.29° west of grid north at the scan centre." A geographic, local or unknown CRS, a Y-up scan or a CRS with no projection definition in OLV gets the reason in place of a figure.
- A projected CRS with no projection definition in OLV, such as NAD83 / California zone 3 (ftUS) (EPSG:2227), gets the true-north angle from its own WKT for transverse Mercator, Lambert conformal conic, oblique stereographic, Hotine oblique Mercator, Lambert azimuthal equal area, Albers equal area, Cassini-Soldner, Mercator, polar stereographic (variants A and B) and Krovak East North projections.
- The contour SVG and PNG print the angle of true north from grid north under the Grid N arrow, as in "true N 1.29° W of grid", on a placed map in a projected CRS with a projection definition in OLV.
- The export language picker lists Spanish (Mexico), Portuguese (Brazil), French and German by their own names.
- The public dataset catalogue adds "Ljubljana: GURS CLSS (2023)", Ljubljana's city centre, beside "Slovenia, wooded valley: GURS CLSS (2023)".
- A point CSV export is followed by a `.provenance.txt` file with the source file, SHA-256, coordinate system and the selection it holds, as the XYZ export states in its header.
- A running Observatory job can be stopped with Cancel on its run card; the result shown before the run stays.
- Observatory's run panel has a voxel edge field, 0.05 to 10 m, set before a run; an entry outside that range, zero, negative or not a number is rejected back to the default of 0.5 m, with a message. A run that is too fine for the step budget is still refused the same way, asking for a smaller area or a lower-density load.
- A purely vertical measurement, with every point at one plan position, is written as a Point at that position: in a 2D measurement GeoJSON with its source heights in `elevations_source`, and in KML clamped to the ground with its source elevations in the description. A line that collapses to one position only when its coordinates are rounded is exported with no geometry and a stated reason.
- Measurement, profile station, checkpoint results and session log CSVs start with a UTF-8 byte-order mark, so spreadsheet apps read accented names and symbols such as µ and ° as written.
- The scan report (PDF) prints on Letter, A4 or A3, chosen beside its template on the Export tab, in portrait or landscape. The paper opens on Letter in the United States, Canada, Mexico and other Letter regions and on A4 elsewhere, the same rule as the map sheet.
- A session file saves the sheet style (Light, Dark or Classic) and shows it again when opened, without changing the style remembered on the device.
- Values under `lon` and `lat` columns that cannot be degrees load with a warning and are read as given, with no unit.
- Auto-classify leaves Withheld points out of the ground surface, as Fill unclassified points does.
- A scan reduced to voxel centroids for display averages noise points (class 7 or 18) and Withheld points apart from the other points in each voxel.
- A session saves sun shading (strength, Sun from and Sun height) with the other display settings and applies it again when the session is opened.
- When the browser draws without the graphics card (SwiftShader, llvmpipe, softpipe or Microsoft Basic Render Driver), a one-time notice says large scans will be slow and where to turn on hardware acceleration, and Copy diagnostics reports the renderer as software. A masked renderer name detects nothing.
- A `.zip` that holds one LAS, LAZ or COPC file opens as that file, under the inner file's name. A stored file is read in place; a deflated one is decompressed in memory up to 1 GiB, and into browser storage past it. The scan report, saved session and review package record the file's own name and SHA-256 and the name of the ZIP it was read from. ZIP64 archives are read, so a scan stored without compression can be over 4 GiB. A ZIP with no scan, more than one scan, an encrypted entry, or a compression method other than store or deflate is refused with what it holds. Directory entries and macOS `__MACOSX` and `._` files are ignored.
- A `.tar`, `.tar.gz` or `.tgz` that holds one LAS, LAZ or COPC file opens as that file, by the same rule as a ZIP. A `.tar.gz` is read as it decompresses and only the scan's bytes are held, in memory for a tar up to 1 GiB and in browser storage past it.
- A `.las.gz` that holds more than 1 GiB is decompressed into browser storage and opened from there. An archive that does not fit in the free browser storage is refused.
- LAS 1.4 can be exported from the EPSG code alone for 5,230 projected CRSs, State Plane and national grids included. When the unit in the scan contradicts the code, LAS 1.4 and the difference raster are refused and the other exports get no `.prj`, with the reason.
- A point list whose x, y and z column names all name metres (`easting_m`) or US survey feet (`x_usft`) opens in that unit, with the column names as the source of the unit and no value converted. Bare `ft` (international or US survey foot), mixed units and a unit on only some axes are refused.
- A Draco-compressed glTF or GLB states the position quantisation step its decoder reports, in metres after the node transform, as Draco position step on the Project ready card and in the scan report. When the step differs by axis or between meshes, the largest is stated and marked as the largest. Positions stored without quantisation state no step. The step enters no accuracy figure.
- Draco-compressed PNTS tiles open, as a single `.pnts` file and in a streamed `tileset.json`, and state their position quantisation step.
- A single `.pnts` file whose Draco stream holds batch-table properties opens with its points and names what is not kept.
- glTF and GLB files with GPU instancing open with every instance in its place.
- Meshopt-compressed glTF and GLB files open, with no download. A file whose meshopt data cannot be decoded is refused with the reason.
- A glTF or GLB with integer positions, or positions rounded by the meshopt EXPONENTIAL filter, states the step they are stored at as Stored position step on the Project ready card and in the scan report. The step enters no accuracy figure.
- Pick on the scan, in Flow Pulse, takes the cell for a traced path or a catchment outlet from a click on the 3D scan.
- A PNG figure exported in classification colour carries an `olv:classification` text chunk stating whether the codes are the producer's own or derived by the viewer, and whether they were edited in the app. A figure in any other colour, or covering several sources, carries none.
- The most measurement labels the overlay draws per frame is a setting in the Inspector's Rendering section (Advanced), from 100 to 2,000, defaulting to 400.
- Contour intervals of 0.1 and 0.25 (m or ft) are available on a surface with a measured RMSE, under the same vertical-error check as the coarser intervals, and are suggested when no interval of 0.5 or coarser draws lines.
- Every GeoTIFF in the DEM (ZIP) and Complete (ZIP) packages carries the source SHA-256, the input SHA-256 and the CRS origin as dataset-level GDAL metadata items (`SOURCE_SHA256`, `INPUT_SHA256`, `CRS_ORIGIN`), with the values the package states. Where the package states no source digest, as for a streamed scan or a run over several sources, the item gives the same reason.
- The first download of a page load inside an in-app browser (Facebook, Messenger, Instagram, LinkedIn, Line, WeChat, TikTok, Snapchat or an Android WebView, read from the user agent) shows a notice that downloads may not save there and to open the page in Safari or Chrome. The download still runs.
- A tab left open across a new deploy notices the new version when shown again, or within 35 minutes while it stays in front (checked at most once every 30 minutes), and offers a reload that first says what it would discard. The page is not reloaded on its own.
- KML and GeoJSON exports from a scan on NAD83, NAD83(2011), ETRS89, Slovenia 1996, GDA94, GDA2020, NZGD2000 or RGF93 v1 apply the EPSG transformation to WGS 84 that PROJ 9.8.1 selects at each point, and state its code and published accuracy.
- An image layer is reprojected between WGS 84 and NAD83, NAD83(2011), ETRS89, Slovenia 1996, GDA94, GDA2020, NZGD2000 or RGF93 by the same transformations, and the layer info names each one with its published accuracy.
- Volumes take out the curvature of the surface inside each grid cell, where a plain median reads a cap high and a bowl low. With a known base the ± band is a 68% interval for independent height noise and curvature inside a cell.

## Fixes

- A LAS export whose height unit is assumed from the horizontal unit, after Assign or Reproject on a source with no vertical unit, says so in the conversion log and in the file's own text, as an XYZ or ASC export already does.
- An XYZ or CSV point list whose column order changes after rows of data, or whose appended parts declare different coordinate systems, vertical coordinate systems or vertical units, is refused instead of read with the first part's columns or CRS.
- An ASCII PLY whose body lines hold more or fewer values than the header declares is refused instead of shifting values into the next vertex.
- ASCII PCD values such as `6ft` or `6,125` are excluded with a warning instead of read as 6; extra rows past POINTS are reported; a header comment with accented letters opens normally.
- OBJ point, line and face records separated by tabs or repeated spaces, or ending in a comment, are read as written.
- A PTS whose rows switch between colour layouts, and an EPT manifest with a zero coordinate scale or bounds outside its cube, are refused.
- A session measurement with a malformed point is not restored and is named; duplicate annotation and measurement ids in one session get fresh ids, so Delete removes one item; a profile station with an invalid point count reads as a gap.
- Sessions and view links keep an orthographic camera. View links work with annotation names in any script. Copy view link is unavailable in the command palette while a streamed scan is shown, as on the toolbar.
- A point on the far edge of a fixed terrain grid is counted in the last cell of the DTM, DSM, hold-out check and surface model.
- Delete, undo, redo, tool and camera keys wait while the command palette, the shortcut sheet or another dialog is open.
- Space presses a focused button while a tool is active; holding Space over the scene still moves the view. Holding V saves one view.
- The command palette runs the row it shows after a filter, and a command whose title matches the search exactly comes first.
- A session stores the horizontal and vertical unit of each volume. A volume reopened on a scan with another unit keeps its outline, and its cut, fill and net are withheld with the reason.
- Renaming a saved view keeps the next click on Go or Delete. The tour keeps Next and Skip on screen on small phones.
- Hidden and queued notifications and the gesture hint take no keyboard focus, so an expired action cannot run.
- On landscape phones the scan status strip sits at the bottom, clear of the header buttons and the tool rail.
- Layer and group visibility boxes, the Loop replay box and the workflow shortcut button have accessible names, and the page has one main landmark.
- The sample button shows its full download size on narrow phones, the Saved views heading is a 24 px target, and the annotation Title and Note placeholders meet 4.5:1 contrast.
- The public dataset hint points at the URL field below it.
- On a desktop the scan notice and the first-use hint show one at a time, so a click on the notice cannot reach the hint's Dismiss button; each one's timer starts when it is shown.
- The phone sheet tabs (Data, Tools, Analyse, Export, View) are set at 12 px and keep their 44 px height.
- The Export button on the Export tab sits in a footer at the bottom of the tab, with the selected format and point count, so it is on screen when the tab opens; while Export is unavailable the footer gives the reason.
- The workspace step track marks only the open tab; no tab is drawn as done.
- A checkpoint comparison gives no accuracy figure when the ID of an independent checkpoint with a height appears on another line of the file, as control or another usage, with a usage that cannot be read, or again as independent. The refusal names each such ID once.
- The checkpoint results CSV writes an ID, usage or stratum that begins with `=`, `+`, `-`, `@`, a tab or a carriage return as text with a leading `'`, so a spreadsheet does not run it as a formula. Numbers stay plain.
- A review package in which a file's local header, through its extra field or a UTF-8 name, places the file's data over the next file or the central directory is refused, so two files cannot read the same bytes.
- A GeoTIFF image layer whose strip or tile holds less data than the image needs is refused instead of drawn with the missing pixels filled with zeros. An internal mask with tiles larger than 4096 pixels, a short block table, a compression other than none, LZW or Deflate, or more than 1 bit per pixel is refused. Field values the reader does not use are not loaded, a repeated field keeps its first entry, and directories whose field values together exceed 256 MiB are refused.
- Opening another review package stops the file checks of a package that is still being checked, and a replaced package does not open a scan, an attachment or image links. Findings already restored keep their attachments. The panel keeps at most 64 MiB of checked files in memory and reads the others from the package when they are needed; a file that cannot be read again is reported as not read, with the reason.
- An export of a streamed scan names each channel it leaves out because not every loaded chunk carries it, such as GPS time or colour, in the export report and in the file.
- A measurement CSV exported from an auto-classified scan carries the same heuristic, not-survey-grade warning in its `.provenance.txt` sidecar that the LAS, XYZ and ASC exports carry.
- A Light or Dark profile sheet whose corridor holds more than 400,000 returns states the drawn and accepted counts.
- Save session leaves out an analysis history above 4 MB, which a session does not reopen, and the saved notice says so and names the scan.
- On a scan whose heights are in US survey feet, an imperial Height measurement reads in US survey feet, labelled "US ft", on screen and in the scan report.
- On a scan whose heights are in US survey feet, an imperial profile reads chainage, stations, elevations, summary figures and its headline in US survey feet, labelled "US ft", on screen, in the profile workbench, in the station and returns CSVs, in the PDF and in the scan report. The station CSV columns end in `_usft`.
- The Profile Workbench details give the corridor half-width and the chainage and height spans in the Measurements panel's unit system.
- On a scan whose horizontal and height units are both US survey feet, imperial distances, areas and volumes read in US survey feet on screen, in the chain totals and in the scan report, labelled "US ft", "US ft²", "US ft³", "US yd³" and "US survey acre". These figures stay in US ft at every size, without inches or miles.
- Compare ground methods reads in the Measurements panel's unit system, in the profile's foot, in the workbench, the hover line, the PNG legend, the profile sheet and the returns ZIP. The comparison CSV columns end in `_m`, `_ft` or `_us_ft`.
- The Profile Workbench axes and hover line, the cursor readout, the checkpoint check, the ground points dialog and the contour DXF and SVG label US survey feet "US ft", as measurements do.
- The profile sheet's returns row counts returns per unit of the sheet: per m, per ft or per US ft.
- The profile sheet's plan strip prints true north under its grid-north arrow, in the export language, on a placed scan whose CRS has a projection definition in OLV.
- A scan reduced to voxel centroids for display keeps its Withheld flags. Terrain analysis, profiles, elevation comparison, feature extraction and Compare ground methods leave its Withheld centroids out and count them, and a LAS written from the reduced view carries the flags. Terrain analysis reads the original file's records when it can.
- Polygon and lasso volumes on a scan reduced to voxel centroids leave out its noise (class 7 or 18) and Withheld centroids and count them. A volume saved on such a scan by an earlier version says when restored that it was measured without either exclusion.
- On a scan in US survey feet, the object panel, the space report and the floor plan print US survey feet beside metres, and the report's units line names the US survey foot.
- A point list with no usable header and four or more columns reads a first column that starts at 0 or 1 and counts up by 1 on every row as a point id, with x, y and z from columns 2 to 4 and a load warning.
- The Scan QA report on a streamed scan includes the Scan quality section, built from what the source declares, with the loaded and declared point counts.
- Scan QA report: on a streamed COPC, LAS or LAZ scan the classification line states derived, cleared, hand-edited or unknown-origin codes from the file's OpenLiDARViewer declaration, with the same wording as a scan opened whole.
- Flow Pulse and Terrain Access run on the page in short steps with Cancel when no background worker is available, and give the same results as a background run.
- A full-resolution crop of a streamed COPC states how its classification codes arose (derived, cleared, edited by hand, or the producer's) in LAS, CSV and XYZ exports, as an export of the whole file does.
- An image layer in another CRS from the scan is reprojected onto the scan's CRS with nearest-neighbour resampling, which moves each pixel by up to half a pixel. A pair that needs a datum transformation OLV does not carry is refused with the reason.
- Between GDA94 and GDA2020 an image layer is reprojected by EPSG:8048, the conformal 7-parameter Helmert with a stated accuracy of 0.01 m, without the distortion model. The layer info names the transformation.
- Up to four GeoTIFF image layers are shown at once, each with its own row in the Layers section. The last one opened is drawn on top, the rows are listed top first, and with several layers each row says its place. A fifth image, or one that would take the layers over 67,108,864 decoded pixels, is refused with the reason. A review package carries every image layer, in draw order.
- Measurement snapping leaves Withheld points out: a snap lands on the nearest point that is not Withheld or finds no target, and a Withheld point does not count toward a measurement's support grade. Overlap points stay snappable.
- A measurement point, placed or dragged, never lands on a Withheld point in any snap mode. When the point under the cursor is Withheld and no snap target is found, the pick takes the nearest point under the cursor that is not Withheld; where there is none, no point is placed or moved and the hint says the points there are Withheld.
- Observatory counts no-return cells from structured E57 and PTX grids as fired directions with no return. E57 records with invalid state 1 (direction only) are read as no return. The panel states how many came from the file, or that the file has none.
- The health check's Duplicate Points and Stray Outliers rows and the Process Studio spacing probe leave Withheld points out and state how many they left out. The spacing probe scales its density correction to the kept count; when only a sample is loaded, it estimates that count from the share of loaded points kept.
- Measurement GeoJSON and KML write a distance, polyline or profile line that crosses the 180° meridian as a MultiLineString (in KML, a MultiGeometry) split at ±180°, by the same rule as the contour GeoJSON, and an area or volume that crosses it as a MultiPolygon (in KML, a MultiGeometry of Polygons). The vertices at 180° are interpolated; the measured values are unchanged.
- Measurement GeoJSON and KML write an area or volume whose boundary encircles a pole as a polygon that covers the pole: cut at the 180° meridian and closed along ±180° and latitude 90° (or -90°). The pole is the one on the side that holds the measured area, the side bounded in the source frame, so a boundary that reaches or crosses the equator is written as well. A vertex at a pole, where the source frame holds the pole as one point, is written as two vertices at the pole on the meridians of the edges that meet there. The `geometry_note` says which edges are added and are not a measured boundary; the measured values are unchanged. A boundary that winds round a pole more than once, which makes it cross itself, passes through a pole more than once or through both poles, or passes through one pole while it encircles the other, is written with no geometry and a reason.
- Use scan minimum, for the reference plane, takes the lowest loaded point after leaving out noise (class 7 or 18) and Withheld points, and says how many it left out. When every loaded point is noise or Withheld, or the scan is streamed, it sets no elevation and says why.
- The stable-ground check under Compare elevation counts every cell whose centre lies on the box edge, at any projected origin.
- A reopened review package refuses a comparison summary whose correction does not match its stable-ground check or its coverage.
- The checkpoint results name the median and the 95th percentile as nearest rank and say when NMAD is zero although the residuals vary.
- The fixed-tolerance Douglas-Peucker contour simplification keeps a bend that lies beyond either end of its chord when it is farther than the tolerance.
- Measurement GeoJSON and KML write an area or volume with an edge through a pole, in a polar azimuthal frame, with a vertex at the pole.
- An image layer on NAD83 is refused on a NAD83(2011) Conus Albers scan (EPSG:6350), and an image layer on CGCS2000 is refused against another datum.
- Flow Pulse drainage lines, traced paths and catchments, and the Terrain Access map and route, are drawn in 3D centred on the DTM cells they were computed from.
- Closing a large LAS or LAZ, or an archive that holds one, while its preview is on screen stops the index build. The scan does not come back, and the partly built index and the decompressed copy of an archive are deleted.

- You can open a COPC file or a large LAS or LAZ from a review package, from your own copy or the included one, and its findings are restored. A COPC file opened from disk can be included in a package.
- While a large LAS or LAZ is indexed, its preview shows the coordinate system the file declares.
- Measurements, annotations and saved views placed on the preview of a large LAS or LAZ stay with the file when the index completes, when a sample opens in its place, and when you cancel. After a cancel they are held until you open the file again.
- Work on a LAS or LAZ streamed beside another scan is saved in the session at its own survey coordinates. Measurement exports and reports leave it out until the other scans are closed.
- A 32-bit GeoTIFF whose NoData value is written as a rounded decimal, such as -3.40282346639e+38, is drawn with those pixels transparent.
- A long file name in a contour map title wraps inside the side panel.
- The volume finding in the scan report states the coverage measured for the grid method it uses.

## Known limits

- A GeoTIFF is not reprojected when either CRS has no definition in OLV, or when OLV carries no transformation for the datum pair: NAD27 or CGCS2000 against another datum, NAD83 against NAD83(2011), and NAD83, NAD83(2011) or GDA94 against a datum other than WGS 84 (or GDA2020 for GDA94).
- GeoTIFFs with old-style JPEG, LERC or ZSTD compression, JPEG in RGB colour, or with samples other than 8-bit or 16-bit integers or 32-bit floating point, are refused with the reason.
- A review package is limited to 4 GiB; leave the scans out and send them separately for larger work.
- Attachment bytes are not stored in a session file; a reopened session lists them as not held.
- A LAZ export holds the LAS file and its compressed copy in memory at the same time. A LAZ of point format 6, 7 or 8 needs a reader with LASzip 1.4 support.
- Ground points need a local LAS or LAZ file with class 2 ground returns and a projected CRS in a known linear unit.
- Checkpoint figures need at least 20 independent checkpoints with a height. They describe this terrain at these checkpoints and are not a survey accuracy class.

[KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](KNOWN_LIMITATIONS_v0.7.3-alpha.1.md) lists the limits of this build, and the dated history is in [CHANGELOG.md](../../CHANGELOG.md).
