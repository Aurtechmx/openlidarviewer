# Terrain Flow Pulse: method record

This is the developer and method record for Terrain Flow Pulse. The user
page is [terrain-flow-pulse.md](../terrain-flow-pulse.md).

Terrain Flow Pulse routes a conceptual surface-flow pulse over an OLV DTM.
Given a terrain surface and a routing model, it answers where topography
sends water from a chosen cell, where contributing area accumulates, and
where the surface holds a sink or an outlet. The code lives under
`src/simulation/flowPulse/`; the shared simulation record and input-basis
types live in `src/simulation/`.

Every result is SIMULATED. It describes the declared model applied to the
declared terrain product. It does not create new measured evidence and does
not predict a real-world outcome.

## What this is not

Terrain Flow Pulse is not rainfall-runoff modelling, hydraulic flood
modelling, storm-sewer modelling, infiltration modelling, soil-saturation
modelling, channel hydraulics, flood-depth prediction or time-to-peak
prediction. The routing takes no rainfall as input and animates no
physically timed water velocity. Flow accumulation counts cells that drain
through a cell, itself included, never water, and a pulse is a visual
traversal of an already-computed topographic routing graph, not a simulated
flood wave. The Lab's rainfall control adds one separate, labelled estimate
on top of the routing, the rational-method peak flow described under
Rainfall estimate below; it changes nothing in the routing, the run record
or its digests. See `docs/validation/claim-register.yaml` for the claims
`TERRAIN-FLOW-PULSE` and `TERRAIN-FLOW-DEPRESSION-INVENTORY`, which state
the exact approved and prohibited claim language.

## DTM basis

Routing reads the canonical OLV DTM through `dtmFlowGrid.ts`, never a second
terrain reconstruction. `terrainDtmToFlowGrid` converts the analysed
`DtmGrid` into a `FlowGrid`: elevations, a per-cell valid mask, and the two
per-axis cell lengths in metres, named `cellMetresX` and `cellMetresY`. A
cell with no ground return is absent from the grid, not an elevation of
zero, so a survey gap reads as a wall rather than as a low point flow could
drain into.

The grid carries no coordinate reference system and no world origin, only
physical distance. D8 needs nothing more to rank a diagonal against a
cardinal neighbour on an anisotropic grid, and an export of the routed field
states its rasters are in a local frame unless the caller supplies a real one.

Every run declares a `SimulationInputBasis`, defined in
`src/simulation/simulationInputBasis.ts`: how much of the source the terrain
behind it saw (full, resident-only, or sampled), whether Withheld points
were excluded (a tristate; null means undeclared, not "no"), whether the
horizontal scale resolved, how many cells carry an elevation the model may
read (`readableCells`), and how many of those are interpolated
(`interpolatedCells`). Readable cells are measured and interpolated cells
together; the record also carries the same count under the older key
`measuredCells`, which is therefore not a count of measured ground.
`basisLimitations()` turns the basis into the sentences a reader sees, and a
resident-streamed or sampled terrain is named as such. The Lab takes the
data basis the terrain report states: a terrain run that analysed a
subsample of a fully loaded scan reads as sampled here too. A drawn area is
not a sample, since every point inside it was read: the run records coverage
`area` (partial), and its limitation says only the drawn area was analysed.
An area whose outline came from a file is recorded as `boundary-area`.

## Raw vs conditioned

Two terrain-conditioning modes exist, declared explicitly per run through
`FlowConditioning` in `flowPulseRunner.ts`.

Raw mode routes the DTM as delivered. A cell with no lower neighbour keeps
its flow as a sink. Real depressions, such as a quarry sump, a kettle hole,
or a borrow pit, are real terrain, so raw mode is often the better
inspection mode: nothing is filled.

Conditioned mode (`priority-flood`) routes over a second, conditioned
surface built by `priorityFlood()`. The canonical DTM is never modified; the
run reports how many cells were raised, the deepest rise, and, through the
depression inventory described below, which cells that rise touched. The
result is called a conditioned drainage surface, never corrected terrain.

### Priority-Flood

`src/simulation/flowPulse/priorityFlood.ts` implements Barnes, Lehman and
Mulla (2014). It floods inward from the edge of the mapped surface, always
advancing from the lowest cell reached so far, and raises a cell reached
from below to the level it was reached at: the elevation water would have to
reach to spill out of the depression holding it. It is one O(n log n) pass
over a binary min-heap ordered by that spill level, then by insertion order,
so cells at one level are taken first in, first out and resolve the same way
on every run.

Each filled cell is raised a small amount above the cell it was reached
from, turning what would otherwise be a plateau (no descent, so D8 would
report it flat) into a surface with a deterministic path out. By default the
rise is one Float64 step (`fillEpsilon: 'float64-step'`), the smallest the
conditioned surface can hold, as Barnes, Lehman and Mulla specify with
`nextafter`. The conditioned surface is a Float64 copy of the Float32 DTM,
and that is what D8 routes on. The rises add up along a flat, one per cell,
so the far end of a long flat stands highest. On a Float32 surface one step
is 6.1e-5 m at 600 m, so a few hundred cells would climb past an exit only a
centimetre above the true spill point and D8 would drain the far end of the
flat over that exit. A Float64 step is 2^-29 of a Float32 step at the
same height, so a chain of fewer than 2^29 cells stays below the next height
the Float32 DTM can hold, and no exit above the spill level can be
overtaken. The flood itself is ordered by the spill level without the rise,
so the order it advances in never depends on how far a chain has climbed,
and the spill levels match those of a flood with no rise at all.

A fixed rise in the vertical unit can be asked for instead. It adds up the
same way, and on a long flat it can carry the far end above a nearby exit
that is only slightly higher than the true spill point, so D8 may then
drain part of the flat over that exit; the spill levels and fill figures
stay correct. The epsilon is not fill. Following Barnes, Lehman and Mulla, a
cell counts as filled only when its original height is strictly below the
spill level it was reached from; a cell level with that spill level (a flat)
rises by the epsilon alone and is counted separately as
`flatCellsResolved`. The `cellsRaised`, `maxFillDepth` and `fillDepthSum`
figures cover filled cells only, and a fill depth is the spill level minus
the original height, never inflated by the epsilon chain across a filled
depression. A rise too small to change the value it is added to, such as a
fixed rise below the Float64 spacing at that height, leaves the cell where
it was; every such absorption is counted in `epsilonAbsorbed` rather than
assumed to have applied.

D8 treats NoData as a wall, and conditioning is seeded consistently with
that. By default, when `fillNoData` is set to `wall`, the flood is seeded at
the edge of the mapped surface: the cells on the grid's boundary and the
cells beside NoData that reaches it, which lies outside the survey. A survey
hole the data encloses is never read as a drainage exit. A region NoData
fully encloses has no route to that edge and keeps its elevations, counted in `cellsUnreachable` rather than silently
left out of the total. The declared alternative, `fillNoData: outlet`
(registered as `olv.simulation.terrain-flow.priority-flood.gap-outlet`),
also seeds every cell touching a gap. That suits a gap that is open water a
LiDAR survey left empty. It is never the default, because over a real survey
hole it invents an exit that was never surveyed.

## D8 routing

`src/simulation/flowPulse/d8Flow.ts` implements O'Callaghan and Mark (1984).
For each valid cell, the eight neighbours are inspected in a fixed order:
east, northeast, north, northwest, west, southwest, south, southeast. The
cell drains to whichever neighbour offers the strictly greatest drop per
metre of physical distance, with ties broken by that fixed order rather than
by array layout. The diagonal distance is computed as
`hypot(dx * cellMetresX, dy * cellMetresY)`, never as `sqrt(2) * cellSize`,
so an anisotropic grid, including a geographic frame where each axis uses
the WGS84 degree length at the grid latitude (the east-west one is about the
cosine of latitude times the north-south one), ranks a diagonal against a
cardinal neighbour by real geometry.

A cell with no downslope neighbour is a sink, a flat or an outlet, and raw
mode reports which one rather than choosing for it. A sink has every neighbour
strictly higher or invalid, and flow stops. A flat has no neighbour lower
but at least one equal, and is reported unresolved rather than given an
arbitrary direction from iteration order. An outlet sits on the edge of the
mapped surface, on the grid boundary or beside NoData outside the survey,
with nowhere lower to go on it, so flow leaves the analysed extent there. A
stream that enters the survey appears instead as a channel that starts at
the edge: its
upstream cells lie outside the data, so its area is a lower bound (see Edge
contamination below).

A cell with no elevation is neither routed nor routed into: flow does not
cross NoData.

## Flat handling

This is the one place raw mode is incomplete rather than approximate.
Draining a flat by array order would pass iteration order off as topography,
so `d8Flow` reports a flat cell as unresolved and stops there. A flat
resolves to a direction only under conditioning: Priority-Flood's optional epsilon breaks a filled plateau into
a surface with real descent, and a run over that surface routes every cell
the epsilon reached. The fixture
`validation/field-simulation/fixtures/flat-plateau-outlet.json`, TF-5 in the
validation set, pins this behaviour: a flat interior only routes where a
cell has direct or diagonal line of sight to the one lower notch in its rim,
and the rest of the plateau reports flat.

## Accumulation

`src/simulation/flowPulse/flowAccumulation.ts` computes, for every cell, the
number of cells that drain through it, itself included, in dependency order
(a topological sort over the D8 graph). Contributing area in square metres
is a separate step, `contributingAreaM2()`, gated on the caller's
declaration that the horizontal scale is known. When it is not known, the
function returns null and the run reports cell counts only. Accumulation is
never labelled discharge.

## Depression inventory

`src/simulation/flowPulse/depressionInventory.ts` catalogues sinks and
filled depressions individually, since one grid-wide raised-cell count
cannot tell one deep borrow pit from fifty shallow potholes.

Raw mode lists every D8 sink as its own one-cell candidate, a pinpoint
rather than a measured extent: the extent of a depression is what
Priority-Flood computes, so raw mode claims none. The largest raw candidate
is one cell, with its one-cell area, and the summary states that; its fill
depth and outlet elevation stay empty.

Conditioned mode groups the cells Priority-Flood filled, those whose
original height is strictly below their spill level, into 8-connected
depressions, the same adjacency D8 routes over. A level plateau lifted only
by the epsilon is not a depression and is not listed. For each depression it
reports: cell count; area in square metres when the horizontal scale is
resolved, cell count only otherwise; the deepest fill within that
depression, its spill level minus the cell's original height; and its
outlet elevation, the lowest raw elevation among the valid, unfilled cells
touching it, where the flood entered before finding higher ground.

Each conditioned depression also carries its terrain storage to spill: the
sum over its cells of the spill level (without the epsilon) minus the
original height, times the cell area, in cubic metres once the vertical unit
is converted to metres. A 100 m² flat floor under a 1 m rim holds 100 m³, and
the totals add up to the run's fill-depth sum times the cell area. It
assumes the mapped ground holds the water; a culvert or buried drain can
change what ponds. Raw mode, an unresolved horizontal scale or a vertical
unit not known in metres leave it empty, and the package README says which.

Sink count is always read off the raw, unconditioned surface, whichever
surface the run routed over. Conditioning removes most interior sinks by
construction, so a count off the conditioned routing would mostly report
that conditioning worked. The figure labelled "Sinks on raw terrain" on the
result card, in the README and on the drainage sheet, and `sinkCount` in
`summary.csv`, are this raw count, so a Priority-Flood run and a raw run over
the same terrain give the same figure. Flats and outlets are read off the surface the run routed
over.

Depressions rank by largest cell count first, in a deterministic order.
Single-cell raw candidates, which carry no size to rank by, order by grid
position instead. Both tie-break on the lowest member cell index, never on
component-discovery order.

The method is registered as `olv.simulation.terrain-flow.depression-inventory`,
version 2. Do not call every single-cell sink a natural pond. A one-cell raw
candidate is a pinpoint, and even a catalogued conditioned depression is a
topographic computation, not a field-surveyed pond.

## Click-to-pulse and catchment

`pulseFrom()` traces the already-computed downstream path from a start cell
to a sink or an outlet, using `traceDownstream` in `d8Flow.ts`, with a
visited guard against a corrupted field (every D8 step is strictly downhill,
so the receiver graph has no cycle). Animation speed is presentation only;
the path carries the scientific identity.

`catchmentFrom()` walks the D8 receiver graph backwards from a selected
outlet, using `catchmentOf` in `flowAccumulation.ts`, and returns every cell
that drains through it.

## Rainfall estimate (rational method)

The Lab's rainfall control sets a rainfall intensity i in mm/h (1 to 200,
default 25) and a runoff coefficient C (0.05 to 1). For a selected outlet,
and for the end of a traced path, the Lab shows the steady-state peak flow
by the rational method (Kuichling 1889),

    Q = C · i · A,

with i converted to m/s by dividing by 3.6e6 and A the cell's contributing
area in m², its upstream cell count times the cell area. Q is shown in L/s
below 1,000 L/s and in m³/s from there up. In HEC-22's SI form,
Q = C·I·A / 360 with I in mm/h and A in hectares; the two agree, and
`tests/rationalDischarge.test.ts` pins that. The code is
`src/simulation/flowPulse/rationalDischarge.ts`, registered as
`olv.simulation.terrain-flow.rational-peak`, version 1.

The ground-cover presets are midpoints of published ranges, never site
measurements:

| Preset | C range | Source |
|---|---|---|
| Woodland, mature and in good condition | 0.02 to 0.15 | Schwab, Fangmeier, Elliot and Frevert 1993, soil group B, 25 to 200 mm/h |
| Grass on sandy soil, 2 to 7 % slope | 0.10 to 0.15 | HEC-22 |
| Grass on heavy soil, 2 to 7 % slope (the default) | 0.18 to 0.22 | HEC-22 |
| Unimproved ground | 0.10 to 0.30 | HEC-22 |
| Asphalt paving | 0.70 to 0.95 | HEC-22 |

HEC-22 is FHWA HEC-22, Urban Drainage Design Manual, 3rd edition
(FHWA-NHI-10-009, 2009), Table 3-1, after ASCE (1960).

What the estimate assumes, as the Lab and the exports state it:

- rain falls uniformly over the whole catchment and lasts at least its time of
  concentration, so all of it contributes at once (steady state);
- C lumps infiltration, storage and every other loss into one coefficient;
- the area comes from D8 single-direction routing over the raw or the
  Priority-Flood conditioned surface, whichever the run used, so in conditioned
  mode depressions are filled and drain through;
- there is no storage, timing, infiltration model or channel hydraulics.

It is not a flood or water-depth prediction. HEC-22 limits the method to drainage areas below 80 ha (0.8 km²);
a larger catchment is flagged beside its figure.

The figure is withheld, in the same words as every other metric figure,
whenever the horizontal scale is not resolved, since there is then no area in
square metres. An edge-contaminated catchment's peak flow reads "at least",
because its area is a lower bound.

With a catchment outlet set, the rainfall section compares three intensities
at that outlet: the slider's, and two that can be edited, which start at half
and double it. The area and C are stated once above the rows, and each row
calls the same estimate, so 3,600 m² at C 0.5 gives 12.5, 25 and 50 L/s at
25, 50 and 100 mm/h. The lower bound and the withheld rule apply to every
row, and the map keeps drawing the slider's setting. It is peak-flow
sensitivity under assumed uniform rainfall, not a design storm.

The map follows the estimate. A cell is drawn as a channel when its estimated
peak flow reaches a fixed display threshold of 1 L/s, so raising the rainfall
or C draws more of the network. An area equal to the threshold's area counts
as reaching it, and the map and the drainage sheet's network apply the same
test. Line width and brightness, and the particles'
number and brightness, follow log10 of the peak flow on a fixed scale from
1 L/s to 1,000 L/s. Particle speed still follows the upstream cell count: it
is a display encoding, never a water velocity. Without square metres the map
keeps the upstream-count lines. The 3D drainage overlay always draws the
upstream count.

## Edge contamination

A contributing area is complete only when everything upslope of the outlet is
on the grid. `src/simulation/flowPulse/edgeContamination.ts` flags each cell
whose D8 upslope area holds a survey-edge cell (on the grid border, or beside
NoData that reaches the border) that routes into the surface: ground outside
the survey may also drain through such a cell, so its area is a lower bound.
This is the D8 edge-contamination criterion of the WhiteboxTools
EdgeContamination tool (Lindsay 2016). An edge cell that is itself an outlet
is not a seed, since flow leaves there, and a hole the survey encloses is a
wall, not outside ground. Seeds are pushed downstream in dependency order, so
a catchment is contaminated exactly when its outlet cell is. Registered as
`olv.simulation.terrain-flow.edge-contamination`, version 1.

Wherever such an area appears, the output marks it:

- the result card counts the contaminated cells and marks the largest
  contributing area;
- the Largest drainage figure reads "≥";
- the selection panel writes "at least: the catchment reaches the survey edge,
  so ground outside the survey may also drain here";
- the peak flow, the watershed GIF and the export package carry the same lower
  bound.

The largest drainage drains to the cell with the largest upstream count, and
one test (`largestDrainageReachesEdge`, in the same module) says whether it
reaches the survey edge, for the Lab and the exports alike. When it does, the
package README's Largest contributing area line puts "at least" before the
figure and "(reaches the survey edge)" after it, `summary.csv` gives
`maxContributingAreaIsLowerBound`, the row after `maxContributingAreaM2`, as
`true`, and the drainage sheet's Largest drainage line puts "at least" before
the area, in every export language. When it does not, the lines give the
figure alone and the flag is `false`. Without square metres the area is
withheld and the flag is empty.

## Pour-point snapping

A D8 channel is one cell wide, so a click one cell beside a trunk picks a
hillslope cell whose catchment is a handful of cells. In catchment mode a
pointer click therefore moves the outlet to the cell with the highest
upstream count within 2 cells (a square window), the standard snap-pour-point
step (as in the WhiteboxTools SnapPourPoints tool); ties keep the clicked
cell, then the nearest. The Lab says where it moved the outlet from, the
Snap outlet to channel button turns snapping off, and a keyboard selection is
always exact. Registered as `olv.simulation.terrain-flow.pour-point-snap`,
version 1; the export package records the cell that was picked.

When the outlet moved, one line under the outlet gives the contributing area
at the clicked cell and at the outlet: square metres, or cell counts without
a scale, each "at least" where its drainage reaches the survey edge, and
"original area unavailable" where the clicked cell has no data. It gives no
percentage, since one of the two may be a lower bound. A move across a
divide shows as two very different areas.

## Watershed GIF

With a catchment drawn, Export GIF writes an animated GIF of it,
`<name>-watershed-<col>-<row>.gif`. Frames reveal the catchment by D8 flow
length to the outlet: the distance along each cell's D8 path, one cell size
for an orthogonal step and √2 cell sizes for a diagonal one on a square grid,
computed in one pass up the reverse D8 tree from the outlet
(`src/simulation/flowPulse/flowLength.ts`, registered as
`olv.simulation.terrain-flow.flow-length`, version 1). Frame k shows the cells
with flow length at most L_k = L_max · k / 36, coloured by flow length on
viridis over a grey hillshade of the DTM; the last frame holds the complete
catchment for three seconds. It is labelled flow length, never time: no
velocity is modelled.

Each frame carries:

- a title naming the outlet's column and row and the source file;
- the frame label "flow length ≤ X m", a legend with metre ticks and a scale
  bar in metres;
- a north arrow (grid north of the scan's projected CRS; grid row 0 is the
  southern row, so north is up);
- a footer with the method and surface, the cell size, the contributing area
  (marked as a lower bound when edge-contaminated), the peak flow at the
  current rainfall and C, the CRS, the OLV version and the date.

Cells outside the catchment are shaded darker, NoData is dotted, the outlet
is ringed, and the channel lines at the current rainfall are drawn as the
reveal reaches them. Cells stay square (each is an s × s block of pixels, or
one pixel per d × d cells on a catchment wider than the page) and the image is
at most 1,000 px on its long side. The encoder (`src/export/gifEncoder.ts`)
writes GIF89a with one 256-colour palette and a looping animation, with the
same provenance as a plain-text comment.

## Parameters

`FlowPulseParams`, defined in `flowPulseRunner.ts`, takes the following
fields.

`conditioning` is `raw` or `priority-flood`. `routing` is `d8`, the only
routing model this release ships; multi-flow direction and D-infinity are not
implemented. `interpolated` is
`route`, which routes over interpolated DTM cells while disclosing the
count, or `block`, which restricts routing to measured ground only.
`fillEpsilon` is the rise above the cell a filled cell was reached from
when conditioning: `float64-step` (the default) for one Float64 step, or a
fixed rise in the vertical unit; `float32-step` is refused with a message
naming `float64-step`. `fillNoData` is `wall` by default, or `outlet`; it controls
how conditioning reads a NoData cell, while routing always treats NoData as
a wall regardless of this setting. `maxCells` refuses a grid above this cell
budget, 4,000,000 by default, rather than silently striding it.
`withheldExcluded` is the caller's declaration about Withheld points behind
the DTM, a tristate that defaults to whatever the terrain gather stamped on
the DTM.

## Failure and refusal states

`runFlowPulse` returns a typed refusal rather than a partially filled
result. The codes are `NO_DTM`, `NO_VALID_CELL`, `TOO_LARGE`, and
`UNITS_UNRESOLVED`, the last covering a geographic frame with unknown
latitude, since the east-west cell length cannot be derived without it. An
unresolved horizontal scale on a projected frame does not refuse the run:
direction is computable from the ratio of the two axis lengths, so the run
proceeds, reports cell counts, and withholds every square-metre figure.

## Limitations

D8 is single-flow-direction. Real water divides across a divergent
hillslope; D8 sends every cell's flow to exactly one neighbour regardless.
Raw mode's flats are reported, not resolved, as described above under Flat
handling. Interpolated DTM cells are routed over by default, so a path may
cross ground no return landed on, and the run's limitations state how many.
Whether Withheld points were excluded from the terrain behind a run is
often undeclared; the run then records it as undeclared. A grid above
4,000,000 cells is refused. The drainage sheet's catchment study needs a
Priority-Flood run with complete coverage and a known horizontal scale. A run computes in a background worker
(`src/app/fieldSimulation/`), or on the page after one animation frame where
no worker can start; it is the same `runFlowPulse` call either way, and
`tests/fieldSimulationWorkerParity.test.ts` holds its result, record and
package to the same bytes. The depression
inventory is recorded at E3, below the routing claim's E4, because only its
conditioned mode was compared against an external tool (TauDEM 5.3.8
PitRemove); see `docs/validation/claim-register.yaml`, entry
`TERRAIN-FLOW-DEPRESSION-INVENTORY`. The routing claim's comparison against
TauDEM and GRASS GIS on real terrain is described in
`validation/protocols/flow-pulse-external-references-v1.md`.

## Method registry

Ten methods are registered under the `terrain-flow` prefix:
`olv.simulation.terrain-flow.d8` (single-flow-direction routing),
`olv.simulation.terrain-flow.priority-flood` (depression conditioning with
NoData as a wall), `olv.simulation.terrain-flow.priority-flood.gap-outlet`
(the same with NoData gaps as drainage exits),
`olv.simulation.terrain-flow.accumulation`,
`olv.simulation.terrain-flow.catchment`,
`olv.simulation.terrain-flow.depression-inventory`,
`olv.simulation.terrain-flow.rational-peak`,
`olv.simulation.terrain-flow.edge-contamination`,
`olv.simulation.terrain-flow.flow-length` and
`olv.simulation.terrain-flow.pour-point-snap`. Current versions, change notes
and citations are in [science/METHOD_REGISTRY.md](../science/METHOD_REGISTRY.md).

## Reproducibility and the run record

Every run seals a `FieldSimulationRunRecord`, defined in
`src/simulation/simulationRunRecord.ts`: source identity and basis, the
model and its registered methods, every parameter, a flat result summary,
the limitations the reader must be told, and a SHA-256 digest over all of
the above except the run's own id and generation timestamp. Re-running one
saved configuration and getting the same digest is what "reproducible"
means here.

That digest does not cover the routed arrays byte for byte. A second figure,
`result.fieldDigest`, computed in
`src/simulation/flowPulse/flowFieldDigest.ts`, is a second SHA-256 over the
receiver, direction and status arrays, the upstream counts, and the
conditioned elevations when conditioning ran. The conditioned elevations
are hashed at Float32, the precision of the DTM they came from, although
routing ran on the Float64 surface: the filled levels survive that rounding
exactly, and the Float64 rise that orders a filled flat, which does not, is
recorded by the receivers it produced. Two runs can share every
summary figure, such as an identical sink count, flat count, outlet count
and maximum upstream count, while routing to opposite edges of the grid, and
only the field digest tells them apart.

## Exports

`buildFlowPulsePackage` in `src/export/flowPulsePackage.ts` builds the Flow
Pulse deliverable as one ZIP, with the DEM package's Esri ASCII Grid writer.

The package contains an accumulation raster and a direction raster, one
value per DTM cell. When the caller supplies a world origin and the DTM's
raster frame (its `originH1`/`originH2` corner offset and cell size, in
source units), the lower-left corner is the world origin plus that offset and
the rasters use the source cell size. Without both, the rasters sit at a
local (0, 0) corner in metres. An anisotropic grid's rasters are written at the X cell
size, since the ASCII Grid format has one cell-size field, and the README
states the true per-axis sizes. A sinks-and-depressions CSV lists the
depression inventory, largest first; its last column,
`terrainStorageToSpillM3`, is the terrain storage to spill described above.

A downstream path and a queried catchment are written only when the caller
supplies them:

| File | Form | Notes |
|---|---|---|
| Downstream path | GeoJSON, one vertex per cell centre | A `coordinateFrame` field reads `scan-crs` when the export is placed and the CRS name resolved, `scan-source-coordinates` when it is placed and no CRS name resolved, and `local-planar-metres` when it is not placed (no world origin or no raster frame), as in the Terrain Access export. An unmarked GeoJSON file implies WGS84 longitude and latitude by the format's own default. |
| Catchment | Raster mask | Not a traced polygon, since no boundary-tracing algorithm is implemented. |

With a catchment and the DTM, `<name>-main-channel-stations.csv` lists the
catchment's main channel from the divide end to the outlet, one row per cell:

- the flow distance from the divide end;
- the ground (original DTM) height and the filled drainage surface height,
  both above the outlet's filled level;
- the conditioning rise (spill level without the epsilon, minus the ground);
- the support of the ground height (measured, interpolated or none);
- the cell's column and row.

The heights are empty when the vertical unit is not known in
metres. These are the values the watershed study's profile draws: on a
channel nothing filled the two heights coincide, and a 1 m pit shows 1 m of
rise at its own station.

A summary CSV and the sealed run record hold the figures. A reproducible
`.olv-field-sim.json` config re-runs the export over the identical DTM and
reproduces the exported field digest (`tests/flowPulsePackage.test.ts`). A
processing manifest (`src/science/processingManifest.ts`) is an ordered,
hash-chained record of the methods that ran; every package lists the
edge-contamination step, since the largest drainage's bound comes from it. A
scientific artifact passport (`src/science/scientificArtifactPassport.ts`) is
an unauthenticated provenance record (a self-consistency check, not a
signature) bound to the accumulation raster, as the DEM package's is to its
bare-earth raster. It records source and input digest, the registered method
ids, the processing-manifest head and the result digest. Its vertical datum is the one the README's CRS origin line and the
`.prj` state; without a declared datum it reads `unknown`.

The README states OLV version, source identity and digest, input basis,
parameters, units, results, assumptions, limitations and reproduction steps.
It states SIMULATED and never claims flood, runoff or discharge outside an
explicit negation. A SHA256SUMS file lists the SHA-256 of every file in the
package.

The Lab's Export package (ZIP) button (`buildFlowPulseExport` in
`src/ui/fieldSimulation/flowPulseLab.ts`) passes the world origin, the CRS
name and WKT, the DTM's raster frame, the vertical origin and the terrain
verdict. The CRS is written as a `.prj` only when the export is placed (a
world origin and the raster frame are also supplied); otherwise the rasters
are in local metres and the README marks the CRS as not applied. With no WKT the
`.prj` comes from the EPSG code, and none is written when the unit in the scan
contradicts that code; the README says why. When the
vertical origin is known and the vertical unit resolved, the depression table's
`outletElevation` is the source elevation the Lab's readout shows. Otherwise
the readout shows no elevation, and the column is `outletElevationLocal`, in
the load-time recentred frame. A Blocked or Preview terrain run puts its
verdict and the interpolated share of the surface at the top of the
README. A terrain run that analysed only part of the scan is Preview here,
as it is in the terrain report, unless its surface is Blocked, which stays
Blocked. When only the partial basis holds the run, the README and the
drainage sheet name that as the cause, as the banner does. When the surface
grade sets the verdict, the interpolated share stays the reason, and the
partial coverage follows as a further fact.

With a catchment selected, the package also names its outlet. The README's
Catchment outlet section and `<name>-catchment-outlet.json` give:

- the outlet's column (from the west) and row (from the south);
- its cell-centre position in the same frame as the rasters (`coordinateFrame`
  as for the path);
- the cell the click picked when the outlet was snapped;
- the cell count and the contributing area (withheld without metres);
- the edge-contamination flag, which makes the area a lower bound.

When the Lab shows a peak flow, the package also records the rainfall
intensity and C, with the preset and its published range. It records the
rational-method peak flow at the outlet and at the end of a traced path (also
in the path GeoJSON's properties), the lower-bound and area-limit flags and the
assumptions. The processing manifest lists the rational-method,
edge-contamination and snapping steps that applied.
