/**
 * Hierarchy pages read a few at a time while a COPC file opens. Whatever order
 * the pages arrive in, the nodes, their order, the errors, the caps, the counts
 * and the links are those of a walk that reads one page at a time, and the walk
 * takes fewer round trips.
 */
import { describe, expect, it } from 'vitest';
import { CopcSource } from '../src/io/copc/CopcSource';
import type { HierarchyPage } from '../src/io/copc/copcHierarchy';
import type { ChildPageRef, StreamingNodeRecord, VoxelKey } from '../src/io/copc/copcTypes';
import { keyId } from '../src/io/copc/voxelKey';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { HIERARCHY_PAGE_READS, MAX_HIERARCHY_NODES, StreamingOctree } from '../src/render/streaming/StreamingOctree';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { buildSyntheticCopc, type SynthKey, type SynthPage } from './fixtures/copc/synthCopc';

const turn = (): Promise<void> => new Promise((r) => { setImmediate(r); });
/** A repeatable stream of numbers in [0, 1). */
function numbers(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

interface Held { readonly ref: ChildPageRef; readonly signal: AbortSignal | undefined; settle(): void }

/** A source whose page reads wait until the test lets them through. */
class HeldPages {
  readonly held: Held[] = [];
  readonly asked: number[] = [];
  most = 0;
  private readonly rootPage: HierarchyPage;
  private readonly answer: (ref: ChildPageRef, nth: number) => HierarchyPage | Error;
  private readonly points: number;
  private readonly heedsAbort: boolean;
  constructor(rootPage: HierarchyPage, answer: HeldPages['answer'], points = 0, heedsAbort = true) {
    this.rootPage = rootPage;
    this.answer = answer;
    this.points = points;
    this.heedsAbort = heedsAbort;
  }

  get source(): CopcSource {
    return {
      rootPage: this.rootPage,
      metadata: { header: { pointCount: this.points }, info: { rootHierOffset: 1 } },
      nodeRangeFault: () => null,
      loadChildPage: (ref: ChildPageRef, signal?: AbortSignal) => new Promise<HierarchyPage>((resolve, reject) => {
        this.asked.push(ref.pageOffset);
        const nth = this.asked.filter((at) => at === ref.pageOffset).length;
        const settle = (): void => { const a = this.answer(ref, nth); if (a instanceof Error) reject(a); else resolve(a); };
        this.held.push({ ref, signal, settle });
        this.most = Math.max(this.most, this.held.length);
        if (this.heedsAbort) signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    } as unknown as CopcSource;
  }

  /** Let reads through until `walk` ends: every held one each round, or one at a time in the order `pick` gives. */
  async run(walk: Promise<void>, pick?: () => number): Promise<unknown> {
    let ended = false;
    let error: unknown;
    walk.catch((e: unknown) => { error = e; }).finally(() => { ended = true; });
    for (;;) {
      await turn();
      if (ended) return error;
      if (pick) this.held.splice(Math.floor(pick() * this.held.length), 1)[0]?.settle();
      else for (const h of this.held.splice(0)) h.settle();
    }
  }
}

const key = (depth: number, x: number): VoxelKey => ({ depth, x, y: 0, z: 0 });
const node = (k: VoxelKey, pointCount: number, byteOffset: number): StreamingNodeRecord => ({
  id: keyId(k), key: k, depth: k.depth, bounds: [0, 0, 0, 1, 1, 1], pointCount, byteOffset, byteSize: 10, spacing: 1,
  parentId: k.depth > 0 ? keyId(key(k.depth - 1, k.x >> 1)) : undefined,
}) as StreamingNodeRecord;
const page = (nodes: StreamingNodeRecord[], childPages: ChildPageRef[], errors: string[] = []): HierarchyPage =>
  ({ nodes, childPages, emptyKeys: [], errors }) as HierarchyPage;
const ref = (k: VoxelKey, pageOffset: number): ChildPageRef => ({ key: k, pageOffset, pageSize: 32 });

/** Everything a caller can see of the octree. */
const seen = (o: StreamingOctree) => ({
  nodes: o.nodes().map((n) => [n.record.id, n.record.pointCount, n.record.byteOffset, [...n.childIds]]),
  errors: [...o.errors], cap: o.capNotice, gaps: o.pageGaps(), whole: o.fullyLoaded, complete: o.isComplete, totals: o.pointTotals,
});

/** A tree of pages with repeated references, pages that fail once or always, bad entries and, on request, a contradiction. */
function tree(seed: number, contradict = false) {
  const r = numbers(seed);
  const pages = new Map<number, HierarchyPage>();
  const fails = new Map<number, number>();
  let at = 100;
  const grow = (k: VoxelKey): ChildPageRef => {
    const own = ref(k, at++);
    const kids: ChildPageRef[] = [];
    if (k.depth < 6) for (const x of [k.x * 2, k.x * 2 + 1]) if (r() < 0.8) kids.push(grow(key(k.depth + 1, x)));
    if (kids.length > 0 && r() < 0.15) kids.push(kids[0]!);
    if (r() < 0.1) kids.push(ref(k, 100 + Math.floor(r() * (at - 100))));
    if (r() < 0.12) fails.set(own.pageOffset, r() < 0.5 ? 1 : Infinity);
    const nodes = [node(k, 1 + Math.floor(r() * 50), own.pageOffset * 1000)];
    if (contradict && r() < 0.05) nodes.push(node(key(0, 0), 999, 5));
    pages.set(own.pageOffset, page(nodes, kids, r() < 0.05 ? [`entry of ${own.pageOffset}`] : []));
    return own;
  };
  const kids = [grow(key(1, 0)), grow(key(1, 1))];
  const root = page([node(key(0, 0), 7, 1)], kids);
  const points = 7 + [...pages.values()].reduce((n, p) => n + p.nodes.reduce((m, q) => m + q.pointCount, 0), 0);
  return { open: () => new HeldPages(root, (q, nth) => (nth <= (fails.get(q.pageOffset) ?? 0) ? new Error(`no ${q.pageOffset}`) : pages.get(q.pageOffset)!), points) };
}

describe('the result does not depend on how many pages are read at once', () => {
  it.each([false, true])('for trees with repeats, failures and bad entries (a contradicting page: %s)', async (contradict) => {
    let refused = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const t = tree(seed, contradict);
      // A third of the trees also reach the node cap.
      const cap = seed % 3 === 0 ? 20 : MAX_HIERARCHY_NODES;
      const run = async (atOnce: number, pick?: () => number) => {
        const h = t.open();
        const o = new StreamingOctree(h.source, cap, atOnce);
        const error = await h.run(o.loadFullHierarchy(), pick);
        const opened = seen(o);
        const n = h.asked.length;
        const again = error ? null : await h.run(o.retryMissingPages(new AbortController().signal), pick);
        return { error: error === undefined ? null : String(error), opened, again, retried: seen(o), asked: h.asked.slice(0, n), most: h.most };
      };
      const one = await run(1);
      expect(one.most).toBe(1);
      if (one.error) refused++;
      for (const atOnce of [2, 4]) {
        const many = await run(atOnce, numbers(seed * 7 + atOnce));
        expect(many.most).toBeLessThanOrEqual(atOnce);
        expect({ ...many, asked: 0, most: 0 }).toEqual({ ...one, asked: 0, most: 0 });
        // The same pages in the same order, and at most a few more when the walk stopped early.
        expect(many.asked.slice(0, one.asked.length)).toEqual(one.asked);
        expect(many.asked.length - one.asked.length).toBeLessThan(atOnce);
        if (one.error === null && one.opened.cap === undefined) expect(many.asked).toEqual(one.asked);
      }
    }
    expect(refused > 0).toBe(contradict);
  }, 60_000);

  it('at the page cap, with no read started past it', async () => {
    const kids = Array.from({ length: 4200 }, (_, i) => ref(key(12, i), 100 + i));
    const root = page([], kids);
    const run = async (atOnce: number, fail: (at: number) => boolean) => {
      const h = new HeldPages(root, (q) => (fail(q.pageOffset) ? new Error('no') : page([node(q.key, 1, q.pageOffset * 1000)], [])));
      const o = new StreamingOctree(h.source, MAX_HIERARCHY_NODES, atOnce);
      await h.run(o.loadFullHierarchy());
      return { ...seen(o), asked: h.asked };
    };
    const whole = await run(4, () => false);
    expect(whole.asked).toHaveLength(4095);
    expect(whole.errors.filter((e) => e.includes('exceeded 4096 pages'))).toHaveLength(1);
    // A page that failed does not count, so as many more are read in its place.
    const some = (at: number): boolean => at % 1000 === 7 || at === 4190;
    const short = await run(4, some);
    expect(short).toEqual(await run(1, some));
    expect(short.asked).toHaveLength(4095 + 5);
  }, 60_000);
});

describe('stopping', () => {
  const wide = page([node(key(0, 0), 1, 1)], Array.from({ length: 9 }, (_, i) => ref(key(4, i), 100 + i)));
  const leaf = (q: ChildPageRef): HierarchyPage => page([node(q.key, 1, q.pageOffset * 1000)], []);

  it('a cancel aborts every read in flight, starts none and ends with the reason of the cancel', async () => {
    const h = new HeldPages(wide, leaf);
    const o = new StreamingOctree(h.source, MAX_HIERARCHY_NODES, 4);
    const controller = new AbortController();
    const walk = o.loadFullHierarchy(controller.signal).catch((e: unknown) => e);
    await turn();
    expect(h.held).toHaveLength(4);
    const reason = new DOMException('stop', 'AbortError');
    controller.abort(reason);
    expect(await walk).toBe(reason);
    expect(h.held.every((r) => r.signal!.aborted)).toBe(true);
    await turn();
    expect(h.asked).toHaveLength(4);
    expect(o.nodes()).toHaveLength(1);
    expect(o.errors).toEqual([]);
    expect(o.fullyLoaded).toBe(false);
  });

  it('a page that arrives after a cancel is not taken when the source finishes its reads anyway', async () => {
    const h = new HeldPages(wide, leaf, 0, false);
    const o = new StreamingOctree(h.source, MAX_HIERARCHY_NODES, 4);
    const controller = new AbortController();
    const walk = o.loadFullHierarchy(controller.signal);
    await turn();
    controller.abort();
    expect(await h.run(walk)).toMatchObject({ name: 'AbortError' });
    expect(o.nodes()).toHaveLength(1);
  });

  it('a page that refuses the file aborts the reads after it', async () => {
    const h = new HeldPages(wide, (q) => (q.pageOffset === 100 ? page([node(key(0, 0), 5, 9)], []) : leaf(q)));
    const o = new StreamingOctree(h.source, MAX_HIERARCHY_NODES, 4);
    const walk = o.loadFullHierarchy().catch((e: unknown) => e);
    await turn();
    const [first, ...rest] = h.held;
    first!.settle();
    expect(String(await walk)).toContain('HIERARCHY_CONFLICT');
    expect(rest).toHaveLength(3);
    expect(rest.every((r) => r.signal!.aborted)).toBe(true);
    expect(h.asked).toHaveLength(4);
  });

  it('missing pages of an open scan are read one at a time', async () => {
    const h = new HeldPages(wide, (q, nth) => (nth === 1 ? new Error('down') : leaf(q)));
    const o = new StreamingOctree(h.source, MAX_HIERARCHY_NODES, 4);
    await h.run(o.loadFullHierarchy());
    expect(o.pageGaps()).toEqual({ missing: 9, retrying: 0 });
    h.most = 0;
    await h.run(o.retryMissingPages(new AbortController().signal));
    expect(h.most).toBe(1);
    expect(o.pageGaps()).toEqual({ missing: 0, retrying: 0 });
    expect(o.nodes()).toHaveLength(10);
  });

  it('large pages are not read ahead of each other', async () => {
    const big = page([], Array.from({ length: 5 }, (_, i) => ({ ...ref(key(4, i), 100 + i), pageSize: 9 * 1024 ** 2 })));
    const h = new HeldPages(big, leaf);
    await h.run(new StreamingOctree(h.source, MAX_HIERARCHY_NODES, 4).loadFullHierarchy());
    expect(h.most).toBe(1);
    expect(h.asked).toHaveLength(5);
  });
});

/** A file of 1 + 8 + 64 + 512 hierarchy pages with one node each. */
function manyPages(): { readonly buffer: ArrayBuffer; readonly pages: number } {
  const pages: SynthPage[] = [];
  const add = (k: SynthKey): number => {
    const childPages: number[] = [];
    const at = pages.push({ pageKey: k, nodes: [{ key: k, pointCount: 10 }], childPages }) - 1;
    if (k[0] < 3) for (let c = 0; c < 8; c++) childPages.push(add([k[0] + 1, k[1] * 2 + (c & 1), k[2] * 2 + ((c >> 1) & 1), k[3] * 2 + (c >> 2)]));
    return at;
  };
  add([0, 0, 0, 0]);
  return { buffer: buildSyntheticCopc({ pages }).buffer, pages: pages.length };
}

describe('opening a file of 585 pages from a source that answers after a delay', () => {
  it('takes about a quarter of the round trips with four reads, half with two, and gives the same scan', async () => {
    const file = manyPages();
    expect(file.pages).toBe(585);
    /** The scan opened as the app does, or a walk that reads one page at a time. */
    const open = async (device: 'phone' | 'desktop' | 'one at a time') => {
      const range = new ArrayBufferRangeSource(file.buffer);
      const read = range.readRange.bind(range);
      const waiting: Array<() => void> = [];
      let trips = 0;
      let most = 0;
      range.readRange = async (offset, length, signal) => {
        await new Promise<void>((r) => { waiting.push(r); most = Math.max(most, waiting.length); });
        return read(offset, length, signal);
      };
      let octree: StreamingOctree | null = null;
      const walked = async (): Promise<StreamingOctree> => {
        if (device !== 'one at a time') return (await StreamingPointCloud.open(range, 'many.copc.laz', undefined, device === 'phone')).octree;
        const o = new StreamingOctree(await CopcSource.open(range), MAX_HIERARCHY_NODES, 1);
        await o.loadFullHierarchy();
        return o;
      };
      const opening = walked().then((o) => { octree = o; });
      for (;;) {
        await turn();
        if (octree) break;
        if (waiting.length > 0) trips++;
        for (const go of waiting.splice(0)) go();
      }
      await opening;
      return { trips, most, seen: seen(octree as unknown as StreamingOctree) };
    };
    const one = await open('one at a time'), phone = await open('phone'), desktop = await open('desktop');
    expect(one.seen.complete).toBe(true);
    expect(one.seen.nodes).toHaveLength(585);
    expect(phone.seen).toEqual(one.seen);
    expect(desktop.seen).toEqual(one.seen);
    // The head and the root page come first and are the same for each.
    const before = one.trips - 584;
    expect(phone.trips - before).toBe(4 + 32 + 256);
    expect(desktop.trips - before).toBe(2 + 16 + 128);
    expect([one.most, phone.most, desktop.most]).toEqual([1, 2, 4]);
    expect(HIERARCHY_PAGE_READS).toEqual({ phone: 2, desktop: 4 });
  }, 60_000);

  it('a file with one page takes the same round trips', async () => {
    const source = await CopcSource.open(new ArrayBufferRangeSource(buildSyntheticCopc().buffer));
    let reads = 0;
    source.loadChildPage = () => { reads++; return Promise.reject(new Error('none')); };
    const o = new StreamingOctree(source);
    await o.loadFullHierarchy();
    expect(reads).toBe(0);
    expect(o.isComplete).toBe(true);
  });
});
