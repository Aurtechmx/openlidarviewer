# Checkpoints against the terrain

**Analyse › Compare with checkpoints** reads surveyed checkpoints from a CSV file and compares each one with the terrain on screen.

## Input

- A delimited text file (comma, semicolon or tab) with a header row. Lines starting with `#` are skipped. A file whose first line holds values, such as `P17,3210000.25,512345.75,82.125,CHK`, is refused with the line number, so that checkpoint is not lost as a header. Decimals are written with a point.
- Columns are mapped by role: ID, X, Y, surveyed Z, and optionally usage, stratum and reference uncertainty. Roles are guessed from the header names and can be changed. X, Y and surveyed Z each need their own column; Compare stays off while two of them are set to the same column.
- Choosing another file clears the column mapping, the results and the usage chosen for a file with no usage column. Only the last file chosen is read into the dialog.
- X, Y and Z are in the terrain's horizontal coordinate system and unit, with heights in the scan's vertical frame. No datum or unit conversion is applied.
- The file is read up to 100,000 checkpoints.
- Terrain in a geographic coordinate system, terrain with no world position, terrain with an unknown horizontal unit, terrain whose height unit differs from its horizontal unit, and Y-up scans are refused.

## Placement

Each checkpoint is placed on the terrain grid by the cell that contains it, the same placement the exported DEM uses:

```
col = floor((X − originX − originH1) / cell)
row = floor((Y − originY − originH2) / cell)
```

`originX, originY` is the scan's world origin and `originH1, originH2` the grid's lower-left corner. Rows run north. A checkpoint on a cell edge belongs to the cell above or to the right of it, so a checkpoint on the grid's left or lower edge is inside and one on its right or upper edge is outside. The cell's height is read as it is, with no interpolation between cells. The difference is terrain minus survey.

A coordinate written on an edge, such as 500000.3 on a 0.1 m grid, is not exact in binary, so the quotient inside `floor` can land a few units in the last place below the whole number and pick the cell to the left. A quotient q within

```
4 · ε · ((|X| + |originX| + |originH1|) / cell + |q|)
```

of a whole number, with ε = 2⁻⁵² the double-precision machine epsilon, is taken as that whole number before `floor`. The bound is the rounding of one subtraction and one division at those magnitudes: at 500000 on a 0.1 m grid it is about 4 × 10⁻⁹ of a cell, so a checkpoint 1 mm from an edge keeps its side. Y uses the same rule with `originY` and `originH2`.

## Status

| Status | Meaning |
| --- | --- |
| height | The cell has a height, measured or interpolated (the results say which). |
| no height | The cell is inside the grid but has no height. |
| outside | The position is outside the grid. |
| not read | The line could not be read; the reason is shown. |

## Usage

Only checkpoints whose usage is `independent` enter the accuracy figures. A usage column may hold `independent`, `control`, `registration`, `parameter-tuning` or `manual-correction`; `check`, `checkpoint` and `chk` read as independent and `gcp` as control. Any other value leaves the checkpoint out of the figures. With no usage column, every checkpoint is either left out or declared independent in the dialog.

## Figures

- **Eligible:** independent checkpoints inside the grid. A checkpoint over a cell with no height stays in this count and never enters a figure as zero.
- **Within tolerance:** eligible checkpoints with |difference| at or under the tolerance, out of all eligible. The comparison allows |difference| the rounding of the sums that produced it, 4 · ε times the sum of the tolerance and the magnitudes of the terrain height, surveyed height, cell height and world origin height. 100.00 − 99.85 is within a 0.15 tolerance; 0.1501 is not. The share counts independent checkpoints with or without a height, which differs from the CSV column `eligible`. It is left out when the accuracy figure is refused because an ID repeats, is also listed with another usage, or is on a line whose usage cannot be read.
- **Accuracy:** RMSE, mean (with a 95 % interval), median, NMAD and the 95th percentile of |difference| over the eligible checkpoints with a height, computed by `src/validation/checkpointAccuracy.ts`. Figures need at least 20 checkpoints, pooled and per stratum. Repeated IDs, or a reference uncertainty that cannot be read, give no figure.
- **Measured cells only:** when the pooled figure is reported and at least one of its checkpoints is on an interpolated cell, the dialog also shows the same figures over the checkpoints on measured cells, with the same minimum of 20, and the count of those checkpoints within the tolerance out of the checkpoints with a height on measured cells. With fewer than 20 it gives the count and no figure. It is not computed when the pooled figure is refused. Cells are interpolated where the scan has no ground returns, so checkpoints on measured cells are not a random share of the checkpoints, and the gap between the two figures is not a measure of interpolation error. This figure is not written to the results CSV; the `cell_height` and `eligible` columns give the rows it covers.
- **Results CSV:** one row per checkpoint in file order; the columns are listed below. Save results CSV refuses once the terrain on screen has changed since the dialog opened, the same check Compare makes.

## Results CSV

| Column | Content |
| --- | --- |
| `line` | Line number in the checkpoint file. |
| `id`, `x`, `y`, `surveyed_z`, `usage`, `stratum` | As read from the file. An unreadable usage is written as `not read: ` and the text. |
| `status` | `returned`, `nodata`, `outside` or `rejected`. |
| `terrain_z` | Terrain height at the checkpoint, empty with no height. |
| `terrain_minus_survey` | Terrain minus survey, empty with no height. |
| `cell_height` | `measured` or `interpolated`, empty with no height. |
| `eligible` | `yes` for an independent checkpoint with a height. |
| `in_accuracy` | `yes` when the checkpoint entered an accuracy figure that was reported. When the figure is refused, every row is `no`. |
| `accuracy_status` | On eligible rows, `reported` or the reason the figure was refused: `insufficient` (fewer than 20), `duplicate-id`, `leakage` (the ID is also listed with another usage), `unknown-usage`, `invalid-reference-sigma` or `no-valid-residuals`. Empty on other rows. |
| `within_tolerance` | `yes` or `no`, empty with no tolerance or no height. |

Heights and differences are written to three decimals, or to one more decimal than the tolerance is written with when that is more, so a 0.125 tolerance gives four. A difference that would round to the tolerance but lies outside it is written with as many more decimals as show it outside, so −0.1501 against 0.15 is −0.1501 and not −0.150. A checkpoint with no height is never written as zero.

## Limitations

- The figures describe this terrain at these checkpoints. They are not a survey accuracy class.
- An interpolated cell's height comes from nearby measured cells, so its difference describes the interpolation as well as the ground. The pooled figures include these checkpoints. Each row says which kind of cell it is, and the dialog also shows a figure over measured cells only when it has at least 20 checkpoints; that figure covers only those checkpoints.
