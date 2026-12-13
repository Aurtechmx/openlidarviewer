# Performance

OpenLiDARViewer runs in the browser and depends on modern GPU-accelerated web rendering. Performance varies with the dataset and the device.

## What performance depends on

Point count, browser memory and GPU capability matter most. Point size, rendering detail and the color mode in use change the per-frame cost, and the file format and how the data was prepared change the load cost.

## System requirements

Use a modern Chromium-based browser (Chrome or Edge) with WebGL 2.0 support and hardware acceleration enabled. WebGPU is used automatically where it is available.

| Component | Minimum | Recommended |
|---|---|---|
| CPU | Modern dual-core processor | Quad-core or better |
| RAM | 8 GB | 16 GB or more |
| GPU | Integrated GPU with WebGL 2.0 | Dedicated GPU, or a modern integrated GPU |
| Browser | WebGL 2.0 compatible | WebGL 2.0 and WebGPU-capable |
| Storage | Space for local scan files | SSD recommended for large datasets |

## Dataset size

Small point clouds work on most modern laptops, and medium datasets benefit from 16 GB of RAM and a modern GPU. Very large datasets are best opened as COPC or EPT, which stream only what the current view needs. Other formats above the device's point budget (roughly 3M points on a capable desktop, less on weaker hardware) are downsampled on load; see *Loading large files* below. The Detail control always shows the `shown / total` count. Browser memory can still limit extremely large scans in any format.

## Loading large files

How a local file is read depends on its format. An eligible LAZ is read by range and decoded across a pool of workers, and a bounded preview is drawn while the decode continues. An ordinary LAS, and every other static format, is read whole under the memory guard. A cloud within the point budget is decoded in full. A cloud over budget is sampled evenly and voxel-downsampled to the budget, so its density stays uniform, with no scan-line or flight-strip patterns. A file too large for the whole-file path, a large uncompressed LAS or chunked LAZ, is indexed into browser storage and streamed, and COPC and EPT sources stream by hierarchy.

Before any large allocation, the load estimates the memory it will need. If that is risky for the device, it automatically falls back to a sparser load and says so in the status toast.

The load reports staged progress (detecting format, reading, decoding with a live point counter, optimizing, rendering) and can be cancelled at any point from the Cancel control on the progress toast. Adding `?debug=1` to the URL logs a per-stage timing breakdown to the browser console.

## Rendering backend

The viewer uses WebGPU when the browser supports it and falls back to WebGL 2 otherwise; the bottom-right indicator shows which. The device-pixel ratio is capped at 2, which bounds the render cost on high-density displays.

## Eye Dome Lighting

Eye Dome Lighting adds one full-screen pass that samples scene depth, a fixed cost independent of point count. It is on by default on desktop WebGPU and off on the WebGL 2 fallback and on phones. Toggle it from the Performance control in the header (Advanced); the Rendering section's slider sets its strength.

## Browser settings

Enable hardware acceleration and close unneeded tabs when loading large point clouds. Use the detail and point-size controls for heavy datasets, and prefer tiled or downsampled files for very large scans.

## Benchmarks

Real-world figures (a 9.6 M-point drone LAZ survey and a 55 K-point phone scan, both opened from one drag-and-drop on a 2023 laptop (M3 Max)) are recorded in [`benchmarks.md`](benchmarks.md), alongside synthetic streaming tests up to 1 billion points. Hardware, browser, dataset, and the rendering detail you pick all change the numbers; the published figures are field observations, not a formal benchmark suite.

## Mobile performance

Mobile devices have stricter memory and GPU limits than desktop systems. On a phone or tablet:

- Use the Speed, Faster or Balanced setting of the Performance control.
- Open heavy drone LiDAR datasets on a desktop.

More tips are in [mobile-browser-support.md](mobile-browser-support.md#mobile-performance-tips).
