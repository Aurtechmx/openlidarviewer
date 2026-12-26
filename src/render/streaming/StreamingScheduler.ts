/**
 * StreamingScheduler.ts
 *
 * The view-dependent COPC streaming scheduler. Each `update` it culls the
 * octree against the camera frustum, scores the visible nodes coarse-first,
 * selects the set that fits the point budget, enqueues the missing nodes,
 * evicts the surplus, and dispatches a bounded number of decodes.
 *
 * Deliberately three.js-free: it takes a plain view-projection matrix and
 * camera position (the Viewer extracts those), and decodes through the
 * `ChunkDecoder` interface — so the whole scheduler is unit-tested in Node
 * with a synthetic COPC and a fake decoder.
 */

import type { Box6 } from '../../io/copc/copcTypes';
import {
  forEachAncestorId,
  parentLookupFromStore,
  type ParentLookup,
} from './streamingHierarchy';
import { GpuUploadQueue } from '../gpuUploadQueue';
import type { ChunkDecoder, DecodedChunk } from '../../io/copc/copcChunkDecode';
import { streamMarks } from '../../perf/streamMarksHook';
import { decodedChunkBytes } from './decodedChunkBytes';
import { copyVp, distance, messageOf, nowMs, vpMatches } from './schedulerMath';
import type { NodeDecodeMetadata } from './StreamingSource';
import type { StreamingSource } from './StreamingSource';
import type { StreamingNode } from './StreamingNode';
import { shouldTick, type WakeReason } from './schedulerCadence';
import {
  frustumPlanesFromViewProjection,
  boxInFrustum,
  nodeScore,
  depthCapForVelocity,
} from './streamingScore';
import {
  selectWithinBudget,
  firstAdmissionMaxPoints,
  FPS_PRESSURE_HIGH_MS,
  FPS_PRESSURE_LOW_MS,
  FPS_PRESSURE_HIGH_HOLD_MS,
  FPS_PRESSURE_LOW_HOLD_MS,
} from './streamingBudget';
import type { StreamingBudgets, ScoredCandidate } from './streamingBudget';
import { CompressedChunkCache } from './StreamingCache';
import { DecodeRetries, failureActionOf } from './decodeRetries';
import { isResourceChanged } from '../../io/range/RangeSource';
import {
  planEviction,
  resolveEvictionHysteresis,
  selectLapsedEvictions,
} from './evictionPolicy';
import type { EvictionCandidate, EvictionHysteresis } from './evictionPolicy';
import { evaluateRefinementReadiness, type SchedulerReadinessFacts } from './refinementReadiness';
import { buildStreamingDiagnostics, type DeferralReason, type StreamingDiagnostics } from './streamingDiagnostics';
import { computeReplaceHidden } from './replaceFrontier';
import {
  phaseFocusStrength,
  phaseSelectionFactor,
  type RefinementPhase,
} from '../refinementPhase';

export { decodedChunkBytes };

/** Renderer-facing callbacks the scheduler drives. */
export interface SchedulerCallbacks {
  /** A node decoded and is ready to upload to the GPU. */
  onNodeReady(node: StreamingNode, decoded: DecodedChunk): void;
  /** A node left the working set — drop its GPU mesh. */
  onNodeEvicted(node: StreamingNode): void;
  /** Node counts changed — a hint to refresh streaming UI. */
  onChange?(): void;
  /**
   * One scheduling pass finished — `ms` is the wall time of that pass. Used
   * by the streaming benchmark to build a tick-time histogram.
   */
  onTick?(ms: number): void;
  /**
   * The replace frontier changed — `hidden` is the set of resident node ids the
   * renderer must not draw this frame (a REPLACE parent refined away, or a node
   * withheld under an incomplete replacement). Emitted only for a hierarchy that
   * contains a replacing node; a purely additive source (COPC, EPT, an ADD
   * tileset) never fires it, so those meshes draw exactly as before.
   */
  onFrontierChanged?(hidden: ReadonlySet<string>): void;
}

/** The camera view for one scheduling pass, in local render space. */
export interface SchedulerView {
  /** Column-major view-projection matrix (16 numbers). */
  viewProjection: ArrayLike<number>;
  /** Whether `viewProjection` stores reversed depth (`camera.reversedDepth`). */
  reversedDepth?: boolean;
  /** Camera position. */
  cameraPosition: [number, number, number];
  /**
   * Smoothed frame time in milliseconds — fed from the viewer's RAF
   * frame-time ring buffer. Used by the FPS-pressure adapter to back
   * off the point budget when sustained frame time pushes the cloud
   * out of the smooth-rendering window. Optional so older callers
   * keep working; when omitted, FPS pressure stays neutral.
   */
  frameTimeMs?: number;
  /**
   * The P6 refinement phase this tick (`refinementPhase.ts`). It sets the
   * selection-budget multiplier and, during `center-refine`, a bounded
   * centre bias on within-level ordering. Optional: omitted, the scheduler
   * behaves exactly as it did before the phase wiring (full budget, no bias).
   */
  refinementPhase?: RefinementPhase;
  /**
   * Viewport size in CSS pixels. Only the aspect is used, and only to weight
   * the centre metric; a missing or degenerate value disables centre weighting
   * rather than guessing an aspect.
   */
  viewportWidthPx?: number;
  viewportHeightPx?: number;
}

/** Live scheduler counters for diagnostics. */
export interface SchedulerStats {
  /** Nodes inside the frustum at the last tick. */
  visible: number;
  queued: number;
  loading: number;
  /** Wall time of the most recent `update`, in milliseconds. */
  lastTickMs: number;
  /** Smoothed linear camera velocity, world units per second. */
  cameraVelocity: number;
  /** True when the camera has been "stable" long enough to fully refine. */
  isStable: boolean;
  /** Concurrent-decode budget applied this tick (≤ configured maxConcurrent). */
  effectiveMaxConcurrent: number;
  /**
   * Pressure-adaptation depth reduction applied this tick.
   * 0 = no pressure, refining at full depth cap;
   * positive = depth cap reduced by this many levels under sustained pressure.
   */
  pressureDepthReduction: number;
  /**
   * FPS-pressure budget multiplier applied to point budget + concurrent
   * decodes. 1.0 = full quality, smoothly ratcheting down to FPS_BUDGET_FLOOR
   * (0.5) under sustained < 45 fps, recovering toward 1.0 under sustained
   * > 55 fps. Surfaced for the `?debug=1` overlay so a perf-detective can
   * see when adaptation is active.
   */
  fpsBudgetFactor: number;
  /**
   * number of full octree rescores since session start.
   * The stable-camera fast path reuses the last tick's wanted set when the
   * scheduling signature (frustum + camera position + depth cap + budget +
   * pressure reduction) is unchanged; this counter increments only when a
   * full rescore actually runs. A stable camera should see this counter
   * stay flat across many ticks, with at most one bump every
   * `FORCED_RESCORE_INTERVAL_TICKS` to flush any cached-state drift.
   */
  fullRescoreCount: number;
}

/** The deepest octree level the scheduler will descend to when still. */
const BASE_DEPTH_CAP = 18;

/**
 * Camera-motion awareness. The scheduler watches a
 * smoothed linear-velocity signal; while the camera is moving "fast" it
 * favours coarser nodes (via `depthCapForVelocity`) and halves its
 * concurrent-decode budget so a flick-and-stop never queues up megabytes
 * of decode work for nodes that are no longer wanted. Settling back to
 * the stable regime is deferred by `STABLE_SETTLE_MS` to absorb a brief
 * pause inside a longer motion.
 */
const VELOCITY_FAST_THRESHOLD = 10;
const STABLE_SETTLE_MS = 250;
const FAST_CONCURRENCY_FACTOR = 0.5;
/** EWMA time constant (seconds) — velocity sample weight halves at ~τ ms. */
const VELOCITY_EWMA_TAU_S = 0.2;

/**
 * How long a node that just left the wanted-set is kept resident before
 * eviction. Short enough that memory stays bounded, long enough to absorb
 * the camera-flick load → evict → reload cycle that wastes a re-download.
 */
const DEFAULT_EVICT_DEFER_MS = 2_000;

/**
 * Resident-point budget multiplier at which the eviction plan runs at all —
 * memory pressure wins over the per-node defer window. Doubles as the
 * eviction policy's `triggerRatio`: below it nothing is evicted for pressure,
 * which is the margin that stops budget-boundary noise from churning a node.
 */
const DEFAULT_MEMORY_PRESSURE_RATIO = 1.5;

/**
 * Pressure adaptation. When the resident point count stays above
 * `PRESSURE_HIGH_RATIO × pointBudget` for at least `PRESSURE_HIGH_HOLD_MS`,
 * the scheduler lowers its target refinement by `PRESSURE_DEPTH_REDUCTION`
 * levels. When it falls below `PRESSURE_LOW_RATIO × pointBudget` for at
 * least `PRESSURE_LOW_HOLD_MS`, the reduction is released. The hysteresis
 * band between the two ratios prevents oscillation around the threshold.
 */
const PRESSURE_HIGH_RATIO = 0.9;
const PRESSURE_HIGH_HOLD_MS = 1_000;
const PRESSURE_LOW_RATIO = 0.7;
const PRESSURE_LOW_HOLD_MS = 2_000;
const PRESSURE_DEPTH_REDUCTION = 1;

/**
 * FPS-pressure adaptation. When the smoothed frame time stays above
 * `FPS_PRESSURE_HIGH_MS` (=22.2 ms ≈ 45 fps) for `FPS_PRESSURE_HIGH_HOLD_MS`,
 * the scheduler ratchets the FPS budget factor down by
 * `FPS_PRESSURE_STEP_DOWN`. When frame time drops below
 * `FPS_PRESSURE_LOW_MS` (=18.2 ms ≈ 55 fps) for `FPS_PRESSURE_LOW_HOLD_MS`,
 * the factor ratchets back up by `FPS_PRESSURE_STEP_UP`. Floor + ceiling
 * are clamped to `[FPS_BUDGET_FLOOR, 1.0]` so a sustained slow device
 * settles at half budget rather than zero.
 *
 * The factor multiplies both `pointBudget` and `effectiveMaxConcurrent`
 * — lower budget means fewer resident points (less GPU upload + render
 * cost), lower concurrent decodes means fewer in-flight WASM jobs (less
 * decode contention with the render thread). Both move together because
 * the bottleneck on most devices is either GPU throughput or main-thread
 * decode time, and either way the cure is "ask for less."
 *
 * Asymmetric step sizes (15% down, ~7.5% up) make recovery slower than
 * back-off — a stutter immediately backs off; smooth frames take longer
 * to fully restore — so the system doesn't oscillate around the threshold.
 */
const FPS_PRESSURE_STEP_DOWN = 0.15;     // -15 % budget per back-off step
const FPS_PRESSURE_STEP_UP = 0.075;      // +7.5 % budget per recovery step
const FPS_BUDGET_FLOOR = 0.5;            // never below half-budget

/**
 * stable-camera fast path.
 *
 * The scheduling signature is the tuple `(viewProjection, cameraPosition,
 * depthCap, pointBudget, pressureDepthReduction)`. When every component is
 * bit-equal to the prior tick's, the rescore loop and the sort are skipped
 * and the cached `_lastWanted` set is reused — the heaviest per-tick work
 * vanishes the moment the camera settles, which is most of the time in a
 * working inspection session. The eviction state machine still runs each
 * tick because it depends on wall-clock time, not on the signature.
 *
 * A periodic forced rescore (`FORCED_RESCORE_INTERVAL_TICKS`) re-walks the
 * octree even when the signature is stable, so any drift from external
 * mutation (a newly discovered child page, a newly resident node coming
 * online from a prior decode) is reflected. The interval is generous —
 * once a second at 60 fps — because the eviction machinery already covers
 * the per-tick reactive paths.
 */
const FORCED_RESCORE_INTERVAL_TICKS = 60;

/**
 * Decoded bytes a single node may claim through the empty-viewer bypass in
 * `_dispatch`.
 *
 * That bypass exists because the pressure gate has nothing to push back
 * against while the resident set is empty: deferring the only node that could
 * ever become resident is a deadlock the eviction pass cannot break, and the
 * viewer stays blank. It has to stay. What it does not have to be is
 * unbounded, and the node it waves through is the largest single allocation a
 * session can make.
 *
 * Half a gigabyte is the line. It is a judgement, and the trade it makes is
 * worth naming: above the ceiling the node is refused, and if every visible
 * node is above it the viewer really does end up empty. That is the intended
 * outcome, because a node this size is not renderable on the devices this
 * viewer targets either way, and an empty viewer carrying a named error is a
 * better failure than an allocation that takes the tab with it.
 *
 * The number is set so no legitimate node can reach it. The largest resident
 * budget configured anywhere is desktop `high` at 8 M points, whose pressure
 * cap is 12 M for the WHOLE resident set; this admits roughly 21.5 M in one
 * node. A 3D Tiles tile cannot reach it at all — `MAX_PNTS_TILE_POINTS`
 * refuses at 8 M in the parser. What it does cover is the COPC and EPT path,
 * where `record.pointCount` is the hierarchy's real figure and the only
 * downstream ceiling is the decompressor's 50 M `MAX_NODE_POINTS`: between
 * those two numbers sits a node that decodes and cannot be held.
 *
 * A device CLASS ceiling, not a budget-relative one: it keys off desktop vs.
 * mobile vs. low-memory (see {@link firstAdmissionMaxPoints}), not off the
 * point budget. A budget-relative ceiling would refuse on a mobile `low` preset
 * (600 k budget) a node a desktop renders, turning a memory guard into a
 * device-dependent blank screen; a device-class ceiling instead lowers the
 * absolute byte line on the devices that cannot survive a half-gigabyte decode.
 * The scheduler default is the desktop line; the host passes the device-aware
 * value through {@link SchedulerOptions.firstAdmissionMaxPoints}.
 */
const DEFAULT_FIRST_ADMISSION_MAX_POINTS = firstAdmissionMaxPoints(false);

/** Per-scheduler tunables — defaulted, injected for unit tests. */
export interface SchedulerOptions {
  /**
   * Meter renderer commits through this queue instead of committing on decode.
   *
   * Off by default. The change alters when a node counts as resident and when
   * its mesh is built, and the plan's success gates require WebGPU and forced
   * WebGL2 runs before it becomes the default. Absent, the scheduler keeps the
   * historical direct-commit path exactly.
   */
  readonly uploadQueue?: GpuUploadQueue;
  /** Identifies this scan to the queue, for cancellation and staleness. */
  readonly datasetId?: string;

  /**
   * Resident-stickiness strength for the budget selection, 0..1. Absent or 0
   * keeps the plain greedy fill, which is the shipping default; a positive
   * value lets an already-resident node whose subtree has no finer candidate
   * hold its slot against marginally-higher-scoring newcomers. The host reads
   * the `?stickiness=on` dev flag and passes the value, so the scheduler itself
   * stays free of flag lookups.
   */
  readonly stickyMargin?: number;

  /** Hysteresis window for eviction, ms. */
  evictDeferMs?: number;
  /**
   * Total / budget threshold above which the eviction plan runs. Feeds the
   * eviction policy's `triggerRatio`; a very large value disables the pressure
   * path entirely, which is how the pure-defer tests isolate it.
   */
  memoryPressureRatio?: number;
  /**
   * Overrides for the eviction-side hysteresis (release target and the
   * on-screen dwell). Omitted fields fall back to the policy defaults; the
   * trigger ratio always comes from `memoryPressureRatio`.
   */
  evictionHysteresis?: Partial<Omit<EvictionHysteresis, 'triggerRatio'>>;
  /** Monotonic clock, injected for deterministic tests. */
  now?: () => number;
  /**
   * Point ceiling for the empty-viewer first-admission bypass. Absent, the
   * scheduler uses the desktop default; the host passes the device-aware value
   * from {@link firstAdmissionMaxPoints} so a phone or low-memory machine gets
   * a smaller ceiling than a desktop.
   */
  firstAdmissionMaxPoints?: number;
}

/**
 * Build the set of *ancestor ids* of every resident node. A node whose own id
 * appears in this set is a parent of at least one resident node, and it is
 * protected from eviction until its descendants leave too.
 *
 * Ancestry comes from each record's `parentId` rather than from shifting its
 * voxel key, so a hierarchy that is not an octree still answers. On a regular
 * octree the two agree, and where the store has no record `parentLookupFromStore`
 * derives the parent from a key-shaped id so the walk crosses a gap.
 *
 * That fallback is load-bearing, not a tidy-up. A COPC entry with no points is
 * skipped at parse time and never reaches the store, so a chain can have a hole
 * with real ancestors above it. Reading `parentId` alone stopped at the hole and
 * dropped every ancestor beyond, which cost those nodes their eviction
 * protection while their descendants were still resident.
 */
function buildAncestorProtection(
  nodes: readonly StreamingNode[],
  parentOf: ParentLookup,
): Set<string> {
  const set = new Set<string>();
  for (const n of nodes) {
    forEachAncestorId(n.record.id, parentOf, (ancestorId) => set.add(ancestorId));
  }
  return set;
}

/** The ids currently resident, as a set the budget selection can test against. */
function residentIdSet(store: { residentNodes(): IterableIterator<StreamingNode> }): Set<string> {
  const ids = new Set<string>();
  for (const node of store.residentNodes()) ids.add(node.record.id);
  return ids;
}

/**
 * The candidates that a FINER candidate sits underneath this tick.
 *
 * This is the exemption that keeps resident-stickiness from freezing LOD. A
 * coarse node holding its slot is only harmless while nothing finer is waiting
 * to replace it; the moment its own descendant is also a candidate, the coarse
 * node IS the thing refinement is trying to displace, so it must compete on its
 * raw score with no bonus.
 *
 * Computed from THIS tick's candidate list rather than the previous wanted set,
 * because that is the question stickiness actually asks: "is a finer node
 * competing for this budget right now?" A previous-tick answer would let a
 * coarse node keep a bonus for one extra tick against the very child that had
 * just become a candidate.
 *
 * Exported for its own test: an exemption that silently marked nothing would
 * leave stickiness free to freeze LOD while every other test still passed.
 */
export function buildRefiningCandidateIds(
  scored: readonly { readonly node: StreamingNode; readonly candidate: ScoredCandidate }[],
  parentOf: ParentLookup,
): Set<string> {
  // The candidate ids, so an ancestor walk can ask "is this ancestor itself a
  // candidate?" without rescanning the list per level.
  const candidateIds = new Set<string>();
  for (const s of scored) candidateIds.add(s.candidate.id);
  const refining = new Set<string>();
  for (const s of scored) {
    forEachAncestorId(s.node.record.id, parentOf, (ancestorId) => {
      if (candidateIds.has(ancestorId)) refining.add(ancestorId);
    });
  }
  return refining;
}

/**
 * Sibling-retention bonus. Collect the parent-keys of every node in
 * the wanted-set: a deferred eviction whose node shares a parent with one of
 * these "still-wanted" siblings gets one extra window of grace, on the bet
 * that a flicker-orbit pulling one sibling will likely pull the others next.
 */
function buildWantedParentIds(
  wanted: ReadonlySet<string>,
  cloud: StreamingSource,
): Set<string> {
  const set = new Set<string>();
  for (const id of wanted) {
    const parentId = cloud.octree.store.get(id)?.record.parentId;
    if (parentId !== undefined) set.add(parentId);
  }
  return set;
}

/**
 * The ids of every node that has finer detail arriving inside its subtree.
 *
 * A resident node is "refined away" when the level below it is on its way in:
 * either it has itself left the wanted set while a finer descendant stayed in
 * it, or it is still wanted but a wanted descendant has not arrived yet and is
 * queued behind the budget. Both are the same situation from the eviction
 * policy's point of view — the points this node holds are the points the
 * refinement is waiting for — so both land in one set.
 *
 * This is the LOD-freeze exemption, and it is deliberately computed from the
 * live wanted set rather than from residency alone: a node is only released
 * early when there is real refinement to release it to, so eviction hysteresis
 * can never be the reason the scene stops refining.
 *
 * Exported so the seam has its own test: the eviction policy is only as good as
 * the flag it is handed, and an ancestor walk that silently marked nothing
 * would leave the exemption inert while every unit test still passed.
 */
export function buildRefinedAwayIds(
  wanted: ReadonlySet<string>,
  cloud: StreamingSource,
): Set<string> {
  const store = cloud.octree.store;
  const parentOf = parentLookupFromStore(store);
  // The wanted nodes, resolved once. The ancestor walk below asks "is this
  // ancestor itself wanted?", and only a wanted id that resolves to a node can
  // ever be an ancestor, so the resolved ids are the set to test against.
  const wantedNodes: StreamingNode[] = [];
  const wantedResolved = new Set<string>();
  for (const id of wanted) {
    const node = store.get(id);
    if (!node) continue;
    wantedNodes.push(node);
    wantedResolved.add(node.record.id);
  }

  const set = new Set<string>();
  for (const node of wantedNodes) {
    // A wanted node still on its way in supersedes every ancestor, because
    // those ancestors are what is holding the budget it needs. One that has
    // already arrived supersedes only the ancestors the selector has dropped.
    const pending = node.state !== 'resident';
    forEachAncestorId(node.record.id, parentOf, (ancestorId) => {
      if (pending || !wantedResolved.has(ancestorId)) set.add(ancestorId);
    });
  }
  return set;
}

/** Centre of a Box6 — used as a node's worldspace position proxy. */
function boxCentre(b: Box6): [number, number, number] {
  return [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
}

/**
 * The view-dependent streaming scheduler. Operates against the format-agnostic
 * {@link StreamingSource} interface — today's COPC implementation
 * ({@link StreamingPointCloud}) and tomorrow's EPT implementation both plug in
 * without any change to this class.
 */
export class StreamingScheduler {
  private readonly _cloud: StreamingSource;
  private readonly _decoder: ChunkDecoder<NodeDecodeMetadata>;
  private readonly _callbacks: SchedulerCallbacks;
  private readonly _localBounds = new Map<string, Box6>();
  /** The cloud's render origin, captured once for lazy bounds computation. */
  private _renderOrigin: [number, number, number] = [0, 0, 0];
  /** When this scheduler last ran, on the render loop's clock. */
  private _lastTickAtMs = 0;
  private readonly _queue: StreamingNode[] = [];
  private readonly _inFlight = new Map<string, AbortController>();
  private readonly _cache: CompressedChunkCache;

  private _pointBudget: number;
  private readonly _uploadQueue: GpuUploadQueue | undefined;
  private readonly _datasetId: string;
  private readonly _generationId = 0;
  private _maxConcurrent: number;
  /**
   * Reused per-tick to avoid the spread-clone of `view.cameraPosition`
   * on every scheduler tick. Null sentinel for "no previous frame yet";
   * once initialised, indices are mutated in place.
   */
  private _lastCameraPos: [number, number, number] | null = null;
  private _tick = 0;
  private _paused = false;
  private _lastTickMs = 0;
  private _lastVisible = 0;

  /** Per-node failures, for the retry cap and backoff. */
  private readonly _retries = new DecodeRetries();
  /**
   * Nodes refused by the first-admission ceiling (see
   * the device-aware first-admission ceiling). Held separately from
   * `_retries`, which counts transient decode errors that a retry can
   * clear: this refusal reads a declared count off an immutable hierarchy
   * record, so it is settled for the session and re-deciding it is waste.
   *
   * Kept, rather than derived from the `error` state each tick, because the
   * scoring pass reads it: a node nothing can admit must not go on holding a
   * slice of the point budget, or the selector spends the whole budget on it
   * and the admissible nodes underneath are never wanted. That is the
   * difference between refusing one node and blanking the viewer.
   */
  private readonly _refusedOversized = new Set<string>();

  /** Hysteresis state — node id → wall-clock deadline (ms) past which it may evict. */
  private readonly _deferredEvictAt = new Map<string, number>();
  /**
   * The same hysteresis for IN-FLIGHT decodes (fetching/decoding, not yet
   * resident). `_deferredEvictAt` only ever holds residents, so without this an
   * in-flight node that leaves the wanted set for a single tick was aborted
   * immediately and re-fetched from scratch — the budget-boundary thrash. Kept
   * separate from `_deferredEvictAt` so the resident eviction walk never sees a
   * non-resident id.
   */
  private readonly _inFlightGraceAt = new Map<string, number>();
  /** Nodes whose colour was narrowed as 8-bit before any chunk proved the
   *  file 16-bit; re-decoded once one does (see `_settleRgbDepth`). */
  private readonly _rgbEightBitIds = new Set<string>();
  private _rgbSixteenBit = false;
  /** Drawn or waiting nodes masked by a validity field, with the mask bits each uses. */
  private readonly _maskedIds = new Map<string, number>();
  /** The source's not-a-flag bits already applied to the drawn nodes. */
  private _notFlagBits = 0;
  private readonly _evictDeferMs: number;
  private readonly _memoryPressureRatio: number;
  /** Resolved thresholds handed to the pure eviction policy each pressure run. */
  private readonly _evictionHysteresis: EvictionHysteresis;
  private readonly _now: () => number;

  /** Smoothed linear camera velocity, world units per second. */
  private _velocitySmoothed = 0;
  /** Wall time of the previous `update` — for dt during smoothing. */
  private _lastUpdateTs: number | null = null;
  /**
   * First wall time the velocity dropped below the fast threshold, or
   * null. Seeded in the constructor using the injected clock so a
   * fresh scheduler enters its first update already considered stable
   * — first-paint runs with the full concurrent-decode quota instead
   * of the halved fast-path budget. `frameAll()`'s camera snap would
   * otherwise register as a huge velocity sample and force a 250 ms
   * STABLE_SETTLE_MS wait before the full budget unlocks.
   */
  private _stableSinceTs: number | null = null;
  /** Concurrent-decode budget applied at the last `update`. */
  private _effectiveMaxConcurrent: number;

  // Pressure adaptation — pressure-adaptation state machine.
  /** First wall time the resident/budget ratio crossed `PRESSURE_HIGH_RATIO`. */
  private _pressureHighSinceTs: number | null = null;
  /** First wall time the ratio dropped below `PRESSURE_LOW_RATIO`. */
  private _pressureLowSinceTs: number | null = null;
  /** Active depth-cap reduction (0 when not under pressure). */
  private _pressureDepthReduction = 0;

  // FPS-pressure adaptation state machine. The factor multiplies the
  // configured point budget + concurrent-decode quota; it ratchets DOWN
  // 15% per step after 2 s of sustained < 45 fps and UP 7.5% per step
  // after 5 s of sustained > 55 fps. Clamped to [0.5, 1.0] so a sustained
  // slow device settles at half budget rather than zero.
  /** First wall time the smoothed frame time crossed FPS_PRESSURE_HIGH_MS. */
  private _fpsLowSinceTs: number | null = null;
  /** First wall time the smoothed frame time dropped below FPS_PRESSURE_LOW_MS. */
  private _fpsHighSinceTs: number | null = null;
  /** Current point-budget / concurrent-decode multiplier from FPS pressure. */
  private _fpsBudgetFactor = 1.0;

  // stable-camera fast-path cache.
  /**
   * Camera position captured at the previous full rescore. Distinct from
   * `_lastCameraPos`, which is overwritten by the velocity tracker earlier
   * in `update()` and so cannot serve as a signature input by the time the
   * fast-path branch runs.
   */
  private _lastSigCameraPos: [number, number, number] | null = null;
  /** ViewProjection captured at the previous full rescore (16 numbers). */
  private _lastVP: Float64Array | null = null;
  /** Signature components captured at the previous full rescore. */
  private _lastSigDepthCap = -1;
  private _lastSigBudget = -1;
  private _lastSigPressureReduction = -1;
  // The FPS pressure factor scales the effective point budget (fpsAdjustedBudget),
  // so it MUST be part of the stable-camera signature — otherwise a stutter that
  // ratchets the factor down doesn't trim the resident set until the next camera
  // move or the 60-tick forced rescore (~seconds of lag under exactly the
  // GPU-bound case the back-off targets).
  private _lastSigFpsFactor = -1;
  /**
   * Phase + viewport aspect actually used by scoring, as of the last full
   * rescore. Both are scoring inputs now, so the stable-camera fast path must
   * treat a phase transition (or a resize that moves the centre metric) as a
   * signature change — a cached wanted set must never outlive a state the
   * score depends on. `0` records "aspect did not participate this tick",
   * which keeps a resize during a bias-free phase off the rescore path.
   */
  private _lastSigPhase: RefinementPhase | undefined = undefined;
  private _lastSigFocusAspect = 0;
  private _lastSigStoreSize = -1;
  /** Last full rescore's wanted set (reused while the signature stays equal). */
  private _lastWanted: ReadonlySet<string> | null = null;
  /**
   * Resident-stickiness strength, read once from the dev flags. 0 disables the
   * pass entirely and reproduces the plain greedy fill exactly, which is the
   * shipping default. 0.15 is a fifteen-percent score bonus: enough to hold a
   * slot against boundary noise, far too small to hold one against a genuinely
   * closer or coarser-and-cheaper node.
   */
  private readonly _stickyMargin: number;
  /** Point ceiling for the empty-viewer first-admission bypass (device-aware). */
  private readonly _firstAdmissionMaxPoints: number;
  /** Last full rescore's scored list (same lifecycle as `_lastWanted`). */
  private _lastScored: { node: StreamingNode; candidate: ScoredCandidate }[] | null = null;
  /** Tick index of the last full rescore — drives the periodic forced rescore. */
  private _lastFullRescoreTick = -FORCED_RESCORE_INTERVAL_TICKS;
  /** Cumulative full-rescore count exposed via {@link SchedulerStats}. */
  private _fullRescoreCount = 0;

  constructor(
    cloud: StreamingSource,
    decoder: ChunkDecoder<NodeDecodeMetadata>,
    callbacks: SchedulerCallbacks,
    budgets: StreamingBudgets,
    options: SchedulerOptions = {},
  ) {
    this._cloud = cloud;
    cloud.octree.sourceChanged = () => this.sourceChanged;
    this._decoder = decoder;
    this._callbacks = callbacks;
    this._uploadQueue = options.uploadQueue;
    this._datasetId = options.datasetId ?? 'default';
    this._pointBudget = budgets.pointBudget;
    this._maxConcurrent = budgets.maxConcurrentDecodes;
    this._effectiveMaxConcurrent = budgets.maxConcurrentDecodes;
    this._cache = new CompressedChunkCache(budgets.chunkCacheBytes);
    this._stickyMargin = Math.max(0, Math.min(1, options.stickyMargin ?? 0));
    this._firstAdmissionMaxPoints =
      options.firstAdmissionMaxPoints ?? DEFAULT_FIRST_ADMISSION_MAX_POINTS;
    this._evictDeferMs = options.evictDeferMs ?? DEFAULT_EVICT_DEFER_MS;
    this._memoryPressureRatio =
      options.memoryPressureRatio ?? DEFAULT_MEMORY_PRESSURE_RATIO;
    this._evictionHysteresis = resolveEvictionHysteresis({
      ...options.evictionHysteresis,
      triggerRatio: this._memoryPressureRatio,
    });
    this._now = options.now ?? nowMs;
    // Seed the stable-since timestamp with the injected clock so a
    // fresh scheduler's first tick already meets the STABLE_SETTLE_MS
    // requirement and first-paint gets the full concurrent-decode
    // quota. Tests that inject a custom clock get the same treatment.
    this._stableSinceTs = this._now();
    // Pre-warm each ALREADY-KNOWN node's bounds in local render space
    // (world − origin). This is an optimisation only: `_localBoundsFor`
    // computes and caches any node discovered later, because both COPC
    // hierarchy pages and the progressive EPT hierarchy keep ingesting
    // nodes AFTER this constructor runs. Treating this loop as the one
    // source of bounds silently blanked whole datasets: a node without an
    // entry scored 0 (culled) forever, so a scan whose hierarchy arrived
    // after attach — the common case on a cold connection — never
    // streamed a single point, with no error anywhere.
    this._renderOrigin = [cloud.renderOrigin[0], cloud.renderOrigin[1], cloud.renderOrigin[2]];
    for (const node of cloud.octree.nodes()) {
      this._localBoundsFor(node);
      if (node.record.refine === 'replace') this._hasReplace = true;
    }
  }

  /**
   * Whether any node in this source refines by REPLACE. Set once at
   * construction from the fully-known tileset tree (a tileset walks its whole
   * hierarchy upfront; COPC/EPT ingest additive nodes only, so a node arriving
   * later is never replacing). Gates the per-tick replace-frontier work to
   * nothing for every additive source.
   */
  private _hasReplace = false;
  /** The last replace-frontier hidden set, to emit only on a real change. */
  private _lastHiddenKey = '\0';
  /** Residency version and store size the frontier was last computed from. */
  private _frontierResidency = -1;
  private _frontierStoreSize = -1;

  /**
   * A node's bounds in local render space, computed on first use and cached.
   * Lazy so nodes ingested after construction (lazy COPC hierarchy pages,
   * the progressive EPT walk) are scoreable the moment they appear.
   */
  private _localBoundsFor(node: StreamingNode): Box6 {
    // Held on the node too, so the per-rescore read skips the id lookup.
    if (node.localBoxOwner === this) return node.localBox!;
    const id = node.record.id;
    let box = this._localBounds.get(id);
    if (!box) {
      const [rx, ry, rz] = this._renderOrigin;
      const b = node.record.bounds;
      box = [b[0] - rx, b[1] - ry, b[2] - rz, b[3] - rx, b[4] - ry, b[5] - rz];
      this._localBounds.set(id, box);
    }
    node.localBox = box;
    node.localBoxOwner = this;
    return box;
  }

  /** Apply new point and concurrency budgets (a quality-preset change). */
  setBudgets(
    budgets: Pick<StreamingBudgets, 'pointBudget' | 'maxConcurrentDecodes'>,
  ): void {
    this._pointBudget = budgets.pointBudget;
    this._maxConcurrent = budgets.maxConcurrentDecodes;
    // A read that finishes before the next tick dispatches with these slots.
    this._effectiveMaxConcurrent = Math.min(this._effectiveMaxConcurrent, this._maxConcurrent);
    // A budget change invalidates `_lastWanted` even if every other input
    // is bit-equal — the signature check picks this up via `_lastSigBudget`
    // anyway, but invalidating here makes the intent explicit and protects
    // against future signature-component additions that might skip the
    // budget field.
    this._lastWanted = null;
    this._lastScored = null;
  }

  /** Drop every cached compressed chunk. */
  clearCache(): void {
    this._cache.clear();
  }

  /** Compressed-chunk cache usage — for the streaming panel and diagnostics. */
  cacheStats(): {
    byteSize: number;
    count: number;
    maxBytes: number;
    hits: number;
    misses: number;
    evictions: number;
  } {
    return {
      byteSize: this._cache.byteSize,
      count: this._cache.count,
      maxBytes: this._cache.maxBytes,
      hits: this._cache.hits,
      misses: this._cache.misses,
      evictions: this._cache.evictions,
    };
  }

  /** Pause streaming — no new work is scheduled or dispatched. */
  pause(): void {
    this._paused = true;
  }

  /** Resume streaming. */
  resume(): void {
    this._paused = false;
  }

  /** Whether streaming is currently paused. */
  get paused(): boolean {
    return this._paused;
  }

  /** Live counters for the diagnostics overlay. */
  /**
   * Whether the scheduler is due to run at this time, recording it if so.
   *
   * The cadence is elapsed time rather than a frame count, so a 144 Hz panel
   * no longer runs the scheduler nearly two and a half times as often as a
   * 60 Hz one on the same scan. `schedulerCadence` holds the bands and the
   * reasoning; the state lives here because this is what is being paced.
   */
  tickDue(nowMs: number, phase: RefinementPhase, wake: WakeReason | null = null): boolean {
    if (!shouldTick({ nowMs, lastTickMs: this._lastTickAtMs, phase, wake })) return false;
    this._lastTickAtMs = nowMs;
    return true;
  }

  /**
   * Whether the idle heartbeat should tick at this time, recording it if so.
   * The heartbeat keeps streaming flowing while the render loop sleeps; while
   * frames are ticking the scheduler it would only add ticks on top of them,
   * so it stands down when any tick ran within `intervalMs`. Its own ticks go
   * through the same timestamp, so the frame cadence counts them too.
   */
  heartbeatDue(nowMs: number, intervalMs: number): boolean {
    const elapsed = nowMs - this._lastTickAtMs;
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < intervalMs) return false;
    this._lastTickAtMs = nowMs;
    return true;
  }

  /**
   * Is the resident set over the point budget's pressure ratio?
   *
   * The eviction branch below asks this, and so does anything outside the
   * scheduler that has to know the session is short of room. One expression
   * rather than two: a second reader with its own comparison would eventually
   * disagree with the one that actually evicts, and the disagreement would
   * show as a subsystem standing down while the scheduler says there is room,
   * or the reverse.
   */
  underMemoryPressure(): boolean {
    const store = this._cloud.octree.store;
    return (
      store.residentPointCount + store.decodedPendingPointCount
      > this._pointBudget * this._memoryPressureRatio
    );
  }

  stats(): SchedulerStats {
    // O(1) queued count from the store's maintained counter — no per-call
    // octree walk. `_shouldRenderFrame` polls this every animation frame
    // while a streaming cloud exists, so the walk used to run each frame
    // even while idle, partly defeating the idle-render throttle.
    return {
      visible: this._lastVisible,
      queued: this._cloud.octree.store.queuedCount,
      loading: this._inFlight.size,
      lastTickMs: this._lastTickMs,
      cameraVelocity: this._velocitySmoothed,
      isStable: this._isStable(this._now()),
      effectiveMaxConcurrent: this._effectiveMaxConcurrent,
      pressureDepthReduction: this._pressureDepthReduction,
      fpsBudgetFactor: this._fpsBudgetFactor,
      fullRescoreCount: this._fullRescoreCount,
    };
  }

  /**
   * Node-state counts over the LAST rescore's wanted set — the facts
   * {@link evaluateRefinementReadiness} turns into a readiness verdict. Measured
   * over the wanted set, not globally, so a node held resident by eviction
   * hysteresis after leaving the view cannot vote readiness for the view. Before
   * the first cull the wanted set is null and every count is 0, which the
   * evaluator reads as `'unknown'` (its refusal rule), never `'settled'`.
   */
  readinessFacts(): SchedulerReadinessFacts {
    const store = this._cloud.octree.store;
    const wanted = this._lastWanted;
    let residentCount = 0;
    let inFlightCount = 0;
    let queuedCount = 0;
    let decodedPendingCount = 0;
    let failedCount = 0;
    if (wanted) {
      for (const id of wanted) {
        const node = store.get(id);
        if (!node) continue;
        switch (node.state) {
          case 'resident': residentCount++; break;
          case 'loading': inFlightCount++; break;
          case 'queued': queuedCount++; break;
          case 'decoded': decodedPendingCount++; break;
          case 'error': failedCount++; break;
          default: break; // 'unloaded' — not yet requested, counts against the denominator
        }
      }
    }
    return {
      wantedCount: wanted ? wanted.size : 0,
      residentCount,
      inFlightCount,
      queuedCount,
      decodedPendingCount,
      failedCount,
    };
  }

  /**
   * One flat streaming-diagnostics snapshot, assembled from the SAME readiness
   * facts the phase machine acted on and the live store / cache counters. The
   * decode-retry total sums the live `_retries` counts; the GPU-upload
   * queue depth and byte backlog come from the attached `_uploadQueue`, or read
   * as null when no queue is attached. Generation id and resident decoded bytes
   * stay unset — the scheduler totals neither — so the record reports them as
   * null and names them under `unavailable` rather than estimating. This is the
   * canonical numbers source for the debug overlay and a diagnostics export —
   * neither has to re-derive the same metrics.
   */
  diagnostics(): StreamingDiagnostics {
    const facts = this.readinessFacts();
    const store = this._cloud.octree.store;
    const s = this.stats();
    const c = this.cacheStats();
    const uploadQueue = this._uploadQueue;
    return buildStreamingDiagnostics(facts, evaluateRefinementReadiness(facts), {
      knownNodes: store.counts().known,
      visibleNodes: s.visible,
      residentPoints: store.residentPointCount,
      decodedPendingPoints: store.decodedPendingPointCount,
      pointBudget: this._pointBudget,
      lastTickMs: s.lastTickMs,
      cameraVelocity: s.cameraVelocity,
      cameraStable: s.isStable,
      effectiveMaxConcurrent: s.effectiveMaxConcurrent,
      pressureDepthReduction: s.pressureDepthReduction,
      fpsBudgetFactor: s.fpsBudgetFactor,
      ...this._deferral(),
      fullRescoreCount: s.fullRescoreCount,
      cacheBytes: c.byteSize,
      cacheEntries: c.count,
      cacheMaxBytes: c.maxBytes,
      cacheHits: c.hits,
      cacheMisses: c.misses,
      cacheEvictions: c.evictions,
      decodeRetryCount: this._retries.failedAttempts,
      uploadPendingNodes: uploadQueue?.pendingCount,
      uploadPendingBytes: uploadQueue?.pendingBytes,
    });
  }

  /**
   * What the last selection left out and what limited it, read from the cached
   * selection. Empty while there is none.
   */
  private _deferral(): { deferredNodes?: number; deferralReason?: DeferralReason } {
    if (!this._lastScored || !this._lastWanted) return {};
    const deferredNodes = this._lastScored.length - this._lastWanted.size;
    const phase = this._lastSigPhase;
    let deferralReason: DeferralReason = 'point-target';
    if (deferredNodes === 0) deferralReason = 'none';
    else if (phase !== undefined && phaseSelectionFactor(phase) < 1) deferralReason = 'refinement';
    else if (this._lastSigFpsFactor < 1) deferralReason = 'frame-rate';
    return { deferredNodes, deferralReason };
  }

  /** Whether the camera has settled long enough for full-detail refinement. */
  private _isStable(nowTs: number): boolean {
    return (
      this._velocitySmoothed <= VELOCITY_FAST_THRESHOLD &&
      this._stableSinceTs !== null &&
      nowTs - this._stableSinceTs >= STABLE_SETTLE_MS
    );
  }

  /** A node's local-space bounds. */
  localBoundsOf(id: string): Box6 | undefined {
    return this._localBounds.get(id);
  }

  /**
   * Run one scheduling pass: cull, score, select within budget, evict the
   * surplus, enqueue the missing, and dispatch decodes.
   */
  update(view: SchedulerView): void {
    if (this._paused) return;
    const startedAt = nowMs();
    this._tick++;
    this._withdrawFlags();
    this._withdrawNarrowColour();

    // Smoothed camera-motion awareness. The raw position
    // delta over wall-clock dt gives a velocity in world units per second
    // (time-independent of tick cadence). An EWMA absorbs frame-to-frame
    // jitter, then drives both `depthCapForVelocity` (already coarse-first
    // under motion) and the concurrent-decode budget.
    const wallNow = this._now();
    const dtSec =
      this._lastUpdateTs !== null
        ? Math.max(0.001, (wallNow - this._lastUpdateTs) / 1000)
        : 0.1;
    this._lastUpdateTs = wallNow;
    const rawVelocity = this._lastCameraPos
      ? distance(view.cameraPosition, this._lastCameraPos) / dtSec
      : 0;
    const alpha = Math.min(1, dtSec / VELOCITY_EWMA_TAU_S);
    this._velocitySmoothed =
      this._velocitySmoothed * (1 - alpha) + rawVelocity * alpha;
    // Reuse the array instead of spread-cloning every tick.
    if (this._lastCameraPos === null) {
      this._lastCameraPos = [view.cameraPosition[0], view.cameraPosition[1], view.cameraPosition[2]];
    } else {
      this._lastCameraPos[0] = view.cameraPosition[0];
      this._lastCameraPos[1] = view.cameraPosition[1];
      this._lastCameraPos[2] = view.cameraPosition[2];
    }

    // Hysteresis on the "stable" transition — we only resume full-detail
    // refinement after staying below the threshold for the settle window.
    if (this._velocitySmoothed <= VELOCITY_FAST_THRESHOLD) {
      this._stableSinceTs ??= wallNow;
    } else {
      this._stableSinceTs = null;
    }
    const stable = this._isStable(wallNow);
    this._effectiveMaxConcurrent = stable
      ? this._maxConcurrent
      : Math.max(1, Math.floor(this._maxConcurrent * FAST_CONCURRENCY_FACTOR));

    // Pressure adaptation — pressure adaptation. Sample the resident/budget ratio and
    // run the high → low → high hysteresis state machine. Holding past the
    // 90 % threshold for ≥ 1 s lowers target depth by one; falling below
    // 70 % for ≥ 2 s restores it. The band between the two ratios is the
    // anti-oscillation zone — neither edge fires.
    const ratio =
      this._pointBudget > 0
        ? this._cloud.octree.store.residentPointCount / this._pointBudget
        : 0;
    if (ratio > PRESSURE_HIGH_RATIO) {
      this._pressureHighSinceTs ??= wallNow;
      this._pressureLowSinceTs = null;
      if (
        this._pressureDepthReduction === 0 &&
        wallNow - this._pressureHighSinceTs >= PRESSURE_HIGH_HOLD_MS
      ) {
        this._pressureDepthReduction = PRESSURE_DEPTH_REDUCTION;
      }
    } else if (ratio < PRESSURE_LOW_RATIO) {
      this._pressureLowSinceTs ??= wallNow;
      this._pressureHighSinceTs = null;
      if (
        this._pressureDepthReduction > 0 &&
        wallNow - this._pressureLowSinceTs >= PRESSURE_LOW_HOLD_MS
      ) {
        this._pressureDepthReduction = 0;
      }
    } else {
      // In the hysteresis band — neither edge advances. Keep current state
      // and pause both timers so a brief excursion past a threshold has to
      // re-arm from scratch on its next entry.
      this._pressureHighSinceTs = null;
      this._pressureLowSinceTs = null;
    }

    // FPS-pressure adaptation. Same shape as memory pressure above —
    // hysteresis timers + per-step ratchet — but driven by the smoothed
    // frame time the viewer supplies. Sustained < 45 fps ratchets the
    // FPS budget factor DOWN 15 %; sustained > 55 fps ratchets it UP 7.5 %.
    // Steps stack: a slow device can ratchet down across multiple 2 s
    // windows, so its steady-state factor drifts toward the floor. The
    // factor multiplies the configured point budget + concurrent-decode
    // quota uniformly — fewer resident points, fewer in-flight decodes,
    // both moving together because the bottleneck is either GPU or
    // main-thread decode contention and either way the cure is the same:
    // ask the streamer for less.
    //
    // Without a viewer-supplied frame time (older callers, tests that
    // don't feed it), the factor stays at its current value — no random
    // drift in either direction.
    const frameMs = view.frameTimeMs;
    if (typeof frameMs === 'number' && frameMs > 0) {
      if (frameMs > FPS_PRESSURE_HIGH_MS) {
        // Sustained slow — start the low-fps timer.
        this._fpsLowSinceTs ??= wallNow;
        this._fpsHighSinceTs = null;
        if (
          wallNow - this._fpsLowSinceTs >= FPS_PRESSURE_HIGH_HOLD_MS &&
          this._fpsBudgetFactor > FPS_BUDGET_FLOOR
        ) {
          this._fpsBudgetFactor = Math.max(
            FPS_BUDGET_FLOOR,
            this._fpsBudgetFactor - FPS_PRESSURE_STEP_DOWN,
          );
          // Re-arm the timer — next 2 s window earns the next step.
          this._fpsLowSinceTs = wallNow;
        }
      } else if (frameMs < FPS_PRESSURE_LOW_MS) {
        // Sustained smooth — start the high-fps recovery timer.
        this._fpsHighSinceTs ??= wallNow;
        this._fpsLowSinceTs = null;
        if (
          wallNow - this._fpsHighSinceTs >= FPS_PRESSURE_LOW_HOLD_MS &&
          this._fpsBudgetFactor < 1.0
        ) {
          this._fpsBudgetFactor = Math.min(
            1.0,
            this._fpsBudgetFactor + FPS_PRESSURE_STEP_UP,
          );
          this._fpsHighSinceTs = wallNow;
        }
      } else {
        // In the smooth-band (45–55 fps). Hold current factor + pause
        // both timers so a brief in-band visit doesn't disturb either
        // direction of adaptation.
        this._fpsLowSinceTs = null;
        this._fpsHighSinceTs = null;
      }
    }

    // Apply the FPS budget factor to the live decode-concurrency budget.
    // It composes with the camera-motion fast-path halving — if the user
    // is moving fast AND the device is FPS-pressed, both reductions
    // multiply.
    this._effectiveMaxConcurrent = Math.max(
      1,
      Math.floor(this._effectiveMaxConcurrent * this._fpsBudgetFactor),
    );

    const depthCap = depthCapForVelocity(
      BASE_DEPTH_CAP - this._pressureDepthReduction,
      this._velocitySmoothed,
    );
    const store = this._cloud.octree.store;

    // A node queued last tick is reconsidered fresh — reset it to unloaded.
    // Runs every tick regardless of fast-path, so it walks the maintained
    // queued SET (a handful of nodes), not the whole 28 k-node hierarchy via
    // `nodes()` — which allocated a throwaway 28 k-element array every tick
    // and re-scanned every node to find the few `queued` ones. Set deletion
    // during `for...of` is spec-safe (`setState`→`unloaded` removes from the
    // queued set, which is the set being iterated).
    for (const node of store.queuedNodes()) {
      store.setState(node, 'unloaded');
    }

    // P6 refinement phase (optional). The phase sets how much of the point
    // budget the wanted-set selection may spend this tick, and — during
    // `center-refine` only — a bounded centre bias on within-level ordering.
    // Neither touches the admission ceiling, the decode ceiling, the GPU
    // ceiling or the cache capacity: this is arrival ORDER and how many nodes
    // are asked for, nothing else.
    const phase = view.refinementPhase;
    const focusStrength = phase === undefined ? 0 : phaseFocusStrength(phase);
    const selectionFactor = phase === undefined ? 1 : phaseSelectionFactor(phase);
    const viewportW = view.viewportWidthPx;
    const viewportH = view.viewportHeightPx;
    const focusUsable =
      focusStrength > 0 &&
      typeof viewportW === 'number' &&
      typeof viewportH === 'number' &&
      Number.isFinite(viewportW) &&
      Number.isFinite(viewportH) &&
      viewportW > 0 &&
      viewportH > 0;
    // 0 = "the centre metric did not read the viewport this tick".
    const focusAspect = focusUsable ? (viewportW as number) / (viewportH as number) : 0;

    // stable-camera fast path. If the scheduling
    // signature is bit-identical to last tick's AND the periodic forced
    // rescore isn't due, reuse the cached `_lastScored` and `_lastWanted`.
    // The eviction, enqueue, and dispatch paths below still run because
    // they depend on wall time and node-state mutations that are
    // independent of the signature.
    const sigMatches =
      this._lastVP !== null &&
      this._lastSigCameraPos !== null &&
      this._lastWanted !== null &&
      this._lastScored !== null &&
      vpMatches(this._lastVP, view.viewProjection) &&
      view.cameraPosition[0] === this._lastSigCameraPos[0] &&
      view.cameraPosition[1] === this._lastSigCameraPos[1] &&
      view.cameraPosition[2] === this._lastSigCameraPos[2] &&
      depthCap === this._lastSigDepthCap &&
      this._pointBudget === this._lastSigBudget &&
      this._pressureDepthReduction === this._lastSigPressureReduction &&
      this._fpsBudgetFactor === this._lastSigFpsFactor &&
      phase === this._lastSigPhase &&
      focusAspect === this._lastSigFocusAspect &&
      // The store keeps growing while hierarchy loads (lazy COPC pages, the
      // progressive EPT walk) — a new node must invalidate the cached wanted
      // set even under a perfectly still camera, or it can't stream until the
      // next forced rescore.
      store.size === this._lastSigStoreSize;
    const forceRescore =
      this._tick - this._lastFullRescoreTick >= FORCED_RESCORE_INTERVAL_TICKS;

    let scored: { node: StreamingNode; candidate: ScoredCandidate }[];
    let wanted: ReadonlySet<string>;

    if (sigMatches && !forceRescore) {
      // Fast path — every input to scoring is bit-equal to last tick.
      scored = this._lastScored as { node: StreamingNode; candidate: ScoredCandidate }[];
      wanted = this._lastWanted as ReadonlySet<string>;
    } else {
      const planes = frustumPlanesFromViewProjection(view.viewProjection, view.reversedDepth);
      // Score every visible node.
      const freshScored: { node: StreamingNode; candidate: ScoredCandidate }[] = [];
      // Walk the store's zero-allocation node iterator rather than `nodes()`,
      // which materialises a 28 k-element array on every rescore.
      const refused = this._refusedOversized.size > 0 ? this._refusedOversized : null;
      for (const node of store.iterate()) {
        // A node the admission ceiling refused can never become resident, so
        // it must not be scored: a candidate in the list takes budget in
        // `selectWithinBudget`, and the coarsest node takes it first.
        if (refused?.has(node.record.id)) continue;
        const box = this._localBoundsFor(node);
        let score = 0;
        if (boxInFrustum(box, planes)) {
          score = nodeScore({
            bounds: box,
            depth: node.record.depth,
            cameraPos: view.cameraPosition,
            depthCap,
            focusStrength: focusUsable ? focusStrength : 0,
            viewProjection: focusUsable ? view.viewProjection : undefined,
            viewportWidthPx: viewportW,
            viewportHeightPx: viewportH,
          });
        }
        node.score = score;
        if (score > 0) {
          node.lastUsedTick = this._tick;
          freshScored.push({
            node,
            candidate: { id: node.record.id, pointCount: node.record.pointCount, score },
          });
        }
      }
      this._lastVisible = freshScored.length;
      freshScored.sort((a, b) => b.candidate.score - a.candidate.score);
      // Apply the FPS budget factor here — the candidate selection sees
      // the reduced budget directly, so a slow device naturally keeps
      // fewer nodes resident. The factor multiplies in [0.5, 1.0] and
      // composes with the memory pressure adapter (depth cap reduction)
      // that runs independently on the resident-set side.
      // The phase factor rides here with the FPS factor: both scale only the
      // SELECTION target, never any ceiling.
      const fpsAdjustedBudget = Math.max(
        1,
        Math.floor(this._pointBudget * this._fpsBudgetFactor * selectionFactor),
      );
      // Resident stickiness (opt-in). A node already on screen keeps a small
      // bonus so score noise at the budget boundary cannot bump it out and pay
      // an evict → re-decode → re-fade cycle for nothing. The exemption is what
      // makes that safe: any candidate with a finer candidate beneath it is
      // refinement's own target, so it competes on its raw score and LOD cannot
      // freeze. Off by default; flicker is not observable from Node, so this
      // stays behind `?stickiness=on` until a browser run on a streamed cloud
      // shows it settling the pulsing without stalling refinement.
      const sticky = this._stickyMargin > 0;
      const freshWanted = selectWithinBudget(
        freshScored.map((s) => s.candidate),
        fpsAdjustedBudget,
        sticky
          ? {
              resident: residentIdSet(store),
              refining: buildRefiningCandidateIds(freshScored, parentLookupFromStore(store)),
              stickyMargin: this._stickyMargin,
            }
          : {},
      );
      scored = freshScored;
      wanted = freshWanted;

      // Cache the inputs and outputs for the next tick's fast-path check.
      this._lastVP ??= new Float64Array(16);
      copyVp(view.viewProjection, this._lastVP);
      // Reuse the cached tuple instead of allocating a fresh one each rescore.
      if (this._lastSigCameraPos === null) {
        this._lastSigCameraPos = [
          view.cameraPosition[0],
          view.cameraPosition[1],
          view.cameraPosition[2],
        ];
      } else {
        this._lastSigCameraPos[0] = view.cameraPosition[0];
        this._lastSigCameraPos[1] = view.cameraPosition[1];
        this._lastSigCameraPos[2] = view.cameraPosition[2];
      }
      this._lastSigDepthCap = depthCap;
      this._lastSigBudget = this._pointBudget;
      this._lastSigPressureReduction = this._pressureDepthReduction;
      this._lastSigFpsFactor = this._fpsBudgetFactor;
      this._lastSigPhase = phase;
      this._lastSigFocusAspect = focusAspect;
      this._lastSigStoreSize = store.size;
      this._lastScored = freshScored;
      this._lastWanted = freshWanted;
      this._lastFullRescoreTick = this._tick;
      this._fullRescoreCount += 1;
    }

    // Hysteresis-aware eviction. A resident node that left
    // the wanted-set is kept for `_evictDeferMs` before its mesh is dropped:
    // a quick camera flick or oscillating frustum no longer thrashes nodes
    // through the load → evict → reload cycle, and the compressed-chunk
    // cache keeps the data warm in case the camera returns. We reuse
    // `wallNow` here so every eviction-clock decision within a single tick
    // shares one consistent timestamp.
    const nowTs = wallNow;
    const residents = store.resident();
    const protection = buildAncestorProtection(residents, parentLookupFromStore(store));
    // Sibling-retention bonus. Children of a wanted parent get a
    // retention bonus over orphan deferred nodes.
    const wantedParentIds = buildWantedParentIds(wanted, this._cloud);

    for (const node of residents) {
      const id = node.record.id;
      if (wanted.has(id)) {
        // Wanted again — clear any pending eviction so it stays resident.
        this._deferredEvictAt.delete(id);
      } else if (!this._deferredEvictAt.has(id)) {
        // Newly unwanted — start the hysteresis countdown.
        this._deferredEvictAt.set(id, nowTs + this._evictDeferMs);
      }
    }

    // Hierarchy-aware lapsed eviction. Walk every deferred entry:
    //   1. drop dead / no-longer-resident entries from the map;
    //   2. parent-protection — children must evict before their parents;
    //   3. sibling-retention — a node whose sibling is still wanted gets
    //      one more window of grace;
    //   4. collect the remaining lapsed nodes and hand them to the eviction
    //      policy, which drops them in priority order but ONLY while the
    //      resident set is over its budget.
    //
    // Step 4 used to drop every lapsed node unconditionally, and that was the
    // larger half of the churn a real navigation pays: the camera leaves a
    // region, the window lapses, the node is dropped and re-decoded and
    // re-faded when the camera comes back, and the resident set had room for
    // it the whole time. Keeping what fits is free; dropping it is not.
    const lapsed: EvictionCandidate[] = [];
    // Iterate the Map directly — JS spec guarantees that deletes during
    // `for...of` on a Map are safe. The previous `[...map.keys()]` snapshot
    // allocated a throwaway array every tick.
    for (const [id, deadline] of this._deferredEvictAt) {
      if (nowTs < deadline) continue;
      const node = store.get(id);
      if (node?.state !== 'resident') {
        this._deferredEvictAt.delete(id);
        continue;
      }
      if (protection.has(node.record.id)) {
        // Parent of a resident — reschedule one window. The child eviction
        // on a later tick frees the parent for eviction *then*.
        //
        // No refined-away exemption is needed here, and adding one would have
        // been unreachable code. An entry only exists in this map while the
        // node is NOT wanted, and the selector is strictly coarse-first over a
        // nested hierarchy, so a node the selector has dropped can never have a
        // descendant it still wants. The exemption belongs on the pressure
        // path, where a node IS wanted and the level below it is still on the
        // way in.
        this._deferredEvictAt.set(id, nowTs + this._evictDeferMs);
        continue;
      }
      const parentId = node.record.parentId;
      if (parentId !== undefined && wantedParentIds.has(parentId)) {
        // Sibling still wanted — keep it warm for one more window.
        this._deferredEvictAt.set(id, nowTs + this._evictDeferMs);
        continue;
      }
      const centre = boxCentre(this._localBoundsFor(node));
      lapsed.push({
        id,
        pointCount: node.residentPointCount,
        depth: node.record.depth,
        distance: distance(centre, view.cameraPosition),
        visible: node.score > 0,
        // Everything here has been out of the selection for a whole defer
        // window. A node the selector dropped cannot have a descendant it still
        // wants, because the selector is strictly coarse-first over a nested
        // hierarchy, so nothing in this list is being refined away.
        wanted: false,
        supersededByFiner: false,
        residentSinceMs: node.residentSinceMs,
      });
    }
    for (const id of selectLapsedEvictions(
      lapsed,
      store.residentPointCount,
      this._pointBudget,
    )) {
      const node = store.get(id);
      if (node?.state !== 'resident') continue;
      // Cache hysteresis (hysteresis): bump the compressed chunk so a quick
      // camera return finds it warm.
      this._cache.touch(id);
      this._evict(node);
      this._deferredEvictAt.delete(id);
    }

    // Memory-pressure eviction, planned by `evictionPolicy`.
    //
    // The old shape of this pass walked the deferred map in deadline order and
    // released all the way down to 1.0 × the budget. Both halves fed the
    // budget-boundary flicker: it could take a node that had left the wanted
    // set for a single tick of score noise and was about to be wanted again,
    // and each run cut a third of the resident set that the very next
    // selection asked back. The plan replaces the ordering with one that reads
    // the node's actual situation — superseded, out of frustum, in view but
    // unselected, on screen — and releases only into the hysteresis band.
    //
    // The old non-protected-before-protected split is subsumed rather than
    // dropped: an ancestor of a resident node that the selector still wants
    // ranks last in the plan anyway, and one it no longer wants while the
    // level below is arriving ranks first, which is the case the split existed
    // to approximate.
    if (this.underMemoryPressure()) {
      // The one input that costs a walk of the wanted set. Built here rather
      // than per tick, because this branch is the only reader and it is cold:
      // a settled camera inside the hysteresis band never pays for it.
      const refinedAwayIds = buildRefinedAwayIds(wanted, this._cloud);
      const candidates: EvictionCandidate[] = [];
      for (const node of store.residentNodes()) {
        const centre = boxCentre(this._localBoundsFor(node));
        candidates.push({
          id: node.record.id,
          pointCount: node.residentPointCount,
          depth: node.record.depth,
          distance: distance(centre, view.cameraPosition),
          // `score` is this tick's cull result: > 0 means inside the frustum.
          // On the stable-camera fast path it is the previous rescore's value,
          // which is the same answer, because the camera has not moved.
          visible: node.score > 0,
          wanted: wanted.has(node.record.id),
          supersededByFiner: refinedAwayIds.has(node.record.id),
          residentSinceMs: node.residentSinceMs,
        });
      }
      const plan = planEviction({
        candidates,
        residentPointCount: store.residentPointCount,
        pointBudget: this._pointBudget,
        nowMs: nowTs,
        hysteresis: this._evictionHysteresis,
      });
      for (const id of plan.evict) {
        const node = store.get(id);
        if (node?.state !== 'resident') {
          this._deferredEvictAt.delete(id);
          continue;
        }
        // cache hysteresis — keep the chunk warm post-eviction.
        this._cache.touch(id);
        this._evict(node);
        this._deferredEvictAt.delete(id);
      }
    }

    // Cancel in-flight decodes for nodes that left the working set — but keep
    // them fetching through the SAME hysteresis window residents get (a quick
    // camera flick, or one tick of score noise at the budget boundary, can want
    // them back before they finish). Aborting on the first unwanted tick threw
    // the in-progress chunk away and re-fetched from scratch next tick — the
    // boundary thrash. Grant a grace window, and only abort once it lapses.
    for (const [id, controller] of this._inFlight) {
      if (wanted.has(id)) {
        this._inFlightGraceAt.delete(id);
        continue;
      }
      const deadline = this._inFlightGraceAt.get(id);
      if (deadline === undefined) {
        this._inFlightGraceAt.set(id, nowTs + this._evictDeferMs);
      } else if (nowTs >= deadline) {
        controller.abort();
        streamMarks()?.end(controller.signal, 'cancellation');
        this._inFlightGraceAt.delete(id);
      }
    }

    // Enqueue wanted nodes that are not already resident, loading, or waiting
    // on the upload queue. `decoded` means the points exist and a commit is
    // pending; re-enqueueing one would decode it a second time and hand the
    // queue two items for the same node. Only reachable with an upload queue
    // attached, which is why nothing has hit it yet.
    // `wanted` is drawn from `scored` (a prefix of it, or a subset when
    // stickiness reorders), so the walk stops once every wanted id is seen.
    const marks = streamMarks();
    const waited = marks && this._queue.slice();
    this._queue.length = 0;
    let wantedSeen = 0;
    for (const { node } of scored) {
      if (wantedSeen === wanted.size) break;
      if (!wanted.has(node.record.id)) continue;
      wantedSeen++;
      if (
        node.state !== 'resident' &&
        node.state !== 'loading' &&
        node.state !== 'decoded'
      ) {
        // A permanently-failing node stays terminally `error` once it has
        // exhausted its retries or is still inside its backoff window — skip
        // it so it neither storms the decoder nor pins the busy signal.
        if (node.state === 'error' && !this._retries.eligible(node.record.id, wallNow)) {
          continue;
        }
        store.setState(node, 'queued');
        marks?.demand(node);
        this._queue.push(node);
      }
    }
    // A node that waited and is not asked for this time.
    for (const node of waited ?? []) if (node.state === 'unloaded') marks!.end(node, 'cancellation');

    this._dispatch();
    this._emitReplaceFrontier();
    this._lastTickMs = nowMs() - startedAt;
    this._callbacks.onTick?.(this._lastTickMs);
    this._callbacks.onChange?.();
  }

  /**
   * Recompute the replace frontier from the current resident set and hand the
   * renderer the ids to hide, but only for a source that actually contains a
   * replacing node and only when the set changed since the last tick. An
   * additive source never reaches the body, so it pays a single boolean per
   * tick and its meshes are never touched.
   */
  private _emitReplaceFrontier(): void {
    if (!this._hasReplace) return;
    // The frontier reads only residency and the hierarchy: unchanged since the
    // last pass, it is the same set, so skip the whole-store walk.
    const store = this._cloud.octree.store;
    if (store.residencyVersion === this._frontierResidency && store.size === this._frontierStoreSize) return;
    this._frontierResidency = store.residencyVersion;
    this._frontierStoreSize = store.size;
    const nodes = store.all().map((node) => ({
      id: node.record.id,
      refine: node.record.refine,
      resident: node.state === 'resident',
      childIds: node.childIds,
      parentId: node.record.parentId,
    }));
    const hidden = computeReplaceHidden(nodes);
    // Emit only on a real change: an ordered key of the hidden ids is cheap
    // next to re-touching every mesh's visibility each tick.
    const key = [...hidden].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(' ');
    if (key === this._lastHiddenKey) return;
    this._lastHiddenKey = key;
    this._callbacks.onFrontierChanged?.(hidden);
  }

  /** Nodes that used up their tries. They stay missing until {@link retryFailed}. */
  get exhaustedNodeCount(): number {
    return this._retries.exhaustedCount;
  }

  /** Those of {@link exhaustedNodeCount} that decoded and could not be drawn. */
  get undrawnNodeCount(): number {
    return this._retries.exhaustedDrawCount;
  }

  /** Whether a node used up its tries because the file on the server changed. */
  get sourceChanged(): boolean { return this._retries.sourceChanged; }

  /**
   * Give every failed node its tries back, so the next `update` requests the
   * ones the view wants. After `stop` there is no failure on record and this
   * does nothing. A node refused for its size stays refused.
   */
  retryFailed(): void {
    const store = this._cloud.octree.store;
    this._decoder.retryRequested?.();
    for (const id of this._retries.clear()) {
      const node = store.get(id);
      if (node?.state === 'error') store.setState(node, 'unloaded');
    }
  }

  /** The current point budget — used by the streaming benchmark for the refined-stable threshold. */
  get pointBudget(): number {
    return this._pointBudget;
  }

  /**
   * Cancel every queued and in-flight decode — used on close.
   *
   * node-state cleanup. Aborting in-flight decodes and clearing
   * the queue array on its own leaves leftover `queued` and `loading`
   * state in the node store, which the diagnostics `stats()` walker
   * continues to count. In practice the store is garbage-collected
   * alongside the cloud on detach, so the leak is cosmetic — but reusing
   * the same cloud across attach/detach cycles makes the stale state
   * observable. The fix is to walk both sets and reset to `unloaded`
   * before clearing the maps.
   */
  stop(): void {
    const store = this._cloud.octree.store;
    for (const id of this._inFlight.keys()) {
      const node = store.get(id);
      if (node?.state === 'loading') store.setState(node, 'unloaded');
    }
    for (const { signal } of this._inFlight.values()) streamMarks()?.end(signal, 'cancellation');
    for (const controller of this._inFlight.values()) controller.abort();
    this._inFlight.clear();
    this._inFlightGraceAt.clear();
    for (const node of this._queue) {
      if (node.state !== 'queued') continue;
      store.setState(node, 'unloaded');
      streamMarks()?.end(node, 'cancellation');
    }
    this._queue.length = 0;
    // Nodes decoded but not yet committed hold their points in the store's
    // pending total. Without this they stay `decoded` forever after a stop,
    // and the pending count never returns to zero, so a restarted scheduler
    // begins against a budget that is already spent.
    if (this._uploadQueue) {
      this._uploadQueue.cancelDataset(this._datasetId);
      for (const node of store.decodedPending()) store.setState(node, 'unloaded');
    }
    this._deferredEvictAt.clear();
    this._retries.clear();
    // Cleared with the rest of the per-session failure state. The ids are
    // octree keys, which a re-seeded store reuses for different records, so a
    // refusal carried across a stop could exclude a node that never earned it.
    this._refusedOversized.clear();
    // Free the compressed-chunk cache eagerly (tens of MB of ArrayBuffers)
    // instead of waiting for the stopped scheduler to be GC'd — so detaching or
    // replacing a streaming scan doesn't leave stale chunks resident exactly
    // when the next scan is loading.
    this._cache.clear();
    // a stopped scheduler must not resume into a cached
    // fast path — the wanted set and scored array are no longer valid once
    // queues are cleared. Drop them so the next `update` does a fresh full
    // rescore.
    this._lastWanted = null;
    this._lastScored = null;
  }

  /**
   * Dispatch decodes until the concurrency limit is reached. Under fast
   * camera motion the effective limit drops (see camera-motion awareness
   * above), so streaming never queues up megabytes of decode work for
   * nodes that are no longer wanted by the next frame.
   *
   * extreme-scale dispatch gate. At 100M+ point datasets
   * the previous behaviour was to dispatch up to `_effectiveMaxConcurrent`
   * decodes per tick irrespective of memory pressure; freshly-resident
   * nodes could therefore push peak residency past `1.5 × pointBudget`
   * before the next tick's pressure pass had a chance to evict.
   *
   * The gate here is conservative — we estimate the in-flight cost as the
   * source-point count of each loading node, and refuse to start a new
   * decode while the sum of resident + in-flight already sits at the
   * pressure cap. The estimate uses `record.pointCount` (the source-side
   * point count from the COPC/EPT hierarchy), which is what the decoder
   * will deliver; small over-estimates from voxel decimation only mean we
   * dispatch slightly fewer decodes when at the boundary, never more.
   */
  /**
   * Hand a decoded payload to the renderer, directly or through the queue.
   *
   * Directly is the historical path: mark resident, call the renderer, done.
   * When several decodes land together that builds several meshes in one
   * frame, which is the hitch the upload queue exists to spread out.
   *
   * Through the queue the node first becomes `decoded` — in memory, not drawn
   * — and only becomes `resident` when the queue commits it. `residentPointCount`
   * then means points the user can see, which is what the budget should
   * throttle against.
   */
  private _commitDecoded(node: StreamingNode, decoded: DecodedChunk): void {
    const store = this._cloud.octree.store;
    const queue = this._uploadQueue;
    if (!queue) {
      this._present(node, decoded);
      return;
    }
    store.setState(node, 'decoded', decoded.pointCount);
    queue.enqueue({
      // `record.id` ("depth-x-y-z"), not the key: `VoxelKey` is an object, so
      // `String(key)` was "[object Object]" for every node in the scan. The
      // queue keys its duplicate rule on (datasetId, generationId, id), and
      // with one shared id it saw every second node as a repeat of the first.
      id: node.record.id,
      datasetId: this._datasetId,
      generationId: this._generationId,
      estBytes: decodedChunkBytes(decoded),
      commit: () => {
        // The desired set can change between decode and commit. A node no
        // longer wanted must not build a mesh.
        if (node.state !== 'decoded') return;
        this._present(node, decoded);
        this._callbacks.onChange?.();
      },
      onDiscard: () => {
        // Never drawn, so it returns to unloaded rather than resident. The
        // store subtracts the pending points on the transition.
        if (node.state !== 'decoded') return;
        store.setState(node, 'unloaded');
        streamMarks()?.end(node, 'cancellation');
      },
    });
  }

  /**
   * Make a decoded node resident and hand it to the renderer. A throw there is
   * a failed try of this node that keeps the downloaded bytes, so one the
   * renderer never takes stops after its tries. A node the renderer took
   * starts with no failure on record.
   */
  private _present(node: StreamingNode, decoded: DecodedChunk): void {
    this._cloud.octree.store.setState(node, 'resident', decoded.pointCount);
    // Stamp the residency clock at the commit, not at the decode: the dwell
    // rule is about how long the node has been ON SCREEN.
    node.residentSinceMs = this._now();
    try {
      this._callbacks.onNodeReady(node, decoded);
    } catch (err) {
      this._failDrawing(node, err);
      return;
    }
    this._retries.succeed(node.record.id);
  }

  /** A decoded node could not be drawn: one try spent, its bytes kept. */
  private _failDrawing(node: StreamingNode, err: unknown): void {
    this._cloud.octree.store.setError(node, `drawing failed: ${messageOf(err)}`);
    this._retries.fail(node.record.id, this._now(), { drawing: true });
    streamMarks()?.end(node, 'failure');
  }

  /** Take a resident node off the books, whatever the renderer does with it. */
  private _evict(node: StreamingNode): void {
    this._cloud.octree.store.setState(node, 'unloaded');
    try {
      this._callbacks.onNodeEvicted(node);
    } catch (err) {
      console.error('[streaming] eviction', err);
    }
  }

  private _dispatch(): void {
    const store = this._cloud.octree.store;
    const pressureCap = this._pointBudget * this._memoryPressureRatio;
    let inFlightEstimate = 0;
    for (const id of this._inFlight.keys()) {
      const n = store.get(id);
      if (n) inFlightEstimate += n.record.pointCount;
    }
    while (
      this._inFlight.size < this._effectiveMaxConcurrent &&
      this._queue.length > 0
    ) {
      const node = this._queue.shift();
      if (node?.state !== 'queued') continue;
      // Pressure gate — if accepting this decode would push the projected
      // resident count past the hysteresis cap, defer it. The next scheduler
      // `update()` tick (after eviction has had a chance to run) will
      // re-enqueue and re-dispatch. No deadlock: `update()` runs on every
      // animation frame and on every camera/visibility change, and the next
      // tick's eviction pass evicts deferred nodes that the pressure pass
      // and lapsed pass would normally drop. Bypass when nothing is resident
      // yet — only then can a single oversized node truly block forward
      // progress. The bypass is bounded by the branch below rather than
      // removed: nothing can evict to make room for the first node, so the
      // check it escapes has to be an absolute one, not a relative one.
      const projected =
        store.residentPointCount + store.decodedPendingPointCount + inFlightEstimate + node.record.pointCount;
      if (projected > pressureCap && store.residentPointCount > 0) {
        // Put it back at the head of the queue — same state, same priority.
        this._queue.unshift(node);
        break;
      }
      if (
        store.residentPointCount === 0 &&
        node.record.pointCount > this._firstAdmissionMaxPoints
      ) {
        // Bounded bypass. The branch above waves this node through because
        // nothing is resident; that is not a reason to admit any size. A node
        // past `this._firstAdmissionMaxPoints` is refused by name here, before the
        // range read and before the decoder sizes anything from it.
        //
        // `continue`, not `break`: skipping one node leaves the rest of this
        // tick's queue to dispatch, so a coarse root nobody can hold does not
        // take its admissible children down with it.
        //
        // The refusal is recorded and the cached selection dropped, so the
        // next tick rescores without this node and hands its share of the
        // budget to the nodes below it. Without that the selector keeps
        // spending the whole budget on a node dispatch will never take, the
        // children stay unwanted, and the screen stays empty — the outcome
        // the bypass exists to prevent, arrived at from the other side.
        this._refusedOversized.add(node.record.id);
        this._lastWanted = null;
        this._lastScored = null;
        store.setError(
          node,
          `streaming: first node ${node.record.id} declares ${node.record.pointCount} points, ` +
            `past the ${this._firstAdmissionMaxPoints} point ceiling for a decode admitted ` +
            `before anything is resident.`,
        );
        streamMarks()?.end(node, 'failure');
        continue;
      }
      if (!this._startDecode(node)) {
        // No memory left for the decode until one in progress ends.
        this._queue.unshift(node);
        break;
      }
      inFlightEstimate += node.record.pointCount;
    }
  }

  /**
   * Make RGB bit depth independent of decode order. A chunk whose channels all
   * fit in 8 bits is narrowed as 8-bit until some chunk shows a value above
   * 255; from then on the file is 16-bit, and the earlier 8-bit nodes are
   * decoded again at the next tick (see `_withdrawNarrowColour`).
   * A late 8-bit result is fixed in place: every value was <= 255, so its
   * high byte is 0.
   */
  private _settleRgbDepth(id: string, decoded: DecodedChunk): void {
    if (decoded.rgbEightBit === true) {
      if (!this._rgbSixteenBit) {
        this._rgbEightBitIds.add(id);
        return;
      }
      decoded.rgb?.fill(0);
      decoded.rgbEightBit = false;
    } else if (decoded.rgbEightBit === false) {
      this._rgbSixteenBit = true;
    }
    this._rgbEightBitIds.delete(id);
  }

  /**
   * In a file shown to be 16-bit, decode the nodes narrowed as 8-bit again
   * from the chunk cache. Runs in a tick, so a paused view keeps its nodes
   * until resume.
   */
  private _withdrawNarrowColour(): void {
    if (!this._rgbSixteenBit || this._rgbEightBitIds.size === 0) return;
    for (const id of this._rgbEightBitIds) this._decodeAgain(id);
    this._rgbEightBitIds.clear();
  }

  /** Drop a decoded node, so the next tick decodes it again from the chunk cache. */
  private _decodeAgain(id: string): void {
    const store = this._cloud.octree.store;
    const node = store.get(id);
    if (node?.state === 'resident') this._evict(node);
    else if (node?.state === 'decoded') {
      store.setState(node, 'unloaded');
      streamMarks()?.end(node, 'cancellation');
    }
    this._deferredEvictAt.delete(id);
  }

  /**
   * Make missing-value flags independent of decode order. Once a validity
   * field is known not to hold flags, the nodes masked by it are decoded again
   * without it. Runs in a tick, so a paused view keeps its nodes until resume.
   */
  private _withdrawFlags(): void {
    const fresh = (this._cloud.validityNotFlagBits ?? 0) & ~this._notFlagBits;
    if (fresh === 0) return;
    this._notFlagBits |= fresh;
    for (const [id, bits] of this._maskedIds) {
      if ((bits & fresh) === 0) continue;
      this._maskedIds.delete(id);
      this._decodeAgain(id);
    }
  }

  /**
   * Note which flags mask a chunk. A field known not to hold flags is taken out
   * of the mask in place: the stored values are not altered by the mask.
   */
  private _noteMask(id: string, decoded: DecodedChunk): void {
    const mask = decoded.attributeInvalid;
    this._maskedIds.delete(id);
    if (!mask) return;
    const keep = ~(this._cloud.validityNotFlagBits ?? 0);
    let bits = 0;
    for (let i = 0; i < mask.length; i++) bits |= (mask[i] &= keep);
    if (bits !== 0) this._maskedIds.set(id, bits);
  }

  /**
   * Read and decode one node's chunk, then hand the result to the renderer.
   * False when the decoder has no memory for it yet; the node then stays queued.
   */
  private _startDecode(node: StreamingNode): boolean {
    const id = node.record.id;
    const controller = new AbortController();
    const { signal } = controller;
    let meta: NodeDecodeMetadata;
    try {
      meta = this._cloud.decodeMeta(node.record);
      if (this._decoder.reserve?.(signal, meta) === false) return false;
    } catch (err) {
      this._failLoading(node, err);
      return true;
    }
    this._inFlight.set(id, controller);
    this._cloud.octree.store.setState(node, 'loading');
    const marks = streamMarks();
    marks?.dispatched(node, signal);
    let from = marks?.now() ?? 0;
    this._readChunk(node, signal)
      .then((chunk) => {
        if (marks) marks.span(signal, 'read', from, (from = marks.now()));
        return this._decoder.decode(chunk, meta, signal);
      })
      .then((decoded) => {
        marks?.span(signal, 'decode-request', from, marks.now());
        this._onDecoded(node, controller, decoded);
      }, (err: unknown) => {
        if (this._endRequest(node, controller)) this._failLoading(node, err);
        this._afterRequest();
      })
      .catch((err: unknown) => console.error('[streaming] after a decode', err));
    return true;
  }

  /**
   * Take a finished request off the books. False when its result must not be
   * used: it was cancelled, or the scheduler stopped and may have asked for the
   * same node again since, in which case that newer request is left alone.
   */
  private _endRequest(node: StreamingNode, controller: AbortController): boolean {
    const id = node.record.id;
    this._decoder.release?.(controller.signal);
    if (this._inFlight.get(id) !== controller) return false;
    this._inFlight.delete(id);
    this._inFlightGraceAt.delete(id);
    if (!controller.signal.aborted) return true;
    this._cloud.octree.store.setState(node, 'unloaded');
    return false;
  }

  private _onDecoded(node: StreamingNode, controller: AbortController, decoded: DecodedChunk): void {
    const usable = this._endRequest(node, controller);
    let drawing = false;
    try {
      // Which channels this chunk actually carried, whether or not the node is
      // still wanted. A format that states a channel per node settles the
      // layer's answer inside the decoder as each tile is read, so a source
      // that skipped an aborted chunk would answer `availableColorModes()`
      // from a different set of tiles than the one the decoder settled on.
      this._cloud.noteDecodedChannels?.(decoded);
      // A node's not-a-flag validity values settle the field for the whole
      // source, whether or not the node is still wanted.
      this._cloud.noteDecodedValidity?.(node.record, decoded);
      if (usable) {
        // Pin 16-bit colour once a chunk proves it, so every later node
        // narrows the same way (see decodeMeta and _settleRgbDepth).
        this._cloud.noteDecodedRgbDepth?.(decoded.rgbEightBit);
        this._settleRgbDepth(node.record.id, decoded);
        this._noteMask(node.record.id, decoded);
        drawing = true;
        this._commitDecoded(node, decoded);
      }
    } catch (err) {
      if (drawing) this._failDrawing(node, err);
      // The tile decoded, so its bytes are good.
      else if (usable) this._failLoading(node, err, 'retry-cached');
    }
    this._afterRequest();
  }

  /** Give the freed slot to the next node and tell the listener. */
  private _afterRequest(): void {
    this._dispatch();
    this._callbacks.onChange?.();
  }

  /**
   * A read or decode failed: one try spent. The bytes may be what failed (a
   * download that ended short), so the next try reads the source again unless
   * the decoder says they are good.
   */
  private _failLoading(node: StreamingNode, err: unknown, action = failureActionOf(err)): void {
    const id = node.record.id;
    this._cloud.octree.store.setError(node, messageOf(err));
    if (action !== 'retry-cached') this._cache.delete(id);
    this._retries.fail(id, this._now(), { terminal: action === 'terminal', changed: isResourceChanged(err) });
    streamMarks()?.end(node, 'failure');
  }

  /**
   * Read a node's compressed chunk — from the cache when present, otherwise
   * from the file (caching the result). The returned buffer is always safe to
   * transfer to the decode worker without neutering the cache: a cache hit and
   * a freshly cached miss both hand back a copy, while a fresh chunk the cache
   * refused (too big for the budget) is returned as is, since the cache holds
   * no reference to it — avoiding a needless full-size clone of an oversized
   * node.
   */
  private async _readChunk(
    node: StreamingNode,
    signal: AbortSignal,
  ): Promise<ArrayBuffer> {
    const id = node.record.id;
    const cached = this._cache.get(id);
    if (cached) return cached.slice(0);
    const fresh = await this._cloud.readNodeChunk(node.record, signal);
    // When `put` stores the chunk the cache keeps this exact buffer, so the
    // decoder must get a copy; when it refuses (oversized), the cache holds no
    // reference and the decoder can own `fresh` directly with no second copy.
    const stored = this._cache.put(id, fresh);
    return stored ? fresh.slice(0) : fresh;
  }
}
