# Heavy clouds: the native out-of-core pipeline

Without an index, a plain LAS/LAZ file is read whole (one `File.arrayBuffer()`,
one sequential decode, one full-size attribute allocation) and only then reduced
to the render budget. This whole-file path still applies to any format without
a streaming route; a large uncompressed LAS and a large chunked LAZ take the
out-of-core path described here instead. The whole-file path has three
ceilings, in the order a growing file reaches them: the browser's
single-`ArrayBuffer` cap (~2 GB), the duplicate compressed copy inside the
laz-perf WASM heap, and decoded attribute arrays sized to the source count
(~30 B/point) before any budget applies. COPC and EPT avoid all three because
they stream through the octree scheduler; a plain LAS/LAZ has no index until
the pipeline builds one.

Every component is first-party OLV code: the readers, the chunk-table decoder,
the indexer, the tile store, and the source that feeds the streaming engine.
The only third-party component in the path is the bundled laz-perf WASM, used
as COPC uses it, one independent chunk at a time.

## Components

```
File (LAS/LAZ, any size)
  │  RangeSource reads only, never a whole-file buffer
  ▼
Chunked readers                       src/io/heavy/
  ├─ slicedLasReader   uncompressed LAS: fixed-size records, sliced batches
  └─ lazChunkTable     LAZ: native chunk-table decode → independent chunks
  │        each chunk decodes in parallel across a worker pool
  ▼
OlvOocIndexer                         (phase 1)
  │  two-pass octree bucketing, spilling node buffers to OPFS
  ▼
OLV Tile Store                        (phase 2)
  │  manifest + plaintext hierarchy + per-node tiles, in OPFS
  ▼
OlvTileSource                         (phase 3)
  │  a RangeSource-backed peer of CopcSource / EPT
  ▼
Existing streaming engine             (unchanged)
     view-dependent scheduler · hierarchy-aware eviction ·
     bounded residency (1.5 × pointBudget) · worker decode · WebGPU/WebGL2
```

The streaming engine is the one that streams COPC and EPT, including at the
1-billion-point synthetic stress tier. The pipeline supplies what plain files
lack: an index, and readers that never need the whole file at once.

## The chunk table and decode speed

A LAZ file's points are compressed in independent chunks (fixed point count,
or variable for layered PDRF 6+ files), and the file carries a table of chunk
byte ranges. Whole-file decoders ignore the table and run one arithmetic-coder
state across the entire stream, which is sequential on one core. Reading the
table restores random access, which gives:

- Parallel decode. A pool of `navigator.hardwareConcurrency` workers decodes
  chunks concurrently through the per-chunk laz-perf path COPC nodes use
  (`copcChunkDecompress.decompressChunk`), with decoded buffers transferred,
  not copied. Throughput scales with cores until memory bandwidth binds.
- Bounded memory: one chunk's compressed bytes in the WASM heap per worker,
  instead of the whole file.
- Progressive first paint: chunks decode in priority order, so early batches
  reach the GPU while the rest is still decompressing.

The table is itself arithmetic-coded (the laszip integer-compressor scheme).
`src/io/heavy/` carries a native TypeScript decoder for it (models, symbol
decode and the integer-corrector path), with a mirror encoder for the
round-trip tests. Its output is checked on every real file against hard
invariants: monotonic chunk offsets, ranges inside the file, the last chunk
ending exactly at the table, and counts consistent with the header. A file that
fails any of these falls back to the whole-file path, and the failure is
recorded in load telemetry.

Pointwise-compressed LAZ (compressor 1, written by pre-2011 tools) has no
chunk table and takes the whole-file path, as do files whose chunk-table offset
is the `-1` sentinel (an interrupted writer).

## Performance target

The goal for chunked LAZ on a multi-core device is to decode faster than any
available loader for the same file, as measured rather than asserted. The
`loaderComparison` suite (`npm run benchmark:loaders`,
`benchmarks/runner/loaderComparison.ts`) writes a hashed, host-stamped,
`benchmark:verify`-checked result tree and times OLV's `loadLas` against
loaders.gl's LASLoader on identical, in-repo-generated LAS files;
`lazDecodeBaseline.test.ts` times OLV's own single-thread decode. On an
M-series machine:

- On the formats both loaders accept (LAS <= 1.3, point formats 0-5), OLV is
  1.41x loaders.gl on the suite's attribute-rich 1M point-format-3 file. In
  that time OLV decodes full-precision local coordinates plus intensity,
  classification, returns, GPS time and RGB, while loaders.gl returns a
  float32 global position, so the ratio understates the difference in work.
- loaders.gl cannot read LAS 1.4 / point formats 6-8 ("Only file versions
  <= 1.3 are supported"), the formats modern airborne LiDAR and COPC use and
  that chunk-parallel decode targets, so no web-loader comparison exists for
  them.

For those files the comparison is against OLV's own single-thread baseline.
Chunk-parallel decode of an 8M-point LAS 1.4 file ran 3.2x that baseline on
four workers (2780 ms to 864 ms), near the Amdahl ceiling for a 92%-parallel
decode. This is a browser measurement: the decode pool builds real module
workers, which the Node benchmark harness cannot host, so it is reproducible
from the drop path but is not archived with the loader suite's per-run
statistics.

For uncompressed LAS, decode is close to a memcpy and every loader is
I/O-bound, so the benefit is bounded memory and progressive paint rather than
a large multiplier. The benchmark reports the two formats separately.

## Phases

| Phase | Scope | Gate |
|-------|-------|------|
| 0 | `src/io/heavy/`: native arithmetic decoder (chunk-table subset), LAZ chunk-table parser, sliced LAS batch reader: all over `RangeSource`, all Node-testable | Round-trip + parity + fail-closed tests green; conformance run against real laszip-written files before the fast path defaults on |
| 1 | `OlvOocIndexer`: two-pass out-of-core octree build (bounds+histogram pass, bucketing pass), node buffers spilled to OPFS | Node counts sum to source count; every point inside its node cube; bounded peak RAM on a synthetic > 2 GB fixture |
| 2 | OLV Tile Store: OPFS layout: manifest, plaintext hierarchy, per-node tiles in the store's own binary framing | Store round-trips through its own reader; hierarchy parses without touching tiles |
| 3 | `OlvTileSource` + OPFS-directory `RangeSource`; `loadPlan` routes over-ceiling plain files to build-then-stream | E2E: multi-GB plain LAS streams with residency ≤ 1.5 × pointBudget and no whole-file read on the heavy path |
| 4 (optional) | Compaction: a LAZ encoder enabling single-file `.copc.laz` output from the Tile Store | Gated on a security review of any new WASM; the Tile Store remains the default |

## Status

Phases 0 to 3 are built as libraries and tested in Node against a memory spill
store: the chunk readers, the indexer, the tile store and its parsers, the tile
decoder, `buildTileStoreFromLas`, and `OlvTileSource`. `loadPlan` sets
`buildThenStream` for an uncompressed LAS whose whole-file buffer would exceed
the memory ceiling.

In the browser, phase 3 is wired for uncompressed LAS. `src/app/openScan.ts`
calls `openLocalHeavyLas`, which reads only the header and acts on the plan's
`buildThenStream` verdict. It runs `storagePreflight` and dispatches the index
build to `localOocIndexerWorker`, which wraps the `File` in a
`LocalFileRangeSource`, opens an OPFS spill build, runs `buildTileStoreFromLas`,
and posts back the manifest and hierarchy. The main thread reopens the promoted
store from OPFS, constructs an `OlvTileSource`, and passes it to
`Viewer.attachStreamingCloud` with the shared streaming-scan reveal
(`streamingScanReveal.ts`).

Heaviness is decided first, from the header and the plan, independently of
capability. A file the plan does not route out of core returns `not-heavy` and
the whole-file loader takes it. A file confirmed heavy cannot fall back to the
whole-file loader, because its single `new Uint8Array(total)` is the
allocation that made the file heavy. If the out-of-core path cannot complete
(OPFS or workers absent, the preflight refuses, or the build fails before
commit), the open returns a `heavy: true` status and is refused with a named
reason that points to COPC/EPT. Otherwise only `attached` and `cancelled` are
terminal. A Node test drives the decision and dispatch against a fake OPFS and
an in-process build, and asserts that the largest single read is a bounded
batch far smaller than the file and that the streamed cloud reports the source
point count.

Chunked LAZ is built through `openChunkedLazSource`; a preview sample is shown
while the index builds, and a built index is reused across sessions (see
Risks). The multi-GB browser evidence for the phase-3 gate is outstanding. The
worker message boundary, real OPFS and real streaming attach run only in the
browser; Node coverage stops at the fake interfaces.

Phase 0 is independently useful: chunk-parallel decode speeds up in-memory
loads (every chunk still decodes, on all cores), and the sliced LAS reader
removes the 2 GB limit for stride viewing without the indexer.

## Constraints

- Monolith ratchet: no phase grows `main.ts` or `Viewer.ts`; wiring goes
  through `openScan.ts` and `loadPlan.ts`.
- Position frames: new decoded buffers are origin-relative (source-local),
  produced through `decodeRecord`; any new direct position read is classified
  in `docs/validation/position-frames.json`.
- Worker registry: the chunk-decode pool registers its workers in
  `workerRegistry.ts`.
- Fail-closed loading: malformed tables, impossible counts and truncated
  chunks surface as `LoadError('malformed-file')` or fall back to the
  whole-file path; the heavy path never guesses.

## Risks

- OPFS footprint (phases 1 and 2): uncompressed tiles cost ~30 B/point on
  disk, so a 500 M-point cloud needs ~15 GB free. The indexer checks available
  quota before starting and reports the requirement; phase 4 compaction is the
  long-term answer.
- Two-pass build time (phase 1): the indexer reads the file twice, which for
  LAZ means two decompression passes, both chunk-parallel. The build shows
  progress and cancels cleanly. Its OPFS store is a persistent local cache: a
  later open of the same source reuses the built index after a
  source-fingerprint and cache-generation match. The cache is not durable (the
  browser or user may clear origin-private storage, and the indexer evicts
  least-recently-used stores past a soft byte cap), so caches do not
  accumulate without bound.
- Native decoder conformance (phase 0): the round-trip test checks the decoder
  against its own mirror encoder, which cannot catch a misreading of the
  laszip stream format shared by both. The invariant checks catch gross
  divergence on any real file at open time, and the phase-0 gate includes a
  conformance run against files written by mainstream laszip tooling before
  the fast path is enabled by default.
