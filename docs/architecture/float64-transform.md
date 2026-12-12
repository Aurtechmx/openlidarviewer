# The Float64 transform: removing the destructive rebase

Status: steps 1 to 6 landed. `PointCloud.rebaseOrigin`, `restoreSourceFrame`
and `isRebased` are removed, and mounting is a Float64 placement
(`Viewer.setLayerPlacement`). The immutability suite shows that no writer of
`positions` remains. Terrain gather (`terrainStreamSample.ts`), lasso
(`measure/lassoVolumeCompute.ts`), profiles (`measure/profileSampler.ts`) and
volumes (`measure/volume.ts`) add the layer translation through the fold
toolbox (`accumulatorOffset` / `placeBufferInto`) before writing into the
shared grid or accumulator. Identity placement stays byte-identical for a
single layer. `tests/e2e/twoScanMount.spec.ts` verifies two-layer placement in
the browser, and multi-layer mounting is on (`MULTI_LAYER_MOUNT_ENABLED` in
`src/app/LayerService.ts`).

## The problem this solved

Mounting previously called `PointCloud.rebaseOrigin`, which rewrote every
Float32 position in place and moved `origin` so that `local + origin` was
preserved. This had two defects, both disclosed in the earlier alpha releases:
the source geometry was not immutable, and the round trip was not exact,
because the rewrite re-quantised to the Float32 lattice at the new origin
(measured at ~0.06 mm per km of separation, saturating after the first cycle).
Both errors were bounded, but neither is compatible with deterministic,
non-destructive spatial operations.

## Invariants

1. `positions` is written exactly once, by the loader, and stays
   byte-identical through mount, unmount, hide, session restore, removal and
   export. Pinned by `tests/sourceGeometryImmutable.test.ts`.
2. `positions[i] + sourceOrigin` is always the source-frame world coordinate,
   as `worldXYZ()` and `cloudToGlobal()` state.
3. A layer's placement in the project frame is a per-layer Float64
   translation (`LayerSpatialTransform.sourceToProject`). It is data about the
   layer and is never applied into the layer's buffer.
4. Mount and unmount are exact inverses: setting and clearing a translation
   re-quantises nothing. `rebaseQuantum` now describes the resolution a
   layer's own frame gives it, and the admission gate uses it to model the
   retired mechanism's cost.

## Coordinate space by consumer class

Source-frame consumers read `sourceOrigin` since the alpha.3 accessor
migration. The remaining classes:

| Consumer class | Space needed | How the placement is applied |
|---|---|---|
| Renderer (mesh placement) | render | mesh position = `sourceToProject − renderOrigin`, folded in Float64 on the CPU per mesh (three values per layer per frame, not per point); the GPU stays Float32 |
| Picking (`nearestPointAlongRay`) | project | the ray is transformed into the layer's source frame, picked, and the hit transformed back; the points are not moved |
| Terrain gather, lasso, profiles, volumes | project | combined estimators iterate per layer and add the layer's translation when writing into the shared grid or accumulator |
| Camera framing / orbit clamp (`_visibleBoundingBox`) | project | each layer's cached bounds are translated by its transform before merging |
| Measurement datum (`_refreshMeasureDatum`) | project | unanimity over `sourceOrigin + transform` |
| `exportGeoContext` (measurements, inspect context, session rebase) | source | reads `sourceOrigin`; measurement geometry is captured in layer-local coordinates, which are source-local |
| crsCoordinator inspector descriptor | source | the descriptor carries `sourceOrigin` |
| Sessions | source | geometry is stored layer-local plus origin, and the recorded origin is `sourceOrigin` (equal to the old value, so old sessions stay valid) |
| Renderer origin collection | render | unchanged |

There are therefore two lifts: to source (`sourceOrigin`) and to project
(`sourceOrigin`, then the translation). Each site names the lift it uses.
`origin` remains as a read-only field equal to `sourceOrigin`, and no new site
should read it.

## The flip sequence (each step gated, in order)

1. DONE: Add the project-space accessor next to `worldXYZ`
   (`projectXYZ(index, transform, out)`) and the per-layer transform lookup on
   the Viewer entry. No behaviour change.
2. DONE: Move `exportGeoContext`, the measurement datum, the crsCoordinator
   descriptor and sessions to the source frame. Each was a no-op at the time.
3. DONE: Add the translation to the cross-layer consumers (picking, terrain
   gather, lasso, profiles, volumes, camera bounds) through the fold toolbox.
   With one layer the transform is zero, so each change was a no-op in the
   shipped configuration.
4. DONE: Move the renderer to mesh-level placement with the render-origin fold
   (`Viewer.setLayerPlacement`).
5. DONE: Remove `rebaseOrigin`, `restoreSourceFrame` and `isRebased`. Mounting
   sets the transform, and placement state lives with the frame, not the data.
   The test that documented the defect now pins a read-only API surface and
   byte identity.
6. DONE: Verify two-layer placement in the browser
   (`tests/e2e/twoScanMount.spec.ts`: real separation, source untouched,
   add and remove without movement), then enable `MULTI_LAYER_MOUNT_ENABLED`.

Steps 1 to 4 were individually shippable no-ops; step 5 was not reversible.

## What this does not change

Frame-compatibility gating (the verified / horizontal-only / unknown /
incompatible ladder) is independent and fails closed: the transform changes
how a permitted mount is applied, never whether it is permitted. Streaming
sources keep their own render origin and cannot be merged with static clouds.
