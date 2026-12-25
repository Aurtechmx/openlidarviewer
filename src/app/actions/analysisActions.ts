/**
 * analysisActions.ts
 *
 * Terrain analysis, Contour Studio, the Flow Pulse lab and the Dataset
 * Story. The analysis entry and the story inputs are the whole surface.
 */
import { scanRequired, type Action } from '../../ui/actionRegistry';
import { openTerrainAnalysis, type TerrainAnalysisEntryDeps } from '../openTerrainAnalysis';
import { buildScanStory, type ScanStoryInputs } from '../../intelligence/scanStory';
import { renderDatasetStoryCard } from '../../ui/scanStoryViews';
import { openModal } from '../../ui/Modal';
import { loadFlowPulseLab, loadObservatoryRun, loadTerrainAccessLab } from '../../lazyChunks';
import { runWithRetry, type LazyLoadToast } from '../lazySurfaceLoad';
import type { ObservatoryEntryDeps } from '../openObservatoryRun';
import { resultReopenPending, takeResultReopen, type LabKind } from '../results/resultSignals';
import { LAB_NAME } from '../../process/labGuideCopy';

export interface AnalysisActionDeps {
  /** How to reach the Analyse panel and its run; see {@link openTerrainAnalysis}. */
  terrainAnalysisEntry: TerrainAnalysisEntryDeps;
  /** How to reach the Observatory panel and its run; see {@link openObservatoryRun}. */
  observatoryEntry: ObservatoryEntryDeps;
  buildCurrentStoryInputs: () => ScanStoryInputs;
  /** Where a lab's chunk-load failure is reported, with a Try again that re-runs the whole attempt. */
  showLassoToast: LazyLoadToast;
  hasScan?: () => boolean;
  /** Compare a checkpoint file with the current terrain. */
  checkpointCompare?: () => void;
  /** Inspect the current terrain result, and why it cannot be inspected (the reason the panel's button gives). */
  inspectTerrain?: () => void;
  inspectTerrainRefusal?: () => string | null;
  /** Compare an elevation raster with the current terrain. */
  referenceTerrain?: () => Promise<void>;
  /** Draw a flight path CSV over the active scan. */
  flightPath?: () => void;
  /** Ask for the web address of an image layer. */
  remoteImage?: () => void;
  /** Analyse the area of a GeoJSON boundary, read from the open COPC file. */
  boundaryAnalysis?: () => Promise<void>;
  repeatAnalysis?: () => Promise<void>;
  /** Why Repeat analysis cannot start on what is open, or null. Asked once a scan is open. */
  repeatAnalysisRefusal?: () => string | null;
}

type LabPanel = Awaited<ReturnType<TerrainAnalysisEntryDeps['showPanel']>>;

export function contributeAnalysisActions(deps: AnalysisActionDeps): Action[] {
  const actions: Action[] = [];
  const entry = deps.terrainAnalysisEntry;
  /**
   * One click to a lab result. With no terrain result yet (or when asked to
   * run it again) the lab's page shows progress while terrain runs, then the
   * lab opens on the new ground surface. A run that produces none leaves the
   * lab's own notice, which says so. A progress page closed while terrain ran
   * (the scan was closed) opens nothing: there is no scan to open the lab on.
   *
   * With an out-of-date result held, terrain runs on the Terrain page and the
   * lab's page is left as it is. A Results Focus waiting on the lab is answered
   * before the run, so the reader stays on the Terrain page while it runs. The
   * lab opens only on a new current result; a run refused or one that gathers
   * nothing leaves the reader on the Terrain page, whose status says why. A
   * scan closed while that run went on opens nothing and shows no panel.
   *
   * A Results Focus on a lab run while another scan is active runs nothing:
   * the run belongs to the scan the held result was made on, and a terrain run
   * here would replace that result. A note names the scan to make active.
   */
  const withGround = async (
    lab: LabKind,
    panel: LabPanel,
    force: boolean,
    preparing: (onClose: () => void) => { close(): void },
    open: (p: LabPanel) => void,
  ): Promise<void> => {
    if (panel.hasResult && !force) { open(panel); return; }
    if (panel.otherScan != null && resultReopenPending(lab)) {
      takeResultReopen(lab);
      const scan = panel.otherScan || 'another scan';
      deps.showLassoToast.show(`The ${LAB_NAME[lab]} run was not opened: it is from ${scan}. Make that scan active, then press Focus again.`);
      return;
    }
    if (panel.held && !panel.hasResult && entry.showPage) {
      // Answered here, so the Results fallback does not leave the Terrain page during the run.
      takeResultReopen(lab);
      entry.showAnalyseMode();
      entry.showPage('terrain');
      await entry.run();
      // A scan closed while terrain ran leaves the panel hidden: nothing to show.
      if (deps.hasScan && !deps.hasScan()) return;
      const next = await entry.showPanel();
      if (next.hasResult) open(next);
      return;
    }
    let closed = false;
    const wait = preparing(() => { closed = true; });
    try {
      await entry.run();
      if (closed) return;
      open(await entry.showPanel());
    } finally {
      wait.close();
    }
  };
  actions.push(
    {
      id: 'analyse.run',
      get unavailable() { return scanRequired(deps.hasScan); },
      title: 'Run terrain analysis',
      section: 'Analyse',
      hint: 'Classify ground, build the digital terrain model (DTM), validate it, and check contour readiness.',
      keywords: ['terrain', 'analysis', 'run', 'dtm', 'ground', 'surface', 'analyse', 'dem', 'elevation', 'terrain report'],
      run: () => {
        void openTerrainAnalysis(deps.terrainAnalysisEntry, true);
      },
    },
    {
      id: 'analyse.contours',
      get unavailable() { return scanRequired(deps.hasScan); },
      title: 'Create contours',
      section: 'Analyse',
      hint: 'Open Contour Studio. Terrain analysis runs first when the scan has not been analysed yet.',
      keywords: ['contour', 'contours', 'isoline', 'create', 'deliverable', 'lines', 'terrain', 'contour map sheet', 'map sheet', 'contour sheet', 'dxf', 'svg', 'geojson'],
      run: () => {
        void openTerrainAnalysis(deps.terrainAnalysisEntry, false);
      },
    },
    {
      id: 'analyse.flowPulse',
      title: 'Flow Pulse: drainage paths and catchments',
      section: 'Analyse',
      hint: 'See where water would run over the ground and what drains to a point, with an estimated peak flow. Model output, not observation. Exports a drainage sheet (PDF) and a ZIP package.',
      keywords: ['flow', 'drainage', 'd8', 'dtm', 'routing', 'accumulation', 'catchment', 'simulation', 'field', 'lab', 'pulse', 'drainage sheet', 'drainage pdf', 'drainage map', 'watershed', 'zip'],
      run: () => {
        // The lab opens as its Analyse page beside the scene, running
        // terrain first when the scan has no analysis yet.
        const go = (force: boolean): void => {
          const load = () => Promise.all([entry.showPanel(), loadFlowPulseLab()])
            .then(([panel, lab]) => withGround('flow-pulse', panel, force, (onClose) => lab.openFlowPulsePreparing(onClose), (p) => {
              lab.openFlowPulseLab(p.flowInput ?? null, { onRunTerrain: () => go(true) });
            }));
          runWithRetry(deps.showLassoToast, load, 'Flow Pulse Lab');
        };
        go(false);
      },
    },
    {
      id: 'analyse.terrainAccess',
      title: 'Terrain Access (Field Simulation Lab)',
      section: 'Analyse',
      hint: 'Screen a route over the analysed DTM against a declared mobility profile. Never a safety or passability guarantee. Exports a ZIP package.',
      keywords: ['terrain', 'access', 'route', 'mobility', 'traversability', 'astar', 'a*', 'simulation', 'lab', 'route package', 'route export', 'export package', 'zip'],
      run: () => {
        // The lab opens as its Analyse page beside the scene, running
        // terrain first when the scan has no analysis yet.
        const go = (force: boolean): void => {
          runWithRetry(deps.showLassoToast, () => Promise.all([entry.showPanel(), loadTerrainAccessLab()])
            .then(([panel, lab]) => withGround('terrain-access', panel, force, (onClose) => lab.openTerrainAccessPreparing(onClose), (p) => {
              lab.openTerrainAccessLab(p.terrainAccessInput ?? null, { onRunTerrain: () => go(true) });
            })), 'Terrain Access Lab');
        };
        go(false);
      },
    },
    {
      id: 'analyse.observatory',
      title: 'Observatory (observation evidence)',
      section: 'Analyse',
      hint: 'Shows the parts of the scene this scan observed, the parts in shadow and the parts no ray addressed.',
      keywords: ['observatory', 'observation', 'evidence', 'shadow', 'coverage', 'stations', 'occlusion'],
      run: () => {
        // Dynamically imported, like Flow Pulse above: the coordinator pulls
        // in the whole O1-O8 kernel (rays, ledger, states, shadow-frontier,
        // run record), which must stay out of the action-registry chunk.
        runWithRetry(deps.showLassoToast, () => loadObservatoryRun().then((mod) => mod.openObservatoryRun(deps.observatoryEntry, true)), 'Observatory');
      },
    },
    {
      id: 'analyse.inspectTerrain',
      title: 'Inspect terrain',
      section: 'Analyse',
      hint: 'See which cells of the terrain result need a check and why, group by group, and save one as a finding.',
      keywords: ['inspect', 'terrain', 'attention', 'check', 'groups', 'low support', 'interpolated', 'residual', 'step', 'finding'],
      get unavailable() { return deps.inspectTerrain ? scanRequired(deps.hasScan) ?? deps.inspectTerrainRefusal?.() ?? undefined : 'Not available in this build.'; },
      run: () => deps.inspectTerrain?.(),
    },
    {
      id: 'analyse.checkpoints',
      title: 'Compare with checkpoints',
      section: 'Analyse',
      hint: 'Read surveyed checkpoints from a CSV or LandXML file and compare them with the height of the terrain cell under each one.',
      keywords: ['checkpoint', 'checkpoints', 'survey', 'accuracy', 'rmse', 'ground truth', 'gcp', 'csv', 'landxml', 'survey points', 'vertical accuracy'],
      get unavailable() { return deps.checkpointCompare ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      run: () => deps.checkpointCompare?.(),
    },
    {
      id: 'open.referenceTerrain',
      title: 'Open reference terrain',
      section: 'Analyse',
      hint: 'Read the heights of a GeoTIFF or an Esri ASCII Grid and subtract them from the terrain, on cells that coincide.',
      keywords: ['reference terrain', 'reference dem', 'compare dem', 'dem', 'dtm', 'dsm', 'elevation raster', 'geotiff', 'tif', 'asc', 'ascii grid', 'esri', 'difference', 'subtract'],
      get unavailable() { return deps.referenceTerrain ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      run: () => {
        const { referenceTerrain } = deps;
        if (referenceTerrain) runWithRetry(deps.showLassoToast, referenceTerrain, 'Open reference terrain');
      },
    },
    {
      id: 'analyse.boundary',
      title: 'Analyse by boundary',
      section: 'Analyse',
      hint: 'Choose a GeoJSON polygon, see where it falls on the open COPC scan, then read the points inside it and summarise the terrain cells.',
      keywords: ['analyze by boundary', 'boundary', 'geojson', 'polygon', 'zone', 'zonal statistics', 'area of interest', 'aoi', 'import boundary', 'cells'],
      get unavailable() { return deps.boundaryAnalysis ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      run: () => {
        const { boundaryAnalysis } = deps;
        if (boundaryAnalysis) runWithRetry(deps.showLassoToast, boundaryAnalysis, 'Analyse by boundary');
      },
    },
    {
      id: 'process.repeatArea',
      title: 'Repeat analysis',
      section: 'Analyse',
      hint: 'Choose a recipe and an area receipt, then run the same terrain again on the open COPC scan and compare it with the receipt.',
      keywords: ['repeat analysis', 'repeatable', 'reproduce', 'recipe', 'olvrecipe', 'receipt', 'rerun', 'verify', 'process studio'],
      get unavailable() { return deps.repeatAnalysis ? scanRequired(deps.hasScan) ?? deps.repeatAnalysisRefusal?.() ?? undefined : 'Not available in this build.'; },
      run: () => {
        const { repeatAnalysis } = deps;
        if (repeatAnalysis) runWithRetry(deps.showLassoToast, repeatAnalysis, 'Repeat analysis');
      },
    },
    {
      id: 'view.flight-path',
      title: 'Show flight path',
      section: 'View',
      hint: 'Draw a flight path from a CSV file over the scan, in file order. It enters no measurement or terrain run.',
      keywords: ['flight path', 'trajectory', 'flight line', 'drone path', 'track', 'gps track', 'csv', 'overlay'],
      get unavailable() { return deps.flightPath ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      run: () => deps.flightPath?.(),
    },
    {
      id: 'view.remote-image',
      title: 'Open remote image layer',
      section: 'View',
      hint: 'Draw a GeoTIFF from a web address under the scan. The image must be in the scan’s coordinate system.',
      keywords: ['remote image', 'cog', 'cloud optimized geotiff', 'geotiff', 'orthophoto', 'imagery', 'url', 'web address', 'raster', 'basemap'],
      get unavailable() { return deps.remoteImage ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      run: () => deps.remoteImage?.(),
    },
    {
      id: 'story.dataset',
      get unavailable() { return scanRequired(deps.hasScan); },
      title: 'Dataset Story',
      section: 'Analyse',
      hint: 'Describes this scan, its quality, the work it suits best and the next step.',
      keywords: ['story', 'fitness', 'summary', 'overview', 'what is this', 'good for'],
      run: () => {
        openModal({ title: 'Dataset Story', body: renderDatasetStoryCard(buildScanStory(deps.buildCurrentStoryInputs())) });
      },
    },
  );
  return actions;
}
