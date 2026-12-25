/**
 * checkpointSummaryRecord.ts: the held checkpoint comparison as a review
 * package record, or the reason it cannot be one.
 */
import { basisOf, basisWarnings } from '../process/runRecord';
import { encodeAnalysisRecord, type AnalysisRecord } from '../review/analysisRecords';
import { analysisRecordLines } from '../review/analysisText';
import { CHECKPOINT_METHOD, comparisonIdentity, namedStrata, neutralStrata, summaryOf } from '../validation/checkpointExport';
import type { HeldCheckpointComparison } from './heldCheckpointComparison';

export interface CheckpointSummaryOffer {
  readonly unavailable: string | null;
  /** Stratum names the checkpoint file gives. */
  readonly strata: readonly string[];
  /** The record. Stratum names are written as stratum-1, stratum-2 unless `named`. */
  readonly record: (named: boolean) => AnalysisRecord;
  /** The lines that state the record, or why a package cannot hold it. */
  readonly lines: (named: boolean) => readonly string[] | { readonly refused: string };
}

/** Why a package cannot hold the record, or null when it can. */
function unavailable(sourceId: string | null, held: HeldCheckpointComparison): string | null {
  if (sourceId === null) return 'Its scan is not open.';
  if (held.analysedBasis === null) return 'The analysis did not record how many points it read.';
  const scans = held.analysedBasis.scanCount ?? 1;
  return scans > 1 ? `Its terrain was made from ${scans} scans together, and a record names one scan.` : null;
}

/** `sourceId` is the scan's ID in the package, or null when the scan is not one of its sources. */
export function checkpointSummaryOffer(held: HeldCheckpointComparison, sourceId: string | null): CheckpointSummaryOffer {
  const basis = held.analysedBasis;
  const made = new Map<boolean, AnalysisRecord>();
  const make = (named: boolean): AnalysisRecord => {
    if (sourceId === null || basis === null) throw new Error('The checkpoint summary has no scan or no point counts.');
    const frame = { sourceId, terrainId: held.terrainId(), crs: held.crs, unit: held.unit };
    const summary = summaryOf(held.comparison, frame);
    return {
      id: 'checkpoint-summary-1',
      kind: 'checkpoint-summary',
      version: 1,
      sourceId,
      basis: basisOf(basis),
      method: CHECKPOINT_METHOD,
      parametersSha256: comparisonIdentity(held.comparison, frame).parametersSha256,
      warnings: [...basisWarnings(basis), ...(held.unitNote ? [held.unitNote] : []), ...(held.sourceNote ? [held.sourceNote] : [])],
      payload: named ? summary : neutralStrata(summary),
    };
  };
  const record = (named: boolean): AnalysisRecord => {
    const hit = made.get(named) ?? make(named);
    made.set(named, hit);
    return hit;
  };
  const accuracy = held.comparison.summary.accuracy;
  const strata = accuracy.status === 'reported' ? accuracy.strata : [];
  return {
    unavailable: unavailable(sourceId, held),
    strata: namedStrata(strata),
    record,
    lines: (named) => {
      const r = record(named);
      const fits = encodeAnalysisRecord(r);
      if (!('problem' in fits)) return analysisRecordLines(r);
      const advice = fits.tooLarge && strata.length > 1
        ? ` The checkpoint file has ${strata.length.toLocaleString('en-US')} strata: compare again with no stratum column, or with fewer strata.`
        : '';
      return { refused: `${fits.problem[0]!.toUpperCase()}${fits.problem.slice(1)}.${advice}` };
    },
  };
}
