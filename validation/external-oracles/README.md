# External oracles

An oracle is a program this project compares itself against. This directory
records which ones may be cited, what each may be cited for, and what they
returned.

## The registry

Two programs that wrap the same library are not two independent
implementations. GDAL links PROJ, so a GDAL reprojection result and a PROJ
result are one answer reported twice, and nothing in a study manifest shows it.

`oracle-registry.json` gives every oracle a `lineageGroup`, and
`scripts/lint-oracle-registry.mjs` fails a record that counts two of the same
lineage as separate legs. It also fails a record that names an unregistered
oracle or uses an oracle in a role the registry does not grant it, so a format
validator cannot be cited for numerical accuracy.

Run it with `npm run lint:oracle-registry`.

## Roles

The registry defines the roles and which oracle may play each. A different
algorithm for the same problem is not a conformance reference, because
disagreement between two algorithms is expected. Where exact truth exists, every
implementation is scored against truth and mutual agreement is secondary, since
several wrong implementations can agree.

## Layout

```
oracle-registry.json     which oracles exist, their lineage, roles and limits
geodesy/                 UTM against PROJ and GeographicLib
  protocol.json          quantity, tolerance, decision rule, scope limits
  fixtures.json          the frozen input matrix
  run-oracles.mjs        oracle-generation job, writes references/
  references/            what the oracles said, committed
change/                  epoch differencing and change volume against GRASS
rasterize/               DTM and DSM cell reduction against GRASS r.in.xyz
statistics/              accuracy statistics recomputed in R
terrain-*/protocol.json  the attention, evidence and sensitivity GeoTIFF checks
```

## Generation and verification

`run-oracles.mjs` invokes external programs and writes `references/`. The tests
read the committed references, so ordinary CI verifies the candidate on a
machine with none of the tools installed. Regenerating is a manual step:

```bash
node validation/external-oracles/geodesy/run-oracles.mjs
```

The reference records the executable path and version output for each oracle,
and the fixture file's SHA-256. A test fails if the fixtures are edited without
regenerating.

## What the geodesy leg found

OLV's `latLonToUtm` agrees with both PROJ 9.8.1 and GeographicLib 2.7 to under
1 mm across 36 fixtures spanning both hemispheres, both latitude limits, the
antimeridian, and every UTM exception zone. Zone selection matches
GeographicLib exactly on all 36, including Norway 32V and Svalbard
31X/33X/35X/37X, which are part of the UTM definition and which a longitude-only
formula gets wrong by six degrees of grid.

The two oracles agree with each other to 2.0e-9 m, five orders of magnitude
below the candidate's residual, so that residual is OLV's own series truncation
and not disagreement between the references. With the truncated Snyder series of
v0.6.6 the residual reached 4.5e-4 m in easting and 9.5e-4 m in northing, both
on Svalbard fixtures, and took both signs. From v0.7.0 `latLonToUtm` evaluates
the sixth-order Krüger series, and `tests/geodesyOracleAgreement.test.ts`
measures a residual under 3e-9 m on the same fixtures; the recorded study has
not been re-run against that revision.

This is E4 evidence for coordinate conversion. It does not cover datum
transformation or vertical reference, neither of which `latLonToUtm` performs.

## What the rasterisation leg found

The PDAL `writers.gdal` comparison behind the DTM and DSM claims ran with
`radius: 0.45` and `resolution: 1` on fixtures with one return per cell centre,
so each output cell saw only its own return. It tests grid origin, cell indexing
and row order, as its study record says, and not how a cell holding many returns
is reduced to one elevation.

`rasterize/` asks GRASS `r.in.xyz` that question with about nine returns in
every cell. Four synthetic scenes on a 40 by 40 grid of 2 m cells: a plane
falling in both axes, two incommensurate wavelengths, a ridge carrying a canopy
on a third of the returns, and a scene whose density runs from a couple of
returns per cell to thirty-six. Three reductions each: mean and min from
`rasterizeDtm`, max from `buildDsm`.

Over 19,020 comparable cells the largest single difference is 3.81e-6 m, the
RMSE per scene and reduction runs from 7.6e-7 m to 2.2e-6 m, and the signed
bias, candidate minus GRASS, stays between -8.6e-8 m and +6.2e-8 m and takes
both signs. One float32 step at these elevations is 7.63e-6 m, so the whole
residual is the candidate's float32 storage of a value GRASS reports in double.
The tolerance of 5e-5 m was registered before anything was compared and was not
changed afterwards.

Per-cell return counts match exactly on all 6,400 cells, and both sides name
the same 60 empty cells.

Binning is not interpolation: agreement on a per-cell mean says nothing about
an inverse-distance, spline or TIN surface, and nothing here touches inpainting
or the confidence layer. Neither side applies a search radius, which makes them
comparable and also puts a radius-based estimator out of scope. No median,
percentile or trimmed aggregation is exercised. One cell size, one grid origin,
one planar frame. Agreement with GRASS is not accuracy against surveyed ground.
