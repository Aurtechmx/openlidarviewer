# Known limitations: OpenLiDARViewer v0.6.6

This release promotes the DSM, DTM and CHM surface grids to E4 against PDAL 2.10.2, the corridor section profile against OGR/SpatiaLite and R, and the E57 reader against PDAL `readers.e57`, bringing the register to 12 products at E4. It also ships new interactive surfaces, none of which carries an evidence claim of its own. The limits below are the v0.6.5 limits with the evidence-ceiling section updated, plus the scope those cross-checks do and do not cover.

## Building classification: the ground-support gate is evaluated on synthetic scenes only

Building classification now requires firmer ground support beneath a candidate roof (`buildingMinSupport`, default 0.66, in `src/render/class/deriveClassification.ts`). The gate exists to drop scan-edge void artifacts, where a one-cell roof column sits over empty neighbours and its bilinear footprint reaches two measured and two unmeasured corners, so ground support reads exactly 0.5.

`docs/validation/building-support-gate-eval.md` records a synthetic evaluation. On one labelled synthetic corpus the gate removes 480 of 528 artifact roof points while keeping every real-building point, so precision rises and recall holds. That is a synthetic corpus with hand-placed geometry, not a field survey. It does not measure behaviour on real airborne or photogrammetric point clouds, on mixed support values, or on a real building at a genuine coverage edge whose ground support is itself 0.5. That last case would lose real-building recall and is not covered. The result supports the change on the failure mode it targets and does not generalise beyond it.

## Automatic classification is return-number aware, not a validated classifier

Automatic classification reads the return number, so a multi-return point is treated as vegetation rather than as a single hard surface. This is a heuristic over the return metadata the source carries. It is not a validated land-cover classifier, and it inherits whatever the source's return numbering encodes.

## Multi-layer mounting: enabled, with one precision refinement outstanding

Physical multi-layer mounting is enabled. Two georeferenced layers that declare the same projected CRS mount into one shared project frame at their real separation, non-destructively: the placement is a Float64 transform on the mesh, the source vertices are never rewritten, and each boundary recovers the world coordinate in the frame it names (picking and inspection through `worldXYZ`, reclassify and the project-frame estimators through the placement fold, exporters through each layer's own source origin). That per-boundary invariance under a non-identity mount is pinned by `tests/frameWorldCoords.test.ts`. The browser mount is pinned by `tests/e2e/twoScanMount.spec.ts`: real separation, source geometry untouched, and a layer that does not move when a sibling is added or removed.

One item is a precision refinement rather than a correctness defect. For far-apart mounts the Float32 GPU residual grows with separation. It is bounded and refused past 1 mm by the mount-precision gate (geographic frames refused outright), so a placement that cannot hold a millimetre never mounts. One acceptance-battery item is still open: a dedicated browser assertion that picks and measures a point on a mounted non-anchor tile, rather than exercising that path only through the full application e2e. The underlying coordinate is already the value `frameWorldCoords` proves. Incompatible layers (a different or absent CRS) carry no placement and stay in their own frame, so combined estimators refuse rather than average unlike frames.

## Cross-layer results require proven frame compatibility

Each layer carries what it has established about the project frame: `verified` (horizontal and vertical both proven), `horizontal-only` (horizontal proven; vertical undeclared or different), `unknown` (no declared CRS), or `incompatible` (a different frame). Only `verified` layers are merged into a combined estimator, and only `verified` layers are aligned in Z. Loading an unreferenced mesh (PLY/OBJ/GLB) beside a georeferenced scan leaves it out of combined results rather than merging frames that were never shown to correspond. A single layer is `verified` by definition, so single-scan work is unaffected.

## Report and UI surfaces fail closed on an unknown unit

Four report and UI surfaces now refuse to present a length when the CRS linear unit cannot be resolved, rather than showing a number in an unstated unit. This is deliberate: a figure whose unit is unknown is withheld with the reason, not rendered as if it were metres. A scan whose unit does resolve is unaffected.

## Derived-ground terrain is review-grade

Trusted ASPRS class-2 ground is used as declared and bypasses the ground filter entirely, so a file that already carries a ground classification is unaffected by this section. When ground is instead derived in-session by the SMRF-core filter, the vertical thresholds are now normalized: `resolveGroundFilterParams` converts the elevation threshold, its maximum, the scaling factor and the cell size through the scan's vertical and horizontal units, so the same terrain in metres and in US survey feet drives the filter with the same physical numbers. `tests/groundFilterUnitFrame.test.ts` pins that, classifying one physical surface identically in the metre and foot frames and in the degree frame.

What keeps derived ground review-grade is not units. It is the filter's behaviour on steep sparse terrain, on dense low vegetation, and on buildings with complex roofs, none of which has been measured against surveyed ground. Derived-ground terrain is a working surface to inspect, not a metric deliverable. The DSM and DTM E4 grade does not rest on it either way: the supporting clouds are single-unit metre grids, so that cross-check does not exercise the mixed-unit path.

## Contour GeoJSON ships in two frames

`<name>.geojson` is RFC 7946: WGS 84 longitude/latitude, no `crs` member, with the source CRS recorded in `metadata` as provenance. `<name>-native-EPSG<code>.geojson` carries the scan's own projected coordinates and the pre-RFC `crs` member for GIS that wants the survey grid, and its filename says so. When the source CRS cannot be converted to lon/lat, the RFC file is refused rather than written with projected numbers in degree fields, and only the native file is produced. Antimeridian-crossing geometry is emitted whole: RFC 7946 §3.1.9 says a LineString crossing 180 degrees longitude should be split at the antimeridian, which is a SHOULD rather than a MUST, and only a scan footprint straddling 180 degrees reaches it.

## Residual streaming flicker at the budget boundary

An anti-thrash resident-stickiness option is wired into the live scheduler and unit-tested: `streamingAttach` passes a sticky margin into the budget selector when `?stickiness=on` is set. It stays opt-in because the thing it targets, visible pulsing at the budget boundary, can only be judged in a browser on a real streamed cloud, and that measurement has not been made. Some budget-boundary regions may still pulse in the default configuration. Remote COPC streaming replacement is transactional in this release, so a failed swap no longer leaves the previous session partly torn down.

## Startup bundle above the early-warning line

The live entry chunk is measured into `docs/validation/test-evidence.json` and checked by `lint:evidence`, against a hard ceiling and an early-warning threshold below it. The figure is machine-derived rather than typed in.

## Mutation and coverage evidence is advisory, not archived

`npm run coverage` and `npm run mutation` both pass. Coverage is a blocking stage of the release-mode gate and its output ships inside `gate.log`. Mutation runs on its own schedule, and the release record cites that run, its score and the commit it was measured at, refusing the release outright when no result exists. Ordinary branch CI runs neither, so between releases treat the figures as a working measurement rather than a preserved claim.

## Evidence ceiling: twelve cross-implemented products, no product at E5

Twelve products have been compared against an independent implementation. Five are algorithm checks against GDAL. Slope, aspect and hillshade each agreed with GDAL 3.13.1, and with the surface's closed-form gradient, on one frozen analytic DEM, within tolerances registered before the references were generated. Contours agreed with GDAL `gdal_contour` on a frozen analytic tilted plane, where linear interpolation is exact, to a maximum vertex separation of 2.9×10⁻⁵ m, again under a tolerance registered before the reference was generated. Polygon area agreed with GDAL/OGR `OGR_GEOM_AREA`, and with each polygon's closed form, on a committed planar-polygon fixture to machine precision, again under a tolerance registered before the reference was generated. The remaining three are surface-gridding checks against PDAL. The DSM (max return) and the DTM (min return) each agreed with PDAL 2.10.2 `writers.gdal` over 7500 cells on three seeded synthetic clouds, to a maximum difference under 4×10⁻⁶ m, under a 0.05 m tolerance registered before the references were generated. The CHM (clamped DSM minus DTM) agreed with the PDAL max grid minus the PDAL min grid over 7500 cells on the same clouds, to under 8×10⁻⁶ m, under a 0.1 m registered tolerance. The last two are terrain descriptors, each checked three ways against an independent tool and the closed form on a controlled analytic fixture: TPI agreed with gdaldem 3.13.1 and the closed-form quadratic curvature to under 9×10⁻⁷ within a 1×10⁻⁵ tolerance (on a low-amplitude quadratic, so the reference's float32 accumulation stays below tolerance), and VRM agreed with SAGA 7.8.2 within 1×10⁻⁴ and reproduced the closed-form Sappington VRM to under 1×10⁻⁹ (on a smooth tilted quadratic, so Horn and SAGA normals converge). The eleventh is the section profile: no single tool exposes a corridor percentile over a point cloud, so the reference is assembled from OGR/SpatiaLite 5.1.0 for chainage and corridor distance and R 4.4.1 `quantile(type = 7)` for the per-station reduction, and over 751 stations on two committed clouds the largest difference is 3.6×10⁻¹⁵ m under a 1×10⁻⁶ m tolerance registered before the reference existed, with per-station corridor counts matching exactly and both sides reproducing the ramp fixture's closed form. The twelfth is the E57 reader: the decoded coordinates, `nor:` namespaced surface normals and colour of a public CC-BY terrestrial scan agreed exactly with PDAL 2.10.2 `readers.e57` over all 1,788,994 points and nine dimensions, compared as an exact quantised integer sum at a 1×10⁻⁶ quantum under a tolerance registered before the reference existed. `SLOPE-RASTER`, `ASPECT-RASTER`, `HILLSHADE`, `CONTOURS`, `MEAS-AREA`, `DSM`, `DTM`, `CHM`, `TPI`, `VRM`, `MEAS-PROFILE` and `E57-INGEST` are at E4 on that basis. The PDAL checks cover the cell gridding on clouds where the reference radius is below half a cell, not ground classification and not real-terrain void interpolation, so `GROUND-FILTER` stays partial and the DTM's own required bar remains E5. The descriptor checks cover the algorithm on a controlled fixture, not under-resolved sharp features (VRM) or high absolute elevations (TPI). The profile check covers the corridor gate, the classification gate, the station binning and the type-7 reduction on synthetic clouds that hold every point clear of a bin boundary and of the corridor edge, so it does not cover the tie-breaking there. Its limits are the file: the scan is a CloudCompare re-export rather than a scanner-native write, so vendor extension blocks, multi-scan files and spherical coordinates are untested, and intensity is outside the comparison because PDAL rescales it by 65535/(max − min) without subtracting the minimum. Every other terrain product tops out at E3, which is synthetic known-truth against this project's own implementation. No registered product reaches E5. That is not the same as saying no field work exists: `validation/terrain-field/` holds two external checkpoint campaigns against surveyed ground. Marsh Island compares the production DTM against 101 usable RTK check shots and measures 2.8 cm RMSE, and its evidence level is capped below E5 by the shared-solution confounder that `confounderCappedLevel` models, because the checkpoints are not independent of the solution that produced the surface. The AZ Coconino 3DEP campaign is genuinely independent, with 121 frozen NVA and VVA checkpoints, but only 13 are currently covered (6 NVA, 7 VVA) against a predefined gate of 40 total and 12 per stratum, so it does not yet support a vertical accuracy statement. Neither result promotes a claim in this release. This release does not claim survey-grade accuracy, standards compliance or independent field validation.

## No cross-CRS reprojection

Unchanged from prior releases: the viewer does not reproject between coordinate systems. Equal-CRS scans display alongside each other; mixed-CRS scans display in their on-disk local frames. Aligning different CRSs needs a downstream tool (PDAL / GDAL / proj4).

## Axis and compound-unit handling is correct but not yet uniform

An explicit model spanning up-axis, horizontal unit, vertical unit and CRS now exists as `SpatialContext` (`src/geo/SpatialContext.ts`), but not every metric path consumes it yet, so an unusual combination can still be silently plausible where a caller reads the raw fields instead of the model. A box measurement is stored as axis-aligned min/max corners and throws on a genuinely tilted up vector rather than reporting the extent along the nearest axis. No scan the viewer sets can currently trigger that, so the refusal guards the contract rather than gating a feature. The fail-closed refusal above bounds the risk on paths that do not yet read `SpatialContext`.

## Compatibility fallback verified against a forced configuration, not every device

WebGPU falls back to WebGL 2 when no adapter is present, which fixes an open crash on iOS WebKit. The fallback is verified against a browser forced onto WebGL 2, not against every affected iOS device or version.

## The in-memory reconstruction is less precise than the file it came from

Points are held as Float32 local to a render origin, so what the application reconstructs from a LAS file displaces further than the file's own quantisation bound allows. Over a 50 km extent at millimetre scale the file round-trips with zero displacement while the application's read-back reaches 1.9 mm. The written file is unaffected either way. A wide-area cloud is the case to watch.

## Cross-platform reproducibility covers two little-endian platforms

The two-platform result is tracked at `docs/validation/evidence/portability-v0.6.2/`: platforms darwin-arm64 and linux-x64, both little-endian, one commit, one synthetic seeded fixture. Windows is untested, no big-endian host has run a leg, and no real scan data is in the comparison. What holds is that the same arithmetic returns the same values on a second architecture.

## Derived classification is translation-invariant only inside the render-local range

Labels do not move for a vertical or horizontal offset up to 1000 m. Past that they do: on a 6981-point test scene the shipping v3 preset moves 3 labels at +100 m, 27 at +1000 m and 89 at +100000 m, and a horizontal offset of +100000 m moves 82. The cause is the Float32 position contract rather than the classifier, which is exactly translation-clean: rounding the same coordinates through the grid a large offset lands on and then classifying at the origin reproduces the offset run's labels byte for byte. The structural verticality rescue is the only stage fine enough to notice, because a 0.05 m wall face is thinner than the 0.0078 m Float32 quantum at 1e5 leaves it. With that rescue disabled the path is exact to +100000 m and first moves at +1000000 m. Loading subtracts an integer source origin before any of this runs, so a file in a projected CRS is classified render-local and never reaches those offsets. `tests/invariantClassification.test.ts` pins the measured figures.

## Scan-shape aspect measures the outline, and extent still measures the box

The routing verdict a scan receives is invariant under translation, rotation about the vertical axis and point order, and so is the aspect ratio reported with it. Aspect divides the vertical extent by the longer side of the smallest rectangle enclosing the horizontal outline, which is a property of the shape rather than of how it happens to sit in its source CRS. For a horizontal outline whose convex hull is at most 512 vertices, a sweep of angles holds aspect to 6.1e-8 relative and the four quarter turns are bit-identical. Past 512 the rectangle scan reads a subset of 512 spaced evenly around the outline, which bounds a cost that grows with the square of the vertex count, and that subset is anchored to the hull's first vertex, so it turns with the frame rather than with the shape. The retained vertices inscribe a 512-gon, whose width is cos(pi/512) of the circle's, so above the cap the measured size moves under rotation on the order of that 1.9e-5 instead of not at all. On a 72000-point circular outline the diameter reads 2.0e-5 short of the true 100 and the sweep moves aspect by 3.3e-7. Every figure here sits far below the gap between the two thresholds the value is compared against.

The `extent` field is still the axis-aligned bounding box and still turns with the scan. It reports the box a viewer draws, so it is meant to follow the axes; nothing routes on it.

## Classification is not exactly invariant under rotation about the vertical axis

Agreement across an 18-angle sweep stays at or above 0.968, and an exact quarter turn still moves about 1.8 percent of labels. Every stage bins on an axis-aligned grid anchored at a bounding-box corner, so rotation moves that anchor, resizes the grid and carries boundary points into neighbouring cells. Floor is not symmetric under the coordinate mirroring a quarter turn applies, which is why even the exact-integer case moves. The figure is an agreement fraction rather than a tolerance.

## The volume median depends on point order above the sample cap

Cut and fill do not move with the order the points arrive in. Over eight reorderings of a 45000-point cloud they hold to 6.2e-15 relative on fill and 4.5e-15 on cut, which is the noise of summing the same numbers in a different sequence. The median absolute height difference reported alongside them does move, once more than 10000 points fall inside the footprint. On that cloud, 24079 of them inside, it shifts by 9.9e-3 relative across those same eight reorderings and by 2.3e-2 across 200. Above the cap the median comes from a 10000-slot reservoir sample, and Algorithm R accepts a point on its index in the stream, so the retained sample reads encounter order. Below the cap every inside point is kept and the median is order-invariant to the bit.

Sampling is what bounds memory on a chunk of any size, and drawing it as a reservoir is what spreads it over the whole footprint: a buffer holding the first 10000 inside points would read one corner of a cloud ordered by scanline, tile or strip.

`tests/volume.test.ts` pins the majority height in both directions and `tests/invariantMeasurement.test.ts` pins the order gap that remains.

## LAS support targets 1.4, and 1.5 is read through the 1.4 path

ASPRS published LAS 1.4 R16 on 25 August 2025 and LAS 1.5 R00 on 26 August 2025. This release was written against 1.4. Export writes 1.2 or 1.4 and nothing else.

For import the reader branches on a minor version of 4 or above, so a file declaring 1.5 takes the 1.4 path. That path holds up for the fields the reader uses, because it locates the variable-length records from the header's own size field rather than from a constant, and 1.5 lengthens the public header by appending Max and Min GPS Time. `tests/lasVersionConformance.test.ts` reshapes a file the project's own writer produced into that longer form and checks the point count, scale, offset, bounding box and CRS all survive, with a control confirming a fixed-layout reader would lose the CRS instead.

What is not covered: no file written by a 1.5 producer has been read, the two GPS-time fields the version adds are not surfaced, and the reader still accepts point data record formats 0 to 5 and GeoTIFF CRS encoding, both of which 1.5 removes. Accepting them is what lets older files keep opening, and it means a file can be read here that a 1.5 reader would reject.

## A density gradient shifts a volume figure, and more points do not fix it

The cut/fill estimator multiplies the footprint area by the mean height of the points inside it, so it returns the area times the height at the SAMPLE centroid rather than at the polygon centroid. Where sampling density varies across the footprint those two points separate, and the figure moves by the area times the height gradient times that separation.

Measured on a tilted plane whose true volume is 2 m3, with one half of the footprint sampled twice as densely as the other: 2.075 m3, an overstatement of 3.75 per cent. Raising the sample count from 5000 to 320000 returned 2.075 m3 at every step, identical to six decimals. This is the one volume error in the suite that does not shrink as sampling improves, because it is a property of where the points sit rather than how many there are. The same one-sided doubling on a shape symmetric about its centroid costs 0.0031 per cent, which is what identifies the height gradient as the cause.

Every other error measured does shrink with sampling. Against exactly integrable solids the estimator reproduces the closed-form volume to 1.25e-3 per cent or better at 160000 samples, improving by a factor of four each time the sample spacing halves. One case is not monotone: where the reference plane cuts through the solid, the error changes sign between sample counts because the level set falls at a different position relative to the sample lattice each time, though its magnitude still falls. The figures are in `tests/analyticVolumeOracle.test.ts`.

Those solids all sit on a square footprint, which is what makes their closed forms exact. A tilted plane integrates exactly over any polygon and is checked that way; the curved and ridged solids are not, so none of these figures describes a concave or irregular footprint.

## Volume accuracy depends on the render-local position contract

Positions reach the estimator as Float32, so a large vertical offset spends mantissa bits that the heights need. On a square pyramid the volume error against the unshifted run is 6.7e-7 at 1 m, 9.8e-5 at 1024 m, 0.101 per cent at 1048576 m and 4.94 per cent at 4194304 m. Loading subtracts an integer source origin first, so a file in a projected CRS is measured render-local and does not reach those offsets. The figures describe what the contract is buying.
