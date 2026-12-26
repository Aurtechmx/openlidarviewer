# Architecture map

The module graph. `scripts/lint-layer-boundaries.mjs` enforces the dependency direction
below.

## Dependency direction

```
core math  →  science domain  →  application services  →  UI adapters  →  views
```

The layer linter enforces one import rule: science and core never import UI
or three.js. `src/terrain`, `src/validation`, `src/analysis` and `src/science`
stay DOM-free and worker-safe, so a numeric module can run in a worker or a
Node test without a renderer.

## Layers

Sizes are `.ts` lines per layer, bucketed; `lint:architecture-truth` derives them
from the tree and fails when a cell drifts.

| Layer | Path | Size | Role |
|---|---|---:|---|
| Core numerics | `src/process`, `src/numeric.ts`, `src/units` | ~4.6k | Compensated sums, Welford, unit types. No dependencies. |
| Model | `src/model` | ~5.7k | `PointCloud`, layer model. Plain data. |
| Geo | `src/geo` | ~9.2k | CRS math, `ProjectSpatialFrame`, transforms. |
| Science domain | `src/terrain`, `src/validation`, `src/analysis`, `src/science` | ~70k | Ground filtering, DTM, contours, derivatives, hold-out RMSE, evidence model. UI-free by lint. |
| I/O | `src/io` | ~72k | Format loaders (LAS/LAZ/PLY/PCD/PTX/E57/…), COPC + EPT streaming sources, range transports, session. |
| Render | `src/render` | ~100k | three.js/WebGPU scene, streaming scheduler, measurement tools, colour modes. |
| Export / report | `src/export`, `src/report`, `src/convert` | ~35k | Studio exporters, PDF/report builders, batch conversion. |
| Application services | `src/app` | ~61k | Composition root and the services that own shared state. |
| UI | `src/ui` | ~66k | Panels, Inspector, Studio surfaces, onboarding. |
| Shell | `src/main.ts` | 3,689 | Wiring. |

## Composition root

`AppRuntime` (`src/app/AppRuntime.ts`) is created once at boot and owns one
`AppContext` (`src/app/appContext.ts`), which holds the shared mutable state
grouped into clusters. Each cluster has exactly one service that owns its
mutation:

| Cluster | Service | Owns |
|---|---|---|
| `layers` | `LayerService` | Visibility intent, solo isolation, CRS mismatch flags |
| `viewBookmarks` | `viewBookmarks` | Saved views: add / get / remove / rename / restore / clear |
| `scan` | `ScanService` | Active-scan selection, and the `activeCloud()` lookup |
| `scanRoute` | `ScanRouteService` | Route pinning, manual scan type, re-route debounce |
| `projectFrame` | `projectFrame` | The shared project origin and each layer's transform into it |

Supporting services in the same layer: `crsCoordinator`, `terrainAnalysisRunner`,
`inspectorCardRefreshers`, `staleChunkReload`.

Shared domain and application state is owned by services (`AppContext`,
`CrsService`, the layer and scan services); `main.ts` keeps bounded
shell-local composition and lifecycle state. A block of orchestration can
therefore move into its own module and close over services instead of
file-scope `let`s.

## Extraction from `main.ts` and `Viewer.ts`

Logic that can be decided without three.js or the DOM is extracted into
modules with Node tests; GPU material setup, scene-graph wiring, camera
manipulation and event plumbing stay in the view. `lint:monolith-size` fails if
`main.ts` or `Viewer.ts` grows.

### Extracted modules with Node tests

Each block below is in its own module and takes its collaborators as
parameters or through a narrow host, so a Node test can decide it without
three.js or the DOM. The monolith keeps a thin delegate that binds its state.

| Block | From | Lives in | Node test |
|---|---|---|---|
| `computeLassoVolume` | Viewer | `src/render/measure/lassoVolumeCompute.ts` | `tests/lassoVolumeCompute.test.ts` |
| Two-finger tracker | Viewer | `src/render/touchTracker.ts` | `tests/touchTracker.test.ts` |
| Render-frame decision | Viewer | `src/render/renderActivityGate.ts` | `tests/renderActivityGate.test.ts` |
| Analyse panel raster and relief previews (`SurfaceTiles`) | `AnalysePanel.ts` | `src/ui/analyseSurfaceTiles.ts` | `tests/analyseSurfaceTiles.test.ts` |
| Streaming panel controls and status poll | main | `src/app/streamingUiCoordinator.ts` | `tests/streamingUiCoordinator.test.ts` |
| `syncVisuals`, `syncRendering`, Visuals Studio presets, streaming filter seed | main | `src/app/inspectorVisualCoordinator.ts` | `tests/inspectorVisualCoordinator.test.ts` |
| `applyScanRoute` | main | `src/app/scanRouteCoordinator.ts` | `tests/scanRouteCoordinator.test.ts` |
| `runStreamingModules` (streaming Scan Report) | main | `src/app/streamingScanReport.ts` | `tests/streamingReportAssembler.test.ts` |
| App toast (`createToastHost`) | main | `src/ui/panelChrome.ts` | `tests/toastHost.test.ts` |
| `importSession` | main | `src/app/sessionIo.ts` (scan facts in `src/app/sessionScanFacts.ts`) | `tests/sessionIo.test.ts` |
| `handleFile` (open/load pipeline) | main | `src/app/openScan.ts` | `tests/openScan.test.ts` |
| `handleRemoteEpt` / `openStreamingCopc` | main | `src/app/openStreaming.ts` | `tests/openStreaming.test.ts` |
| `generateReportPdf` / `exportGeoContext` | main | `src/app/reportExport.ts` | `tests/reportExport.test.ts` |
| `exportKml` / `kmlStatus` and the scan-area export | main | `src/app/kmlActions.ts` (geometry in `src/export/scanFootprint.ts`) | `tests/scanFootprint.test.ts` |
| Keyboard shortcuts (one `KeyBinding[]` table) | main | `src/ui/keyBindings.ts` | `tests/keyBindings.test.ts` |
| View state (`captureViewState`, `applyViewState`, saved views) | main | `src/app/viewStateCoordinator.ts` | `tests/viewStateCoordinator.test.ts` |
| `saveSnapshot` | main | `src/app/snapshotAction.ts` | `tests/snapshotAction.test.ts` |
| `?test=1` Playwright seam | main | `src/app/testSeam/testSeamMount.ts` | `npm run check:no-test-seam` |
| Renderer, scene, cameras and EDL build | Viewer | `src/render/viewerRenderBootstrap.ts` (policy in `src/render/renderBootstrapPolicy.ts`) | `tests/renderBootstrapPolicy.test.ts` |
| Refinement-phase bookkeeping | Viewer | `src/render/refinementPhaseState.ts` | `tests/refinementPhase.test.ts` |
| Profile-sampler walk | Viewer | `src/render/measure/profileSectionSeam.ts` | `tests/profileSectionSeam.test.ts` |
| Render loop body (`runRenderFrame`) | Viewer | `src/render/renderLoop.ts` | `tests/renderLoop.test.ts` |
| Export adapter | Viewer | `src/render/exportAdapter.ts` | `tests/exportAdapter.test.ts` |
| Colour legend and scalar ranges | Viewer | `src/render/colorLegend.ts` | `tests/viewerActiveColorbar.test.ts` |
| Snapshot capture | Viewer | `src/render/snapshot.ts` | `tests/snapshot.test.ts` |
| Streaming session assembly (`buildStreamingSession`) | Viewer | `src/render/streaming/streamingAttach.ts` | `tests/streamingAttach.test.ts` |
| Streaming debug sample and benchmark ticks | main | `src/app/streamingTelemetry.ts` | `tests/streamingTelemetry.test.ts` |
| Legend class scope and its stamp | main | `src/app/legendClassScope.ts` | `tests/legendClassScope.test.ts` |
| Scan Story inputs and the Project card facts | main | `src/app/scanSummaryFacts.ts` | `tests/storyTruncatedRunBasis.test.ts` |
| Terrain gather (`gatherTerrainScene`) | Viewer | `src/render/terrainGather.ts` | `tests/combinedGroundProducer.test.ts` |
| Pick point info | Viewer | `src/render/pickPointInfo.ts` | `tests/pickPointInfo.test.ts` |
| Frame stats (`frameStatsOf`) | Viewer | `src/render/renderLoop.ts` | `tests/renderLoop.test.ts` |

Notes on the boundaries:

- The capture-type fingerprint comes from `src/diagnostics/captureProvenance.ts`,
  the single store the Inspector card, the report PDF and the image exports
  read, so they cannot state different capture types for one scan.
- `openStreaming.ts` keeps the SSRF URL validation (`validateRemoteEptUrl` /
  `validateRemoteCopcUrl`) unchanged.
- The two KML products are kept together so that each readiness rule sits
  next to its export path.
- Key precedence is explicit `priority` data, not listener order.
  Component-owned keys (NavController, Viewer Esc, Lasso) appear as
  `reservedOnly` entries.
- The `__OLV_TEST_SEAM__` compile-time guard stays at the call site in
  `main.ts`, so a shipped build drops both the call and the chunk.
- `StreamingRenderer` takes a six-method `StreamingRendererHost`, not the
  Viewer. The Viewer keeps the view-bound remainder of attach: the GPU-error
  slate, the detach-then-mount order, the heartbeat and `_configureForStreaming`.
- `refinementPhaseState.ts` advances every frame, and both consumers (DPR and
  the streaming scheduler) read it.
- `derivedLayerHost()` lends an overlay module scene membership and a redraw
  request, so the overlay owns its own objects and disposal.

Moved for locality rather than testability: the panel column's layout chrome
(measure-bar and dock clearance, the rail collapse, panel wheel containment)
is in `src/ui/panelChrome.ts`, beside the panels. The reference plane's toggle
is `src/ui/referencePlaneSection.ts`; its overlay, controller and settings
panel load together from `src/app/workplaneMount.ts` on first use. The lazy chunk
warms are in `src/app/chunkPrewarm.ts`. The point mesh geometry and its
opacity nodes are in `src/render/pointMeshGeometry.ts`, and the Viewer's
public data shapes in `src/render/viewerTypes.ts`.

### Checked and not extracted

- The filter cluster (`_classFiltered`, `_elevFilter*`, `_intenFilter*`):
  three.js shader uniforms folded in a TSL pass, not CPU predicates, so there
  is no Node-testable logic to lift.
- Classification history (`_classEpochs`, `_classHistory`): its substance
  (`ClassEditHistory`, `ClassificationEpochs`, `applyClassSwap`,
  `applyPolygonReclassify`) is extracted and tested. What remains on the
  Viewer is a thin GPU-upload wrapper.

`src/main.ts` (3,689): `buildActionRegistry` is a thin assembler in `src/app/actionDefinitions.ts` over
seven contributors in `src/app/actions/` (camera, view, tools, analysis, export,
workflow, help), each taking only the collaborators its actions use; the shell
builds the registry on the first palette, sheet or Dataset Story use from a lazy
chunk. No block with a Node-test payoff is listed for the shell.

`src/render/Viewer.ts` (5,431): its largest block is the constructor. Spans are
read from the TypeScript symbol graph.

| Block | Lines |
|---|---:|
| `constructor` | 435 |

The file is long because of breadth (roughly 110 fields and 200 methods), not
because a few blocks are large.

The streaming cluster's behavioural boundary (session assembly and the
`StreamingRenderer` host) is behind `StreamingHost` / `StreamingRendererHost`.
What stays on the Viewer under `_streaming*` is view-bound:
`_configureForStreaming` (camera near/far, EDL uniforms, nav base-speed,
orbit-clamp envelope, measure datum), the detach-side orbit and datum
recompute, the per-frame `_tickStreaming` camera feed, and the heartbeat.
Moving these behind a host would need a wide accessor surface over camera, EDL
and orbit state with no Node-testable decision to gain. The EDL cluster
(`_edl*`), the constructor's scene and pipeline build, the render loop's
requestAnimationFrame scheduling and event wiring are view-bound in the same
way.

### Help, actions and keys share one truth

`ActionDescriptor` (`src/ui/actionRegistry.ts`) is the metadata the command
palette, the shortcut sheet and Help all read; `Action` adds `run()`. The
registry is assembled by `src/app/actionDefinitions.ts` from the contributors in
`src/app/actions/`, lazily. A key binding that fires an action names it in
`actionIds`; one that fires none carries its own `help` line, and
`shortcutDescriptors()` projects the table for Help. `src/app/helpCatalog.ts`
holds the curated topics (including the scientific states) and references
actions by id only, so `HelpOverlay` renders titles, hints and keys it never
authored. `tests/helpCatalog.test.ts` and `tests/keyBindingActionLinks.test.ts`
fail when a topic references a missing action, when a binding and its action
disagree on a key, or when a non-action binding has no line for Help.

## Test and gate topology

- Unit / integration: `tests/*.test.ts`, run in sharded buckets
  (`scripts/test-bucket.mjs`).
- End-to-end: `tests/e2e/*.spec.ts`, split into two Playwright projects:
  `deterministic` (blocking) and `gpu` (advisory, `@gpu`-tagged).
  Untagged specs block by default.
- Coverage ratchet: `npm run coverage`, scoped to the pure modules only.
- Mutation: `npm run mutation`, scoped to the numeric core.
- Release gate: `OLV_GATE_MODE=release npm run gate` runs the static stage,
  `npm run test:release` (checks and lints, the builds and bundle budget, every
  bucket and the smoke specs), then the release-only stages. Its verdict is
  the exit status.

## Keeping this document current

`tests/architectureMap.test.ts` checks every module path named above; if a
path disappears or moves, the test fails and this page is updated in the same
change.
