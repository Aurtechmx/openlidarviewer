# Inspect terrain

**Analyse › Inspect terrain** lists the parts of the terrain on screen that most need a check, draws one of them in the scene, and saves it as a note. It reads a finished terrain result. It changes no height, no evidence tier and no export setting.

## Levels

The levels and reasons are those of the DEM package's attention raster (`olv.terrain.evidence.attention`, version 2), from the same function. With the same sensitivity setting, both bands equal the exported raster at every cell the DEM writes a height for.

| Level | Meaning |
| --- | --- |
| 0 | No reason was found. The surface is not verified. |
| 1, 2, 3 | A reason was found. Level 3 is the strongest. |
| not known | A measured cell whose residual was not sampled and that nothing else flags. |

A cell with no height, or outside the analysis area, has no level. The map shows it with its own mark, apart from level 0.

Sensitivity is how far the height moves across the recorded terrain settings. It is left out until **Include sensitivity** has run it, or a DEM package has, for the same terrain result. The panel says whether it is included, and no cell is flagged for it when it is not.

## Counts

| Count | Cells |
| --- | --- |
| Measured | with a ground return |
| Interpolated | with a height from neighbouring cells |
| No height | with neither |
| Residual sampled | measured cells whose residual was tried: every k-th one on a large grid |
| Residual found | sampled cells with a measured neighbour, so with a residual |
| Not sampled | measured cells the sampling skipped |

A residual is the difference between a measured height and the height its measured neighbours predict. It tells how predictable the surface is at that cell. It is not survey accuracy. Cells outside a drawn area are in none of the counts.

## Groups

Method `olv.terrain.evidence.attention-groups`, version 1.

- A group holds cells at level 1, 2 or 3 that share one main reason and touch along an edge. Cells that touch only at a corner are in separate groups.
- The key of a group is its lowest cell index, `row × columns + column`, with the south row first. The selected cell is the lowest index among its cells at its highest level.
- Groups are ordered by highest level, then number of cells, then lowest key.
- The filters for level and reason change the list only. The groups, the counts and the selection stay as they are.
- One group is drawn at a time, on the same ground position as the contours and at the height of the grid, with no lift. A group of more than 250,000 cells is drawn as the rectangle around it.

## Profile

The panel proposes a line through the selected cell, across the shorter side of the group, two cells past it on each side. Both ends can be changed. The profile is an ordinary profile measurement, and the panel says how many of its stations have points. When none has, the profile is not kept and the panel says the support is insufficient.

## Saved findings

**Save as finding** adds a note at the selected cell with the current view, the scan, the text in the Note box and the figures of the group. When the run left the active scan out because it was hidden or locked, the note and a profile drawn here are recorded on the first open scan it read. The Note box starts empty for a group, and its figures are kept apart from the text. The session keeps the figures with the note: grid ID, group key, selected cell, bounds, reason, level counts, measured and interpolated counts, largest residual with its unit, whether sensitivity was included, the points the analysis read, and the method.

Typed text that is not saved stays with its cells while others are looked at and when sensitivity is included. When the terrain result changes, or the scan is closed or replaced, the panel shows the text for copying; with no such text it closes with the scan. On a phone the panel folds to a bar at the foot of the screen, by itself when another side panel opens. Close and Escape ask before they drop it.

The panel lists the saved notes with their figures and shows their cells again only on the terrain grid they were made on. On another grid, or when the open scan is not confirmed to be the same one, the note stays and Show cells is off with the reason.

A review package holds these figures only when **Include the terrain record** is ticked for the note. Without it the package still holds the title of the note, which names the main reason and the number of cells, its position, which is the selected cell, and the text typed in the Note box. The selected cells are not in the picture of the package. A note saved from a height step or a single cell has no terrain record: its figures are part of its text. See [usage.md](../usage.md#review-packages).

## Height steps (preview)

Method `olv.terrain.step-preview`, version 1. It is separate from the levels and uses none of their reason codes.

- Both thresholds are typed in, a height floor in metres and a ratio. There is no default, and a saved note states both.
- A step lies between the middle two of four measured cells in a line, along columns or along rows. The height change between them must be over the floor and over the ratio times the larger change beside it. Edges in line on one grid break form one step.
- A single high or low cell is measured, has eight measured neighbours, and differs from their median by more than the floor and by more than five times their scaled median absolute deviation.
- Interpolated cells, cells with no height and cells outside a drawn area are not used, so a data gap gives no candidate.

A terrace, a wall or a kerb gives the same result as an error in the data. The search has been tested on made grids only, not on survey data. Nothing is corrected.

## Limits

- The terrain result has to be on screen. A new result, or a closed or replaced scan, takes the cells out of the scene, and the inspection has to be run again.
- A grid that needs more than 512 MB to inspect is refused with the memory it needs, the limit, and how much wider the cells would have to be. The Terrain page makes grids about 256 cells across, far below that limit.
- The inspection covers the points the analysis read. On a sample or a stream it says so and makes no statement about the whole dataset.
- The step search is off while the height unit of the terrain is not known.
