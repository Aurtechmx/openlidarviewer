/**
 * lossReport.ts: the optional `conversion-losses.json` beside a conversion.
 *
 * It lists, per source file, the settings of the request, every change with
 * its field, count and certainty, which opt-in allowed it, and what became of
 * the file. The entries come from the list the conversion ended with, so they
 * hold what the record inside the file had no room for.
 *
 * Version 1. Pure data. No DOM, no I/O.
 */

import { singleLine } from '../export/safeText';
import type { LossDetail } from './lossDetails';
import type { LossBlock } from './lossPolicy';
import { lossLabel, LOSS_NOT_ASSESSED } from './lossText';
import { CONVERT_FORMATS, type ConvertOptions, type ConvertReport, type LasCompression } from './types';

export const LOSS_REPORT_FORMAT = 'olv-conversion-losses';
export const LOSS_REPORT_VERSION = 1;
export const LOSS_REPORT_FILENAME = 'conversion-losses.json';
/** The label of the control that saves it. */
export const LOSS_REPORT_OPT_IN = `Save ${LOSS_REPORT_FILENAME}`;

/** The request flags that allow a loss, by the events they allow. */
const APPROVALS = {
  allowLegacyClassWrap: /^class-wrap$/,
  allowLegacyReturnClamp: /^return-clamp$/,
  allowLegacyAcquisitionLoss: /^(scan-angle-clipped|scanner-channel-dropped)$/,
  allowLegacyClassReinterpretation: /^class-meaning-/,
  allowLegacyOverlapDrop: /^overlap-dropped$/,
  allowSpectralLoss: /^spectral-reduced$/,
} as const;
type ApprovalFlag = keyof typeof APPROVALS;
const FLAGS = Object.keys(APPROVALS) as ApprovalFlag[];

/** The opt-in that allows a detail, or null when it needs none. */
export function approvalFlagOf(d: Pick<LossDetail, 'eventId' | 'requiresApproval'>): ApprovalFlag | null {
  return d.requiresApproval && d.eventId ? FLAGS.find((f) => APPROVALS[f].test(d.eventId!)) ?? null : null;
}

type LossReportEntry = LossDetail & {
  readonly label: string;
  readonly approval: 'not-needed' | 'allowed' | 'not-allowed';
};

/** What became of one source file. */
export type LossOutcome = 'written' | 'withheld' | 'not-written';

export interface LossReportFile {
  readonly source: { readonly name: string; readonly sha256: string | null; readonly points: number | null; readonly scope: string };
  readonly target: {
    readonly format: string;
    readonly compression: LasCompression;
    readonly crsMode: string;
    /** The code the source coordinates were read in; null when the file has none, or was not read. */
    readonly sourceEpsg: number | null;
    /** The code of the request; null when the source system is kept. */
    readonly targetEpsg: number | null;
    readonly axisHandling: string;
    readonly asciiDecimals: number | null;
    readonly classification: 'as held' | 'left out';
  };
  readonly outcome: LossOutcome;
  readonly output: { readonly name: string; readonly bytes: number; readonly points: number } | null;
  readonly stopOnLoss: boolean;
  /** The opt-ins of the request. */
  readonly approvals: Readonly<Record<ApprovalFlag, boolean>>;
  /** Every change, in the order of the events in the file; empty when the conversion ended before it could list them. */
  readonly entries: readonly LossReportEntry[];
  /** True when `entries` is the full list the conversion ended with. */
  readonly entriesComplete: boolean;
  readonly withheldFor: readonly LossBlock[];
  /** Why no file was written, as the panel says it. */
  readonly message: string | null;
  /** The text record inside a LAS output: lines left out of it for want of room. */
  readonly record: { readonly trimmed: boolean; readonly eventsOmitted: number };
}

export interface LossReport {
  readonly format: typeof LOSS_REPORT_FORMAT;
  readonly version: typeof LOSS_REPORT_VERSION;
  readonly createdAt: string;
  readonly files: readonly LossReportFile[];
  readonly countNote: string;
  readonly notAssessed: readonly string[];
}

/** Said beside every list: the counts of two fields can name the same point. */
export const LOSS_COUNT_NOTE = 'Counts are per field. One point can be counted in several of them.';

export interface LossReportInput {
  readonly report: ConvertReport;
  readonly options: Pick<ConvertOptions, 'format' | 'crsMode' | 'targetEpsg' | 'axisHandling' | 'asciiPrecision' | 'omitClassification' | 'lossPolicy' | ApprovalFlag>;
  readonly compression: LasCompression;
  readonly sha256: string | null;
  /** Which points of the source the request covers, in words. */
  readonly scope: string;
  /** The points the converter was given; null when the source was not read. */
  readonly sourcePoints: number | null;
  readonly file: { readonly filename: string; readonly bytes: Uint8Array } | null;
}

/** The last path segment of a source name, on one line. */
function sourceName(name: string): string {
  return singleLine(name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1));
}

export function lossReportFile(input: LossReportInput): LossReportFile {
  const { report, options, file } = input;
  const crsMode = options.crsMode ?? 'keep';
  const las = options.format === 'las' || options.format === 'las14';
  const approvals = Object.fromEntries(FLAGS.map((f) => [f, options[f] === true])) as Record<ApprovalFlag, boolean>;
  const error = report.log.findLast((l) => l.level === 'error')?.message ?? null;
  const unwritten = report.withheld ? 'withheld' : 'not-written';
  const approvalOf = (d: LossDetail): LossReportFile['entries'][number]['approval'] => {
    if (!d.requiresApproval) return 'not-needed';
    const flag = approvalFlagOf(d);
    return flag && approvals[flag] ? 'allowed' : 'not-allowed';
  };
  return {
    source: { name: sourceName(report.source), sha256: input.sha256, points: input.sourcePoints, scope: singleLine(input.scope) },
    target: {
      format: CONVERT_FORMATS[options.format].label,
      compression: las ? input.compression : 'none',
      crsMode,
      sourceEpsg: report.sourceEpsg ?? null,
      targetEpsg: crsMode === 'keep' ? null : options.targetEpsg ?? null,
      axisHandling: options.axisHandling ?? 'preserve',
      asciiDecimals: las ? null : options.asciiPrecision ?? 3,
      classification: options.omitClassification === true ? 'left out' : 'as held',
    },
    outcome: file ? 'written' : unwritten,
    output: file ? { name: file.filename, bytes: file.bytes.byteLength, points: report.pointCount } : null,
    stopOnLoss: options.lossPolicy?.strict === true,
    approvals,
    entries: (report.losses ?? []).map((d) => ({ ...d, label: lossLabel(d.fieldCode), approval: approvalOf(d) })),
    entriesComplete: report.losses !== undefined,
    withheldFor: report.withheld ?? [],
    message: file ? null : error,
    record: { trimmed: report.recordTrimmed !== undefined, eventsOmitted: report.recordTrimmed?.eventsOmitted ?? 0 },
  };
}

/** The companion file, ready to download. */
export function lossReportJson(files: readonly LossReportFile[], createdAt: Date): { filename: string; mime: string; bytes: Uint8Array } {
  const report: LossReport = {
    format: LOSS_REPORT_FORMAT, version: LOSS_REPORT_VERSION, createdAt: createdAt.toISOString(), files,
    countNote: LOSS_COUNT_NOTE, notAssessed: LOSS_NOT_ASSESSED,
  };
  return { filename: LOSS_REPORT_FILENAME, mime: 'application/json', bytes: new TextEncoder().encode(`${JSON.stringify(report, null, 2)}\n`) };
}
