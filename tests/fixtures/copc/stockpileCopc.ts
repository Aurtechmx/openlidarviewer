/**
 * stockpileCopc.ts: a small synthetic COPC stockpile with known records.
 *
 * A cone on flat ground, split over the root node, the four lower depth-1 nodes
 * and the depth-2 nodes beneath them, each depth-1 branch in its own hierarchy
 * page. Records sit on the polygon's corners, on its straight and slanted edges
 * and one step off them, and every node level holds some of them.
 *
 * laz-perf has no encoder, so a node's chunk is its raw PDRF 6 records and
 * `rawChunkDecoder` stands in for the decompression step only: the record
 * decode and the polygon test are the app's own. Real LAZ chunks are covered
 * against `terrain-access-utm.copc.laz`, and a browser test passes a LAZ
 * compressor to write this scene as a file it can open.
 */
import { buildSyntheticCopc, type SynthNode, type SynthPage } from './synthCopc';
import { ArrayBufferRangeSource } from '../../../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../../../src/io/copc/CopcSource';
import { decodeRecords, type ChunkDecodeMetadata, type ChunkDecoder } from '../../../src/io/copc/copcChunkDecode';
import { decodeRecordsInArea } from '../../../src/io/copc/copcAreaFilter';

export const STEP = 0.001;
export const OFFSET: [number, number, number] = [500_000, 4_649_000, 0];
export const CENTER: [number, number, number] = [500_864, 4_649_864, 64];
export const HALF = 64;
const REC = 30;

/** The drawn polygon, in millimetres from OFFSET. Slanted, axis-aligned and concave edges. */
export const POLYGON_MM: ReadonlyArray<readonly [number, number]> = [
  [840_000, 840_000], [884_000, 846_000], [890_000, 888_000], [862_000, 872_000], [840_000, 884_000],
];
export const POLYGON: ReadonlyArray<readonly [number, number]> =
  POLYGON_MM.map(([x, y]) => [x * STEP + OFFSET[0], y * STEP + OFFSET[1]]);

export interface Rec { readonly x: number; readonly y: number; readonly z: number; readonly cls: number; readonly withheld: boolean }

const height = (x: number, y: number): number => Math.max(0, 12_000 - 0.6 * Math.hypot(x - 862_000, y - 860_000)) + ((x * 7 + y * 13) % 40);

/** Every record of the scene, in generation order. */
export function stockpileRecords(): Rec[] {
  const out: Rec[] = [];
  const add = (x: number, y: number, cls = 1, withheld = false): void => {
    out.push({ x, y, z: 20_000 + Math.round(height(x, y)), cls, withheld });
  };
  for (let x = 830_000; x <= 898_000; x += 1_000) {
    for (let y = 830_000; y <= 898_000; y += 1_000) {
      const i = out.length;
      add(x, y, i % 97 === 0 ? 6 : i % 89 === 0 ? 7 : 1, i % 101 === 0);
    }
  }
  // On every corner, along every edge (the slanted ones snapped to the step), and one step to each side.
  for (let k = 0; k < POLYGON_MM.length; k++) {
    const [ax, ay] = POLYGON_MM[k];
    const [bx, by] = POLYGON_MM[(k + 1) % POLYGON_MM.length];
    for (let t = 0; t < 20; t++) {
      const x = Math.round(ax + ((bx - ax) * t) / 20);
      const y = Math.round(ay + ((by - ay) * t) / 20);
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) add(x + dx, y + dy);
    }
  }
  return out;
}

const nodeKeyOf = (r: Rec, depth: number): [number, number, number, number] => {
  const side = (HALF * 2) / 2 ** depth / STEP;
  const min = [(CENTER[0] - HALF - OFFSET[0]) / STEP, (CENTER[1] - HALF - OFFSET[1]) / STEP];
  return [depth, Math.floor((r.x - min[0]) / side), Math.floor((r.y - min[1]) / side), 0];
};

export interface StockpileFixture {
  readonly buffer: ArrayBuffer;
  readonly records: readonly Rec[];
  /** Records per node id, in stored order. */
  readonly nodes: ReadonlyMap<string, readonly Rec[]>;
  /** Where each node's chunk starts in the file. */
  readonly offsets: ReadonlyMap<string, number>;
}

/** A node's records as PDRF 6 bytes. */
function rawRecords(recs: readonly Rec[]): Uint8Array {
  const out = new Uint8Array(recs.length * REC);
  const view = new DataView(out.buffer);
  recs.forEach((r, i) => {
    const p = i * REC;
    view.setInt32(p, r.x, true);
    view.setInt32(p + 4, r.y, true);
    view.setInt32(p + 8, r.z, true);
    view.setUint8(p + 14, 0x11);
    view.setUint8(p + 15, r.withheld ? 0x04 : 0);
    view.setUint8(p + 16, r.cls);
  });
  return out;
}

/** What makes the file one a browser opens: real LAZ chunks and a coordinate system. */
export interface StockpileFile {
  readonly compress: (records: Uint8Array, start: number, count: number) => Uint8Array;
  readonly wkt: string;
}

/** `offset` moves the whole scene; the records and nodes stay the same. `records` puts another scene in the same frame. */
export async function buildStockpileCopc(offset: readonly [number, number, number] = OFFSET, file?: StockpileFile, records: readonly Rec[] = stockpileRecords()): Promise<StockpileFixture> {
  const nodes = new Map<string, Rec[]>();
  records.forEach((r, i) => {
    const key = nodeKeyOf(r, i % 7 === 0 ? 0 : i % 7 <= 2 ? 1 : 2);
    const id = key.join('-');
    (nodes.get(id) ?? nodes.set(id, []).get(id)!).push(r);
  });
  const chunks = new Map([...nodes].map(([id, recs]) => {
    const raw = rawRecords(recs);
    return [id, file ? file.compress(raw, 0, recs.length) : raw] as const;
  }));
  const entry = (id: string): SynthNode => ({
    key: id.split('-').map(Number) as SynthNode['key'],
    pointCount: nodes.get(id)!.length,
    byteSize: chunks.get(id)!.length,
  });
  const ids = [...nodes.keys()];
  const branches = [...new Set(ids.filter((id) => id.startsWith('1-')))];
  const pages: SynthPage[] = [
    { pageKey: [0, 0, 0, 0], nodes: [entry('0-0-0-0')], childPages: branches.map((_, i) => i + 1) },
    ...branches.map((b) => {
      const [, x, y] = b.split('-').map(Number);
      const kids = ids.filter((id) => {
        const [d, kx, ky] = id.split('-').map(Number);
        return d === 2 && kx >> 1 === x && ky >> 1 === y;
      });
      return { pageKey: b.split('-').map(Number) as SynthPage['pageKey'], nodes: [b, ...kids].map(entry) };
    }),
  ];
  const { buffer } = buildSyntheticCopc({
    scale: [STEP, STEP, STEP], offset: [...offset], halfsize: HALF, pages, ...(file ? { wkt: file.wkt, globalEncoding: 0x10 } : {}),
    center: [CENTER[0] - OFFSET[0] + offset[0], CENTER[1] - OFFSET[1] + offset[1], CENTER[2] - OFFSET[2] + offset[2]],
  });
  // Fill each placeholder chunk with its node's records.
  const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
  const all = [source.rootPage, ...await Promise.all(source.rootPage.childPages.map((ref) => source.loadChildPage(ref)))];
  const offsets = new Map<string, number>();
  for (const page of all) {
    for (const node of page.nodes) {
      offsets.set(node.id, node.byteOffset);
      new Uint8Array(buffer).set(chunks.get(node.id)!, node.byteOffset);
    }
  }
  return { buffer, records, nodes, offsets };
}

/** The COPC worker's decode with the LAZ step taken out (chunks are raw records here). */
export const rawChunkDecoder: ChunkDecoder = {
  decode(chunk: ArrayBuffer, meta: ChunkDecodeMetadata) {
    if (chunk.byteLength !== meta.compressedBytes) return Promise.reject(new Error('malformed COPC node chunk: truncated'));
    const raw = new Uint8Array(chunk.slice(0));
    return Promise.resolve(meta.area ? decodeRecordsInArea(raw, meta, meta.area) : decodeRecords(raw, meta));
  },
};

/**
 * The boundary rule stated independently, in exact integers: a record is
 * selected when it is within half a step of an edge, or inside by winding.
 */
export function cropSelects(x: number, y: number): boolean {
  const P = POLYGON_MM;
  let winding = 0;
  for (let k = 0; k < P.length; k++) {
    const [ax, ay] = P[k];
    const [bx, by] = P[(k + 1) % P.length];
    const ex = BigInt(bx - ax), ey = BigInt(by - ay), px = BigInt(x - ax), py = BigInt(y - ay);
    const dot = px * ex + py * ey;
    const len2 = ex * ex + ey * ey;
    const cross = ex * py - ey * px;
    let near: boolean;
    if (dot <= 0n) near = 4n * (px * px + py * py) <= 1n;
    else if (dot >= len2) near = 4n * ((px - ex) ** 2n + (py - ey) ** 2n) <= 1n;
    else near = 4n * cross * cross <= len2;
    if (near) return true;
    if (ay <= y && by > y && cross > 0n) winding++;
    if (ay > y && by <= y && cross < 0n) winding--;
  }
  return winding !== 0;
}

/** Whether a record is inside the polygon or within `margin` millimetres of an edge, by plain distance to each edge. */
export function cropReaches(x: number, y: number, margin: number): boolean {
  if (cropSelects(x, y)) return true;
  return POLYGON_MM.some(([ax, ay], k) => {
    const [bx, by] = POLYGON_MM[(k + 1) % POLYGON_MM.length];
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) <= margin;
  });
}

/** The fixture cropped whole, node by node in key order, with no use of the reader. */
export function cropWholeFile(f: StockpileFixture, margin = 0): { readonly selected: Rec[]; readonly used: Rec[]; readonly wide: Rec[] } {
  const ids = [...f.nodes.keys()].sort((a, b) => {
    const p = a.split('-').map(Number), q = b.split('-').map(Number);
    return p[0] - q[0] || p[1] - q[1] || p[2] - q[2] || p[3] - q[3];
  });
  const selected = ids.flatMap((id) => f.nodes.get(id)!.filter((r) => cropSelects(r.x, r.y)));
  const wide = ids.flatMap((id) => f.nodes.get(id)!.filter((r) => !r.withheld && cropReaches(r.x, r.y, margin)));
  return { selected, used: selected.filter((r) => !r.withheld), wide };
}

/** Records as the display decodes them: f64 scale and offset, less the origin, in f32. */
export function toPositions(records: readonly Rec[], origin: readonly [number, number, number]): Float32Array {
  const out = new Float32Array(records.length * 3);
  records.forEach((r, i) => {
    out[i * 3] = r.x * STEP + OFFSET[0] - origin[0];
    out[i * 3 + 1] = r.y * STEP + OFFSET[1] - origin[1];
    out[i * 3 + 2] = r.z * STEP + OFFSET[2] - origin[2];
  });
  return out;
}
