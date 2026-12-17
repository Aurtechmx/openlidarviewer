# Checkpoints against the terrain

**Analyse › Compare with checkpoints** reads surveyed checkpoints from a CSV file and compares each one with the terrain on screen.

## Input

- A delimited text file (comma, semicolon or tab) with a header row. Lines starting with `#` are skipped.
- Columns are mapped by role: ID, X, Y, surveyed Z, and optionally usage, stratum and reference uncertainty. Roles are guessed from the header names and can be changed.
- X, Y and Z are in the terrain's horizontal coordinate system and unit, with heights in the scan's vertical frame. No datum or unit conversion is applied.
- The file is read up to 100,000 checkpoints.
- Terrain in a geographic coordinate system, terrain with no world position, terrain with an unknown horizontal unit, terrain whose height unit differs from its horizontal unit, and Y-up scans are refused.

## Placement

Each checkpoint is placed on the terrain grid by the cell that contains it, the same placement the exported DEM uses:

```
col = floor((X − originX − originH1) / cell)
row = floor((Y − originY − originH2) / cell)
```

`originX, originY` is the scan's world origin and `originH1, originH2` the grid's lower-left corner. Rows run north. A checkpoint on a cell edge belongs to the cell above or to the right of it. The cell's height is read as it is, with no interpolation between cells. The difference is terrain minus survey.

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
- **Within tolerance:** eligible checkpoints with |difference| at or under the tolerance, out of all eligible.
- **Accuracy:** RMSE, mean (with a 95 % interval), median, NMAD and the 95th percentile of |difference| over the eligible checkpoints with a height, computed by `src/validation/checkpointAccuracy.ts`. Figures need at least 20 checkpoints, pooled and per stratum. Repeated IDs, or a reference uncertainty that cannot be read, give no figure.
- **Results CSV:** one row per checkpoint in file order, with status, terrain height, difference, cell type and whether it entered the figures.

## Limitations

- The figures describe this terrain at these checkpoints. They are not a survey accuracy class.
- An interpolated cell's height comes from nearby measured cells, so its difference describes the interpolation as well as the ground.
