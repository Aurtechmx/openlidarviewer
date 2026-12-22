# Method versions

Every scientific method OpenLiDARViewer runs is identified by a stable `id@version` so a result can name the exact algorithmic path behind it, and a later release can improve one method without changing the meaning of the others. The authoritative catalogue is `docs/science/METHOD_REGISTRY.md` and its runtime companion `src/science/methodRegistry.ts`.

## Contour Studio geometry (v0.5.9)

The Contour Studio geometry products carry these method ids on the product and in the exported vector attributes (`method_id`, `method_version`):

- `olv.contour.analytical@2`: exact isolines of the terrain grid (marching squares, cell-centre registration). No smoothing or displacement. Levels are multiples of the interval in world elevation; `@1` placed them on multiples in the recentred local frame, which put a 5-unit interval at 334, 339, … whenever the floored origin was not itself a multiple.
- `olv.contour.generalize@2`: the shipped cartographic generalization: simplification at a bounded per-purpose tolerance (each Contour Studio purpose maps to a tolerance in grid cells) followed by Chaikin corner-cutting. This is the id stamped on every generalized Contour Studio export. A ring that would lose its area, or a line that would cross itself or another line, is simplified less or left as traced, and the export states how many lines that is; `@1` checked neither.
- `olv.contour.generalize.dp@2`: a Douglas to Peucker variant with a fixed tolerance, available in the geometry-product library. It measures each vertex against the finite chord between the kept endpoints, so a bend that lies beyond either end of the chord is kept when it is farther than the tolerance; `@1` measured against the infinite line through the endpoints and could drop such a bend, leaving a displacement above the tolerance.
- `olv.contour.generalize.terrain-adaptive@2`: a per-feature variant that scales tolerance by support, confidence, closure, and length within a bounded band, then applies the same Chaikin corner-cutting. This is the id stamped when a surface selects terrain-aware generalization, which reaches the shipped export path. Its simplification measures against the finite chord, as `olv.contour.generalize.dp@2` does; `@1` measured against the infinite line. It checks rings and crossings as `olv.contour.generalize@2` does.

These ids are stamped by the geometry-product builders.

## DTM void fill (v0.7.1)

The delivered DTM method is `olv.dtm.geodesic-fill@1`: ground returns are binned to the grid and interior voids are filled by geodesic-distance propagation from measured cells, with an Euclidean inverse-distance prefill only seeding the provisional surface (`src/terrain/ground/geodesicFill.ts`). Earlier releases stamped the same computation as `olv.dtm.idw-fill@2`, an id that named the prefill rather than the algorithm. That id stays registered and marked superseded, so a session or export stamped with it at version 1 or 2 still resolves; its version 2 and `olv.dtm.geodesic-fill@1` describe the same behaviour, and its version 1 is the older fill that reached outside the data footprint. New records are stamped with the new id.

## Ground source, fallback fill and hold-out grid (v0.7.2)

A terrain record names the ground path that ran: `olv.ground.asprs-class2@1` when the returns classified as class 2 were taken as ground, `olv.ground.smrf@1` when the filter ran. A run whose geodesic fill stopped at its search-step ceiling names `olv.dtm.idw-void-fill@1`. `olv.validation.holdout-rmse@3` reads its residuals on the delivered raster, margin included; `@2` laid a grid from the ground returns' own minimum.

## Measured-cell reliability interval (unreleased)

`olv.validation.reliability-wilson@2` computes the Wilson interval at the spatial effective sample size of the held-out residuals; `@1` used the raw residual count. The reliability figure and its tolerance are the same in both.

## Stockpile volume curvature term (unreleased)

`olv.volume.stockpile-area-grid@6` takes each covered cell's height as the median of its heights with the local quadratic surface taken out, plus that quadratic's mean over the cell, and corrects a gap thinner than the point spacing by the same local model; `@5` used the plain median, which reads high on a cap and low in a bowl. `olv.volume.stockpile@5` integrates that grid; `@4` integrated the `@5` grid. The coverage of the band is in `docs/validation/volume-band-curvature-results.json`.

The cell spread changed after the held-out run recorded in `volume-band-curvature-results.json`, before release, under the same `@6`: a cell whose modelled height lies outside the range of its heights, or whose heights are all equal, takes the NMAD of its raw heights. The held-out result reproduces unchanged under it; `tests/benchmark/volumeBandCurvatureHeldOut.test.ts` compares the whole record.

## Stable-ground cell selection (unreleased)

`olv.change.stable-ground-offset@2` selects the cells whose centre, origin plus (index + 0.5) cells, lies inside or on the edge of the stable box, comparing those centres with the box edges directly. `@1` computed the index range by dividing the box edges by the cell size, and at a projected origin such as an easting of 500,000 m the rounding could leave out a whole edge row or column. The statistics over the selected cells are unchanged. `olv.change.stable-ground-correction@1` subtracts the median over the cells `@2` selects, so a corrected volume can change with the selection.

## Elevation difference at the threshold (unreleased)

`olv.change.dtm-difference@5` and `olv.change.dtm-difference.raw-net@5` grid both epochs above one shared height origin and count a cell as changed only when its difference exceeds the level of detection by more than the Float32 rounding of its two heights. `@4` gridded absolute heights and compared the rounded difference directly, so a change equal to the threshold could read as gain, loss or unchanged depending on the elevation. The GRASS comparison of `tests/changeGrassAgreement.test.ts` gives the same differences, classes and volumes under both. `olv.change.stable-ground-offset@2` applies the same tie rule to its median.

## Storage grid history (unreleased)

`olv.storage.grid-history@2` does not run when a neighbouring stored integer loads as the same Float32 position as a recovered one; `@1` checked only that each recovered value lay within 0.25 of an integer.

## Stability rule

An id is stable; a behavioural change bumps the `@version`. A number produced by `id@N` must not silently change meaning under the same id and version. When a method changes, its entry in `docs/science/METHOD_REGISTRY.md` and the version stamp move together.
