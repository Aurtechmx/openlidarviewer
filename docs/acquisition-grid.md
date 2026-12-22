# Acquisition grid

A terrestrial scanner sweeps a grid: for each row and column it fires along a
direction and records what came back, or that nothing did. A plain list of
coordinates loses the row, the column and every empty cell. OpenLiDARViewer
keeps the grid alongside the cloud, and reports when the link between the two
has been broken.

## What is preserved

For PTX, organized PCD and structured E57, a loaded scan carries one frame per
scanner setup. Each frame holds:

- the grid shape, as the source declared it and as the records back it up
- a state for every cell
- the geometric range of each valid return, in the scanner's own coordinates
- the acquisition pose of that setup
- the display record each cell produced, where that can be proven

Each block or scan is its own setup, with its own grid and pose.

## Cell states

| State | What the source said |
|---|---|
| Valid return | A usable return for this cell |
| No return | The scanner interrogated this direction and received nothing |
| Source invalid | A record exists and the source declares it unusable |
| Not decoded | A record exists and this session did not deliver it |
| Source record missing | The grid declares this cell and the file supplied no record |

A no return is evidence about the scene: the instrument looked and nothing
came back. A not-decoded cell says only how much of the file this session read.

PTX writes `0 0 0` for a cell with no return, and that is the only format here
with an explicit no-return marker. A PCD record that is not finite is invalid,
not a no return, because nothing in PCD says the sensor looked and found
nothing.

## Range

Geometric range is the distance of a return from the zero point of the scan's
own coordinates, computed before registration and before the viewer recentres
anything. A PTX header can place the scanner away from that zero point; the
range is then not the distance from the scanner.

Where E57 declares a spherical range, that is kept separately as the source
range. The two are different quantities and neither is called a measured range,
because the file records a number and the viewer does not know how it was
obtained.

A cell with no return has no range, which is different from a range of zero.

## Linkage

A grid cell links to a displayed point only when the loader recorded which
point that cell produced, never by coordinate proximity. Three states describe
how much of that survives:

- Exact. Every valid cell names the record it produced.
- Partial. Some records were not decoded this session. The ones that were
  still link exactly.
- Unavailable. The identity is gone, and the reason names the step that lost
  it: voxel centroids, a source topology that could not be read as a grid, or an
  identity that was never established.

Reduction destroys linkage and leaves the grid intact. A cloud reduced to voxel
centroids keeps its grid, cell states and ranges, and the workbench still opens,
but it cannot name the return behind a centroid and says so. An export records
the step that lost the identity in its processing manifest.

## The range frame workbench

A launcher appears in the Analyse panel when the loaded scan carries a grid. The
workbench shows the grid in two modes, range and validity, alongside the counts,
the range statistics and a per-band coverage report. It loads only when opened.

Clicking a cell highlights the display point it produced. Inspecting a display
point highlights the cell it came from. Where a cell cannot name a point, the
workbench says which of the three linkage states applies and why.

Coverage is reported per band across each axis, because sampling selects
records in file order, so the decoded fraction is rarely uniform across the grid.
A band report shows where the display under-represents the source.

## What this does not establish

The grid records the directions the instrument addressed, and it does not
measure the scene.

A no return can be dark asphalt, glass, water, or a distance past the
instrument. OLV names no cause, and no result built on the grid may name one.

Agreement between a source-declared range and a range recomputed from the same
file's coordinates is a decode check. It shows that the two columns were read
consistently and says nothing about how accurately the instrument ranged.

Grid-to-point links are checked on test files, not against another tool.

## Formats

| Format | Grid | Pose | Identity |
|---|---|---|---|
| PTX | Per block | Per block, world and scanner-local kept apart | Exact |
| PCD, ascii and 8-byte float binary | From `WIDTH` and `HEIGHT`, validated against the records | Viewpoint | Exact |
| PCD, `binary_compressed` and 4-byte float binary | Same | Viewpoint | Not claimed |
| E57 | From `indexBounds`, validated against decoded indices | Per scan | Exact where the records survive decoding |

For those two PCD encodings the grid, the states and the pose are kept; only
the link to a display point is withheld.

A declared grid is checked against the records. Where the records contradict
it, no grid is recorded and the load reports why.

## Registered claims

`ORG-TOPOLOGY-IDENTITY`, `ORG-RANGE-GEOMETRIC`, `ORG-PTX-SETUP-TOPOLOGY` and
`ORG-PCD-ORGANIZATION` in `docs/validation/claim-register.yaml` carry what each
of these is graded at, and what each may not be used to say.

Identity and geometric range are capped permanently: no external tool holds
this decoder's record indices, and range is a closed form a second
implementation would only copy.
