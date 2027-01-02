/**
 * lasRecordWalk.ts: walk every point record of a local LAS or LAZ file as raw
 * record bytes, in file order.
 *
 * The display decoders keep only render-local Float32 positions. An export
 * that must reproduce source coordinates exactly reads the record integers
 * itself, so this walker hands on the raw records with the index of the first
 * one in the file. A LAZ file is read through its chunk table (a COPC file is
 * a LAZ file and walks the same way, in its stored chunk order). The result
 * does not depend on the part size.
 *
 * Runs on the calling thread; the caller yields between parts.
 */
import { boundLasRecords, lasRecordsToRead, recordsPastCount, type RecordsPastCount } from './lasRecordsPastCount';
import { parseLasHeader, assertReadableLaszipVlr, type LasHeader } from './lasHeader';
import { attachEvlrCrs, getLazPerf, readLasHead } from './loadLas';
import { findLaszipVlr, lazRecordsPastCount, readLazChunkTable } from './heavy/lazChunkTable';
import { CHUNK_DECODE_FORMATS } from './heavy/decodeLazChunked';
import { decompressChunk } from './copc/copcChunkDecompress';
import { LocalFileRangeSource } from './range/LocalFileRangeSource';
import { LoadError } from './loadErrors';
import { withMercatorScale } from '../geo/mercatorScale';

export const LAS_WALK_PART_BYTES = 8 * 1024 * 1024;

export interface LasRecordPart {
  /** View over `count` consecutive records of `recordLength` bytes. */
  readonly view: DataView;
  readonly count: number;
  readonly recordLength: number;
  /** Index in the file of the first record in the part. */
  readonly firstIndex: number;
}

export interface LasWalkOptions {
  readonly signal?: AbortSignal;
  /** Records per part for an uncompressed file; LAZ parts follow the chunk table. */
  readonly partBytes?: number;
  readonly onProgress?: (done: number, total: number) => void;
}

export interface LasWalkResult {
  readonly header: LasHeader;
  readonly compressed: boolean;
  /** Records the header declares. */
  readonly declared: number;
  /** Records read. Equal to `declared` when the file was read in full. */
  readonly read: number;
  /** Set when the file holds more records than its header declares; none is read then. */
  readonly past?: RecordsPastCount;
}

/** Open the header of a local LAS or LAZ file, with its CRS records attached. */
export async function readLasFileHeader(file: File): Promise<{ header: LasHeader; compressed: boolean }> {
  const head = await readLasHead(file, file.name);
  const header = parseLasHeader(head);
  await attachEvlrCrs(header, head, async (offset, length) => file.slice(offset, offset + length).arrayBuffer(), file.size);
  // No point is read here, so a Mercator grid is checked at the northings the header states.
  if (header.crs) header.crs = withMercatorScale(header.crs, header.min[1], header.max[1]);
  const compressed = findLaszipVlr(head) !== null;
  if (compressed) assertReadableLaszipVlr(head, file.name);
  return { header, compressed };
}

/**
 * Walk every record of `file`. Throws a LoadError for a LAZ file whose chunk
 * table this reader cannot use. A truncated uncompressed file is walked as far
 * as it goes and reported through `read`. A file that holds more records than
 * its header declares is not walked and is reported through `past`.
 */
export async function walkLasRecords(
  file: File,
  sink: (part: LasRecordPart) => void | Promise<void>,
  opts: LasWalkOptions = {},
): Promise<LasWalkResult> {
  const { header, compressed } = await readLasFileHeader(file);
  const len = header.pointDataRecordLength;
  const declared = header.pointCount;
  let read = 0;

  if (!compressed) {
    const range = async (offset: number, length: number): Promise<ArrayBuffer> => file.slice(offset, offset + length).arrayBuffer();
    await boundLasRecords(header, file.size, range);
    const past = await recordsPastCount(header, file.size, range);
    if (past) return { header, compressed, declared, read, past };
    const total = lasRecordsToRead(header, file.size);
    const per = Math.max(1, Math.floor((opts.partBytes ?? LAS_WALK_PART_BYTES) / len));
    for (let first = 0; first < total; first += per) {
      opts.signal?.throwIfAborted();
      const n = Math.min(per, total - first);
      const from = header.offsetToPointData + first * len;
      const buf = await file.slice(from, from + n * len).arrayBuffer();
      if (buf.byteLength < n * len) break;
      await sink({ view: new DataView(buf), count: n, recordLength: len, firstIndex: first });
      read = first + n;
      opts.onProgress?.(read, declared);
    }
    return { header, compressed, declared, read };
  }

  const source = new LocalFileRangeSource(file);
  const past = await lazRecordsPastCount(header, await readLasHead(file, file.name), source, opts.signal);
  if (past) return { header, compressed, declared, read, past };
  const table = await readLazChunkTable(source, opts.signal, header.offsetToPointData, true);
  if (!table.supported || !CHUNK_DECODE_FORMATS.has(header.pointFormat)) {
    throw new LoadError('unsupported-format', `${file.name} has no chunk table or point format this reader can use, so it cannot be read record by record.`);
  }
  if (table.chunks.reduce((a, c) => a + c.pointCount, 0) !== declared) {
    throw new LoadError('malformed-file', `The chunk table of ${file.name} does not add up to the point count in its header.`);
  }
  const lazPerf = await getLazPerf();
  for (const c of table.chunks) {
    opts.signal?.throwIfAborted();
    const chunk = await source.readRange(c.byteOffset, c.byteLength, opts.signal);
    const records = decompressChunk(lazPerf, chunk, {
      compressedBytes: c.byteLength,
      pointDataRecordFormat: header.pointFormat,
      pointRecordLength: len,
      pointCount: c.pointCount,
      scale: header.scale,
      offset: header.offset,
      renderOrigin: [0, 0, 0],
    });
    if (records.byteLength < c.pointCount * len) {
      throw new LoadError('malformed-file', `A chunk of ${file.name} decoded to fewer records than its table declares.`);
    }
    await sink({ view: new DataView(records.buffer, records.byteOffset, c.pointCount * len), count: c.pointCount, recordLength: len, firstIndex: c.firstPointIndex });
    read += c.pointCount;
    opts.onProgress?.(read, declared);
  }
  return { header, compressed, declared, read };
}
