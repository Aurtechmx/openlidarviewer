/**
 * streamCropExport.ts: the full-resolution export of a streamed COPC scan,
 * cropped to the clip box.
 *
 * A streamed scan holds only the nodes the view needs, so its ordinary export
 * writes that display sample. With a keep-inside clip box on, this reads every
 * record inside the box (its plan rectangle and its height range) from the COPC
 * file through `io/copc/copcAreaReader`, with every attribute the records hold,
 * and builds the cloud the Export panel converts with the same writers and
 * guards as any other export. The read is refused, with a sentence, when no
 * clip box is on, when the box keeps the outside, when it keeps no points of
 * the file, when it keeps more than {@link streamCropCeiling} points, and when
 * part of the file could not be read.
 *
 * Loaded on the first stream crop.
 */

import type { ChunkDecoder, DecodedChunk } from '../io/copc/copcChunkDecode';
import { AreaRefusedError, readCopcBox, type AreaReadProgress, type AreaSource, type BoxReadResult } from '../io/copc/copcAreaReader';
import type { ClipBox } from '../render/clip/clipBox';
import { clipScopeText } from '../render/clip/clipScope';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud, type CloudMetadata } from '../model/PointCloud';
import { GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD, ValidityEvidence, flaggedMeasured, maskFromExtraBytes, validityColumns, validityValues } from '../io/lasExtraBytes';
import { recordValidityColumns } from '../io/lasDecodeShared';
import { inheritSource } from '../model/sourceCredit';
import { markStreamedCloud } from '../io/streamedClouds';
import { holdsPointTime, lasSpectral, type SourceSpectral } from '../io/sourceSpectral';
import { renderLocalPositions } from '../model/pointFrames';
import type { RgbDepth } from '../io/lasDecodeShared';
import type { CrsInfo } from '../io/crs';
import type { ClassLookupEntry } from '../io/lasClassLookup';
import { classMarkOf, type OlvClassOrigin } from '../io/olvDeclaration';
import { MAX_WHOLE_FILE_BYTES } from '../io/loadPlan';
import type { StreamingNodeRecord } from '../io/copc/copcTypes';
import type { IndexGap } from '../render/streaming/StreamingOctree';
import { minimumRecordLength } from '../lasSemantics';
import { pointBasisLine } from '../export/exportSummary';
import { indexGapRemedy, problemWords } from './indexGapReason';
import { EMPTY_CLIP_EXPORT_REFUSAL } from './pointExportRequest';
import type { SelectionCountsCloud } from '../io/olvSelection';
import { cloudFileOf, rememberCloudFile } from '../io/sourceFiles';
import { clipKeepsPoint } from '../render/clip/clipBox';
import { LasCropTooLargeError, readLasFileCrop } from '../io/lasFileCrop';
import { LoadError } from '../io/loadErrors';

/** Refusal with no clip box on. */
export const STREAM_CROP_NEEDS_CLIP =
  'A full-resolution export of a streamed scan reads only the points inside a clip box. Turn on a clip box around the part you need and export again.';
/** Refusal for a box that keeps the outside. */
export const STREAM_CROP_NEEDS_INSIDE =
  'A full-resolution export of a streamed scan reads only the points inside the clip box. Set the clip box to Keep inside and export again.';
/** Refusal for a stream that is not COPC, or with another scan open beside it. */
export const STREAM_CROP_COPC_ONLY =
  'Reading every point inside the clip box is available for a COPC scan open on its own.';

/** Refusal for a LAS or LAZ streamed from disk with another scan open, or whose file is no longer held. */
export const STREAM_FILE_ALONE =
  'Reading every point inside the clip box is available for a LAS or LAZ scan streamed from disk when it is open on its own and still held as a file. Close the other scans, or open the file again, and export again.';

/** Refusal for a LAS whose records end before the count its header declares. */
export const STREAM_FILE_SHORT = (read: number, declared: number): string =>
  `The file holds ${read.toLocaleString('en-US')} of the ${declared.toLocaleString('en-US')} points its header declares, so a streamed export cannot state its source truthfully. Nothing was written. Open the file in full to export it with the shortfall recorded.`;

/** Refusal for a LAS or LAZ crop past the ceiling. */
export const STREAM_FILE_TOO_MANY = (n: number): string =>
  `The export would keep more than ${n.toLocaleString('en-US')} points, more than one export can hold. Turn on a clip box around a smaller part and export again.`;

/** Whether `stream` is a LAS or LAZ file streamed from disk whose File is held, so it can be read again. */
export function streamedFileOf(stream: unknown): File | null {
  const s = stream as { kind?: string } | null | undefined;
  return s?.kind === 'tiles' ? cloudFileOf(s as object) ?? null : null;
}

/** One progress line of a LAS or LAZ re-read. */
export function streamFileProgressText(name: string, p: { readonly pass: 1 | 2; readonly done: number; readonly total: number; readonly kept: number }): string {
  const fmt = (n: number): string => n.toLocaleString('en-US');
  return p.pass === 1
    ? `Reading ${name}: ${fmt(p.done)} of ${fmt(p.total)} points checked, ${fmt(p.kept)} kept.`
    : `Reading ${name} again for the kept points: ${fmt(p.done)} of ${fmt(p.total)}.`;
}

/**
 * Read every point of a LAS or LAZ file streamed from disk that the clip keeps
 * (every point with no clip on), from the file in parts. Resolves to the cloud
 * or to the sentence that says why nothing is written.
 */
export async function readStreamFileCrop(
  viewer: CropViewer | null | undefined,
  clip: ClipBox | null,
  signal: AbortSignal,
  onProgress: (text: string) => void,
): Promise<StreamCrop | { readonly refusal: string }> {
  const stream = viewer?.streamingCloud as (CropStream & object) | null | undefined;
  const file = streamedFileOf(stream);
  if (!stream || !file || (viewer?.clouds().length ?? 0) > 0) return { refusal: STREAM_FILE_ALONE };
  const on = clip?.enabled ? clip : null;
  let read;
  try {
    // The first pass reads the header, so the ceiling is set from the record length there.
    const probe = await readLasFileCrop({
      file, name: stream.name, origin: stream.renderOrigin,
      keep: on ? (x, y, z) => clipKeepsPoint(on, [x, y, z]) : () => true,
      maxKept: Number.MAX_SAFE_INTEGER, signal, maxKeptFor: (len) => streamCropCeiling(len),
      onProgress: (p) => onProgress(streamFileProgressText(stream.name, p)),
    });
    read = probe;
  } catch (err) {
    if (signal.aborted) throw err;
    if (err instanceof LasCropTooLargeError) return { refusal: STREAM_FILE_TOO_MANY(err.limit) };
    if (err instanceof LoadError) return { refusal: `${err.message} Nothing was written.` };
    throw err;
  }
  if (viewer?.streamingCloud !== stream) return { refusal: STREAM_CROP_SCAN_CHANGED };
  if (read.total < read.header.pointCount) return { refusal: STREAM_FILE_SHORT(read.total, read.header.pointCount) };
  if (read.kept === 0) return { refusal: EMPTY_CLIP_EXPORT_REFUSAL };
  // The crop reads the same File, so its digest is the source's.
  rememberCloudFile(read.cloud, file);
  const cloud = inheritSource(read.cloud, stream);
  return {
    cloud,
    scopeNote: on ? clipScopeText({ kept: read.kept, total: read.total }) : '',
    pointBasis: pointBasisLine(true, read.total, null),
    scopeBasis: { pointCount: read.kept, statedCounts: { sourcePoints: read.total, readPoints: read.total } },
  };
}

/** Refusal when another scan replaced the stream during the read. */
export const STREAM_CROP_SCAN_CHANGED = 'The scan changed while the clip box was read, so nothing was written. Export again.';

/**
 * The most points one stream crop keeps: as many uncompressed records of the
 * file as fit in the converter's whole-file cap ({@link MAX_WHOLE_FILE_BYTES},
 * 1 GiB), the most a full-resolution export of a loaded file reads.
 */
export function streamCropCeiling(pointRecordLength: number): number {
  return Math.floor(MAX_WHOLE_FILE_BYTES / Math.max(1, pointRecordLength));
}

/** The streamed COPC cloud a crop reads. */
export interface CropStream {
  readonly kind: string;
  readonly name: string;
  readonly renderOrigin: readonly [number, number, number];
  readonly sourcePointCount: number | null;
  readonly source: AreaSource & {
    /** Content fingerprint of the file. */
    readonly sourceDigest?: string | null;
    readonly extraBytesRecord?: Uint8Array | null;
    readonly classLookup?: readonly ClassLookupEntry[] | null;
    /** How the class codes arose, as the file declares it (`io/streamedClassOrigin.ts`). */
    readonly classOrigin: OlvClassOrigin | null | undefined;
    /** The file declares its intensity a display mapping. */
    readonly intensityNormalised?: boolean;
    /** The header records that could not be read. */
    readonly recordsNotRead?: SourceSpectral['recordsNotRead'];
  };
  readonly octree?: { indexGap(): IndexGap | null; nodes?(): readonly { readonly record: StreamingNodeRecord }[] };
  /** What the stream has shown so far about its validity fields; see {@link ValidityEvidence}. */
  readonly validityEvidence?: ValidityEvidence;
  crs(): CrsInfo | null;
}

/** What a crop needs of the viewer. */
export interface CropViewer {
  readonly streamingCloud: object | null;
  readonly streamingDecoder: ChunkDecoder | null;
  clouds(): readonly string[];
}

/** The cropped cloud and the lines that describe it. */
export interface StreamCrop {
  readonly cloud: PointCloud;
  /** "Clipped: k of n points", n being the file's points. */
  readonly scopeNote: string;
  /** "Point basis: full file (n points)". */
  readonly pointBasis: string;
  /** The counts the crop's selection history states: the file's declared points, the crop held, no count of records read. */
  readonly scopeBasis: SelectionCountsCloud;
}

/** The stream a crop reads, or why there is none. */
export function cropStreamOf(viewer: CropViewer | null | undefined): { readonly stream: CropStream; readonly decoder: ChunkDecoder } | { readonly refusal: string } {
  const stream = viewer?.streamingCloud as CropStream | null | undefined;
  const decoder = viewer?.streamingDecoder ?? null;
  if (!stream || stream.kind !== 'copc' || !decoder || (viewer?.clouds().length ?? 0) > 0) return { refusal: STREAM_CROP_COPC_ONLY };
  return { stream, decoder };
}

/** The refusal for a clip that cannot crop a stream, or null when it can. */
export function streamCropClipRefusal(clip: ClipBox | null): string | null {
  if (!clip?.enabled) return STREAM_CROP_NEEDS_CLIP;
  if (clip.mode !== 'keep-inside') return STREAM_CROP_NEEDS_INSIDE;
  return null;
}

/** One progress line. */
export function streamCropProgressText(name: string, p: AreaReadProgress): string {
  const fmt = (n: number): string => n.toLocaleString('en-US');
  if (p.phase === 'hierarchy') return `Finding the parts of ${name} inside the clip box: ${fmt(p.done)} hierarchy pages read.`;
  return `Reading ${name} inside the clip box: ${fmt(p.done)} of ${fmt(p.total ?? 0)} nodes, ${fmt(p.inside)} points kept.`;
}

const every = (chunks: readonly DecodedChunk[], pick: (c: DecodedChunk) => ArrayLike<number> | undefined, per: number): boolean =>
  chunks.every((c) => (pick(c)?.length ?? -1) >= c.pointCount * per);

/**
 * The kept records as one cloud, positions render-local with the stream's
 * origin. A channel is written only when every chunk holds it. The 8-bit
 * colours are narrowed with one decision for the whole crop, and the stored
 * 16-bit values are kept when the 8-bit ones cannot restore them, as a LAS
 * load does.
 */
export function cropCloudOf(read: BoxReadResult, stream: CropStream): PointCloud {
  const { chunks, kept } = read;
  const header = stream.source.metadata.header;
  type Arr = Uint8Array | Uint16Array | Float32Array | Float64Array;
  const join = <T extends Arr>(Ctor: new (n: number) => T, pick: (c: DecodedChunk) => T | undefined, per = 1): T | undefined => {
    if (chunks.length === 0 || !every(chunks, pick, per)) return undefined;
    const out = new Ctor(kept * per);
    let at = 0;
    for (const c of chunks) {
      out.set(pick(c)!.subarray(0, c.pointCount * per) as never, at);
      at += c.pointCount * per;
    }
    return out;
  };
  const extraWidth = Math.max(0, header.pointRecordLength - (minimumRecordLength(header.pointDataRecordFormat) ?? header.pointRecordLength));
  const rgb16 = join(Uint16Array, (c) => c.rgb16, 3);
  let colors: Uint8Array | undefined;
  let rgbDepth: RgbDepth | null = null;
  let keep16 = false;
  if (rgb16) {
    let max = 0;
    let exact = true;
    for (const v of rgb16) {
      if (v > max) max = v;
      if (v >> 8 !== (v & 0xff)) exact = false;
    }
    const eightBit = max <= 255;
    colors = Uint8Array.from(rgb16, (v) => (eightBit ? v : v >> 8));
    rgbDepth = exact ? 'exact' : eightBit ? 'low-byte' : 'full';
    keep16 = !exact;
  }
  const extraBytes = extraWidth > 0 ? join(Uint8Array, (c) => c.extraBytes, extraWidth) : undefined;
  const crs = stream.crs();
  const gpsTime = join(Float64Array, (c) => c.gpsTime);
  const record = stream.source.extraBytesRecord;
  const intensity = join(Uint16Array, (c) => c.intensity);
  // The validity fields are read from the kept records as a LAS load reads
  // them, so the mask stays with its own point and the writer does not set
  // every point measured. Whether a field is a flag is decided for the whole
  // source, not the box: every node read is added to the stream's evidence,
  // and a field masks the crop only once the whole file is known to hold
  // flags in it. An unsettled field masks nothing, so the writer keeps the
  // stored intensity, colour and time and the field's own bytes.
  const evidence = stream.validityEvidence ?? new ValidityEvidence(header.pointCount);
  for (const node of read.seen ?? []) evidence.noteNode(node.id, node.pointCount, node.validityNotFlag);
  const flags = evidence.settled(ATTR_INTENSITY_INVALID | ATTR_COLOUR_INVALID | ATTR_TIME_INVALID);
  const bit = (b: number, held: unknown): number | null => (held && (flags & b) !== 0 ? b : null);
  const attributeInvalid = extraBytes && record && flags !== 0
    ? maskFromExtraBytes(record, extraBytes, extraWidth, kept, {
      intensity: bit(ATTR_INTENSITY_INVALID, intensity),
      rgb: bit(ATTR_COLOUR_INVALID, colors),
      time: bit(ATTR_TIME_INVALID, gpsTime),
    })
    : undefined;
  // A declared field neither settled as a flag nor shown not to be one is named
  // in the file's provenance: its values are written as stored, not applied.
  const columns = recordValidityColumns(record, header.pointDataRecordFormat, header.pointRecordLength);
  const unsettled = ~evidence.notFlag & ~flags;
  const unconfirmed = columns ? [
    columns.intensity !== null && intensity && (unsettled & ATTR_INTENSITY_INVALID) !== 0 ? INTENSITY_VALID_FIELD : null,
    columns.rgb !== null && colors && (unsettled & ATTR_COLOUR_INVALID) !== 0 ? RGB_VALID_FIELD : null,
    columns.time !== undefined && gpsTime && (unsettled & ATTR_TIME_INVALID) !== 0 ? GPS_TIME_VALID_FIELD : null,
  ].filter((f): f is string => f !== null) : [];
  // A field the source showed not to be a flag is named too, so a reload of
  // the crop, whose kept points may hold only 0 and 1, does not mask by it.
  const notFlag = evidence.notFlag;
  const notFlagFields = columns ? [
    columns.intensity !== null && intensity && (notFlag & ATTR_INTENSITY_INVALID) !== 0 ? INTENSITY_VALID_FIELD : null,
    columns.rgb !== null && colors && (notFlag & ATTR_COLOUR_INVALID) !== 0 ? RGB_VALID_FIELD : null,
    columns.time !== undefined && gpsTime && (notFlag & ATTR_TIME_INVALID) !== 0 ? GPS_TIME_VALID_FIELD : null,
  ].filter((f): f is string => f !== null) : [];
  // A settled `gps_time_valid` flag field says which times are measured, a
  // stored 0 included, as a LAS load reads the same field: only a flag of 1
  // at a finite time counts, so a point flagged no-data holds no time.
  const timeFlagSettled = Boolean(gpsTime && columns && columns.time != null && (flags & ATTR_TIME_INVALID) !== 0);
  const timeColumn = timeFlagSettled && extraBytes ? validityColumns(record, extraWidth) : null;
  const timeFlags = timeColumn && timeColumn.time != null
    ? validityValues(extraBytes!, extraWidth, kept, timeColumn.time, timeColumn.codes?.time)
    : null;
  const pointTime = holdsPointTime(gpsTime, attributeInvalid, ATTR_TIME_INVALID) || flaggedMeasured(gpsTime, timeFlags);
  const channels = lasSpectral(header.pointDataRecordFormat, rgbDepth, extraBytes ? extraWidth : 0, pointTime, record);
  const recordsNotRead = stream.source.recordsNotRead ?? [];
  const spectral = unconfirmed.length > 0 || notFlagFields.length > 0 || recordsNotRead.length > 0
    ? { ...channels, ...(recordsNotRead.length > 0 ? { recordsNotRead } : {}), ...(unconfirmed.length > 0 ? { validityUnconfirmed: unconfirmed } : {}), ...(notFlagFields.length > 0 ? { validityNotFlag: notFlagFields } : {}) }
    : channels;
  // The header declarations and the stored grid travel with the crop as a LAS
  // load carries them, so a LAS export keeps the time convention, the
  // synthetic-return declaration and the source scale and offset.
  const classLookup = stream.source.classLookup;
  // How the codes arose, by the rules of a whole-file load of the file: a
  // declared origin marks them, null leaves them the producer's, and a
  // declaration that could not be read marks them of unknown origin.
  const classification = join(Uint8Array, (c) => c.classification);
  const declared = stream.source.classOrigin;
  const classOrigin: OlvClassOrigin | null = declared === undefined ? { state: 'source', originUnknown: true } : declared;
  const metadata: CloudMetadata = {
    ...(crs ? { crs } : {}),
    ...(spectral ? { spectral } : {}),
    ...(classLookup ? { classLookup } : {}),
    ...(stream.source.intensityNormalised ? { intensityNormalisation: { rescaled: true, scans: [] } } : {}),
    ...(header.gpsTimeType ? { gpsTimeType: header.gpsTimeType } : {}),
    ...(header.syntheticReturnNumbers ? { syntheticReturnNumbers: true as const } : {}),
    sourceQuantisation: {
      scale: [header.scale[0], header.scale[1], header.scale[2]],
      offset: [header.offset[0], header.offset[1], header.offset[2]],
    },
  };
  const cloud = new PointCloud({
    positions: join(Float32Array, (c) => renderLocalPositions(c), 3) ?? new Float32Array(0),
    intensity,
    classification,
    ...(classOrigin && classification ? { classMark: classMarkOf(classOrigin) } : {}),
    classificationFlags: join(Uint8Array, (c) => c.classificationFlags),
    returnNumber: join(Uint8Array, (c) => c.returnNumber),
    returnCount: join(Uint8Array, (c) => c.returnCount),
    scanAngle: join(Float32Array, (c) => c.scanAngle),
    userData: join(Uint8Array, (c) => c.userData),
    scannerChannel: join(Uint8Array, (c) => c.scannerChannel),
    scanDirection: join(Uint8Array, (c) => c.scanDirection),
    edgeOfFlightLine: join(Uint8Array, (c) => c.edgeOfFlightLine),
    gpsTime,
    pointSourceId: join(Uint16Array, (c) => c.pointSourceId),
    colors,
    ...(keep16 ? { rgb16 } : {}),
    nir: join(Uint16Array, (c) => c.nir),
    ...(extraBytes ? { extraBytes, ...(record ? { extraBytesRecord: record } : {}) } : {}),
    ...(attributeInvalid ? { attributeInvalid } : {}),
    origin: [stream.renderOrigin[0], stream.renderOrigin[1], stream.renderOrigin[2]],
    sourceFormat: 'laz',
    name: stream.name,
    declaredPointCount: kept,
    decodedPointCount: kept,
    metadata,
  });
  // No digest of a streamed source is taken; the export says so, as for the display sample.
  markStreamedCloud(cloud);
  return inheritSource(cloud, stream);
}

/** Why a file whose index is not whole is not read for a clip box. Where the missing points would lie is not known. */
export function indexGapText(outcome: string, { cause, error }: IndexGap): string {
  const why = problemWords(error);
  const unread = `Part of the list of nodes in this file could not be loaded, so points inside the clip box could be missing and ${outcome}: ${why}.`;
  switch (cause) {
    case 'loading':
      return `The list of nodes in this file is still loading, so ${outcome}.${indexGapRemedy(cause)}`;
    case 'unread':
    case 'replaced': // The error says that the file changed and to reload.
      return `${unread}${indexGapRemedy(cause)}`;
    case 'limit':
      return `The list of nodes in this file is over the size limit and was read only in part, so points inside the clip box could be missing and ${outcome}: ${why}.`;
    case 'fault':
      return `The list of nodes in this file is incomplete or contradicts itself, so points inside the clip box could be missing or counted twice and ${outcome}: ${why}.`;
  }
}

/** The limit and the refusals of a read whose points do not go to an exported file. */
export interface StreamCropUse {
  readonly maxKept: number;
  readonly overLimit: string;
  readonly empty: string;
  readonly changed: string;
  readonly unread: (problem: string) => string;
  readonly indexGap: (gap: IndexGap) => string;
}

/**
 * Read the crop for `clip` from the open stream. Resolves to the cloud, or to
 * the sentence that says why nothing is written. Throws only on cancellation
 * and on an unexpected failure.
 */
export async function readStreamCrop(
  viewer: CropViewer | null | undefined,
  clip: ClipBox | null,
  signal: AbortSignal,
  onProgress: (text: string) => void,
  use?: StreamCropUse,
): Promise<StreamCrop | { readonly refusal: string }> {
  const target = cropStreamOf(viewer);
  if ('refusal' in target) return target;
  const clipRefusal = streamCropClipRefusal(clip);
  if (clipRefusal) return { refusal: clipRefusal };
  const { stream, decoder } = target;
  const header = stream.source.metadata.header;
  let read: BoxReadResult;
  try {
    read = await readCopcBox({
      source: stream.source,
      decoder,
      box: clip!.box,
      renderOrigin: stream.renderOrigin,
      maxKept: use?.maxKept ?? streamCropCeiling(header.pointRecordLength),
      ...(use ? { overLimit: use.overLimit } : {}),
      signal,
      onProgress: (p) => onProgress(streamCropProgressText(stream.name, p)),
      validity: recordValidityColumns(stream.source.extraBytesRecord, header.pointDataRecordFormat, header.pointRecordLength),
    });
  } catch (err) {
    if (err instanceof AreaRefusedError && !signal.aborted) return { refusal: err.message };
    throw err;
  }
  if (viewer?.streamingCloud !== stream) return { refusal: use?.changed ?? STREAM_CROP_SCAN_CHANGED };
  // An index gap comes first: a read names it as well, also where it lies outside the box.
  const gap = stream.octree?.indexGap();
  if (gap) return { refusal: use?.indexGap(gap) ?? indexGapText('nothing was written', gap) };
  const problem = read.problems[0];
  if (problem !== undefined) {
    return { refusal: use?.unread(problem) ?? `Part of the file inside the clip box could not be read, so nothing was written: ${problemWords(problem)}.` };
  }
  if (read.kept === 0) return { refusal: use?.empty ?? EMPTY_CLIP_EXPORT_REFUSAL };
  const total = stream.sourcePointCount ?? header.pointCount;
  return {
    cloud: cropCloudOf(read, stream),
    scopeNote: clipScopeText({ kept: read.kept, total }),
    pointBasis: pointBasisLine(true, total, null),
    // A box read decodes whole octree nodes, so the records it read are not a count of the source.
    scopeBasis: { pointCount: read.kept, statedCounts: { sourcePoints: total, readPoints: null } },
  };
}
