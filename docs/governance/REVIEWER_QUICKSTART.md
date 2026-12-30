# Reviewer quickstart

Tools, versions and network needs are in
[REPRODUCIBILITY.md, Environment](REPRODUCIBILITY.md#environment). You need no
account and no external dataset, and you upload no data.

```bash
npm ci
npm test
npm run repro:metrics
npm run dem:package -- sl-field release/dem-package/sl-field
```

Success: each command exits 0. `repro:metrics` writes
`benchmarks/out/metrics.md` and `metrics.json`, and `dem:package` ends with a
`dem:package OK` line once the three readers agree with the rasters.

## Metrics

`npm run repro:metrics` runs the analysis cores over seeded synthetic fixtures
with analytic ground truth. JavaScript only. `npm run repro:figures` draws
`benchmarks/out/registration_bias.{png,pdf}` and `calibration.{png,pdf}` from
those numbers; it needs Python 3.11 and matplotlib
(`pip install -r validation/requirements-repro.txt`) and never changes them.
`npm run repro` runs both.

- M1: on a synthetic epoch pair with no shared CRS, a fit of yaw and XYZ shift
  absorbs a uniform vertical change into its z-shift, and the horizontal-only
  fit the app applies preserves it. Epochs that share a declared CRS are
  compared as supplied and run no fit, so M1 does not cover them.
- M2: planar alignment recovers a known horizontal misregistration.
- M3: over 400 seeded synthetic noise realisations, the stockpile volume
  model band covers the true volume in 283 of them (70.8%), against a nominal
  0.68. M3 is the slab the band model was diagnosed on, so it is not evidence
  of coverage. On 1,800 held-out trials over nine surfaces, curved ones
  included, it covered 66.8%, inside the frozen acceptance range, with every
  surface inside its range
  (docs/validation/volume-band-curvature-results.json), so with a known base
  the band is a 68% interval for independent height noise and curvature
  inside a cell. With the same fixed
  base at z=0, the area-grid surface term gives the same coverage. The app's
  lasso instead sits on the lowest ground: a base fitted at the 5th percentile
  of the heights inside the footprint, with that base's uncertainty reported
  outside the term. M3 covers neither.
- M4: the integrity-report digest is deterministic and detects a changed
  finding (unkeyed digest; consistency check, not authentication).
- M5: on analytic fixtures, VRM is slope-independent and TPI localises relief
  at a synthetic crest.

## Terrain and the DEM package

`npm run dem:package` runs the same modules the browser export uses, for one
committed crop, then runs the three Python readers. `sl-field` passes all returns, so its DSM and CHM include
canopy; `whitesands-dune` and `estonia-tava` are ground-only, so theirs have
none. Its bytes differ from a browser export (no export permit, world origin 0).

In the evidence raster, `cell_state` 1 is measured (one or more ground returns
in the cell), 2 to 5 are interpolated states, 6 is an unresolved frame, and a
cell with no height is NoData. The viewer's ground-support view shows measured,
filled, gap (no estimate inside the footprint) and outside. The sensitivity
raster writes `sensitivity_range` with `sensitivity_members` beside it: how
many of the 4 members had a height at the cell. A range of 0 with one member
compares nothing. When the run uses the source ground classification, as the
driver does, members 1 and 2 repeat member 0.

## Run the application

```bash
npm run build && npm run preview
# open the printed URL, drag in a LAS/LAZ/PLY/E57 scan (or pick a sample),
# place a measurement, export the "Integrity report (JSON)", then run
# the command palette action "Verify integrity report…" on that file.
```

## Verifying a published release

```bash
git checkout v0.7.3-alpha.1
nvm use && npm ci
OLV_GATE_MODE=release npm run gate
```

If the tag is not fetched yet, use the source zip.
Release mode is the mode the published figures come from. The verdict is the
command's exit status.

If you downloaded the release assets, check the set itself. This command
rebuilds nothing:

```bash
npm run release:verify -- --dir <downloaded-assets>
```
