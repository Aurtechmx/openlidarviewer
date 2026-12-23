# Threats to validity

This page collects the limitations that qualify every scientific claim OpenLiDARViewer makes. Per-claim detail (assumptions, failure modes, prohibited wording) lives in `docs/validation/claim-register.yaml`; the evidence ladder that governs how strongly a claim may be stated lives in `docs/validation/EVIDENCE_MODEL.md`.

## Evidence ceiling

23 products reached E4: five algorithm checks against GDAL (slope, aspect, hillshade, contours, polygon area), three surface grids against PDAL (DSM, DTM, CHM), two terrain descriptors (TPI against gdaldem, VRM against SAGA), the section profile against OGR/SpatiaLite and R, E57 reading against PDAL, the UTM conversion against PROJ and GeographicLib, two accuracy statistics against base R, two change products against GRASS, the flow router against TauDEM and GRASS, four interactive measurements (distance, height, angle, box) against PROJ, SpatiaLite, OGR and GNU Octave, and the P95 of residuals against R. E4 means two independent implementations agree on a frozen fixture. It does not mean field accuracy (E5). The references, tolerances and results for each product are in [cross-implementation.md](cross-implementation.md).

Every other product tops out at E3 (self-consistency against a known analytic surface). Ground classification (`GROUND-FILTER`) has no independent reference output yet, and none is bundled.

The E4 results carry these limits:

- Hillshade. OLV encodes intensity as `255·h` and GDAL as `1 + 254·h`. The fixed offset alone uses 0.900 of the 1.0-level tolerance on the fixture, so the comparison with GDAL would not catch a small shading error. The claim rests on the closed-form leg and on the exact match of our intensity re-encoded in GDAL's scale. Only the single-direction model is covered, not the multidirectional hillshade.
- Aspect. The comparison is circular and covers only cells whose slope exceeds 2 degrees, because aspect is undefined on level ground. Its 0.5 degree tolerance was carried over from slope, not preregistered.
- Surface grids. The reference radius is below half a cell, so the check covers the gridding arithmetic and not a neighbourhood search. The DTM clouds are bare earth by construction, so ground classification (`GROUND-FILTER`, still `partial`) and void interpolation are not exercised.
- Terrain descriptors. TPI and VRM were checked on smooth analytic surfaces. Under-resolved sharp features, where discrete estimators differ by up to about 1×10⁻², are out of scope.
- Section profile. Both fixtures are synthetic and noise-free, and every point is held clear of bin boundaries and the corridor edge, so tie-breaking is untested.
- E57 reading. Agreement is on per-field quantised sums, counts and extremes, not point by point: opposite errors at different records would cancel. The file is one desktop-software re-export, so vendor extensions, multi-scan files and spherical coordinates are untested, and intensity is excluded.
- UTM conversion. WGS 84 is on both sides, so no datum transformation, grid or height is exercised, and latitudes outside 80S to 84N are refused rather than compared.
- Accuracy statistics. The R check shows the formulas are computed correctly, nothing about accuracy. Both claims still need E5, and the held-out points come from the same source as the surface. The study behind `HOLDOUT-RMSE` and `NVA-VVA` leaves out the median, NMAD and P95; P95 has its own claim, `VVA-P95`.
- Change products. Only one-metre grids in a metre CRS were compared, on synthetic epoch pairs with no co-registration error, and per-cell LoD95 is not covered.
- Flow router. The dataset does not name its GRASS module; the output encoding points to `r.watershed` in single-flow mode, whose filled DEM keeps closed depressions, so routing agrees within tolerance and not exactly. Ties, flats, flow length and the peak-flow estimate are not compared.
- Interactive measurements. Distance, height, angle and box figures were compared on given points, so the comparison says nothing about how well a point was picked. For a height the independent part is the unit conversion and the axis order; the last step is a subtraction. Polyline totals, slope and grade, and rotated, flat or clip-region boxes were not compared. Vertices more than 256 units from the origin of their layer, where a 32-bit coordinate is coarser than 2⁻¹⁶ of a unit, were covered only at positions exact in 32 bits. One of the five frames is a Y-up mesh in international feet with metre heights, and whether the app can set that combination was not checked.
- P95 of residuals. The comparison covers the percentile calculation, on generated cases and on 5,228 published USGS checkpoint residuals. The hold-out's random split, ground filter and void fill were not compared; they are checked on synthetic surfaces. The result is not independent checkpoint accuracy or ASPRS VVA compliance.
- Tolerances. Not every tolerance was preregistered. The protocols for aspect, `MEAS-AREA`, `CHM`, `TPI`, `VRM`, `E57-INGEST`, `CRS-UTM-PROJECTION`, the two R statistics and the change pair record `adopted-with-result`.

## Construct threats (are we measuring the right thing?)

- Hold-out RMSE is internal, not field accuracy. The hold-out estimates how well the surface predicts withheld points from the *same* scan. It is a diagnostic of internal consistency, not an independent checkpoint assessment. Ground classification, when not re-run per fold, is fit on the full cloud, which is mildly optimistic (disclosed in the warning).
- The headline RMSE comes from the random hold-out. The figure behind the panel, the map sheet and the NVA/VVA-style rows withholds a random fraction of ground points; the blocked figure is a separate row. Under spatial autocorrelation a withheld point usually has a retained neighbour within a cell or two, so that estimate is optimistic as a measure of prediction at an unsampled location.
- Blocked cross-validation does not prove independence between folds. The blocks are eight DTM cells on a side for every scan, whatever its residual autocorrelation range. Where that range exceeds the block, training and test points stay correlated and the blocked figure is optimistic too, by an amount this release does not quantify. The parameters are reported; the range is not estimated per scan.
- NVA/VVA-style figures are style-of, not standard-conformant. They are computed on hold-out residuals, not on independent survey checkpoints, and are labelled "(hold-out)" wherever shown. They must not be read as an ASPRS checkpoint assessment.
- Confidence calibration reliability is reported out-of-fold, so the model does not score itself. It is still derived from the scan's own hold-out, not external truth.

## Internal threats (could the pipeline bias the result?)

- Interpolated surface. Contours and DTM cells over interpolated or unsupported areas are model, not measurement. Support state propagates to exports; validated analytical output requires bounded support.
- Unknown units / datum. When the vertical unit or datum is unknown, metric contour support is not claimed and the output is capped to exploratory / cartographic-only. A geographic CRS is treated as non-linear (degrees), never as metres.
- Cartographic vs analytical geometry. Smoothed/generalized contours are for presentation; they are recorded as such and must not be labelled exact. GIS exports carry the analytical geometry.

## External threats (does it generalize?)

- Sensor / capture diversity. Results are demonstrated on the bundled synthetic fixtures and a limited set of open datasets; behavior on other sensors, densities, and terrain types is not independently characterized.
- No prospective preregistered field study is bundled. Raw source point clouds are user-supplied or streamed from third-party open-data hosts and are not redistributed here (see `docs/governance/DATA_AVAILABILITY.md`). Small derived validation crops and checkpoint/reference records from public datasets are committed under `validation/terrain-field/`, so the retrospective field comparisons below can be reproduced. What is missing is a study registered before its result was known, not the data.

## What would raise the ceiling

A prospective field validation against surveyed checkpoints (E5). Retrospective field comparisons exist (Marsh Island, 101 surveyed checkpoints; Coconino, 58 usable of the 60 in its frozen universe), but they were found after the fact rather than preregistered, so no claim stands at E5. Coconino clears the sample minimums a formal vertical-accuracy statement needs, which leaves preregistration as the single reason it does not reach E5.
