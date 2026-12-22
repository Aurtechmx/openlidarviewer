/**
 * chunkPrewarm.ts
 *
 * Background loads of the lazy chunks a first scan-open or a first image
 * export needs, so the user's click does not wait on the download. Every warm
 * is best-effort and idempotent: a chunk's dynamic import is cached after the
 * first call, and a failed warm leaves the real open or export to retry and
 * report the error.
 */

import type { CopcWorkerClient } from '../io/copc/worker/copcWorkerClient';
import {
  loadCopcWorkerClient,
  loadEpt,
  loadExportStudio,
  loadLasLoader,
  loadStoreJanitor,
  loadStreamingPointCloud,
  preloadSessionSave,
} from '../lazyChunks';
import { preloadStreamingReport } from './streamingReportSeam';

/** What the warms reach in the shell. */
export interface ChunkPrewarmDeps {
  /** Start the Viewer chunk (three.js / WebGPU) and resolve once it is loaded. */
  ensureViewer(): Promise<unknown>;
  /** Fetch the shared parse worker's script. */
  warmParseWorker(): void;
  /** The shell's COPC decode worker, created here when none exists yet. */
  getCopcDecoder(): CopcWorkerClient | null;
  setCopcDecoder(decoder: CopcWorkerClient): void;
}

/** The four warm entry points the shell wires. */
export interface ChunkPrewarm {
  exportStudio(): Promise<void>;
  forUrl(url: string): void;
  loaders(): void;
  schedule(): void;
}

/**
 * Best-effort "is the user on a metered / data-saving connection?" check.
 * Returns false when the Network Information API is unavailable (Safari /
 * Firefox) so capable connections still benefit. Used to gate the heavy
 * Viewer (three.js) idle pre-warm off cellular budgets.
 */
function isDataSaver(): boolean {
  try {
    const conn = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (!conn) return false;
    if (conn.saveData) return true;
    const et = conn.effectiveType;
    return et === 'slow-2g' || et === '2g' || et === '3g';
  } catch {
    return false;
  }
}

/** Run `fn` in the next idle window, or after 1.5 s where the browser has no idle callback. */
function whenIdle(fn: () => void): void {
  type RIC = (cb: () => void, opts?: { timeout?: number }) => number;
  const rIC = (window as unknown as { requestIdleCallback?: RIC }).requestIdleCallback;
  if (typeof rIC === 'function') {
    rIC(fn, { timeout: 2000 });
  } else {
    setTimeout(fn, 1500);
  }
}

export function createChunkPrewarm(deps: ChunkPrewarmDeps): ChunkPrewarm {
  let studioPrewarmed = false;
  let loadersPrewarmed = false;
  let sessionSavePrewarmed = false;

  /** Load what Save session imports in the next idle window. A failed load is tried again on the next open. */
  function sessionSave(): void {
    if (sessionSavePrewarmed) return;
    sessionSavePrewarmed = true;
    whenIdle(() => { void preloadSessionSave().catch(() => { sessionSavePrewarmed = false; }); });
  }

  /**
   * pre-warm the Studio chunk after a cloud finishes loading. The
   * fetch + parse happens in the background while the user is exploring the
   * scene, so the first Image-export click immediately runs the export
   * instead of waiting on the chunk. Idempotent — the dynamic import is
   * cached after the first call, so re-firing is free. The Save session
   * chunks follow at idle time.
   */
  async function exportStudio(): Promise<void> {
    sessionSave();
    if (studioPrewarmed) return;
    studioPrewarmed = true;
    try {
      await loadExportStudio();
    } catch {
      // Pre-warm is best-effort; an actual export click will retry the import
      // and surface the error there if it persists.
      studioPrewarmed = false;
    }
  }

  /**
   * Immediate pre-warm for a known-imminent open. Triggered when the
   * curated-dataset dropdown changes — the user has signalled intent,
   * we have think-time before the explicit Open click, so fire every
   * chunk that the streaming path will need behind the user's
   * decision-making instead of waiting for the click. URL-pattern
   * dispatch keeps the EPT-only and COPC-only chunks separated;
   * the chunks are idempotent, so re-firing on click is free.
   */
  function forUrl(url: string): void {
    // Force the idle-time pre-warm to fire immediately rather than
    // waiting on requestIdleCallback. Cold-start tabs may not yet
    // have produced an idle window when the picker is opened.
    if (!loadersPrewarmed) {
      loadersPrewarmed = true;
      void loadStreamingPointCloud().catch(() => { loadersPrewarmed = false; }); void preloadStreamingReport().catch(() => { /* swallow — the report call retries */ });
      void loadCopcWorkerClient()
        .then(({ CopcWorkerClient }) => {
          if (!deps.getCopcDecoder()) deps.setCopcDecoder(new CopcWorkerClient());
        })
        .catch(() => { /* swallow — actual COPC open retries */ });
    }
    // EPT path lazy-imports a separate chunk; pull it in too if the
    // URL looks like an `ept.json` manifest.
    const isEpt = /(?:^|\/)ept\.json(?:\?|#|$)/i.test(url);
    if (isEpt) {
      void loadEpt().catch(() => { /* swallow — open() retries */ });
    }
  }

  /**
   * pre-warm the heaviest LOAD chunks on app idle so the first
   * file-drop runs the parser without waiting ~200-500 ms for the lazy
   * `loadLas` + `loadStreamingPointCloud` + `loadCopcWorkerClient` chunks
   * to download and parse. The chunks ARE the COPC streaming pipeline plus
   * the static LAS/LAZ reader — together they cover ~85% of the formats
   * users open. Other format loaders (PCD, PTX, PTS, GLTF) stay strictly
   * lazy because their on-disk frequency is low. Safe from both the idle
   * scheduler and drag-intent.
   */
  function loaders(): void {
    if (loadersPrewarmed) return;
    loadersPrewarmed = true;
    void loadStreamingPointCloud().catch(() => { loadersPrewarmed = false; });
    // COPC decode worker + its laz-perf WASM (~150-400 ms worker boot), off the first open's critical path.
    void loadCopcWorkerClient()
      .then(({ CopcWorkerClient }) => {
        if (!deps.getCopcDecoder()) deps.setCopcDecoder(new CopcWorkerClient());
      })
      .catch(() => { /* swallow — actual COPC open retries */ });
    // Static LAS/LAZ loader (the "drop a non-COPC LAZ" path).
    void loadLasLoader().catch(() => { /* swallow */ }); void preloadStreamingReport().catch(() => { /* swallow: the report call retries */ }); void loadStoreJanitor().then((m) => m.runStartupOocJanitor()).catch(() => { /* swallow — the next start retries */ });
    // The Viewer chunk pulls in three.js / WebGPU (~800 KB) — warm it too, skipping under Save-Data / 2G-3G.
    if (!isDataSaver()) {
      void deps.ensureViewer().catch(() => { /* swallow — open() retries */ }); deps.warmParseWorker(); // and the shared parse worker's script
    }
  }

  /**
   * Schedule {@link loaders} for the next idle window; drag-intent calls it
   * directly for immediacy. `requestIdleCallback` so the warm doesn't compete
   * with the renderer's first frames; falls back to a 1.5 s `setTimeout` on
   * browsers that don't support rIC (Safari < 17).
   */
  function schedule(): void {
    if (loadersPrewarmed) return;
    whenIdle(loaders);
  }

  return { exportStudio, forUrl, loaders, schedule };
}
