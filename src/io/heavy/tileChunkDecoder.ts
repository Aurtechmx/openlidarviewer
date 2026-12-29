/**
 * tileChunkDecoder.ts — the seam that lets the streaming scheduler render tiles.
 *
 * The streaming scheduler drives every format through one injected
 * {@link ChunkDecoder}: it reads a node's bytes and hands them, with metadata,
 * to `decode`, which returns a {@link DecodedChunk} the renderer uploads. COPC
 * and EPT decoders decompress LAZ; this one has nothing to decompress. An
 * out-of-core tile is already the decoded, source-local record the build wrote,
 * so decoding is a straight reinterpretation of the bytes into the parallel
 * arrays the scheduler expects — positions copied as-is (no scale/offset/origin
 * transform, unlike LAZ), attributes read by the fixed record layout.
 *
 * Because the decoder is a plain injectable, a `TileStreamingSource` reuses the
 * existing scheduler — residency, eviction, scoring, backpressure, GPU commit —
 * unchanged, and this whole path is exercised against the real scheduler in Node
 * with a fake node store, the same way the COPC/EPT paths are.
 */
import type { ChunkDecodeMetadata, ChunkDecoder, DecodedChunk } from '../copc/copcChunkDecode';
import { decodeTile, type TileSchema } from './tileRecord';

/** A {@link ChunkDecoder} over out-of-core tile records. */
export class TileChunkDecoder implements ChunkDecoder {
  private readonly schema: TileSchema;
  private readonly recordBytes: number;

  constructor(schema: TileSchema, recordBytes: number) {
    this.schema = schema;
    this.recordBytes = recordBytes;
  }

  decode(
    chunk: ArrayBuffer,
    meta: ChunkDecodeMetadata,
    signal?: AbortSignal,
  ): Promise<DecodedChunk> {
    // An abort or a decode fault rejects rather than throws.
    return new Promise((resolve) => {
      signal?.throwIfAborted();
      // `meta.pointCount` is the EXACT count the store hierarchy records for this
      // tile, so decodeTile enforces `byteLength === pointCount * recordBytes` and
      // throws TileTruncationError on a truncated or corrupt tile. That throw
      // propagates as a decode fault (the scheduler's normal failure path), never a
      // silently-sparse tile.
      const tile = decodeTile(new Uint8Array(chunk), this.schema, this.recordBytes, meta.pointCount);
      resolve({
        pointCount: tile.pointCount,
        positions: tile.positions,
        intensity: tile.intensity,
        classification: tile.classification,
        classificationFlags: tile.classificationFlags,
        returnNumber: tile.returnNumber,
        returnCount: tile.returnCount,
        gpsTime: tile.gpsTime ?? undefined,
        pointSourceId: tile.pointSourceId,
        rgb: tile.rgb ?? undefined,
        // Tile RGB was narrowed to 8-bit by finalizeRawColors at build time, so it
        // copies verbatim; undefined when the tile carries no colour.
        rgbEightBit: this.schema.hasRgb ? true : undefined,
        ...(tile.attributeInvalid ? { attributeInvalid: tile.attributeInvalid } : {}),
      });
    });
  }
}
