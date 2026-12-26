# Raster agreement matrix: slope, aspect, hillshade, TPI

Compares slope, aspect, hillshade and Topographic Position Index (TPI) with
GDAL over a matrix of 24 analytic fixtures, and records where the agreement
holds and where it stops.

These studies change no evidence level.

## Evidence level

An analytic fixture compared against its own closed-form gradient is E2:
one implementation against a formula, however many fixtures it spans. Against a
synthetic surface it is E3. It is E4 only where a second independent
implementation produced the reference.

Every leg in `results.json` carries `reference` and `evidenceLevel`. Only the
`GDAL 3.13.1` legs are cross-implementation. 24 fixtures is not E4 breadth.

## Reference pinning

| item | value |
| --- | --- |
| `gdalinfo --version` | `GDAL 3.13.1 "Iowa City", released 2026/06/01` |
| resolved `gdaldem` | `gdaldem (GDAL 3.13.1_4, host-installed; see reference-runs.json)` |
| container pinning | `not-executed`: GDAL ran from the host PATH, not the pinned image |
| PROJ version | `not-recorded`: neither `projinfo` nor `gdaldem` reports the PROJ version |

Every exact command line is in `reference-runs.json` (`commandLine`, plus the
raw `argv` and the exit code) and repeated in `results.json` under
`commandLines`.

## Layout

| path | contents |
| --- | --- |
| `fixtures/` | 24 input DEMs as ESRI ASCII Grid, plus a `.prj` for the geographic one |
| `fixtures.json` | fixture manifest: geometry, surface, nodata pattern, comparable and halo cell counts |
| `gdal/` | 112 `gdaldem` outputs (slope, aspect, hillshade and TPI) |
| `gdal-SHA256SUMS` | hash per GDAL output |
| `olv/` | the same products computed by this project, for side-by-side diffing |
| `olv-SHA256SUMS` | hash per OLV output |
| `reference-runs.json` | environment, argv, exit code and stderr for every `gdaldem` invocation |
| `results.json` | 251 comparison legs with max abs diff, RMSE, mean bias, within-tolerance fraction, and the boundaries |

## Reproducing

```
node scripts/generate-raster-fixtures.mjs
node scripts/run-gdaldem-reference.mjs
npx vitest run tests/rasterAgreementMatrix.test.ts
```

The third step recomputes the OLV side and checks it against the committed
`olv/` grids, `results.json` and `olv-SHA256SUMS` without rewriting them, so a
drift fails the run. After a deliberate change to the OLV side, run
`npm run validation:matrix:update` and commit the diff. Tolerances are in
`FROZEN_TOLERANCES` in the test, each with the derivation it was fixed from
before any result was seen. The release gate runs this test in the `terrain`
bucket.

## Metrics

Slope uses absolute error. Aspect uses circular separation, so 359° and 1° are
2 apart. Hillshade is compared in two independent legs: unquantised intensity
`h`, then the shipped 8-bit level. The byte tolerance has to be 2 levels to
absorb gdaldem's `1 + 254h` encoding against our `255h`, which makes it blind to
a half-level shading error; the intensity leg catches that, and one test injects
exactly that fault to show it.

TPI (`gdaldem TPI` = centre minus the mean of the eight neighbours) uses absolute
error in the grid's Z unit. It is compared against gdaldem (E4) and against its
exact closed form (E2, `0` on a plane, `−0.75·(a·hx²+b·hy²)` on a quadratic).
TPI is a discrete definition, not a derivative estimate, so the closed-form leg
is exact rather than carrying the O(cell²) error slope does on a curved surface,
and it checks OLV's TPI independently of gdaldem. TPI has no horizontal unit, so,
unlike aspect, the geographic fixture is included.

## Boundaries found

Recorded in `results.json` under `boundaries`. In short:

- Border slope differs from the closed form on curved surfaces: by up to 0.62°
  on an edge, and by up to 13.0° at a corner over the 17 fixtures. The
  recorded mean differences are negative, so border slopes read low. Slope is
  compared with `gdaldem -compute_edges` on the border as well, and no
  divergence from it is recorded there.
- Geographic aspect diverges by 7.5° at latitude 45. `gdaldem aspect` accepts
  neither `-xscale` nor `-yscale`, so its only model is equal spacing in degrees.
  `gdaldem slope` and `gdaldem hillshade` do accept them. An anisotropic aspect
  reference is `unavailable` from the reference tool.
- Multidirectional relief is a different model on each side, diverging by up
  to 50 of 255 levels. It coincides only at zero gradient.
- Nodata policy differs. gdaldem propagates nodata through the 3x3 window;
  ours substitutes the centre value and answers for every halo cell, biasing
  slope toward zero near a hole with no marker in the output.
- Flat-ground aspect reads as due east. gdaldem writes `-9999` by default and
  `0` under `-zero_for_flat`. `hornSlopeAspect` writes 0 radians in the math
  frame, which is compass 90, and carries no undefined marker.
- TPI diverges by gdaldem's float32 accumulation, not by model. OLV and
  gdaldem share the TPI definition, the Float32 DEM and the summation order, but
  gdaldem forms the eight-neighbour sum in float32 (`GDALTPIAlg` takes
  `const float*`) while `computeTPI` accumulates in double. They agree exactly
  on the constant surface, where the sum is exact. Elsewhere the gap grows with
  elevation to 1.3e-4 Z-units on the ~1300 m geographic plane, past the frozen
  1e-5 tolerance on six of the eleven TPI fixtures. A float32-accumulation
  reference reproduces gdaldem to result-rounding, and OLV's TPI matches the
  exact closed form, so OLV is the more precise side. The gap is recorded as a
  reference-tool precision limit, not absorbed by a wider tolerance. The
  tolerance was derived assuming double accumulation on both sides, and
  `results.json` flags the divergence as `expectation corrected after the first
  run`.
