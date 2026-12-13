# Mobile browser support

OpenLiDARViewer opens compatible point-cloud and 3D scan files on phones and tablets, directly in a mobile browser, with a layout made for touch.

## Browsers expected to work

The app needs iOS or iPadOS 16.4 or later on an iPhone or iPad, for Safari and for every other browser there, since they all use WebKit. On an older version the 3D view cannot load. On Android, a current Chrome or Samsung Internet is needed.

Other mobile browsers with WebGL 2 should work. The viewer uses WebGPU when present and falls back to WebGL 2 otherwise. Touch gestures are tested only as synthesized events, not on a real device.

## Opening files on a phone

1. Save a compatible file to device storage or a cloud storage provider.
2. Open OpenLiDARViewer in a mobile browser.
3. Tap "Open scan" and pick the file.

## Recommended mobile scan workflow

When a scanning app offers a choice, export GLB or glTF for meshes, PLY for point clouds, OBJ, or XYZ or CSV for raw coordinates; LAS and LAZ also open. Export formats and the plans that include them differ between apps and change over time, so check the app's own documentation. Format notes are in [supported-formats.md](supported-formats.md#phone-and-mobile-scan-exports).

## The phone layout

The panels sit in a bottom sheet with Data, Tools, Analyse, Export and View tabs. The dock keeps Frame all, Measure, Inspect, Annotate and Commands in view, and the ••• button holds Save a snapshot, Analyse, Copy view link, Help and Close scan. The live probe is a hover tool, so it is not offered on touch screens. A strip of state readouts shows the dataset, coordinate system, vertical reference and basis. On a scan reduced to a display sample, the strip offers Export all N points, which a phone refuses when the file is too large for its memory, and it gives the reason. A denser reload is not offered on a phone or tablet.

## Tablets

A tablet counts as a touch layout when it has a touch screen at least 768 px wide and 600 px tall, a coarse primary pointer and no hover. A tablet with a trackpad attached still counts. On such a tablet the controls outside the rails, dock and dialogs are 44 px targets, and panel close buttons and Frame all are 48 px. The view cube grows to 144 px with 44 px circular buttons, a long label wraps instead of widening the button, and the cube moves to the right of the left rail while that rail is open.

## Touch navigation

- Drag with one finger to rotate.
- Pinch to zoom.
- Drag with two fingers to pan.
- Double tap to focus on a point where supported.

## Mobile measurement

Open Measure, pick a kind from the toolbar and tap points on the scan; the kinds are the desktop ones. Drag a placed point to move it, also while the shape is open. Clear removes measurements and Done exits. To move the view in the middle of a shape, tap Move view on the pill near the bottom of the screen: drags, pinches and two-finger pans then move the camera and taps place nothing. Tap it again to go on placing points. Finish on the pill ends a polyline, area, volume or profile, and a tap on the first vertex closes it.

While Measure or Inspect is active, a short instruction such as "Tap the second point" appears beside the tool, and screen readers are told each time it changes.

Measurements are intended for visual inspection and documentation workflows unless validated against survey-grade data and procedures.

## Mobile rendering

Eye Dome Lighting is off by default on phones and on the WebGL 2 backend, because it costs a full-screen pass. Switch it on from the Advanced panel of the Performance control in the header if your device handles it. Adaptive point sizing and antialiased points are on by default, as on desktop.

## Mobile performance tips

- Start with smaller GLB, glTF or PLY files.
- Expect a large cloud to open as a display sample.
- Close other browser tabs.
- Open very large LAS or LAZ datasets on a desktop.

## Exporting on a phone

Reports, sheets and images are built on the device and saved through the browser. On an iPhone, Safari shows a download prompt first; the file stays available for a minute while you choose where to save it. The sheet typefaces are kept for offline use once the app has been opened online. A georeferenced top-down image of a long, narrow scan is scaled down to fit what the phone browser can draw in one image, keeping its world file exact.

## Limitations

- Browser memory limits what loads; large files may fail or feel slow.
- An E57 file of about 900 MB or more is refused on every device.
- Measurements are not survey-grade by default.
