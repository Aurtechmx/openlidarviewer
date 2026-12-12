# Streaming scheduler baseline

A frozen record of what the streaming scheduler decides, and a gate that fails
when any decision changes for the same input.

## What is recorded

`reference-runs-streaming.json` holds one trace per format the scheduler drives
(COPC, EPT and the OLV tile store) over a single scripted camera path
of 28 ticks: a full orbit, a dolly to inside the cube, a fast rotation, a hold,
and a retreat in which the camera turns its back on the scan and the point
budget collapses to a tenth. Per tick it records the scheduler's own wanted set
in selection order, the ids it moved into its queue in queue order, the ids a
decode actually started for, the ids it evicted, the ancestor-protection set,
the refined-away set, the refining-candidate set, the export frontier, the
resident set and point count, and every non-zero node score.

Each fixture also carries `deferPathTrace`: the same path with the
memory-pressure eviction plan switched off, so the deferred-eviction pass is the
only thing releasing nodes. Only this run records ancestor protection changing
an outcome: with both passes live, the pressure plan (one priority order over
the whole resident set, no protection) releases the coarse nodes the deferred
pass has just held back. In the isolated run the budget collapse leaves a
shortfall larger than all unprotected resident nodes together; the deferred
pass releases the leaves, holds their ancestors, and releases the ancestors one
tick later.

`ancestorCeiling` records `MAX_ANCESTOR_STEPS` against two walks that reach it:
a parent chain that closes into a cycle, and a chain twice as long as the
ceiling. No real hierarchy comes near the ceiling, so nothing else pins the
constant.

Every value comes from running the code. The wanted set is read from the live
scheduler, not recomputed: `readinessFacts()` walks it and resolves each member
through the node store, so a recording shim over that call returns the ids in
the order selection built them. The frontier, refined-away and
refining-candidate sets come from the exported functions themselves, and the
eviction list from the scheduler's own eviction callback.

`module-graph-and-bundle.json` holds the verbatim output of
`scripts/lint-module-graph.mjs` and `scripts/check-bundle-budget.mjs` as they
stood when the trace was recorded, so the shape of the module graph and the size
of the shipped chunks are dated to the same tree. Regenerate with
`npm run build && node scripts/record-streaming-baseline-env.mjs`.

## What the gate establishes

`tests/streamingLegacyEquivalence.test.ts` regenerates the record and fails on
any difference: a different wanted set, a different queue order, a different
protection or refined-away decision, a different eviction, a different frontier,
a different resident count. It detects drift from this commit forward.

## What the gate does not establish

It does not show that the move to explicit `parentId` ancestry preserved the
behaviour of the octree-key walk it replaced. The record compares the tree with
a snapshot of itself, and the key-shift walk is no longer in the tree.
`tests/streamingHierarchyGeneric.test.ts` makes that comparison: it keeps the
key-shift walk as a reference implementation and asserts the two agree over
real COPC hierarchies.

## Determinism

`it('two full recordings are byte-identical')` requires two recordings to
produce the same bytes. Every hierarchy is generated from one seed, the camera path is
scripted, the clock is injected, the decoder resolves instantly, and every
recorded list is either an order the code produced or is sorted before it is
written. No wall clock, no random number, and no hash-container ordering reaches
an output.

## Fixtures

- COPC: a synthetic COPC file from `tests/fixtures/copc/synthCopc.ts`, 128
  nodes over four levels, in a 256 m cube on the render origin.
- EPT: a generated Entwine dataset served from memory, 128 nodes over four
  levels, in a 256 m cube at a UTM position. Its whole hierarchy is one root
  file, so the octree finishes inside the first-paint budget and no background
  deepening runs during the recording. The on-disk `tests/fixtures/ept-tiny` is
  a single node: enough to decode, too small for the scheduler to select,
  defer, protect or evict anything.
- OLV tile store: a 40 000-point LAS indexed out of core and served through
  `OlvTileSource`, 85 nodes whose ids (`t`, `t0`, `t00`, …) carry no
  coordinate, the case the parent-identity walk exists for.

The tile-store fixture keeps the build's real origin. Node bounds are in world
coordinates and the scheduler subtracts `renderOrigin` from them. With a zero
origin, local and world coordinates would be the same numbers, so an origin
subtracted twice would record an identical trace; with the real origin it moves
the hierarchy out of frame and the gate fails.

## Regenerating

After a deliberate behaviour change, and only then:

```
UPDATE_STREAMING_BASELINE=1 npx vitest run tests/streamingLegacyEquivalence.test.ts
```

Commit the regenerated JSON with the change that explains it.
