/**
 * A COPC index that contradicts itself opens and is not reported complete: a
 * hierarchy page or a node listed twice, a node or a page listed under a page of
 * another key, and nodes whose compressed ranges overlap. The area read of the
 * same file is incomplete for the same reason. A page reference and a data node
 * of the same key, an empty node and ranges that touch are sound.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { planEditableCopy, buildEditableCopy } from '../src/app/editableClipCopy';
import { withHierarchyGaps } from '../src/app/areaReceiptReplay';
import { readStreamedCorridor } from '../src/app/groundCompareStream';
import { problemWords } from '../src/app/indexGapReason';
import { readStreamCrop } from '../src/app/streamCropExport';
import { readCopcArea } from '../src/io/copc/copcAreaReader';
import { overlappingNodes } from '../src/io/copc/copcHierarchy';
import { CopcSource } from '../src/io/copc/CopcSource';
import type { ChildPageRef } from '../src/io/copc/copcTypes';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { RangeReadError } from '../src/io/range/RangeSource';
import { fullCloudGradeCoverage } from '../src/render/streaming/fullCloudGrade';
import { buildSamplingPlan } from '../src/render/streaming/samplingPlan';
import { StreamingOctree } from '../src/render/streaming/StreamingOctree';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { StreamingScheduler } from '../src/render/streaming/StreamingScheduler';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { buildSyntheticCopc, type SynthKey, type SynthPage } from './fixtures/copc/synthCopc';

const ROOT: SynthKey = [0, 0, 0, 0];
const CHILD: SynthKey = [1, 0, 0, 0];
const root = { key: ROOT, pointCount: 100 };
const child = { key: CHILD, pointCount: 50 };
const open = (buffer: ArrayBuffer): Promise<StreamingPointCloud> => StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'index.copc.laz');

/** Two nodes in the root page, the second one's range starting `shift` bytes from the first one's start. */
function shifted(shift: number): ArrayBuffer {
  const f = buildSyntheticCopc({ nodes: [root, child] });
  const view = new DataView(f.buffer);
  view.setBigUint64(f.rootHierOffset + 32 + 16, view.getBigUint64(f.rootHierOffset + 16, true) + BigInt(shift), true);
  return f.buffer;
}

describe('a hierarchy page listed more than once', () => {
  const cases: ReadonlyArray<readonly [string, SynthPage[], number]> = [
    ['the root page lists itself', [{ pageKey: ROOT, nodes: [root], childPages: [0] }], 1],
    ['a child page lists itself', [{ pageKey: ROOT, nodes: [root], childPages: [1] }, { pageKey: CHILD, nodes: [child], childPages: [1] }], 2],
    ['a child page lists the root', [{ pageKey: ROOT, nodes: [root], childPages: [1] }, { pageKey: CHILD, nodes: [child], childPages: [0] }], 2],
    ['one page is listed twice', [{ pageKey: ROOT, nodes: [root], childPages: [1, 1] }, { pageKey: CHILD, nodes: [child] }], 2],
  ];
  it.each(cases)('%s: the scan opens and is not complete', async (_name, pages, nodes) => {
    const { octree } = await open(buildSyntheticCopc({ pages }).buffer);
    expect(octree.nodes()).toHaveLength(nodes);
    expect(octree.pointTotals.status).toBe('EXACT');
    expect(octree.errors).toEqual([expect.stringMatching(/^hierarchy page at \d+ is listed more than once$/)]);
    expect(octree.isComplete).toBe(false);
    // Reading the page again would not settle it, so no retry is offered.
    expect(octree.pageGaps()).toEqual({ missing: 0, retrying: 0 });
  });

  it('is still reported when the page loads only on a retry', async () => {
    const pages = [{ pageKey: ROOT, nodes: [root], childPages: [1, 1] }, { pageKey: CHILD, nodes: [child] }];
    const source = await CopcSource.open(new ArrayBufferRangeSource(buildSyntheticCopc({ pages }).buffer));
    const load = source.loadChildPage.bind(source);
    let down = true;
    source.loadChildPage = (ref: ChildPageRef, signal) => (down ? Promise.reject(new Error('down')) : load(ref, signal));
    const octree = new StreamingOctree(source);
    await octree.loadFullHierarchy();
    down = false;
    await octree.retryMissingPages(new AbortController().signal);
    expect(octree.nodes()).toHaveLength(2);
    expect(octree.errors).toEqual([expect.stringContaining('is listed more than once')]);
    expect(octree.isComplete).toBe(false);
  });

  it('a page reference and a data node may share a key, in one page or in two', async () => {
    const pages = [{ pageKey: ROOT, nodes: [root, child], childPages: [1] }, { pageKey: CHILD, nodes: [{ key: [2, 0, 0, 0] as SynthKey, pointCount: 5 }] }];
    const { octree } = await open(buildSyntheticCopc({ pages }).buffer);
    expect(octree.errors).toEqual([]);
    expect(octree.isComplete).toBe(true);
  });
});

describe('a node listed more than once with the same values', () => {
  const data = (key: SynthKey, pointCount: number) => ({ key, pointCount, byteSize: pointCount * 30 });
  const nodes = [data(ROOT, 100), data(CHILD, 50)];

  /** The file whose hierarchy entry `to` is a copy of entry `from`; the header counts each node once. */
  function repeated(pages: SynthPage[], from: number, to: number): ArrayBuffer {
    const f = buildSyntheticCopc({ pages, headerPointCount: 150 });
    const entry = (i: number): number => f.rootHierOffset + i * 32;
    new Uint8Array(f.buffer).copyWithin(entry(to), entry(from), entry(from) + 32);
    return f.buffer;
  }
  const onePage = repeated([{ pageKey: ROOT, nodes: [...nodes, data(CHILD, 50)] }], 1, 2);
  const twoPages = repeated([{ pageKey: ROOT, nodes, childPages: [1] }, { pageKey: CHILD, nodes: [data(CHILD, 50)] }], 1, 3);
  const once = buildSyntheticCopc({ pages: [{ pageKey: ROOT, nodes }] }).buffer;

  /** The area read, with and without the gaps the open found, of a square around the origin or far from the child node. */
  async function area(cloud: StreamingPointCloud, at: number) {
    const ring = [[at - 5, at - 5], [at + 5, at - 5], [at + 5, at + 5], [at - 5, at + 5]] as const;
    const read = await readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring, renderOrigin: cloud.renderOrigin });
    return { read, whole: withHierarchyGaps(read, cloud.octree) };
  }

  it.each([['in one page', onePage], ['in two pages', twoPages]])('%s: the open and the area read both report it, and read it once', async (_name, file) => {
    const cloud = await open(file);
    expect(cloud.octree.nodes()).toHaveLength(2);
    expect(cloud.octree.pointTotals.status).toBe('EXACT');
    expect(cloud.octree.errors).toEqual(['node 1-0-0-0 is listed more than once']);
    expect(cloud.octree.isComplete).toBe(false);
    const { read, whole } = await area(cloud, 0);
    expect(read.pointsInside).toBe((await area(await open(once), 0)).read.pointsInside);
    expect(read.problems).toEqual(['node 1-0-0-0 is listed more than once; its first entry was read']);
    expect(whole.complete).toBe(false);
    // An area the repeated node does not reach is of the same file.
    const far = await area(cloud, 900);
    expect(far.read.problems).toEqual([]);
    expect(far.whole.complete).toBe(false);
  });

  it('many repeats in a page are one error', async () => {
    const f = buildSyntheticCopc({ nodes: [...nodes, ...Array.from({ length: 50 }, () => data(CHILD, 50))], headerPointCount: 150 });
    const bytes = new Uint8Array(f.buffer);
    for (let i = 2; i < 52; i++) bytes.copyWithin(f.rootHierOffset + i * 32, f.rootHierOffset + 32, f.rootHierOffset + 64);
    expect((await open(f.buffer)).octree.errors).toHaveLength(1);
  });

  it('listed again with other values, the file is refused', async () => {
    const file = repeated([{ pageKey: ROOT, nodes: [...nodes, data(CHILD, 50)] }], 1, 2);
    const at = Number(new DataView(file).getBigUint64(375 + 54 + 40, true)) + 2 * 32;
    new DataView(file).setInt32(at + 28, 49, true);
    await expect(open(file)).rejects.toThrow('HIERARCHY_CONFLICT');
  });

  it('listed once, both are complete', async () => {
    const cloud = await open(once);
    expect(cloud.octree.errors).toEqual([]);
    expect(cloud.octree.isComplete).toBe(true);
    const { whole } = await area(cloud, 0);
    expect(whole.problems).toEqual([]);
    expect(whole.complete).toBe(true);
  });
});

describe('an entry listed under a page of another key', () => {
  const RIGHT: SynthKey = [1, 1, 0, 0];
  const at = (key: SynthKey, pointCount: number) => ({ key, pointCount, byteSize: pointCount * 30 });
  const under = (nodes: SynthPage['nodes'], childPages?: number[]): SynthPage[] => [
    { pageKey: ROOT, nodes: [at(ROOT, 100)], childPages: [1] },
    { pageKey: CHILD, nodes: [at(CHILD, 50), ...nodes], ...(childPages ? { childPages } : {}) },
  ];
  const strayNode = under([at(RIGHT, 5), at([1, 0, 1, 0], 5)]);
  const strayPage = [...under([], [2]), { pageKey: RIGHT, nodes: [at(RIGHT, 5)] }];
  const everywhere = [[-20, -20], [1020, -20], [1020, 1020], [-20, 1020]] as const;
  const area = (cloud: StreamingPointCloud) =>
    readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring: everywhere, renderOrigin: cloud.renderOrigin });

  it.each<[string, SynthPage[], string]>([
    ['nodes', strayNode, 'hierarchy page 1-0-0-0 lists node 1-1-0-0, which is not beneath it'],
    ['a page', strayPage, 'hierarchy page 1-0-0-0 refers to page 1-1-0-0, which is not beneath it'],
  ])('%s: the open and the area read both report it', async (_name, pages, said) => {
    const cloud = await open(buildSyntheticCopc({ pages }).buffer);
    expect(cloud.octree.pointTotals.status).toBe('EXACT');
    // The nodes of one page are one error.
    expect(cloud.octree.errors).toEqual([said]);
    expect(cloud.octree.isComplete).toBe(false);
    expect((await area(cloud)).problems).toContain(said);
  });

  it('entries beneath their page, at any depth, are sound', async () => {
    const pages: SynthPage[] = [...under([at([3, 3, 1, 2], 5)], [2]), { pageKey: [2, 1, 1, 1], nodes: [at([2, 1, 1, 1], 5), at([4, 7, 5, 4], 5)] }];
    const cloud = await open(buildSyntheticCopc({ pages }).buffer);
    expect(cloud.octree.errors).toEqual([]);
    expect(cloud.octree.isComplete).toBe(true);
    expect((await area(cloud)).problems.filter((p) => p.includes('beneath'))).toEqual([]);
  });
});

describe('a clip export and an editable copy of a file whose index has a gap', () => {
  const nodes = [ROOT, CHILD].map((key, i) => ({ key, pointCount: 100 - 50 * i, byteSize: (100 - 50 * i) * 30 }));
  /** Every record of the file at x = y = 1000, z = 50: in the root node, far from node 1-0-0-0. */
  function file(header: number, repeat: boolean): ArrayBuffer {
    const f = buildSyntheticCopc({ nodes: repeat ? [...nodes, nodes[1]!] : nodes, headerPointCount: header });
    const view = new DataView(f.buffer);
    if (repeat) new Uint8Array(f.buffer).copyWithin(f.rootHierOffset + 64, f.rootHierOffset + 32, f.rootHierOffset + 64);
    for (let i = 0; i < 100; i++) {
      const r = view.getUint32(96, true) + i * 30;
      [100_000, 100_000, 5_000].forEach((v, a) => view.setInt32(r + a * 4, v, true));
    }
    return f.buffer;
  }
  const ask = async (buffer: ArrayBuffer) => askOf(await open(buffer));
  async function askOf(cloud: StreamingPointCloud) {
    const o = cloud.renderOrigin;
    const clip = {
      box: { min: [990 - o[0], 990 - o[1], 40 - o[2]] as [number, number, number], max: [1010 - o[0], 1010 - o[1], 60 - o[2]] as [number, number, number] },
      mode: 'keep-inside' as const, enabled: true,
    };
    const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
    const signal = new AbortController().signal;
    const crop = await readStreamCrop(viewer, clip, signal, () => {});
    const plan = planEditableCopy(cloud, clip, { renderBudget: 4e6, isMobile: false, deviceMemoryGB: 8 });
    const copy = await buildEditableCopy(viewer, clip, { epsg: 32611, name: 'UTM 11N' } as never, 1e6, signal, () => {});
    return { crop, plan, copy };
  }

  it.each<[string, ArrayBuffer, string]>([
    ['a node listed twice away from the box', file(150, true), 'node 1-0-0-0 is listed more than once'],
    ['a header that counts more points than the nodes hold', file(160, false), 'LAS header declares 160 points but the resolved hierarchy sums to 150'],
  ])('%s: both are refused, with the reason in words', async (_name, buffer, why) => {
    const { crop, plan, copy } = await ask(buffer);
    const gap = 'The list of nodes in this file is incomplete or contradicts itself, so points inside the clip box could be missing or counted twice and';
    expect(crop).toEqual({ refusal: `${gap} nothing was written: ${why}.` });
    const refused = { refusal: `${gap} no copy was made: ${why}. The open scan is unchanged.` };
    expect(plan).toEqual(refused);
    expect(copy).toEqual(refused);
  });

  it('a node far from the box, listed under a page that reaches it: the refusal names the index, not a part inside the box', async () => {
    const RIGHT: SynthKey = [1, 1, 1, 0];
    const at = (key: SynthKey) => ({ key, pointCount: 50, byteSize: 1_500 });
    /** Every record at x = y = 600, inside the nodes that hold it and outside the box. */
    const listed = (key: SynthKey) => {
      const { buffer } = buildSyntheticCopc({ pages: [{ pageKey: ROOT, nodes: [nodes[0]!], childPages: [1] }, { pageKey: RIGHT, nodes: [at(RIGHT), at(key)] }] });
      const view = new DataView(buffer);
      for (let i = 0; i < 200; i++) [60_000, 60_000, -30_000].forEach((v, a) => view.setInt32(view.getUint32(96, true) + i * 30 + a * 4, v, true));
      return ask(buffer);
    };
    const { crop, copy } = await listed(CHILD);
    for (const out of [crop, copy]) {
      expect('refusal' in out && out.refusal).toMatch(/^The list of nodes in this file is incomplete .*: hierarchy page 1-1-1-0 lists node 1-0-0-0, which is not beneath it\./);
    }
    // The same node count, each beneath its page: read, and none of its points lie in the box.
    const sound = await listed([2, 2, 2, 0]);
    for (const out of [sound.crop, sound.copy]) expect('refusal' in out && out.refusal).toMatch(/keeps no points/);
  });

  /** A sound file with one child page, opened over a source whose reads of that page can fail or wait. */
  async function paged(state: { page: 'served' | 'fails' | 'changed' | Promise<void> }, pastEnd = false): Promise<StreamingPointCloud> {
    const f = buildSyntheticCopc({ pages: [{ pageKey: ROOT, nodes: [nodes[0]!], childPages: [1] }, { pageKey: CHILD, nodes: [nodes[1]!] }] });
    const view = new DataView(f.buffer);
    for (let i = 0; i < 100; i++) [100_000, 100_000, 5_000].forEach((v, a) => view.setInt32(view.getUint32(96, true) + i * 30 + a * 4, v, true));
    // The root page lists its node, then its child page.
    const pageAt = Number(view.getBigUint64(f.rootHierOffset + 32 + 16, true));
    if (pastEnd) view.setBigUint64(f.rootHierOffset + 32 + 16, BigInt(f.buffer.byteLength), true);
    const range = new ArrayBufferRangeSource(f.buffer);
    const read = range.readRange.bind(range);
    range.readRange = async (offset, length, signal) => {
      if (offset === pageAt) {
        if (state.page === 'fails') throw new Error('Range read timed out.');
        if (state.page === 'changed') throw new RangeReadError('resource-changed', 'The file on the server changed while it was loading. Reload to read the current version.');
        const wait = state.page;
        // Only the first read waits: the read of the box asks for the page as well.
        state.page = 'served';
        if (wait !== 'served') await wait;
      }
      return read(offset, length, signal);
    };
    return StreamingPointCloud.open(range, 'index.copc.laz');
  }

  it('an index page that could not be read: the refusals name the retry and no fault of the file', async () => {
    const state: Parameters<typeof paged>[0] = { page: 'fails' };
    const cloud = await paged(state);
    expect(cloud.octree.pageGaps().missing).toBe(1);
    const { crop, plan, copy } = await askOf(cloud);
    const said = (outcome: string): string =>
      `Part of the list of nodes in this file could not be loaded, so points inside the clip box could be missing and ${outcome}: failed to load hierarchy page at ${cloud.source.rootPage.childPages[0]!.pageOffset}: Range read timed out. Use Retry missing tiles in the streaming panel, then try again.`;
    expect(crop).toEqual({ refusal: said('nothing was written') });
    expect(plan).toEqual({ refusal: `${said('no copy was made')} The open scan is unchanged.` });
    expect(copy).toEqual(plan);
    // Control: the retry that the sentence names settles it.
    state.page = 'served';
    await cloud.retryHierarchyPages();
    const after = await askOf(cloud);
    expect('refusal' in after.crop ? after.crop.refusal : after.crop.cloud.pointCount).toBe(100);
    expect(after.plan).not.toHaveProperty('refusal');
  });

  it('an index page of a file that changed on the server: the refusals say so and name no retry', async () => {
    const { crop, plan, copy } = await askOf(await paged({ page: 'changed' }));
    for (const [out, outcome] of [[crop, 'nothing was written'], [plan, 'no copy was made'], [copy, 'no copy was made']] as const) {
      const said = 'refusal' in out ? out.refusal : '';
      expect(said).toMatch(/^Part of the list of nodes in this file could not be loaded, .* The file on the server changed while it was loading\. Reload to read the current version\./);
      expect(said).toContain(outcome);
      expect(said).not.toContain('Retry');
    }
  });

  it('an index page that could not be read, then tiles of a changed file: every refusal gives the reason of the panel', async () => {
    const cloud = await paged({ page: 'fails' });
    let failure: Error = new Error('network down');
    const readNodeChunk = cloud.readNodeChunk.bind(cloud);
    cloud.readNodeChunk = async () => { throw failure; };
    let clock = 0;
    const scheduler = new StreamingScheduler(cloud, rawChunkDecoder as never, { onNodeReady: () => {}, onNodeEvicted: () => {} },
      { pointBudget: 1e7, maxConcurrentDecodes: 2, chunkCacheBytes: 1 << 24 }, { now: () => clock });
    const wide = [1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1];
    /** Let the tiles use up their tries, then ask for every reading of the file. */
    const asked = async () => {
      for (let i = 0; i < 40; i++) {
        clock += 1_000;
        scheduler.update({ viewProjection: wide, cameraPosition: [0, 0, 0] });
        await new Promise((r) => setTimeout(r, 0));
      }
      expect(scheduler.exhaustedNodeCount).toBe(1);
      const { crop, plan, copy } = await askOf(cloud);
      return [...[crop, plan, copy].map((out) => ('refusal' in out ? out.refusal : '')), (await readsOf(cloud)).corridor];
    };
    // Control: tiles that fail for another reason leave the retry on offer.
    for (const said of await asked()) expect(said).toContain('Use Retry missing tiles');

    scheduler.retryFailed();
    failure = new RangeReadError('resource-changed', 'x');
    for (const said of await asked()) {
      expect(said).toMatch(/could not be loaded.*: The file on the server changed while it was loading\. Reload to read the current version\./);
      expect(said).not.toContain('Retry');
    }
    expect(cloud.octree.indexGap()?.cause).toBe('replaced');

    // The retry that runs when the browser is back online clears the reason with the failures.
    cloud.readNodeChunk = readNodeChunk;
    scheduler.retryFailed();
    expect(cloud.octree.indexGap()?.cause).toBe('unread');
  });

  it('while the pages are read again: the refusals say that the list is still loading', async () => {
    const state: Parameters<typeof paged>[0] = { page: 'fails' };
    const cloud = await paged(state);
    let arrive = (): void => {};
    state.page = new Promise<void>((r) => { arrive = r; });
    const retry = cloud.retryHierarchyPages();
    const { crop, plan, copy } = await askOf(cloud);
    expect(cloud.octree.pageGaps().retrying).toBe(1);
    expect(crop).toEqual({ refusal: 'The list of nodes in this file is still loading, so nothing was written. Try again when it has finished.' });
    expect(plan).toEqual({ refusal: 'The list of nodes in this file is still loading, so no copy was made. Try again when it has finished. The open scan is unchanged.' });
    expect(copy).toEqual(plan);
    arrive();
    await retry;
    expect(cloud.octree.indexGap()).toBeNull();
  });

  /** What the ground comparison's read and the area read say of `cloud`, for the part around the records. */
  async function readsOf(cloud: StreamingPointCloud) {
    const [x, y] = [1000 - cloud.renderOrigin[0], 1000 - cloud.renderOrigin[1]];
    const frame = { along: [1, 0, 0], lateral: [0, 1, 0], horizontalAnchor: [x - 5, y, 0], horizontalLength: 10 };
    const corridor = await readStreamedCorridor({
      cloud, decoder: rawChunkDecoder, frame: frame as never, along: 1, offset: 1, maxPoints: 1e6, signal: new AbortController().signal,
    }).then((r) => r.pointsInside, (e: Error & { remedy?: string }) => `${e.message}.${e.remedy ?? ''}`);
    const ring = [[995, 995], [1005, 995], [1005, 1005], [995, 1005]] as const;
    const read = await readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring, renderOrigin: cloud.renderOrigin });
    return { corridor, area: withHierarchyGaps(read, cloud.octree).problems.at(-1) };
  }

  it('the ground comparison and the area read state the cause of the gap, and a retry only where one can settle it', async () => {
    const pageOf = (c: StreamingPointCloud): number => c.source.rootPage.childPages[0]!.pageOffset;
    const down = await paged({ page: 'fails' });
    const unread = `part of the list of nodes in this file could not be loaded: failed to load hierarchy page at ${pageOf(down)}: Range read timed out`;
    expect(await readsOf(down)).toEqual({ corridor: `${unread}. Use Retry missing tiles in the streaming panel, then try again.`, area: unread });

    const changed = await paged({ page: 'changed' });
    const replaced = `part of the list of nodes in this file could not be loaded: failed to load hierarchy page at ${pageOf(changed)}: The file on the server changed while it was loading. Reload to read the current version`;
    expect(await readsOf(changed)).toEqual({ corridor: `${replaced}.`, area: replaced });

    const fault = await readsOf(await paged({ page: 'served' }, true));
    expect(fault.area).toMatch(/^the list of nodes in this file is incomplete or contradicts itself: .*the file appears truncated$/);
    expect(fault.corridor).toBe(`${fault.area}.`);

    const base = await open(file(150, false));
    const octree = new StreamingOctree(base.source, 1);
    await octree.loadFullHierarchy();
    const limit = 'the list of nodes in this file is over the size limit and was read only in part: hierarchy exceeded 1 nodes; stopped';
    expect(await readsOf(Object.create(base, { octree: { value: octree } }) as StreamingPointCloud)).toEqual({ corridor: `${limit}.`, area: limit });

    const state: Parameters<typeof paged>[0] = { page: 'fails' };
    const again = await paged(state);
    let arrive = (): void => {};
    state.page = new Promise<void>((r) => { arrive = r; });
    const retry = again.retryHierarchyPages();
    const loading = 'the list of nodes in this file is still loading';
    expect(await readsOf(again)).toEqual({ corridor: `${loading}. Try again when it has finished.`, area: loading });
    // Control: with the index whole both read the file.
    arrive();
    await retry;
    expect(await readsOf(again)).toEqual({ corridor: 100, area: undefined });
  });

  it('a gap counts as one a retry can settle only when its page may still arrive', async () => {
    expect((await paged({ page: 'fails' })).octree.pageGaps()).toEqual({ missing: 1, retrying: 0 });
    expect((await paged({ page: 'served' }, true)).octree.pageGaps()).toEqual({ missing: 1, retrying: 0, final: 1 });
    expect((await paged({ page: 'changed' })).octree.pageGaps()).toEqual({ missing: 1, retrying: 0, changed: true });
  });

  it('an index page past the end of the file is a fault of the file', async () => {
    const { crop, plan } = await askOf(await paged({ page: 'served' }, true));
    for (const out of [crop, plan]) expect('refusal' in out && out.refusal).toMatch(/^The list of nodes in this file is incomplete or contradicts itself.*the file appears truncated\./);
  });

  it('a file over the node limit: the refusals name the limit', async () => {
    const cloud = await open(file(150, false));
    const octree = new StreamingOctree(cloud.source, 1);
    await octree.loadFullHierarchy();
    const { crop, plan } = await askOf(Object.create(cloud, { octree: { value: octree } }) as StreamingPointCloud);
    const said = (outcome: string): string =>
      `The list of nodes in this file is over the size limit and was read only in part, so points inside the clip box could be missing and ${outcome}: hierarchy exceeded 1 nodes; stopped.`;
    expect(crop).toEqual({ refusal: said('nothing was written') });
    expect(plan).toEqual({ refusal: `${said('no copy was made')} The open scan is unchanged.` });
  });

  it('a sound file is read by both', async () => {
    const { crop, plan, copy } = await ask(file(150, false));
    expect('refusal' in crop ? crop.refusal : crop.cloud.pointCount).toBe(100);
    expect(plan).not.toHaveProperty('refusal');
    expect(copy).not.toHaveProperty('refusal');
  });

  it('a node past the end of the file: both refusals end in one full stop', async () => {
    const buffer = file(150, false);
    // The root node's bytes start 100 bytes before the end of the file.
    new DataView(buffer).setBigUint64(Number(new DataView(buffer).getBigUint64(375 + 54 + 40, true)) + 16, BigInt(buffer.byteLength - 100), true);
    const { crop, copy } = await ask(buffer);
    expect('refusal' in crop && crop.refusal).toMatch(/^The list of nodes in this file is incomplete or contradicts itself, .*nothing was written: COPC hierarchy entry for node 0-0-0-0 .*the file appears truncated\.$/);
    expect('refusal' in copy && copy.refusal).toMatch(/the file appears truncated\. The open scan is unchanged\.$/);
  });

  it('a reason keeps its words and loses its code and its full stop', () => {
    expect(problemWords('OVERLAPPING_RANGES: nodes 0-0-0-0 and 1-0-0-0 state overlapping byte ranges')).toBe('nodes 0-0-0-0 and 1-0-0-0 state overlapping byte ranges');
    expect(problemWords('failed to load hierarchy page at 4096: HIERARCHY_CONFLICT: node "1-0-0-0" is declared twice.')).toBe('failed to load hierarchy page at 4096: node "1-0-0-0" is declared twice');
    expect(problemWords('node 2-0-0-0 could not be read: HTTP 503')).toBe('node 2-0-0-0 could not be read: HTTP 503');
  });
});

describe('the reason an index is not whole', () => {
  const rootNode = (pointCount: number) => ({ id: '0-0-0-0', key: { depth: 0, x: 0, y: 0, z: 0 }, pointCount, byteOffset: 5_000, byteSize: 10 });
  /** An octree over `pages` child pages of the root, with `answer` for the read of each. */
  async function walked(pages: number, answer: (offset: number) => Error | string[], cap?: number, rootPoints = 0): Promise<StreamingOctree> {
    const childPages = Array.from({ length: pages }, (_, i): ChildPageRef => ({ key: { depth: 1, x: 0, y: 0, z: 0 }, pageOffset: 100 + i, pageSize: 32 }));
    const octree = new StreamingOctree({
      rootPage: { nodes: rootPoints > 0 ? [rootNode(rootPoints)] : [], childPages, emptyKeys: [], errors: [] },
      metadata: { header: { pointCount: 0 }, info: { rootHierOffset: 1 } },
      nodeRangeFault: () => null,
      loadChildPage: async (ref: ChildPageRef) => {
        const a = answer(ref.pageOffset);
        if (a instanceof Error) throw a;
        return { nodes: [], childPages: [], emptyKeys: [], errors: a };
      },
    } as unknown as CopcSource, cap);
    await octree.loadFullHierarchy();
    return octree;
  }
  const down = new Error('down');

  it('is the page limit when the walk stopped at it, also after a page that failed', async () => {
    expect((await walked(4095, () => [])).indexGap()).toBeNull();
    const gap = { cause: 'limit', error: 'hierarchy exceeded 4096 pages: stopped' };
    expect((await walked(4096, () => [])).indexGap()).toEqual(gap);
    expect((await walked(4097, (at) => (at === 100 ? down : []))).indexGap()).toEqual(gap);
  });

  it('is a fault of the file before a page that a retry may bring', async () => {
    const both = await walked(2, (at) => (at === 100 ? down : ['entry 0: invalid voxel key (1,9,0,0)']));
    expect(both.errors[0]).toMatch(/^failed to load/);
    expect(both.indexGap()).toEqual({ cause: 'fault', error: 'entry 0: invalid voxel key (1,9,0,0)' });
    expect((await walked(2, (at) => (at === 100 ? down : []))).indexGap()).toEqual({ cause: 'unread', error: 'failed to load hierarchy page at 100: down' });
  });

  it('is a fault when the nodes already hold more points than the header, with a page missing or the limit met', async () => {
    const over = { cause: 'fault', error: 'POINT_COUNT_MISMATCH: LAS header declares 0 points but the resolved hierarchy sums to 5' };
    expect((await walked(1, () => down, undefined, 5)).indexGap()).toEqual(over);
    expect((await walked(4096, () => [], undefined, 5)).indexGap()).toEqual(over);
  });

  it('is a changed file before a page that a retry may bring, and after a fault', async () => {
    const changed = new RangeReadError('resource-changed', 'changed');
    const answers = (last: string[]) => (at: number) => [down, changed, last][at - 100]!;
    expect((await walked(3, answers([]))).indexGap()).toEqual({ cause: 'replaced', error: 'failed to load hierarchy page at 101: changed' });
    expect((await walked(3, answers(['entry 0: x']))).indexGap()).toEqual({ cause: 'fault', error: 'entry 0: x' });
  });
});

describe('nodes whose compressed ranges overlap', () => {
  it.each([['the same range', 0], ['ranges that share one byte', 47], ['a range that starts inside another', 20]])('%s: the scan opens and is not complete', async (_name, shift) => {
    const { octree } = await open(shifted(shift));
    expect(octree.nodes()).toHaveLength(2);
    expect(octree.pointTotals.status).toBe('EXACT');
    expect(octree.errors).toEqual(['OVERLAPPING_RANGES: nodes 0-0-0-0 and 1-0-0-0 state overlapping byte ranges']);
    expect(octree.isComplete).toBe(false);
  });

  it('ranges that touch, and empty nodes, are sound', async () => {
    const { octree } = await open(shifted(48));
    expect(octree.isComplete).toBe(true);
    const empty = await open(buildSyntheticCopc({ nodes: [root, { key: CHILD, pointCount: 0 }, { key: [1, 1, 0, 0], pointCount: 0 }] }).buffer);
    expect(empty.octree.errors).toEqual([]);
    expect(empty.octree.isComplete).toBe(true);
  });

  it('is reported once when missing pages are read again', async () => {
    const pages = [{ pageKey: ROOT, nodes: [root, child], childPages: [1] }, { pageKey: [2, 0, 0, 0] as SynthKey, nodes: [{ key: [2, 0, 0, 0] as SynthKey, pointCount: 5 }] }];
    const f = buildSyntheticCopc({ pages });
    const view = new DataView(f.buffer);
    view.setBigUint64(f.rootHierOffset + 32 + 16, view.getBigUint64(f.rootHierOffset + 16, true), true);
    const source = await CopcSource.open(new ArrayBufferRangeSource(f.buffer));
    const load = source.loadChildPage.bind(source);
    let down = true;
    source.loadChildPage = (ref: ChildPageRef, signal) => (down ? Promise.reject(new Error('down')) : load(ref, signal));
    const octree = new StreamingOctree(source);
    await octree.loadFullHierarchy();
    expect(octree.errors.filter((e) => e.startsWith('OVERLAPPING_RANGES'))).toHaveLength(1);
    down = false;
    await octree.retryMissingPages(new AbortController().signal);
    expect(octree.nodes()).toHaveLength(3);
    expect(octree.errors).toEqual([expect.stringContaining('OVERLAPPING_RANGES')]);
  });

  it('agrees with a comparison of every pair', () => {
    let s = 7;
    const r = (n: number): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); };
    let found = 0;
    for (let round = 0; round < 400; round++) {
      const nodes = Array.from({ length: 6 }, (_, i) => ({ id: String(i), byteOffset: 1 + r(120), byteSize: 1 + r(12) }));
      const meet = (a: typeof nodes[number], b: typeof nodes[number]): boolean => a.byteOffset < b.byteOffset + b.byteSize && b.byteOffset < a.byteOffset + a.byteSize;
      const any = nodes.some((a, i) => nodes.some((b, j) => i < j && meet(a, b)));
      const pair = overlappingNodes(nodes);
      expect(pair !== null).toBe(any);
      if (pair) {
        found++;
        const [a, b] = pair.map((id) => nodes.find((n) => n.id === id)!);
        expect(a).not.toBe(b);
        expect(meet(a!, b!)).toBe(true);
      }
    }
    expect(found).toBeGreaterThan(50);
    expect(found).toBeLessThan(350);
  });
});

describe('a root page that passes the node cap', () => {
  const pages: SynthPage[] = [{ pageKey: ROOT, nodes: [root, child], childPages: [1] }, { pageKey: [2, 0, 0, 0], nodes: [{ key: [2, 0, 0, 0], pointCount: 5 }] }];
  const walked = async (cap: number, layout = pages): Promise<StreamingOctree> => {
    const octree = new StreamingOctree(await CopcSource.open(new ArrayBufferRangeSource(buildSyntheticCopc({ pages: layout }).buffer)), cap);
    await octree.loadFullHierarchy();
    return octree;
  };

  it.each([['alone', [{ pageKey: ROOT, nodes: [root, child] }]], ['with a page beneath it', pages]])('%s: is a gap named once', async (_name, layout) => {
    const octree = await walked(1, layout);
    expect(octree.errors.filter((e) => e === 'hierarchy exceeded 1 nodes; stopped')).toHaveLength(1);
    expect(octree.capNotice).toContain('more than 1 nodes');
    expect(octree.nodes()).toHaveLength(2);
    expect(octree.isComplete).toBe(false);
  });

  it('a hierarchy of exactly the cap is complete', async () => {
    const octree = await walked(3);
    expect(octree.capNotice).toBeUndefined();
    expect(octree.nodes()).toHaveLength(3);
    expect(octree.isComplete).toBe(true);
  });
});

it('the check of the whole scan states a contradiction and not only a missing part', async () => {
  const noteOf = async (buffer: ArrayBuffer): Promise<string> => {
    const { octree } = await open(buffer);
    const plan = buildSamplingPlan(octree.nodes().map(({ record: r }) => ({ id: r.id, depth: r.depth, pointCount: r.pointCount, byteSize: r.byteSize })));
    return fullCloudGradeCoverage(plan, { complete: octree.isComplete, errorCount: octree.errors.length }).note;
  };
  const note = await noteOf(shifted(0));
  expect(note).toContain('or contradicts itself');
  // Every point the header declares was read, so the note does not say some were left out.
  expect(note).not.toContain('covers only');
  expect(await noteOf(shifted(48))).toBe('');
});

it('written COPC files open complete', async () => {
  for (const name of ['copc/terrain-access-utm.copc.laz', 'las-laspy/simple_with_page.copc.laz']) {
    const b = readFileSync(`tests/fixtures/${name}`);
    const { octree } = await open(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    expect([name, octree.errors, octree.isComplete]).toEqual([name, [], true]);
  }
});
