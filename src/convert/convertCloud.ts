/**
 * convertCloud.ts — turn one decoded `PointCloud` into an output file.
 *
 * Orchestrates: lift to global coordinates → apply the CRS step (keep /
 * assign / reproject) → write the chosen format. Returns the produced file
 * (or null on failure) plus a structured report with a per-conversion log.
 *
 * Pure data — no DOM. The reprojection branch pulls in proj4 via
 * `reproject.ts`; everything else is dependency-free.
 */

import { creditLines, sourceCreditsOf } from '../model/sourceCredit';
import { exportDigestLines } from '../science/exportDigestRecord';
import { DISPLAY_SAMPLE_SUFFIX, pointBasisLine } from '../export/exportSummary';
import { truncationOf } from '../io/truncation';
import { exportSelection, inheritedSelectionLine, inheritedSelectionOf, inheritedSelectionText, subsetLine, xyzSelectionLine, type InheritedSelection } from '../io/olvSelection';
import { asciiFold, safeEntryName, singleLine } from '../export/safeText';
import { classEditLine, classesEdited, derivedClassLine, pointBasisOfCloud, softwareLine, sourceFileLine, unknownClassOriginLine } from '../export/exportProvenanceLines';
import type { PointCloud } from '../model/PointCloud';
import { olvDeclarationLine } from '../io/olvDeclaration';
import { countNoDataTime, noDataTimeAt, validityColumns } from '../io/lasExtraBytes';
import { holdsPointTime } from '../io/sourceSpectral';
import type { CrsInfo } from '../io/crs';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, countAttributeInvalid, holdsMeasuredIntensity, intensityNormalisationLine, writesDisplayIntensity } from '../model/PointCloud';
import { planAxisHandling, rotateYUpToZUp, yUpRotationEvent } from './axisHandling';
import { cloudToGlobal, type GlobalPoints } from './globalPoints';
import { acquisitionMissing, acquisitionNotHeld, acquisitionNotReadEvent } from './acquisitionFields';
import { streamedPartialChannels } from '../io/streamedClouds';
import { syntheticReturnsDroppedEvent, writesSyntheticReturns } from './returnMetadataEvents';
import { las14Availability } from './las14Availability';
import { describeLoss, inspectLegacyConversion } from '../lasSemantics';
import { legacyClassReinterpretationRefusal, planClassSemantics } from './classSemantics';
import { planClassLookup } from './classLookupPlan';
import {
  acquisitionEvents,
  acquisitionLossRefusal,
  assessLegacyAcquisition,
  combineRefusals,
  type LegacyRefusal,
  eventLogEntry,
  fitProvenance,
  isMaterialAcquisitionLoss,
  asciiDroppedColumns,
  asciiDroppedFieldsEvent,
  eventRecordLine,
  provenanceTrimmedMessage,
  type ConversionEvent,
} from './conversionEvents';
import {
  countLegacyReturnClamp,
  legacyReturnClampProvenance,
  legacyReturnClampRefusal,
  legacyReturnClampWarning,
  countLegacyClassWrap,
  legacyClassWrapRefusal,
  legacyClassWrapWarning,
} from './legacyClassGuard';

/**
 * The extended classification-flags bit that carries overlap (LAS 1.4 Table 8),
 * and the legacy record format the loss sentence is phrased against.
 */
const EXT_OVERLAP_FLAG_BIT = 0x8;
const LEGACY_PDRF_FOR_LOSS = 3;

/** Points among the first `count` whose extended flags carry overlap. */
function countOverlapFlag(flags: Uint8Array | null | undefined, count: number): number {
  if (!flags) return 0;
  let n = 0;
  for (let i = 0; i < count; i++) if ((flags[i] & EXT_OVERLAP_FLAG_BIT) !== 0) n++;
  return n;
}

/** Points whose return number or number of returns is 0. */
function countZeroReturns(g: { readonly count: number; readonly returnNumber?: Uint8Array; readonly returnCount?: Uint8Array }): number {
  const rn = g.returnNumber;
  const rc = g.returnCount;
  if (!rn && !rc) return 0;
  let n = 0;
  for (let i = 0; i < g.count; i++) if ((rn && rn[i] === 0) || (rc && rc[i] === 0)) n++;
  return n;
}

/** The refusal a LAS 1.2 write returns when the overlap flag would be dropped. */
function legacyOverlapDropRefusal(points: number): string {
  const label = `${points.toLocaleString('en-US')} point${points === 1 ? '' : 's'}`;
  return (
    `LAS 1.2 was not written. ${label} ${points === 1 ? 'carries' : 'carry'} the overlap flag, which LAS 1.2 has no place for. ` +
    `Choose LAS 1.4 to keep it, or tick "${LEGACY_OVERLAP_DROP_OPT_IN}" to write the base class without it.`
  );
}
import { recordsNotReadLines, spectralLossFacts, spectralLossRefusal, spectralLossSentence, validityUnconfirmedLine } from './spectralLoss';
import {
  classTranslationReversible, columnDetails, countOverwrittenColour, countOverwrittenIntensity, countRoundedCoordinates,
  channelGapDetails, lossDetail, lossLedger, notIncludedDetails, notReadDetails, omittedClassesRemedy, sourceColumnDetails, spectralDetails, unwrittenDescriptions, type LossDetail, type LossRemedy,
} from './lossDetails';
import { hasText, localUnitOf, ownName, statedXY, statesCrs, statesHorizontal, statesUnit, uncodedSystem, type SourceCrs } from './crsStatement';
import { assignReplaces, definitionOfCodes, heightsNotStated, nameBesideCode, statesDepthAxis, unitBesideCode, unitBesideName, verticalCodeReplaced, wktReplaced, type WrittenHeights } from './crsRecord';
import { lossBlockMessage, lossBlocks } from './lossPolicy';
import { GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, NORMALISED_INTENSITY_FIELD, RGB_VALID_FIELD, extraBytesNames, withIntensityExtraBytes, type RenamedField } from './intensityExtraBytes';

/** The most Extra Bytes a LAS 1.4 point record of format 8 (38 bytes) can carry. */
const MAX_EXTRA_BYTES_14 = 0xffff - 38;
import { countExtendedAngleChanges, countExtendedReturnClamp, isCompoundSourceWkt, deriveQuantisation, planLas14Crs, unitLabel, writeLas, writeLas14, writtenVertical } from './writeLas';
import { degreesByCode, outputCrsKind } from './outputCrsKind';
import { withoutBaseCode } from './baseCode';
import { baseCodeReason, inspectorUnitWarning, reprojectUnitProblem, sourceInEffect } from './sourceInEffect';
import { planQuantisation } from './lasQuantisation';
import { spatialContextFrom, verticalMetresPerUnit } from '../geo/SpatialContext';
import { knownVerticalCrs } from '../geo/height';
import { epsgUnitConflict, ownCodeUnitConflict } from './epsgUnitConflict';
import { lasOutputUnits, unitsHoldWithoutCode } from './lasOutputUnits';
import { assumedHeightScaleOf, planTextVertical, verifyLasVertical, verifyLasWktVertical } from './lasVerticalIdentity';
import { headerWithoutCode, writeXyzBytes, writeAscBytes } from './writeAscii';
import { canBeDegrees, cloudFitsDegrees, mayHoldDegrees } from '../io/possibleDegrees';
import { compoundWkt, isUsableWkt, wktForEpsg } from '../io/epsgWkt';
import { sourceStepLine } from '../io/sourceCoordinateStep';
import { reprojectGlobal, reprojectPlaceProblem } from './reproject';
import type { TransformProvenance } from './transformProvenance';
import {
  epsgLabel,
  epsgDatumFamily,
  isGeocentricEpsg,
  isGeographicEpsg,
  GEOCENTRIC_REPROJECT_REFUSAL,
  isGeoTiffEpsgCode,
  unresolvedReprojectProblem,
} from './epsg';
import {
  CONVERT_FORMATS,
  type ConvertOptions,
  type ConvertedFile,
  type ConvertReport,
  type LogEntry,
  LEGACY_ACQUISITION_LOSS_OPT_IN,
  LEGACY_CLASS_REINTERPRETATION_OPT_IN,
  LEGACY_CLASS_WRAP_OPT_IN,
  LEGACY_OVERLAP_DROP_OPT_IN,
  LEGACY_RETURN_CLAMP_OPT_IN,
} from './types';


const MIME: Record<string, string> = {
  las14: 'application/octet-stream',
  las: 'application/octet-stream',
  xyz: 'text/plain',
  asc: 'text/plain',
};

/** The name without its folder and extension. `.copc` goes too: no format written here is COPC. */
function baseName(name: string): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  const stem = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = stem.lastIndexOf('.');
  return (dot > 0 ? stem.slice(0, dot) : stem).replace(/\.copc$/i, '');
}

/** Z range of the points the writer emits. */
function zRange(g: { readonly count: number; readonly z: Float64Array }): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < g.count; i++) {
    const z = g.z[i];
    if (z < min) min = z;
    if (z > max) max = z;
  }
  return { min, max };
}

/** True when a reprojection crosses into or out of NAD27. */
function nad27DatumLeg(src: number, dst: number): boolean {
  const a = epsgDatumFamily(src);
  const b = epsgDatumFamily(dst);
  return a !== b && (a === 'NAD27' || b === 'NAD27');
}

/** Said when x and y have no stated system and fit longitude and latitude. A record that says nothing of x and y may still go beside the file. */
const possiblyDegrees = (crs: SourceCrs | null | undefined): string => statesCrs(crs)
  ? ': the source states no coordinate system or unit of x and y that can be read, and the values fit longitude and latitude.'
  : ': the source states no coordinate system or unit, and the values fit longitude and latitude. No CRS is written.';

/** Both user-facing download routes require a valid CRS record for LAS 1.4 extended point formats. */
export function convertCloudForDownload(cloud: PointCloud, opts: ConvertOptions): ReturnType<typeof convertCloud> {
  if (opts.format === 'las14' && (opts.crsMode ?? 'keep') === 'keep') {
    const given = opts.resolvedSourceCrs === undefined ? cloud.metadata?.crs : opts.resolvedSourceCrs;
    const crs = given && withoutBaseCode(given, () => cloudFitsDegrees(cloud));
    if (crs?.epsg == null) {
      const plan = las14Availability({ mode: 'keep', sourceEpsg: null, sourceWkt: crs?.wkt ?? null, targetEpsg: null });
      if (!plan.ok) {
        return { file: null, report: { source: cloud.name, ok: false, pointCount: 0, crsNote: '—', log: [{ level: 'error', message: plan.message }] } };
      }
    }
  }
  return convertCloud(cloud, opts);
}

/** Convert one cloud. Returns the file (or null) and a report. */
export function convertCloud(
  cloud: PointCloud,
  opts: ConvertOptions,
): { file: ConvertedFile | null; report: ConvertReport } {
  const log: LogEntry[] = [];
  // Everything the conversion changes or loses, once: the log, the panels and
  // the written file's text area all read this list.
  const events: ConversionEvent[] = [];
  const record = (...added: ConversionEvent[]): void => {
    for (const e of added) {
      events.push(e);
      log.push(eventLogEntry(e));
    }
  };
  const spec = CONVERT_FORMATS[opts.format];
  const fail = (msg: string, crsNote = '—'): { file: null; report: ConvertReport } => {
    log.push({ level: 'error', message: msg });
    return { file: null, report: { source: cloud.name, ok: false, pointCount: 0, crsNote, log } };
  };
  // The information-loss checks. With a strict or a check-only request, an
  // opt-in refusal waits for the gate, so the list holds every loss and not
  // only the first refused one. The refusal still stands when the gate passes.
  const policy = opts.lossPolicy ?? null;
  const collects = policy?.strict === true || policy?.assessOnly === true;
  const ledger = policy ? lossLedger() : null;
  const deferred: string[] = [];
  let recordTrimmed: { readonly eventsOmitted: number } | null = null;
  /**
   * The last step before output bytes are made: null when the file may be
   * written, else the report of a withheld, refused or only checked file.
   */
  const gate = (crsNote: string): { file: null; report: ConvertReport } | null => {
    if (!ledger || !policy) return null;
    const losses = ledger.list(events, opts.format);
    const blocks = lossBlocks(policy, losses, opts.digests?.sourceSha256);
    const problem = blocks.length > 0 ? lossBlockMessage(blocks) : deferred[0] ?? null;
    if (policy.assessOnly) {
      const checked = { source: cloud.name, ok: false, pointCount: 0, crsNote, log, losses, checked: true as const };
      return { file: null, report: { ...checked, ...(blocks.length > 0 ? { withheld: blocks } : {}) } };
    }
    if (problem === null) return null;
    const refused = fail(problem, crsNote);
    return { file: null, report: { ...refused.report, losses, ...(blocks.length > 0 ? { withheld: blocks } : {}) } };
  };

  /** The code the coordinates are read in, from the step of `run` that settles it. */
  let readIn: number | null | undefined;
  const withSourceCode = (made: { file: ConvertedFile | null; report: ConvertReport }): { file: ConvertedFile | null; report: ConvertReport } =>
    readIn === undefined ? made : { file: made.file, report: { ...made.report, sourceEpsg: readIn } };

  try {
    return withSourceCode(run());
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return withSourceCode(fail(`Conversion failed unexpectedly: ${detail}`));
  }

  function run(): { file: ConvertedFile | null; report: ConvertReport } {
  const mode = opts.crsMode ?? 'keep';
  // The resolved source CRS (CrsService) holds the choice of the user. When the
  // caller gives one, it is used in place of `cloud.metadata.crs`, which is what the
  // file declares, so a declared CRS that the user rejected reaches neither the
  // output tag nor a reprojection. `undefined` means that no resolver is in play,
  // and the metadata is read. Only Reproject uses the typed source code.
  const source = sourceInEffect(
    opts.resolvedSourceCrs !== undefined ? opts.resolvedSourceCrs : cloud.metadata?.crs,
    mode === 'reproject' ? opts.sourceEpsg : null, opts.sourceEpsgReplaces === true, () => cloudFitsDegrees(cloud),
  );
  const { epsg: sourceEpsg, crs: sourceCrs, baseCode } = source;
  readIn = sourceEpsg;
  // The columns of the file are named longitude and latitude.
  const lonLat = cloud.metadata?.horizontalUnit?.unit === 'degree';
  // A typed source code comes from the app; the heights keep the origin the scan gives them.
  // A code that names the base of a projection is not the code of the coordinates.
  const typedSource = mode === 'reproject' && sourceEpsg !== null && source.own?.epsg !== sourceEpsg;
  const digests: ConvertOptions['digests'] = !opts.digests ? opts.digests
    : typedSource ? { ...opts.digests, crsOrigin: { ...opts.digests.crsOrigin, source: 'user-override', name: epsgLabel(sourceEpsg), epsg: `EPSG:${sourceEpsg}`, unitConflict: undefined } }
      : baseCode !== null ? { ...opts.digests, crsOrigin: { ...opts.digests.crsOrigin, name: source.own?.name ?? 'unknown', epsg: 'unknown' } }
        : opts.digests;
  // ASC holds the measured values in place of the mapping, so it has nothing to qualify.
  const measured = holdsMeasuredIntensity(cloud.metadata, cloud.sourceIntensity);
  const intensityLine = cloud.intensity && !(measured && opts.format === 'asc') ? intensityNormalisationLine(cloud.metadata, measured) : null;
  const lines = [
    ...(digests ? exportDigestLines(digests) : []),
    ...pointBasisFor(cloud, opts),
    ...(opts.scopeNote ? [opts.scopeNote] : []),
    // XYZ output carries no intensity column, so it has nothing to qualify.
    ...(intensityLine && opts.format !== 'xyz' ? [intensityLine] : []),
    classEditLine(
      opts.classesEdited ?? classesEdited({ provenance: cloud.classificationProvenance, editEpoch: 0 }),
      opts.omitClassification === true,
      cloud.classMark.edited === true,
      cloud.classificationProvenance === 'source' && cloud.classMark.originUnknown === true,
    ),
    // A validity field a streamed source has not confirmed as flags is not applied, and says so.
    ...(cloud.metadata?.spectral?.validityUnconfirmed ?? []).map((f) =>
      validityUnconfirmedLine(f, opts.format === 'las14' && cloud.extraBytes !== undefined && cloud.extraBytesRecord !== undefined)),
    ...recordsNotReadLines(cloud.metadata?.spectral, (opts.format === 'las' || opts.format === 'las14') && opts.omitClassification !== true),
    // Derived codes say so, with the method, in every file that carries them.
    ...[derivedClassLine({ provenance: cloud.classificationProvenance, method: cloud.derivedMethod, filled: cloud.classMark.filled, frameReplaced: cloud.derivedClassificationFrameInvalid }, opts.omitClassification === true),
      unknownClassOriginLine(cloud.classificationProvenance === 'source' && cloud.classMark.originUnknown === true, opts.omitClassification === true)].filter((l): l is string => l !== null),
  ];
  // The source's own 32-bit step, in the source CRS: the LAS scale and the decimals written say nothing of it.
  const sourceStep = sourceStepLine(cloud.metadata?.sourceFloat32, sourceCrs, opts.axisHandling === 'y-up-to-z-up' ? 'y' : 'z');
  if (sourceStep) {
    lines.push(sourceStep.text);
    log.push({ level: sourceStep.coarse ? 'warn' : 'info', message: sourceStep.text });
  }
  const provenance = [...lines, ...creditLines(sourceCreditsOf(cloud)).map((c) => `Source credit: ${c}`)].map(singleLine);
  // ASCII has no header slot for the build or the source name, so both lead its comment lines.
  const asciiProvenanceBase = [softwareLine(), sourceFileLine(cloud.name), ...provenance];
  let g = cloudToGlobal(cloud);
  if (g.count === 0) {
    return fail('Nothing was exported: the scan has no points in the current scope, so no file was written.');
  }
  // The written coordinates are the source coordinates. A shape classifier
  // never authorises a transformation (a surveyed facade reads as Y-up to it),
  // and nor does the viewer's display orientation, so the only axis change is
  // the rotation of a local Y-up model the request asks for explicitly. Metadata
  // decides the refusals: a kept or assigned CRS, a Z-up-by-spec format, or a
  // glTF (Y-up by spec) under a CRS. See axisHandling.ts.
  const axes = planAxisHandling({
    format: cloud.sourceFormat,
    handling: opts.axisHandling ?? 'preserve',
    mode,
    sourceCrs,
    sourceEpsg,
    targetEpsg: opts.targetEpsg ?? null,
  });
  if (!axes.ok) return fail(axes.message);
  const rotatedToZUp = axes.rotate;
  if (rotatedToZUp) {
    rotateYUpToZUp(g);
    record(yUpRotationEvent(g.count));
  }
  let outEpsg: number | null = sourceEpsg;
  let crsNote: string;
  /** The vertical code LAS 1.4 writes for the source heights, in the unit they are declared in. */
  const verticalCodeIn14 = (): number | null => {
    const { vertical } = lasOutputUnits({ mode: 'keep', sourceCrs, reprojectApplied: false, outEpsg: sourceEpsg, geographic: isGeographicEpsg(sourceEpsg ?? 0) });
    return vertical.ok ? writtenVertical({ verticalEpsg: vertical.verticalEpsg, verticalUnitCode: vertical.unitCode }).code : null;
  };
  /** How to keep what the output does not state of the heights. */
  const verticalRemedy = (): LossRemedy => {
    const keeps = mode === 'keep';
    const wkt = sourceCrs?.wkt;
    const code = verticalCodeIn14();
    // Keep writes a compound source WKT as it is, in LAS 1.4 and in the .prj of
    // a text file; LAS 1.4 also adds the CRS of a vertical code to a horizontal one.
    const compound = isCompoundSourceWkt(wkt);
    const in14: WrittenHeights = { code, wkt: compound ? wkt : null };
    if (heightsNotStated(sourceCrs, in14).length > 0 || verticalCodeReplaced(sourceCrs, in14) !== null) return 'keep-source';
    if (compound && keeps) return 'use-las14';
    if (compound) return opts.format === 'las' ? 'keep-source' : 'keep-crs';
    return keeps && opts.format !== 'las14' && isUsableWkt(wkt) && compoundWkt(wkt, code) !== null ? 'use-las14' : 'keep-source';
  };
  /**
   * List and name in the log what the source says of its heights and the file
   * does not state. `other`: the heights read otherwise for a reason the log has
   * already; `assumed`: only because Assign or Reproject states a unit the
   * source leaves out.
   */
  const noteHeights = (written: WrittenHeights, o: { readonly other: boolean; readonly assumed: boolean }): void => {
    const missing = heightsNotStated(sourceCrs, written);
    if (missing.length > 0) log.push({ level: 'warn', message: `The source gives ${inWords(missing)}, which the file does not state.` });
    if (o.other || missing.length > 0) {
      ledger?.add(lossDetail(null, {
        fieldCode: 'crs.vertical.assumed', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: o.assumed && mode !== 'keep' ? 'keep-crs' : verticalRemedy(),
      }));
    }
    const code = verticalCodeReplaced(sourceCrs, written);
    if (code !== null) {
      log.push({ level: 'warn', message: `The source gives the vertical CRS EPSG:${sourceCrs?.verticalEpsg}; the file states EPSG:${code}, the code of the same datum in the unit of the heights.` });
      ledger?.add(lossDetail(null, { fieldCode: 'crs.vertical.code-replaced', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: verticalRemedy() }));
    }
  };
  /** The source WKT, or its name for a system without one, where `written`, the definition the file holds or names by code, says something else. */
  const noteDefinition = (written: string | null, verticalCode: number | null): void => {
    const wkt = sourceCrs?.wkt;
    if (crsReplaced || reprojectApplied) return;
    const name = sourceCrs && outEpsg != null && !hasText(wkt) ? nameBesideCode(sourceCrs, outEpsg, verticalCode) : null;
    if (name !== null) {
      log.push({ level: 'warn', message: `The source names its coordinate system "${name}"; the name is not written, and the file gives EPSG:${outEpsg}.` });
      ledger?.add(lossDetail(null, { fieldCode: 'crs.name.omitted', kind: 'dropped', count: 1, countBasis: 'file', remedy: 'keep-source' }));
    }
    if (!wktReplaced(wkt, written)) return;
    const kept = written === null ? `the file names EPSG:${outEpsg}` : `the CRS is written as the WKT for EPSG:${outEpsg}`;
    const keepRemedy = opts.format === 'las' && isUsableWkt(wkt) ? 'use-las14' : 'keep-source';
    log.push({ level: 'warn', message: opts.format === 'las'
      ? `The LAS 1.2 output holds no WKT: the source WKT is not written, and the file names EPSG:${outEpsg}.`
      : `The source WKT is not written; ${kept}.` });
    ledger?.add(lossDetail(null, {
      fieldCode: 'crs.wkt.replaced', kind: 'reinterpreted', count: 1, countBasis: 'file',
      remedy: mode === 'keep' ? keepRemedy : 'keep-crs',
    }));
  };
  // True only when a reproject ACTUALLY moved coordinates into the target CRS.
  // Output-CRS-dependent stamps below (the metre GeoKey) key off this, not off
  // the requested mode — a skipped reproject leaves the file in its SOURCE CRS.
  let reprojectApplied = false;
  /** An assigned code, or one typed as the source of a reprojection, stands in the place of a source record that says something else. */
  let crsReplaced = false;
  // The APPROXIMATE-datum caveat to EMBED in the deliverable (LAS VLR / ASCII
  // header comment), not just the UI report. Non-null only when a transform
  // that DID move coordinates crossed a grid-less/identity datum leg — so the
  // exact-transform path leaves it null and the output stays byte-clean.
  let datumNote: string | null = null;
  // Machine-readable provenance of the transform, threaded into the report so
  // the reproject path stops discarding it (present on every reproject outcome).
  let transformProvenance: TransformProvenance | null = null;

  if (mode === 'keep') {
    if (baseCode !== null) {
      log.push({ level: 'warn', message: `The source gives EPSG:${baseCode}, which is defined in degrees, and its coordinates are not degrees: the code is not written.` });
      ledger?.add(lossDetail(null, { fieldCode: 'crs.code.omitted', kind: 'dropped', count: 1, countBasis: 'file', remedy: 'keep-source' }));
    }
    crsNote = sourceEpsg != null ? `kept ${epsgLabel(sourceEpsg)}`
      : `${uncodedStatus(sourceCrs, opts.format, cloud.metadata?.spectral?.recordsNotRead?.includes('crs') === true)} (${rotatedToZUp ? 'axes rotated Y-up to Z-up' : 'coordinates unchanged'})`;
  } else if (mode === 'assign') {
    if (opts.targetEpsg == null) return fail('Assign mode needs a target EPSG.');
    outEpsg = opts.targetEpsg;
    crsNote = `assigned ${epsgLabel(outEpsg)} (coordinates unchanged)`;
    // The code's kind (geographic or projected) and units are resolved below;
    // a code whose kind cannot be determined refuses the export there.
    if (sourceEpsg != null && sourceEpsg !== outEpsg) {
      log.push({
        level: 'warn',
        message: `Overriding the file's CRS (${epsgLabel(sourceEpsg)}) without moving points: use Reproject to transform coordinates.`,
      });
    }
    crsReplaced = (baseCode !== null && baseCode !== outEpsg) || assignReplaces(sourceCrs, sourceEpsg, outEpsg);
    if (crsReplaced && sourceEpsg == null) {
      log.push({ level: 'warn', message: `${replacedBy(sourceCrs, baseCode === outEpsg ? null : baseCode)} ${epsgLabel(outEpsg)} without moving points.` });
    }
  } else {
    // reproject
    if (opts.targetEpsg == null) return fail('Reproject mode needs a target EPSG.');
    if (sourceEpsg == null) {
      return fail(`Reproject needs a known source CRS${baseCode === null ? '' : `: ${baseCodeReason(baseCode, source.own)}`}. Assign the source EPSG, or pick Assign instead.`);
    }
    // Pass the source CRS as a provenance hint so the result's
    // TransformProvenance carries the realization-preserving datum name and the
    // source coordinate epoch. Hints affect only the metadata, never the
    // reprojected coordinates.
    // proj4 has no NAD27 grids and applies a null shift (61.7 m off PROJ in
    // UTM zone 12), so a NAD27 datum leg is refused rather than written under
    // the target EPSG, where every later export would read it as exact.
    if (nad27DatumLeg(sourceEpsg, opts.targetEpsg)) {
      return fail(
        'Reproject refused: OLV has no NAD27 datum grids and would apply no NAD27 shift (tens of metres). '
        + 'Reproject with PROJ, GDAL or PDAL using the NADCON or NTv2 grids instead.',
      );
    }
    // A geocentric CRS needs a 3-D transform the reprojector does not perform.
    if (isGeocentricEpsg(sourceEpsg) || isGeocentricEpsg(opts.targetEpsg)) {
      return fail(GEOCENTRIC_REPROJECT_REFUSAL);
    }
    const refusal = unresolvedReprojectProblem(sourceEpsg, opts.targetEpsg)
      ?? reprojectUnitProblem(source, opts.targetEpsg, lonLat)
      ?? (sourceEpsg === opts.targetEpsg ? null : reprojectPlaceProblem(g, sourceEpsg, source.own?.epsg === sourceEpsg));
    if (refusal) return fail(refusal);
    const r = reprojectGlobal(g, sourceEpsg, opts.targetEpsg, { sourceCrs });
    g = r.points;
    // Provenance is present on every reproject outcome (applied / approximate /
    // skipped) — keep it for the report instead of discarding it.
    transformProvenance = r.provenance;
    if (r.transformed && r.datumCaveat == null) {
      reprojectApplied = true;
      outEpsg = opts.targetEpsg;
      crsNote = r.note;
      log.push({ level: 'info', message: r.note });
    } else if (r.transformed) {
      // Transformed, but the datum leg is known-missing/degenerate (grid-less
      // NAD27, identity GDA94↔GDA2020). The coordinates ARE in the target
      // projection, so the file is stamped with the target CRS — but the
      // status and log say "approximate", never a clean "reprojected ✓".
      reprojectApplied = true;
      outEpsg = opts.targetEpsg;
      crsNote = `${r.note}: APPROXIMATE datum shift`;
      log.push({ level: 'warn', message: `${r.note}, but ${r.datumCaveat}.` });
      // Carry that same caveat INTO the file. The UI report is not the
      // deliverable; a downstream reader only has the bytes, so the
      // approximation must be recorded there too (LAS Text Area Description
      // VLR, ASCII `# datum-transform:` header). Coordinates are untouched.
      datumNote = `APPROXIMATE: ${r.datumCaveat}`;
    } else {
      // Nothing moved (the same code, or a failed transform): keep the source CRS and warn.
      outEpsg = sourceEpsg;
      crsNote = `reproject skipped: ${r.note}`;
      log.push({ level: 'warn', message: r.note });
    }
    crsReplaced = source.replaced !== null || baseCode !== null || (sourceCrs?.epsg == null && assignReplaces(sourceCrs, null, sourceEpsg));
    const scanCode = source.replaced ?? baseCode;
    if (scanCode !== null) crsNote += ` (source EPSG code typed in place of the scan's EPSG:${scanCode})`;
    if (crsReplaced) {
      record({
        id: 'crs-source-replaced', kind: 'reinterpreted', level: 'warn', points: g.count, acknowledged: true,
        message: source.replaced === null ? `${replacedBy(sourceCrs, baseCode)} the source EPSG code given, ${epsgLabel(sourceEpsg)}.`
          : `The source EPSG code typed for this export, EPSG:${sourceEpsg}, replaces EPSG:${source.replaced}, the code of this scan.`,
      });
    }
  }

  // An assigned code states its own unit; a typed source code takes the place of the one set in the Inspector.
  const inspectorUnit = mode === 'assign' || sourceEpsg !== opts.resolvedSourceCrs?.epsg ? null : inspectorUnitWarning(opts.resolvedSourceCrs, cloud.metadata?.crs);
  if (inspectorUnit !== null) log.push({ level: 'warn', message: inspectorUnit });

  if (ledger) {
    ledger.add(...sourceScopeDetails(cloud, opts));
    if (reprojectApplied) {
      ledger.add(lossDetail(null, { fieldCode: 'coordinates.reprojected', kind: 'translated', level: 'info', count: g.count, remedy: 'keep-crs' }));
      if (datumNote) ledger.add(lossDetail(null, { fieldCode: 'crs.datum-shift.approximate', kind: 'reinterpreted', count: g.count, remedy: 'keep-crs' }));
    }
    const eventId = mode === 'assign' ? 'crs-assigned' : crsReplaced ? 'crs-source-replaced' : null;
    const replaced = lossDetail(eventId, { fieldCode: 'crs.replaced', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: 'keep-crs' });
    const assigned = lossDetail(eventId, { fieldCode: 'crs.assigned', kind: 'reinterpreted', level: 'info', count: 1, countBasis: 'file', reversible: true });
    if (eventId !== null) ledger.parts(eventId, [crsReplaced ? replaced : assigned]);
    // A reprojection that moved nothing leaves the source code typed for it as the only record.
    else if (mode === 'reproject' && !reprojectApplied && sourceCrs?.epsg == null) ledger.add(assigned);
    if (opts.omitClassification && g.classification) {
      ledger.add(lossDetail(null, { fieldCode: 'classification.codes.omitted', kind: 'dropped', level: 'info', count: g.count, remedy: omittedClassesRemedy(opts.format === 'xyz' || opts.format === 'asc') }));
    }
  }

  // Honesty guard — drop the classification channel when the user opts out
  // (e.g. a derived/heuristic classification they don't want to ship as if it
  // were a producer classification). Written as class 0 by the LAS writers.
  if (opts.omitClassification && g.classification) {
    g = { ...g, classification: undefined };
    log.push({ level: 'info', message: 'Classification omitted at the user’s request: written as class 0.' });
  }

  // Colour and intensity the source marks missing have no null value in LAS.
  // LAS 1.4 keeps the measured samples and marks the missing ones in Extra
  // Bytes fields (see intensityExtraBytes.ts); LAS 1.2, which cannot, writes
  // intensity 0 and leaves colour out of the whole file, as a reduced copy
  // (see spectralLoss.ts). The ASCII writers write `nan` for the missing rows.
  // Either way the file says so.
  const isLasTarget = opts.format === 'las' || opts.format === 'las14';
  const intensityMissing = (isLasTarget || opts.format === 'asc') && g.intensity
    ? countAttributeInvalid(g.attributeInvalid, ATTR_INTENSITY_INVALID, g.count)
    : 0;
  let colourMissing = 0;
  {
    const isLas = isLasTarget;
    const carriesColour = isLas || opts.format === 'xyz';
    const badColour = carriesColour && g.colors ? countAttributeInvalid(g.attributeInvalid, ATTR_COLOUR_INVALID, g.count) : 0;
    colourMissing = isLas ? badColour : 0;
    // LAS reports a missing intensity below, with the field that marks it.
    const badIntensity = opts.format === 'asc' ? intensityMissing : 0;
    const pts = (k: number): string => `${k.toLocaleString('en-US')} point${k === 1 ? '' : 's'}`;
    const names = [badColour > 0 ? `colour (${pts(badColour)})` : '', badIntensity > 0 ? `intensity (${pts(badIntensity)})` : ''].filter(Boolean).join(' and ');
    if (ledger) {
      // A stored value other than 0 under a missing mark is replaced by the write.
      const overColour = badColour > 0 ? countOverwrittenColour(g) : 0;
      const overIntensity = intensityMissing > 0 ? countOverwrittenIntensity(g, ATTR_INTENSITY_INVALID) : 0;
      const dropsColour = badColour > 0 && opts.format === 'las';
      if (overColour > 0 && !dropsColour) ledger.add(lossDetail(null, { fieldCode: 'spectral.rgb.missing-overwritten', kind: 'dropped', count: overColour, remedy: 'keep-source' }));
      if (overIntensity > 0) ledger.add(lossDetail(null, { fieldCode: 'intensity.missing.overwritten', kind: 'dropped', count: overIntensity, remedy: 'keep-source' }));
      if (dropsColour) ledger.parts('attribute-invalid', [lossDetail('attribute-invalid', { fieldCode: 'spectral.rgb.omitted', kind: 'dropped', count: g.count })]);
    }
    // A missing sample is written as 0 in the LAS intensity field, whatever
    // the store holds for it.
    if (isLas && intensityMissing > 0 && g.intensity && g.attributeInvalid) {
      const intensity = g.intensity.slice();
      for (let i = 0; i < g.count; i++) if ((g.attributeInvalid[i] & ATTR_INTENSITY_INVALID) !== 0) intensity[i] = 0;
      g = { ...g, intensity };
    }
    // LAS 1.4 writes colour 0 for a missing sample and marks it in rgb_valid.
    const marksColour = opts.format === 'las14';
    if (marksColour && badColour > 0 && g.colors && g.attributeInvalid) {
      const colors = g.colors.slice();
      const rgb16 = g.rgb16?.slice();
      for (let i = 0; i < g.count; i++) {
        if ((g.attributeInvalid[i] & ATTR_COLOUR_INVALID) === 0) continue;
        colors.fill(0, i * 3, i * 3 + 3);
        rgb16?.fill(0, i * 3, i * 3 + 3);
      }
      g = { ...g, colors, ...(rgb16 ? { rgb16 } : {}) };
    }
    if (names) {
      if (isLas && !marksColour) g = { ...g, colors: undefined };
      record({
        id: 'attribute-invalid',
        kind: marksColour ? 'translated' : 'dropped',
        level: marksColour ? 'info' : 'warn',
        points: Math.max(badColour, badIntensity),
        message: marksColour
          ? `${pts(badColour)} ${badColour === 1 ? 'has' : 'have'} no colour measurement: ${badColour === 1 ? 'it is' : 'they are'} written with colour 0, and the Extra Bytes field ${RGB_VALID_FIELD} is 0 there and 1 for every measured colour.`
          : isLas
          ? `The source flags ${names} as invalid and LAS has no null value, so colour is left out of the whole file (a point format without colour is written).`
          : `The source flags ${names} as invalid; those values are written as nan, meaning unavailable.`,
        acknowledged: false,
      });
    }
  }

  // Acquisition fields the source format carries and the points do not hold
  // are written as 0. The export reads them from the source where it can; when
  // it could not, the fields are named here and in the file.
  const notReadFields = acquisitionMissing({ ...g, metadata: cloud.metadata }, opts.format);
  const notRead = acquisitionNotReadEvent(notReadFields, g.count, cloud.metadata);
  if (notRead) {
    record(notRead);
    ledger?.parts(notRead.id, notReadDetails(notReadFields, g.count));
  }
  // A streamed snapshot leaves out a channel some loaded chunks lack. A clip
  // of the snapshot is a new cloud, so the scope basis is read too.
  const partial = streamedPartialChannels(cloud).length > 0 || !opts.scopeBasis
    ? streamedPartialChannels(cloud)
    : streamedPartialChannels(opts.scopeBasis);
  if (partial.length > 0) {
    const list = partial.length === 1 ? partial[0] : `${partial.slice(0, -1).join(', ')} and ${partial[partial.length - 1]}`;
    const one = partial.length === 1;
    const text = `${list} ${one ? 'is' : 'are'} left out: not every loaded chunk carries ${one ? 'it' : 'them'}.`;
    record({
      id: 'streamed-channel-partial', kind: 'dropped', level: 'warn', points: g.count, acknowledged: false,
      message: `${text.charAt(0).toUpperCase()}${text.slice(1)}`,
    });
    ledger?.parts('streamed-channel-partial', [lossDetail('streamed-channel-partial', {
      fieldCode: 'streamed-channel.omitted', fieldNames: partial, kind: 'dropped', count: g.count, remedy: 'use-full-resolution',
    })]);
  }
  // A GPS time the source marks invalid: LAS 1.4 marks it in gps_time_valid, LAS 1.2 cannot.
  const timeMissing = isLasTarget && g.gpsTime ? countAttributeInvalid(g.attributeInvalid, ATTR_TIME_INVALID, g.count) : 0;
  // Nor a time whose gps_time_valid flag is no-data: LAS 1.2 drops the flag.
  const timeUnknown = opts.format === 'las' ? countNoDataTime(g, g.count, ATTR_TIME_INVALID, timeFlagNotFlag(cloud, [])) : 0;
  const facts = spectralLossFacts(cloud.metadata?.spectral, { ...g, intensityMissing, colourMissing, timeMissing, timeUnknown }, opts.format);
  if (facts.length > 0) {
    const losses = facts.map((f) => f.text);
    if (!opts.allowSpectralLoss) {
      if (!collects) return fail(spectralLossRefusal(losses), crsNote);
      deferred.push(spectralLossRefusal(losses));
    }
    ledger?.parts('spectral-reduced', spectralDetails(facts, g, opts.format));
    record({
      id: 'spectral-reduced', kind: 'dropped', level: 'warn', points: g.count,
      message: `Reduced copy of the source. ${spectralLossSentence(losses)}`, acknowledged: true,
    });
  } else if (g.rgb16 || g.nir || (g.extraBytes && opts.format === 'las14')) {
    log.push({ level: 'info', message: g.extraBytes && opts.format === 'las14'
      ? 'RGB, NIR and extra bytes are written as stored in the source records.'
      : 'RGB and NIR are written as stored in the source records.' });
  }

  // Geographic (degrees) or not decides the GeoKey that carries the code, the
  // default LAS scale and the ASCII decimals. It comes from the RESOLVED CRS:
  // the source's own kind for its own code while the points stay in place, the
  // proj4 definition a reprojection used, and the EPSG tables for a code given
  // for the source or known by number. A code of unknown kind refuses: it is
  // never taken to be projected.
  const kind = outputCrsKind({ mode, reprojectApplied, outEpsg, ownEpsg: source.own?.epsg ?? null, sourceCrs });
  if (!kind.ok) return fail(kind.message, crsNote);
  const geo = kind.geographic;
  // x and y the source names as longitude and latitude, with no CRS to say so:
  // degrees for the decimals and the LAS scale only. No CRS or datum is written.
  const degreesWithoutCrs = !geo && outEpsg == null && !reprojectApplied && lonLat;
  // Nothing describes x and y, or only a code that is not a projected CRS, and the values fit degrees. A step of 0.001 could then be 111 m, so the finer step is kept.
  const openCode = mode !== 'assign' && outEpsg != null && degreesByCode(sourceCrs) === 'open';
  const possibleDegrees = !geo && !degreesWithoutCrs && (openCode || outEpsg == null) && !reprojectApplied && mayHoldDegrees(cloud.sourceFormat)
    && (openCode || !statesHorizontal(sourceCrs)) && canBeDegrees(g.count, (i, out) => { out[0] = g.x[i]!; out[1] = g.y[i]!; });
  const whyPossible = openCode ? `: EPSG:${outEpsg} is not a projected CRS, the source gives no unit that can be used, and the values fit longitude and latitude.` : possiblyDegrees(sourceCrs);
  const angularXY = geo || degreesWithoutCrs;
  if (mode === 'assign' && kind.unit != null) {
    log.push({
      level: 'info',
      message: `EPSG:${outEpsg} is a ${geo ? 'geographic' : 'projected'} CRS in ${kind.unit === 'us-survey-foot' ? 'US survey feet' : kind.unit === 'foot' ? 'feet' : kind.unit === 'other' ? 'a non-metre unit' : `${kind.unit}s`}.`,
    });
  }
  // The written WKT alone would read as the source's own declaration.
  if (mode === 'assign') {
    record({
      id: 'crs-assigned', kind: 'reinterpreted', level: 'info', points: g.count, acknowledged: true,
      message: `EPSG:${outEpsg} assigned at export; coordinates not moved.`,
    });
  }
  const filename = `${safeEntryName(baseName(cloud.name), 'converted')}${opts.displaySample ? DISPLAY_SAMPLE_SUFFIX : ''}.${spec.ext}`;

  let bytes: Uint8Array;
  // What the header of a text file gives in the place of a code whose unit is not that of the coordinates.
  const uncoded = mode === 'keep' ? headerWithoutCode(sourceCrs) : null;
  if (opts.format === 'las' || opts.format === 'las14') {
    // ONE spatial context for the written file, from the RESOLVED source CRS
    // (`sourceCrs`, override applied) — never the declared `cloud.metadata.crs`.
    // The horizontal unit code, the vertical datum code and the vertical unit
    // code below all come off it, so a LAS the reader trusts is tagged with the
    // CRS the user resolved, not a resolved EPSG beside the declared units/WKT
    // (blocker 2). A local resolution carries no unit facts, so the output is
    // untagged rather than restoring the rejected CRS.
    const units = lasOutputUnits({ mode, sourceCrs, reprojectApplied, outEpsg, geographic: geo, lonLat });
    const { context: srcCtx, linearUnitCode, byFactorUnit, vertical } = units;
    // LAS 1.4 point formats 6-10 require the CRS as OGC WKT. The source's own
    // WKT is used only in keep mode (after assign or reproject it describes
    // the wrong CRS); otherwise the writer builds a verified WKT for outEpsg,
    // and refuses when it has none (planLas14Crs, below).
    const sourceWkt = opts.format === 'las14' && mode === 'keep' ? (sourceCrs?.wkt ?? null) : null;
    if (opts.format === 'las' && outEpsg != null && !isGeoTiffEpsgCode(outEpsg)) {
      log.push({
        level: 'warn',
        message: `EPSG:${outEpsg} is outside 1024 to 32766, the range a LAS GeoKey records as an EPSG code: the file is written without a CRS tag.`,
      });
    }
    // Vertical CRS and unit: Z is untouched by every mode, so the output
    // declares the SOURCE's own vertical unit, never the horizontal one in its
    // place; an unreadable one is left undeclared and a contradictory one
    // refuses (see lasVerticalIdentity.ts).
    // A source horizontal unit that is a valid length but not metre, foot or
    // US survey foot (a centimetre or kilometre grid) has no LAS unit key. The
    // output keeps source coordinates unless a reprojection was applied, so
    // only the source's own WKT, written verbatim in LAS 1.4, can state it.
    if (byFactorUnit && (opts.format === 'las' || sourceWkt == null)) {
      return fail(
        `Horizontal unit not representable: the source coordinates are in a unit of ${srcCtx.linearUnitToMetres} m, which LAS GeoKeys (metre, foot or US survey foot) cannot state. ` +
        'Nothing was written. Export as LAS 1.4 with the source WKT kept, or reproject to a metre CRS.',
        crsNote,
      );
    }
    if (!vertical.ok) return fail(vertical.message, crsNote);
    if (vertical.warning) log.push({ level: 'warn', message: vertical.warning });
    const heightUnitAssumed = srcCtx.verticalUnitToMetres === undefined && srcCtx.verticalLinearUnit === undefined;
    const verticalKeys = writtenVertical({ verticalEpsg: vertical.verticalEpsg, verticalUnitCode: vertical.unitCode });
    // Without an EPSG code, LAS 1.2 states the unit and the heights only where they are valid without a coordinate system.
    const systemWithoutCode = outEpsg == null && unitsHoldWithoutCode(sourceCrs, srcCtx, angularXY)
      && (linearUnitCode !== null || verticalKeys.code !== null || verticalKeys.unit !== null);
    if (opts.format === 'las') {
      if (outEpsg != null ? !isGeoTiffEpsgCode(outEpsg) : statesCrs(sourceCrs)) {
        if (outEpsg == null) {
          const held = systemWithoutCode ? [
            linearUnitCode !== null ? `x and y in ${unitLabel(linearUnitCode)}` : '',
            verticalKeys.unit !== null ? `heights in ${unitLabel(verticalKeys.unit)}` : '',
            verticalKeys.code !== null ? `the vertical CRS EPSG:${verticalKeys.code}` : '',
          ].filter(Boolean) : [];
          log.push({
            level: 'warn',
            message: `The LAS 1.2 output records a coordinate system by its EPSG code only, and the source gives ${baseCode === null ? 'none' : 'no other'}: the file ${
              held.length > 0 ? `states ${inWords(held)}, and no coordinate system` : 'is written without a coordinate system'}.`,
          });
          if (held.length > 0) {
            noteHeights({ code: verticalKeys.code }, { other: vertical.warning !== null, assumed: false });
          } else {
            // No GeoKey is written, so neither the unit nor the heights are in the file.
            if (sourceCrs !== null && !geo && statesUnit(sourceCrs)) {
              log.push({ level: 'warn', message: 'The file does not state the horizontal unit of the source.' });
              ledger?.add(lossDetail(null, { fieldCode: 'crs.unit.omitted', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: 'keep-source' }));
            }
            if (vertical.unitCode !== null) log.push({ level: 'warn', message: `The source gives its heights in ${unitLabel(vertical.unitCode)}, which the file does not state.` });
            noteHeights({ code: null }, { other: vertical.unitCode !== null, assumed: false });
          }
        }
        const in14 = wktForEpsg(outEpsg) !== null || (mode === 'keep' && isUsableWkt(sourceCrs?.wkt));
        ledger?.add(lossDetail(null, { fieldCode: 'crs.record.omitted', kind: 'dropped', count: 1, countBasis: 'file', remedy: in14 ? 'use-las14' : 'keep-source' }));
      } else if (outEpsg != null) {
        noteHeights({ code: verticalKeys.code }, { other: vertical.warning !== null, assumed: heightUnitAssumed && vertical.warning !== null });
        const unit = sourceCrs != null && mode !== 'assign' && !reprojectApplied && linearUnitCode === null ? unitBesideCode(sourceCrs, outEpsg) : null;
        if (unit !== null) {
          log.push({ level: 'warn', message: `No horizontal unit is written. ${unit}` });
          ledger?.add(lossDetail(null, { fieldCode: 'crs.unit.omitted', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: 'keep-source' }));
        }
        noteDefinition(definitionOfCodes(outEpsg, verticalKeys.code), verticalKeys.code);
      }
    }
    // Keep the source file's own scale and offset when they can represent
    // these coordinates; otherwise re-quantise, and say which in the file.
    const quantPlan = planQuantisation(g, cloud.metadata?.sourceQuantisation, {
      sourceFormat: cloud.sourceFormat,
      sourceOrigin: cloud.sourceOrigin,
      coordinatesChanged: reprojectApplied
        ? 'the coordinates were reprojected'
        : rotatedToZUp
          ? 'the axes were rotated into the Z-up frame'
          : null,
      angularOutput: angularXY,
    });
    log.push({ level: 'info', message: quantPlan.line });
    const degreeScale: [number, number, number] | undefined = degreesWithoutCrs || possibleDegrees ? [1e-7, 1e-7, 0.001] : undefined;
    if ((geo || degreeScale) && quantPlan.use == null) {
      // Over more than 200 units the step is wider than 1e-7.
      const [x, y] = deriveQuantisation(g, geo, degreeScale).scale.map((v) => +v.toPrecision(3)) as [number, number, number];
      const steps = (unit: string): string => (x === y ? `X and Y are written at ${x}${unit} steps` : `X is written at ${x}${unit} steps and Y at ${y}${unit} steps`);
      log.push({
        level: 'info',
        message: geo ? `${steps(' degree')} because the output CRS is geographic.`
          : degreesWithoutCrs ? `${steps(' degree')} because the source names them longitude and latitude. No CRS is written.`
            : `${steps('')}${whyPossible}`,
      });
    }
    if (ledger && quantPlan.status === 'kept-approximate') {
      ledger.add(lossDetail(null, { fieldCode: 'coordinates.rounded', kind: 'quantised', count: null, certainty: 'pending', remedy: 'keep-source' }));
    } else if (ledger && quantPlan.status === 'requantised') {
      ledger.add(...roundingDetails(countRoundedCoordinates(g, deriveQuantisation(g, geo, degreeScale), heldFrame(cloud, rotatedToZUp, reprojectApplied))));
    }
    const lasProvenance = [...provenance, quantPlan.line, ...(vertical.warning ? [vertical.warning] : [])];
    // The machine-readable facts this viewer reads back when it reopens the
    // file. A LAS 1.4 write states them again below for the Extra Bytes it writes.
    const declaration = lasDeclarationLines(cloud, g, opts, [], []);
    // Global Encoding bit 0 on the source, when it declared one. undefined
    // leaves the writer's modern default in place for a source that carries no
    // such declaration at all.
    const declaredGps = cloud.metadata?.gpsTimeType;
    const gpsStandardFromSource =
      declaredGps === undefined ? undefined : declaredGps === 'adjusted-standard';
    if (declaredGps === undefined && g.gpsTime) {
      ledger?.add(lossDetail(null, { fieldCode: 'acquisition.gps-time.type-assumed', kind: 'reinterpreted', count: 1, countBasis: 'file', certainty: 'pending', remedy: 'keep-source' }));
    }
    // Both writers clamp a return number or number of returns of 0 up to 1,
    // the lowest value LAS allows. That rewrites a stored value, so say so.
    const zeroReturns = countZeroReturns(g);
    if (zeroReturns > 0) {
      record({
        id: 'return-zero-raised', kind: 'clipped', level: 'warn', points: zeroReturns, acknowledged: false,
        message: `${zeroReturns.toLocaleString('en-US')} point${zeroReturns === 1 ? '' : 's'} ${zeroReturns === 1 ? 'has' : 'have'} return number or number of returns 0, which LAS does not allow; written as 1.`,
      });
    }
    if (opts.format === 'las14') {
      const semantics = planClassSemantics({
        sourcePdrf: cloud.metadata?.pointFormat,
        provenance: cloud.classificationProvenance,
        producerClassification: cloud.originalClassification,
        classification: g.classification,
        classificationFlags: g.classificationFlags,
        count: g.count,
        target: 'extended',
      });
      const lookup14 = planClassLookup({
        entries: cloud.metadata?.classLookup, provenance: cloud.classificationProvenance,
        producer: cloud.originalClassification, live: g.classification, written: semantics.classification,
        count: g.count, target: 'extended',
      });
      for (const t of ledger ? semantics.translations : []) {
        if (!classTranslationReversible(t.code, g, semantics)) {
          ledger!.parts(`class-${t.code}-translated`, [lossDetail(`class-${t.code}-translated`, {
            fieldCode: `classification.translated.class-${t.code}`, kind: 'translated', count: t.points, remedy: 'keep-source',
          })]);
        }
      }
      g = { ...g, classification: semantics.classification, classificationFlags: semantics.classificationFlags };
      record(...semantics.events);
      record(...lookup14.events);
      ledger?.add(...descriptionDetails(cloud, opts, g.classification !== undefined, lookup14.unused));
      const highReturns = countExtendedReturnClamp(g.returnNumber, g.returnCount, g.count);
      if (highReturns > 0) {
        log.push({ level: 'warn', message: `${highReturns.toLocaleString('en-US')} point${highReturns === 1 ? ' has' : 's have'} a return number or number of returns above 15, the most LAS 1.4 holds; written as 15.` });
        ledger?.add(lossDetail(null, { fieldCode: 'returns.number.clamped-15', kind: 'clipped', count: highReturns, remedy: 'keep-source' }));
      }
      const angles = countExtendedAngleChanges(g.scanAngle, g.count);
      if (angles.stepped > 0) {
        const undone = angles.whole ? { reversible: true } : { remedy: 'keep-source' as const };
        ledger?.add(lossDetail(null, { fieldCode: 'acquisition.scan-angle.stepped', kind: 'quantised', level: 'info', count: angles.stepped, ...undone }));
      }
      if (angles.clipped > 0) {
        log.push({ level: 'warn', message: `${angles.clipped.toLocaleString('en-US')} point${angles.clipped === 1 ? ' has' : 's have'} a scan angle beyond 180 degrees, the most LAS 1.4 holds; written as 180.` });
        ledger?.add(lossDetail(null, { fieldCode: 'acquisition.scan-angle.clipped-180', kind: 'clipped', count: angles.clipped, remedy: 'keep-source' }));
      }
      // The same options writeLas14 passes, so the writer's own plan can never
      // differ from this refusal: the horizontal unit decides whether a declared
      // height unit with no vertical datum is one a WKT reader would assume.
      const crsPlan = planLas14Crs({
        epsg: outEpsg, wkt: sourceWkt, isGeographic: geo, linearUnitCode,
        verticalEpsg: vertical.verticalEpsg, verticalUnitCode: vertical.unitCode,
        stated: units.stated,
      });
      if (!crsPlan.ok) return fail(crsPlan.message, crsNote);
      if (byFactorUnit && crsPlan.origin !== 'source') {
        return fail(
          `Horizontal unit not representable: the source coordinates are in a unit of ${srcCtx.linearUnitToMetres} m, and the source WKT that states it could not be kept. Nothing was written.`,
          crsNote,
        );
      }
      if (crsPlan.wkt === null) {
        if (statesCrs(sourceCrs)) {
          log.push({ level: 'warn', message: `The source gives neither ${baseCode === null ? 'an' : 'another'} EPSG code nor a WKT: the file is written without a coordinate system.` });
          ledger?.add(lossDetail(null, { fieldCode: 'crs.record.omitted', kind: 'dropped', count: 1, countBasis: 'file', remedy: 'keep-source' }));
        }
      } else if (isCompoundSourceWkt(sourceWkt)) {
        noteHeights({ code: verticalKeys.code, wkt: sourceWkt }, { other: false, assumed: false });
      } else {
        noteHeights({ code: verticalKeys.code }, { other: vertical.warning !== null, assumed: heightUnitAssumed && vertical.warning !== null });
      }
      if (crsPlan.sourceWktRejected) {
        log.push({ level: 'warn', message: `The source WKT is not a usable definition; the CRS is written as the WKT for EPSG:${outEpsg}.` });
        ledger?.add(lossDetail(null, { fieldCode: 'crs.wkt.replaced', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: 'keep-source' }));
      } else if (crsPlan.wkt !== null) {
        noteDefinition(crsPlan.wkt, verticalKeys.code);
      }
      if (crsPlan.wkt != null) {
        log.push({
          level: 'info',
          message:
            `CRS written as OGC WKT${crsPlan.origin === 'source' ? ' from the source WKT' : ` for EPSG:${outEpsg}`}${crsPlan.compound ? ' with its vertical CRS' : ''}` +
            `${crsPlan.evlr ? ', in an extended VLR because it exceeds the 65,535-byte VLR limit' : ''}.`,
        });
      }
      // Intensity the 16-bit field does not hold exactly, and the samples the
      // source marks missing, go in Extra Bytes fields beside it.
      const kept = withIntensityExtraBytes(g, !holdsMeasuredIntensity(cloud.metadata, g.sourceIntensity));
      if (kept.points !== g) {
        const width = kept.points.extraBytes!.length / g.count;
        if (width > MAX_EXTRA_BYTES_14) {
          return fail(`LAS 1.4 was not written: the intensity and colour fields would make ${width} extra bytes per point, more than a LAS 1.4 record holds. Export as ASC to keep the intensity.`, crsNote);
        }
        g = kept.points;
        if (kept.intensityField) {
          record({
            id: 'intensity-measured', kind: 'translated', level: 'info', points: g.count, acknowledged: false,
            message: `The intensity field holds 16-bit integers; ${kept.intensityField === NORMALISED_INTENSITY_FIELD ? 'the normalised values as read are' : 'the measured intensity of every point is'} kept in the Extra Bytes field ${kept.intensityField} (double).`,
          });
        }
        if (kept.missing > 0) {
          record({
            id: 'intensity-missing', kind: 'translated', level: 'info', points: kept.missing, acknowledged: false,
            message: `${kept.missing.toLocaleString('en-US')} point${kept.missing === 1 ? ' has' : 's have'} no intensity measurement: the intensity field holds 0 there, and the Extra Bytes field ${INTENSITY_VALID_FIELD} is 0 there and 1 for every measured value.`,
          });
        }
        if (kept.timeMissing > 0) {
          record({
            id: 'time-invalid', kind: 'translated', level: 'info', points: kept.timeMissing, acknowledged: false,
            message: `${kept.timeMissing.toLocaleString('en-US')} point${kept.timeMissing === 1 ? ' has' : 's have'} no valid GPS time: the Extra Bytes field ${GPS_TIME_VALID_FIELD} is 0 there and 1 for every valid time.`,
          });
        }
        for (const r of kept.renamed) {
          record({
            id: `validity-renamed-${r.from}`, kind: 'translated', level: 'info', points: g.count, acknowledged: false,
            message: `The source's Extra Bytes field ${r.from} is not a 0/1 flag, so it is kept as stored under the name ${r.to}, and ${r.from} holds the flags.`,
          });
        }
      }
      const held14 = gate(crsNote);
      if (held14) return held14;
      const declaration14 = lasDeclarationLines(cloud, g, opts, kept.fromMask, kept.renamed);
      const record14 = fitProvenance(lasProvenance, datumNote, events, declaration14);
      if (record14.trimmed) {
        log.push({ level: 'warn', message: provenanceTrimmedMessage(record14.eventsOmitted) });
        recordTrimmed = { eventsOmitted: record14.eventsOmitted };
      }
      // Global Encoding bit 3, from the source's declaration or from the writer
      // filling return 1 of 1; never the source's word copied whole.
      const syntheticReturnNumbers = writesSyntheticReturns(cloud.metadata?.syntheticReturnNumbers, g);
      if (syntheticReturnNumbers) {
        log.push({ level: 'info', message: g.returnNumber
          ? 'The source declares its return numbers generated; the file declares the same.'
          : 'The source has no return numbers, so each point is written as return 1 of 1 and the file declares them generated.' });
      }
      bytes = writeLas14(g, {
        createdAt: opts.createdAt ?? null,
        gpsStandardTime: gpsStandardFromSource,
        syntheticReturnNumbers,
        epsg: outEpsg ?? undefined,
        isGeographic: geo,
        linearUnitCode,
        scale: degreeScale,
        verticalEpsg: vertical.verticalEpsg,
        verticalUnitCode: vertical.unitCode,
        wkt: crsPlan.wkt,
        description: datumNote,
        provenance: record14.lines,
        quantisation: quantPlan.use ?? undefined,
        classLookup: lookup14.entries,
      });
    } else {
      // LAS 1.2 stores the classification in 5 bits and the writer masks
      // (`& 0x1f`), so a class above 31 WRAPS onto another valid class: 33
      // reads back as 1 and 64 as 0, and the file opens without an error.
      // That is refused unless the request opts in; opted in, the write goes
      // ahead and the wrap is logged with its arithmetic. Only the `count`
      // records the writer emits are judged.
      const wrap = countLegacyClassWrap(g.classification?.subarray(0, g.count));
      // LAS 1.2 defines at most five returns per pulse, and the writer clamps
      // the return number and number of returns to 5, which changes which
      // return a point is.
      const clamped = countLegacyReturnClamp(g.returnNumber, g.returnCount, g.count);
      // The scan angle is clipped to 90 degrees and the scanner channel has no
      // field.
      const acquisition = assessLegacyAcquisition(g.scanAngle, g.scannerChannel, g.count);
      const acquisitionLoss = isMaterialAcquisitionLoss(acquisition);
      // Numbers whose meaning differs between the two class tables. The number
      // is written as it is, so a reader of the file would read another class.
      const semantics = planClassSemantics({
        sourcePdrf: cloud.metadata?.pointFormat,
        provenance: cloud.classificationProvenance,
        producerClassification: cloud.originalClassification,
        classification: g.classification,
        classificationFlags: g.classificationFlags,
        count: g.count,
        target: 'legacy',
      });
      // The extended encoding carries overlap as a flag bit beside a real base
      // class; the legacy byte has nowhere to put it, so `writeLas` composes
      // only the synthetic/key-point/withheld bits and the overlap mark is lost.
      const overlapped = countOverlapFlag(g.classificationFlags, g.count);
      // Whether a channel the points do not hold was other than 0 is not known here.
      if (acquisitionNotHeld({ ...g, metadata: cloud.metadata }).includes('scannerChannel')) {
        ledger?.add(lossDetail(null, { fieldCode: 'acquisition.scanner-channel.omitted', kind: 'dropped', certainty: 'pending' }));
      }
      // Each loss is refused unless the request allows that loss, and one
      // refusal names every loss that is not allowed.
      const refusals: LegacyRefusal[] = [];
      if (wrap.points > 0 && !opts.allowLegacyClassWrap) {
        refusals.push({ text: legacyClassWrapRefusal(wrap), optIn: LEGACY_CLASS_WRAP_OPT_IN });
      }
      if (clamped > 0 && !opts.allowLegacyReturnClamp) {
        refusals.push({ text: legacyReturnClampRefusal(clamped), optIn: LEGACY_RETURN_CLAMP_OPT_IN });
      }
      if (acquisitionLoss && !opts.allowLegacyAcquisitionLoss) {
        refusals.push({ text: acquisitionLossRefusal(acquisition, LEGACY_ACQUISITION_LOSS_OPT_IN), optIn: LEGACY_ACQUISITION_LOSS_OPT_IN });
      }
      if (semantics.changes.length > 0 && !opts.allowLegacyClassReinterpretation) {
        refusals.push({ text: legacyClassReinterpretationRefusal(semantics.changes), optIn: LEGACY_CLASS_REINTERPRETATION_OPT_IN });
      }
      if (overlapped > 0 && !opts.allowLegacyOverlapDrop) {
        refusals.push({ text: legacyOverlapDropRefusal(overlapped), optIn: LEGACY_OVERLAP_DROP_OPT_IN });
      }
      if (refusals.length > 0) {
        if (!collects) return fail(combineRefusals(refusals), crsNote);
        deferred.push(combineRefusals(refusals));
      }
      if (wrap.points > 0) {
        record({
          id: 'class-wrap', kind: 'clipped', level: 'warn', points: wrap.points,
          message: legacyClassWrapWarning(wrap.points), acknowledged: true,
        });
      }
      if (clamped > 0) {
        record({
          id: 'return-clamp', kind: 'clipped', level: 'warn', points: clamped,
          message: legacyReturnClampWarning(clamped), record: legacyReturnClampProvenance(clamped), acknowledged: true,
        });
      }
      record(...acquisitionEvents(acquisition, acquisitionLoss));
      // Global Encoding bit 3 has no LAS 1.2 equivalent.
      const syntheticDropped = syntheticReturnsDroppedEvent(cloud.metadata?.syntheticReturnNumbers, g.count);
      if (syntheticDropped) record(syntheticDropped);
      // Only reached when the request allowed these losses, so the record
      // says the loss was allowed.
      record(...semantics.events.map((e) => (e.kind === 'reinterpreted' ? { ...e, acknowledged: true } : e)));
      if (overlapped > 0) {
        const loss = describeLoss(inspectLegacyConversion([], true), LEGACY_PDRF_FOR_LOSS);
        record({
          id: 'overlap-dropped', kind: 'dropped', level: 'warn', points: overlapped, acknowledged: true,
          message: `LAS 1.2 cannot record the overlap flag: ${overlapped.toLocaleString('en-US')} point${overlapped === 1 ? '' : 's'} ${overlapped === 1 ? 'carries' : 'carry'} it and ${loss}; the base class is written and the overlap mark is dropped. Use LAS 1.4 to preserve it.`,
        });
      }
      const lookupLegacy = planClassLookup({
        entries: cloud.metadata?.classLookup, provenance: cloud.classificationProvenance,
        producer: cloud.originalClassification, live: g.classification, written: g.classification,
        count: g.count, target: 'legacy',
      });
      record(...lookupLegacy.events);
      ledger?.add(...descriptionDetails(cloud, opts, g.classification !== undefined, lookupLegacy.unused));
      const heldLegacy = gate(crsNote);
      if (heldLegacy) return heldLegacy;
      const recordLegacy = fitProvenance(lasProvenance, datumNote, events, declaration);
      if (recordLegacy.trimmed) {
        log.push({ level: 'warn', message: provenanceTrimmedMessage(recordLegacy.eventsOmitted) });
        recordTrimmed = { eventsOmitted: recordLegacy.eventsOmitted };
      }
      bytes = writeLas(g, {
        createdAt: opts.createdAt ?? null,
        // Declare the time the source declared. Adjusted Standard GPS Time and
        // GPS Week Time are different quantities, so carrying the values across
        // unchanged while relabelling them changes what they mean. A source
        // that did not say keeps the modern default.
        gpsStandardTime: gpsStandardFromSource,
        epsg: outEpsg ?? undefined,
        isGeographic: geo,
        systemWithoutCode,
        linearUnitCode,
        scale: degreeScale,
        verticalEpsg: vertical.verticalEpsg,
        verticalUnitCode: vertical.unitCode,
        description: datumNote,
        provenance: recordLegacy.lines,
        quantisation: quantPlan.use ?? undefined,
        classLookup: lookupLegacy.entries,
      });
    }
    const z = zRange(g);
    const zToMetres = (crs: CrsInfo): number | undefined => verticalMetresPerUnit(spatialContextFrom(crs), 'horizontal-when-known');
    const verticalProblem = verifyLasVertical(bytes, vertical, z.min, z.max, zToMetres) ?? verifyLasWktVertical(bytes, vertical, zToMetres);
    if (verticalProblem) return fail(verticalProblem, crsNote);
  } else {
    // ASCII holds fewer columns than the cloud: say which were left out, here
    // and in the file's own header.
    const dropped = asciiDroppedFieldsEvent(g, opts.format === 'asc' ? 'asc' : 'xyz');
    if (dropped) {
      record(dropped);
      ledger?.parts(dropped.id, columnDetails(asciiDroppedColumns(g, opts.format === 'asc' ? 'asc' : 'xyz'), g.count));
    }
    const history = selectionHistory(cloud, g.count, opts);
    const asciiProvenance = [...asciiProvenanceBase, ...events.map(eventRecordLine), ...(history ? [xyzSelectionLine(history)] : [])];
    // No mode moves Z, so the heights keep the source's vertical CRS. Its code
    // is written only when the code's own unit is the unit the heights are in.
    const vCode = outEpsg != null ? sourceCrs?.verticalEpsg : undefined;
    const vCodeUnit = knownVerticalCrs(vCode)?.metresPerUnit;
    const zUnit = sourceCrs ? verticalMetresPerUnit(spatialContextFrom(sourceCrs), 'horizontal-when-known') : undefined;
    const verticalEpsg = vCode != null && vCodeUnit !== undefined && zUnit !== undefined && Math.abs(vCodeUnit - zUnit) < 1e-12 ? vCode : null;
    // The height unit is written on its own line, apart from the datum, but
    // only when the source declares it: a unit borrowed from the horizontal
    // one stays unwritten, so the reopened file says it is assumed.
    // After Assign or Reproject an undeclared unit is written and marked assumed
    // when the output would read differently; unknown heights refuse there.
    const srcCtx = sourceCrs ? spatialContextFrom(sourceCrs) : null;
    const declaredUnit = !srcCtx ? null : srcCtx.verticalScaleState === 'invalid' ? Number.NaN : verticalMetresPerUnit(srcCtx, 'none') ?? null;
    const textVertical = srcCtx ? planTextVertical(declaredUnit, zUnit, mode, assumedHeightScaleOf(outEpsg, angularXY)) : { ok: true as const, toMetres: null, assumed: false };
    if (!textVertical.ok) return fail(textVertical.message, crsNote);
    const verticalUnitToMetres = textVertical.toMetres;
    const verticalUnitAssumed = textVertical.assumed;
    const verticalAxisDown = statesDepthAxis(sourceCrs, verticalEpsg);
    // The .prj beside a kept file is the source WKT, which can hold the unit and the heights itself.
    const keptWkt = mode === 'keep' && Boolean(sourceCrs?.wkt);
    const inSourceCrs = mode === 'keep' || (mode === 'reproject' && !reprojectApplied);
    if (sourceCrs && inSourceCrs && !keptWkt) {
      const beside = outEpsg == null && unitBesideName(sourceCrs);
      if (beside) log.push({ level: 'warn', message: ownName(sourceCrs) === null ? 'The file does not state the horizontal unit of the source.' : 'The file names the source coordinate system and does not state its horizontal unit.' });
      if (beside || (outEpsg != null && unitBesideCode(sourceCrs, outEpsg) !== null)) {
        const in12 = isGeoTiffEpsgCode(outEpsg) && sourceCrs.linearUnit !== 'unknown';
        ledger?.add(lossDetail(null, { fieldCode: 'crs.unit.omitted', kind: 'reinterpreted', count: 1, countBasis: 'file', remedy: in12 ? 'use-las12' : 'keep-source' }));
      }
    }
    const sidecarStates = mode === 'keep' && isCompoundSourceWkt(sourceCrs?.wkt);
    noteHeights({ code: verticalEpsg, wkt: sidecarStates ? sourceCrs?.wkt : null, axisDown: verticalAxisDown }, { other: verticalUnitAssumed && !sidecarStates, assumed: verticalUnitAssumed });
    if (outEpsg != null && !keptWkt && !uncoded) noteDefinition(textSidecar().prj ?? null, verticalEpsg ?? null);
    ledger?.add(...descriptionDetails(cloud, opts, false, []));
    if (ledger) {
      // Fields the source carries and the points do not hold are left out too.
      ledger.add(...sourceColumnDetails(acquisitionNotHeld({ ...g, metadata: cloud.metadata }), asciiDroppedColumns(g, opts.format === 'asc' ? 'asc' : 'xyz'), g.count));
      const decimals = opts.asciiPrecision ?? 3;
      const xy = 10 ** -(angularXY || possibleDegrees ? Math.max(decimals, 7) : decimals);
      ledger.add(...roundingDetails(countRoundedCoordinates(
        g, { scale: [xy, xy, 10 ** -decimals], offset: [0, 0, 0] }, heldFrame(cloud, rotatedToZUp, reprojectApplied),
      )));
    }
    if (possibleDegrees) log.push({ level: 'info', message: `X and Y are written at 1e-7 steps${whyPossible}` });
    const heldText = gate(crsNote);
    if (heldText) return heldText;
    // For a scan that gives no system the app holds a placeholder, and its label is no name.
    const crsName = sourceCrs?.source === 'default-assumption' ? null : sourceCrs?.name ?? null;
    bytes =
      opts.format === 'asc'
        ? writeAscBytes(g, { normalisedIntensity: writesDisplayIntensity(cloud.metadata, g.sourceIntensity), precision: opts.asciiPrecision, epsg: outEpsg, verticalEpsg, verticalUnitToMetres, verticalUnitAssumed, verticalAxisDown, crsName, localUnit: localUnitOf(sourceCrs), ...uncoded, geographic: angularXY || possibleDegrees, degreeAxes: degreesWithoutCrs, datumNote, provenance: asciiProvenance })
        : writeXyzBytes(g, opts.asciiPrecision ?? 3, angularXY || possibleDegrees, datumNote, asciiProvenance, { epsg: outEpsg, verticalEpsg, verticalUnitToMetres, verticalUnitAssumed, verticalAxisDown, crsName, localUnit: localUnitOf(sourceCrs), ...uncoded, degreeAxes: degreesWithoutCrs });
  }

  log.push({ level: 'info', message: `Wrote ${g.count.toLocaleString('en-US')} points as ${spec.label}.` });
  // XYZ / ASC carry the CRS only as a header comment, so a `.prj` sidecar is the
  // machine-readable record. Keep mode uses the source WKT when it has one, and
  // otherwise the stored definition of its EPSG code (a file that carries only
  // GeoKeys); assign and reproject name the target EPSG's definition.
  let prj: string | undefined;
  if (opts.format === 'xyz' || opts.format === 'asc') {
    const sidecar = textSidecar();
    prj = sidecar.prj;
    if (uncoded) {
      log.push({ level: 'warn', message: `The crs line of the file gives no EPSG code for the coordinates${prj === undefined ? ', and no .prj is written' : ''}. ${ownCodeUnitConflict(sourceCrs)}` });
    } else if (sidecar.conflict) {
      log.push({ level: 'warn', message: `EPSG:${outEpsg} recorded in the file header only; no .prj written. ${sidecar.conflict}` });
    } else if (prj === undefined && outEpsg != null) {
      log.push({ level: 'info', message: `EPSG:${outEpsg} recorded in the file header only; no .prj written (no definition available).` });
    }
  }
  return {
    file: { filename, mime: MIME[opts.format], bytes, ...(prj ? { prj } : {}) },
    report: {
      source: cloud.name,
      ok: true,
      pointCount: g.count,
      crsNote,
      log,
      events,
      ...(ledger ? { losses: ledger.list(events, opts.format), ...(recordTrimmed ? { recordTrimmed } : {}) } : {}),
      // Only reproject mode produces provenance; keep/assign omit the field.
      ...(transformProvenance ? { provenance: transformProvenance } : {}),
    },
  };

  /** The .prj of a text file, or why the definition of its code cannot describe the coordinates. */
  function textSidecar(): { readonly prj?: string; readonly conflict: string | null } {
    if (mode === 'keep' && sourceCrs?.wkt) return { prj: sourceCrs.wkt, conflict: null };
    if (outEpsg == null) return { conflict: null };
    const inSourceCrs = mode === 'keep' || (mode === 'reproject' && !reprojectApplied);
    const conflict = inSourceCrs && sourceCrs ? epsgUnitConflict(outEpsg, statedXY(sourceCrs, lonLat)) : null;
    return { prj: conflict ? undefined : wktForEpsg(outEpsg) ?? undefined, conflict };
  }
  }
}

/** "a, b and c". */
function inWords(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** The start of a sentence, up to the name of the code, that says what a code given for a source with none replaces: the source's system, the base code of its projection, or its unit. */
function replacedBy(crs: SourceCrs | null, baseCode: number | null): string {
  if (crs !== null && (hasText(crs.wkt) || ownName(crs) !== null)) return `The file's own coordinate system (${crs.name}) is replaced by`;
  return baseCode === null ? 'The horizontal unit the source states is replaced by that of'
    : `EPSG:${baseCode}, the geographic CRS the source gives as the base of its projection, is replaced by`;
}

/** The status of a kept scan with no EPSG code: its coordinate system, and whether the file holds it. */
function uncodedStatus(crs: SourceCrs | null, format: ConvertOptions['format'], crsNotRead: boolean): string {
  const system = uncodedSystem(crs);
  if (typeof system === 'object') {
    if (format === 'las') return `${system.name} not written, LAS 1.2 records a CRS by EPSG code only`;
    return format === 'las14' && !isUsableWkt(crs?.wkt) ? `${system.name} not written, LAS 1.4 records a CRS as WKT only` : `kept ${system.name}, no EPSG code`;
  }
  switch (system) {
    case 'set-local': return 'local coordinates set in the Inspector, no CRS written';
    case 'set-unusable': return `the CRS set in the Inspector cannot be used: ${crs?.name}`;
    case 'not-identified': return "no horizontal CRS identified in the file's CRS record";
    default: return crsNotRead ? 'no CRS found, and the header counts more records than could be read' : 'no CRS recorded';
  }
}

/** The detail for `points` rounded coordinates; none when every one is written as held. */
function roundingDetails(points: number): LossDetail[] {
  return points > 0 ? [lossDetail(null, { fieldCode: 'coordinates.rounded', kind: 'quantised', level: 'info', count: points, remedy: 'keep-source' })] : [];
}

/** The origin the 32-bit positions are held about, in the written axes; null for computed coordinates. */
function heldFrame(cloud: PointCloud, rotated: boolean, reprojected: boolean): readonly [number, number, number] | null {
  const [x, y, z] = cloud.sourceOrigin;
  if (reprojected) return null;
  return rotated ? [x, -z, y] : [x, y, z];
}

/** How to keep the descriptions of classes an output writes no codes for. */
function descriptionRemedy(cloud: PointCloud, opts: ConvertOptions): LossRemedy {
  if (!cloud.classification) return 'keep-source';
  return opts.omitClassification ? omittedClassesRemedy(opts.format === 'xyz' || opts.format === 'asc') : 'use-las14';
}

/** What the points to be written leave out of the source, whatever the format. */
function sourceScopeDetails(cloud: PointCloud, opts: ConvertOptions): LossDetail[] {
  const out: LossDetail[] = [];
  out.push(...notIncludedDetails(opts.displaySample, truncationOf(opts.scopeBasis ?? cloud)));
  if (cloud.normals) out.push(lossDetail(null, { fieldCode: 'normals.omitted', kind: 'dropped', count: cloud.pointCount, remedy: 'keep-source' }));
  out.push(...channelGapDetails(cloud.metadata?.spectral?.channelGaps, cloud.pointCount, Boolean(cloud.normals), opts.format === 'xyz' || opts.format === 'asc'));
  const unconfirmed = cloud.metadata?.spectral?.validityUnconfirmed ?? [];
  if (unconfirmed.length > 0) {
    out.push(lossDetail(null, { fieldCode: 'extra-bytes.validity-unconfirmed', fieldNames: unconfirmed, kind: 'reinterpreted', count: null, certainty: 'pending', remedy: 'use-full-resolution' }));
  }
  return out;
}

/**
 * The class descriptions a write leaves out with no event: all of them when no
 * codes are written, which XYZ and ASC never do, else those of classes no point has.
 */
function descriptionDetails(cloud: PointCloud, opts: ConvertOptions, writesCodes: boolean, unused: readonly { readonly code: number }[]): LossDetail[] {
  if (!writesCodes) {
    return unwrittenDescriptions(cloud.metadata?.classLookup, descriptionRemedy(cloud, opts));
  }
  return unused.map((e) => lossDetail(null, {
    fieldCode: `classification.description.class-${e.code}`, kind: 'dropped', count: 1, countBasis: 'records', remedy: opts.format === 'las' ? 'use-las14' : 'keep-source',
  }));
}

/**
 * The declaration line for a LAS write (`io/olvDeclaration.ts`), as a list of
 * none or one. The class origin is declared for codes that are cleared,
 * derived, edited by hand or of unknown origin; the time fact when the source holds measured time
 * and every valid written value is 0, which a reader would otherwise take for
 * no time at all. `g` holds the Extra Bytes the file carries, `fromMask`
 * names the validity fields among them that hold flags written from the mask,
 * and `renamed` the source fields this write renamed.
 */
function lasDeclarationLines(cloud: PointCloud, g: GlobalPoints, opts: ConvertOptions, fromMask: readonly string[], renamed: readonly RenamedField[]): string[] {
  const prov = cloud.classificationProvenance;
  const withClasses = opts.omitClassification !== true && prov !== 'none' && g.classification !== undefined;
  const handEdited = opts.classesHandEdited ?? (prov === 'source' && opts.classesEdited === true);
  const line = olvDeclarationLine({
    ...(withClasses
      ? { classOrigin: { state: prov, method: cloud.derivedMethod, filled: cloud.classMark.filled === true, frameReplaced: cloud.derivedClassificationFrameInvalid, edited: cloud.classMark.edited === true || handEdited, originUnknown: prov === 'source' && cloud.classMark.originUnknown === true } }
      : {}),
    // The LAS intensity field holds the display store even when Extra Bytes
    // preserve a separate copy of the measured values.
    intensityNormalised: g.intensity != null && writesDisplayIntensity(cloud.metadata),
    gpsTimeMeasured: cloud.metadata?.spectral?.pointTime === true && g.gpsTime !== undefined
      && !holdsPointTime(g.gpsTime.subarray(0, g.count), g.attributeInvalid?.subarray(0, g.count), ATTR_TIME_INVALID)
      && writesMeasuredZeroTime(cloud, g, opts, fromMask),
    ...writtenValidityMeaning(cloud, g, opts, fromMask, renamed),
    // --- Selection history keys (sel-*) ---
    ...((): { selection?: InheritedSelection } => { const h = selectionHistory(cloud, g.count, opts); return h ? { selection: h } : {}; })(),
  });
  return line ? [line] : [];
}

/**
 * The source showed `gps_time_valid` is not a flag, so it says nothing about
 * the time, unless the field written in its place holds the mask's flags.
 */
function timeFlagNotFlag(cloud: PointCloud, fromMask: readonly string[]): boolean {
  return cloud.metadata?.spectral?.validityNotFlag?.includes(GPS_TIME_VALID_FIELD) === true && !fromMask.includes(GPS_TIME_VALID_FIELD);
}

/**
 * Some written point holds a time of 0 that is not marked invalid and that the
 * `gps_time_valid` field does not flag no-data. A no-data flag says the time
 * is not known, so it is not declared measured. A field the source showed not
 * to be a flag says nothing about the time.
 *
 * A LAS 1.2 write keeps neither the field nor the mask, so the declaration
 * would cover every written 0. It is left out there when any written 0 is
 * marked invalid or flagged no-data.
 */
function writesMeasuredZeroTime(cloud: PointCloud, g: GlobalPoints, opts: ConvertOptions, fromMask: readonly string[]): boolean {
  const time = g.gpsTime;
  const n = g.count;
  if (!time) return false;
  const noData = timeFlagNotFlag(cloud, fromMask) ? null : noDataTimeAt(g.extraBytes, g.extraBytesRecord, n);
  const marksTime = opts.format === 'las14';
  const mask = g.attributeInvalid;
  let measured = false;
  for (let i = 0; i < n; i++) {
    if (time[i] !== 0) continue;
    const unknown = (mask !== undefined && (mask[i] & ATTR_TIME_INVALID) !== 0) || (noData !== null && noData(i));
    if (!unknown) measured = true;
    else if (!marksTime) return false;
    if (measured && marksTime) return true;
  }
  return measured;
}

/**
 * The validity fields a LAS 1.4 write carries whose meaning is not a flag, or
 * not settled, for the source: named in the declaration so a reload does not
 * read kept values of only 0 and 1 as flags. Only fields the written Extra
 * Bytes declare are named, and not one whose first declaration, the one a
 * reader resolves, holds flags written from the mask. Source fields renamed
 * because they had a validity name and were not flags are named with their
 * new names, by this write or an earlier one, while the file still holds them.
 */
function writtenValidityMeaning(
  cloud: PointCloud, g: GlobalPoints, opts: ConvertOptions, fromMask: readonly string[], renamedNow: readonly RenamedField[],
): { validityNotFlag?: readonly string[]; validityUnconfirmed?: readonly string[]; validityRenamed?: readonly RenamedField[] } {
  const spectral = cloud.metadata?.spectral;
  if (opts.format !== 'las14' || !g.extraBytes || !g.extraBytesRecord || g.count <= 0 || g.extraBytes.length % g.count !== 0) return {};
  const names = extraBytesNames(g.extraBytesRecord);
  const renamed = [...(spectral?.validityRenamed ?? []), ...renamedNow].filter((r, k, all) => names.includes(r.to) && all.findIndex((o) => o.to === r.to) === k);
  const renamedPart = renamed.length > 0 ? { validityRenamed: renamed } : {};
  const columns = validityColumns(g.extraBytesRecord, g.extraBytes.length / g.count);
  if (!columns) return renamedPart;
  const declared = (f: string): boolean => !fromMask.includes(f) && (
    f === INTENSITY_VALID_FIELD ? columns.intensity !== null : f === RGB_VALID_FIELD ? columns.rgb !== null : f === GPS_TIME_VALID_FIELD && columns.time != null);
  const notFlag = (spectral?.validityNotFlag ?? []).filter(declared);
  const unconfirmed = (spectral?.validityUnconfirmed ?? []).filter(declared);
  return { ...(notFlag.length > 0 ? { validityNotFlag: notFlag } : {}), ...(unconfirmed.length > 0 ? { validityUnconfirmed: unconfirmed } : {}), ...renamedPart };
}

/**
 * The selection a converted file holds, in the form an OLV CSV states it
 * (`io/olvSelection.ts`): the earlier selection of a reopened file, a
 * truncated source, the display-sample or voxel-centroid subset, and the clip
 * or filter note, with the counts of the scan the points were taken from. The
 * same parts as the quick exporters (`io/exporters.ts`). Null when the file
 * holds its whole source.
 */
function selectionHistory(cloud: PointCloud, written: number, opts: ConvertOptions): InheritedSelection | null {
  const basis = opts.scopeBasis ?? cloud;
  const inherited = inheritedSelectionOf(basis);
  const text = [
    inherited ? inheritedSelectionText(inherited) : null,
    truncationOf(basis) ? pointBasisOfCloud(basis, null) : null,
    subsetLine(basis),
    opts.scopeNote ?? null,
  ].filter((l): l is string => l !== null && l !== '').map((l) => asciiFold(singleLine(l))).join('; ');
  return exportSelection(basis, written, text);
}

/** Source-file digest and CRS origin for this export's provenance, resolved off the main thread. */
export { resolveExportDigests } from '../export/exportDigests';

/**
 * The point-basis lines every converted file carries: the caller's own line, or
 * the cloud's own basis (a truncated file is named as such; a display sample
 * when `displaySample` is set or the cloud reads as strided). A cloud reopened
 * from an OLV CSV that held part of its source adds the earlier selection, so
 * the basis of this file and the history of its points are both stated.
 */
function pointBasisFor(cloud: PointCloud, opts: ConvertOptions): string[] {
  const inherited = inheritedSelectionOf(opts.scopeBasis ?? cloud);
  const history = inherited ? [inheritedSelectionLine(inherited)] : [];
  if (opts.pointBasis) return [opts.pointBasis, ...history];
  const sample = opts.displaySample;
  if (sample && !truncationOf(cloud)) return [pointBasisLine(false, sample.held, sample.source), ...history];
  return [pointBasisOfCloud(cloud, sample ? true : null), ...history];
}
