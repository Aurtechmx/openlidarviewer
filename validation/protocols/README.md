# Frozen validation protocols

A protocol record is the decision taken before a study ran: the question it
answers, the datasets and parameter sets it admits, and the tolerance that
decides its outcome.

## Why the file is separate from the study

A study manifest carries `protocolDigest`, recomputed from the manifest itself.
That catches one edited field but not a record rewritten whole, since the
rewrite recomputes the digest too. A protocol is its own file, committed before
the study runs; the manifest points at it through `protocolRef` and repeats its
digest. Loosening a tolerance then means editing the protocol and restamping
its digest, `protocolRef.digest` and the manifest's `protocolDigest`, each a
line in the diff.

This makes a changed tolerance visible in the diff; it does not prevent it.

## Rules

| | |
| --- | --- |
| Shape | `validation/protocols/protocol.schema.json` |
| Checks | `node scripts/verify-cross-implementation-study.mjs` (rules P1–P10, and R11/R12 on the manifests) |
| Filename | `<protocolId>.protocol.json`, so a record is findable from the id a manifest cites |

What the verifier enforces:

- P2 the record's `digest` describes the record on disk.
- P4 every `claimId` is in `docs/validation/claim-register.yaml`.
- P5 `requiredWithinToleranceFraction` is inside (0, 1]; a gate of 0 would
  call any comparison agreement.
- P6 `recordWrittenOn` is not before a claim's freeze date.
- P9 a freeze marked `preregistered` has a freeze date strictly before its
  result date (or, on the same day, stated commit instants in that order), and
  one marked `adopted-with-result` does not.
- P10 the freeze date and any stated instants belong to the commits they cite,
  where the history is available.
- R11 a manifest's `protocolRef` resolves, its digest still matches, the
  protocol governs that claim, the manifest's metrics, datasets and parameter
  sets are the ones the protocol admits, and a measured outcome cites a claim
  entry that records `resultLandedOn`.
- R12 a non-example manifest whose status asserts a measured outcome must
  carry a `protocolRef`.

Writing a protocol changes no evidence level. Evidence levels live in
`docs/validation/claim-register.yaml` and move only by a human editing that
file.

## Writing one

1. Write the record, with the tolerance and its derivation, and a
   `decisionRule` a reader can apply to the numbers without asking you what you
   meant.
2. Stamp `digest` with `protocolRecordDigestOf()` from
   `scripts/verify-cross-implementation-study.mjs`.
3. Commit it, and only then run the study.

## Freeze provenance is per claim

Each `claims[]` entry carries its own `freeze` block, because one protocol can
govern claims whose tolerances were fixed at different times. In
`PROTO-RASTER-HORN-GDAL-ANALYTIC-DEM` two of the three were preregistered weeks
ahead and the third was not.

`status` has two values and they are not interchangeable:

- `preregistered`: a commit shows this tolerance while the claim had no
  result, so the result cannot have chosen it. `witnessCommit` is the
  earliest such commit; a later one that also shows the tolerance proves
  less.
- `adopted-with-result`: the tolerance was fixed in the same change that
  produced the numbers. It can be defensible, for example when a sibling
  claim's tolerance is carried over on the merits, but it is never a
  preregistration and may not be written as one.

`witnessCommit` is a hash, so checking it is a git command. R11 refuses a
manifest asserting a measured outcome that cites a claim entry without
`resultLandedOn`, so a freeze cannot be made unfalsifiable by leaving the
result date out. P9 checks each claim's own dates, the same check as walking
`git log` on `src/validation/crossCheck.ts`.

The main branch takes squash merges, so a witness commit from a pull request is
not in its history. A tag under `provenance/` keeps such commits. Two records,
`PROTO-CHANGE-GRASS-GCD-ALLT-LORGY` and `PROTO-VVA-P95-USGS-CONTRACTOR-R`, ask
for a witness commit reachable from the main branch; it is reachable from the
tag, not from the branch.

`provenance/evidence-v073` holds `9910386`, the witness of the six protocols that
cite it, and `f705f6b`, the commit of the results of the five that were run.

## Records here

| protocol | governs | state |
| --- | --- | --- |
| `PROTO-RASTER-HORN-GDAL-ANALYTIC-DEM` | `SLOPE-RASTER`, `ASPECT-RASTER`, `HILLSHADE` against GDAL 3.13.1 on the frozen analytic DEM | transcribed from `REFERENCE_SLOTS`; slope and hillshade preregistered at `a78b0f9`, aspect adopted with its result at `40e2ca1`; three studies run under it |
| `PROTO-FLOW-PITREMOVE-TAUDEM-BEAR-CREEK` | `TERRAIN-FLOW-PULSE` (G1) and `TERRAIN-FLOW-DEPRESSION-INVENTORY` (G2) against TauDEM 5.3.8 PitRemove on two Bear Creek crops | preregistered at `aca8a78` in `flow-pulse-external-references-v1.md`, before Flow Pulse ran on the data; two studies run under it, both agree |
| `PROTO-FLOW-D8-GRASS-REUNION`, `PROTO-FLOW-CATCHMENT-GRASS-REUNION`, `PROTO-FLOW-ACCUMULATION-GRASS-REUNION` | `TERRAIN-FLOW-PULSE` (G3 direction, G4 catchment, G5 accumulation) against GRASS GIS 8.3.2 on a Riviere des Pluies window | preregistered at `aca8a78` with the TauDEM gates; one study each, all agree. One claim needs three records because a record holds one metrics block per claim |
| `PROTO-DTM-MEDIAN-*` (14 records: scipy and terra references, by cell size and range) | `DTM` | preregistered; the prose protocols are `dtm-median-gridding-v1.md` to `v5.md` |
| `PROTO-PDAL-POINT-CLOUD-PRODUCTS` | `GROUND-FILTER`, `DTM` | preregistered |
| `PROTO-PDAL-DSM-TOP-SURFACE` | `DSM` | preregistered |
| `PROTO-CONTOUR-GDAL-ANALYTIC-PLANE` | `CONTOURS` | preregistered |
| `PROTO-PROFILE-OGR-R-CORRIDOR` | `MEAS-PROFILE` | preregistered |
| `PROTO-PDAL-CHM-CANOPY-HEIGHT` | `CHM` | adopted with result |
| `PROTO-AREA-OGR-PLANAR` | `MEAS-AREA` | adopted with result |
| `PROTO-CRS-UTM-PROJ-GEOGRAPHICLIB` | `CRS-UTM-PROJECTION` | adopted with result |
| `PROTO-E57-INGEST-PDAL-CROSS-DECODE` | `E57-INGEST` | adopted with result |
| `PROTO-ACCURACY-STATS-R-RESIDUALS` | `HOLDOUT-RMSE`, `NVA-VVA` | adopted with result |
| `PROTO-CHANGE-GRASS-MAPCALC` | `CHANGE-RASTER`, `CHANGE-VOLUME` | adopted with result |
| `PROTO-TPI-GDALDEM-ANALYTIC` | `TPI` | adopted with result |
| `PROTO-VRM-SAGA-ANALYTIC` | `VRM` | adopted with result |
| `PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE` | `MEAS-DISTANCE`, `MEAS-HEIGHT`, `MEAS-ANGLE`, `MEAS-BOX` against PROJ, SpatiaLite, OGR and Octave on 69 picked-point cases | preregistered at `9910386`; four studies run under it, all agree |
| `PROTO-VVA-P95-R-QUANTILE` | `VVA-P95` against R `quantile()` on 21 figures from hold-out and checkpoint cases | preregistered at `9910386`; one study run under it, agrees |
| `PROTO-VVA-P95-USGS-CONTRACTOR-R` | `VVA-P95`, `HOLDOUT-RMSE`, `NVA-VVA` against base R on 5,228 published USGS checkpoint residuals | preregistered at `9910386`, before the data file was downloaded; three studies run under it, all agree |
| `PROTO-VOL-CELL-PRISM-GEOS` | `VOL-POINT-SAMPLE`, `VOL-STOCKPILE` against GEOS cell areas and numpy medians; a component check, both claims keep E3 | preregistered at `9910386`; two studies run under it, both agree |
| `PROTO-CONTOUR-GENERALIZE-GEOS-GRASS` | `CONTOURS-CARTOGRAPHIC`, uniform generalized and smooth styles only, against GEOS and GRASS GIS on 17 lines | preregistered at `9910386`; one study run under it, agrees |
| `PROTO-CHANGE-GRASS-GCD-ALLT-LORGY` | `CHANGE-RASTER`, `CHANGE-VOLUME` against GRASS GIS and GCD on published river DEMs that the paper describes as 0.2 m grids | preregistered at `9910386`, before the data file was downloaded; not run. The propagated error raster in the file has 0.1 m cells where the protocol expects 0.2 m, so the reference script stopped before any comparison |
| `EXAMPLE-PROTO-SLOPE-RASTER-GDAL-HORN` | a template, referenced only by the example manifest | nothing under it has been run |

The notes of a preregistered record describe its witness commit. A note that no
reference figure exists holds for that commit; `resultCommit` names the commit
that adds the figures. `PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE` says its figures are
refused in geographic and Web Mercator frames. That holds for distance, angle,
box width, box depth and box volume. Heights are given there and were not
compared.

The state column for the later rows is each record's `freeze.status`; the
record holds the witness commit and dates.
`observatory/OB-ST-THRESHOLDS.protocol.json` is a different kind of record, a
threshold preregistration for `src/observation/stateTable.ts`, and the verifier
above does not read it. The `*.md` files are the prose protocols that the
records, studies and tests cite.

There is no protocol here for a study nobody has designed. An empty tolerance
for a study that does not exist is not a freeze.
