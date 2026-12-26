# Line of sight along a profile

**Profile Workbench › Line of sight (experimental)** says whether a straight line between the two ends of a profile clears the terrain grid. It is a check of a straight line against grid cells. No accuracy is stated for it, and no comparison with observed lines of sight has been made. It answers for one line only and does not map what can be seen from a point.

## Input

- The profile's own two ends. The observer stands at the start and the target at the end.
- The grid of the last terrain analysis of the same scan, at its cell size.
- An observer height and a target height above their surface, in metres, 0 or more. Both start at 2 m.
- The surface each end stands on: bare earth or top surface. Both start on bare earth.
- The surface that can block the line: bare earth or top surface.

The tool is not available on phone widths. A window narrowed to a phone width hides it, and it comes back with its result when the window is widened.

It is refused without terrain analysis, without a confirmed projected coordinate system in a known unit, in Web Mercator or another Mercator grid whose units are not ground lengths, with a depth axis, with an unknown height unit, when both ends are at one place in plan, and when an end is outside the grid. When the coordinate system names no height unit, heights are read in the horizontal unit and the result says so.

## Surfaces

| Surface | Height of a cell | Measured when |
| --- | --- | --- |
| Bare earth | The terrain grid | The cell holds ground returns. An interpolated cell counts as not measured. |
| Top surface | The highest return of the cell, with returns classed as noise (7, 18) left out | The cell holds a return that is kept |

When the points read have no classes, or none of the returns has one, noise cannot be told apart: every return is kept on the top surface and the result says so. When the analysis does not record whether noise was read, the top surface is refused. A cell outside a drawn analysis area is masked.

An end over a cell with no measured height on its surface gives an unknown result. An end on a line between two cells, within 0.000001 m, takes its height from the cell that starts there.

Points drawn on screen are never read in place of the grid.

## Trace

The line runs from the observer (`base + height`) to the target. At a fraction `t` of the way the ray height is `startZ + t × (endZ − startZ)`. Each cell has one constant height. Every cell the line enters or touches is read in order of distance, including both cells on a shared edge and every cell at a corner. A cell's clearance is the lower of the ray heights where the line enters and leaves it, minus the cell's height, so a negative clearance is the depth by which the cell rises above the ray.

| State | Rule |
| --- | --- |
| Blocked | Clearance below −0.000001 m |
| Grazing | Clearance within 0.000001 m of 0 |
| Clear | Clearance above 0.000001 m |
| Unknown | The cell is missing, interpolated or masked |

The result of the line is the first of blocked, unknown, grazing and clear that any cell has. The first blocked cell along the line is reported with its distances, height and clearance. Cells met at one distance are merged into one interval by the same order.

The cells under the two ends count. An observer placed on bare earth under a roof is blocked by its own cell on the top surface.

A blocked result names a measured cell above the ray. It is called the first confirmed one when a cell before it has no measured height, or when returns are left out of the obstruction surface, because an earlier cell may then rise above the ray too.

A clear result is not given when the surface was built from part of the returns: a clip box, a height limit, a drawn area read in part, a truncated file, or a stream not fully loaded. For the top surface a sample of the points is in this list too. A drawn area with every point inside it read is not a sample. The result is then unknown with the reason, and the intervals still list what each cell shows.

When an end stands on the top surface and that surface leaves returns out, the end's height may be too low, and the ray with it. A blocker or a tie is then not confirmed, and the result is unknown with the reason. A clear result holds, because a higher ray is clear too. A bare-earth height can move either way when returns are left out, so a blocked result over bare-earth ends stays, with the reason beside it.

Every result, blocked and unknown ones included, states each reason returns are left out of a surface it used.

One trace reads at most 1,000,000 cells. A longer line gives an unknown result, or a blocked one when a blocker lies in the part read, and says it is incomplete.

## Result

The plot draws the ray and the surface it was tested against as steps, with each interval styled: solid for clear, dotted for grazing, dashed for unknown and thick for blocked. An interval is named on the plot where its name fits. The panel lists the same intervals as text with the lowest clearance of each, up to 100, and counts the rest. It also gives both end elevations and the surface of each, the first blocker, the grid cell size and what the model leaves out. Export PNG includes the ray and the surface; its legend gives the line styles and lists the first 12 intervals. The profile sheet PDF and the returns export leave them out.

The result is taken down when the line, the corridor, the terrain grid, the coordinate system or a setting changes. The trace runs on a worker and can be cancelled.

## Left out

- Earth curvature and refraction. The ray is straight and the grid is flat.
- Any shape smaller than a cell. A thin pole gives its whole cell its height on the top surface; a gap narrower than a cell is not seen.
- Cell heights are stored as 32-bit numbers, so at 1000 m a height is held to about 0.00006 m. That is wider than the 0.000001 m tolerance: a true tie can come out as blocked or clear by less than this step. The result then says that it may be a tie.

## Code and tests

- Method id: `olv.terrain.profile-visibility`, version 1.
- Trace: `src/terrain/profileVisibility.ts`. Inputs and surfaces: `src/app/profileSightline.ts`. Worker: `src/app/profileSightlineWorker.ts`. Drawing and text: `src/render/measure/profileSightlineDisplay.ts`.
- `tests/profileVisibility.test.ts` checks the trace against a second implementation in exact fractions that tests every cell of the grid, over 4,000 random small grids (seed 20261223), each in both directions, with shared edges, corners and masked cells.
- `tests/profileSightline.test.ts` covers the refusals, the surfaces and the inputs that take a result down.
