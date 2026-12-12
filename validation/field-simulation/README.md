# Field simulation: cross-implementation check

D8 flow direction, flow accumulation and Priority-Flood conditioning are
computed twice, by the viewer and by a Python oracle, and compared on a small
set of frozen terrains.

## What is compared

`oracle/flow_oracle.py` implements the same three published methods in Python,
from their definitions:

- D8 flow direction, O'Callaghan & Mark (1984): steepest descent per metre of
  horizontal distance to one of eight neighbours.
- Flow accumulation: the count of cells draining through each cell, itself
  included.
- Priority-Flood conditioning, Barnes, Lehman & Mulla (2014), with `heapq`:
  the surface is flooded inward from its edge, lowest cell first, and each
  cell reached from below is raised to its spill level plus one float64 step
  so the filled flat drains. The viewer's rules are taken from the method, not
  copied from the TypeScript: NoData is a wall and seeds only where it reaches
  the grid boundary; a gap is an exit only when a fixture asks; a cell is in a
  depression only when its original height is strictly below the spill level;
  cells NoData encloses are counted as unreachable, not filled. A fixture uses
  the viewer's defaults for a conditioned run (`float64-step`, NoData as wall)
  unless it carries its own `conditioning` block.

The oracle's accumulation walks downstream from every cell, while
`src/simulation/flowPulse/flowAccumulation.ts` drains cells in dependency
order, so a bookkeeping error in one does not reproduce in the other.

`tests/fieldSimulationOracleAgreement.test.ts` compares the viewer with the
records in `expected/` field by field: receiver, direction, status, upstream
counts, and the sink, flat and outlet tallies. For the conditioned half it also
compares the conditioned surface cell by cell to the last float64 step, the
spill levels, the depression mask and the fill figures (cells raised, deepest
fill, fill depth sum, flats resolved, rises absorbed, cells unreachable). Both
sides read the heights as float32, so the float64 rises start from the same
values.

## What agreement does and does not establish

Agreement catches transcription slips, a drifting tie-break and mistakes in
scaling the two axes to metres, since each would have to occur identically in
two separately written routines to pass unnoticed.

It is not external validation. Both implementations were written in this
project, so a shared misreading of the published method would survive the
comparison. The fixtures are small enough to check their expected fields by
hand, which is the backstop for that.

Apart from `sl-field-real-terrain`, every fixture is a terrain written by hand
in this directory, with no dataset, network or licence involved.

## The fixtures

The TF column is the number of the terrain case in the flow model's checks.
Every D8 or accumulation routing case has a fixture here.

| Fixture | TF | What it pins |
| --- | --- | --- |
| `plane-east` | TF-1 (constant plane) | A constant plane routes every interior cell the same way. |
| `bowl-notched` | TF-2 (bowl) | A pit stays a sink in raw routing rather than draining through the rim notch. Conditioned, the pit is the one cell the flood raises, to the inner rim's level, and the conditioned surface, spill levels and fill figures agree with the Python flood. `tests/depressionInventory.test.ts` checks the depression table over the same grid; `tests/priorityFlood.test.ts` and `tests/priorityFloodRandomGrids.test.ts` hold the property coverage. |
| `ridge` | TF-3 (ridge) | Ground falling away on both sides of a crest routes west on one side and east on the other; the crest cells tie on gradient and must all break the tie toward the same neighbour. |
| `anisotropic` | TF-6 (anisotropic grid) | Ten metres east against one metre south: the steeper physical gradient wins over the larger raw drop. |
| `valley-v` | TF-4 (V-shaped valley) | Accumulation converges on the valley axis. |
| `flat-plateau-outlet` | TF-5 (flat plateau with outlet) | A flat interior gets no invented direction: only the cells with sight of the one lower notch route, the rest report unresolved. |
| `nodata-barrier` | TF-7 (NoData barrier) | Flow does not cross cells with no elevation, and no receiver is an invalid cell. |
| `sl-field-real-terrain` | TF-8 (real terrain fixture) | A real 40x40 m crop of OLV's own bincell DTM over the VT StREAM Lab survey (OpenTopography DOI 10.5069/G9NZ85W7), already committed under `validation/terrain-field/`. Real relief and real survey NoData gaps. `tests/flowPulseRealTerrainDigest.test.ts` pins a `flowFieldDigest` for it, in addition to the oracle agreement. |

## Depression figures

`oracle/depression_oracle.py` computes, for every grid in `fixtures/` and
`depression-cases/`, the depressions a Priority-Flood fill must produce, with
NoData read once as a wall and once as an outlet: each depression's cells, cell
count, area, deepest fill, fill volume, spill level and outlet elevation. It is
written from the published method and the conventions in
`docs/terrain-flow-pulse.md`, not from the TypeScript, and writes
`expected-depressions/`. `depression-cases/` holds five small constructed grids
for cases the TF fixtures lack: nested depressions, corner-only contact, a
depression open to the border, an enclosed NoData hole and non-square cells.
The comparison is pre-registered in
`validation/protocols/depression-inventory-synthetic-suite-v1.md`.

```
python3 validation/field-simulation/oracle/depression_oracle.py --check
python3 validation/field-simulation/oracle/depression_oracle.py --write
```

Like the flow oracle, this is a second implementation inside this project, so
agreement checks arithmetic and bookkeeping, not the method itself.

## External references

`external-references/` holds three windows of real terrain with outputs from
tools written outside this project: TauDEM 5.3.8 PitRemove on two Bear Creek
crops, and GRASS GIS 8.3.2 direction, accumulation and catchment on the
Riviere des Pluies, Reunion. They have no records in `expected/`; the
comparison is the study pre-registered in
`validation/protocols/flow-pulse-external-references-v1.md`. Format and licence
are in `external-references/README.md`.

## RichDEM reference grids

`richdem-references/` keeps six small grids from RichDEM (GPL-3.0), the
library the Priority-Flood paper was released with: a depression-filling test
input with its expected fill, a D8 direction grid with its expected
accumulation, and two example grids, read as data only. See
`richdem-references/README.md` and
`validation/protocols/richdem-references-v1.md`.

## Running it

```
npm run validation:field-simulation:verify   # recompute in Python, compare to expected/
npm run validation:field-simulation:write    # regenerate expected/ after a deliberate change
```

The release gate runs no Python. The TypeScript test reads the committed
records, so the gate enforces the agreement and a regeneration shows in the
diff.
