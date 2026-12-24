/**
 * heldCheckpointComparison.ts: the checkpoint comparison made last, kept so a
 * review package can include its summary. It is dropped when the terrain it
 * was made on stops being the one on screen, or its file or settings change.
 */
import type { AnalysedBasis } from '../terrain/export/analysedBasis';
import type { CheckpointComparison } from '../validation/checkpointTerrain';
import { heldResult } from './heldResult';

export interface HeldCheckpointComparison {
  readonly comparison: CheckpointComparison;
  /** The viewer's ID of the analysed scan. */
  readonly layerId: string | null;
  readonly analysedBasis: AnalysedBasis | null;
  readonly crs: string;
  readonly unit: string;
  /** That the scan states no height unit and which one was taken, when that was so. */
  readonly unitNote?: string;
  /** Where the checkpoints came from and what was confirmed about them, when that is more than a table. */
  readonly sourceNote?: string;
  /** The ID of the terrain grid, digested when first asked for. */
  readonly terrainId: () => string;
  readonly isStale: () => boolean;
}

const last = heldResult<HeldCheckpointComparison>();

/** Drop the held comparison, once its file or settings change. */
export const dropCheckpointComparison = last.drop;

/** Hold a comparison in place of the one before. */
export const holdCheckpointComparison = last.hold;

/** The held comparison, or null when there is none for the terrain on screen. */
export const heldCheckpointComparison = last.current;
