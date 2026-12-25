/**
 * streamingUiCoordinator.ts
 *
 * The streaming panel's controls and its live status, owned in one place: the
 * quality setting, pause and resume, cache clearing, the full-cloud grade with
 * its re-entry guard and cancel, the retry of parts that did not load, and the
 * status poll that projects the scheduler's counters into the panel. The Viewer stays the renderer and the
 * StreamingScheduler stays the scheduler; this only routes the panel's
 * intent to them and their state back to the panel.
 *
 * One snapshot per poll tick serves every reader: the panel line, the bar,
 * and whoever the shell registers on `onTick` (the settle one-shot of the
 * scan route, the streaming benchmark, the Inspector's residency detail), so
 * no two surfaces read a different instant. The poll cadence is a constant
 * the tests read. Readers unsubscribe through the function they get back.
 */
import { StreamingPanel } from '../ui/StreamingPanel';
import { NO_PAGE_GAPS } from '../ui/streamingViewStatus';
import type { Viewer } from '../render/Viewer';
import type { StreamingQuality } from '../render/streaming/streamingBudget';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { StreamingScheduler } from '../render/streaming/StreamingScheduler';
import type { StreamingDiagnostics } from '../render/streaming/streamingDiagnostics';
import type { SpatialContext } from '../geo/SpatialContext';

/** The poll cadence; the panel line, the bar and the tick readers share it. */
export const STREAMING_STATUS_POLL_MS = 250;

/** What one poll tick observed, handed to every reader at once. */
export interface StreamingTick {
  readonly cloud: StreamingSource;
  readonly scheduler: StreamingScheduler;
  readonly counts: ReturnType<StreamingSource['counts']>;
  readonly diagnostics: StreamingDiagnostics;
}

/** The renderer surface the panel's controls reach. */
export interface StreamingRendererPort {
  setStreamingColorMode: Viewer['setStreamingColorMode'];
  setStreamingQuality: Viewer['setStreamingQuality'];
  pauseStreaming(): void;
  resumeStreaming(): void;
  clearStreamingCache(): void;
  streamingCloud(): StreamingSource | null;
  streamingScheduler(): StreamingScheduler | null;
}

export interface StreamingUiCoordinatorDeps {
  readonly renderer: StreamingRendererPort;
  readonly isPhone: () => boolean;
  /** The grade runs over the whole Viewer through its lazily loaded action. */
  readonly getViewer: () => Viewer;
  readonly gradeContext: () => SpatialContext;
  readonly loadGrade: () => Promise<{
    runFullCloudGrade: (deps: {
      readonly viewer: Viewer;
      readonly panel: StreamingPanel;
      readonly signal?: AbortSignal;
      readonly debug?: boolean;
      readonly context: SpatialContext;
    }) => Promise<void>;
  }>;
  readonly debug: boolean;
  readonly setInterval?: (fn: () => void, ms: number) => number;
  readonly clearInterval?: (id: number) => void;
  /** Call `fn` each time the browser reports it is back online; returns the unsubscribe. */
  readonly onOnline?: (fn: () => void) => () => void;
  /** Panel factory; tests hand in a fake. */
  readonly createPanel?: (callbacks: ConstructorParameters<typeof StreamingPanel>[0]) => StreamingPanel;
}

export interface StreamingUiCoordinator {
  readonly panel: StreamingPanel;
  quality(): StreamingQuality;
  /** The performance control moved the quality: record it and show it, the control applied it. */
  noteQualityFromControl(quality: StreamingQuality): void;
  /** Register a reader of every poll tick; returns the unsubscribe. */
  onTick(reader: (tick: StreamingTick) => void): () => void;
  startPolling(): void;
  stopPolling(): void;
  gradeRunning(): boolean;
  runGrade(): Promise<void>;
  cancelGrade(): void;
  /** A new streaming scan committed over the old one: abort its grade and reset the panel controls; the poll and the panel stay. */
  resetForScan(): void;
  /** The streaming scan closed: stop the poll, abort a grade, hide the panel. */
  endSession(): void;
}

function onWindowOnline(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('online', fn);
  return () => window.removeEventListener('online', fn);
}

export function createStreamingUiCoordinator(deps: StreamingUiCoordinatorDeps): StreamingUiCoordinator {
  const { renderer } = deps;
  const setInterval_ = deps.setInterval ?? ((fn, ms) => window.setInterval(fn, ms));
  const clearInterval_ = deps.clearInterval ?? ((id) => window.clearInterval(id));
  let quality: StreamingQuality = 'balanced';
  let timer: number | undefined;
  let offOnline: (() => void) | null = null;
  /** Node count the panel's octree row was last checked against. */
  let octreeNodes = 0;
  let gradeRunning = false;
  let gradeController: AbortController | null = null;
  const readers = new Set<(tick: StreamingTick) => void>();

  async function runGrade(): Promise<void> {
    if (gradeRunning) return;
    gradeRunning = true;
    gradeController = new AbortController();
    try {
      const { runFullCloudGrade } = await deps.loadGrade();
      await runFullCloudGrade({
        viewer: deps.getViewer(),
        panel,
        signal: gradeController.signal,
        debug: deps.debug,
        context: deps.gradeContext(), // the resolved frame, not the file's claim
      });
    } finally {
      gradeRunning = false;
      gradeController = null;
    }
  }
  const cancelGrade = (): void => gradeController?.abort();

  function showMissing(cloud: StreamingSource, scheduler: StreamingScheduler): void {
    const gaps = cloud.hierarchyPageGaps?.() ?? NO_PAGE_GAPS;
    const pages = scheduler.sourceChanged ? { ...gaps, changed: true as const } : gaps;
    const undrawn = scheduler.undrawnNodeCount;
    if (undrawn > 0) panel.setMissing(scheduler.exhaustedNodeCount, pages, undrawn);
    else panel.setMissing(scheduler.exhaustedNodeCount, pages);
  }

  /**
   * Request what did not load again, once. It reads the scan that is open at
   * the time, so a scan that was closed or replaced is never touched.
   */
  function retryMissing(): void {
    const cloud = renderer.streamingCloud();
    const scheduler = renderer.streamingScheduler();
    if (!cloud || !scheduler) return;
    scheduler.retryFailed();
    void cloud.retryHierarchyPages?.();
    showMissing(cloud, scheduler);
    panel.setViewDiagnostics(scheduler.diagnostics());
  }

  const makePanel = deps.createPanel ?? ((callbacks) => new StreamingPanel(callbacks));
  const panel = makePanel({
    onColorMode: (mode) => renderer.setStreamingColorMode(mode),
    onQuality: (q) => {
      quality = q;
      renderer.setStreamingQuality(q, deps.isPhone());
    },
    onPauseToggle: (paused) => {
      if (paused) renderer.pauseStreaming();
      else renderer.resumeStreaming();
    },
    onClearCache: () => renderer.clearStreamingCache(),
    onRetryMissing: retryMissing,
    onGradeFullCloud: () => void runGrade(),
    onCancelGrade: cancelGrade,
  });

  function stopPolling(): void {
    if (timer !== undefined) {
      clearInterval_(timer);
      timer = undefined;
    }
    offOnline?.();
    offOnline = null;
  }

  return {
    panel,
    quality: () => quality,
    noteQualityFromControl(q) {
      quality = q;
      panel.setQuality(q);
    },
    onTick(reader) {
      readers.add(reader);
      return () => { readers.delete(reader); };
    },
    startPolling() {
      stopPolling();
      offOnline = (deps.onOnline ?? onWindowOnline)(retryMissing);
      octreeNodes = 0;
      timer = setInterval_(() => {
        const cloud = renderer.streamingCloud();
        const scheduler = renderer.streamingScheduler();
        if (!cloud || !scheduler) return;
        const counts = cloud.counts();
        const diagnostics = scheduler.diagnostics();
        panel.setStatus({
          loadedNodes: counts.resident,
          knownNodes: counts.known,
          displayedPoints: cloud.residentPointCount,
          sourcePoints: cloud.sourcePointCount,
          cacheBytes: scheduler.cacheStats().byteSize,
        });
        if (counts.known !== octreeNodes) {
          octreeNodes = counts.known;
          panel.setOctree(cloud.maxDepth(), counts.known);
        }
        showMissing(cloud, scheduler);
        panel.setViewDiagnostics(diagnostics);
        const tick: StreamingTick = { cloud, scheduler, counts, diagnostics };
        for (const reader of readers) reader(tick);
      }, STREAMING_STATUS_POLL_MS);
    },
    stopPolling,
    gradeRunning: () => gradeRunning,
    runGrade,
    cancelGrade,
    resetForScan() {
      // The grade was decoding the scan that is gone; its panel now belongs to the new one.
      cancelGrade();
      panel.resetForScan();
    },
    endSession() {
      stopPolling();
      // The scan the grade was decoding is going away; stop it early.
      cancelGrade();
      panel.hide();
    },
  };
}
