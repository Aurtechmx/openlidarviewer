/**
 * packageComparison.ts: freeze a two-epoch comparison into a review package.
 *
 * The section records what the Compare run produced, not a new computation:
 * the two sources in epoch order, the applied level of detection, coverage,
 * the thresholded and raw quantities, and the run's own result lines. A
 * change map image and, when the run produced one, the georeferenced
 * difference raster travel with it.
 *
 * Quantities are withheld whenever the comparison withheld them (frames not
 * confirmed, a measured grid defect, an unknown linear unit, a geographic
 * grid). Uncertainty is "quantified" only when every term of the level of
 * detection was known; otherwise it is "unquantified" and lists what is missing.
 *
 * When the user removed the stable-ground offset before packaging, the held
 * comparison is the corrected one: its quantities, change map and raster come
 * from the corrected grid and `verticalCorrection` records the offset. Without
 * it the package carries the comparison as computed and no such field.
 */
import type { EpochComparison } from '../terrain/change/compareDtms';
import { encodePng } from '../export/sheetKit/png';
import type { PackageFile } from './buildPackage';
import { STABLE_GROUND_MIN_CELLS, stableGroundLines, type StableGroundCheck } from '../terrain/change/stableGround';
import { methodRef, methodTag } from '../science/methodRegistry';
import { verticalCorrectionLines, type VerticalCorrection } from '../terrain/change/propagatedLod';
import { acquisitionOrderLines, type AcquisitionOrder, type ScanTime } from '../terrain/change/acquisitionOrder';

export const COMPARISON_FORMAT = 'olv-review-comparison';
export const COMPARISON_VERSION = 1;

export interface ComparisonEpoch {
  readonly sourceId: string;
  readonly name: string;
  /** ISO date the author gave for the acquisition, or null when none was given. */
  readonly acquired: string | null;
}

export interface ComparisonSectionInput {
  readonly before: ComparisonEpoch;
  readonly after: ComparisonEpoch;
  readonly comparison: EpochComparison;
  /** Horizontal grid unit in metres (1 for a metre CRS). */
  readonly horizontalUnitToMetres: number;
  /** The Compare panel's result lines, as shown. */
  readonly resultLines: readonly string[];
  /** The difference raster files, when the run produced them. */
  readonly raster?: { readonly stem: string; readonly asc: string; readonly sidecars: readonly { readonly suffix: string; readonly text: string }[] };
  /** Saved views showing each epoch with one camera, extent and elevation scale. */
  readonly beforeViewId?: string;
  readonly afterViewId?: string;
  /** The diagnostic stable-ground check, when the run had a Keep-inside clip box. */
  readonly stableGround?: StableGroundCheck;
  /** Each scan's recording dates from its point times, and whether Before was recorded first. */
  readonly acquisitionOrder?: AcquisitionOrder;
}

/** UTC calendar days (YYYY-MM-DD) a scan's points were recorded on, from their GPS time. */
export interface ComparisonRecordedDays {
  readonly firstDay: string;
  readonly lastDay: string;
}

/**
 * Whether the scan chosen as Before was recorded first, from the point GPS
 * time. `reversed`: the Before scan's median point time is later, so gains and
 * losses are reversed relative to the survey dates. Nothing was swapped.
 */
export interface ComparisonSurveyOrder {
  readonly status: 'in-order' | 'same-time' | 'reversed' | 'not-checked';
  /** Null when the scan gives no date (no GPS time, or GPS week time). */
  readonly beforeRecorded: ComparisonRecordedDays | null;
  readonly afterRecorded: ComparisonRecordedDays | null;
  readonly lines: readonly string[];
}

/**
 * The stable-ground check as packaged. Figures are metres, after minus
 * before, over the cells inside the marked area measured in both epochs, read
 * from the difference before any correction; null when the check gave none
 * ('too-few' or 'withheld'). Whether its median was removed from the
 * comparison is recorded by {@link ComparisonVerticalCorrection}.
 */
export interface ComparisonStableGround {
  /** The method and version that produced the figures, `id@version`. */
  readonly method: string;
  readonly status: 'figures' | 'too-few' | 'withheld';
  /** Plan rectangle the user marked as stable, in the scans' source coordinates. */
  readonly area: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly cells: number | null;
  readonly minCells: number;
  readonly medianM: number | null;
  readonly nmadM: number | null;
  readonly meanM: number | null;
  readonly beyondLevelOfDetection: boolean | null;
  readonly lines: readonly string[];
}

/**
 * The stable-ground offset the user removed before packaging. Present only
 * when the correction was applied; a package without it carries the
 * comparison as computed.
 */
export interface ComparisonVerticalCorrection {
  /** The method and version that applied it, `id@version`. */
  readonly method: string;
  /** Metres subtracted from every compared cell's after-minus-before difference. */
  readonly offsetM: number;
  /** Cells marked stable, measured in both epochs, from which the median came. */
  readonly cells: number;
  /** Plan rectangle the user marked as stable, in the scans' source coordinates. */
  readonly area: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly lines: readonly string[];
}

export interface ComparisonQuantities {
  readonly gainM3: number;
  readonly lossM3: number;
  /** Net over every comparable cell, no threshold. */
  readonly rawNetM3: number;
  /** Net over cells above the level of detection only. */
  readonly thresholdedNetM3: number;
  readonly areaAboveLodFraction: number;
  readonly maxGainM: number;
  readonly maxLossM: number;
}

export interface ComparisonSummary {
  readonly format: typeof COMPARISON_FORMAT;
  readonly version: number;
  readonly signConvention: string;
  readonly before: ComparisonEpoch;
  readonly after: ComparisonEpoch;
  readonly coregistered: boolean;
  readonly notes: readonly string[];
  readonly levelOfDetection: {
    readonly valueM: number;
    readonly basis: string;
    readonly missingTerms: readonly string[];
    readonly defaultFloor: boolean;
  };
  readonly coverage: {
    readonly cells: number;
    readonly comparable: number;
    readonly comparableFraction: number;
    readonly comparableAreaM2: number | null;
    /** Null when the grid spacing has no length in metres (degrees, or an unknown horizontal unit). */
    readonly cellSizeM: number | null;
  };
  readonly quantities: ComparisonQuantities | null;
  readonly quantitiesWithheld: string | null;
  readonly uncertainty:
    | { readonly status: 'quantified'; readonly cellSigmaM: number }
    | { readonly status: 'unquantified'; readonly missingTerms: readonly string[] };
  readonly changeMap: { readonly path: string; readonly legend: readonly { readonly label: string; readonly rgba: readonly number[] }[] };
  readonly differenceRaster: string | null;
  readonly beforeViewId: string | null;
  readonly afterViewId: string | null;
  readonly resultLines: readonly string[];
  /** Present only when the run had a stable-ground check; older packages have none. */
  readonly stableGround?: ComparisonStableGround;
  /** Present only when the user removed the stable-ground offset before packaging. */
  readonly verticalCorrection?: ComparisonVerticalCorrection;
  /** Present when the run read the scans' point times; older packages have none. */
  readonly surveyOrder?: ComparisonSurveyOrder;
}

export interface ComparisonSection {
  readonly files: PackageFile[];
  readonly summary: ComparisonSummary;
  readonly summaryPath: string;
}

/** Why the comparison's quantities are not stated, or null when they are. */
export function withheldReason(c: EpochComparison): string | null {
  if (c.frameIncompatible) return 'The two scans are in different coordinate frames.';
  if (c.gridMisaligned) return 'The two surfaces are not on one grid.';
  if (c.horizontalUnitUnknown) return 'The horizontal linear unit is not known.';
  if (c.volumesComputable === false) return 'The grid is in degrees, so areas and volumes cannot be stated in metres.';
  if (!c.coregistered) return 'The two scans could not be confirmed to share one frame.';
  if (c.result.stats.comparable === 0) return 'No cell has heights in both scans.';
  return null;
}

const NO_CHANGE: readonly number[] = [190, 190, 190, 255];
const GAIN = [
  [158, 202, 225, 255],
  [66, 146, 198, 255],
  [8, 69, 148, 255],
] as const;
const LOSS = [
  [253, 174, 107, 255],
  [230, 85, 13, 255],
  [140, 45, 4, 255],
] as const;

/** Legend of the change map: grey within the level of detection, three steps each way by multiples of it. */
export function changeMapLegend(lodM: number): { label: string; rgba: readonly number[] }[] {
  const m = (k: number) => `${(k * lodM).toFixed(3)} m`;
  return [
    { label: `Loss beyond ${m(4)}`, rgba: LOSS[2] },
    { label: `Loss ${m(2)} to ${m(4)}`, rgba: LOSS[1] },
    { label: `Loss ${m(1)} to ${m(2)}`, rgba: LOSS[0] },
    { label: `Within ±${m(1)} (no detectable change)`, rgba: NO_CHANGE },
    { label: `Gain ${m(1)} to ${m(2)}`, rgba: GAIN[0] },
    { label: `Gain ${m(2)} to ${m(4)}`, rgba: GAIN[1] },
    { label: `Gain beyond ${m(4)}`, rgba: GAIN[2] },
    { label: 'No height in one or both scans', rgba: [0, 0, 0, 0] },
  ];
}

/** Change map pixels, north row first, from a south-row-first difference grid in metres. */
/**
 * `classes` (the comparison's own -1 / 0 / +1 per cell) decides the colour when
 * given: the stored difference is Float32, and a value at the threshold can
 * round across it. The stored magnitude still picks the shade.
 */
export function changeMapRgba(diff: Float32Array, width: number, height: number, lodM: number, classes?: Int8Array): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let r = 0; r < height; r++) {
    const src = (height - 1 - r) * width;
    for (let c = 0; c < width; c++) {
      const v = diff[src + c]!;
      let rgba: readonly number[];
      if (!Number.isFinite(v)) rgba = [0, 0, 0, 0];
      else {
        const a = Math.abs(v);
        const cls = classes === undefined ? (a <= lodM ? 0 : Math.sign(v)) : classes[src + c]!;
        if (cls === 0) rgba = NO_CHANGE;
        else {
          const step = a <= 2 * lodM ? 0 : a <= 4 * lodM ? 1 : 2;
          rgba = cls > 0 ? GAIN[step] : LOSS[step];
        }
      }
      out.set(rgba, (r * width + c) * 4);
    }
  }
  return out;
}

const enc = (s: string) => new TextEncoder().encode(s);

/** The packaged form of a stable-ground check. `applied`: its median was removed from the comparison. */
export function stableGroundSummary(check: StableGroundCheck, applied = false): ComparisonStableGround {
  const { minX, minY, maxX, maxY } = check.area;
  const figures = check.status === 'figures' ? check : null;
  return {
    method: methodTag(methodRef('olv.change.stable-ground-offset')),
    status: check.status,
    area: { minX, minY, maxX, maxY },
    cells: check.status === 'withheld' ? null : check.cells,
    minCells: check.status === 'too-few' ? check.minCells : STABLE_GROUND_MIN_CELLS,
    medianM: figures ? figures.medianM : null,
    nmadM: figures ? figures.nmadM : null,
    meanM: figures ? figures.meanM : null,
    beyondLevelOfDetection: figures ? figures.beyondLevelOfDetection : null,
    lines: stableGroundLines(check, undefined, { applied }),
  };
}

/** The packaged form of a removed stable-ground offset. */
export function verticalCorrectionSummary(vc: VerticalCorrection): ComparisonVerticalCorrection {
  const { minX, minY, maxX, maxY } = vc.area;
  return {
    method: methodTag(methodRef('olv.change.stable-ground-correction')),
    offsetM: vc.offsetM,
    cells: vc.cells,
    area: { minX, minY, maxX, maxY },
    lines: verticalCorrectionLines(vc),
  };
}

const recordedDays = (t: ScanTime): ComparisonRecordedDays | null => (t.ok ? { firstDay: t.span.firstDay, lastDay: t.span.lastDay } : null);

/** The packaged form of the survey order check. */
export function surveyOrderSummary(o: AcquisitionOrder): ComparisonSurveyOrder {
  return { status: o.status, beforeRecorded: recordedDays(o.before), afterRecorded: recordedDays(o.after), lines: acquisitionOrderLines(o) };
}

export async function buildComparisonSection(input: ComparisonSectionInput): Promise<ComparisonSection> {
  const c = input.comparison;
  const s = c.result.stats;
  const lod = c.levelOfDetection;
  const withheld = withheldReason(c);
  const unit = input.horizontalUnitToMetres;
  const cellAreaM2 = (c.result.cellSizeM * unit) ** 2;
  const mapPath = 'comparison/change-map.png';
  const png = await encodePng(changeMapRgba(c.result.diff, c.result.width, c.result.height, lod.valueM, c.result.classes), c.result.width, c.result.height);
  const files: PackageFile[] = [{ path: mapPath, type: 'comparison', mediaType: 'image/png', bytes: png }];
  let rasterPath: string | null = null;
  if (input.raster && withheld === null) {
    rasterPath = `comparison/${input.raster.stem}.asc`;
    files.push({ path: rasterPath, type: 'comparison', mediaType: 'text/plain', bytes: enc(input.raster.asc) });
    for (const sc of input.raster.sidecars) {
      files.push({ path: `comparison/${input.raster.stem}${sc.suffix}`, type: 'comparison', mediaType: 'text/plain', bytes: enc(sc.text) });
    }
  }
  const quantified = lod.basis === 'propagated' && lod.missing.length === 0;
  const summary: ComparisonSummary = {
    format: COMPARISON_FORMAT,
    version: COMPARISON_VERSION,
    signConvention: 'After minus before. A positive value is a gain in height, a negative value a loss.',
    before: input.before,
    after: input.after,
    coregistered: c.coregistered,
    notes: [...c.coregistrationNotes, ...c.result.warnings],
    levelOfDetection: { valueM: lod.valueM, basis: lod.basis, missingTerms: [...lod.missing], defaultFloor: lod.floorApplied },
    coverage: {
      cells: s.cells,
      comparable: s.comparable,
      comparableFraction: s.cells > 0 ? s.comparable / s.cells : 0,
      comparableAreaM2: withheld === null ? s.comparable * cellAreaM2 : null,
      cellSizeM: c.volumesComputable === false || c.horizontalUnitUnknown ? null : c.result.cellSizeM * unit,
    },
    quantities:
      withheld === null
        ? {
            gainM3: s.gainVolumeM3,
            lossM3: s.lossVolumeM3,
            rawNetM3: s.rawNetVolumeM3,
            thresholdedNetM3: s.netVolumeM3,
            areaAboveLodFraction: s.areaAboveLoDFraction,
            maxGainM: s.maxGainM,
            maxLossM: s.maxLossM,
          }
        : null,
    quantitiesWithheld: withheld,
    uncertainty: quantified ? { status: 'quantified', cellSigmaM: lod.cellSigmaM } : { status: 'unquantified', missingTerms: lod.missing.length > 0 ? [...lod.missing] : [lod.basis] },
    changeMap: { path: mapPath, legend: changeMapLegend(lod.valueM) },
    differenceRaster: rasterPath,
    beforeViewId: input.beforeViewId ?? null,
    afterViewId: input.afterViewId ?? null,
    resultLines: [...input.resultLines],
    ...(input.stableGround ? { stableGround: stableGroundSummary(input.stableGround, !!c.verticalCorrection) } : {}),
    ...(c.verticalCorrection ? { verticalCorrection: verticalCorrectionSummary(c.verticalCorrection) } : {}),
    ...(input.acquisitionOrder ? { surveyOrder: surveyOrderSummary(input.acquisitionOrder) } : {}),
  };
  const summaryPath = 'comparison/summary.json';
  files.unshift({ path: summaryPath, type: 'comparison', mediaType: 'application/json', bytes: enc(JSON.stringify(summary, null, 2) + '\n') });
  return { files, summary, summaryPath };
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const txt = (v: unknown, max = 2000): v is string => typeof v === 'string' && v.length <= max;
const txts = (v: unknown, n = 50): v is string[] => Array.isArray(v) && v.length <= n && v.every((x) => txt(x));
const optTxt = (v: unknown): boolean => v === null || txt(v, 300);

/** A packaged comparison summary with every field the review screen reads checked, or null. */
export function parseComparisonSummary(raw: unknown): ComparisonSummary | null {
  if (!isRec(raw) || raw.format !== COMPARISON_FORMAT || raw.version !== COMPARISON_VERSION) return null;
  const epochOk = (e: unknown) => isRec(e) && txt(e.sourceId, 200) && txt(e.name, 300) && (e.acquired === null || txt(e.acquired, 40));
  if (!txt(raw.signConvention) || !epochOk(raw.before) || !epochOk(raw.after) || typeof raw.coregistered !== 'boolean' || !txts(raw.notes)) return null;
  const lod = raw.levelOfDetection;
  if (!isRec(lod) || !fin(lod.valueM) || !txt(lod.basis, 300) || !txts(lod.missingTerms) || typeof lod.defaultFloor !== 'boolean') return null;
  const cov = raw.coverage;
  if (!isRec(cov) || !fin(cov.cells) || !fin(cov.comparable) || !fin(cov.comparableFraction) || !(cov.comparableAreaM2 === null || fin(cov.comparableAreaM2)) || !(cov.cellSizeM === null || fin(cov.cellSizeM))) return null;
  if (!Number.isSafeInteger(cov.cells) || !Number.isSafeInteger(cov.comparable) ||
      cov.comparable < 0 || cov.comparable > cov.cells ||
      cov.comparableFraction < 0 || cov.comparableFraction > 1) return null;
  const q = raw.quantities;
  if (q !== null && !(isRec(q) && ['gainM3', 'lossM3', 'rawNetM3', 'thresholdedNetM3', 'areaAboveLodFraction', 'maxGainM', 'maxLossM'].every((k) => fin(q[k])))) return null;
  if (!(raw.quantitiesWithheld === null || txt(raw.quantitiesWithheld))) return null;
  const u = raw.uncertainty;
  if (!isRec(u) || !((u.status === 'quantified' && fin(u.cellSigmaM)) || (u.status === 'unquantified' && txts(u.missingTerms)))) return null;
  const cm = raw.changeMap;
  const byte = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 255;
  if (!isRec(cm) || !txt(cm.path, 500) || !Array.isArray(cm.legend) || cm.legend.length > 20) return null;
  if (!cm.legend.every((l) => isRec(l) && txt(l.label, 200) && Array.isArray(l.rgba) && (l.rgba.length === 3 || l.rgba.length === 4) && l.rgba.every(byte))) return null;
  if (!optTxt(raw.differenceRaster) || !optTxt(raw.beforeViewId) || !optTxt(raw.afterViewId) || !txts(raw.resultLines)) return null;
  if (raw.stableGround !== undefined && !stableGroundOk(raw.stableGround)) return null;
  if (raw.surveyOrder !== undefined && !surveyOrderOk(raw.surveyOrder)) return null;
  if (raw.verticalCorrection !== undefined && !verticalCorrectionOk(raw.verticalCorrection)) return null;
  // Earlier summaries can omit either optional record. Where both are
  // present the applied offset must describe the recorded stable area.
  const correction = raw.verticalCorrection;
  const check = raw.stableGround;
  if (isRec(correction)) {
    if (!Number.isSafeInteger(correction.cells) || !fin(correction.cells) || correction.cells > cov.comparable) return null;
    if (isRec(check)) {
      if (check.status !== 'figures' || correction.offsetM !== check.medianM || correction.cells !== check.cells ||
          !fin(check.minCells) || correction.cells < check.minCells) return null;
      const from = check.area, to = correction.area;
      if (!isRec(from) || !isRec(to) || ['minX', 'minY', 'maxX', 'maxY'].some(k => from[k] !== to[k])) return null;
    }
  }
  return raw as unknown as ComparisonSummary;
}

/** A real calendar day written YYYY-MM-DD. */
function isoDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(v);
}

/** A packaged survey order check with every field the review screen reads checked. */
function surveyOrderOk(v: unknown): boolean {
  if (!isRec(v) || !['in-order', 'same-time', 'reversed', 'not-checked'].includes(v.status as string)) return false;
  const daysOk = (d: unknown) => d === null || (isRec(d) && isoDay(d.firstDay) && isoDay(d.lastDay) && d.firstDay <= d.lastDay);
  if (!daysOk(v.beforeRecorded) || !daysOk(v.afterRecorded)) return false;
  if (v.status !== 'not-checked' && (v.beforeRecorded === null || v.afterRecorded === null)) return false;
  if (v.status === 'not-checked' && v.beforeRecorded !== null && v.afterRecorded !== null) return false;
  return txts(v.lines, 6);
}

/** A packaged stable-ground check with every field the review screen reads checked. */
function stableGroundOk(v: unknown): boolean {
  if (!isRec(v) || !txt(v.method, 200) || !['figures', 'too-few', 'withheld'].includes(v.status as string)) return false;
  const a = v.area;
  if (!isRec(a) || !['minX', 'minY', 'maxX', 'maxY'].every((k) => fin(a[k]))) return false;
  const optFin = (x: unknown) => x === null || fin(x);
  if (!optFin(v.cells) || !fin(v.minCells) || !optFin(v.medianM) || !optFin(v.nmadM) || !optFin(v.meanM)) return false;
  if (!(v.beyondLevelOfDetection === null || typeof v.beyondLevelOfDetection === 'boolean')) return false;
  if (v.status === 'figures' && !(fin(v.medianM) && fin(v.nmadM) && fin(v.meanM) && typeof v.beyondLevelOfDetection === 'boolean')) return false;
  return txts(v.lines, 10);
}

/** A packaged vertical correction with every field the review screen reads checked. */
function verticalCorrectionOk(v: unknown): boolean {
  if (!isRec(v) || !txt(v.method, 200) || !fin(v.offsetM) || !fin(v.cells) || (v.cells as number) < 1) return false;
  const a = v.area;
  if (!isRec(a) || !['minX', 'minY', 'maxX', 'maxY'].every((k) => fin(a[k]))) return false;
  return txts(v.lines, 10);
}
