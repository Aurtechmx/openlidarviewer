/**
 * StreamingOctree.ts
 *
 * The COPC octree over a {@link StreamingNodeStore}. It ingests hierarchy
 * pages (the small, index-only structure — never point data) into the store
 * and resolves parent/child links.
 *
 * `loadFullHierarchy` walks every child hierarchy page once. The hierarchy is
 * an index of 32-byte entries — tens of KB even for a multi-gigabyte cloud —
 * so loading it whole is cheap and is *not* full-file loading: the point data
 * is what the scheduler streams, node by node. Pages of one level are read a
 * few at a time and taken in the order the file lists them, so the result is
 * the same however many are read at once.
 *
 * Pure of three.js; async only through the {@link CopcSource} range reads.
 */

import type { CopcSource } from '../../io/copc/CopcSource';
import { LoadError } from '../../io/loadErrors';
import { MAX_COPC_HIERARCHY_PAGE_BYTES, overlappingNodes, overlapText, strayNodeText, strayPageText, type HierarchyPage } from '../../io/copc/copcHierarchy';
import type { ChildPageRef } from '../../io/copc/copcTypes';
import { inSubtree, rootKey } from '../../io/copc/voxelKey';
import { OrderedReads } from '../../io/range/orderedReads';
import { isResourceChanged, RESOURCE_CHANGED_MESSAGE } from '../../io/range/RangeSource';
import type { HierarchyPageGaps } from './StreamingSource';
import { StreamingNodeStore } from './StreamingNodeStore';
import type { StreamingNode } from './StreamingNode';

/** A hard cap on hierarchy pages, so a malformed file cannot loop forever. */
export const MAX_HIERARCHY_PAGES = 4096;

/** A hard cap on data nodes across the hierarchy. */
export const MAX_HIERARCHY_NODES = 2_000_000;

/** Hierarchy pages read at once while a file opens: as many as tile reads (`streamingBudgets`). */
export const HIERARCHY_PAGE_READS = { desktop: 4, phone: 2 } as const;

/**
 * The named reason pushed into {@link StreamingOctree.errors} when the resolved
 * hierarchy's point total does not equal the LAS header's declared count. A
 * consumer greps for this to tell a count gap apart from a fetch/parse error.
 */
export const POINT_COUNT_MISMATCH = 'POINT_COUNT_MISMATCH';

/** Starts the reason recorded when the compressed ranges of two nodes overlap. */
const OVERLAPPING_RANGES = 'OVERLAPPING_RANGES';

/** Starts the reason recorded when the walk stopped at the node cap or the page cap. */
const OVER_CAP = 'hierarchy exceeded';

/**
 * Why the index is not known to be whole, and the error that says so. `loading`:
 * pages are still being read. `unread`: a page could not be read, and a retry
 * may bring it. `replaced`: a page could not be read, and a page or a tile shows
 * that the server holds another version of the file, so the file has to be
 * opened again. `limit`: the walk stopped at a cap. `fault`: the file's own
 * index is malformed, contradicts itself or does not add up to the header.
 */
export interface IndexGap {
  readonly cause: 'loading' | 'unread' | 'replaced' | 'limit' | 'fault';
  readonly error: string;
}

/**
 * The outcome of reconciling the LAS header's declared point total against the
 * sum of the resolved hierarchy's per-node counts.
 *
 * - `EXACT`   — the hierarchy is fully resolved AND its counts sum to the header.
 * - `MISMATCH` — fully resolved, but the sums disagree (a page/subtree is missing
 *   or the file's own totals are inconsistent).
 * - `UNKNOWN` — the hierarchy is not yet fully resolved, so no verdict is possible.
 */
export type PointTotalStatus = 'EXACT' | 'MISMATCH' | 'UNKNOWN';

/** A declared-vs-resolved point-total comparison. */
export interface PointTotalReconciliation {
  readonly status: PointTotalStatus;
  /** The LAS header's declared point count. */
  readonly declared: number;
  /** The sum of the resolved hierarchy's per-node point counts. */
  readonly resolved: number;
}

/**
 * Compare a declared total (LAS header) against a resolved hierarchy total.
 * Until the hierarchy is fully resolved the resolved sum is still growing, so
 * the only honest verdict is `UNKNOWN` — never `EXACT`.
 */
export function reconcilePointTotals(
  declared: number,
  resolved: number,
  hierarchyResolved: boolean,
): PointTotalReconciliation {
  if (!hierarchyResolved) return { status: 'UNKNOWN', declared, resolved };
  return { status: declared === resolved ? 'EXACT' : 'MISMATCH', declared, resolved };
}

/** Throw the signal's own abort reason, or an `AbortError` when it has none. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Hierarchy load aborted', 'AbortError');
  }
}

/** The octree of a COPC file — its node store and hierarchy ingestion. */
export class StreamingOctree {
  readonly store = new StreamingNodeStore();
  /** {@link StreamingOctreeView.sourceChanged} */
  sourceChanged?: () => boolean;
  private readonly _source: CopcSource;
  private readonly _loadedPageOffsets = new Set<number>();
  /** Every page offset the index lists, and those it lists again. */
  private readonly _listedPages = new Set<number>();
  private readonly _repeatedPages = new Set<number>();
  private _errors: string[] = [];
  private _fullyLoaded = false;
  private _pagesLoaded = 1; // the root page
  /** Pages that did not load, by offset, with the error each one recorded. */
  private readonly _failedPages = new Map<number, { ref: ChildPageRef; error: string }>();
  private _readFailure: unknown;
  /** The errors of pages whose read failed, and not of pages refused as malformed, with the cause each one gives. */
  private readonly _readErrors = new Map<string, 'unread' | 'replaced'>();
  /** Pages the running retry set out to read; 0 when none runs. */
  private _retryingPages = 0;

  private readonly _maxNodes: number;
  private readonly _pageReads: number;
  private _capNotice: string | undefined;

  /** A user-facing notice when the node cap stopped the walk. */
  get capNotice(): string | undefined {
    return this._capNotice;
  }

  constructor(source: CopcSource, maxNodes: number = MAX_HIERARCHY_NODES, pageReads: number = HIERARCHY_PAGE_READS.desktop) {
    this._source = source;
    this._maxNodes = maxNodes;
    this._pageReads = pageReads;
    this._listedPages.add(source.metadata.info.rootHierOffset);
    this._ingestPage(source.rootPage, { key: rootKey(), pageOffset: source.metadata.info.rootHierOffset });
  }

  /** Hierarchy parse errors collected across every page — for diagnostics. */
  get errors(): string[] {
    return this._errors;
  }

  /**
   * The error of the first page that could not be read, or undefined. A page
   * that was refused as malformed is not one: only a failed read (network,
   * timeout, changed file) is kept, so an open can report it as that.
   */
  get readFailure(): unknown {
    return this._readFailure;
  }

  /** Whether any known node's bytes can be read from the file. */
  hasReadableNode(): boolean {
    return this.store.all().some((node) => this._source.canReadNode(node.record));
  }

  /** Whether the whole hierarchy index has been loaded. */
  get fullyLoaded(): boolean {
    return this._fullyLoaded;
  }

  /**
   * Whether the hierarchy index is KNOWN-COMPLETE: the walk terminated (see
   * {@link fullyLoaded}) AND it dropped nothing. `fullyLoaded` alone only says
   * the breadth-first walk stopped — it is set true even when the walk stopped
   * because it hit the {@link MAX_HIERARCHY_PAGES} ceiling, swallowed a page
   * fetch failure, or skipped a malformed entry. Each of those pushes into
   * {@link errors} and leaves whole subtrees out of the store, so a grade that
   * decodes every node it can see still covers less than the file. A page
   * or a node listed twice, or under a page of another key, and nodes with
   * overlapping byte ranges are recorded there too: the index is not sound, so
   * its counts prove nothing. A listed node whose byte range cannot be read is
   * recorded there as well: the index then leads to less than the file states.
   * Whether a node's bytes decode is not part of this. Consumers that must not overclaim
   * completeness (the full-cloud grade's "exact" label) gate on THIS, not on
   * `fullyLoaded`.
   */
  get isComplete(): boolean {
    return (
      this._fullyLoaded &&
      this._errors.length === 0 &&
      this.pointTotals.status === 'EXACT'
    );
  }

  /**
   * Why {@link isComplete} is false, or null when it is true. A fault of the
   * file comes first, since no retry settles it. A point total that is short
   * while pages are missing follows from them and is no fault of its own; one
   * that is already past the header is.
   */
  indexGap(): IndexGap | null {
    if (!this.fullyLoaded) return { cause: 'loading', error: 'the hierarchy is still loading' };
    if (this.isComplete) return null;
    const { declared, resolved } = this.pointTotals;
    const fault = this._errors.find((e) =>
      e.startsWith(POINT_COUNT_MISMATCH) ? resolved > declared : !this._readErrors.has(e) && !e.startsWith(OVER_CAP));
    if (fault !== undefined) return { cause: 'fault', error: fault };
    const limit = this._errors.find((e) => e.startsWith(OVER_CAP));
    if (limit !== undefined) return { cause: 'limit', error: limit };
    for (const cause of ['replaced', 'unread'] as const) {
      const error = this._errors.find((e) => this._readErrors.get(e) === cause);
      if (error === undefined) continue;
      // The tiles can show it after the page failed for another reason.
      return cause === 'unread' && this.sourceChanged?.() ? { cause: 'replaced', error: RESOURCE_CHANGED_MESSAGE } : { cause, error };
    }
    return { cause: 'fault', error: this._errors[0] ?? 'the point total could not be checked' };
  }

  /**
   * The declared (LAS header) vs resolved (Σ hierarchy node counts) point-total
   * reconciliation. Reads `UNKNOWN` until the hierarchy is fully resolved, then
   * `EXACT` or `MISMATCH`. A consumer that needs scientific completeness (the
   * full-cloud grade's "exact" label) requires `EXACT`.
   */
  get pointTotals(): PointTotalReconciliation {
    return reconcilePointTotals(
      this._source.metadata.header.pointCount,
      this._resolvedPointCount(),
      this._fullyLoaded,
    );
  }

  /** Sum of every resolved node's declared point count. */
  private _resolvedPointCount(): number {
    let total = 0;
    for (const node of this.store.all()) total += node.record.pointCount;
    return total;
  }

  /** Every known node. */
  nodes(): StreamingNode[] {
    return this.store.all();
  }

  /** The octree root nodes (depth 0 — normally exactly one). */
  rootNodes(): StreamingNode[] {
    return this.store.all().filter((n) => n.record.key.depth === 0);
  }

  /** The resolved child nodes of a node. */
  childrenOf(node: StreamingNode): StreamingNode[] {
    const out: StreamingNode[] = [];
    for (const id of node.childIds) {
      const child = this.store.get(id);
      if (child) out.push(child);
    }
    return out;
  }

  /**
   * Load every child hierarchy page, breadth-first, into the store, then
   * resolve parent/child links. Safe against cycles (a page offset is loaded
   * at most once) and against a runaway page count.
   */
  async loadFullHierarchy(signal?: AbortSignal): Promise<void> {
    if (this._fullyLoaded) return;
    const rootPastCap = this.store.size > this._maxNodes;
    if (rootPastCap) this._noteCap();
    await this._walkPages(rootPastCap ? [] : this._source.rootPage.childPages.slice(), signal, true);
  }

  /** Record that the node cap stopped the walk. */
  private _noteCap(): void {
    this._errors.push(`${OVER_CAP} ${this._maxNodes} nodes; stopped`);
    this._capNotice =
      `This COPC hierarchy has more than ${this._maxNodes.toLocaleString('en-US')} nodes. ` +
      'Only those were read, so part of the scene is missing.';
  }

  /** The pages that did not load; see {@link HierarchyPageGaps}. */
  pageGaps(): HierarchyPageGaps {
    const retrying = this._retryingPages;
    if (retrying > 0) return { missing: 0, retrying };
    const causes = [...this._failedPages.values()].map((f) => this._readErrors.get(f.error));
    const final = causes.filter((c) => c === undefined).length;
    return {
      missing: causes.length, retrying,
      ...(final > 0 ? { final } : {}), ...(causes.includes('replaced') ? { changed: true as const } : {}),
    };
  }

  /**
   * Read the pages that did not load once more, and whatever they lead to. A
   * page that fails again, or that contradicts the nodes already read, is
   * missing again. Throws the abort reason when `signal` aborts.
   */
  async retryMissingPages(signal: AbortSignal): Promise<void> {
    if (signal.aborted || this._retryingPages > 0 || this._failedPages.size === 0) return;
    const failed = [...this._failedPages.values()];
    const stale = new Set(failed.map((f) => f.error));
    // The byte ranges and point totals are checked again once the pages are in.
    this._errors = this._errors.filter((e) => !stale.has(e) && !e.startsWith(POINT_COUNT_MISMATCH) && !e.startsWith(OVERLAPPING_RANGES));
    this._failedPages.clear();
    this._fullyLoaded = false;
    this._retryingPages = failed.length;
    try {
      await this._walkPages(failed.map((f) => f.ref), signal, false);
    } finally {
      this._retryingPages = 0;
    }
  }

  /** Record a page that did not load, so a retry can read it again. */
  private _noteFailedPage(ref: ChildPageRef, err: unknown): void {
    const error = `failed to load hierarchy page at ${ref.pageOffset}: ${
      err instanceof Error ? err.message : String(err)
    }`;
    this._errors.push(error);
    if (!(err instanceof LoadError)) {
      this._readFailure ??= err;
      this._readErrors.set(error, isResourceChanged(err) ? 'replaced' : 'unread');
    }
    this._failedPages.set(ref.pageOffset, { ref, error });
  }

  /**
   * Load `frontier` and every page it leads to, then link and check the totals.
   * While opening, a page that contradicts the nodes already read throws, which
   * refuses the file. In an open scan it is a page that did not load, and pages
   * are read one at a time, since the tiles of the view are being read as well.
   */
  private async _walkPages(
    frontier: ChildPageRef[],
    signal: AbortSignal | undefined,
    opening: boolean,
  ): Promise<void> {
    const reads = new OrderedReads((ref: ChildPageRef, s) => this._source.loadChildPage(ref, s), signal);
    try {
      await this._walkLevels(frontier, reads, signal, opening);
    } finally {
      reads.stop();
    }

    this._resolveChildLinks();
    this._fullyLoaded = true;

    const pair = overlappingNodes(this.store.all().map((n) => n.record));
    if (pair) this._errors.push(`${OVERLAPPING_RANGES}: ${overlapText(pair)}`);

    // Reconcile the COPC partition invariant: Σ(node point counts) must equal
    // the LAS header's declared total. A hierarchy can walk to completion with
    // no fetch/parse error yet still sum short (a dropped subtree, an
    // inconsistent file), which no other check above would catch. Record the
    // gap as a named reason so `isComplete` goes false and a consumer sees
    // both totals and does not call them exact.
    const totals = this.pointTotals;
    if (totals.status === 'MISMATCH') {
      this._errors.push(
        `${POINT_COUNT_MISMATCH}: LAS header declares ${totals.declared} points but the resolved hierarchy sums to ${totals.resolved}`,
      );
    }
  }

  /**
   * Whether the read of `ref` may start behind the reads in flight. Each of
   * those counts against the page cap. A page that is in flight already waits
   * for its own turn, since it is read again only if the first read failed. The
   * pages in flight hold no more bytes than one page may.
   */
  private _mayReadAhead(ref: ChildPageRef, waiting: readonly ChildPageRef[], atOnce: number): boolean {
    return waiting.length < atOnce &&
      this._pagesLoaded + waiting.length < MAX_HIERARCHY_PAGES &&
      waiting.every((w) => w.pageOffset !== ref.pageOffset) &&
      waiting.reduce((sum, w) => sum + w.pageSize, ref.pageSize) <= MAX_COPC_HIERARCHY_PAGE_BYTES;
  }

  /** The breadth-first walk of {@link _walkPages}: read ahead within a level, take the pages in order. */
  private async _walkLevels(
    frontier: ChildPageRef[],
    reads: OrderedReads<ChildPageRef, HierarchyPage>,
    signal: AbortSignal | undefined,
    opening: boolean,
  ): Promise<void> {
    const atOnce = opening ? this._pageReads : 1;
    while (frontier.length > 0) {
      const next: typeof frontier = [];
      /** The first page of this level whose read was not considered yet. */
      let ahead = 0;
      for (const [i, ref] of frontier.entries()) {
        // Propagate the signal's own abort reason so the outcome stays
        // classifiable: a user cancel (`controller.abort()`) carries a
        // DOMException named `AbortError`, which `isAbortError` treats as a
        // silent cancellation; a signal aborted with a timeout reason carries a
        // distinct error that stays a visible failure. A plain `Error` here was
        // neither — it read as an ordinary load error, so a user cancel
        // surfaced as one. The fallback covers a signal aborted without a reason.
        throwIfAborted(signal);
        if (this._loadedPageOffsets.has(ref.pageOffset)) continue;
        if (this._pagesLoaded >= MAX_HIERARCHY_PAGES) {
          this._errors.push(`${OVER_CAP} ${MAX_HIERARCHY_PAGES} pages: stopped`);
          this._failedPages.clear(); // no room for them under the cap
          frontier = [];
          break;
        }
        if (ahead <= i) {
          reads.start(ref);
          ahead = i + 1;
        }
        for (; ahead < frontier.length; ahead++) {
          const later = frontier[ahead]!;
          if (this._loadedPageOffsets.has(later.pageOffset)) continue;
          if (!this._mayReadAhead(later, reads.waiting, atOnce)) break;
          reads.start(later);
        }
        const outcome = await reads.take();
        // A page that arrives after a cancel or a close is not ingested.
        throwIfAborted(signal);
        if ('error' in outcome) {
          this._noteFailedPage(ref, outcome.error);
          continue;
        }
        const page = outcome.value;
        this._pagesLoaded++;
        if (this.store.size + page.nodes.length > this._maxNodes) {
          this._noteCap();
          this._failedPages.clear(); // no room for them under the cap
          next.length = 0;
          break;
        }
        try {
          this._ingestPage(page, ref);
        } catch (err) {
          if (opening) throw err;
          this._noteFailedPage(ref, err);
          continue;
        }
        next.push(...page.childPages);
      }
      frontier = next;
    }
  }

  /**
   * Add a page's data nodes to the store and record its parse errors and the
   * nodes and pages it lists again or that do not lie beneath its key. The
   * repeated nodes of a page are one error, and so are its nodes or pages of
   * another key and its nodes whose byte range cannot be read, so a file that
   * lists them by the million does not fill memory.
   */
  private _ingestPage(page: HierarchyPage, at: Pick<ChildPageRef, 'key' | 'pageOffset'>): void {
    let repeated: string | undefined;
    let stray: string | undefined;
    let unreadable: string | undefined;
    let unreadableMore = 0;
    for (const record of page.nodes) {
      if (repeated === undefined && this.store.has(record.id)) repeated = record.id;
      if (stray === undefined && !inSubtree(record.key, at.key)) stray = record.id;
      // A listed node whose bytes cannot be read is a part of the file this index does not lead to.
      const fault = this._source.nodeRangeFault(record);
      if (fault !== null) {
        if (unreadable === undefined) unreadable = fault;
        else unreadableMore++;
      }
      this.store.add(record);
    }
    if (repeated !== undefined) this._errors.push(`node ${repeated} is listed more than once`);
    if (stray !== undefined) this._errors.push(strayNodeText(at.key, stray));
    if (unreadable !== undefined) {
      this._errors.push(unreadableMore > 0 ? `${unreadable} This page lists ${unreadableMore} more nodes that cannot be read.` : unreadable);
    }
    this._loadedPageOffsets.add(at.pageOffset);
    for (const err of page.errors) this._errors.push(err);
    let strayPage = false;
    for (const { key, pageOffset } of page.childPages) {
      if (!this._listedPages.has(pageOffset)) {
        if (!strayPage && !inSubtree(key, at.key)) {
          strayPage = true;
          this._errors.push(strayPageText(at.key, key));
        }
      } else if (!this._repeatedPages.has(pageOffset)) {
        this._repeatedPages.add(pageOffset);
        this._errors.push(`hierarchy page at ${pageOffset} is listed more than once`);
      }
      this._listedPages.add(pageOffset);
    }
  }

  /** After all nodes are in, link each node into its parent's `childIds`. */
  private _resolveChildLinks(): void {
    for (const node of this.store.all()) {
      const parentId = node.record.parentId;
      if (parentId === undefined) continue;
      const parent = this.store.get(parentId);
      if (parent && !parent.childIds.includes(node.record.id)) {
        parent.childIds.push(node.record.id);
      }
    }
  }
}
