/**
 * heldZoneSummary.ts: the last complete zone summary, kept so a review package
 * or a report series can include it. It is dropped when its scan or the
 * terrain it was made on stops being the one on screen.
 */
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import type { AnalysedBasis } from '../terrain/export/analysedBasis';
import type { ZoneSummaryPayload } from '../terrain/export/zoneSummaryPayload';
import { heldResult } from './heldResult';

export interface HeldZoneSummary {
  /** The boundary's name. */
  readonly name: string;
  readonly payload: ZoneSummaryPayload;
  /** Set when the scan states no height unit: the unit its heights were taken in. */
  readonly unitNote?: string;
  readonly analysedBasis: AnalysedBasis;
  /** The boundary, in the terrain grid's frame. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  /** How cells were tested against the boundary, and the width of a cell. */
  readonly settings: { readonly rule: string; readonly edgeTolerance: number; readonly cellSize: number };
  /** The terrain result the cells belong to. */
  readonly result: AnalyseContoursResult;
  /** The viewer's ID of the scan. */
  readonly layerId: string;
  readonly isStale: () => boolean;
}

const last = heldResult<HeldZoneSummary>();

/** Hold a summary in place of the one before. */
export const holdZoneSummary = last.hold;

/** The held summary, or null when there is none for the terrain on screen. */
export const heldZoneSummary = last.current;
