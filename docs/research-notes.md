# Research and development notes

OpenLiDARViewer started as an experiment in how far current browser technology can go in making LiDAR and point-cloud data easy to open.

## What the project investigates

The main question is how far a browser-only pipeline can go with real LiDAR datasets, without desktop GIS software. The rendering work is a lightweight path that targets WebGL and WebGPU from one code base, including the trade-offs of the WebGPU point primitive, with screen-space depth cueing (Eye Dome Lighting) written once as a node graph that compiles to both backends. The interaction work borrows navigation from games instead of GIS conventions, to make 3D data easier for newcomers to explore. The project also tests workflows that keep data on the device, with nothing uploaded, and tries to fit scan metadata, quality reporting, styling and measurement into one panel that a newcomer can follow.

Two practical threads run through this work: scan metadata and quality visualization (point count, extent, density, spacing, attribute coverage, and integrity diagnostics), and measurement inside point clouds for documentation and research.

## Why a browser

A browser viewer needs no installation or licence, works the same across operating systems, and keeps the data on the device. The cost is working inside browser memory and GPU limits.

## Scope

The project is a quick way to open, inspect, measure and present point clouds, and a testbed for spatial computing in the browser. It does not replace full GIS, photogrammetry, or survey-grade processing suites.

## Terrain complexity

The terrain stack computes two established geomorphometric descriptors, implemented from the primary literature. No third-party implementation was consulted.

- VRM (Sappington, Longshore & Thompson 2007, doi:10.2193/2005-723): slope-decoupled ruggedness in [0, 1] over a 3×3-cell window (ground-metre size always stated), dimensionless, reported as median + IQR. VRM separates ruggedness from steepness, which surface-area rugosity (Jenness 2004) and TRI-style measures conflate.
- TPI + six-class slope position (Weiss 2001): the neighbourhood radius targets ~10 m, clamped to 2 to 10 cells, with the achieved radius reported in cells and ground metres; TPI is in the grid's own Z units (stated), stdTPI and the classes are unit-free.

Both report median and IQR and a confidence derived from data support (valid fraction × window support). NoData windows shrink and never invent a neighbourhood. When scan density is below 4 pts/m² a cited caveat attaches (Münzinger et al. 2022, doi:10.1016/j.ufug.2022.127637: the reliability threshold; LaRue et al., doi:10.5281/zenodo.6463393: density-sensitivity evidence): the caveat warns and blocks nothing. Reports and export provenance record the metric name, window or radius in cells and ground units, Z units, the Horn slope/aspect convention, confidence and caveats, so a run's parameters can be reproduced.

## Measurement

Measurement is for visual inspection, not survey-grade use, unless it has been validated against survey-grade data and procedures.
