/**
 * openObservatoryRun.ts — one entry into the Observatory panel (ASK O9-1,
 * option 3): a thin coordinator beside `observatoryRunner.ts`'s own state
 * machine, mirroring `openTerrainAnalysis.ts`'s shape for terrain analysis.
 *
 * Unlike terrain analysis, no long-lived runner instance exists anywhere
 * else in the app for this to reuse — this module is where the ONE runner
 * for the session's lifetime is built, lazily, the first time the
 * Observatory is opened, from the deps the host (`main.ts`) hands in.
 */
import { createObservatoryRunner, type ObservatoryRunner, type ObservatoryRunnerDeps } from './observatoryRunner';
import { loadObservatoryPanel } from '../lazyChunks';
import type { ObservatoryOverlayHost } from '../render/ObservatoryOverlay';
import { observatoryLiveDeps, observatoryMetresPerUnit, type ObservatoryLiveCrs, type ObservatoryLiveScans, type ObservatoryScene } from './observatoryLiveDeps';
import { announceObservatoryRunner, takeResultReopen, type SceneTransform } from './results/resultSignals';

export interface ObservatoryEntryDeps {
  readonly showAnalyseMode: () => void;
  /** The live scan list and CRS service; the runner's options (base file name, metres per unit) are read from them in this lazy chunk. */
  readonly scans: ObservatoryLiveScans;
  readonly crs: ObservatoryLiveCrs;
  readonly buildTag: string;
  readonly overlayHost: () => ObservatoryOverlayHost | null;
  /** The open layers and where each is drawn. */
  readonly scene?: () => ObservatoryScene;
}

/**
 * From the file's coordinates to the scene, for the layer the committed run
 * read, whichever layer is active. Null while nothing is committed.
 */
function toSceneOf(r: ObservatoryRunner): SceneTransform | null {
  const state = r.getState();
  const o = state.phase === 'committed' ? state.drawn?.origin : undefined;
  return o ? (p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]] : null;
}

let runner: ObservatoryRunner | null = null;
/** The panel's chosen voxel edge, read fresh by `observatoryLiveDeps` on every run; null uses the runner's own default. */
let voxelEdgeOverride: number | null = null;

/** The session's one Observatory runner, built on first use. Exported for tests that need to inspect/reset it between cases. */
export function getObservatoryRunner(deps: ObservatoryRunnerDeps): ObservatoryRunner {
  if (!runner) {
    const r = createObservatoryRunner(deps);
    runner = r;
    // The Results shelf aims at a committed run through the transform the overlay is placed with.
    announceObservatoryRunner(r, () => toSceneOf(r));
  }
  return runner;
}

/** Test-only: drop the singleton so the next `getObservatoryRunner` builds a fresh one. */
export function resetObservatoryRunnerForTest(): void {
  runner = null;
  voxelEdgeOverride = null;
}

/**
 * Open the Observatory panel, running once when the runner has nothing
 * committed yet — the same "reveal what's already there, otherwise run"
 * policy `openTerrainAnalysis` uses for terrain analysis and contours.
 */
export async function openObservatoryRun(deps: ObservatoryEntryDeps, rerun = false): Promise<void> {
  deps.showAnalyseMode();
  const r = getObservatoryRunner(observatoryLiveDeps(deps.scans, deps.crs, deps.buildTag, () => voxelEdgeOverride, deps.scene));
  const panel = await loadObservatoryPanel();
  panel.openObservatoryPanel({
    runner: r,
    overlayHost: deps.overlayHost(),
    worldToLocal: (p) => toSceneOf(r)?.(p) ?? p,
    voxelEdge: voxelEdgeOverride,
    metresPerUnit: () => observatoryMetresPerUnit(deps.crs),
    onVoxelEdgeChange: (edge) => { voxelEdgeOverride = edge; },
  });
  // A shelf Focus shows the committed run as it is. One that ended while the panel loaded is not computed again on the active scan.
  if (takeResultReopen('observatory')) return;
  if (rerun || r.getState().phase !== 'committed') r.run();
}
