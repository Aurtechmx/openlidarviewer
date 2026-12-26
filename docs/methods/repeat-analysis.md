# Repeat analysis

**Analyse › Terrain › Why? › Process Studio › Repeat analysis** builds the terrain of an area receipt again on the COPC file it was made from and compares it with the receipt, check by check. It can compare the repeated terrain with a checkpoint file (CSV) and prepare a review package. It needs one open COPC scan and no other scan beside it. The command palette lists it too.

A match shows that this build gives the receipt's result again from the same file and settings. It does not show that the terrain is accurate.

## The recipe

A recipe is a UTF-8 JSON file named `.olvrecipe.json`, at most 64 KiB. It names steps from a fixed list. It holds no file name, address or script, and it is not a workflow recording (`.olvworkflow`). **Save an example recipe** in the dialog writes one with every step:

```json
{
  "format": "olv.analysis-recipe",
  "version": 1,
  "steps": [
    { "op": "repeat-area", "source": "active-copc", "receipt": "area-receipt" },
    { "op": "compare-checkpoints", "table": "survey", "tolerance": 0.15, "unit": "m" },
    { "op": "preview-review", "includeCheckpointSummary": false }
  ]
}
```

| Step | Rule |
| --- | --- |
| `repeat-area` | Needed, first, once. |
| `compare-checkpoints` | Optional, once. `tolerance` is a number above zero in metres. |
| `preview-review` | Optional, last, once. `includeCheckpointSummary` can be `true` only when the recipe compares checkpoints. |

A recipe with another version, field, step, order or a repeated step is refused whole, before any step runs.

## What is checked before Run

Choosing a file reads that file and nothing from the scan. The dialog states the scan's fingerprint, the digest of each file, the grid, margin, coordinate system and units of the receipt, how many nodes, points and bytes a run reads, the checkpoint columns and usage with a digest of those settings, and the tolerance in the terrain's height unit.

A receipt is refused when

- its version is not 1, a value is outside its bounds, or two values contradict each other, such as an origin that is not the one its settings give
- its read was partial, or it was sampled
- a setting is not one an area analysis in this build takes. An area analysis sets the grid spacing and the excluded classes; the ground filter, gap filling, height of a cell, density scale and held-out sample are its own defaults
- it states another number of points in the scan file, or another answer to whether the area reaches past the scan
- its boundary file was placed on another coordinate system than the scan has, or by another rule
- it or the scan has no fingerprint of the file's header and first node list, or the two differ. A receipt written by version 0.7.2 on a page served over plain HTTP has none
- it records the SHA-256 of the whole file and the scan is read from a web address, where that hash cannot be checked
- the scan gives another coordinate system, unit, vertical reference or origin
- the read is over the limits of [Analyse this area](../copc.md#analysing-a-drawn-area-from-the-source)

Checkpoints are read from a CSV table with a header row. A LandXML file is refused; [Compare with checkpoints](checkpoints.md) reads its survey points, after its frame is confirmed. Checkpoints are compared when the terrain has a known horizontal unit and its heights are in the same unit. A scan that states no height unit has its heights taken in the horizontal unit; the dialog, the run record and a checkpoint summary packaged from the repeat say so. The tolerance is converted to that unit once. An unknown unit, or a height unit that differs, is refused.

## The run

1. The header and first node list are read again and have to match the receipt. When the receipt records the SHA-256 of the whole file, the file is hashed and has to match too. The result states which of the two was checked.
2. The points are read with the receipt's outline, height range, margin, origin and settings. Points marked Withheld are left out, as in the receipt. Receipts of a drawn area, a clip box and a boundary file repeat from the outline they hold.
3. Every check in the table below has to be the same. Digests have to be equal; no tolerance applies.
4. Checkpoints are placed on the repeated grid in its own origin and unit, never on the terrain on screen. The figures and their refusals are those of [Checkpoints](checkpoints.md). A comparison with no accuracy figure is headed as a refusal summary.

| Group | Checks |
| --- | --- |
| Read | read status, nodes needed, nodes read, parts not read |
| Points | points selected, points sent to the estimator, margin points, Withheld points left out, points offered to the ground filter, edge tolerance, digests of the positions, classes and inside flags |
| Grid | the rules for selection, order, grid origin, margin and height tolerance; dimensions, origin, extent, spacing |
| Reference | coordinate system, EPSG codes, vertical datum, horizontal unit, height unit |
| Scan file | points in the file, whether the area reaches past the scan |
| Result | accepted ground returns, measured cells, filled cells, digest of the support mask, digest of the heights |

Check a receipt and the terrain replay of a review package use the same list, without the reference group; the package replay has no scan, so it leaves out the read and scan file groups and the points selected, Withheld points and edge tolerance. When the rules differ, only the rules that differ are named, with both values.

These parts of a receipt are copied and not checked: the names of the area, the scan file and the software, the note beside a missing file hash, and the digest and vertex count of a boundary file. The height range of a clip box is taken from the receipt, and is checked only through the points it selects. The result names those that apply. The receipt states no density, accuracy or quality figure, so the checks cover none; the Analyse panel works them out again from the receipt's settings.

A step that differs, is refused, fails or is cancelled stops every step after it. The repeated terrain is then discarded. So is a finished run when a file, a column or a setting changes, when the dialog closes, and when the scan is closed, replaced, joined by another scan or given another coordinate system.

When a new analysis of the area would take another grid spacing, other excluded classes or another margin than the receipt, the result says so. The repeat uses the receipt's.

## Using the result

The terrain on the Analyse panel changes when you press **Use this terrain**. **Preview a review package** is available after that, because a package is made from the result on the panel. The checkpoint summary is offered in the package's choices when the recipe sets `includeCheckpointSummary` to `true`, and its box starts empty. Nothing is saved until Download is pressed in the package's preview.

## The run record

**Save the run record** writes `analysis-run.json`, format `olv.analysis-run` version 1, for a finished or a stopped run. It holds the recipe's digest and steps, the app's version and commit, the kind and digest of each input, what the identity check covered, the analysed basis, the ground, gap filling and checkpoint methods that ran with their versions, the state of each step, the checks, checkpoint counts, notes, the digests of the support mask and heights, and the start time and duration. It holds the map position of the grid's origin, and no file name, address, outline, checkpoint position or checkpoint ID. When a read fails, the dialog shows the reader's own message, which can name the file or its address, and the record states the failure without it. Two runs of the same inputs give the same record apart from the run's ID, start time and duration.

The dialog and its files are not saved in the session.
