/**
 * zoneSummaryRecord.ts: the held zone summary as a review package record, or
 * the reason it cannot be one.
 */
import { basisOf, basisWarnings, parametersSha256 } from '../process/runRecord';
import type { ClosedSchema } from '../process/closedSchema';
import { encodeAnalysisRecord, type AnalysisRecord } from '../review/analysisRecords';
import { analysisRecordLines } from '../review/analysisText';
import { ZONE_SUMMARY_METHOD } from '../terrain/ground/zoneSummary';
import type { HeldZoneSummary } from './heldZoneSummary';

export interface ZoneSummaryOffer {
  readonly unavailable: string | null;
  readonly record: () => AnalysisRecord;
  /** The lines that state the record, or why a package cannot hold it. */
  readonly lines: () => readonly string[] | { readonly refused: string };
}

const SETTINGS: ClosedSchema = {
  type: 'record',
  fields: { rule: { type: 'text', max: 60 }, edgeTolerance: { type: 'number', min: 0 }, cellSize: { type: 'number', above: 0 } },
};

/** `sourceId` is the scan's ID in the package, or null when the scan is not one of its sources. */
export function zoneSummaryOffer(held: HeldZoneSummary, sourceId: string | null): ZoneSummaryOffer {
  let made: AnalysisRecord | null = null;
  const record = (): AnalysisRecord => {
    if (sourceId === null) throw new Error('The zone summary has no scan.');
    return (made ??= {
      id: 'zone-summary-1',
      kind: 'zone-summary',
      version: 1,
      sourceId,
      basis: basisOf(held.analysedBasis),
      method: ZONE_SUMMARY_METHOD,
      parametersSha256: parametersSha256(SETTINGS, { ...held.settings }),
      warnings: [...basisWarnings(held.analysedBasis), ...(held.unitNote ? [held.unitNote] : [])],
      payload: held.payload,
    });
  };
  return {
    unavailable: sourceId === null ? 'Its scan is not open.' : null,
    record,
    lines: () => {
      const r = record();
      const fits = encodeAnalysisRecord(r);
      return 'problem' in fits ? { refused: `${fits.problem[0]!.toUpperCase()}${fits.problem.slice(1)}.` } : analysisRecordLines(r);
    },
  };
}
