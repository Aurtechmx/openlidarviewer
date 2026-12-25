/**
 * multiNodeCopc.ts: the synthetic stockpile as a COPC file a browser opens. Its
 * nodes are LAZ chunks at depths 0 to 2, and every record is known.
 */
import { buildStockpileCopc, OFFSET, STEP, type Rec, type StockpileFixture } from '../fixtures/copc/stockpileCopc';
import { wktForEpsg } from '../../src/io/epsgWkt';

type Compressor = (records: Uint8Array, start: number, count: number) => Uint8Array;

/** The package exports no path to its compressor, so its files are named directly. */
const fromPackage = (path: string): Promise<Record<string, (...args: never[]) => unknown>> =>
  import(new URL(`../../node_modules/las-laz-js/src/laz/${path}`, import.meta.url).href);

export const MULTI_NODE_NAME = 'stockpile.copc.laz';

export async function multiNodeCopc(wkt = wktForEpsg(32613)!, records?: readonly Rec[]): Promise<StockpileFixture & { readonly file: { name: string; mimeType: string; buffer: Buffer } }> {
  const { lazVlrFor } = await fromPackage('LazVlr.js');
  const { createChunkCompressor } = await fromPackage('compressChunk.js');
  const { vlr } = (lazVlrFor as unknown as (format: number, length: number, chunk: number) => { vlr: unknown })(6, 30, 50_000);
  const compress = (createChunkCompressor as unknown as (vlr: unknown, length: number) => Compressor)(vlr, 30);
  const built = await buildStockpileCopc(OFFSET, { compress, wkt }, records);
  return { ...built, file: { name: MULTI_NODE_NAME, mimeType: 'application/octet-stream', buffer: Buffer.from(built.buffer) } };
}

/** Records with their plan position inside `[x, y, width]` in source coordinates, Withheld ones included. */
export function recordsInBox(records: readonly Rec[], [x0, y0, w]: readonly [number, number, number]): Rec[] {
  return records.filter((r) => {
    const x = r.x * STEP + OFFSET[0];
    const y = r.y * STEP + OFFSET[1];
    return x > x0 && x < x0 + w && y > y0 && y < y0 + w;
  });
}

/** Ground on a 0.2 m lattice over a square of 20 m from (850, 850) m past the offset, dense enough for reliable contours. */
export function denseGround(): Rec[] {
  const out: Rec[] = [];
  for (let i = 0; i <= 100; i++) for (let j = 0; j <= 100; j++) {
    out.push({ x: 850_000 + i * 200, y: 850_000 + j * 200, z: 20_000 + i * 30 + Math.round(600 * Math.sin(j / 16)), cls: 2, withheld: false });
  }
  return out;
}
