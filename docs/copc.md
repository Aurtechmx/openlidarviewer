# COPC in OpenLiDARViewer

What the viewer does with Cloud-Optimized Point Cloud data beyond streaming it: how a streamed scan is labelled, how a drawn area is analysed from the file, and what a server must provide. The streaming pipeline itself is in [streaming.md](streaming.md).

## What COPC is

A COPC file (`.copc.laz`) is a LAZ 1.4 file with an internal octree index. Downloaded whole it is an ordinary LAZ; range-read, it streams.

## How the viewer streams it

The viewer fetches only the nodes the camera can see, at the detail the screen can use. What you see is the resident set: the decoded display-resolution points currently held, not the whole file. The Scan Report states the loaded count beside the source's declared total. A point-cloud export of a
streaming scan writes the resident set and says so in the file itself:

```
# SUBSET: <held> of <declared> points the source declared - streamed
  resident set at display resolution, not the whole scan
```

## Analysing a drawn area from the source

A terrain analysis of a streamed scan normally reads the nodes the viewer
holds. Analyse this area, on the line under an Area measurement in the
Measurements list, reads the file instead. It takes every point inside the polygon from the
COPC nodes that reach it, parents and children alike, and analyses those. The
camera, the display budget and what has streamed in do not change the result.

The same read takes a clip box. With a Keep inside clip on, Analyse the clip
box from the file, on the Terrain page, reads every point inside the box's plan
rectangle and between its lowest and highest height, faces included, and
analyses those as below. The margin around the rectangle is limited to the same
heights. The receipt records the height range.

Open editable copy uses the same box to open its points as a loaded LAS scan
whose classes can be edited. See
[usage.md](usage.md#open-an-editable-copy).

Analyse by boundary, in the command palette, takes the outline from a GeoJSON
file and reads it the same way. See
[methods/boundary-summary.md](methods/boundary-summary.md).

- The polygon is tested in plan, point by point, against the file's own
  coordinates. A point on an edge is included, which means within half of the
  file's coordinate step of it.
- Points flagged Withheld are left out, and classes 3, 4, 5, 6, 7 and 18 are
  dropped before ground filtering, as in the whole-scan analysis. Classes are
  read as the file stores them.
- A margin of 97 cells around the polygon is read as well, so a reported cell
  comes out as in a run over the whole scan on the same grid. A few steps read
  the whole grid and are not bounded by the margin: the fill of cells with no
  return, the test for enclosed gaps, the despike cap and the void-fill search
  budget. Only the inside is reported. A cell is reported when the
  polygon reaches it, and an edge cell keeps the height of all its ground
  returns. Point counts and validation use points inside the polygon only.
- The margin makes the read larger than the polygon. For a square polygon the
  points read cover about 3 times its area, and the 2,000,000-point cap counts
  margin points too.
- Check a receipt compares the read, the point counts and digests, the rules,
  the grid's size, origin, extent and spacing, the cell counts and the result
  with the receipt, exactly. What the receipt states and the check does not
  compare is listed as not checked: the SHA-256 of the whole scan file, the
  coordinate system and units against those of the scan, settings taken from the
  receipt that no compared figure shows, such as the density scale, the height
  range of a clip box, the digest, vertex count and placement of a boundary
  file, fields this version does not know, and the names. A receipt that lacks a
  block, holds a count that is not a whole number of zero or more, or contradicts
  itself is refused with the field.
- Check a receipt repeats the receipt's own margin. A receipt made with another
  margin says so, because a new analysis of the area reads the current one.
  [Repeat analysis](methods/repeat-analysis.md) runs a receipt from a recipe
  file and can put the repeated terrain on the Analyse panel.
- The grid's origin and cell size come from the polygon: about 256 cells
  across, and never under 0.25 m.
- The result states the points inside the polygon and the points used, apart.
  Nothing is thinned. An area that holds more than 2,000,000 usable points with
  its margin is refused, and so is one whose nodes hold more than 200,000,000 points or
  2 GiB compressed.
- A hierarchy page or node that cannot be read makes the result incomplete.
  The Analyse panel, the report and the exports mark it incomplete and name
  the page or node that failed. A page or a node listed twice or under a page of
  another key, or two nodes with overlapping byte ranges, has the same effect.
- Each export records the source file's name and fingerprint, the polygon and its
  bounds, the grid origin and spacing, the point counts and completeness.
- One COPC file is read. With another scan open the action is refused, and a
  polygon that reaches past the file's bounds is reported as such. No heights
  from two surveys are combined.
- The result is a drawn area, not the scan, so its exports stay at Preview.
- After a CRS change, a switch to another layer or a closed scan,
  a new interval or an export that must re-run the area is refused. Analyse the
  area again, or press Run for the whole scan.

It needs a closed polygon that does not cross itself, drawn on the one open
COPC scan, in a projected coordinate system with a known length unit. It is not
available for EPT, geographic coordinates, Web Mercator, World Mercator, PDC
Mercator, Mercator 41 or another Mercator grid more than 1% off true scale at
the scan.
Cancel stops it without touching the previous result.

## Local and remote COPC

A local `.copc.laz` (dragged in or picked) streams from disk through the
same path: nothing is uploaded anywhere. A remote COPC streams over HTTP,
and the server has to support range requests and CORS:

- Range requests: `Accept-Ranges: bytes`, honoured with `206 Partial
  Content`. Without them there is nothing to stream.
- CORS: `Access-Control-Allow-Origin` covering the viewer's origin
  (`*` works), since the viewer is a browser page fetching cross-origin.

The Open from URL section on the start screen lists the same two requirements under "Connection requirements". The URL checks are in [streaming.md](streaming.md#remote-url-checks).

## What arrives, and what does not

Each decoded node carries position, intensity and classification, plus return number and count, GPS time and the classification flags byte; RGB and point-source id are used when every resident node carries them. A missing attribute turns off the related feature rather than failing the load. The CRS comes from the file's own WKT and can be overridden as for any format.

## Limits

- Terrain analysis, measurements and exports on a streaming scan operate on
  the resident set. Results carry the same disclosure as the Scan Report;
  density figures are estimates and say so.
- A streaming source is never merged with a static cloud, and two streaming
  sources are not merged with each other: see
  [limitations.md](limitations.md#streamed-sources) for the frame rules.
- A malformed file (an invalid header, or a root hierarchy page past the end of
  the file) is refused with the reason. A damaged LAZ block leaves its tile out,
  and the panel counts it.
- A file whose hierarchy leads to no point data inside the file is refused
  before the open scan is replaced, and so is a file that holds zero points. A
  file with some readable nodes opens, and the panel counts what is missing.
- A file whose hierarchy lists a page or a node twice or under a page of
  another key, or gives two nodes overlapping byte ranges, opens. A repeated node is read once. The point counts
  are not treated as exact, and an area, clip box or corridor read from the file
  is marked incomplete or refused.

## Performance

Memory is bounded by the streaming budget, set with the Quality control in the streaming panel. Measured figures are in [benchmarks.md](benchmarks.md).

## EPT

EPT streams through the same pipeline, and the rules above apply to it, except for these tools, which read COPC only:

- Analyse this area, Analyse by boundary and Analyse the clip box from the file
- Check a receipt and Repeat analysis
- Read from the file for a profile, and Compare ground methods on a streamed scan
- Open editable copy
- Convert at full resolution for a clip box on a streamed scan
- the Extra Bytes fields on the Inspect card of a streamed scan

See [streaming.md](streaming.md#ept-entwine-point-tile).
