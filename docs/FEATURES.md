# Features

The main features of OpenLiDARViewer, by area. The [usage guide](usage.md) describes every tool. The [README](../README.md) gives the summary.

<details>
<summary><b>Core viewer</b></summary>

- Browser-based point-cloud visualization, no install
- Local-first scan inspection, nothing is uploaded
- WebGPU rendering with an automatic WebGL 2 fallback
- Import: LAS (also gzipped as `.las.gz`), LAZ, E57, PLY, OBJ, GLB, GLTF, XYZ, CSV, ASC, TXT, PCD, PTX, PTS, and 3D Tiles
- Export: LAS (1.2 / 1.4), LAZ, gzipped LAS (`.las.gz`), XYZ, ASC, PLY, OBJ, CSV, and PNG snapshots
- Fast loading of large LAS/LAZ surveys within the point budget, with staged progress and Cancel
- Chunked, bounded-memory reading of large text point clouds (XYZ, CSV, PTS); a survey too large for the device loads at a lower density
- A summary card for every file that opens, and load-error messages grouped by cause
- Large georeferenced (UTM-scale) coordinates kept precise
</details>

<details>
<summary><b>Streaming</b></summary>

- A COPC `.copc.laz` file, on disk or hosted at a URL, opens through progressive, octree-based, view-dependent streaming with worker-based decoding and bounded memory, never a full-file load. A remote scan opens from the start screen's Open from URL field or a shareable `?copc=<url>` deep link; the deep link asks for confirmation naming the host before anything is requested
- EPT (Entwine Point Tile) streaming by URL, `binary` and `laszip` tiles
- 3D Tiles / `.pnts`: a single `.pnts` tile opens as a point cloud. It opens with its colour, placed in its own coordinates
- 3D Tiles / `tileset.json`: a 3D Tiles 1.0 or 1.1 point-cloud (PNTS) tileset streams from a URL like COPC and EPT, including implicit tiling, external child tilesets and both refinement modes. Draco-compressed point tiles stream and state their position quantisation step; mesh content is refused. See [`docs/supported-formats.md`](supported-formats.md) for the supported subset
- A curated catalog of three checked public COPC datasets
- Find surveys for this area: US 3DEP COPC tiles that meet a GeoJSON outline or a drawn area, in a range of days (preview; see [`docs/methods/survey-area-search.md`](methods/survey-area-search.md))
- Remote URLs on a local or private network are refused. An EPT hierarchy of more than 2,000,000 nodes is read only up to that point, and a COPC data node above 128 MiB is dropped

See [`docs/streaming.md`](streaming.md) and [`docs/copc.md`](copc.md).
</details>

<details>
<summary><b>Navigation & camera</b></summary>

Move through a scan as in a 3D game.

- Orbit, Walk, Fly, and Pan (hand-tool) modes with WASD movement and mouse-look
- Camera presets (Top, Iso, Oblique, Planar): one-click jumps that frame the cloud from a known angle
- A navigation bar with the Orbit, Walk, Fly and Pan control and a More menu for the six axis views
- Saved, renamable camera views for repeatable inspection
- Shareable view links: Copy view link reproduces the current view (camera, colour mode, point sizing); no scan data is shared, the recipient still needs the same file
- Movement speed scales with the size of the loaded scan

| Control | Action |
|---|---|
| W / A / S / D | Move through the scan |
| Mouse | Look around (click the scan to capture the cursor) |
| Shift | Move faster |
| Space | Move up |
| C / Ctrl | Move down |
| Esc | Release the cursor |
| R | Reset / re-frame the view |
| F | Focus on the point at the centre of the view |
| 1 / 2 / 3 / 4 | Orbit / Walk / Fly / Pan mode |
| G | Toggle the Pan (hand) tool |
| Middle-drag | Pan the view in any mode |
| Double-click | Fly to the clicked point |

Orbit suits inspecting an area from the outside, Pan is the 1:1 hand tool, Walk suits interiors and street-level scans, and Fly suits drone LiDAR, terrain, and wide-area scans. Full detail is in [`docs/navigation.md`](navigation.md).
</details>

<details>
<summary><b>Rendering</b></summary>

Rendering adds depth cues so a cloud reads as a surface.

- Eye Dome Lighting (EDL): screen-space depth shading that darkens depth discontinuities so edges, ridges, and near/far structure become legible. It has strength, radius, and three named presets (Subtle / Balanced / Inspection). On by default on desktop WebGPU, off by default on the WebGL 2 fallback and on mobile, where it can still be switched on
- Hillshade relief overlay from the terrain surface model for topographic readability
- Soft splat rendering: Classic round points, Soft splats, or Inspection mode with density-aware radius
- Adaptive or fixed point sizing, round antialiased points, and a Detail control that shows the `shown / total` count
- Height, intensity, classification, RGB, and surface-normal colour modes, picked automatically per file
- Percentile-clipped height mode with a 5/95 default and the Viridis palette by default; Turbo and the other palettes are selectable
- HDR sky presets: Studio Dark, Blueprint, Survey Light, Terrain, Black
</details>

<details>
<summary><b>Visuals Studio</b></summary>

- A unified Inspector section with three chip rails (Colour Mode, RGB Preset, Sky / EDL) that re-style the scan without leaving the panel
- RGB appearance presets (Natural, Photoreal, Drone RGB, Mobile LiDAR, Survey, High Contrast), each tuning gamma, contrast, saturation, and exposure
- White balance (temperature + tint) with an Auto-balance assist, available on streamed COPC scans
- Patch view at the inspector cursor: a flattened view of the point's neighbourhood
</details>

<details>
<summary><b>Measurement & analysis</b></summary>

Open the Measure tool, pick a kind from the toolbar, and place points directly on the scan. Ten tools are available.

| Tool | What it measures |
|---|---|
| Distance | Straight-line distance between a pair of points |
| Polyline | Total length of a multi-segment path |
| Area | Polygon area, both true in-plane and horizontal (map-projected) |
| Height | Vertical difference between a pair of points |
| Angle | The angle at a vertex between two arms |
| Slope | Rise, run, slope angle, and grade percentage between a pair of points |
| Profile | Cross-section between a pair of points: 3D length, horizontal distance, vertical drop, and grade |
| Box | An axis-aligned box from two opposite corners: width, depth, height, and volume |
| Volume | Cut and fill against a base level, inside a polygon |
| Lasso volume | Cut and fill inside a shape drawn freehand over the view |

- Every measurement is editable: drag a point, undo the last point while placing, rename, or clear. Placed measurements list in a compact panel and persist for the session. One toggle switches all readouts between metric and imperial. The set saves to a `.olvsession` file and re-imports later
- Cross-section profile renders a height-vs-distance chart strip under the row, 280 px tall by default and resizable from 160 px to 640 px so the curve reads at deliverable size
- Volume (cut / fill) against a polygon or 3D lasso. Crossed or empty shapes are refused, and a partly loaded stream is flagged
- Classification editor: paint a class id over a lassoed selection and write the result back to LAS
- Density heatmap overlay for coverage QA, box clipping / slicing for interactive cross-cuts, and measurement chains that combine placed measurements as sum / difference / ratio
- A scan report in the right rail with point count, dimensions, density, spacing, attributes, and an Advanced report of integrity diagnostics
- A Dataset Intelligence card (header-derived Point Density, Terrain Complexity, Ground Visibility, Streaming Coverage, Terrain Confidence) that leaves a row blank when no signal is available
- Point inspection: click a point to read its coordinates and attributes (LAS return number, point source ID, GPS time, and UTM + lat/lon when a CRS is known) and the single-value Extra Bytes fields of a LAS, LAZ or COPC point, with one-click copy, or hover with the live probe for a click-free readout
- Capture provenance from LAS/LAZ and E57 headers (sensor, source software, date), shown in the Scan Report when the file carries it

Measurement is meant for visual inspection and research, not survey-grade use. OLV makes no survey-grade claim; if accuracy matters, check against ground control using your own procedures.
</details>

<details>
<summary><b>Terrain Intelligence & Contour Studio</b></summary>

Every terrain result states its coverage (full, sampled or the resident streaming set), its source and analysed point counts, a 0-100 confidence and its warnings, so a result read from part of a cloud never implies full-cloud certainty.

The Analyse panel runs a confidence-aware DTM and contour pipeline: ground classification, a gridded DTM with per-cell confidence and hold-out RMSE, surface models (DSM, canopy height, slope, hillshade), a Terrain Assessment verdict, evidence-graded contour export (GeoJSON, SVG, DXF), a printable map sheet and a georeferenced DEM package (ASCII Grid + GeoTIFF). Ground classification is heuristic and not survey-grade. Treat terrain products as export-ready only when the Terrain Assessment reads Good, and as preview otherwise. The Dataset Intelligence card in the Inspector is a lighter, header-only summary.

Contour Studio turns an analysed scan into a contour deliverable. Pick a purpose (Engineering Plan, Survey Review, Terrain Research, Presentation Map or Custom); it sets presentation defaults only. Analytical contours are exact isolines of the grid; cartographic contours are smoothed for legibility and never labelled exact. Every export passes one evidence gate: blocked products return a diagnostic, exploratory ones are watermarked. Exports include GeoJSON, DXF and SVG contours, a map-sheet PDF, a DEM package, a terrain report and a ZIP with SHA256SUMS. Accuracy figures are internal hold-out only, and no output is survey-grade or certified.

See [`docs/terrain-intelligence.md`](terrain-intelligence.md), [`docs/validation/terrain-validation-matrix.md`](validation/terrain-validation-matrix.md), and [`docs/contour-studio.md`](contour-studio.md).
</details>

<details>
<summary><b>Annotation, sessions & reporting</b></summary>

- Annotations are categorised, titled markers with notes. You can browse and search them, and each one captures the camera viewpoint; undo and redo cover every edit. The panel and the PDF report open with a grouping summary (totals, per-category counts, and how many areas the notes fall across)
- Inspection sessions: save measurements, annotations, and named views to one `.olvsession` file and reload them later
- The workflow recorder records and replays `.olvworkflow` files of camera moves and tool actions. Its settings cover the file format, save destination and start/stop shortcut. Replay has its own speed and loop options, recording can start after a countdown, and you choose which action families are captured. It records actions only, never scan data, so a recipient needs the same scan open to replay
- Multi-page PDF technical reports: three built-in templates (Survey Summary, Technical Report, Scan QA), with optional branding (organisation, author, logo and accent colour) and figures in the chosen metric or imperial units
- Visual Export Studio: view capture (a top-down orthographic image when the scan can be georeferenced), height map, intensity, classification, depth, normal, and contour map exports
- Screenshot export that burns in placed measurements and annotations as inspection evidence
</details>

<details>
<summary><b>Interface & accessibility</b></summary>

- Interface themes (Blue, Field, High contrast) with a persisted preference
- A colourblind-safe (Okabe-Ito) classification palette, toggled from the Classes panel, so ground, vegetation, buildings, and water stay distinguishable under the common colour-vision deficiencies
- Command palette (`Cmd-K` / `Ctrl-K`) for keyboard-first access to every tool, mode, theme, and export
- Searchable shortcut sheet (`?`) listing every keybinding, plus a built-in help overlay
- An onboarding tour through the empty state, tool dock, and Inspector
- Touch gestures for rotate, pinch and pan, with an optional 3-finger zoom
- A phone bottom sheet with Data, Tools, Analyse, Export and View tabs that opens to peek, half or full height, and an overflow "More" disclosure on the tool dock so the primary row stays one-handed
</details>

<details>
<summary><b>Multi-scan & embed</b></summary>

- Open multiple scans as layers, or close the current scan from the tool dock to start fresh with another
- An embed mode for `<iframe>` use (`?embed=1`), with a `postMessage` bridge that checks every message before acting on it. On a host that cannot send headers, the viewer's own frame guard blocks cross-origin embedding unless the deployer listed the parent origin at build time; see the [embed reference](usage.md#embed-reference)
- Developer diagnostics: a live performance overlay (`?debug=1`) and a structured benchmark mode (`?benchmark=1`)
</details>

## Formats & requirements

Import: `LAS`, `LAZ`, `.las.gz`, `E57`, `PLY`, `OBJ`, `GLB`, `GLTF`, `XYZ`, `CSV`, `ASC`, `TXT`, `PCD`, `PTX`, `PTS`, and 3D Tiles (`.pnts` or a tileset).
Export: `LAS` (1.2 / 1.4), `LAZ`, `.las.gz`, `XYZ`, `ASC`, `PLY`, `OBJ`, `CSV`, and `PNG` snapshots.

For large datasets, stream COPC (`.copc.laz`) or EPT (`ept.json`), which load progressively with bounded memory. For lightweight sharing, use PLY or GLB.

<details>
<summary><b>Format matrix and compatibility notes</b></summary>

OLV reads phone and mobile scan exports (PLY, OBJ, GLB/GLTF; `USDZ` needs conversion first), terrestrial laser-scanner data (E57, PTX, PTS), georeferenced drone LiDAR (LAS/LAZ) and PCD in all three encodings. E57 support is a tested subset; no conformance to ASTM E2807 is claimed. Large COPC datasets stream progressively from disk or a URL, and EPT datasets from a URL, with bounded memory.

Format support depends on the device (browser memory, GPU capacity) and on the data: its size, how it was preprocessed, and how complete OLV's reader for that format is. The per-format detail, including scanner and app compatibility, is the format matrix in [`docs/supported-formats.md`](supported-formats.md).
</details>

<details>
<summary><b>System requirements</b></summary>

OpenLiDARViewer needs a browser with WebGL 2.0 and hardware acceleration; performance depends on the dataset and the device. A Chromium-based browser (Chrome, Edge, Brave) is recommended. WebGPU is used automatically where available, with WebGL 2 as the fallback. Per-browser details are in [mobile-browser-support.md](mobile-browser-support.md) and [performance.md](performance.md).

| Component | Minimum | Recommended |
|---|---|---|
| CPU | Modern dual-core | Quad-core or better |
| RAM | 8 GB | 16 GB or more |
| GPU | Integrated GPU with WebGL 2.0 | Dedicated GPU, or a modern integrated GPU |
| Browser | WebGL 2.0 compatible, at or above the versions below | WebGL 2.0 and WebGPU-capable |

| Browser | Runs from | Full layout from |
|---|---|---|
| Safari on macOS, iOS and iPadOS (every browser on iPhone and iPad uses it) | 16.4 | 16.4 |
| Chrome, Edge, Brave and other Chromium browsers, including on Android | 98 | 111 |
| Firefox | 114 | 121 |

An older browser shows a message that it is too old. Below the full-layout versions the app runs, but some colours and collapsing panels fall back to plainer styling.

Very large datasets are best handled as COPC or EPT; other very large formats may need downsampling or preprocessing. See [`docs/copc.md`](copc.md) and [`docs/performance.md`](performance.md).
</details>

<details>
<summary><b>Mobile browser support</b></summary>

OpenLiDARViewer includes a mobile-friendly interface for opening compatible point-cloud and 3D scan files from phones and tablets. On mobile: files open from the device file picker or a cloud file provider, the panels sit in a bottom sheet, navigation uses touch gestures, measurement uses tap-based point selection, and rendering defaults to a mobile-safe performance mode.

A typical workflow: export a scan from a phone scanning app as GLB/GLTF, OBJ or PLY, open OpenLiDARViewer in a mobile browser, tap "Open scan," then inspect, measure and export. Export options differ between apps, and some need a paid plan.

On mobile, the browser, GPU and memory set the ceiling, and file size and point count decide how close a scan gets to it. Very large datasets may require desktop hardware, downsampling, tiling, or optimized formats. Full detail is in [`docs/mobile-browser-support.md`](mobile-browser-support.md).
</details>

## Using the viewer

```bash
git clone https://github.com/Aurtechmx/openlidarviewer.git
cd openlidarviewer
npm install
npm run dev
```

Open the local URL it prints, then drop a scan onto the page, or press "Launch a sample", which streams the swissSURFACE3D sample (87.9 MB) over the network. To build for static hosting (any static host or CDN, since the build is plain files):

```bash
npm run build
npm run preview
```

<details>
<summary><b>First steps</b></summary>

1. Open the app in a modern WebGL/WebGPU-capable browser.
2. Drop a compatible point-cloud file onto the page.
3. Choose a colour mode: Height, Intensity or Classification, or RGB and Normal where the file carries them.
4. Adjust point size and rendering detail.
5. Navigate with Orbit, Walk, or Fly mode.
6. Read the scan report in the right rail for dataset metadata and quality.
7. Measure distance, polyline, area, height, angle, slope, or cross-section profile inside the point cloud.
8. Annotate points of interest with categorised notes, and inspect or probe individual points.
9. Save viewpoints for repeated inspection.
10. Export a PNG snapshot, re-export the cloud as PLY, OBJ, XYZ, or CSV, or save the full working state as a `.olvsession` package.
11. Close the scan (Close scan in the tool dock) to return to the start and open another.

Each step is covered in more detail in the [user guide](USER_GUIDE.md).
</details>

<details>
<summary><b>Recommended workflows</b></summary>

Each assumes a single drag-and-drop or URL open, with everything happening locally in the browser.

- Large streaming dataset review. Open COPC (`.copc.laz`) from a local file or a URL, or EPT (`ept.json`) from a URL. Navigate at interactive frame rates against datasets far larger than browser memory; only what the view needs is loaded.
- Inspection reporting. Annotate defects and points of interest, measure distances / areas / slopes / angles / profiles, then export a multi-page PDF report (cover, dataset summary, embedded image exports, annotations, measurements, technical notes). There are three templates, and each takes optional branding with a logo and accent colour.
- Terrain analysis. Run the terrain analysis on drone LiDAR for a graded bare-earth DTM, then make contours and a map sheet in Contour Studio, trace drainage with Flow Pulse, or screen a route with Terrain Access. Cross-section profiles report 3D length, horizontal distance, vertical drop, and grade across any two picked points.
- Classification QA. Export classification maps, toggle the colour mode to highlight specific classes, place annotations on misclassified regions, and save the working state to an `.olvsession` file to reopen later.
- Mobile scan review. Open lightweight datasets (`.glb`, `.ply`, `.obj` from a phone scanning app) on tablets or phones. The viewer adapts rendering detail and EDL defaults for weaker GPUs so a phone scan is readable from the first frame.
</details>
