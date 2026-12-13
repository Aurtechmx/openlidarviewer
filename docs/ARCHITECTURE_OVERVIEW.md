# Architecture overview

How OpenLiDARViewer loads, renders and analyses a scan, in brief. The detail is in [architecture.md](architecture.md) and the [Developer Manual](developer-manual.md).

<details>
<summary><b>How it works</b></summary>

1. You load a dataset by dropping a file, or with "Launch a sample", which streams the swissSURFACE3D sample (87.9 MB) over the network.
2. The format is detected from the file's magic bytes first, then its extension.
3. The file is parsed off the main thread, inside a Web Worker.
4. Point positions and attributes are decoded. Large georeferenced coordinates are recentered in double precision before the float32 downcast.
5. Clouds above the point budget are stride-decoded or voxel-downsampled, and the Detail control shows the `shown / total` count.
6. The cloud renders through a WebGPU or WebGL 2 pipeline built on three.js; Eye Dome Lighting adds screen-space depth shading as a post-processing pass.
7. Color modes map height, intensity, classification, RGB, or surface-normal direction onto the points, sized adaptively with distance.
8. You explore with Orbit, Walk, or Fly navigation.
9. The scan report summarizes the dataset, and the measurement toolkit takes its measurements.
10. You save viewpoints and export snapshots, re-exported point data, or a JSON measurement session.
</details>

<details>
<summary><b>Technology stack</b></summary>

- TypeScript in strict mode, across the IO, model, and render layers
- three.js (`three/webgpu`), a WebGPU renderer with a WebGL 2 fallback
- A `three/tsl` node-graph post-processing pipeline (Eye Dome Lighting) that targets both backends from one shader description
- loaders.gl and laz-perf (WASM) for mesh and LAZ parsing, plus a from-scratch TypeScript E57 parser
- Vite for the build and dev server, with Web Worker and WASM handling
- Vitest and Playwright for unit and end-to-end tests
- A client-side, local-first pipeline with no backend
</details>

<details>
<summary><b>Architecture</b></summary>

OpenLiDARViewer is modular, with one file per format and one file per concern. Loading and parsing, the coordinate bridge and render-buffer generation each sit in their own modules. Color modes, navigation, measurement, the scan report and export are separate subsystems as well. See [`docs/architecture.md`](architecture.md) and the [Developer Manual](developer-manual.md).
</details>

<details>
<summary><b>Performance notes</b></summary>

Point count, browser memory and GPU capability matter most for performance. A LAS/LAZ file is planned from its header before it is read: a cloud above the device's point budget (roughly 3M points on a capable desktop, less on weaker hardware) loads at reduced density, with a memory guard, staged progress and a cancellable load. COPC, EPT and very large LAS/LAZ stream only what is visible. The Detail readout shows the `shown / total` count.

COPC streaming (local and remote) uses a view-dependent scheduler, hierarchy-aware eviction, a dispatch-pressure gate that bounds residency under 1B-synthetic-point stress, and picking against actively refining clouds. EPT streams through the same scheduler.

For real-world figures (a 9.6M-point drone LAZ survey and a 55K-point phone scan, both from one drag-and-drop) see [`docs/benchmarks.md`](benchmarks.md), [`docs/performance.md`](performance.md), and [`docs/streaming.md`](streaming.md).
</details>
