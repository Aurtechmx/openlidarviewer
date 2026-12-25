# Analyse by boundary

**Analyse › Analyse by boundary** reads a polygon from a GeoJSON file, places it on the open COPC scan, analyses the terrain inside it from the scan's file, and summarises the terrain cells whose centre is inside.

The figures describe this scan's terrain grid. They are not checked against a survey.

## The boundary file

- One GeoJSON `Polygon`, a `Feature` that holds one, or a `FeatureCollection` with one such feature. The polygon has one ring and no holes. A multipolygon, a hole or a second feature is refused.
- Positions are longitude, then latitude, in degrees on WGS 84, as RFC 7946 sets them. A `crs` member is accepted only when it names that system. The order of the two numbers cannot be checked for a place where both orders are valid; the preview shows where the outline falls.
- A coordinate system stated under another member, on any object of the file or among a feature's properties, is refused unless it names WGS 84 longitude and latitude. The members looked for are `crs`, `srs`, `srid`, `epsg`, `wkid`, `coordinateSystem`, `spatialReference` and their common spellings, and `datum`, `projection`, `wkt` and `prj` when their value names a system. A system described only in free text, such as a description, is not noticed.
- Attributes other than the name and a bounding box are not used.
- The first and last positions of the ring are the same. A ring that crosses or touches itself is refused, and the message names the two edges.
- Limits: 2 MiB, 32 levels of nesting, 1,024 vertices.

The file is chosen in the dialog or dropped on it. It is never opened as a scan, and a refused file changes nothing. A file dropped on the page beside the dialog is opened as a scan. To read a file again after editing it, choose it again.

## Placement

The scan must state a WGS 84 UTM zone (EPSG 32601 to 32660 or 32701 to 32760) in metres. Its EPSG code states the zone, and every datum name in its coordinate system text has to be WGS 84, in OGC or Esri spelling. A base system or datum with no name is accepted on the code. Each vertex is projected with the Krüger series the app uses for UTM coordinates. A vertex outside the scan's own zone or hemisphere is refused. The outline is treated as being on the scan's WGS 84 realisation and no datum shift is applied, so a boundary surveyed on another datum is off by the shift between the two.

An edge in the file is a straight line in longitude and latitude, which is a curve on the grid. Each edge is halved until its middle is within 0.01 m of the straight grid edge and no piece is longer than 1 km, at most 16 times. An outline that needs more than 1,024 vertices is refused. The outline is checked for crossings again on the grid.

A boundary that does not overlap the scan's extent is refused. One that reaches past the extent is analysed where the scan has points, and the preview and the summary say so.

## Reading and terrain

Points are read as [Analyse this area](../copc.md#analysing-a-drawn-area-from-the-source) reads them: every node that reaches the boundary, at full density, with the same margin, grid, excluded classes and limits. The preview gives the number of nodes, points and compressed bytes, worked out from the node list alone. Nothing is read from the scan until **Run analysis**. When the scan is closed or replaced, or its coordinate system changes, a run in progress stops and the dialog clears its preview and figures.

Testing points against a boundary of many edges is limited to 50 million edge tests. Above that the reader looks edges up by position, which selects the same points, and a boundary that still needs more is refused.

A node or hierarchy page that cannot be read gives a partial summary. It names each part that failed and covers only the points that were read. Points on screen never stand in for them.

## Summary

Rule `center-included-v1`: a cell counts when its centre is inside the boundary or within the edge tolerance of an edge, half of the file's coordinate step. A cell the boundary only touches does not count. The margin adds no cell.

| Figure | Meaning |
| --- | --- |
| Cells | Cells that count: measured, interpolated and no height together. |
| Measured | Cells with a ground return of their own. |
| Interpolated | Cells filled from their neighbours. |
| No height | Cells left without a height. |
| Share with a height | Measured and interpolated cells over all cells that count. None when no cell counts. |
| Lowest, highest, mean | Heights of the cells, in the scan's height unit, over every cell with a height and over measured cells alone. None when there is no such cell. |

The mean gives every cell equal weight, whole or cut by the boundary, and is a compensated sum. It is the mean of the cells' heights and not of the points'. When the scan states no height unit, its heights are taken to be in metres, like its coordinates.

## Record

The area receipt in the DEM package records the outline on the grid, the SHA-256 of the polygon as its file writes it, the EPSG code it was projected to and the settings of the subdivision. Check a receipt repeats the read from the outline in the receipt, without the GeoJSON file. The summary names its terrain grid by the same ID as a checkpoint comparison and a terrain inspection of that result. The panels and the exports call the region a boundary area, and exports record its data basis as `boundary-area`; a polygon drawn on screen is a drawn area, `area`.

Code: `src/io/analysisBoundary.ts`, `src/geo/utmRing.ts`, `src/app/importedBoundary.ts`, `src/terrain/ground/zoneSummary.ts`. Tests: `tests/analysisBoundary.test.ts`, `tests/utmRing.test.ts`, `tests/verifyBoundaryProj.test.ts` (projected vertices and edges against PROJ), `tests/zoneSummary.test.ts` (against a cell-by-cell count), `tests/boundaryAnalysis.test.ts`, `tests/boundaryScanCrs.test.ts` (which scans are accepted), `tests/importedBoundaryWording.test.ts`.
