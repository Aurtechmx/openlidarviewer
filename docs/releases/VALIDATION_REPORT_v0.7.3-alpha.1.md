# Validation report: OpenLiDARViewer v0.7.3-alpha.1

**This is a development cut on the way to v0.7.3.** It has no tag, no DOI
and no publication date. Its figures follow the current source; the
published record of v0.7.2 is
[VALIDATION_REPORT_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/VALIDATION_REPORT_v0.7.2.md) and does not change.

## Baseline

v0.7.3-alpha.1 develops from v0.7.2, tag `v0.7.2`, commit
`ac1be3c60f3f6b7ebe30d5de9e111154424ea032`.

## Test record

Test counts, the browser matrix and package digests are in
`test-evidence-v0.7.3-alpha.1.json`, the test record for this release. It is
attached to the GitHub release with `gate.log`, `SHA256SUMS` and the SBOM.

## What was compared since v0.7.2

Eleven cross-implementation studies were added. In each, every compared figure
is within a preregistered tolerance:

- Distances, heights, angles and axis-aligned boxes between given points, in
  five unit and axis frames. The reference converts units and axis order with
  PROJ 9.9.0. 20 distances agree with SpatiaLite 5.1.0 to 9.1×10⁻⁶ m (tolerance
  2.7×10⁻⁵ m), 15 heights agree to 3.0×10⁻⁶ m (1.6×10⁻⁵ m), 18 angles agree with
  GNU Octave 11.3.0 to 8.0×10⁻⁶ degrees (3.1×10⁻⁴ degrees) and 56 box figures
  agree with OGR (GDAL 3.13.3) to 6.0×10⁻⁶ m (1.6×10⁻⁵ m, a volume difference
  divided by half the surface of the box).
- P95 of absolute residuals against R 4.6.1: 21 figures to 1.4×10⁻⁵ m (tolerance
  1×10⁻⁴ m), and 6 figures on 5,228 published USGS checkpoint residuals to
  4.6×10⁻⁹ m (1×10⁻⁶ m).
- Five studies that set no evidence level: point-sample volumes and stockpile
  volumes against GEOS 3.15.0 and numpy 2.5.4, cartographic contour lines against
  GEOS 3.15.0 and GRASS GIS 8.5.0, and the `HOLDOUT-RMSE` and `NVA-VVA`
  statistics on the USGS residuals against R 4.6.1.

This is agreement on the calculation, not field accuracy. A comparison of
elevation change on the published Allt Lorgy river project has a protocol and
was not run. The figures and the limits of each study are in
[cross-implementation.md](../validation/cross-implementation.md).

The datum transformations to WGS 84 used by the KML and GeoJSON exports and the
image layer are compared with PROJ 9.8.1 in `tests/datumToWgs84Oracle.test.ts`,
and the WKT written from EPSG codes with its `projinfo` output. Neither
comparison changes an evidence level.

The comparisons recorded for v0.7.1 and carried into v0.7.2 (Terrain Flow Pulse
against TauDEM 5.3.8 and GRASS GIS 8.3.2, the depression inventory against
TauDEM, the live DTM's median gridding against R terra and SciPy, and the loader
corpus) are carried forward and were not re-run for this build.

New in this build:

- The ground points export has a published fixture, a synthetic 8 m survey of
  33 returns (`tests/fixtures/ground-points/`). The tests reproduce its expected
  rows in survey and local coordinates for any read part size and in any number
  locale. `check.py` reads the exported files with Python's csv and json modules
  and with GDAL's CSV driver, and selects the rows again from `survey.las` by the
  published rules in `docs/methods/ground-points.md`. The fixture tests the
  selection rules, not terrain accuracy.
- Checkpoint comparisons follow `docs/methods/checkpoints.md` and are covered by
  unit tests on controlled records. They describe agreement at the checkpoints
  supplied, not a survey accuracy class.
- Review packages check each file against its recorded SHA-256, an included scan
  when it is opened, and open a scan recorded with a
  SHA-256 only after it matches the package. A copy of a scan recorded without
  one opens unchecked, and the panel says so. A remote scan is checked by the
  fingerprint of its head and root page and by its ETag, when the package holds
  them. Changed, missing and unreadable
  files are covered by unit tests, including a round trip from creating a
  package to reopening it.

The tools below are covered by unit tests and by a browser test on small scans
and made files. These tests check behaviour and figures on known input, not
accuracy on a survey:

| Tool | Unit tests (`tests/`) | Browser test (`tests/e2e/`) |
| --- | --- | --- |
| Inspect terrain, with Height steps | `terrainInspectionGroups.test.ts` | `terrainInspection.spec.ts` |
| Analyse by boundary | `boundaryAnalysis.test.ts` | `boundaryAnalysis.spec.ts` |
| Tile index (`.vpc`) | `vpcTiles.test.ts` | `tileIndex.spec.ts` |
| Remote image layer, drawing in windows | `imageTileView.test.ts` | `imageLayerWindows.spec.ts` |
| Line of sight | `profileSightline.test.ts` | `profileSightline.spec.ts` |
| Find surveys for this area, with the drawing | `surveyAreaSearch.test.ts`, `surveyDrawing.test.ts` | `surveyAreaSearch.spec.ts` |
| Open reference terrain, Save difference | `referenceComparison.test.ts`, `exportReferenceDifference.test.ts` (raster read by GDAL) | `referenceTerrain.spec.ts` |
| Report series | `reportSeriesWiring.test.ts` | `reportSeries.spec.ts` |
| Repeat analysis | `repeatAnalysis.test.ts` | `repeatAnalysis.spec.ts` |
| Checkpoints from LandXML | `landXmlCheckpoints.test.ts` | `surveyPoints.spec.ts` |
| Review on scan | `checkpointReview.test.ts` | `checkpointReview.spec.ts` |
| Terrain replay in a package | `packageReplay.test.ts`, `replayInputs.test.ts` | `packageReplay.spec.ts` |
| Open editable copy | `editableClipCopy.test.ts` | `editableClipCopy.spec.ts` |
| Read from the file | `profileFileRead.test.ts` | `profileFileRead.spec.ts` |
| Station returns | `profileStationReads.test.ts` | `profileStationReturns.spec.ts` |
| Extra Bytes in the Inspect card | `pointFieldRead.test.ts` | `inspectExtraBytes.spec.ts` |
| Retry missing tiles | `streamingPanelRetry.test.ts`, `streamingHierarchyPageReads.test.ts` | `streamingRecovery.spec.ts` |
| Information loss, Stop on information loss | `lossPreflight.test.ts`, `batchConverterLosses.test.ts` | `lossPreflight.spec.ts` |
| Leave out classified noise | `noiseFreeSurface.test.ts` | `analysePanel.spec.ts` |
| Level buttons in the Space panel | `levelClip.test.ts`, `levelReport.test.ts` | `indoorLevels.spec.ts` |
| Floor plan from fitted walls | `floorPlanFittedWalls.test.ts`, `floorPlanReview.test.ts`, `floorPlanOtherShapes.test.ts`, `floorPlanUncertainDivider.test.ts`, `spaceReportBasis.test.ts` | `indoorLevels.spec.ts` |
| Distance between two returns | `profileRuler.test.ts` | `profileRuler.spec.ts` |
| PCD scanner fields | `pcdScanFields.test.ts`, `pcdRecordAlignment.test.ts` | none |
| Column names of point lists | `textHeaderChannels.test.ts`, `textNamesAndTitles.test.ts` | none |
| Header counts below the points in the file | `headerCountLow.test.ts` | none |
| Views with layer colours and clip box | `savedViewLayerColours.test.ts` | `savedViewLayerColours.spec.ts`, `restoredViewAndBox.spec.ts` |

## Evidence levels

The [claim register](../validation/claim-register.yaml) holds 41 claims, 23 of
them at E4 (agreement with an independent program) and none at E5 (field
validation against ground truth). Since v0.7.2, five claims moved from E3 to E4:
`MEAS-DISTANCE`, `MEAS-HEIGHT`, `MEAS-ANGLE`, `MEAS-BOX` and `VVA-P95`. Their
calculations agree with PROJ, SpatiaLite, OGR, GNU Octave and R on given points
and residuals, within preregistered tolerances. This is not field accuracy. The
figures are in [cross-implementation.md](../validation/cross-implementation.md).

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
- Review packages, attachments, the image layer and the comparison section are
  covered by unit tests. Browser tests cover a package created and opened in a
  fresh page, over plain HTTP as well, its saved views and clip box, an
  attachment of a finding, checkpoint results and terrain replay in a package,
  and GeoTIFF images dropped on a scan, drawn in windows and opened from a web
  address. The comparison section has no browser test and was not exercised on a
  real survey from two dates.
- Read from the file was checked on one large scan, a USGS COPC tile of
  18.8 million points: the 163,801 returns of a 565 m profile match a separate
  count of the whole file with laspy. It was not tried on a scan from a remote
  address. Line of sight was not compared with observations, and the height step
  search was tested on made grids only.
- The colours of the canopy height tile, the 16-bit alpha of an image layer and
  the lens of a restored view are covered by unit tests, not by a browser test.
- The GeoTIFF reader is tested on images built by its tests in each supported
  layout. No aerial orthomosaic is part of the tests.
- The floor plan from fitted walls was compared with a building model for one
  scanned building, the one its settings were chosen on. The comparison is not
  part of the tests and sets no evidence level. Its figures are in the known
  limitations.
- Touch gestures were not exercised on a real device. CI drives them as
  synthesized pointer events.
- Registration has no user-facing tool and is not validated.
- Analyses on a sampled or partly resident source were not validated against the
  full file.
- On Windows, CI runs the type check, lints, a third of the largest unit test
  group (about a fifth of the unit test files) and a startup test in Chromium,
  not the full browser suite. Physical phones and
  tablets were not part of this build's checks. Speed and memory figures come
  from one machine and do not apply to other hardware.

[KNOWN_LIMITATIONS_v0.7.3-alpha.1.md](KNOWN_LIMITATIONS_v0.7.3-alpha.1.md) lists
what the measured values do not show and what this release does not do, and
[limitations.md](../limitations.md#detailed-limits) lists every cap and refusal.
