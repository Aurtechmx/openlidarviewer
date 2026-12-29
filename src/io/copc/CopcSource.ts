/**
 * CopcSource.ts
 *
 * The COPC streaming orchestrator. Given a {@link RangeSource}, it opens a COPC
 * file with **partial reads only** — a head slice for detection and metadata,
 * then the root hierarchy page — and exposes the operations the streaming
 * engine needs: descend to a child hierarchy page, and read a node's compressed
 * chunk. It never reads the whole file.
 *
 * Browser-safe and Node-safe: it holds only a `RangeSource` and pure parsers,
 * so it is unit-tested with an `ArrayBufferRangeSource` over a synthetic COPC.
 */

import type { RangeSource, RangeSourceKind } from '../range/RangeSource';
import { LoadError } from '../loadErrors';
import { detectCopc } from './copcDetect';
import { parseCopcMetadata } from './copcHeader';
import { MAX_DECLARATION_BLOCK_BYTES, readStreamedDeclaration, type StreamedDeclaration } from '../streamedClassOrigin';
import type { OlvClassOrigin } from '../olvDeclaration';
import { parseCrsFromVlrs, readLasCrsLocation, resolveLasCrs } from '../crs';
import { parseHierarchyPage, MAX_COPC_NODE_BYTES } from './copcHierarchy';
import type { HierarchyPage } from './copcHierarchy';
import { fingerprintParts } from '../sourceFingerprint';
import { readExtraBytesRecord } from '../lasExtraBytes';
import { readClassLookupRecord, type ClassLookupEntry } from '../lasClassLookup';
import { minimumRecordLength } from '../../lasSemantics';
import { minLazChunkBytes } from '../validateCount';
import type { UnreadRecord } from '../sourceSpectral';
import type {
  CopcMetadata,
  OctreeCube,
  StreamingNodeRecord,
  ChildPageRef,
} from './copcTypes';

/**
 * Bytes read from the file head for detection + metadata.
 *
 *   • Minimum needed: 589 bytes (LAS header 375 + COPC info VLR 54 + 160).
 *   • 16 KiB holds the whole VLR list of most files, CRS records included,
 *     so they open without a second request. The rest of a longer list is
 *     read by {@link readVlrBlock}.
 */
const HEAD_BYTES = 16384;

const VLR_HEADER_BYTES = 54;

/** The file's first bytes, and whether every VLR the header counts is in them. */
interface VlrBlock {
  readonly bytes: ArrayBuffer;
  readonly whole: boolean;
}

/** Whether every VLR the header counts ends inside `bytes` and before the point data. */
function holdsEveryVlr(bytes: ArrayBuffer): boolean {
  const view = new DataView(bytes);
  const end = Math.min(bytes.byteLength, view.getUint32(96, true));
  const count = view.getUint32(100, true);
  let at = view.getUint16(94, true);
  for (let i = 0; i < count; i++) {
    if (at + VLR_HEADER_BYTES > end) return false;
    at += VLR_HEADER_BYTES + view.getUint16(at + 20, true);
  }
  return at <= end;
}

/**
 * The VLR block. One that ends in the head takes no read; the rest of a longer
 * one is read up to {@link MAX_DECLARATION_BLOCK_BYTES}. Never rejects: a block
 * that cannot be read gives the head, not whole.
 */
async function readVlrBlock(range: RangeSource, head: ArrayBuffer, size: number, signal?: AbortSignal): Promise<VlrBlock> {
  if (holdsEveryVlr(head)) return { bytes: head, whole: true };
  const end = new DataView(head).getUint32(96, true);
  if (end <= head.byteLength || end > size || end > MAX_DECLARATION_BLOCK_BYTES) return { bytes: head, whole: false };
  try {
    const rest = await range.readRange(head.byteLength, end - head.byteLength, signal);
    if (rest.byteLength !== end - head.byteLength) return { bytes: head, whole: false };
    const bytes = new Uint8Array(end);
    bytes.set(new Uint8Array(head));
    bytes.set(new Uint8Array(rest), head.byteLength);
    return { bytes: bytes.buffer, whole: holdsEveryVlr(bytes.buffer) };
  } catch {
    return { bytes: head, whole: false };
  }
}

/** An opened COPC file, ready to stream. */
export class CopcSource {
  private readonly _range: RangeSource;
  private readonly _metadata: CopcMetadata;
  private readonly _cube: OctreeCube;
  private readonly _rootPage: HierarchyPage;
  /** Total file size, for refusing hierarchy ranges that point past EOF. */
  private readonly _size: number;
  /**
   * Content fingerprint of the head slice and root hierarchy page this open
   * read (`olvsrc1-copc:`), or null when it could not be hashed.
   */
  readonly sourceDigest: string | null;
  /**
   * The LASF_Spec record 4 (Extra Bytes) payload among the VLRs, or null when
   * none was found. A file export carries it.
   */
  readonly extraBytesRecord: Uint8Array | null;
  /** The LASF_Spec record 0 (Classification Lookup) entries among the VLRs, or null. */
  readonly classLookup: readonly ClassLookupEntry[] | null;
  /** How the class codes arose, as the file declares it (`io/streamedClassOrigin.ts`). */
  readonly classOrigin: OlvClassOrigin | null | undefined;
  /** The file declares its intensity a display mapping, not measured. */
  readonly intensityNormalised: boolean;
  /**
   * The header records that could not be read: those not found in a VLR block
   * that was not read whole, `crs` for every such block, since a record that
   * decides or completes the coordinate system may lie in the rest, and a
   * class description record that is not the standard length.
   */
  readonly recordsNotRead: readonly UnreadRecord[];

  private constructor(
    range: RangeSource,
    metadata: CopcMetadata,
    cube: OctreeCube,
    rootPage: HierarchyPage,
    size: number,
    sourceDigest: string | null,
    extraBytesRecord: Uint8Array | null = null,
    classLookup: readonly ClassLookupEntry[] | null = null,
    declared: StreamedDeclaration = { classOrigin: undefined, intensityNormalised: false },
    recordsNotRead: readonly UnreadRecord[] = [],
  ) {
    this._range = range;
    this._metadata = metadata;
    this._cube = cube;
    this._rootPage = rootPage;
    this._size = size;
    this.sourceDigest = sourceDigest;
    this.extraBytesRecord = extraBytesRecord;
    this.classLookup = classLookup;
    this.classOrigin = declared.classOrigin;
    this.intensityNormalised = declared.intensityNormalised;
    this.recordsNotRead = recordsNotRead;
  }

  /**
   * Open a COPC file over a range source: read the head slice, verify it is
   * COPC, parse the metadata, and load the root hierarchy page. Throws
   * `LoadError` for a non-COPC or malformed file.
   */
  static async open(range: RangeSource, signal?: AbortSignal): Promise<CopcSource> {
    const size = await range.size();
    const head = await range.readRange(0, Math.min(HEAD_BYTES, size), signal);

    const detection = detectCopc(head);
    if (!detection.isCopc) {
      throw new LoadError(
        'unsupported-format',
        `This file is not a COPC file (${detection.reason ?? 'unrecognised'}).`,
      );
    }

    const metadata = parseCopcMetadata(head);
    const cube: OctreeCube = {
      center: metadata.info.center,
      halfsize: metadata.info.halfsize,
    };

    // A range source clamps a read that runs past EOF to the bytes present, so
    // a truncated file would otherwise be parsed silently short and fail far
    // downstream. Refuse it here, where the failure can be named.
    if (metadata.info.rootHierOffset + metadata.info.rootHierSize > size) {
      throw new LoadError(
        'malformed-file',
        `COPC root hierarchy (offset ${metadata.info.rootHierOffset}, ` +
          `${metadata.info.rootHierSize} bytes) runs past the end of the file ` +
          `(${size} bytes): the file appears truncated.`,
      );
    }

    // Read beside the root page, so a long block adds no round trip.
    const vlrRead = readVlrBlock(range, head, size, signal);

    // A LAS 1.4 writer may put the CRS in an EVLR after the point data; read
    // those records by bounded range reads and let a VLR keep precedence. The
    // walk is skipped when a VLR WKT already decides the CRS, and when the one
    // EVLR is the COPC hierarchy itself. That is decided from the EVLR's own
    // header (user id "copc", record 1000), read beside the root page, since
    // an offset test alone takes a lone WKT EVLR for the hierarchy.
    const location = readLasCrsLocation(head);
    const evlrCount = location?.evlrCount ?? 0;
    const needsCrs = location != null && evlrCount > 0 && !metadata.header.crs?.wkt;
    const { rootHierOffset: rootAt, rootHierSize: rootLen } = metadata.info;
    const evlrAt = needsCrs && evlrCount === 1 ? location.evlrOffset : undefined;
    let rootBuffer: ArrayBuffer;
    let onlyHierarchy = false;
    if (evlrAt != null && rootAt - evlrAt >= 60 && rootAt - evlrAt <= 4096) {
      // The usual layout: the root page follows the EVLR header, so one read covers both.
      const span = await range.readRange(evlrAt, rootAt + rootLen - evlrAt, signal);
      onlyHierarchy = isCopcHierarchyEvlr(span);
      rootBuffer = span.slice(rootAt - evlrAt);
    } else {
      [rootBuffer, onlyHierarchy] = await Promise.all([
        range.readRange(rootAt, rootLen, signal),
        evlrAt != null ? range.readRange(evlrAt, 60, signal).then(isCopcHierarchyEvlr, () => false) : false,
      ]);
    }
    const { bytes: block, whole } = await vlrRead;
    signal?.throwIfAborted();
    if (location != null && block !== head) {
      metadata.header.crs = parseCrsFromVlrs(block, location.headerSize, location.vlrCount);
    }
    if (needsCrs && !onlyHierarchy && !metadata.header.crs?.wkt) {
      metadata.header.crs = await resolveLasCrs(
        block,
        location.headerSize,
        location.vlrCount,
        location,
        (offset, length) => range.readRange(offset, length, signal),
        size,
      );
    }
    const rootPage = parseHierarchyPage(rootBuffer, cube, metadata.info.spacing);
    // Fingerprint the bytes already read: the head (header, VLRs) and the root
    // hierarchy page, which lists every node's offset, size and point count.
    const sourceDigest = await fingerprintParts('copc', size, [new Uint8Array(head), new Uint8Array(rootBuffer)]);

    const headView = new DataView(head);
    const extraBytesRecord = readExtraBytesRecord(block, headView.getUint16(94, true), headView.getUint32(100, true));
    const classLookup = readClassLookupRecord(block, headView.getUint16(94, true), headView.getUint32(100, true));
    const declared = await readStreamedDeclaration((offset, length) => range.readRange(offset, length, signal), size, block);
    // Only a record with bytes past its format's own fields has Extra Bytes to name.
    const { pointDataRecordFormat, pointRecordLength } = metadata.header;
    const hasExtraBytes = pointRecordLength > (minimumRecordLength(pointDataRecordFormat) ?? pointRecordLength);
    const recordsNotRead: UnreadRecord[] = [
      ...(whole ? [] : ['crs' as const]),
      ...(!whole && extraBytesRecord === null && hasExtraBytes ? ['extra-bytes' as const] : []),
      ...(!whole && classLookup.entries === null && !classLookup.unreadable ? ['class-descriptions' as const] : []),
      ...(classLookup.unreadable ? ['class-record' as const] : []),
    ];
    return new CopcSource(range, metadata, cube, rootPage, size, sourceDigest, extraBytesRecord, classLookup.entries, declared, recordsNotRead);
  }

  /** The local file this was opened from, or null for a remote one. */
  get localFile(): File | null {
    return this._range.file ?? null;
  }

  /** {@link sourceDigest} taken again from the source as it is now. */
  async rereadDigest(signal?: AbortSignal): Promise<string | null> {
    const size = await this._range.size();
    const { rootHierOffset, rootHierSize } = this._metadata.info;
    const head = await this._range.readRange(0, Math.min(HEAD_BYTES, size), signal);
    const root = await this._range.readRange(rootHierOffset, rootHierSize, signal);
    return fingerprintParts('copc', size, [new Uint8Array(head), new Uint8Array(root)]);
  }

  /** The parsed COPC metadata — LAS header facts and the `info` VLR. */
  get metadata(): CopcMetadata {
    return this._metadata;
  }

  /** The octree cube, for node-bounds math. */
  get cube(): OctreeCube {
    return this._cube;
  }

  /** The parsed root hierarchy page. */
  get rootPage(): HierarchyPage {
    return this._rootPage;
  }

  /** A stable id for the opened source. */
  get id(): string {
    return this._range.id();
  }

  /** Which kind of range source backs this COPC file. */
  get sourceKind(): RangeSourceKind {
    return this._range.kind();
  }

  /** Load and parse a child hierarchy page referenced from a parent page. */
  async loadChildPage(ref: ChildPageRef, signal?: AbortSignal): Promise<HierarchyPage> {
    if (ref.pageOffset + ref.pageSize > this._size) {
      throw new LoadError(
        'malformed-file',
        `COPC child hierarchy page (offset ${ref.pageOffset}, ${ref.pageSize} bytes) ` +
          `points past the end of the file (${this._size} bytes): the file appears truncated.`,
      );
    }
    const buffer = await this._range.readRange(ref.pageOffset, ref.pageSize, signal);
    return parseHierarchyPage(buffer, this._cube, this._metadata.info.spacing);
  }

  /**
   * Whether a node's byte range can be read: a positive size within the limit,
   * inside the point data of the file, and no smaller than a chunk of the
   * file's format can be. It says nothing about whether the bytes decode.
   */
  canReadNode(node: StreamingNodeRecord): boolean {
    return this.nodeRangeFault(node) === null;
  }

  /**
   * Why a node's byte range cannot be read, or null. A hierarchy entry can be
   * well-formed in isolation yet point outside the point data: into the header
   * and its records, where the bytes are not a chunk, or past the end of the
   * file, where the range source would clamp the read and hand the decoder a
   * short (or empty) buffer. The offset and the size are safe integers, and
   * each comparison subtracts from the larger side, so none can overflow.
   */
  nodeRangeFault(node: StreamingNodeRecord): string | null {
    const { byteOffset, byteSize } = node;
    if (!Number.isSafeInteger(byteOffset) || !Number.isSafeInteger(byteSize) || byteOffset < 0 || byteSize <= 0) {
      return `COPC hierarchy entry for node ${node.id} has no valid byte range.`;
    }
    const { pointDataOffset, lazCompressed, pointDataRecordFormat, pointRecordLength } = this._metadata.header;
    if (pointDataOffset !== undefined && byteOffset < pointDataOffset) {
      return (
        `COPC hierarchy entry for node ${node.id} (offset ${byteOffset}, ` +
        `${byteSize} bytes) starts before the point data (offset ${pointDataOffset}): ` +
        `the bytes there are not point data.`
      );
    }
    // The header's compression bit is the proof that a chunk is LASzip's; without it no least size is known.
    const leastBytes = lazCompressed && node.pointCount > 0 ? minLazChunkBytes(pointDataRecordFormat, pointRecordLength) : 0;
    if (byteSize < leastBytes) {
      return (
        `COPC hierarchy entry for node ${node.id} declares ${node.pointCount} points in ${byteSize} bytes, ` +
        `and any chunk of this format has at least ${leastBytes}.`
      );
    }
    // A source that states no finite length is not checked against one.
    if (Number.isFinite(this._size) && byteOffset > this._size - byteSize) {
      return (
        `COPC hierarchy entry for node ${node.id} (offset ${byteOffset}, ` +
        `${byteSize} bytes) points past the end of the file (${this._size} bytes): ` +
        `the file appears truncated.`
      );
    }
    if (byteSize > MAX_COPC_NODE_BYTES) {
      return (
        `COPC hierarchy entry for node ${node.id} declares ${byteSize} bytes, ` +
        `above the ${MAX_COPC_NODE_BYTES}-byte limit.`
      );
    }
    return null;
  }

  /** Read a node's compressed LAZ chunk bytes in a single partial read. */
  async readNodeChunk(node: StreamingNodeRecord, signal?: AbortSignal): Promise<ArrayBuffer> {
    const fault = this.nodeRangeFault(node);
    if (fault !== null) throw new LoadError('malformed-file', fault);
    return this._range.readRange(node.byteOffset, node.byteSize, signal);
  }

  /** Release the underlying range source. */
  async close(): Promise<void> {
    await this._range.close?.();
  }
}

/** True when a 60-byte EVLR header names the COPC hierarchy (user id "copc", record 1000). */
function isCopcHierarchyEvlr(h: ArrayBuffer): boolean {
  if (h.byteLength < 20) return false;
  const v = new DataView(h);
  let id = '';
  for (let i = 2; i < 18 && v.getUint8(i) !== 0; i++) id += String.fromCharCode(v.getUint8(i));
  return id === 'copc' && v.getUint16(18, true) === 1000;
}
