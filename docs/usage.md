# Usage

This page is the reference companion to the [user guide](USER_GUIDE.md), which walks through the tasks. It covers the screen layout, rendering, the reference plane, the details of measuring, terrain analysis, the clip box and classification, annotations, the Inspect card, saved views, exports and sessions, the phone layout, view links, embedding and the developer flags. To try the viewer without installing anything, open <https://app.openlidarviewer.org/>.

## Opening a scan

Open the app in a WebGL 2 or WebGPU browser (Chrome or Edge work well), then drag a file onto the page or press "Launch a sample". The sample streams the swissSURFACE3D dataset (87.9 MB) from a public bucket. A sample asks for confirmation only when it is 250 MB or more on a cellular connection, or 1.2 GB or more on a phone, so this one opens directly.

For LAS and LAZ files a short preload summary appears first, with the format, the source point count and how the file will be loaded. A status toast then tracks the load with a Cancel control; nothing is added to the scene if you cancel. A "Project ready" card summarises the file and dismisses on its own.

The formats are listed in the [user guide](USER_GUIDE.md#open-a-scan) and [supported-formats.md](supported-formats.md). An `ASC` file that is an ESRI or GRASS ASCII raster grid is refused, because it holds a raster, not a list of points. Nothing is uploaded: the file is read and rendered in your browser.

A second file opens as another layer. The Layers list on the Data tab shows every open scan with a visibility toggle and a remove control. Removing the only open scan closes it, after a question. Removing the last loaded scan beside a streamed one keeps its measurements, annotations and saved views for the file. The newest scan is the active one, which the Classes list, the scan report and exports describe; press another layer's name to make it active. The active scan's name is shown in bold. A streamed scan has its own panel and no row in this list. A large LAS or LAZ streamed from disk can be open beside loaded scans, drawn from its own origin in its own coordinate system. The Coordinate system section, the exports and Scan report (PDF) then describe the active loaded scan. The state strip describes the streamed one, and so do the Classes list and the Scan report section until you press a layer's name. After Auto-classify scan or Fill unclassified points, the Classes list shows the classes of the active scan.

## Closing a scan

Click Close scan in the tool dock (on a phone, under the ••• tray) to clear every open scan and return to the empty state. Closing also clears the measurements, annotations, saved views and any lasso volume you have not saved.

If closing would lose work, a "Close this scan?" dialog lists what would be discarded: measurements, annotations, saved views, class edits that differ from the file, or computed results. Work that waits for another scan stays. Cancel has the focus. A measurement you are still drawing counts too, and a session file does not hold it. Save session first, when offered, downloads the session file and asks you to check that it arrived. Close scan then closes the scan; Keep scan open keeps it. When files are attached to the annotations, the dialog says that the session file leaves them out. Save session, then replace asks the same before it replaces the open scan. Close without saving is amber text. If the save fails, the scan stays open and the message reads "Session not saved. The scan is still open." A scan with no such work closes without a dialog.

## Screen layout

Data shows the open layers, how healthy each one is, and their classes: one row per class with its code, name, share of points and legend colour, and a note when the shares come from a display sample, a truncated file or a streamed scan. Open Classes goes to the Classes page, where classes are changed. Classes the viewer derived, filled, cleared or edited by hand are labelled so, for example "5 derived" or "5 detected, edited", with a caption saying they are not the producer's. A scan with no classes shows "None · can be derived" and an Auto-classify scan button; a streaming scan reads "None detected".

The right rail sets how the scan is drawn. It opens in Basic detail, with Colour by, point size, the main rendering switches, saved views, layers and the coordinate system. The Advanced switch adds the reference plane, the filters and the scan report. If Basic hides a filter that is on, a notice names it and opens that section in one click. Inspecting a point puts its readout on a card beside the point.

The bottom dock carries Frame all, Save a snapshot, Measure, Inspect, Probe, Annotate, Analyse, Copy view link, Commands and Help, with Close scan at the far right. On narrower windows a ••• button folds some of them away. Close scan asks first when closing would lose work, and offers Save session first; when a save has to leave class edits out, it says so and the scan stays open. Above the dock sits the navigation bar (see [Moving the camera](USER_GUIDE.md#moving-the-camera)).

In every panel, the bright button is the usual next step and a gradient button writes a final export. Amber marks a notice or a choice that discards work. A row of dots shows ordered steps: a tick when finished, a pulsing ring on the next one, and an exclamation mark on a step with a notice to read.

Measure, Annotate and Analyse from the dock switch the left rail to their tab. Each rail has a grabber on its inside edge that hides it. On a phone the panels move into a bottom sheet with Data, Tools, Analyse, Export and View tabs.

To give the scan the whole window, press Focus in the header or run Focus Mode from the command palette. Both rails and the header links go; the navigation bar, view cube, dock, state strip and messages stay. Exit focus or Esc puts the rails back (Esc first closes an open dialog, palette or tool). Phones do not offer it.

The theme button in the header cycles the interface through three palettes: Blue (the default), Field, with graphite panels and teal accents, and High contrast, with a black page, opaque panels, solid borders and a thicker focus ring.

## Rendering

Colour by is described in the [user guide](USER_GUIDE.md#see-the-data). Only the modes the file contains are offered, and the best one is selected automatically. The Detail row shows the `shown / total` count; a cloud larger than the point budget is loaded at reduced density (see [performance.md](performance.md)). In the GPS time and Intensity modes a point without a measured value is grey and does not affect the colour range. A layer with no measured value is all grey and has no legend.

The Rendering section of the right rail and the Performance control in the header tune how the cloud is drawn:

- Eye Dome Lighting is screen-space depth shading that darkens depth discontinuities so edges stand out. Switch it in the Performance control's Advanced panel; the strength slider in the Rendering section sets how strong it is. It is on by default on desktop WebGPU, and off on the WebGL 2 fallback and on phones.
- Point size mode is Adaptive (points scale with camera distance, within limits) or Fixed (a constant on-screen size). A cloud opens at the smallest size in Adaptive mode, and the point-size slider sets the base size for both. Your choice is remembered for the next session.
- Antialiasing, the smoothing of each point's round edge, is switched in the same Advanced panel.

## Reference plane

The Reference plane section of the right rail (switch the rail from Basic to Advanced to see it) draws a grid at a position you choose, as a reference for reading heights and alignment by eye. It is not measured terrain. Nothing measures or snaps to it, no analysis reads it, and no data export contains it. It is off by default. Turn it on with the Reference plane button, the `B` key, or Toggle reference plane in the command palette.

- Orientation is Horizontal (perpendicular to the scan's up axis), Vertical along X, Vertical along Y (along Z on a Y-up mesh scan), or Through 3 picked points.
- Nothing is drawn until you set an elevation. Type the origin and elevation, press Use picked point to take both from a point you click, or press Use scan minimum for the lowest loaded point over every visible layer, leaving out noise (class 7 or 18) and Withheld points. That point can still be unclassified noise or a pit, not ground. A streamed scan has no loaded minimum, so pick a point or type the elevation. The horizontal origin starts at the scan's centre rounded to the major spacing, and the readout says "scan centre (rounded to grid)" until you type or pick one; Use scan centre goes back to it.
- Automatic spacing picks major lines on a 1, 2, 5 progression about 50 to 100 pixels apart on screen, with minor lines between them, and holds a spacing until the zoom moves well past it. Fixed spacing keeps the value you type, raised if needed to at least one millionth of the scan's size, and the readout says when it was raised.
- Lengths read metres or feet only when the coordinate system resolves that unit, and "units" otherwise, including on a geographic scan. A vertical or three-point plane names a unit only when the horizontal and vertical units agree.
- Press Pick 3 points, then click 3 points on the scan. The plane passes through them exactly, so a picked noise point tilts it. Points in or near a line are refused, and the plane stays as it was. Esc or Cancel picking stops a pick.

The grid covers the scan and one scan size around it. Lines fade out as they crowd together on screen, and minor lines are left out when the view is within about 17 degrees of the plane. Points in front of the plane hide it, and the plane never hides a point. It stays fixed to the scan's coordinates in perspective, orthographic and Plan view. A snapshot from Save a snapshot includes the plane when it is on screen and names it in the PNG's `olv:reference-plane` text chunk; Visual Export Studio images never include it. The settings are saved in the session file, and closing the scan removes the plane. When the open layers do not share a datum, the plane is not drawn and the panel says why. Coordinates, elevations and spacings beyond 1e9 are refused.

## Navigating

The camera modes, keys, view cube and Plan view are in the [user guide](USER_GUIDE.md#moving-the-camera), and every shortcut is in [navigation.md](navigation.md).

To use the viewer with no connection, run Make available offline from the command palette or Help. It downloads the app files once (the size is shown first), each checked against the SHA-256 recorded in the build; a failed check keeps the earlier offline copy. Remove offline copy deletes them.

## The scan report

The Scan report section of the right rail shows the point count, width, depth, height, density, spacing, and which attributes (RGB, intensity, classification) are present. When a LAS or LAZ file records them, it also shows the capture sensor, the source software and the capture date. The Advanced report adds the georeferenced bounding box and integrity diagnostics, which flag invalid coordinates, duplicate points and stray outliers and compare the declared point count with the decoded one.

For a LAS or LAZ file opened from disk, the scan report has a Storage history row (preview). It tests whether the stored integer coordinates sit on a coarser grid, from a fixed set of candidate grids, that they were rounded to before the file was written. The row reads, for example, "coordinates supported on a 0.01 ft grid rotated 3°", "none detected", or "not tested" with the reason (a streamed source, a cloud under 2,000 points, or a load that did not keep the file's integers). Hover the value for the test statistics. A supported grid says only that the stored integers are compatible with it, not how or by whom the file was made, and a grid outside the tested set is not found.

## Measuring

Click Measure in the tool dock, pick a tool and click points on the scan. The tools and the trust badge are in the [user guide](USER_GUIDE.md#measure). A polyline or area finishes when you click the first vertex, double-click, press Enter or press Finish; Backspace removes the last vertex. The units toggle switches every readout between metric and imperial. Measurement is for visual inspection; see [limitations.md](limitations.md).

### Volume and lasso

A volume measures cut and fill against a base level, from a polygon or a lasso. For a polygon the base level is the median of the outline's vertex heights; for a lasso it is the lowest ground inside the footprint, with its spread. The result shows the base level and its rule (marked local when the scan has no datum, left out when its scan is not open), and the exports carry it; the measurement CSV and GeoJSON write it in metres as `base_level_m` (`base_level_source` when the scan's unit is not verified).

The lasso base is a low percentile of the point heights, so on sloping ground a side with more points draws it toward its own height. When an equal-area base, which counts the footprint by area rather than by point, would change the fill by an estimated 5% or more and sampling noise does not explain the difference, the result says so with the approximate percentage, and Details and the saved measurement give the equal-area base. The volume itself is not changed. The CSV and GeoJSON then add `equal_area_base_m` (`equal_area_base_source` when the unit is not verified) and `equal_area_fill_pct`; in the CSV both columns appear only when a volume in the file has them.

The lasso volume (L, or Lasso in the Volume row) measures the points inside a shape you drag on the view; release, or lift your finger, to measure. With several scans open, it measures the active scan and those in one frame with it, and the result names them when a shown scan is left out. When the active scan is hidden or locked, it measures the other shown scan, or those of several that are in one frame. The shape is laid flat at the base height as the footprint, and every point over the footprint counts, including raised ground just outside the drawn line. The stroke turns amber if it crosses itself; a crossed shape is measured on the selection outline. A shape that is too small or empty says why, such as points hidden by a filter or clip box, only Withheld or noise points inside, or shown scans that are not in one frame. The result toast shows fill, cut and net with the footprint, the point count and every caveat. Save to session keeps it on the scan it was measured on. The result is cleared when that scan is removed, replaced or closed before you save. It is not saved when the scan was moved since or, beside other scans, given another coordinate system. Measure again re-arms the lasso; after a shape drawn in an oblique view, Top view turns the camera straight down and re-arms. The tool pill names the selection basis, all depths along the ray or visible surfaces; change it with Lasso selection basis in the command palette. A lasso volume is an estimate from the point cloud, not survey-grade.

### The Measurements panel and editing

Each measurement lands in the Measurements panel, which also holds the session buttons. Each row has Copy, which copies the value and its caveat, and × to delete it; Clear in the measure toolbar deletes every measurement, and a toast offers Undo for 8 seconds after either. The latest measurement also shows on a card under the toolbar. A withheld value reads "No value to report" on the card and cannot be copied.

A pill near the bottom of the view names the tool that owns your clicks, such as "Measuring distance". Cancel on the pill does what Esc does, and Finish appears while a polyline or area is open. Move view pauses the tool so a drag, pinch or two-finger pan moves the camera and an open shape stays; press it again to go on. It does what holding Space does, for a phone with no key.

Picking another kind while a polyline, area, volume or profile is open saves it as Finish would. A shape with too few points, or an area ring with no area, is not saved, and the toolbar says so.

Backspace or Ctrl/Cmd-Z removes the last point you placed. With no point placed it takes back one step: the measurement you just saved reopens as a draft, or a dragged vertex goes back. Undo in the measure toolbar does the same. The first Esc with a shape open clears the shape and keeps Measure on, and Backspace brings it back; a second Esc leaves Measure. A shape drawn on a preview stays open when the finished scan takes its place. When its scan is removed, or the preview ends any other way, a shape with enough points, all on that scan, is finished. Any other shape is cleared, as is one on a streamed scan that is replaced, and Backspace does not bring it back. Importing a session keeps the open shape unless the session's coordinate system moves its scans apart. A measurement belongs to the scans its points are on.

To fix a vertex, saved or still open, drag it. Clicking the first vertex of an open shape closes it.

The snap button in the toolbar cycles off (the default), point (each click lands on the nearest real return), and geometry (also the corners and midpoints of placed measurements). No click or dragged vertex lands on a Withheld point: when the point under the pointer is Withheld and no snap target is found, the nearest point under the pointer that is not Withheld is taken, and where there is none, nothing is placed or moved and the hint says so. A dashed ring under the pointer shows where the next click will land; on a touch screen the toolbar names the snap after the point is placed. Snapping needs a fully loaded scan, so on a streaming scan the button reads Snap: n/a.

### Profiles

A profile's headline gives the 3D length, the height change and the grade between the picked points. The line under it gives the horizontal distance the grade is taken over.

- Stations. Each station reads the corridor returns between the line ends. Returns past either end show in the Profile Workbench but feed no station.
- Heights. A profile reads elevations when one scan is open, or when every open scan is a loaded layer with the same projected CRS and vertical datum. It reads local heights beside a scan streamed from disk with another origin, or when its own scan is not open, and a line under the chart says so.
- Endpoint gradient. The net change between the first and last stations that have data, with the number of missing stations between them, for example "5.00% (spans 1 missing station)".
- Picked endpoints rise. The summary reads the derived surface, so when the picked points' rise and the surface rise differ by 1 cm or more, the summary and the PDF add this row.
- Max grade. Max grade and Steepest section are each taken over one station pair, so one noisy station can set them; Station returns in the Profile Workbench shows the returns behind a station. When two stations at least 10 m apart exist, the Max grade over 10.00 m or more row gives the steepest grade between stations at least that far apart, with no gap station between them, as the PDF does.
- PDF. The profile sheet prints at standard horizontal and vertical scales, with a station band at round chainages and the steepest grade over one station pair and over a stated minimum distance.

In the Profile Workbench:

1. Click a return to see its figures, or double-click it to centre the 3D view on it.
   With a return selected, point at another one to read the distance between them: its length in the section, its length in 3D, and the parts along the line, across it and in height. The figures come from the returns themselves, so the height scale of the plot does not change them, and they follow the Measurements panel's unit system. No distance is given when a unit is unknown. You need a mouse or a pen that can hover.
2. With the plot focused, Left and Right step through the returns by station, Shift jumps ten, Enter centres the 3D view on the selected return, and Esc clears the selection. Esc elsewhere in the panel collapses it, and Esc again closes it. In the name field, Esc cancels a rename.
3. If the line or the corridor changes, the workbench says the section is out of date. Press Re-read section before you export its PNG or returns.
4. Export returns saves every return the corridor accepted as a CSV and a JSON receipt in one ZIP. On a streamed scan it gives the points that were loaded when the section was read. For a corridor read from the file, the receipt also states the file's head fingerprint, and its ETag when the server sent a strong one.
5. Station returns shows the returns behind one station. Press it, then click the plot to pick the station nearest the click, or press Previous station and Next station. With the plot focused, Page Up and Page Down do the same.

The returns of the picked station are marked on the plot, and a line under it states:

- the station number, its chainage and its height;
- the percentile and the number of returns used, and either the rank of the return that gives the height or the two heights it falls between with their ranks, counted from the smallest;
- how many returns were left out by class and how many because they are Withheld.

For example, heights 2, 4, 10 and 16 at the 25th percentile give 3.5, between 2 (rank 1) and 4 (rank 2). A station with no returns says so. When the returns read for the section do not give exactly the station's height and count, or a saved profile records no percentile or no count, the line says its returns cannot be stated and marks nothing. When the height or count differs on a streamed scan that Read from the file can read, it adds that the read gives the returns of every station. When a scan with returns in the section is hidden, the line names it, because the section still includes its returns. The pick ends when the profile, its corridor width, the return filter, the visible layers or the read from the file change. Nothing about it is saved or exported.

Compare ground methods draws two ground lines for a scan with class 2 returns: the file's own class 2 ground, and OLV's SMRF ground run without class labels. It works on a fully loaded local scan and on a streamed COPC scan, where it reads every return around the line from the file; it is refused if part of the file cannot be read, and on a streamed EPT scan. Where both have a ground return, the details give OLV minus publisher; elsewhere they name the method that has ground. The figures read in the Measurements panel's unit system and go into the PNG, the returns ZIP and the profile sheet.

Read from the file (preview) reads every return in the corridor from a streamed COPC scan. The chart, the station heights, the picks, the statistics and the exports then use that one read in place of the loaded points, so they do not change as you move the view. The result states the nodes read, the records tested, the returns in the corridor and the Withheld returns left out. It is let go, with a notice, when the line, the corridor, the coordinate system or the open scans change, when you press the button again, and when you close the workbench. Without this read, the station CSV of a partly loaded scan starts with a line saying that only loaded points were sampled. A session keeps a note that the corridor was read and shows the loaded points until you read it again. The button gives the reason when it cannot read. See [limitations.md](limitations.md).

Line of sight (experimental) says whether a straight line between the profile's two ends clears the grid of the last terrain analysis. Set the observer and target heights in metres, the surface each stands on, and the surface that can block the line: bare earth, or the top surface without returns classed as noise. The answer is clear, grazing, blocked or unknown, drawn on the plot and listed by distance. A cell with no measured height is unknown. The tool is not available on phone widths. Earth curvature, refraction and detail smaller than a grid cell are left out, and no accuracy is stated. See [methods/profile-line-of-sight.md](methods/profile-line-of-sight.md).

### When a measurement reports no number

When a figure cannot be backed up, OLV withholds it: it is left out of the Measurements panel, the totals and every export, with the reason, and is not written as 0. The terrain workflows below are terrain analysis, contours, DEM export, Flow Pulse and Terrain Access.

- Area. A polygon that crosses itself, overlaps its own edges, collapses to a line or has a vertex that is not a finite number is not committed. The check runs in the polygon's best-fit plane, so a vertical wall or tilted plane is accepted, but a ring whose vertices sit far from any single plane is refused. A saved or imported polygon like this reports no area.
- Volume footprint. A saved or imported volume whose footprint crosses or touches itself, repeats a corner or collapses to a line in plan has no footprint area, so its cut, fill and net are withheld too. The GeoJSON and Site KML write no polygon for it.
- Saved volume figures. Opening a session checks each volume's stored figures. A volume that fails keeps its outline and reference height, but its cut, fill, net and cross-check are withheld, and its grid authority reads withheld. Draw the volume again to measure it.
- Volume on a reduced cloud. Polygon and lasso volumes leave out noise classes 7 and 18 and Withheld points, and count them. A cloud reduced to one point per small cube (rather than every Nth point) keeps noise and Withheld points in centroids of their own, so the volume leaves those out as well and counts the centroids. The volume records the reduction mode and the resident and declared point counts. A volume saved by an earlier version on such a cloud was measured without either exclusion and says so when restored.
- Points on two scans. When the scans are not in one horizontal frame, as with two UTM zones or a loaded scan and one streamed beside it, a measurement across them reports no number. When only their heights are not in one frame, a height, slope, profile, box, volume or angle reports no number. A distance, a polyline and an area give the horizontal figure and say so; the CSV and GeoJSON exports refuse them. A measurement picked on several scans also reports no number while one of them is not open.
- Geographic coordinate systems. On a scan in degrees, every measurement except a height is marked as not a distance. The PDF report, the chain total and snapshot labels print "not available: horizontal CRS units are not ground distances (geographic degrees, world or ocean-wide Mercator grid or geocentric frame)". CSV cells are empty, GeoJSON values are null, and the profile sheet PDF is disabled. Heights, rises and box heights are still written.
- Geocentric coordinate systems (EPSG:4978 and similar) have no ground plane and no elevation axis. They are refused like a geographic system, and the terrain workflows and change detection refuse to run.
- Web Mercator (EPSG:3857 and its aliases) has a metre unit, but a grid metre is not a ground metre: at 60° N a 100-unit segment is about 50 m on the ground. Measure, the scan report and change detection refuse it. The terrain workflows run at the ground scale for the scan's latitude; the Analyse panel states that scale and the largest error it leaves, and refuses a scan so tall that one scale cannot stand for it.
- World Mercator (EPSG:3395), PDC Mercator (EPSG:3832) and Mercator 41 (EPSG:3994) are refused for the same reason. The terrain workflows refuse them too. The Export panel reprojects World Mercator to a local projected CRS such as UTM; the other two need another tool. On these three and on Web Mercator the space report, feature candidates and ground points spacing are in source units, and heights keep their unit. Mercator grids made for one area, such as EPSG:3000 to 3002, are measured. Any other Mercator grid, the Caspian Sea grid (EPSG:3388) included, is measured only where its scale at the scan is within 1% of true scale, and is refused elsewhere. A GeoTIFF that names its Mercator conversion by code alone is measured as it is.
- Depth vertical references. A scan whose vertical reference points down (a depth code such as NAVD88 depth, or a WKT vertical axis declared DOWN) is refused by the terrain workflows and change detection, which read Z as a height: a depth that shrinks from 10 m to 9 m means the surface rose.
- Unconfirmed scale. A length on a scan whose scale is not confirmed as metres is labelled in source units in the PDF and the findings report, never in metres.

### Axes, units and bearings

A measurement reads heights, grades, profiles, boxes and volumes along the up axis of the layer it was taken on. Survey formats (LAS, LAZ, E57, XYZ, PCD, PTX, PTS) are Z-up, and so is a PLY or OBJ with a coordinate system; the up axis of a PLY or OBJ with no coordinate system is read from its points. When they do not show it clearly, it is Y. To change it, pick Y up or Z up under Coordinate system; a saved session keeps your choice for that file. The Layer Health card's Up axis row shows the axis and what settled it. A glTF or GLB file is Y-up by specification, so with a coordinate system it has no up axis OLV can use: its heights and grades are withheld with the reason, and its CSV and GeoJSON exports are refused. Changing the up axis, or assigning, changing or clearing a coordinate system, re-cuts the profiles and volumes already taken; their points do not move. A session reopened under a different axis re-cuts its profiles and volumes, or withholds them, and the restore message says which.

A nonzero value smaller than 0.0005 keeps three significant digits in the exports. A bearing reads "042° grid" on a projected coordinate system with an EPSG code, and "042° (local axes)" with no coordinate system, a local engineering one, or a Y-up scan; a geographic one shows no bearing. Grid north differs from true north by up to about 3 degrees inside a UTM zone. On a projected coordinate system with an EPSG code, whose projection OLV knows or reads from the WKT, the bearing also gives the bearing from true north and where true north lies at the segment, as in "042° grid · 043° true · true N 1.29° W of grid". When the unit in the file contradicts the EPSG code, or the segment cannot be in the UTM zone, it gives the reason in place of the angle, as in "042° grid · true N unknown: outside the UTM zone". When a file declares no vertical unit, heights, grades and volumes use the horizontal unit, and the Measurements panel says so. On a compound coordinate system the chain total, the PDF grades and the angles use the horizontal and the vertical unit separately.

A locked scan is left out of picking: a click or lasso on its points says so, and the lock button on its row in Data unlocks it.

## Terrain analysis details

The tasks are in the [user guide](USER_GUIDE.md#analyse-the-terrain); the methods are in [terrain-intelligence.md](terrain-intelligence.md), [terrain-flow-pulse.md](terrain-flow-pulse.md) and [terrain-access.md](terrain-access.md).

### The Analyse home

Open the Analyse tab. Its home is a short track:

- Step 1 is Terrain. Before a run its action is Run terrain analysis, the home's bright button, which opens Terrain and starts the run.
- Step 2, Use the surface, holds the analyses that read the ground surface: Flow Pulse and Terrain Access, with Contours above them once a run has made contours. The Contours row opens Contour Studio in one click.
- Observatory and Objects & Space need no terrain and sit under the track. Range frames appears when the scan carries a scanner grid (see [acquisition-grid.md](acquisition-grid.md)).

Every row has its status, a one-line reason and one action. A row missing a prerequisite names it, such as Needs a loaded scan, and offers the fix. Before a terrain run, Flow Pulse and Terrain Access read Runs terrain first; their button (Run Flow Pulse, Run Terrain Access) runs terrain, then opens the lab. A terrain run held at Review (rated Preview or Limited) or Blocked (not usable, or a check that fails) shows an exclamation mark. The labs read that surface, so they are never shown as better than Terrain, and their reason starts with "Terrain run:".

Each lab page shows its stages, one status line, its map and up to three key figures. Open the status line for the full verdict, the terrain caveat and the checklist; the method, the limitations and the reading notes are under Details.

A lab run works in the background with Cancel. A cancelled run keeps the earlier result; a run that is refused or fails removes it from Results and from the 3D view. In a browser that cannot run background work, the run happens on the page in short steps, with Cancel. On a large grid a single step can hold the page for a moment.

### Inspect terrain (preview)

After a terrain run, Inspect terrain on the Terrain page, or in the command palette, lists the groups of cells that most need a check, with the reason for each. While it cannot run, the button names what is missing.

1. Select a group in the list or on the map. Its cells are drawn in the scene at the height of the terrain grid, and Focus moves the view to them.
2. Draw profile adds a profile across the group. Change either end first if you need another line. The panel says how many of its stations have points.
3. Edit the note and press Save as finding. It becomes an ordinary note, saved with the session, that also keeps the figures of the group.

Level 0 means no reason was found, not that the surface is verified. Include sensitivity runs the terrain model three more times, then adds the model's sensitivity to the reasons. Height steps (preview) searches measured cells for sudden height changes with two values you type in; it corrects nothing. A new terrain result takes the cells out of the scene until you inspect again. The rules and limits are in [methods/terrain-inspection.md](methods/terrain-inspection.md).

### Flow Pulse on the page

The Flow Pulse page follows the task from top to bottom:

1. Choose what a selected cell does (Trace downstream path or Set catchment outlet), then click the map, or turn on Pick on the scan and click the 3D scan. A scan click picks the cell its ground was binned into and is refused for the same reasons as a map click. Picking stops while a measure, inspect or annotate tool is taking clicks.
2. Read the result.
3. Check the optional Rainfall control and Terrain conditioning (Raw terrain or Priority-Flood conditioned). Switching the conditioning re-runs the model and clears any traced path or catchment.
4. Export: Drainage sheet (PDF), the page's bright button, then Export package (ZIP), Drainage in 3D and, once a catchment is drawn, Export GIF. The hint under the map names the exports for what is drawn.

Drainage in 3D turns the 3D drainage lines off and on.

The end of a traced path reads sink (a low spot where water stops), flat area (no clear downhill) or outlet (water leaves the survey). When the scan has a single world origin, the path end and the outlet also show the cell centre in the scan's coordinates. An area whose catchment reaches the survey edge reads "at least" with "(reaches survey edge)" after it.

In Set catchment outlet mode a click snaps to the strongest channel within 2 cells; Snap outlet to channel turns this off, and the keyboard is exact. When the snap moved the outlet, a line gives the area at the clicked cell and at the outlet, so a move across a divide shows.

The Rainfall control sets an intensity in mm/h and a runoff coefficient C, with ground-cover presets taken from published ranges. The map then draws the cells whose rational-method peak flow (Q = C·i·A, a steady-state estimate) reaches 1 L/s, and a selected outlet or path end shows its peak flow. With an outlet set, the control also compares three intensities at it: the slider's and two you can type, which start at half and double it. When the horizontal scale is not resolved, the flows are withheld and the status line reads Areas withheld: needs known units. Assign a coordinate system with known units to the scan and run terrain analysis again.

Export GIF saves an animation of the catchment revealed by flow length to the outlet.

### Terrain Access on the page

Apply profile and Find route work in the background with Cancel. A cancelled search keeps the earlier route. Editing the profile, or a search that finds no route or is refused, removes the route. When no route is found, move the start or goal, use Inspect a cell to see what blocks it, or edit the profile. If the scan's units are not known, set the coordinate system in the Inspector, then run terrain again.

### The Terrain page

Choose Terrain and run the analysis. The viewer classifies the ground, builds a bare-earth surface (a DTM), and grades how trustworthy that surface is across the site. After a run the Terrain page leads with the verdict and Make contours, which opens Contour Studio. Below it, Why? holds the processing stages, each product's verdict and the quality checks; Evidence holds the detailed figures and the surface models; Method holds the scan-type override.

Contours are drawn into the scene as their own layer, at the interval the analysis judges this surface can support. On a streamed COPC or EPT scan they are drawn from the nodes loaded when the analysis ran and are not redrawn as more arrive; a note under Contours in 3D says when only the streamed-in part was analysed. Contours has its own page under Terrain, with Contour Studio and the layer controls.

The grade reports gaps. A scan that only measured part of the ground says so, and the filled-in areas are not graded as survey quality.

Under Evidence, the surface models include a relief map. Show ground support on it marks the cells that hold ground returns, the cells filled from their neighbours and the gaps with no estimate, with patterns that read without colour. A click on a cell gives the number of ground returns in it or, when it has none, the distance to the nearest measured cell. On a scan with a terrain run, the Light and Dark profile sheets mark the same support along the line.

### What the analysis was built from

A terrain run reads the points the viewer holds: a display sample on a reduced scan, the resident set on a streaming scan. Beside loaded scans, a LAS or LAZ streamed from disk is not read. The surface, the contours and every export say which. The map sheet prints an "Analysed basis" line such as "2,899,049 of 47,170,656 points (display sample); whole-dataset support not claimed". A run over several shown scans sets the points it read against the total of every scan read, and says "truncated file" when one of them is. Points flagged Withheld are left out and counted, and they do not make a full read count as a sample. When the run left a layer out, the status says why: a hidden or locked layer, which you can show and unlock, or a shown layer not combined with the others, which you can analyse alone by hiding the others.

With a clip box on, a run reads only the loaded points the clip keeps, and the basis line adds "limited to the clip box: k of n loaded points kept". A clip that keeps no point is refused. On a streamed COPC scan with a Keep inside clip, Analyse the clip box from the file, under the Run button, reads every point inside the box from the file instead, as Analyse this area does for a polygon.

Changing the clip or turning it off marks the result out of date. Its exports are refused, Contour Studio closes, and the lab maps, drainage lines, catchments, access maps and routes made from it are hidden and listed in Results as Out of date. Run Flow Pulse, Run Terrain Access, or Focus on the Results entry runs terrain again and opens the lab on the new result; if that run is refused, the earlier lab map is kept. Putting the clip back makes the result current again.

A new terrain result, a class edit on a scan the result read, or a coordinate system change ends the earlier lab runs. Focus on a lab run from a scan that is not active asks you to make that scan active first.

On a sample, a drawn area or a truncated file, the map sheet, the Analyse panel, the terrain report and the export provenance leave out the USGS density reference and say why; see [What the analysis was built from](terrain-intelligence.md#what-the-analysis-was-built-from) in the terrain intelligence notes. The hold-out figures are internal checks on withheld ground returns, not a survey accuracy statement.

The blocked hold-out RMSE comes with a 95% confidence interval when two or more blocks were scored. When no interval could be computed, the Analyse panel and the report show "Confidence interval unavailable" with the reason (only one block was scored, the bootstrap was disabled, or no held-out points were scored) and keep the point RMSE.

### Analyse by boundary

Analyse by boundary, in the command palette, analyses the terrain inside a polygon from a GeoJSON file. It needs an open COPC scan in a WGS 84 UTM zone.

1. Choose the file, or drop it on the dialog. It holds one polygon without holes, in longitude and latitude on WGS 84. To read it again after editing it, choose it again.
2. Check the preview: the outline over the scan's extent, the coordinates it was read in, the grid spacing, the margin, the classes left out, how far it reaches past the scan, and how much would be read. When the nodes to read hold more than the 2,000,000 points one run takes, the dialog says that the run may be refused. Nothing has been read from the scan at this point.
3. Run analysis reads the points inside the boundary from the scan's file at full density. Cancel run, or closing the dialog, stops it and keeps the terrain result before it.

If the scan is closed or replaced, or its coordinate system changes, the dialog clears its preview and figures. Close it and open it again on the open scan.

The summary counts the terrain cells whose centre is inside the boundary, measured, interpolated and without a height, and gives the lowest, highest and mean height of all cells with a height and of the measured cells alone. When part of the scan cannot be read the summary is marked partial and lists what is missing. The terrain itself, with its assessment, is on the Analyse panel and exports from there.

The boundary cannot be edited, is not added to the measurements and is not saved in the session. The last complete summary is held while its scan and terrain are open. A [report series](#report-series) can print it, and a [review package](#review-packages) can carry its figures. It is not saved in the session either. The rules are in [methods/boundary-summary.md](methods/boundary-summary.md).

### Repeat analysis

Repeat analysis, in the Process Studio on the Terrain page and in the command palette, builds the terrain of an area receipt again and compares it with the receipt. It needs the COPC file the receipt was made from, open with no other scan beside it. The receipt is the `-area-receipt.json` file inside the DEM package of an analysed area.

1. Choose a recipe, the receipt and, when the recipe compares checkpoints, the checkpoint file, a CSV table. Survey points in a LandXML file are compared with Compare with checkpoints. Save an example recipe writes one to edit. The dialog lists what was read from each file and what a run would read; nothing is read from the scan at this point.
2. Run repeat reads the area again and lists each check with the receipt's value and the repeated one. A check that differs stops the run, and the terrain is discarded.
3. Use this terrain puts the repeated terrain on the Analyse panel. Until then the panel stays as it is. Preview a review package is available after that.

A match shows the result repeats. It is not an accuracy statement. The steps, checks and files are described in [methods/repeat-analysis.md](methods/repeat-analysis.md).

### Open reference terrain

Open reference terrain, in the command palette, subtracts an elevation raster from the terrain result on screen. Run the terrain analysis first.

1. Choose a one-band GeoTIFF, or an Esri ASCII Grid together with its `.prj` file, or drop them on the dialog. The dialog lists what the file states: its grid, coordinate system, height reference, height unit and NoData value.
2. State what the heights of the file show. If the file does not say how it marks a cell with no height, state that too. The dialog lists what still blocks the comparison, such as another vertical datum or cell edges that do not meet, and says so when the terrain was built from a sample or a part of the scan.
3. Compare reads the heights and gives the difference in metres, terrain minus file, with the number of cells compared and left out. Cancel reading stops it.
4. Save difference (ZIP) writes the figures as JSON and the difference of each cell as a GeoTIFF, with the names and SHA-256 of both files.

Nothing is resampled or converted to another coordinate system, so the raster needs the cell size and cell edges of the terrain. The analysis takes that cell size from the extent of the points, and it cannot be chosen. For a raster on other cells the dialog gives the cell size and edges to resample it to in GIS software. The DTM of a DEM package from the same scan and settings has them. A scan that names a geoid model, such as NAVD88 with Geoid12B, is compared only with a file that names the same one. The DTM and DSM of a DEM package name it. For an `.asc` file, the `.prj` can carry it in the name of its vertical system. The figures are not saved in the session. The rules are in [methods/reference-terrain.md](methods/reference-terrain.md).

### Terrain products

- DEM (ZIP): the bare-earth surface, the top surface and the canopy-height model, as ASCII Grid and GeoTIFF with a README recording the settings that produced them. The top surface and canopy height keep returns classed as noise (7, 18), and the README counts them. Leave out classified noise (7, 18), off by default, writes both without those returns, in a ZIP named `-dem-noise-excluded.zip` with the counts in `surface-policy.json`; when any point read has no class, or every class is 0 or 1, it cannot be ticked and says why
- Contour vectors: GeoJSON in the scan's own coordinates, GeoJSON in WGS 84, DXF, or SVG
- Contour map sheet (PDF): a printable map sheet, where you also pick the contour interval from the ones this surface supports
- Terrain report (PDF): the assessment, coverage, hold-out checks and warnings in one sheet
- Drainage sheet (PDF), in Flow Pulse: a dialog picks the sections (drainage map, hydrology summary, catchment study, traced path and catchment, depression table), the language, the number style and the orientation (see [Sheet options](#sheet-options)). The catchment study draws the main channel's ground beside the filled drainage surface as heights above the outlet, and gives each hollow's storage to spill in m³. The method record lists only the methods the run used. Every page is marked PREVIEW.
- Flow Pulse and Terrain Access packages (ZIP): rasters, report and README. When the scan has an EPSG code but no WKT, each placed raster gets a `.prj` with the source coordinate system, if OLV stores the definition of the code. When the unit in the file contradicts the code, no `.prj` is made from the code and the README says why; a WKT in the file is still written as the `.prj`. The DEM package follows the same rule. The Flow Pulse depression CSV gives each depression's storage to spill (m³), and with a catchment the package adds the main channel station by station: distance, ground and filled heights, conditioning rise and support.

The DTM and DSM GeoTIFFs carry a vertical coordinate system only when the height unit is known and EPSG has a code for that reference in that unit (NAVD88 is EPSG:6360 in US survey feet, 8228 in international feet and 5703 in metres). Otherwise they carry none, keep the height unit as the band unit, and the README says why. When the unit in the file contradicts the scan's EPSG code, the GeoTIFFs of the DEM and contour packages carry no horizontal code, and the README names both units. When the scan names a geoid model, a written vertical system has it after the EPSG name, as in `NAVD88 height - Geoid12B`, in the GeoTIFFs and their `.prj` files. A raster without a placed origin has no coordinate system, and the README says the frame is local. Every raster declares one NoData value, -9999 unless a height equals it, and the README states the value used.

Once a run exists, the Export tab's Products list also offers DEM package (ZIP), Contour map sheet (PDF) and Contour map (PNG). The Drainage sheet and the lab packages are made in Flow Pulse and Terrain Access, the Space report, Object report and Floor plan preview in Objects & Space, and the profile sheet from a profile in Measure.

To make a map sheet:

1. Press the map sheet button. The dialog shows the page as it will be saved beside the settings (on a phone, under the Preview tab).
2. Zoom in to check the legend, the contour labels, a long title or a logo, and page through the sheets. A field the sheet had to shorten is listed above the page as it prints. Orientation, contour style, the file name and the include boxes are under More options.
3. Read the line beside Export. It says what limits the sheet, such as a scan analysed from a sample, no vertical datum or units that are not verified.
4. Press Export. If the sheet is refused, the reason is shown in place of the page. If the page cannot be drawn in this browser, Export still saves the sheet, and the line beside Export says so.

The dialog remembers the paper and orientation on this device, starting on Letter where Letter is the office paper and on A4 elsewhere; Remember on this device keeps Prepared by. The profile's Export PDF dialog works the same way. Classic is always A3 landscape. A button that cannot run is disabled and shows the reason on hover.

### Sheet options

Language. The Light and Dark sheets, the terrain report, the drainage sheet, the Contour Studio PDF, the space and object reports, the report series, the floor plan preview and the Studio image card can be written in English, Spanish (Mexico), Portuguese (Brazil), French or German. Choose it in the export's dialog or on the Export tab. It changes exports only, not the app. Numbers sets how figures are written, 1,234.5 or 1 234,5; a language sets its usual style, and you can change it. Machine-readable files (CSV, JSON, GeoJSON, KML coordinates) always use a point. The Classic sheets and the other reports are in English, and ASPRS class names in a class-filter note stay in English.

Style. The sheet style is Light (the default), Dark or Classic. Set it in the map sheet dialog or under Sheet style on the Export tab; every sheet, report and image card follows it. It is remembered on this device. A session file also records the style and uses it when opened, without changing the remembered one. On Light and Dark sheets the map shows shaded relief cut to the scan footprint and, on a projected CRS, a true-north arrow. The arrow shows grid north, with the reason, when the unit in the file contradicts the EPSG code or the map centre cannot be in the UTM zone. With Include measurements on, the scan's measurements are lettered on the map and listed with their support grade. Sheet one is the map at a round scale (the fit-to-frame ratio rounded up to two significant figures, such as 1:5,600), with the title, the preview notice, the legend and the scale. The data table, the lists, the accuracy figures and the notes are on sheet two. For a large print on the Light style, set Background to White to leave the page unfilled, or to White, lines only to leave off the shaded relief and the tint as well.

Orientation. Auto turns the page the way that draws the larger map, unless you pick Portrait or Landscape. On the drainage sheet, Landscape sets the site map beside the reading guide and gives each catchment map a page of its own. The choice is kept for the session.

Limits. If the Figtree font cannot load, sheets use Helvetica. The profile plan strip needs a terrain run on the same scan. Classic sheets draw no measurements, and the Classic profile sheet is A3 landscape only. The map sheet lists only measurements on the scan that was active when the run started. When that scan was hidden or locked, it also lists those on the scans the run read. The White and White, lines only backgrounds exist for the Light map sheet and Light profile set only. On a Light or Dark profile set the line is drawn at a standard scale and can stop short of the frame. The terrain report, Contour Studio PDF, space and object reports, floor plan and saved findings report have one fixed orientation. The view flashes black and white while an image exports.

### Space and object scans

The panel and its report follow the active scan. On Auto, a scan made active that reads as another kind is routed as it reads, unless the first scan opened the terrain Analyse page; then pick its kind under "Treat scan as". A kind you chose there is kept.

An interior with more than one level shows no ceiling height or enclosed volume. Levels are counted from the heights where points gather, so a mezzanine, stair landings, a dropped ceiling, hanging lights or high racks can count as one. Floors less than 2.2 m apart, as in a split-level house, count as a single level, and the height shown then spans both. Ground scanned outside or under the building is one such surface: when it lies less than 2.2 m below the ground floor, Level 1 starts at that ground and the panel says that a second surface is close above. Put a clip box around the part above the ground, and the levels are measured again inside it. To measure one level, click its button under Storeys / levels. The clip box closes on that level, cut in the slab between the ceiling below and the floor above, and the figures, the space report and the floor plan follow it. The exported files carry the level in their names, and `-clip` when a clip box set by hand was on. All levels puts back the clip you had before.

A floor plan is cut at one height, so it needs one level. With All levels the Floor plan preview button is off, and the space report says why it has no plan. Without level buttons, clip the scan to one storey.

An interior with a second floor-like surface but no clear ceiling, such as one under a pitched roof, reads Not determined under Storeys / levels, with the height of that surface. It has no level buttons. Its floor plan is drawn for the lowest level, and the sheet and the report say that the scan may hold another level above it. Put a clip box around one level to measure it.

The floor plan sheet and the report say when they were made under a clip box, from a truncated file, from a partly loaded stream or from several scans.

On stairs, split levels and sloping or tilted interiors the cut can pass through a floor or ceiling. Check the box, and move its faces on the Clip page if needed. Moving the box by hand removes the level buttons until the clip is off.

When the unit is known and one level has a broad flat floor and ceiling, parallel within 25 mm across the room, the ceiling height comes from planes fitted to both. The panel then adds the perpendicular spacing, the tilt from the scan up axis and the share of the plan that supports the fit. Otherwise the height comes from the two heights where most points gather, which reads low in a tilted scan.

The floor plan on the space report and the Floor plan preview sheet carry "Extent of traced walls: W x D": the extent of the walls on the plan, along the plan's own X and Y axes, not the scan's size. A wall scanned from one side counts to its scanned face. The report's L and W follow the footprint's own orientation, so the two pairs differ when the footprint is turned against the plan axes or walls are traced over part of the scan.

A building with straight walls is drawn from lines fitted to its wall faces, in a band just under the lowest ceiling, and turned so its main walls run square to the page. The sheet states the turn and names the scan axis its arrow follows. Straight walls of 1 m or more at other angles are drawn too, but openings are not looked for in them. A wall up to about 5° out of square is drawn in small steps, and its room can stay open and without an area. Curved walls and tall furniture are left out, and the sheet gives their share of the points at that height. Room sizes are measured between the scanned faces. A room can share a wall with another room, a closet, or an open space whose floor was scanned. When only one side of that wall was scanned, its face does not show which space it belongs to. The room's area and the total then carry `~` as estimates, and the room gets no width and depth. A room whose own face was scanned keeps its size. A space less than 0.7 m deep behind a wall cannot be told from a thick wall and does not mark the room. The sheet also gives the share of the scanned floor that the listed rooms hold, and the area of closed spaces whose floor was not scanned. Openings come from the same faces: a gap down to the floor is a doorway, a passage or full-height glazing, and a gap over a sill is a window. A closed door, flush with its wall or set back up to 45 cm in it, or an opening behind a cabinet or a curtain, reads as wall. A tall wardrobe or a shower screen can be drawn as a wall. Set Walls to As-is, or turn Adaptive height off, to get the traced plan. The traced plan gives the width of its lines and its cell size, and does not measure the thickness of a wall.

## Annotating

Annotations mark points of interest for review.

1. Click Annotate in the tool dock, then click a point on the scan. A numbered marker drops on it and a card opens. Until you type or pick something, a click elsewhere moves it.
2. Give the annotation a title and a category (note, info, warning or issue). A note saved without a title is named after its category and number, for example "Issue 4". A free-text note is optional.
3. Keep "Save current camera view" ticked to store the viewpoint you placed it from.
4. Press Save. Cancel discards the draft, so an abandoned card never leaves a stray marker.

To move a saved pin, open its Edit card with Annotate on, press Move pin, then click the new spot. The position, its survey coordinate and its layer are read again; the title and note stay, and Undo puts it back. The saved camera view stays on the same scan; a pin moved to another scan saves the view at that click in its place. While Annotate is on, the view stays still so a click places a note. Hold Space to move the camera, or press Move view on the pill near the bottom of the view (the way on a touch screen), and press it again to place notes. A note, or a new place for a pin, picked on a scan that was closed or replaced since is not saved.

Picking a severity tracks the annotation as an issue, with its status and an optional Observed date. Leave the date empty if you do not know the day; the viewer never fills it in. In the issue list, issues of one severity are ordered oldest first by that date, or by creation time if they have none.

A pin keeps the survey coordinate of the point it was placed on, from a loaded or a streamed scan. The report names the coordinate system the scan has when the report is made. When the scan gives none, the card says "Position kept in viewer coordinates only." and the report lists the pin in the viewer's own frame. When the scan has measurements, the editor offers a "Linked measurement" selector, and a linked annotation shows the measurement's name in the panel.

The Annotations panel lists every marker with its category badge, title and last edit. Sort it by created time, recent edit, category or title, and filter it with the search box. Each row jumps the camera to its annotation, restoring the saved viewpoint, and offers Edit and delete; Clear all asks first. Hovering a row highlights its marker. In the scene, click a marker to select it, and double-click it, or press and hold it on a touch screen, to edit it.

## Inspecting a point

Click Inspect in the tool dock, then click a point on the scan. A marker drops on the nearest point and a card shows its real-world coordinates, distance from the camera, intensity, classification, RGB colour, source layer and index. Attributes the file does not carry read "Not available". A LAS or LAZ point also shows the return number and count, the point source ID and the GPS time when the file records them, and a cloud with normals shows the surface normal.

When a LAS, LAZ or COPC file declares Extra Bytes, such as amplitude or height above ground, the card reads the stored record of the picked point from the file and lists its single-value fields. A value the file marks as no-data reads "no data". The unit reads "Unit not stated" unless the field has a description, which is shown as the producer's text. Fields that hold two or three values, and undocumented bytes, are counted but not listed. The card shows a reason and no values when the file is not held, when the point is an average of several records, when the record's coordinates differ from the point's, or when a server refuses the read. A large LAS or LAZ streamed from disk has no such section. Copy includes the fields and the counts of those not listed. When the header records of a COPC file that describe its extra fields could not be read, the card and the copied text say so, and it is not known whether the file flags the intensity, colour or GPS time shown as not measured.

For a georeferenced LAS or LAZ survey the coordinates are the absolute survey position. The card's title names the layer ("Point · survey.laz"). The height is shown once, with a datum-aware label such as "Height (datum unknown)". For a UTM source the derived UTM group is left out in the same zone, and named "derived" in another. The render-local coordinates, the frame the Clip page's bounds use, sit in a closed section. With several scans open, the card and its copied text use the coordinate system and unit of the scan the point is on.

Copy, or Ctrl+C (⌘C on a Mac) with no text selected, puts the point's data on the clipboard as text with the CRS, the axis names and units, and the height label. Clicking another point replaces the selection, and a click that misses the cloud keeps it. Hold Space to orbit without leaving Inspect, or use Move view on a touch screen. Esc, Done, or clicking Inspect again exits.

The live probe (desktop) reads points as you hover: turn on Probe in the tool dock, or press E, and a small readout follows the cursor with the axis names, units and height of the scan under it. Navigation stays live, and a pill says the probe is on. Click a point without dragging to pin it in Inspect. Probe is not offered on touch devices.

Measure, Inspect, Annotate and Probe are mutually exclusive; turning one on turns the others off.

## Clip box

The Clip box shows only what is inside a box (Keep inside), or hides what is inside it for a cut-away (Keep outside). The box is drawn in the scene while the clip is on or the Clip page is open.

1. Press Draw clipping box and pick two opposite corners on the scan. A result card opens for the box; nothing is clipped yet.
2. Press Isolate this box on the card. The clip turns on and keeps that footprint at the scan's full height.
3. To move a face, drag the round handle at its centre. Esc during the drag puts the face back, and Undo resize on the Clip page takes the whole drag back. A face seen end-on, or one whose centre is outside the view, has no handle until you turn or move the view.
4. To type the bounds, open Advanced. The six extents (minimum and maximum on X, Y and Z) are in local scene coordinates, and a value applies on Enter or when you leave the field. The arrow keys step a bound by 0.1 of a linear unit (0.000001° on an axis in degrees), ten times that with Shift; on a touch screen use the − and + buttons. When the scene is offset from the CRS origin, a line names that origin, so you can add it to a bound to read the world coordinate. When the open scans are not in one frame, both the line and the unit are those of the active loaded scan. A blank field or a minimum above its maximum is ignored; Esc puts the fields back.

When another scan is opened beside the open ones, a box you set stays as it is, also when it is turned off. A box that was only fitted, with the clip off, is fitted again to every visible scan. Fit to scan resets the box to every visible scan. Focus clipped region moves the view to the part a Keep inside clip keeps. The panel counts the points the box keeps in every visible scan; on a display sample it counts the points shown and estimates what a full-resolution export keeps.

A Box measurement can become the clip region: press Clip on its row in the Measurements panel, or Isolate this box on its result card. The corners are copied into a Keep inside clip; after that the box and the clip are separate. A box from another scan, or one that is flat on any axis, is refused with the reason.

The clip leaves the scan unchanged, but it limits what analysis and exports read. Terrain analysis reads only the loaded points the clip keeps (see [Analyse the terrain](USER_GUIDE.md#analyse-the-terrain)). The converter's Export button and the quick format buttons write the clipped points; the quick buttons add `-clip` to the file name and state the kept count in the header. They also leave out the points the class, elevation and intensity filters hide, add `-filtered`, and state the filters, for example "Filtered: 1 of 4 points: intensity filter 100 to 101". A clip that keeps no points, a hidden scan, or filters that hide every point is refused with a message.

### Open an editable copy

Classes cannot be edited on a streamed scan. For a COPC scan open on its own with a Keep inside clip on, Open editable copy reads every point inside the box from the file, writes them as LAS 1.4 and opens that file as a loaded scan. The button is on the Classes page and under Convert at full resolution on the Export tab.

A question first states the expected number of points, the memory the copy needs and the limits of the device. The copy has to load in full: a box with more points than the point budget of the device or the memory limit is refused, with the reason. The scan needs a coordinate system, because LAS 1.4 stores one.

The copy is named after the scan, for example `survey-clip.las`, and replaces the streamed scan once it has loaded. Until then the streamed scan and its work stay, and a cancel or a failed read changes nothing. Measurements, annotations and saved views belong to the streamed scan and do not move to the copy; a question lists them before they are discarded.

The copy exists only in memory until it is saved. Save copy, in the notice and on the Classes page, downloads it as it was opened. Class edits are written by an export of the scan. Once an export from the Export tab holds all the points of the copy, the notice says so, and closing the scan does not warn that they are only in memory. A session saved before Save copy records the scan the copy was made from, with its content fingerprint, and the bounds of the clip box. The same bounds, typed into the Advanced fields of the Clip box page, make the same copy again, so the session finds it. A session records this for every unsaved copy that is open, active or not. Import the session, open the scan the copy was made from and make the copy again: the session waits while that scan is open and is applied to the copy. That scan is known by its fingerprint, or by its file name when the session has none. Work of the session that you edited before that scan opens is not kept, and a question counts it first. In a review package, the create dialog warns the author of an unsaved copy. When the copy is left out, the recipient reads what it was made from and with which bounds.

## Classification

If a scan carries no classification at all, Auto-classify scan estimates ground, vegetation and building classes from the shape of the scan and shows them on the Classes page of the Data tab. If the scan already carries classes from the file, Auto-classify leaves them alone and says so. Use Fill unclassified points instead, which classifies only the unclassified points and keeps every class the file shipped with.

Both actions need points in memory, so neither runs on a streaming scan.

The Classes page has two sections, Auto-classify and Fix by hand. On a scan with its own classes and some unclassified points the button becomes Fill unclassified points; when every point already has a class from the file, the reason shows before you press anything. The command palette (search for classify, trees, roofs, bare earth or dtm) and the Data tab open the same page.

A line under the button names the step and its progress, and Cancel stops the run without changing anything. On a desktop a run takes about a fifth of a second per million points, longer on a phone. Switching to another scan, or correcting the coordinate system, stops the run and nothing is applied. When the background worker cannot run, the page classifies scans up to 1,000,000 points itself; a larger scan is refused, and reloading the page brings the worker back.

A finished run leaves a result card: each derived class with its point count and share, a line saying the classes are derived, not the producer's and not survey-grade, and the ground support figure. Details lists every caveat the run raised, the cues it used, such as the RGB vegetation index, and what Auto-classify does not find. The caption at the top of the Classes page keeps the derived line, the support figure and the caveats; after a session restore it says the run's caveats were not kept.

The scene keeps its colours after a run. Choose Class under Colour by, or press Show class colours on the card, to see the derived classes.

The ground support figure is between 0 and 1. It is higher when more of the ground under the points was measured rather than filled in, when the points are denser, and when the grid is finer. It describes the ground surface, not the vegetation or building classes, and it is a heuristic score, not accuracy or a probability.

A scan in degrees, such as one in WGS 84, is refused: reproject it to a projected coordinate system first. A scan with no coordinate system, or with an unknown unit, still runs, and the result says the metre thresholds were applied in the file's own units.

Fill unclassified points builds its ground surface without the file's noise classes 7 and 18 and without Withheld points. A point in any class other than 0 or 1 keeps it, and an unclassified Withheld point is given a class like any other. After a fill, Auto-classify scan treats the scan as classified by the file and does not replace those classes; press Clear classes first.

You can solo a single class, hide several, and switch to a colourblind-safe palette. Press Solo again on the class shown alone to show every class. The count beside each class is the number of loaded points; on a display sample the counts, solo and hide act on the sample. Hiding is a display filter: the converter's Export button still writes every class. The quick PLY, OBJ, XYZ and CSV buttons write only the classes shown and state the filter.

Once a run has drawn an overlay in the 3D view, a Created layers list on the Data tab has one checkbox each for Contours, Drainage lines (Flow Pulse) and Access map (Terrain Access); clear a box to hide that overlay. There is one contour layer: running terrain on another scan replaces the earlier contours. While the terrain result is out of date or another scan is active, the contour lines are hidden and the Contours box says why. A class edit on the analysed scan removes the contour layer; run terrain again to draw it.

Two kinds of point are treated apart. A point with the LAS Withheld flag is shown and exported with its flag intact, but terrain analysis, profiles, the volume tools and the Scan Report's extent, density and spacing leave it out and say how many. Points in the noise classes 7 and 18 are left out of the volume tools and the elevation comparison, which state how many, and a Height that includes them says "(includes noise classes 7 and 18)". Overlap-flagged points are never left out. The Scan Report's Density and Spacing are worked out over the bounding box of the points and say "(bounding-box estimate)", so a diagonal strip or coverage with gaps reads sparser than it is.

To correct classes by hand, open Fix by hand and pick a class under Change to. Then press Draw to reclassify and draw around the points to change. On a scan with no classes, run Auto-classify scan first. The list holds the classes the scan's LAS point format defines; a PLY, XYZ or E57 scan is offered the classes every LAS format shares. "Only change points that are" limits the edit to one class, so the ground and trees inside the shape keep theirs. Keep drawing (on by default on touch devices) lets you draw several shapes in a row. Esc or Cancel on the tool pill stops. Undo and Redo say how many points moved, and your source file is never modified.

To replace the file's classes, press Clear classes at the end of Fix by hand. Every point becomes class 1 (Unclassified) in the viewer; the file on disk keeps its classes. A note offers Undo and Restore earlier classes. Auto-classify scan then runs on the cleared scan.

Restore earlier classes puts back the classes the scan held before its first clear or auto-classify since you opened it. Hand edits you made before that point come back with them.

Auto-classify finds ground, vegetation and buildings. Buildings come from a height and roughness heuristic. It does not find wires, poles, water, bridges or noise.

Clearing leaves the classification flags alone, so a Withheld point stays Withheld. The Export panel warns before you write cleared or derived classes. The quick XYZ header, the quick CSV's `classification_origin` column and the PDF report record the class state. LAS files and the converter's XYZ and ASC files say in their provenance text that the classes were cleared or derived by the viewer. For derived classes they name the classifier and its version, and, after Fill unclassified, say the producer classes were kept. Most GIS tools do not show that text, so tell anyone you send the file to. A PNG figure of one scan, exported in classification colour, says in its `olv:classification` text chunk when the classes were derived by the viewer, cleared or edited in the app, or of unknown origin. For a streamed scan it states what the file records. Other PNG images carry no such note.

An older OLV LAS whose class changes cannot be traced to a clear, a derive or a hand edit opens with its classes marked origin unknown, and every later LAS, XYZ and CSV states it again. Fill unclassified is not offered for such a scan; Auto-classify scan is.

Restore earlier classes reads a copy of the codes the first clear or auto-classify replaced, kept until the scan closes. Undo keeps up to 50 steps and 128 MB per scan and drops the oldest step first.

## Saved views

In the Saved views section of the right rail, click Save current view (or press `V`) to store a named view: the camera plus the clip box, colour mode, class and elevation or intensity filters, and render settings. Rename a view in place, press Go to return to it, or press `×` to delete it. When the scan of a view is not open and the open scans have other origins, Go changes nothing, and a message names the file to open. Saved views are kept in the session file, so a reader with the same scan can open them. Each layer gets its own colour mode back, matched by its source file. A layer that is not open, or that two open scans match when nothing shows that they are one file, is named in a message. When its file is open more than once, the colour mode goes to the copy it was saved from, else to the active copy, else to the one opened first. For a view from a session file it goes to the copy matched when that file was opened. A layer the view was not made with stays as it is. A view saved with no hidden classes, no elevation or intensity window, or no clip clears those when you return to it. A perspective or orthographic view comes back with the lens it was saved with. A clip box that is off is not part of a view: its bounds stay in the Clip box page. Views from files that do not record this leave them as they are, and put their one colour mode on every layer. A view does not store which layers are shown or soloed. Views saved by older versions carry only a camera. On a streamed COPC or EPT scan, a restored view applies the same settings to the detail loaded at that moment, so the points can differ. A streamed scan that opens in place of all open scans removes their saved views.

## Keyboard shortcuts

Press `?` for the searchable shortcut sheet. The Help button in the tool dock opens the Help overlay: its Keyboard topic lists the same keys, its Scientific states topic explains the words the app uses for how far a result can be trusted, and its Sheets and reports topic says which files the app makes and where. Shortcuts are suppressed while you type in a field.

## Exporting

Save a snapshot, in the tool dock, saves the current view as a PNG with the placed measurements and annotations drawn in, so it works as inspection evidence. The image, point-cloud, report and product exports are in the [user guide](USER_GUIDE.md#export). Format details, the LAS 1.2 limits and the longitude and latitude rules are in [supported-formats.md](supported-formats.md#export-targets).

The image exports are Height map, Intensity, Class map, Normal map and View capture. A view capture of a georeferenced scan is a top-down image with world file and projection sidecars, transparent where no point is drawn, so it overlays other layers in a GIS. The projection comes from the scan's WKT, or from the stored definition of its EPSG code when it has no WKT. When neither can place the image, or when it shows scans with different origins or coordinate systems, the file is the view on screen, named `-view-capture`, and a message gives the reason. With a loaded scan beside a streamed one, the figures on the card are those of the streamed scan, and Also shown names the loaded one; hide the loaded scan in Data to leave it out.

For a PDF report, pick a template and press Scan report (PDF). Survey Summary is a compact handover, Technical Report adds the full provenance, annotations and visuals, and Scan QA is a data-quality summary (on a streamed scan its Scan quality section reads the attributes the source declares and states the loaded point count). It prints on Letter, A4 or A3, in portrait (the default) or landscape; the paper opens on Letter in Letter regions such as the United States, Canada and Mexico and on A4 elsewhere, as the map sheet does. It follows the Measurements panel's metric or imperial setting. Height follows the vertical unit and says when that unit is not declared or is invalid; Width and Depth follow the horizontal unit, and the Units row names both when they differ. The Exported stamp prints UTC.

Imperial figures use the international foot (1 ft = 0.3048 m), which differs from the US survey foot by 2 parts per million. On a scan whose heights are in US survey feet, Height measurements, the volume Base level and every profile figure, station and export read in US survey feet, labelled `US ft`, to match the file's heights. When the horizontal unit is US survey feet too, distances, areas and volumes read in them as well (`US ft`, `US ft²`, `US ft³`, `US yd³`, `US survey acre`), and distances stay in US ft at every size. The profile outputs name the foot they use.

### Report series

Report series (PDF), on the Export tab and in the command palette, writes one PDF with a page for each saved finding of the active scan and for the last zone summary.

1. Tick the items and put them in order with the arrows. One PDF holds up to 50. An item that cannot have a page is off and says why.
2. Choose what each finding's page shows: a map in plan to scale, the view recorded when the finding was placed, or a saved view.
3. Set the title, the paper, the orientation, the style, the language and the scale. Notes are included. Coordinates, dates and the method page are off until you tick them. Dates are UTC days, except the day of an observation, which is the day in the note's Observed field.
4. Page through the preview. The line under it gives the number of pages and the memory they take to make. Any change makes the pages again.
5. Press Export PDF. The file is the one shown. Stop, or closing the dialog, ends the work and makes no file.

Scale. A map takes the smallest round scale that shows its whole item with a margin. One scale for every map uses the one the largest item needs. With a set scale, a map that does not fit is printed at the scale it needs, and its page and the dialog name it. No map is cropped to keep a scale. A page with a picture is marked as not to scale.

Groups of cells. The page of a finding saved from a group in Inspect terrain prints the figures of the group. Its map shows the whole group and draws its bounds. When the terrain in use has another grid, the bounds are not drawn and the page says so.

Pages. The page of each item names the scan, the coordinate system, the height reference, the units, the grid, the method and how many points were read. A map page has the evidence notice of the map sheet. A page with a picture says that it has no scale and that no accuracy figure applies to it. A height unit that the scan does not state is marked as unverified. A long title or note continues in an annex at the end, which gives the title and page number of the item only. A finding or measurement reapplied from another file carries that file's name and the first 12 characters of its SHA-256, when they were recorded, also when notes are left out. A position in degrees has seven decimals. A character the PDF font does not have, such as Cyrillic or Chinese, is printed as "?"; the page and the dialog say so.

Limits. A map in plan needs a terrain result of the active scan, and is withheld for the reasons that withhold the map sheet. A picture shows the points loaded, with the colours, filters, clip box and layers on screen, and says so. A saved view gives its camera only. Two saved views with one name are listed as 1 of 2 and 2 of 2, and the page uses the one chosen. Attached files are not printed. Only the last zone summary can be printed, and the Classic style is not offered. A series that needs more than 512 MiB, or an eighth of the device's memory when that is less, is refused before a page is drawn. The scan, the camera, the clip box and the findings are left as they are.

### Information loss before a conversion

The batch converter and the Export tab show an Information loss (preview) list for the LAS, XYZ and ASC outputs. It covers the converter's formats, not the quick PLY, OBJ, XYZ and CSV buttons.

Each line says what happens to a field (dropped, clipped, rounded, reinterpreted or translated), how many points it touches, whether one of the "Allow" boxes is needed, and which output keeps the value. Lines that can be undone from the written file are marked so. For XYZ and ASC the list names every column the format leaves out. Counts are per field, so one point can be counted in several of them. A coordinate system is listed when the output does not state its code, WKT, name, horizontal unit, vertical CRS, vertical datum or geoid model as the source does. The LAS 1.2 output records EPSG codes only. A name that is another spelling, or a part, of the name of its EPSG code is not listed.

- Before a file is read, the batch converter lists what the header of a LAS or LAZ file settles. A file of another format is listed once it is read. The Export tab lists what the loaded scan shows. Where a loss depends on the values, such as a class above 31 or a sixth return, it is named as not settled, never as zero. The list names every loss the points can have.
- Check files for losses (Check this export for losses in the Export tab) reads the points and lists the exact counts. It writes nothing. In the Export tab, the "Allow" box of each loss a check finds appears among the options.
- Stop on information loss withholds a file when a change cannot be undone or could not be settled, whatever the "Allow" boxes say. It is off by default. A refusal that applies without it still applies.
- A conversion that would lose more than the list showed, or whose source file changed after the check, writes no file and shows the new list. In a batch, that file is marked Withheld; the files before and after it are written.
- The "Allow" ticks clear when the queue, the scan, its classes, its source coordinate system, the output settings, Stop on information loss, the clip or the list of losses changes. A check ends on the same changes, and when a streamed scan has loaded more points. A tick given to a streamed scan before a check stays while points load, because its list gives no counts.
- Save conversion-losses.json adds a JSON list beside the output with the source name and SHA-256, the settings, every change with its count, the boxes that were ticked and the outcome of each file. It is off by default. It holds all entries when the text record inside a LAS file is too small for them, and says how many that record left out.

The list does not look at header records other than the coordinate system, class descriptions and extra bytes, nor at rounding made when the source was read into 32-bit positions. The metres that the E57 and glTF specifications give are not counted when an output leaves the unit out.

### How to reproduce a result

Every export that carries provenance records the fields below. To get the same numbers again, open the same input file in the same app version and repeat the run with the recorded settings.

- App version and build. `OLV version` in a package README, `version` and `commit` in the GeoJSON `provenance` member, the `olv:build` chunk of a PNG, or the `build` field of `processing-manifest.json`. A different commit, or `+dirty`, may give different numbers.
- Input file. `Source` or `source` names the file by its base name only. `Source SHA-256` (`sourceSha256` in JSON, `olv:source-sha256` in a PNG) is the SHA-256 of the original file bytes: check your copy with `shasum -a 256`. A streamed scan records `not available for streamed sources`, because only part of the file is ever read. A terrain analysis over several layers records no single digest and says how many sources it combined. While the SHA-256 of a large file is computed, Save session, Site KML, measurement files and reports, and Save view show "Checking the source file" with a Cancel. Cancel writes the file without the SHA-256, and the file says so.
- Analysis input. `Input SHA-256` or `Analysis input SHA-256` (`analysisInputSha256`) is the SHA-256 of the sample the analysis read: up to 300,000 points taken at a stride, in the viewer's scene frame, after Withheld exclusion and clipping and before class exclusion. Compare it between two runs of this app; it cannot be recomputed from the file alone.
- Interpretation level. How the file's bytes were read. `verified`, `compatible` or `probable` come from the format probe; `not probed` means the file opened on its signature; `not recorded` means the format was not checked. JSON records and the PNG chunks keep the codes `VERIFIED`, `not-probed` and so on. Open the file the same way before you compare.
- Data basis. `full` means every point was read; `sampled` means a display sample; `resident-only` means the streaming set in memory at the time. A sampled or resident-only result can move once more of the file is read, so load the file with the same point budget and streaming state before you compare.
- Coordinate system. `Horizontal CRS`, `Vertical datum` or `crs`. Where it is recorded, `crsOrigin` in JSON or the `CRS origin` line in text says where the CRS came from, for example "from the georeference record in the file (LAS VLR)" or "from the CRS set in the app". When the unit in the file contradicts the EPSG code, the line and `crsOrigin.unitConflict` name both units. Open the file so the CRS resolves from the same place, or set the same override.
- Methods and settings. The ordered `ops` in `processing-manifest.json` name each method as `id@version` with its parameters. Flow Pulse and Terrain Access packages also ship `*.olv-field-sim.json`: re-running it on the same surface gives the same `fieldDigest`. For a terrain product, use the cell size and contour interval printed in the README.
- Time. `Generated` or `generatedAt` dates the export. It is not an input.

A point re-save (LAS, XYZ, ASC) carries the source digest and CRS origin only: LAS in its Text Area Description record, XYZ and ASC as `#` lines. A world file does not carry this record. A point CSV or a measurement CSV carries it in the `.provenance.txt` file saved beside it, not in the CSV; export the GeoJSON when you need the record to travel inside the file with the numbers.

<!-- #region session-reference -->
<!-- The region markers on this page let the docs site's "Embed & session
     reference" include these sections verbatim; this file stays the single
     canonical copy. Keep the markers around their sections when editing. -->
## Session files

Session round-trip (`.olvsession`). Save session writes the working state to a `.olvsession` JSON file: the camera, render settings and colour mode, the clip box (also one you set and turned off, which comes back turned off), the annotations, measurements and named views, and the scan metadata. It holds no points. Open session loads one back. Work is matched to open scans by source content rather than file name, and the class changes of a loaded scan are stored when they fit in the file. The colour mode the file gives a scan that is not open goes on that scan when it is opened, unless its colours were changed or other colours were restored before then. Until then a save writes that colour mode back unchanged, and the import names the scan. The rules for matching, class changes and recovery are in [Save and share](USER_GUIDE.md#save-and-share). Session files from earlier versions still open.

Session text fields are capped: ids at 256 characters, layer and coordinate system names at 1,024, and annotation titles at 512. A session file with a longer field is refused when opened.

Class changes can make a session of a large edited scan several megabytes. Class data past 32 MiB of text, or that would take the file past 64 MiB, is left out; the save still succeeds, names the scan, and tells you to export it as LAS at display resolution, which always keeps the classes. The recovery offer after a crash does not bring class changes back.

Class changes return only onto the same file, loaded the same way: the same SHA-256, the same loaded point count, and the same full load or display sample. A display sample depends on the device's point budget, so a session saved on one device may not match the sample another device loads. When something differs, no class change is applied to that scan and the restore notice says why; measurements and views still restore. Derived classes from a classifier this viewer does not have are not restored, and derived classes restored under another coordinate system are marked out of date. Where the session or the open file has no SHA-256, changes go only to the open scan the session is matched to, after a strong match or your choice. Malformed or oversized class data is refused whole, and the rest of the session opens. Class changes for a file that is not open are held until it opens, in this page only: a reload forgets them, and changes saved without a SHA-256 are not held. After a save that left class data out, Close scan and Replace do not go ahead. The recovery journal, undo history and Auto-classify caveats are not kept in a session. After a restore, Undo returns the file's own classes, and a full-resolution export is refused while the classes differ from the file. v0.7.1 and earlier ignore the class changes.

Use Open session, or drag the session onto the window, to restore it, including the trust grade on each measurement. Open it alongside the same scan file; if the scan is not loaded, the notice names the file and has an Open scan button. Work is matched to open scans by source content, not by file name. When its file is open more than once, the work goes on the copy it was saved from when that is still open in the page, else on the active copy, else on the copy opened first; a session saved with two copies open puts the work of each on a copy of its own. Class changes follow, except that a copy with class changes of its own is passed over. Work for a scan that is not open is kept, also when you close the open scan, and placed when you open its scan in the same page. While recovery is on it is also kept across a page reload: the recovery notice names the scans it needs and offers Restore previous work once they are open. Nothing is placed until you choose it, and a copy found after a reload is not written into a new session until it is restored.

Before it places measurements and annotations, the viewer compares the SHA-256 of the open file with the one in the session. When they differ, or the match cannot be confirmed (an older session, work saved before the checksum of its file was ready, a cancelled check, a remote stream), it asks first and lists each recorded height beside the open file's; if you decline, nothing is applied. A remote COPC file restores without asking when its address without the query string, its header and its strong ETag match. A saved session keeps a remote URL without its query string, except an S3 `versionId`, so a key in the URL is not written to the file; to restore over a scan whose URL needs a key, open the URL with its key again, then import the session. When a scan with the session's file name is open but not active and cannot be confirmed, make it active and import the session again.
<!-- #endregion session-reference -->

## Remote image layer

Open remote image layer, in the command palette, asks for the https address of a GeoTIFF and draws it under the active scan. The image must be in the scan's coordinate system. Only the parts in view are requested, from this browser, as the view moves; a cloud optimized GeoTIFF (tiled, with overviews) needs the fewest requests. The layer has the same row in the Layers section as a local image. Its address is not saved, so a restored session does not hold the image. The create dialog of a review package lists it as left out. What the host must allow is in [supported formats](supported-formats.md#geotiff-image-layer).

## Flight path

Show flight path draws one path at a time from a CSV file with a header row naming X, Y and Z (or easting, northing and altitude), read up to 1,000,000 rows. The coordinates must already be in the active scan's coordinate system and units; nothing is reprojected, and no datum or unit conversion is applied. A path whose extent misses the scan's is drawn and flagged. Rows are joined in file order with no time or speed check. The path breaks at a row that is skipped, because its X, Y or Z cannot be read or it has more fields than the header names (a comma inside a number, `100,75`, gives one more), and where a segment column changes value. A row that leaves out its last column and has a comma inside X or Y has as many fields as the header, so it is drawn at a wrong position; write numbers with no comma inside. The status line gives the number of skipped rows and their lines. It is not drawn over a Y-up scan or a scan in geographic coordinates. A session saves the path's name and the positions it drew, up to 1,000,000 in all, and the restore message says whether the path was drawn, once a scan is open. Closing or replacing the scan removes the path, and so does opening a session that holds none. Removing one of several layers removes a path opened over it, with a notice, unless the path's extent meets the active layer's. The path takes no clicks and enters no measurement, terrain run or count.

## Tile index

Open tile index… lists the tiles of a virtual point cloud index (`.vpc`, the GeoJSON tile list used by PDAL tools) from their headers, and opens one of them. Drop the `.vpc` file with its LAS, LAZ or COPC tiles, or use Choose files or Choose folder in the dialog. This is a preview.

- Files: only the files you choose are used. Nothing is fetched and no folder is searched. Choose the folder that holds the `.vpc` file when the index names tiles in subfolders; a browser that cannot choose a folder says so. A tile chosen on its own matches only a reference that is a plain file name. Names are compared with their case, and percent signs are compared as written. For a missing or ambiguous tile, Link a file… sets the file by hand.
- References: a reference that leaves the folder of the index, is an absolute path, names a drive, a network share or an address, uses a backslash, or holds an encoded separator, an encoded dot or a control character is refused, and cannot be linked by hand. That holds for every LAS or LAZ reference of a tile, whatever the index calls it. A tile with several references, one of them usable, is ambiguous and can be linked.
- Limits: 8 MiB of UTF-8 JSON, 64 levels of nesting, 10,000 tiles and 10,000 LAS or LAZ files. Every tile needs an identifier of its own. An index past a limit is refused and the one on screen stays.
- Headers: two are read at a time, also when files are linked or added during a check, and no point is decoded. A file is read whole only to compare two files with the same name, size, time, point count and bounds. Counts and bounds are the ones each header declares. A file whose bounds are not finite and ordered, or that declares no points, is unreadable.
- States: ready; file missing; ambiguous; reference refused; unreadable; differs from the index (the point count or the bounds); other coordinate system (the header names another system than the index states for the tile, or than the one most files that name a system use; on a tie, the one listed first). When the index gives a tile a code and a definition of two different systems, the header is compared with both: the tile differs from the index, or has another system when the header agrees with neither. Only a ready tile opens.
- Bounds are compared where the header and the index are shown to use one projected system, within one storage step of the file and at least 0.001 of its unit. Heights are compared only when both also name one vertical system. A difference is given in the unit of the header. A comparison that was not made is listed with the tile, also when two systems are not shown to be one: a tile can then be ready although its system was not confirmed. The longitude and latitude footprint in the index is shown and not compared.
- Rectangles are the bounds in the headers, drawn for one coordinate system at a time. They do not show that a tile is covered by points or that the survey is complete.
- Totals count each file once, also when several tiles name it. Two different paths are two files, also when their names, sizes, times and headers are the same. A file linked by hand whose name, size, time, point count and bounds are those of another file is compared with it byte for byte, up to 1 GiB; it counts as that file only when every byte is the same. When the whole content was not compared, the tile says that it may be the same file, is counted on its own and can be opened.
- Opening a tile reads its header again, and refuses when the file changed or cannot be read. It then closes the open scan through the same prompt as Close scan. The header is read once more after you accept; if you decline, or the file changed meanwhile, the scan stays. Every tile that names the open file is marked open. When the folder is chosen again, the file at the path of the opened tile is compared with the opened file in the same way, and is marked open only when every byte is the same; when that could not be compared, the dialog says that the tile may be the open scan. Measurements, reports and exports cover the open tile only.
- The index and the links last until the page closes. A session file does not hold them.

## Review packages

A review package (`.olvreview`) is one uncompressed ZIP.

- Size: a package over 4 GiB is refused when it is made, with the advice to leave the scans out and send them separately. When a package is opened, multi-part archives are refused, as are archives that hold more than 4 GiB once decompressed or more than 10,000 files, a `review.json` larger than 4 MiB, or any file not listed in the manifest. A package rewritten as a ZIP64 archive opens under the same limits. A packaged file other than a scan is read into memory and is refused above 512 MiB. A package made in a newer format version than this build reads is refused.
- Scans: a scan is included only when it was opened from a local file and has a whole-file SHA-256. It opens from a package only when its SHA-256 matches the one recorded; a copy that does not match gets no findings. A copy of a scan recorded without a whole-file SHA-256 opens unchecked, and the panel says so. A remote scan is never included: the reader opens it from its address, and it is identified by the fingerprint of its head and root page and its ETag when it has one. A 3D Tiles tileset is recorded by its address only, so the package cannot confirm that it is the same data, and Restore findings asks first. A query string, user name or password in the URL is left out, and the reader needs the full URL from the sender. When the package records a SHA-256, Open my copy and Use my copy check the file chosen, so choose the scan, not a ZIP holding it.
- Findings: a title holds up to 300 characters and a note up to 4,000. A finding with a longer one is refused, so shorten it or untick the finding. The figure of a measurement linked from another scan names that scan.
- Session: the package carries the saved session with two changes. Only the ticked findings' annotations stay, and only the saved views those findings open, plus a new view for each finding that does not open one. Two saved views with one name are listed as 1 of 2 and 2 of 2. Open saved view does not move the camera, and says why, when the view was deleted or its scan is not open or matches more than one open scan. Include the other saved views, unticked by default, keeps every saved view. The rest travels as saved: every measurement, except those a session cannot hold, such as one taken on a scan that is not open; the coordinate origin and CRS; the layer names; each scan's file name and SHA-256, the active scan's point count and extents, and a streamed scan's address; layer groups and data credits; the camera and display settings (colour mode, class filter, point filters, clip box, render settings), the reference plane and overlay visibility; job details, class changes, the flight path (its file name and positions) and the titles, notes and issues written for profile drawings when set. Job details and Flight path are tick boxes, ticked by default. An unticked part is left out of the packaged session, and an unticked flight path is also left out of the picture of the current view. A colour mode or a clip box that waits for a scan that is not open is left out.
- Format: a package with no analysis records and no terrain replay inputs is written as format 1. A package with either is written as format 2, which an OLV that reads format 1 only refuses to open. The preview then also offers Download format 1 copy, which leaves them out and lists them in the project details of the copy.
- Analysis records: each is one JSON file at `analysis/<id>.json`, listed in the manifest with its kind, its version and the scan it belongs to. Three kinds are read: a terrain record of a finding, a checkpoint summary and a zone summary. The create dialog offers two summaries, unticked: the checkpoint summary after a comparison with checkpoints, and the zone summary after a complete run of Analyse by boundary. It shows the lines the recipient reads: every figure, and the names of the IDs and SHA-256 values the record holds. A summary that cannot be packaged, one over 1 MiB for example, is unticked with the reason. The checkpoint summary holds no checkpoint file, checkpoint IDs or coordinates, and writes stratum names as `stratum-1`, `stratum-2` unless the author ticks them. The zone summary holds cell counts and heights, and no boundary file, boundary name or coordinates. Under a finding saved from Inspect terrain, the dialog offers its terrain record, unticked, with the lines the recipient reads. A record that cannot be packaged is unticked with the reason, and without the record the terrain figures stay out of the package, apart from the main reason and the number of cells, which are in the finding's title. The panel shows records as text under Analysis records (archived): they describe a past run, are not recomputed, and open or start nothing. A record is checked against its SHA-256 before it is read. One that does not match, holds an unknown field, contradicts itself or is of an unknown kind or version is named with the reason and not shown; the rest of the package opens. A terrain record holds the grid position of its group and selected cell, not the cells of the group, so the reader can check the two against the bounds and cannot tell whether either belongs to the group.
- Terrain replay inputs: when the terrain on screen is a complete analysis of an area, the create dialog offers them, unticked. With them the recipient can compute that terrain again from the package, with no scan open. The dialog gives the number of points and the size, and once ticked says that the package then holds the coordinates of those points, margin included, and so gives the location. The receipt keeps the name of the area, its outline and the scan's file name, which the package states in any case. A receipt that holds a local path or a private web address is refused. The points are not kept after an analysis: they are read from the scan again, and left out with the reason when they are not the ones analysed. Stop reading ends that read and returns to the choices, with no package made.
- Replay files: `replay/area-receipt.json`; `replay/xyz.f32le`, three little-endian float32 values per point (x, y and height, relative to the receipt's origin); `replay/class.u8`, one class per point; and `replay/inside.u8`, 1 for a point inside the area and 0 for one in the margin. The order of the points is that of the analysis. The `replay` entry of the manifest names the four files, the number of points (up to 2,000,000), the scan and the methods that ran with their versions. A package whose files are missing, compressed or not the size the points need does not open.
- Terrain replay in the panel: three facts are stated apart. Files says whether the replay files match the package. Terrain says whether the terrain, computed again from the included points, has the same cells with support, cell counts, grid origin, extent and spacing, and heights as the receipt, compared exactly. Scan stays "not checked" until Check against the open scan repeats the receipt on the COPC scan it was made from. Before anything is computed, the values, counts and SHA-256 of the points are checked against the receipt. The terrain is not computed when one differs, when this version does not have a method the package names, when it would need more than an estimated 1.5 GiB of memory, or when the terrain worker gives no result within two minutes; the panel gives the reason. When a result differs, the panel names each field that does. A match and a difference both list the parts of the receipt that were not checked, in the words of Check a receipt. The check against the open scan also shows the notes Check a receipt gives, such as a receipt margin other than the one this version reads. A replay from the package alone does not compare what only the scan can show (its fingerprint and SHA-256, the points selected, the nodes read, the edge tolerance, the height origin), the coordinate system and units against the scan, the outline against the points, settings taken from the receipt such as the density scale, the height range of a clip box, the boundary file, or the names. A replay changes neither the packaged report nor any evidence level, and a match does not show who made the package or that the terrain is accurate.
- Contents and privacy: the create dialog says what each ticked finding and the saved session carry, and the preview lists every file with its size before the package is downloaded. Of the app's own output, only the session holds the job details; the report, picture, records and findings do not. A client name typed elsewhere travels with that text: a finding, measurement, saved view or file name, a note, a profile drawing, an attachment, or the title and project fields of the dialog. The package is not encrypted.
- Left out: annotations that are not ticked findings, except that the scan report lists every annotation on the active scan with its note, ticked or not; saved views that no ticked finding opens, unless Include the other saved views is ticked; the saved view of a finding with no recorded camera, in a session with none, or of one in a session that does not record which scan its clip box is on; an attachment whose bytes are not held in the session, or do not match the SHA-256 recorded when it was attached; the measured figure of a finding whose linked measurement cannot be matched to an open scan, or was picked on scans with no common coordinate system; the scan report and the picture of the current view, when another scan was opened or made active, or the work, its units or the coordinate system changed, before they were taken; the picture also when a scan was closed; a comparison whose two scans are not both among the package's sources; an image layer over 512 MiB, and one opened from a web address; the markers of a checkpoint review and the cells selected in Inspect terrain, which are not in the picture of the current view; and what the session could not hold, such as a measurement or annotation taken on a scan that is not open, or class changes or an analysis history over the size limit. The picture shows the markers of the ticked findings only, numbered as in the packaged session. What is left out is listed in the preview before the package is downloaded.
- Attachments: PNG, JPEG, WebP or PDF files, recognised by their first bytes, up to 50 MiB each and 20 per annotation; a file name is cut at 200 characters. A review package holds each file unchanged, so a photo keeps its EXIF data, such as GPS position and time; to leave that out, attach a copy without it. The bytes are held in memory until the scan closes, or longer for work kept from the preview of a large file or from the last loaded scan removed beside a streamed one. A session file and the recovery journal keep only each attachment's name, type, size and SHA-256, so a reopened session lists the file as "(not held)" until it is attached again or the session is opened from a review package. PDFs open in a new browser tab, or download when the browser blocks the tab.

## Mobile usage

1. Open OpenLiDARViewer on your phone.
2. Tap "Open scan."
3. Choose a compatible file from device storage or a cloud file provider.
4. Use touch gestures to navigate: drag to orbit, pinch to zoom, two fingers to pan.
5. Tap Measure to measure between points, or Annotate to mark and note a point of interest. Measure and Annotate are in the dock, and Analyse, Help, Save a snapshot and Copy view link sit under the ••• button.
6. Open the View tab in the bottom sheet to see the Scan report with the scan metadata.
7. Save a snapshot from the ••• tray, or export a supported file format from the Export tab.

The annotation editor and panel use touch-sized controls on phones. The live probe is a hover tool, so it is desktop-only.

<!-- #region embed-reference -->
## Sharing a view

The Copy view link button in the bottom dock copies a link that reproduces the current view: the camera position and target, the colour mode, the point sizing, and the selected annotation. The link carries no scan data: the recipient opens the same scan themselves, and the saved view is applied on top. The button is off while a streamed scan is shown, because a view link restores only onto a scan opened from a file.

## Opening a dataset by link

`?copc=<url>` on the viewer's address opens a remote COPC file, EPT dataset or 3D Tiles tileset when the page loads. A dialog names the dataset's host first, and nothing is requested from it until you choose Open. The URL goes through the same checks as the Open from URL field, and a dataset URL that holds `&`, `+`, `%` or `#` must be percent-encoded. Copy view link does not carry the dataset URL. The routing rules, the checks and an encoded example are in [The `?copc=` link](streaming.md#the-copc-link).

## Notebooks and embedding

The hosted app at https://app.openlidarviewer.org/ sends `Content-Security-Policy: frame-ancestors 'self'`, so a browser does not show it inside a frame on another site, such as a notebook or a course page. Link to it instead, so it opens in its own tab:

```text
https://app.openlidarviewer.org/?copc=<percent-encoded dataset URL>
```

## Embedding

Append `?embed=1` to the URL to strip the chrome down to a bare canvas for use in an `<iframe>`. The embed surface is a small, documented set of URL flags and a validated `postMessage` bridge.

### URL flags

| Flag | Effect |
|---|---|
| `?embed=1` | Embed mode: hides the dock and panels, enables the bridge |
| `?ui=minimal` | Hides the dock and panels without enabling the bridge |
| `?measurements=1` | Surfaces the measurement tool layer in a bare view |
| `?annotations=1` | Surfaces the annotation tool layer in a bare view |

### postMessage bridge

In embed mode the viewer posts one `ready` message to the host page once the renderer has initialised: `{ source: 'openlidarviewer', type: 'ready', version }`, to each allowed origin (see below). A command sent before `ready` is ignored, and a viewer that fails to start sends no `ready`. The host page may then send commands with `iframe.contentWindow.postMessage(...)`. Each command is validated against a small, closed set of verbs; anything unrecognised or malformed is ignored:

| Command | Shape |
|---|---|
| Load a file | `{ type: 'load-file', buffer: ArrayBuffer, name: string }` |
| Jump the camera | `{ type: 'jump-camera', camera: { position, target, mode?, fov?, projection? } }` |
| Toggle a layer | `{ type: 'toggle-layer', id: string, visible: boolean }` |
| Focus an annotation | `{ type: 'focus-annotation', id: string }` |

In `jump-camera`, `projection` is `'perspective'` or `'orthographic'`. Any other value is ignored, and without one the view is perspective. `fov` is the vertical field of view in degrees and applies to the perspective view, between 10 and 120; a `fov` within 0.5 of 2 shows the orthographic view.

### Embedding origin and security

Who may embed the viewer is decided in two places, and a host should set both.

The first place is the response headers sent by the deployer's server. The shipped deploy headers set `Content-Security-Policy: frame-ancestors 'self'`, so out of the box a browser lets the viewer embed only in a page on the same origin. To embed it cross-origin, edit that directive to a deliberate allow-list, for example `frame-ancestors 'self' https://portal.example.org`, in both `public/.htaccess` and `public/_headers`.

The second place is the viewer itself. A host that cannot send headers (a static host or an object-store bucket) cannot set `frame-ancestors`, so the browser lets any page frame the viewer there. The page that frames the viewer also chooses its URL, so the viewer decides which parent to trust:

- A parent on the viewer's own origin is always trusted, with no configuration. A page served from the same origin needs nothing.
- A parent on another origin is trusted only if the deployer built the viewer with that origin in `OLV_EMBED_ORIGINS`, a comma-separated list of origins that is empty by default:

  ```sh
  OLV_EMBED_ORIGINS=https://portal.example.org,https://courses.example.edu npm run build:live
  ```

  The list is compiled into the build. A visitor's URL cannot add to it. Entries that are not `http` or `https` origins are dropped, and the build prints a warning for each.
- `?embedParent=` and `?embedOrigins=` on the viewer URL can only ask; they cannot authorise an origin. They can narrow the deployer's list to the origins that embed wants (`?embedParent=https://host.example.com`, or `?embedOrigins=https://a.example.com,https://b.example.com`); an origin they name that is not on the list is ignored.
- The rules apply to every page above the viewer, up to the top page, not only to the page that frames it directly. Every one of those pages must be trusted, and the viewer talks to its direct parent alone. Firefox does not report those pages, so there every page above a same-origin parent must also be on the viewer's origin, and a cross-origin direct parent is checked by the origin of each message.

When the page is framed and nothing above allows the framing page, the viewer runs in safe mode: it does not start, sends no `ready` message, ignores every message, and shows a plain notice with a link to open the viewer in its own tab. A page that is not framed is unaffected.

One case is not caught by this check: a browser that does not report the framing page (Firefox), with a non-empty `OLV_EMBED_ORIGINS` list. There a cross-origin direct parent and the pages above it cannot be named. The viewer starts with its full interface and an inert bridge that answers only messages from origins on the list, but it shows no notice to an unlisted framing page. To keep an unlisted site from framing the viewer at all, send `frame-ancestors` from the host (see the threat model).

Once a parent is trusted, the bridge accepts commands only from that parent frame, from an origin on the rules, and sends `ready` only to those origins. Commands from any other origin are ignored. A `load-file` buffer is capped at 256 MiB and must be a plain `ArrayBuffer` (not a typed-array view or a `SharedArrayBuffer`), with a file name of 1 to 255 characters. Transfer the buffer (`postMessage(msg, '*', [buffer])` with the real target origin) rather than cloning it, since a clone copies the whole file into the viewer's frame before the cap applies. For a larger scan, open it in the viewer itself.

## Developer diagnostics

Two URL flags surface developer diagnostics; neither appears in a normal session.

`?debug=1` shows a live performance overlay (frame rate and frame time, the GPU backend (WebGPU or WebGL 2), draw calls, the displayed and total point counts, and an estimated GPU memory figure) refreshed about four times a second, alongside the most recent load's stage-by-stage telemetry. The raw error detail for any failed load is also logged to the console under this flag.

`?benchmark=1` emits a structured benchmark result for each load (the time to first render and the full per-stage timing breakdown) to both the overlay and the console, so loading performance can be compared across versions.
<!-- #endregion embed-reference -->
