# OpenLiDARViewer v0.7.3

Released on 2026-12-13. The version DOI is https://doi.org/10.5281/zenodo.25102988.

These notes list what changed since v0.7.1. v0.7.2 was tagged and not
released; its changes are in this release. v0.7.1 release notes:
[RELEASE_NOTES_v0.7.1.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/RELEASE_NOTES_v0.7.1.md).
The license is AGPL-3.0-only; releases through v0.6.6 remain available
under MIT.

## Summary

Most changes in this release are to the files you hand to other people. The profile
and contour map sheets have a new layout in three styles, a live preview before
saving, optional title block details and four more export languages. The
Classes page is split into Auto-classify and Fix by hand, and every export says
where its classes came from. Terrain results now follow the scan they were made
from, so switching scans, editing classes or changing the coordinate system
marks a result out of date instead of exporting it under the wrong scan. Several
measurement errors from v0.7.1 are fixed, most of them in lasso volumes and
profiles.

## What's new

### Export sheets

- Choose a sheet style for exports: Light (the default), Dark or Classic, the earlier layout.
- See the page before saving: the profile and contour map export dialogs show the PDF itself, with zoom and pages.
- Add a title, job, company, logo, people, drawing number, status, issues and notes to a profile sheet; all optional, and company, logo and people stay on the device.
- Write reports and sheets in Spanish (Mexico), Portuguese (Brazil), French or German, with 1,234.5 or 1 234,5 numbers. The translations have not yet been reviewed, and each sheet says so.
- Export a contour map sheet with shaded relief under the contours, the scan footprint outlined, gaps hatched and the highest and lowest ground marked.
- Light and Dark map sheets add a true-north arrow on projected CRSs, lettered measurements with their support grade, and numbered annotations.
- Profile sheets add a plan strip from the terrain run, the corridor returns under the line, gaps, contour crossings, return density and a grade chart over 10 m.
- Export a contour map PNG from the Export tab or Contour Studio, with provenance in the PNG text.
- The Light and Dark contour sheet is two pages, labels only index contours and draws contours over filled cells as a light dash.
- The drainage sheet can be written in the four new languages and carries a scale bar, north arrow and the sheet's coordinate system.

### Point-cloud export

- Export a LAS or LAZ file streamed from disk: the export reads the file again in parts and writes every point the clip box keeps, or the whole file, with every attribute and flag.

### Terrain and contours

- Show ground support on the relief map: cells with ground returns, cells filled from neighbours, and gaps.
- Compare ground methods in the Profile Workbench: the file's ground against OLV's own ground along the line.
- Analyse this area reads every point inside a closed Area measurement of an open COPC scan.
- Contour Studio reads top to bottom: purpose, map sheet, other exports, review, then settings.
- Contour intervals are offered only when they draw at least one line, and in feet on a foot scan.
- A run that draws no contours says why and offers the DEM on its own.
- The WGS 84 contour GeoJSON splits lines that cross 180° longitude.

### Flow Pulse and Terrain Access

- Depressions carry their storage to spill in m³ in the CSV and the watershed study.
- The sink count is taken on the raw terrain on every run, so filled and raw runs give the same count.
- The main-channel profile draws the ground beside the filled surface, and the package lists the channel stations.
- A snapped outlet shows the contributing area at the clicked cell and at the outlet; the rainfall section compares three intensities.
- Terrain Access gives route grades in degrees with the tangent beside them.
- Lab results belong to the terrain surface they were built on and show as Out of date while that surface is not current.

### Scans and classification

- The Classes page has two sections: Auto-classify, which offers the one run that fits the scan, and Fix by hand.
- An Auto-classify run can be cancelled and leaves a result card with counts, ground support and Restore earlier classes.
- Fix by hand offers only the classes the point format defines and can limit edits to points of one class.
- Derived, filled, cleared and hand-edited classes are labelled as such in the app, in sessions and in LAS, CSV and XYZ exports, and keep that label when the file is reopened.
- Height colours can be sun shaded (off by default, display only).
- With Points on screen, a point export writes only the points the height, intensity and class filters show.
- LAS 1.4 exports keep 16-bit RGB, near-infrared, extra bytes, measured intensity and GPS time, with validity fields for missing values.
- E57 spherical stations open, and E57 per-point time and declared projected CRS are kept.
- Files from a public dataset carry its credit (publisher, survey, tile, period, terms) into every export and the session.
- The U.S. search lists the tiles that cover a point, newest survey first.

### Tools

- Move view, on the active-tool pill or by holding Space, moves the camera without ending a measurement or lasso.
- The clip box has drag handles on each face, with Undo resize, and plus and minus buttons on touch screens.
- In Measure, Undo reopens the last saved measurement, Esc clears an open shape, and vertices of an open shape can be dragged.
- Snapping shows where a click will land and works in the orthographic view.
- Annotation pins can be moved, and an Issue can carry an Observed date.
- The Profile Workbench exports every accepted return as CSV with a JSON receipt.

### Sessions

- Restoring a session checks the SHA-256 of the whole file and asks first when it differs.
- A session dropped while another scan is open waits for its own scan.
- A renamed file is matched by its SHA-256, and a remote COPC by its address, header and ETag.
- Layer groups keep their members when a session is imported in a new browser session.

### Phones and browsers

- Browsers older than Safari 16.4, Chrome 98 or Firefox 114 get a message saying so.
- Buttons in export dialogs are 44 px touch targets, and iOS no longer zooms when a field is tapped.
- Large image exports are scaled to what a phone browser can allocate.
- On a phone the export preview sits under its own tab, and the Contours page opens at full height.

## Improvements

- The 3D view uses a reversed depth buffer where the graphics backend supports it, which draws large scans faster.
- Panels share one look: one bright button for the next step, quiet buttons for the rest, amber for notices.
- The Analyse home shows Terrain first, with Contours, Flow Pulse and Terrain Access as its branches.
- The Terrain panel shows each figure once, and folds the holding-back reasons and complexity statistics.
- Frame all is first in the dock and on the R key.
- The command palette adds Open from URL and Open public dataset, and Help has a Sheets and reports topic.
- Renamed controls: Full-cloud check, Auto-classify scan, Fill unclassified points and Save current view.
- Exports name where the CRS came from in plain words, for example "from the catalogue entry, not the file".
- Scan reports name the linear unit in words, such as "US survey foot (1200/3937 m)".
- A scan that declares a named local frame has that frame named across the Dataset Story, Export and load prompt.
- The space and object report follows the clip box and the active scan, and names every scan it combines.
- Imperial profile outputs state that they use the international foot.
- The profile headline labels its length as 3D, with the horizontal length under it.
- The Measure panel adds a "Max grade over 10.00 m or more" row beside the station-pair maximum. It takes the steepest grade over every station pair at least 10 m apart.
- When two scans share a file name, Compare elevation tells them apart by a prefix of each whole file's SHA-256, shown in the pickers, the header and the difference file name.
- If the digests are unavailable or equal, Compare offers no difference file and asks you to reopen the files under distinct names.
- Each open layer is judged in its own CRS, including a correction stored for its file under the SHA-256. Terrain and Compare refuse layers in different CRS, and wait while a stored correction is still being matched. A CRS override on a local COPC file is kept across reopening, and the Inspector says when an override is not saved yet.
- The drainage sheet states how much D8 channel lengths can overstate, worked out from the grid's own cell sides.
- Credits read "Source:" and "Terms:" once, and sheets print addresses as host and path.
- Flow Pulse and Terrain Access state the data basis of the terrain run they read, including drawn areas and samples.
- A point list CSV with empty fields keeps its columns, and skips records with missing coordinates with a warning.
- A failed file open names a compressed file or archive in one sentence.
- The offline copy includes the sheet typefaces and the browser check script.
- SHA256SUMS is attested; see [REPRODUCIBILITY_v0.7.3.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.3/docs/releases/REPRODUCIBILITY_v0.7.3.md).
- Dependencies: three 0.187.0, proj4 2.23.0 and loaders.gl 4.5.5; pdfjs-dist 6.5.438 added for the export preview.

## Fixes

- The Flow Pulse and Terrain Access map no longer redraws on a one-pixel width change, which could keep the panel moving in some browsers.
- Terrain exports (DEM package, contour deliverable, map sheet, terrain report and contour files) state the up axis the analysis used and whether it came from metadata, the point layout or the glTF specification.
- Contour Studio says to set the CRS for scans in a declared local frame.
- The Classic map sheet turns its north arrow to true north on a projected CRS and prints the angle from grid north, as the Light and Dark sheets do.
- The report verifier can compare a source file you choose with the source digest the report records, and says whether the file's bytes match.
- Measurement labels in the 3D view, and in screenshots taken from it, show the same support grade as the Measure panel, for example "12.4 m · Unverified".
- The elevation difference raster's metadata file states, for each epoch, the points in the scan, the points analysed, the Withheld points and the noise-class points left out, and the change threshold the comparison applied. The .asc grid is unchanged.
- A `.las.gz`, including the Compress export, opens as the LAS it holds, up to 1 GiB of LAS. A gzip file that holds anything else, and archives, are still refused with the reason.
- A CRS override set on a local file applies only to that file, matched by its whole-file SHA-256. Two different files with the same name no longer share an override automatically. An override saved by an earlier version is offered as a suggestion for you to confirm.
- Lasso volumes measure every point over the footprint in plan. v0.7.1 used the on-screen outline, which missed points near the edge. Saved volumes keep their saved figure.
- A saved lasso volume names its own base rule (lowest ground inside the footprint) instead of the polygon rule.
- Profile stations read only returns between the line ends. In v0.7.1 returns past the ends fed the end stations, which made steepest grades near the ends too high. Saved profiles keep their earlier method.
- The profile PDF's accepted-returns total leaves out excluded classes, so it equals the sum of the station counts.
- A profile's provenance records the scan's linear unit and vertical reference, which v0.7.1 recorded as unknown.
- The measurement CSV and GeoJSON write a polygon volume's base level in metres as `base_level_m`; v0.7.1 wrote `base_level` in the source unit.
- On US survey foot scans the imperial volume base level reads in US survey feet.
- The complete contour package's DXF is written at real coordinates; v0.7.1 left out the scan's origin.
- The contour GeoJSON `intervalM` keys hold metres; in v0.7.1 they held the scan's own unit.
- With several scans open, the map sheet lists only the analysed scan's measurements and annotations.
- A room's ceiling height no longer reads a bed or table top as the floor on a floor that is not quite level.
- glTF, GLB and E57 heights are reported in metres, as those formats specify.
- A large LAS or LAZ opened as a sample states the record count of the sample the class shares come from.
- The Contour Studio review labels its random hold-out figure as RMSEz, not "Spatial internal".
- Focus in Results on a Flow Pulse run keeps its traced path, catchment and readout.
- With every open scan hidden or locked, Run terrain analysis says which scan to show or unlock, not "Load a scan first".
- A restored volume whose saved coverage cannot be true reports no cut, fill or net; v0.7.1 could export such a record as measured.
- Eye-dome shading has the right strength in orthographic views, and a WebGPU lasso no longer selects points behind an orthographic camera.
- On iPhone and iPad the session, workflow and batch converter pickers accept their own file types.
- Grouped numbers no longer follow the browser's language.
- On Classic profile sheets the series key no longer overlaps the station band caption, and map sheet labels stay inside the border.
- After Assign or Reproject, XYZ and ASC exports keep the height unit of a source that declares none, and heights with no known unit are refused, not relabelled as metres.
- A PTX file with an unusable registration transform is refused instead of collapsing its scan onto one point.
- A missing PTS or PTX intensity, or a PTS colour with a missing channel, is marked unavailable instead of read as 0.
- An OBJ exported by OLV opens again with its vertex colours.
- Session class changes for two layers of the same file go back to the right layer, and an entry for a layer that is not open stays waiting.
- A reopened annotation on a layer that is not the active one reports the right elevation.
- Save session refuses a file that could not be opened again, for example one with more than 20,000 measurements, and Save session first leaves the scan open.
- The profile returns CSV keeps measured intensity values for PTS and PTX scans and every digit of GPS time.
- Compare says when its 10 cm default floor sets the change threshold, separately from the lower bound the known uncertainty terms give.
- The DEM package surface digest now identifies the DTM as delivered, including its Z origin and vertical datum. Re-export a package made before this version to get a correct surface digest; its per-file checksums are already right.
- A DEM package with an unknown height unit no longer labels its GeoTIFFs as metres. Packages from earlier exports did.
- Measurement exports with an unverified scale write source-unit values under source-unit names; earlier exports wrote metres there. A height in a degree frame no longer writes a horizontal distance in degrees.
- Terrain from a binary EPT that stores Withheld as its own field now leaves withheld points out. Earlier terrain from such datasets could include them.
- Intensity and GPS time from a binary EPT with a scale or offset are read with that scale and offset. Earlier they were stored unscaled.
- Site KML polygons keep their altitude mode in GDAL and other readers. Earlier site KML area and volume polygons were clamped to the ground.
- A streamed LAS or LAZ export with a clip box refuses and writes nothing when the file reads back differently on its second pass. Earlier the export could finish with zero-filled points at the crop origin.
- A streamed export of a LAS shorter than its header declares is refused, and the message gives both point counts. Open the file in full to export it with the shortfall recorded.
- The export sheet preview resets when a sheet opens but its first page cannot be drawn, so it no longer shows controls for a closed sheet.
- A LAS or LAZ streamed from disk gets its own refusal when another scan is open or its file is no longer held; earlier the message said the export was for COPC scans only.

## Changes you may notice

- A terrain run whose ground came from the SMRF filter, not the producer's class 2, is graded Preview, not Good, in the terrain report, the Dataset Story and the exports. The reason is in [Known limitations](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.3/docs/releases/KNOWN_LIMITATIONS_v0.7.3.md#the-ground-filter-loses-ground-on-curved-terrain).
- A delivered tile that still has unclassified points reads Review after a terrain run, because the ground filter built its DTM.
- RMSEz rows are labelled "Random hold-out RMSEz" and defined as the error at held-out scan points, not at independent check points.
- Switching the active scan, editing classes on a scan a run read, changing the coordinate system or moving the clip box marks the terrain result out of date. Its exports, contours and lab results are held until Analyse runs again.
- A terrain run is refused when it would not read the active scan and the scans it would read differ in CRS, unit or vertical datum.
- Exports of a scan that shares a project frame with other scans at different origins are written in the local frame with no CRS, and say so as "source CRS ..., not placed (local frame)".
- A run on a truncated file, a streamed scan or a drawn area is held at Preview and names that cause.
- Lasso volumes on sloped ground come out larger than in v0.7.1, since they now measure every point over the footprint in plan.
- Profile steepest grades near the line ends come out lower than in v0.7.1.
- Volumes with a self-crossing footprint, or with impossible saved figures, report no area or volume, with the reason.
- The sheet style chosen for exports is remembered on this device and is not saved in a session file.

## Known limits

- The Spanish, Portuguese, French and German sheets have not yet been reviewed by a geomatics specialist; each sheet says so.
- Contour Studio exports are marked as previews when the terrain check grades the data as caution; the line under the map sheet button gives the reason and the step that would make them Ready.

[KNOWN_LIMITATIONS_v0.7.3.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.3/docs/releases/KNOWN_LIMITATIONS_v0.7.3.md) lists the limits of this build. The validation record is [VALIDATION_REPORT_v0.7.3.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.3/docs/releases/VALIDATION_REPORT_v0.7.3.md), and the dated history is in [CHANGELOG.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.3/CHANGELOG.md).
