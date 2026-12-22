# Terrain Access

Terrain Access screens a possible route between two cells on the terrain model
(DTM) from a terrain run, against limits you enter for a walker or vehicle. It
answers whether a route exists under those limits, where it runs, and what the
worst conditions along it were.

Every result is a geometry-based screening: it applies the limits you entered
to the stated terrain product. The approved and prohibited claim wording is in
the `TERRAIN-ACCESS` entry of
[validation/claim-register.yaml](validation/claim-register.yaml). The cost
model, step-height maths, search rule, digests and tests are in
[methods/terrain-access.md](methods/terrain-access.md).

## What this is not

Terrain Access never states or implies that a route is "safe", "drivable"
or "passable". It is not a safety assessment, it does not guarantee that a
route is passable, and it does not simulate vehicle dynamics. Soil strength,
traction, tire or track contact with the soil, rollover, weather and
vegetation are not modelled, and it does not replace a site visit or a
qualified assessment of a specific vehicle on specific ground. A found route
is a geometric candidate under limits you typed in. Finding one does not mean
those limits were right for any real vehicle.

## Mobility profile

Every limit is a value you enter; the form opens blank. Walker, ATV and 4x4
buttons fill the fields with example values and state the basis of each. The
values stay editable and are labelled as examples to confirm for your own
platform, not a rating or a safety limit. Picking an example does not run
anything. The applied profile records which example it started from and
whether you changed it.

Grades are entered in degrees, between 0° and 90°.

The profile sets:

- the steepest grade along the route and the steepest cross slope;
- the highest step (a ledge or kerb);
- the vehicle width;
- the lowest terrain confidence to accept, and whether a cell below it is
  blocked or only costs more;
- optional limits on ruggedness and above-ground obstruction;
- the evidence-gap policy (see below).

## How a route is judged

Some cells are blocked whatever the heading: no data, outside the region of
interest, terrain confidence too low (when the profile blocks it), too rugged,
or an obstruction too high. Grade, cross slope and step depend on the heading,
so a cell can be reachable from one side and not from another.

Under penalize, the minimum is reported, not enforced: a cell below the
minimum confidence stays eligible, and the run reports the share of the route
below it.

The grade of a move is never lower than what the move itself climbs, and it is
the same in both directions.

The step limit applies to a sudden change in height, not to the rise of a
slope. A smooth slope has no step; a ledge on a slope has a step of its height.
A step is seen only at the grid's own resolution: a ledge spread over more
than one cell reads as slope and is judged by the grade limit, and two ledges
in one cell read as one.

The vehicle is treated as a disc as wide as the stated width. A cell is
refused when that disc would overlap a blocked cell or the survey edge. A
vehicle exactly as wide as a corridor fits; a wider one does not. A diagonal
move never squeezes between two blocked corner cells. When no accepted cell
can hold the width, the run is refused and the reason names the width.

Among the moves that pass every limit, a move costs its length, raised by how
much of each limit it uses. The search finds the lowest-cost route. The same
inputs always give the same route.

## Evidence gaps and obstruction

The obstruction check uses the terrain run's own surface. Without one, the
"Constrain above-ground obstruction" control is off.

The evidence-gap policy decides cells at the grid edge or beside a gap in the
data, whose slope had to be estimated, and, when obstruction is checked, cells
with no above-ground return:

- exploratory (the default) allows them and reports their share of the route,
  marking the affected limits as estimated;
- conservative blocks them.

When some route cells have no above-ground return, the run says "Above-ground
obstruction could not be checked on K of R route cells: the surface has no
above-ground evidence there, so those cells are not known to be clear."

## Reading the result

A found route reports the worst conditions it crossed as separate figures,
not only as a single cost:

- the maximum and 95th-percentile grade and cross slope;
- the largest step crossed;
- the largest local relief touched (reported, never compared with the step
  limit);
- the lowest terrain confidence;
- which cost term added most to the route.

The traversability map sorts every cell into blocked, unknown, or low,
moderate or high cost. Inspect a cell names the limit that blocks it,
or that no neighbour offers a move. When every move out of a cell fails, it
names the move that misses its limit by the least.

## Refusals

A refused run names the reason:

| Code | Meaning |
|---|---|
| `NO_DTM` | No terrain surface to route over |
| `UNITS_UNRESOLVED` | The horizontal scale or the vertical unit is not resolved, so grades and steps cannot be read in metres |
| `INVALID_PROFILE` | The mobility profile is not usable; the reason lists the fields |
| `INVALID_WEIGHTS` | A cost weight is negative or not a finite number |
| `START_BLOCKED`, `END_BLOCKED` | The start or goal cell is blocked; the reason says whether it is off the grid, has no data, or which limit blocks it |
| `NO_ROUTE` | No route connects the start and the goal; the reason names what closes the area around the smaller end, with shares |
| `INSUFFICIENT_EVIDENCE` | No cell in the grid is fit to route over: none has an elevation, or every one fails the limits |
| `TOO_LARGE` | The grid holds more cells than a run allows |
| `OBSTRUCTION_EVIDENCE_UNAVAILABLE` | The profile sets an above-ground obstruction limit and no aligned above-ground surface exists |
| `SURFACE_MISALIGNED` | The above-ground surface does not cover the same cells as the terrain |
| `SURFACE_STALE` | The above-ground surface was built with a different terrain surface |
| `INVALID_ROI` | A region-of-interest mask has the wrong length or values other than 0 and 1 |
| `INVALID_GRID` | A cell size or dimensions a run cannot read |
| `STALE_INPUT` | The terrain changed after the profile was applied |
| `RUN_FAILED` | An internal failure; the controls come back |

An example of a No route reason: "The start can reach 1,234 cells; the moves
out of that area are closed by step height (61%), cross slope (22%) and NoData
cells (17%)."

## Using the page

The Terrain Access page opens from its row on the Analyse home or from the
command palette. It has five stages: Ground surface, Describe the vehicle,
Pick start and goal, Run the route, and Read or export. A row of dots shows
the current stage.

Apply profile and Find route run in the background, with a progress line and
a Cancel. A cancelled Apply profile returns to the form as typed. A cancelled
search keeps the route from before, and moving the start or goal stops a
search. Edit the profile removes the route from the page, from Results and
from the 3D view. Where no background worker can start, the step runs on the
page, the waiting line says so, and a large grid can hold the page until it
ends.

Start and goal are picked on a 2D grid with the mouse or keyboard (arrow keys
move, Enter or Space selects); once the start is placed, the next selection sets the goal. Inspect a cell works before any route exists.
The finished run shows the route on the grid and in the 3D scene. The run card
states the limits applied, in degrees (with the grade tangent beside each) and metres, for a refused run too. The export result is announced to screen readers.

When the search finds nothing, the card says "No route found" and suggests
what to try. Any other refusal says "Terrain Access did not run". Every
refusal removes the earlier route and turns Export package off.

The 3D map and route stay on the scan after the page closes. Turning Map in 3D
off hides the map; a found route stays drawn. They are removed when the
terrain result they came from ends: the scan closes, the coordinate system
changes, classes on the scan are edited, or a new terrain result is made. While
the result is out of date because the clip box changed or another scan is
active, it is hidden and Results lists it as Out of date.

## Export package (ZIP)

Export package (ZIP) holds:

- the route as GeoJSON;
- the traversability map as an Esri ASCII Grid raster;
- a diagnostics table, the run record and a processing manifest;
- a reproducible `*.olv-field-sim.json` config;
- a provenance passport for the raster, whose vertical datum is the one the
  README and the `.prj` state, or `unknown`;
- a README that states the route is never a safety rating.

With a world origin and a CRS, the files sit in the dataset CRS with a `.prj`.
With a CRS but no world origin, no `.prj` is written and the README marks the
CRS as not applied. A scan with an EPSG code, no WKT and a unit that contradicts
the code gets no `.prj` either, and the README says why. Otherwise the raster sits at a local (0, 0) origin and the
README says so. Re-running the config over the same terrain gives the same
result digest.

## Limits

- Terrain Access states the same data basis as the terrain run (full, sampled
  or drawn area).
- The cell readout shows a real elevation with its unit when the vertical
  reference is known, and "unknown" otherwise.
- Width is checked as a disc. Vehicle length is recorded but not enforced,
  and turning is not checked.
- No field or vehicle trial exists. The evidence level and what it rests on
  are in the `TERRAIN-ACCESS` entry of
  [validation/claim-register.yaml](validation/claim-register.yaml).
