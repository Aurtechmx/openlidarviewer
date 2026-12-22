# Terrain Flow Pulse

Terrain Flow Pulse shows where the shape of the ground sends water. On the
terrain model (DTM) from a terrain run, it traces the downstream path from a
cell you pick, shows where drainage collects, draws the catchment of an
outlet, and lists sinks and depressions.

Every result is SIMULATED. It describes the stated model applied to the stated
terrain product. It does not add measured evidence and does not predict a
real-world outcome.

The routing method, its registered ids, the run record and the tests are in
[methods/terrain-flow-pulse.md](methods/terrain-flow-pulse.md).

## What this is not

Terrain Flow Pulse is not rainfall-runoff modelling, hydraulic flood
modelling, storm-sewer modelling, infiltration modelling, soil-saturation
modelling, channel hydraulics, flood-depth prediction or time-to-peak
prediction. The routing takes no rainfall as input and animates no physically
timed water velocity. Flow accumulation counts cells that drain through a
cell, itself included, never water. A pulse is a drawing of a routing that is
already computed, not a simulated flood wave.

The rainfall control adds one separate, labelled estimate on top of the
routing (see Rainfall estimate below). It changes nothing in the routing, the
run record or its digests. The approved and prohibited claim wording is in
the `TERRAIN-FLOW-PULSE` and `TERRAIN-FLOW-DEPRESSION-INVENTORY` entries of
[validation/claim-register.yaml](validation/claim-register.yaml).

## The terrain it reads

Routing reads the terrain run's surface, never a second reconstruction. A cell
with no ground return is left out, not read as height zero, so a survey gap
acts as a wall rather than a low point.

Every run states its data basis: whether the terrain behind it saw the whole
source, a display sample or the streaming set in memory; whether Withheld
points were excluded (or that this was not declared); and how many cells are
interpolated. A sampled terrain is named as sampled. A drawn area is not a
sample, since every point in it was read; the run says only the drawn area was
analysed.

## Raw or conditioned

Raw routes the DTM as delivered. A cell with no lower neighbour holds its flow
as a sink. Real depressions such as a quarry sump or a borrow pit are real
terrain, so raw mode is often the better mode for inspection: nothing is
filled.

Priority-Flood conditioning (Barnes, Lehman and Mulla 2014) routes over a
filled copy of the surface. The DTM itself is never changed. Each filled flat
gets a tiny slope so water drains out. The run reports how many cells were
raised and the deepest rise. The result is called a conditioned drainage
surface, never corrected terrain.

Gaps in the data are walls by default. An option treats gaps as open water
that drains out, which suits a lake a LiDAR survey left empty. It is not the
default, because over a real survey hole it invents an exit.

## Routing

Each cell drains to the one neighbour of eight with the steepest drop per
metre (D8, O'Callaghan and Mark 1984). Ties are broken by a fixed neighbour
order, so the same terrain always routes the same way. Diagonal distances use
the real cell lengths, so a grid with unequal cell sides routes correctly.

Raw mode labels each cell with no lower neighbour as one of these:

- a sink: every neighbour is higher or has no data, and flow stops;
- a flat: no neighbour is lower but at least one is level;
- an outlet: the cell is on the edge of the mapped surface and flow leaves it.

Priority-Flood conditioning resolves flats. Flow never crosses a cell with no
data.

Contributing area in square metres is shown only when the horizontal scale is
known. Otherwise the run shows cell counts. Accumulation is never called
discharge.

## Sinks and depressions

Each sink and filled depression is listed separately.

In raw mode every sink is listed as a one-cell candidate, a pinpoint rather
than a measured extent.

In conditioned mode the filled cells are grouped into depressions. Each one
lists its cell count, its area (when the scale is known), its deepest fill,
its outlet elevation, and its storage to spill in cubic metres. Storage
assumes the mapped ground holds the water; a culvert or buried drain can
change what ponds. It is left empty in raw mode or when the units are not
known in metres.

"Sinks on raw terrain" is counted on the raw surface, so a raw run and a
conditioned run over the same terrain give the same figure. Flats and outlets
are counted on the surface the run routed over.

A one-cell sink is not a natural pond, and a listed depression is a
computation from the terrain, not a surveyed pond.

## Paths and catchments

Click a cell to trace its downstream path; pick an outlet to draw its
catchment. Animation speed is for display only.

Pick on the scan takes the cell from a click on the 3D scan: the clicked
point maps to the grid cell its ground was binned into, which is the cell
the overlay draws under it, and the click then works as a click on the map. A point outside the grid, a cell with no elevation, or an
out-of-date result is refused with the same reason the map gives. While a
measure, inspect or annotate tool is taking clicks, picking stops.

In catchment mode a click moves the outlet to the cell with the most upstream
cells within 2 cells, so a click beside a channel still picks the channel. The
page says where the outlet moved from and shows the area at both cells. Snap
outlet to channel turns this off, and a keyboard selection is always exact.

## Rainfall estimate

The rainfall control sets an intensity in mm/h (1 to 200, default 25) and a
runoff coefficient C (0.05 to 1). For a selected outlet, and for the end of a
traced path, the page shows the peak flow by the rational method
(Kuichling 1889):

    Q = C · i · A

Q is shown in L/s below 1,000 L/s and in m³/s above.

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

What the estimate assumes:

- rain falls evenly over the whole catchment and lasts long enough for all of
  it to contribute at once;
- C stands for infiltration, storage and every other loss;
- the area comes from the D8 routing over the surface the run used, so in
  conditioned mode depressions are filled and drain through;
- there is no storage, timing, infiltration model or channel hydraulics.

It is not a flood or water-depth prediction. HEC-22 limits the method to
drainage areas below 80 ha (0.8 km²); a larger catchment is flagged. The
figure is withheld when the horizontal scale is not known. A catchment that
reaches the survey edge reads "at least".

With an outlet set, the page compares three intensities: the slider's, and
two you can edit, which start at half and double it. It is a sensitivity check
under assumed even rainfall, not a design storm.

The map follows the estimate. A cell is drawn as a channel when its peak flow
reaches 1 L/s, so more rain or a higher C draws more of the network. Line
width and particle brightness follow the peak flow from 1 L/s to 1,000 L/s.
Particle speed follows the upstream cell count and is never a water velocity.
The 3D drainage overlay always draws the upstream count.

## Survey edge

A contributing area is complete only when everything upslope is in the data.
A cell whose upslope area reaches the edge of the survey may also drain ground
outside it, so its area is a lower bound. This follows the edge-contamination
rule of the WhiteboxTools EdgeContamination tool (Lindsay 2016).

Every place that shows such an area marks it: the result card counts the affected
cells, Largest drainage reads "≥", the selection panel writes "at least", and
the peak flow, the watershed GIF and the export package carry the same bound.

## Watershed GIF

With a catchment drawn, Export GIF writes an animated GIF that reveals the
catchment by flow length to the outlet, coloured on viridis over a hillshade.
It is labelled flow length, never time: no velocity is modelled. Each frame
has a title, a legend and scale bar in metres, a north arrow (grid north), and
a footer with the method, cell size, area, peak flow, CRS, OLV version and
date.

## Settings

- Conditioning: Raw or Priority-Flood.
- Interpolated cells: route over them (the default, with their count stated)
  or route over measured ground only.
- Gaps: walls (the default) or open water, for conditioning only. Routing
  always treats gaps as walls.
- Grid limit: a terrain grid over 4,000,000 cells is refused rather than
  thinned.

## Refusals

A run is refused, never partly filled, when there is no terrain surface, no
cell with an elevation, more cells than the limit, or a geographic frame with
no known latitude. When the horizontal scale is unknown on a projected frame
the run still goes ahead, shows cell counts, and withholds every square-metre
figure.

## Running and cancelling

A run computes in the background. The page shows where it is and a Cancel. A
cancelled run keeps the result from before. A re-run that is refused or fails
removes the earlier result from the page, from Results and from the 3D view.
Where no background worker can start, the run happens on the page, the waiting
line says so, and a large grid can hold the page until it ends.

## Limits

- D8 sends each cell's flow to exactly one neighbour. Real water divides
  across a spreading hillslope.
- Raw mode reports flats rather than resolving them.
- Interpolated cells are routed over by default, so a path can cross ground no
  return landed on. The run states how many.
- Whether Withheld points were excluded is often undeclared; the run then says
  so rather than guessing.
- A catchment is exported as a raster mask, not a traced outline.

For the evidence level of each claim and the external comparisons behind it,
see the claim register entries named above and
[validation/terrain-validation-matrix.md](validation/terrain-validation-matrix.md).
The method ids are listed in
[science/METHOD_REGISTRY.md](science/METHOD_REGISTRY.md).

## Reproducibility

Each export holds a run record and two SHA-256 digests, one over the run and
one over the routed field. Re-running the saved config over the same terrain
gives the same digests.

## Export package (ZIP)

Export package (ZIP) holds:

- an accumulation raster and a direction raster (Esri ASCII Grid), placed in
  the scan's CRS when the world origin and raster frame are known, otherwise
  in local metres at (0, 0);
- a sinks-and-depressions CSV, largest first, with storage to spill;
- the downstream path as GeoJSON and the catchment as a raster mask, when you
  made them;
- for a catchment, a main-channel station table from the divide to the outlet,
  and an outlet file with its cell, position, area and edge flag;
- the rainfall settings and peak flows, when the page showed them;
- a summary CSV, the run record, a reproducible `.olv-field-sim.json` config,
  a processing manifest and a provenance passport;
- a README with the version, source, data basis, settings, units, results,
  assumptions, limits and how to reproduce the run, which says SIMULATED and
  never claims flood, runoff or discharge;
- a SHA256SUMS file.

A
Blocked or Preview terrain run puts its verdict and the interpolated share of
the surface at the top of the README. A terrain run that analysed only part of
the scan is Preview here, as in the terrain report, unless its surface is
Blocked. The CRS is written as a `.prj` only when the export is placed. A scan
with an EPSG code, no WKT and a unit that contradicts the code gets no `.prj`,
and the README says why.
