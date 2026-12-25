# Terrain Access: method record

This is the developer and method record for Terrain Access. The user
page is [terrain-access.md](../terrain-access.md).

Terrain Access screens a candidate route between two chosen cells over an
OLV DTM against a mobility profile the reader declares. Given a terrain
surface, a profile and a start/goal pair, it answers whether a route exists
under the declared limits, where that route is, and what conditions along it
were the worst. The code lives under `src/simulation/terrainAccess/`; the
shared simulation record and input-basis types live in `src/simulation/`.

Every result is a geometry-based screening: the declared mobility limits
applied to the declared terrain product. The `TERRAIN-ACCESS` claim in
`docs/validation/claim-register.yaml` states the exact approved and
prohibited claim language.

## What this is not

Terrain Access never states or implies that a route is "safe", "drivable"
or "passable". It is not a safety assessment, a guaranteed-passable route or
a vehicle dynamics simulation. Soil strength, traction, tire/track-soil
interaction, rollover, weather and vegetation compliance are not modelled,
and it is not a substitute for a site visit or a qualified assessment of a
specific vehicle on specific ground. A found route is a geometric candidate
under limits the reader typed in. Nothing about finding one asserts those
limits were the right ones for any real vehicle.

## Mobility profile

`terrainAccessTypes.ts` defines `TerrainAccessProfile`. Every limit a run
enforces is a value the caller declares, with no hidden default. The Lab's
form (`terrainAccessProfileForm.ts`) opens with every field blank. Walker,
ATV and 4x4 buttons fill the required fields from `TERRAIN_ACCESS_EXAMPLES`,
which states the basis of each figure; the values stay editable and are
labelled as examples to confirm for the reader's own platform, not a rating
or a safety limit. Picking one runs nothing. The applied profile records
which example it started from and whether any limit or policy was changed
(`origin` in the run record's profile, and the README's Profile section).

Grades are entered in degrees and converted once, in
`parseTerrainAccessProfileForm`, to the rise/run tangents the model compares
(the unit of `hornSlopeAspect`'s slope field). A degree field accepts only a
value strictly between 0° and 90°: outside that range the tangent would apply
a different limit from the one typed (190° reads as 10°, 270° as no limit at
all).

## DTM basis and units

`dtmTerrainAccessGrid.ts` converts the analysed `DtmGrid` (and, optionally,
an aligned DSM/nDSM) into a `TerrainAccessGrid`: elevation with a valid mask,
per-cell terrain confidence (0-100, `DtmGrid.confidence` unchanged) and the
DTM's coverage code, with an optional above-ground height layer and ROI mask.

A run refuses (`UNITS_UNRESOLVED`) rather than guess when the horizontal
scale is unresolved, when a geographic frame's latitude is unknown, or when
the vertical unit-to-metres factor is unresolved or not finite, because every
grade, cross-slope and step comparison needs real metric quantities. A grid
whose cell size is 0, negative or not finite, or whose arrays disagree with
its dimensions, is refused as `INVALID_GRID` before any cell is read.

## Eligibility and cost

`traversabilityCost.ts` separates direction-independent hard blocks (NoData,
outside ROI, low terrain confidence, ruggedness, above-ground obstruction)
from direction-dependent edge limits (longitudinal grade, cross slope, step
height). A cell can be fine to stand on yet unreachable from one heading and
reachable from another.

The minimum terrain confidence is a hard block only under the profile's
`block` unknown policy, and the run record marks it `evaluated` there. Under
`penalize` a cell below the minimum stays eligible and costs the same as it
would with any other minimum, because the support term is
`weight * (1 - confidence / 100)` whatever the minimum is. The minimum then
only sets the reported share of route cells below it, and the run record, run
card, diagnostics CSV and export README mark it `disclosed`, not `evaluated`.

The longitudinal grade of a move from cell A to neighbour B is the largest
of three rise/run tangents: the Horn gradient at A projected on the heading,
the Horn gradient at B projected on the heading, and |z(B) - z(A)| divided
by the edge's horizontal length in metres. Its cross slope is the larger of
the two endpoints' Horn components perpendicular to the heading. Both
figures are the same for A to B and B to A, and the grade is never lower than
what the edge itself climbs: a move out of a V-shaped valley floor, where the
centred Horn gradient is zero, is still gated on its real rise. The same
per-edge figures feed the limit check, the cost and the route diagnostics.

### Step height

The step limit applies to a height discontinuity, not to the rise of a
slope. The step of a move from A to its neighbour B by raster offset d
(`localStep.ts`) compares the move's rise z(B) − z(A) with the rise of the
terrain along the same heading just behind and just past it:

    behind = z(A) − z(A − d)        ahead = z(B + d) − z(B)
    step   = max(0, rise − max(behind, ahead), min(behind, ahead) − rise)

so the step is how far the rise falls outside the bracket of those two. A
plane of any slope, on any cell size, has a step of 0; a ledge of height h on
a plane of any slope has a step of h. Any rise between the two one-sided
rises is what a single change of grade between A − d and B + d produces (a
hill toe, a crest, a bank top), so it is not counted as a step. The mean of
the two would read such a change of grade as a step of half the change in
rise per cell (flat ground meeting a 19° slope on 2.566 m cells would read
0.44 m) and would amplify DTM noise more than the raw rise does.

When only one of A − d and B + d has an elevation (beside the grid edge or a
NoData cell) the bracket is that one rise; there a change of grade right at
the move reads as a step, so the estimate errs towards blocking. When
neither has one, the bracket is the Horn gradient at A and at B projected on
the move. A route over a move that read one side only reports step height
as `estimated` (`stepOneSidedRouteMoves` in the diagnostics), which only the
exploratory evidence policy allows.

A diagonal move passes between its two corner cells. Its step is the larger
of its own step along the diagonal and the easier of the two paths through a
corner, each the larger of its two orthogonal steps:

    step_diag = max(direct, min over corners c of max(step(A → c), step(c → B)))

so a one-cell berm or ditch running across the diagonal blocks it, while a
single high or low cell at one corner leaves the other corner open.

What it cannot resolve: a step is only seen at the grid's own resolution. A
ledge the DTM spreads over more than one cell (interpolation, or a coarse
cell) reads as slope and is judged by the grade limit instead. Two ledges
inside one cell read as one. Because the bracket allows one change of grade
anywhere in the four cells it reads, a ledge where the grade also changes
reads lower than its height by up to that change in rise per cell, which a
coarse cell makes larger: on 2.566 m cells a 20° slope changes the rise per
cell by about 0.93 m. The other way round, a level move between two risers
one cell apart (a tread between two steps, or a cell of noise between two
rough ones) reads the smaller riser as its own step, so on rough terrain the
step limit can close a cell the raw height differences would have left open.
The 3×3 local relief (the largest raw height difference around a cell) is
reported beside the route and is never compared with the step limit.

### Width and cost

Width clearance (`footprintClearance.ts`) treats each cell as its rectangle
and the vehicle as a disc of half the declared width. A cell is refused when
its centre is strictly closer than that half-width to a hard-blocked cell's
rectangle or to the survey edge; outside the grid counts as unsupported. A
vehicle exactly as wide as a corridor touches both sides and fits; a wider
one does not. When no cell the limits accept can hold the footprint, the run
is refused and the reason names the width.

A diagonal move is refused when either orthogonal cell beside it is
hard-blocked, at any width, so a route never passes the shared corner of
two unsupported cells. For a positive width the disc swept along the
diagonal must also stay clear of every hard-blocked rectangle, not only at
the two cell centres. A* search, the traversability map and the why-not
inspector apply this one edge rule.

Every eligible edge carries a declared, bounded soft cost, `distance * (1 +
sum of weight * utilization)`, that rises linearly with how much of a limit
a move uses. Grade enters that sum once, through the longitudinal term; the
step term reads the step above, so a smooth slope adds nothing to it. Every
weight must be a finite number of 0 or more, so no edge costs less than its
length and the A* heuristic stays admissible; a run or preview with any other
weight is refused with `INVALID_WEIGHTS`.

## Evidence gaps and the obstruction surface

The above-ground obstruction limit is evaluated from the terrain run's own
DSM, kept on the DTM grid. The obstruction surface takes the top return per
cell without ASPRS noise (classes 7 and 18); Withheld points are left out by
the gather. The full-cloud DSM and its products keep every return. The Lab
receives the surface bound to that run's DTM by the DTM product digest; a
surface built with a different terrain surface is refused with
`SURFACE_STALE`, and one whose origin, array lengths, row orientation,
horizontal CRS or vertical unit differ from the terrain's is refused with
`SURFACE_MISALIGNED`. Without such a surface the "Constrain above-ground
obstruction" control is disabled.

The profile's evidence-gap policy decides two kinds of cell: a cell whose
slope and aspect used a synthesised Horn neighbour (the grid's outer ring or
beside a NoData void), and, while the obstruction limit is evaluated, a cell
with no above-ground return. `conservative` blocks them. `exploratory`, the
default, allows them and reports their share of the route.

Under exploratory, cross-slope and longitudinal grade are marked `estimated`
rather than `evaluated` when any route cell's window left the grid or touched
NoData, and an evaluated ruggedness limit is marked `estimated` when any
route cell's VRM window holds such a cell. Under conservative, a ruggedness
limit also blocks any cell whose 3×3 ruggedness window holds such a cell, so
ruggedness is never `estimated` under conservative. The obstruction limit is
marked `estimated` under either policy when its surface was built from a
sample of the scan, and when any route cell has no above-ground return. The
run then states "Above-ground obstruction could not be checked on K of R
route cells: the surface has no above-ground evidence there, so those cells
are not known to be clear."

The points the surface rests on (sampled or not, points read and in the scan,
noise left out, Withheld treatment) are recorded with it. The run record, run
card and diagnostics CSV state the policy and these statuses, and the export
README repeats the statuses. The policy and the surface binding, with its
point basis, are part of the run's input digest
(`olv.simulation.terrain-access.input-digest.v5`). On a geographic frame the
digest also names the degree-to-metre model (`wgs84-degree-series`: the WGS84
meridional and parallel degree lengths at the grid latitude), so runs under
different conversions do not share an identity.

## Search

`aStarTerrain.ts` runs a deterministic 8-connected A* with a total
tie-break: lower f, then lower h, then lower cell index. It is admissible and
consistent because every edge multiplier is at least 1. The same grid,
profile and endpoints always produce the same route.

The run reuses the preview's grid, terrain features, eligibility and
traversability map when its inputs give the same preparation digest as the
preview's (the run's input digest plus the whole profile, the cost weights
and the run parameters); any difference and it prepares afresh. The result
and its record are the same either way.

## Route diagnostics, traversability map, why-not inspector

A found route's `RouteDiagnostics` (`routeDiagnostics.ts`) report the worst
conditions crossed, not a single cost number:

- maximum and p95 grade and cross-slope, per edge as defined above. The p95 is
  weighted by edge length: the smallest value whose edges cover at least 95% of
  the route length, with compensated sums and a 1e-12 relative tolerance, so an
  exact boundary such as 95 of 100 equal diagonal edges returns the 95th value;
- the largest step crossed (the figure the step limit applies to);
- the largest local relief touched;
- the minimum terrain confidence;
- which cost term dominated, each term summed as edge length times its weighted
  utilization so it is the share of the route cost it adds. A term adding less
  than 1% of the route's extra cost is not named as a driver.

The traversability map (`buildTraversabilityMap`) classifies every readable
cell as blocked, unknown, or low/moderate/high cost. The why-not inspector
(`whyNotEligible`) names, for any single cell, the declared limit that blocks
it, or that no in-bounds neighbour offers a viable move. When every move out
of a cell exceeds an edge limit, it names the move that misses by the
smallest excess relative to its own limit, so a step in metres and a grade or
cross slope in tangents are compared on one scale.

## Refusals

| Code | Meaning |
|---|---|
| `NO_DTM` | No terrain surface to route over |
| `UNITS_UNRESOLVED` | The horizontal scale or the vertical unit is not resolved, so grades and steps cannot be read in metres |
| `INVALID_PROFILE` | The mobility profile is not usable; the reason lists the fields |
| `INVALID_WEIGHTS` | A cost weight is negative or not a finite number |
| `START_BLOCKED`, `END_BLOCKED` | The start or goal cell is blocked |
| `NO_ROUTE` | No route connects the start and the goal (see below) |
| `INSUFFICIENT_EVIDENCE` | No cell in the grid is fit to route over: none has an elevation, or every one fails the declared limits |
| `TOO_LARGE` | The grid holds more cells than a run allows |
| `OBSTRUCTION_EVIDENCE_UNAVAILABLE` | The profile sets an above-ground obstruction limit and no aligned above-ground surface exists |
| `SURFACE_MISALIGNED` | The above-ground surface does not cover the same cells as the terrain |
| `SURFACE_STALE` | The above-ground surface was built with a different terrain surface |
| `INVALID_ROI` | A region-of-interest mask has the wrong length or values other than 0 and 1 |
| `INVALID_GRID` | A cell size or dimensions a run cannot read |

`START_BLOCKED` and `END_BLOCKED` say whether the cell is off the grid, has
no elevation (NoData), or which declared limit blocks it, in the why-not
inspector's words. `NO_ROUTE` grows the area each endpoint can reach over the
moves the search takes and stops at the smaller one. It names the reasons that
close the moves out of it, with their shares, for example "The start can reach
1,234 cells; the moves out of that area are closed by step height (61%), cross
slope (22%) and NoData cells (17%)." The survey edge is not counted.

The Lab adds two codes `runTerrainAccess`, a synchronous pure function, cannot
observe: `STALE_INPUT` when the terrain behind a preview or run may have
changed since the profile was applied, and `RUN_FAILED` for an internal
failure on the page or in the worker, with the controls given back.

## The Lab

`src/ui/fieldSimulation/terrainAccessLab.ts` is the page the user guide
describes. Apply profile and Find route compute in a background worker
(`src/app/fieldSimulation/`) that calls the same
`prepareTerrainAccessPreview` and `runTerrainAccess`;
`tests/fieldSimulationWorkerParity.test.ts` holds the map, the route, the
record and the package to the same bytes. Where no worker can start, both
steps run on the page after one animation frame.

On a page opened again from Results or the command palette, a cancelled Apply
profile keeps the route from before; an applied profile, also one that is
refused or fails, removes the route from the page, from Results and from the
3D view, and the map from the 3D view. Every refusal, including one because
the terrain result is out of date, removes the earlier route the same way and
turns Export package off.

The 3D overlay (`TerrainAccessOverlay`) follows Flow Pulse's `FlowOverlay`
lifecycle and is disposed through the same registry
(`registerTerrainAccessOverlayInvalidator`/`invalidateTerrainAccessOverlay`
in `lazyChunks.ts`) that `terrainAnalysisRunner.ts` calls for Flow Pulse.

## Exports

`src/export/terrainAccessPackage.ts` builds a ZIP with:

- the found route as GeoJSON;
- the traversability map as an Esri ASCII Grid raster;
- a diagnostics table, the sealed run record and a processing manifest;
- a reproducible `*.olv-field-sim.json` config;
- a scientific artifact passport bound to the raster, whose vertical datum is
  the one the README's CRS origin line and the `.prj` state, or `unknown`
  without a declared datum;
- a README that repeats this document's "never safe, drivable or passable"
  wording rather than paraphrasing it.

Re-running the config over the same terrain reproduces the same `resultDigest`.

Rasters and the route GeoJSON are placed as in the DEM package and the Flow
Pulse export:

- with a world origin and a CRS or WKT from the caller, they carry the real
  world corner in the dataset CRS, with a `.prj` sidecar when the CRS resolves.
  With no WKT, the `.prj` comes from the EPSG code, and none is written when the
  unit in the scan contradicts that code; the README says why;
- with a CRS but no world origin, the package writes no `.prj` and the README
  marks the CRS as not applied;
- otherwise the raster is written at a local (0, 0) origin and the README says
  so.

## Known limitations

The cell readout reports a real elevation with its unit when the terrain's
load-time recentring origin and vertical scale both resolve, and "unknown"
otherwise, through the same `ElevationReference` gate as Flow Pulse's
`flowGridCursor.ts`. Every grade and step figure is metric: the runner refuses
`UNITS_UNRESOLVED` before a result exists if the horizontal scale or the
vertical unit-to-metres factor does not resolve.

The run record's basis is read from the DTM's own `coverageMode` via
`simulationInputBasis()`; a full-resolution re-decode that strides down to a
point budget is stamped `'sampled'` there (`computeTerrainCore`). A terrain
run that analysed a subsample of a fully loaded scan keeps a grid that reads
`'full'`, so the Analyse panel passes an input coverage of `'sampled'`
(`inputCoverage`, which overrides the grid's mode in the run basis) and the
data basis the terrain report states (`src/process/flowTerrainCaveat.ts`). A
drawn area also keeps a grid that reads `'full'`, but it is not a sample:
every point inside it was read. The Lab records its coverage as `'area'`
(partial), and the limitation says only the drawn area was analysed. An area
whose outline came from a file is recorded as `'boundary-area'` and named a
boundary area. Terrain
Access and Flow Pulse therefore state the same basis as the terrain run. The
basis counts the cells with an elevation as `readableCells` (measured and
interpolated together); the key `measuredCells` carries the same count for
readers of earlier records.

Vehicle length is recorded, not enforced. Eligibility is a width-only disc
clearance; a swept-body orientation check would need a heading-aware
collision test this release does not implement.

No field or vehicle trial exists. The independent Python oracle
(`validation/terrain-access/oracle/terrain_access_oracle.py`) is a
cross-implementation check written inside this project, not an externally
maintained routing tool. See the `TERRAIN-ACCESS` claim's
`requiredEvidenceNote` for why E3 is this release's ceiling.
