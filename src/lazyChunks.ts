/**
 * lazyChunks.ts
 *
 * The dynamic-import seam for the COPC + streaming subsystem.
 *
 * Every `import()` here is a code-splitting boundary: the COPC parsers, the
 * streaming engine, and the range sources load only when a COPC scan is
 * opened, never as part of the initial app payload.
 *
 * WHY THIS MODULE EXISTS — and why it MUST stay in the live source-
 * transform's exclude list (see `vite.config.ts`):
 *
 * The live build runs a source-transform plugin in Vite's `transform`
 * hook with `stringArray` enabled. That transform rewrites string
 * literals — including the specifier of a dynamic `import('./literal')` —
 * into string-array lookups. Once the specifier is no longer a literal,
 * Vite/Rolldown can no longer statically analyse the import, the split
 * chunk is never emitted, and the call fails at runtime ("Failed to
 * fetch dynamically imported module").
 *
 * It is the same hazard that keeps `loadFile.ts` and `copcWorkerClient.ts`
 * (each carrying a `new Worker(new URL(...))`) out of the live transform.
 * Holding all of the COPC dynamic imports in this one excluded module
 * lets the transformed callers (`main.ts`, `Viewer.ts`) reach the chunks
 * through plain static imports of these helpers — which the live
 * transform does not touch.
 *
 * Do not inline these `import()` calls back into their callers.
 */

/**
 * Load the Viewer (three.js + every render controller) on demand.
 *
 * Keeping `Viewer` behind this lazy boundary keeps three.js (~500 KB)
 * out of the initial shell. The empty-state UI renders without three.js;
 * the first scan-open kicks off this dynamic import, instantiates the
 * Viewer against `stage.canvas`, then continues into the normal load
 * pipeline. Subsequent opens re-use the already-loaded module.
 */
export const loadViewer = () => import('./render/Viewer');

/**
 * Load the Contour Studio launcher (state adapter + launcher DOM builder) on
 * demand — the first time a terrain analysis completes, never in the initial
 * shell (v0.5.9 §26.1). Keeps the launcher, adapter, and launch-state strings
 * out of the eager index chunk.
 */
export const loadContourStudioMount = () => import('./ui/contourStudioMount');

/**
 * Load the tool preflight — the model that says what limits a tool and what
 * would lift it, plus its live-input builder and its action bindings — on the
 * first Process Studio refresh that has a scan to reason about. Nothing can be
 * limited before a scan opens, so none of it belongs in the startup shell.
 */
export const loadToolPreflight = () => import('./app/toolPreflightRuntime');

/**
 * Load the Contour Studio export ORCHESTRATION (the permit gate + dispatch) on
 * the first export click. The permit resolver pulls the evidence registry, so
 * keeping it here — not eager in AnalysePanel — holds that whole chain out of the
 * startup shell. The export only fires from inside the (already lazy) Studio, so
 * this chunk is guaranteed loadable by the time it is needed.
 */
export const loadContourExportAdapter = () => import('./ui/contourExportAdapter');

/**
 * The export preview's page renderer, with pdf.js and its worker. An export
 * dialog loads it when it opens, so a session that never exports never
 * downloads the renderer.
 */
export const loadPdfPreviewPane = () => import('./ui/pdfPreview/pdfPreviewPane');

/** The contour map sheet's PDF build, for its dialog's preview and Export. */
export const loadMapSheetBuild = () => import('./ui/mapSheetBuild');

/**
 * Load the v0.5.7 capability-driven panel wiring on scan open. Held out of the
 * eager shell (it imports `displayProfile` + `scanCapability`) so those modules
 * don't count against the tight `index` bundle budget — the profile is only
 * needed once a scan has loaded.
 */
export const loadApplyDisplayProfile = () => import('./render/applyDisplayProfile');

/**
 * Load the layer-health builders on demand. The card is empty until a scan
 * loads, and the builders carry the card's full explanatory wording — dead
 * weight in the startup shell. First layer refresh kicks the import; the
 * service re-pushes when it resolves, so the card fills within the same
 * refresh cycle.
 */
export const loadLayerHealth = () => import('./app/layerHealth');

/** The health card component itself — same reasoning, same boundary. */
export const loadLayerHealthCard = () => import('./ui/LayerHealthCard');

/**
 * Load the Layers panel's group rows, with the group model behind them.
 * Grouping is opt-in and there is no default group, so a session that never
 * creates one never loads this. The first "New group" click and a session
 * carrying an arrangement are the two things that pull it in.
 */
export const loadLayerGroupsPanel = () => import('./ui/LayerGroupsPanel');

/**
 * Load the Inspector's "Coordinate system" section body, with the CRS-catalog
 * table (`listCrsEntriesByRegion`/`getCrsEntry`) it populates the override
 * picker from. `setCrs()` fires once per scan-open, before the user has
 * necessarily expanded the section — this keeps the catalog out of the
 * startup shell until then.
 */
export const loadRenderCrs = () => import('./ui/inspector/renderCrs');

/**
 * Load the Inspector's "Provenance" fingerprint body. Self-contained
 * (headline, signals, literature ribbon, disclaimer, capture-type override);
 * fires once per scan-open, same boundary reasoning as `loadRenderCrs`.
 */
export const loadRenderProvenance = () => import('./ui/inspector/renderProvenance');

/**
 * Load the Inspector's "Scan report" row renderer. Fires on every scan-open
 * across 5 call sites even though the section is collapsed by default —
 * this keeps the row-building code (and `scopeStamp`/`classificationLabel`)
 * out of the startup shell until the first report actually arrives.
 */
export const loadRenderReport = () => import('./ui/inspector/renderReport');

/**
 * Load the analysis modules behind the Scan report (Health Check, Scan
 * Report) on the first report, never in the startup shell. The Inspector
 * shows its loading line until the rows arrive, so no figure is painted
 * before it is computed.
 */
export const loadAnalysisModules = () => import('./app/analysisModuleRegistry');

/**
 * Load the Speed ↔ Quality panel — the popover markup behind the header's
 * performance button — on the first click, never in the startup shell.
 *
 * The boundary is drawn at the DOM, not at the feature: the policy, the stored
 * preference and the apply path stay eager in `ui/qualityControl.ts`, because a
 * weak device has to get its degraded display settings on the first frame
 * rather than on the first time someone opens the panel.
 */
export const loadQualityPanel = () => import('./ui/QualityPanel');

/** Load the streaming point-cloud module (COPC octree + IO). */
export const loadStreamingPointCloud = () =>
  import('./render/streaming/StreamingPointCloud');

/** Load the COPC decode worker client. */
export const loadCopcWorkerClient = () =>
  import('./io/copc/worker/copcWorkerClient');

/** Load the EPT laszip decode worker client. */
export const loadEptLaszipWorkerClient = () =>
  import('./io/ept/worker/eptLaszipWorkerClient');

/** Load the streaming colour helpers. */
export const loadStreamingColors = () => import('./render/streaming/streamingColors');

/** Load the view-dependent streaming scheduler. */
export const loadStreamingScheduler = () =>
  import('./render/streaming/StreamingScheduler');

/** Load the streaming node renderer. */
export const loadStreamingRenderer = () =>
  import('./render/streaming/StreamingRenderer');

/** Load the local-file range source (a dropped COPC file). */
export const loadLocalFileRangeSource = () =>
  import('./io/range/LocalFileRangeSource');

/** Load the HTTP range source (a remote COPC URL). */
export const loadHttpRangeSource = () => import('./io/range/HttpRangeSource');

/**
 * Load the point-cloud exporter (PLY / OBJ / XYZ / CSV). Only the user
 * clicking an export button reaches this, so the encoder ships in a chunk
 * fetched on demand — not in the initial app payload.
 */
export const loadExporters = () => import('./io/exporters');

/**
 * Load the Visual Export Studio (lazy chunk). Four modes ship inside this chunk —
 * orthographic-rgb, height-map, intensity, classification — all behind this
 * lazy boundary so they only download when the user opens the Studio panel
 * or clicks an Export button. Adds `depth` to the same chunk.
 */
export const loadExportStudio = () => import('./export');

/**
 * Load the snapshot compositor (overlay burn-in, scale bar, colour bar, canvas
 * to PNG) on the first saved view or export render. Only `Viewer.snapshot` and
 * the figure render reach it, both already async, so it stays out of the
 * Viewer chunk that every scan open pays for.
 */
const importSnapshotChunk = () => import('./render/snapshot');
export const loadSnapshot = () =>
  importSnapshotChunk().then((mod) => {
    // A defaulted-out stale-chunk event resolves the import to undefined; turn
    // that into a rejection the snapshot caller already reports.
    if (!mod) throw new Error('Could not load the snapshot renderer.');
    return mod;
  });

/**
 * Load the annotation editor card. `AnnotationController` warms it when the
 * Annotate tool is switched on and opens the card from it on the first click,
 * so the card's markup and chip logic stay out of the Viewer chunk.
 */
const importAnnotationEditorChunk = () => import('./ui/AnnotationEditor');
export const loadAnnotationEditor = () =>
  importAnnotationEditorChunk().then((mod) => {
    if (!mod) throw new Error('Could not load the annotation editor.');
    return mod;
  });

/**
 * Load the scan-report canvas renderer (card + class-scope banner compose). The
 * snapshot action is its only shell caller, so it stays out of the startup chunk
 * and loads on the first saved view; the Studio chunk shares the same module.
 */
export const loadScanReportRenderer = () => import('./export/ScanReportRenderer');

/**
 * Load the streaming Scan Report builder. Reached only through
 * `app/streamingReportSeam.ts`, which preloads it with the scan-open loaders
 * and keeps the shell's call synchronous once it has resolved.
 */
export const loadStreamingScanReport = () => import('./app/streamingScanReport');

/**
 * Load the fingerprint-keyed terrain-core cache, which reuses the heavy,
 * interval-independent computation across contour-interval changes and
 * repeated Analyse runs on the same scan. It re-exports {@link
 * computeTerrainCore} / {@link contoursFromCore} through its own import of
 * the analysis module, so it rides the SAME lazy chunk as
 * the `analyseContours` module (no extra round-trip). Routed through here for
 * the same reason as every dynamic import — the live source-transform must
 * not see the literal.
 */
export const loadTerrainCoreCache = () => import('./terrain/contour/terrainCoreCache');

/**
 * Load the worker-backed terrain-core compute bridge. {@link
 * computeTerrainCoreAsync} runs the heavy core in a dedicated worker (emitted
 * as its own chunk by Vite's worker pass) with a SAFE main-thread fallback, so
 * the first Analyse of a large cloud no longer freezes the UI. Importing this
 * module never constructs a Worker — the worker client is itself
 * dynamic-imported on first successful use — so it stays loadable everywhere.
 * Routed through here for the same reason as every dynamic import.
 */
export const loadComputeTerrainCoreAsync = () =>
  import('./terrain/worker/computeTerrainCoreAsync');

/**
 * Load the profile PDF builder (pulls in pdf-lib). Only reached when the
 * user clicks "Export PDF" on a profile. Routed through here for the same
 * reason as every other dynamic import — the live transform must not see
 * the literal. v0.4.0.
 */
export const loadProfilePdf = () => import('./render/measure/profilePdf');

/** Load the profile export dialog and its flow, on a profile's Export PDF. */
export const loadProfileExport = () => import('./ui/profileExportFlow');

/**
 * Load the contour map-sheet PDF builder (also pulls in pdf-lib). Only reached
 * when the user clicks "Export map (PDF)" on the Analyse panel — routed here so
 * the live transform never sees the literal and pdf-lib stays in its lazy chunk.
 * The module draws every sheet style; Classic goes on to mapSheetPdf.ts.
 */
export const loadMapSheetPdf = () => import('./render/measure/mapSheetStyled');

/** Load the map sheet dialog's language choice, when the dialog opens. */
export const loadMapSheetLanguage = () => import('./ui/mapSheetLanguage');

/** Load the profile sheet's returns, plan and crossing builder, on a styled profile export. */
export const loadProfileSheetExtras = () => import('./app/profileSheetExtras');

/** Load the SVG-to-PNG drawing step for the contour map PNG. */
export const loadSvgRaster = () => import('./export/sheetKit/svgRaster');

/** Load the Light / Dark SVG relief builder for the contour SVG download. */
export const loadSvgSheet = () => import('./export/sheetKit/svgSheet');

/** Load the styled map sheet's relief and true-north inputs (pulls in proj4). */
export const loadSheetInputs = () => import('./export/sheetKit/sheetInputs');

/**
 * Load the DEM package builder (ASCII Grid + GeoTIFF writers + ZIP store).
 * Only reached when the user clicks "Export DEM" on the Analyse panel — routed
 * here so the raster writers ride a lazy chunk and the live transform never
 * sees the import literal.
 */
export const loadDemPackage = () => import('./terrain/export/demPackage');
export const loadContourDeliverableBuild = () => import('./terrain/export/contourDeliverableBuild');

/**
 * Load the Space / Object Report PDF builder (also pulls in pdf-lib). Only
 * reached when the user clicks the space or object report on the non-terrain ObjectPanel:
 * routed here so the live transform never sees the literal and pdf-lib stays in
 * its lazy chunk. The floor-plan SVG renderer is pure (no pdf-lib) and is
 * imported directly where needed.
 */
export const loadSpaceReportPdf = () => import('./render/measure/spaceReportPdf');

/**
 * Load the Terrain Intelligence Report PDF builder (also pulls in pdf-lib). Only
 * reached when the user clicks "Terrain report (PDF)" on the Analyse panel,
 * routed here so the live source-transform never sees the literal and pdf-lib
 * stays in its lazy chunk. The pure content builder
 * ({@link buildTerrainReportContent}) has NO pdf-lib and is imported directly
 * where needed. v0.4.3.
 */
export const loadTerrainReportPdf = () => import('./render/measure/terrainReportPdf');

/**
 * Load the Studio PNG world-file packager (`.pgw` + `.prj` + store-only ZIP).
 * Pure and small, but only reached when a GEOREFERENCED ortho export completes
 * — routed here so the ZIP writer stays out of the shell bundle and the live
 * source-transform never sees the import literal. v0.4.5 (workplan C4).
 */
export const loadPngWorldFile = () => import('./render/export/pngWorldFile');

/**
 * Load the interior floor-plan pipeline + SVG renderer. Both are PURE (no
 * pdf-lib, no DOM), so they could ship in the shell, but they are routed here
 * behind the lazy boundary alongside the report PDF so a non-export session
 * downloads neither — and, critically, so `main.ts` reaches them through a
 * plain static import of this helper (the live source-transform must never see
 * the import literal). v0.4.5: the old density-silhouette sketch is replaced
 * by the real wall-extraction pipeline (`terrain/space/floorplan/`).
 */
export const loadFloorPlan = () =>
  Promise.all([
    import('./terrain/space/floorplan/extractFloorPlan'),
    import('./terrain/space/floorplan/floorPlanSvg'),
  ]).then(([compute, svg]) => ({
    extractFloorPlan: compute.extractFloorPlan,
    floorPlanSvg: svg.floorPlanSvg,
    sheetStyle: svg.sheetStyle,
    exportLocale: svg.exportLocale,
  }));

/**
 * Load the manual classification-edit panel (class picker + lasso-arm +
 * undo/redo). Only mounted once a classification exists, so the controls + their
 * lasso tool ride this lazy chunk and never enter the startup shell. Routed here
 * so the live source-transform never sees the import literal.
 */
export const loadReclassifyUi = () => import('./ui/reclassifyUi');
/** Whole-scan class actions (classify, fill, clear, restore) and the classifier client. */
export const loadClassifyActions = () => import('./app/classifyActions');

/**
 * Load the Analyse panel (terrain readiness + contour/DEM export UI) on the
 * first SCAN LOAD, never in the initial shell (v0.6 P1). The panel pulls in the
 * whole terrain-assessment / recommended-workflow / hillshade render surface, so
 * holding it behind this lazy boundary keeps that DOM-builder chain out of the
 * empty-state boot bundle — the panel only materialises once a scan opens, and
 * `main.ts` constructs it exactly once through `ensureAnalysePanel()`. MUST live
 * here (not inlined in main.ts) so the live source-transform doesn't scramble
 * the import() literal into a runtime 404.
 */
export const loadAnalysePanel = () => import('./ui/AnalysePanel');

/**
 * Load the Measurements panel (measurement list + the profile-as-deliverable
 * chart, its sampler/summary/civil-stats chain, and the profile export controls)
 * on the FIRST scan load, never in the initial shell. The panel and its profile
 * modules are dead weight in the empty-state boot — no measurement can exist
 * before a scan opens — so holding the whole chain behind this lazy boundary
 * releases it (and `render/measure/profileSampler` + `profileSummary`) from the
 * eager index chunk. `main.ts` constructs the panel exactly once through
 * `ensureMeasurePanel()`. MUST live here (not inlined in main.ts) so the live
 * source-transform doesn't scramble the import() literal into a runtime 404.
 */
export const loadMeasurePanel = () => import('./ui/MeasurePanel');

/**
 * Load the Object / Space panel (non-terrain compact-scan analysis: object &
 * interior metrics, floor-plan + space-report export UI) on the first SCAN
 * LOAD, never in the initial shell (v0.6 P1, step 2). Like the Analyse panel it
 * pulls in the shared `scanTypeControl`; holding BOTH panels behind their lazy
 * boundaries is what finally releases that control from the eager index chunk.
 * `main.ts` constructs the panel exactly once through `ensureObjectPanel()`.
 * MUST live here (not inlined in main.ts) so the live source-transform doesn't
 * scramble the import() literal into a runtime 404.
 */
export const loadObjectPanel = () => import('./ui/ObjectPanel');

/** Load the `?debug=1` performance overlay. Diagnostics-only chunk. */
export const loadDebugOverlay = () => import('./ui/DebugOverlay');

/**
 * Load the static Help overlay (should-have #15) on the first Help
 * button press or `onToggleHelp` shortcut, never in the startup shell. The
 * card is pure static markup with no live state — nothing before the first
 * open can need it, so it no longer rides the eager index bundle.
 */
export const loadHelpOverlay = () => import('./ui/HelpOverlay');

/**
 * Load the live colorbar legend overlay. Fetched the first time the active
 * colour mode is a continuous scalar (elevation / intensity / gpsTime /
 * returnNumber) — an RGB-only session never downloads it, and the eager
 * shell carries only the sub-KB refresh trigger (the bundle budget has no
 * headroom for more). Routed through here for the usual reason: the live
 * source-transform must never see the import literal.
 */
export const loadColorbarOverlay = () => import('./ui/ColorbarOverlay');

/** Load the sun shading controls and worker client, the first time Height colours are picked. */
export const loadSunShading = () => import('./app/sunShading');

/**
 * Load the batch format converter (its modal UI plus the conversion engine and
 * proj4). Only reached when the user opens the converter, so proj4 and the LAS
 * writer never enter the initial app payload.
 */
export const loadBatchConverter = () => import('./ui/BatchConverter');

/**
 * Load just the conversion engine (`convertCloud` + proj4). Used by the
 * in-project Export panel, which mounts on every scan load but must not drag
 * proj4 into the initial bundle — so it imports the engine lazily on Export.
 */
export const loadConvertEngine = async () => {
  const { convertCloudForDownload, resolveExportDigests } = await import('./convert/convertCloud');
  return { convertCloud: convertCloudForDownload, resolveExportDigests };
};

/**
 * Load the LAS 1.2 class-wrap guard for the Export panel's live preview. It
 * names classes from the LAS class tables, which stay out of the eager shell,
 * so the panel fetches it the first time LAS 1.2 would write a resident
 * classification rather than at startup.
 */
export const loadLegacyClassGuard = () => import('./convert/legacyClassGuard');

/**
 * Load the LAS 1.4 availability check for the Export panel and the batch
 * converter. It runs the writer's own CRS plan, which pulls in the WKT tables,
 * so the panels fetch it only once a CRS with an EPSG code is in play.
 */
export const loadLas14Availability = () => import('./convert/las14Availability');

/**
 * Load the LAZ writer client for the Export panel and the batch converter.
 * It starts the LAZ compression worker, so the las-laz-js compressor is
 * fetched only when a LAZ export starts.
 */
export const loadLazWriter = () => import('./convert/lazWriteWorkerClient');

/** Load the Export panel's information-loss block, when the panel is first shown. */
export const loadExportLosses = () => import('./ui/export/exportLosses');

/**
 * Load the LAZ compressor itself, for the LAZ export's in-thread fallback where
 * no worker can start. The worker path never loads it on the page.
 */
export const loadLazWriteCore = () => import('./convert/lazWrite');

/**
 * Load the streaming benchmark collector — used by both the overlay's live
 * readout and the `?benchmark=1` post-session report.
 */
export const loadStreamingBenchmark = () =>
  import('./render/streaming/streamingBenchmark');

/** Load the streaming job marks (`?streamMarks=on`). */
export const loadStreamMarks = () => import('./perf/streamMarks');

/** Load the instrumented RangeSource wrapper (network-bytes accounting). */
export const loadInstrumentedRangeSource = () =>
  import('./io/range/InstrumentedRangeSource');

/** Load the route that sends binary EPT tiles to their decode worker (off by default). */
export const loadEptBinaryRoute = () => import('./io/ept/eptBinaryRoute');

/**
 * Load the EPT (Entwine Point Tile) module: detector + types +
 * `EptStreamingPointCloud` + binary tile decoder + `EptChunkDecoder`. Only
 * loaded when the user opens an `ept.json` URL; never enters the initial
 * bundle. Mirrors `loadStreamingPointCloud` (COPC) — same chunk-emission
 * guard in `vite.config.ts` tracks it.
 */
export const loadEpt = () =>
  Promise.all([
    import('./io/ept/eptDetect'),
    import('./render/streaming/EptStreamingPointCloud'),
    import('./io/ept/EptChunkDecoder'),
    import('./io/ept/eptUrlValidation'),
    import('./io/ept/eptTransport'),
    import('./io/ept/eptUrls'),
  ]).then(([detect, cloud, decoder, urlValidation, transport, urls]) => ({
    parseEptMetadata: detect.parseEptMetadata,
    detectEptUrl: detect.detectEptUrl,
    EptStreamingPointCloud: cloud.EptStreamingPointCloud,
    EptChunkDecoder: decoder.EptChunkDecoder,
    loadEptBinaryRoute,
    // remote-UX polish helpers; same chunk as the
    // rest of the EPT runtime so the lazy boundary is preserved.
    validateRemoteEptUrl: urlValidation.validateRemoteEptUrl,
    describeRemoteEptError: urlValidation.describeRemoteEptError,
    // hardened remote transport (retry + per-attempt timeout +
    // typed error messages the describer already classifies).
    createEptTransport: transport.createEptTransport,
    // The typed timeout error, so the manifest fetch in openStreaming throws the
    // same cancel-vs-timeout convention the transport uses, without a static
    // import that would pull the transport into the shell chunk.
    EptTimeoutError: transport.EptTimeoutError,
    // auth-query extractor so a signed manifest URL's `?token=…` rides every
    // derived hierarchy/tile request (eptUrls is already in this chunk).
    eptUrlSearch: urls.eptUrlSearch,
  }));

/**
 * Load the PDF Report Engine. The whole `src/report/`
 * module + the pdf-lib dependency (~150 KB) ride this single lazy
 * boundary; non-report sessions never download either. Mirrors the
 * Studio's `loadExportStudio()` shape — `generateReport(inputs)` is the
 * sole public entry, with `composeReportInputs` exported for callers
 * that want to assemble inputs separately (Studio panel → preview
 * before render, e.g.).
 */
export const loadReportEngine = () => import('./report');

/**
 * Load the Microsoft Planetary Computer catalog adapter. Reached from the
 * Catalog panel's "browse" flow (CatalogPanel.ts) and the deep-link open
 * path (main.ts) — both transformed modules, so the import literal must
 * live here, not inline at the call sites.
 */
export const loadPlanetaryComputerCatalog = () =>
  import('./io/catalog/planetaryComputer');

/**
 * Load the RGB auto-balance analyser. Only the Visuals Studio
 * "Auto-balance" action reaches it; the analyser stays out of the
 * startup chunk.
 */
export const loadRgbAutoNormalize = () => import('./render/rgbAutoNormalize');

/**
 * Load the embed-mode postMessage bridge (`?embed=1` sessions only).
 */
export const loadEmbedBridge = () => import('./ui/embedBridge');

/**
 * Pre-warm the static LAS/LAZ loader chunk. The real load path reaches
 * `loadLas` through `parseBuffer.ts` (an excluded module); this helper
 * exists for main.ts's idle-time pre-warm, whose inline `import()` literal
 * the live transform used to scramble into a raw `/assets/io/loadLas`
 * fetch — a 404 console.error on every boot of the deployed site.
 */
export const loadLasLoader = () => import('./io/loadLas');

/**
 * v0.5.1 — runtime dynamic-import seams that previously lived inline in main.ts
 * (a transformed module). The live stringArray pass scrambles a fraction of
 * inline `import()` specifiers each build, so an inline seam works in dev and on
 * most builds, then silently 404s on the one where it gets scrambled (this is
 * how the workflow-config panel crashed on the deployed build). Routing every
 * runtime seam through this excluded module makes them deterministically safe.
 */
export const loadModal = () => import('./ui/Modal');
export const loadContextMenu = () => import('./ui/contextMenu');
export const loadCommandPalette = () => import('./ui/CommandPalette');
export const loadShortcutSheet = () => import('./ui/ShortcutSheet');
export const loadTour = () => import('./ui/onboarding/bootTour');
export const loadMeasurementExport = () => import('./export/measurementExport');
export const loadMeasurementReport = () => import('./export/measurementReport');
export const loadKmlExport = () => import('./export/kmlExport');
export const loadConfirmFullExport = () => import('./convert/confirmFullExport');
/** The full-resolution crop of a streamed COPC scan to the clip box, on its first use. */
export const loadStreamCropExport = () => import('./app/streamCropExport');
/** An editable copy of the clip of a streamed COPC scan, on its first use. */
export const loadEditableClipCopy = () => import('./app/editableClipCopy');
export const loadCloseScanGuard = () => import('./app/closeScanGuard');
export const loadDiscardGuard = () => import('./app/discardGuard');
export const loadFloorPlanConfidence = () =>
  import('./terrain/space/floorplan/floorPlanConfidence');
export const loadFullCloudGradeAction = () =>
  import('./render/streaming/runFullCloudGradeAction');
export const loadSession = () => import('./io/session');

/**
 * Load the session-restore orchestration (`importSession` — parse, verify,
 * rebase, apply) on the first `.olvsession` file the shell actually sees
 * (drop, Open picker, or "Apply anyway"), never in the initial shell (v0.7
 * shell-headroom). The `ScanFacts` adapter it used to carry inline is now
 * `./app/sessionScanFacts`, imported eagerly by `openScan.ts`'s hot scan-open path;
 * this module is everything else — the apply step and its own further-lazy
 * chunks (`loadSessionOwnership`, `loadVerifySessionManifest`) — and no scan
 * needs any of it before a session file is actually offered. `main.ts` binds
 * its running state through `SessionIoDeps` once this resolves.
 *
 * Wrapped rather than a bare re-export: Vite's `__vitePreload` swallows a
 * preload failure that lands inside `installStaleChunkRecovery`'s cooldown
 * (staleChunkReload.ts) and resolves to `undefined` instead of rejecting.
 * Left bare, `main.ts`'s caller would then read `mod.importSession` off
 * `undefined` and report the resulting TypeError verbatim — "Cannot read
 * properties of undefined" — instead of the same honest chunk-load message a
 * network failure already gets there.
 *
 * The `.then` guard has to live on a SEPARATE statement from the `import()`
 * literal, not chained onto it directly: the live source transform wraps the
 * whole `() => import(...)` expression it finds — including a `.then` chained
 * straight onto that same import — inside `__vitePreload`, so a guard written
 * that way runs only when the import itself fulfils. The swallow this guards
 * against happens one layer further out, inside `__vitePreload`'s own catch,
 * which a guard inside its wrapped loader can never see.
 */
const importSessionIoChunk = () => import('./app/sessionIo');
export const loadSessionIo = () =>
  importSessionIoChunk().then(
    (mod) => {
      if (!mod) throw new Error('Could not load the session importer.');
      return mod;
    },
    // A rejected chunk (offline, or a network failure) reads the same.
    () => { throw new Error('Could not load the session importer.'); },
  );
export const loadCompareEpochs = () => import('./terrain/change/compareEpochs');
export const loadAlignEpochs = () => import('./terrain/change/alignEpochs');
export const loadCompareDtms = () => import('./terrain/change/compareDtms');
export const loadEpochComparison = () => import('./terrain/change/epochComparison');
export const loadChangeRaster = () => import('./terrain/change/changeRaster');
export const loadViewCube = () => import('./ui/viewCube');
export const loadWorkflowConfigPanel = () => import('./ui/WorkflowConfigPanel');
export const loadReportVerifier = () => import('./ui/reportVerifier');

/**
 * Plan View's controller and the pure planner behind it, on the first press of
 * the Plan chip. Nothing before that press can need them: plan mode holds no
 * state until it is entered, and the handlers that report a manual view or
 * projection change ask the controller only if one already exists. Keeping the
 * pair out of the eager index is what stops a camera mode nobody has used yet
 * from being paid for on every cold start.
 */
export const loadPlanViewController = () => import('./render/camera/planViewController');

/**
 * v0.5.4 — the contour serialisers (GeoJSON / DXF / SVG writers) and the
 * unified export-provenance builder. Only reached from export/report actions
 * (all already async), so they no longer ride the eager index bundle —
 * freeing the room the derived-complexity wiring needed while keeping the
 * startup shell flat. Routed through here for the usual reason: the live
 * source-transform must never see the import literals.
 */
export const loadContourDownload = () => import('./terrain/contour/contourDownload');
export const loadExportProvenance = () => import('./terrain/export/exportProvenance');

/**
 * v0.6.6 — the derived-layer path a terrain analysis takes once it has a
 * result: the contour layer service, the layer store, the scene overlay and
 * the receipt builder. Reached only after an analysis completes, so they stay
 * off the startup shell.
 *
 * These four shipped as inline `import()` calls in `terrainAnalysisRunner.ts`,
 * which the live source transform rewrites. The specifiers became string-array
 * lookups, their chunks were never emitted, and every deployed terrain analysis
 * ended with "Failed to fetch dynamically imported module" for
 * `model/DerivedLayer`. The preload failure reached the stale-chunk handler,
 * which reloaded the page, so the run looked like a crash back to the start
 * screen. Held here for the reason the module exists.
 */
/**
 * Load the coordinate-HUD mount on the FIRST probe hover, never in the startup
 * shell. The HUD is hidden until a point is under the cursor, so its builder,
 * the cursor readout and the CRS-frame banner it renders have no reason to weigh
 * on the boot frame — `app/coordinateHudLazy.ts` defers them behind this.
 */
export const loadCoordinateHudMount = () => import('./app/coordinateHudMount');
export const loadContourLayerService = () => import('./app/contourLayerService');
export const loadDerivedLayer = () => import('./model/DerivedLayer');
export const loadDerivedLayersList = () => import('./ui/DerivedLayersList');
/** The Contours in 3D card: built only once a terrain run has drawn a contour layer. */
export const loadContourLayerCard = () => import('./ui/contourLayerCard');
export const loadContourOverlay = () => import('./render/ContourOverlay');
export const loadDerivedLayerReceipt = () => import('./science/derivedLayerReceipt');

/**
 * The session ownership migrator, reached only when a restored session needs
 * its work re-attributed. Same hazard as the derived-layer loaders above: it
 * was an inline `import()` in `sessionIo.ts`, which the transform rewrites.
 */
export const loadSessionOwnership = () => import('./io/sessionOwnership');

/** Matching the layers of a saved view to the open ones, when their ids do not say. */
export const loadViewLayerMatch = () => import('./app/viewLayerMatch');

/**
 * The session processing-manifest verifier, reached only while restoring a
 * session that carries one. Same hazard as the loaders above.
 */
export const loadVerifySessionManifest = () => import('./science/verifySessionManifest');

/**
 * The docked Profile Workbench panel, mounted the first time a profile
 * measurement's Expand control is used. Nothing in the startup shell can reach
 * it: a profile has to exist before there is a section to inspect, and the
 * Measurements panel that carries the control is itself lazy.
 *
 * Held here for the reason the module exists — the panel is reached from
 * `MeasurePanel.ts`, which the live source transform rewrites, so an inline
 * `import()` there would have its specifier scrambled and its chunk never
 * emitted.
 */
export const loadProfileWorkbench = () => import('./ui/ProfileWorkbench');

/**
 * The workbench's runtime — the stage adapter, the launcher, and the section
 * composition that draws the returns.
 *
 * A separate seam from the panel because it is reached from
 * `measurePanelMount.ts`, which the startup shell statically imports. Pulling
 * it in eagerly would carry the colour pass, the fit and the section renderer
 * into the shell, and the axis module reaches `profileSummary`, which the
 * shell-isolation guard forbids there.
 */
export const loadProfileWorkbenchRuntime = () => import('./app/profileWorkbenchRuntime');

/** The ground comparison of a profile line, with its worker client. Reached only from its toggle. */
export const loadGroundComparison = () => import('./app/profileGroundCompare');

/** The read of a profile's corridor from its COPC file. Reached only from its button. */
export const loadProfileFileRead = () => import('./app/profileFileRead');

/** The line-of-sight tool of a profile, with its panel and worker client. Reached only from its toggle. */
export const loadProfileSightline = () => import('./app/profileSightline');

/**
 * The Range Frame Workbench — the launcher, the 2D raster, the acquisition-grid
 * diagnostics and the identity link, as one chunk.
 *
 * Reached only when a loaded layer is found to carry an acquisition grid, which
 * only PTX and organized PCD produce. A session that opens a LAS file never
 * loads a byte of it, and that is the whole reason this seam exists rather than
 * a static import in the Analyse panel.
 *
 * Held here for the reason the module exists: the panel that reaches it is
 * rewritten by the live source transform, so an inline `import()` there would
 * have its specifier scrambled and its chunk never emitted.
 */
export const loadRangeWorkbenchMount = () => import('./ui/rangeWorkbenchMount');

/** The feature-candidate review surface (building footprints, conductor fits). */
export const loadFeatureCandidatesMount = () => import('./ui/featureCandidatesMount');

/**
 * The stockpile estimator behind the lasso toast's ` · Stockpile: …` band.
 *
 * `Viewer.computeLassoVolume` used to produce that band itself, which put the
 * area-grid integrator, the presenter and the uncertainty model in the
 * eagerly-loaded Viewer chunk to serve a line that cannot appear until someone
 * draws a lasso. The Viewer now returns the ingredients and the toast loads
 * this when it has a band to show: 14 KiB off the Viewer chunk, fetched once,
 * on the first lasso of a session.
 */
export const loadStockpilePresenter = () => import('./render/measure/stockpilePresenter');

/** The findings-ledger panel + its session store, kept out of the index bundle. */
export const loadFindingsPanel = () => import('./ui/findingsPanel');
export const loadSessionFindings = () => import('./render/measure/sessionFindings');

/**
 * The 3D Tiles open — the tileset parser, the traversal, the hardened tileset
 * transport and the PNTS decoder, as one chunk behind the remote-URL router.
 *
 * A session that never types a `tileset.json` URL never fetches any of it, and
 * the startup shell has 4 KiB of headroom, so this is the seam that keeps a
 * whole second format's reader out of the eager index bundle.
 */
export const loadTilesetOpen = () => import('./app/openTilesetLayer');

/**
 * The out-of-core LAS executor. The bridge's decision half
 * (`src/app/openLocalHeavyLas.ts`) stays in the eager shell and is light; the
 * execution half pulls the whole out-of-core cluster — the storage preflight,
 * the tile store builder, the OPFS spill store, `OlvTileSource`, the tile
 * decoder and the indexer worker glue — which is +24 KiB the index bundle must
 * not carry for a session that opens a small LAS, a LAZ, or nothing. This split
 * is why the decision path can inspect the header and refuse without ever
 * loading any of that weight.
 */
export const loadHeavyLasExecutor = () => import('./app/heavyLasExecutor');

/**
 * The stand-in a local load shows while its chunks decode. It is wanted only
 * once a first chunk has arrived, so the layer, its ramp and its Viewer glue
 * stay out of the eager shell; the load buffers chunks until it lands.
 */
export const loadPreviewCloud = () => import('./app/previewCloud');

/**
 * The `?debug=1` telemetry block and the `?benchmark=1` result of a local
 * load: formatters a normal session never runs, kept out of the shell.
 */
export const loadLoadDiagnostics = () => import('./app/loadDiagnostics');

/**
 * The persistent TerrainCore tier on OPFS: the key, the payload codec and the
 * bounded store. Loaded beside the terrain-core cache on the first analysis.
 */
export const loadTerrainCoreStore = () => import('./terrain/contour/terrainCoreStore');

/**
 * The command-palette / shortcut-sheet action registry and its contributors.
 * Built on the first surface that needs it; the shell only ever needs the
 * ids it dispatches by name, none of which has to exist at boot.
 */
export const loadActionRegistry = () => import('./app/actionDefinitions');

/**
 * The Tools-tab launcher card. It is registry-driven and only ever seen once a
 * scan has opened the left rail, so it stays out of the startup shell.
 */
export const loadToolLauncher = () => import('./ui/toolLauncher');

/** The active-tool pill and its read of the controllers (only after the Viewer resolves). */
export const loadActiveToolStatus = () => import('./app/activeToolStatus');

/**
 * The desktop rail, the phone sheet and the Tools route (workspaceShell.ts).
 * Nothing shows the rail before the Viewer resolves, so its wiring rides this
 * chunk, fetched beside the Viewer rather than in the startup shell.
 */
export const loadWorkspaceShell = () => import('./app/workspace/workspaceShell');


/**
 * The Field Simulation Lab's Flow Pulse view and the routing core behind it.
 * Opened only from the command palette, so neither rides the startup shell.
 */
export const loadFlowPulseLab = () => import('./ui/fieldSimulation/flowPulseLab');

/**
 * The Flow Pulse Lab keeps its 3D accumulation overlay attached to the scene
 * after the Lab modal closes, so a user who left it on can still see it.
 * That overlay must be torn down the moment the terrain/CRS it was built
 * from goes stale (a different scan loads, the scan closes, the CRS
 * changes, or a classification edit invalidates the terrain core), the
 * same events that already clear the cached terrain core in
 * `terrainAnalysisRunner.ts`'s `abortAndClearCache()`. That module cannot
 * import the Lab (a lazy chunk) to reach it directly, and the Lab's chunk
 * should not be force-loaded just to tear down an overlay that, most of the
 * time, was never created. This is the eager, near-zero-cost seam between
 * the two: the Lab registers its own disposer here the one time its chunk
 * actually loads, and `invalidateFlowOverlay()` is a no-op call in every
 * session that never opened the Lab.
 */
let flowOverlayInvalidator: (() => void) | null = null;

/** Called by the Flow Pulse Lab chunk itself, once, when it first loads. */
export function registerFlowOverlayInvalidator(fn: (() => void) | null): void {
  flowOverlayInvalidator = fn;
}

/** Tear down the Lab's persisted overlay, if the chunk ever loaded one. */
export function invalidateFlowOverlay(): void {
  flowOverlayInvalidator?.();
}

/**
 * The Flow Pulse export package builder (ASCII Grid writers + ZIP store +
 * passport/manifest assembly). Only reached from an export action on the
 * Field Simulation Lab's Flow Pulse view, so it rides its own lazy chunk
 * rather than the Lab's own — a session that opens Flow Pulse but never
 * exports never downloads the raster/passport assembly code.
 */
export const loadFlowPulsePackage = () => import('./export/flowPulsePackage');

/**
 * The Flow Pulse watershed GIF: the GIF89a encoder and the frame renderer.
 * Reached only from the Lab's Export GIF button, so a session that never
 * exports a GIF never downloads either.
 */
export const loadWatershedGif = () => import('./export/watershedGif');

/**
 * The Field Simulation Lab's Terrain Access view and the routing core behind
 * it. Opened only from the command palette, so neither rides the startup shell.
 */
export const loadTerrainAccessLab = () => import('./ui/fieldSimulation/terrainAccessLab');

/**
 * The Terrain Access export package builder (ASCII Grid writer + ZIP store +
 * passport/manifest assembly). Only reached from an export action on the
 * Field Simulation Lab's Terrain Access view, mirroring `loadFlowPulsePackage`
 * above: a session that opens Terrain Access but never exports never
 * downloads the raster/passport assembly code.
 */
export const loadTerrainAccessPackage = () => import('./export/terrainAccessPackage');

/**
 * The Terrain Access Lab keeps its 3D traversability-map/route overlay
 * attached to the scene after the Lab modal closes, mirroring
 * `registerFlowOverlayInvalidator`/`invalidateFlowOverlay` above exactly —
 * same reasoning, same events (a different scan loading, a scan closing, a
 * CRS change, a classification edit), same near-zero-cost seam so
 * `terrainAnalysisRunner.ts` (eager) can tear down the Lab's (lazy)
 * persisted overlay without importing its chunk.
 */
let terrainAccessOverlayInvalidator: (() => void) | null = null;

/** Called by the Terrain Access Lab chunk itself, once, when it first loads. */
export function registerTerrainAccessOverlayInvalidator(fn: (() => void) | null): void {
  terrainAccessOverlayInvalidator = fn;
}

/** Tear down the Lab's persisted overlay, if the chunk ever loaded one. */
export function invalidateTerrainAccessOverlay(): void {
  terrainAccessOverlayInvalidator?.();
}

/**
 * The Observatory panel (Sources/Evidence/Shadow/Planning/Record, SPEC
 * docs/observatory/SPEC.md OB-UI-01) and its runner. Opened only from the
 * command palette, so it stays out of the startup shell (O9's exit evidence
 * names one lazy chunk).
 */
export const loadObservatoryPanel = () => import('./ui/observatory/observatoryPanel');

/**
 * The Observatory's own coordinator (`openObservatoryRun`/`observatoryRunner`).
 * Loaded dynamically from the action itself, exactly like `loadFlowPulseLab`
 * above — `analysisActions.ts` must never import this at module scope, or
 * the whole O1-O8 kernel it pulls in rides the action-registry chunk eagerly
 * instead of staying behind the command.
 */
export const loadObservatoryRun = () => import('./app/openObservatoryRun');

/** The Observatory's empty-space slice plane and station markers, drawn once a run commits. */
export const loadObservatoryOverlay = () => import('./render/ObservatoryOverlay');

/** Shows an attached photo or opens an attached PDF, on first use. */
export const loadAttachmentViewer = () => import('./ui/attachmentViewer');

/** The image layer's scene quad, reached only when a GeoTIFF is opened over a scan. */
export const loadImageLayerOverlay = () => import('./render/ImageLayerOverlay');

/** Image layers drawn in windows, reached only for an image over one texture or one opened from a web address. */
export const loadImageTiles = () => import('./app/imageTiles');

/** Asks for the web address of an image layer, reached only from its command. */
export const loadRemoteImageDialog = () => import('./ui/remoteImageDialog');

/** Reprojects an image layer onto the scan's CRS (pulls in proj4), reached only for an image in another CRS. */
export const loadImageReproject = () => import('./app/imageReproject');

/** The image layer's session service, built the first time a GeoTIFF is opened. */
export const loadImageLayerWiring = () => import('./app/imageLayerWiring');
export const loadReviewPackageWiring = () => import('./app/reviewPackageWiring');
/** Computes the terrain of a review package again, reached only from the panel's button. */
export const loadPackageReplay = () => import('./app/packageReplay');
/** The replay inputs of the area terrain on screen, read only while a review package is made. */
export const loadReplayInputsOffer = () => import('./app/replayInputsOffer');
export const loadGroundPointsWiring = () => import('./app/groundPointsWiring');
export const loadCheckpointWiring = () => import('./app/checkpointWiring');
/** Open reference terrain: the elevation raster reader, its dialog and the comparison, reached only from its command. */
export const loadReferenceTerrainWiring = () => import('./app/referenceTerrainWiring');
/** Analyse by boundary: the GeoJSON reader, its dialog and the zone figures, reached only from its command. */
export const loadBoundaryWiring = () => import('./app/boundaryWiring');
/** Repeat analysis: the recipe reader, its runner and dialog, reached from the Process Studio or the command. */
export const loadRepeatAnalysisWiring = () => import('./app/repeatAnalysisWiring');
/** The report series: its choices, dialog and pictures, reached only from its command. */
export const loadReportSeriesWiring = () => import('./app/reportSeriesWiring');
/** The PDF of a report series, when its first pages are made. */
export const loadReportSeriesPdf = () => import('./render/measure/mapSheetSeriesPdf');
/** The local tile index: its manifest reader, header checks and dialog, reached from a .vpc file or the command. */
export const loadTileIndexWiring = () => import('./app/tileIndexWiring');
/** The terrain inspection: its panel, scene cells and worker client. */
export const loadTerrainInspectionWiring = () => import('./app/terrainInspectionWiring');

let checkpointReviewInvalidator: (() => void) | null = null;

/** Called by the checkpoint review while one is open. */
export function registerCheckpointReviewInvalidator(fn: (() => void) | null): void {
  checkpointReviewInvalidator = fn;
}

/** Close the checkpoint review and remove its markers once its terrain is out of date; a no-op with none open. */
export function invalidateCheckpointReview(): void {
  checkpointReviewInvalidator?.();
}

/** Find surveys for this area: its form and search, loaded when that part of the public LiDAR picker is first opened. */
export const loadAreaSearch = () => import('./ui/areaSearch');
/** The closed areas of the open scan as longitude and latitude, for the survey search. */
export const loadDrawnSearchAreas = () => import('./app/drawnSearchAreas');
/** Asks for the flight path; it loads the module below when a command or a session needs it. */
export { createFlightPathRequests } from './app/flightPathRequests';
/** The flight path overlay and its dialog. */
export const loadFlightPathWiring = () => import('./app/flightPathWiring');

let flightPathReplacer: (() => void) | null = null;

/** Called by the flight path wiring, once, when it is first used. */
export function registerFlightPathReplacer(fn: (() => void) | null): void {
  flightPathReplacer = fn;
}

/** Place the flight path again after the scan or its frame changed; a no-op before any path was opened. */
export function replaceFlightPath(): void {
  flightPathReplacer?.();
}

let imageLayerReplacer: (() => void) | null = null;

/** Called by the image layer service, once, when it is built. */
export function registerImageLayerReplacer(fn: (() => void) | null): void {
  imageLayerReplacer = fn;
}

/** Place the image layer again after the scan or its frame changed; a no-op before any image was opened. */
export function replaceImageLayer(): void {
  imageLayerReplacer?.();
}

/** The Observatory export package builder, reached only from its Export action. */
export const loadObservatoryPackage = () => import('./export/observatoryPackage');

/**
 * The Observatory's own empty-space overlay must not outlive the scan it was
 * built from, exactly the seam `registerFlowOverlayInvalidator` above already
 * documents for the Flow Pulse Lab: `terrainAnalysisRunner.ts`'s
 * `abortAndClearCache()` cannot import a lazy panel chunk directly, and the
 * chunk should not be force-loaded just to tear down an overlay most
 * sessions never create. The runner (`src/app/observatoryRunner.ts`)
 * registers its own disposer here the one time it is constructed.
 */
let observatoryOverlayInvalidator: ((moved: boolean) => void) | null = null;

/** Called by the Observatory runner itself, once, on construction. */
export function registerObservatoryOverlayInvalidator(fn: ((moved: boolean) => void) | null): void {
  observatoryOverlayInvalidator = fn;
}

/** Tear down the Observatory's overlay and reset its runner, if either ever loaded. With `moved`, only when the layer it read was closed or is drawn from another place. */
export function invalidateObservatoryOverlay(moved = false): void {
  observatoryOverlayInvalidator?.(moved);
}

/**
 * The Withheld-aware terrain recovery gather: a strided re-decode at the
 * point budget (through the shared parse worker) of a static file the display
 * path voxel-downsampled at load, rasterised into a fresh `TerrainCore`. Only
 * reached from `terrainAnalysisRunner.ts`'s export/report path, and only
 * when the display gather could not already say "excluded" — most runs never
 * touch this, so it stays out of the eager shell rather than pulling the
 * full-resolution decode path (`decodeFull` / `loadFile`) into `index`.
 */
export const loadWithheldAwareTerrainGather = () => import('./terrain/ground/withheldAwareTerrainGather');

/** Load "Analyse this area" on its first use: the COPC area reader and its UI. */
export const loadAreaAnalysis = () => import('./app/areaAnalysis');
export const loadAreaReceiptCheck = () => import('./app/areaReceiptCheck');

/**
 * Load the "Copy diagnostics" report builder on the first use of that action.
 * Nothing in the startup shell needs it.
 */
export const loadCopyDiagnostics = () => import('./app/diagnostics/copyDiagnostics');

/** Load the opt-in offline copy controller (Help: Make available offline / Remove offline copy). */
export const loadOfflineCopy = () => import('./app/offlineCopy');

/**
 * Load the binder that shows WebGL context loss and restore on the status toast.
 * The reporter lives in the Viewer chunk, so this resolves once the Viewer exists.
 */
export const loadDeviceNotice = () => import('./render/deviceNotice');

/**
 * Load the measurement export orchestration (GeoJSON/CSV, integrity and
 * findings reports) on the first measurement export.
 */
export const loadMeasurementExportActions = () => import('./app/measurementExportActions');

/** Session recovery journal: started after boot, off the index chunk. */
export const loadRecovery = () => import('./app/recovery/recoveryController');
/** The live-session JSON writer shared by Save session and the recovery journal. */
export const loadSessionSnapshot = () => import('./app/sessionSnapshot');
/** The whole-file source check around a session save and restore. */
export const loadSessionSourceGate = () => import('./app/sessionSourceGate');
/** The modules that write a session, for Save session and the background load below. */
export const loadSessionSaveModules = async () => {
  const [session, provenance, snapshot] = await Promise.all([loadSession(), loadExportProvenance(), loadSessionSnapshot()]);
  return { ...session, ...provenance, ...snapshot };
};
/**
 * Load everything Save session imports, once a scan is open. A tab left open
 * while the site is updated can then still save: its chunks may be gone from
 * the server.
 */
export const preloadSessionSave = () => Promise.all([loadSessionSourceGate(), loadSessionSaveModules()]);
/** Held session work placed on a streamed scan, or read back from the recovery journal. */
export const loadHeldWorkRestore = () => import('./app/heldWorkRestore');
/**
 * The `?test=1` Playwright seam. Its `import()` lives in its own excluded
 * loader, so a build with `__OLV_TEST_SEAM__` false (the only caller compiled
 * out) emits no seam chunk.
 */
export { loadTestSeamMount } from './app/testSeam/testSeamLoader';
/**
 * The reference plane (overlay, controller, settings panel), loaded on the first
 * toggle or the first opening of its View section. The startup shell holds only
 * the toggle (`ui/referencePlaneSection.ts`).
 */
export const loadWorkplane = () => import('./app/workplaneMount');
/** The camera of a picture drawn from a stored view, loaded with the first one. */
export const loadPosedCapture = () => import('./render/export/posedCapture');
/** The Save view snapshot pipeline, loaded on the first snapshot. */
export const loadSnapshotAction = () => import('./app/snapshotAction');
/** Load the deep-link gate (validate + confirm the host) for a `?copc=` URL. */
export const loadRemoteDeepLink = () => import('./app/remoteDeepLink');

// The location bar and exit-convention rules (spec CE-1, sections 3 and 4).
// A stylesheet import emits no script, and this module is outside the live
// transform, so the rules join the startup stylesheet without changing the
// startup script: the palette and dialogs are styled before any of them opens.
import './ui/wayfinding.css';
export const loadExportDigests = () => import('./export/exportDigests');

/**
 * The Flow Pulse drainage sheet PDF (pdf-lib). Reached only from the Lab's
 * Drainage sheet button, so a session that never prints one never downloads it.
 */
export const loadFlowDrainageSheet = () => import('./export/flowDrainageSheetPdf');

/** The one-record reader behind the inspector's Extra Bytes section; loaded when a point of a file that declares such fields is picked. */
export const loadPointFieldRead = () => import('./io/pointFieldRead');

/** The abandoned-scan-store janitor; main.ts runs it once from the idle prewarm, off the boot path. */
export const loadStoreJanitor = () => import('./io/heavy/opfsStoreJanitor');

/** The gzip reader for a .las.gz; openScan.ts loads it only when a file starts with the gzip magic bytes. */
export const loadGunzipFile = () => import('./io/gunzipFile');

/** Unpacks a scan past the in-memory limit into browser storage; openScan.ts loads it only for an archive that needs it. */
export const loadScanStore = () => import('./io/scanStore');

/** The reader for a scan inside a .zip; openScan.ts loads it only for a .zip that starts with a ZIP signature. */
export const loadUnzipScan = () => import('./io/unzipScan');

/** The reader for a scan inside a tar archive; openScan.ts loads it only for a file whose head carries the ustar magic. */
export const loadUntarScan = () => import('./io/untarScan');
