/**
 * StreamingPointCloud.ts
 *
 * The viewer-facing streaming cloud — the streaming analogue of the static
 * `PointCloud`. It owns the {@link CopcSource} and the {@link StreamingOctree},
 * picks the shared render origin, and exposes the metadata and live counts the
 * Inspector, the streaming panel, and the diagnostics overlay read.
 *
 * Pure of three.js; async only through the COPC range reads.
 */

import type { RangeSource } from '../../io/range/RangeSource';
import { CopcSource } from '../../io/copc/CopcSource';
import { localFileUnreadable, noReadablePoints, indexOverLimits } from '../../io/noReadablePoints';
import { catalogueCrsFor } from '../../io/catalog/catalogueCrs';
import { withMercatorScale } from '../../geo/mercatorScale';
import { HIERARCHY_PAGE_READS, MAX_HIERARCHY_NODES, MAX_HIERARCHY_PAGES, StreamingOctree } from './StreamingOctree';
import { nextStreamingScanId } from './streamingScanId';
import type {
  CopcMetadata,
  Box6,
  StreamingNodeRecord,
} from '../../io/copc/copcTypes';
import { nodeDecodeMeta, type ChunkDecodeMetadata } from '../../io/copc/copcChunkDecode';
import type { OlvClassOrigin } from '../../io/olvDeclaration';
import { recordValidityColumns } from '../../io/lasDecodeShared';
import { GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD, ValidityEvidence, type ValidityColumns } from '../../io/lasExtraBytes';
import type { DecodedChunk } from '../../io/copc/copcChunkDecode';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../../model/PointCloud';
import type { NodeCounts } from './StreamingNodeStore';
import type {
  HierarchyPageGaps,
  StreamingColorMode,
  StreamingSource,
  StreamingSourceKind,
} from './StreamingSource';
import { createTranslatedFrame, type SpatialFrame } from '../../geo/frame/spatialFrame';

/** The render origin — the floored octree-cube centre, shared by every node. */
function pickRenderOrigin(
  center: [number, number, number],
): [number, number, number] {
  return [Math.floor(center[0]), Math.floor(center[1]), Math.floor(center[2])];
}

/**
 * An opened, hierarchy-loaded COPC cloud, ready for the scheduler to stream.
 *
 * this class is the COPC implementation of the format-
 * agnostic {@link StreamingSource} interface. Adds a parallel
 * `EptStreamingSource` class; the scheduler / renderer / Viewer depend only
 * on the interface and don't need to change.
 */
export class StreamingPointCloud implements StreamingSource {
  /** Stable shell id for this streaming session; see {@link nextStreamingScanId}. */
  readonly id: string = nextStreamingScanId();
  /** Identifies this source as COPC-backed for the {@link StreamingSource} contract. */
  readonly kind: StreamingSourceKind = 'copc';
  readonly source: CopcSource;
  readonly octree: StreamingOctree;
  /** The render origin every node is recentred against (float64-stable). */
  readonly renderOrigin: [number, number, number];
  /**
   * The source-to-render conversion. A recentring with no rotation: this format
   * is LAS-derived and Z-up, so render up is the source's own +Z.
   */
  readonly frame: SpatialFrame;

  /** The display name — the file name. */
  readonly name: string;
  /** Aborted by {@link close}, so a hierarchy read in flight stops with it. */
  private readonly _lifetime = new AbortController();
  /** File-level RGB bit-depth: `false` once a decoded chunk proved 16-bit
   *  colour (see {@link noteDecodedRgbDepth}), otherwise undefined. */
  private _rgbEightBit: boolean | undefined;
  get rgbEightBit(): boolean | undefined { return this._rgbEightBit; }
  /** Where each record holds its validity Extra Bytes fields, or null when the file declares none. */
  private _validity: ValidityColumns | null;
  /** The validity fields the file declares, kept as declared. */
  private readonly _declaredValidity: ValidityColumns | null;
  /**
   * What the decoded nodes and box reads have shown about the validity
   * fields, for the life of this source. Exports mask only by fields it has
   * settled as flags; see {@link ValidityEvidence}.
   */
  readonly validityEvidence: ValidityEvidence;

  private constructor(
    source: CopcSource,
    octree: StreamingOctree,
    renderOrigin: [number, number, number],
    name: string,
  ) {
    this.source = source;
    this.octree = octree;
    this.renderOrigin = renderOrigin;
    this.frame = createTranslatedFrame(renderOrigin);
    this.name = name;
    const header = source.metadata.header;
    this._validity = recordValidityColumns(source.extraBytesRecord, header.pointDataRecordFormat, header.pointRecordLength);
    this._declaredValidity = this._validity;
    this.validityEvidence = new ValidityEvidence(header.pointCount);
  }

  /**
   * The validity fields not yet confirmed as flags across the whole file:
   * declared, no value that is not a flag seen, and not every record read.
   * An export writes their values as stored and says so.
   */
  unconfirmedValidityFields(): string[] {
    return this.validityEvidence.complete ? [] : this._flagFieldsNotRuledOut();
  }

  /**
   * The validity fields every record of the file has shown to be flags. A
   * LAS 1.4 export of the display sample, which holds no stored Extra Bytes,
   * writes these again from the missing-sample flags.
   */
  settledValidityFields(): string[] {
    return this.validityEvidence.complete ? this._flagFieldsNotRuledOut() : [];
  }

  /** The Extra Bytes record (LASF_Spec record 4) the file declares, or null. */
  get extraBytesRecord(): Uint8Array | null {
    return this.source.extraBytesRecord;
  }

  /** The header records that could not be read; see {@link CopcSource.recordsNotRead}. */
  get recordsNotRead(): CopcSource['recordsNotRead'] {
    return this.source.recordsNotRead;
  }

  /** The declared validity fields no record has shown not to be flags. */
  private _flagFieldsNotRuledOut(): string[] {
    const v = this._declaredValidity;
    if (!v) return [];
    const notFlag = this.validityEvidence.notFlag;
    const hasRgb = this.pointFormat === 7 || this.pointFormat === 8;
    const out: string[] = [];
    if (v.intensity !== null && (notFlag & ATTR_INTENSITY_INVALID) === 0) out.push(INTENSITY_VALID_FIELD);
    if (hasRgb && v.rgb !== null && (notFlag & ATTR_COLOUR_INVALID) === 0) out.push(RGB_VALID_FIELD);
    if (v.time !== undefined && (notFlag & ATTR_TIME_INVALID) === 0) out.push(GPS_TIME_VALID_FIELD);
    return out;
  }

  /**
   * Open a COPC cloud over a range source: read the metadata, load the whole
   * hierarchy index (not the point data), and pick the render origin.
   *
   * Refuses a file whose index leads to no node that can be read, so a caller
   * never replaces an open scan with it. A file with at least one readable node
   * opens, and its gaps are reported by the octree. The range source is closed
   * when the open fails. A phone reads fewer
   * hierarchy pages at once.
   */
  static async open(
    range: RangeSource,
    name: string,
    signal?: AbortSignal,
    phone = false,
  ): Promise<StreamingPointCloud> {
    try {
      return await StreamingPointCloud._open(range, name, signal, phone);
    } catch (err) {
      await range.close?.().catch(() => {});
      throw err;
    }
  }

  private static async _open(range: RangeSource, name: string, signal: AbortSignal | undefined, phone: boolean): Promise<StreamingPointCloud> {
    const source = await CopcSource.open(range, signal);
    // A curated tile published without a CRS record takes the frame its
    // product specification states, labelled as a catalogue assertion.
    if (!source.metadata.header.crs && range.kind() === 'http-range') {
      source.metadata.header.crs = catalogueCrsFor(range.id());
    }
    const { crs, min, max } = source.metadata.header;
    if (crs) source.metadata.header.crs = withMercatorScale(crs, min[1], max[1]);
    const octree = new StreamingOctree(source, MAX_HIERARCHY_NODES, HIERARCHY_PAGE_READS[phone ? 'phone' : 'desktop']);
    await octree.loadFullHierarchy(signal);
    signal?.throwIfAborted();
    if (!octree.hasReadableNode()) {
      if (octree.readFailure !== undefined) {
        throw range.kind() === 'local-file' ? localFileUnreadable(name, octree.readFailure) : octree.readFailure;
      }
      if (octree.indexGap()?.cause === 'limit') throw indexOverLimits(name, MAX_HIERARCHY_NODES, MAX_HIERARCHY_PAGES);
      const declared = source.metadata.header.pointCount;
      throw noReadablePoints(name, declared, declared === 0 && octree.errors.length === 0 && octree.nodes().length === 0);
    }
    const renderOrigin = pickRenderOrigin(source.metadata.info.center);
    return new StreamingPointCloud(source, octree, renderOrigin, name);
  }

  /** The parsed COPC metadata. */
  get metadata(): CopcMetadata {
    return this.source.metadata;
  }

  /** The point data record format the COPC header declares (6, 7 or 8). */
  get pointFormat(): number {
    return this.source.metadata.header.pointDataRecordFormat;
  }

  /** How the class codes arose, as the file declares it; see {@link CopcSource.classOrigin}. */
  get classOrigin(): OlvClassOrigin | null | undefined {
    return this.source.classOrigin;
  }

  /** Whether the file declares its intensity normalised; see {@link CopcSource.intensityNormalised}. */
  get intensityNormalised(): boolean {
    return this.source.intensityNormalised;
  }

  /** Content fingerprint of the bytes the open read; see {@link CopcSource.sourceDigest}. */
  get sourceDigest(): string | null {
    return this.source.sourceDigest;
  }

  /** Catalogue item this stream was opened from, set by the open when it was picked from one. */
  catalogItem: { readonly id: string; readonly bbox: readonly [number, number, number, number] } | null = null;

  /** Total points in the source file — not the displayed count. */
  get sourcePointCount(): number {
    return this.metadata.header.pointCount;
  }

  /** Points currently uploaded to the GPU. */
  get residentPointCount(): number {
    return this.octree.store.residentPointCount;
  }

  /** Live node counts by lifecycle state. */
  counts(): NodeCounts {
    return this.octree.store.counts();
  }

  /** {@link StreamingSource.hierarchyPageGaps} */
  hierarchyPageGaps(): HierarchyPageGaps {
    return this.octree.pageGaps();
  }

  /** {@link StreamingSource.retryHierarchyPages} */
  async retryHierarchyPages(): Promise<void> {
    // Only a close aborts it, and then nothing shows the outcome.
    await this.octree.retryMissingPages(this._lifetime.signal).catch(() => {});
  }

  /** The deepest octree level the hierarchy revealed. */
  maxDepth(): number {
    let depth = 0;
    for (const node of this.octree.nodes()) {
      if (node.record.key.depth > depth) depth = node.record.key.depth;
    }
    return depth;
  }

  /**
   * format-agnostic default colour mode. COPC clouds use RGB when
   * the point format carries it (PDRF 7 / 8), elevation otherwise.
   */
  defaultColorMode(): StreamingColorMode {
    return this.metadata.header.hasRgb ? 'rgb' : 'elevation';
  }

  /**
   * the colour modes a COPC cloud can drive. RGB only when
   * present; intensity / elevation / classification are always available
   * on COPC PDRF 6/7/8.
   */
  availableColorModes(): readonly StreamingColorMode[] {
    const out: StreamingColorMode[] = [];
    if (this.metadata.header.hasRgb) out.push('rgb');
    out.push('intensity', 'elevation', 'classification');
    return out;
  }

  /**
   * Whether the point records carry GPS time. Read off the LAS header flag
   * rather than asserted from the format: the header parser rejects any point
   * data record format outside 6/7/8, all of which carry the field, so the flag
   * and the format agree here — but the flag is the thing the file states, and
   * a reader that asserts what a format usually does is how the claim went
   * wrong for the other sources in the first place.
   */
  hasGpsTime(): boolean {
    return this.metadata.header.hasGpsTime;
  }

  /**
   * the CRS the COPC public-header parser pulled out of the
   * LASF_Projection VLRs (see `src/io/crs.ts`). Already cached on the
   * header; we re-expose it through the abstract `StreamingSource`
   * contract so the Viewer's export adapter doesn't need to peek at
   * COPC-specific metadata shapes.
   */
  crs(): import('../../io/crs').CrsInfo | null {
    return this.metadata.header.crs;
  }

  /**
   * The cloud's bounds in local (render) space — the octree cube shifted by
   * the render origin. The viewer uses this for framing.
   */
  localBounds(): Box6 {
    const { center, halfsize } = this.source.cube;
    const [rx, ry, rz] = this.renderOrigin;
    return [
      center[0] - halfsize - rx,
      center[1] - halfsize - ry,
      center[2] - halfsize - rz,
      center[0] + halfsize - rx,
      center[1] + halfsize - ry,
      center[2] + halfsize - rz,
    ];
  }

  /** The tight data AABB (LAS header min/max), origin-shifted into local space. */
  dataBounds(): Box6 {
    const { min, max } = this.metadata.header;
    const [rx, ry, rz] = this.renderOrigin;
    return [min[0] - rx, min[1] - ry, min[2] - rz, max[0] - rx, max[1] - ry, max[2] - rz];
  }

  /**
   * Read a node's compressed chunk from the COPC source. Implements
   * {@link StreamingSource.readNodeChunk}; the scheduler calls this through
   * the interface and never touches `CopcSource` directly.
   */
  readNodeChunk(
    record: StreamingNodeRecord,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer> {
    return this.source.readNodeChunk(record, signal);
  }

  /**
   * Build the decode metadata for one node. The scheduler hands this to the
   * decoder along with the compressed bytes. Implements
   * {@link StreamingSource.decodeMeta}; the COPC implementation pulls every
   * field from the parsed LAS header. An EPT implementation will produce
   * the same shape from its own metadata layout.
   */
  decodeMeta(record: StreamingNodeRecord): ChunkDecodeMetadata {
    return {
      ...nodeDecodeMeta(this.metadata.header, record, this.renderOrigin, this._validity),
      // File-level RGB bit-depth: 16-bit once any chunk proved it
      // (noteDecodedRgbDepth), else undefined so the chunk decides.
      rgbEightBit: this._rgbEightBit,
    };
  }

  /**
   * The validity fields a node is decoded with: the declared ones, less any a
   * decoded node showed not to hold flags. A read of the file decodes with the
   * same fields, so both mark the same samples as missing.
   */
  get decodeValidity(): ValidityColumns | null {
    return this._validity;
  }

  /**
   * Record the RGB bit-depth a decoded chunk showed. Only 16-bit is pinned: a
   * chunk with a channel above 255 proves the file stores 16-bit colour, and
   * every later chunk then narrows by the high byte. A chunk whose channels all
   * fit in 8 bits proves nothing (a dark 16-bit chunk looks the same), so it
   * leaves the decision open and each chunk decides from its own values. The
   * result no longer depends on which chunk happens to finish decoding first;
   * the scheduler re-decodes chunks narrowed as 8-bit before the proof arrived.
   */
  noteDecodedRgbDepth(eightBit: boolean | undefined): void {
    if (eightBit === false) this._rgbEightBit = false;
  }

  /**
   * Record what a decoded node showed about the validity fields. A field that
   * held a value that is not a flag is not one for this source from then on:
   * later nodes are decoded without it, so no node masks by it again.
   */
  noteDecodedValidity(record: StreamingNodeRecord, decoded: DecodedChunk): void {
    if (!this._validity) return;
    // A short decode is not a whole node.
    const whole = decoded.pointCount === record.pointCount ? record.pointCount : 0;
    this.validityEvidence.noteNode(record.id, whole, decoded.validityNotFlag ?? 0);
    const notFlag = this.validityEvidence.notFlag;
    if (notFlag === 0) return;
    const v = this._validity;
    const drop = (bit: number, at: number | null): number | null => ((notFlag & bit) !== 0 ? null : at);
    const intensity = drop(ATTR_INTENSITY_INVALID, v.intensity);
    const rgb = drop(ATTR_COLOUR_INVALID, v.rgb);
    const time = v.time === undefined ? null : drop(ATTR_TIME_INVALID, v.time);
    this._validity = intensity === null && rgb === null && time === null ? null : {
      intensity,
      rgb,
      ...(time !== null ? { time } : {}),
      ...(v.codes ? { codes: v.codes } : {}),
    };
  }

  /** {@link StreamingSource.validityNotFlagBits}, from every node read so far, an export's included. */
  get validityNotFlagBits(): number {
    return this.validityEvidence.notFlag;
  }

  /**
   * {@link StreamingSource.close} — release the underlying COPC range reader
   * (file handle or HTTP range source) when the cloud is detached.
   */
  async close(): Promise<void> {
    this._lifetime.abort();
    await this.source.close();
  }
}
