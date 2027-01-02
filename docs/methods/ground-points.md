# Ground points export

The ground points export reads a local LAS or LAZ file, keeps one ground return per grid cell and writes three files that can be read without OLV:

| File | Contents |
| --- | --- |
| `ground-points.csv` | Header `x,y,z`, then one selected source return per row. UTF-8, comma-separated, decimal point. |
| `metadata.json` | Source, coordinate reference, selection method and parameters, counts, coordinate frame, control coordinates and the SHA-256 of the CSV. Schema: [`ground-points-metadata.schema.json`](ground-points-metadata.schema.json). |
| `README.md` | A short account of the same, for a reader without OLV. |

This page is the selection specification. Following it, another implementation selects the same records in the same order.

## Input

- A LAS or LAZ file, read record by record in full. A file that ends before its declared record count, or holds more records than it declares, is refused. Extra records can pass unseen in a LAZ of point formats 0 to 5, and in a LAS when other data follows them or they lie outside the extent in its header ([limitations.md](../limitations.md#truncated-files)).
- The horizontal coordinate reference system must be named in the file, projected, and in a known linear unit. A file without one, a geographic file, a geocentric file (such as EPSG:4978, whose X and Y are not a ground plane), or a file with an unknown horizontal unit is refused. A system set for the scan in the Inspector is not used. When it differs from the one in the file, the dialog, `README.md` and the `limitations` of `metadata.json` name both.

Eligible returns are those with:

- ASPRS classification 2 (ground), as recorded in the file;
- the withheld flag clear;
- the synthetic flag clear;
- a position inside the footprint, when one is given.

A file with no class 2 returns is refused. Ground classification is taken from the file as recorded and is not checked.

## Record integers

All selection arithmetic uses the LAS record integers X, Y and Z, not the scaled coordinates. A coordinate is `integer × scale + offset`, taken from the file header.

Numbers from the header and from the user (scale, offset, spacing, footprint) are read as the decimal they print as in shortest round-trip form. For example, a scale stored as the double nearest 0.001 is read as 0.001.

## Grid

- **Spacing.** One value `s`, in the horizontal unit of the coordinate reference system, used for both axes. In record units, `sx = s / scale_x` and `sy = s / scale_y`. Both must be whole numbers, or the spacing is refused.
- **Origin.** `ox` is the smallest eligible record X, rounded down to a multiple of `sx`; the same for `oy`. Because record integers are measured from the header offset, the origin is a whole number of cells from the offset.
- **Cell.** The return at (X, Y) lies in cell `i = floor((X − ox) / sx)`, `j = floor((Y − oy) / sy)`. Cell edges are lower-inclusive and upper-exclusive, so a return exactly on an edge belongs to the cell above it.

## Choice in a cell

Each occupied cell keeps the eligible return nearest the cell centre in the horizontal plane. The squared distance is computed exactly on integers:

```
dx = 2 (X − ox) − (2i + 1) sx
dy = 2 (Y − oy) − (2j + 1) sy
d  = dx² + dy²
```

When two returns have equal `d`, the one with the lower record index (position in the file, counting from 0) is kept. This holds whatever order the returns are read in.

An empty cell has no row. No value is interpolated.

One export keeps at most 10,000,000 rows. A spacing that would keep more is refused.

## Row order

Rows are written by cell row `j` ascending, then cell column `i` ascending.

## Point budget

Instead of a spacing, a point budget can be given. The spacings offered are 0.25, 0.5, 1, 2, 5, 10, 20, 50 and 100 units; spacings that are not whole numbers of record steps are left out. The export counts occupied cells for each one and uses the smallest spacing whose count is at or below the budget. Counting a spacing stops once it passes the budget. `metadata.json` records each spacing in `selection.budgetLadder`: its cell count, or `"cells": null` with `moreThan` set to the budget when counting stopped.

## Footprint

A footprint is a rectangle in survey coordinates: minimum X and Y included, maximum X and Y excluded. Each edge is converted to a record integer as `ceil((value − offset) / scale)`, computed exactly. A return is inside when `X0 ≤ X < X1` and `Y0 ≤ Y < Y1`.

## Coordinates written

Each value is the record integer times the scale plus the offset, written in full with a fixed number of decimals per axis (`coordinates.decimals`). Values are not rounded.

- **Survey frame.** The CSV holds survey coordinates.
- **Local frame.** The CSV holds `local = survey − localOrigin` per axis, in x, y, z order. `localOrigin` is the grid origin in x and y and the smallest eligible Z, recorded at source precision in `coordinates.localOrigin`.

To recover survey coordinates from a local file, add `localOrigin` to each value as a decimal. The three control rows in `coordinates.checks` give their source record index and their survey (and local) coordinates for checking. They are chosen to be not collinear, at three elevations where the selection allows.

When the file defines its horizontal system by WKT with no EPSG code, `metadata.json` also carries that WKT as `horizontalWkt`. The vertical reference and height unit are recorded separately from the horizontal reference. A vertical datum that the file does not record is written as `unknown`.

## Reproducing the selection

[`tests/fixtures/ground-points`](../../tests/fixtures/ground-points) holds a synthetic survey (`survey.las`, 33 returns in EPSG:32612) and the expected output for a 2 m spacing:

- `expected/ground-points-survey.csv` and `expected/ground-points-local.csv`;
- `expected/expected.json`: counts, grid origin, selected record indices and the CSV SHA-256 for each frame.

The survey includes a return on a cell edge, two returns at equal distance from a cell centre, two returns at one position, withheld and synthetic ground returns, a vegetation return at a cell centre and a cell with no eligible return.

`check.py` in the same folder reads an export with Python's `csv` and `json` modules and with GDAL's CSV driver. It checks the header, row count, CSV SHA-256, decimals, bounds, units and control coordinates, then parses `survey.las` with the standard library, applies the rules on this page and compares every row:

```bash
python3 tests/fixtures/ground-points/check.py tests/fixtures/ground-points/survey.las path/to/export
```

For an export from a LAZ file, `--no-source` in place of the LAS path runs the file checks without the selection check:

```bash
python3 tests/fixtures/ground-points/check.py --no-source path/to/export
```

`tests/groundPointsFixture.test.ts` runs the export on the fixture for several read part sizes and a German number locale, compares the CSV byte for byte, and runs `check.py` on both frames.

## Limitations

- Each row is one observed return. A surface interpolated across empty cells adds an assumption that matters for downstream analysis.
- The row count at a given spacing describes output size only. It is not an estimate of terrain accuracy.
- Ground classification comes from the source file and is not checked.
