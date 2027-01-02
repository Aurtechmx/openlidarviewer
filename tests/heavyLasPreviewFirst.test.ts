/**
 * heavyLasPreviewFirst.test.ts — the heavy open shows a preview before the index.
 *
 * A multi-gigabyte LAS/LAZ takes a long time to index out of core, and until the
 * index returns nothing is on screen. The preview-first path reads a bounded,
 * stratified SAMPLE of the cloud and attaches it immediately through the same
 * `attachStreamingCloud` the real source uses, then replaces it with the full
 * streamed index when the build completes. These cases pin that behaviour:
 *
 *  1. ordering — a preview (a `PreviewCloudSource`, reporting the SAMPLE count)
 *     is attached BEFORE the index build resolves; the full `OlvTileSource` (the
 *     real count) is attached second, replacing it.
 *  2. stratified + bounded — the sample's reads span the whole file and no
 *     whole-file read happens (an instrumented range plus a `File.arrayBuffer`
 *     spy).
 *  3. cancel — cancelling during the preview or the index tears down cleanly:
 *     the preview is detached, no store is left in OPFS.
 *  4. honesty — the preview reports its sample size, not the file total, and its
 *     octree is marked incomplete.
 *
 * The browser seams are the repo's usual fakes: OPFS is `tests/support/fakeOpfs`
 * and the "worker" runs the real build in process. The one addition is a
 * DEFERRED runIndex, so a test can observe the scene while the build is pending.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, type Mock } from 'vitest';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { RangeSource, RangeSourceKind } from '../src/io/range/RangeSource';
import { fakeOpfs } from './support/fakeOpfs';
import { lasBytes, makeDeps, spyFile } from './support/heavyLasHarness';
import { buildLocalOocStore } from '../src/io/heavy/localOocBuild';
import { OlvTileSource, PreviewCloudSource } from '../src/io/heavy/OlvTileSource';
import { datasetIdentity, sameDataset } from '../src/geo/CrsService';
import { buildPreviewSample } from '../src/io/heavy/previewSampler';
import { buildTileStoreFromLas, buildTileStoreFromLaz } from '../src/io/heavy/tileStoreBuilder';
import { memorySpill } from './support/tileStoreFile';
import {
  openLocalHeavyLas,
  type HeavyLasBridgeEnv,
} from '../src/app/openLocalHeavyLas';
import type { StorageEstimateReading } from '../src/io/heavy/storagePreflight';

/** A range source that records each read's absolute offset and length, so a
 *  test can prove the sample spans the file and never reads it whole. */
class RecordingRange implements RangeSource {
  readonly reads: Array<{ offset: number; length: number }> = [];
  private readonly inner: RangeSource;
  constructor(inner: RangeSource) {
    this.inner = inner;
  }
  id(): string {
    return this.inner.id();
  }
  kind(): RangeSourceKind {
    return this.inner.kind();
  }
  size(): Promise<number> {
    return this.inner.size();
  }
  async readRange(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
    const buf = await this.inner.readRange(offset, length, signal);
    this.reads.push({ offset, length: buf.byteLength });
    return buf;
  }
}

/** A deferred so a test can hold the build pending, then release it. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEnv(opts: {
  range: RangeSource;
  gate?: Promise<void>;
  onBuildStart?: () => void;
}): { env: HeavyLasBridgeEnv; opfs: ReturnType<typeof fakeOpfs> } {
  const opfs = fakeOpfs({ syncAccess: true, fileMove: true });
  const reading: StorageEstimateReading = { available: true, quotaBytes: 200_000_000_000, usageBytes: 0 };
  const env: HeavyLasBridgeEnv = {
    capable: () => true,
    openRange: () => opts.range,
    getOpfsRoot: async () => opfs.root,
    readStorage: async () => reading,
    async runIndex(req) {
      opts.onBuildStart?.();
      if (opts.gate) await opts.gate;
      return buildLocalOocStore(opts.range, opfs.root, req.storeName, {
        pointsPerLeaf: req.pointsPerLeaf,
        memoryBudgetBytes: req.memoryBudgetBytes,
        maxDepth: req.maxDepth,
        batchPoints: 4096,
        signal: req.signal,
        onPhase: req.onPhase,
      });
    },
  };
  return { env, opfs };
}

/**
 * Wait until `cond` holds, letting the sampler's awaits drain.
 *
 * Bounded by elapsed time, not by a count of scheduler turns. The preview
 * sampler yields once per batch, so the number of turns before the condition
 * holds tracks the batch size and the host's scheduling, not whether the code
 * under test is correct — a fixed count expired on the slower Windows runner
 * while the work was still progressing. The budget is well under the 15 s test
 * timeout, so a condition that never holds still fails here with this message.
 */
async function waitFor(cond: () => boolean, budgetMs = 10_000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error(`waitFor timed out after ${budgetMs} ms`);
}

describe('heavy open — preview-first attach and swap', () => {
  it('attaches a preview before the index, then replaces it with the full source', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, attachStreamingCloud, attached } = makeDeps();

    const gate = deferred<void>();
    let buildStarted = false;
    const { env } = makeEnv({ range, gate: gate.promise, onBuildStart: () => (buildStarted = true) });

    const open = openLocalHeavyLas(file, new AbortController().signal, deps, env);

    // The index build has begun (and is gated). The preview must already be up,
    // since the executor attaches it before it calls runIndex.
    await waitFor(() => buildStarted);
    expect(attachStreamingCloud).toHaveBeenCalledTimes(1);
    const preview = attached[0] as PreviewCloudSource;
    expect(preview).toBeInstanceOf(PreviewCloudSource);
    // The preview reports the SAMPLE size — fewer than the file's points.
    expect(preview.sourcePointCount).toBeGreaterThan(0);
    expect(preview.sourcePointCount).toBeLessThanOrEqual(n);
    expect(preview.octree.isComplete).toBe(false);

    // Release the build. The full source attaches second and replaces the preview.
    gate.resolve();
    const result = await open;
    expect(result.status).toBe('attached');
    expect(attachStreamingCloud).toHaveBeenCalledTimes(2);
    const full = attached[1] as OlvTileSource;
    expect(full).toBeInstanceOf(OlvTileSource);
    expect(full.sourcePointCount).toBe(n);
  });

  it('gives the preview the CRS the file declares', async () => {
    const plain = new Uint8Array(lasBytes(400_000));
    const keys = Uint16Array.from([1, 1, 0, 2, 1024, 0, 1, 1, 3072, 0, 1, 32612]);
    const vlr = new Uint8Array(54 + keys.byteLength);
    vlr.set(new TextEncoder().encode('LASF_Projection'), 2);
    new DataView(vlr.buffer).setUint16(18, 34735, true);
    new DataView(vlr.buffer).setUint16(20, keys.byteLength, true);
    vlr.set(new Uint8Array(keys.buffer), 54);
    const h = new DataView(plain.buffer);
    const headerSize = h.getUint16(94, true);
    const at = h.getUint32(96, true);
    expect([at, h.getUint32(100, true)]).toEqual([headerSize, 0]);
    const bytes = new Uint8Array(plain.length + vlr.length);
    bytes.set(plain.subarray(0, headerSize));
    bytes.set(vlr, headerSize);
    bytes.set(plain.subarray(at), headerSize + vlr.length);
    new DataView(bytes.buffer).setUint32(96, at + vlr.length, true);
    new DataView(bytes.buffer).setUint32(100, 1, true);
    const { file } = spyFile('heavy.las', bytes.byteLength);
    const { deps, attached } = makeDeps();
    const published = deps.streaming.crsCoordinator.refreshCrsForStreamingCloud as unknown as Mock;
    const gate = deferred<void>();
    let buildStarted = false;
    const { env } = makeEnv({ range: new ArrayBufferRangeSource(bytes.buffer), gate: gate.promise, onBuildStart: () => (buildStarted = true) });
    const open = openLocalHeavyLas(file, new AbortController().signal, { ...deps, sourceDigest: Promise.resolve('digest-of-file') }, env);
    await waitFor(() => buildStarted);
    const preview = attached[0] as PreviewCloudSource;
    expect(preview).toBeInstanceOf(PreviewCloudSource);
    expect(preview.crs()?.epsg).toBe(32612);
    // The app is told while the index is still being built.
    expect(published.mock.calls.map((c) => c[0])).toEqual([preview]);
    gate.resolve();
    await open;
    const full = attached[1] as OlvTileSource;
    expect(published.mock.calls.map((c) => c[0])).toEqual([preview, full]);
    // A CRS correction made on the preview is remembered for the finished scan.
    const [onPreview, onFull] = [datasetIdentity(preview), datasetIdentity(full)];
    expect(onPreview?.pointCount).toBe(onFull?.pointCount);
    expect(onPreview?.digest).toBe('digest-of-file');
    expect(onFull?.digest).toBe('digest-of-file');
    expect(sameDataset(onPreview, onFull)).toBe(true);
  });

  it('hands on the preview, then the finished scan, beside an open static layer too', async () => {
    // The CRS of the static layer stays the current one: `tests/crsBesideStream.test.ts`.
    const buffer = lasBytes(400_000);
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, attached } = makeDeps();
    const viewer = deps.getViewer();
    Object.assign(viewer, { clouds: () => ['layer-1'], getCloud: () => ({}) });
    const published = deps.streaming.crsCoordinator.refreshCrsForStreamingCloud as unknown as Mock;
    const { env } = makeEnv({ range: new ArrayBufferRangeSource(buffer) });
    await openLocalHeavyLas(file, new AbortController().signal, deps, env);
    expect(attached[0]).toBeInstanceOf(PreviewCloudSource);
    expect(published.mock.calls.map((c) => c[0])).toEqual([attached[0], attached[1]]);
  });

  it('samples across the whole file with bounded reads, never the whole file', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const fileBytes = buffer.byteLength;
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));
    const { file, arrayBuffer } = spyFile('heavy.las', fileBytes);
    const { deps } = makeDeps();
    const { env } = makeEnv({ range });

    const result = await openLocalHeavyLas(file, new AbortController().signal, deps, env);
    expect(result.status).toBe('attached');

    // The whole-file read never happened.
    expect(arrayBuffer).not.toHaveBeenCalled();

    // The sample's point-data reads (past the header/VLR region) span the file:
    // the earliest and the latest start far apart, across most of the file.
    const offsetToPointData = 375; // LAS 1.4 minimal header; point reads are well past it.
    const pointReads = range.reads.filter((r) => r.offset >= offsetToPointData);
    const offsets = pointReads.map((r) => r.offset);
    const earliest = Math.min(...offsets);
    const latest = Math.max(...offsets);
    expect(pointReads.length).toBeGreaterThan(8);
    // A front-only sample would put every read near the start; a stratified one
    // reaches into the last third of the file.
    expect(latest - earliest).toBeGreaterThan(fileBytes / 2);

    // No single read approaches the file: the sliced reader's fixed 4 MiB header
    // cap plus at most one stratum batch, independent of the file size.
    const READ_CAP = 4 * 1024 * 1024 + 1 * 1024 * 1024;
    const largest = Math.max(...range.reads.map((r) => r.length));
    expect(largest).toBeLessThanOrEqual(READ_CAP);
    expect(largest).toBeLessThan(fileBytes);
  });

  it('tears down the preview and leaves no store when cancelled during the index', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, attachStreamingCloud, detachStreamingCloud, attached } = makeDeps();
    const controller = new AbortController();

    const gate = deferred<void>();
    const { env, opfs } = makeEnv({
      range,
      gate: gate.promise,
      onBuildStart: () => {
        // The build has started and the preview is up; cancel now, then let the
        // gated build observe the abort and throw.
        controller.abort();
        gate.resolve();
      },
    });

    const result = await openLocalHeavyLas(file, controller.signal, deps, env);

    expect(result.status).toBe('cancelled');
    // The preview WAS attached, and it WAS detached — no stuck preview.
    expect(attachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(attached[0]).toBeInstanceOf(PreviewCloudSource);
    expect(detachStreamingCloud).toHaveBeenCalledTimes(1);
    // The partial store was discarded.
    expect(opfs.topLevel()).toEqual([]);
    // The preview's attach hid the empty state and revealed the dock and nav
    // bar over an empty viewer; with the preview gone the empty state is back.
    expect(deps.restoreEmptyState).toHaveBeenCalledTimes(1);
  });

  it('restores the empty state when the build fails after the preview on an empty viewer', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, attachStreamingCloud, detachStreamingCloud } = makeDeps();
    const { env } = makeEnv({ range });
    env.runIndex = async () => { throw new Error('index build failed'); };

    const result = await openLocalHeavyLas(file, new AbortController().signal, deps, env);

    expect(result.status).toBe('failed');
    expect(attachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(detachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(deps.restoreEmptyState).toHaveBeenCalledTimes(1);
  });
});

describe('closing the scan while its preview is on screen', () => {
  // As the Viewer does: a detach closes the source while it is still the stream,
  // and an attach commits by detaching the old stream and mounting the new one
  // in the same synchronous step, unless its signal has aborted.
  function closingViewer() {
    const made = makeDeps();
    let current: { close?(): Promise<void> } | null = null;
    const detach = (): void => {
      void current?.close?.();
      current = null;
      made.viewer.hasStreamingCloud = false;
    };
    made.detachStreamingCloud.mockImplementation(detach);
    made.attachStreamingCloud.mockImplementation(async (source: unknown, ...rest: unknown[]) => {
      await Promise.resolve();
      if ((rest[4] as AbortSignal | undefined)?.aborted) throw new DOMException('cancelled before commit', 'AbortError');
      detach();
      current = source as { close?(): Promise<void> };
      made.viewer.hasStreamingCloud = true;
      made.attached.push(source);
    });
    return { ...made, closeScan: detach };
  }

  it('ends the index build, so the closed scan does not come back', async () => {
    const buffer = lasBytes(400_000);
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, viewer, attached, closeScan } = closingViewer();
    const gate = deferred<void>();
    let build: AbortSignal | undefined;
    const { env, opfs } = makeEnv({ range: new ArrayBufferRangeSource(buffer), gate: gate.promise });
    const run = env.runIndex!;
    env.runIndex = (req) => { build = req.signal; return run(req); };
    const cancel = new AbortController();

    const open = openLocalHeavyLas(file, cancel.signal, deps, env);
    await waitFor(() => build !== undefined);
    expect(attached[0]).toBeInstanceOf(PreviewCloudSource);
    closeScan();
    await Promise.resolve();
    expect(build!.aborted).toBe(true);
    expect(cancel.signal.aborted).toBe(false);
    gate.resolve();

    expect((await open).status).toBe('cancelled');
    expect(attached).toHaveLength(1);
    expect(viewer.hasStreamingCloud).toBe(false);
    expect(opfs.topLevel()).toEqual([]);
  });

  it('does not take the finished source replacing the preview for a close', async () => {
    const buffer = lasBytes(400_000);
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, viewer, attached } = closingViewer();
    const { env } = makeEnv({ range: new ArrayBufferRangeSource(buffer) });

    expect((await openLocalHeavyLas(file, new AbortController().signal, deps, env)).status).toBe('attached');
    expect(attached).toHaveLength(2);
    expect(attached[1]).toBeInstanceOf(OlvTileSource);
    expect(viewer.hasStreamingCloud).toBe(true);
  });

  it('reports a build that fails under a preview as failed, not cancelled', async () => {
    const buffer = lasBytes(400_000);
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps } = closingViewer();
    const { env } = makeEnv({ range: new ArrayBufferRangeSource(buffer) });
    env.runIndex = async () => { throw new Error('index build failed'); };

    expect((await openLocalHeavyLas(file, new AbortController().signal, deps, env)).status).toBe('failed');
  });
});

describe('heavy open over a stream that is already on screen', () => {
  // The preview attaches as a stream, and a stream attach disposes the one on
  // screen. A build that then failed or was cancelled detached the preview and
  // left nothing, so the stream the user had was gone for a file that never
  // opened. Over a live stream the open shows no preview.
  it('leaves the stream in place when the open is cancelled during the index', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, viewer, attachStreamingCloud, detachStreamingCloud } = makeDeps();
    viewer.hasStreamingCloud = true;
    const controller = new AbortController();
    const { env } = makeEnv({
      range,
      onBuildStart: () => controller.abort(),
    });

    const result = await openLocalHeavyLas(file, controller.signal, deps, env);

    expect(result.status).toBe('cancelled');
    expect(attachStreamingCloud).not.toHaveBeenCalled();
    expect(detachStreamingCloud).not.toHaveBeenCalled();
    // The stream the user had is still the scene: nothing to restore.
    expect(deps.restoreEmptyState).not.toHaveBeenCalled();
  });

  it('attaches only the full source when the build completes', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));
    const { file } = spyFile('heavy.las', buffer.byteLength);
    const { deps, viewer, attachStreamingCloud, attached } = makeDeps();
    viewer.hasStreamingCloud = true;
    const { env } = makeEnv({ range });

    const result = await openLocalHeavyLas(file, new AbortController().signal, deps, env);

    expect(result.status).toBe('attached');
    expect(attachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(attached[0]).toBeInstanceOf(OlvTileSource);
  });
});

describe('buildPreviewSample — stratified, bounded, honest', () => {
  it('reports the sample size, not the file total, and spans the file', async () => {
    const n = 400_000;
    const buffer = lasBytes(n);
    const range = new RecordingRange(new ArrayBufferRangeSource(buffer));

    // A small target so the sample is clearly a fraction of the file.
    const sample = await buildPreviewSample(
      range,
      { format: 'las', offsetToPointData: 375 },
      { targetPoints: 40_000, strata: 32 },
    );
    if (!sample) throw new Error('expected a sample');

    // Honesty: the sample count is well under the file total.
    expect(sample.pointCount).toBeGreaterThan(0);
    expect(sample.pointCount).toBeLessThanOrEqual(40_000);
    expect(sample.pointCount).toBeLessThan(n);

    // A PreviewCloudSource over it claims only the sample and is incomplete.
    const src = new PreviewCloudSource({ id: 'p', name: 'heavy.las', sample });
    expect(src.sourcePointCount).toBe(sample.pointCount);
    expect(src.octree.isComplete).toBe(false);

    // The chunk read rejects on an aborted signal instead of throwing.
    const node = src.octree.nodes().find((x) => x.record.pointCount > 0)!;
    const ctrl = new AbortController();
    ctrl.abort();
    let read: Promise<ArrayBuffer> | undefined;
    expect(() => { read = src.readNodeChunk(node.record, ctrl.signal); }).not.toThrow();
    await expect(read).rejects.toThrow();
    expect((await src.readNodeChunk(node.record)).byteLength).toBe(sample.records.byteLength);

    // Spread: reads reach deep into the file, not just the front.
    const pointReads = range.reads.filter((r) => r.offset >= 375);
    const spread = Math.max(...pointReads.map((r) => r.offset)) - Math.min(...pointReads.map((r) => r.offset));
    expect(spread).toBeGreaterThan(buffer.byteLength / 2);
  });

  it('states the same truncation as the finished index, for a count too low and a file cut short', async () => {
    const counted = (buffer: ArrayBuffer, count: number): ArrayBuffer => {
      const out = buffer.slice(0);
      new DataView(out).setBigUint64(247, BigInt(count), true);
      return out;
    };
    const laz = readFileSync(resolve(__dirname, 'fixtures', 'multichunk.laz'));
    const lazBuffer = laz.buffer.slice(laz.byteOffset, laz.byteOffset + laz.byteLength) as ArrayBuffer;
    const las = lasBytes(90_000);
    for (const [kind, buffer, truncation] of [
      ['las', las, null],
      ['las', counted(las, 60_000), { read: 60_000, declared: 90_000, lowCount: true }],
      ['las', counted(las, 100_000), { read: 90_000, declared: 100_000 }],
      ['laz', lazBuffer, null],
      ['laz', counted(lazBuffer, 70_000), { read: 70_000, declared: 120_000, lowCount: true }],
    ] as const) {
      const facts = { format: kind, offsetToPointData: new DataView(buffer).getUint32(96, true) };
      const sample = (await buildPreviewSample(new ArrayBufferRangeSource(buffer), facts, { targetPoints: 5_000 }))!;
      const preview = new PreviewCloudSource({ id: 'p', name: `a.${kind}`, sample });
      const spill = memorySpill();
      const built = await (kind === 'las' ? buildTileStoreFromLas : buildTileStoreFromLaz)(new ArrayBufferRangeSource(buffer), spill);
      const index = new OlvTileSource({ id: 'i', name: `a.${kind}`, store: built.reader, tiles: built.tiles });
      expect(index.truncation).toEqual(truncation);
      expect(preview.truncation ?? null).toEqual(truncation);
    }
  });

  it('returns null for a file too small to be worth a preview', async () => {
    const buffer = lasBytes(10_000);
    const range = new ArrayBufferRangeSource(buffer);
    const sample = await buildPreviewSample(range, { format: 'las', offsetToPointData: 375 });
    expect(sample).toBeNull();
  });
});
