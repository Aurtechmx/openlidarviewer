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
import type { ObservatoryCloudInput } from './observatoryFromCloud';
import { observatoryLiveDeps, observatoryMetresPerUnit, type ObservatoryLiveCrs, type ObservatoryLiveScans } from './observatoryLiveDeps';
import { announceObservatoryRunner, takeResultReopen } from './results/resultSignals';

export interface ObservatoryEntryDeps {
  readonly showAnalyseMode: () => void;
  /** The live scan list and CRS service; the runner's options (base file name, metres per unit) are read from them in this lazy chunk. */
  readonly scans: ObservatoryLiveScans;
  readonly crs: ObservatoryLiveCrs;
  readonly buildTag: string;
  readonly overlayHost: () => ObservatoryOverlayHost | null;
}

/**
 * WORLD -> LOCAL (render) frame: subtract the active cloud's own
 * `sourceOrigin`. Computed HERE, in the lazy chunk, from the live scan list's own
 * `activeCloud` — not threaded in from `main.ts` as a separate closure —
 * so the eager entry only ever hands over primitive accessors, never a
 * second bespoke frame-conversion function to inline there.
 */
function worldToLocalOf(cloud: ObservatoryCloudInput | null): (p: readonly [number, number, number]) => readonly [number, number, number] {
  return (p) => (cloud ? [p[0] - cloud.sourceOrigin[0], p[1] - cloud.sourceOrigin[1], p[2] - cloud.sourceOrigin[2]] : p);
}

let runner: ObservatoryRunner | null = null;
/** The panel's chosen voxel edge, read fresh by `observatoryLiveDeps` on every run; null uses the runner's own default. */
let voxelEdgeOverride: number | null = null;

/** The session's one Observatory runner, built on first use. Exported for tests that need to inspect/reset it between cases. */
export function getObservatoryRunner(deps: ObservatoryRunnerDeps): ObservatoryRunner {
  if (!runner) {
    runner = createObservatoryRunner(deps);
    // The Results shelf aims at a committed run through the same transform
    // the overlay is placed with, taken from the cloud the run committed on.
    let toScene: ReturnType<typeof worldToLocalOf> | null = null;
    runner.subscribe((st) => {
      if (st.phase === 'committed') toScene = worldToLocalOf(deps.getActiveCloud());
      else if (st.phase !== 'running') toScene = null;
    });
    announceObservatoryRunner(runner, () => toScene);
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
  const r = getObservatoryRunner(observatoryLiveDeps(deps.scans, deps.crs, deps.buildTag, () => voxelEdgeOverride));
  const panel = await loadObservatoryPanel();
  panel.openObservatoryPanel({
    runner: r,
    overlayHost: deps.overlayHost(),
    worldToLocal: worldToLocalOf(deps.scans.activeCloud()),
    voxelEdge: voxelEdgeOverride,
    metresPerUnit: () => observatoryMetresPerUnit(deps.crs),
    onVoxelEdgeChange: (edge) => { voxelEdgeOverride = edge; },
  });
  // A shelf Focus shows the committed run as it is; nothing recomputes.
  if (takeResultReopen('observatory')) rerun = false;
  if (rerun || r.getState().phase !== 'committed') r.run();
}
