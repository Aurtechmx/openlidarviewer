# OpenLiDARViewer: User guide

Open drone LiDAR, terrestrial laser scans and phone scans in a browser tab. Nothing to install. Local files are read and rendered on your own machine and are not uploaded.

This guide walks through the tasks in the order you usually do them, and assumes no GIS background. Reference detail for each screen is in [usage.md](usage.md), and format and export rules are in [supported-formats.md](supported-formats.md).

---

## Quick start

1. Open <https://app.openlidarviewer.org/> in Chrome, Edge or another browser with WebGL 2 or WebGPU.
2. Drag a LAS, LAZ, E57, PLY or other supported file onto the window, or press Open scan. To try it without a file, press Launch a sample.
3. Drag to orbit, scroll to zoom, and press `R` to frame the whole scan again.
4. Press `M` to start Measure, choose Distance, and click a point at each end of what you want to measure. The distance and a coloured trust dot appear in the Measurements panel.
5. Open the Export tab and press Export to re-save the points, or press Save a snapshot in the bottom dock for a PNG of the view.

---

## Open a scan

Drag a file onto the window, or press Open scan and pick one. Drop several files at once to open them all.

| Kind of scan | Formats |
|---|---|
| Survey LiDAR | LAS and LAZ as local files, plus streaming COPC and EPT |
| Terrestrial scans | E57, PTX, PTS, PCD |
| Phone and mesh scans | PLY, OBJ, GLB, GLTF |
| 3D Tiles | a single `.pnts` tile, or a whole tileset |
| Plain points | XYZ, CSV, ASC, TXT |

LAS, LAZ, E57, PLY, PCD, GLB and `.pnts` are identified from their own contents, so one of those opens even under an odd name. The rest go by their extension, so keep it right on OBJ, GLTF, PTX, PTS and the plain-text formats.

### Other ways to open

- For a dataset on a web server, enter the address of a COPC, EPT or 3D Tiles dataset in the Open from URL field and press Open.
- For public data, Open public dataset… lists curated public LiDAR and a location search, and Find surveys for this area… searches US tiles by an outline and dates; see [public-lidar-catalog.md](public-lidar-catalog.md).
- On a phone, export the scan from your scanning app as PLY, OBJ, GLB, XYZ or CSV, then tap Open scan. App-specific notes are in [supported-formats.md](supported-formats.md#phone-and-mobile-scan-exports).

Once a scan is open, the start screen goes away; the command palette (`Cmd-K` or `Ctrl-K`) has Open from URL… and Open public dataset….

### Plain-text point files

A plain point list gives x, y and z on each line, with colour and intensity where the file has them. A header line can name the columns: `x`, `y` and `z`, `easting` and `northing`, `lon` and `lat`, or a height word such as `elevation`. When the names of x, y and z all state metres (`easting_m`) or all state US survey feet (`x_usft`), the file opens in that unit. An ambiguous header, such as one with mixed units or with a name like `altitude_ft`, which does not say which foot, is refused, and the message names the columns it found. No value is converted, so convert such values to metres and name the columns x, y and z. A file with no column names is read by position from its first three columns. When it has four or more columns and three or more rows, and its first column counts up from 0 or 1 on every row, that column is read as the point number, and x, y and z come from columns 2 to 4, with a load warning. A load warning also appears when a header was not understood, or a first line of words that could be one. The full rules, including the `classification` and `classification_origin` columns, are in [supported-formats.md](supported-formats.md#plain-text-point-files).

### Several scans and streams

Each static file joins the scene as its own layer, so many can be open at once. A streamed COPC, EPT or 3D Tiles source is open one at a time. Opening one closes the open stream and every static layer, and opening a static file closes the stream.

The status line follows each file as it opens: its name, the format it was read as, how it is loaded (Standard load, Sampled load, Thinned for display or Streaming) and the bytes read. With several files it reads "Opening 2 of 3": Cancel stops the current file and goes on to the next, and Cancel remaining files opens no more. A file that fails reports its own error, and the rest still open.

When a scan lands, a one-line summary offers the most useful next step as one button. Nothing runs until you ask.

### Large files

- A scan bigger than your device can draw is thinned for display, by keeping every Nth point or one point per small cube, and the viewer says which. The point count you see is then a display sample, and measurements and analysis say so.
- An eligible local LAZ opens progressively, with a preview within moments and the full cloud filled in behind it.
- A local file too heavy for memory is indexed into private browser storage and streamed from disk. It replaces an open stream and keeps the static layers. Beside them it is drawn from its own origin in its own coordinate system, and the active loaded scan stays active.
- A file beyond what the browser can hold is refused before it is read, with the reason.

The state strip shows the basis: Full dataset, Currently loaded points, Sampled, or Partial for a truncated file. On a display sample two links appear beside it:

- Export all N points opens the Export tab with full resolution ticked, so the file is written from the original.
- Reload all N points opens the file again at a higher point count. When the device cannot hold every point it reads Reload at N points, and the result is still a sample. A reload clears the layer's saved findings and any compare result computed on it.

Analyses keep reading the display sample either way.

---

## Find your way around

The scan fills the window. Around it:

| Place | What it holds |
|---|---|
| Left rail | Four tabs. Data: layers, their health and classes. Tools: Measure, Inspect, Annotate and the Clip box. Analyse: Terrain and the analyses built on it. Export: the scan, images and reports. |
| Right rail | How the scan is drawn: Colour by, point size, saved views, layers and the coordinate system. The Advanced switch adds the reference plane, the filters and the scan report. |
| Bottom dock | Frame all, Save a snapshot, Measure, Inspect, Probe, Annotate, Analyse, Copy view link, Commands and Help, with Close scan at the far right. |
| State strip | The dataset name, coordinate system, vertical reference and basis, plus the clip box, running work and items to review. Each item opens the place that explains it. |

In every panel, the bright button is the usual next step, and amber marks a notice or a choice that discards work. On a phone the panels move into a bottom sheet with Data, Tools, Analyse, Export and View tabs.

Press Focus in the header to give the scan the whole window; Esc brings the rails back. The theme button cycles Blue, Field and High contrast. Close scan asks first when closing would lose work, and offers Save session first. More on the layout is in [usage.md](usage.md#screen-layout).

---

## Moving the camera

You start in Orbit, where dragging swings around the scan and scrolling zooms. Switch to Walk or Fly and the movement keys take over; clicking the view hands the cursor to the camera until you press Esc.

| Key / input | Does |
|---|---|
| Drag | Orbit around the scan (Orbit mode) |
| Mouse | Look around (Walk and Fly, after clicking the view) |
| W A S D | Move through the scan (Walk and Fly) |
| Space / C | Move up / down (Walk and Fly) |
| Shift | Move faster |
| F | Focus on whatever is at the screen centre |
| R | Re-frame the whole scan |
| Esc | Release the cursor |
| 1 / 2 / 3 / 4 | Orbit, Walk, Fly, Pan |
| G | Toggle Pan from any mode |
| Double-click | Focus on the point under the cursor, flying to it in Walk and Fly |

Orbit circles a target, for inspecting an object from the outside. Walk keeps you upright, for moving across a site. Fly moves freely in any direction. Pan slides the view sideways without turning it, for reading a face or a plan straight-on.

The navigation bar above the dock holds the mode control and More, which opens the six axis-aligned views. Navigation (or `H`) opens the camera presets (Top, Iso, Oblique and Planar; `T`, `O` and `P` select Top, Oblique and Planar), an Ortho toggle and a Plan chip, which looks straight down. Measurements use the 3D points in any projection.

Click a face, edge or corner of the view cube to look from that direction. On a Z-up scan with a known coordinate system the side faces read N, E, S and W, where N is grid north, not true north. The N face's tooltip states where true north lies from grid north at the scan centre, or why no figure is given. Toggle compass in the command palette shows or hides the cube.

Press `?` for every shortcut. The ones to learn first:

- `Cmd-K` (or `Ctrl-K`) opens the command palette, which searches every tool and action.
- `Ctrl/Cmd-Z` undoes your last edit.
- Right-clicking the scan opens a quick menu (focus here, frame, standard views).
- Holding `Space` while a tool is active moves the camera without putting the tool down.

The full list, the view cube keys and the Plan view rules are in [navigation.md](navigation.md).

To use the viewer with no connection, run Make available offline from the command palette or Help. It shows the size, then downloads the app files once. Remove offline copy deletes them.

---

## See the data

Use Colour by in the right rail to change what the points show:

| Mode | Shows |
|---|---|
| RGB | the scan's own colour, if it has any |
| Height | low to high, the default for bare terrain |
| Intensity | how strongly each point reflected the laser |
| Class | ground, vegetation, building and so on, by ASPRS code |
| Density | bright where points are dense, dark where they are sparse |
| Normal | the direction each small surface faces |
| Return | first, intermediate or last return, which separates canopy from the ground beneath it |
| GPS time | when each point was captured, which shows the flight or setup pattern |
| Coverage and Confidence | how much to trust the ground surface, after a terrain run |

With Height chosen, the Sun shading slider (Off by default) lights slopes as if from a low sun, so ditches, banks and tracks show. Sun from sets the direction, clockwise from the scan's north axis, and Sun height sets how high the sun stands. The line under Sun from states where true north lies from that axis at the scan centre, or why no figure is given. Shading changes the display only, and the legend and exported colourbar say when it is on. It stays off on a streamed scan and on one in degrees. A saved session keeps the three settings.

Point size and eye-dome lighting, which adds depth cues, are in the right rail; see [usage.md](usage.md#rendering). The Reference plane section (or the `B` key) draws a grid at an elevation you set, as a visual reference only. It is not measured terrain; see [usage.md](usage.md#reference-plane).

### Clip the scan

The Clip box shows only what is inside a box (Keep inside), or hides it for a cut-away (Keep outside).

1. Open the Tools tab, choose the Clip box, and press Draw clipping box.
2. Pick two opposite corners on the scan. A result card opens for the box; nothing is clipped yet.
3. Press Isolate this box on the card. The clip turns on and keeps that footprint at the scan's full height.
4. Drag the round handle at the centre of a face to move it. Undo resize takes a drag back.
5. To type exact bounds, open Advanced.

Fit to scan resets the box. The clip leaves the scan unchanged, but terrain analysis and exports read only the points it keeps, and the quick exports add `-clip` to the file name. The rest of the clip controls are in [usage.md](usage.md#clip-box).

---

## Measure

1. Open the Tools tab and start Measure, or press `M`.
2. Pick a kind in the toolbar over the view.
3. Click points on the scan. A polyline or area finishes when you click the first vertex, double-click, press Enter or press Finish.
4. Read the result in the Measurements panel. Copy puts the value and its caveat on the clipboard.

| Kind | Reports |
|---|---|
| Distance | the straight line between two points |
| Polyline | the total length of a path |
| Area | a polygon's area in its own plane (the panel headline, marked "plane") and as flat map area |
| Height | the vertical difference between two points |
| Angle | the angle at a corner |
| Slope | rise, run, angle and grade percent |
| Profile | a cross-section between two points, with a height chart |
| Box | width, depth, height and volume from two opposite corners |
| Volume | cut and fill against a base level, from a polygon or a lasso (`L`) |

Backspace or `Ctrl/Cmd-Z` removes the last point; Esc clears an open shape, and a second Esc leaves Measure. Drag a vertex to move it. The snap button in the toolbar cycles off, point (the nearest real return) and geometry (also the corners and midpoints of placed measurements). The units toggle switches every readout between metric and imperial.

A lasso volume measures the points inside a shape you drag on the view. With several scans open, it measures the active scan and those in one frame with it. It is an estimate from the point cloud, not survey-grade. For a polygon the base level is the median of the outline's vertex heights; for a lasso it is the lowest ground inside the footprint.

### Profiles

A profile's headline gives the 3D length, the height change and the grade between the picked points. Open the Profile Workbench to step through the returns. If you change the line, press Re-read section before you export. Export returns writes the corridor's returns as a CSV with a JSON receipt, and the profile sheet PDF prints at standard scales. Max grade is taken over one station pair, so one noisy station can set it; the Max grade over 10.00 m or more row is steadier. Profile details and Compare ground methods are in [usage.md](usage.md#profiles).

The workbench also has these tools:

- Select a return and point at another to read the distance between them, in the section and in 3D.
- Station returns shows which returns gave a station its height.
- Read from the file (preview) reads every return in the corridor from a streamed COPC scan, in place of the loaded points.
- Line of sight (experimental) states whether a straight line between the two ends is clear, grazing, blocked or unknown over the terrain grid.

### The trust badge

A measurement on a fully loaded scan carries a red, yellow or green dot. It grades whether the endpoints landed on real returns and how dense the data around them is. With several scans open, it counts the points of the measurement's own scan and of the scans in one frame with it. A streaming COPC or EPT scan has no resident points to grade against, so its measurements carry no dot. A measurement whose scan is not open carries none either.

| Dot | Means |
|---|---|
| Green | supported, with measured points close to the endpoints. It says nothing about how accurate the figure is. |
| Yellow | loosely supported, or the scan has no coordinate system, so the scale cannot be confirmed as metres |
| Red | the number cannot be backed up: an endpoint sits in empty space, or the coordinate system makes the figure wrong (degrees are not distances, and a height unit that differs from the horizontal unit cannot be fixed by scaling). The number is shown faded. |

Click, tap or hover the dot to see the reasons. The badge travels with the measurement in a shared session.

### When there is no number

When a figure cannot be backed up, OLV withholds it and does not write 0. It is left out of the panel, the totals and every export, with the reason. The common cases:

- A polygon that crosses itself or collapses to a line has no area.
- On a scan in degrees, every measurement except a height is marked as not a distance.
- On Web Mercator (EPSG:3857), World Mercator (EPSG:3395) and any other Mercator grid more than 1% off true scale at the scan, grid metres are not ground metres, so Measure refuses them.
- A length on a scan whose scale is not confirmed as metres is labelled in source units, never in metres.

The full list, the up-axis rules and the bearing and unit conventions are in [usage.md](usage.md#when-a-measurement-reports-no-number). Measurement is for visual inspection; see [limitations.md](limitations.md).

---

## Analyse the terrain

Terrain analysis is for scans of the ground. It classifies the ground, builds a bare-earth surface (a DTM), grades how trustworthy that surface is, and draws contours. Flow Pulse and Terrain Access then read that surface.

### Run terrain

1. Open the Analyse tab.
2. Press Run terrain analysis. The run works in the background with Cancel.
3. Read the verdict at the top of the Terrain page. Why? lists the checks behind it, and Evidence holds the figures and the surface models.
4. Choose Coverage or Confidence under Colour by. Coverage shows where a ground return landed in the cell (green), where the height was interpolated from nearby data (yellow), and where it was extrapolated or there is no reliable surface (red). Confidence shows the same bands on a colourblind-safe ramp.
5. Press Make contours to open Contour Studio, or export from the Terrain page.

The run reads the points the viewer holds: a display sample on a reduced scan, the resident set on a streaming scan, and only the points a clip box keeps. The map sheet prints this as an "Analysed basis" line, for example "2,899,049 of 47,170,656 points (display sample); whole-dataset support not claimed". Changing the clip marks the result out of date until you run again or put the clip back. More on the basis is in [usage.md](usage.md#what-the-analysis-was-built-from).

### What the verdict means

The verdict is the Surface Quality of the DTM. A lab result is never rated higher than the terrain it reads.

| Verdict | Meaning | What you can do |
|---|---|---|
| Good | The surface is internally valid and suitable for terrain workflows. | Export. |
| Preview | Suitable for inspection and measurement; validate before deliverable use. | Read the reason under Why?. If it names a sample, use Reload all N points, or clip to the area you need, and run again. |
| Limited | Not enough data quality for reliable terrain products. | Check coverage and ground density under Evidence. Clip to the well-covered part, or use a denser scan. |
| Blocked | A quality check failed, or there is no usable DTM. | Read the reason. If the scan is not ground, see *When the scan is not ground* below. |

Export readiness is separate. It reads Ready only when the surface is Good and both the coordinate system and the vertical datum are known. Otherwise it reads Preview with the gap, such as "Preview: vertical datum unknown", and DEM and map exports made at Preview carry a caveat naming it. A Blocked surface blocks export. The hold-out figures are internal checks on withheld ground returns, not a survey accuracy statement. How the grade is reached is in [terrain-intelligence.md](terrain-intelligence.md#terrain-assessment).

### What a run gives you

| Product | Holds |
|---|---|
| DEM package (ZIP) | the bare-earth, top-surface and canopy-height models as ASCII Grid and GeoTIFF, with a README of the settings |
| Contour vectors | GeoJSON in the scan's coordinates, GeoJSON in WGS 84, DXF or SVG |
| Contour map sheet (PDF) | a printable map; you pick the interval from those the surface supports |
| Terrain report (PDF) | the assessment, coverage, hold-out checks and warnings |

To make a map sheet:

1. Press the map sheet button. The dialog shows the page as it will be saved.
2. Check the legend, labels and title, and page through the sheets. Paper, style, orientation and language are in the dialog.
3. Read the line beside Export. It names what limits the sheet, such as a scan analysed from a sample or no vertical datum.
4. Press Export.

Sheet styles, languages and the raster details are in [usage.md](usage.md#terrain-products). Contour Studio is described in [contour-studio.md](contour-studio.md).

### Check the result

These tools are in the command palette (`Cmd-K` or `Ctrl-K`). All but Compare with checkpoints are previews.

| Tool | What it does |
|---|---|
| Inspect terrain | lists the groups of cells that most need a check, with the reason for each, and proposes a profile across a group |
| Compare with checkpoints | compares the surface with surveyed points from a CSV or LandXML file, and gives the RMSE and the other figures from 20 independent checkpoints up |
| Open reference terrain | subtracts a GeoTIFF or Esri ASCII Grid that has the same cells, coordinate system and vertical reference |
| Analyse by boundary | gives the cell counts and heights inside a polygon from a GeoJSON file, on a COPC scan in a WGS 84 UTM zone |
| Repeat analysis | builds an analysed area again on its COPC scan and lists every value beside the first |

Checkpoint figures describe this terrain at those points and are not a survey accuracy class. Steps and limits are in [usage.md](usage.md#inspect-terrain-preview) and [checkpoints.md](methods/checkpoints.md).

### Flow Pulse

Flow Pulse traces where water would run on the surface.

1. On the Analyse home, press Run Flow Pulse. It runs terrain first if needed.
2. Choose what a click does, Trace downstream path or Set catchment outlet, then click the map.
3. Read the result. A path ends at a sink, a flat area or an outlet. A catchment that reaches the survey edge reads "at least".
4. Optionally set the Rainfall control (an intensity in mm/h and a runoff coefficient) for a steady-state peak-flow estimate, and switch Terrain conditioning between Raw terrain and Priority-Flood conditioned.
5. Export the Drainage sheet (PDF), the package (ZIP), or a GIF of the catchment.

Method and limits: [terrain-flow-pulse.md](terrain-flow-pulse.md).

### Terrain Access

Terrain Access screens a route for a vehicle or walker you describe.

1. Enter the limits, or start from the Walker, ATV or 4x4 vehicle example and check each value. An example is not a rating or a safety limit. Under Advanced, choose whether low-confidence cells and cells at edges or gaps are blocked or allowed.
2. Press Apply profile to build the map.
3. Click a cell to set the start; the next click sets the goal.
4. Press Find route. The route figures give grades in degrees.
5. Press Export package (ZIP) for the route, the map, the report and a README.

If no route is found, move the start or goal, use Inspect a cell to see what blocks it, or edit the profile. The result is a geometric screening. It does not guarantee that the route is safe or passable, so check the route on site before use. Details: [terrain-access.md](terrain-access.md).

### When the scan is not ground

When a scan reads as an interior space or a compact object, the viewer shows a Space scan or Object scan panel instead, with the dimensions, planes and capture quality that suit it, and a report of its own. If the detection is wrong, change Treat scan as (Terrain, Object, Interior or Auto), or press Run terrain contours anyway.

When an interior has more than one level, each level has a button under Storeys / levels.

1. Press a level. The clip box closes on it, and the figures, the space report and the floor plan cover that level only.
2. Check that the box does not cut through a floor or ceiling, as it can on stairs and split levels.
3. Press Floor plan preview for the plan (experimental). It needs a level chosen. In a building with straight walls it shows doorways, windows and room areas; an area marked ~ is an estimate.
4. Press All levels to put back the clip you had before.

A floor plan is for orientation and not for construction. It can miss a door or window, and it can draw a tall wardrobe as a wall. The rules are in [usage.md](usage.md#space-and-object-scans).

### Compare two scans

1. Load two scans of the same place, a "before" and an "after".
2. Press Compare elevation in the Layers list on the Data tab. With more than two scans, choose the pair in the Before and After lists.
3. Both bare-earth surfaces are built on one grid and differenced. Read what the alignment did, the net change, the gain, the loss and how many cells were comparable. A change below a small noise floor counts as unchanged.
4. Export the difference grid if you need it. Its `.prj` names the horizontal coordinate system only, and the metadata file states the cell unit and each scan's height datum.

To check for a vertical offset between the scans, turn on a Keep-inside clip box over ground you know did not change, then compare. The result adds the median, NMAD and mean difference over the cells in the box that both scans measured, and says when the median is beyond the level of detection, which suggests a datum difference or sensor bias. The check alone subtracts nothing: the change figures are the same with or without the box. Fewer than 30 cells in the box give no figures. The difference metadata and a review package carry the check.

With 30 or more cells in the box, Remove the stable-ground offset appears under Compare elevation, off by default, with the offset and the cell count. Tick it to subtract the median from every compared cell: the result, the difference file and the comparison a review package carries are recomputed from the corrected grid, and each states the offset removed and how many stable cells it came from. Untick it to return to the result as computed. A package records a correction only when the box was ticked. The level of detection is the same either way. Mark only ground you are sure did not change: change inside the box shifts the correction.

When a scan stores Adjusted Standard GPS time, the result states the UTC days it was recorded. When both do and the Before scan was recorded after the After scan, the result warns that gains and losses are reversed relative to the survey dates; swap Before and After to compare in date order. Nothing is swapped and no figure changes. A scan with GPS week time or no GPS time leaves the order unchecked, with the reason. The difference metadata and a review package carry the dates and the warning.

Two scans that declare the same coordinate system are compared as supplied. Otherwise they are lined up horizontally, never vertically, and only when the surface constrains the fit, so real settlement or fill is measured rather than absorbed into it. The comparison is refused when the scans are in provably different coordinate systems or vertical datums, when the horizontal unit is unknown, or when their footprints do not overlap, with a line saying what to fix and no volume attached. Vertical datums are matched by the EPSG code the file gives, so one datum under two names compares. Two different geoid models on one datum are refused, and so is a file whose vertical name is the name of another datum than its EPSG code. No figures are given, and the reason is stated, when only one scan names a geoid model, when the names differ and one adds a word such as "local" or "adjusted" or a number the EPSG name does not have, or when a file gives no code and its name is neither plainly the datum's nor the name the other file gives. A name such as "height" names no datum.

### Inspect the scanner grid

When a terrestrial scan keeps its scanner grid, Range frames appears on the Analyse home. Open Range Frame Workbench to see each setup by range or validity, and click a cell to find its point. A cell with no return means the scanner looked that way and nothing came back; the file does not say why. See [acquisition-grid.md](acquisition-grid.md).

---

## Classify

If a scan has no classes, the viewer can estimate ground, vegetation and building classes.

1. Open the Classes page on the Data tab.
2. Press Auto-classify scan. On a scan that already has classes and some unclassified points, the button is Fill unclassified points, which keeps every class the file shipped with.
3. Choose Class under Colour by, or press Show class colours, to see the result.

The result card says the classes are derived, not the producer's and not survey-grade. Its ground support figure, between 0 and 1, is a heuristic score, not accuracy or a probability. Auto-classify does not find wires, poles, water, bridges or noise. It needs points in memory, so it does not run on a streaming scan, and a scan in degrees must be reprojected first.

To correct classes by hand, open Fix by hand, pick a class under Change to, press Draw to reclassify, and draw around the points. Undo and Redo say how many points moved, and your source file is never modified. On a streamed COPC scan with a Keep inside clip, Open editable copy opens the points in the box as a loaded scan you can edit. Clear classes, Restore earlier classes, the class filters and how exports record derived classes are in [usage.md](usage.md#classification).

---

## Export

The Export tab has two lanes, Point cloud and Products.

### Point cloud

1. Read the check at the top: its verdict, every caution and the clipped scope.
2. Pick LAS 1.4, LAS 1.2, XYZ or ASC. Under Compression, either LAS can be written as LAZ (`.laz`), which the viewer, PDAL and las2las open, or gzipped to `.las.gz`, which the viewer opens again as it is; PDAL and las2las need a `.las.gz` extracted first.
3. Keep the coordinate system, assign an EPSG code, or reproject. Choose the display sample or every point at full resolution.
4. Read the summary (point count, size and coordinate system) and press Export.

Coordinates are written in the source's own axis order. When LAS 1.2 cannot hold something, such as a class above 31, the export is refused and names the checkbox that allows the loss. Full-resolution reads, the LAS 1.2 limits and how coordinate systems are written are in [supported-formats.md](supported-formats.md#point-cloud-export).

### Products, images and reports

- The Products list holds measurements as GeoJSON or CSV, an integrity report with a checksum (and a signature when Sign this report is on), a Site KML and a scan-area polygon, and, after a terrain run, the terrain products.
- Points on screen writes a quick PLY, OBJ, XYZ or CSV of the loaded points the clip box and filters keep; see [supported-formats.md](supported-formats.md#quick-exports).
- The image exports are Height map, Intensity, Class map, Normal map and View capture. A view capture of a georeferenced scan comes with world file and projection sidecars.
- Scan report (PDF) uses the Survey Summary, Technical Report or Scan QA template.
- Save a snapshot, in the dock, writes a PNG of the view with measurements and annotations drawn in.

Longitude and latitude exports (KML, GeoJSON) apply the EPSG transformation to WGS 84 at each point for the listed datums, such as NAD83, ETRS89 and GDA2020, and name it with its published accuracy. A scan on NAD27 or an unlisted datum is refused with the reason. The list is in [supported-formats.md](supported-formats.md#longitude-and-latitude-exports). Report and image details are in [usage.md](usage.md#exporting).

### Ready, Preview or refused

| State | What it means | What to do |
|---|---|---|
| Ready | The export is made with only the standing not-survey-grade note. | Export. |
| Preview | The export is made, with a caveat naming the gap, such as an analysis from a sample or an unknown vertical datum. | Export, or fix the named gap first. |
| Refused | The file would be wrong, for example a datum OLV cannot convert or a clip that keeps no points. The button is disabled. | Hover the button for the reason. |

Every export that carries provenance records the app version, the input file's SHA-256 where one exists (not for streamed or multi-layer sources), the coordinate system and the settings, so a run can be checked. What each field means is in [usage.md](usage.md#how-to-reproduce-a-result).

---

## Save and share

### Session files

1. Press Save session in the Measurements panel or the command palette. A `.olvsession` file downloads with your measurements, annotations, views, display settings, unit system and class changes. It never contains the scan.
2. To restore, press Open session or drag the file onto the window, and open the same scan file. If the scan is not open, the notice names it and has an Open scan button.

Work is matched to scans by content, not file name. If the open file differs from the one saved, the viewer asks first and lists each recorded height beside the open file's. Class changes return only onto the same file loaded the same way. The matching and size rules are in [usage.md](usage.md#session-files).

### Share links

Copy view link copies a link to the current view: camera, colour mode, point sizing and the selected annotation. It carries no scan data, so the recipient opens the same scan. With several scans open the link is for the active scan, which the message names: the recipient opens that scan first. The button is off while a streamed scan is shown, because a view link restores only onto a scan opened from a file. A `?copc=` link opens a remote dataset when the page loads; see [usage.md](usage.md#sharing-a-view).

### Review packages

A review package (`.olvreview`) hands your findings to another person in one file.

1. Press Create review package on the Export tab.
2. Tick the annotations that are findings and the extras you want, such as the scan report, the scan files or a two-scan comparison, then press Create package.
3. The other person drops the file onto the window. The report and the findings can be read before any scan is open, and each file is checked against its recorded SHA-256.

A package is not encrypted. It holds the scan file names and every measurement in the session. Photos and PDFs added with Attach file on an annotation go into it unchanged, including any GPS position stored in a photo. What it holds is in [usage.md](usage.md#review-packages).

### Recovery

While recovery is on, your work is kept across a page reload, except work on 3D Tiles, which Save session keeps. The recovery notice names the scans it needs and offers Restore previous work once they are open. It does not bring back class changes or a flight path. Work is saved about a second after you pause and at least every 5 seconds while you work, so the last few seconds before a crash or reload may be missing. Work placed on the preview of a large LAS or LAZ is saved too. If the browser cannot keep the work, a message says why and offers Save session.

---

## Privacy

Files you open from your device are read and rendered in your browser and are not uploaded. There is no account and no telemetry. The app requests its own files (and the full offline copy if you ask for one), the datasets and samples you open, and, only when you run a location or area search in the public catalogue, Microsoft Planetary Computer and its signing service. None of these sends your scan or your measurements anywhere. A large file streamed from disk is indexed into browser storage on your own device, capped in size and cleared with your browser's site data. A compressed archive that holds more than 1 GiB is decompressed into the same storage, and that copy is deleted when the scan closes, or at the next start after a crash or a closed tab. See [PRIVACY.md](governance/PRIVACY.md).

---

## When something goes wrong

| Message or symptom | Cause | What to do |
|---|---|---|
| A measurement dot is red, or the number is faded | An endpoint is not on real data, or the coordinate system makes the figure unreliable. | Click the dot to see which, then move the endpoint or set the coordinate system. |
| Lengths do not look like metres, and dots are yellow | The scan has no coordinate system. glTF, GLB and E57 open in metres, as their specifications state. | For a PLY or OBJ phone scan, choose Local coordinates in metres or feet in the Inspector. |
| A PLY or OBJ scan lies on its side, or its heights look wrong | The file does not state which axis is up, and the points were read wrongly or do not show it. | Open Coordinate system in the right rail and set Up axis to Y up or Z up. |
| "No value to report" | The figure was withheld. | Read the reason; see *When there is no number*. |
| A text file's header is refused | The column names are ambiguous, state feet without saying which foot, or mix units. | Name US survey feet `usft` on all three columns, or convert the values to metres and name the columns x, y and z. |
| Coverage and Confidence are greyed out | No terrain run yet. | Run terrain analysis. |
| "Areas withheld: needs known units" | The horizontal scale is not resolved. | Assign a coordinate system with known units and run terrain again. |
| A terrain export reads Preview | The surface is not Good, or the coordinate system or vertical datum is unknown. | Read the reason; see *What the verdict means*. |
| A result is listed as Out of date | The clip box changed after the run. | Run terrain again, or put the clip back. |
| Auto-classify will not run | The scan already has classes, is streaming, is in degrees, or the background worker is unavailable and the scan has more than 1,000,000 points. | Use Fill unclassified points, or Clear classes first; load the whole file; reproject; or reload the page. |
| A KML or GeoJSON export is refused | The datum needs a shift to reach WGS 84, as NAD27 does. | Transform it with PROJ, GDAL or PDAL using the NADCON or NTv2 grids. |
| A KML or GeoJSON export, or Reproject, says that the coordinates are outside the UTM grid range | The file declares a UTM zone and its points are in another frame, such as a site grid near 0,0 or feet, or they lie south of 80° S or north of 84° N, or a KML or GeoJSON export includes a stray point such as a row of zeros. | Use the Inspector to set the coordinate system the points are in, or remove the stray point from the file. |
| A session opened but the scene is empty | A session holds neither the points nor the analysis. | Open the matching scan file, then run the analysis again. |
| A huge file is slow to appear | COPC and EPT stream detail-first, and a large LAZ shows a preview first. | Look around; the view sharpens as data arrives. |

---

## Where to read more

- [FEATURES.md](FEATURES.md): the main features, by area.
- [usage.md](usage.md): reference detail for each screen, measurements, terrain pages, classes, exports, sessions and embedding.
- [supported-formats.md](supported-formats.md): what opens, what is written, and the export rules.
- [limitations.md](limitations.md): current limits, with a link to the release's full known-limitations list.
- [FAQ.md](FAQ.md): common questions.
- [terrain-intelligence.md](terrain-intelligence.md), [terrain-flow-pulse.md](terrain-flow-pulse.md), [terrain-access.md](terrain-access.md) and [methods/](methods/): how the analyses work and what they claim.
