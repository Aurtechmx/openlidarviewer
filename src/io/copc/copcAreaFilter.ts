/**
 * copcAreaFilter.ts
 *
 * The plan-view polygon test of a drawn-area read, applied to a node's raw LAS
 * records inside the COPC decode worker, before anything is narrowed to
 * float32. A record outside the polygon is dropped here, so the main thread
 * only ever receives the points it keeps.
 *
 * Edge rule. A point is selected when it is inside the ring, or within
 * `edgeTolerance` of an edge or vertex of it. The tolerance is half of the
 * file's coarser XY coordinate step (its LAS scale): a stored coordinate stands
 * for an interval that wide, so a point whose interval reaches the edge is on
 * it. Every decision outside that band is taken well clear of rounding, so the
 * parity test below never has to settle a point that lies on an edge.
 *
 * Margin. Records outside the polygon but within `margin` of it are kept too,
 * and marked, so a ground filter can read past the edge it reports to.
 *
 * Precision. The ring and the records are both taken relative to one area
 * origin in float64. A record is `int * scale + (offset - origin)`, so a
 * survey-scale offset is cancelled before the product is added and the test
 * runs on small numbers.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import { ringBox, ringSelects } from '../../model/planRing';
import { indexedRingSelects, type EdgeTally, type PlanEdgeIndex } from '../../model/planEdgeIndex';
import { decodeRecords, validityNotFlagOf, withdrawValidityBits, type ChunkDecodeMetadata, type DecodedChunk } from './copcChunkDecode';

/** The polygon a node's records are tested against. Plain data; it crosses to the worker. */
export interface AreaRecordFilter {
  /** Open ring, interleaved x, y, relative to {@link origin}. At least three vertices. */
  readonly ring: Float64Array;
  /** The area origin, in source coordinates. */
  readonly origin: readonly [number, number];
  /** Points within this distance of an edge are selected. Source units, positive. */
  readonly edgeTolerance: number;
  /** Points outside the polygon are kept up to this far from it, marked as margin. Source units. */
  readonly margin: number;
  /** The node's XY box, in source coordinates: `[minX, minY, maxX, maxY]`. */
  readonly nodeBox: readonly [number, number, number, number];
  /**
   * The polygon and margin tests through an edge index, for a read whose points
   * times edges pass the ceiling. Absent tests every edge. The selection is the same.
   */
  readonly indexed?: AreaEdgeIndexes;
}

/** An edge index for each of the two tests, and the edge tests either may make in one read. */
export interface AreaEdgeIndexes {
  readonly polygon: PlanEdgeIndex;
  readonly margin: PlanEdgeIndex;
  readonly ceiling: number;
}

/** What the filter saw in one node. */
export interface AreaFilterCounts {
  /** Records the chunk held. */
  readonly tested: number;
  /** Records the polygon selected. */
  readonly inside: number;
  /** One flag per kept record: 1 inside the polygon, 0 margin. */
  readonly flags: Uint8Array;
  /**
   * Records that lie outside their own node's XY box. A reader that finds nodes
   * by their box cannot vouch for a file whose points are not inside theirs.
   */
  readonly outsideNode: number;
  /** Edge tests made through {@link AreaRecordFilter.indexed}, for the polygon and for its margin. A node stops at the ceiling. */
  readonly edgeTests?: { readonly polygon: number; readonly margin: number };
}

/** The edge tolerance for a file's LAS scale over an area of this extent. */
export function areaEdgeTolerance(scale: readonly number[], extent: number): number {
  const step = Math.max(Math.abs(scale[0]), Math.abs(scale[1]));
  // Never so small that float64 rounding over the area could reach it.
  return Math.max(step / 2, Math.abs(extent) * 2 ** -40);
}

/**
 * Keep the records the polygon selects and its margin, in their stored order, compacting them
 * in place at the head of `raw` (the caller owns the buffer).
 */
function filterRecordsInArea(
  raw: Uint8Array,
  meta: ChunkDecodeMetadata,
  area: AreaRecordFilter,
): { readonly records: Uint8Array; readonly counts: AreaFilterCounts } {
  const len = meta.pointRecordLength;
  const n = Math.max(0, Math.min(meta.pointCount, Math.floor(raw.byteLength / len)));
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const [sx, sy] = meta.scale;
  const ox = meta.offset[0] - area.origin[0];
  const oy = meta.offset[1] - area.origin[1];
  const tol = area.edgeTolerance;
  const reach = Math.max(tol, area.margin);
  const flags = new Uint8Array(n);
  const [minX, minY, maxX, maxY] = ringBox(area.ring);
  const [bx0, by0, bx1, by1] = area.nodeBox;
  // A writer bins on a coordinate it then rounds to the step, so a record may
  // sit one step over its box.
  const slackX = Math.abs(sx) * 1.5;
  const slackY = Math.abs(sy) * 1.5;
  const nx0 = bx0 - area.origin[0] - slackX;
  const ny0 = by0 - area.origin[1] - slackY;
  const nx1 = bx1 - area.origin[0] + slackX;
  const ny1 = by1 - area.origin[1] + slackY;
  let kept = 0;
  let inside = 0;
  let outsideNode = 0;
  const { indexed } = area;
  const polygonTests: EdgeTally = { tests: 0 };
  const marginTests: EdgeTally = { tests: 0 };
  for (let i = 0; i < n; i++) {
    if (indexed && Math.max(polygonTests.tests, marginTests.tests) > indexed.ceiling) break;
    const p = i * len;
    const x = view.getInt32(p, true) * sx + ox;
    const y = view.getInt32(p + 4, true) * sy + oy;
    if (!(x >= nx0 && x <= nx1 && y >= ny0 && y <= ny1)) outsideNode++;
    if (x < minX - reach || x > maxX + reach || y < minY - reach || y > maxY + reach) continue;
    const within = indexed ? indexedRingSelects(indexed.polygon, x, y, polygonTests) : ringSelects(area.ring, x, y, tol);
    if (!within && !(area.margin > tol
      && (indexed ? indexedRingSelects(indexed.margin, x, y, marginTests) : ringSelects(area.ring, x, y, area.margin)))) continue;
    if (kept !== i) raw.copyWithin(kept * len, p, p + len);
    if (within) { flags[kept] = 1; inside++; }
    kept++;
  }
  const edgeTests = indexed ? { edgeTests: { polygon: polygonTests.tests, margin: marginTests.tests } } : {};
  return { records: raw.subarray(0, kept * len), counts: { tested: n, inside, flags: flags.slice(0, kept), outsideNode, ...edgeTests } };
}

/**
 * Decode only the kept records, with the filter's counts on the chunk. With
 * validity fields declared, {@link DecodedChunk.validityNotFlag} covers every
 * record of the node, kept or not, so whether a field is a flag never depends
 * on the selection. The kept records carry their own missing-sample mask,
 * without the fields that are not flags anywhere in the node.
 */
export function decodeRecordsInArea(raw: Uint8Array, meta: ChunkDecodeMetadata, area: AreaRecordFilter): DecodedChunk {
  // Read before the filter, which packs the kept records over the others.
  const notFlag = validityNotFlagOf(raw, meta);
  const { records, counts } = filterRecordsInArea(raw, meta, area);
  const chunk: DecodedChunk = { ...decodeRecords(records, { ...meta, pointCount: counts.flags.length }), area: counts };
  // The kept records alone may show only 0 and 1 in a field that is not a flag.
  withdrawValidityBits(chunk, notFlag);
  if (notFlag !== 0) chunk.validityNotFlag = notFlag;
  return chunk;
}
