# Disposal contracts

OpenLiDARViewer holds GPU buffers and textures, Web Workers, range-source
HTTP clients, event listeners, animation frame requests, ResizeObservers,
MutationObservers and timers across long sessions. A resource with no owner
leaks without any error. This document names every resource, its owner, its
lifetime and its disposal trigger; `npm run lint:disposal-registry` fails a row
with no owner or no trigger. `tests/disposalContracts.test.ts` covers the pure
modules, and the e2e long-session spec covers the surfaces that need a real
browser (Viewer, three.js, streaming workers); see the checklist below.

## Resource → owner → lifetime → disposal trigger

### Root owner

`runtime.lifetime` (`src/app/appLifetime.ts`, created by `createAppRuntime()`)
is the root owner. main.ts registers the app-level owners with it at boot;
`disposeAll()` runs them newest first, each at most once, continues past a
throwing disposer and reports the failures together. A registration made after
disposal runs immediately. It is covered by `tests/appLifetime.test.ts`.

| Resource | Owner | Lifetime | Disposal trigger |
| --- | --- | --- | --- |
| App-level owners below (streaming session, decode workers, Viewer + debug overlay, Stage) | `runtime.lifetime` | Page session | `pagehide` with `event.persisted === false` → `disposeAll()`. A persisted `pagehide` (back/forward cache) keeps everything; `beforeunload` is not used |
| Boot-time `window` listeners (keyup, blur) | `runtime.lifetime.signal` | Page session | `disposeAll()` aborts the signal the listeners were added with |

### Pure modules (tested in `tests/disposalContracts.test.ts`)

| Resource | Owner | Lifetime | Disposal trigger |
| --- | --- | --- | --- |
| Pending `setTimeout` handles in workflow replay | `scheduleReplay` returned `ReplayHandle` | One per workflow event during replay | `handle.cancel()`: idempotent, clears every pending fire |
| Accumulated event list in a recording | `WorkflowSession` | Until the host abandons the session | Drop the reference; the events array has no DOM ties |
| CRS subscriber callbacks | `CrsService._listeners` Set | Per subscription | `unsubscribe()` returned by `subscribe`: idempotent |
| Cached resolved CRS | `CrsService._current` + `_currentDatasetKey` | Per scan | `crsService.clear()` on scan close |
| Per-dataset override entries | `CrsOverrideStore` (localStorage) | LRU-bounded to 100 entries; persists across sessions | `clearOverride(key)` for one, `clearAllOverrides()` for all |
| Action registry rows in palette | `CommandPalette._actions` | Per-host lifetime | `setActions([])` |
| Selection by cloud id (highlight) | `Viewer._selectionSnapshots` | Per highlight | `clearSelectionHighlight()` |
| IndexedDB database `olv-report-signing`, store `keys`, one record `default` holding the non-extractable report-signing key | `indexedDbBackend` in `src/export/reportSigningKeyStore.ts` | The record lasts across sessions in this browser profile. Each database connection lasts one read or write | Each call closes its connection in `finally`. The record is removed by `deleteSigningKey` (the Export panel's "Delete signing key", after confirming) or when the browser clears site data. Closing a scan and `pagehide` leave it in place |

### Viewer / three.js / streaming (covered by the e2e long-session spec)

| Resource | Owner | Lifetime | Disposal trigger |
| --- | --- | --- | --- |
| `THREE.BufferGeometry` per static cloud | `Viewer._clouds` map | Until the cloud is removed | `viewer.removeCloud(id)` → `geometry.dispose()` |
| `THREE.PointsMaterial` per static cloud | `Viewer._clouds` map | Until the cloud is removed | `viewer.removeCloud(id)` → `material.dispose()` |
| `WebGLRenderer` / `WebGPURenderer` GL context | `Viewer._renderer` | Per Viewer instance | `viewer.dispose()` → `renderer.dispose()` + `renderer.forceContextLoss()` |
| Renderer lost to a WebGL context loss | `Viewer._renderer` until recovery | Until `webglcontextrestored` | `recoverRenderCore()` (`contextRecovery.ts`) → `retireRenderer()`: stops its frame loop, drops its scene-object and canvas listeners; never `dispose()`, which would lose the restored context |
| `requestAnimationFrame` loop | `Viewer` | Per Viewer instance | `viewer.dispose()` cancels the next frame |
| ResizeObserver on the canvas parent | `Viewer` | Per Viewer instance | `viewer.dispose()` → `observer.disconnect()` |
| COPC / EPT decode worker | `CopcWorkerClient` (created lazy in main.ts) | Page session: created on the first COPC or EPT open and reused by every scan after it | None on scan close. The warm decoder outlives each scan on purpose; `runtime.lifetime` disposes it on `pagehide` |
| Streaming heartbeat (`VisibleHeartbeat`, 200 ms) | `Viewer._streamingHeartbeat` | Per streaming scan, and only while the document is visible | `visibilitychange` to hidden clears the interval (resumes on visible); `viewer.detachStreamingCloud()` → `stop()` |
| Streaming scheduler / renderer pair | `Viewer._streaming` | Per streaming scan | `viewer.detachStreamingCloud()` → scheduler.dispose() + renderer.dispose() |
| HTTP range-source pending fetches | `HttpRangeSource` | Per streaming scan | `streamingSource.abort()` on detach |
| Sun shading direction codes (two bytes a point) | `createSunShading` in `src/app/sunShading.ts` | Until the layer closes, its CRS or up axis changes, or the page ends | The next colour-context change after `viewer.removeCloud(id)` drops the entry and aborts its pass |
| Sun shading worker | `computeSunNormals` in `src/render/sunShading/sunNormalsWorkerClient.ts` | One pass over one layer | `worker.terminate()` in `finally`: on completion, failure, Cancel and abort |
| Binary EPT decode worker, off by default (`?eptBinaryWorker=on`) | `EptBinaryWorkerHolder` in `src/io/ept/eptBinaryRoute.ts`, through `EptBinaryWorkerClient` in `src/io/ept/worker/eptBinaryWorkerClient.ts` | Page session: started on the first binary tile above the page's size limit and reused by every EPT scan after it. One that dies is disposed and replaced on the next tile, at most three starts until the user presses Retry | None on scan close: the closed scan's queued tiles are cancelled and a running one is dropped by its request and dataset number. `runtime.lifetime` disposes the worker on `pagehide`, which rejects what is left; one still starting then is closed as soon as it has started. Covered by `tests/eptBinaryWorker.test.ts` |
| PNTS Draco decode worker | `PntsChunkDecoder` in `src/io/tiles3d/pntsDecode.ts`, through `PntsDracoWorkerClient` in `src/io/draco/pntsDracoWorkerClient.ts` | One tileset layer: started on the layer's first Draco tile and reused for every Draco tile after it. One that dies is disposed and then replaced, at most three times per layer, and the tile it held is refused, except for one more try when a retry is asked for and a replacement is left; once the third replacement has died too, or when the worker cannot be loaded, Draco tiles decode in the calling thread | `disposeStreamingSession()` calls `PntsChunkDecoder.dispose()`, which terminates the worker and rejects its queued and running decodes: on scan close, when another scan replaces the tileset, and when a cancelled open drops the candidate session. A worker still starting at that moment is closed as soon as it has started. An aborted tile decode that has not started in the worker is skipped; one already running completes and its reply is dropped. Covered by `tests/pntsDracoWorker.test.ts` and `tests/e2e/pntsDraco.spec.ts` |
| Scan decompressed into browser storage, one `olv-scan-` directory in the origin private file system holding a file the size of the scan | `storeArchivedScan` in `src/io/scanStore.ts`; its holders are kept in `src/io/storedScans.ts` | From the open of an archive past the in-memory limit until the open, the layer and the stream using it have all let go | `releaseStoredScan` by the last holder: `openScan` when it ends, `viewer.removeCloud(id)`, `disposeStreamingSession`. A failed or cancelled decompression deletes it at once. `sweepStoredScans` deletes what a closed or crashed tab left, at the next start and before the next such open; a Web Lock keeps the file of an open tab |
| Line-of-sight worker | `traceVisibilityInWorker` in `src/app/profileSightlineWorkerClient.ts`, through `runOneJob` in `src/workers/oneJob.ts` | One trace of one profile | `worker.terminate()` when the trace settles: on completion, failure, the 60 s time limit and Cancel. Closing the panel or the workbench cancels it |
| Terrain inspection worker | `src/terrain/inspection/terrainInspectionWorkerClient.ts` | One inspection or one height step search | `worker.terminate()` once the job settles: on completion, failure, timeout, Cancel, a new terrain result and close |
| Inspected terrain cells (one quad mesh and one line set, via `TerrainInspectionOverlay`) | `src/app/terrainInspectionWiring.ts`, for the open panel | From the first selection until the panel closes; each selection replaces the buffers of the one before | `clear()` when the terrain result changes, `dispose()` when the panel closes. Both take the objects out of the scene and dispose geometry and material. Covered by `tests/terrainInspectionGeometry.test.ts` and `tests/terrainInspectionWiring.test.ts` |
| Terrain inspection panel, its result, surface and note subscriptions, and its overlay registry entry | `src/app/terrainInspectionWiring.ts` | One open panel at a time | `closeTerrainInspection()`: Close, Escape, a closed scan, and before the inspection of another result opens. With typed text that is not saved, Close and Escape ask first, and a closed scan leaves the panel open with that text and nothing in the scene |
| Scan decompression worker | `runScanUnpack` in `src/io/scanUnpackWorkerClient.ts` | One archive | `worker.terminate()` in `finally`: on completion, failure and Cancel |
| Reference grid worker | `readAsciiGridInWorker` in `src/io/referenceAsciiWorkerClient.ts`, through `runOneJob` in `src/workers/oneJob.ts` | One read of one Esri ASCII Grid | `worker.terminate()` when the read settles: on completion, failure, the 10 minute time limit and Cancel reading. Closing the dialog or a new terrain result cancels it. Covered by `tests/referenceAsciiWorkerClient.test.ts` |
| Color attribute snapshots | `Viewer._selectionSnapshots` | Per highlight | `viewer.clearSelectionHighlight()` |
| MeasureOverlay SVG element | `MeasureController` | Per Viewer instance | `viewer.dispose()` → overlay.remove() |
| LassoVolumeTool SVG overlay | `LassoVolumeTool` | While armed | `lassoVolumeTool.disable()` → SVG removed, listeners detached |
| InspectTool pointer listeners | `InspectTool` | Per Viewer instance | `viewer.dispose()` |
| AnnotationController DOM panels | `AnnotationController` | Per Viewer instance | `viewer.dispose()` |
| `window` event listeners (keydown, resize) | main.ts | Per session | `runtime.lifetime` on `pagehide`: no per-scan cleanup needed |
| Streaming status poll (`setInterval`) and `online` listener | `streamingUiCoordinator` | Per streaming scan | `endSession()` on close (also aborts an in-flight full-cloud grade) |
| Scheduled task timers (recorder badge, settle clamp) | individual controllers | Per scope | `controller.dispose()` clears |
| Continuity history colour surface | `HistoryTargets` | From `resize` at one backing-store size and device generation until either changes, or `dispose` | `HistoryTargets.dispose()`, and `resize` to a different size or device generation, which frees before allocating |
| Continuity history depth surface | `HistoryTargets` | Allocated and freed with the colour surface; a partial set is never held | `HistoryTargets.dispose()`, and `resize` to a different size |
| Continuity history support surface | `HistoryTargets` | Allocated and freed with the colour surface | `HistoryTargets.dispose()`, and `resize` to a different size |
| Observatory empty-space slice plane (`THREE.Mesh` and one `DataTexture` via `ObservatoryOverlay`) and station markers (`ObservatoryStationMarkers`) | `observatoryPanel.ts` module state (built only once a run commits; disposed, not hidden, on clear) | Until the scan it was drawn from closes, a different scan loads, the CRS changes, or a classification edit invalidates the field | `terrainAnalysisRunner.ts`'s `abortAndClearCache()` calls `invalidateObservatoryOverlay()` (`lazyChunks.ts`), which the runner registered on construction: same seam as `invalidateFlowOverlay()`; a no-op before the Observatory chunk ever loads |
| Reference plane line sets (one `THREE.Group` of three `LineSegments`, each with its own `BufferGeometry` and `LineBasicMaterial`, via `WorkplaneOverlay`) | `workplaneController.ts`, created by the lazy `workplaneMount.ts` and held by `referencePlaneSection.ts` in the View panel | Only while the plane is on and placed: nothing is allocated before an elevation or three points are set | Turning the plane off, and `reset()` when the CRS service broadcasts null on scan close, call `WorkplaneOverlay.dispose()`, which detaches the group and disposes every geometry and material; `runtime.lifetime` disposes it on `pagehide` through `inspector.referencePlane.dispose()`. A WebGL context loss needs no step: the rebuilt renderer re-uploads the CPU arrays the geometries keep |
| Reference plane pick listeners (`pointerdown`, `pointerup` on the canvas) and the Esc `keydown` listener | `workplaneController.ts` (picks) and `workplaneMount.ts` (Esc) | Pick listeners only while a pick is running; the Esc listener for the life of the mount | A completed or cancelled pick, turning the plane off and `reset()` remove the pick listeners; `WorkplaneMount.dispose()` removes the Esc listener |
| Flow Pulse scan pick listeners (`pointerdown`, `pointerup` on the stage canvas) | `flowScanPick.ts`, created by `mountFlowPulseInteractive` in `flowPulseLab.ts` | Only while Pick on the scan is on | `FlowScanPick.cancel()` removes both: on turning the toggle off, on a click while a measure, inspect or annotate tool takes clicks, and in the Lab's `dispose()`. The Lab's `dispose()` runs when its page closes, when a later Flow Pulse open replaces it, and on scan close, where the Analyse workspace's `refresh()` closes every open lab. Covered by `tests/flowScanPick.test.ts`, `tests/flowPulseLabScanPick.test.ts` and `tests/analyseWorkspace.test.ts` |
| Checkpoint markers (one `THREE.Group` of two `Sprite` batches and two `LineSegments`, with their geometries and materials, via `CheckpointOverlay`), the review panel, its Created layers entry and its listeners (`pointerdown`, `pointerup` on the stage canvas, a drawn-frame and a terrain-result subscription) | `checkpointReview.ts` module state, one review at a time | From Review on scan until the review ends | `endCheckpointReview()` removes the panel, the listeners and the entry and calls `CheckpointOverlay.dispose()`, which detaches the group and frees every geometry and material: on Close, when another comparison is reviewed, when the comparison's file, columns or settings change, when a terrain result, a drawn frame or a press finds the terrain changed, and on `invalidateCheckpointReview()` (`lazyChunks.ts`), which the terrain runner calls on a scan close, class edit or coordinate system change. Covered by `tests/checkpointReviewFlow.test.ts` |
| Image layer quad (`THREE.Mesh` with its `BufferGeometry`, `MeshBasicMaterial` and one `DataTexture`, via `ImageLayerOverlay`) | `imageLayerService.ts`, built once by `imageLayerWiring.ts` the first time a GeoTIFF is opened | Up to four at a time, each from a successful open until its own Remove or a removal of all image layers | Remove calls `ImageLayerOverlay.dispose()`, which detaches the mesh and disposes geometry, material and texture; a frame change re-places through `replaceImageLayer()` (`lazyChunks.ts`), re-uploading only when the corners moved and hiding the quad when the frame no longer matches |
| Image layer windows (`ImageTileOverlay`: one `THREE.Object3D` holding an extent quad and, per window, a geometry, a material and a `DataTexture`; plus the grey and hatched marks) | `createImageTiles` in `src/app/imageTiles.ts`, through the layer's row in `imageLayerService.ts` | Per image layer drawn in windows. A window lives from its read until the shared 128 MiB budget needs its place, least recently wanted first. The budget also counts the mask blocks the worker keeps | Remove, a change of the remote file and a removal of all image layers call `TiledLayer.close()`: reads are aborted, windows released, `ImageTileOverlay.dispose()` detaches the group and disposes every geometry, material and texture, and the drawn-frame listener goes with the last layer. A scan frame with no place for the image releases its windows and keeps the source. Covered by `tests/imageLayerWindows.test.ts`, `tests/imageTileOverlay.test.ts` and `tests/e2e/imageLayerWindows.spec.ts` |
| Image window worker, with its open files, `HttpRangeSource` reads and mask blocks | `ImageTileScheduler` in `src/app/imageTileScheduler.ts`, through `ImageTileWorkerClient` in `src/io/imageTileWorkerClient.ts` | Started by the first image drawn in windows and shared by all of them | Closing a layer sends `close`, which aborts its reads and drops its raster; closing the last one terminates the worker. An open that is stopped closes the raster it had opened; a refused one keeps nothing. Covered by `tests/imageTileScheduler.test.ts` |
| Observatory runner state + committed result | `observatoryRunner.ts`'s module-level closure | Until the same event set above fires | `runner.abortAndClearCache()` resets to `{ phase: 'idle' }` |
| Observatory Modal DOM + its `subscribe()` listener | `observatoryPanel.ts`'s `openObservatoryPanel` | While the modal is open | `Modal.close()` (Escape, backdrop click, or a later `openObservatoryPanel` call) calls the returned `unsubscribe()` in its `onClose` |
| Tile index dialog, its header reads and its redraw timer | `tileIndexWiring.ts`, one controller per page | While the dialog is open; the chosen files, links and headers stay for the page session | Closing the dialog (Escape, backdrop, Close, or opening a tile) aborts the reads and drops a tile request that has not reached the close prompt; the last redraw timer runs once |

## Disposal triggers: when each fires

- Scan open (`handleFile`, streaming open): `closeScan()` unloads the
  previous cloud before the new one attaches.
- Scan close (`closeScan` in main.ts): clears measurements, annotations,
  inspect mode and probe mode, detaches streaming, clears the CRS service and
  the dataset key cache, and resets the dock to the empty state.
- Page reload: the browser tears down GPU, DOM and timer resources.
  localStorage-backed stores survive.

## E2E long-session checklist

The pure-module tests cannot observe a forgotten `geometry.dispose()`, since
vitest has no three.js. The e2e long-session spec covers these:

1. Open / close × 10: Open the same demo scan ten times in a row.
   Expected: stable point count, no console error, stable memory
   (allow GC noise) per `performance.memory.usedJSHeapSize`.
2. Cancel mid-load: Start loading a large COPC, navigate away to
   the empty state before the coarse view fires. Expected: no
   subsequent toast, no stale streaming status poll, scheduler
   detached.
3. Failed load: Drop a `.txt` masquerading as `.laz`. Expected:
   error toast, dock returns to empty state, no leaked decode worker.
4. Streaming detach: Open a streaming COPC, then open a static
   LAZ. Expected: streaming scheduler disposed before the static
   cloud attaches; `viewer._streaming` is `undefined`.
5. Worker population: after ten COPC opens, exactly one
   `CopcWorkerClient` exists. It is lazy and session-cached; closing a scan
   does not terminate it (the warm decoder serves the next scan), and a page
   reload ends it.
6. Texture/buffer disposal: Spec uses three.js's `WebGLRenderer`
   info hooks (`memory.geometries`, `memory.textures`): assert
   counts return to baseline after close.
7. Event-listener cleanup: Spec uses a wrapped `addEventListener`
   counter to assert per-tool listener add/remove parity.
8. Lasso re-enable cycle: Arm / disarm / arm / disarm the lasso
   tool 20 times. Expected: zero net listeners added, single SVG
   overlay in the DOM at any time.

## Lifecycle ownership rule

A component or module that registers a listener outside its own DOM root owns
the matching teardown. This covers `window` and `document` event listeners,
`ResizeObserver` and `MutationObserver` subscriptions, `setInterval` timers,
worker message listeners and global pointer listeners. Each is removed by a
`dispose()` on the owner, by a teardown function the registration returns, or
by a `Stage.addTeardown` entry for shell-level wiring. The shell's
session-scoped `window` listeners take `runtime.lifetime.signal` and end on
`pagehide`.

Every `setInterval`, `requestAnimationFrame` and self-re-arming `setTimeout`
site in `src/` is listed, with its owner, in `tests/timerOwnership.test.ts`. A
new site fails that test until it is listed as bounded, owned by a disposer the
root owner reaches, or driven by the frame scheduler.

## Adding a new resource

For a new GPU buffer, worker, timer or listener:

1. Add a row to the tables above naming the owner and trigger.
2. Wire the disposal call into the closest existing teardown trigger
   (most often `Viewer.dispose()` or `closeScan()` in main.ts). A new
   page-session owner registers with `runtime.lifetime.register()`.
3. If the resource is pure-data, add a contract test to
   `tests/disposalContracts.test.ts`.
4. If the resource needs a real browser, add an assertion to the
   long-session e2e spec.

A resource without a documented disposal trigger is treated as a leak, and a
PR that adds one without a row is not merged.
