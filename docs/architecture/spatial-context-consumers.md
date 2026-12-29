# SpatialContext: consumer inventory and routing status

`src/geo/SpatialContext.ts` is one explicit description of the frame a dataset's
coordinates live in. It holds the horizontal CRS and linear unit, the vertical
unit and datum reference, the up axis and the project-frame placement, and it
exposes the single fail-closed gate `metricClaimsPermitted`. It is a façade over pieces that already exist
(`isLinearUnitKnown`, the `CrsValidation` ladder, `verticalReferenceFromDatum`,
`ProjectSpatialFrame`), not a new source of truth.

`src/geo/frameCompatibility.ts` is its two-dataset companion. It answers the two
questions a comparison needs SEPARATELY: may these frames be compared in plan,
and may their heights be compared. A single "compatible" boolean cannot state
either case.

This file is the inventory of every consumer that reads a unit, datum, axis or
frame fact, and whether it now routes through the context. It is machine
checked: `scripts/lint-spatial-context.mjs` fails the release gate when a row
here disagrees with the imports in the tree, when a routed consumer goes back to
a hand-rolled predicate, or when prose anywhere claims a consumer count the
table does not support.

## Where the context is built

Once, at a boundary, then passed down.

- `CrsService.context()` (`src/geo/CrsService.ts`) is the active scan's
  context. It is memoised on the resolved CRS and invalidated inside
  `_setCurrent`, so two consumers reading it in one frame get the same object
  and a stale one cannot outlive the override that replaced it. It is never
  `null`: with no scan open it is the explicit unknown frame, whose
  `metricClaimsPermitted` is `false`, so an early read fails closed rather than
  dereferencing null.
- `CrsService.contextOf(resolved)` builds the context of a CRS resolved for
  another scan. A large LAS or LAZ streamed beside loaded scans is read through
  it: `streamCrsReads` (`src/app/exportCrsResolver.ts`) keeps that context until
  the service notifies.
- `spatialContextFrom(cloud.metadata?.crs)` is used where several scans are
  in play at once and there is no single "active" CRS: the epoch comparison
  builds one context per epoch, the streaming grade builds one for the streaming
  source, the LAS and report exporters build one for the cloud being written, and
  the lasso volume builds one for the scan it reads when the live coordinate
  system describes another scan.

A leaf that calls `spatialContextFrom` while its caller already holds a context
duplicates that context.

## How to read the table

- Status: `migrated` means the file imports the context and reads its
  fields. `carrier` means it reads a fact the context computed, carried to it on
  an export model, and derives nothing itself. `pending` means it still derives
  its own answer.
- Routes through: the file(s) the gate checks. Every `migrated` path must
  import `geo/SpatialContext` or `geo/frameCompatibility`; every `migrated` and
  `carrier` path must be free of the deprecated predicates listed below.
- Reads: the context fields it now uses.

## Inventory (25 consumers)

| # | Consumer | Status | Routes through | Reads |
|---|----------|--------|----------------|-------|
| 1 | Point inspection | migrated | `src/render/pointInfo.ts`, `src/geo/cursorReadout.ts`, `src/app/coordinateHudMount.ts` | `linearUnit`, `linearUnitKnown`, `linearUnitToMetres`, `kind`, `epsg`, `crsName`, `isGeographic`, `upAxis`, `verticalReference`, `verticalUnitToMetres` |
| 2 | Scan report | migrated | `src/analysis/modules/scanReport.ts`, `src/analysis/ModuleApi.ts`, `src/app/storageHistoryReport.ts`, `src/io/storedPositionStepText.ts` (also the Project card) | `linearUnitKnown`, `linearUnitToMetres`, `verticalUnitToMetres`, `verticalScaleState`, `isGeographic` |
| 3 | Space / object report | migrated | `src/main.ts`, `src/app/scanRouteCoordinator.ts`, `src/app/scanSummaryFacts.ts` (project size) | `mercatorGridOfContext`, `linearUnitToMetres`, `linearUnitKnown`, `groundMetresPermitted`, `verticalMetresPerUnit`, `verticalScaleState`, `upAxis` |
| 4 | Stockpile and cut/fill volume | migrated | `src/main.ts` | `linearUnitToMetres`, `linearUnitKnown`, `verticalMetresPerUnit` |
| 5 | Density and fitness grades | migrated | `src/render/streaming/runFullCloudGradeAction.ts`, `src/app/streamingUiCoordinator.ts` | `linearUnitKnown`, `linearUnitToMetres`, `verticalMetresPerUnit` |
| 6 | Terrain analysis and ground comparison | migrated | `src/app/terrainAnalysisRunner.ts`, `src/app/areaAnalysis.ts` and `src/app/boundaryWiring.ts` (an area read from the file, Analyse by boundary), `src/app/referenceTerrainWiring.ts`, `src/terrain/change/referenceComparison.ts`, `src/terrain/change/referenceDifferenceExport.ts` and `src/io/referenceGrid.ts` (Open reference terrain), `src/app/profileGroundCompare.ts`, `src/app/profileFileRead.ts` (Read from the file), `src/app/profileSightline.ts`, `src/app/profileWorkbenchSection.ts`, `src/terrain/export/verticalNameWithGeoid.ts` (the vertical name in DEM and contour packages) | `isGeographic`, `metricValidity`, `linearUnitToMetres`, `epsg`, `verticalEpsg`, `verticalDatum`, `verticalGeoid`, `crsName`, `kind`, `verticalAxisDown`, `verticalMetresPerUnit`, `metricClaimsPermitted`, `verticalScaleKnown` |
| 7 | Epoch comparison | migrated | `src/app/epochFramePrep.ts`, `src/app/compareExport.ts`, `src/geo/frameCompatibility.ts`, `src/main.ts`, `src/terrain/change/epochComparison.ts`, `src/terrain/change/alignEpochs.ts`, `src/terrain/change/compareDtms.ts` | `isGeographic`, `linearUnitKnown`, `linearUnitToMetres`, `verticalDatum`, `verticalEpsg`, `verticalEpsgFromName`, `verticalGeoid`, `verticalReferenceConflict`, `verticalUnitToMetres`, `verticalScaleKnown` |
| 8 | Contours | carrier | `src/terrain/contour/geojsonContours.ts` | `verticalReference`, carried on `ContourFeatureModel` |
| 9 | PDF reports | migrated | `src/app/reportExport.ts`, `src/app/reportSeriesWiring.ts` and `src/app/heightUnit.ts` (Report series) | `linearUnitKnown`, `linearUnit`, `linearUnitToMetres`, `verticalUnitToMetres`, `verticalMetresPerUnit`, `verticalDatum`, `isGeographic` |
| 10 | LAS and point-list export | migrated | `src/convert/convertCloud.ts`, `src/convert/lasOutputUnits.ts`, `src/convert/writeAscii.ts`, `src/convert/lasVerticalIdentity.ts`, `src/io/sourceCoordinateStep.ts` (the source step line) | `linearUnit`, `linearUnitKnown`, `linearUnitToMetres`, `horizontalMetricRefused`, `metricValidity`, `verticalLinearUnit`, `verticalEpsg`, `kind`, `isGeographic`, `verticalScaleState`, `verticalMetresPerUnit` |
| 11 | GeoJSON / KML / DXF export | migrated | `src/main.ts`, `src/app/kmlActions.ts`, `src/app/measurementExportActions.ts`, `src/app/measurementExportFrame.ts`, `src/export/scanFootprint.ts`, `src/ui/featureCandidatesMount.ts`, `src/app/layerUpFrames.ts`, `src/geo/frame/layerUpFrame.ts` | `isGeographic`, `verticalDatum`, `verticalMetresPerUnit`, `upAxis` (from the per-layer up frame: format, then the layer's own CRS), `kind`, `epsg`, `crsName` |
| 12 | Measurement labels | migrated | `src/app/measureLayerUnits.ts`, `src/app/measurementExportFrame.ts` (profile section axes), `src/main.ts` | `linearUnitToMetres`, `linearUnitKnown`, `isGeographic`, `verticalMetresPerUnit` |
| 13 | Elevation colorbars | migrated | `src/main.ts`, `src/app/terrainAnalysisRunner.ts` | `verticalMetresPerUnit`, `kind` |
| 14 | Classification | migrated | `src/render/class/classifierCues.ts` | `linearUnitToMetres`, `verticalMetresPerUnit`, `mercatorGridOfContext` |
| 15 | Streaming scan report | migrated | `src/analysis/streamingExtentRows.ts`, `src/app/streamingScanReport.ts`, `src/app/streamingReportSeam.ts`, `src/ui/StreamingPanel.ts` (Extent row) | `linearUnitKnown`, `linearUnitToMetres`, `verticalMetresPerUnit`, `isGeographic` |
| 16 | Tool preflight | migrated | `src/process/toolPreflight.ts` | `metricClaimsPermitted`, `verticalReferenceKnown`, `crsName` |
| 17 | Cross-CRS project placement | migrated | `src/geo/projectPlacement.ts` | vertical verdict delegated to `src/geo/frameCompatibility.ts` |
| 18 | State strip providers | migrated | `src/process/stateProviders.ts`, `src/app/stateStrip/stripReads.ts`, `src/app/stateStrip/stateStripMount.ts` | `crsName`, `epsg`, `linearUnit`, `linearUnitKnown`, `metricSeverity`, `verticalReference`, `verticalReferenceKnown`, `verticalDatum`, `verticalEpsg` |
| 19 | Reference plane | migrated | `src/render/workplane/workplaneReadout.ts`, `src/app/workplaneController.ts` | `isGeographic`, `metricClaimsPermitted`, `linearUnit`, `verticalMetresPerUnit` |
| 20 | Draw precision check | migrated | `src/app/precisionCheck.ts` | `groundMetresPermitted`, `linearUnitToMetres`, `verticalUnitToMetres`, `verticalScaleState`, `epsg`, `upAxis` |
| 21 | Sun shading of height colours | migrated | `src/app/sunShading.ts` | `verticalMetresPerUnit`, `linearUnitToMetres` (the height to horizontal ratio only; display, no figure is stated) |
| 22 | Capture type and Dataset Intelligence density | migrated | `src/app/inspectorCardRefreshers.ts` | `groundMetresPermitted`, `horizontalGroundRefusal`, `linearUnitToMetres`, `verticalUnitToMetres` |
| 23 | Observatory metres per unit | migrated | `src/app/observatoryLiveDeps.ts` | `groundMetresPermitted`, `mercatorGridOfContext`, `kind`, `linearUnitToMetres` |
| 24 | Tile index header check | migrated | `src/io/vpcTiles.ts` | `epsg`, `crsName`, `crsDefinition`, `isGeographic`, `linearUnitToMetres`; frame agreement delegated to `src/geo/frameCompatibility.ts` |
| 25 | Survey points from LandXML | migrated | `src/validation/landXmlFrame.ts` | `verticalDatum`; the vertical references of the file and the scan are compared by `src/geo/frameCompatibility.ts` |

## Deprecated predicates

These are the hand-rolled forms the context replaced. The gate rejects them
inside any `migrated` or `carrier` file:

| Banned form | Read instead |
|---|---|
| `isLinearUnitKnown(crs)` | `ctx.linearUnitKnown`, or `ctx.metricClaimsPermitted` for the full gate |
| `verticalReferenceFromDatum(…)` | `ctx.verticalReference` / `ctx.verticalReferenceKnown` |
| `validateCrsForMeasurement(…)` | `ctx.metricValidity` / `ctx.metricSeverity` |
| `crs.kind === 'geographic'` | `ctx.isGeographic` |
| `verticalUnitToMetres ?? linearUnitToMetres` | `verticalMetresPerUnit(ctx, policy)` with the policy named |
| A local WGS 84 3D allow-list spelled out by code | the carried `verticalReference === 'ellipsoidal'` |

`src/geo/CoordinateTypes.ts`, `src/geo/CrsValidation.ts`, `src/geo/height.ts`
and `src/geo/CrsService.ts` are the definitions themselves rather than
consumers. The façade is built on top of them, so they are not checked.

## The vertical-fallback policies

A missing vertical unit has three defensible answers. `verticalMetresPerUnit(ctx, policy)`
names them:

- `'none'`: no fallback. Correct wherever the output states a metre value for a
  height (RFC 7946 ordinates, KML `absolute`): a horizontal unit is not evidence
  about Z.
- `'horizontal-when-known'`: fall back only when the horizontal factor is
  itself a real declared unit. Correct for a label that names the unit.
- `'horizontal'`: the GeoTIFF convention as written. Correct only where a
  factor keeps a GEOMETRY self-consistent (grid spacing, cell floors) rather
  than making a claim.

A declared but degenerate vertical factor (zero, negative, non-finite) fails
closed under every policy: the source is corrupt, and borrowing the horizontal
factor would answer a question the file already answered wrongly.

## Seams inside routed consumers that still derive

Every row above is routed. Two seams inside those consumers still hold their
own derivation:

- `src/main.ts`'s contour-export `linearUnit` still reads
  `crsService.current()?.linearUnit`, because "no scan open yet" and "a scan
  whose CRS is unknown" are two different answers there and the context
  collapses both to the unknown frame. Routing it would flip the
  DXF `$INSUNITS` default for an export taken before the CRS resolves.
- `src/render/measure/volume.ts` and `stockpileVolume.ts` are pure geometry
  over source-local coordinates and hold no CRS at all. Their unit gate lives at
  the call site, which is routed (row 4). They are correct un-migrated, and
  handing them a context would be ceremony.

## Fail-closed behaviour

- An unknown linear unit still yields source-unit extents with no metre claim.
  The context reports the inert placeholder factor 1 in `linearUnitToMetres`,
  and `linearUnitKnown` is what every consumer gates on, so the placeholder is
  never multiplied into a metre figure.
- A missing vertical unit still produces no metre height. `verticalScaleKnown`
  is `false` and `verticalMetresPerUnit(ctx, 'none')` returns `undefined`, which
  the KML writer and the RFC 7946 writer both treat as "withhold".
- Geographic degrees still never enter a linear metric. `isGeographic` fails the
  ladder, so `metricClaimsPermitted` is `false`, and the epoch comparison
  refuses volumes on a degree grid rather than printing degree² figures as m³.
- A frame that was never declared still reads as unverified, not as a match.
  `declaredFrameLabel` returns `null` rather than the display placeholder, so two
  undeclared scans cannot compare equal and claim a shared frame.
