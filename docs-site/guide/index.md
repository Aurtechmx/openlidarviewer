---
title: Quickstart
---

# Quickstart

OpenLiDARViewer opens LiDAR and point-cloud datasets straight in the browser, with no install and no account. Local files are read and rendered on your own machine and are not uploaded.

## Open a file in the hosted app

Open [app.openlidarviewer.org](https://app.openlidarviewer.org/), then drag a `.las`, `.laz`, or `.copc.laz` file onto the page, or enter a remote COPC, `ept.json`, or 3D Tiles `tileset.json` URL in the Open from URL field.

From there, the [User guide](./user-guide) walks through each task step by step. It assumes no GIS background.

## Run it locally

The viewer is a static site; a local checkout needs Node `^22.18.0` or `>=24.11.0` (the `engines` field in `package.json`):

```bash
git clone https://github.com/aurtechmx/openlidarviewer.git
cd openlidarviewer
npm install
npm run dev
```

Open the local URL it prints, then drop a scan onto the page or press "Launch a sample", which streams the swissSURFACE3D sample (87.9 MB) over the network. To build for static hosting (any static host or CDN: the build is plain files):

```bash
npm run build
npm run preview
```

## Reporting a problem

If a file will not open, a warning looks wrong or a screen is confusing, email <info@aurtech.mx> with a short description of each problem, and a screenshot if it helps.

## Where next

- [Navigation](./navigation): Orbit, Walk, Fly, and Pan, with the full key reference
- [Measurement & analysis](./measurement-analysis): the nine measurement tools, annotations, inspection, and exports
- [Terrain intelligence](./terrain-intelligence): the confidence-aware DTM / contour pipeline
- [Streaming](./streaming): COPC and EPT datasets far larger than browser memory
- [Supported formats](/formats/): what opens, and what is refused
