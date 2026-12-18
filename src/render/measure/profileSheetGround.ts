/**
 * profileSheetGround.ts: the profile's ground comparison as technical notes on
 * the sheet, in Classic, Light and Dark alike.
 *
 * Only a comparison the Profile Workbench still holds for this profile reaches
 * here; the caller leaves it out when it was taken down or never made. The
 * spans by station stay in the returns export.
 */
import { CANDIDATE_NOTE, DIFFERENCE_LABEL, groundResultRows, type GroundComparison, type GroundUnits } from './groundComparisonDisplay';

/** The sheet input's ground comparison slot. */
export interface ProfileGroundSheetInput {
  /** A current ground comparison of this profile, or absent. */
  readonly groundComparison?: GroundComparison | null;
}

type NoteRow = { item: string; value: string; remark: string; limit: boolean };

/** The comparison's summary rows: difference, stations, both methods, provider and how to read it. */
export function groundComparisonNoteRows(c: GroundComparison | null | undefined, u?: GroundUnits): NoteRow[] {
  if (!c) return [];
  const n = (v: number): string => v.toLocaleString('en-US');
  return [
    {
      item: `Ground difference (${DIFFERENCE_LABEL})`, value: groundResultRows(c, u)[0]!.value, limit: false,
      remark: 'From the ground comparison in the Profile Workbench, on the same returns and grid. Spans by station are in the returns export.',
    },
    {
      item: 'Publisher ground', value: `class 2 returns as stored in ${c.scanName}, ${n(c.publisherReturns)} of ${n(c.returns)}`, limit: false,
      remark: 'The classification the file carries, read as it is.',
    },
    {
      item: 'OLV ground', value: `SMRF without class labels, ${n(c.olvReturns)} of ${n(c.returns)}`, limit: false,
      remark: 'The filter settings are listed in the returns export.',
    },
    {
      item: 'Ground data provider', value: c.provider ? `Recorded credit: ${c.provider}` : 'not recorded for this file', limit: c.provider == null,
      remark: 'Who supplied the scan, as the file records it.',
    },
    { item: 'Reading the ground comparison', value: 'Candidate only', remark: CANDIDATE_NOTE, limit: true },
  ];
}
