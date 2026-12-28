/**
 * lossPreflight.ts: the losses that can be named before a conversion runs.
 *
 * Two sources, neither of which reads a point:
 *
 *   - the first bytes of a LAS or LAZ file. The point format and record length
 *     say which fields the records hold, so a field the target has no place
 *     for is certain and its count is the header's point count;
 *   - the facts the Export panel holds about the loaded scan.
 *
 * A loss that depends on the values (a class above 31, a sixth return, a
 * rounded coordinate) is named as pending wherever the points can hold it. The
 * converter withholds a file for a loss its list does not name, so a list has
 * an entry for every loss `convertCloud.ts` can report.
 *
 * A file of another format says nothing before it is read, and its list says
 * that.
 *
 * Pure: no DOM; the caller reads the bytes.
 */

import { lasSpectral, type SourceSpectral } from '../io/sourceSpectral';
import { parseLasHeaderFields, pointFormatHasRgb } from '../io/lasHeader';
import type { Truncation } from '../io/truncation';
import { isExtendedPdrf, minimumRecordLength } from '../lasSemantics';
import type { CloudMetadata } from '../model/PointCloud';
import { acquisitionForTarget, type AcquisitionField } from './acquisitionFields';
import { asciiDroppedColumns, type AsciiColumns } from './conversionEvents';
import {
  channelGapDetails, columnDetails, detailOfField, lossDetail, notIncludedDetails, notReadDetails, omittedClassesRemedy, sourceColumnDetails, spectralDetails, unwrittenDescriptions,
  type LossDetail,
} from './lossDetails';
import { SOURCE_NOT_READ, type LossBaseline } from './lossPolicy';
import { spectralLossFacts, storedChannelsHeld, type StoredColumns } from './spectralLoss';
import type { ConvertFormat, CrsMode } from './types';

/** The bytes a header check reads: the LAS 1.4 public header block. */
export const HEADER_CHECK_BYTES = 375;

/** The parts of a request a list depends on before the file is read. */
export interface PreflightTarget {
  readonly format: ConvertFormat;
  readonly crsMode: CrsMode;
  /** Whether the source and target codes of a reprojection differ; absent while one of them is not known. */
  readonly movesPoints?: boolean;
  /** A source code typed for a reprojection stands in the place of the scan's own. */
  readonly replacesCrs?: boolean;
}

/** A list of losses with the points it is about; null when the count is not known. */
export interface LossList extends LossBaseline {
  readonly points: number | null;
}

const pending = (fieldCode: string, kind: LossDetail['kind'], extra: Partial<LossDetail> = {}): LossDetail =>
  lossDetail(null, { fieldCode, kind, certainty: 'pending', ...extra });

const isAscii = (format: ConvertFormat): format is 'xyz' | 'asc' => format === 'xyz' || format === 'asc';

/** `details` with the entries of `more` that name a field and change not listed yet. */
function withOpen(details: readonly LossDetail[], more: readonly LossDetail[]): LossDetail[] {
  const listed = new Set(details.map((d) => `${d.fieldCode}|${d.kind}`));
  return [...details, ...more.filter((d) => !listed.has(`${d.fieldCode}|${d.kind}`))];
}

/** What the coordinate system choice adds. `hasCrs`: the source may state one. */
function crsDetails(target: PreflightTarget, points: number | null, hasCrs: boolean): LossDetail[] {
  const out: LossDetail[] = [];
  if (target.replacesCrs === true) out.push(lossDetail(null, { fieldCode: 'crs.replaced', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: 'keep-crs' }));
  if (target.crsMode === 'assign') out.push(pending('crs.replaced', 'reinterpreted', { countBasis: 'file', remedy: 'keep-crs' }));
  if (target.crsMode === 'reproject' && target.movesPoints !== false) {
    const settled = target.movesPoints === true;
    out.push(lossDetail(null, {
      fieldCode: 'coordinates.reprojected', kind: 'translated', level: 'info', count: settled ? points : null, certainty: settled ? 'known' : 'pending', remedy: 'keep-crs',
    }));
  }
  // The record itself: a height unit, a vertical CRS or a WKT the output cannot state.
  if (hasCrs || target.crsMode !== 'keep') out.push(pending('crs', 'reinterpreted', { countBasis: 'file', remedy: target.crsMode === 'keep' ? 'keep-source' : 'keep-crs' }));
  return out;
}

/** What the points to be written can hold, where only their values say whether something is lost. */
interface Possible {
  /** Return numbers. */
  readonly returns: boolean;
  /** Return numbers above 15, which no LAS record holds. */
  readonly highReturns: boolean;
  /** Class codes above 31. */
  readonly highClasses: boolean;
  /** Class numbers the target reads with another meaning. */
  readonly classMeaning: boolean;
  /** Legacy classes 8 and 12 beside points that have their flag. */
  readonly classFlags: boolean;
  /** A record of class descriptions. */
  readonly classDescriptions: boolean;
  readonly overlapFlag: boolean;
  readonly scanAngle: boolean;
  /** Scan angles that are not whole degrees. */
  readonly fractionalAngle: boolean;
  /** Scan angles that are not multiples of 0.006 degrees: only whole degrees, or any value. */
  readonly unsteppedAngle: false | 'whole' | 'any';
  /** Scan angles beyond 180 degrees. */
  readonly wideAngle: boolean;
  readonly scannerChannel: boolean;
  /** A GPS time whose type the source does not state. */
  readonly untypedTime: boolean;
  /** Return numbers the source declares generated. */
  readonly syntheticReturns: boolean;
  /** Colour, intensity and time samples marked missing, and marks not confirmed. */
  readonly missingMarks: boolean;
  /** Measured intensity the 16-bit field does not hold. */
  readonly measuredIntensity: boolean;
  /** RGB with more than 8 bits of detail. */
  readonly deepRgb: boolean;
}

/** The pending entries of a write of such points to `format`. */
function openValues(format: ConvertFormat, can: Possible): LossDetail[] {
  const out: LossDetail[] = [];
  const add = (when: boolean, fieldCode: string, kind: LossDetail['kind'], extra: Partial<LossDetail> = {}): void => {
    if (when) out.push(pending(fieldCode, kind, extra));
  };
  const ask = { requiresApproval: true } as const;
  const las = !isAscii(format);
  const las12 = format === 'las';
  const las14 = format === 'las14';
  add(format === 'xyz' && can.deepRgb, 'spectral.rgb.depth-reduced', 'quantised', ask);
  add(las && can.returns, 'returns.zero.raised', 'clipped', { remedy: 'keep-source' });
  add(las12 && can.highClasses, 'classification.codes.wrapped', 'clipped', ask);
  add(las12 && can.overlapFlag, 'classification.overlap-flag.omitted', 'dropped', ask);
  add(las12 && can.returns, 'returns.number.clamped', 'clipped', ask);
  add(las12 && can.scanAngle, 'acquisition.scan-angle.clipped', 'clipped', ask);
  add(las12 && can.fractionalAngle, 'acquisition.scan-angle.rounded', 'quantised');
  add(las14 && can.highReturns, 'returns.number.clamped-15', 'clipped', { remedy: 'keep-source' });
  add(las14 && can.unsteppedAngle !== false, 'acquisition.scan-angle.stepped', 'quantised', can.unsteppedAngle === 'whole' ? { level: 'info', reversible: true } : { level: 'info', remedy: 'keep-source' });
  add(las14 && can.wideAngle, 'acquisition.scan-angle.clipped-180', 'clipped', { remedy: 'keep-source' });
  add(las12 && can.scannerChannel, 'acquisition.scanner-channel.omitted', 'dropped', ask);
  add(las && can.classMeaning, 'classification.meaning', 'reinterpreted', { requiresApproval: las12, remedy: las12 ? 'use-las14' : 'keep-source' });
  add(las14 && can.classFlags, 'classification.translated', 'translated', { remedy: 'keep-source' });
  add(can.classDescriptions, 'classification.description', 'dropped', { countBasis: 'records', remedy: las14 ? 'keep-source' : 'use-las14' });
  add(las && can.untypedTime, 'acquisition.gps-time.type-assumed', 'reinterpreted', { countBasis: 'file', remedy: 'keep-source' });
  add(las12 && can.syntheticReturns, 'returns.synthetic-declaration.omitted', 'dropped', { countBasis: 'file' });
  add(las12 && can.measuredIntensity, 'intensity.measured.reduced', 'quantised', ask);
  if (can.missingMarks) {
    add(las12, 'spectral.rgb.omitted', 'dropped', ask);
    add(las12, 'intensity.missing-marker', 'reinterpreted', ask);
    add(las12, 'acquisition.gps-time.missing-marker', 'reinterpreted', ask);
    add(las12, 'acquisition.gps-time.unknown-marker', 'reinterpreted', ask);
    add(las14 || format === 'xyz', 'spectral.rgb.missing-overwritten', 'dropped', { remedy: 'keep-source' });
    add(format !== 'xyz', 'intensity.missing.overwritten', 'dropped', { remedy: 'keep-source' });
    add(true, 'extra-bytes.validity-unconfirmed', 'reinterpreted', { remedy: 'use-full-resolution' });
  }
  out.push(pending('coordinates.rounded', 'quantised', { remedy: 'keep-source' }));
  return out;
}

/** The one entry of a file whose fields cannot be named before it is read. */
export function unreadLosses(target: PreflightTarget): LossList {
  return { points: null, basis: 'header', details: [pending(SOURCE_NOT_READ, 'dropped', { remedy: 'keep-source' }), ...crsDetails(target, null, false)] };
}

/** The records a LAS file is too short for; open for a compressed one and where the size is not known. */
function missingRecords(head: ArrayBuffer, header: ReturnType<typeof parseLasHeaderFields>, sizeBytes: number | undefined): LossDetail[] {
  const compressed = (new Uint8Array(head)[104] & 0xc0) !== 0;
  if (compressed || sizeBytes === undefined) return [pending('points.not-included', 'dropped', { remedy: 'keep-source' })];
  const read = Math.max(0, Math.floor((sizeBytes - header.offsetToPointData) / header.pointDataRecordLength));
  return read < header.pointCount ? notIncludedDetails(null, { read, declared: header.pointCount }) : [];
}

/**
 * The losses the header of a LAS or LAZ file names for `target`; the unread
 * list for any other file and for a header that cannot be read (the conversion
 * itself then gives the reason). `sizeBytes` is the size of the whole file.
 */
export function headerLosses(head: ArrayBuffer | null, target: PreflightTarget, sizeBytes?: number): LossList {
  let header;
  try {
    header = head ? parseLasHeaderFields(head) : null;
  } catch {
    header = null;
  }
  if (!head || header?.pointFormat === undefined) return unreadLosses(target);
  const pdrf = header.pointFormat;
  const points = header.pointCount;
  const { format } = target;
  const g = { count: points };
  const extended = isExtendedPdrf(pdrf);
  const rgb = pointFormatHasRgb(pdrf);
  const time = pdrf !== 0 && pdrf !== 2;
  const extra = Math.max(0, (header.pointDataRecordLength ?? 0) - (minimumRecordLength(pdrf) ?? 0));
  const records = (header.vlrCount ?? 0) + (header.evlrCount ?? 0) > 0;
  // The records are read in full by a conversion, so LAS output holds the
  // stored RGB, NIR and extra bytes wherever its format has a place for them.
  const spectral = lasSpectral(pdrf, null, extra);
  const held = { rgb16: true, nir: true, extraBytes: true };
  const details = [...missingRecords(head, header, sizeBytes), ...spectralDetails(spectralLossFacts(spectral, held, format), g, format)];
  if (isAscii(format)) {
    const dropped = asciiDroppedColumns({
      classification: true, returnNumber: true, pointSourceId: true, userData: true, scanAngle: true, intensity: true,
      scanDirection: true, scannerChannel: extended, gpsTime: time, colors: rgb,
    }, format);
    details.push(...columnDetails(dropped, points), pending('classification.flags.omitted', 'dropped'));
    if (time) details.push(pending('acquisition.gps-time.omitted', 'dropped', { requiresApproval: true }));
  } else if (format === 'las' && header.syntheticReturnNumbers) {
    details.push(detailOfField('synthetic-returns-dropped', points, format));
  }
  // LAS 1.0 gives the class the whole byte, as the extended formats do.
  const open = openValues(format, {
    returns: true, highReturns: false, unsteppedAngle: extended ? false : 'whole', wideAngle: extended, highClasses: extended || header.versionMinor === 0, classMeaning: extended === (format === 'las'), classFlags: !extended, classDescriptions: records,
    overlapFlag: extended, scanAngle: true, fractionalAngle: extended, scannerChannel: extended,
    untypedTime: time && header.gpsTimeType === null, syntheticReturns: false,
    missingMarks: extra > 0, measuredIntensity: extra > 0, deepRgb: rgb,
  });
  return { points, basis: 'header', details: [...withOpen(details, open), ...crsDetails(target, points, records)] };
}

/** The columns of a loaded cloud, and what its metadata says of the source. */
export interface LoadedColumns extends Omit<AsciiColumns, 'count'>, StoredColumns {
  readonly normals?: unknown;
  readonly attributeInvalid?: unknown;
  readonly metadata?: Pick<CloudMetadata, 'pointFormat' | 'gpsTimeType' | 'classLookup' | 'syntheticReturnNumbers'>;
}

/** The facts about the loaded scan that the Export panel holds without building a point copy. */
export interface LoadedFacts {
  readonly pointCount: number;
  readonly hasRgb: boolean;
  readonly hasIntensity?: boolean;
  readonly hasClassification: boolean;
  /** The source states a coordinate system. */
  readonly hasCrs?: boolean;
  /** The loaded cloud; absent for a stream, whose columns differ by chunk. */
  readonly columns?: LoadedColumns;
  /** Loaded points with a class above 31; null when they were not counted. */
  readonly wrappedClasses?: number | null;
  readonly spectral?: SourceSpectral;
  readonly acquisitionNotHeld?: readonly AcquisitionField[];
  /** The source file declares more records than it holds. */
  readonly truncation?: Truncation | null;
}

/** How the export reads the points it writes. */
export interface LoadedRequest extends PreflightTarget {
  readonly includeClassification: boolean;
  /** The whole file, or the records behind the loaded points, are read again. */
  readonly rereads: boolean;
  /** Points that are not loaded are read and written: full resolution, or the clip box of a stream. */
  readonly otherPoints?: boolean;
  /** Full resolution, a clip or a stream decides how many points are written, so no count is settled before the export. */
  readonly countsOpen?: boolean;
  /** The loaded points are a sample of the source and are written as one. */
  readonly sample: { readonly held: number; readonly source: number | null } | null;
}

/** Every column an ASCII file can leave out. */
const ALL_COLUMNS: Omit<AsciiColumns, 'count'> = {
  classificationFlags: true, returnNumber: true, gpsTime: true, scanAngle: true, pointSourceId: true, userData: true,
  scannerChannel: true, scanDirection: true, intensity: true,
};

/**
 * The losses of a loaded scan that need no read. A field the export brings
 * back by reading the records again is not listed. With `countsOpen` the
 * fields stay listed without a count: the loaded points are not the ones that
 * will be written.
 */
export function loadedLosses(facts: LoadedFacts, request: LoadedRequest): LossList {
  const { format, rereads } = request;
  const n = facts.pointCount;
  const { columns, spectral } = facts;
  const absent = facts.acquisitionNotHeld ?? [];
  const classes = facts.hasClassification && request.includeClassification;
  // Values of points that were not loaded are not known, whatever the loaded ones hold.
  const beyond = columns === undefined || request.otherPoints === true;
  const held = storedChannelsHeld(columns, rereads, spectral);
  const notHeld = rereads ? [] : acquisitionForTarget(absent, format);
  // Which stored 16-bit values lose detail in XYZ is counted when the points are read.
  const lost = spectralLossFacts(spectral, held, format, notHeld)
    .map((f) => (f.code === 'spectral.rgb.depth-reduced' && held.rgb16 ? { ...f, count: null } : f));
  const details = [
    ...spectralDetails(lost, { count: n }, format),
    ...notReadDetails(notHeld, n),
    ...channelGapDetails(spectral?.channelGaps, n, columns?.normals != null, isAscii(format)),
  ];
  if (format === 'las14' && spectral?.intensity && held.sourceIntensity) {
    details.push(lossDetail(null, { fieldCode: 'intensity.measured.extra-bytes', kind: 'translated', level: 'info', count: n, reversible: true }));
  }
  if (isAscii(format)) {
    const c = columns ?? { gpsTime: spectral?.pointTime, intensity: facts.hasIntensity };
    // Named one by one: a cloud's class flags are a getter, which a spread leaves out.
    const dropped = asciiDroppedColumns({
      classification: classes, classificationFlags: c.classificationFlags, returnNumber: c.returnNumber, returnCount: c.returnCount,
      gpsTime: c.gpsTime, scanAngle: c.scanAngle, pointSourceId: c.pointSourceId, userData: c.userData, scannerChannel: c.scannerChannel,
      scanDirection: c.scanDirection, edgeOfFlightLine: c.edgeOfFlightLine, intensity: c.intensity, colors: facts.hasRgb,
    }, format);
    details.push(...columnDetails(dropped, n), ...sourceColumnDetails(absent, dropped, n));
    if (!columns) {
      const known = new Set(details.map((d) => d.fieldCode));
      details.push(...asciiDroppedColumns(ALL_COLUMNS, format).filter((x) => !known.has(x.code)).map((x) => pending(x.code, 'dropped', { level: 'info' })));
    }
  }
  if (facts.hasClassification && !request.includeClassification) {
    details.push(lossDetail(null, { fieldCode: 'classification.codes.omitted', kind: 'dropped', level: 'info', count: n, remedy: omittedClassesRemedy(isAscii(format)) }));
  }
  details.push(...notIncludedDetails(request.sample, facts.truncation ?? null));
  if (columns?.normals) details.push(lossDetail(null, { fieldCode: 'normals.omitted', kind: 'dropped', count: n, remedy: 'keep-source' }));
  const wrapped = beyond ? null : facts.wrappedClasses ?? null;
  if (format === 'las' && classes && wrapped) details.push(detailOfField('class-wrap', wrapped, format));
  const meta = columns?.metadata;
  if (isAscii(format) || !classes) {
    const remedy = classes ? 'use-las14' : omittedClassesRemedy(isAscii(format));
    details.push(...unwrittenDescriptions(meta?.classLookup, facts.hasClassification ? remedy : 'keep-source'));
  }
  if (format === 'las' && meta?.syntheticReturnNumbers) details.push(detailOfField('synthetic-returns-dropped', n, format));

  const has = (key: Exclude<keyof LoadedColumns, 'metadata'>): boolean => !columns || columns[key] != null;
  // The acquisition fields a second read of the source brings.
  const field = (key: AcquisitionField): boolean => has(key) || (rereads && absent.includes(key)) || (key === 'scannerChannel' && absent.includes(key));
  const legacySource = columns ? meta?.pointFormat !== undefined && !isExtendedPdrf(meta.pointFormat) : true;
  // Only the records of a LAS file limit a value to what LAS 1.4 holds.
  const pdrf = columns ? meta?.pointFormat : undefined;
  const marked = (spectral?.colourMissing ?? 0) + (spectral?.intensityMissing ?? 0) > 0;
  const unsteppedAngle = (): 'any' | 'whole' | false => {
    if (!field('scanAngle')) return false;
    if (pdrf === undefined) return 'any';
    return isExtendedPdrf(pdrf) ? false : 'whole';
  };
  const open = openValues(format, {
    returns: has('returnNumber') || has('returnCount'), highReturns: pdrf === undefined && (has('returnNumber') || has('returnCount')),
    unsteppedAngle: unsteppedAngle(),
    wideAngle: field('scanAngle') && !(pdrf !== undefined && !isExtendedPdrf(pdrf)), highClasses: classes && wrapped === null,
    classMeaning: classes && (format === 'las' || legacySource), classFlags: classes && legacySource,
    classDescriptions: columns ? (meta?.classLookup?.length ?? 0) > 0 : true,
    overlapFlag: has('classificationFlags'), scanAngle: field('scanAngle'), fractionalAngle: field('scanAngle'), scannerChannel: field('scannerChannel'),
    untypedTime: has('gpsTime') && meta?.gpsTimeType === undefined, syntheticReturns: !columns,
    missingMarks: marked || beyond || (spectral?.validityUnconfirmed?.length ?? 0) > 0,
    measuredIntensity: beyond && has('intensity'), deepRgb: beyond && facts.hasRgb,
  });
  if (beyond && facts.hasRgb) open.push(pending('alpha.omitted', 'dropped', { requiresApproval: true, remedy: 'keep-source' }));
  if (!columns) {
    open.push(pending('normals.omitted', 'dropped', { remedy: 'keep-source' }));
    if (!rereads) open.push(pending('streamed-channel.omitted', 'dropped', { remedy: 'use-full-resolution' }));
  }
  const all = [...withOpen(details, open), ...crsDetails(request, n, facts.hasCrs === true)];
  const settled = request.countsOpen === true
    ? all.map((d) => (d.countBasis === 'points' && d.count !== null ? { ...d, count: null } : d))
    : all;
  return { points: request.countsOpen === true ? null : n, basis: 'loaded', details: settled };
}
