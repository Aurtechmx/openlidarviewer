/**
 * Types for the three las-laz-js modules `lazWrite.ts` imports by path
 * (resolved by scripts/lib/lasLazJsAlias.mjs). Only what the writer calls.
 */

declare module 'las-laz-js/src/laz/LazVlr.js' {
  /** The LASzip VLR as las-laz-js describes it (the parseLazVlr shape). */
  export interface LazVlr {
    readonly compressor: number;
    readonly chunkSize: number;
    readonly items: readonly { readonly type: number; readonly size: number; readonly version: number }[];
  }
  export const LASZIP_USER_ID: string;
  export const LASZIP_RECORD_ID: number;
  /** The LASzip VLR for a point format and record length, and its payload bytes. */
  export function lazVlrFor(pointFormat: number, recordLength: number, chunkSize: number): { vlr: LazVlr; bytes: Uint8Array };
}

declare module 'las-laz-js/src/laz/compressChunk.js' {
  import type { LazVlr } from 'las-laz-js/src/laz/LazVlr.js';
  /** compress(records, start, count): the chunk of `count` records from byte `start`, as a LAZ file stores it. */
  export function createChunkCompressor(
    vlr: LazVlr,
    recordLength: number,
  ): (records: Uint8Array, start: number, count: number) => Uint8Array;
}

declare module 'las-laz-js/src/laz/chunkTable.js' {
  /** The chunk table: u32 version 0, u32 chunk count, then the coded byte counts. */
  export function encodeChunkTable(
    chunks: readonly { readonly pointCount: number; readonly byteCount: number }[],
    withPointCounts: boolean,
  ): Uint8Array;
}
