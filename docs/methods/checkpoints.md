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
- **Within tolerance:** eligible checkpoints with |difference| at or under the tolerance, out of all eligible. The comparison allows |difference| the rounding of the sums that produced it, 4 · ε times the sum of the tolerance and the magnitudes of the terrain height, surveyed height, cell height and world origin height. 100.00 − 99.85 is within a 0.15 tolerance; 0.1501 is not. The dialog says how many checkpoints count as within only through that allowance. The share counts independent checkpoints with or without a height, which differs from the CSV column `eligible`. No share is given when the ID of any of them repeats, is also listed with another usage, or is on a line whose usage cannot be read.
- **Two sets of checkpoints, two checks:** the share covers every eligible checkpoint, and the accuracy figures cover the eligible checkpoints with a height. The rule about IDs is applied to each set on its own. When the disputed ID belongs only to checkpoints with no height, the accuracy figures are given and the share is not.
- **Accuracy:** RMSE, mean (with a 95 % interval), median, NMAD and the 95th percentile of |difference| over the eligible checkpoints with a height, computed by `src/validation/checkpointAccuracy.ts`. Figures need at least 20 checkpoints, pooled and per stratum. Repeated IDs, or a reference uncertainty that cannot be read, give no figure.
- **Measured cells only:** when the pooled figure is reported and at least one of its checkpoints is on an interpolated cell, the dialog also shows the same figures over the checkpoints on measured cells, with the same minimum of 20, and the count of those checkpoints within the tolerance out of the checkpoints with a height on measured cells. With fewer than 20 it gives the count and no figure. It is not computed when the pooled figure is refused. Cells are interpolated where the scan has no ground returns, so checkpoints on measured cells are not a random share of the checkpoints, and the gap between the two figures is not a measure of interpolation error. This figure is not written to the results CSV; the `cell_height` and `eligible` columns give the rows it covers.
- **Results CSV:** one row per checkpoint in file order; the columns are listed below. Compare and both saves refuse once the terrain on screen has changed since the dialog opened. A new terrain analysis of the same scan counts as a change, with the same settings or not. The dialog, both saves and the review package summary read the same comparison object, so their counts agree, and a save takes only the comparison made last.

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

## CSV and summary ZIP

**Save CSV and summary (ZIP)** writes `checkpoint-v2.csv` and `summary.json` in one ZIP, beside the results CSV, which it does not change. Both files are UTF-8 with no byte-order mark. Before the ZIP is downloaded, the summary is checked against its schema and for figures that contradict each other, and every count is taken again from the text of the CSV; a disagreement stops the save and is shown in the dialog.

`checkpoint-v2.csv` has the columns above, then:

| Column | Content |
| --- | --- |
| `schema_version` | `2`. |
| `row_index` | Place of the row in the file, from 0. |
| `eligible_for_tolerance` | `yes` for an independent checkpoint inside the grid, with or without a height: the denominator of the share within the tolerance. |
| `has_height` | `yes` when the cell has a height. |
| `terrain_z_raw`, `terrain_minus_survey_raw` | The height and the difference as computed, unrounded, empty with no height. |

`summary.json` has the fields below and no others.

| Field | Content |
| --- | --- |
| `schemaVersion`, `methodVersion` | `2`, and the version of the method `olv.validation.checkpoint-comparison`. |
| `comparisonId` | Made from the SHA-256 of the method version, terrain, coordinate system, unit, tolerance, uncertainty meaning and checkpoint rows. The same inputs give the same ID. |
| `sourceId` | `sha256:` and the scan's whole-file SHA-256, or `session:` and an ID that holds only until the page is reloaded, when the scan has no whole-file SHA-256. |
| `terrainId` | Made from the SHA-256 of the grid's heights, cell support, selection, cell size, position, coordinate system and units. |
| `crs`, `unit`, `tolerance` | The frame of the comparison; `tolerance` is null when none was given. |
| `counts` | `total`, `rejected`, `outside`, `otherInGrid` (inside the grid, not declared independent), `declaredInGrid`, `returnedDeclared` (with a height), `missingDeclared` (no height), `measured`, `interpolated`, `withinTolerance` (null when no share is given) and `reportedRows` (rows in the pooled figure). |
| `toleranceStatus`, `accuracyStatus` | `reported`, `refused` or `unavailable`, with a reason code when not reported. |
| `accuracy` | The figures pooled, per stratum and over measured cells only, or null. |

The summary holds no checkpoint IDs or coordinates and no list of differences. The median, the 90th and 95th percentiles and the largest |difference| in `accuracy` are each the value of one checkpoint, given without its ID. The summary also holds the stratum names of the file.

A review package can carry the summary when the author ticks **Checkpoint summary**; stratum names are then written as `stratum-1`, `stratum-2` and so on unless the author also ticks the names. It is offered while the terrain it was made on is on screen, and only for terrain made from one scan. One record holds at most 1 MiB. A checkpoint file with thousands of strata can go past that; the create dialog then gives the reason and leaves the summary out.

## Limitations

- The figures describe this terrain at these checkpoints. They are not a survey accuracy class.
- An interpolated cell's height comes from nearby measured cells, so its difference describes the interpolation as well as the ground. The pooled figures include these checkpoints. Each row says which kind of cell it is, and the dialog also shows a figure over measured cells only when it has at least 20 checkpoints; that figure covers only those checkpoints.
