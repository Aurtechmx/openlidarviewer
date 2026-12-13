# Analysis architecture

Parts 1 and 2 record the analysis architecture and the contracts enforced
today. Parts 3 to 5 specify a proposed `PointSampler` interface that has not
been built, the conditions for building it, and the rule against placeholder
tests for it. Nothing in Part 3 is shipped code.

---

# Part 1: Current implemented architecture

Analysis code lives under `src/analysis/`: `ModuleApi.ts` (the module entry
point), the shipped modules `modules/healthCheck.ts` and
`modules/scanReport.ts`, and the row builders they use.

There is no `PointSampler` interface in the application. Terrain, contour,
measurement and report code read `PointCloud`, the streaming node stores, or
already-rasterised grids directly. The difference the proposed interface
addresses exists today:

- Static clouds (LAS, LAZ, PLY, E57, PCD, PTX, GLB) hold every point in CPU
  memory once loaded; an analysis can iterate them fully and synchronously.
- Streaming clouds (COPC, EPT) materialise points on demand. Only some
  hierarchy nodes are resident at any moment, and the resident set changes
  between frames. Anything iterating "the cloud" sees only what is resident.

Each analysis that touches streaming handles residency at its own call site,
and the coverage disclosure the user sees (the scan report, resident-only
captions on exports) is produced where each feature is wired. The proposed
interface would replace this per-site handling with one rule.

# Part 2: Current enforceable contracts

- Layer-boundary lint (`scripts/lint-layer-boundaries.mjs`): `src/terrain`,
  `src/validation`, `src/analysis`, `src/science` must not import UI or three.js,
  so a numeric module runs in a worker or a Node test without a renderer.
- Disclosure: an analysis output computed from a partial (resident-only)
  stream is disclosed where it is surfaced, in the scan report and the
  coverage captions on PDF/PNG exports. The tests for those features enforce
  this; no shared contract does.

The `PointSampler` contracts C1 to C5 in Part 3 are not enforced: there is no
sampler implementation and no contract-test file for them.

# Part 3: Proposed future `PointSampler` seam (design, not shipped)

The types, files and rules in this part do not exist in the application. A
single interface that names the static/streaming difference would stop each
analysis feature from writing its own residency handling.

## The proposed `PointSampler` interface (pseudocode)

Every cloud would implement one interface, and every analysis function in
`src/analysis/` would consume a `PointSampler` instead of a cloud-specific
type.

```ts
// PROPOSED: no such file exists today.

/** A coordinate triple in render space. */
export interface Vec3 { x: number; y: number; z: number; }

/** Axis-aligned bounding box: [minX, minY, minZ, maxX, maxY, maxZ]. */
export type AABB = readonly [number, number, number, number, number, number];

/** Per-point attribute payload: every analysis chooses what it needs. */
export interface PointAttributes {
  readonly rgb?: readonly [number, number, number];
  readonly intensity?: number;
  readonly classification?: number;
  readonly returnNumber?: number;
  readonly numberOfReturns?: number;
  readonly gpsTime?: number;
}

/** The callback shape every iteration accepts. */
export type PointCallback = (
  x: number,
  y: number,
  z: number,
  attributes: PointAttributes,
) => void;

/** The single seam every cloud would expose and every analysis would consume. */
export interface PointSampler {
  /** `'full'` (static) or `'resident-only'` (streaming). */
  readonly coverage: 'full' | 'resident-only';
  /** Points iterable right now. Equals sourcePointCount for `'full'`. */
  readonly availablePointCount: number;
  /** Total point count claimed by the source dataset. */
  readonly sourcePointCount: number;

  forEach(callback: PointCallback): void;
  forEachInBox(aabb: AABB, callback: PointCallback): void;
  forEachInPrism(
    polygon: readonly Vec3[],
    zMin: number,
    zMax: number,
    callback: PointCallback,
  ): void;
}
```

The interface has no asynchronous iteration. Heavier analyses (Forest Mode,
surface defect heatmap) would be wrapped by an `AnalysisRunner` (§6) that adds
cooperative yield points, cancellation and worker offload without changing the
sampler contract.

## §1: Streaming analysis constraints

Three rules would govern what an analysis on a `'resident-only'` sampler may
claim.

- 1.1: Every streaming sampler reports `coverage: 'resident-only'`; there is no path to `'full'` from
  a streaming source, even if every node happens to be resident.
- 1.2: The available set is a snapshot at call time. `availablePointCount`
  and the three iterators observe the resident set at the moment the call begins
  and present a consistent snapshot for that call's duration.
- 1.3: The sampler exposes coverage and the caller surfaces it, as §3
  specifies.

## §2: Resident-node semantics

- Iteration visits every point in every resident node, in unspecified order.
- A node is "resident" if it is uploaded to a GPU buffer the streaming renderer
  is drawing from. Compressed-chunk-cache nodes are not resident.
- The sampler must not trigger eviction or upload as a side-effect. Analysis is
  a pure read.
- The sampler may skip fading-in/out points; the contract verifies determinism,
  not selection policy.

## §3: Coverage transparency rules

Every UI surface consuming an analysis output would display a coverage indicator
when `coverage === 'resident-only'`.

| Surface | Required indicator |
|---|---|
| Live canvas overlay | *"Partial coverage: analysing N of M points (resident only)"* |
| Inspector panel result | *"Resident-node coverage: N of M points."* |
| PDF report section | *"Coverage: resident-only · N of M points · result is approximate."* |
| PNG export | The embedded scan-report card carries a coverage line. |
| `.olvsession` round-trip | The schema persists coverage so a reload reproduces it. |

A `'full'` coverage analysis may surface its coverage but need not. The
indicator text would be held in one strings module (proposed, e.g.
`src/analysis/coverageMessages.ts`, not yet created).

## §4: Memory limits

Every analysis would run against a budget derived from the renderer's point
budget (`renderer.pointBudget`; 3,000,000, 2,000,000 or 1,200,000 points by
desktop tier and at most 1,500,000 on a phone, from
`src/render/deviceProfile.ts`) and must not allocate more than that in
intermediate point storage. Reductions are bounded in output; transforms are
input-shaped; spatial bins are cell-bounded; a point-by-point gather must
yield-and-resume above 1,000,000 points via the `AnalysisRunner` (§6). Above
budget, surface a "partial result" indicator rather than a wrong answer.

## §5: Cancellation model

Every analysis function would accept an `AbortSignal` and poll it at every
cooperative yield point. On fire: throw `AbortError`, discard any partial
result, show a brief *"Analysis cancelled"* toast, and never populate a cache
key derived from the run.

## §6: Deterministic cache model

Analyses would be deterministic functions of
`(sampler identity, parameters, coverage snapshot)`. The cache key composes
`sourceCloudId`, `analysisName`, `serializedParams`, `coverage`, and (for
resident-only) the sorted resident-node-ID hash (omitted for `'full'`). LRU
bounded at 32 per cloud / 256 total, pruned aggressively on heap pressure. The
cache is transparent to callers.

## §7: Worker offload

Analyses estimated over 200 ms would run in a Web Worker (static + `cpu-heavy`),
while streaming analyses stay on the main thread (short resident-only iteration
makes the serialisation boundary a net loss). A worker analysis would transfer
its sampler snapshot at call time and return via `postMessage`, with no DOM
access. The worker implementation would live at
`src/analysis/runtime/analysisWorker.ts` when a cpu-heavy analysis lands.

## §8: Proposed analysis contracts (design, not live gates)

Analyses built on the interface should honour these contracts.

- C1: Determinism. Same `(sampler, parameters, coverage snapshot)` →
  bit-identical output. Different `residentNodesHash` may differ (the contract
  verifies the dependency, not equivalence).
- C2: Abortable. Cancelled within the first 50 % of estimated runtime:
  throws `AbortError`, does not populate the cache, and leaves nothing dangling (no GPU
  buffer, worker handle or DOM listener).
- C3: Non-mutating. Must not change the cloud's points/attributes, active
  color mode, camera/viewport/post-processing, or the streaming scheduler's
  wanted/resident/pending sets.
- C4: Coverage semantics. For resident set `R`:
  `availablePointCount === sum(node.pointCount for node in R)`; `forEach`
  invokes the callback exactly `availablePointCount` times; `forEachInBox` fires
  only for points strictly inside the AABB (closed lower, open upper) and in a
  resident node; a node loaded mid-iteration is not seen (snapshot semantics).
- C5: Budget disclosure. Over-budget output either yields a smaller result
  with `truncated: true`, or throws `BudgetExceededError` before allocating.

# Part 4: Migration conditions

Build the interface with the first analysis that needs it: a cpu-heavy
analysis (worker offload, §7) or one that must iterate streaming clouds with
disclosed partial coverage. At that point:

1. Introduce `PointSampler` and concrete `StaticPointSampler` /
   `StreamingPointSampler` implementations alongside the feature, not ahead of it.
2. Move the coverage-disclosure strings into the canonical module (§3).
3. Add the contract tests (C1 to C5) as real, non-skipped tests bound to the
   new implementation.

# Part 5: No placeholder tests

Do not add placeholder or skipped contract tests for this interface, or
interface files with no implementation: a skipped test shaped like a gate
reads as coverage. Add real tests with the implementation, as Part 4
describes.
