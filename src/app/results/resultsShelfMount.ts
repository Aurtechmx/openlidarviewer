/**
 * resultsShelfMount.ts
 *
 * Builds the results index over the live owners and mounts the shelf on it.
 * Part of the lazy workspace shell chunk; `main.ts` passes the owners and
 * nothing else.
 *
 * Refresh signals, no polling: the Analyse panel's result signal, the terrain
 * runner's derived-layer signal, the Export panel's findings signal and the
 * shared registry in `resultSignals.ts` (Observatory runner, lab runs) push
 * into the index. Measurements reach it through the shell's `sync()`, which
 * the host already calls on every measurement change and mode change.
 */

import type { WorkspaceRoute } from '../workspace/workspaceRouter';
import type { TerrainExportsLane, TerrainLaneKind } from '../../ui/ExportPanel';
import {
  cachedDtmAim,
  contourSource,
  createResultsIndex,
  findingsSource,
  measurementSource,
  openScanIds,
  signalSources,
  terrainSource,
  type ContourReader,
  type FindingsReader,
  type MeasurementReader,
  type ResultEntry,
  type ResultExportProduct,
  type ResultsIndex,
  type TerrainReader,
} from './resultsIndex';
import { createResultsShelf, type ResultsShelf } from './resultsShelf';
import { ownerIdsOf, streamLayersOf, type OwnedItem } from '../measurementOwnership';
import { onOpenExportRequest } from './openExportRequest';
import {
  labRun,
  labSurfaceStanding,
  observatoryRunnerView,
  observatorySceneTransform,
  onResultReopenTaken,
  requestResultReopen,
  resultReopenPending,
  subscribeResultSignals,
  takeResultReopen,
  type ModalResultKind,
} from './resultSignals';

/** The palette actions that open each lab result on its page. */
const LAB_PAGE_ACTION: Readonly<Record<ModalResultKind, string>> = {
  'flow-pulse': 'analyse.flowPulse',
  'terrain-access': 'analyse.terrainAccess',
  observatory: 'analyse.observatory',
};

/** What an Export request from outside the shelf names, in the shelf's "no export here yet" line. */
const EXPORT_REQUEST_NAMES: Readonly<Record<ResultExportProduct, string>> = {
  measurements: 'Measurements',
  findings: 'Saved findings',
  'terrain-dem': 'The DEM package',
  contours: 'Contours',
};

/** How long a lab has to take its reopen request before the shelf shows its route. */
export const LAB_OPEN_FALLBACK_MS = 8_000;

type Pose = { position: [number, number, number]; target: [number, number, number] };

/** The Analyse panel's read side plus its own export hand-off. */
type TerrainOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface ShelfTerrainPanel extends TerrainReader {
  exportProductStatus(kind: TerrainLaneKind): { readonly ready: boolean; readonly reason: string; readonly note?: string };
  exportProduct(
    kind: TerrainLaneKind,
    srcBtn?: HTMLButtonElement,
  ): TerrainOutcome | Promise<TerrainOutcome>;
}

/** The Export panel's read side plus its product selection. */
import type { FullFileLayerFacts } from '../fullFileActions';

export interface ShelfExportPanel extends FindingsReader {
  readonly element: HTMLElement;
  select(product: ResultExportProduct): boolean;
  setTerrainExports(t: TerrainExportsLane | null): void;
  fullFileFacts?(id: string): FullFileLayerFacts | null;
  preselectFullResolution?(id: string, refusal?: string): void;
  reloadLayer?(id: string, budget: number): Promise<void>;
  notify?(message: string): void;
}

/** What the host hands the shell for the shelf: the owners, by reference. */
export interface ResultsShelfSources {
  readonly viewer: {
    readonly measure: MeasurementReader;
    clouds(): string[];
    isCloudVisible?(id: string): boolean;
    getCloud(id: string): { readonly name: string; readonly acquisitionStations?: { readonly stations: readonly unknown[] } } | undefined;
    getCameraPose(): Pose;
    applyCameraPose(pose: Pose): void;
    /** The mounted streaming source: its name for the state strip, its id for its contour row. */
    readonly streamingCloud?: { readonly id?: string; readonly name: string } | null;
    /** The pointer tool modes, read by the Tools home for its on marker and Continue row. */
    readonly measureMode?: boolean;
    readonly inspectMode?: boolean;
    readonly annotateMode?: boolean;
    readonly probeMode?: boolean;
    /** The annotation store, read by the Session log. */
    readonly annotate?: { getSummaries(): readonly { readonly id: string; readonly title: string }[] };
  };
  /** Viewer id to stable layer id, for measurement owners. */
  readonly identity: { stableIdFor(viewerId: string): string | null | undefined };
  /** The active layer, read only; the shelf never sets it. */
  readonly scans: {
    activeExportTargetId(): string | null;
    /** The active viewer layer id. */
    readonly activeId?: string | null;
    onActiveChange(fn: () => void): () => void;
    activeCloud?(): { readonly name: string } | null;
  };
  /** The terrain runner: its contour layers and their change signal. */
  readonly terrainRunner: ContourReader;
  /** Run `set`, which moves the camera, on the scans `ids` name (`LayerService.placeCamera`). */
  placeCamera?(set: () => void, ids: readonly string[]): void;
}

export interface MountedResultsShelf extends ResultsShelf {
  readonly index: ResultsIndex;
  refresh(): void;
}

/**
 * A pose that looks at `anchor`. With `fit`, the camera backs off along its
 * current direction until a sphere of that radius fills about the view;
 * without, it keeps the current viewing distance.
 */
export function poseAt(current: Pose, anchor: readonly [number, number, number], fit: number | null = null): Pose {
  let off = [0, 1, 2].map((i) => current.position[i]! - current.target[i]!);
  if (fit != null && fit > 0) {
    const len = Math.hypot(off[0]!, off[1]!, off[2]!) || 1;
    const want = fit * 2.4;
    off = off.map((v) => (v / len) * want);
  }
  return {
    target: [anchor[0], anchor[1], anchor[2]],
    position: [anchor[0] + off[0]!, anchor[1] + off[1]!, anchor[2] + off[2]!],
  };
}

export function mountResultsShelf(
  host: ResultsShelfSources,
  analysePanel: () => ShelfTerrainPanel | null,
  exportPanel: ShelfExportPanel | null,
  navigate: (route: WorkspaceRoute) => void,
  runAction?: (id: string) => void,
  openWorkbench?: (measurementId: string) => boolean,
  exportProfile?: (measurementId: string) => Promise<void>,
  notify?: (message: string) => void,
): MountedResultsShelf {
  const src = {
    viewer: host.viewer,
    measure: () => host.viewer.measure,
    terrain: analysePanel,
    activeLayerId: () => host.scans.activeExportTargetId(),
  };
  const terrainAim = (): ReturnType<typeof cachedDtmAim> => {
    const ref = src.terrain()?.resultRef();
    return ref ? cachedDtmAim(ref.result.dtm, ref.sceneUpAxis) : null;
  };
  const index = createResultsIndex([
    measurementSource(
      src.measure,
      (stable) => src.viewer.clouds().find((id) => host.identity.stableIdFor(id) === stable)
        ?? streamLayersOf(src.viewer.streamingCloud).find((l) => l.stableId === stable)?.viewerId ?? null,
      src.activeLayerId,
    ),
    terrainSource(src.terrain),
    // The streamed scan is not in the loaded-scan list, and its contour layer is keyed by its id.
    contourSource(() => host.terrainRunner, () => openScanIds(src.viewer), src.terrain),
    signalSources({ observatory: observatoryRunnerView, observatoryToScene: observatorySceneTransform, lab: labRun, standing: labSurfaceStanding, subscribe: subscribeResultSignals }, src.activeLayerId, terrainAim),
    findingsSource(() => exportPanel),
  ]);

  // The Export mode's terrain lane runs the Analyse panel's own exports.
  const terrainExports: TerrainExportsLane = {
    ready: () => !!src.terrain()?.resultRef(),
    status: (kind: TerrainLaneKind) =>
      src.terrain()?.exportProductStatus(kind) ?? { ready: false, reason: 'Run a terrain analysis first.' },
    run: (kind: TerrainLaneKind, btn?: HTMLButtonElement) =>
      src.terrain()?.exportProduct(kind, btn) ?? { ok: false, reason: 'Run a terrain analysis first.' },
  };
  exportPanel?.setTerrainExports(terrainExports);
  let hadTerrain = terrainExports.ready();
  let lastRun: unknown = src.terrain()?.resultRef()?.result ?? null;

  const fallbacks = new Map<ModalResultKind, ReturnType<typeof setTimeout>>();
  const clearFallback = (kind: ModalResultKind): void => {
    const t = fallbacks.get(kind);
    if (t !== undefined) { clearTimeout(t); fallbacks.delete(kind); }
  };
  const offTaken = onResultReopenTaken(clearFallback);
  /** Open the Export mode with `product` marked; false when it is not offered there now. */
  const exportTo = (product: ResultExportProduct | undefined): boolean => {
    navigate({ mode: 'output', page: null });
    return !!product && !!exportPanel?.select(product);
  };
  // Contour Studio's blocked card asks for the DEM package here, through the
  // shelf's own path, and hears when Export has no such product yet.
  const offOpenExport = onOpenExportRequest((product) => {
    if (!exportTo(product)) notify?.(`Export opened. ${EXPORT_REQUEST_NAMES[product]}: no export here yet.`);
  });
  /** The scans an entry is on: those its measurement names, else its recorded source. */
  const scanIdsOf = (e: ResultEntry): readonly string[] => {
    const m = e.type === 'measurement' ? src.measure().getMeasurements().find((x) => `measurement:${x.id}` === e.id) : undefined;
    if (m) return ownerIdsOf(m as OwnedItem);
    const id = e.sourceInferred ? null : e.sourceIdentity;
    if (id === null) return [];
    return [host.identity.stableIdFor(id) ?? streamLayersOf(src.viewer.streamingCloud).find((l) => l.viewerId === id)?.stableId ?? id];
  };
  const shelf = createResultsShelf({
    index,
    navigate,
    aim: (anchor, fit) => src.viewer.applyCameraPose(poseAt(src.viewer.getCameraPose(), anchor, fit)),
    ...(host.placeCamera ? { placeOn: (e, aim) => host.placeCamera!(aim, scanIdsOf(e)) } : {}),
    exportTo,
    activeLayerId: src.activeLayerId,
    // Labs and the Observatory are Analyse pages: Focus opens the page on the
    // run it holds, with nothing recomputed. When the lab never takes the
    // request (its chunk failed to load), the shelf shows the page's route.
    openLabPage: runAction
      ? (e) => {
        if (!(e.type in LAB_PAGE_ACTION)) return false;
        const kind = e.type as ModalResultKind;
        requestResultReopen(kind);
        try {
          runAction(LAB_PAGE_ACTION[kind]);
        } catch {
          takeResultReopen(kind);
          return false;
        }
        // The fallback only reads the request: a chunk that loads later still
        // takes it and shows the kept run instead of computing a new one.
        clearFallback(kind);
        if (!resultReopenPending(kind)) return true;
        fallbacks.set(kind, setTimeout(() => {
          fallbacks.delete(kind);
          if (resultReopenPending(kind)) navigate(e.route);
        }, LAB_OPEN_FALLBACK_MS));
        return true;
      }
      : undefined,
    layerName: (id) => src.viewer.getCloud(id)?.name ?? null,
    scanNames: () => {
      const names = src.viewer.clouds().map((id) => src.viewer.getCloud(id)?.name ?? '');
      const stream = src.viewer.streamingCloud?.name;
      return stream ? [...names, stream] : names;
    },
    layerHidden: (id) => src.viewer.clouds().includes(id) && src.viewer.isCloudVisible?.(id) === false,
    ...(notify ? { notify } : {}),
    ...(openWorkbench ? { openWorkbench } : {}),
    ...(exportProfile ? { exportProfile: (id: string) => {
      const summary = src.viewer.measure.getSummaries?.().find((s) => s.id === id);
      if (summary && (summary.profileChart?.length ?? 0) < 2) {
        return Promise.reject(Object.assign(new Error('Not exported: it has no chart. Its row on the Measure page says why.'), { name: 'ProfileExportRefusal' }));
      }
      return exportProfile(id);
    } } : {}),
  });
  const offIndex = index.subscribe(() => {
    const has = terrainExports.ready();
    // A new run re-renders the lane too, so the health row reads that run.
    const run = src.terrain()?.resultRef()?.result ?? null;
    if (has !== hadTerrain || run !== lastRun) {
      hadTerrain = has; lastRun = run;
      exportPanel?.setTerrainExports(terrainExports);
    }
  });
  const refresh = (): void => { index.refresh(); shelf.sync(); };
  // The other-layer notes depend on the active layer, not on the results. So
  // does the terrain lane: a product refused for another scan's analysis comes
  // back when that scan is active again.
  const offActive = host.scans.onActiveChange(() => {
    shelf.sync();
    exportPanel?.setTerrainExports(terrainExports);
  });
  refresh();
  const toggle = shelf.element.querySelector('.olv-results-toggle');
  toggle?.addEventListener('click', refresh, { capture: true });
  return {
    ...shelf,
    index,
    refresh,
    dispose: () => {
      offIndex(); offActive(); offTaken(); offOpenExport();
      for (const t of fallbacks.values()) clearTimeout(t);
      fallbacks.clear();
      toggle?.removeEventListener('click', refresh, { capture: true });
      index.dispose(); exportPanel?.setTerrainExports(null); shelf.dispose();
    },
  };
}
