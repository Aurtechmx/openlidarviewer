# Validation report: OpenLiDARViewer v0.7.2-alpha.1

This is a development cut on the way to v0.7.2, released on 2026-12-12. Its
version DOI is https://doi.org/10.5281/zenodo.25102988. v0.7.1 report:
[VALIDATION_REPORT_v0.7.1.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/VALIDATION_REPORT_v0.7.1.md).

Workflows were checked in the packaged build on the public Virginia Tech
StREAM Lab Spring 2026 drone lidar scans (OpenTopography,
https://doi.org/10.5069/G9NZ85W7).

## Baseline

v0.7.2-alpha.1 develops from v0.7.1, tag `v0.7.1`, commit
`1efd64f6703abcc81b7e9c6e8ebd67ff2e43a3a2`.

## Test record

Test counts, the browser matrix and package digests are in
`test-evidence-v0.7.2-alpha.1.json`, the test record for this release. It is
attached to the GitHub release with `gate.log`, `SHA256SUMS` and the SBOM.

## What was compared since v0.7.1

No new cross-implementation comparison was added. The comparisons recorded for
v0.7.1 (Terrain Flow Pulse against TauDEM 5.3.8 and GRASS GIS 8.3.2, the
depression inventory against TauDEM, the live DTM's median gridding against
R terra and SciPy, and the loader corpus) are carried forward and were not
re-run for this build.
[VALIDATION_REPORT_v0.7.1.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.1/docs/releases/VALIDATION_REPORT_v0.7.1.md)
holds their figures.

New in this build:

- The StREAM Lab DEM package reads all 16,791 returns of its crop with their
  classes, 2,595 of them ground. The 40 × 40 canopy raster reaches 16.33 m and
  has 617 cells more than 3 m above ground; three independent raster readers
  read the package.
- A terrain record names the ground path that ran, class 2 taken as ground or
  the filter, in `docs/validation/METHOD_VERSIONS.md`.
- The depth-buffer record in `validation/performance/depth-mode` is one run on
  one laptop. It is not a performance claim for other hardware.
- The Zenodo small study's export checks compare digests of the stored
  16-bit colour and the extra-bytes values. The Zenodo study was not re-run
  after this change.
- Point lists keep CSV field positions, report every skipped record with its
  line, and reopen OLV's ASC and XYZ exports with their intensity, colour and
  CRS. Catalog footprints that cross 180° and malformed catalog extents are
  covered by unit tests on controlled records, not by a live survey.
- The contour package's `Validation.json` states the run's coverage
  (resident-only or sampled) instead of `full`. Index contour labels and a
  footprint's distance from a search point changed with this build; both are
  covered by unit tests. No figure in the claim register changed.

## Evidence levels

The [claim register](../validation/claim-register.yaml) holds 41 claims, 18 of
them at E4 (agreement with an independent program) and none at E5 (field
validation against ground truth). No claim changed level since v0.7.1.

## What was not tested, and is not claimed

- No prospective field validation is bundled, so no product is at E5 and no
  accuracy figure here is an established field accuracy or a survey-grade
  result. Two retrospective checkpoint comparisons are included in
  `validation/terrain-field/`: Marsh Island (101 surveyed checkpoints) and
  Coconino (58 of the 60 checkpoints inside the downloaded tiles). They were
  found after the fact rather than preregistered. The Coconino VVA residuals
  are conditional on the DTM reaching the checkpoint: the 2 rejected
  checkpoints have no classified ground in their cell.
- Flow Pulse was not compared on D8 tie order, flat resolution, flow length or
  the peak-flow estimate, and agreement on archival data is not field
  validation. Terrain Access is not validated as a safety or trafficability
  result.
- Touch gestures were not exercised on a real device. CI drives them as
  synthesized pointer events.
- Registration has no user-facing tool and is not validated.
- Analyses on a sampled or partly resident source were not validated against the
  full file.
- Native Windows and physical phones and tablets were not part of this build's
  checks. Speed and memory figures come from one machine and do not apply to
  other hardware.

[KNOWN_LIMITATIONS_v0.7.2-alpha.1.md](KNOWN_LIMITATIONS_v0.7.2-alpha.1.md) lists
each limit with what it discloses.
