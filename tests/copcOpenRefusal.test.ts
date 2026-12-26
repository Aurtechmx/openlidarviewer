/**
 * A COPC open whose hierarchy leads to no readable point data is refused, so
 * it never reaches the step that replaces the open scene. A partly readable
 * file still opens, a read that failed on the network keeps its own error, and
 * a cancel stays a cancel.
 */

import { describe, it, expect, vi } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { StreamingOctree } from '../src/render/streaming/StreamingOctree';
import { CopcSource } from '../src/io/copc/CopcSource';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { RangeReadError, type RangeSource } from '../src/io/range/RangeSource';
import { LoadError, describeLoadError } from '../src/io/loadErrors';
import { describeRemoteCopcError } from '../src/app/remoteSourceNaming';
import { isAbortError } from '../src/app/openStreaming';
import { buildSyntheticCopc, type SynthCopcResult } from './fixtures/copc/synthCopc';

const URL_ = 'https://data.example/scan.copc.laz';

/** The fixture as a range source that counts closes and can fail a read. */
function source(
  fixture: SynthCopcResult,
  onRead: (offset: number) => void | Promise<void> = () => {},
): RangeSource & { closes: number } {
  const inner = new ArrayBufferRangeSource(fixture.buffer, 'scan.copc.laz');
  return {
    closes: 0,
    id: () => inner.id(),
    kind: () => inner.kind(),
    size: () => inner.size(),
    async readRange(offset, length, signal) {
      await onRead(offset);
      return inner.readRange(offset, length, signal);
    },
    async close() { this.closes++; },
  };
}

const open = (range: RangeSource, signal?: AbortSignal) => StreamingPointCloud.open(range, 'scan.copc.laz', signal);

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (err) { return err; }
  throw new Error('expected the open to be refused');
}

/** Entry `i` of the page at `pageOffset`: offset u64 at +16, size i32 at +24. */
function moveEntry(f: SynthCopcResult, pageOffset: number, i: number, to: { offset?: number; size?: number }): void {
  const v = new DataView(f.buffer);
  if (to.offset !== undefined) v.setBigUint64(pageOffset + i * 32 + 16, BigInt(to.offset), true);
  if (to.size !== undefined) v.setInt32(pageOffset + i * 32 + 24, to.size, true);
}

function expectDamaged(err: unknown, declared: string): void {
  expect(err).toBeInstanceOf(LoadError);
  expect((err as LoadError).category).toBe('malformed-file');
  const message = (err as Error).message;
  expect(message).toContain('scan.copc.laz');
  expect(message).toContain(declared);
  expect(message).toMatch(/damaged or incomplete/);
  // The same words reach the drop zone and the URL field.
  expect(describeLoadError(err)).toBe(message);
  expect(describeRemoteCopcError(err, URL_)).toBe(message);
}

/** A root page with only references, to `children` pages of one node each. */
const referenceRoot = (children: number): SynthCopcResult => buildSyntheticCopc({
  pages: [
    { pageKey: [0, 0, 0, 0], nodes: [], childPages: Array.from({ length: children }, (_, i) => i + 1) },
    ...Array.from({ length: children }, (_, i) => ({
      pageKey: [1, i, 0, 0] as [number, number, number, number],
      nodes: [{ key: [1, i, 0, 0] as [number, number, number, number], pointCount: 50 }],
    })),
  ],
});
const childPage = (f: SynthCopcResult, i: number): number => f.rootHierOffset + f.rootHierSize + i * 32;

describe('a COPC with no readable data node is refused', () => {
  it('when its only entry is malformed', async () => {
    const range = source(buildSyntheticCopc({ corrupt: 'bad-hierarchy-entry', nodes: [{ key: [0, 0, 0, 0], pointCount: 1500 }] }));
    expectDamaged(await rejection(open(range)), '1,500');
    expect(range.closes).toBe(1);
  });

  it.each([
    ['starts past the end of the file', (f: SynthCopcResult) => ({ offset: f.buffer.byteLength + 4096 })],
    ['runs past the end of the file', () => ({ size: 1 << 20 })],
  ])('when its only entry %s', async (_label, to) => {
    const f = buildSyntheticCopc();
    moveEntry(f, f.rootHierOffset, 0, to(f));
    expectDamaged(await rejection(open(source(f))), '100');
  });

  it('when every page it refers to lies past the end of the file', async () => {
    const f = referenceRoot(2);
    for (const i of [0, 1]) moveEntry(f, f.rootHierOffset, i, { offset: f.buffer.byteLength + 32 * i + 32 });
    expectDamaged(await rejection(open(source(f))), '100');
  });

  it('when the header declares no points but the index holds a damaged entry', async () => {
    const f = buildSyntheticCopc({ corrupt: 'bad-hierarchy-entry', headerPointCount: 0 });
    const err = await rejection(open(source(f)));
    expect((err as Error).message).toMatch(/damaged or incomplete/);
  });
});

describe('a COPC whose index passes a limit before any readable node', () => {
  const message = 'scan.copc.laz was not opened: its index is over the limit of 2,000,000 nodes or 4,096 pages, and the part within the limit leads to no point data.';
  const pagesOf = (n: number) => ({ nodes: { length: n } as never, childPages: [], emptyKeys: [], errors: [] });

  it.each([
    ['the node limit', 1, 2_000_001],
    ['the page limit', 4_096, 0],
  ])('says so for %s, and not that the file is damaged', async (_name, children, nodes) => {
    const real = CopcSource.open;
    const opened = vi.spyOn(CopcSource, 'open').mockImplementation(async (...args) => {
      const src = await real.apply(CopcSource, args);
      const ref = src.rootPage.childPages[0]!;
      src.rootPage.childPages.splice(0, 1, ...Array.from({ length: children }, (_, i) => ({ ...ref, pageOffset: ref.pageOffset + i })));
      src.loadChildPage = async () => (nodes > 0 ? pagesOf(nodes) : { ...pagesOf(0), nodes: [] });
      return src;
    });
    const range = source(referenceRoot(1));
    const err = await rejection(open(range));
    opened.mockRestore();
    expect(err).toBeInstanceOf(LoadError);
    expect((err as LoadError).category).toBe('memory-constraint');
    expect((err as Error).message).toBe(message);
    expect(describeLoadError(err)).toBe(message);
    expect(range.closes).toBe(1);
  });
});

describe('a COPC that holds zero points', () => {
  it('is refused with its own message', async () => {
    const range = source(buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 0 }] }));
    const err = await rejection(open(range));
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toBe('scan.copc.laz holds 0 points, so there is nothing to show.');
    expect(describeLoadError(err)).toBe((err as Error).message);
    expect(range.closes).toBe(1);
  });

  const noEntries: Parameters<typeof buildSyntheticCopc>[0] = { pages: [{ pageKey: [0, 0, 0, 0], nodes: [] }] };
  it.each([
    ['its index has no bytes', noEntries],
    ['its cube has no size', { ...noEntries, halfsize: 0 }],
    ['its bounds are unset', { ...noEntries, headerMin: [Infinity, Infinity, Infinity], headerMax: [-Infinity, -Infinity, -Infinity] }],
  ] as Array<[string, Parameters<typeof buildSyntheticCopc>[0]]>)('says so when %s', async (_label, options) => {
    const err = await rejection(open(source(buildSyntheticCopc(options))));
    const message = 'This file holds 0 points, so there is nothing to show.';
    expect(describeLoadError(err)).toBe(message);
    expect(describeRemoteCopcError(err, URL_)).toBe(message);
  });

  it('is not claimed for a file that declares points and has an empty index', async () => {
    const err = await rejection(open(source(buildSyntheticCopc({ ...noEntries, headerPointCount: 100 }))));
    expect((err as LoadError).category).toBe('malformed-file');
    expect((err as Error).message).not.toContain('0 points,');
    expect(describeLoadError(err)).toMatch(/malformed or incomplete/);
  });
});

describe('a COPC with some readable data still opens', () => {
  it('through a root page that holds only references', async () => {
    const range = source(referenceRoot(2));
    const cloud = await open(range);
    expect(cloud.octree.nodes()).toHaveLength(2);
    expect(cloud.octree.isComplete).toBe(true);
    expect(range.closes).toBe(0);
  });

  it('beside an entry past the end of the file, and is not complete beside a malformed page', async () => {
    const f = buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 60 }, { key: [1, 0, 0, 0], pointCount: 40 }] });
    moveEntry(f, f.rootHierOffset, 0, { offset: f.buffer.byteLength + 10 });
    expect((await open(source(f))).sourcePointCount).toBe(100);

    const g = referenceRoot(2);
    moveEntry(g, g.rootHierOffset, 0, { offset: g.buffer.byteLength + 32 });
    const partial = await open(source(g));
    expect(partial.octree.nodes()).toHaveLength(1);
    expect(partial.octree.isComplete).toBe(false);
    expect(partial.hierarchyPageGaps().missing).toBe(1);
  });
});

describe('a read that failed is not a malformed file', () => {
  const offline = new RangeReadError('transport', 'data.example could not be reached.');

  it('keeps the network error when every page failed to load', async () => {
    const f = referenceRoot(2);
    const range = source(f, (at) => { if (at >= childPage(f, 0)) throw offline; });
    const err = await rejection(open(range));
    expect(err).toBe(offline);
    expect(describeRemoteCopcError(err, URL_)).toContain('could not be reached');
    expect(describeRemoteCopcError(err, URL_)).not.toMatch(/damaged|malformed/);
    expect(range.closes).toBe(1);
  });

  it('keeps it when only the last page failed and the one before it was damaged', async () => {
    const f = referenceRoot(2);
    moveEntry(f, childPage(f, 0), 0, { offset: 0 });
    const range = source(f, (at) => { if (at === childPage(f, 1)) throw offline; });
    expect(await rejection(open(range))).toBe(offline);
  });

  it('opens when another page did load', async () => {
    const f = referenceRoot(2);
    const cloud = await open(source(f, (at) => { if (at === childPage(f, 1)) throw offline; }));
    expect(cloud.octree.nodes()).toHaveLength(1);
  });
});

describe('a local file that becomes unreadable during the hierarchy read', () => {
  const gone = (): DOMException => new DOMException('The requested file could not be read, typically due to permission problems.', 'NotReadableError');
  /** The fixture as a file picked from the disk, whose reads fail with `fail` once a child page is asked for. */
  function local(f: SynthCopcResult, fail: () => unknown, from = childPage(f, 0)): RangeSource & { closes: number } {
    return Object.assign(source(f, (at) => { if (at >= from) throw fail(); }), { kind: () => 'local-file' as const });
  }

  it.each([
    ['NotReadableError', gone],
    ['NotFoundError', () => new DOMException('A requested file or directory could not be found.', 'NotFoundError')],
  ])('is reported as unreadable, not as damaged (%s)', async (_name, fail) => {
    const range = local(referenceRoot(2), fail);
    const err = await rejection(open(range));
    expect(err).toBeInstanceOf(LoadError);
    expect(describeLoadError(err)).toBe('scan.copc.laz could not be read. It may have been moved, changed or disconnected since it was chosen. Choose it again.');
    expect((err as Error & { cause?: unknown }).cause).toBeInstanceOf(DOMException);
    expect(range.closes).toBe(1);
  });

  it('opens when another page was read before', async () => {
    const f = referenceRoot(2);
    expect((await open(local(f, gone, childPage(f, 1)))).octree.nodes()).toHaveLength(1);
  });

  it('is not claimed for a local file whose pages were read and are damaged, or for a cancel', async () => {
    const f = referenceRoot(1);
    moveEntry(f, childPage(f, 0), 0, { offset: 0 });
    expectDamaged(await rejection(open(local(f, gone, Infinity))), '50');
    const cancel = new AbortController();
    const g = referenceRoot(2);
    const err = await rejection(open(local(g, () => { cancel.abort(); return gone(); }), cancel.signal));
    expect(isAbortError(err)).toBe(true);
  });
});

describe('a cancel during the hierarchy read', () => {
  it('stays a cancel when the last page has no readable node', async () => {
    const f = referenceRoot(1);
    moveEntry(f, childPage(f, 0), 0, { offset: 0 });
    const cancel = new AbortController();
    const range = source(f, (at) => { if (at === childPage(f, 0)) cancel.abort(); });
    const err = await rejection(open(range, cancel.signal));
    expect(isAbortError(err)).toBe(true);
    expect(range.closes).toBe(1);
  });
});

it('the lower-level reader still opens a refused file for diagnostics', async () => {
  const range = source(buildSyntheticCopc({ corrupt: 'bad-hierarchy-entry' }));
  const octree = new StreamingOctree(await CopcSource.open(range));
  await octree.loadFullHierarchy();
  expect(octree.nodes()).toHaveLength(0);
  expect(octree.errors[0]).toMatch(/malformed/);
});
