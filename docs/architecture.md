# Architecture

OpenLiDARViewer keeps one file per format and one file per concern. This page is a high-level map. The full reference is the [Developer Manual](developer-manual.md).

## Data flow

```
local source
   |
preflight (main thread):  read a small head slice -> sniff format
                          -> for LAS/LAZ, parse the header -> build a load plan
   |
   +-- eligible LAZ ----------------------------------------------+
   |     File -> parse worker -> ranged header and chunk table    |
   |     -> pooled chunk decode (worker pool)                     |
   |     -> bounded preview cloud, then the final cloud            |
   |                                                              |
   +-- ordinary LAS, PLY, E57, text formats -----------------------+
   |     whole-file read under the memory guard                   |
   |     -> Web Worker: decode per the plan (all / voxel / stride) |
   |     -> coordinate bridge -> voxel downsample when planned     |
   |                                                              |
   +-- heavy local LAS/LAZ, COPC, EPT -----------------------------+
         out-of-core index or hierarchical streaming
   |
PointCloud (normalized in-memory model)
   |
Viewer (WebGPU / WebGL 2)  ->  analysis modules  ->  Scan Intelligence panel
```

## Modules

File loading and format detection. A file reaches the viewer through a `PointCloudSource`, which separates where a cloud comes from from how it is decoded. `LocalFileSource` is a dropped or picked file; the streaming sources (COPC, EPT, the local out-of-core index) implement the same interface. `loadFile` runs a preflight on the main thread: it reads a 16 KB head slice, identifies the format from magic bytes (then the extension), parses the public header for LAS/LAZ, and reads the optional count line for PTS. An unsupported file fails here with a typed, categorised `LoadError` before the whole file is read, and a preload summary reports what was detected. An eligible LAZ is passed as a `File` to the long-lived parse worker, which reads the chunk table by range, decodes the compressed chunks on a worker pool and returns a bounded preview cloud before the final one, so the compressed file is never resident whole. Every other static format is read whole into one ArrayBuffer under the memory guard and passed to the same parse worker. A load reports staged progress and can be cancelled through an `AbortSignal`.

Load planning. For LAS/LAZ, `loadPlan` turns the header's point count and the file size into a plan: decode every point when the cloud is within the point budget, decode then voxel-reduce at a moderate overshoot, or, far over budget, stride-decode to a memory-safe intermediate (a stratified, jittered sample, `strideSample.ts`) and voxel-downsample that to the budget. The over-budget paths bound the decoded point arrays, and because each ends in the same voxel pass, the loaded cloud has uniform density without scan-line aliasing or flight-strip blocks. A memory estimate downgrades a load that would risk an out-of-memory crash to a sparser plan. A file above the whole-file ceiling is indexed into the out-of-core store instead, and COPC/EPT stream by hierarchy. `loadPlan` and `strideSample` are pure, unit-tested modules.

Point parsing. There is one loader per format (`loadLas`, `loadE57`, `loadPly`, `loadObj`, `loadGltf`, `loadXyz`, `loadPcd`, `loadPtx`, `loadPts`). `loaderRegistry.ts` maps each format to its decoder, and `formatInfo.ts` holds the lightweight format facts the preflight and UI need, which keeps the decoders out of the main bundle. LAS and LAZ records are decoded straight into the local coordinate frame, with the float64 arithmetic done before the float32 store, so no intermediate global-coordinate pass is needed. LAZ is decompressed with the `laz-perf` WASM module, instantiated once and reused. E57 is parsed by a TypeScript module set under `io/e57/` (header de-paging, a minimal XML reader and a `CompressedVector` binary decoder); `loadE57` merges multi-scan files and applies each scan's pose. PCD is decoded through three.js's `PCDLoader` (ASCII, binary and binary-compressed). PTX applies each scan block's pose matrix and records the scanner origin. PTS, XYZ and CSV are decoded through a chunked text reader (`textChunkReader.ts`) that walks the bytes in fixed-size chunks, so decoding builds no second whole-file copy as strings.

COPC and EPT streaming. Hierarchical formats use a separate pipeline; it and the static loaders never call each other. A `RangeSource` (`io/range/`) answers byte-range reads (local `File.slice`, or `HttpRangeSource` for remote COPC). `StreamingPointCloud` (COPC) and `EptStreamingPointCloud` (EPT) both implement `StreamingSource`, so the scheduler, renderer, picking and tools do not see which format is streaming. COPC opens with partial reads of the LAS 1.4 header and `info` VLR plus the octree hierarchy of 32-byte entries; EPT reads the `ept.json` manifest and a hierarchy of small JSON files (capped to bound hostile inputs). A view-dependent `StreamingScheduler` (three.js-free, fed a plain view-projection matrix) frustum-culls, scores nodes coarse-first, enforces a point budget, and dispatches decodes through a memory-pressure gate that bounds residency under sustained dispatch (tested against the 1B-point synthetic stress tier in `docs/benchmarks.md`). COPC chunks decompress in a dedicated worker through laz-perf's per-chunk decoder; EPT dispatches on `dataType` to a schema-driven binary decoder or a per-tile LAZ decoder using the same cached laz-perf WASM. A `StreamingCache` bounds compressed-chunk memory with an LRU, and `StreamingRenderer` draws each resident node with the instanced-quad mesh a static cloud uses, so Eye Dome Lighting, the colour modes and both backends apply unchanged. Picking on a streaming cloud uses the pure `selectStreamingPick` helper, which applies resident-only, angular-fair and refinement-aware rules to the Viewer-side prune output. The scheduler, octrees, cache, scoring, pick selection and EPT URL validation are unit-tested in isolation; worker decode is verified against a real COPC file and a synthetic EPT fixture. See [`streaming.md`](streaming.md) and [`benchmarks.md`](benchmarks.md).

PDF Report Engine. Export → Scan report (PDF) turns the working state into a multi-page technical report. `src/report/` is pure (no DOM, no three.js): typed `ReportInputs`, three templates (Survey Summary, Technical Report, Scan QA), section builders for dataset summary, annotations, measurements and visuals, an asset composer that maps runtime state to the typed inputs, and a pdf-lib renderer. The module and pdf-lib (~150 KB) load lazily behind `loadReportEngine()`; the chunk-emission guard in `vite.config.ts` fails the build if either enters the initial bundle.

Coordinate bridge. UTM-scale coordinates overflow 32-bit floats, so every cloud is recentred about an integer origin, with the subtraction done in float64 before the float32 downcast.

Render buffers. Each point is a camera-facing instanced quad with a controllable size on both the WebGPU and WebGL 2 backends. A circular alpha mask with alpha-to-coverage draws a round, antialiased dot, and the point size is fixed or scaled with camera distance.

Voxel downsampling. Clouds above the point budget are reduced on a voxel grid. The Detail control reports the `shown / total` count.

Visualization modes. `colorModes` derives per-point RGB from height, intensity or classification, passes stored RGB through, or maps surface-normal direction.

Eye Dome Lighting. When enabled, the scene renders into a `three/tsl` post-processing `pass`, and an EDL node darkens depth discontinuities by comparing each pixel's depth with its screen-space neighbours. The node graph compiles to both backends. The pure, unit-tested `edl.ts` mirrors the depth maths, and `pointStyle.ts` the adaptive point-size curve.

Navigation. `NavController` owns the orbit, walk and fly modes, keyboard input, pointer-lock mouse-look and the eased camera tweens. The movement maths is a separate pure, unit-tested module.

Measurement. The toolkit (`render/measure/`) supports nine kinds: distance, polyline, area, height, angle, slope, profile, box and volume. Geometry, value formatting, session serialization and label layout are pure, unit-tested modules with no three.js or DOM dependency. A controller picks points by ray, supports drag editing, and draws markers, lines, polygons and non-overlapping labels as an SVG overlay that works on both backends.

Inspection. The inspect tool picks the nearest point to a ray and shows its real-world coordinates and attributes (including LAS return number, point source ID and GPS time) in a floating card. The picked-point data shape and its clipboard and JSON forms are in a pure, unit-tested module. The live probe reuses the picker and data shape for a hover readout.

Annotations. The annotation layer (`render/annotate/`) follows the measurement toolkit: a pure, unit-tested data model and session schema, a controller that owns the list, selection and a bounded undo history, and a persistent-element SVG overlay with one marker group per annotation, so hundreds of markers add no per-frame cost. An annotation can store the camera viewpoint it was placed from and link to a measurement; the Annotations panel sorts, searches and revisits the list.

Scan Intelligence. The analysis modules (`healthCheck`, `scanReport`) are pure functions over a `PointCloud` that return rows without touching the renderer. New modules register through an open API.

Export. Pure serializers write a `PointCloud` as PLY, OBJ, XYZ or CSV text, and the converter writes LAS 1.2, LAS 1.4 and ASC.

## Layering rule

`src/io/` owns one format or concern per file. `Viewer.ts` owns all three.js state. Analysis modules consume `PointCloud` only and never import the renderer. The algorithmic core is test-first with Vitest, and the renderer and worker are covered by Playwright.
