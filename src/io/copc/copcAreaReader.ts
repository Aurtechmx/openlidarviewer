/**
 * copcAreaReader.ts
 *
 * Reads every point of a COPC file that a drawn polygon selects, from the file
 * itself. Nothing here looks at the display: not the resident nodes, not the
 * point budget, not the camera. It reads the hierarchy pages and nodes whose
 * plan box reaches the polygon, root page first, through the source's own range
 * reads, and returns the selected points in one fixed order.
 *
 * Parents and children. A COPC octree partitions its points, so a node's points
 * are its own and its children add to them. Every node whose box reaches the
 * polygon is read, at every depth, and each is read once.
 *
 * Margin. With a margin set, the points within it of the polygon are read as
 * well and marked, so the caller can filter ground across the edge and report
 * the inside. The points inside are the same whatever the margin.
 *
 * Heights. With a height range set (a clip box read from the file), a point
 * above or below it is not selected, in the polygon or in its margin, and a
 * node wholly above or below it is not read.
 *
 * Order. Nodes are sorted by depth, then x, y, z, and a node's records keep
 * their stored order. Reads may finish out of order; results are taken in order.
 *
 * Completeness. A page, entry or node that cannot be read does not stop the
 * read: it is recorded, and the result is incomplete. A point count that
 * disagrees with the hierarchy, a record outside its own node's box, or two
 * nodes whose byte ranges overlap, is recorded the same way, because each means
 * the hierarchy does not describe the points that were looked for.
 *
 * Limits. The area is refused, with its reason and before any point is read,
 * when the hierarchy asks for more than the candidate-point or byte ceilings;
 * and while reading, when more points are kept than the estimator takes.
 * The selection is never thinned. With an edge-test ceiling set, a read whose
 * points times edges pass it looks edges up in an index instead, which selects
 * the same points, and is refused if the index's own tests reach the ceiling.
 *
 * Pure of three.js and the DOM.
 */

import type { CopcSource } from './CopcSource';
import { overlappingNodes, overlapText, strayNodeText, strayPageText, type HierarchyPage } from './copcHierarchy';
import type { ChildPageRef, StreamingNodeRecord, VoxelKey } from './copcTypes';
import { inSubtree, keyId, nodeBounds } from './voxelKey';
import { nodeDecodeMeta, withdrawValidityBits, type ChunkDecoder, type DecodedChunk } from './copcChunkDecode';
import type { ValidityColumns } from '../lasExtraBytes';
import { areaEdgeTolerance, type AreaEdgeIndexes, type AreaRecordFilter } from './copcAreaFilter';
import { boxReachesRing, ringBox } from '../../model/planRing';
import { buildPlanEdgeIndex } from '../../model/planEdgeIndex';
import { renderLocalPositions } from '../../model/pointFrames';
import { isWithheld } from '../../science/withheldPolicy';
import { OrderedReads } from '../range/orderedReads';

/** Hierarchy pages read for one area before the walk stops and reports itself incomplete. */
const MAX_AREA_PAGES = 4096;
/** Hierarchy bytes read for one area before the walk stops the same way: 256 MiB. */
const MAX_AREA_PAGE_BYTES = 256 * 1024 * 1024;
/** Problems kept as text; a hostile file can state far more. */
const MAX_PROBLEMS = 100;
/** Nodes one area may need. */
const MAX_AREA_NODES = 100_000;
/** Points the needed nodes may hold between them, selected or not. */
const MAX_AREA_CANDIDATE_POINTS = 200_000_000;
/** Compressed bytes the needed nodes may hold between them: 2 GiB. */
const MAX_AREA_READ_BYTES = 2 * 1024 ** 3;
/** Points the terrain estimator takes in one run; more are refused, never thinned. */
export const MAX_AREA_ESTIMATOR_POINTS = 2_000_000;
/** Node reads in flight at once. */
const READ_AHEAD = 3;
/** Hierarchy page reads in flight at once. */
const PAGE_READS = 2;
const DRAW_SMALLER = 'Draw a smaller area.';

/** The slice of {@link CopcSource} the reader uses. */
export type AreaSource = Pick<CopcSource, 'metadata' | 'cube' | 'rootPage' | 'loadChildPage' | 'readNodeChunk'>;

/** The area was refused; nothing was analysed. The message is for the user. */
export class AreaRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AreaRefusedError';
  }
}

export interface AreaReadProgress {
  readonly phase: 'hierarchy' | 'points';
  readonly done: number;
  /** Nodes to read; null while the hierarchy is still being walked. */
  readonly total: number | null;
  readonly inside: number;
}

interface AreaReadOptions {
  readonly source: AreaSource;
  readonly decoder: ChunkDecoder;
  /** The polygon in SOURCE coordinates, open ring, one simple outline. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  /** How far outside the polygon to read as well, source units. Default none. */
  readonly margin?: number;
  /**
   * Lowest and highest height to read, source coordinates, faces included.
   * Absent reads every height. A point outside it is not selected, inside the
   * polygon or in its margin.
   */
  readonly heightRange?: readonly [number, number];
  /** The sentence that ends a refusal for size. Default: draw a smaller area. */
  readonly smallerHint?: string;
  /** The origin the returned positions are relative to. */
  readonly renderOrigin: readonly [number, number, number];
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: AreaReadProgress) => void;
  /** Edge tests one pass over the points may make. Absent: every edge is tested for every point, without a ceiling. */
  readonly edgeTestCeiling?: number;
  /** Ceiling overrides (tests). */
  readonly maxPoints?: number;
  readonly maxCandidatePoints?: number;
}

export interface AreaReadResult {
  /** Non-Withheld points inside the polygon and its margin, relative to the render origin. */
  readonly xyz: Float32Array;
  /** The same points' classes as the file stores them. */
  readonly classification: Uint8Array;
  /** Per point: 1 inside the polygon, 0 in the margin. */
  readonly inside: Uint8Array;
  /** Points inside the polygon the estimator gets: `pointsInside` less the Withheld ones. */
  readonly insideUsed: number;
  /** Source points the polygon selects, Withheld ones included. */
  readonly pointsInside: number;
  /** Of those, the ones flagged Withheld and left out. */
  readonly withheldExcluded: number;
  readonly pagesRead: number;
  readonly nodesRequired: number;
  readonly nodesRead: number;
  /** Why the selection may be missing points; empty when it is complete. */
  readonly problems: readonly string[];
  readonly complete: boolean;
  /** Distance from an edge within which a point counts as on it, source units. */
  readonly edgeTolerance: number;
}

/** Problems in order, the first {@link MAX_PROBLEMS} as text and the rest counted. */
class ProblemList {
  private readonly _kept: string[] = [];
  private _more = 0;
  push(problem: string): void {
    if (this._kept.length < MAX_PROBLEMS) this._kept.push(problem);
    else this._more++;
  }
  list(): string[] {
    return this._more > 0 ? [...this._kept, `${this._more.toLocaleString('en-US')} more problems`] : [...this._kept];
  }
}

const abortError = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('Area read cancelled', 'AbortError');
const throwIfAborted = (signal?: AbortSignal): void => { if (signal?.aborted) throw abortError(signal); };
const text = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The polygon relative to its own origin: an integer near its centre. */
function localRing(ring: AreaReadOptions['ring']): { readonly ring: Float64Array; readonly origin: [number, number] } {
  const world = ringBox(Float64Array.from(ring.flat()));
  const origin: [number, number] = [Math.floor((world[0] + world[2]) / 2), Math.floor((world[1] + world[3]) / 2)];
  const out = new Float64Array(ring.length * 2);
  ring.forEach(([x, y], i) => {
    out[i * 2] = x - origin[0];
    out[i * 2 + 1] = y - origin[1];
  });
  return { ring: out, origin };
}

const byKey = (a: StreamingNodeRecord, b: StreamingNodeRecord): number =>
  a.key.depth - b.key.depth || a.key.x - b.key.x || a.key.y - b.key.y || a.key.z - b.key.z;

/** Walk the hierarchy pages that reach the polygon and collect the nodes to read. */
async function requiredNodes(
  opts: Pick<AreaReadOptions, 'source' | 'signal' | 'onProgress'>,
  reaches: (key: VoxelKey) => boolean,
  problems: ProblemList,
  what = 'area',
  smaller = DRAW_SMALLER,
): Promise<{ readonly nodes: StreamingNodeRecord[]; readonly pagesRead: number }> {
  const { source, signal, onProgress } = opts;
  const nodes = new Map<string, StreamingNodeRecord>();
  const byOffset = new Map<number, string>();
  const pages = new Set<number>([source.metadata.info.rootHierOffset]);
  let pagesRead = 1;
  let pageBytes = 0;
  let queue: ChildPageRef[] = [];

  const ingest = (page: HierarchyPage, root: VoxelKey | null): void => {
    for (const e of page.errors) problems.push(`hierarchy ${e}`);
    for (const node of page.nodes) {
      if (root && !inSubtree(node.key, root)) {
        problems.push(strayNodeText(root, node.id));
        continue;
      }
      if (!reaches(node.key)) continue;
      if (nodes.has(node.id)) {
        problems.push(`node ${node.id} is listed more than once; its first entry was read`);
        continue;
      }
      const other = byOffset.get(node.byteOffset);
      if (other !== undefined) {
        problems.push(`nodes ${other} and ${node.id} name the same bytes; the first was read`);
        continue;
      }
      if (nodes.size >= MAX_AREA_NODES) {
        throw new AreaRefusedError(
          `This ${what} needs more than ${MAX_AREA_NODES.toLocaleString('en-US')} nodes of the file. ${smaller}`,
        );
      }
      nodes.set(node.id, node);
      byOffset.set(node.byteOffset, node.id);
    }
    for (const ref of page.childPages) {
      if (root && !inSubtree(ref.key, root)) {
        problems.push(strayPageText(root, ref.key));
      } else if (reaches(ref.key)) {
        if (queue.length < MAX_AREA_PAGES) queue.push(ref);
        else problems.push(`hierarchy page ${keyId(ref.key)} is past the ${MAX_AREA_PAGES}-page limit and was not read`);
      }
    }
  };

  /** What becomes of a listed page. It does not depend on what the pages before it held. */
  const admit = (ref: ChildPageRef): 'read' | 'repeat' | 'stop' => {
    // A page is read once; a second reference to it is a cycle or a copy.
    if (pages.has(ref.pageOffset)) return 'repeat';
    // The root page is in `pages` as well, so its size is the count of pages charged.
    if (pages.size >= MAX_AREA_PAGES || pageBytes + ref.pageSize > MAX_AREA_PAGE_BYTES) return 'stop';
    pages.add(ref.pageOffset);
    pageBytes += ref.pageSize;
    return 'read';
  };

  /** The nodes found, in reading order. Two that overlap in part are both read, and reported. */
  const found = (): { readonly nodes: StreamingNodeRecord[]; readonly pagesRead: number } => {
    const list = [...nodes.values()].sort(byKey);
    const pair = overlappingNodes(list);
    if (pair) problems.push(overlapText(pair));
    return { nodes: list, pagesRead };
  };

  ingest(source.rootPage, null);
  const reads = new OrderedReads((ref: ChildPageRef, s) => source.loadChildPage(ref, s), signal);
  try {
    while (queue.length > 0) {
      const level = queue;
      queue = [];
      const plan: Array<ReturnType<typeof admit>> = [];
      let ahead = 0;
      for (const [i, ref] of level.entries()) {
        throwIfAborted(signal);
        for (; ahead < level.length && reads.waiting.length < PAGE_READS && plan.at(-1) !== 'stop'; ahead++) {
          plan.push(admit(level[ahead]!));
          if (plan[ahead] === 'read') reads.start(level[ahead]!);
        }
        if (plan[i] === 'repeat') {
          problems.push(`hierarchy page ${keyId(ref.key)} repeats a page already read`);
          continue;
        }
        if (plan[i] === 'stop') {
          problems.push(`the hierarchy needs more than ${MAX_AREA_PAGES} pages or ${MAX_AREA_PAGE_BYTES / 1024 ** 2} MiB; the rest was not read`);
          return found();
        }
        pagesRead++;
        const outcome = await reads.take();
        throwIfAborted(signal);
        if ('error' in outcome) {
          problems.push(`hierarchy page ${keyId(ref.key)} could not be read: ${text(outcome.error)}`);
          continue;
        }
        const page = outcome.value;
        if (page.nodes.length + page.childPages.length + page.emptyKeys.length + page.errors.length < ref.pageSize / 32) {
          problems.push(`hierarchy page ${keyId(ref.key)} came back short`);
        }
        ingest(page, ref.key);
        onProgress?.({ phase: 'hierarchy', done: pagesRead, total: null, inside: 0 });
      }
    }
  } finally {
    reads.stop();
  }
  return found();
}

/** How {@link readNodesInOrder} reads and decodes each node. */
interface NodeReadPlan {
  readonly source: AreaSource;
  readonly decoder: ChunkDecoder;
  readonly signal?: AbortSignal;
  readonly renderOrigin: readonly [number, number, number];
  readonly problems: ProblemList;
  /** The plan test the worker applies to the node's records. */
  readonly filter: (node: StreamingNodeRecord) => AreaRecordFilter;
  /** Decode scan angle, user data and the other per-point semantics. */
  readonly pointSemantics?: boolean;
  /** Also decode the stored 16-bit RGB, NIR and Extra Bytes. */
  readonly storedValues?: boolean;
  /** The validity fields each node's missing-sample mask is read from, and whose not-a-flag values it reports over all its records. */
  readonly validity?: ValidityColumns | null;
}

/**
 * Read and decode `nodes` a few at a time and hand each decoded chunk to
 * `take` in the nodes' order. A node that cannot be read, or whose counts
 * disagree with the hierarchy, is recorded as a problem; `take` returns the
 * running count of selected points for the progress line.
 */
async function readNodesInOrder(
  nodes: readonly StreamingNodeRecord[],
  plan: NodeReadPlan,
  take: (node: StreamingNodeRecord, chunk: DecodedChunk) => number,
  onProgress?: (p: AreaReadProgress) => void,
): Promise<void> {
  const { source, decoder, signal, renderOrigin, problems } = plan;
  const header = source.metadata.header;
  type NodeOutcome = { readonly node: StreamingNodeRecord } & ({ readonly chunk: DecodedChunk } | { readonly error: unknown });
  // Stops the reads still in flight when the run ends early for any reason.
  const inner = new AbortController();
  const onAbort = (): void => inner.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const readNode = async (node: StreamingNodeRecord): Promise<NodeOutcome> => {
    try {
      const bytesIn = await source.readNodeChunk(node, inner.signal);
      const chunk = await decoder.decode(bytesIn, {
        ...nodeDecodeMeta(header, node, renderOrigin, plan.validity),
        area: plan.filter(node),
        ...(plan.pointSemantics ? { pointSemantics: true } : {}),
        ...(plan.storedValues ? { storedValues: true } : {}),
      }, inner.signal);
      return { node, chunk };
    } catch (error) {
      return { node, error };
    }
  };
  let selected = 0;
  try {
    const pending: Promise<NodeOutcome>[] = [];
    let next = 0;
    for (let done = 0; done < nodes.length; done++) {
      while (next < nodes.length && pending.length < READ_AHEAD) pending.push(readNode(nodes[next++]));
      const o = await pending.shift()!;
      throwIfAborted(signal);
      const { node } = o;
      if ('error' in o) {
        problems.push(`node ${node.id} could not be read: ${text(o.error)}`);
      } else if (!o.chunk.area || o.chunk.area.flags.length !== o.chunk.pointCount) {
        problems.push(`node ${node.id} was decoded without the polygon test`);
      } else {
        const counts = o.chunk.area;
        if (counts.tested !== node.pointCount) {
          problems.push(`node ${node.id} held ${counts.tested} points where the hierarchy states ${node.pointCount}`);
        }
        if (counts.outsideNode > 0) {
          problems.push(`node ${node.id} holds ${counts.outsideNode} points outside its own box`);
        }
        selected = take(node, o.chunk);
      }
      onProgress?.({ phase: 'points', done: done + 1, total: nodes.length, inside: selected });
    }
  } finally {
    inner.abort();
    signal?.removeEventListener('abort', onAbort);
  }
}

/** The polygon on small numbers, its edge band and which nodes can hold a point of it or its margin. */
interface AreaPlanTest {
  readonly ring: Float64Array;
  readonly origin: readonly [number, number];
  readonly edgeTolerance: number;
  readonly planBox: (key: VoxelKey) => [number, number, number, number];
  readonly reaches: (key: VoxelKey) => boolean;
}

function areaPlanTest(source: Pick<AreaSource, 'metadata' | 'cube'>, outline: AreaReadOptions['ring'], margin: number, heightRange?: readonly [number, number]): AreaPlanTest {
  const { scale } = source.metadata.header;
  const { ring, origin } = localRing(outline);
  const [minX, minY, maxX, maxY] = ringBox(ring);
  const edgeTolerance = areaEdgeTolerance(scale, Math.max(maxX - minX, maxY - minY));
  // A record may sit one coordinate step over its node's box, so the box is padded by that much.
  const pad = Math.max(edgeTolerance, margin) + 1.5 * Math.max(Math.abs(scale[0]), Math.abs(scale[1]));
  const planBox = (key: VoxelKey): [number, number, number, number] => {
    const b = nodeBounds(key, source.cube);
    return [b[0], b[1], b[3], b[4]];
  };
  const padZ = 1.5 * Math.abs(scale[2]);
  const reaches = (key: VoxelKey): boolean => {
    if (heightRange) {
      const c = nodeBounds(key, source.cube);
      if (c[5] + padZ < heightRange[0] || c[2] - padZ > heightRange[1]) return false;
    }
    const w = planBox(key);
    const b = [w[0] - origin[0], w[1] - origin[1], w[2] - origin[0], w[3] - origin[1]] as const;
    // Farther from the ring's own box than any part of the test below reaches.
    if (b[0] - 3 * pad > maxX || b[1] - 3 * pad > maxY || b[2] + 3 * pad < minX || b[3] + 3 * pad < minY) return false;
    return boxReachesRing(ring, b, pad);
  };
  return { ring, origin, edgeTolerance, planBox, reaches };
}

/** What reading `nodes` asks of the file, and the sentence refusing it when that is above a limit. */
function readCost(nodes: readonly StreamingNodeRecord[], maxCandidates: number, smaller: string): { readonly points: number; readonly bytes: number; readonly refusal: string | null } {
  let points = 0;
  let bytes = 0;
  for (const n of nodes) {
    points += n.pointCount;
    bytes += n.byteSize;
  }
  const refusal = points > maxCandidates || bytes > MAX_AREA_READ_BYTES
    ? `Reading this area and its margin means reading ${points.toLocaleString('en-US')} points ` +
      `(${Math.ceil(bytes / 1024 ** 2).toLocaleString('en-US')} MiB) from the file, above the limit of ` +
      `${maxCandidates.toLocaleString('en-US')} points or ${(MAX_AREA_READ_BYTES / 1024 ** 2).toLocaleString('en-US')} MiB. ${smaller}`
    : null;
  return { points, bytes, refusal };
}

/** What a read of an area would take, from the nodes already listed. */
export interface AreaReadEstimate {
  readonly nodes: number;
  /** Points those nodes hold, selected or not. */
  readonly points: number;
  /** Compressed bytes to read. */
  readonly bytes: number;
  readonly edgeTolerance: number;
  /** Why the read would be refused, or null. */
  readonly refusal: string | null;
}

/** The cost of {@link readCopcArea} for the listed nodes, found without reading anything. */
export function estimateCopcArea(
  opts: Pick<AreaReadOptions, 'ring' | 'margin' | 'heightRange' | 'smallerHint'> & {
    readonly source: Pick<AreaSource, 'metadata' | 'cube'>;
    readonly nodes: Iterable<StreamingNodeRecord>;
  },
): AreaReadEstimate {
  const test = areaPlanTest(opts.source, opts.ring, opts.margin ?? 0, opts.heightRange);
  const nodes = [...opts.nodes].filter((n) => test.reaches(n.key));
  return { nodes: nodes.length, ...readCost(nodes, MAX_AREA_CANDIDATE_POINTS, opts.smallerHint ?? DRAW_SMALLER), edgeTolerance: test.edgeTolerance };
}

/** Read every point the polygon selects. Throws on cancellation and on refusal; see the module note. */
export async function readCopcArea(opts: AreaReadOptions): Promise<AreaReadResult> {
  const { source, decoder, signal, onProgress, renderOrigin } = opts;
  const maxPoints = opts.maxPoints ?? MAX_AREA_ESTIMATOR_POINTS;
  throwIfAborted(signal);
  if (opts.ring.length < 3 || opts.ring.some((v) => !Number.isFinite(v[0]) || !Number.isFinite(v[1]))) {
    throw new AreaRefusedError('The polygon needs at least three finite corners.');
  }
  const margin = opts.margin ?? 0;
  if (!(margin >= 0) || !Number.isFinite(margin)) throw new RangeError(`readCopcArea: margin must be a finite length; got ${margin}`);
  const heightRange = opts.heightRange;
  if (heightRange && !(Number.isFinite(heightRange[0]) && Number.isFinite(heightRange[1]) && heightRange[0] <= heightRange[1])) {
    throw new AreaRefusedError('The height range needs two finite heights, the lower one first.');
  }
  const smaller = opts.smallerHint ?? DRAW_SMALLER;
  const { ring, origin, edgeTolerance, planBox, reaches } = areaPlanTest(source, opts.ring, margin, heightRange);
  if (!(edgeTolerance > 0) || !Number.isFinite(edgeTolerance)) {
    throw new AreaRefusedError('The file states no usable coordinate step, so the polygon cannot be tested against its points.');
  }

  // Compared with the render-local heights the reader returns, as the clip box compares them.
  const zLow = heightRange ? heightRange[0] - renderOrigin[2] : -Infinity;
  const zHigh = heightRange ? heightRange[1] - renderOrigin[2] : Infinity;

  const problems = new ProblemList();
  const { nodes, pagesRead } = await requiredNodes(opts, reaches, problems, 'area', smaller);
  const cost = readCost(nodes, opts.maxCandidatePoints ?? MAX_AREA_CANDIDATE_POINTS, smaller);
  if (cost.refusal) throw new AreaRefusedError(cost.refusal);
  const ceiling = opts.edgeTestCeiling;
  const indexed: AreaEdgeIndexes | undefined = ceiling !== undefined && cost.points * opts.ring.length > ceiling
    ? { polygon: buildPlanEdgeIndex(ring, edgeTolerance), margin: buildPlanEdgeIndex(ring, Math.max(edgeTolerance, margin)), ceiling }
    : undefined;
  let polygonTests = 0;
  let marginTests = 0;

  const posParts: Float32Array[] = [];
  const clsParts: Uint8Array[] = [];
  const insideParts: Uint8Array[] = [];
  let used = 0;
  let insideUsed = 0;
  let inside = 0;
  let withheldExcluded = 0;
  let nodesRead = 0;

  const take = (node: StreamingNodeRecord, chunk: DecodedChunk): void => {
    const counts = chunk.area!;
    const flags = chunk.classificationFlags;
    const classes = chunk.classification;
    polygonTests += counts.edgeTests?.polygon ?? 0;
    marginTests += counts.edgeTests?.margin ?? 0;
    if (indexed && Math.max(polygonTests, marginTests) > indexed.ceiling) {
      throw new AreaRefusedError(
        `Testing the points of this area against its ${opts.ring.length.toLocaleString('en-US')} edges takes more than ` +
          `${indexed.ceiling.toLocaleString('en-US')} edge tests, the most one read makes. Nothing was analysed. ${smaller}`,
      );
    }
    if (!flags || !classes) {
      problems.push(`node ${node.id} was decoded without the polygon test`);
      return;
    }
    nodesRead++;
    inside += counts.inside;
    const n = chunk.pointCount;
    if (n === 0) return;
    const src = renderLocalPositions(chunk);
    const pos = new Float32Array(n * 3);
    const cls = new Uint8Array(n);
    const ins = new Uint8Array(n);
    let k = 0;
    let withheldInside = 0;
    let keptInside = 0;
    for (let i = 0; i < n; i++) {
      const z = src[i * 3 + 2];
      // Outside the height range: not selected, so neither counted inside nor as Withheld.
      if (heightRange && !(z >= zLow && z <= zHigh)) { inside -= counts.flags[i]; continue; }
      if (isWithheld(flags[i])) { withheldInside += counts.flags[i]; continue; }
      pos[k * 3] = src[i * 3];
      pos[k * 3 + 1] = src[i * 3 + 1];
      pos[k * 3 + 2] = src[i * 3 + 2];
      ins[k] = counts.flags[i];
      keptInside += ins[k];
      cls[k++] = classes[i];
    }
    withheldExcluded += withheldInside;
    insideUsed += keptInside;
    used += k;
    if (used > maxPoints) {
      throw new AreaRefusedError(
        `This area and its margin hold more than ${maxPoints.toLocaleString('en-US')} points, the most one terrain run takes. ` +
          `Nothing was thinned and nothing was analysed. ${smaller}`,
      );
    }
    posParts.push(k === n ? pos : pos.slice(0, k * 3));
    clsParts.push(k === n ? cls : cls.slice(0, k));
    insideParts.push(k === n ? ins : ins.slice(0, k));
  };

  await readNodesInOrder(nodes, {
    source, decoder, signal, renderOrigin, problems,
    filter: (node) => ({ ring, origin, edgeTolerance, margin, nodeBox: planBox(node.key), ...(indexed ? { indexed } : {}) }),
  }, (node, chunk) => {
    take(node, chunk);
    return inside;
  }, onProgress);

  const positions = new Float32Array(used * 3);
  const classification = new Uint8Array(used);
  const insideFlags = new Uint8Array(used);
  let at = 0;
  posParts.forEach((p, i) => {
    positions.set(p, at * 3);
    classification.set(clsParts[i], at);
    insideFlags.set(insideParts[i], at);
    at += clsParts[i].length;
  });
  return {
    xyz: positions,
    classification,
    inside: insideFlags,
    insideUsed,
    pointsInside: inside,
    withheldExcluded,
    pagesRead,
    nodesRequired: nodes.length,
    nodesRead,
    problems: problems.list(),
    complete: problems.list().length === 0,
    edgeTolerance,
  };
}

/** An axis-aligned box in the render-local frame, faces inclusive (a clip box). */
export interface LocalBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

interface BoxReadOptions {
  readonly source: AreaSource;
  readonly decoder: ChunkDecoder;
  /** The box, in the render-local frame the display and the clip box use. */
  readonly box: LocalBox;
  /** The origin the decoded positions, and so `box`, are relative to. */
  readonly renderOrigin: readonly [number, number, number];
  /** Points kept before the read is refused. */
  readonly maxKept: number;
  /** The refusal past `maxKept`; absent, the one of a file export. */
  readonly overLimit?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: AreaReadProgress) => void;
  /**
   * The file's validity fields. When given, each node read reports the fields
   * that hold a value that is not a flag anywhere in it, kept or not.
   */
  readonly validity?: ValidityColumns | null;
}

/** One node a box read decoded: its id, its records and the validity bits that are not flags in it. */
export interface BoxNodeSeen {
  readonly id: string;
  readonly pointCount: number;
  readonly validityNotFlag: number;
}

export interface BoxReadResult {
  /** The kept records of each node, in node order, every channel the decode gave. */
  readonly chunks: readonly DecodedChunk[];
  readonly kept: number;
  readonly pagesRead: number;
  readonly nodesRequired: number;
  readonly nodesRead: number;
  /** Why the selection may be missing points; empty when it is complete. */
  readonly problems: readonly string[];
  readonly complete: boolean;
  /** Every node decoded, whether or not it kept a point. */
  readonly seen: readonly BoxNodeSeen[];
}

/**
 * Whether a decoded render-local position lies in the box, faces included:
 * the test the clip box applies on screen and to a loaded cloud.
 */
export function inLocalBox(box: LocalBox, x: number, y: number, z: number): boolean {
  return x >= box.min[0] && x <= box.max[0] && y >= box.min[1] && y <= box.max[1] && z >= box.min[2] && z <= box.max[2];
}

type Channel = Uint8Array | Uint16Array | Float32Array | Float64Array;

/** `arr` restricted to the kept indices, `stride` values each. */
function keepChannel<T extends Channel>(arr: T | undefined, keep: Uint32Array, n: number): T | undefined {
  if (!arr || n === 0) return undefined;
  const stride = (arr.length / n) | 0;
  if (stride < 1) return undefined;
  const out = new (arr.constructor as new (len: number) => T)(keep.length * stride);
  for (let j = 0; j < keep.length; j++) out.set(arr.subarray(keep[j] * stride, keep[j] * stride + stride) as never, j * stride);
  return out;
}

/** The chunk restricted to the kept indices, every per-point channel in step. */
function keepChunk(c: DecodedChunk, keep: Uint32Array): DecodedChunk {
  const n = c.pointCount;
  const k = <T extends Channel>(a: T | undefined): T | undefined => keepChannel(a, keep, n);
  const out: DecodedChunk = { pointCount: keep.length, positions: k(renderLocalPositions(c))! };
  const fields = ['intensity', 'classification', 'classificationFlags', 'returnNumber', 'returnCount', 'scanAngle', 'userData',
    'scannerChannel', 'scanDirection', 'edgeOfFlightLine', 'gpsTime', 'pointSourceId', 'rgb', 'rgb16', 'nir', 'extraBytes', 'attributeInvalid'] as const;
  for (const f of fields) {
    const v = k(c[f] as Channel | undefined);
    if (v) (out as unknown as Record<string, Channel>)[f] = v;
  }
  if (c.rgbEightBit !== undefined) out.rgbEightBit = c.rgbEightBit;
  return out;
}

/**
 * Read every record of the file whose position lies in `box`, with every
 * attribute the record holds, for a file export. Nodes are found by their
 * octree box and read in the same fixed order as an area. The worker first
 * keeps the records of the box's plan rectangle, padded by a little more than
 * one coordinate step and float32 rounding, and the exact inclusive test then
 * runs on the decoded render-local positions, so the points kept are the ones
 * the clip box keeps on screen. Withheld points are kept: the file carries
 * their flags. Refused, before any point is read, over the area ceilings, and
 * while reading as soon as more than `maxKept` points are kept.
 */
export async function readCopcBox(opts: BoxReadOptions): Promise<BoxReadResult> {
  const { source, decoder, signal, onProgress, renderOrigin, box } = opts;
  throwIfAborted(signal);
  const corners = [...box.min, ...box.max];
  if (corners.some((v) => !Number.isFinite(v)) || box.min.some((v, i) => v > box.max[i])) {
    throw new AreaRefusedError('The clip box needs finite bounds with each minimum below its maximum.');
  }
  const header = source.metadata.header;
  const step = header.scale.map((v) => Math.abs(v));
  // Float32 rounding of a render-local coordinate, so the worker's float64 test never drops a point the display keeps.
  const f32 = Math.max(...corners.map(Math.abs)) * 2 ** -22;
  const pad = [0, 1, 2].map((i) => 2 * step[i] + f32);
  const lo = [0, 1, 2].map((i) => box.min[i] + renderOrigin[i] - pad[i]);
  const hi = [0, 1, 2].map((i) => box.max[i] + renderOrigin[i] + pad[i]);
  const reaches = (key: VoxelKey): boolean => {
    const b = nodeBounds(key, source.cube);
    return b[0] <= hi[0] && b[3] >= lo[0] && b[1] <= hi[1] && b[4] >= lo[1] && b[2] <= hi[2] && b[5] >= lo[2];
  };
  const origin: [number, number] = [Math.floor((lo[0] + hi[0]) / 2), Math.floor((lo[1] + hi[1]) / 2)];
  const ring = Float64Array.from([lo[0], lo[1], hi[0], lo[1], hi[0], hi[1], lo[0], hi[1]].map((v, i) => v - origin[i % 2]));
  const edgeTolerance = areaEdgeTolerance(header.scale, Math.max(hi[0] - lo[0], hi[1] - lo[1]));

  const problems = new ProblemList();
  const { nodes, pagesRead } = await requiredNodes(opts, reaches, problems, 'clip box', 'Make the box smaller.');
  let candidates = 0;
  let bytes = 0;
  for (const n of nodes) {
    candidates += n.pointCount;
    bytes += n.byteSize;
  }
  if (candidates > MAX_AREA_CANDIDATE_POINTS || bytes > MAX_AREA_READ_BYTES) {
    throw new AreaRefusedError(
      `Reading this clip box means reading ${candidates.toLocaleString('en-US')} points ` +
        `(${Math.ceil(bytes / 1024 ** 2).toLocaleString('en-US')} MiB) from the file, above the limit of ` +
        `${MAX_AREA_CANDIDATE_POINTS.toLocaleString('en-US')} points or ${(MAX_AREA_READ_BYTES / 1024 ** 2).toLocaleString('en-US')} MiB. Make the box smaller.`,
    );
  }

  const chunks: DecodedChunk[] = [];
  const seen: BoxNodeSeen[] = [];
  let kept = 0;
  let nodesRead = 0;
  await readNodesInOrder(nodes, {
    source, decoder, signal, renderOrigin, problems, pointSemantics: true, storedValues: true, validity: opts.validity,
    filter: (node) => {
      const b = nodeBounds(node.key, source.cube);
      return { ring, origin, edgeTolerance, margin: 0, nodeBox: [b[0], b[1], b[3], b[4]] };
    },
  }, (node, chunk) => {
    nodesRead++;
    // A node whose count disagrees with the hierarchy is not counted as seen whole.
    seen.push({ id: node.id, pointCount: chunk.area?.tested === node.pointCount ? node.pointCount : 0, validityNotFlag: chunk.validityNotFlag ?? 0 });
    const pos = renderLocalPositions(chunk);
    const n = chunk.pointCount;
    const keep = new Uint32Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) if (inLocalBox(box, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2])) keep[k++] = i;
    kept += k;
    if (kept > opts.maxKept) {
      throw new AreaRefusedError(
        opts.overLimit ?? `The clip box keeps more than ${opts.maxKept.toLocaleString('en-US')} points of this scan, the most one export ` +
          'reads from a streamed file. Nothing was written. Make the box smaller and export again.',
      );
    }
    if (k > 0) chunks.push(k === n ? chunk : keepChunk(chunk, keep.subarray(0, k)));
    return kept;
  }, onProgress);
  const list = problems.list();
  return { chunks, kept, pagesRead, nodesRequired: nodes.length, nodesRead, problems: list, complete: list.length === 0, seen };
}

/** What a corridor read will take, known before any record is read. */
export interface CorridorReadCost {
  readonly nodes: number;
  /** Records those nodes hold, in the corridor or not. */
  readonly points: number;
  /** Compressed bytes to read. */
  readonly bytes: number;
}

interface CorridorReadOptions {
  readonly source: AreaSource;
  readonly decoder: ChunkDecoder;
  /** An outline in SOURCE coordinates that holds the whole corridor, end caps included. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  /** The corridor's own test, on the decoded render-local position. */
  readonly accepts: (x: number, y: number, z: number) => boolean;
  /** Told of each accepted record that is left out as Withheld, right after `accepts` took it. */
  readonly onWithheld?: () => void;
  readonly renderOrigin: readonly [number, number, number];
  /** Returns kept before the read is refused. */
  readonly maxKept: number;
  /** False when the file is known to store 16-bit colour. Asked after the last node. */
  readonly rgbEightBit?: () => boolean | undefined;
  readonly signal?: AbortSignal;
  /** Told once, after the hierarchy is walked and before a node is read. */
  readonly onCost?: (cost: CorridorReadCost) => void;
  readonly onProgress?: (p: AreaReadProgress) => void;
  /** Ceiling override (tests). */
  readonly maxCandidatePoints?: number;
  /**
   * The validity fields the display decodes this file with. When given, each
   * kept return carries its missing-sample flags, read as the display reads them.
   */
  readonly validity?: ValidityColumns | null;
}

export interface CorridorReadResult {
  /** The kept returns of each node that has any, in node order, every channel the decode gave. */
  readonly nodes: ReadonlyArray<{ readonly id: string; readonly chunk: DecodedChunk }>;
  /** Records tested: every record of every node read. */
  readonly tested: number;
  /** Records in the corridor, Withheld ones included. */
  readonly inCorridor: number;
  /** Of those, the ones flagged Withheld and left out. */
  readonly withheld: number;
  /** `inCorridor` less `withheld`. */
  readonly kept: number;
  readonly nodesRequired: number;
  readonly nodesRead: number;
  /** Why returns may be missing; empty when the read is complete. */
  readonly problems: readonly string[];
  readonly complete: boolean;
  /** Every node decoded, with the validity bits that are not flags in it; the evidence a later read or export builds on. */
  readonly seen: readonly BoxNodeSeen[];
}

/**
 * Read every return of the file that lies in one profile corridor. Nodes are
 * found by the plan outline and read in the same fixed order as an area. The
 * worker first keeps the records in the outline; `accepts` then decides on the
 * decoded render-local position, so the returns kept are the ones the same
 * test keeps in a loaded cloud. A record is counted in the corridor before its
 * Withheld flag is looked at. Refused, before any node is read, over the area
 * ceilings, and while reading as soon as more than `maxKept` returns are kept.
 */
export async function readCopcCorridor(opts: CorridorReadOptions): Promise<CorridorReadResult> {
  const { source, decoder, signal, onProgress, renderOrigin, accepts } = opts;
  const smaller = 'Draw a shorter line or a narrower corridor.';
  throwIfAborted(signal);
  if (opts.ring.length < 3 || opts.ring.some((v) => !Number.isFinite(v[0]) || !Number.isFinite(v[1]))) {
    throw new AreaRefusedError('The corridor has no finite outline.');
  }
  const { ring, origin, edgeTolerance, planBox, reaches } = areaPlanTest(source, opts.ring, 0);
  if (!(edgeTolerance > 0) || !Number.isFinite(edgeTolerance)) {
    throw new AreaRefusedError('The file states no usable coordinate step, so the corridor cannot be tested against its points.');
  }
  const problems = new ProblemList();
  const { nodes } = await requiredNodes(opts, reaches, problems, 'corridor', smaller);
  const cost = readCost(nodes, opts.maxCandidatePoints ?? MAX_AREA_CANDIDATE_POINTS, smaller);
  if (cost.refusal) throw new AreaRefusedError(cost.refusal.replace('this area and its margin', 'this corridor'));
  opts.onCost?.({ nodes: nodes.length, points: cost.points, bytes: cost.bytes });

  const out: Array<{ id: string; chunk: DecodedChunk }> = [];
  let tested = 0;
  let inCorridor = 0;
  let withheld = 0;
  let kept = 0;
  let nodesRead = 0;
  const seen: BoxNodeSeen[] = [];
  await readNodesInOrder(nodes, {
    source, decoder, signal, renderOrigin, problems, validity: opts.validity,
    filter: (node) => ({ ring, origin, edgeTolerance, margin: 0, nodeBox: planBox(node.key) }),
  }, (node, chunk) => {
    // A node whose count disagrees with the hierarchy is not counted as seen whole.
    seen.push({ id: node.id, pointCount: chunk.area?.tested === node.pointCount ? node.pointCount : 0, validityNotFlag: chunk.validityNotFlag ?? 0 });
    const flags = chunk.classificationFlags;
    if (!flags || !chunk.classification) {
      problems.push(`node ${node.id} was decoded without its classes and flags`);
      return kept;
    }
    nodesRead++;
    tested += chunk.area!.tested;
    const pos = renderLocalPositions(chunk);
    const n = chunk.pointCount;
    const keep = new Uint32Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (!accepts(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2])) continue;
      inCorridor++;
      if (isWithheld(flags[i])) {
        withheld++;
        opts.onWithheld?.();
      } else keep[k++] = i;
    }
    kept += k;
    if (kept > opts.maxKept) {
      throw new AreaRefusedError(
        `This corridor holds more than ${opts.maxKept.toLocaleString('en-US')} returns, the most one profile holds in memory. ${smaller}`,
      );
    }
    if (k > 0) out.push({ id: node.id, chunk: keepChunk(chunk, keep.subarray(0, k)) });
    return kept;
  }, onProgress);

  // One colour depth for the whole read. A chunk whose channels all fit in 8 bits is
  // decoded as 8-bit; in a 16-bit file the high byte of every one of them is 0.
  if (opts.rgbEightBit?.() === false || out.some((n) => n.chunk.rgbEightBit === false)) {
    for (const { chunk } of out) if (chunk.rgbEightBit === true) chunk.rgb?.fill(0);
  }
  // A field that is not a flag in one node of the read is not one in the others.
  let notFlag = 0;
  for (const s of seen) notFlag |= s.validityNotFlag;
  if (notFlag !== 0) for (const { chunk } of out) withdrawValidityBits(chunk, notFlag);
  const list = problems.list();
  return { nodes: out, tested, inCorridor, withheld, kept, nodesRequired: nodes.length, nodesRead, problems: list, complete: list.length === 0, seen };
}
