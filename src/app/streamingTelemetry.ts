/**
 * streamingTelemetry.ts
 *
 * What the shell reads from an open COPC / EPT stream for the developer
 * surfaces: the debug overlay's counters (`?debug=1`) and the benchmark's
 * per-poll samples (`?benchmark=1`). Both read the stream through its
 * structural surface, so neither needs the Viewer.
 */

import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { StreamingScheduler } from '../render/streaming/StreamingScheduler';
import type { StreamingBenchmark } from '../render/streaming/streamingBenchmark';
import type { StreamingDebugStats } from '../ui/DebugOverlay';
import { estimateDecodedBytes, estimateGpuBytes } from '../render/streaming/streamingBudget';

/** The channels the streaming renderer uploads, as `Viewer.streamingUploadedAttributes` reports them. */
type UploadedChannels = { classification: boolean; intensity: boolean };

/**
 * True when at least one resident node sits at or below `minDepth` in
 * the streaming octree. Used by the benchmark to gate the
 * coarse-stable marker so a "first scheduler idle" event at depth 0
 * doesn't masquerade as "first usable view".
 *
 * Iterates the octree's node list; the inner loop short-circuits on
 * the first hit, so worst case is `nodes.length` per poll (~250 ms
 * cadence) for the brief window between idle and refinement.
 *
 * The cloud's structural type is inlined here so this helper stays
 * decoupled from the concrete `StreamingSource` import — the actual
 * runtime shape is the COPC + EPT octree's shared `nodes()` surface.
 */
export function hasResidentAtDepth(
  cloud: {
    readonly octree: {
      nodes: () => readonly { state: string; record: { key: { depth: number } } }[];
    };
  },
  minDepth: number,
): boolean {
  for (const node of cloud.octree.nodes()) {
    if (node.state === 'resident' && node.record.key.depth >= minDepth) return true;
  }
  return false;
}

/** Sample live COPC streaming counters for the debug overlay. */
export function streamingDebugSampleOf(
  cloud: StreamingSource,
  scheduler: StreamingScheduler,
  uploadedAttributes: UploadedChannels,
  streamingBenchmark: StreamingBenchmark | null,
): StreamingDebugStats {
  const counts = cloud.counts();
  const stats = scheduler.stats();
  const cs = scheduler.cacheStats();
  const sample: StreamingDebugStats = {
    knownNodes: counts.known,
    visibleNodes: stats.visible,
    queuedNodes: stats.queued,
    loadingNodes: stats.loading,
    residentNodes: counts.resident,
    displayedPoints: cloud.residentPointCount,
    sourcePoints: cloud.sourcePointCount,
    cacheBytes: cs.byteSize,
    decodedBytes: estimateDecodedBytes(cloud.residentPointCount),
    gpuBytes: estimateGpuBytes(cloud.residentPointCount, uploadedAttributes), gpuAttributes: uploadedAttributes,
    schedulerMs: stats.lastTickMs,
    cacheHits: cs.hits,
    cacheMisses: cs.misses,
    cacheEvictions: cs.evictions,
  };
  if (streamingBenchmark) {
    sample.thrashEvents = streamingBenchmark.thrashEvents;
    const tier = streamingBenchmark.tierCounters();
    sample.nodesReady = tier.nodesReady;
    sample.nodesEvicted = tier.nodesEvicted;
    const recent = streamingBenchmark.recentSchedulerTickStats(60);
    if (recent.count > 0) {
      sample.schedulerRecent = {
        count: recent.count,
        p50: recent.p50,
        p95: recent.p95,
        max: recent.max,
      };
    }
    // Metered-commit backlog. Left absent in the default immediate mode, where
    // no upload queue runs and the driver never records a pass — so the overlay
    // shows this line only once metering is actually committing.
    const up = streamingBenchmark.uploadCounters();
    if (up.committedPerFrame.count > 0 || up.pendingNodes > 0) {
      sample.commitPending = up.pendingNodes;
      sample.commitPendingBytes = up.pendingBytes;
      sample.nodesCommitted = up.nodesCommitted;
    }
  }
  return sample;
}

/** One streaming poll tick, as the benchmark samples it. */
export interface BenchmarkTick {
  readonly cloud: StreamingSource;
  readonly scheduler: StreamingScheduler;
  readonly counts: ReturnType<StreamingSource['counts']>;
  readonly uploadedAttributes: UploadedChannels;
  /** Whether the coarse-stable marker has fired for this session. */
  readonly coarseStableFired: boolean;
}

/**
 * Record one poll tick into the benchmark. The 250 ms cadence catches
 * scheduler-tick samples through the onTick hook, not here; this records
 * state-snapshot metrics (resident counts, cache outcomes, peaks). Returns
 * whether the coarse-stable marker has fired, this tick included.
 */
export function recordBenchmarkTick(streamingBenchmark: StreamingBenchmark, tick: BenchmarkTick): boolean {
  const { cloud, scheduler, counts } = tick;
  const cacheStats = scheduler.cacheStats();
  streamingBenchmark.recordCacheSnapshot({
    hits: cacheStats.hits,
    misses: cacheStats.misses,
    evictions: cacheStats.evictions,
  });
  streamingBenchmark.recordResident(
    cloud.residentPointCount,
    scheduler.pointBudget,
  );
  streamingBenchmark.recordResidentBytes(estimateGpuBytes(cloud.residentPointCount, tick.uploadedAttributes));
  // Coarse stable: the first poll at which the scheduler has settled
  // AND the resident set has meaningful coverage — i.e. spans at
  // least one refinement level beyond the root. On a slow link the
  // scheduler often reaches steady state at depth 0 (root only)
  // before the user moves; firing then would report "coarse stable
  // = first scheduler idle" instead of "first usable view", and
  // every benchmark across machines would look identical because
  // the depth-0 root takes roughly the same time everywhere.
  //
  // The guard caps at the deepest depth the hierarchy actually
  // exposes: large datasets must reach depth 2 before the marker
  // fires; tiny datasets whose entire hierarchy is depth 0–1 still
  // fire the marker once they reach their own max depth. Otherwise
  // small COPCs (test fixtures, small drone surveys) would never
  // mark coarse-stable, leaving the benchmark output with a
  // permanent em-dash placeholder.
  const targetDepth = Math.min(2, cloud.octree.nodes().length > 0 ? cloud.maxDepth() : 0);
  if (
    !tick.coarseStableFired &&
    counts.resident > 0 &&
    counts.loading === 0 &&
    counts.queued === 0 &&
    hasResidentAtDepth(cloud, targetDepth)
  ) {
    streamingBenchmark.recordCoarseStable();
    return true;
  }
  return tick.coarseStableFired;
}
