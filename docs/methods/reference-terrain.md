# Open reference terrain

**Open reference terrain**, in the command palette, reads an elevation raster as numbers and subtracts it from the terrain result on screen, cell by cell.

The file is not drawn, not opened as a scan and not saved in the session. A `.tif` opened in the usual way is still an image layer, and an `.asc` grid opened as a scan is still refused.

The difference compares two surfaces. It does not say which one is right and is not an accuracy figure for either.

## GeoTIFF

- One band, stored without loss as UInt8, UInt16, Int16 or Float32, in strips or tiles, at full resolution. Palettes, several bands, inverted grey, JPEG and WebP, a reduced copy as the first image, and a file with several full images are refused.
- The raster is placed by its tie point and pixel scale or its transformation. Rows run from north to south, columns from west to east, and cells are square. A `.prj` beside a GeoTIFF is not used, and the dialog says so.
- NoData is compared with the stored value, in the stored type, before the scale and offset. An internal mask, NaN and infinity also give a cell with no height. Zero is a height unless the file declares it as NoData.
- A strip or tile the file leaves out gives cells with no height, also where a display would draw zeros. The dialog counts them.
- The scale and offset come from the band metadata GDAL writes, or from the Z terms of the georeferencing, where GDAL writes them when the file has a vertical coordinate system. Two that differ are refused. So are a scale of zero or below and Z terms without a vertical coordinate system.
- The unit of the heights comes from the vertical coordinate system. The band unit is used when there is none, and a file where the two differ is refused.

## Esri ASCII Grid

- `ncols` and `nrows` are positive whole numbers and `cellsize` is a positive number. The origin is a complete `xllcorner` and `yllcorner` pair or a complete `xllcenter` and `yllcenter` pair; a centre is moved half a cell on both axes.
- A repeated or unknown field, a corner on one axis with a centre on the other, a value that is not a number, a row of another length, and rows missing or left over are refused with the line. The whole file is checked even when a part of it is read.
- Cells equal to `NODATA_value` have no height. So have cells equal to the Float32 nearest to it, and, where it is the lowest or highest Float32, cells that write that value with more or fewer digits. When the file declares none, the dialog asks whether -9999 marks a cell with no height or every value is a height, and nothing is compared before that is answered.
- The coordinate system and vertical reference come from the `.prj` of the same name, chosen together with the file. They are never worked out from the coordinates.
- The `.prj` Esri software and GDAL write is read with the vertical system that follows the projected one, `PROJCS[...],VERTCS[...]`. One that shifts its heights (`Vertical_Shift` other than zero), a second vertical system and other text after the system are refused.

The file is read in pieces of 4 MiB in a background worker.

## Size

The memory for the heights, their validity, the differences and the reading itself is worked out before any of it is taken, together with the terrain held at the same time. The memory for reading a GeoTIFF is counted for the part that is read, not for the width of the raster. Up to 16 million cells and 512 MiB can be read. Above that the dialog offers the part of the file under the terrain, or the middle of that part, and reads it only when it is chosen. A request of 268,435,456 cells or more is refused. A grid is never thinned or resampled.

## What must agree

The dialog lists everything that blocks the comparison. None of it can be overridden.

| Property | Rule |
| --- | --- |
| Surface | State what the file's heights show: bare earth, the top surface of every return, or the top surface without noise classes 7 and 18. Only the same surface is compared. A file OLV wrote with a noise policy holds a top surface, and only that answer is accepted for it. |
| Coordinate system | Both projected, stated and the same, in a known unit. See below for a file without an EPSG code. |
| Vertical reference | Both stated and the same, with heights upward and a known height unit. The horizontal unit is never taken for it. The unit itself may differ. A geoid model named by one side must be named by the other: in the name of the vertical system, in the `GEOIDMODEL` of a `.prj` or in the citation of a GeoTIFF. |
| Coordinate epoch | Equal, or stated by neither. |
| Cell size and edges | Equal square cells whose edges meet within 0.000001 of a cell at both ends of the overlap, on both axes. |
| Overlap | At least one shared cell. |

A height above ground has no vertical reference, so a canopy-height raster is not compared.

A file or scan without an EPSG code is matched by its definition: the projection and its parameters, the ellipsoid, the prime meridian, the angular unit and the datum. Values agree within one part in 10,000,000,000, and a false easting or northing within half a thousandth, the rounding in the EPSG register. Transverse Mercator, Lambert conformal conic, Albers and oblique stereographic systems are matched this way. Definitions that differ in a value or in a known datum are refused as different; a projection or datum name that is not known is refused as not shown to be the same. A name of a system alone never decides.

The cell size of the terrain comes from the extent of the analysed points and cannot be set. A raster on other cells is resampled in GIS software first; the refusal gives the cell size and the X and Y of the edges to use.

## What the terrain was built from

The dialog says how many points the terrain was built from, and whether it covers a sample, a drawn area, a clip box or several scans. That is shown beside the figures, and also before a comparison when the terrain was not built from every point of one scan.

## Figures

The terrain's world position is added to its heights once. Each height is converted to metres with the factor of its own file, and the difference is in metres, terrain minus reference: positive where the terrain is higher.

| Figure | Meaning |
| --- | --- |
| Shared cells | Cells both grids cover. The shares below are of these. |
| Compared | Shared cells with a height in both. |
| No height in the terrain, in the file, in either | Shared cells left out, by the side that has no height. |
| Mean, lowest, highest | Of the signed differences. |
| Mean size, largest size | Of the differences with the sign left out. |

The height figures are given for all compared cells, for those where the terrain is measured and for those where it is interpolated. The file does not say which of its cells are measured, so its support is unknown. A figure with no cell is given as none.

The dialog gives the part of the file that was read and the SHA-256 of the whole file. A new terrain result clears the dialog.

## Saved files

Save difference (ZIP) is offered once a cell was compared. The ZIP holds:

| File | Contents |
| --- | --- |
| `figures.json` | The names and SHA-256 of the scan and of the reference file, or the reason a digest is not known, and the credit the scan asks for. The coordinate system, the grid in its unit, both vertical references and height units, the surface, what the terrain was built from, the part of the file read, the counts of cells, and the figures in metres. |
| `difference.tif` | Terrain minus reference in metres for each shared cell, as Float32, with cells left out as NoData. The same statements are in its metadata. |
| `difference.prj` | The horizontal coordinate system, when its definition is known. |
| `SHA256SUMS.txt` | The SHA-256 of the other files. |

The raster has no vertical coordinate system, because its cells are differences and not heights. When neither an EPSG code nor a definition can be written, the raster is left out and `figures.json` gives the reason. Grids that do not match are refused as a whole, so the count of refused cells is always 0. The terrain cells outside the part of the file that was read, and the cells of that part outside the terrain, are counted separately.

Code: `src/io/referenceGrid.ts`, `src/io/asciiGridRead.ts`, `src/io/esriPrj.ts`, `src/io/float32Limit.ts`, `src/terrain/change/referenceComparison.ts`, `src/terrain/change/currentTerrainGrid.ts`, `src/terrain/change/referenceDifferenceExport.ts`. Tests: `tests/referenceGrid.test.ts`, `tests/referenceComparison.test.ts`, `tests/esriPrj.test.ts`, `tests/demPackageRasters.test.ts` (OLV's own rasters read back), `tests/demPackageGdal.test.ts` (the same files, and files GDAL writes, against GDAL's own reading), `tests/exportReferenceDifference.test.ts` (the saved raster read by GDAL), `tests/referenceTerrainWiring.test.ts`, `tests/referenceTerrainDialog.test.ts`, `tests/e2e/referenceTerrain.spec.ts`.
