# FAQ

Can I view LAS / LAZ / COPC files in the browser?
Yes. Drag a `.las`, `.laz`, or `.copc.laz` onto [app.openlidarviewer.org](https://app.openlidarviewer.org/), or enter a remote COPC / `ept.json` URL in the Open from URL field. No install, no plugin.

Is my data uploaded anywhere?
No. Files from your device are read and rendered locally and are not uploaded. The app requests its own files, any remote dataset or sample you open, and, only when you run a location or area search, the public LiDAR catalogue (Microsoft Planetary Computer). The full list is in [PRIVACY.md](governance/PRIVACY.md).

What's the largest scan it can open?
Most local files are bounded by browser memory and the GPU. A very large uncompressed LAS or chunked LAZ is indexed into browser storage and streamed, and reopening the same file reuses that index. The browser may clear it. When storage is too small, an evenly spread sample of the file opens instead and says so.

For anything else too large, stream it as COPC or EPT, or convert it with PDAL or Entwine. Streaming loads only the set the camera needs.

Which formats are supported?
For static loads, LAS / LAZ (and a gzipped `.las.gz`), PLY, OBJ, PCD, PTX, PTS, XYZ / CSV / ASC / TXT, E57, glTF / GLB and a single 3D Tiles `.pnts` tile; for streaming: COPC, EPT, a 3D Tiles PNTS tileset, and a very large uncompressed LAS or chunked LAZ indexed out of core. A ZIP or tar archive that holds one LAS, LAZ or COPC file opens as that file. See [Formats & requirements](FEATURES.md#formats--requirements).

Is it survey-grade?
No. Measurements and quality grades describe the data you loaded; they are not a survey-grade certification. Check against ground control where accuracy matters.

Does it need WebGPU?
No. WebGPU is the primary path and it falls back to WebGL 2 automatically.

## Limitations in brief

OpenLiDARViewer is a viewer. It does not replace a GIS or survey-grade processing software. Analysis and comparison use each scan in its own frame and do not reproject.

- Large files are limited by browser memory and GPU performance; some formats need preprocessing or conversion before they load, and the list of supported formats still changes between releases.
- Metric figures are withheld when the CRS linear unit is unconfirmed; extents are shown in the source unit.
- A scan is reprojected only on export, in the Export tab and the batch converter. That transforms X and Y, applies no vertical-datum shift, and refuses NAD27. A GeoTIFF image layer is reprojected onto the scan's CRS for display.
- Classification visualization depends on attributes present in the file.
- Very large datasets stream as COPC or EPT, and a very large LAS or LAZ is indexed into browser storage; other huge formats may still need tiling or downsampling.
- WebGPU feature support varies by browser, with the WebGL 2 fallback used otherwise. Eye Dome Lighting is a screen-space depth cue, not physically-based lighting, and is off by default on the WebGL 2 fallback and on mobile.

Full detail is in [`docs/limitations.md`](limitations.md).

## Project and research

OpenLiDARViewer started as an experiment in opening LiDAR and point-cloud data in a browser with nothing to install. The research side looks at WebGL and WebGPU rendering pipelines and at interaction with 3D data, including game-style navigation for technical inspection and workflows that keep files on the user's machine. The goal is a quick way to open a point cloud, look around it and measure it, and then present what you found. See [`docs/research-notes.md`](research-notes.md).

### Help test OpenLiDARViewer

OpenLiDARViewer improves through feedback from people who work with point clouds day to day: GIS, drone mapping, terrain analysis, hydrology, surveying, web mapping. Open a workflow you already know, on the live demo or a local build. Use one of your own authorised files, compare the values you care about against the tool you normally trust, and say what worked and what failed or was unclear.

The quick report takes five to ten minutes. A longer comparison against a reference tool (metadata, CRS, units, elevations, measurements, terrain products) is optional. Participation is voluntary and unpaid. Please do not submit confidential, restricted, or personal information, and do not send source datasets you are not free to redistribute. A report of a single failed file or unexpected warning is still useful, and so is a screenshot of one confusing screen. Email what you found to <info@aurtech.mx>.
