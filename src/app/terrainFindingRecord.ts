/**
 * terrainFindingRecord.ts: a note saved from a terrain inspection as a review
 * package record, or the reason it cannot be one.
 */
import { encodeAnalysisRecord, type AnalysisRecord } from '../review/analysisRecords';
import { analysisRecordLines } from '../review/analysisText';
import type { Annotation } from '../render/annotate/types';

export interface TerrainFindingOffer {
  readonly findingId: string;
  readonly unavailable: string | null;
  /** Call it only when `unavailable` is null. */
  readonly record: () => AnalysisRecord;
  /** The lines that state the record, or why a package cannot hold it. */
  readonly lines: () => readonly string[] | { readonly refused: string };
}

type Note = Pick<Annotation, 'id' | 'owner' | 'sourceRecord' | 'terrainFinding'>;

/** The package source a note was made on: the scan it names, or the only one. */
function sourceOf(note: Note, sourceIds: readonly string[]): string | null {
  const named = note.owner?.layerId;
  if (named !== undefined) return sourceIds.includes(named) ? named : null;
  return sourceIds.length === 1 ? sourceIds[0]! : null;
}

/** Why a package cannot hold the record, or null when it can. */
function unavailable(note: Note, sourceId: string | null): string | null {
  const { basis, scans } = note.terrainFinding!;
  if (note.sourceRecord !== undefined) return 'The open scan is not confirmed to be the one it was made on.';
  if (sourceId === null) return 'Its scan is not open.';
  if (basis === null) return 'The analysis did not record how many points it read.';
  return scans > 1 ? `Its terrain was made from ${scans} scans together, and a record names one scan.` : null;
}

/** One offer for each note that holds terrain data. */
export function terrainFindingOffers(notes: readonly Note[], sourceIds: readonly string[]): TerrainFindingOffer[] {
  return notes.filter((a) => a.terrainFinding).map((a, k) => {
    const { payload, basis, method, parametersSha256, warnings } = a.terrainFinding!;
    const sourceId = sourceOf(a, sourceIds);
    const record = (): AnalysisRecord => {
      if (sourceId === null || basis === null) throw new Error('The terrain record has no scan or no point counts.');
      return { id: `terrain-finding-${k + 1}`, kind: 'terrain-finding', version: 1, sourceId, findingId: a.id, basis, method, parametersSha256, warnings, payload };
    };
    return {
      findingId: a.id,
      unavailable: unavailable(a, sourceId),
      record,
      lines: () => {
        const r = record();
        const fits = encodeAnalysisRecord(r);
        return 'problem' in fits ? { refused: `${fits.problem[0]!.toUpperCase()}${fits.problem.slice(1)}.` } : analysisRecordLines(r);
      },
    };
  });
}
